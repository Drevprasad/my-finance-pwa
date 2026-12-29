/**
 * Groww Mutual Fund transaction export (.xlsx) parser — pure, no Supabase.
 *
 * Real-file layout (owner-verified):
 *   - Sheet "Transactions"; row 4 carries a "Name" hint (portfolio owner —
 *     the user picker stays authoritative, the hint only seeds it).
 *   - Row ~12: header  Scheme Name | Transaction Type | Units | NAV | Amount | Date
 *   - Rows 13-14 blank; data rows are ALL string cells, e.g.
 *       "Parag Parikh …", "PURCHASE", "181.49", "96.42", "17,499", "21 Dec 2026"
 *
 * Columns are mapped BY HEADER NAME (position-independent). Money goes through
 * parseMoneyToMinor (string-based, never parseFloat), dates through
 * parseDateToISO ('21 Dec 2026' → '2026-12-21'), and dedup reuses the same
 * fnv1a(baseKey)#occurrence convention as vrExcelParser.ts so re-uploads of
 * the same file are 100% idempotent.
 *
 * Sign convention (matches the DB comment in migration 20261220): outflow
 * (buy / switch-in / expense) negative, inflow (sell / dividend / switch-out)
 * positive. Groww prints every amount positive; the sign is applied here.
 */
import { parseDateToISO } from '@/lib/dates';
import { parseMoneyToMinor } from '@/lib/money';
import { fnv1a } from '@/lib/investments/vrExcelParser';
import type {
  GrowwClassifiedRow,
  GrowwDedupeVerdict,
  GrowwExistingTxnLike,
  GrowwHoldingLike,
  GrowwMfRow,
  GrowwMfStatement,
  VrTxnType,
} from '@/lib/investments/types';

type XlsxModule = typeof import('xlsx');
type XlsxWorkbook = ReturnType<XlsxModule['read']>;

const norm = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();

/** The six header cells that identify a Groww Transactions sheet. */
const HEADER_TOKENS = ['scheme name', 'transaction type', 'units', 'nav', 'amount', 'date'] as const;

/** Warnings cap so a pathological file cannot flood the preview. */
const MAX_WARNINGS = 25;

// ---------------------------------------------------------------------------
// Minimal SheetJS workbook access — cells are read straight off the sheet
// object ('A12' → cell), so this module stays dependency-free and synchronous.
// ---------------------------------------------------------------------------

/** 'A' → 1, 'AB' → 28. */
function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** Sparse SheetJS sheet → dense string rows (index 0 = sheet row 1). */
function sheetToRows(sheet: Record<string, unknown>): string[][] {
  const rows: string[][] = [];
  for (const key of Object.keys(sheet)) {
    const m = /^([A-Za-z]+)(\d+)$/.exec(key);
    if (!m) continue; // skips '!ref' and other metadata keys
    const rowNum = Number(m[2]);
    const col = colIndex(m[1]) - 1;
    const cell = sheet[key] as { v?: unknown; w?: string } | undefined;
    if (!cell) continue;
    const text = norm(cell.v ?? cell.w ?? '');
    while (rows.length < rowNum) rows.push([]);
    const row = rows[rowNum - 1];
    while (row.length <= col) row.push('');
    row[col] = text;
  }
  return rows;
}

function transactionsSheet(wb: XlsxWorkbook): Record<string, unknown> | null {
  const sheets = (wb.Sheets ?? {}) as Record<string, unknown>;
  for (const name of wb.SheetNames ?? Object.keys(sheets)) {
    if (/^transactions$/i.test(norm(name))) {
      const sheet = sheets[name];
      if (sheet) return sheet as Record<string, unknown>;
    }
  }
  return null;
}

interface HeaderRow {
  /** 0-based index of the header row within the sheet rows. */
  rowIdx: number;
  /** Normalized header token → 0-based column index. */
  colMap: Record<string, number>;
}

