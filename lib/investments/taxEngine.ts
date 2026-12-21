/**
 * Pure FIFO tax & ₹1.25L LTCG harvesting engine (Action-First Tax, Part 1 of 2).
 * No React, no Supabase, no side effects — pure computation over the row
 * shapes in `lib/investments/types.ts`. The `/investments/tax` UI (Part 2)
 * consumes these outputs read-only.
 *
 * Indian tax rules implemented (FY = Apr 1 – Mar 31):
 *  - Equity (stocks / equity ETFs / equity MFs): LTCG at 12.5% on gains above
 *    the ₹1,25,000 annual exemption per owner; STCG at 20% when held ≤ 12
 *    months (leap-year-safe calendar months, NOT a hardcoded 365).
 *  - Non-equity (Debt MFs / Gold / SGBs): flagged 'non_equity' — taxed at slab
 *    rate (SGBs have their own maturity rules); NOT counted against the
 *    ₹1.25L equity LTCG exemption pool.
 *  - NPS (asset_class === 'nps' OR portfolio_owner 'nps'): excluded from
 *    capital gains entirely (tax-deferred retirement account).
 *  - Set-off ("₹1.25L trap"): brought-forward + current-FY losses are set off
 *    BEFORE the ₹1.25L exemption. STCL offsets STCG (20%) first, then LTCG
 *    (12.5%); LTCL offsets LTCG only. Unused losses carry forward.
 */

import type { InvestmentHoldingRow, InvestmentTransactionRow } from './types';
import { classifyAsset } from './overviewMetrics';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Annual equity-LTCG exemption per owner: ₹1,25,000 in paise. */
export const LTCG_EXEMPTION_MINOR = 12_500_000;

/** Post-budget equity rates: LTCG 12.5%, STCG 20%. Cess uplift = 4%. */
export const LTCG_RATE = 0.125;
export const STCG_RATE = 0.2;
export const CESS_MULTIPLIER = 1.04;

/**
 * @deprecated Prefer `isLongTermEquity(buyDate, refDate)` — month-based
 * (leap-year-safe) rather than a hardcoded 365-day count. Kept only for
 * back-compat with old imports.
 */
export const LTCG_MIN_HOLDING_DAYS = 365;

/** Jan 31, 2018 grandfathering FMV cut-off (equity purchases before it). */
export const GRANDFATHERING_CUTOFF = '2018-02-01';

export type RealizedGainBucket = 'equity_ltcg' | 'equity_stcg' | 'non_equity';

/**
 * Advance-tax instalment buckets. Q5 is the final stub instalment window
 * (Mar 16 – Mar 31) — gains realised in it need no advance tax.
 */
export type AdvanceTaxBucket =
  | 'Q1 (Apr 1–Jun 15)'
  | 'Q2 (Jun 16–Sep 15)'
  | 'Q3 (Sep 16–Dec 15)'
  | 'Q4 (Dec 16–Mar 15)'
  | 'Q5 (Mar 16–Mar 31)';

// ---------------------------------------------------------------------------
// 1. Indian FY helpers
// ---------------------------------------------------------------------------

/**
 * 'YYYY-MM-DD' → FY label, FY running Apr 1 to Mar 31.
 * e.g. '2026-12-21' → 'FY 2026-27'; '2026-02-15' → 'FY 2025-26'.
 * Invalid input yields the empty string.
 */
export function getIndianFY(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr ?? '').trim());
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]); // 1-12
  if (!Number.isFinite(year) || month < 1 || month > 12) return '';
  // April (4) onward belongs to the FY starting this calendar year.
  const startYear = month >= 4 ? year : year - 1;
  return `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

/**
 * All FY labels seen in `txns`, newest-first, always including the current FY.
 * `today` (YYYY-MM-DD) may be passed for deterministic tests; defaults to the
 * current UTC date.
 */
export function getAvailableFYs(
  txns: InvestmentTransactionRow[],
  today?: string,
): string[] {
  const set = new Set<string>();
  for (const txn of txns) {
    const fy = getIndianFY(txn.txn_date);
    if (fy) set.add(fy);
  }
  set.add(getIndianFY(today ?? todayISO()));
  return Array.from(set).sort((a, b) => b.localeCompare(a)); // 'FY 2026-27' > 'FY 2025-26'
}

// ---------------------------------------------------------------------------
// Date helpers (UTC arithmetic — ISO strings compare chronologically)
// ---------------------------------------------------------------------------

function toEpochDay(iso: string): number {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : NaN;
}

/** Whole days from aISO to bISO (UTC). NaN on bad input. */
function daysBetween(aISO: string, bISO: string): number {
  return toEpochDay(bISO) - toEpochDay(aISO);
}

function todayISO(): string {
  const d = new Date();
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate(),
  ).padStart(2, '0')}`;
}

/**
 * Leap-year-safe: add `months` calendar months to an ISO date, clamping the
 * day to the last valid day of the target month (Jan 31 + 1m → Feb 28/29).
 * Negative months subtract. Invalid input yields ''.
 */
export function addMonthsISO(isoDate: string, months: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate ?? '').trim());
  if (!m) return '';
  const year = Number(m[1]);
  const month = Number(m[2]); // 1-12
  const day = Number(m[3]);
  if (!Number.isFinite(year) || month < 1 || month > 12 || !Number.isFinite(months)) return '';
  const total = year * 12 + (month - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1; // 1-12 (Math.floor keeps negatives correct)
  // Day N of month (nm+1) in year ny = last day of month nm.
  const lastDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const d = Math.min(day, lastDay);
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Industry-standard equity holding-period test: long-term iff the reference
 * date is STRICTLY after buyDate + 12 calendar months (replaces the hardcoded
 * `> 365 days`). Use this for realized classification, harvest eligibility
 * and STCL/LTCL splitting.
 */
export function isLongTermEquity(buyDate: string, refDate: string): boolean {
  const eligible = addMonthsISO(buyDate, 12);
  return eligible !== '' && refDate > eligible;
}

/**
 * Advance-tax bucket for a sell date (FY Apr 1 – Mar 31). Invalid input
 * yields ''.
 */
export function getAdvanceTaxBucket(sellDate: string): AdvanceTaxBucket | '' {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(sellDate ?? '').trim());
  if (!m) return '';
  const md = `${m[2]}-${m[3]}`; // 'MM-DD' compares chronologically within the range
  if (md >= '04-01' && md <= '06-15') return 'Q1 (Apr 1–Jun 15)';
  if (md >= '06-16' && md <= '09-15') return 'Q2 (Jun 16–Sep 15)';
  if (md >= '09-16' && md <= '12-15') return 'Q3 (Sep 16–Dec 15)';
  if (md >= '12-16' && md <= '12-31') return 'Q4 (Dec 16–Mar 15)';
  if (md >= '01-01' && md <= '03-15') return 'Q4 (Dec 16–Mar 15)';
  return 'Q5 (Mar 16–Mar 31)'; // 03-16 .. 03-31
}

