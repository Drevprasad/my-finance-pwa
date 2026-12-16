// lib/gpayPdf.ts
// Client-side parsing of Google Pay "Transaction Statement" PDFs.
// Frontend-only helper: dynamically imported by components/CsvImport.tsx when the
// user picks a GPay PDF, so normal page loads never load pdf.js.

export interface GpayEntry {
  /** 12-digit UPI transaction ID (RRN) as printed in the statement. */
  rrn: string;
  /** YYYY-MM-DD (parsed from GPay's "01 Sep, 2026" format). */
  date: string;
  /** HH:mm (24h) when the statement carries a time; '' when not parseable. */
  time: string;
  /** 'out' = Paid to <Payee>, 'in' = Received from <Payee>, 'self' = Self transfer to <Account>. */
  direction: 'out' | 'in' | 'self';
  /** GPay's clean payee / payer name for this transaction (never the funding account). */
  payee: string;
  /** Signed paise: 'out' is negative, 'in' positive, 'self' keeps the printed sign. */
  amountMinor: number;
  /** The GPay funding account label, e.g. "ICICI Bank (…1234)". */
  accountLabel: string;
}

export interface GpayParseResult {
  /** Entries keyed by their 12-digit rrn (entries without an rrn are skipped). */
  byRrn: Record<string, GpayEntry>;
  /** Every parsed entry, in statement order — used for fallback matching. */
  entries: GpayEntry[];
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function pad2(n: string): string {
  return n.padStart(2, '0');
}

/** "01 Sep, 2026" (+ optional same-line time) → { date, time }. */
const DATE_LINE = /\b(\d{1,2})\s+([A-Za-z]{3,10})\s*,?\s+(\d{4})\b/i;
/** Time anywhere on a line: "08:36 AM" — GPay puts it on the anchor line. */
const TIME_ANY = /\b(\d{1,2}):(\d{2})\s*([ap])\.?\s*[mM]\.?/i;
/** "01 Sep, 2026, 08:36 AM" — date and time collapsed onto one line. */
const DATE_TIME_LINE =
  /\b(\d{1,2})\s+([A-Za-z]{3,10})\s*,?\s+(\d{4})\s*,?\s+(\d{1,2}):(\d{2})\s*([ap])\b/i;
/** Month-first fallback: "Nov 12, 2024". */
const MONTH_FIRST_DATE = /\b([A-Za-z]{3,10})\s+(\d{1,2})\s*,?\s+(\d{4})\b/i;

function monthOf(name: string): number | undefined {
  return MONTHS[name.slice(0, 3).toLowerCase()];
}

function toIsoDate(day: string, month: number, year: string): string {
  return `${year}-${pad2(String(month))}-${pad2(day)}`;
}

/** Extract the date (and any same-line time) from a statement line. */
function parseDateFromLine(line: string): { date: string; time: string } | null {
  const dt = line.match(DATE_TIME_LINE);
  if (dt) {
    const month = monthOf(dt[2]);
    if (month) {
      const hour = Number(dt[5]) % 12 + (/^p/i.test(dt[6]) ? 12 : 0);
      return { date: toIsoDate(dt[1], month, dt[3]), time: `${pad2(String(hour))}:${dt[4]}` };
    }
  }
  const d = line.match(DATE_LINE);
  if (d) {
    const month = monthOf(d[2]);
    if (month) return { date: toIsoDate(d[1], month, d[3]), time: '' };
  }
  const mf = line.match(MONTH_FIRST_DATE);
  if (mf) {
    const month = monthOf(mf[1]);
    if (month) return { date: toIsoDate(mf[2], month, mf[3]), time: '' };
  }
  return null;
}

/** Extract the time from anywhere on a line ("08:36 AM" on the anchor line). */
function parseTimeFromLine(line: string): string {
  const m = line.match(TIME_ANY);
  if (!m) return '';
  const hour = Number(m[1]) % 12 + (/^p/i.test(m[3]) ? 12 : 0);
  return `${pad2(String(hour))}:${m[2]}`;
}

/** parseMoneyToMinor is a tiny pure helper (no DOM), imported statically. */
import { parseMoneyToMinor } from '@/lib/money';

/** "Rs 1,234.56" / "₹500" → paise via the lib/money string parser. */
function amountFromLine(line: string): number | null {
  const m = line.match(/(?:rs\.?|₹)\s*(-?\d[\d,]*(?:\.\d{1,2})?)/i);
  if (!m) return null;
  try {
    return parseMoneyToMinor(m[1]);
  } catch {
    return null;
  }
}

interface RawLine {
  text: string;
}

/**
 * Reconstruct page text lines from pdf.js text items. PDF text extraction can
 * collapse spacing between separate labels ("UPITransactionID:624496953965",
 * "Paidto..."), so we rebuild lines from item X/Y coordinates: cluster items
 * into rows by their Y position, sort by X, and insert a space only when the
 * horizontal gap between two items is large enough to be a visual gap.
 */
function linesFromTextContent(items: readonly unknown[]): RawLine[] {
  interface Item {
    str: string;
    x: number;
    y: number;
    endX: number;
  }
  const collected: Item[] = [];
  for (const it of items) {
    const cand = it as { str?: unknown; transform?: number[]; width?: number };
    if (typeof cand.str !== 'string' || !cand.str) continue;
    const t = cand.transform;
    if (!Array.isArray(t) || t.length < 6) continue;
    const x = t[4];
    const y = t[5];
    const scaleX = t[0] || 1;
    const endX = x + (cand.width ?? 0) * scaleX;
    collected.push({ str: cand.str, x, y, endX });
  }
  // Cluster rows by Y (PDF points; 1.5pt tolerance), top to bottom.
  collected.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Item[][] = [];
  let currentRow: Item[] | null = null;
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
  const out: RawLine[] = [];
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
    // Normalize leftover whitespace, but keep collapsed-label words intact.
    out.push({ text: text.replace(/\s+/g, ' ').trim() });
  }
  return out.filter(l => l.text.length > 0);
}

