/**
 * Pure dividend aggregation (feat/dividend-views, Step 1).
 *
 * No Supabase, no React, no clock reads: every function is plain row math
 * over InvestmentTransactionRow[]. Dividend rows are `txn_type === 'dividend'`;
 * the DB sign convention keeps dividends positive inflows (see
 * components/investments/HoldingTxnDrawer.tsx "DB sign convention"), so totals
 * are straight `amount_minor` sums.
 *
 * FY / date helpers are REUSED, never re-implemented: `getIndianFY` (Apr–Mar
 * FY label) and `addMonthsISO` (leap/DST-safe UTC month arithmetic) both live
 * in lib/investments/taxEngine.ts.
 */
import type { InvestmentTransactionRow } from '@/lib/investments/types';
import { addMonthsISO, getIndianFY } from '@/lib/investments/taxEngine';

export { getIndianFY };

/** Dividend rows only, in input order. */
function dividendRows(txns: InvestmentTransactionRow[]): InvestmentTransactionRow[] {
  return txns.filter((t) => t.txn_type === 'dividend');
}

export interface DividendSummary {
  /** Lifetime dividend total in paise (0 when none). */
  totalMinor: number;
  /** Dividends on/after `nowIso − 12 months` in paise; null when no reference
   *  date was given (callers pass the mounted `useToday()` value — todayISO()
   *  is never called during render). */
  trailing12mMinor: number | null;
  /** Number of dividend rows. */
  count: number;
}

/**
 * Lifetime + trailing-12M dividend totals for one scope (an owner slug's rows
 * or every row for the Family card). `nowIso` (YYYY-MM-DD) anchors the 12-month
 * cutoff via leap-safe `addMonthsISO(nowIso, -12)`; omit/null it and
 * `trailing12mMinor` is null (render "—").
 */
export function summarizeDividends(
  txns: InvestmentTransactionRow[],
  nowIso?: string | null,
): DividendSummary {
  const divs = dividendRows(txns);
  let totalMinor = 0;
  for (const d of divs) totalMinor += d.amount_minor;

  const cutoff = nowIso ? addMonthsISO(nowIso, -12) : '';
  let trailing12mMinor: number | null = null;
  if (cutoff !== '') {
    let t = 0;
    for (const d of divs) {
      if (d.txn_date >= cutoff) t += d.amount_minor;
    }
    trailing12mMinor = t;
  }

  return { totalMinor, trailing12mMinor, count: divs.length };
}

export interface DividendFYGroup {
  fy: string;
  totalMinor: number;
  count: number;
  /** owner slug → dividend paise within this FY (owners sorted by total desc). */
  byOwner: Record<string, number>;
}

/**
 * Dividend totals per Indian FY (Apr–Mar), newest FY first. Rows with an
 * invalid `txn_date` (no attributable FY) are skipped.
 */
export function groupDividendsByFY(txns: InvestmentTransactionRow[]): DividendFYGroup[] {
  const map = new Map<string, { totalMinor: number; count: number; byOwner: Map<string, number> }>();
  for (const d of dividendRows(txns)) {
    const fy = getIndianFY(d.txn_date);
    if (fy === '') continue;
    let g = map.get(fy);
    if (!g) {
      g = { totalMinor: 0, count: 0, byOwner: new Map() };
      map.set(fy, g);
    }
    g.totalMinor += d.amount_minor;
    g.count += 1;
    g.byOwner.set(d.portfolio_owner, (g.byOwner.get(d.portfolio_owner) ?? 0) + d.amount_minor);
  }
  return Array.from(map.entries())
    .sort((a, b) => b[0].localeCompare(a[0])) // 'FY 2026-27' > 'FY 2025-26'
    .map(([fy, g]) => ({
      fy,
      totalMinor: g.totalMinor,
      count: g.count,
      byOwner: Object.fromEntries(
        Array.from(g.byOwner.entries()).sort((a, b) => b[1] - a[1]),
      ),
    }));
}

export interface DividendOwnerGroup {
  owner: string;
  totalMinor: number;
  count: number;
}

/** Per-owner dividend totals, sorted by `totalMinor` desc. */
export function groupDividendsByOwner(txns: InvestmentTransactionRow[]): DividendOwnerGroup[] {
  const map = new Map<string, DividendOwnerGroup>();
  for (const d of dividendRows(txns)) {
    let g = map.get(d.portfolio_owner);
    if (!g) {
      g = { owner: d.portfolio_owner, totalMinor: 0, count: 0 };
      map.set(d.portfolio_owner, g);
    }
    g.totalMinor += d.amount_minor;
    g.count += 1;
  }
  return Array.from(map.values()).sort((a, b) => b.totalMinor - a.totalMinor);
}

export interface DividendStockGroup {
  instrumentKey: string;
  /** Display name from the newest dividend row carrying one; falls back to
   *  `instrumentKey` when every row has a null/empty name. */
  name: string;
  totalMinor: number;
  count: number;
  /** Latest `txn_date` among this instrument's dividends (YYYY-MM-DD). */
  lastDate: string;
  /** Distinct owner slugs with a dividend in this instrument, sorted. */
  owners: string[];
}

/**
 * Dividend totals grouped by `instrument_key`, sorted by `totalMinor` desc.
 */
export function groupDividendsByStock(txns: InvestmentTransactionRow[]): DividendStockGroup[] {
  interface Acc {
    instrumentKey: string;
    name: string | null;
    nameDate: string;
    totalMinor: number;
    count: number;
    lastDate: string;
    owners: Set<string>;
  }
  const map = new Map<string, Acc>();
  for (const d of dividendRows(txns)) {
    let g = map.get(d.instrument_key);
    if (!g) {
      g = {
        instrumentKey: d.instrument_key,
        name: null,
        nameDate: '',
        totalMinor: 0,
        count: 0,
        lastDate: '',
        owners: new Set(),
      };
      map.set(d.instrument_key, g);
    }
    g.totalMinor += d.amount_minor;
    g.count += 1;
    if (d.txn_date > g.lastDate) g.lastDate = d.txn_date;
    // Newest row that actually carries a name wins (rows arrive unsorted).
    if (d.name !== null && d.name !== '' && d.txn_date >= g.nameDate) {
      g.name = d.name;
      g.nameDate = d.txn_date;
    }
    g.owners.add(d.portfolio_owner);
  }
  return Array.from(map.values())
    .map((g) => ({
      instrumentKey: g.instrumentKey,
      name: g.name ?? g.instrumentKey,
      totalMinor: g.totalMinor,
      count: g.count,
      lastDate: g.lastDate,
      owners: Array.from(g.owners).sort(),
    }))
    .sort((a, b) => b.totalMinor - a.totalMinor);
}