/**
 * Days remaining until Mar 31 of `fyLabel`'s FY end (countdown badge).
 * Clamped at 0 for past/invalid labels.
 */
export function getFyDaysRemaining(fyLabel: string, refDate: string): number {
  const bounds = fyBounds(fyLabel);
  if (!bounds) return 0;
  return Math.max(0, daysBetween(refDate, bounds.end));
}

// ---------------------------------------------------------------------------
// 2. Classification & NPS exclusion
// ---------------------------------------------------------------------------

/** True when the row's owner label is literally 'nps' (any casing/trim). */
function isNpsOwner(portfolioOwner: string): boolean {
  return String(portfolioOwner ?? '').trim().toLowerCase() === 'nps';
}

/** True when the transaction is NPS by asset_class OR by owner label. */
function isNpsTxn(txn: InvestmentTransactionRow): boolean {
  return txn.asset_class === 'nps' || isNpsOwner(txn.portfolio_owner);
}

/**
 * 'equity' | 'non_equity' | 'nps' for a transaction. NPS is decided first
 * (asset_class check, before classifyAsset which maps NPS letters onto
 * Equity/Debt). Otherwise classifyAsset decides, using the matching holding
 * row (which carries `category`) when available and a stub otherwise.
 */
type TaxClass = 'equity' | 'non_equity' | 'nps';

function classifyTxn(
  txn: InvestmentTransactionRow,
  holding: InvestmentHoldingRow | undefined,
): TaxClass {
  if (txn.asset_class === 'nps') return 'nps';
  const row =
    holding ??
    ({
      asset_class: txn.asset_class,
      name: txn.name ?? '',
      symbol: null,
      category: null,
    } as InvestmentHoldingRow);
  return classifyAsset(row) === 'Equity' ? 'equity' : 'non_equity';
}

/** Mutual-fund heuristic: MF ISINs start with 'INF'. Used for statutory friction. */
function isMutualFund(instrumentKey: string | null | undefined): boolean {
  return Boolean(instrumentKey && String(instrumentKey).toUpperCase().startsWith('INF'));
}

// ---------------------------------------------------------------------------
// 3. Execution-safety helpers (ELSS lock, exit loads, grandfathering)
// ---------------------------------------------------------------------------

/** ELSS 3-year statutory lock (locked lots are never harvest candidates). */
export const ELSS_LOCK_MONTHS = 36;

const ELSS_NAME_RE = /\b(elss|tax\s*saver)\b/i;

export function isElssLocked(name: string | null | undefined, buyDate: string, refDate: string): boolean {
  return ELSS_NAME_RE.test(String(name ?? '')) && refDate <= addMonthsISO(buyDate, ELSS_LOCK_MONTHS);
}

export interface ExitLoadRule {
  /** Human label of the scheme/family the rule was written for. */
  name: string;
  /** Matches the lot's display name (case-insensitive by construction). */
  match: RegExp;
  /** Warn while daysHeld <= this value. */
  maxDaysHeld: number;
  /** Warning text shown in the UI. */
  message: string;
}

/**
 * Configurable exit-load warnings. ACTUAL AMC EXIT LOADS MUST ALWAYS BE
 * VERIFIED against the latest scheme information before acting on these.
 */
export const EXIT_LOAD_RULES: ExitLoadRule[] = [
  {
    name: 'Parag Parikh Flexi Cap',
    match: /parag\s*parikh/i,
    maxDaysHeld: 730,
    message: '1% exit load up to 730d (>10% free units) — verify the current AMC exit load',
  },
];

export function exitLoadWarningFor(name: string | null | undefined, daysHeld: number): string | undefined {
  for (const rule of EXIT_LOAD_RULES) {
    if (rule.match.test(String(name ?? '')) && daysHeld <= rule.maxDaysHeld) return rule.message;
  }
  return undefined;
}

/** Jan 31, 2018 FMV grandfathering rule (purchases before 2018-02-01). */
export function isPreGrandfathering(buyDate: string): boolean {
  return buyDate < GRANDFATHERING_CUTOFF;
}

// ---------------------------------------------------------------------------
// 4. Statutory friction estimates (sell STT + buy stamp/STT)
// ---------------------------------------------------------------------------

// Mutual funds / equity MFs (ISIN 'INF…'): 0.001% sell STT + 0.005% buy stamp.
const MF_SELL_STT_RATE = 0.00001; // 0.001%
const MF_BUY_STAMP_RATE = 0.00005; // 0.005%
// Direct equity / ETFs: 0.1% sell STT + 0.1% buy STT + 0.015% buy stamp.
const EQ_SELL_STT_RATE = 0.001; // 0.1%
const EQ_BUY_STT_RATE = 0.001; // 0.1%
const EQ_BUY_STAMP_RATE = 0.00015; // 0.015%

/**
 * Heuristic transaction friction for harvesting proceeds (buy side assumes an
 * equal-value immediate rebuy). ETFs without an 'INF' key fall onto the direct
 * equity rates — a documented simplification.
 */
export function estimateFrictionMinor(proceedsMinor: number, mutualFund: boolean): number {
  if (mutualFund) {
    return Math.round(proceedsMinor * MF_SELL_STT_RATE + proceedsMinor * MF_BUY_STAMP_RATE);
  }
  return Math.round(
    proceedsMinor * EQ_SELL_STT_RATE + proceedsMinor * EQ_BUY_STT_RATE + proceedsMinor * EQ_BUY_STAMP_RATE,
  );
}
// ---------------------------------------------------------------------------
// FIFO lot engine
// ---------------------------------------------------------------------------

