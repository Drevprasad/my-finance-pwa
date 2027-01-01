/**
 * Zerodha Console .xlsx "Tradebook" parser — pure, no Supabase/React.
 *
 * Verified real-file layout (tradebook-<CLIENT_ID>-MF.xlsx):
 *   - Sheet "Mutual Funds"; column A is BLANK; metadata sits in column B
 *     ("Client ID" row ~7, "Tradebook for Mutual Funds from … to …" row ~11).
 *   - Table header sits around row 15 and starts in ANY column (usually B):
 *       Symbol | ISIN | Trade Date | Exchange | Segment | Series | Trade Type |
 *       Auction | Quantity | Price | Trade ID | Order ID | Order Execution Time
 *   - Data rows: Segment "MF", Series blank, Trade Type "buy"|"sell",
 *     fractional Quantity (e.g. 67.813), 4-decimal Price (e.g. 92.1604),
 *     ISIN (e.g. INF879O01027), full fund name in Symbol.
 *   - "Equity" sheets carry the same header with Segment "EQ".
 *
 * Deliberate differences from the Equity CSV parser (zerodhaTradebookParser.ts
 * — untouched, still owns the .csv path):
 *   1. Header scan reaches row 35 and starts in ANY column (blank column A),
 *      keyed BY HEADER NAME like the CSV parser (position-free).
 *   2. MF rows keep fractional units; per-fill amount is
 *      Math.round(quantity × price × 100) — round AFTER multiplying, because
 *      fractional quantities break round-then-multiply (67.813 × 92.1604).
 *   3. instrument_key = ISIN (MF holdings are ISIN-keyed house-wide — the
 *      Groww flow's pattern); external_ref = `zerodha:mf:<order_id>`;
 *      dedup_hash base key `zerodha-mf-tradebook|…` so the existing Layer-1
 *      (external_ref / trade_id / fingerprint) dedupe never double-imports
 *      overlapping re-uploads.
 *   4. "Equity" sheets are re-emitted as CSV text (header row first) and
 *      parsed by the EXISTING parseZerodhaTradebookCsvText — EQ semantics
 *      (segment filter, SYMBOL.NS fallback, zerodha:eq: refs) stay identical.
 *
 * Sign convention (same as the CSV parser): outflow (buy) negative, inflow
 * (sell) positive. unit_price_minor is always positive.
 *
 * This file does NOT write to Supabase. It only parses and consolidates; the
 * uploader decides what to insert.
 */
import { parseDateToISO, toISODate } from '@/lib/dates';
import { fnv1a } from './vrExcelParser';
import { parseZerodhaTradebookCsvText } from './zerodhaTradebookParser';
import type { ZerodhaConsolidatedOrder, ZerodhaTradebookParseResult } from './types';

/** Which tradebook a parsed sheet carries — picks the save path upstream. */
export type ZerodhaXlsxKind = 'mf' | 'eq';

/** One parsed sheet of a Zerodha .xlsx tradebook workbook. */
export interface ZerodhaXlsxSheetEntry {
  kind: ZerodhaXlsxKind;
  sheetName: string;
  parsed: ZerodhaTradebookParseResult;
}

/**
 * Minimal SheetJS workbook access — the parser stays dependency-free on the
 * xlsx package itself (same structural-read pattern as growwMfParser.ts).
 * The SheetJS Workbook type from XLSX.read() is structurally compatible.
 */
export interface ZerodhaXlsxWorkbookLike {
  SheetNames?: string[];
  Sheets?: Record<string, unknown>;
}

/** Scan ceiling: the verified MF header sits around row 15; 35 is the spec. */
const HEADER_MAX_SCAN = 35;

/**
 * The minimum header set that identifies a Zerodha tradebook sheet. The full
 * EQ column set is only needed when routing a sheet to the CSV parser (which
 * enforces its own REQUIRED_HEADERS); detection itself stays permissive so a
 * blank/mislabeled column cannot hide the sheet.
 */
const CORE_HEADERS = [
  'symbol',
  'isin',
  'trade_date',
  'trade_type',
  'quantity',
  'price',
] as const;

/** Full EQ column set the CSV parser requires (mirrors REQUIRED_HEADERS there). */
const EQ_REQUIRED_HEADERS = [
  'symbol',
  'isin',
  'trade_date',
  'exchange',
  'segment',
  'trade_type',
  'quantity',
  'price',
  'trade_id',
  'order_id',
] as const;

/** Warnings cap so a pathological file cannot flood the preview. */
const MAX_WARNINGS = 25;

