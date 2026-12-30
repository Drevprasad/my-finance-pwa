// lib/tax/taxPdfParser.ts
// Pure parser for income-tax documents (TRACES Form 16, generic Indian
// payslips). Takes plain text lines — the output of lib/tax/pdfTextExtract.ts —
// so there are NO browser, PDF or Supabase imports here: 100% Node-testable.
// Nothing is logged and no raw document text is ever sent anywhere.

import { PAISE_PER_RUPEE } from './rules';

export type TaxDocType = 'form16' | 'payslip' | 'unknown';

export interface TaxPdfMatchedLabel {
  /** Target field name, e.g. 'grossSalaryMinor'. */
  field: string;
  /** The raw source line the value was extracted from (trimmed). */
  label: string;
  valueMinor: number;
}

/** Fields lifted from a TRACES Form 16 (Part A + Part B). */
export interface Form16PdfFields {
  /** 1(d) Total / 'Gross Salary' / s.17(1) figure. */
  grossSalaryMinor?: number;
  /** Sec 10 exempt allowances (HRA / LTA …). */
  exemptAllowancesMinor?: number;
  /** 'Tax on employment' / 16(iii) professional tax. */
  profTaxMinor?: number;
  /** 80CCD(2) employer NPS contribution. */
  employerNpsMinor?: number;
  ded80cMinor?: number;
  ded80ccd1bMinor?: number;
  ded80dMinor?: number;
  /** 80TTA or 80TTB savings-interest deduction. */
  ded80ttaMinor?: number;
  /** Part A total tax deducted & deposited at source. */
  tdsSalaryMinor?: number;
}

/** Fields lifted from a generic Indian monthly payslip. */
export interface PayslipPdfFields {
  monthlyGrossMinor?: number;
  /** Basic (+ Dearness Allowance when printed separately). */
  monthlyBasicDaMinor?: number;
  monthlyEmployerNpsMinor?: number;
  monthlyProfTaxMinor?: number;
  monthlyTdsMinor?: number;
  /** Present when a YTD column or YTD summary block is detected. */
  ytdGrossMinor?: number;
  ytdTdsMinor?: number;
}

/** All fields the parser may fill, for either document type. */
export type TaxPdfFields = Form16PdfFields & PayslipPdfFields;

export interface TaxPdfParseResult {
  docType: TaxDocType;
  /** 'FY 2026-27' shape (same as taxEngine.getIndianFY) when the document
   *  states its Assessment Year or salary Period. */
  detectedFy?: string;
  /** 'YYYY-MM' (e.g. '2026-12') when a payslip states its month — lets the UI
   *  suggest monthsRemaining in the FY. */
  detectedMonth?: string;
  /** Months left in the FY ('(For N months)' annotation gives N directly,
   *  else the payslip month's position in the FY). Payslips only. */
  monthsRemaining?: number;
  fields: TaxPdfFields;
  matchedLabels: TaxPdfMatchedLabel[];
  missingHints: string[];
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Indian currency helper
// ---------------------------------------------------------------------------

/**
 * Parse a single Indian-format currency token into integer paise.
 * Handles ₹, Rs./Rs, Indian grouping (12,34,567.00), 1–2 decimal places and
 * the accounting-negative "(1,234.00)". Returns null when the token is not a
 * plain amount — PANs, dates, employee IDs and section numbers like 80C /
 * 17(1) never reach here as valid tokens because the amount scanner only
 * emits currency-marked, comma-grouped, decimal or ≥4-digit non-year numbers.
 */
export function parseIndianCurrencyMinor(text: string): number | null {
  if (typeof text !== 'string') return null;
  let s = text.trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (/^-/.test(s)) {
    negative = true;
    s = s.slice(1);
  }
  s = s.replace(/₹/g, '').replace(/\brs\.?\s*/gi, '').replace(/[,\s\u00a0]/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return null;
  const [intPart, fracPart] = s.split('.');
  const frac = (fracPart ?? '').padEnd(2, '0');
  const minor = Number(intPart) * PAISE_PER_RUPEE + Number(frac);
  if (!Number.isSafeInteger(minor)) return null;
  return negative ? -minor : minor;
}

// ---------------------------------------------------------------------------
// Amount scanning over reconstructed lines
// ---------------------------------------------------------------------------

/** Remove substrings that look numeric but are never amounts: dates, year
 *  ranges ("2026-27"), PAN-like tokens, and small parenthesised section refs
 *  like "17(1)" or "80CCD(2)". "(1,234.00)" is kept (comma/decimal inside). */
function stripNonAmountNoise(line: string): string {
  return line
    .replace(/\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/g, ' ')
    .replace(/\d{1,2}[-/][A-Za-z]{3,9}[-/]\d{2,4}/g, ' ')
    .replace(/[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}/g, ' ')
    .replace(/\d{4}\s*[-–]\s*\d{2,4}/g, ' ')
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, ' ')
    .replace(/\(\d{1,3}\)/g, ' ');
}

/** True when the line is nothing but a currency amount (no label words left). */
function isPureAmountLine(line: string): boolean {
  const cleaned = line.replace(/₹/g, '').replace(/\brs\.?/gi, '');
  return !/[A-Za-z]/.test(cleaned);
}

/**
 * Every valid amount token on a line, left to right, in paise.
 * 1. Currency-marked amounts (₹ / Rs.) win outright.
 * 2. Otherwise bare amounts: comma-grouped (Indian or Western), decimal, or a
 *    ≥4-digit integer that is not a year. Section refs (80C, 17(1), 194, 203)
 *    are ≤3 digits or parenthesised, so they never match here.
 */
export function amountsOnLine(line: string): number[] {
  const cleaned = stripNonAmountNoise(line);
  const values: number[] = [];
  const marked = /(?:₹|\brs\.?)\s*(-?\(?\d[\d,]*(?:\.\d{1,2})?\)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = marked.exec(cleaned)) !== null) {
    const v = parseIndianCurrencyMinor(m[1]);
    if (v !== null) values.push(v);
  }
  if (values.length > 0) return values;
  const bare = /\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+\.\d{1,2}|\d{4,}/g;
  while ((m = bare.exec(cleaned)) !== null) {
    const token = m[0];
    if (!token.includes(',') && !token.includes('.')) {
      const n = Number(token);
      if (n >= 1900 && n <= 2099) continue; // a year, not money
    }
    const v = parseIndianCurrencyMinor(token);
    if (v !== null) values.push(v);
  }
  return values;
}