interface OpenLot {
  buyDate: string;
  unitsRemaining: number;
  costPerUnitMinor: number;
  /**
   * investment_transactions.id of the buy/sip/bonus/split txn that created
   * the lot, as a STRING — unique per lot, so same-day purchases (e.g. three
   * SIP lots on 2020-12-09) never collide as React keys.
   */
  buyTxnId: string;
}

/** FIFO key: (portfolio_owner, instrument_key || symbol || name uppercased). */
function groupKey(portfolioOwner: string, instrumentKey: string | null | undefined, name: string | null | undefined): string {
  return `${portfolioOwner}|${String(instrumentKey || name || '').toUpperCase()}`;
}

/** Types that ADD units to FIFO lots. */
function lotAddKind(txnType: string): 'cost' | 'free' | null {
  // 'sip' is not in VrTxnType (DB CHECK) but the spec lists it; accept it defensively.
  if (txnType === 'buy' || txnType === 'sip') return 'cost';
  // Bonus units cost nothing; splits are recorded the same way (units arrive
  // as new zero-cost lots — the ratio is unknowable from the export alone).
  if (txnType === 'bonus' || txnType === 'split') return 'free';
  return null;
}

/** Sell proceeds in paise: prefer units × price_minor, fall back to |amount_minor|. */
function sellValueMinor(txn: InvestmentTransactionRow, units: number): number {
  if (txn.price_minor != null) return Math.round(units * txn.price_minor);
  return Math.abs(txn.amount_minor);
}

// ---------------------------------------------------------------------------
// 5. Output row types
// ---------------------------------------------------------------------------

export interface RealizedGainRow {
  portfolio_owner: string;
  /** FIFO group key: owner + (instrument_key || symbol || name). */
  group_key: string;
  name: string;
  buyDate: string;
  sellDate: string;
  /** Whole days held (sellDate − buyDate, UTC) — display only; the bucket uses calendar months. */
  holdingDays: number;
  units: number;
  buyCostMinor: number;
  sellValueMinor: number;
  gainMinor: number;
  bucket: RealizedGainBucket;
  /** Advance-tax instalment bucket the sell falls in (Q1…Q5). */
  advanceTaxBucket: AdvanceTaxBucket;
  /** investment_transactions.id of the sell txn (numeric; unique per sell). */
  sellTxnId: number;
  /** investment_transactions.id of the FIFO buy lot's source txn (string). */
  buyTxnId: string;
}

/** Per-bucket advance-tax schedule roll-up on OwnerTaxSummary. */
export interface CgBucketRow {
  bucket: AdvanceTaxBucket;
  ltcgMinor: number;
  stcgMinor: number;
  nonEquityMinor: number;
  /**
   * Indicative per-bucket tax: 20% on bucket STCG + 12.5% on bucket LTCG.
   * The ₹1.25L exemption is applied at OWNER level, not per bucket, so bucket
   * taxes here sum to more than the owner's estimated tax when LTCG exists.
   */
  estimatedTaxMinor: number;
}

export interface OwnerTaxSummary {
  portfolio_owner: string;
  realizedEquityLtcgMinor: number;
  realizedEquityStcgMinor: number;
  realizedNonEquityMinor: number;
  /** ₹1,25,000 annual equity-LTCG exemption per owner, in paise. */
  ltcgExemptionMinor: number;
  /** Brought-forward losses set off this FY (from computeTaxReport options). */
  carriedInStclMinor: number;
  carriedInLtclMinor: number;
  /** Portion of the ₹1.25L exemption consumed this FY. */
  ltcgExemptionUsedMinor: number;
  /** Remaining exemption headroom after this FY's realized equity LTCG. */
  ltcgHeadroomMinor: number;
  /** Gross LTCG after STCL/LTCL set-off — the base the exemption applies to. */
  taxableLtcgAfterSetoffMinor: number;
  /** Taxable LTCG strictly above the ₹1.25L exemption (12.5% base). */
  usefulLtclMinor: number;
  /** Losses carried to the next FY after set-off (do NOT delete them). */
  carryForwardLtclMinor: number;
  carryForwardStclMinor: number;
  /** round(LTCG-above-exemption × 12.5%) + round(STCG-after-offset × 20%). */
  estimatedTaxBaseMinor: number;
  /** Base + 4% cess. */
  estimatedTaxWithCessMinor: number;
  /**
   * Back-compat alias of estimatedTaxBaseMinor (now includes set-off).
   * @deprecated use estimatedTaxWithCessMinor / estimatedTaxBaseMinor.
   */
  estimatedTaxMinor: number;
  /** Advance-tax schedule grouped by instalment bucket. */
  scheduleCgBuckets: CgBucketRow[];
  // Harvest roll-ups for this owner (sum over suggestedSellUnits > 0 candidates).
  harvestableProceedsMinor: number;
  harvestableGainMinor: number;
  harvestableFrictionMinor: number;
  estTaxSavedBaseMinor: number;
  estTaxSavedWithCessMinor: number;
  netHarvestBenefitMinor: number;
}

export interface HarvestCandidate {
  portfolio_owner: string;
  group_key: string;
  name: string;
  /** Buy date of the open lot (the whole lot shares this FIFO cost). */
  buyDate: string;
  /** investment_transactions.id of the lot's source buy txn (string, unique per lot). */
  buyTxnId: string;
  /** Whole days held (display); eligibility uses addMonthsISO(buyDate, 12). */
  holdingDays: number;
  /** Units still open in the lot (all held > 12 calendar months). */
  eligibleUnits: number;
  lotCostPerUnitMinor: number;
  /** Live price_minor from holdings; null when the holding is unpriced. */
  priceMinor: number | null;
  gainPerUnitMinor: number;
  /** unrealizedLtcgMinor = gainPerUnitMinor × eligibleUnits (whole lot). */
  unrealizedLtcgMinor: number;
  /** Units to sell (and rebuy) to fill the owner's remaining LTCG headroom. */
  suggestedSellUnits: number;
  /** Estimated rupee sale value of suggestedSellUnits at live price. */
  estProceedsMinor: number;
  /** Estimated booked gain on the suggested units (12.5%-eligible). */
  estBookedGainMinor: number;
  /** Heuristic STT + stamp friction on sell + equal-value rebuy. */
  estFrictionMinor: number;
  /** 12.5% of estBookedGainMinor (base, before cess). */
  estTaxSavedBaseMinor: number;
  /** estTaxSavedBaseMinor + 4% cess. */
  estTaxSavedWithCessMinor: number;
  /** estTaxSavedWithCessMinor − estFrictionMinor. */
  netBenefitMinor: number;
  /** Mutual-fund heuristic (ISIN starts with 'INF') — drives friction rates. */
  isMutualFund: boolean;
  /** Bought before 2018-02-01 FMV grandfathering date. */
  isPreGrandfathering: boolean;
  /** Exit-load warning text when EXIT_LOAD_RULES match this lot. */
  exitLoadWarning?: string;
}

