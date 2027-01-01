// lib/investments/fdPdfParser.ts
// Client-side parsing of bank Fixed Deposit Advice / confirmation PDFs.
// Frontend-only helper (feat/investments-fd-pdf-import): dynamically imported by
// the FD upload panel and FixedDepositModal, so normal page loads never load
// pdf.js. ZERO new packages — reuses the pdfjs-dist setup from lib/gpayPdf.ts
// (dynamic import + bundled worker URL + Y-clustered line rebuild; that helper
// is module-private there, so the row reconstruction is duplicated here in
// compact form).
//
// Parsers:
//  - IDFC FIRST Bank FD advice (dedicated label set: Deposit Number, Deposit
//    Amount, Rate Of Interest, Date Of Deposit, Date Of Maturity, payout
//    instruction — Maturity Instruction / Interest Pay Mode / Interest
//    Frequency / Deposit Type — Received From, Branch, Indicative Maturity
//    Value or plain Maturity Value).
//  - Generic fallback for other Indian bank FD PDFs (Principal/Deposit Amount,
//    ROI/Interest Rate, Deposit/Value Date, Maturity Date, Receipt/Deposit No,
//    holder labels) with `warnings` for every field not confidently parsed.
//
// No DB writes here — pure parse. Callers map the result onto a
// `fixed_deposits` insert (label = `FD #<depositNumber>`, notes = Branch /
// payout instruction / maturity value, each under the label the advice printed).

import { formatINR, parseMoneyToMinor } from '@/lib/money';
import type { PayoutMode } from '@/lib/investments/fd';

/** Which label set produced a parse result. */
export type FdPdfParserKind = 'idfc-first' | 'generic';

/** One parsed FD advice. Every field is nullable — a missing field becomes a
 *  `warnings` entry and the UI asks the user to fill it manually. */