// ---------------------------------------------------------------------------
// Document-type detection
// ---------------------------------------------------------------------------

const FORM16_PATTERNS: Array<{ re: RegExp; weight: number }> = [
  { re: /form\s*no\.?\s*16\b/i, weight: 3 },
  { re: /certificate\s+under\s+section\s+203/i, weight: 2 },
  { re: /17\s*\(\s*1\s*\)/i, weight: 2 },
  { re: /\bpart\s*a\b/i, weight: 1 },
  { re: /\bpart\s*b\b/i, weight: 1 },
];

const PAYSLIP_PATTERNS: Array<{ re: RegExp; weight: number }> = [
  { re: /pay\s*slip/i, weight: 2 },
  { re: /salary\s*slip/i, weight: 2 },
  { re: /\bearnings\b/i, weight: 1 },
  { re: /net\s*pay/i, weight: 1 },
  { re: /\bbasic\b/i, weight: 1 },
];

function detectDocType(lines: string[]): TaxDocType {
  let form16Score = 0;
  let payslipScore = 0;
  for (const line of lines) {
    for (const p of FORM16_PATTERNS) if (p.re.test(line)) form16Score += p.weight;
    for (const p of PAYSLIP_PATTERNS) if (p.re.test(line)) payslipScore += p.weight;
  }
  if (form16Score >= 2 && form16Score >= payslipScore) return 'form16';
  if (payslipScore >= 1) return 'payslip';
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Label-driven amount lookup
// ---------------------------------------------------------------------------

interface LabelHit {
  lineIndex: number;
  /** The raw source line (trimmed). */
  line: string;
  /** All valid amounts on the line, left to right, in paise. */
  amounts: number[];
}

/**
 * Find the first line matching `re` that yields an amount: on the same line,
 * or — when `lookahead > 0` — on the immediately following line when that
 * line is a pure amount (TRACES tables sometimes split label and value
 * across lines). A labelled next line ends the search for this label.
 */
function findLabelHit(lines: string[], re: RegExp, lookahead = 0, skip?: RegExp): LabelHit | null {
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i])) continue;
    if (skip !== undefined && skip.test(lines[i])) continue;
    const same = amountsOnLine(lines[i]);
    if (same.length > 0) return { lineIndex: i, line: lines[i], amounts: same };
    if (lookahead > 0) {
      for (let j = 1; j <= lookahead; j++) {
        const next = lines[i + j];
        if (next === undefined) break;
        if (isPureAmountLine(next)) {
          const vals = amountsOnLine(next);
          if (vals.length > 0) return { lineIndex: i, line: lines[i], amounts: vals };
          break;
        }
        break;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Form 16 extractor (TRACES Part A + Part B)
// ---------------------------------------------------------------------------

interface FieldSpec {
  field: keyof TaxPdfFields;
  patterns: RegExp[];
  lookahead?: number;
  hint: string;
}

const FORM16_FIELD_SPECS: FieldSpec[] = [
  {
    field: 'exemptAllowancesMinor',
    patterns: [
      /less\s*:\s*allowances\s*to\s*the\s*extent\s*exempt/i,
      /total\s*amount\s*of\s*exemption\s*claimed\s*under\s*section\s*10/i,
      /exemption[^.\n]{0,40}section\s*10\b/i,
    ],
    lookahead: 1,
    hint: "Exempt allowances not found — look for 'Less: Allowances to the extent exempt under section 10' in Part B.",
  },
  {
    field: 'profTaxMinor',
    patterns: [
      /tax\s*on\s*employment/i,
      /16\s*\(\s*iii\s*\)/i,
      /professional\s*tax/i,
    ],
    lookahead: 1,
    hint: "Professional tax not found — look for 'Tax on employment' or '16(iii)' in Part B.",
  },
  {
    field: 'employerNpsMinor',
    patterns: [
      /80\s*CC\s*D\s*\(\s*2\s*\)/i,
      /employer[^.\n]{0,30}nps|nps[^.\n]{0,30}employer/i,
      /corporate\s*nps|nps\s*co\b/i,
    ],
    lookahead: 1,
    hint: "Employer NPS contribution not found — look for '80CCD(2)' or 'Employer contribution to NPS'.",
  },
  {
    // \b80C\b deliberately does NOT match 80CCD / 80CCE (no word boundary).
    field: 'ded80cMinor',
    patterns: [/\b80C\b/],
    lookahead: 1,
    hint: "80C deduction not found — look for the '80C' row in the Part B deduction table.",
  },
  {
    field: 'ded80ccd1bMinor',
    patterns: [/80\s*CC\s*D\s*\(\s*1\s*B\s*\)/i, /self[^.\n]{0,20}nps|nps[^.\n]{0,20}tier\s*1/i],
    lookahead: 1,
    hint: "80CCD(1B) deduction not found — look for the '80CCD(1B)' row (NPS Tier-1) in Part B.",
  },
  {
    field: 'ded80dMinor',
    patterns: [/\b80D\b/],
    lookahead: 1,
    hint: "80D deduction not found — look for the '80D' row (health insurance) in Part B.",
  },
  {
    field: 'ded80ttaMinor',
    patterns: [/\b80TTA\b|\b80TTB\b/i],
    lookahead: 1,
    hint: "80TTA/80TTB deduction not found — look for the '80TTA' or '80TTB' row in Part B.",
  },
];

/** Part A total tax deducted & deposited: direct 'Total tax deducted' lines
 *  first, then a 'tax deducted at source' heading with the nearest Total row
 *  below it (quarter rows in between). */
function findForm16Tds(lines: string[]): LabelHit | null {
  const direct =
    findLabelHit(lines, /\btotal\b[^.\n]{0,40}\b(?:tax|tds)\b[^.\n]{0,40}(?:deducted|deposited|paid)/i, 1) ??
    findLabelHit(lines, /(?:tax|tds)\b[^.\n]{0,30}(?:deducted|deposited)[^.\n]{0,20}\btotal\b/i, 1);
  if (direct) return direct;
  for (let i = 0; i < lines.length; i++) {
    if (!/(?:tax|tds)\s*deducted|deducted\s*at\s*source|\btds\b/i.test(lines[i])) continue;
    const limit = Math.min(i + 10, lines.length - 1);
    for (let j = i + 1; j <= limit; j++) {
      const next = lines[j];
      if (/\btotal\b/i.test(next)) {
        const vals = amountsOnLine(next);
        if (vals.length > 0) return { lineIndex: j, line: next, amounts: vals };
        const after = lines[j + 1];
        if (after !== undefined && isPureAmountLine(after)) {
          const v = amountsOnLine(after);
          if (v.length > 0) return { lineIndex: j, line: next, amounts: v };
        }
        break;
      }
      // A further heading-like line (e.g. the column header that repeats
      // "tax deducted") does not end the search — the 10-line cap does.
    }
  }
  return null;
}

interface ExtractOutcome {
  fields: TaxPdfFields;
  matchedLabels: TaxPdfMatchedLabel[];
  missingHints: string[];
  warnings: string[];
}

function extractForm16(lines: string[]): ExtractOutcome {
  const fields: TaxPdfFields = {};
  const matchedLabels: TaxPdfMatchedLabel[] = [];
  const missingHints: string[] = [];
  const warnings: string[] = [];

  // Gross salary: '1. Gross Salary' → '1(d) Total' → s.17(1) → plain 'Gross Salary'.
  const grossPatterns: Array<{ re: RegExp; note?: string }> = [
    { re: /\b1\.?\s*gross\s*salary\b/i },
    { re: /\b1\s*\(\s*d\s*\)\s*[:.\s]*total\b/i },
    { re: /section\s*17\s*\(\s*1\s*\)/i, note: 'Gross salary taken from the section 17(1) figure — verify.' },
    { re: /\bgross\s*salary\b/i, note: 'Gross salary taken from a plain “Gross Salary” line — verify.' },
  ];
  for (const gp of grossPatterns) {
    const hit = findLabelHit(lines, gp.re, 1);
    if (hit) {
      fields.grossSalaryMinor = hit.amounts[hit.amounts.length - 1];
      matchedLabels.push({ field: 'grossSalaryMinor', label: hit.line, valueMinor: fields.grossSalaryMinor });
      if (gp.note) warnings.push(gp.note);
      break;
    }
  }
  if (fields.grossSalaryMinor === undefined) {
    missingHints.push("Gross salary not found — look for '1. Gross Salary', '1(d) Total' or the s.17(1) figure in Part B.");
  }

  for (const spec of FORM16_FIELD_SPECS) {
    let found = false;
    for (const re of spec.patterns) {
      const hit = findLabelHit(lines, re, spec.lookahead ?? 1);
      if (!hit) continue;
      const value = hit.amounts[hit.amounts.length - 1];
      (fields as Record<string, number | undefined>)[spec.field] = value;
      matchedLabels.push({ field: spec.field, label: hit.line, valueMinor: value });
      if (hit.amounts.length > 1) {
        warnings.push(`Multiple amounts on one line ("${hit.line}") — the last was used for '${spec.field}'; verify.`);
      }
      found = true;
      break;
    }
    if (!found) missingHints.push(spec.hint);
  }

  const tds = findForm16Tds(lines);
  if (tds) {
    const value = tds.amounts[tds.amounts.length - 1];
    fields.tdsSalaryMinor = value;
    matchedLabels.push({ field: 'tdsSalaryMinor', label: tds.line, valueMinor: value });
    if (tds.amounts.length > 1) {
      warnings.push(`Multiple amounts on one line ("${tds.line}") — the last was used for 'tdsSalaryMinor'; verify.`);
    }
  } else {
    missingHints.push("TDS not found — check Part A 'Total tax deducted and deposited'.");
  }

  return { fields, matchedLabels, missingHints, warnings };
}

// ---------------------------------------------------------------------------
// Generic Indian payslip extractor (SAP / Workday / GreytHR / Keka / ADP /
// Darwinbox and similar layouts)
// ---------------------------------------------------------------------------

const PAYSLIP_FIELD_SPECS: FieldSpec[] = [
  {
    field: 'monthlyGrossMinor',
    patterns: [
      /\btotal\s+earnings\b/i,
      /\bgross\s+earnings\b/i,
      /\bgross\s+salary\b/i,
      /\bgross\s+pay\b/i,
    ],
    lookahead: 1,
    hint: "Monthly gross not found — look for 'Total Earnings', 'Gross Earnings', 'Gross Salary' or 'Gross Pay'.",
  },
  {
    field: 'monthlyProfTaxMinor',
    patterns: [
      /\bprofession\s*tax\b/i,
      /\bprofessional\s*tax\b/i,
      /\bprof\.?\s*tax\b/i,
      /\bp\.?\s*tax\b/i,
    ],
    lookahead: 1,
    hint: "Professional tax not found — look for 'Profession Tax', 'Professional Tax', 'Prof. Tax' or 'P Tax'.",
  },
  {
    field: 'monthlyTdsMinor',
    patterns: [
      /\bincome\s*tax\b/i,
      /\btds\b/i,
      /tax\s*deducted/i,
    ],
    lookahead: 1,
    hint: "TDS / income tax not found — look for 'Income Tax', 'TDS' or 'Tax Deducted'.",
  },
  {
    field: 'monthlyEmployerNpsMinor',
    patterns: [
      /80\s*CC\s*D\s*\(\s*2\s*\)/i,
      /(employer|corporate|co\.?)\s*nps|nps\s*(employer|corporate|co\.?)/i,
      /\bnps\s*deduction\b/i,
      /deductions?\s*u\/?s\.?\s*s?\s*124/i,
    ],
    lookahead: 1,
    hint: "Employer NPS not found — look for 'Nps Deduction', 'Employer NPS', 'NPS Co', '80CCD(2)' or 'Deductions U/s S124'.",
  },
];

// ---------------------------------------------------------------------------
// Embedded 'Income Tax Calculation' table (Indian payslips)
// ---------------------------------------------------------------------------

/** Hourly-rate lines ('Basic / Hr.', 'DA / Hr.', 'per hour') are rates, never
 *  monthly amounts — every monthly pay-line lookup skips them. */
const HOURLY_RATE_RE = /\/\s*hr\b|\bper\s*hour\b/i;

/** The 4-number IT 'Total' row, e.g. 'Total 1109723.04 137931.26 323352.24
 *  1571006.54' = [Cummulative, Add: Current, Add: Projected, Annual]. Strictly
 *  anchored so a 'Total Gross Earnings … Gross Deductions …' summary line can
 *  never match. */
const IT_TOTAL_ROW_RE =
  /^\s*Total\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s*$/i;

/** Strict PURE 4-number IT-table component rows: '<LABEL> <Cummulative>
 *  <Current> <Projected> <Annual>' with NOTHING after the fourth number.
 *  A 2-column Earnings line that shares its label with a Deductions item
 *  ('Basic 39081.12 40584.00 40584.00Provident Fund 7260.00') carries
 *  trailing words and can NEVER match — the number after the label on such
 *  a line is monthly, and the last one belongs to the right-hand Deductions
 *  column. Capture 4 is the Annual figure (÷ 12 for the monthly value). */
const IT_COMPONENT_ROW_RES: RegExp[] = [
  /^\s*Basic(?:\s*(?:Salary|Pay))?\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s*$/i,
  /^\s*Variable\s*D\.?\s*A\.?\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s*$/i,
  /^\s*Fix(?:ed)?\s*D\.?\s*A\.?\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s*$/i,
];

/** The embedded 'Income Tax Calculation' table some Indian payslips print:
 *  a 'Total' row of [Cummulative, Add: Current, Add: Projected, Annual],
 *  component rows (Basic / DA / NPS …) and TDS rows. Some payroll PDFs have
 *  an inverted Y-axis, so the table rows can appear BEFORE the 'Income Tax
 *  Calculation' heading — the Total row is therefore located by scanning every
 *  line, and its presence (not the heading) marks a real IT table. */
interface ItCalcTable {
  /** Index of the 'Income Tax Calculation' heading line (-1 when absent). */
  start: number;
  /** Index of the 'Total' row line (-1 when not found). */
  totalLine: number;
  /** The Total row's [cumulative, current, projected, annual], when found. */
  total: number[] | null;
}

function findItCalcTable(lines: string[]): ItCalcTable {
  const start = lines.findIndex((l) => /income\s*tax\s*calculation/i.test(l));
  // Scan ALL lines for the 4-number Total row regardless of position: an
  // inverted-Y payslip prints the table (and its rows) above the heading.
  for (let i = 0; i < lines.length; i++) {
    if (/gross\s+earnings|gross\s+deductions/i.test(lines[i])) continue;
    if (!IT_TOTAL_ROW_RE.test(lines[i])) continue;
    const amounts = amountsOnLine(lines[i]);
    if (amounts.length >= 4) return { start, totalLine: i, total: amounts.slice(-4) };
  }
  return { start, totalLine: -1, total: null };
}

/** First line matching `re` (skipping `skip`) whose amounts number at least
 *  `minAmounts`, scanning EVERY line so an inverted-Y payslip (IT rows above
 *  the 'Income Tax Calculation' heading) is still matched; -1 when none. */
function findItRow(lines: string[], re: RegExp, skip?: RegExp, minAmounts = 1): number {
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i])) continue;
    if (skip !== undefined && skip.test(lines[i])) continue;
    if (amountsOnLine(lines[i]).length >= minAmounts) return i;
  }
  return -1;
}