export interface TurningLtcgLot {
  portfolio_owner: string;
  group_key: string;
  name: string;
  buyDate: string;
  buyTxnId: string;
  holdingDays: number;
  units: number;
  costPerUnitMinor: number;
  priceMinor: number | null;
  /** Positive unrealized gain on the whole lot. */
  unrealizedGainMinor: number;
  /** buyDate + 12 calendar months — the date the lot becomes LTCG-eligible. */
  ltcgEligibleDate: string;
  /** Days from refDate until ltcgEligibleDate (0–90 by construction). */
  daysToLtcg: number;
  /** 20% STCG tax if the whole lot is sold today. */
  stcgTaxIfSoldNowMinor: number;
  /**
   * Base (pre-cess) tax saved by waiting. 20% of the gain when the gain fits
   * the owner's UNUSED ₹1.25L headroom (waiting pays 0%); otherwise the 7.5%
   * rate gap (20% → 12.5%). See `withinUnusedHeadroom` for which applies.
   */
  estTaxSavedIfWaitBaseMinor: number;
  /** true ⇒ saving assumed via unused exemption headroom (0% after waiting). */
  withinUnusedHeadroom: boolean;
  isMutualFund: boolean;
  isPreGrandfathering: boolean;
  exitLoadWarning?: string;
}

export interface LossHarvestCandidate {
  portfolio_owner: string;
  group_key: string;
  name: string;
  buyDate: string;
  buyTxnId: string;
  holdingDays: number;
  units: number;
  costPerUnitMinor: number;
  priceMinor: number | null;
  /** Negative: (livePrice − cost) × units. */
  unrealizedLossMinor: number;
  /** Loss bucket if realized today (calendar-month rule). */
  kind: 'stcl' | 'ltcl';
  /** Base tax value of the loss: 20% (STCL) or 12.5% (LTCL) of |loss|. */
  estTaxValueMinor: number;
  /**
   * true when kind === 'ltcl' and the owner has no taxable LTCG above ₹1.25L
   * this FY — LTCL cannot offset STCG, so booking it now would be wasted
   * (carry-forward rules still apply to future years).
   */
  isWastedLtcl: boolean;
  isMutualFund: boolean;
  isPreGrandfathering: boolean;
  exitLoadWarning?: string;
}

/** Locked ELSS lots — surfaced (not harvested) so the UI can explain skips. */
export interface LockedElssLot {
  portfolio_owner: string;
  group_key: string;
  name: string;
  buyDate: string;
  buyTxnId: string;
  unitsRemaining: number;
  costPerUnitMinor: number;
  /** buyDate + 36 calendar months — lock expiry (statutory). */
  unlockDate: string;
  holdingDays: number;
}

export interface FamilyTotals {
  realizedEquityLtcgMinor: number;
  realizedEquityStcgMinor: number;
  realizedNonEquityMinor: number;
  estimatedTaxBaseMinor: number;
  estimatedTaxWithCessMinor: number;
  /** Sum of per-owner remaining ₹1.25L exemption headroom. */
  totalLtcgHeadroomMinor: number;
  harvestableProceedsMinor: number;
  harvestableGainMinor: number;
  harvestableFrictionMinor: number;
  estTaxSavedWithCessMinor: number;
  netHarvestBenefitMinor: number;
  carryForwardLtclMinor: number;
  carryForwardStclMinor: number;
}

/** Rolled-up harvest plan for one fund/stock FIFO group (oldest lot first). */
export interface FundHarvestGroup {
  portfolio_owner: string;
  group_key: string;
  name: string;
  lotCount: number;
  totalUnits: number;
  estProceedsMinor: number;
  estBookedGainMinor: number;
  estFrictionMinor: number;
  estTaxSavedWithCessMinor: number;
  netBenefitMinor: number;
  /** true when any lot in the group carries an exit-load warning. */
  hasExitLoadWarning: boolean;
  /** true when any lot in the group predates 2018-02-01 FMV. */
  hasPreGrandfathering: boolean;
  /** Strictly oldest-first: buyDate asc, then buyTxnId asc. */
  lots: HarvestCandidate[];
}

export interface TaxReport {
  fyLabel: string;
  /** Reference date driving all age/lock/radar checks. */
  refDate: string;
  /** Realized gains from sells dated within `fyLabel`, oldest-lot-first. */
  realizedRows: RealizedGainRow[];
  /** One summary per owner with realized gains or brought-forward losses. */
  owners: OwnerTaxSummary[];
  /**
   * Open equity lots held > 12 calendar months, priced, in profit, NOT
   * ELSS-locked, best gain first.
   */
  harvestCandidates: HarvestCandidate[];
  /** Profitable lots crossing 12M within 90 days of refDate ('Turning LT soon'). */
  turningLtcgLots: TurningLtcgLot[];
  /** Open equity lots in loss (priced), ELSS-locked lots excluded. */
  lossCandidates: LossHarvestCandidate[];
  /** ELSS-locked lots excluded from harvesting, with unlock dates. */
  lockedElssLots: LockedElssLot[];
  /** Cross-owner aggregates of `owners`. */
  familyTotals: FamilyTotals;
}

export interface TaxReportOptions {
  /** 'YYYY-MM-DD' reference date for age/lock/radar checks; defaults to today (UTC). */
  refDate?: string;
  /**
   * Per-owner brought-forward losses (positive paise amounts), keyed by
   * portfolio_owner, e.g. { 'Dad': { ltclMinor: 0, stclMinor: 250_000 } }.
   */
  broughtForwardLosses?: Record<string, { ltclMinor: number; stclMinor: number }>;
}

// ---------------------------------------------------------------------------
// 6. The tax report
// ---------------------------------------------------------------------------

