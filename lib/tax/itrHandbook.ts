/**
 * Pure ITR-2 Schedule Pack Builder & Schedule 112A CSV Exporter (Phase 4A).
 *
 * No Supabase, no React, no clock, no I/O: every money value is integer
 * paise (`*_minor`, MINOR_PER_RUPEE = 100 — see lib/money.ts) and every date
 * is a 'YYYY-MM-DD' string. The pack mirrors the income-tax e-filing portal's
 * ITR-2 order so the UI can render one "portal copy" sheet:
 *
 *   1. Context        — FY/AY, recommended form, regime, forecast-mode flag
 *   2. Schedule S     — Salary u/s 17(1) … Net Taxable Salary
 *   3. Schedule CG    — 111A / 112A / non-equity / b/f losses + s.234C Q1–Q5
 *   4. Schedule 112A  — scrip-wise equity LTCG lots (CSV-exportable)
 *   5. Schedule OS    — dividends / interest + s.234C Q1–Q5 dividend rows
 *   6. Schedule VI-A  — 80CCD(2) + old-regime Chapter VI-A claims
 *   7. Schedule TDS   — TDS / advance tax + Part B-TTI totals
 *   8. Pre-flight     — AIS / TIS / 26AS verification checklist
 *
 * Money reconciliation: `partBTTI` totals are taken verbatim from the
 * `computeTaxComparison` outcome for the selected regime (the Phase 2A
 * source of truth), so the pack can never drift from the comparison engine.
 * The Indian ITR portal rounds income/tax fields to whole rupees — use
 * `roundItrRupees` / each row's `copyValue` for 1-click portal copy.
 */

import {
  ITR_QUARTERS,
  type ItrQuarterKey,
  type ItrQuarterSplit,
} from './itrQuarters';
import {
  fyRulesFor,
  parseFyStartYear,
  type AgeGroup,
  type TaxRegime,
} from './rules';
import {
  projectAnnualFromPayslip,
  type TaxComparisonResult,
  type TaxProfileData,
} from './taxProfileCalc';
import type { TaxReport } from '../investments/taxEngine';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PAISE_PER_RUPEE = 100;

/** Indian ITR portal rounds income/tax fields to the nearest whole rupee. */
export function roundItrRupees(minorPaise: number): number {
  const n = Math.round(Number(minorPaise));
  if (!Number.isFinite(n)) return 0;
  return Math.round(n / PAISE_PER_RUPEE);
}

/** Integer-rupee string for 1-click portal copy ('12345', never '12345.00'). */
function copyRupees(minorPaise: number): string {
  return String(roundItrRupees(minorPaise));
}

/**
 * 'FY 2026-27' → 'AY 2027-28' (the assessment year following the FY).
 * Returns '' for malformed labels (never throws — the pack renders captions).
 */
export function fyToAssessmentYear(fy: string): string {
  const startYear = parseFyStartYear(String(fy ?? '').trim());
  if (startYear === null) return '';
  return `AY ${startYear + 1}-${String((startYear + 2) % 100).padStart(2, '0')}`;
}

/**
 * ISIN shape: 2 letters + 9 alphanumerics + 1 check digit (12 chars).
 * taxEngine's group_key is `owner|INSTRUMENT_KEY` uppercased, and equities
 * carry their ISIN as instrument_key (see lib/investments/vrExcelParser.ts),
 * so the ISIN is recovered from the group key when it looks like one.
 */
const ISIN_SHAPE_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;

export function extractIsinFromGroupKey(groupKey: string): string {
  const raw = String(groupKey ?? '');
  const pipe = raw.indexOf('|');
  const instrument = pipe >= 0 ? raw.slice(pipe + 1) : raw;
  return ISIN_SHAPE_RE.test(instrument) ? instrument : '';
}

/** Units without float noise: 10 → '10', 10.5 → '10.5', NaN → ''. */
function formatUnits(units: number): string {
  const n = Number(units);
  if (!Number.isFinite(n)) return '';
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(6)));
}