function extractPayslip(lines: string[], monthsRemaining: number | undefined): ExtractOutcome {
  const fields: TaxPdfFields = {};
  const matchedLabels: TaxPdfMatchedLabel[] = [];
  const missingHints: string[] = [];
  const warnings: string[] = [];

  const hasYtd = lines.some(l => /\bYTD\b|year\s*to\s*date/i.test(l));
  const itTable = findItCalcTable(lines);

  const push = (field: string, hit: LabelHit, value: number) => {
    (fields as Record<string, number | undefined>)[field] = value;
    matchedLabels.push({ field, label: hit.line, valueMinor: value });
  };
  const pushLine = (field: string, lineIndex: number, value: number) => {
    (fields as Record<string, number | undefined>)[field] = value;
    matchedLabels.push({ field, label: lines[lineIndex], valueMinor: value });
  };

  // ---- Gross (monthly + YTD) ----
  // The embedded 'Income Tax Calculation' Total row wins when present:
  // YTD = Cummulative + Add: Current; monthly = Add: Projected ÷ months
  // remaining. Falls back to the 'Gross Earnings' line below.
  if (itTable.total !== null) {
    const [cumulative, current, projected] = itTable.total;
    // monthly = Add: Projected ÷ months remaining when known, else the
    // Add: Current column (the payslip month's own gross).
    const hasRemaining = monthsRemaining !== undefined && monthsRemaining > 0;
    const monthly = hasRemaining ? Math.round(projected / monthsRemaining) : current;
    fields.monthlyGrossMinor = monthly;
    pushLine('monthlyGrossMinor', itTable.totalLine, monthly);
    warnings.push(
      hasRemaining
        ? 'Monthly gross derived from the Income Tax Calculation table (Add: Projected ÷ months remaining) — verify.'
        : 'Months remaining not detected — monthly gross taken from the IT table Add: Current column; verify.',
    );
    fields.ytdGrossMinor = cumulative + current;
    pushLine('ytdGrossMinor', itTable.totalLine, cumulative + current);
  }
  if (fields.monthlyGrossMinor === undefined) {
    // Fallback (no 4-number IT Total row): the 'Gross Earnings' line. With a
    // YTD column the line reads "Total Earnings <monthly> <ytd>" — but a
    // 'Gross Deductions' amount on the same line is NEVER a YTD gross.
    for (const re of PAYSLIP_FIELD_SPECS[0].patterns) {
      const hit = findLabelHit(lines, re, 1, HOURLY_RATE_RE);
      if (!hit) continue;
      push('monthlyGrossMinor', hit, hit.amounts[0]);
      if (hit.amounts.length >= 2 && !/gross\s+deductions/i.test(hit.line)) {
        push('ytdGrossMinor', hit, hit.amounts[hit.amounts.length - 1]);
      }
      break;
    }
  }
  if (fields.monthlyGrossMinor === undefined) missingHints.push(PAYSLIP_FIELD_SPECS[0].hint);
  else if (fields.ytdGrossMinor === undefined && !hasYtd) {
    // A YTD block elsewhere (e.g. "Year to Date: 11,40,000") may still exist.
    const ytdLine = findLabelHit(lines, /\b(?:ytd|year\s*to\s*date)\b[^.\n]{0,30}(?:gross|earnings|salary)/i, 0, HOURLY_RATE_RE);
    if (ytdLine) push('ytdGrossMinor', ytdLine, ytdLine.amounts[ytdLine.amounts.length - 1]);
  }

  // ---- Basic + DA ----
  // Embedded IT table: PURE 4-number 'Basic' / 'Variable D.a.' / 'Fix D. A.'
  // rows (IT_COMPONENT_ROW_RES — strictly anchored, no trailing words) carry
  // the four columns → the 4th (Annual) ÷ 12 each, summed. 2-column Earnings
  // lines sharing a label with a Deductions item never match the strict
  // regex. When no pure IT row exists, fall back to the monthly Earnings
  // lines, taking the FIRST number immediately after the label (never the
  // last — that belongs to the right-hand Deductions column). 'Basic / Hr.'
  // and 'DA / Hr.' rate lines are always ignored.
  let basicDaFound = false;
  if (itTable.total !== null) {
    let sum = 0;
    let parts = 0;
    for (const rowRe of IT_COMPONENT_ROW_RES) {
      const idx = lines.findIndex((l) => rowRe.test(l) && !HOURLY_RATE_RE.test(l));
      if (idx < 0) continue;
      const m = rowRe.exec(lines[idx]);
      const annual = m !== null ? parseIndianCurrencyMinor(m[4]) : null;
      if (annual === null) continue;
      const monthly = Math.round(annual / 12);
      sum += monthly;
      parts += 1;
      pushLine('monthlyBasicDaMinor', idx, monthly);
    }
    if (parts > 0) {
      fields.monthlyBasicDaMinor = sum;
      basicDaFound = true;
      if (parts < 3) {
        warnings.push(`Only ${parts} of 3 Basic/DA rows found in the Income Tax Calculation table — verify Basic + DA.`);
      }
    }
  }
  if (!basicDaFound) {
    // Monthly Earnings fallback: amounts[0] is the number immediately after
    // the label (the monthly figure) — NEVER amounts[length - 1], which on a
    // 2-column line belongs to the Deductions side.
    let sum = 0;
    let parts = 0;
    for (const compRe of [/\bbasic\b/i, /\bvariable\s*d\.?\s*a\.?\b/i, /\bfix(?:ed)?\s*d\.?\s*a\.?\b/i]) {
      const hit = findLabelHit(lines, compRe, 1, HOURLY_RATE_RE);
      if (hit === null) continue;
      sum += hit.amounts[0];
      parts += 1;
      push('monthlyBasicDaMinor', hit, hit.amounts[0]);
    }
    if (parts === 0) {
      // Legacy layouts: plain 'Basic' (+ 'Dearness Allowance' / 'DA').
      const basicHit = findLabelHit(lines, /\bbasic\b/i, 1, HOURLY_RATE_RE);
      if (basicHit !== null) {
        sum = basicHit.amounts[0];
        parts = 1;
        push('monthlyBasicDaMinor', basicHit, sum);
        const daHit = findLabelHit(lines, /\bdearness\s+allowance\b|\bDA\b/i, 1, HOURLY_RATE_RE);
        if (daHit !== null) {
          sum += daHit.amounts[0];
          fields.monthlyBasicDaMinor = sum;
          push('monthlyBasicDaMinor', daHit, daHit.amounts[0]);
        }
      }
    }
    if (parts > 0) {
      fields.monthlyBasicDaMinor = sum;
    } else {
      missingHints.push("Basic pay not found — look for 'Basic', 'Basic Salary' or 'Basic Pay'.");
    }
  }

  // ---- Employer NPS ----
  // Annual NPS line inside the IT block ('NPS DEDUCTION', 'Deductions U/s
  // S124(1b), S124(2)'): the amount is ANNUAL → ÷ 12, exactly like the
  // Basic/DA rows. Only when no annual line exists does the monthly
  // 'Nps Deduction' line (Deductions table) count as-is.
  const NPS_RE = /\bnps\s*deduction\b|80\s*CC\s*D\s*\(\s*2\s*\)|(employer|corporate|co\.?)\s*nps|nps\s*(employer|corporate|co\.?)/i;
  const S124_RE = /deductions?\s*u\/?s\.?\s*s?\s*124/i;
  const NPS_ANNUAL_RE = /\bnps\s*deduction\b|80\s*CC\s*D\s*\(\s*2\s*\)|(employer|corporate|co\.?)\s*nps|nps\s*(employer|corporate|co\.?)|deductions?\s*u\/?s\.?\s*s?\s*124/i;
  let npsFound = false;
  if (itTable.total !== null) {
    // minAmounts = 1: annual rows like 'NPS DEDUCTION : 97679.00' carry one amount.
    const idx = findItRow(lines, NPS_ANNUAL_RE, undefined, 1);
    if (idx >= 0) {
      const amounts = amountsOnLine(lines[idx]);
      const monthly = Math.round(amounts[amounts.length - 1] / 12);
      fields.monthlyEmployerNpsMinor = monthly;
      pushLine('monthlyEmployerNpsMinor', idx, monthly);
      npsFound = true;
    }
  }
  if (!npsFound) {
    const hit = findLabelHit(lines, NPS_RE, 1, HOURLY_RATE_RE) ?? findLabelHit(lines, S124_RE, 1, HOURLY_RATE_RE);
    if (hit !== null) {
      push('monthlyEmployerNpsMinor', hit, hit.amounts[0]);
      npsFound = true;
    }
  }
  if (!npsFound) missingHints.push(PAYSLIP_FIELD_SPECS[3].hint);

  // ---- TDS (YTD + monthly) ----
  // The IT block's four TDS rows win: YTD = prev month + regular projected +
  // other-than-regular; monthly = 'Tax Payable/Refundable per Month'. Falls
  // back to the monthly 'Income Tax' deduction line (2-column YTD included).
  let tdsFromItBlock = false;
  if (itTable.total !== null) {
    const prevIdx = findItRow(lines, /deducted[^.\n]{0,40}previous\s*month|previous\s*month[^.\n]{0,40}deducted/i);
    // Skip '… other than regular salary' — it has its own row below and would
    // otherwise match this 'regular … salary' pattern first in an inverted-Y
    // payslip, stealing the projected-salary figure.
    const regularIdx = findItRow(lines, /regular[^.\n]{0,40}(?:projected\s*)?salary|projected\s*salary/i, /other\s*than\s*regular/i);
    const otherIdx = findItRow(lines, /other\s*than\s*regular/i);
    // 'Tax Payable/Refundable per Month' strictly wins: 'Remaining Tax
    // Payable/Refundable' is the multi-month remainder, never monthly TDS.
    const perMonthIdx = findItRow(lines, /tax\s*payable\s*\/?\s*refundable|refundable\s*per\s*month|payable\s*per\s*month/i, /^\s*remaining\b/i);
    if (prevIdx >= 0 && regularIdx >= 0 && otherIdx >= 0 && perMonthIdx >= 0) {
      const prev = amountsOnLine(lines[prevIdx])[0];
      const regular = amountsOnLine(lines[regularIdx])[0];
      const other = amountsOnLine(lines[otherIdx])[0];
      const perMonth = amountsOnLine(lines[perMonthIdx])[0];
      pushLine('ytdTdsMinor', prevIdx, prev);
      pushLine('ytdTdsMinor', regularIdx, regular);
      pushLine('ytdTdsMinor', otherIdx, other);
      // Assign the sum AFTER the per-row pushes (pushLine writes `fields`).
      fields.ytdTdsMinor = prev + regular + other;
      fields.monthlyTdsMinor = perMonth;
      pushLine('monthlyTdsMinor', perMonthIdx, perMonth);
      tdsFromItBlock = true;
    }
  }
  if (!tdsFromItBlock) {
    for (const re of PAYSLIP_FIELD_SPECS[2].patterns) {
      // Same guard: a 'Remaining …' line is a multi-month remainder, never
      // monthly TDS. 'Income Tax Payable' / 'Total Income Tax Payable' is the
      // ANNUAL tax liability, never the monthly deduction — excluded so it can
      // never land in monthlyTdsMinor.
      const hit = findLabelHit(lines, re, 1, /\/\s*hr\b|\bper\s*hour\b|^\s*remaining\b|\bincome\s*tax\s*payable\b/i);
      if (!hit) continue;
      push('monthlyTdsMinor', hit, hit.amounts[0]);
      // TDS also carries a YTD figure in 2-column payslips.
      if (hit.amounts.length >= 2) {
        push('ytdTdsMinor', hit, hit.amounts[hit.amounts.length - 1]);
      }
      break;
    }
    if (fields.monthlyTdsMinor === undefined) missingHints.push(PAYSLIP_FIELD_SPECS[2].hint);
  }

  // ---- Prof. tax (earnings section; aliases incl. 'Profession Tax') ----
  // 'Less : Prof. Tax recovered by Previous Employer' is a prior-employer
  // recovery, NOT this month's deduction. The monthly figure may share a line
  // with other columns (e.g. 'Variable D.a. … Profession Tax 200.00'), so
  // capture the number IMMEDIATELY after the label rather than the line's
  // first amount, scanning every line regardless of position.
  {
    const spec = PAYSLIP_FIELD_SPECS[1];
    const PROF_TAX_RE =
      /(?:Profession(?:al)?\s*Tax|Prof\.?\s*Tax|P\.?\s*Tax)\s*[:\-]?\s*(?:Rs\.?|₹)?\s*([\d,]+(?:\.\d+)?)/i;
    let found = false;
    for (const line of lines) {
      if (/previous\s+employer/i.test(line)) continue;
      const m = PROF_TAX_RE.exec(line);
      if (m === null) continue;
      const value = parseIndianCurrencyMinor(m[1]);
      if (value === null) continue;
      (fields as Record<string, number | undefined>)[spec.field] = value;
      matchedLabels.push({ field: spec.field, label: line.trim(), valueMinor: value });
      found = true;
      break;
    }
    if (!found) missingHints.push(spec.hint);
  }

  // Standalone YTD TDS block when no YTD figure was detected yet.
  if (fields.ytdTdsMinor === undefined && !hasYtd) {
    const ytdLine = findLabelHit(lines, /\b(?:ytd|year\s*to\s*date)\b[^.\n]{0,30}(?:tax|tds)/i, 0, HOURLY_RATE_RE);
    if (ytdLine) push('ytdTdsMinor', ytdLine, ytdLine.amounts[ytdLine.amounts.length - 1]);
  }

  return { fields, matchedLabels, missingHints, warnings };
}