/** Anchor printed on every transaction: "UPI Transaction ID: 624496953965"
 *  (tolerant of collapsed spacing → "UPITransactionID:..."). */
const RRN_ANCHOR = /UPI\s*Transaction\s*ID\s*:?\s*(\d{12})/i;
/** Counterparty label ABOVE the anchor. The reconstructed 3-column line starts
 *  with the date ("01 Sep, 2026 Paid to Ashokrao Salunke ₹2,000"), so the match
 *  is NOT anchored at start-of-line; the optional trailing group strips the
 *  amount that landed on the same Y-line. */
const PAYEE_LINE =
  /(paid\s*to|received\s*from|self\s*transfer\s*to|self\s*transferred?|self\s*transfer)\s+(.+?)(?:\s*(?:₹|rs\.?)\s*[\d,]+(?:\.\d+)?)?$/i;
/** Safety guard: "Paid by …" is the user's funding account, never the payee. */
const PAID_BY_LINE = /paid\s*by\b/i;
/** Account line BELOW the anchor: "Paid by ICICI Bank 6432" / "Paid to ICICI Bank 6432". */
const ACCOUNT_LINE = /^(paid\s*by|paid\s*to)\s+(.+)$/i;
/** Amount suffix on a reconstructed payee line: "Paid to X ₹500.00". */
const TRAILING_AMOUNT = /(?:rs\.?|₹)\s*(-?\d[\d,]*(?:\.\d{1,2})?)\s*$/i;

/**
 * Parse reconstructed statement lines. Each transaction is anchored on its
 * "UPI Transaction ID: <12 digits>" line:
 *  - payee/direction comes strictly from the lines BEFORE the anchor;
 *  - accountLabel comes strictly from the lines AFTER the anchor.
 */
