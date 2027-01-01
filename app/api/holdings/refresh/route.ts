/**
 * POST /api/holdings/refresh — live price refresh for investment_holdings.
 *
 * Auth: the caller's Supabase JWT is passed as `Authorization: Bearer <jwt>` and
 * used to build a per-request client, so every read and write is RLS-enforced
 * as the signed-in user (no service-role key anywhere).
 *
 * Writes go ONLY to public.investment_holdings — never transactions/postings.
 * Zero schema changes: `price_source` permits 'vr_snapshot' | 'amfi' | 'yahoo'
 * (supabase/migrations/20261220_investment_holdings.sql:36-38) plus 'npsnav'
 * (supabase/migrations/20261227_add_nps_asset_class.sql).
 *
 * Sources (owner decisions 2 & 3):
 *   mf    -> AMFI NAV feed, matched on BOTH ISIN columns vs instrument_key.
 *   stock -> cached ticker -> lib/investments/nseSymbols overrides -> NSE equity
 *            master CSV (ONE request, cached 24h, O(1) ISIN lookup) -> Yahoo
 *            search on the ISIN, then the cleaned name, then the name with the
 *            legal suffix stripped. Every resolved ticker is persisted to
 *            `symbol` immediately, so later refreshes skip the lookup.
 *   nps   -> npsnav.in `/api/latest` (ONE request for the whole refresh),
 *            matched on the PFRDA scheme code held in `symbol`, falling back
 *            to a normalised scheme name. Recorded as price_source 'npsnav'.
 *   sgb   -> untouched: left on their stored snapshot price, counted in
 *            `unchanged` (NEVER in `unresolved`, so SGBs never trigger the
 *            amber "some holdings unresolved" banner) and reported in `skipped`.
 * A miss never overwrites a valid snapshot price with 0/null — the row is left
 * alone and reported in `unresolved`. Upstream HTTP problems are pushed once,
 * concisely, into `errors`.
 */
import { createClient } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';
import type { InvestmentHoldingRow } from '@/lib/investments/types';
import {
  cleanStockName,
  isNseSymbol,
  stripLegalSuffix,
  symbolOverride,
} from '@/lib/investments/nseSymbols';
import {
  fetchAmfiNav,
  fetchMfApiLatestAndPrev,
  fetchNpsLatestNav,
  fetchNseEquitySymbols,
  fetchYahooQuote,
  mapLimit,
  normalizeSchemeName,
  searchNseSymbol,
  type MfApiNav,
} from '@/lib/investments/livePrices';

export interface RefreshResult {
  ok: boolean;
  owner: string | null;
  /**
   * Disjoint buckets: `updated + unchanged + unresolved.length === totalHoldings`.
   * A row counts as `updated` when its `price_minor`, its `symbol` or a healed
   * `prev_close_minor` changed and the UPDATE succeeded; otherwise `unchanged`.
   */
  updated: number;
  unchanged: number;
  unresolved: { instrument_key: string; name: string; asset_class: string; reason: string }[];
  resolvedSymbols: { instrument_key: string; symbol: string }[];
  skipped: number;
  priceAsOf: { amfi: string | null; yahoo: string | null; nps: string | null };
  /** Server clock when the refresh finished — the "Last Refreshed" caption. */
  refreshedAt: string;
  errors: string[];
}