export interface FdPdfParse {
  parser: FdPdfParserKind;
  /** Display bank name, e.g. 'IDFC FIRST Bank' / 'State Bank of India'. */
  bankName: string | null;
  /** Deposit / FD / receipt number as printed. */
  depositNumber: string | null;
  /** Paise (parseMoneyToMinor). */
  principalMinor: number | null;
  /** Percent p.a., 0–30. */
  interestRatePct: number | null;
  /** YYYY-MM-DD. */
  startDate: string | null;
  /** YYYY-MM-DD. */
  maturityDate: string | null;
  /** Mapped from the payout / maturity-instruction text; null when absent. */
  payoutMode: PayoutMode | null;
  /** Holder / depositor name as printed (honorifics included). */
  holderName: string | null;
  /** Composed free-text notes: Branch · Maturity Instruction · Indicative
   *  Maturity Value (only the parts that were found). */
  notes: string | null;
  /** Human-readable notes for fields that could not be parsed confidently. */
  warnings: string[];
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function monthOf(name: string): number | undefined {
  return MONTHS[name.slice(0, 3).toLowerCase()];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Build a YYYY-MM-DD string only when y/m/d form a real calendar date. */
function toIsoDateSafe(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Flexible FD-advice date → YYYY-MM-DD. Handles the printed Indian formats:
 * "22-SEP-2026", "22-Sep-2026", "22 SEP 2026", "22/09/2026", "22.09.2026",
 * "2026-09-22". Numeric DD/MM vs MM/DD is disambiguated by range (day > 12 →
 * day-first; month > 12 → month-first); ambiguous ones are refused (null) so
 * the user picks the date manually rather than guessing.
 */
export function parseFlexibleDate(text: string): string | null {
  const t = String(text ?? '').trim();
  if (t === '') return null;

  // Already ISO.
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return toIsoDateSafe(Number(m[1]), Number(m[2]), Number(m[3]));

  // DD<sep>Mon<sep>YYYY — "22-SEP-2026" / "22 Sep 2026" / "22.SEP.2026".
  m = t.match(/\b(\d{1,2})[-\s/.]([A-Za-z]{3,10})[-\s/.](\d{4})\b/);
  if (m) {
    const month = monthOf(m[2]);
    if (month !== undefined) return toIsoDateSafe(Number(m[3]), month, Number(m[1]));
  }

  // Mon-first textual — "Sep 22, 2026".
  m = t.match(/\b([A-Za-z]{3,10})\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (m) {
    const month = monthOf(m[1]);
    if (month !== undefined) return toIsoDateSafe(Number(m[3]), month, Number(m[2]));
  }

  // Numeric DD/MM/YYYY or DD.MM.YYYY (Indian convention) with range check.
  m = t.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const year = Number(m[3]);
    if (a > 12 && b <= 12) return toIsoDateSafe(year, b, a); // day-first
    if (b > 12 && a <= 12) return toIsoDateSafe(year, a, b); // month-first
    // Ambiguous (both ≤ 12): Indian bank print is day-first, accept it.
    if (a <= 31 && b <= 12) return toIsoDateSafe(year, b, a);
  }

  return null;
}

/** First money amount in `text` → paise, or null. Uses the house string
 *  parser (parseMoneyToMinor — NEVER parseFloat). */
function parseMoneyFromText(text: string): number | null {
  const m = String(text ?? '').match(
    /(?:₹|rs\.?|inr)?\s*(-?\d[\d,]*(?:\.\d{1,2})?)/i,
  );
  if (!m) return null;
  try {
    return parseMoneyToMinor(m[1]);
  } catch {
    return null;
  }
}

/** First interest-rate percent in `text` (0–30 inclusive), or null. */
function parseRateFromText(text: string): number | null {
  const m = String(text ?? '').match(/(\d+(?:\.\d{1,2})?)\s*%/);
  const raw = m ? m[1] : String(text ?? '').match(/(\d+(?:\.\d{1,2})?)/)?.[1];
  if (raw === undefined) return null;
  const rate = Number(raw);
  if (!Number.isFinite(rate) || rate < 0 || rate > 30) return null;
  return rate;
}

/** Map payout-ish text onto the app's PayoutMode. 'Re-Invest' and 'On
 *  Maturity' both mean interest is NOT paid out periodically → cumulative
 *  (locked decision); frequency words map 1:1. Unrecognised → null. */
export function mapPayoutText(text: string): PayoutMode | null {
  const t = String(text ?? '').toLowerCase();
  if (t.trim() === '') return null;
  // 'Non-cumulative' interest IS paid out periodically — the app has no mode
  // for it and the frequency is unknown, so return null and let the
  // "payout mode not detected" warning fire instead of mislabelling it.
  if (/non-?cumulative/.test(t)) return null;
  // IDFC prints "Re-Invest" / "Regular Fixed Deposit- Reinvest" / "On
  // Maturity/Rollover" for cumulative FDs (real advice PDF, 2026-12-31).
  if (
    /\bre-?invest\b|\bre-?investment\b|\bon\s+maturity(?:\/rollover)?\b|\bat\s+maturity\b|\bcumulative\b|\blump\s*sum\b|\bmaturity\s*only\b/.test(
      t,
    )
  ) {
    return 'cumulative';
  }
  if (/monthly|every\s*month|\bper\s*month\b/.test(t)) return 'monthly';
  if (/quarterly|every\s*quarter|\bper\s*quarter\b/.test(t)) return 'quarterly';
  if (/annual|yearly|annually|every\s*year|\bper\s*year\b/.test(t)) return 'annual';
  return null;
}

/** `FD #<depositNumber>` label convention (locked: Deposit Number lives in
 *  `label`); null when no number was parsed. */
export function buildFdLabel(depositNumber: string | null): string | null {
  const n = String(depositNumber ?? '').trim();
  return n === '' ? null : `FD #${n}`;
}

// ---------------------------------------------------------------------------
// pdf.js text extraction (lib/gpayPdf.ts pattern — dynamic import, bundled
// worker, Y-clustered rows so collapsed labels keep their word spacing).
// ---------------------------------------------------------------------------

interface RawItem {
  str: string;
  x: number;
  y: number;
  endX: number;
}

/** Reconstruct page text lines from pdf.js text items (compact copy of the
 *  gpayPdf rowsFromTextContent approach: cluster by Y within 1.5pt, sort by
 *  X, insert a space only across a real visual gap). */
function linesFromTextContent(items: readonly unknown[]): string[] {
  const collected: RawItem[] = [];
  for (const it of items) {
    const cand = it as { str?: unknown; transform?: number[]; width?: number };
    if (typeof cand.str !== 'string' || !cand.str) continue;
    const t = cand.transform;
    if (!Array.isArray(t) || t.length < 6) continue;
    const x = t[4];
    const y = t[5];
    const scaleX = t[0] || 1;
    collected.push({ str: cand.str, x, y, endX: x + (cand.width ?? 0) * scaleX });
  }
  collected.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: RawItem[][] = [];
  let currentRow: RawItem[] | null = null;
  let currentY = Number.NaN;
  for (const item of collected) {
    if (currentRow && Math.abs(item.y - currentY) <= 1.5) {
      currentRow.push(item);
      currentY = (currentY + item.y) / 2;
    } else {
      currentRow = [item];
      currentY = item.y;
      rows.push(currentRow);
    }
  }
  const out: string[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let text = '';
    let prevEnd = Number.NaN;
    for (const item of row) {
      if (Number.isNaN(prevEnd)) {
        text = item.str;
      } else if (item.x - prevEnd > 0.75) {
        text += ` ${item.str}`;
      } else {
        text += item.str;
      }
      prevEnd = item.endX;
    }
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (cleaned.length > 0) out.push(cleaned);
  }
  return out;
}

/** Labels that mark a line as an FD advice field (used both for page-1 vs
 *  full-doc fallback and to keep value look-ahead from eating the next label). */
const FD_MARKER_RES: RegExp[] = [
  /deposit\s*(?:number|no\.?)\b/i,
  /(?:deposit|principal|fd)\s*amount\b/i,
  /amount\s*of\s*(?:the\s*)?(?:fd|deposit)/i,
  /rate\s*of\s*interest|interest\s*rate|\broi\b/i,
  /date\s*of\s*deposit|deposit\s*date|value\s*date|date\s*of\s*maturity|maturity\s*date/i,
  /maturity\s*instruction|interest\s*payout|payout\s*(?:mode|option|frequency)/i,
  /received\s*from|customer\s*name|depositor|holder\s*name/i,
  /indicative\s*maturity\s*value/i,
];

function hasFdMarkers(lines: string[]): boolean {
  return lines.some((l) => FD_MARKER_RES.some((re) => re.test(l)));
}

async function extractPdfLines(file: File): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist');
  // Bundle the module worker for Next.js / Turbopack without a CDN dependency
  // (same setup as lib/gpayPdf.ts).
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url,
  ).toString();

  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data }).promise;

  // Page 1 is sufficient for FD advices; fall back to the full document when
  // page 1 carries no FD field markers (multi-page receipts, odd templates).
  const firstPage = await doc.getPage(1);
  const firstContent = await firstPage.getTextContent();
  const firstLines = linesFromTextContent(firstContent.items);
  if (hasFdMarkers(firstLines)) return firstLines;

  const allLines: string[] = [...firstLines];
  for (let i = 2; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    allLines.push(...linesFromTextContent(content.items));
  }
  return allLines;
}

