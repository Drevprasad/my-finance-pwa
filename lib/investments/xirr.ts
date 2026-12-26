/**
 * Pure-TS XIRR engine for the Live Investment Tracking feature (Phase 3).
 *
 * Cash flows are signed integer paise dated YYYY-MM-DD:
 *  - outflows (buys) negative, inflows (sells / terminal market value) positive.
 * Never returns NaN or Infinity: either a converged rate or null.
 */

import type { InvestmentHoldingRow, InvestmentTransactionRow, VrAssetClass } from './types';

export interface XirrFlow {
  date: string; // YYYY-MM-DD
  amountMinor: number; // signed paise
}

const YEAR_DAYS = 365;
const DAY_MS = 86_400_000;

/** Whole-day distance between two ISO dates (UTC arithmetic; DST-proof). */
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
}

function npvOf(flows: XirrFlow[], baseMs: number, rate: number): number {
  let npv = 0;
  for (const f of flows) {
    const t = (Date.parse(f.date) - baseMs) / DAY_MS / YEAR_DAYS;
    npv += f.amountMinor / Math.pow(1 + rate, t);
  }
  return npv;
}

function npvDerivativeOf(flows: XirrFlow[], baseMs: number, rate: number): number {
  let d = 0;
  for (const f of flows) {
    const t = (Date.parse(f.date) - baseMs) / DAY_MS / YEAR_DAYS;
    d += (-t * f.amountMinor) / Math.pow(1 + rate, t + 1);
  }
  return d;
}

/**
 * XIRR (annualised rate, as a fraction) for a set of dated cash flows,
 * or null when it cannot be solved (no sign change, single date, no convergence).
 */
export function xirrOf(flows: XirrFlow[]): number | null {
  const f = flows.filter((x) => x.amountMinor !== 0);
  if (f.length < 2) return null;
  const hasNeg = f.some((x) => x.amountMinor < 0);
  const hasPos = f.some((x) => x.amountMinor > 0);
  if (!hasNeg || !hasPos) return null;

  let minDate = f[0].date;
  let maxDate = f[0].date;
  for (const x of f) {
    if (x.date < minDate) minDate = x.date;
    if (x.date > maxDate) maxDate = x.date;
  }
  if (maxDate <= minDate) return null;

  const baseMs = Date.parse(minDate);
  const LO = -0.9999;
  const HI = 20;

  // Newton-Raphson from 0.1, clamped to [LO, HI], 100 iterations.
  let r = 0.1;
  for (let i = 0; i < 100; i += 1) {
    const f0 = npvOf(f, baseMs, r);
    const d0 = npvDerivativeOf(f, baseMs, r);
    if (!Number.isFinite(f0) || !Number.isFinite(d0) || d0 === 0) break;
    if (Math.abs(f0) < 1) return r; // converged to within 1 paise
    const next = r - f0 / d0;
    if (!Number.isFinite(next)) break;
    r = Math.min(HI, Math.max(LO, next));
  }

  // Bracketed bisection fallback (1e-9 tolerance, 200 iterations).
  let lo = LO;
  let hi = HI;
  let nLo = npvOf(f, baseMs, lo);
  const nHi = npvOf(f, baseMs, hi);
  if (!Number.isFinite(nLo) || !Number.isFinite(nHi) || nLo * nHi > 0) return null;
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2;
    const nMid = npvOf(f, baseMs, mid);
    if (!Number.isFinite(nMid)) return null;
    if (Math.abs(hi - lo) < 1e-9) return mid;
    if (nLo * nMid <= 0) hi = mid;
    else {
      lo = mid;
      nLo = nMid;
    }
  }
  return null;
}

/** Display range: rates outside [-0.999, 10] are shown as "—" (unreliable extremes). */
export function xirrDisplayable(rate: number | null): boolean {
  return rate !== null && rate >= -0.999 && rate <= 10;
}

/** '+12.3% p.a.', '-4.7% p.a.', or '—' when null / outside the display range. */
export function formatXirr(rate: number | null): string {
  if (!xirrDisplayable(rate)) return '\u2014';
  const pct = ((rate as number) * 100).toFixed(1);
  return `${rate as number >= 0 ? '+' : ''}${pct}% p.a.`;
}

/** Tone for XIRR cells: 'pos' | 'neg' | 'muted' (muted when not displayable). */
export function xirrTone(rate: number | null): 'pos' | 'neg' | 'muted' {
  if (!xirrDisplayable(rate)) return 'muted';
  return (rate as number) >= 0 ? 'pos' : 'neg';
}

/**
 * Strict priced market value (mirror of pricedMarketOf used across components):
 * null when price is unknown or units <= 0 — no cost fallback.
 */
export function pricedMarketMinor(r: InvestmentHoldingRow): number | null {
  if (r.price_minor === null || r.units <= 0) return null;
  return Math.round(r.price_minor * r.units);
}

