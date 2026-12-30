/**
 * Pure Tax-Hub projection & New-vs-Old comparison engine (Phase 2A).
 *
 * No Supabase, no React, no clock, no I/O: this module consumes a
 * `TaxProfileData` record (the JSONB shape stored in public.tax_profiles —
 * every money field is integer paise, `*_minor`) plus the versioned rule
 * table in ./rules.ts, and returns a full-FY projection, the regime
 * comparison and prioritised plain-English saving suggestions.
 *
 * Flow per regime (Phase 2A contract):
 *   Gross Income → Exemptions/Std Ded → Deductions → Taxable Slab Income
 *   → Slab Tax → Rebate/Marginal Relief → Special-Rate CG Tax → 4% Cess
 *   → minus TDS & Advance Tax = Net Payable / Refund.
 *
 * Income heads folded into NORMAL (slab-rate) income: salary, other income
 * (interest / rent / family pension), dividends, and non-equity capital
 * gains (taxEngine taxes non-equity gains at slab rate). Equity LTCG/STCG
 * are special-rate and bypass the slab/rebate machinery entirely — the s.87A
 * rebate never touches them.
 */

import { formatINR } from '../money';
import {
  applyRebateMinor,
  CESS_RATE,
  computeCessMinor,
  computeSlabTaxMinor,
  computeSpecialCgTaxMinor,
  fyRulesFor,
  isAgeGroup,
  LAKH_MINOR,
  PAISE_PER_RUPEE,
  SPECIAL_LTCG_RATE,
  type AgeGroup,
  type FyRuleSet,
  type Slab,
  type TaxRegime,
} from './rules';

// ---------------------------------------------------------------------------
// Input types — all money in integer paise (`*_minor`)
// ---------------------------------------------------------------------------

/** Salary run-rate inputs from a monthly payslip (YTD + monthly). */
export interface PayslipInputs {
  /** Months of the FY already elapsed (clamped to 0–12 by the projection). */
  monthsElapsed: number;
  grossSalaryYtdMinor: number;
  grossSalaryMonthlyMinor: number;
  /** Basic + DA — the base for the 80CCD(2) employer-NPS cap. */
  basicYtdMinor: number;
  basicMonthlyMinor: number;
  employerNpsYtdMinor: number;
  employerNpsMonthlyMinor: number;
  profTaxYtdMinor: number;
  profTaxMonthlyMinor: number;
  tdsYtdMinor: number;
  tdsMonthlyMinor: number;
}

/** Full-year figures straight off Form 16 — no projection needed. */
export interface Form16Inputs {
  grossSalaryMinor: number;
  /** Exempt allowances (HRA / LTA exemption) — Part B gross is net of these. */
  exemptAllowancesMinor?: number;
  /** Basic + DA — the base for the 80CCD(2) employer-NPS cap. */
  basicMinor: number;
  employerNpsMinor: number;
  profTaxMinor: number;
  tdsMinor: number;
}

/** Old-regime Chapter VI-A / s.24(b) deduction claims (pre-cap). */
export interface DeductionInputs {
  /** 80CCE (80C + 80CCD(1) + 80CCD(1B) combined statutory bar applies). */
  sec80CMinor: number;
  /** 80D — health insurance, self+family + parents combined claim (pre-cap). */
  sec80DMinor?: number;
  /** 80CCD(1B) — self-funded NPS Tier-1, additional to 80C. */
  sec80CCD1BMinor: number;
  /** 80TTA — savings-interest deduction claim (below 60). */
  sec80TTAMinor: number;
  /** 80TTB — savings-interest deduction claim (60 and above). */
  sec80TTBMinor: number;
  /** s.24(b) — house-property interest claim. */
  sec24bMinor: number;
}