// ---------------------------------------------------------------------------
// FY / month detection
// ---------------------------------------------------------------------------

const MONTH_BY_PREFIX: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function monthIndex(name: string): number | undefined {
  return MONTH_BY_PREFIX[name.toLowerCase().slice(0, 3)];
}

function fyLabel(startYear: number): string {
  return `FY ${startYear}-${String(startYear + 1).slice(2)}`;
}

/** 'Assessment Year 2027-28' → FY 2026-27; 'Period 01-Apr-2026 to 31-Mar-2027'
 *  → FY 2026-27; an explicit 'Financial Year 2026-27' also works. */
function detectFy(lines: string[]): string | undefined {
  for (const line of lines) {
    const ay = /assessment\s*year\s*(\d{4})\s*[-–]\s*\d{2,4}/i.exec(line);
    if (ay) {
      const start = Number(ay[1]);
      if (start >= 2000 && start <= 2099) return fyLabel(start - 1);
    }
    const period =
      /(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s](\d{4})\s*to\s*\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{4}/i.exec(line);
    if (period && monthIndex(period[2]) === 4) {
      const y = Number(period[3]);
      if (y >= 2000 && y <= 2099) return fyLabel(y);
    }
    const explicit = /(?:financial\s*year|f\s*y\.?)\s*(\d{4})\s*[-–]\s*\d{2,4}/i.exec(line);
    if (explicit) {
      const y = Number(explicit[1]);
      if (y >= 2000 && y <= 2099) return fyLabel(y);
    }
  }
  return undefined;
}