interface OwnerAccum {
  portfolio_owner: string;
  realizedEquityLtcgMinor: number;
  realizedEquityStcgMinor: number;
  realizedNonEquityMinor: number;
  carriedInStclMinor: number;
  carriedInLtclMinor: number;
  schedule: Map<string, CgBucketRow>;
}

function emptyAccum(portfolio_owner: string): OwnerAccum {
  return {
    portfolio_owner,
    realizedEquityLtcgMinor: 0,
    realizedEquityStcgMinor: 0,
    realizedNonEquityMinor: 0,
    carriedInStclMinor: 0,
    carriedInLtclMinor: 0,
    schedule: new Map(),
  };
}

function bucketRow(schedule: Map<string, CgBucketRow>, bucket: AdvanceTaxBucket): CgBucketRow {
  let row = schedule.get(bucket);
  if (!row) {
    row = { bucket, ltcgMinor: 0, stcgMinor: 0, nonEquityMinor: 0, estimatedTaxMinor: 0 };
    schedule.set(bucket, row);
  }
  return row;
}

/**
 * FIFO tax report. LOTS are consumed across ALL dates (FIFO state is global),
 * but only sells dated inside `fyLabel` produce realized-gain rows. NPS rows
 * (asset_class 'nps' OR owner label 'nps') are skipped entirely.
 * `options.refDate` (YYYY-MM-DD) drives age/lock/radar checks and defaults to
 * the current UTC date; `options.broughtForwardLosses` feeds the set-off.
 */