const norm = (v: string): string => String(v ?? '').replace(/\s+/g, ' ').trim();

/** Excel column letters ("A", "AB") → 1-based index; null when unparsable. */
function colIndex(letters: string): number | null {
  let n = 0;
  for (const ch of letters.toUpperCase()) {
    const code = ch.charCodeAt(0) - 64;
    if (code < 1 || code > 26) return null;
    n = n * 26 + code;
  }
  return n;
}

/**
 * Cell value → text. Date cells (read with cellDates: true) become local
 * ISO dates; numbers print without exponent form so long Trade/Order IDs
 * survive; everything else is whitespace-normalised.
 */
function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return toISODate(value);
  if (typeof value === 'number') return String(value);
  return norm(String(value));
}

/** Sparse SheetJS sheet object → dense string rows (growwMfParser pattern). */
function sheetToRows(sheet: Record<string, unknown>): string[][] {
  const rows: string[][] = [];
  for (const key of Object.keys(sheet)) {
    const m = /^([A-Za-z]+)(\d+)$/.exec(key);
    if (!m) continue;
    const rowNum = Number(m[2]);
    const col = colIndex(m[1]);
    if (col === null) continue;
    const cell = sheet[key];
    if (!cell || typeof cell !== 'object') continue;
    const raw = (cell as { v?: unknown; w?: string }).v ?? (cell as { w?: string }).w ?? '';
    const text = cellText(raw);
    while (rows.length < rowNum) rows.push([]);
    const row = rows[rowNum - 1];
    while (row.length < col - 1) row.push('');
    row[col - 1] = text;
  }
  return rows;
}

interface SheetHeaderScan {
  /** 0-based index of the header row. */
  rowIdx: number;
  /** Lowercased header token → 0-based column index (first occurrence wins). */
  colMap: Record<string, number>;
}

/**
 * Find the tradebook header on ANY row ≤ 35 and in ANY column (column A is
 * blank in real files). A row qualifies when every CORE_HEADERS token appears
 * among its non-empty cells — mapping is by header NAME, position-free.
 */
function findTradebookHeader(
  rows: readonly string[][],
  maxScan = HEADER_MAX_SCAN,
): SheetHeaderScan | null {
  const limit = Math.min(rows.length, maxScan);
  for (let r = 0; r < limit; r++) {
    const cells = rows[r] ?? [];
    const colMap: Record<string, number> = {};
    for (let c = 0; c < cells.length; c++) {
      // "Trade Date" -> "trade_date": the EQ CSV parser's REQUIRED_HEADERS are
      // snake_case (real CSV exports print them so), while the xlsx prints
      // title-case headers with spaces.
      const token = norm(cells[c]).toLowerCase().replace(/\s+/g, '_');
      if (token && !(token in colMap)) colMap[token] = c;
    }
    if (CORE_HEADERS.every((h) => h in colMap)) return { rowIdx: r, colMap };
  }
  return null;
}

/**
 * Sheet kind: the sheet name decides first ("Mutual Funds" → mf,
 * "Equity" → eq); otherwise the first non-empty Segment token in the data
 * rows decides; unknown → eq (the CSV path filters Segment === 'EQ' anyway).
 */
function detectSheetKind(
  sheetName: string,
  rows: readonly string[][],
  header: SheetHeaderScan,
): ZerodhaXlsxKind {
  if (/mutual.?fund/i.test(sheetName)) return 'mf';
  if (/equit/i.test(sheetName)) return 'eq';
  const segCol = header.colMap['segment'];
  if (segCol !== undefined) {
    for (let r = header.rowIdx + 1; r < rows.length; r++) {
      const seg = norm(rows[r]?.[segCol] ?? '').toUpperCase();
      if (seg === 'MF') return 'mf';
      if (seg === 'EQ') return 'eq';
      if (seg) break; // some other segment — leave the sheet to the EQ path
    }
  }
  return 'eq';
}

/** One MF trade (fill) row, pre-consolidation. Fractional units, full price. */
interface MfFill {
  trade_id: string;
  order_id: string;
  trade_date: string;
  trade_type: 'buy' | 'sell';
  exchange: string;
  /** Full fund name (the Symbol column of an MF tradebook). */
  symbol: string;
  isin: string;
  quantity: number;
  /** Full-precision NAV (4 decimals) — amount_minor derives from this. */
  price: number;
}

/** Canonical broker reference for an MF order (mirrors zerodhaExternalRef). */
export function zerodhaMfExternalRef(orderId: string): string {
  return `zerodha:mf:${orderId}`;
}