/** Payslip month: 'for the month of December 2026', 'Salary for Dec 2026',
 *  a period range, or a bare 'Dec 2026' in the header area (first 20 lines). */
function detectMonth(lines: string[]): string | undefined {
  const strong =
    /(?:for\s+the\s+month\s+of|month\s+of|salary\s+(?:for|of)|payslip\s+(?:for|of))\s+([A-Za-z]{3,9})\.?,?\s*[-–]?\s*(\d{4})/i;
  const range = /(\d{1,2})\s*[-–]\s*([A-Za-z]{3,9})\s*[-–]\s*(\d{4})\s*to/i;
  const bare = /([A-Za-z]{3,9})\.?\s+(\d{4})\b/;
  const fromMatch = (m: RegExpExecArray | null): string | undefined => {
    if (!m) return undefined;
    const month = monthIndex(m[1]);
    const year = Number(m[2]);
    if (month === undefined || !Number.isFinite(year) || year < 2000 || year > 2099) return undefined;
    return `${year}-${String(month).padStart(2, '0')}`;
  };
  for (const line of lines) {
    const m = strong.exec(line) ?? range.exec(line) ?? bare.exec(line);
    const out = fromMatch(m);
    if (out) return out;
  }
  for (let i = 0; i < Math.min(20, lines.length); i++) {
    const out = fromMatch(bare.exec(lines[i]));
    if (out) return out;
  }
  return undefined;
}

