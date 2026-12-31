/**
 * Pure-TS benchmark (XIRR vs. index) + PME engine for the Benchmark tab.
 * No React, no Supabase, no network — inputs are row shapes from
 * `lib/investments/types.ts` plus daily closes from the benchmark API route.
 *
 * Conventions mirror the rest of the feature:
 *  - money is signed integer paise (`amount_minor`: outflow negative, inflow positive),
 *  - dates are YYYY-MM-DD strings compared chronologically (ISO strings),
 *  - XIRR flows come straight from `./xirr` (buys negative, sells/dividends positive,
 *    terminal market value / terminal PME value positive).
 */

import { classifyAsset } from './overviewMetrics';
import {
  aggregateXirrMinor,
  holdingsXirrBy,
  holdingXirrKey,
  pricedMarketMinor,
  xirrOf,
  type XirrFlow,
} from './xirr';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from './types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Whitelisted benchmark symbols accepted by app/api/investments/benchmark. */
export type BenchmarkSymbol = '^NSEI' | '^BSESN' | 'NIFTYBEES.NS';

/** Default order used for the whitelist, route defaults and primary selection. */
export const BENCHMARK_SYMBOLS: readonly BenchmarkSymbol[] = ['^NSEI', '^BSESN', 'NIFTYBEES.NS'];

export function isBenchmarkSymbol(value: string): value is BenchmarkSymbol {
  return (BENCHMARK_SYMBOLS as readonly string[]).includes(value);
}

export interface BenchmarkPoint {
  date: string; // YYYY-MM-DD, ascending, deduplicated
  close: number; // rupees as a plain number (index points or ETF price)
}

export interface BenchmarkSeries {
  symbol: BenchmarkSymbol;
  label: string;
  /** True for investable proxies (NIFTYBEES.NS ETF) vs. pure indices. */
  isTriProxy: boolean;
  points: BenchmarkPoint[];
  error?: string;
}

/** Shape returned by the benchmark API route (partial: failing symbols carry error). */
export type BenchmarkSeriesMap = Partial<Record<BenchmarkSymbol, BenchmarkSeries>>;

/**
 * Top scope pills: all equity-classified holdings, stocks only, mutual funds
 * only, or everything (incl. SGBs/NPS). `stocks`/`mutual_funds` filter on the
 * raw `asset_class`; `all_equity` mirrors the old equity-only scope (non-NPS,
 * classifyAsset === 'Equity').
 */
export type BenchmarkScope = 'all_equity' | 'stocks' | 'mutual_funds' | 'all_assets';

export interface BenchmarkComparisonOptions {
  scope: BenchmarkScope;
  /** YYYY-MM-DD "today" — set post-mount in client state for hydration safety. */
  today: string;
}

export interface BenchmarkResult {
  symbol: BenchmarkSymbol;
  label: string;
  isTriProxy: boolean;
  /** Virtual portfolio value at the benchmark's latest close (+ accumulated cash). */
  terminalValueMinor: number;
  benchmarkXirr: number | null;
  /** portfolioXirr - benchmarkXirr (fraction, e.g. 0.03 = +3% p.a.). */
  alpha: number | null;
  /** Clean priced market value (excl. incomplete-history owners) -
   * terminalValueMinor; both sides of the comparison exclude the same owners. */
  wealthDiffMinor: number;
  latestDate: string | null;
  skippedCount: number;
}

export interface BenchmarkTimelinePoint {
  /** YYYY-MM-DD: a month-end sample, plus one final point at `today`. */
  date: string;
  /** Cumulative net invested at that date (outflow magnitude minus inflows). */
  netInvestedMinor: number;
  /** Virtual benchmark portfolio value at that date's close (+ cash). */
  benchmarkValueMinor: number;
}

export interface HoldingAlpha {
  portfolioOwner: string;
  instrumentKey: string;
  name: string;
  assetClass: string;
  marketValueMinor: number;
  /** True cost basis (paise): the holding's `purchase_cost_minor` /
   * `avg_cost_minor × units` when available, else the net of its exact cash
   * flows (outflow magnitudes minus inflows — negative only when cumulative
   * inflows exceed outflows). */
  investedMinor: number;
  heldDays: number;
  holdingXirr: number | null;
  /** PME XIRR over this holding's exact-dated cash flows vs. the primary benchmark. */
  benchmarkXirr: number | null;
  /** Virtual benchmark terminal value of this holding's cash flows (paise);
   * null when the primary benchmark has no usable points. */
  pmeValueMinor: number | null;
  /** marketValueMinor - pmeValueMinor (rupee alpha); null with pmeValueMinor. */
  alphaRupeeMinor: number | null;
  /** holdingXirr - benchmarkXirr; null when either side is unsolvable. */
  alpha: number | null;
}

