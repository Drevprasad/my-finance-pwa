/**
 * Native Family Fixed Deposits — types + pure valuation math
 * (feat/investments-fixed-deposits, locked Phase 1 audit decisions).
 *
 * FDs live in their own `public.fixed_deposits` table (migration
 * 20270101_fixed_deposits.sql) and are NEVER written into transactions /
 * postings / investment_holdings — balances, pooled XIRR and the tax engine
 * stay untouched. Everything here is pure (no Supabase, no clock): callers
 * pass the as-of date they already hold (`useToday()`), so SSR/CSR agree and
 * hydration is safe.
 *
 * Valuation rules (owner decisions):
 *  - cumulative: quarterly compounding P * (1 + r/4)^(4t) from start_date to
 *    min(asOf, maturity_date); current value = principal + accrued.
 *  - monthly / quarterly / annual (payout): interest pays out to the bank, so
 *    current value = principal; the periodic estimate is informational only
 *    (fdPeriodicInterestMinor).
 *  - matured / closed: history — kept, never hard-deleted. An entered
 *    maturity_amount_minor (Close / Mature modal) is the final truth;
 *    otherwise the value at maturity is shown. Only 'active' rows (including
 *    overdue-maturity ones) count toward active portfolio totals.
 *
 * Date maths is pure UTC on YYYY-MM-DD strings (house rule, lib/dates.ts):
 * DST/timezone can never shift a day boundary. The compounding year uses the
 * 365.25-day Julian year — leap-safe, matching the project's +12M convention.
 */

/** How interest is paid: compounding into value, or periodic payout. */
export type PayoutMode = 'cumulative' | 'monthly' | 'quarterly' | 'annual';

/** Lifecycle: active counts toward totals; matured/closed are history. */
export type FdStatus = 'active' | 'matured' | 'closed';

/** One `public.fixed_deposits` row (migration 20270101_fixed_deposits.sql).
 *  `interest_rate_pct` arrives from PostgREST as a numeric string — callers
 *  normalise with Number() before use (computeFdValuation does it itself). */