/** Scan the top rows for the six Groww header cells (expected around row 12). */
function findHeaderRow(rows: readonly string[][], maxScan = 30): HeaderRow | null {
  const limit = Math.min(rows.length, maxScan);
  for (let r = 0; r < limit; r++) {
    const colMap: Record<string, number> = {};
    const cells = rows[r];
    for (let c = 0; c < cells.length; c++) {
      const token = norm(cells[c]).toLowerCase();
      if ((HEADER_TOKENS as readonly string[]).includes(token) && !(token in colMap)) {
        colMap[token] = c;
      }
    }
    if (HEADER_TOKENS.every((t) => t in colMap)) return { rowIdx: r, colMap };
  }
  return null;
}

/** True when the workbook has a "Transactions" sheet with the Groww header. */
export function isGrowwMfWorkbook(wb: XlsxWorkbook): boolean {
  const sheet = transactionsSheet(wb);
  if (!sheet) return false;
  return findHeaderRow(sheetToRows(sheet)) !== null;
}

/** Row-4 "Name" hint: "Name: X" in one cell, or a "Name" label + value cell. */
function ownerHintOf(cells: readonly string[]): string | null {
  for (let i = 0; i < cells.length; i++) {
    const inline = /^name\s*[:\-]\s*(.+)$/i.exec(cells[i]);
    if (inline) {
      const value = inline[1].trim();
      if (value) return value;
    }
    if (/^name$/i.test(cells[i])) {
      const next = norm(cells[i + 1] ?? '');
      if (next) return next;
    }
  }
  return null;
}

interface MappedType {
  type: VrTxnType;
  /** SWITCH direction; null for non-switch types. Drives the amount sign. */
  direction: 'in' | 'out' | null;
}

function mapTxnType(raw: string): MappedType | null {
  if (/^(PURCHASE|SIP)$/.test(raw)) return { type: 'buy', direction: null };
  if (/^(REDEEM|REDEMPTION|SELL)$/.test(raw)) return { type: 'sell', direction: null };
  if (/^SWITCH[\s-]*IN$/.test(raw)) return { type: 'switch', direction: 'in' };
  if (/^SWITCH[\s-]*OUT$/.test(raw)) return { type: 'switch', direction: 'out' };
  if (/^DIVIDEND/.test(raw)) return { type: 'dividend', direction: null };
  if (/^TAX$/.test(raw)) return { type: 'expense', direction: null };
  return null;
}

/** DB sign convention: outflow (buy/switch-in/expense) negative. */
function signOf(mapped: MappedType): number {
  if (mapped.type === 'buy' || mapped.type === 'expense') return -1;
  if (mapped.type === 'sell' || mapped.type === 'dividend') return 1;
  return mapped.direction === 'in' ? -1 : 1; // switch
}