function parseEntryLines(lines: RawLine[]): GpayEntry[] {
  const texts = lines.map(l => l.text);
  const anchorIdx: number[] = [];
  for (let i = 0; i < texts.length; i++) {
    const m = texts[i].match(RRN_ANCHOR);
    if (m) anchorIdx.push(i);
  }

  const entries: GpayEntry[] = [];

  const finalize = (
    blockPre: string[],
    blockPost: string[],
    blockRrn: string,
    anchorLine: string,
  ): void => {
    if (!blockRrn) return;

    // Payee/direction strictly from the lines BEFORE the anchor.
    let direction: 'out' | 'in' | 'self' | null = null;
    let payee = '';
    let amountMinor: number | null = null;
    for (let i = blockPre.length - 1; i >= 0; i--) {
      const text = blockPre[i];
      if (PAID_BY_LINE.test(text)) continue; // guard: "Paid by" is never a payee
      const m = text.match(PAYEE_LINE);
      if (!m) continue;
      const label = m[1].toLowerCase();
      direction = label.startsWith('received')
        ? 'in'
        : label.startsWith('self')
          ? 'self'
          : 'out';
      // The amount may have landed on the same reconstructed Y-line — read it
      // from anywhere on the line.
      amountMinor = amountFromLine(text);
      let rest = m[2].trim();
      const amt = rest.match(TRAILING_AMOUNT);
      if (amt) rest = rest.slice(0, amt.index ?? 0).trim(); // capture swallowed it
      payee = rest;
      break; // the line immediately above the anchor wins
    }

    // Amount fallback: standalone amount lines inside the block.
    if (amountMinor == null) {
      for (const text of blockPre) {
        const a = amountFromLine(text);
        if (a != null) {
          amountMinor = a;
          break;
        }
      }
    }

    // Account label strictly from the lines AFTER the anchor ("Paid by …" / "Paid to <Bank>").
    let accountLabel = '';
    for (const text of blockPost) {
      const m = text.match(ACCOUNT_LINE);
      if (m) {
        accountLabel = m[2].trim();
        break;
      }
    }

    // Date anywhere on the pre-anchor lines; time anywhere on the anchor line
    // ("08:36 AM UPI Transaction ID: …") or the pre-anchor lines.
    let date = '';
    let time = '';
    for (const text of blockPre) {
      if (!date) {
        const d = parseDateFromLine(text);
        if (d) {
          date = d.date;
          time = d.time;
        }
      }
      if (!time) {
        const t = parseTimeFromLine(text);
        if (t) time = t;
      }
    }
    if (!time) {
      const t = parseTimeFromLine(anchorLine);
      if (t) time = t;
    }

    if (!payee || !direction) return;
    const signed =
      amountMinor == null
        ? 0
        : direction === 'out'
          ? -Math.abs(amountMinor)
          : direction === 'in'
            ? Math.abs(amountMinor)
            : amountMinor;
    entries.push({
      rrn: blockRrn,
      date,
      time,
      direction,
      payee,
      amountMinor: signed,
      accountLabel,
    });
  };

  for (let k = 0; k < anchorIdx.length; k++) {
    const anchorLine = texts[anchorIdx[k]];
    const m = anchorLine.match(RRN_ANCHOR);
    if (!m) continue;
    // Block k spans from just after the previous anchor to just after the next
    // anchor; pre = lines above this anchor, post = lines below it.
    const start = k === 0 ? 0 : anchorIdx[k - 1] + 1;
    const end = k === anchorIdx.length - 1 ? texts.length : anchorIdx[k + 1];
    finalize(
      texts.slice(start, anchorIdx[k]),
      texts.slice(anchorIdx[k] + 1, end),
      m[1],
      anchorLine,
    );
  }
  return entries;
}

/**
 * Extract text from every page of a Google Pay Transaction Statement PDF and
 * parse the entries. pdf.js is imported dynamically so the main bundle stays small.
 */
export async function parseGpayPdf(file: File): Promise<GpayParseResult> {
  const pdfjs = await import('pdfjs-dist');
  // Bundle the module worker for Next.js / Turbopack without a CDN dependency.
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url,
  ).toString();

  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data }).promise;

  const allLines: RawLine[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    allLines.push(...linesFromTextContent(content.items));
  }

  const entries = parseEntryLines(allLines);
  const byRrn: Record<string, GpayEntry> = {};
  for (const e of entries) {
    if (!byRrn[e.rrn]) byRrn[e.rrn] = e;
  }
  return { byRrn, entries };
}