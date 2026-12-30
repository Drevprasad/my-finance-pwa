/**
 * Investment import batch tracking — create / list / rollback helpers.
 *
 * Phase 1 of import history / rollback. Every investment file import
 * (Zerodha Tradebook, Groww MF, NPS CRA, Value Research) can record ONE row
 * in public.investment_import_batches (migration
 * 20261231_investment_import_batches.sql) and stamp its inserted
 * investment_transactions with import_batch_id, so the batch can be listed
 * and rolled back later.
 *
 * createInvestmentImportBatch degrades gracefully while the migration is not
 * yet applied: a missing table / column (PostgREST 42P01 / 42703 / PGRST205)
 * returns null instead of throwing, and callers then insert transactions
 * WITHOUT import_batch_id. Any other error (RLS, constraint, …) is rethrown —
 * a broken import is never silently downgraded.
 *
 * rollbackInvestmentImportBatch, per batchId (user-scoped):
 *  1. fetches the batch row (portfolio_owner, touched_keys,
 *     created_holding_keys);
 *  2. deletes every investment_transaction with import_batch_id = batchId;
 *  3. for each touched instrument key, replays recomputeMfHoldingFifo over
 *     the REMAINING ledger rows for (userId, portfolio_owner, key):
 *       - key in created_holding_keys AND 0 remaining transactions → the
 *         holding row the batch created is deleted;
 *       - otherwise, when the remaining ledger still has ≥1 buy, units /
 *         avg_cost_minor / purchase_cost_minor / holdings_as_of_date are
 *         updated cleanly (price_minor, prev_close_minor, name, symbol,
 *         folio, category, source are absent from the payload, so they
 *         survive — the house pattern from zerodhaImport.ts);
 *       - a sells-only / dividend-only remaining ledger never touches the
 *         holding (a VR-only opening balance must not be zeroed — same guard
 *         as importZerodhaTradebook);
 *  4. stamps rolled_back_at = now() on the batch row and returns
 *     { deletedTxns, holdingsRecomputed, holdingsRemoved }.
 *
 * investment_transactions deletes are safe here: the bank-side double-entry
 * guard (assert_ledger_integrity) only covers transactions / postings, and
 * deleting investment transaction rows is an established pattern
 * (components/investments/HoldingTxnDrawer.tsx).
 */
import { getSupabase } from '@/lib/supabase';
import { recomputeMfHoldingFifo, type MfFifoTxnLike } from './mfHoldingsSync';

type Db = ReturnType<typeof getSupabase>;

const PAGE = 1000;

/** The batch's dominant asset class (DB CHECK on investment_import_batches). */
export type InvestmentBatchAssetClass = 'stock' | 'mf' | 'nps' | 'mixed';

export interface CreateInvestmentImportBatchParams {
  userId: string;
  portfolioOwner: string;
  /** e.g. 'zerodha' | 'groww_mf' | 'nps_cra' | 'value_research'. */
  source: string;
  assetClass: InvestmentBatchAssetClass;
  filename: string;
  /** Number of transaction rows the import is sending to the DB. */
  rowCount: number;
  /** Instrument keys the import touched (rollback replay inputs). */
  touchedKeys?: readonly string[];
  /** Instrument keys of holdings the import CREATED (rollback may delete). */
  createdHoldingKeys?: readonly string[];
}

/** One investment_import_batches row as read back by the helpers. */
export interface InvestmentImportBatch {
  id: string;
  portfolio_owner: string;
  source: string;
  asset_class: string;
  filename: string;
  row_count: number;
  touched_keys: string[] | null;
  created_holding_keys: string[] | null;
  rolled_back_at: string | null;
  created_at: string;
}

export interface InvestmentImportRollbackResult {
  /** investment_transactions rows deleted for this batch. */
  deletedTxns: number;
  /** Existing holdings whose units / avg cost were recomputed. */
  holdingsRecomputed: number;
  /** Holdings created by the batch that were deleted (0 rows remained). */
  holdingsRemoved: number;
}

/**
 * True for "the batch schema is not deployed yet" errors: the table or the
 * link column is missing (migration not applied / schema cache stale).
 * Everything else (RLS denial, check violation, connection …) must surface.
 */
function isMissingSchemaError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === '42P01' || error.code === '42703' || error.code === 'PGRST205') return true;
  return /does not exist|schema cache/i.test(error.message ?? '');
}

/**
 * Record one investment import batch. Returns the new batch id, or null when
 * the migration is not applied yet (callers then skip import_batch_id
 * stamping) — never throws for a missing schema, always for real errors.
 * `rowCount <= 0` creates nothing (a batch only exists when rows were sent).
 */
export async function createInvestmentImportBatch(
  supabase: Db,
  params: CreateInvestmentImportBatchParams,
): Promise<string | null> {
  if (params.rowCount <= 0) return null;
  const { data, error } = await supabase
    .from('investment_import_batches')
    .insert({
      user_id: params.userId,
      portfolio_owner: params.portfolioOwner,
      source: params.source,
      asset_class: params.assetClass,
      filename: params.filename,
      row_count: params.rowCount,
      touched_keys: [...(params.touchedKeys ?? [])],
      created_holding_keys: [...(params.createdHoldingKeys ?? [])],
    })
    .select('id')
    .single();
  if (error) {
    if (isMissingSchemaError(error)) return null;
    throw new Error(error.message);
  }
  return data.id as string;
}