function unitsOf(raw: string): number | null {
  const s = raw.replace(/[,\s\u00a0]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Parse a Groww MF workbook into DB-ready rows for `ownerSlug` (the
 * user-confirmed portfolio owner, NOT the row-4 hint). Throws when the sheet
 * or header is missing — callers gate with isGrowwMfWorkbook first.
 */
export function parseGrowwMfWorkbook(
  wb: XlsxWorkbook,
  ownerSlug: string,
  fileName = '',
): GrowwMfStatement {
  const warnings: string[] = [];
  const warn = (msg: string) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(msg);
    else if (warnings.length === MAX_WARNINGS) warnings.push('… further warnings truncated.');
  };

  const sheet = transactionsSheet(wb);
  if (!sheet) throw new Error('No "Transactions" sheet found in this workbook.');
  const rows = sheetToRows(sheet);
  const header = findHeaderRow(rows);
  if (!header) {
    throw new Error(
      'Groww header row not found (expected: Scheme Name | Transaction Type | Units | NAV | Amount | Date).',
    );
  }

  const ownerHint = ownerHintOf(rows[3] ?? []); // sheet row 4
  const col = header.colMap;
  const seenBase = new Map<string, number>();
  const out: GrowwMfRow[] = [];

  for (let r = header.rowIdx + 1; r < rows.length; r++) {
    const cells = rows[r];
    if (cells.every((c) => !c)) continue; // blank separator rows (13-14)

    const line = r + 1; // 1-based sheet line, for warnings
    const schemeName = norm(cells[col['scheme name']] ?? '');
    if (!schemeName) {
      warn(`Row ${line}: missing scheme name — skipped.`);
      continue;
    }

    const typeRaw = norm(cells[col['transaction type']] ?? '').toUpperCase();
    const mapped = mapTxnType(typeRaw);
    if (!mapped) {
      warn(`Row ${line}: unmapped transaction type "${typeRaw}" — skipped.`);
      continue;
    }

    let txnDate: string;
    try {
      txnDate = parseDateToISO(cells[col['date']] ?? '');
    } catch {
      warn(`Row ${line}: unrecognised date "${norm(cells[col['date']] ?? '')}" — skipped.`);
      continue;
    }

    const units = unitsOf(norm(cells[col['units']] ?? ''));
    if (units === null && mapped.type !== 'dividend' && mapped.type !== 'expense') {
      warn(`Row ${line}: missing/invalid units for ${typeRaw} — skipped.`);
      continue;
    }

    let priceMinor: number | null = null;
    const navRaw = norm(cells[col['nav']] ?? '');
    if (navRaw) {
      try {
        priceMinor = parseMoneyToMinor(navRaw);
      } catch {
        warn(`Row ${line}: invalid NAV "${navRaw}" — left blank.`);
      }
    }

    const amountRaw = norm(cells[col['amount']] ?? '');
    let amountMinor = 0;
    if (amountRaw) {
      try {
        amountMinor = Math.abs(parseMoneyToMinor(amountRaw));
      } catch {
        warn(`Row ${line}: invalid amount "${amountRaw}" — skipped.`);
        continue;
      }
    } else if (mapped.type !== 'dividend' && mapped.type !== 'expense') {
      warn(`Row ${line}: missing amount for ${typeRaw} — skipped.`);
      continue;
    }
    amountMinor *= signOf(mapped);

    const instrument_key = `mf:${norm(schemeName).toUpperCase()}`;
    // Same idempotency shape as vrExcelParser: base key + per-occurrence index.
    const baseKey = [ownerSlug, txnDate, instrument_key, mapped.type, amountMinor, units ?? 'null'].join('|');
    const idx = seenBase.get(baseKey) ?? 0;
    seenBase.set(baseKey, idx + 1);

    out.push({
      portfolio_owner: ownerSlug,
      txn_date: txnDate,
      txn_type: mapped.type,
      asset_class: 'mf',
      name: norm(schemeName),
      instrument_key,
      units,
      price_minor: priceMinor,
      amount_minor: amountMinor,
      dedup_hash: `${fnv1a(baseKey)}#${idx}`,
    });
  }

  if (out.length === 0) throw new Error('No transaction rows found in this file.');
  return { fileName, ownerHint, portfolioOwner: ownerSlug, rows: out, warnings };
}

// ---------------------------------------------------------------------------
// Scheme matching — map a Groww scheme name onto an existing MF holding.
// ---------------------------------------------------------------------------

/** Decorative tokens stripped before comparison (Groww vs VR naming drift). */
const SCHEME_STOP_TOKENS = new Set(['fund', 'plan', 'direct', 'dir', 'growth', 'g', 'option', 'options', 'the', 'of']);

function tokenizeScheme(name: string): Set<string> {
  const tokens = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0 && !SCHEME_STOP_TOKENS.has(t));
  return new Set(tokens);
}

