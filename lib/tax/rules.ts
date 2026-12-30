/**
 * Versioned Indian FY (Apr 1 – Mar 31) income-tax rule tables + pure slab /
 * rebate / cess maths for the Tax Hub (Phase 2A).
 *
 * No Supabase, no React, no clock, no I/O: every money value is integer
 * paise (`*_minor`, MINOR_PER_RUPEE = 100 — see lib/money.ts), and FY labels
 * use the exact format `getIndianFY()` emits in lib/investments/taxEngine.ts
 * ('FY 2026-27'). Rule sets exist for FY 2024-25, FY 2025-26 and FY 2026-27;
 * any newer/unknown label falls back to the latest (FY 2026-27).
 *
 * Regimes implemented (contract: Phase 2A spec):
 *  - New regime (s.115BACE(2)): FY 2025-26 & FY 2026-27 slabs
 *    0–4L 0%, 4–8L 5%, 8–12L 10%, 12–16L 15%, 16–20L 20%, 20–24L 25%,
 *    >24L 30%; standard deduction ₹75,000; s.87A rebate up to ₹60,000 while
 *    normal-slab taxable income ≤ ₹12,00,000, with marginal relief just
 *    above ₹12L; employer NPS 80CCD(2) deductible up to 14% of Basic+DA.
 *    FY 2024-25: slabs 0–3L 0%, 3–7L 5%, 7–10L 10%, 10–12L 15%, 12–15L 20%,
 *    >15L 30%; std ded ₹75,000; rebate up to ₹25,000 while taxable income
 *    ≤ ₹7,00,000 (marginal relief above).
 *  - Old regime (all FYs): nil slab ₹2.5L (<60) / ₹3L (60–79) / ₹5L (80+);
 *    5% up to ₹5L, 20% up to ₹10L, 30% above ₹10L; std ded ₹50,000; rebate
 *    ₹12,500 while total income ≤ ₹5,00,000; caps 80C ₹1.5L, 80CCD(1B)
 *    ₹50k, 80TTA ₹10k / 80TTB ₹50k (senior), 24(b) ₹2L.
 *  - Special-rate capital gains (kept in sync with lib/investments/
 *    taxEngine.ts): equity LTCG 12.5% on gains above the ₹1.25L annual
 *    exemption, equity STCG 20% — the s.87A rebate NEVER touches these.
 *  - 4% Health & Education Cess on total tax (slab tax + special-rate CG).
 */

// ---------------------------------------------------------------------------
// Basic types & constants
// ---------------------------------------------------------------------------

export type AgeGroup = 'below_60' | 'senior_60_79' | 'super_80_plus';
export type TaxRegime = 'new' | 'old';

export const AGE_GROUPS: readonly AgeGroup[] = ['below_60', 'senior_60_79', 'super_80_plus'];

/** Paise per rupee (lib/money.ts MINOR_PER_RUPEE) and ₹1,00,000 in paise. */
export const PAISE_PER_RUPEE = 100;
export const LAKH_MINOR = 100_000 * PAISE_PER_RUPEE; // ₹1,00,000 = 10_000_000 paise

/** Health & Education Cess on total tax. */
export const CESS_RATE = 0.04;

/**
 * Special-rate CG rates — keep in sync with LTCG_RATE / STCG_RATE in
 * lib/investments/taxEngine.ts (12.5% equity LTCG above ₹1.25L, 20% STCG).
 */
export const SPECIAL_LTCG_RATE = 0.125;
export const SPECIAL_STCG_RATE = 0.2;

/** Annual equity-LTCG exemption: ₹1,25,000 in paise (taxEngine LTCG_EXEMPTION_MINOR). */
export const LTCG_EXEMPTION_MINOR = 12_500_000;

/** One cumulative slab band: income in (previous band top, upToMinor] at `rate`. */
export interface Slab {
  /** Band ceiling in paise; `Number.POSITIVE_INFINITY` for the top band. */
  upToMinor: number;
  /** Fractional rate (0.05 = 5%). */
  rate: number;
}

/** s.87A rebate parameters, incl. the marginal-relief shape above the ceiling. */
export interface RebateRules {
  /** Maximum rebate in paise (₹60,000 / ₹25,000 / ₹12,500). */
  limitMinor: number;
  /** Total income at or below this earns the full rebate (paise). */
  ceilingMinor: number;
  /**
   * Marginal-relief formula once income exceeds `ceilingMinor`:
   *  - 'tax-is-excess' (new regime): tax = min(slabTax, income − ceiling) —
   *    the Phase 2A contract: ₹12.80L gross (₹12.05L taxable) pays ₹5,000.
   *  - 'rebate-then-cap' (old regime, classic s.87A proviso): the full
   *    rebate applies first, then tax is capped at the excess over the
   *    ceiling — the established statutory behaviour for ≤₹5L incomes.
   */
  marginalRelief: 'tax-is-excess' | 'rebate-then-cap';
}