export function computeTaxReport(
  holdings: InvestmentHoldingRow[],
  txns: InvestmentTransactionRow[],
  fyLabel: string,
  options?: TaxReportOptions,
): TaxReport {
  const refDate = options?.refDate ?? todayISO();
  const broughtForward = options?.broughtForwardLosses ?? {};

  // Holdings lookup for classification (category matters for Debt MF detection)
  // and for live prices. Keyed by owner + instrument_key.
  const holdingByOwnerKey = new Map<string, InvestmentHoldingRow>();
  for (const h of holdings) {
    holdingByOwnerKey.set(`${h.portfolio_owner}|${h.instrument_key.toUpperCase()}`, h);
  }

  // Group transactions chronologically: txn_date asc, then id asc.
  const byGroup = new Map<string, InvestmentTransactionRow[]>();
  for (const txn of txns) {
    if (isNpsTxn(txn)) continue; // NPS: no capital gains, never harvested/radared
    const key = groupKey(txn.portfolio_owner, txn.instrument_key, txn.name);
    const list = byGroup.get(key) ?? [];
    list.push(txn);
    byGroup.set(key, list);
  }

  const fyStart = fyStartISO(fyLabel);
  const fyEnd = fyEndISO(fyLabel);

  const realizedRows: RealizedGainRow[] = [];
  const openEquityLots: Array<{
    portfolio_owner: string;
    group_key: string;
    name: string;
    instrumentKey: string;
    lot: OpenLot;
  }> = [];
  const accumByOwner = new Map<string, OwnerAccum>();

  for (const [key, groupTxns] of byGroup) {
    groupTxns.sort((a, b) =>
      a.txn_date === b.txn_date ? a.id - b.id : a.txn_date < b.txn_date ? -1 : 1,
    );
    const { portfolio_owner } = groupTxns[0];
    const lots: OpenLot[] = [];
    let lastName = portfolio_owner; // display name of the group

    for (const txn of groupTxns) {
      lastName = txn.name || lastName;
      const holding = holdingByOwnerKey.get(`${portfolio_owner}|${String(txn.instrument_key).toUpperCase()}`);

      const addKind = lotAddKind(txn.txn_type);
      if (addKind) {
        const units = txn.units ?? 0;
        if (units > 0) {
          lots.push({
            buyDate: txn.txn_date,
            buyTxnId: String(txn.id),
            unitsRemaining: units,
            // amount_minor is signed (buy outflow is negative) — take the absolute value.
            costPerUnitMinor: addKind === 'free' ? 0 : Math.round(Math.abs(txn.amount_minor) / units),
          });
        }
        continue;
      }

      if (txn.txn_type !== 'sell') continue; // dividend / expense / demerger_*: ignored
      const soldUnits = txn.units ?? 0;
      if (soldUnits <= 0) continue;
      const taxClass: TaxClass = classifyTxn(txn, holding);
      if (taxClass === 'nps') continue; // defensive: already filtered above

      let remaining = soldUnits;
      const perUnitValue = sellValueMinor(txn, soldUnits) / soldUnits;
      while (remaining > 1e-9 && lots.length > 0) {
        const lot = lots[0];
        const take = Math.min(lot.unitsRemaining, remaining);
        const buyCostMinor = Math.round(take * lot.costPerUnitMinor);
        const sellAllocMinor = Math.round(take * perUnitValue);
        const gainMinor = sellAllocMinor - buyCostMinor;
        const holdingDays = daysBetween(lot.buyDate, txn.txn_date);

        if (txn.txn_date >= fyStart && txn.txn_date <= fyEnd) {
          let bucket: RealizedGainBucket;
          if (taxClass === 'equity') {
            bucket = isLongTermEquity(lot.buyDate, txn.txn_date) ? 'equity_ltcg' : 'equity_stcg';
          } else {
            bucket = 'non_equity';
          }
          // Rows exist only for in-window (valid) dates, so bucket is non-''.
          const bucketOfSell: AdvanceTaxBucket = getAdvanceTaxBucket(txn.txn_date) || 'Q4 (Dec 16–Mar 15)';
          realizedRows.push({
            portfolio_owner,
            group_key: key,
            name: lastName,
            buyDate: lot.buyDate,
            sellDate: txn.txn_date,
            holdingDays,
            units: take,
            buyCostMinor,
            sellValueMinor: sellAllocMinor,
            gainMinor,
            bucket,
            advanceTaxBucket: bucketOfSell,
            sellTxnId: txn.id,
            buyTxnId: lot.buyTxnId,
          });

          let accum = accumByOwner.get(portfolio_owner);
          if (!accum) {
            accum = emptyAccum(portfolio_owner);
            accumByOwner.set(portfolio_owner, accum);
          }
          const sched = bucketRow(accum.schedule, bucketOfSell);
          if (bucket === 'equity_ltcg') {
            accum.realizedEquityLtcgMinor += gainMinor;
            sched.ltcgMinor += gainMinor;
          } else if (bucket === 'equity_stcg') {
            accum.realizedEquityStcgMinor += gainMinor;
            sched.stcgMinor += gainMinor;
          } else {
            accum.realizedNonEquityMinor += gainMinor;
            sched.nonEquityMinor += gainMinor;
          }
        }

        lot.unitsRemaining -= take;
        remaining -= take;
        if (lot.unitsRemaining <= 1e-9) lots.shift();
      }
    }

    // Surviving equity lots feed harvest / radar / loss / locked-ELSS lists.
    const owner = portfolio_owner;
    const keyFirst = groupTxns[0];
    const holding = holdingByOwnerKey.get(`${owner}|${String(keyFirst.instrument_key).toUpperCase()}`);
    const taxClass = classifyTxn(keyFirst, holding);
    if (taxClass === 'equity') {
      for (const lot of lots) {
        if (lot.unitsRemaining > 1e-9) {
          openEquityLots.push({
            portfolio_owner: owner,
            group_key: key,
            name: lastName,
            instrumentKey: String(keyFirst.instrument_key ?? ''),
            lot,
          });
        }
      }
    }
  }

  // Bring-forward losses (skip 'nps' owner keys defensively).
  for (const [owner, losses] of Object.entries(broughtForward)) {
    if (isNpsOwner(owner)) continue;
    let accum = accumByOwner.get(owner);
    if (!accum) {
      accum = emptyAccum(owner);
      accumByOwner.set(owner, accum);
    }
    accum.carriedInStclMinor += Math.max(0, losses?.stclMinor ?? 0);
    accum.carriedInLtclMinor += Math.max(0, losses?.ltclMinor ?? 0);
  }

  // ---------------------------------------------------------------------
  // Per-owner summaries — set-off BEFORE the ₹1.25L exemption.
  // Order: STCL offsets STCG (20%) first, then remaining STCL offsets LTCG
  // (12.5%); LTCL offsets LTCG only. Exemption applies to what is left.
  // ---------------------------------------------------------------------
  const owners: OwnerTaxSummary[] = [];
  const taxableLtcgAboveExemptionByOwner = new Map<string, number>();
  const headroomByOwner = new Map<string, number>();

  for (const accum of accumByOwner.values()) {
    const grossStcg = accum.realizedEquityStcgMinor; // may be negative (STCL)
    const grossLtcg = accum.realizedEquityLtcgMinor;

    let stclPool = accum.carriedInStclMinor + Math.max(0, -grossStcg);
    const stcgGain = Math.max(0, grossStcg);
    const stclAgainstStcg = Math.min(stclPool, stcgGain);
    stclPool -= stclAgainstStcg;
    const taxableStcg = stcgGain - stclAgainstStcg;

    let ltclPool = accum.carriedInLtclMinor + Math.max(0, -grossLtcg);
    let ltcgBase = Math.max(0, grossLtcg);
    const stclAgainstLtcg = Math.min(stclPool, ltcgBase); // STCL hits LTCG before LTCL
    ltcgBase -= stclAgainstLtcg;
    stclPool -= stclAgainstLtcg;
    const ltclAgainstLtcg = Math.min(ltclPool, ltcgBase);
    ltcgBase -= ltclAgainstLtcg;
    ltclPool -= ltclAgainstLtcg;

    const ltcgExemptionUsedMinor = Math.min(LTCG_EXEMPTION_MINOR, ltcgBase);
    const ltcgHeadroomMinor = LTCG_EXEMPTION_MINOR - ltcgExemptionUsedMinor;
    const usefulLtclMinor = Math.max(0, ltcgBase - LTCG_EXEMPTION_MINOR);
    taxableLtcgAboveExemptionByOwner.set(accum.portfolio_owner, usefulLtclMinor);
    headroomByOwner.set(accum.portfolio_owner, ltcgHeadroomMinor);

    const estimatedTaxBaseMinor =
      Math.round(usefulLtclMinor * LTCG_RATE) + Math.round(taxableStcg * STCG_RATE);

    for (const sched of accum.schedule.values()) {
      sched.estimatedTaxMinor =
        Math.round(Math.max(0, sched.ltcgMinor) * LTCG_RATE) + Math.round(Math.max(0, sched.stcgMinor) * STCG_RATE);
    }
    const scheduleCgBuckets = Array.from(accum.schedule.values()).sort((a, b) =>
      a.bucket.localeCompare(b.bucket),
    );

    owners.push({
      portfolio_owner: accum.portfolio_owner,
      realizedEquityLtcgMinor: accum.realizedEquityLtcgMinor,
      realizedEquityStcgMinor: accum.realizedEquityStcgMinor,
      realizedNonEquityMinor: accum.realizedNonEquityMinor,
      ltcgExemptionMinor: LTCG_EXEMPTION_MINOR,
      carriedInStclMinor: accum.carriedInStclMinor,
      carriedInLtclMinor: accum.carriedInLtclMinor,
      ltcgExemptionUsedMinor,
      ltcgHeadroomMinor,
      taxableLtcgAfterSetoffMinor: ltcgBase,
      usefulLtclMinor,
      carryForwardLtclMinor: ltclPool,
      carryForwardStclMinor: stclPool,
      estimatedTaxBaseMinor,
      estimatedTaxWithCessMinor: Math.round(estimatedTaxBaseMinor * CESS_MULTIPLIER),
      estimatedTaxMinor: estimatedTaxBaseMinor, // back-compat alias
      scheduleCgBuckets,
      harvestableProceedsMinor: 0,
      harvestableGainMinor: 0,
      harvestableFrictionMinor: 0,
      estTaxSavedBaseMinor: 0,
      estTaxSavedWithCessMinor: 0,
      netHarvestBenefitMinor: 0,
    });
  }
  owners.sort((a, b) => a.portfolio_owner.localeCompare(b.portfolio_owner));

  // ---------------------------------------------------------------------
  // Open-lot lists: harvest candidates, locked ELSS, turning radar, losses.
  // ---------------------------------------------------------------------
  const harvestCandidates: HarvestCandidate[] = [];
  const lockedElssLots: LockedElssLot[] = [];
  const turningLtcgLots: TurningLtcgLot[] = [];
  const lossCandidates: LossHarvestCandidate[] = [];

  for (const { portfolio_owner, group_key, name, instrumentKey, lot } of openEquityLots) {
    const holdingDays = daysBetween(lot.buyDate, refDate);
    const holding = holdings.find(
      (h) => h.portfolio_owner === portfolio_owner && `${portfolio_owner}|${h.instrument_key.toUpperCase()}` === group_key,
    );
    const priceMinor = holding?.price_minor ?? null;
    const mutualFund = isMutualFund(instrumentKey);
    const preGrandfathering = isPreGrandfathering(lot.buyDate);

    if (isElssLocked(name, lot.buyDate, refDate)) {
      lockedElssLots.push({
        portfolio_owner,
        group_key,
        name,
        buyDate: lot.buyDate,
        buyTxnId: lot.buyTxnId,
        unitsRemaining: lot.unitsRemaining,
        costPerUnitMinor: lot.costPerUnitMinor,
        unlockDate: addMonthsISO(lot.buyDate, ELSS_LOCK_MONTHS),
        holdingDays,
      });
      continue; // ELSS-locked lots are never harvest candidates
    }

    if (priceMinor == null) continue; // unpriced lots: no gain/loss/radar math

    const gainPerUnitMinor = priceMinor - lot.costPerUnitMinor;

    if (gainPerUnitMinor > 0) {
      if (isLongTermEquity(lot.buyDate, refDate)) {
        harvestCandidates.push({
          portfolio_owner,
          group_key,
          name,
          buyDate: lot.buyDate,
          buyTxnId: lot.buyTxnId,
          holdingDays,
          eligibleUnits: lot.unitsRemaining,
          lotCostPerUnitMinor: lot.costPerUnitMinor,
          priceMinor,
          gainPerUnitMinor,
          unrealizedLtcgMinor: Math.round(gainPerUnitMinor * lot.unitsRemaining),
          suggestedSellUnits: 0, // filled per-owner below
          estProceedsMinor: 0,
          estBookedGainMinor: 0,
          estFrictionMinor: 0,
          estTaxSavedBaseMinor: 0,
          estTaxSavedWithCessMinor: 0,
          netBenefitMinor: 0,
          isMutualFund: mutualFund,
          isPreGrandfathering: preGrandfathering,
          exitLoadWarning: exitLoadWarningFor(name, holdingDays),
        });
      } else {
        // 90-day "Turning Long-Term Soon" radar.
        const ltcgEligibleDate = addMonthsISO(lot.buyDate, 12);
        const daysToLtcg = daysBetween(refDate, ltcgEligibleDate);
        if (daysToLtcg >= 0 && daysToLtcg <= 90) {
          const unrealizedGainMinor = Math.round(gainPerUnitMinor * lot.unitsRemaining);
          const stcgTaxIfSoldNowMinor = Math.round(unrealizedGainMinor * STCG_RATE);
          const headroom = headroomByOwner.get(portfolio_owner) ?? LTCG_EXEMPTION_MINOR;
          const withinUnusedHeadroom = unrealizedGainMinor <= headroom;
          turningLtcgLots.push({
            portfolio_owner,
            group_key,
            name,
            buyDate: lot.buyDate,
            buyTxnId: lot.buyTxnId,
            holdingDays,
            units: lot.unitsRemaining,
            costPerUnitMinor: lot.costPerUnitMinor,
            priceMinor,
            unrealizedGainMinor,
            ltcgEligibleDate,
            daysToLtcg,
            stcgTaxIfSoldNowMinor,
            estTaxSavedIfWaitBaseMinor: withinUnusedHeadroom
              ? stcgTaxIfSoldNowMinor // wait ⇒ 0% inside unused ₹1.25L headroom
              : Math.round(unrealizedGainMinor * (STCG_RATE - LTCG_RATE)), // 7.5% rate gap
            withinUnusedHeadroom,
            isMutualFund: mutualFund,
            isPreGrandfathering: preGrandfathering,
            exitLoadWarning: exitLoadWarningFor(name, holdingDays),
          });
        }
      }
    } else if (gainPerUnitMinor < 0) {
      const kind: 'stcl' | 'ltcl' = isLongTermEquity(lot.buyDate, refDate) ? 'ltcl' : 'stcl';
      const unrealizedLossMinor = Math.round(gainPerUnitMinor * lot.unitsRemaining); // negative
      const rate = kind === 'ltcl' ? LTCG_RATE : STCG_RATE;
      lossCandidates.push({
        portfolio_owner,
        group_key,
        name,
        buyDate: lot.buyDate,
        buyTxnId: lot.buyTxnId,
        holdingDays,
        units: lot.unitsRemaining,
        costPerUnitMinor: lot.costPerUnitMinor,
        priceMinor,
        unrealizedLossMinor,
        kind,
        estTaxValueMinor: Math.round(Math.abs(unrealizedLossMinor) * rate),
        // LTCL can only offset LTCG — wasted when the owner has no taxable
        // LTCG above ₹1.25L this FY (carry-forward rules still apply later).
        isWastedLtcl: kind === 'ltcl' && (taxableLtcgAboveExemptionByOwner.get(portfolio_owner) ?? 0) <= 0,
        isMutualFund: mutualFund,
        isPreGrandfathering: preGrandfathering,
        exitLoadWarning: exitLoadWarningFor(name, holdingDays),
      });
    }
  }

  harvestCandidates.sort((a, b) => b.unrealizedLtcgMinor - a.unrealizedLtcgMinor);
  turningLtcgLots.sort((a, b) => a.daysToLtcg - b.daysToLtcg);
  lossCandidates.sort((a, b) => a.unrealizedLossMinor - b.unrealizedLossMinor); // biggest loss first

  // ---------------------------------------------------------------------
  // Per owner: fill the remaining LTCG headroom best-first without crossing
  // ₹1.25L, then price each candidate in rupees + statutory friction.
  // ---------------------------------------------------------------------
  const summaryByOwner = new Map<string, OwnerTaxSummary>();
  for (const s of owners) summaryByOwner.set(s.portfolio_owner, s);

  for (const c of harvestCandidates) {
    const headroom = headroomByOwner.get(c.portfolio_owner) ?? LTCG_EXEMPTION_MINOR;
    const units = Math.min(c.eligibleUnits, Math.floor(headroom / c.gainPerUnitMinor));
    c.suggestedSellUnits = Math.max(0, units);
    headroomByOwner.set(c.portfolio_owner, headroom - c.suggestedSellUnits * c.gainPerUnitMinor);

    c.estProceedsMinor = Math.round((c.priceMinor ?? 0) * c.suggestedSellUnits);
    c.estBookedGainMinor = Math.round(c.gainPerUnitMinor * c.suggestedSellUnits);
    c.estFrictionMinor = estimateFrictionMinor(c.estProceedsMinor, c.isMutualFund);
    c.estTaxSavedBaseMinor = Math.round(c.estBookedGainMinor * LTCG_RATE);
    c.estTaxSavedWithCessMinor = Math.round(c.estTaxSavedBaseMinor * CESS_MULTIPLIER);
    c.netBenefitMinor = c.estTaxSavedWithCessMinor - c.estFrictionMinor;

    const s = summaryByOwner.get(c.portfolio_owner);
    if (s) {
      s.harvestableProceedsMinor += c.estProceedsMinor;
      s.harvestableGainMinor += c.estBookedGainMinor;
      s.harvestableFrictionMinor += c.estFrictionMinor;
      s.estTaxSavedBaseMinor += c.estTaxSavedBaseMinor;
      s.estTaxSavedWithCessMinor += c.estTaxSavedWithCessMinor;
      s.netHarvestBenefitMinor += c.netBenefitMinor;
    }
  }

  // ---------------------------------------------------------------------
  // Family totals — plain sums over the per-owner summaries.
  // ---------------------------------------------------------------------
  const familyTotals: FamilyTotals = {
    realizedEquityLtcgMinor: 0,
    realizedEquityStcgMinor: 0,
    realizedNonEquityMinor: 0,
    estimatedTaxBaseMinor: 0,
    estimatedTaxWithCessMinor: 0,
    totalLtcgHeadroomMinor: 0,
    harvestableProceedsMinor: 0,
    harvestableGainMinor: 0,
    harvestableFrictionMinor: 0,
    estTaxSavedWithCessMinor: 0,
    netHarvestBenefitMinor: 0,
    carryForwardLtclMinor: 0,
    carryForwardStclMinor: 0,
  };
  for (const s of owners) {
    familyTotals.realizedEquityLtcgMinor += s.realizedEquityLtcgMinor;
    familyTotals.realizedEquityStcgMinor += s.realizedEquityStcgMinor;
    familyTotals.realizedNonEquityMinor += s.realizedNonEquityMinor;
    familyTotals.estimatedTaxBaseMinor += s.estimatedTaxBaseMinor;
    familyTotals.estimatedTaxWithCessMinor += s.estimatedTaxWithCessMinor;
    familyTotals.totalLtcgHeadroomMinor += s.ltcgHeadroomMinor;
    familyTotals.harvestableProceedsMinor += s.harvestableProceedsMinor;
    familyTotals.harvestableGainMinor += s.harvestableGainMinor;
    familyTotals.harvestableFrictionMinor += s.harvestableFrictionMinor;
    familyTotals.estTaxSavedWithCessMinor += s.estTaxSavedWithCessMinor;
    familyTotals.netHarvestBenefitMinor += s.netHarvestBenefitMinor;
    familyTotals.carryForwardLtclMinor += s.carryForwardLtclMinor;
    familyTotals.carryForwardStclMinor += s.carryForwardStclMinor;
  }

  return { fyLabel, refDate, realizedRows, owners, harvestCandidates, turningLtcgLots, lossCandidates, lockedElssLots, familyTotals };
}