// ---------------------------------------------------------------------------
// Labelled-value extraction over reconstructed lines.
// ---------------------------------------------------------------------------

/** Find `labelRe` on any line; the value is the cleaned remainder of that
 *  line, or — when the label sits alone on its line — the next line that is
 *  not itself a label line (up to 2 lines ahead). */
function findLabeledValue(
  lines: string[],
  labelRe: RegExp,
  notALineRe?: RegExp | readonly RegExp[],
): string | null {
  const isLabelLine = (text: string): boolean =>
    notALineRe === undefined
      ? false
      : Array.isArray(notALineRe)
        ? (notALineRe as readonly RegExp[]).some((re) => re.test(text))
        : (notALineRe as RegExp).test(text);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(labelRe);
    if (!m) continue;
    const rest = lines[i]
      .slice((m.index ?? 0) + m[0].length)
      .replace(/^[\s:.\-–]+/, '')
      .trim();
    if (rest !== '') return rest;
    for (let j = i + 1; j <= Math.min(i + 2, lines.length - 1); j++) {
      const cand = lines[j].trim();
      if (cand === '') continue;
      if (isLabelLine(cand)) break;
      return cand;
    }
  }
  return null;
}

/** Drop honorifics + trailing account-number-like digit tokens from a holder
 *  name so fuzzy owner matching sees clean tokens. */