/** Parse the MF data rows of one sheet into consolidated Zerodha orders. */
function parseZerodhaMfSheet(
  rows: readonly string[][],
  header: SheetHeaderScan,
): ZerodhaTradebookParseResult {
  const warnings: string[] = [];
  const warn = (msg: string) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(msg);
    else if (warnings.length === MAX_WARNINGS) warnings.push('…further warnings suppressed.');
  };
  const col = header.colMap;
  const at = (cells: readonly string[], name: string): string =>
    norm(cells[col[name] ?? -1] ?? '');

  const fills: MfFill[] = [];
  let rawRows = 0;
  let ignoredRows = 0;
  const seenTradeIds = new Set<string>();
  let inFileDuplicateTrades = 0;

  for (let r = header.rowIdx + 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    if (!cells.some((c) => c !== '')) continue; // blank line
    rawRows += 1;
    const line = r + 1;

    // Segment filter: a blank segment cell is accepted (the sheet name
    // already decided the kind), but a foreign segment (EQ on an MF sheet)
    // is ignored with a counter — never silently mixed into MF orders.
    const segCol = col['segment'];
    if (segCol !== undefined) {
      const seg = norm(cells[segCol] ?? '').toUpperCase();
      if (seg && seg !== 'MF') {
        ignoredRows += 1;
        continue;
      }
    }

    const tradeTypeRaw = at(cells, 'trade_type').toUpperCase();
    const tradeType: 'buy' | 'sell' | null =
      tradeTypeRaw === 'BUY' ? 'buy' : tradeTypeRaw === 'SELL' ? 'sell' : null;
    if (tradeType === null) {
      ignoredRows += 1;
      warn(`Row ${line}: unrecognised trade_type "${tradeTypeRaw}" — ignored.`);
      continue;
    }

    const orderId = at(cells, 'order_id');
    const tradeId = at(cells, 'trade_id');
    if (!orderId || !tradeId) {
      ignoredRows += 1;
      warn(`Row ${line}: missing trade_id/order_id — ignored.`);
      continue;
    }

    // Layer 1 — in-file trade_id dedupe (stitched / double-pasted exports).
    if (seenTradeIds.has(tradeId)) {
      inFileDuplicateTrades += 1;
      continue;
    }
    seenTradeIds.add(tradeId);

    const dateText = at(cells, 'trade_date');
    let tradeDate: string;
    try {
      tradeDate = parseDateToISO(dateText);
    } catch {
      ignoredRows += 1;
      warn(`Row ${line}: unrecognised trade_date "${dateText}" — ignored.`);
      continue;
    }

    const quantity = Number(at(cells, 'quantity'));
    if (!Number.isFinite(quantity) || quantity <= 0) {
      ignoredRows += 1;
      warn(`Row ${line}: invalid quantity "${at(cells, 'quantity')}" — ignored.`);
      continue;
    }

    const priceText = at(cells, 'price').replace(/,/g, '');
    const price = Number(priceText);
    if (!priceText || !Number.isFinite(price)) {
      ignoredRows += 1;
      warn(`Row ${line}: invalid price "${priceText}" — ignored.`);
      continue;
    }

    // MF rows are keyed by ISIN ONLY — the Symbol column is the fund name,
    // not a ticker, so there is no SYMBOL.NS/BO fallback here.
    const isin = at(cells, 'isin').toUpperCase();
    if (!isin || isin === 'NA') {
      ignoredRows += 1;
      warn(`Row ${line}: missing ISIN — ignored (MF rows need an ISIN).`);
      continue;
    }

    fills.push({
      trade_id: tradeId,
      order_id: orderId,
      trade_date: tradeDate,
      trade_type: tradeType,
      exchange: at(cells, 'exchange'),
      symbol: at(cells, 'symbol'),
      isin,
      quantity,
      price,
    });
  }

  if (ignoredRows > 0) warn(`Ignored ${ignoredRows} non-MF / unrecognised row(s).`);
  if (inFileDuplicateTrades > 0)
    warn(
      `Dropped ${inFileDuplicateTrades} duplicate trade_id row(s) (double-pasted file?).`,
    );

  // Consolidation by (order_id, isin, trade_date, trade_type) — same grouping
  // rule as the EQ parser, so a split MF order merges into one transaction.
  const groups = new Map<string, MfFill[]>();
  for (const fill of fills) {
    const key = [fill.order_id, fill.isin, fill.trade_date, fill.trade_type].join('|');
    const arr = groups.get(key);
    if (arr) arr.push(fill);
    else groups.set(key, [fill]);
  }

  const seenBase = new Map<string, number>();
  const orders: ZerodhaConsolidatedOrder[] = [];
  let partialFillOrders = 0;

  for (const group of groups.values()) {
    const first = group[0];
    const totalQty = group.reduce((sum, f) => sum + f.quantity, 0);
    // Fractional units break round-then-multiply: round AFTER multiplying,
    // per fill, then sum. unit_price_minor stays a derived display value.
    const totalMagnitudeMinor = group.reduce(
      (sum, f) => sum + Math.round(f.quantity * f.price * 100),
      0,
    );
    const unitPriceMinor = totalQty > 0 ? Math.round(totalMagnitudeMinor / totalQty) : 0;
    const sign = first.trade_type === 'buy' ? -1 : 1;
    const amountMinor = sign * totalMagnitudeMinor;

    const baseKey = [first.order_id, first.isin, first.trade_date, first.trade_type].join('|');
    const idx = seenBase.get(baseKey) ?? 0;
    seenBase.set(baseKey, idx + 1);
    if (group.length > 1) partialFillOrders += 1;

    orders.push({
      order_id: first.order_id,
      external_ref: zerodhaMfExternalRef(first.order_id),
      trade_date: first.trade_date,
      trade_type: first.trade_type,
      exchange: first.exchange,
      symbol: first.symbol,
      isin: first.isin,
      instrument_key: first.isin, // MF holdings are ISIN-keyed house-wide
      quantity: totalQty,
      unit_price_minor: unitPriceMinor,
      amount_minor: amountMinor,
      fills_count: group.length,
      trade_ids: group.map((f) => f.trade_id),
      dedup_hash: `${fnv1a(`zerodha-mf-tradebook|${baseKey}`)}#${idx}`,
    });
  }

  const stats = {
    rawRows,
    inFileDuplicateTrades,
    consolidatedOrders: orders.length,
    partialFillOrders,
  };
  return { orders, warnings, stats };
}