// ---------------------------------------------------------------------------
// 7. Fund-level roll-up of harvest candidates
// ---------------------------------------------------------------------------

/**
 * Group harvest candidates by fund/stock FIFO group
 * ((portfolio_owner, instrument_key || symbol || name) — exactly `group_key`)
 * with lots STRICTLY oldest-first (buyDate asc, buyTxnId asc). Groups are
 * returned best-net-benefit-first.
 */
export function groupHarvestCandidatesByFund(candidates: HarvestCandidate[]): FundHarvestGroup[] {
  const byGroup = new Map<string, HarvestCandidate[]>();
  for (const c of candidates) {
    const list = byGroup.get(c.group_key) ?? [];
    list.push(c);
    byGroup.set(c.group_key, list);
  }

  const groups: FundHarvestGroup[] = [];
  for (const [group_key, lots] of byGroup) {
    lots.sort((a, b) =>
      a.buyDate === b.buyDate ? a.buyTxnId.localeCompare(b.buyTxnId) : a.buyDate < b.buyDate ? -1 : 1,
    );
    const first = lots[0];
    groups.push({
      portfolio_owner: first.portfolio_owner,
      group_key,
      name: first.name,
      lotCount: lots.length,
      totalUnits: lots.reduce((sum, c) => sum + c.suggestedSellUnits, 0),
      estProceedsMinor: lots.reduce((sum, c) => sum + c.estProceedsMinor, 0),
      estBookedGainMinor: lots.reduce((sum, c) => sum + c.estBookedGainMinor, 0),
      estFrictionMinor: lots.reduce((sum, c) => sum + c.estFrictionMinor, 0),
      estTaxSavedWithCessMinor: lots.reduce((sum, c) => sum + c.estTaxSavedWithCessMinor, 0),
      netBenefitMinor: lots.reduce((sum, c) => sum + c.netBenefitMinor, 0),
      hasExitLoadWarning: lots.some((c) => Boolean(c.exitLoadWarning)),
      hasPreGrandfathering: lots.some((c) => c.isPreGrandfathering),
      lots,
    });
  }
  groups.sort((a, b) => b.netBenefitMinor - a.netBenefitMinor);
  return groups;
}

// ---------------------------------------------------------------------------
// FY window bounds (UTC ISO dates)
// ---------------------------------------------------------------------------

/** 'FY 2026-27' → { start: '2026-04-01', end: '2027-03-31' }; null when invalid. */
function fyBounds(fyLabel: string): { start: string; end: string } | null {
  const m = /^FY (\d{4})-(\d{2})$/.exec(String(fyLabel ?? '').trim());
  if (!m) return null;
  const startYear = Number(m[1]);
  const endYear = 2000 + Number(m[2]); // '27' → 2027
  return { start: `${startYear}-04-01`, end: `${endYear}-03-31` };
}

function fyStartISO(fyLabel: string): string {
  return fyBounds(fyLabel)?.start ?? '';
}

function fyEndISO(fyLabel: string): string {
  return fyBounds(fyLabel)?.end ?? '9999-12-31';
}