/**
 * Months left in the FY. An explicit '(For N months)' payroll annotation
 * (e.g. 'Add: Projected (For 3 months)' — the projected column spans the
 * REMAINING months) gives N directly and wins, wherever it appears;
 * otherwise the detected payslip month alone: the month is already included
 * in the YTD figure, so months left = 15 − month (Apr–Dec) or 3 − month
 * (Jan–Mar) — e.g. 2026-12 → 3, 2027-03 → 0. No FY detection needed.
 */
function detectMonthsRemaining(lines: string[], detectedMonth: string | undefined): number | undefined {
  // Explicit '(For N months)' payroll annotation wins, wherever it appears.
  // N is the months-left count directly (the projected column is divided by
  // it) — NOT an elapsed count to subtract from 12.
  for (const line of lines) {
    const m = /\(For\s+(\d{1,2})\s+months?\)/i.exec(line);
    if (m !== null) {
      const n = Number(m[1]);
      if (n >= 0 && n <= 12) return n;
    }
  }
  // Fallback: remaining months AFTER the payslip month in the Indian FY (ends
  // March). m >= 4 (Apr–Dec): 15 − m; m 1–3 (Jan–Mar): 3 − m. E.g. Dec → 3.
  if (detectedMonth !== undefined) {
    const month = Number(detectedMonth.slice(5, 7));
    if (month >= 4 && month <= 12) return 15 - month;
    if (month >= 1 && month <= 3) return 3 - month;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Parse reconstructed PDF text lines (from extractPdfLines) into structured
 * Form 16 / payslip fields. Pure — safe to call from anywhere, including
 * Node tests; never logs or transmits the document text.
 */
export function parseTaxPdfLines(lines: string[]): TaxPdfParseResult {
  const warnings: string[] = [];
  if (!Array.isArray(lines) || lines.length === 0) {
    return {
      docType: 'unknown',
      fields: {},
      matchedLabels: [],
      missingHints: ['Nothing to parse — the PDF produced no extractable text.'],
      warnings: ['No text could be extracted from the PDF. Scanned / image-only PDFs are not supported.'],
    };
  }

  const docType = detectDocType(lines);
  if (docType === 'unknown') {
    return {
      docType: 'unknown',
      fields: {},
      matchedLabels: [],
      missingHints: ['Upload a TRACES Form 16 PDF or a salary payslip PDF.'],
      warnings: ['Could not recognise the document type — expected a Form 16 or a payslip.'],
    };
  }

  if (lines.length < 5) {
    warnings.push('Very little text was extracted from the PDF — results may be incomplete.');
  }

  const detectedFy = detectFy(lines);
  const detectedMonth = docType === 'payslip' ? detectMonth(lines) : undefined;
  const monthsRemaining = docType === 'payslip' ? detectMonthsRemaining(lines, detectedMonth) : undefined;
  const outcome = docType === 'form16' ? extractForm16(lines) : extractPayslip(lines, monthsRemaining);

  return {
    docType,
    ...(detectedFy !== undefined ? { detectedFy } : {}),
    ...(detectedMonth !== undefined ? { detectedMonth } : {}),
    ...(monthsRemaining !== undefined ? { monthsRemaining } : {}),
    fields: outcome.fields,
    matchedLabels: outcome.matchedLabels,
    missingHints: outcome.missingHints,
    warnings: [...outcome.warnings, ...warnings],
  };
}