/** Quote a cell for CSV emission (RFC 4180 — fund names may contain commas). */
function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Re-emit sheet rows starting at the header row as CSV text, so an "Equity"
 * sheet can be parsed by the EXISTING parseZerodhaTradebookCsvText unchanged.
 */
function zerodhaXlsxRowsToCsvText(
  rows: readonly string[][],
  headerRowIdx: number,
): string {
  const out: string[] = [];
  for (let r = headerRowIdx; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    if (!cells.some((c) => c !== '')) continue; // skip blank lines
    // The header row is re-emitted in the snake_case form the existing CSV
    // parser requires ("Trade Date" -> "trade_date"); data rows pass through.
    const emitted =
      r === headerRowIdx
        ? cells.map((c) => norm(c).toLowerCase().replace(/\s+/g, '_'))
        : cells;
    out.push(emitted.map(csvCell).join(','));
  }
  return out.join('\n');
}

/**
 * Parse every tradebook sheet of a Zerodha Console .xlsx export.
 * Returns one entry per recognised sheet ("Mutual Funds" → mf,
 * "Equity" → eq); workbooks without any qualifying sheet return [].
 */
export function parseZerodhaXlsxWorkbook(
  wb: ZerodhaXlsxWorkbookLike,
): ZerodhaXlsxSheetEntry[] {
  const entries: ZerodhaXlsxSheetEntry[] = [];
  const sheets = wb.Sheets ?? {};
  const sheetNames = wb.SheetNames ?? Object.keys(sheets);
  for (const name of sheetNames) {
    const sheet = sheets[name];
    if (!sheet || typeof sheet !== 'object') continue;
    const rows = sheetToRows(sheet as Record<string, unknown>);
    const header = findTradebookHeader(rows);
    if (!header) continue;
    const kind = detectSheetKind(name, rows, header);
    if (kind === 'mf') {
      entries.push({ kind, sheetName: name, parsed: parseZerodhaMfSheet(rows, header) });
    } else {
      // EQ path: only route to the CSV parser when the sheet carries the full
      // EQ column set it enforces; otherwise the sheet is not a tradebook.
      const tokens = Object.keys(header.colMap);
      const hasAllEqHeaders = EQ_REQUIRED_HEADERS.every((h) => tokens.includes(h));
      if (!hasAllEqHeaders) continue;
      try {
        const text = zerodhaXlsxRowsToCsvText(rows, header.rowIdx);
        entries.push({ kind, sheetName: name, parsed: parseZerodhaTradebookCsvText(text) });
      } catch {
        // Malformed EQ sheet — skip it rather than failing the whole file;
        // the caller falls through to the next parser (Value Research).
      }
    }
  }
  return entries;
}