/**
 * Family-consolidated view of every owner row sharing one `instrument_key`
 * (e.g. a flexi-cap fund held by three family members). Parent aggregates sum
 * the member rupee figures; XIRR figures are recomputed on the POOLED cash
 * flows across owners (not averaged).
 */
export interface HoldingAlphaGroup {
  instrumentKey: string;
  /** Name of the largest-value member (deterministic across owners). */
  name: string;
  assetClass: string;
  /** Member rows sorted by market value descending. */
  owners: HoldingAlpha[];
  ownerCount: number;
  marketValueMinor: number;
  investedMinor: number;
  /** marketValueMinor - investedMinor (sums of members' true cost bases). */
  actualGainMinor: number;
  /** Oldest member holding age (max heldDays). */
  heldDays: number;
  /** Pooled cash-flow XIRR across all owners (null when unsolvable). */
  holdingXirr: number | null;
  /** Pooled PME XIRR across all owners on the primary benchmark. */
  benchmarkXirr: number | null;
  /** Pooled holdingXirr - benchmarkXirr; null when either side is unsolvable. */
  alpha: number | null;
  /** Sum of member alphaRupeeMinor; null when any member lacks a PME value. */
  alphaRupeeMinor: number | null;
}

/**
 * Per-owner rollup for the Family view: one row per `portfolio_owner` with
 * holdings or cash flows in the active scope. Rupee figures are plain
 * per-owner sums; `xirr` is recomputed on that owner's pooled exact cash
 * flows and `benchmarkXirr` is the PME XIRR on the same flows against the
 * primary benchmark — never an average of per-holding rates.
 */
export interface OwnerBenchmarkRollup {
  /** Raw portfolio_owner id — matches the owner dropdown values. */
  owner: string;
  holdingCount: number;
  currentValueMinor: number;
  /** True cost basis: holdings' `purchase_cost_minor` / `avg_cost_minor × units`
   * when available, else the net of the owner's dated transactions (paise). */
  investedMinor: number;
  /** currentValueMinor - investedMinor. */
  gainMinor: number;
  /** Pooled exact-cashflow XIRR across all of this owner's scoped flows;
   * null when the history is incomplete or non-convergent. */
  xirr: number | null;
  /** PME XIRR on this owner's exact cash flows vs. the primary benchmark;
   * null for incomplete-history owners (never a bogus rate). */
  benchmarkXirr: number | null;
  /** Virtual benchmark terminal value of this owner's cash flows (paise);
   * null when the primary benchmark has no usable points or the history is
   * incomplete. */
  pmeValueMinor: number | null;
  /** currentValueMinor - pmeValueMinor; null with pmeValueMinor — including
   * incomplete-history owners, whose rupee alpha would be bogus. */
  alphaRupeeMinor: number | null;
  /** xirr - benchmarkXirr; null when either side is unsolvable. */
  alphaPct: number | null;
}

export interface BenchmarkComparison {
  scope: BenchmarkScope;
  portfolioXirr: number | null;
  /** Net invested: sum of outflow magnitudes minus sum of inflows (paise, >= 0). */
  netInvestedMinor: number;
  marketValueMinor: number;
  /** Txns skipped because no benchmark close exists on/before their date. */
  skippedTxnCount: number;
  /** First symbol (in BENCHMARK_SYMBOLS order) with usable points. */
  primarySymbol: BenchmarkSymbol | null;
  benchmarks: BenchmarkResult[];
  /** Month-end sampled timeline for the primary benchmark (empty when none). */
  timeline: BenchmarkTimelinePoint[];
  /** Holdings held > 365 days, sorted by alpha ascending (laggards first). */
  holdingAlphas: HoldingAlpha[];
  /** holdingAlphas consolidated by instrument_key across owners (Family view);
   * ownerCount === 1 groups render as plain flat rows. Same alpha-ascending
   * default order. */
  instrumentGroups: HoldingAlphaGroup[];
  /** Per-owner rollups (Family view): one row per owner with holdings or cash
   * flows in the active scope, sorted by currentValueMinor descending. */
  ownerRollups: OwnerBenchmarkRollup[];
  /** Owners dropped from the pooled XIRR / PME / alpha metrics because their
   * own dated history is incomplete or non-convergent (same null-test as
   * `pooledXirrMinor` in xirr.ts). Their rupee figures still count in totals;
   * the UI captions them in a muted footnote. */
  excludedOwnersFromXirr: string[];
}