export interface NewRegimeRules {
  slabs: readonly Slab[];
  /** Standard deduction for salaried taxpayers (₹75,000). */
  standardDeductionMinor: number;
  rebate: RebateRules;
  /** Employer NPS 80CCD(2) cap as a fraction of Basic+DA (0.14 = 14%). */
  employerNpsCapPct: number;
}

export interface OldRegimeRules {
  /** Age-based nil-tax threshold (₹2.5L / ₹3L / ₹5L). */
  nilThresholdMinor: Record<AgeGroup, number>;
  /** 5% up to ₹5L, 20% up to ₹10L, 30% above ₹10L (applied from the nil slab). */
  slabs: readonly Slab[];
  /** Standard deduction for salaried taxpayers (₹50,000). */
  standardDeductionMinor: number;
  rebate: RebateRules;
  /** Chapter VI-A / s.24(b) deduction caps. */
  caps: {
    sec80CMinor: number;
    sec80CCD1BMinor: number;
    /** 80TTA — savings-account interest, below 60. */
    sec80TTAMinor: number;
    /** 80TTB — savings-account interest, 60 and above. */
    sec80TTBMinor: number;
    /** s.24(b) — house-property interest. */
    sec24bMinor: number;
  };
}

export interface FyRuleSet {
  fyLabel: string;
  newRegime: NewRegimeRules;
  oldRegime: OldRegimeRules;
}

// ---------------------------------------------------------------------------
// FY label parsing (same 'FY 2026-27' shape as taxEngine.getIndianFY)
// ---------------------------------------------------------------------------

const FY_LABEL_RE = /^FY (\d{4})-(\d{2})$/;

/**
 * Start calendar year of an 'FY 2026-27' label (2026), or null when the
 * label is malformed or its end-year digits disagree with the start year.
 */
export function parseFyStartYear(fyLabel: string): number | null {
  const match = FY_LABEL_RE.exec(String(fyLabel ?? '').trim());
  if (match === null) return null;
  const startYear = Number(match[1]);
  const endTwoDigit = Number(match[2]);
  if (!Number.isFinite(startYear) || startYear < 2000 || startYear > 2099) return null;
  if (endTwoDigit !== (startYear + 1) % 100) return null;
  return startYear;
}

// ---------------------------------------------------------------------------
// Pure slab / rebate / CG / cess maths
// ---------------------------------------------------------------------------

/**
 * Slab tax on `taxableMinor` under cumulative `slabs` (sorted ascending),
 * rounded to whole paise. Negative income is treated as zero.
 */
export function computeSlabTaxMinor(taxableMinor: number, slabs: readonly Slab[]): number {
  const income = Math.max(0, Math.round(taxableMinor));
  let tax = 0;
  let previousTop = 0;
  for (const slab of slabs) {
    if (income <= previousTop) break;
    const bandTop = Math.min(income, slab.upToMinor);
    tax += (bandTop - previousTop) * slab.rate;
    previousTop = slab.upToMinor;
  }
  return Math.round(tax);
}

/**
 * Tax after the s.87A rebate and marginal relief, on NORMAL-slab tax only.
 * Special-rate CG tax is never passed through here (the rebate must not wipe
 * it out). See `RebateRules.marginalRelief` for the two shapes.
 */
export function applyRebateMinor(
  slabTaxMinor: number,
  totalIncomeMinor: number,
  rebate: RebateRules,
): number {
  const slab = Math.max(0, Math.round(slabTaxMinor));
  const income = Math.max(0, Math.round(totalIncomeMinor));
  if (income <= rebate.ceilingMinor) {
    return Math.max(0, slab - rebate.limitMinor);
  }
  const excess = income - rebate.ceilingMinor;
  if (rebate.marginalRelief === 'tax-is-excess') {
    return Math.min(slab, excess);
  }
  return Math.min(Math.max(0, slab - rebate.limitMinor), excess);
}

/**
 * Special-rate equity CG tax WITHOUT cess: STCG at 20% on the full gain,
 * LTCG at 12.5% on `equityLtcgTaxableMinor` (the caller passes the slice
 * already net of the ₹1.25L annual exemption — see LTCG_EXEMPTION_MINOR).
 */
export function computeSpecialCgTaxMinor(
  equityStcgMinor: number,
  equityLtcgTaxableMinor: number,
): number {
  const stcg = Math.max(0, Math.round(equityStcgMinor)) * SPECIAL_STCG_RATE;
  const ltcg = Math.max(0, Math.round(equityLtcgTaxableMinor)) * SPECIAL_LTCG_RATE;
  return Math.round(stcg + ltcg);
}

/** 4% Health & Education Cess on total tax (slab-after-rebate + special-rate CG). */
export function computeCessMinor(totalTaxMinor: number): number {
  return Math.round(Math.max(0, Math.round(totalTaxMinor)) * CESS_RATE);
}