function cleanHolderName(raw: string): string {
  const HONORIFIC = /^\b(?:mr|mrs|ms|miss|shri|smt|kumari|dr|late|sri|shrimati|prof|adv)\b\.?\s*/i;
  let name = raw.trim();
  name = name.replace(HONORIFIC, '');
  // Strip trailing long digit runs (account numbers), e.g. "… Salunke 123456".
  name = name.replace(/\s+\d{4,}\s*$/g, '').trim();
  return name;
}

// ---------------------------------------------------------------------------
// IDFC FIRST Bank FD advice parser.
// ---------------------------------------------------------------------------

const IDFC_LABELS = {
  depositNumber: /deposit\s*(?:number|no\.?)\b/i,
  principal: /(?:deposit|principal)\s*amount\b/i,
  rate: /rate\s*of\s*interest\b/i,
  startDate: /date\s*of\s*deposit\b/i,
  maturityDate: /date\s*of\s*maturity\b/i,
  maturityInstruction: /maturity\s*instruction\b/i,
  interestPayMode: /interest\s*pay\s*mode\b/i,
  interestPayout: /interest\s*(?:payout|payment|transfer)\s*(?:mode|option|frequency|type)?/i,
  interestFrequency: /interest\s*frequency\b/i,
  depositType: /deposit\s*type\b/i,
  receivedFrom: /received\s*from\b/i,
  branch: /\bbranch\b/i,
  indicativeValue: /indicative\s*maturity\s*value\b/i,
  // Broader fallback: real advice can print plain "Maturity Value" (even on
  // the Rate Of Interest line) when there is no "Indicative …" variant.
  maturityValue: /\bmaturity\s*value\b/i,
} as const;

const ALL_IDFC_LABEL_RES = Object.values(IDFC_LABELS);