// ---------------------------------------------------------------------------
// Close lookup
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

/**
 * Binary search for the closest close on or before `isoDate` (points must be
 * ascending/deduplicated). When `isoDate` is before the series start, fall back
 * to the earliest point within 7 days after it; otherwise null.
 */
export function lookupCloseOnOrBefore(points: BenchmarkPoint[], isoDate: string): number | null {
  if (points.length === 0) return null;
  let lo = 0;
  let hi = points.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].date <= isoDate) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (ans >= 0) return points[ans].close;
  // isoDate is before the first point: allow the earliest close within 7 days.
  const first = points[0];
  const gapDays = Math.round((Date.parse(first.date) - Date.parse(isoDate)) / DAY_MS);
  return gapDays >= 0 && gapDays <= 7 ? first.close : null;
}

// ---------------------------------------------------------------------------
// Scope filtering
// ---------------------------------------------------------------------------

interface ScopedInputs {
  holdings: InvestmentHoldingRow[];
  txns: InvestmentTransactionRow[];
}

/**
 * Scope filtering: `all_equity` keeps Equity-classified, non-NPS holdings; the
 * stock/mutual-fund scopes keep holdings whose raw `asset_class` matches; and
 * `all_assets` keeps everything. In every case the transactions are narrowed to
 * those matching the kept holdings (owner + instrument_key).
 */
function scopeInputs(
  holdings: InvestmentHoldingRow[],
  txns: InvestmentTransactionRow[],
  scope: BenchmarkScope,
): ScopedInputs {
  if (scope === 'all_assets') return { holdings, txns };
  let kept: InvestmentHoldingRow[];
  if (scope === 'all_equity') {
    kept = holdings.filter((h) => h.asset_class !== 'nps' && classifyAsset(h) === 'Equity');
  } else if (scope === 'stocks') {
    kept = holdings.filter((h) => h.asset_class === 'stock');
  } else {
    kept = holdings.filter((h) => h.asset_class === 'mf');
  }
  const keys = new Set(kept.map((h) => `${h.portfolio_owner}|${h.instrument_key}`));
  return {
    holdings: kept,
    txns: txns.filter((t) => keys.has(`${t.portfolio_owner}|${t.instrument_key}`)),
  };
}