/**
 * Recent ACTIVE batches (rolled_back_at IS NULL), newest first — the recent
 * imports UI shows at least the last 5 with an optional owner filter.
 * Returns [] while the migration is not applied yet.
 */
export async function listRecentInvestmentBatches(
  supabase: Db,
  userId: string,
  limit = 10,
): Promise<InvestmentImportBatch[]> {
  const { data, error } = await supabase
    .from('investment_import_batches')
    .select(
      'id, portfolio_owner, source, asset_class, filename, row_count, touched_keys, created_holding_keys, rolled_back_at, created_at',
    )
    .eq('user_id', userId)
    .is('rolled_back_at', null)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) {
    if (isMissingSchemaError(error)) return [];
    throw new Error(error.message);
  }
  return (data ?? []) as InvestmentImportBatch[];
}

/** Every REMAINING ledger row for one (owner, instrument_key), ledger order. */
async function fetchRemainingTxns(
  supabase: Db,
  userId: string,
  owner: string,
  instrumentKey: string,
): Promise<MfFifoTxnLike[]> {
  const out: MfFifoTxnLike[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('investment_transactions')
      .select('txn_date, txn_type, units, amount_minor')
      .eq('user_id', userId)
      .eq('portfolio_owner', owner)
      .eq('instrument_key', instrumentKey)
      .order('txn_date')
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not load transactions: ${error.message}`);
    for (const r of data ?? []) out.push(r as MfFifoTxnLike);
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/**
 * Roll one investment import batch back. Throws when the batch is not found
 * for this user or was already rolled back. Returns the cleanup counts.
 */
export async function rollbackInvestmentImportBatch(
  supabase: Db,
  userId: string,
  batchId: string,
): Promise<InvestmentImportRollbackResult> {
  // ---- 1. the batch row ----------------------------------------------------
  const { data: batch, error: batchErr } = await supabase
    .from('investment_import_batches')
    .select('portfolio_owner, touched_keys, created_holding_keys, rolled_back_at')
    .eq('user_id', userId)
    .eq('id', batchId)
    .maybeSingle();
  if (batchErr) throw new Error(batchErr.message);
  if (!batch) throw new Error('Import batch not found.');
  if (batch.rolled_back_at !== null) throw new Error('This import was already rolled back.');

  const owner = String(batch.portfolio_owner);
  const touchedKeys = (batch.touched_keys ?? []) as string[];
  const createdHoldingKeys = new Set((batch.created_holding_keys ?? []) as string[]);

  // ---- 2. delete this batch's transactions (count first for the summary) ---
  const { count: deletedTxns, error: countErr } = await supabase
    .from('investment_transactions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('import_batch_id', batchId);
  if (countErr) throw new Error(countErr.message);

  const { error: delErr } = await supabase
    .from('investment_transactions')
    .delete()
    .eq('user_id', userId)
    .eq('import_batch_id', batchId);
  if (delErr) throw new Error(delErr.message);

  // ---- 3. replay the FIFO holding math for every touched key ---------------
  let holdingsRecomputed = 0;
  let holdingsRemoved = 0;
  const now = new Date().toISOString();

  for (const key of touchedKeys) {
    const remaining = await fetchRemainingTxns(supabase, userId, owner, key);

    const { data: holding, error: hErr } = await supabase
      .from('investment_holdings')
      .select('id')
      .eq('user_id', userId)
      .eq('portfolio_owner', owner)
      .eq('instrument_key', key)
      .maybeSingle();
    if (hErr) throw new Error(hErr.message);
    if (!holding) continue; // no holding row for this key — nothing to fix

    if (createdHoldingKeys.has(key) && remaining.length === 0) {
      // The batch created this holding and nothing remains of it: remove it.
      const { error: dErr } = await supabase
        .from('investment_holdings')
        .delete()
        .eq('id', holding.id);
      if (dErr) throw new Error(dErr.message);
      holdingsRemoved += 1;
      continue;
    }

    // Guard (house rule, zerodhaImport.ts): only overwrite when the remaining
    // ledger still contains a buy — a sells-only replay must never zero a
    // position whose opening balance predates investment_transactions.
    const hasBuy = remaining.some((t) => t.txn_type === 'buy');
    if (!hasBuy) continue;

    const res = recomputeMfHoldingFifo(remaining);
    // price_minor / prev_close_minor / name / symbol / folio / category /
    // source are deliberately absent: .update() only sets the payload, so
    // existing values survive.
    const { error: uErr } = await supabase
      .from('investment_holdings')
      .update({
        units: res.units,
        avg_cost_minor: res.avg_cost_minor,
        purchase_cost_minor: res.purchase_cost_minor,
        holdings_as_of_date: res.holdings_as_of_date,
        updated_at: now,
      })
      .eq('id', holding.id);
    if (uErr) throw new Error(uErr.message);
    holdingsRecomputed += 1;
  }

  // ---- 4. stamp the batch --------------------------------------------------
  const { error: stampErr } = await supabase
    .from('investment_import_batches')
    .update({ rolled_back_at: now })
    .eq('user_id', userId)
    .eq('id', batchId);
  if (stampErr) throw new Error(stampErr.message);

  return {
    deletedTxns: deletedTxns ?? 0,
    holdingsRecomputed,
    holdingsRemoved,
  };
}