/**
 * Suggest the best existing MF instrument_key for a Groww scheme name.
 * "Parag Parikh Flexi Cap Fund Direct Growth" matches a holding named
 * "Parag Parikh Flexi Cap Dir-G" (both reduce to {parag, parikh, flexi, cap}).
 * Returns null when nothing is confident (no/weak overlap, or an ambiguous
 * tie between holdings) — the caller then falls back to the new `mf:<NAME>` key.
 */
export function matchGrowwScheme(
  schemeName: string,
  existingHoldings: ReadonlyArray<GrowwHoldingLike>,
): string | null {
  const want = tokenizeScheme(schemeName);
  if (want.size < 2) return null;

  let best: string | null = null;
  let bestScore = 0;
  let ties = 0;
  for (const h of existingHoldings) {
    if (h.asset_class !== 'mf') continue;
    const have = tokenizeScheme(h.name);
    if (have.size < 2) continue;
    let inter = 0;
    for (const t of want) if (have.has(t)) inter += 1;
    const union = want.size + have.size - inter;
    const score = inter / union; // Jaccard
    if (score < 0.8) continue;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = h.instrument_key;
      ties = 1;
    } else if (Math.abs(score - bestScore) <= 1e-9) {
      ties += 1;
    }
  }
  return ties === 1 && best !== null ? best : null;
}

// ---------------------------------------------------------------------------
// Two-layer dedupe against saved investment_transactions.
// ---------------------------------------------------------------------------

/** ₹10 — VR rows may carry slightly rounded amounts vs the broker file. */
const CROSS_SOURCE_AMOUNT_TOLERANCE_MINOR = 1000;
/** Units differ when one source rounds (181.49 vs 181.493). */
const CROSS_SOURCE_UNITS_TOLERANCE = 0.05;
/** Same trade booked a day apart on either source. */
const CROSS_SOURCE_DAY_WINDOW_MS = 86_400_000;

/**
 * Classify parsed Groww rows against rows already saved for the owner:
 *  - exact_dup:        dedup_hash already saved (repeat Groww upload).
 *  - cross_source_dup: same instrument_key + txn_type within ±1 day AND
 *    (|amount diff| ≤ ₹10 OR |units diff| ≤ 0.05) against a NON-Groww row
 *    (e.g. the same purchase already imported from VR history).
 *  - new:              safe to insert.
 */
export function classifyGrowwRows(
  parsedRows: readonly GrowwMfRow[],
  existingTxns: readonly GrowwExistingTxnLike[],
): GrowwClassifiedRow[] {
  const savedHashes = new Set(existingTxns.map((t) => t.dedup_hash));

  // Cross-source candidates: only non-Groww rows (a previous Groww upload is
  // handled by the exact hash layer).
  const byKey = new Map<string, GrowwExistingTxnLike[]>();
  for (const t of existingTxns) {
    if (t.source.startsWith('groww')) continue;
    const arr = byKey.get(t.instrument_key);
    if (arr) arr.push(t);
    else byKey.set(t.instrument_key, [t]);
  }

  return parsedRows.map((row): GrowwClassifiedRow => {
    if (savedHashes.has(row.dedup_hash)) {
      return { row, verdict: 'exact_dup' satisfies GrowwDedupeVerdict };
    }
    const rowDay = Date.parse(row.txn_date);
    for (const t of byKey.get(row.instrument_key) ?? []) {
      if (t.txn_type !== row.txn_type) continue;
      if (Math.abs(Date.parse(t.txn_date) - rowDay) > CROSS_SOURCE_DAY_WINDOW_MS) continue;
      const amountClose = Math.abs(t.amount_minor - row.amount_minor) <= CROSS_SOURCE_AMOUNT_TOLERANCE_MINOR;
      const unitsClose =
        t.units !== null && row.units !== null && Math.abs(t.units - row.units) <= CROSS_SOURCE_UNITS_TOLERANCE;
      if (amountClose || unitsClose) {
        return { row, verdict: 'cross_source_dup', matchedSource: t.source };
      }
    }
    return { row, verdict: 'new' };
  });
}