/** Non-zero, date-ascending cash flows (DB signing: outflow negative, inflow positive). */
function cashFlowsOf(txns: InvestmentTransactionRow[]): XirrFlow[] {
  return txns
    .filter((t) => t.amount_minor !== 0)
    .map((t) => ({ date: t.txn_date, amountMinor: t.amount_minor }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// ---------------------------------------------------------------------------
// PME simulation
// ---------------------------------------------------------------------------

interface PmeResult {
  terminalValueMinor: number;
  latestDate: string;
  benchmarkXirr: number | null;
  skippedCount: number;
}

/**
 * Public Market Equivalent: every outflow buys virtual units at the close on
 * (or before) the txn date; every inflow redeems virtual units, capping units
 * at 0 and banking the excess into virtualCashMinor. Terminal value =
 * units * latest close + cash, dated the benchmark's latest point.
 * Returns null when the benchmark has no usable points.
 */
function simulatePme(flows: XirrFlow[], points: BenchmarkPoint[]): PmeResult | null {
  if (points.length === 0) return null;
  let units = 0;
  let cashMinor = 0;
  let skippedCount = 0;
  for (const f of flows) {
    const close = lookupCloseOnOrBefore(points, f.date);
    if (close === null || close <= 0) {
      skippedCount += 1;
      continue;
    }
    if (f.amountMinor < 0) {
      units += Math.abs(f.amountMinor) / close;
    } else {
      const holdingsValueMinor = units * close;
      const redeemMinor = Math.min(f.amountMinor, Math.round(holdingsValueMinor));
      units -= redeemMinor / close;
      if (units < 1e-9) units = 0;
      cashMinor += f.amountMinor - redeemMinor;
    }
  }
  const latest = points[points.length - 1];
  const terminalValueMinor = Math.round(units * latest.close) + cashMinor;
  const benchmarkXirr = xirrOf([
    ...flows,
    { date: latest.date, amountMinor: terminalValueMinor },
  ]);
  return { terminalValueMinor, latestDate: latest.date, benchmarkXirr, skippedCount };
}

// ---------------------------------------------------------------------------
// Timeline (month-end samples of the primary benchmark)
// ---------------------------------------------------------------------------

function monthEndISO(year: number, month0: number): string {
  // Day 0 of the NEXT month minus one day == last day of this month (UTC-safe).
  const d = new Date(Date.UTC(year, month0 + 1, 0));
  return d.toISOString().slice(0, 10);
}

function buildTimeline(
  flows: XirrFlow[],
  points: BenchmarkPoint[],
  today: string,
): BenchmarkTimelinePoint[] {
  if (flows.length === 0 || points.length === 0) return [];
  const start = flows[0].date < points[0].date ? flows[0].date : points[0].date;
  const end = today < flows[flows.length - 1].date ? today : flows[flows.length - 1].date;
  if (end < start) return [];

  // Walk month-ends from start's month through end's month, then append `today`.
  const samples: string[] = [];
  let cursor = new Date(Date.parse(`${start.slice(0, 7)}-01T00:00:00Z`));
  const endCursor = new Date(Date.parse(`${end.slice(0, 7)}-01T00:00:00Z`));
  while (cursor <= endCursor) {
    samples.push(monthEndISO(cursor.getUTCFullYear(), cursor.getUTCMonth()));
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }
  if (samples[samples.length - 1] !== today) samples.push(today);

  const timeline: BenchmarkTimelinePoint[] = [];
  let flowIdx = 0;
  let units = 0;
  let cashMinor = 0;
  let netInvestedMinor = 0;
  for (const sampleDate of samples) {
    while (flowIdx < flows.length && flows[flowIdx].date <= sampleDate) {
      const f = flows[flowIdx];
      const close = lookupCloseOnOrBefore(points, f.date);
      if (close !== null && close > 0) {
        if (f.amountMinor < 0) {
          units += Math.abs(f.amountMinor) / close;
          netInvestedMinor += Math.abs(f.amountMinor);
        } else {
          const redeemMinor = Math.min(f.amountMinor, Math.round(units * close));
          units -= redeemMinor / close;
          if (units < 1e-9) units = 0;
          cashMinor += f.amountMinor - redeemMinor;
          netInvestedMinor -= redeemMinor;
        }
      }
      flowIdx += 1;
    }
    const close = lookupCloseOnOrBefore(points, sampleDate);
    if (close === null) continue; // sample before series start — skip the point
    timeline.push({
      date: sampleDate,
      netInvestedMinor: Math.max(0, netInvestedMinor),
      benchmarkValueMinor: Math.round(units * close) + cashMinor,
    });
  }
  return timeline;
}

// ---------------------------------------------------------------------------
// Per-holding alpha
// ---------------------------------------------------------------------------

const DAY7 = 365;

/**
 * True cost basis of one holding: `purchase_cost_minor`, else
 * `avg_cost_minor × units`; null when neither is available. House pattern —
 * mirrors `investedOf` in components/investments/HoldingsBrowser.tsx.
 */
function holdingInvestedMinor(h: InvestmentHoldingRow): number | null {
  if (h.purchase_cost_minor !== null) return h.purchase_cost_minor;
  if (h.avg_cost_minor !== null && h.units > 0) return Math.round(h.avg_cost_minor * h.units);
  return null;
}

function holdingAlphasFor(
  scoped: ScopedInputs,
  points: BenchmarkPoint[],
  today: string,
): HoldingAlpha[] {
  if (points.length === 0) return [];
  const xirrMap = holdingsXirrBy(scoped.txns, scoped.holdings, today);
  const rows: HoldingAlpha[] = [];
  for (const h of scoped.holdings) {
    if (h.units <= 0) continue;
    const own = scoped.txns.filter(
      (t) => t.portfolio_owner === h.portfolio_owner && t.instrument_key === h.instrument_key,
    );
    if (own.length === 0) continue;
    let earliest = own[0].txn_date;
    for (const t of own) if (t.txn_date < earliest) earliest = t.txn_date;
    const heldDays = Math.round((Date.parse(today) - Date.parse(earliest)) / DAY_MS);
    if (heldDays <= DAY7) continue; // only holdings held > 365 days
    const flows = cashFlowsOf(own);
    // True cost basis when the holding carries one; else the net of its exact
    // cash flows (outflow magnitudes minus inflows, paise).
    let investedMinor = 0;
    for (const f of flows) investedMinor -= f.amountMinor;
    investedMinor = holdingInvestedMinor(h) ?? investedMinor;
    const pme = simulatePme(flows, points);
    const holdingXirr = xirrMap.get(holdingXirrKey(h)) ?? null;
    const marketValueMinor = pricedMarketMinor(h) ?? 0;
    const alpha =
      holdingXirr !== null && pme !== null && pme.benchmarkXirr !== null
        ? holdingXirr - pme.benchmarkXirr
        : null;
    // Incomplete-history guard (xirr.ts source of truth): a null holding XIRR
    // means the dated history is incomplete/non-convergent, so the PME XIRR and
    // rupee alpha on the same flows are bogus — never show them.
    const incomplete = holdingXirr === null;
    rows.push({
      portfolioOwner: h.portfolio_owner,
      instrumentKey: h.instrument_key,
      name: h.name,
      assetClass: h.asset_class,
      marketValueMinor,
      investedMinor,
      heldDays,
      holdingXirr,
      benchmarkXirr: incomplete ? null : pme?.benchmarkXirr ?? null,
      pmeValueMinor: incomplete ? null : pme?.terminalValueMinor ?? null,
      alphaRupeeMinor: incomplete || pme === null ? null : marketValueMinor - pme.terminalValueMinor,
      alpha,
    });
  }
  rows.sort((a, b) => {
    if (a.alpha === null && b.alpha === null) return 0;
    if (a.alpha === null) return 1;
    if (b.alpha === null) return -1;
    return a.alpha - b.alpha;
  });
  return rows;
}

/**
 * Consolidate per-owner alpha rows into one row per `instrument_key` (Family
 * view). Parent rupee figures are plain sums; XIRR figures are recomputed on
 * the pooled cash flows of every member (owner + instrument_key), so pooled
 * rates reflect the family's combined entry/exit dates, not an average.
 */
function instrumentGroupsFor(
  rows: HoldingAlpha[],
  scoped: ScopedInputs,
  points: BenchmarkPoint[],
  today: string,
): HoldingAlphaGroup[] {
  if (rows.length === 0) return [];
  const byKey = new Map<string, HoldingAlpha[]>();
  for (const r of rows) {
    const list = byKey.get(r.instrumentKey);
    if (list !== undefined) list.push(r);
    else byKey.set(r.instrumentKey, [r]);
  }
  const groups: HoldingAlphaGroup[] = [];
  for (const [instrumentKey, members] of byKey) {
    members.sort((a, b) => b.marketValueMinor - a.marketValueMinor);
    const keys = new Set(members.map((m) => `${m.portfolioOwner}|${m.instrumentKey}`));
    const memberTxns = scoped.txns.filter((t) => keys.has(`${t.portfolio_owner}|${t.instrument_key}`));
    const memberHoldings = scoped.holdings.filter((h) => keys.has(`${h.portfolio_owner}|${h.instrument_key}`));
    const marketValueMinor = members.reduce((s, m) => s + m.marketValueMinor, 0);
    const investedMinor = members.reduce((s, m) => s + m.investedMinor, 0);
    const heldDays = members.reduce((s, m) => Math.max(s, m.heldDays), 0);
    const holdingXirr = aggregateXirrMinor(memberTxns, memberHoldings, today);
    // Incomplete-history guard: a null pooled XIRR means the members' combined
    // dated history is incomplete/non-convergent — the PME figures on the same
    // flows would be bogus.
    const incomplete = holdingXirr === null;
    const benchmarkXirr = incomplete || points.length === 0
      ? null
      : simulatePme(cashFlowsOf(memberTxns), points)?.benchmarkXirr ?? null;
    const alphaRupeeMinor = incomplete || !members.every((m) => m.alphaRupeeMinor !== null)
      ? null
      : members.reduce((s, m) => s + (m.alphaRupeeMinor ?? 0), 0);
    groups.push({
      instrumentKey,
      name: members[0].name,
      assetClass: members[0].assetClass,
      owners: members,
      ownerCount: members.length,
      marketValueMinor,
      investedMinor,
      actualGainMinor: marketValueMinor - investedMinor,
      heldDays,
      holdingXirr,
      benchmarkXirr,
      alpha:
        holdingXirr !== null && benchmarkXirr !== null ? holdingXirr - benchmarkXirr : null,
      alphaRupeeMinor,
    });
  }
  groups.sort((a, b) => {
    if (a.alpha === null && b.alpha === null) return 0;
    if (a.alpha === null) return 1;
    if (b.alpha === null) return -1;
    return a.alpha - b.alpha;
  });
  return groups;
}

// ---------------------------------------------------------------------------
// Per-owner rollup (Family view)
// ---------------------------------------------------------------------------

/**
 * One rollup row per portfolio_owner with holdings or cash flows in the
 * active scope. Rupee figures are plain per-owner sums (`investedMinor` from
 * the holdings' true cost basis when available, else the net of dated txns).
 *
 * Incomplete-history guard — same source of truth as `pooledXirrMinor`
 * (xirr.ts): an owner whose own pooled XIRR is null (incomplete or
 * non-convergent dated history, e.g. NPS with partial rows) gets
 * `xirr` / `benchmarkXirr` / `alphaPct` / `alphaRupeeMinor` nulled — its
 * rupee figures still count in totals, but its rates and rupee alpha would
 * be bogus. Excluded owner ids are returned for the UI footnote and for the
 * pooled-metric exclusion in `computeBenchmarkComparison`.
 */
function ownerRollupsFor(
  scoped: ScopedInputs,
  points: BenchmarkPoint[],
  today: string,
): { rollups: OwnerBenchmarkRollup[]; excludedOwners: string[] } {
  const ownerSet = new Set<string>();
  for (const h of scoped.holdings) ownerSet.add(h.portfolio_owner);
  for (const t of scoped.txns) ownerSet.add(t.portfolio_owner);
  const rollups: OwnerBenchmarkRollup[] = [];
  const excludedOwners: string[] = [];
  for (const owner of ownerSet) {
    const ownHoldings = scoped.holdings.filter((h) => h.portfolio_owner === owner);
    const ownTxns = scoped.txns.filter((t) => t.portfolio_owner === owner);
    if (ownHoldings.length === 0 && ownTxns.length === 0) continue;
    const currentValueMinor = ownHoldings.reduce((sum, h) => sum + (pricedMarketMinor(h) ?? 0), 0);
    // True cost basis from the holdings when any carries one; else the net of
    // the owner's dated transactions (outflow magnitudes minus inflows).
    let investedMinor = 0;
    let hasCostBasis = false;
    for (const h of ownHoldings) {
      const c = holdingInvestedMinor(h);
      if (c !== null) {
        investedMinor += c;
        hasCostBasis = true;
      }
    }
    if (!hasCostBasis) {
      for (const f of cashFlowsOf(ownTxns)) investedMinor -= f.amountMinor;
    }
    const xirr = aggregateXirrMinor(ownTxns, ownHoldings, today);
    const incomplete = xirr === null;
    if (incomplete) excludedOwners.push(owner);
    // Skip the PME simulation entirely for incomplete-history owners: its
    // terminal value would be built from partial flows.
    const pme = incomplete ? null : simulatePme(cashFlowsOf(ownTxns), points);
    const benchmarkXirr = pme?.benchmarkXirr ?? null;
    rollups.push({
      owner,
      holdingCount: ownHoldings.length,
      currentValueMinor,
      investedMinor,
      gainMinor: currentValueMinor - investedMinor,
      xirr,
      benchmarkXirr: incomplete ? null : benchmarkXirr,
      pmeValueMinor: pme?.terminalValueMinor ?? null,
      alphaRupeeMinor: incomplete || pme === null ? null : currentValueMinor - pme.terminalValueMinor,
      alphaPct: xirr !== null && benchmarkXirr !== null ? xirr - benchmarkXirr : null,
    });
  }
  rollups.sort((a, b) => b.currentValueMinor - a.currentValueMinor);
  return { rollups, excludedOwners };
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Portfolio XIRR + per-benchmark PME comparison + month-end timeline +
 * per-holding alphas + per-owner rollups. Pure: same inputs always give the
 * same output.
 */
export function computeBenchmarkComparison(
  holdings: InvestmentHoldingRow[],
  txns: InvestmentTransactionRow[],
  seriesMap: BenchmarkSeriesMap,
  options: BenchmarkComparisonOptions,
): BenchmarkComparison {
  const { scope, today } = options;
  const scoped = scopeInputs(holdings, txns, scope);

  // Primary benchmark points first: the owner rollups need them, and the
  // incomplete-history owners they identify feed the clean subset below.
  let primarySymbol: BenchmarkSymbol | null = null;
  let primaryPoints: BenchmarkPoint[] = [];
  for (const symbol of BENCHMARK_SYMBOLS) {
    const series = seriesMap[symbol];
    if (series !== undefined && series.points.length > 0) {
      primarySymbol = symbol;
      primaryPoints = series.points;
      break;
    }
  }

  // Owner rollups: they decide which owners have incomplete history and must
  // be dropped from the pooled rate metrics below.
  const { rollups: ownerRollupRows, excludedOwners } = ownerRollupsFor(scoped, primaryPoints, today);

  // Clean subset: rupee totals keep every owner, but pooled XIRR / PME /
  // wealth-diff / timeline metrics exclude incomplete-history owners
  // (same source of truth as pooledXirrMinor in xirr.ts).
  const excludedSet = new Set(excludedOwners);
  const cleanHoldings = scoped.holdings.filter((h) => !excludedSet.has(h.portfolio_owner));
  const cleanTxns = scoped.txns.filter((t) => !excludedSet.has(t.portfolio_owner));
  const flows = cashFlowsOf(cleanTxns);

  let netInvestedMinor = 0;
  for (const f of flows) {
    netInvestedMinor += f.amountMinor < 0 ? Math.abs(f.amountMinor) : -f.amountMinor;
  }
  netInvestedMinor = Math.max(0, netInvestedMinor);

  const marketValueMinor = scoped.holdings.reduce((sum, h) => sum + (pricedMarketMinor(h) ?? 0), 0);
  const cleanMarketValueMinor = cleanHoldings.reduce((sum, h) => sum + (pricedMarketMinor(h) ?? 0), 0);
  const portfolioXirr = aggregateXirrMinor(cleanTxns, cleanHoldings, today);

  const benchmarks: BenchmarkResult[] = [];
  for (const symbol of BENCHMARK_SYMBOLS) {
    const series = seriesMap[symbol];
    if (!series || series.points.length === 0) continue;
    const pme = simulatePme(flows, series.points);
    if (pme === null) continue;
    benchmarks.push({
      symbol,
      label: series.label,
      isTriProxy: series.isTriProxy,
      terminalValueMinor: pme.terminalValueMinor,
      benchmarkXirr: pme.benchmarkXirr,
      alpha:
        portfolioXirr !== null && pme.benchmarkXirr !== null
          ? portfolioXirr - pme.benchmarkXirr
          : null,
      wealthDiffMinor: cleanMarketValueMinor - pme.terminalValueMinor,
      latestDate: pme.latestDate,
      skippedCount: pme.skippedCount,
    });
  }

  const skippedTxnCount = benchmarks.length > 0
    ? Math.max(...benchmarks.map((b) => b.skippedCount))
    : 0;

  const holdingAlphaRows = holdingAlphasFor(scoped, primaryPoints, today);

  return {
    scope,
    portfolioXirr,
    netInvestedMinor,
    marketValueMinor,
    skippedTxnCount,
    primarySymbol,
    benchmarks,
    timeline: buildTimeline(flows, primaryPoints, today),
    holdingAlphas: holdingAlphaRows,
    instrumentGroups: instrumentGroupsFor(holdingAlphaRows, scoped, primaryPoints, today),
    ownerRollups: ownerRollupRows,
    excludedOwnersFromXirr: excludedOwners,
  };
}