/** Latest price_as_of across priced holdings, or the given fallback date. */
function terminalDateOf(holdings: InvestmentHoldingRow[], fallback: string): string {
  let latest = '';
  for (const h of holdings) {
    if (pricedMarketMinor(h) === null) continue;
    if (h.price_as_of !== null && h.price_as_of > latest) latest = h.price_as_of;
  }
  return latest || fallback;
}

/**
 * Overall / per-asset-class XIRR: every transaction in scope (including fully
 * exited instruments) plus one terminal positive flow of the summed priced
 * market value dated the latest price_as_of (fallback `today`).
 * Returns null when there is no priced holding or no transaction.
 */
export function aggregateXirrMinor(
  txns: InvestmentTransactionRow[],
  holdings: InvestmentHoldingRow[],
  today: string,
): number | null {
  if (txns.length === 0) return null;
  const marketMinor = holdings.reduce((sum, h) => sum + (pricedMarketMinor(h) ?? 0), 0);
  const pricedCount = holdings.filter((h) => pricedMarketMinor(h) !== null).length;
  if (pricedCount === 0) return null;
  const flows: XirrFlow[] = txns.map((t) => ({ date: t.txn_date, amountMinor: t.amount_minor }));
  flows.push({ date: terminalDateOf(holdings, today), amountMinor: marketMinor });
  return xirrOf(flows);
}

export interface PooledXirrResult {
  /** Pooled rate (fraction) or null when no class survives / nothing converges. */
  rate: number | null;
  /** Asset classes dropped because their OWN per-class XIRR is null. */
  excludedClasses: VrAssetClass[];
}

/**
 * Pooled XIRR computed after dropping any asset class whose own per-class
 * XIRR is `null` (incomplete or non-convergent txn history — e.g. SGB with
 * zero txns, NPS with partial rows). Such a class contributes a terminal
 * value with no dated outflows, which would otherwise inflate the pooled
 * rate. Classes that converge keep EVERY transaction, including fully-exited
 * positions, so exited stocks/MFs stay intact. `excludedClasses` lets the UI
 * caption what was left out.
 */
export function pooledXirrMinor(
  txns: InvestmentTransactionRow[],
  holdings: InvestmentHoldingRow[],
  today: string,
): PooledXirrResult {
  const classes = [
    ...new Set([...holdings.map((h) => h.asset_class), ...txns.map((t) => t.asset_class)]),
  ].sort();
  const keptHoldings: InvestmentHoldingRow[] = [];
  const keptTxns: InvestmentTransactionRow[] = [];
  const excludedClasses: VrAssetClass[] = [];
  for (const cls of classes) {
    const clsHoldings = holdings.filter((h) => h.asset_class === cls);
    const clsTxns = txns.filter((t) => t.asset_class === cls);
    if (aggregateXirrMinor(clsTxns, clsHoldings, today) === null) {
      excludedClasses.push(cls);
    } else {
      keptHoldings.push(...clsHoldings);
      keptTxns.push(...clsTxns);
    }
  }
  return { rate: aggregateXirrMinor(keptTxns, keptHoldings, today), excludedClasses };
}

/**
 * Per-holding XIRR keyed by `${portfolio_owner}|${instrument_key}`.
 * Value is null when the holding has no priced market value, no matching
 * transactions, a holding period under 7 days, or the solver returns null.
 */
export function holdingsXirrBy(
  txns: Pick<InvestmentTransactionRow, 'portfolio_owner' | 'instrument_key' | 'txn_date' | 'amount_minor'>[],
  holdings: InvestmentHoldingRow[],
  today: string,
): Map<string, number | null> {
  const map = new Map<string, number | null>();
  for (const h of holdings) {
    const key = `${h.portfolio_owner}|${h.instrument_key}`;
    const mv = pricedMarketMinor(h);
    if (mv === null) {
      map.set(key, null);
      continue;
    }
    const own = txns.filter(
      (t) => t.portfolio_owner === h.portfolio_owner && t.instrument_key === h.instrument_key,
    );
    if (own.length === 0) {
      map.set(key, null);
      continue;
    }
    const terminalDate = h.price_as_of ?? today;
    let earliest = own[0].txn_date;
    for (const t of own) if (t.txn_date < earliest) earliest = t.txn_date;
    if (daysBetween(earliest, terminalDate) < 7) {
      map.set(key, null);
      continue;
    }
    const flows: XirrFlow[] = own.map((t) => ({ date: t.txn_date, amountMinor: t.amount_minor }));
    flows.push({ date: terminalDate, amountMinor: mv });
    map.set(key, xirrOf(flows));
  }
  return map;
}

/** Key used to look a holding's XIRR up in holdingsXirrBy. */
export function holdingXirrKey(h: Pick<InvestmentHoldingRow, 'portfolio_owner' | 'instrument_key'>): string {
  return `${h.portfolio_owner}|${h.instrument_key}`;
}