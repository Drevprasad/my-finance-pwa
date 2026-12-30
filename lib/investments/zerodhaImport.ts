/**
 * Phase B — Supabase import for a parsed Zerodha Equity Tradebook.
 *
 * Mirrors npsImport.ts: the Supabase write logic lives here so
 * components/investments/HoldingsUpload.tsx stays small. All client-side,
 * zero SQL/schema changes.
 *
 * Steps:
 *  1. Insert the user-checked consolidated orders into investment_transactions
 *     (upsert on user_id,portfolio_owner,dedup_hash with ignoreDuplicates as a
 *     safety net). Every row carries external_ref `zerodha:eq:<order_id>` and
 *     the parser's dedup_hash, so re-uploading the same tradebook is always
 *     caught by Layer 1 (exact ref/hash) before Layer 2 (cross-source) even
 *     runs.
 *  2. Touched equity symbols: brand-new keys (no holding row for the resolved
 *     instrument_key) get an inserted holdings row; existing holdings are
 *     RECOMPUTED in place — a FIFO replay of the FULL saved ledger for the key
 *     (recomputeMfHoldingFifo — the same pure FIFO the MF sync uses) overwrites
 *     units / avg cost / purchase cost ONLY when the replay is coherent and the
 *     ledger contains a buy (an opening balance that predates
 *     investment_transactions must never be zeroed by a sells-only replay).
 *     Price / name / symbol columns survive on existing rows; nothing is deleted.
 *
 * Schema notes (migrations 20261220 + 20261227):
 *  - asset_class CHECK allows ('mf','stock','sgb','nps') — equities are
 *    'stock' (there is no stored 'equity' value; taxEngine's 'equity' is a
 *    derived classification, not a column value).
 *  - source has NO CHECK — 'zerodha' matches the nps_cra / groww_mf convention.
 *  - investment_holdings has no isin column: VR writes stock ISINs into
 *    instrument_key (findings F62, lib/investments/nseSymbols.ts). Brand-new
 *    Zerodha stocks are keyed by the ORDER ISIN (finalInstrumentKey below) so
 *    a later VR Holdings upload diffs against the SAME key; the SYMBOL.NS /
 *    SYMBOL.BO fallback applies only when the tradebook row carries no ISIN,
 *    and the ticker is mirrored into `symbol` so the price-refresh route
 *    quotes the row directly (isNseSymbol hit) without an ISIN lookup.
 */
import { getSupabase } from '@/lib/supabase';
import { createInvestmentImportBatch } from './importBatches';
import { isNseSymbol } from './nseSymbols';
import { recomputeMfHoldingFifo, type MfFifoTxnLike } from './mfHoldingsSync';
import type { ZerodhaClassifiedOrder, ZerodhaExistingTxnLike } from './types';

type Db = ReturnType<typeof getSupabase>;

const DIFF_PAGE = 1000;

export interface ZerodhaImportSummary {
  /** Checked order rows sent to investment_transactions. */
  txnsInserted: number;
  /** Brand-new equity holding rows created. */
  holdingsInserted: number;
  /** Existing holdings whose units / avg cost were recomputed (guarded). */
  holdingsRecomputed: number;
  /** FIFO replay warnings (over-redemption clamp, missing units/amount, …). */
  warnings: string[];
  /** investment_import_batches row for this import; null when the batch
   *  migration is not applied yet or nothing was sent. */
  batchId: string | null;
}

/** Saved ledger data classifyZerodhaOrdersAgainstLedger needs for one owner. */
export interface ZerodhaLedgerForOwner {
  /** Every saved transaction, in the shape the cross-source matcher accepts. */
  existing: ZerodhaExistingTxnLike[];
  /** ISIN -> instrument_key (stock holdings are keyed by ISIN, findings F62). */
  holdingsByIsin: ReadonlyMap<string, string>;
  /** Every saved instrument_key — the "already present" holdings check. */
  holdingKeys: ReadonlySet<string>;
}