/** Non-salary, non-capital-gains income heads. */
export interface OtherIncomeInputs {
  /** Savings bank interest — also the base for 80TTA/80TTB. */
  interestIncomeMinor: number;
  /** FD / other interest (slab-rate; NOT part of the 80TTA/80TTB base). */
  fdInterestMinor?: number;
  /** SGB interest (slab-rate; SGB redemption gains at maturity are exempt). */
  sgbInterestMinor?: number;
  /** Rent, family pension, fees, etc. */
  otherIncomeMinor: number;
}

/** Taxes already paid during the FY. */
export interface TaxesPaidInputs {
  /** Salary-side TDS override (Form 16 Part A / payslip projection). */
  tdsMinor: number;
  /** Non-salary TDS u/s 194/195 (dividends, FD interest, rent, …). */
  otherTdsMinor?: number;
  advanceTaxMinor: number;
}

/** The `data` JSONB payload of one public.tax_profiles row. */
export interface TaxProfileData {
  inputMode: 'payslip' | 'form16';
  payslip?: PayslipInputs;
  form16?: Form16Inputs;
  deductions: DeductionInputs;
  otherIncome: OtherIncomeInputs;
  taxesPaid: TaxesPaidInputs;
}

// ---------------------------------------------------------------------------
// Payslip projection
// ---------------------------------------------------------------------------

/** Full-FY salary-side projection (paise). */
export interface AnnualSalaryProjection {
  grossSalaryMinor: number;
  /** Basic + DA, full FY. */
  basicMinor: number;
  employerNpsMinor: number;
  profTaxMinor: number;
  tdsMinor: number;
  /** Clamped to 0–12. */
  monthsElapsed: number;
  /** `12 − monthsElapsed`, also clamped to 0–12. */
  remainingMonths: number;
}