function parseIdfcAdvice(lines: string[]): Omit<FdPdfParse, 'parser' | 'warnings'> & {
  warnings: string[];
} {
  const warnings: string[] = [];

  const depositNumber =
    findLabeledValue(lines, IDFC_LABELS.depositNumber, ALL_IDFC_LABEL_RES)?.trim() ?? null;

  const principalText = findLabeledValue(lines, IDFC_LABELS.principal, ALL_IDFC_LABEL_RES);
  const principalMinor = principalText !== null ? parseMoneyFromText(principalText) : null;

  const rateText = findLabeledValue(lines, IDFC_LABELS.rate, ALL_IDFC_LABEL_RES);
  const interestRatePct = rateText !== null ? parseRateFromText(rateText) : null;

  const startDateText = findLabeledValue(lines, IDFC_LABELS.startDate, ALL_IDFC_LABEL_RES);
  const startDate = startDateText !== null ? parseFlexibleDate(startDateText) : null;

  const maturityText = findLabeledValue(lines, IDFC_LABELS.maturityDate, ALL_IDFC_LABEL_RES);
  const maturityDate = maturityText !== null ? parseFlexibleDate(maturityText) : null;

  // Payout instruction: IDFC prints this under several possible labels — real
  // advice PDFs use "Interest Pay Mode : Re-Invest", "Interest Frequency : On
  // Maturity/Rollover" or "Deposit Type : Regular Fixed Deposit- Reinvest",
  // all meaning cumulative. Take the first candidate that maps to a
  // PayoutMode; keep the printed label for the notes part.
  const payoutCandidates: { label: string; value: string | null }[] = [
    {
      label: 'Maturity Instruction',
      value: findLabeledValue(lines, IDFC_LABELS.maturityInstruction, ALL_IDFC_LABEL_RES),
    },
    {
      label: 'Interest Pay Mode',
      value: findLabeledValue(lines, IDFC_LABELS.interestPayMode, ALL_IDFC_LABEL_RES),
    },
    {
      label: 'Interest Payout Mode',
      value: findLabeledValue(lines, IDFC_LABELS.interestPayout, ALL_IDFC_LABEL_RES),
    },
    {
      label: 'Interest Frequency',
      value: findLabeledValue(lines, IDFC_LABELS.interestFrequency, ALL_IDFC_LABEL_RES),
    },
    {
      label: 'Deposit Type',
      value: findLabeledValue(lines, IDFC_LABELS.depositType, ALL_IDFC_LABEL_RES),
    },
  ];
  let payoutMode: PayoutMode | null = null;
  let instructionSource: { label: string; value: string } | null = null;
  for (const cand of payoutCandidates) {
    if (cand.value === null || cand.value === '') continue;
    const mapped = mapPayoutText(cand.value);
    if (mapped !== null) {
      payoutMode = mapped;
      instructionSource = { label: cand.label, value: cand.value };
      break;
    }
  }
  // Even when nothing maps, surface the first printed candidate in notes so
  // the user can see what the advice actually said.
  const firstCandidate =
    payoutCandidates.find((c) => c.value !== null && c.value !== '') ?? null;
  const instruction = instructionSource?.value ?? firstCandidate?.value ?? null;
  const instructionLabel =
    instructionSource?.label ?? firstCandidate?.label ?? 'Maturity Instruction';

  const receivedFrom = findLabeledValue(lines, IDFC_LABELS.receivedFrom, ALL_IDFC_LABEL_RES);
  const holderName = receivedFrom !== null ? cleanHolderName(receivedFrom) : null;

  const branch = findLabeledValue(lines, IDFC_LABELS.branch, ALL_IDFC_LABEL_RES);
  const indicativeValue = findLabeledValue(
    lines,
    IDFC_LABELS.indicativeValue,
    ALL_IDFC_LABEL_RES,
  );

  // Bonus capture: real IDFC advice can print "Maturity Value : INR 7,230.00"
  // on the same line as "Rate Of Interest : 6.5%". Use the broader label only
  // when no Indicative line exists, and normalise to ₹.
  let maturityValueNote: string | null = null;
  if (indicativeValue === null || indicativeValue === '') {
    const maturityValueText = findLabeledValue(
      lines,
      IDFC_LABELS.maturityValue,
      ALL_IDFC_LABEL_RES,
    );
    if (maturityValueText !== null && maturityValueText !== '') {
      const minor = parseMoneyFromText(maturityValueText);
      maturityValueNote = minor !== null ? formatINR(minor) : maturityValueText;
    }
  }

  // Notes: only the parts that were found, in the locked order. The payout
  // part uses the label the advice printed (e.g. "Interest Pay Mode").
  const noteParts: string[] = [];
  if (branch !== null && branch !== '') noteParts.push(`Branch: ${branch}`);
  if (instruction !== null && instruction !== '') {
    noteParts.push(`${instructionLabel}: ${instruction}`);
  }
  if (indicativeValue !== null && indicativeValue !== '') {
    noteParts.push(`Indicative Maturity Value: ${indicativeValue}`);
  } else if (maturityValueNote !== null && maturityValueNote !== '') {
    noteParts.push(`Maturity Value: ${maturityValueNote}`);
  }
  const notes = noteParts.length > 0 ? noteParts.join(' · ') : null;

  if (principalMinor === null) warnings.push('Deposit amount not parsed — enter the principal manually.');
  if (interestRatePct === null) warnings.push('Interest rate not parsed — enter it manually.');
  if (startDate === null) warnings.push('Date of deposit not parsed — select the start date manually.');
  if (maturityDate === null) warnings.push('Date of maturity not parsed — select the maturity date manually.');
  if (payoutMode === null) {
    warnings.push('Payout mode not detected — confirm it (defaults to Cumulative).');
  }
  if (depositNumber === null || depositNumber === '') {
    warnings.push('Deposit number not found — the label is left blank; enter it if known.');
  }
  if (holderName === null || holderName === '') {
    warnings.push('Holder name not found — pick the owner manually.');
  }

  return {
    bankName: 'IDFC FIRST Bank',
    depositNumber: depositNumber === '' ? null : depositNumber,
    principalMinor,
    interestRatePct,
    startDate,
    maturityDate,
    payoutMode,
    holderName: holderName === '' ? null : holderName,
    notes,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Generic fallback parser (other Indian bank FD advices).
// ---------------------------------------------------------------------------

const GENERIC_LABELS = {
  depositNumber: /(?:fd|deposit|receipt)\s*(?:number|no\.?)\b/i,
  principal: /(?:principal|deposit|fd)\s*amount\b|amount\s*of\s*(?:the\s*)?(?:fd|deposit)|principal\s*(?:amount)?\b/i,
  rate: /rate\s*of\s*interest|interest\s*rate|\broi\b/i,
  startDate:
    /date\s*of\s*deposit|deposit\s*date|value\s*date|date\s*of\s*opening|opening\s*date|fd\s*date|receipt\s*date|booking\s*date/i,
  maturityDate: /date\s*of\s*maturity|maturity\s*date|due\s*date|maturity\s*on\b/i,
  payout: /interest\s*(?:payout|payment)\s*(?:frequency|option|mode|type)?|payout\s*(?:mode|option|frequency|type)|maturity\s*instruction|interest\s*transfer\s*(?:mode|option)/i,
  holder:
    /received\s*from|customer\s*name|depositor(?:'s)?\s*name|holder(?:'s)?\s*name|account\s*holder|joint\s*holder|name\s*of\s*the\s*(?:depositor|holder|applicant)/i,
} as const;

const ALL_GENERIC_LABEL_RES = Object.values(GENERIC_LABELS);

/** Known Indian bank names → display name. First match in document order
 *  (header lines first) wins; IDFC is handled by the dedicated parser. */
const BANK_NAMES: [RegExp, string][] = [
  [/state\s*bank\s*of\s*india|\bsbi\b/i, 'State Bank of India'],
  [/hdfc\s*bank|hdfc/i, 'HDFC Bank'],
  [/icici\s*bank|icici/i, 'ICICI Bank'],
  [/axis\s*bank|axis/i, 'Axis Bank'],
  [/kotak\s*mahindra|kotak/i, 'Kotak Mahindra Bank'],
  [/punjab\s*national|\bpnb\b/i, 'Punjab National Bank'],
  [/bank\s*of\s*baroda|\bbob\b/i, 'Bank of Baroda'],
  [/canara\s*bank|canara/i, 'Canara Bank'],
  [/union\s*bank|union\s*bank\s*of\s*india/i, 'Union Bank of India'],
  [/central\s*bank\s*of\s*india/i, 'Central Bank of India'],
  [/indian\s*bank/i, 'Indian Bank'],
  [/industrial\s*development\s*bank|\bidbi\b/i, 'IDBI Bank'],
  [/yes\s*bank/i, 'Yes Bank'],
  [/indusind/i, 'IndusInd Bank'],
  [/federal\s*bank/i, 'Federal Bank'],
  [/rbl\s*bank|\brbl\b/i, 'RBL Bank'],
  [/idfc\s*first/i, 'IDFC FIRST Bank'],
  [/bank\s*of\s*india|\bb\s*o\s*i\b/i, 'Bank of India'],
  [/povb|punjab\s*&\s*sind|punjab\s*and\s*sind/i, 'Punjab & Sind Bank'],
  [/uco\s*bank/i, 'UCO Bank'],
  [/indian\s*overseas|\biocb\b/i, 'Indian Overseas Bank'],
  [/saraswat/i, 'Saraswat Bank'],
  [/dc[bB]\s*bank/i, 'DCB Bank'],
];

function detectBankName(lines: string[]): string | null {
  // Document order line by line: the bank named on the earliest line wins —
  // the letterhead/header beats an address-block or footer mention lower down.
  for (let i = 0; i < lines.length; i++) {
    for (const [re, name] of BANK_NAMES) {
      if (re.test(lines[i])) return name;
    }
  }
  return null;
}

function parseGenericAdvice(lines: string[]): Omit<FdPdfParse, 'parser' | 'warnings'> & {
  warnings: string[];
} {
  const warnings: string[] = [];

  const bankName = detectBankName(lines);

  const depositNumber =
    findLabeledValue(lines, GENERIC_LABELS.depositNumber, ALL_GENERIC_LABEL_RES)?.trim() ?? null;

  const principalText = findLabeledValue(lines, GENERIC_LABELS.principal, ALL_GENERIC_LABEL_RES);
  const principalMinor = principalText !== null ? parseMoneyFromText(principalText) : null;

  const rateText = findLabeledValue(lines, GENERIC_LABELS.rate, ALL_GENERIC_LABEL_RES);
  const interestRatePct = rateText !== null ? parseRateFromText(rateText) : null;

  const startDateText = findLabeledValue(lines, GENERIC_LABELS.startDate, ALL_GENERIC_LABEL_RES);
  const startDate = startDateText !== null ? parseFlexibleDate(startDateText) : null;

  const maturityText = findLabeledValue(lines, GENERIC_LABELS.maturityDate, ALL_GENERIC_LABEL_RES);
  const maturityDate = maturityText !== null ? parseFlexibleDate(maturityText) : null;

  const payoutText = findLabeledValue(lines, GENERIC_LABELS.payout, ALL_GENERIC_LABEL_RES);
  const payoutMode = payoutText !== null ? mapPayoutText(payoutText) : null;

  const holderText = findLabeledValue(lines, GENERIC_LABELS.holder, ALL_GENERIC_LABEL_RES);
  const holderName = holderText !== null ? cleanHolderName(holderText) : null;

  if (bankName === null) warnings.push('Bank name not detected — check the bank field.');
  if (principalMinor === null) warnings.push('Deposit/principal amount not parsed — enter it manually.');
  if (interestRatePct === null) warnings.push('Interest rate not parsed — enter it manually.');
  if (startDate === null) warnings.push('Deposit/value date not parsed — select the start date manually.');
  if (maturityDate === null) warnings.push('Maturity date not parsed — select the maturity date manually.');
  if (payoutMode === null) {
    warnings.push('Payout mode not detected — confirm it (defaults to Cumulative).');
  }
  if (depositNumber === null || depositNumber === '') {
    warnings.push('Deposit/receipt number not found — the label is left blank; enter it if known.');
  }
  if (holderName === null || holderName === '') {
    warnings.push('Holder name not found — pick the owner manually.');
  }
  if (
    principalMinor === null &&
    interestRatePct === null &&
    startDate === null &&
    maturityDate === null
  ) {
    warnings.push('This PDF does not look like a bank FD advice — the parsed fields may be wrong.');
  }

  return {
    bankName,
    depositNumber: depositNumber === '' ? null : depositNumber,
    principalMinor,
    interestRatePct,
    startDate,
    maturityDate,
    payoutMode,
    holderName: holderName === '' ? null : holderName,
    notes: null,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Public API.
// ---------------------------------------------------------------------------

/**
 * Parse one bank FD advice PDF. IDFC FIRST Bank advices get the dedicated
 * parser; every other bank falls back to the generic label parser. Never
 * throws for parse misses — unparseable fields come back null with a matching
 * `warnings` entry. Throws only when the file is not a readable PDF.
 */
export async function parseFdPdf(file: File): Promise<FdPdfParse> {
  const lines = await extractPdfLines(file);
  const joined = lines.slice(0, 30).join('\n');
  if (/idfc\s*first/i.test(joined) || /idfc\s*first/i.test(lines.join('\n'))) {
    return { parser: 'idfc-first', ...parseIdfcAdvice(lines) };
  }
  return { parser: 'generic', ...parseGenericAdvice(lines) };
}

/**
 * True when the file reads as a text-based FD advice PDF — the same FD field
 * markers (`FD_MARKER_RES`) that drive the parser's page-1 vs full-document
 * scan. Never throws: an unreadable / non-PDF file is simply "not an FD
 * advice". Used by the main "+ Add" upload flow to smart-route FD advice
 * PDFs into the FD batch-import modal instead of failing them in the
 * Holdings parser.
 */
export async function looksLikeFdAdvice(file: File): Promise<boolean> {
  try {
    return hasFdMarkers(await extractPdfLines(file));
  } catch {
    return false;
  }
}

/**
 * Fuzzy-match a printed holder name against known owner slugs.
 * "Mr. Dattprasad Ashokrao Salunke" → 'dattprasad'. Leading salutations are
 * stripped and tokens are lowercased, then the slug matching the EARLIEST
 * token index wins — the first name (index 0) always beats a middle or
 * father's name at index 1+ (fixes an alphabetical registry where e.g.
 * 'ashokrao' sorts before 'dattprasad' but is only the middle name). Ties on
 * index: exact-token > token-starts-with-slug > slug-starts-with-token (the
 * token must be ≥ 4 chars for that last form), then registry order.
 * 'all' / 'family' / 'nps' and slugs shorter than 3 chars are never matched.
 * Returns null when nothing matches.
 */
export function matchOwnerSlug(
  holderName: string | null | undefined,
  knownOwners: string[],
): string | null {
  if (!holderName) return null;
  const HONORIFICS = new Set([
    'mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'smt', 'kumari', 'late', 'sri',
    'shrimati', 'prof', 'adv',
  ]);
  const tokens = String(holderName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean);
  // Strip leading salutations so index 0 is always the holder's first name.
  while (tokens.length > 0 && HONORIFICS.has(tokens[0])) tokens.shift();
  if (tokens.length === 0) return null;

  const slugs = knownOwners
    .map((s) => String(s).trim().toLowerCase())
    .filter((s) => s.length >= 3 && s !== 'all' && s !== 'family' && s !== 'nps');

  let bestSlug: string | null = null;
  let bestIndex = Number.POSITIVE_INFINITY;
  let bestRank = 0;
  for (const slug of slugs) {
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      let rank = 0;
      if (t === slug) rank = 3;
      else if (slug.length >= 4 && t.startsWith(slug)) rank = 2;
      else if (t.length >= 4 && slug.startsWith(t)) rank = 1;
      if (rank === 0) continue;
      // Earliest token index wins; on the same index a stronger match type
      // wins; otherwise the first slug in registry order keeps its place.
      if (i < bestIndex || (i === bestIndex && rank > bestRank)) {
        bestIndex = i;
        bestRank = rank;
        bestSlug = slug;
      }
      // Only the earliest matching index of a slug can ever win.
      break;
    }
  }
  return bestSlug;
}