// ---------------------------------------------------------------------------
// Versioned rule table
// ---------------------------------------------------------------------------

const NEW_REGIME_FY2024_25: NewRegimeRules = {
  slabs: [
    { upToMinor: 3 * LAKH_MINOR, rate: 0 },
    { upToMinor: 7 * LAKH_MINOR, rate: 0.05 },
    { upToMinor: 10 * LAKH_MINOR, rate: 0.10 },
    { upToMinor: 12 * LAKH_MINOR, rate: 0.15 },
    { upToMinor: 15 * LAKH_MINOR, rate: 0.20 },
    { upToMinor: Number.POSITIVE_INFINITY, rate: 0.30 },
  ],
  standardDeductionMinor: 75_000 * PAISE_PER_RUPEE,
  rebate: {
    limitMinor: 25_000 * PAISE_PER_RUPEE,
    ceilingMinor: 7 * LAKH_MINOR,
    marginalRelief: 'tax-is-excess',
  },
  // Pre-FY-2025-26 the 80CCD(2) employer-NPS cap was the classical 10%.
  employerNpsCapPct: 0.10,
};

const NEW_REGIME_FY2025_26: NewRegimeRules = {
  slabs: [
    { upToMinor: 4 * LAKH_MINOR, rate: 0 },
    { upToMinor: 8 * LAKH_MINOR, rate: 0.05 },
    { upToMinor: 12 * LAKH_MINOR, rate: 0.10 },
    { upToMinor: 16 * LAKH_MINOR, rate: 0.15 },
    { upToMinor: 20 * LAKH_MINOR, rate: 0.20 },
    { upToMinor: 24 * LAKH_MINOR, rate: 0.25 },
    { upToMinor: Number.POSITIVE_INFINITY, rate: 0.30 },
  ],
  standardDeductionMinor: 75_000 * PAISE_PER_RUPEE,
  rebate: {
    limitMinor: 60_000 * PAISE_PER_RUPEE,
    ceilingMinor: 12 * LAKH_MINOR,
    marginalRelief: 'tax-is-excess',
  },
  employerNpsCapPct: 0.14,
};

const OLD_REGIME: OldRegimeRules = {
  nilThresholdMinor: {
    below_60: 250_000 * PAISE_PER_RUPEE,
    senior_60_79: 300_000 * PAISE_PER_RUPEE,
    super_80_plus: 500_000 * PAISE_PER_RUPEE,
  },
  slabs: [
    { upToMinor: 5 * LAKH_MINOR, rate: 0.05 },
    { upToMinor: 10 * LAKH_MINOR, rate: 0.20 },
    { upToMinor: Number.POSITIVE_INFINITY, rate: 0.30 },
  ],
  standardDeductionMinor: 50_000 * PAISE_PER_RUPEE,
  rebate: {
    limitMinor: 12_500 * PAISE_PER_RUPEE,
    ceilingMinor: 5 * LAKH_MINOR,
    marginalRelief: 'rebate-then-cap',
  },
  caps: {
    sec80CMinor: 150_000 * PAISE_PER_RUPEE,
    sec80CCD1BMinor: 50_000 * PAISE_PER_RUPEE,
    sec80TTAMinor: 10_000 * PAISE_PER_RUPEE,
    sec80TTBMinor: 50_000 * PAISE_PER_RUPEE,
    sec24bMinor: 2 * LAKH_MINOR,
  },
};

const FY_2026_27: FyRuleSet = {
  fyLabel: 'FY 2026-27',
  newRegime: NEW_REGIME_FY2025_26, // slabs unchanged from FY 2025-26
  oldRegime: OLD_REGIME,
};

const RULES_BY_LABEL: Readonly<Record<string, FyRuleSet | undefined>> = {
  'FY 2024-25': { fyLabel: 'FY 2024-25', newRegime: NEW_REGIME_FY2024_25, oldRegime: OLD_REGIME },
  'FY 2025-26': { fyLabel: 'FY 2025-26', newRegime: NEW_REGIME_FY2025_26, oldRegime: OLD_REGIME },
  'FY 2026-27': FY_2026_27,
};

/** Latest rule set (FY 2026-27) — the fallback for newer / unknown FY labels. */
export const LATEST_FY_RULES: FyRuleSet = FY_2026_27;

/**
 * Rule set for an FY label. Malformed labels and FYs newer than the table
 * fall back to LATEST_FY_RULES (FY 2026-27).
 */
export function fyRulesFor(fyLabel: string): FyRuleSet {
  const label = String(fyLabel ?? '').trim();
  return RULES_BY_LABEL[label] ?? LATEST_FY_RULES;
}

/** True when `value` is one of the three statutory age groups. */
export function isAgeGroup(value: unknown): value is AgeGroup {
  return value === 'below_60' || value === 'senior_60_79' || value === 'super_80_plus';
}
