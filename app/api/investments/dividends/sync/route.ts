/**
 * POST /api/investments/dividends/sync — backfills Yahoo Finance dividend
 * events (ex-date + dividend per share, trailing 1 year) into
 * public.investment_transactions as txn_type='dividend' rows that VR uploads
 * never captured. Classification lives in lib/investments/dividendSync.ts
 * (pure); this route only fetches, classifies and (in apply mode) inserts.
 *
 * Auth + client pattern mirrors app/api/holdings/refresh/route.ts: bearer
 * JWT from the client, per-request anon Supabase client carrying the caller's
 * token so RLS applies, `sb.auth.getUser(jwt)` to resolve the user id.
 *
 * Body: { mode?: 'preview' | 'apply' (default 'preview'),
 *         selectedHashes?: string[] (apply only; absent = every eligible row),
 *         owner?: string (single-owner scope; absent/'all' = every owner) }
 *
 * Preview never writes. Apply upserts on (user_id, portfolio_owner,
 * dedup_hash) with ignoreDuplicates, so re-applying an older preview is a
 * no-op for rows already inserted.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import {
  classifyDividends,
  type DividendSyncTxn,
  type EligibleDividendRow,
  type NeedsReviewRow,
  type SkippedExistingRow,
} from '@/lib/investments/dividendSync';
import {
  fetchNseEquitySymbols,
  fetchYahooDividendEvents,
  mapLimit,
  searchNseSymbol,
  type YahooDividendHistory,
} from '@/lib/investments/livePrices';
import {
  cleanStockName,
  isNseSymbol,
  stripLegalSuffix,
  symbolOverride,
} from '@/lib/investments/nseSymbols';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** Hard ceiling so a stalled upstream can never hang this route on Vercel. */
export const maxDuration = 60;

interface SyncErrorRow {
  instrument_key: string;
  name: string;
  reason: string;
}

/** Raw investment_transactions row shape the replay/dedupe grouping needs. */
interface TxnRow {
  portfolio_owner: string;
  instrument_key: string;
  txn_date: string;
  txn_type: string;
  units: number | null;
}

export interface SyncDividendsResponse {
  ok: boolean;
  mode: 'preview' | 'apply';
  owner: string | null;
  eligible: EligibleDividendRow[];
  skippedExisting: SkippedExistingRow[];
  needsReview: NeedsReviewRow[];
  errors: SyncErrorRow[];
  /** In-scope holdings actually checked: symbol resolved AND Yahoo history fetched. */
  checkedHoldings: number;
  /** Distinct symbols whose Yahoo dividend/split history fetch succeeded. */
  checkedSymbols: number;
  /** Apply only: rows actually inserted (ignoreDuplicates no-ops excluded). */
  inserted: number | null;
  /** True when the transaction fetch hit the page cap (replay may be off). */
  truncated: boolean;
  syncedAt: string;
  error?: string;
}

const TXN_PAGE_SIZE = 1000;
const TXN_MAX_PAGES = 20;