/** RFC-4180: quote a cell when it contains a quote, comma or newline. */
function csvQuote(cell: string): string {
  return /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/**
 * CSV formula-injection neutralisation: a string cell starting with =, +, -
 * or @ is prefixed with an apostrophe so Excel/Sheets treat it as text
 * ('=SUM(...)' never executes). Applied to string cells only — numeric cells
 * are written as plain numbers, which Excel parses as numbers, not formulas.
 */
function neutralizeCsvString(value: string): string {
  const s = String(value ?? '');
  if (s.length > 0 && '=+-@'.includes(s.charAt(0))) return `'${s}`;
  return s;
}

function nonNegativeMinor(value: number | undefined): number {
  const n = Math.round(Number(value ?? 0));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ---------------------------------------------------------------------------
// Public row types
// ---------------------------------------------------------------------------

/** One portal row: label + hint + paise amount + integer-rupee copy string. */
export interface ItrPortalRow {
  /** Portal row label, e.g. '1. Salary u/s 17(1)'. */
  label: string;
  /** Helper text for the portal field (incl. 'N/A in New Regime' notes). */
  portalHint: string;
  /** Integer paise. */
  amountMinor: number;
  /** Integer-rupee string for 1-click portal copy. */
  copyValue: string;
  /** False → the UI marks the row 'N/A in New Regime' (etc.). */
  applicable: boolean;
}

/** One s.234C quarterly bucket row (q1 … q5, statutory order). */
export interface ItrQuarterlyRow {
  key: ItrQuarterKey;
  /** Statutory period label, e.g. 'Up to 15 Jun'. */
  label: string;
  amountMinor: number;
  copyValue: string;
  /** Number of items that fell in this bucket. */
  count: number;
}

/** One Schedule 112A scrip-wise equity LTCG lot (money in paise). */
export interface Schedule112aLot {
  /** ISIN recovered from the FIFO group key; '' when unknown. */
  isin: string;
  name: string;
  units: number;
  /** Per-unit sale price (whole paise). */
  salePricePerUnitMinor: number;
  fullSaleValueMinor: number;
  costOfAcquisitionMinor: number;
  /**
   * FMV on 31-Jan-2018 (grandfathering). taxReport does not carry market
   * FMVs, so the builder emits null — the UI should ask for broker contract
   * notes only for lots bought before 2018-02-01.
   */
  fmv31Jan2018Minor: number | null;
  gainMinor: number;
  /** Sell date, 'YYYY-MM-DD'. */
  sellDate: string;
}

// ---------------------------------------------------------------------------
// Pack input & output types
// ---------------------------------------------------------------------------

export interface ItrHandbookPackInput {
  /** Owner slug the pack is scoped to (matches taxReport owners' portfolio_owner). */
  owner: string;
  /** 'FY 2026-27' label — the format taxEngine.getIndianFY() emits. */
  fy: string;
  ageGroup: AgeGroup;
  regime: TaxRegime;
  /** computeTaxComparison result — the Phase 2A source of truth for totals. */
  comparison: TaxComparisonResult;
  profile: TaxProfileData;
  /** computeTaxReport result — realized rows + per-owner summary. */
  taxReport: TaxReport;
  /**
   * s.234C quarterly split of the FY's dividends, e.g.
   * bucketByItrQuarter(fyDividendRows, r => r.txn_date, r => r.amount_minor).
   */
  dividendsByQuarter: ItrQuarterSplit;
  /**
   * s.234C quarterly split of realized CG rows, e.g.
   * bucketByItrQuarter(fyRealizedRows, r => r.sellDate, r => r.gainMinor).
   */
  cgByQuarter: ItrQuarterSplit;
}

/** The portal-ordered pack returned by buildItrHandbookPack. */
export interface ItrHandbookPack {
  // 1. Context
  owner: string;
  fy: string;
  ay: string;
  /** 'ITR-2' when any realized CG > 0 or b/f losses exist, else ITR-1/Sahaj or ITR-2. */
  recommendedForm: string;
  regime: TaxRegime;
  regimeLabel: string;
  /** True when inputMode === 'payslip' — UI shows the in-year forecast banner. */
  isForecastMode: boolean;

  // 2. Schedule S — Salary (5 portal rows) + net
  scheduleS: ItrPortalRow[];
  netTaxableSalaryMinor: number;
  netTaxableSalaryCopy: string;

  // 3. Schedule CG — capital gains + s.234C quarters
  scheduleCg: {
    rows: ItrPortalRow[];
    stcg111aMinor: number;
    ltcg112aGrossMinor: number;
    ltcg112aExemptionMinor: number;
    ltcg112aTaxableMinor: number;
    nonEquityGainMinor: number;
    broughtForwardStclMinor: number;
    broughtForwardLtclMinor: number;
    quarters: ItrQuarterlyRow[];
  };

  // 4. Schedule 112A — scrip-wise equity LTCG lots
  schedule112a: {
    lots: Schedule112aLot[];
    fullSaleValueMinor: number;
    costOfAcquisitionMinor: number;
    gainMinor: number;
  };

  // 5. Schedule OS — other sources + s.234C dividend quarters
  scheduleOs: {
    rows: ItrPortalRow[];
    totalMinor: number;
    quarters: ItrQuarterlyRow[];
  };

  // 6. Schedule VI-A — deductions
  scheduleViA: ItrPortalRow[];

  // 7. Schedule TDS + Part B-TTI summary
  scheduleTds: ItrPortalRow[];
  partBTTI: {
    totalTaxableIncomeMinor: number;
    cessMinor: number;
    totalTaxMinor: number;
    /** Positive = payable, negative = refund due. */
    netPayableMinor: number;
  };

  // 8. AIS / TIS / 26AS pre-flight checklist (static, ordered)
  preFlightChecklist: string[];
}

/** Static AIS / TIS / 26AS verification steps, in portal order. */
const PREFLIGHT_CHECKLIST: readonly string[] = [
  'Form 16 Part A vs 26AS Part A: match the employer name, PAN and salary TDS figure.',
  'AIS / TIS Part C: dividend and interest totals must match Schedule OS (add broker-statement dividends missing from AIS).',
  'AIS SFT statement of equity sales: every broker sale in the SFT statement must appear in Schedule CG / 112A.',
  'Bank account pre-validation: validate the refund bank account on the portal before e-filing.',
  'Sec 234B / 234C interest check: advance tax must be at least 90% of the estimated liability.',
  'Regime selection u/s 115BAC(2): confirm the chosen regime is the lower-tax option (New Regime is the default).',
  'e-Verify within 30 days of filing (Aadhaar OTP, net banking or DEMAT), or the return is invalid.',
];

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function portalRow(label: string, portalHint: string, amountMinor: number, applicable = true): ItrPortalRow {
  return { label, portalHint, amountMinor, copyValue: copyRupees(amountMinor), applicable };
}

function sumRawMinor(values: readonly number[]): number {
  let total = 0;
  for (const v of values) total += v;
  return total;
}

function quarterlyRowsFrom(split: ItrQuarterSplit): ItrQuarterlyRow[] {
  const labelByKey = new Map<string, string>(ITR_QUARTERS.map((d) => [d.key, d.label]));
  return split.quarters.map((q) => ({
    key: q.key,
    label: labelByKey.get(q.key) ?? q.key,
    amountMinor: q.totalMinor,
    copyValue: copyRupees(q.totalMinor),
    count: q.count,
  }));
}

/**
 * Full-FY salary side, mirroring taxProfileCalc.resolveSalaryProfile:
 * payslip → projected annual figures (exempt allowances = 0); Form 16 →
 * figures as given (Part B gross INCLUDES exempt allowances).
 */
function resolveSalarySide(profile: TaxProfileData): {
  grossMinor: number;
  basicMinor: number;
  employerNpsMinor: number;
  profTaxMinor: number;
  tdsMinor: number;
  exemptMinor: number;
} {
  if (profile.inputMode === 'payslip') {
    if (!profile.payslip) {
      throw new RangeError('itrHandbook: inputMode "payslip" requires payslip inputs');
    }
    const p = projectAnnualFromPayslip(profile.payslip);
    return {
      grossMinor: p.grossSalaryMinor,
      basicMinor: p.basicMinor,
      employerNpsMinor: p.employerNpsMinor,
      profTaxMinor: p.profTaxMinor,
      tdsMinor: p.tdsMinor,
      exemptMinor: 0,
    };
  }
  const f = profile.form16;
  if (!f) {
    throw new RangeError('itrHandbook: inputMode "form16" requires form16 inputs');
  }
  return {
    grossMinor: nonNegativeMinor(f.grossSalaryMinor),
    basicMinor: nonNegativeMinor(f.basicMinor),
    employerNpsMinor: nonNegativeMinor(f.employerNpsMinor),
    profTaxMinor: nonNegativeMinor(f.profTaxMinor),
    tdsMinor: nonNegativeMinor(f.tdsMinor),
    exemptMinor: nonNegativeMinor(f.exemptAllowancesMinor),
  };
}

// ---------------------------------------------------------------------------
// The pack
// ---------------------------------------------------------------------------

export function buildItrHandbookPack(input: ItrHandbookPackInput): ItrHandbookPack {
  const rules = fyRulesFor(input.fy);
  const regimeRules = input.regime === 'new' ? rules.newRegime : rules.oldRegime;
  // Part B-TTI totals come verbatim from the Phase 2A comparison engine.
  const outcome = input.regime === 'new' ? input.comparison.newRegime : input.comparison.oldRegime;
  const salary = resolveSalarySide(input.profile);
  const other = input.profile.otherIncome;
  const deductions = input.profile.deductions;

  const ownerSummary = input.taxReport.owners.find((o) => o.portfolio_owner === input.owner);
  const realizedRows = input.taxReport.realizedRows.filter((r) => r.portfolio_owner === input.owner);

  // -- 1. Context -----------------------------------------------------------
  const realizedCgMinor =
    nonNegativeMinor(ownerSummary?.realizedEquityStcgMinor)
    + nonNegativeMinor(ownerSummary?.realizedEquityLtcgMinor)
    + nonNegativeMinor(ownerSummary?.realizedNonEquityMinor);
  const broughtForwardMinor =
    nonNegativeMinor(ownerSummary?.carriedInStclMinor)
    + nonNegativeMinor(ownerSummary?.carriedInLtclMinor);
  const recommendedForm = realizedCgMinor > 0 || broughtForwardMinor > 0
    ? 'ITR-2'
    : 'ITR-1 (Sahaj) or ITR-2';

  // -- 2. Schedule S — Salary ------------------------------------------------
  const stdDeductionMinor = Math.min(salary.grossMinor, regimeRules.standardDeductionMinor);
  // New Regime (115BAC): Sec 10 exempt allowances and Sec 16(iii) professional tax are
  // NOT deductible — rows 2 and 4 render as N/A, so they must not leak into the net
  // row (net = gross − standard deduction only, which reconciles with the Part B-TTI
  // chain for payslip forecasts where exempt is always 0). Old Regime keeps the full
  // gross − exempt − standard deduction − professional tax chain.
  const netTaxableSalaryMinor = input.regime === 'old'
    ? salary.grossMinor - salary.exemptMinor - stdDeductionMinor - salary.profTaxMinor
    : Math.max(0, salary.grossMinor - stdDeductionMinor);
  const scheduleS: ItrPortalRow[] = [
    portalRow(
      '1. Salary u/s 17(1)',
      'Form 16 Part B — Gross Total Salary (includes exempt allowances when filed under the Old Regime).',
      salary.grossMinor,
    ),
    portalRow(
      '2. Less: Exempt Allowances u/s 10',
      input.regime === 'new'
        ? 'N/A in New Regime — HRA u/s 10(13A) / LTA u/s 10(14) exemptions are not allowed u/s 115BAC.'
        : 'HRA u/s 10(13A) / LTA u/s 10(14) exemptions per Form 16.',
      salary.exemptMinor,
      input.regime === 'old',
    ),
    portalRow(
      '3. Less: Standard Deduction u/s 16(ia)',
      'Standard deduction u/s 16(ia) — allowed in BOTH regimes, capped at gross salary.',
      stdDeductionMinor,
    ),
    portalRow(
      '4. Less: Prof. Tax u/s 16(iii)',
      input.regime === 'new'
        ? 'N/A in New Regime.'
        : 'Professional tax paid — per payslip / Form 16.',
      salary.profTaxMinor,
      input.regime === 'old',
    ),
    portalRow(
      '5. Net Taxable Salary',
      'Carried to Gross Total Income along with Other Sources and Capital Gains.',
      netTaxableSalaryMinor,
    ),
  ];

  // -- 3. Schedule CG — capital gains ---------------------------------------
  const stcg111aMinor = nonNegativeMinor(ownerSummary?.realizedEquityStcgMinor);
  const ltcg112aGrossMinor = nonNegativeMinor(ownerSummary?.realizedEquityLtcgMinor);
  const ltcg112aTaxableMinor = nonNegativeMinor(ownerSummary?.usefulLtclMinor);
  const nonEquityGainMinor = nonNegativeMinor(ownerSummary?.realizedNonEquityMinor);
  const broughtForwardStclMinor = nonNegativeMinor(ownerSummary?.carriedInStclMinor);
  const broughtForwardLtclMinor = nonNegativeMinor(ownerSummary?.carriedInLtclMinor);
  // Exemption actually consumed this FY = post-set-off base − taxable slice.
  const ltcg112aExemptionMinor = ownerSummary
    ? Math.max(
        0,
        nonNegativeMinor(ownerSummary.taxableLtcgAfterSetoffMinor) - ltcg112aTaxableMinor,
      )
    : 0;
  const scheduleCgRows: ItrPortalRow[] = [
    portalRow(
      'Short-Term Capital Gains u/s 111A (equity @ 20%)',
      'Listed-equity STCG after STCL set-off — flat 20%; the s.87A rebate never applies.',
      stcg111aMinor,
    ),
    portalRow(
      'Long-Term Capital Gains u/s 112A (equity, gross)',
      'Gross LTCG on listed equity u/s 112A after LTCL set-off.',
      ltcg112aGrossMinor,
    ),
    portalRow(
      'Less: Exemption u/s 112A (₹1,25,000)',
      'Annual ₹1.25L equity-LTCG exemption — use-it-or-lose-it per FY.',
      ltcg112aExemptionMinor,
    ),
    portalRow(
      'Taxable Long-Term Capital Gains u/s 112A (@ 12.5%)',
      'LTCG above the ₹1.25L exemption, taxed at 12.5% without indexation.',
      ltcg112aTaxableMinor,
    ),
    portalRow(
      'Non-Equity Capital Gains (slab rate)',
      'Debt / gold / other gains — taxed at slab rates, NOT at special rates.',
      nonEquityGainMinor,
    ),
    portalRow(
      'Brought & Forward STCL set off',
      'Prior-year STCL brought forward and set off this FY.',
      broughtForwardStclMinor,
    ),
    portalRow(
      'Brought & Forward LTCL set off',
      'Prior-year LTCL brought forward and set off this FY.',
      broughtForwardLtclMinor,
    ),
  ];

  // -- 4. Schedule 112A — scrip-wise equity LTCG lots ------------------------
  const lots: Schedule112aLot[] = realizedRows
    .filter((r) => r.bucket === 'equity_ltcg')
    .map((r) => ({
      isin: extractIsinFromGroupKey(r.group_key),
      name: r.name,
      units: r.units,
      salePricePerUnitMinor: r.units > 0 ? Math.round(r.sellValueMinor / r.units) : 0,
      fullSaleValueMinor: r.sellValueMinor,
      costOfAcquisitionMinor: r.buyCostMinor,
      // taxReport carries no market FMVs — the UI asks for broker contract
      // notes only for lots bought before 2018-02-01 (grandfathering).
      fmv31Jan2018Minor: null,
      gainMinor: r.gainMinor,
      sellDate: r.sellDate,
    }));
  const schedule112a = {
    lots,
    fullSaleValueMinor: sumRawMinor(lots.map((l) => l.fullSaleValueMinor)),
    costOfAcquisitionMinor: sumRawMinor(lots.map((l) => l.costOfAcquisitionMinor)),
    gainMinor: sumRawMinor(lots.map((l) => l.gainMinor)),
  };

  // -- 5. Schedule OS — other sources ----------------------------------------
  const dividendsMinor = nonNegativeMinor(input.dividendsByQuarter.totalMinor);
  const savingsInterestMinor = nonNegativeMinor(other.interestIncomeMinor);
  const fdInterestMinor = nonNegativeMinor(other.fdInterestMinor);
  const sgbInterestMinor = nonNegativeMinor(other.sgbInterestMinor);
  const otherIncomeMinor = nonNegativeMinor(other.otherIncomeMinor);
  const osTotalMinor =
    dividendsMinor + savingsInterestMinor + fdInterestMinor + sgbInterestMinor + otherIncomeMinor;
  const scheduleOsRows: ItrPortalRow[] = [
    portalRow(
      'Dividends',
      'Gross dividends per AIS Part C / broker statements — TDS u/s 194 already deducted at source.',
      dividendsMinor,
    ),
    portalRow(
      'Savings Bank Interest',
      'Savings-account interest — also the base for 80TTA / 80TTB (Old Regime).',
      savingsInterestMinor,
    ),
    portalRow(
      'FD / Other Interest',
      'Fixed-deposit and other interest — slab rate; NOT part of the 80TTA/80TTB base.',
      fdInterestMinor,
    ),
    portalRow(
      'SGB Interest',
      'Sovereign Gold Bond interest — slab rate; redemption gains at maturity are exempt.',
      sgbInterestMinor,
    ),
    portalRow(
      'Other Income (Rent / Family Pension / Fees)',
      'Rent, family pension, fees and any other Income from Other Sources.',
      otherIncomeMinor,
    ),
    portalRow(
      'Total Income from Other Sources',
      'Sum of the heads above — Schedule OS total.',
      osTotalMinor,
    ),
  ];

  // -- 6. Schedule VI-A — deductions -----------------------------------------
  // 80CCD(2) employer NPS: deductible in BOTH regimes, capped at the
  // new-regime statutory cap (14% of Basic+DA; 10% in FY 2024-25).
  const npsCapPct = rules.newRegime.employerNpsCapPct;
  const employerNpsDeductionMinor = Math.min(
    salary.employerNpsMinor,
    Math.floor(salary.basicMinor * npsCapPct),
  );
  const isSenior = input.ageGroup !== 'below_60';
  const ttClaimMinor = isSenior
    ? Math.min(nonNegativeMinor(deductions.sec80TTBMinor), rules.oldRegime.caps.sec80TTBMinor, savingsInterestMinor)
    : Math.min(nonNegativeMinor(deductions.sec80TTAMinor), rules.oldRegime.caps.sec80TTAMinor, savingsInterestMinor);
  // Mirrors taxProfileCalc's private SEC_80D_COMBINED_CAP_MINOR:
  // ₹50k combined below 60, ₹1L combined at 60+.
  const sec80DMinor = Math.min(
    nonNegativeMinor(deductions.sec80DMinor),
    (isSenior ? 100_000 : 50_000) * PAISE_PER_RUPEE,
  );
  const newRegimeNa = 'N/A in New Regime — Chapter VI-A is not allowed u/s 115BAC.';
  const scheduleViARows: ItrPortalRow[] = [
    portalRow(
      '80CCD(2) — Employer NPS Contribution',
      `Employer NPS u/s 80CCD(2) — up to ${Math.round(npsCapPct * 100)}% of Basic+DA; deductible in BOTH regimes.`,
      employerNpsDeductionMinor,
    ),
    portalRow(
      '80C — Life Insurance / PF / ELSS etc.',
      input.regime === 'new' ? newRegimeNa : 'Claims capped at ₹1.5L (80CCE combined bar applies on the portal).',
      Math.min(nonNegativeMinor(deductions.sec80CMinor), rules.oldRegime.caps.sec80CMinor),
      input.regime === 'old',
    ),
    portalRow(
      '80D — Health Insurance',
      input.regime === 'new'
        ? newRegimeNa
        : 'Self+family + parents combined; cap ₹50k (below 60) / ₹1L (60+).',
      sec80DMinor,
      input.regime === 'old',
    ),
    portalRow(
      '80CCD(1B) — Self-funded NPS Tier-1',
      input.regime === 'new' ? newRegimeNa : 'Additional NPS Tier-1 claim, capped at ₹50k.',
      Math.min(nonNegativeMinor(deductions.sec80CCD1BMinor), rules.oldRegime.caps.sec80CCD1BMinor),
      input.regime === 'old',
    ),
    portalRow(
      isSenior ? '80TTB — Senior Citizens Savings Interest' : '80TTA — Savings Account Interest',
      input.regime === 'new'
        ? newRegimeNa
        : `Capped at ₹${isSenior ? '50,000 (80TTB)' : '10,000 (80TTA)'} and at the savings-interest base.`,
      ttClaimMinor,
      input.regime === 'old',
    ),
  ];

  // -- 7. Schedule TDS + Part B-TTI ------------------------------------------
  // Mirrors taxProfileCalc: taxesPaid.tdsMinor overrides the salary-side TDS
  // when explicitly set; otherTdsMinor is always additive.
  const salaryTdsMinor = nonNegativeMinor(input.profile.taxesPaid.tdsMinor) > 0
    ? nonNegativeMinor(input.profile.taxesPaid.tdsMinor)
    : salary.tdsMinor;
  const otherTdsMinor = nonNegativeMinor(input.profile.taxesPaid.otherTdsMinor);
  const advanceTaxMinor = nonNegativeMinor(input.profile.taxesPaid.advanceTaxMinor);
  const scheduleTdsRows: ItrPortalRow[] = [
    portalRow(
      'Salary TDS (Form 16 Part A / 26AS)',
      'TDS deducted by the employer — match Form 16 Part A with 26AS Part A.',
      salaryTdsMinor,
    ),
    portalRow(
      'Other TDS u/s 194 / 195 (Dividends, Interest, …)',
      'TDS on dividends / FD interest / rent — match 26AS Part A with TDS certificates.',
      otherTdsMinor,
    ),
    portalRow(
      'Advance Tax / Self-Assessment Tax',
      'Advance tax paid via challan ITNS 280, plus self-assessment tax if any.',
      advanceTaxMinor,
    ),
    portalRow(
      'Total Taxable Income',
      'Gross Total Income minus exemptions and deductions (Part B-TTI).',
      outcome.taxableIncomeMinor,
    ),
    portalRow(
      'Total Tax + 4% Health & Education Cess',
      'Slab tax after rebate + special-rate CG tax + 4% cess.',
      outcome.totalTaxMinor,
    ),
    portalRow(
      outcome.netPayableMinor > 0 ? 'Net Tax Payable' : 'Net Refundable',
      'Total tax minus TDS and advance tax. Negative = refund due.',
      outcome.netPayableMinor,
    ),
  ];

  return {
    owner: input.owner,
    fy: input.fy,
    ay: fyToAssessmentYear(input.fy),
    recommendedForm,
    regime: input.regime,
    regimeLabel: input.regime === 'new' ? 'New Regime u/s 115BAC(2)' : 'Old Regime',
    isForecastMode: input.profile.inputMode === 'payslip',
    scheduleS,
    netTaxableSalaryMinor,
    netTaxableSalaryCopy: copyRupees(netTaxableSalaryMinor),
    scheduleCg: {
      rows: scheduleCgRows,
      stcg111aMinor,
      ltcg112aGrossMinor,
      ltcg112aExemptionMinor,
      ltcg112aTaxableMinor,
      nonEquityGainMinor,
      broughtForwardStclMinor,
      broughtForwardLtclMinor,
      quarters: quarterlyRowsFrom(input.cgByQuarter),
    },
    schedule112a,
    scheduleOs: {
      rows: scheduleOsRows,
      totalMinor: osTotalMinor,
      quarters: quarterlyRowsFrom(input.dividendsByQuarter),
    },
    scheduleViA: scheduleViARows,
    scheduleTds: scheduleTdsRows,
    partBTTI: {
      totalTaxableIncomeMinor: outcome.taxableIncomeMinor,
      cessMinor: outcome.cessMinor,
      totalTaxMinor: outcome.totalTaxMinor,
      netPayableMinor: outcome.netPayableMinor,
    },
    preFlightChecklist: [...PREFLIGHT_CHECKLIST],
  };
}

// ---------------------------------------------------------------------------
// Schedule 112A CSV exporter (incometax.gov.in column order)
// ---------------------------------------------------------------------------

const SCHEDULE_112A_CSV_HEADER: readonly string[] = [
  'ISIN Code',
  'Name of the Share/Unit',
  'No. of Shares/Units',
  'Sale Price per Share/Unit',
  'Full Value of Consideration',
  'Cost of Acquisition',
  'FMV on 31-Jan-2018',
  'Total Expenditure',
  'Balance / LTCG',
  'Sell Date',
];

/**
 * Clean UTF-8 CSV of Schedule 112A lots, RFC-4180 quoting (CRLF line
 * endings) and formula-injection neutralisation on string cells. Money cells
 * are whole rupees (portal rounding); Total Expenditure = Cost of Acquisition
 * (no transfer-expense data in the pack); a null FMV renders as an empty
 * cell. Empty `lots` → header row only.
 */
export function buildSchedule112aCsv(lots: readonly Schedule112aLot[]): string {
  const lines: string[] = [SCHEDULE_112A_CSV_HEADER.map(csvQuote).join(',')];
  for (const lot of lots) {
    const cells = [
      neutralizeCsvString(lot.isin),
      neutralizeCsvString(lot.name),
      formatUnits(lot.units),
      String(roundItrRupees(lot.salePricePerUnitMinor)),
      String(roundItrRupees(lot.fullSaleValueMinor)),
      String(roundItrRupees(lot.costOfAcquisitionMinor)),
      lot.fmv31Jan2018Minor === null ? '' : String(roundItrRupees(lot.fmv31Jan2018Minor)),
      // Total Expenditure = Cost of Acquisition (no transfer-expense data).
      String(roundItrRupees(lot.costOfAcquisitionMinor)),
      String(roundItrRupees(lot.gainMinor)),
      neutralizeCsvString(lot.sellDate),
    ];
    lines.push(cells.map(csvQuote).join(','));
  }
  return lines.join('\r\n');
}