export interface FixedDeposit {
  id: string;
  user_id: string;
  /** Individual owner slug — never 'all' / 'family' (locked decision 4). */
  portfolio_owner: string;
  bank_name: string;
  label: string | null;
  /** Paise, always > 0 (CHECK constraint). */
  principal_minor: number;
  interest_rate_pct: number;
  /** YYYY-MM-DD. */
  start_date: string;
  /** YYYY-MM-DD, >= start_date (CHECK constraint). */
  maturity_date: string;
  payout_mode: PayoutMode;
  status: FdStatus;
  /** YYYY-MM-DD the FD ended (Close / Mature modal); null while active. */
  matured_on: string | null;
  /** Actual amount received at maturity/close, paise; null when unknown. */
  maturity_amount_minor: number | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

/** Valuation snapshot for one FD at one as-of date (all paise). */
export interface FdValuation {
  principalMinor: number;
  /** cumulative: principal + accrued; payout: principal; matured/closed:
   *  entered maturity_amount_minor when present, else value at maturity. */
  currentValueMinor: number;
  /** Interest accrued to date for cumulative FDs; 0 for payout modes
   *  (interest pays out — it never accrues into value). */
  accruedMinor: number;
  /** Principal + full-term accrued interest at maturity_date. */
  maturityValueMinor: number;
  /** Signed calendar days from asOfDate to maturity_date (negative = past). */
  daysToMaturity: number;
  /** True when an ACTIVE FD is past its maturity_date (not yet closed). */
  isOverdueMaturity: boolean;
}

/** Sibling-refresh signal: FixedDepositsPanel dispatches it after every
 *  successful save/close; PortfolioSummaryHero and FamilyAccountCards listen
 *  and re-fetch. A plain window Event — no dependencies, no page reload. */
export const FD_CHANGED_EVENT = 'myfinance:fixed-deposits-changed';

/** Julian year in days — leap-safe compounding denominator (house rule). */
const DAYS_PER_YEAR = 365.25;

const MS_PER_DAY = 86_400_000;

/** Whole days between two YYYY-MM-DD strings, pure UTC (DST-proof). */
function daysBetweenISO(fromISO: string, toISO: string): number {
  const [y1, m1, d1] = fromISO.split('-').map(Number);
  const [y2, m2, d2] = toISO.split('-').map(Number);
  const a = Date.UTC(y1, m1 - 1, d1);
  const b = Date.UTC(y2, m2 - 1, d2);
  return Math.round((b - a) / MS_PER_DAY);
}

/** Interest accrued over `years` at the FD's rate and mode (paise).
 *  cumulative compounds quarterly; payout modes accrue nothing into value. */
function accruedOverYears(fd: FixedDeposit, rate: number, years: number): number {
  if (fd.payout_mode !== 'cumulative') return 0;
  if (years <= 0) return 0;
  const grown = fd.principal_minor * Math.pow(1 + rate / 4, 4 * years);
  return grown - fd.principal_minor;
}

/**
 * Pure valuation of one FD at `asOfDate` (YYYY-MM-DD). Accrual stops at
 * maturity_date — an FD never earns past its term. Matured/closed rows fall
 * back to their value at maturity unless an explicit maturity_amount_minor
 * was entered. Defensive clamps keep nonsense input (inverted dates, negative
 * spans) from producing negative money even though CHECK constraints forbid it.
 */
export function computeFdValuation(fd: FixedDeposit, asOfDate: string): FdValuation {
  const principal = fd.principal_minor;
  const rate = Number(fd.interest_rate_pct) / 100;

  // Accrual window: start_date → min(asOf, maturity_date), clamped ≥ 0 days.
  const start = fd.start_date;
  const maturity = fd.maturity_date;
  const end = asOfDate > maturity ? maturity : asOfDate;
  const elapsedDays = Math.max(0, daysBetweenISO(start, end));
  const years = elapsedDays / DAYS_PER_YEAR;

  const totalDays = Math.max(0, daysBetweenISO(start, maturity));
  const maturityYears = totalDays / DAYS_PER_YEAR;

  const accruedMinor = Math.round(accruedOverYears(fd, rate, years));
  const maturityValueMinor = principal + Math.round(accruedOverYears(fd, rate, maturityYears));

  const isTerminal = fd.status === 'matured' || fd.status === 'closed';
  let currentValueMinor: number;
  if (isTerminal && fd.maturity_amount_minor !== null) {
    currentValueMinor = fd.maturity_amount_minor;
  } else if (isTerminal) {
    currentValueMinor = maturityValueMinor;
  } else {
    currentValueMinor = principal + accruedMinor;
  }

  return {
    principalMinor: principal,
    currentValueMinor,
    accruedMinor,
    maturityValueMinor,
    daysToMaturity: daysBetweenISO(asOfDate, maturity),
    isOverdueMaturity: fd.status === 'active' && asOfDate > maturity,
  };
}

/** PostgREST delivers `numeric` columns (interest_rate_pct) as strings, so
 *  normalise a raw fetched row once into a true `FixedDeposit` — every
 *  consumer (panel, hero, family cards) sees real numbers, never string
 *  arithmetic. bigint columns arrive as safe JSON numbers but are coerced
 *  too, so a pathological int8 edge can't leak through. */
export function normaliseFixedDepositRow(r: Record<string, unknown>): FixedDeposit {
  return {
    ...(r as unknown as FixedDeposit),
    principal_minor: Number(r.principal_minor),
    interest_rate_pct: Number(r.interest_rate_pct),
    maturity_amount_minor:
      r.maturity_amount_minor === null || r.maturity_amount_minor === undefined
        ? null
        : Number(r.maturity_amount_minor),
  };
}

/** Sum of ACTIVE FD valuations for header/rollup totals. Non-active rows
 *  (matured/closed history) are excluded — locked decision 2. */
export function sumActiveFdValuations(
  fds: FixedDeposit[],
  asOfDate: string,
): { count: number; principalMinor: number; currentMinor: number; accruedMinor: number } {
  let count = 0;
  let principalMinor = 0;
  let currentMinor = 0;
  let accruedMinor = 0;
  for (const fd of fds) {
    if (fd.status !== 'active') continue;
    const v = computeFdValuation(fd, asOfDate);
    count += 1;
    principalMinor += v.principalMinor;
    currentMinor += v.currentValueMinor;
    accruedMinor += v.accruedMinor;
  }
  return { count, principalMinor, currentMinor, accruedMinor };
}

/** Estimated interest per payout period for a payout-mode FD (paise), or
 *  null for cumulative (nothing pays out). Simple P × r / periods — an
 *  informational estimate only, never stored or added to value. */
export function fdPeriodicInterestMinor(fd: FixedDeposit): number | null {
  if (fd.payout_mode === 'cumulative') return null;
  const periods = fd.payout_mode === 'monthly' ? 12 : fd.payout_mode === 'quarterly' ? 4 : 1;
  const rate = Number(fd.interest_rate_pct) / 100;
  return Math.round((fd.principal_minor * rate) / periods);
}
