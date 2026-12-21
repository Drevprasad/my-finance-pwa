/**
 * Pure metrics for the Daily Pulse & Overview UI (Part 1 of 2).
 * No React, no Supabase, no side effects — every function here is a pure
 * computation over the row shapes in `lib/investments/types.ts`.
 */

import type { InvestmentHoldingRow, InvestmentTransactionRow } from './types';

// ---------------------------------------------------------------------------
// 1. Day change (vs. previous session close)
// ---------------------------------------------------------------------------

export interface DayChangeResult {
  /** Sum of (price_minor - prev_close_minor) * units over priced holdings, in paise. */
  dayChangeMinor: number;
  /** Day change as a percentage of the summed prev_close_minor * units base. */
  dayChangePct: number;
  /** Holdings that have BOTH price_minor > 0 and prev_close_minor > 0. */
  pricedCount: number;
  /** Total holdings considered (denominator for UI coverage). */
  totalCount: number;
}

export function computeDayChange(holdings: InvestmentHoldingRow[]): DayChangeResult {
  let dayChangeMinor = 0;
  let baseMinor = 0;
  let pricedCount = 0;
  for (const row of holdings) {
    const price = row.price_minor ?? 0;
    const prev = row.prev_close_minor ?? 0;
    if (price > 0 && prev > 0) {
      pricedCount += 1;
      dayChangeMinor += (price - prev) * row.units;
      baseMinor += prev * row.units;
    }
  }
  const dayChangePct = baseMinor > 0 ? (dayChangeMinor / baseMinor) * 100 : 0;
  return { dayChangeMinor, dayChangePct, pricedCount, totalCount: holdings.length };
}

// ---------------------------------------------------------------------------
// 2. Asset mix (Equity / Debt / Gold)
// ---------------------------------------------------------------------------

export interface AssetMixSlice {
  label: 'Equity' | 'Debt' | 'Gold';
  minor: number;
  /** Percentage of totalMinor (0 when totalMinor is 0). */
  pct: number;
}

export interface AssetMixResult {
  equityMinor: number;
  debtMinor: number;
  goldMinor: number;
  totalMinor: number;
  slices: AssetMixSlice[];
}

/** Market value of a holding in paise (units * stored price). */
function marketValueMinor(row: InvestmentHoldingRow): number {
  const price = row.price_minor ?? 0;
  return row.units * price;
}

/**
 * Classify one holding. `sgb` or GOLD-name rows are Gold; NPS scheme letters
 * map E -> Equity, C/G -> Debt (fallback Equity); MF categories/names decide
 * Debt vs Gold vs Equity; stocks/ETFs/equities are Equity.
 */
export function classifyAsset(row: InvestmentHoldingRow): 'Equity' | 'Debt' | 'Gold' {
  const name = String(row.name ?? '').toUpperCase();
  const symbol = String(row.symbol ?? '').toUpperCase();
  const assetClass = String(row.asset_class ?? '');

  if (assetClass === 'sgb' || name.includes('GOLD') || symbol.includes('GOLD') || name.includes('GOLDBEES')) {
    return 'Gold';
  }

  if (assetClass === 'nps') {
    if (name.includes('SCHEME E') || name.includes('EQUITY')) return 'Equity';
    if (name.includes('SCHEME C') || name.includes('SCHEME G')) return 'Debt';
    return 'Equity';
  }

  if (assetClass === 'mf') {
    const haystack = `${String(row.category ?? '')} ${row.name ?? ''}`.toUpperCase();
    const debtKeywords = [
      'LIQUID',
      'DEBT',
      'GILT',
      'BOND',
      'ARBITRAGE',
      'MONEY MARKET',
      'ULTRA SHORT',
      'SHORT DURATION',
    ];
    if (debtKeywords.some((k) => haystack.includes(k))) return 'Debt';
    if (haystack.includes('GOLD')) return 'Gold';
    return 'Equity';
  }

  // stock / etf / equity (and anything else) -> Equity
  return 'Equity';
}

export function computeAssetMix(holdings: InvestmentHoldingRow[]): AssetMixResult {
  let equityMinor = 0;
  let debtMinor = 0;
  let goldMinor = 0;
  for (const row of holdings) {
    const value = marketValueMinor(row);
    const bucket = classifyAsset(row);
    if (bucket === 'Equity') equityMinor += value;
    else if (bucket === 'Debt') debtMinor += value;
    else goldMinor += value;
  }
  const totalMinor = equityMinor + debtMinor + goldMinor;
  const pct = (minor: number) => (totalMinor > 0 ? (minor / totalMinor) * 100 : 0);
  return {
    equityMinor,
    debtMinor,
    goldMinor,
    totalMinor,
    slices: [
      { label: 'Equity', minor: equityMinor, pct: pct(equityMinor) },
      { label: 'Debt', minor: debtMinor, pct: pct(debtMinor) },
      { label: 'Gold', minor: goldMinor, pct: pct(goldMinor) },
    ],
  };
}

// ---------------------------------------------------------------------------
// 3. Passive income (dividends + interest), trailing 365 days
// ---------------------------------------------------------------------------

export interface PassiveIncomeResult {
  /** Total inflow in paise (dividendMinor + interestMinor). */
  totalMinor: number;
  dividendMinor: number;
  interestMinor: number;
  /** Number of dividend/interest transactions counted. */
  count: number;
}

/**
 * Minimal transaction shape this metric needs. `txn_type` is widened to
 * `string` so the 'interest' literal from the spec can be compared even though
 * `VrTxnType` (which mirrors the DB CHECK) does not include it — the UI maps
 * Interest -> 'dividend' today (HoldingTxnModal), so both are accepted here.
 * `InvestmentTransactionRow` is assignable to this shape.
 */
export type PassiveIncomeTxn = Pick<
  InvestmentTransactionRow,
  'txn_date' | 'amount_minor'
> & { txn_type: string };

/** UTC-safe "YYYY-MM-DD minus N days" (mirrors lib/dates.ts arithmetic style). */
function subtractDaysISO(iso: string, days: number): string {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms - days * 24 * 60 * 60 * 1000);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate(),
  ).padStart(2, '0')}`;
}

export function computePassiveIncome12M(
  transactions: PassiveIncomeTxn[],
  asOfDate: Date = new Date(),
): PassiveIncomeResult {
  const iso = toISOUTC(asOfDate);
  const cutoff = subtractDaysISO(iso, 365);
  let totalMinor = 0;
  let dividendMinor = 0;
  let interestMinor = 0;
  let count = 0;
  for (const txn of transactions) {
    if (txn.txn_type !== 'dividend' && txn.txn_type !== 'interest') continue;
    if (txn.txn_date < cutoff) continue; // ISO strings compare chronologically
    count += 1;
    totalMinor += txn.amount_minor;
    if (txn.txn_type === 'dividend') dividendMinor += txn.amount_minor;
    else interestMinor += txn.amount_minor;
  }
  return { totalMinor, dividendMinor, interestMinor, count };
}

function toISOUTC(d: Date): string {
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate(),
  ).padStart(2, '0')}`;
}