/** Every saved transaction + holding key for `owner` (paginated, RLS-scoped). */
export async function fetchZerodhaLedgerForOwner(
  db: Db,
  owner: string,
): Promise<ZerodhaLedgerForOwner> {
  const existing: ZerodhaExistingTxnLike[] = [];
  for (let from = 0; ; from += DIFF_PAGE) {
    const { data, error } = await db
      .from('investment_transactions')
      .select('instrument_key, txn_type, txn_date, units, source, external_ref, dedup_hash')
      .eq('portfolio_owner', owner)
      .range(from, from + DIFF_PAGE - 1);
    if (error) throw new Error(`Could not check duplicates: ${error.message}`);
    for (const r of data ?? []) {
      existing.push({
        instrument_key: String(r.instrument_key),
        txn_type: String(r.txn_type),
        txn_date: String(r.txn_date),
        units: r.units === null || r.units === undefined ? null : Number(r.units),
        source: String(r.source),
        external_ref:
          r.external_ref === null || r.external_ref === undefined
            ? null
            : String(r.external_ref),
        dedup_hash: String(r.dedup_hash),
      });
    }
    if (!data || data.length < DIFF_PAGE) break;
  }

  const holdingsByIsin = new Map<string, string>();
  const holdingKeys = new Set<string>();
  for (let from = 0; ; from += DIFF_PAGE) {
    const { data, error } = await db
      .from('investment_holdings')
      .select('instrument_key')
      .eq('portfolio_owner', owner)
      .range(from, from + DIFF_PAGE - 1);
    if (error) throw new Error(`Could not load holdings: ${error.message}`);
    for (const r of data ?? []) {
      const key = String(r.instrument_key);
      holdingKeys.add(key);
      // Stock holdings are keyed by ISIN (findings F62) — the map doubles as
      // the ISIN -> instrument_key resolver classifyZerodhaOrdersAgainstLedger
      // expects. Ticker-keyed keys simply never match an order ISIN.
      holdingsByIsin.set(key.toUpperCase(), key);
    }
    if (!data || data.length < DIFF_PAGE) break;
  }

  return { existing, holdingsByIsin, holdingKeys };
}

/**
 * Final instrument_key for one classified Zerodha order — the ONE key the
 * transaction row and the holdings row share:
 *  - A saved holding already answers to the order (classify hit via the ISIN
 *    map, or the SYMBOL.NS/.BO fallback already has a holding row — legacy
 *    pre-ISIN-keying imports) -> use that holding's key, so the tax FIFO join
 *    (taxEngine keys holdingByOwnerKey by instrument_key) and Layer 2 dedupe
 *    stay aligned with saved rows.
 *  - Brand-new stock -> the ISIN when present (stock holdings are ISIN-keyed,
 *    findings F62 — a later VR Holdings upload then diffs against the SAME
 *    key instead of duplicating), else the SYMBOL.NS/.BO fallback.
 * After the import a classify pass resolves the same key through
 * holdingsByIsin, so Layer 1/2 dedupe and VR Holdings stay 100% aligned.
 */
export function finalInstrumentKey(
  c: ZerodhaClassifiedOrder,
  holdingKeys: ReadonlySet<string>,
): string {
  if (holdingKeys.has(c.resolvedInstrumentKey)) return c.resolvedInstrumentKey;
  return c.order.isin ?? c.resolvedInstrumentKey;
}

/**
 * Import the user-checked Zerodha orders into `owner`.
 * `selected` are the classified orders whose checkbox is ticked (new orders
 * default checked; duplicates only when the user explicitly ticks them).
 * `holdingKeys` comes from fetchZerodhaLedgerForOwner; `filename` is the
 * uploaded tradebook's name (recorded on the import batch row).
 *
 * When rows are sent, an investment_import_batches row is created FIRST
 * (touched keys + brand-new holding keys) and every transaction row is
 * stamped with its import_batch_id, so the import can be rolled back.
 * createInvestmentImportBatch degrades to null while the batch migration is
 * not applied — the import then proceeds exactly as before, unstamped.
 */