export async function POST(request: NextRequest): Promise<NextResponse> {
  const authHeader = request.headers.get('authorization') ?? '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return NextResponse.json({ ok: false, error: 'missing bearer token' }, { status: 401 });
  }
  const jwt = authHeader.slice(7).trim();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return NextResponse.json({ ok: false, error: 'supabase env missing' }, { status: 500 });
  }

  // Per-request client carrying the caller's JWT -> RLS applies to the caller.
  const sb = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: authData, error: authError } = await sb.auth.getUser(jwt);
  if (authError || !authData.user) {
    return NextResponse.json({ ok: false, error: 'invalid session' }, { status: 401 });
  }
  const userId = authData.user.id;

  let mode: 'preview' | 'apply' = 'preview';
  let owner: string | null = null;
  let selectedHashes: string[] | null = null;
  try {
    const body = (await request.json()) as {
      mode?: unknown;
      owner?: unknown;
      selectedHashes?: unknown;
    };
    if (body.mode === 'apply') mode = 'apply';
    if (typeof body.owner === 'string' && body.owner.trim()) {
      owner = body.owner.trim().toLowerCase();
      // 'all' is the UI's family-scope sentinel, not a real portfolio_owner.
      if (owner === 'all') owner = null;
    }
    if (Array.isArray(body.selectedHashes)) {
      selectedHashes = body.selectedHashes.filter((h): h is string => typeof h === 'string');
    }
  } catch {
    // No body -> preview every owner visible to the caller.
  }

  const errors: SyncErrorRow[] = [];

  // --- Holdings in scope: stocks with units (a zero-unit holding cannot hold
  // a dividend on any ex-date inside the window). --------------------------------
  let holdingsQuery = sb
    .from('investment_holdings')
    .select('portfolio_owner, instrument_key, name, symbol, units')
    .eq('asset_class', 'stock')
    .gt('units', 0);
  if (owner) holdingsQuery = holdingsQuery.eq('portfolio_owner', owner);
  const { data: holdingRows, error: holdingsError } = await holdingsQuery;
  if (holdingsError) {
    return NextResponse.json({ ok: false, error: holdingsError.message }, { status: 500 });
  }
  const holdings = (holdingRows ?? []) as {
    portfolio_owner: string;
    instrument_key: string;
    name: string;
    symbol: string | null;
    units: number;
  }[];

  const eligible: EligibleDividendRow[] = [];
  const skippedExisting: SkippedExistingRow[] = [];
  const needsReview: NeedsReviewRow[] = [];

  if (holdings.length === 0) {
    return NextResponse.json({
      ok: true,
      mode,
      owner,
      eligible,
      skippedExisting,
      needsReview,
      errors,
      checkedHoldings: 0,
      checkedSymbols: 0,
      inserted: mode === 'apply' ? 0 : null,
      truncated: false,
      syncedAt: new Date().toISOString(),
    } satisfies SyncDividendsResponse);
  }

  // --- Transactions for every in-scope instrument key (replay + ±10d dedupe). --
  const keys = [...new Set(holdings.map((h) => String(h.instrument_key).trim().toUpperCase()))];
  const txnRows: TxnRow[] = [];
  let truncated = false;
  try {
    for (let page = 0; page < TXN_MAX_PAGES; page += 1) {
      const from = page * TXN_PAGE_SIZE;
      const { data, error } = await sb
        .from('investment_transactions')
        .select('portfolio_owner, instrument_key, txn_date, txn_type, units')
        .in('instrument_key', keys)
        .order('id', { ascending: true })
        .range(from, from + TXN_PAGE_SIZE - 1);
      if (error) throw new Error(error.message);
      const chunk = (data ?? []) as TxnRow[];
      txnRows.push(...chunk);
      if (chunk.length < TXN_PAGE_SIZE) break;
      truncated = page === TXN_MAX_PAGES - 1;
    }
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: `transaction fetch failed: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }

  const txnsByHolder = new Map<string, DividendSyncTxn[]>();
  const divDatesByHolder = new Map<string, string[]>();
  for (const t of txnRows) {
    const holderKey = `${t.portfolio_owner}|${t.instrument_key}`;
    const txnList = txnsByHolder.get(holderKey);
    if (txnList) txnList.push({ txnDate: t.txn_date, txnType: t.txn_type, units: t.units });
    else txnsByHolder.set(holderKey, [{ txnDate: t.txn_date, txnType: t.txn_type, units: t.units }]);
    if (t.txn_type === 'dividend') {
      const dates = divDatesByHolder.get(holderKey);
      if (dates) dates.push(t.txn_date);
      else divDatesByHolder.set(holderKey, [t.txn_date]);
    }
  }

  // --- Symbol resolution: same chain as the refresh route (stored ticker ->
  // curated override -> NSE equity master -> Yahoo search on ISIN / cleaned
  // name / suffix-stripped name) but WITHOUT persisting anything — this route
  // never writes to investment_holdings. ----------------------------------------
  // NSE master is fetched LAZILY: only when at least one holding lacks both a
  // valid stored ticker and a curated override — the only cases that consult
  // it. When every holding already resolves, the (occasionally unreachable)
  // NSE feed can no longer surface a bogus "NSE equity list" error row.
  const needsNseMaster = holdings.some(
    (h) => !isNseSymbol(h.symbol) && !symbolOverride(h.instrument_key),
  );
  let nseMaster = new Map<string, string>();
  if (needsNseMaster) {
    try {
      nseMaster = (await fetchNseEquitySymbols()).symbols;
    } catch (err) {
      errors.push({
        instrument_key: '(nse-master)',
        name: 'NSE equity list',
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const resolved = await mapLimit(holdings, 4, async (h) => {
    let symbol = isNseSymbol(h.symbol) ? String(h.symbol).trim() : null;
    if (!symbol) symbol = symbolOverride(h.instrument_key);
    if (!symbol) symbol = nseMaster.get(String(h.instrument_key).trim().toUpperCase()) ?? null;
    if (!symbol) symbol = await searchNseSymbol(h.instrument_key);
    const cleaned = cleanStockName(h.name);
    if (!symbol) symbol = await searchNseSymbol(cleaned);
    if (!symbol) symbol = await searchNseSymbol(stripLegalSuffix(cleaned));
    return { h, symbol };
  });

  // --- One Yahoo fetch per DISTINCT symbol; failures are per holding. ----------
  const holdingsBySymbol = new Map<string, typeof holdings>();
  const symbolByHolder = new Map<string, string | null>();
  for (const { h, symbol } of resolved) {
    const holderKey = `${h.portfolio_owner}|${h.instrument_key}`;
    symbolByHolder.set(holderKey, symbol);
    if (symbol === null) continue;
    const list = holdingsBySymbol.get(symbol);
    if (list) list.push(h);
    else holdingsBySymbol.set(symbol, [h]);
  }

  const historyBySymbol = new Map<string, YahooDividendHistory>();
  await mapLimit([...holdingsBySymbol.keys()], 4, async (symbol) => {
    const { history, error } = await fetchYahooDividendEvents(symbol);
    if (history === null || error !== null) {
      for (const h of holdingsBySymbol.get(symbol) ?? []) {
        errors.push({
          instrument_key: h.instrument_key,
          name: h.name,
          reason: error ?? `Yahoo dividend fetch failed for ${symbol}`,
        });
      }
      return;
    }
    historyBySymbol.set(symbol, history);
  });

  // --- Classify per holding. Holdings with no Yahoo dividend events in the
  // trailing year are silently skipped (the common case). -----------------------
  for (const { h, symbol } of resolved) {
    if (symbol === null) {
      errors.push({ instrument_key: h.instrument_key, name: h.name, reason: 'no NSE ticker found' });
      continue;
    }
    const history = historyBySymbol.get(symbol);
    if (!history || history.dividends.length === 0) continue;
    const holderKey = `${h.portfolio_owner}|${h.instrument_key}`;
    const result = classifyDividends({
      holding: {
        portfolioOwner: h.portfolio_owner,
        instrumentKey: h.instrument_key,
        name: h.name,
        units: Number(h.units),
      },
      symbol,
      events: history,
      ownerTxns: txnsByHolder.get(holderKey) ?? [],
      existingDividendDates: divDatesByHolder.get(holderKey) ?? [],
    });
    eligible.push(...result.eligible);
    skippedExisting.push(...result.skippedExisting);
    needsReview.push(...result.needsReview);
  }

  // --- Summary counts: a holding counts as checked when its symbol resolved
  // AND its Yahoo history fetch succeeded (events found or not). Symbol and
  // fetch failures are already reported in errors[], never silently dropped. --
  let checkedHoldings = 0;
  for (const { symbol } of resolved) {
    if (symbol !== null && historyBySymbol.has(symbol)) checkedHoldings += 1;
  }

  // --- Apply: insert the selected eligible rows (idempotent upsert). -----------
  let inserted: number | null = null;
  if (mode === 'apply') {
    const selected =
      selectedHashes === null
        ? eligible
        : eligible.filter((e) => selectedHashes.includes(e.dedupHash));
    if (selected.length > 0) {
      const payload = selected.map((e) => ({
        user_id: userId,
        portfolio_owner: e.portfolioOwner,
        txn_date: e.exDate,
        txn_type: 'dividend',
        instrument_key: e.instrumentKey,
        asset_class: 'stock',
        name: e.name,
        units: null,
        price_minor: null,
        amount_minor: e.amountMinor,
        source: 'yahoo_div',
        external_ref: null,
        dedup_hash: e.dedupHash,
      }));
      const { data: insertedRows, error: upsertError } = await sb
        .from('investment_transactions')
        .upsert(payload, { onConflict: 'user_id,portfolio_owner,dedup_hash', ignoreDuplicates: true })
        .select('id');
      if (upsertError) {
        return NextResponse.json({ ok: false, error: upsertError.message }, { status: 500 });
      }
      inserted = insertedRows?.length ?? 0;
    } else {
      inserted = 0;
    }
  }

  return NextResponse.json({
    ok: true,
    mode,
    owner,
    eligible,
    skippedExisting,
    needsReview,
    errors,
    checkedHoldings,
    checkedSymbols: historyBySymbol.size,
    inserted,
    truncated,
    syncedAt: new Date().toISOString(),
  } satisfies SyncDividendsResponse);
}