function clampInt(value: number, min: number, max: number): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function nonNegativeMinor(value: number | undefined): number {
  const n = Math.round(Number(value ?? 0));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Project full-FY salary figures from a monthly payslip: YTD plus
 * `monthly × remainingMonths`, where remainingMonths = 12 − monthsElapsed
 * (both monthsElapsed and the projection clamped to 0–12).
 */
export function projectAnnualFromPayslip(payslip: PayslipInputs): AnnualSalaryProjection {
  const monthsElapsed = clampInt(payslip.monthsElapsed, 0, 12);
  const remainingMonths = clampInt(12 - monthsElapsed, 0, 12);
  const project = (ytdMinor: number, monthlyMinor: number): number =>
    nonNegativeMinor(ytdMinor) + nonNegativeMinor(monthlyMinor) * remainingMonths;
  return {
    grossSalaryMinor: project(payslip.grossSalaryYtdMinor, payslip.grossSalaryMonthlyMinor),
    basicMinor: project(payslip.basicYtdMinor, payslip.basicMonthlyMinor),
    employerNpsMinor: project(payslip.employerNpsYtdMinor, payslip.employerNpsMonthlyMinor),
    profTaxMinor: project(payslip.profTaxYtdMinor, payslip.profTaxMonthlyMinor),
    tdsMinor: project(payslip.tdsYtdMinor, payslip.tdsMonthlyMinor),
    monthsElapsed,
    remainingMonths,
  };
}

// ---------------------------------------------------------------------------
// Comparison inputs & results
// ---------------------------------------------------------------------------

export interface TaxComparisonInput {
  /** 'FY 2026-27' label — the format taxEngine.getIndianFY() emits. */
  fy: string;
  ageGroup: AgeGroup;
  profile: TaxProfileData;
  /** Dividends — slab-rate head (Income from Other Sources). */
  dividendsMinor: number;
  /** Equity STCG — special-rate 20% on the full gain. */
  equityStcgMinor: number;
  /** Equity LTCG above the ₹1.25L exemption — special-rate 12.5%. */
  equityLtcgTaxableMinor: number;
  /** Non-equity gains — slab-rate head (taxEngine taxes them at slab rate). */
  nonEquityGainMinor: number;
  /** Unused slice of the ₹1.25L equity-LTCG exemption (paise). */
  ltcgHeadroomMinor: number;
}

export interface RegimeOutcome {
  regime: TaxRegime;
  grossIncomeMinor: number;
  /** Standard deduction (+ employer NPS 80CCD(2) under the new regime). */
  exemptionsMinor: number;
  /** Chapter VI-A / s.24(b) — old regime only. */
  deductionsMinor: number;
  taxableIncomeMinor: number;
  /** Slab tax BEFORE the s.87A rebate. */
  slabTaxMinor: number;
  /** Slab tax AFTER rebate + marginal relief (special-rate CG excluded). */
  taxAfterRebateMinor: number;
  specialCgTaxMinor: number;
  cessMinor: number;
  /** taxAfterRebate + special-rate CG + cess. */
  totalTaxMinor: number;
  tdsCreditMinor: number;
  advanceTaxMinor: number;
  /** totalTax − TDS − advance tax; negative = refund due. */
  netPayableMinor: number;
}

export type TaxSuggestionId =
  | 'advance-tax-234bc'
  | 'ltcg-headroom'
  | 'employer-nps-80ccd2'
  | 'old-80c-gap'
  | 'old-80ccd1b-gap';

export interface TaxSuggestion {
  id: TaxSuggestionId;
  /** 1 = most urgent; sorted ascending by the caller if re-sorted. */
  priority: number;
  title: string;
  detail: string;
  /** Estimated tax (or interest) saved in paise — always > 0. */
  estimatedSavingMinor: number;
}

export interface TaxComparisonResult {
  fy: string;
  ageGroup: AgeGroup;
  newRegime: RegimeOutcome;
  oldRegime: RegimeOutcome;
  /** Lower-total-tax regime; ties go to 'new' (the default regime). */
  recommendedRegime: TaxRegime;
  /** What the recommendation saves vs the other regime (0 when tied). */
  savingsMinor: number;
  /**
   * Extra old-regime deductions that would make Old match New (0 when Old
   * already pays ≤ New). Estimate at the marginal slab rate incl. cess;
   * `Number.POSITIVE_INFINITY` only in unreachable edge cases.
   */
  oldRegimeBreakEvenExtraDeductionMinor: number;
  /** True when the recommended regime still owes > ₹10,000 net. */
  advanceTaxWarning: boolean;
  suggestions: TaxSuggestion[];
}

/** s.234B/234C warning threshold: ₹10,000 net payable (paise). */
const ADVANCE_TAX_WARNING_THRESHOLD_MINOR = 10_000 * PAISE_PER_RUPEE;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Full-FY salary side: payslip projection, or Form 16 figures as-is. */
function resolveSalaryProfile(profile: TaxProfileData): AnnualSalaryProjection {
  if (profile.inputMode === 'payslip') {
    if (!profile.payslip) {
      throw new RangeError('taxProfileCalc: inputMode "payslip" requires payslip inputs');
    }
    return projectAnnualFromPayslip(profile.payslip);
  }
  if (!profile.form16) {
    throw new RangeError('taxProfileCalc: inputMode "form16" requires form16 inputs');
  }
  return {
    grossSalaryMinor: nonNegativeMinor(profile.form16.grossSalaryMinor),
    basicMinor: nonNegativeMinor(profile.form16.basicMinor),
    employerNpsMinor: nonNegativeMinor(profile.form16.employerNpsMinor),
    profTaxMinor: nonNegativeMinor(profile.form16.profTaxMinor),
    tdsMinor: nonNegativeMinor(profile.form16.tdsMinor),
    monthsElapsed: 12,
    remainingMonths: 0,
  };
}

/** Slab rate that applies to the marginal rupee of `taxableMinor`. */
function marginalRateAtMinor(taxableMinor: number, slabs: readonly Slab[]): number {
  const income = Math.max(0, Math.round(taxableMinor));
  for (const slab of slabs) {
    if (income <= slab.upToMinor) return slab.rate;
  }
  const top = slabs[slabs.length - 1];
  return top === undefined ? 0 : top.rate;
}

/** Old-regime slabs prefixed with the age-based 0% nil band. */
function oldRegimeSlabsFor(ageGroup: AgeGroup, rules: FyRuleSet): Slab[] {
  const nilMinor = rules.oldRegime.nilThresholdMinor[ageGroup];
  return [{ upToMinor: nilMinor, rate: 0 }, ...rules.oldRegime.slabs];
}

/**
 * Statutory 80D combined bar (self+family part + parents part): ₹25k each
 * below 60, ₹50k each senior. The profile carries ONE age group, so it
 * proxies both insured parties: below_60 → ₹50k combined; 60+ → ₹1L combined.
 */
const SEC_80D_COMBINED_CAP_MINOR: Record<AgeGroup, number> = {
  below_60: 50_000 * PAISE_PER_RUPEE,
  senior_60_79: 1_00_000 * PAISE_PER_RUPEE,
  super_80_plus: 1_00_000 * PAISE_PER_RUPEE,
};

/**
 * Old-regime Chapter VI-A / s.24(b) deductions after the Phase 2A caps.
 * 80TTA (below 60) vs 80TTB (60+) is age-selected; either way the claim can
 * never exceed the savings-interest base. 80C and 80CCD(1B) are capped
 * separately per the Phase 2A spec (no 80CCE aggregation in this phase).
 */
function oldRegimeDeductionsMinor(
  profile: TaxProfileData,
  ageGroup: AgeGroup,
  interestIncomeMinor: number,
  rules: FyRuleSet,
): number {
  const caps = rules.oldRegime.caps;
  const claims = profile.deductions;
  const interestBase = nonNegativeMinor(interestIncomeMinor);
  const savingsDeduction = ageGroup === 'below_60'
    ? Math.min(nonNegativeMinor(claims.sec80TTAMinor), caps.sec80TTAMinor, interestBase)
    : Math.min(nonNegativeMinor(claims.sec80TTBMinor), caps.sec80TTBMinor, interestBase);
  return (
    Math.min(nonNegativeMinor(claims.sec80CMinor), caps.sec80CMinor) +
    Math.min(nonNegativeMinor(claims.sec80DMinor), SEC_80D_COMBINED_CAP_MINOR[ageGroup]) +
    Math.min(nonNegativeMinor(claims.sec80CCD1BMinor), caps.sec80CCD1BMinor) +
    savingsDeduction +
    Math.min(nonNegativeMinor(claims.sec24bMinor), caps.sec24bMinor)
  );
}

// ---------------------------------------------------------------------------
// Per-regime computation
// ---------------------------------------------------------------------------

function computeRegimeOutcome(
  regime: TaxRegime,
  input: TaxComparisonInput,
  salary: AnnualSalaryProjection,
  rules: FyRuleSet,
): RegimeOutcome {
  const other = input.profile.otherIncome;
  // Form 16 Part B gross includes exempt allowances (HRA/LTA); they are not
  // taxable, so the salary head is net of them. Payslip gross is fully taxable.
  const exemptAllowancesMinor = input.profile.inputMode === 'form16'
    ? nonNegativeMinor(input.profile.form16?.exemptAllowancesMinor)
    : 0;
  // Gross income: salary + other income + dividends + non-equity CG (all
  // slab-rate heads). Equity STCG/LTCG stay out — they are special-rate.
  const grossIncomeMinor =
    Math.max(0, salary.grossSalaryMinor - exemptAllowancesMinor) +
    nonNegativeMinor(other.interestIncomeMinor) +
    nonNegativeMinor(other.fdInterestMinor) +
    nonNegativeMinor(other.sgbInterestMinor) +
    nonNegativeMinor(other.otherIncomeMinor) +
    nonNegativeMinor(input.dividendsMinor) +
    nonNegativeMinor(input.nonEquityGainMinor);

  let exemptionsMinor: number;
  let deductionsMinor: number;
  let taxableIncomeMinor: number;
  let slabTaxMinor: number;

  if (regime === 'new') {
    const nr = rules.newRegime;
    // Sec 16(ia): the standard deduction applies ONLY to salary income —
    // cap it at the projected gross salary (₹0 when there is no salary at all,
    // e.g. an empty profile or a non-salaried PAN with only dividends/interest).
    const stdDeductionMinor = Math.min(salary.grossSalaryMinor, nr.standardDeductionMinor);
    // Employer NPS 80CCD(2): deductible up to 14% of Basic+DA (10% in FY 2024-25).
    const npsCapMinor = Math.floor(salary.basicMinor * nr.employerNpsCapPct);
    exemptionsMinor = stdDeductionMinor + Math.min(salary.employerNpsMinor, npsCapMinor);
    deductionsMinor = 0; // Chapter VI-A is not allowed under the new regime.
    taxableIncomeMinor = Math.max(0, grossIncomeMinor - exemptionsMinor - deductionsMinor);
    slabTaxMinor = computeSlabTaxMinor(taxableIncomeMinor, nr.slabs);
  } else {
    const or = rules.oldRegime;
    // Sec 16(ia): same salary-only cap on the Old-regime standard deduction.
    exemptionsMinor = Math.min(salary.grossSalaryMinor, or.standardDeductionMinor);
    deductionsMinor = oldRegimeDeductionsMinor(input.profile, input.ageGroup, other.interestIncomeMinor, rules);
    taxableIncomeMinor = Math.max(0, grossIncomeMinor - exemptionsMinor - deductionsMinor);
    slabTaxMinor = computeSlabTaxMinor(taxableIncomeMinor, oldRegimeSlabsFor(input.ageGroup, rules));
  }

  const rebate = regime === 'new' ? rules.newRegime.rebate : rules.oldRegime.rebate;
  const taxAfterRebateMinor = applyRebateMinor(slabTaxMinor, taxableIncomeMinor, rebate);
  // Special-rate CG bypasses slab + rebate entirely; cess applies on top.
  const specialCgTaxMinor = computeSpecialCgTaxMinor(input.equityStcgMinor, input.equityLtcgTaxableMinor);
  const cessMinor = computeCessMinor(taxAfterRebateMinor + specialCgTaxMinor);
  const totalTaxMinor = taxAfterRebateMinor + specialCgTaxMinor + cessMinor;

  // taxesPaid.tdsMinor overrides the salary-side TDS when explicitly set;
  // otherTdsMinor (u/s 194/195 on dividends/FD/rent, …) is always additive.
  const tdsCreditMinor = (nonNegativeMinor(input.profile.taxesPaid.tdsMinor) > 0
    ? nonNegativeMinor(input.profile.taxesPaid.tdsMinor)
    : salary.tdsMinor) + nonNegativeMinor(input.profile.taxesPaid.otherTdsMinor);
  const advanceTaxMinor = nonNegativeMinor(input.profile.taxesPaid.advanceTaxMinor);

  return {
    regime,
    grossIncomeMinor,
    exemptionsMinor,
    deductionsMinor,
    taxableIncomeMinor,
    slabTaxMinor,
    taxAfterRebateMinor,
    specialCgTaxMinor,
    cessMinor,
    totalTaxMinor,
    tdsCreditMinor,
    advanceTaxMinor,
    netPayableMinor: totalTaxMinor - tdsCreditMinor - advanceTaxMinor,
  };
}

// ---------------------------------------------------------------------------
// Plain-English saving suggestions (prioritised, each with an ₹ estimate)
// ---------------------------------------------------------------------------

function buildSuggestions(
  input: TaxComparisonInput,
  salary: AnnualSalaryProjection,
  rules: FyRuleSet,
  newRegime: RegimeOutcome,
  oldRegime: RegimeOutcome,
  recommendedRegime: TaxRegime,
  recommended: RegimeOutcome,
  breakEvenMinor: number,
): TaxSuggestion[] {
  const suggestions: TaxSuggestion[] = [];

  // 1 — Advance tax (time-critical): s.234B/234C interest ≈ 1%/month.
  if (recommended.netPayableMinor > ADVANCE_TAX_WARNING_THRESHOLD_MINOR) {
    suggestions.push({
      id: 'advance-tax-234bc',
      priority: 1,
      title: 'Pay advance tax before the next instalment date',
      detail: `You still owe about ${formatINR(recommended.netPayableMinor)} under the ${recommendedRegime === 'new' ? 'new' : 'old'} regime. Unpaid advance tax attracts s.234B/234C interest of ~1% per month on the shortfall.`,
      estimatedSavingMinor: Math.round(recommended.netPayableMinor * 0.01),
    });
  }

  // 2 — LTCG harvesting headroom: the ₹1.25L exemption is use-it-or-lose-it.
  const headroomMinor = nonNegativeMinor(input.ltcgHeadroomMinor);
  if (headroomMinor > 0) {
    suggestions.push({
      id: 'ltcg-headroom',
      priority: 2,
      title: 'Use your unused ₹1.25L equity-LTCG exemption',
      detail: `${formatINR(headroomMinor)} of the annual ₹1,25,000 exemption is still free. Booking gains (or harvesting losses to reset cost basis) within it is tax-free this FY and avoids 12.5% tax when you eventually sell.`,
      estimatedSavingMinor: Math.round(headroomMinor * SPECIAL_LTCG_RATE),
    });
  }

  // 3 — Employer NPS 80CCD(2) gap (allowed in the new regime only).
  const nr = rules.newRegime;
  const npsCapMinor = Math.floor(salary.basicMinor * nr.employerNpsCapPct);
  const npsGapMinor = npsCapMinor - salary.employerNpsMinor;
  const npsMarginal = marginalRateAtMinor(newRegime.taxableIncomeMinor, nr.slabs);
  const npsSavingMinor = Math.round(npsGapMinor * npsMarginal * (1 + CESS_RATE));
  if (npsGapMinor > 0 && npsSavingMinor > 0) {
    suggestions.push({
      id: 'employer-nps-80ccd2',
      priority: 3,
      title: 'Top up employer NPS to the 80CCD(2) cap',
      detail: `Employer NPS is ${formatINR(salary.employerNpsMinor)} against the ${Math.round(nr.employerNpsCapPct * 100)}%-of-Basic+DA cap of ${formatINR(npsCapMinor)}. Routing ${formatINR(npsGapMinor)} more into NPS Tier-1 makes it deductible even in the new regime (assumes the top-up is CTC-neutral).`,
      estimatedSavingMinor: npsSavingMinor,
    });
  }

  // 4/5 — Old-regime 80C / 80CCD(1B) fill-up, only when Old is within reach:
  // already recommended, or the break-even gap is ≤ ₹2L of deductions.
  const oldWithinReach = recommendedRegime === 'old'
    || (Number.isFinite(breakEvenMinor) && breakEvenMinor <= 2 * LAKH_MINOR);
  if (oldWithinReach) {
    const oldMarginal = marginalRateAtMinor(
      oldRegime.taxableIncomeMinor,
      oldRegimeSlabsFor(input.ageGroup, rules),
    );
    const perRupeeSavingPct = Math.round(oldMarginal * (1 + CESS_RATE) * 100);
    const caps = rules.oldRegime.caps;
    const claims = input.profile.deductions;

    const claimed80CMinor = nonNegativeMinor(claims.sec80CMinor);
    const head80CMinor = caps.sec80CMinor - Math.min(claimed80CMinor, caps.sec80CMinor);
    const saving80CMinor = Math.round(head80CMinor * oldMarginal * (1 + CESS_RATE));
    if (head80CMinor > 0 && saving80CMinor > 0) {
      suggestions.push({
        id: 'old-80c-gap',
        priority: 4,
        title: 'Fill the 80C headroom (Old regime)',
        detail: `80C claims are ${formatINR(claimed80CMinor)} against the ${formatINR(caps.sec80CMinor)} cap (ELSS / PPF / EPF / life-insurance premium…). Each extra rupee saves ~${perRupeeSavingPct}% at your Old-regime slab rate.`,
        estimatedSavingMinor: saving80CMinor,
      });
    }

    const claimed1BMinor = nonNegativeMinor(claims.sec80CCD1BMinor);
    const head1BMinor = caps.sec80CCD1BMinor - Math.min(claimed1BMinor, caps.sec80CCD1BMinor);
    const saving1BMinor = Math.round(head1BMinor * oldMarginal * (1 + CESS_RATE));
    if (head1BMinor > 0 && saving1BMinor > 0) {
      suggestions.push({
        id: 'old-80ccd1b-gap',
        priority: 5,
        title: 'Use the 80CCD(1B) NPS headroom (Old regime)',
        detail: `Self-funded NPS Tier-1 claims are ${formatINR(claimed1BMinor)} against the ${formatINR(caps.sec80CCD1BMinor)} 80CCD(1B) cap. Each extra rupee saves ~${perRupeeSavingPct}% at your Old-regime slab rate.`,
        estimatedSavingMinor: saving1BMinor,
      });
    }
  }

  return suggestions;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Full-FY New-vs-Old comparison for one tax profile. Pure: no clock, no I/O.
 * Unknown/malformed FY labels fall back to the latest rule set (FY 2026-27);
 * an unrecognised `ageGroup` is treated as 'below_60'.
 */
export function computeTaxComparison(input: TaxComparisonInput): TaxComparisonResult {
  const rules = fyRulesFor(input.fy);
  const ageGroup: AgeGroup = isAgeGroup(input.ageGroup) ? input.ageGroup : 'below_60';
  const normalized: TaxComparisonInput = { ...input, ageGroup };

  const salary = resolveSalaryProfile(input.profile);
  const newRegime = computeRegimeOutcome('new', normalized, salary, rules);
  const oldRegime = computeRegimeOutcome('old', normalized, salary, rules);

  // Ties go to the default regime ('new').
  const recommendedRegime: TaxRegime = oldRegime.totalTaxMinor < newRegime.totalTaxMinor ? 'old' : 'new';
  const recommended = recommendedRegime === 'new' ? newRegime : oldRegime;
  const otherRegime = recommendedRegime === 'new' ? oldRegime : newRegime;
  const savingsMinor = Math.max(0, otherRegime.totalTaxMinor - recommended.totalTaxMinor);

  // Break-even: extra Old-regime deductions needed for Old to match New,
  // estimated at the marginal slab rate incl. cess.
  let breakEvenMinor = 0;
  if (oldRegime.totalTaxMinor > newRegime.totalTaxMinor) {
    const marginal = marginalRateAtMinor(
      oldRegime.taxableIncomeMinor,
      oldRegimeSlabsFor(ageGroup, rules),
    );
    breakEvenMinor = marginal > 0
      ? Math.ceil((oldRegime.totalTaxMinor - newRegime.totalTaxMinor) / (marginal * (1 + CESS_RATE)))
      : Number.POSITIVE_INFINITY;
  }

  const advanceTaxWarning = recommended.netPayableMinor > ADVANCE_TAX_WARNING_THRESHOLD_MINOR;
  const suggestions = buildSuggestions(
    normalized, salary, rules, newRegime, oldRegime, recommendedRegime, recommended, breakEvenMinor,
  );

  return {
    fy: rules.fyLabel,
    ageGroup,
    newRegime,
    oldRegime,
    recommendedRegime,
    savingsMinor,
    oldRegimeBreakEvenExtraDeductionMinor: breakEvenMinor,
    advanceTaxWarning,
    suggestions,
  };
}