export async function importZerodhaTradebook(
  db: Db,
  userId: string,
  owner: string,
  selected: readonly ZerodhaClassifiedOrder[],
  holdingKeys: ReadonlySet<string>,
  filename: string,
): Promise<ZerodhaImportSummary> {
  if (selected.length === 0)
    return { txnsInserted: 0, holdingsInserted: 0, holdingsRecomputed: 0, warnings: [], batchId: null };

  const warnings: string[] = [];

  // ---- 0. touched equity symbols (needed for the batch row BEFORE insert) --
  const touched: Array<{ key: string; name: string; symbol: string | null; isNew: boolean }> = [];
  const seen = new Set<string>();
  for (const c of selected) {
    const key = finalInstrumentKey(c, holdingKeys);
    if (seen.has(key)) continue;
    seen.add(key);
    // Mirror the usable ticker into `symbol` so the price-refresh route quotes
    // ISIN-keyed rows directly (isNseSymbol hit) without an ISIN lookup.
    const ticker = isNseSymbol(c.order.instrument_key) ? c.order.instrument_key : null;
    touched.push({ key, name: c.order.symbol, symbol: ticker, isNew: !holdingKeys.has(key) });
  }

  const batchId = await createInvestmentImportBatch(db, {
    userId,
    portfolioOwner: owner,
    source: 'zerodha',
    assetClass: 'stock',
    filename,
    rowCount: selected.length,
    touchedKeys: touched.map((t) => t.key),
    createdHoldingKeys: touched.filter((t) => t.isNew).map((t) => t.key),
  });

  // ---- 1. transactions ---------------------------------------------------
  // Every row carries the ONE final instrument key (finalInstrumentKey) — the
  // same key the holdings rows use and the key a later classify pass resolves.
  const payload = selected.map((c) => ({
    user_id: userId,
    portfolio_owner: owner,
    txn_date: c.order.trade_date,
    txn_type: c.order.trade_type, // 'buy' | 'sell' — permitted by the CHECK
    instrument_key: finalInstrumentKey(c, holdingKeys),
    asset_class: 'stock',
    name: c.order.symbol,
    units: c.order.quantity,
    price_minor: c.order.unit_price_minor,
    amount_minor: c.order.amount_minor, // signed paise: buy -, sell +
    source: 'zerodha',
    external_ref: c.order.external_ref, // zerodha:eq:<order_id>
    dedup_hash: c.order.dedup_hash,
    ...(batchId ? { import_batch_id: batchId } : {}),
  }));
  // ignoreDuplicates kept as a safety net on top of the frontend classification.
  const { error } = await db
    .from('investment_transactions')
    .upsert(payload, { onConflict: 'user_id,portfolio_owner,dedup_hash', ignoreDuplicates: true });
  if (error) throw new Error(error.message);

  // Full ledger history for the touched keys (all sources, chronological) so
  // the FIFO replay is self-healing — same rule as syncTouchedMfHoldings.
  const txns: Array<MfFifoTxnLike & { instrument_key: string }> = [];
  for (let from = 0; ; from += DIFF_PAGE) {
    const { data, error: qErr } = await db
      .from('investment_transactions')
      .select('instrument_key, txn_date, txn_type, units, amount_minor')
      .eq('portfolio_owner', owner)
      .in('instrument_key', touched.map((t) => t.key))
      .order('txn_date')
      .order('id')
      .range(from, from + DIFF_PAGE - 1);
    if (qErr) throw new Error(`Could not load transactions: ${qErr.message}`);
    for (const r of data ?? []) txns.push(r as MfFifoTxnLike & { instrument_key: string });
    if (!data || data.length < DIFF_PAGE) break;
  }
  const byKey = new Map<string, MfFifoTxnLike[]>();
  for (const t of txns) {
    const arr = byKey.get(t.instrument_key);
    if (arr) arr.push(t);
    else byKey.set(t.instrument_key, [t]);
  }

  const now = new Date().toISOString();
  const insertRows: Array<Record<string, unknown>> = [];
  const recompute: Array<{
    key: string;
    units: number;
    avg: number | null;
    cost: number;
    asOf: string | null;
  }> = [];
  for (const t of touched) {
    const list = byKey.get(t.key) ?? [];
    const res = recomputeMfHoldingFifo(list);
    for (const w of res.warnings) warnings.push(`${t.key}: ${w}`);
    if (t.isNew) {
      insertRows.push({
        user_id: userId,
        portfolio_owner: owner,
        instrument_key: t.key,
        asset_class: 'stock',
        name: t.name,
        symbol: t.symbol,
        units: res.units,
        avg_cost_minor: res.avg_cost_minor,
        purchase_cost_minor: res.purchase_cost_minor,
        holdings_as_of_date: res.holdings_as_of_date,
        source: 'zerodha',
        updated_at: now,
      });
      continue;
    }
    // Existing holding — guard: only overwrite when the replay is coherent
    // (units >= 0) AND the ledger actually contains a buy for the key. A
    // position whose opening balance predates investment_transactions (VR
    // Holdings only) must never be zeroed by a sells-only replay.
    const hasBuy = list.some((x) => x.txn_type === 'buy');
    if (res.units >= 0 && hasBuy) {
      recompute.push({
        key: t.key,
        units: res.units,
        avg: res.avg_cost_minor,
        cost: res.purchase_cost_minor,
        asOf: res.holdings_as_of_date,
      });
    }
  }

  if (insertRows.length > 0) {
    const { error: hErr } = await db
      .from('investment_holdings')
      .upsert(insertRows, { onConflict: 'user_id,portfolio_owner,instrument_key' });
    if (hErr) throw new Error(hErr.message);
  }

  let holdingsRecomputed = 0;
  for (const u of recompute) {
    // Price / prev_close / name / symbol / source columns are deliberately
    // absent: .update() only sets the payload, so existing values survive.
    const { error: uErr } = await db
      .from('investment_holdings')
      .update({
        units: u.units,
        avg_cost_minor: u.avg,
        purchase_cost_minor: u.cost,
        holdings_as_of_date: u.asOf,
        updated_at: now,
      })
      .eq('portfolio_owner', owner)
      .eq('instrument_key', u.key);
    if (uErr) throw new Error(uErr.message);
    holdingsRecomputed += 1;
  }

  return {
    txnsInserted: payload.length,
    holdingsInserted: insertRows.length,
    holdingsRecomputed,
    warnings,
    batchId,
  };
}