interface PendingWrite {
  id: number;
  name: string;
  /** New ticker, set only when resolution changed the stored value. */
  symbol?: string;
  price_minor?: number;
  price_as_of?: string | null;
  price_source?: 'amfi' | 'yahoo' | 'npsnav';
  /** Previous session close in paise; written only when the feed supplies it. */
  prev_close_minor?: number | null;
}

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

  let owner: string | null = null;
  try {
    const body = (await request.json()) as { owner?: unknown };
    if (typeof body.owner === 'string' && body.owner.trim()) {
      owner = body.owner.trim().toLowerCase();
    }
  } catch {
    // No body -> refresh every owner visible to the caller.
  }

  let query = sb
    .from('investment_holdings')
    .select(
      'id, portfolio_owner, instrument_key, asset_class, name, symbol, units, avg_cost_minor, purchase_cost_minor, price_minor, price_as_of, price_source, prev_close_minor',
    );
  if (owner) query = query.eq('portfolio_owner', owner);
  const { data: holdings, error: holdingsError } = await query;
  if (holdingsError) {
    return NextResponse.json({ ok: false, error: holdingsError.message }, { status: 500 });
  }
  const rows = (holdings ?? []) as InvestmentHoldingRow[];

  const errors: string[] = [];
  const unresolved: RefreshResult['unresolved'] = [];
  const resolvedSymbols: RefreshResult['resolvedSymbols'] = [];
  // One patch per row: a resolved ticker and a refreshed price land in the same
  // UPDATE, so a symbol-only change (no price change yet) is still persisted.
  const patchById = new Map<number, PendingWrite>();
  const touch = (row: InvestmentHoldingRow): PendingWrite => {
    const existing = patchById.get(row.id);
    if (existing) return existing;
    const fresh: PendingWrite = { id: row.id, name: row.name };
    patchById.set(row.id, fresh);
    return fresh;
  };
  // Row buckets are computed once at the end (see the tally below), so no branch
  // increments a counter here.

  // --- Mutual funds: one AMFI fetch + one mfapi.in fetch per held scheme -----
  const mfRows = rows.filter((r) => r.asset_class === 'mf');
  let amfiAsOf: string | null = null;
  if (mfRows.length > 0) {
    try {
      const { nav, asOf } = await fetchAmfiNav();
      amfiAsOf = asOf;

      // ISIN -> AMFI scheme code (NAVAll.txt first column), DEDUPED so clubbed
      // folios of one scheme only hit mfapi.in ONCE (bounded concurrency 5).
      const codeByIsin = new Map<string, string>();
      const distinctCodes: string[] = [];
      const seenCodes = new Set<string>();
      for (const row of mfRows) {
        const isin = String(row.instrument_key).toUpperCase();
        const code = nav.get(isin)?.schemeCode;
        if (!code) continue;
        const key = code.toUpperCase();
        codeByIsin.set(isin, key);
        if (!seenCodes.has(key)) {
          seenCodes.add(key);
          distinctCodes.push(key);
        }
      }
      const mfApiByCode = new Map<string, MfApiNav | null>();
      await mapLimit(distinctCodes, 5, async (code) => {
        mfApiByCode.set(code, await fetchMfApiLatestAndPrev(code));
      });

      for (const row of mfRows) {
        const isin = String(row.instrument_key).toUpperCase();
        const entry = nav.get(isin);
        if (!entry) {
          unresolved.push({
            instrument_key: row.instrument_key,
            name: row.name,
            asset_class: row.asset_class,
            reason: 'ISIN not in AMFI NAV feed',
          });
          continue;
        }
        // Preferred path: merge mfapi.in with the AMFI snapshot so prev_close
        // is the TRUE prior session even when one feed lags the other by a day
        // (NAVAll.txt often runs 1 day ahead of the mfapi.in mirror).
        const api = mfApiByCode.get(codeByIsin.get(isin) ?? '') ?? null;
        if (api !== null) {
          // Latest = newer of the two feeds by date (ties/unreadable → AMFI).
          const amfiNewer = entry.date !== null && (api.date === null || entry.date > api.date);
          const latestNav = amfiNewer ? entry.navMinor : api.navMinor;
          const latestDate = amfiNewer ? entry.date : api.date;
          // Prev close = newest mfapi session strictly older than latestDate.
          // AMFI 24th + mfapi[0] 23rd → mfapi[0] becomes prev immediately;
          // when mfapi catches up, its data[1] is chosen by the same rule.
          let prevCloseMinor: number | null = null;
          if (latestDate !== null) {
            for (const e of api.entries) {
              if (e.date !== null && e.date < latestDate) {
                prevCloseMinor = e.navMinor;
                break;
              }
            }
          }
          // Same time guard as every other feed: never downgrade a newer snapshot.
          if (
            row.price_as_of !== null &&
            latestDate !== null &&
            row.price_as_of > latestDate &&
            row.price_minor !== null
          ) {
            continue;
          }
          const priceSame = row.price_minor === latestNav && row.price_as_of === latestDate;
          // Skip the write only when BOTH the price and the true prev close are
          // already current (a missing/stale prev close still backfills).
          if (priceSame && (prevCloseMinor === null || row.prev_close_minor === prevCloseMinor)) {
            continue;
          }
          const patch = touch(row);
          if (prevCloseMinor !== null) {
            patch.prev_close_minor = prevCloseMinor;
          } else if (
            row.price_as_of !== null &&
            latestDate !== null &&
            row.price_as_of < latestDate &&
            row.price_minor !== null
          ) {
            // No older mfapi session exists: roll forward like the fallback path.
            patch.prev_close_minor = row.price_minor;
          }
          if (!priceSame) {
            patch.price_minor = latestNav;
            patch.price_as_of = latestDate;
            patch.price_source = 'amfi'; // both feeds are AMFI-sourced
          }
          continue;
        }
        // Graceful fallback: NAVAll.txt snapshot (rounding already applied in
        // navStringToMinor) + roll price_minor -> prev_close_minor only when
        // price_as_of strictly advances.
        const asOfDate = entry.date ?? row.price_as_of;
        if (row.price_minor === entry.navMinor && row.price_as_of === asOfDate) {
          continue;
        }
        // Only move forward in time: never downgrade a newer snapshot.
        if (
          row.price_as_of !== null &&
          asOfDate !== null &&
          row.price_as_of > asOfDate &&
          row.price_minor !== null
        ) {
          continue;
        }
        const patch = touch(row);
        // Roll the stored price forward as the previous close ONLY when the
        // feed date strictly advanced; same-day re-refreshes leave it untouched.
        if (
          row.price_as_of !== null &&
          asOfDate !== null &&
          row.price_as_of < asOfDate &&
          row.price_minor !== null
        ) {
          patch.prev_close_minor = row.price_minor;
        }
        patch.price_minor = entry.navMinor;
        patch.price_as_of = asOfDate;
        patch.price_source = 'amfi';
      }
    } catch (err) {
      errors.push(`AMFI: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // --- Stocks: deterministic ISIN -> ticker, then Yahoo quotes (4 concurrent) -
  const stockRows = rows.filter((r) => r.asset_class === 'stock');
  // ONE fetch of NSE's equity master for the whole request, cached 24h in
  // module memory (lib/investments/livePrices.ts) -> zero per-stock lookups.
  let nseMaster = new Map<string, string>();
  if (stockRows.length > 0) {
    try {
      nseMaster = (await fetchNseEquitySymbols()).symbols;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  const resolved = await mapLimit(stockRows, 4, async (row) => {
    // 1. cached ticker -> 2. curated override -> 3. NSE equity master (O(1)) ->
    // 4. Yahoo search on the ISIN -> 5. Yahoo search on the cleaned name, then
    // on the name with Ltd/Limited/India stripped. Whatever 2-5 produce is
    // persisted below so the next refresh skips the lookups entirely.
    let symbol = isNseSymbol(row.symbol) ? String(row.symbol).trim() : null;
    if (!symbol) symbol = symbolOverride(row.instrument_key);
    if (!symbol) {
      symbol = nseMaster.get(String(row.instrument_key).trim().toUpperCase()) ?? null;
    }
    if (!symbol) symbol = await searchNseSymbol(row.instrument_key);
    const cleaned = cleanStockName(row.name);
    if (!symbol) symbol = await searchNseSymbol(cleaned);
    if (!symbol) symbol = await searchNseSymbol(stripLegalSuffix(cleaned));
    if (!symbol) return { row, symbol: null, quote: null, error: null as string | null };
    const { quote, error } = await fetchYahooQuote(symbol);
    return { row, symbol, quote, error };
  });

  let yahooAsOf: string | null = null;
  for (const item of resolved) {
    const { row, symbol, quote, error } = item;
    if (!symbol) {
      unresolved.push({
        instrument_key: row.instrument_key,
        name: row.name,
        asset_class: row.asset_class,
        reason: 'no NSE ticker found',
      });
      continue;
    }
    if (symbol !== row.symbol) {
      resolvedSymbols.push({ instrument_key: row.instrument_key, symbol });
      // Persist the ticker even when the price is unchanged, so the next
      // refresh never re-resolves it.
      touch(row).symbol = symbol;
    }
    if (!quote) {
      if (error !== null) errors.push(`${row.name}: ${error}`);
      unresolved.push({
        instrument_key: row.instrument_key,
        name: row.name,
        asset_class: row.asset_class,
        reason: `Yahoo quote failed for ${symbol}`,
      });
      continue;
    }
    if (quote.asOf !== null && (yahooAsOf === null || quote.asOf > yahooAsOf)) {
      yahooAsOf = quote.asOf;
    }
    const asOfDate = quote.asOf ?? row.price_as_of;
    // A row is `unchanged` only when price, session date AND prev close are
    // all already current. A stale prev_close (e.g. written from the wrong
    // bar after a weekend) still triggers a heal-only write below, so the
    // Overview 1-Day change lights up on weekends when the close is identical.
    const priceSame = row.price_minor === quote.priceMinor && row.price_as_of === asOfDate;
    const prevCloseCurrent =
      quote.prevCloseMinor === null || row.prev_close_minor === quote.prevCloseMinor;
    if (priceSame && prevCloseCurrent) {
      continue;
    }
    // Same time guard as the AMFI path: never overwrite a newer snapshot with
    // an older-dated quote.
    if (
      row.price_as_of !== null &&
      asOfDate !== null &&
      row.price_as_of > asOfDate &&
      row.price_minor !== null
    ) {
      continue;
    }
    const patch = touch(row);
    if (priceSame) {
      // Price + date already current: heal the stale/missing prev_close ONLY
      // (prevCloseCurrent is false here, so the quote always supplies it).
      patch.prev_close_minor = quote.prevCloseMinor;
      continue;
    }
    if (quote.prevCloseMinor !== null) patch.prev_close_minor = quote.prevCloseMinor;
    patch.price_minor = quote.priceMinor;
    patch.price_as_of = asOfDate;
    patch.price_source = 'yahoo';
  }

  // --- NPS: ONE npsnav.in request, matched on the PFRDA scheme code ---------
  // `symbol` holds the PFRDA Scheme ID (e.g. SM008001) written by the NPS
  // holdings parser; a name match is the fallback for rows uploaded before
  // `symbol` existed. A miss leaves the stored snapshot alone (unresolved).
  const npsRows = rows.filter((r) => r.asset_class === 'nps');
  let npsAsOf: string | null = null;
  if (npsRows.length > 0) {
    try {
      const index = await fetchNpsLatestNav();
      npsAsOf = index.asOf;
      for (const row of npsRows) {
        const code = row.symbol ? String(row.symbol).trim().toUpperCase() : null;
        const entry =
          (code ? index.bySchemeId.get(code) ?? null : null) ??
          index.byName.get(normalizeSchemeName(row.name)) ??
          null;
        if (!entry) {
          unresolved.push({
            instrument_key: row.instrument_key,
            name: row.name,
            asset_class: row.asset_class,
            reason: 'scheme not in the NPS NAV feed',
          });
          continue;
        }
        const asOfDate = entry.date ?? row.price_as_of;
        if (row.price_minor === entry.navMinor && row.price_as_of === asOfDate) {
          continue;
        }
        // Same time guard as the other feeds: never downgrade a newer snapshot.
        if (
          row.price_as_of !== null &&
          asOfDate !== null &&
          row.price_as_of > asOfDate &&
          row.price_minor !== null
        ) {
          continue;
        }
        const patch = touch(row);
        // Same roll-forward rule as AMFI: only when the feed date advanced.
        if (
          row.price_as_of !== null &&
          asOfDate !== null &&
          row.price_as_of < asOfDate &&
          row.price_minor !== null
        ) {
          patch.prev_close_minor = row.price_minor;
        }
        patch.price_minor = entry.navMinor;
        patch.price_as_of = asOfDate;
        patch.price_source = 'npsnav';
        if (entry.schemeId && entry.schemeId !== row.symbol) {
          // Persist the scheme code so the next refresh takes the fast path.
          patch.symbol = entry.schemeId;
        }
      }
    } catch (err) {
      errors.push(`NPS: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // --- SGBs: untouched by design (owner decision 3) -------------------------
  // Left on their stored snapshot price; counted as `unchanged` in the tally
  // below and reported here as `skipped`.
  const skipped = rows.filter((r) => r.asset_class === 'sgb').length;

  const stampedAt = new Date().toISOString();
  const writtenIds = new Set<number>();
  await mapLimit([...patchById.values()], 5, async (write) => {
    const patch: Record<string, unknown> = { updated_at: stampedAt };
    if (write.symbol !== undefined) patch.symbol = write.symbol;
    if (write.price_minor !== undefined) {
      patch.price_minor = write.price_minor;
      patch.price_as_of = write.price_as_of ?? null;
      patch.price_source = write.price_source ?? 'yahoo';
    }
    if (write.prev_close_minor !== undefined) {
      patch.prev_close_minor = write.prev_close_minor;
    }
    const { error } = await sb.from('investment_holdings').update(patch).eq('id', write.id);
    if (error) errors.push(`${write.name}: ${error.message}`);
    else writtenIds.add(write.id);
  });

  // --- Tally: every holding lands in exactly one bucket ----------------------
  // unresolved (no ticker, or quote failed) is excluded from the other two so a
  // row whose ticker was resolved but whose price could not be fetched is not
  // counted twice. A resolved ticker alone still counts as `updated`.
  const unresolvedIds = new Set(unresolved.map((u) => String(u.instrument_key)));
  let updated = 0;
  let unchanged = 0;
  for (const row of rows) {
    // SGBs are priced from their stored snapshot, so they can never be
    // `unresolved` — an amber warning banner must not be raised for them. This
    // also keeps the buckets disjoint even when an SGB shares an instrument_key
    // with an unresolved stock.
    if (row.asset_class === 'sgb') {
      unchanged += 1;
      continue;
    }
    if (unresolvedIds.has(String(row.instrument_key))) continue;
    if (writtenIds.has(row.id)) updated += 1;
    else unchanged += 1;
  }

  const result: RefreshResult = {
    ok: errors.length === 0,
    owner,
    updated,
    unchanged,
    unresolved,
    resolvedSymbols,
    skipped,
    priceAsOf: { amfi: amfiAsOf, yahoo: yahooAsOf, nps: npsAsOf },
    refreshedAt: stampedAt,
    errors,
  };
  return NextResponse.json(result);
}