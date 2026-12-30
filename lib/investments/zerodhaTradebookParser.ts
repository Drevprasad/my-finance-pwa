/**
 * Zerodha Console "Equity Tradebook" CSV parser — pure, no Supabase/React.
 *
 * Real-file layout (Zerodha Console → Reports → Tradebook → Equity, CSV):
 *   - Header row carries (at least)  symbol | isin | trade_date | exchange |
 *     segment | trade_type | quantity | price | trade_id | order_id
 *     (extra columns are ignored — mapping is BY HEADER NAME, position-free).
 *   - One row per FILL: an order split across prints appears as several rows
 *     sharing the same order_id (e.g. SBICARD qty 1 + 2 → one order qty 3).
 *   - quantity may print as "3.000000"; price may carry float32 noise
 *     ("284.450012") — both are normalised here.
 *
 * Pipeline (mirrors growwMfParser.ts / npsCsvParser.ts conventions):
 *   1. isZerodhaTradebookCsv(headers) gates the format on the required set.
 *   2. Rows are cleaned (BOM/CRLF/quoted cells via splitCsvLine, non-EQ and
 *      non buy/sell rows ignored with a warning counter, prices rounded to
 *      paise, quantities normalised and rejected when <= 0).
 *   3. Layer 1 — in-file trade_id dedupe (stitched / double-pasted CSVs must
 *      never inflate quantities): inFileDuplicateTrades counts the drops.
 *   4. Partial-fill consolidation by (order_id, isin, trade_date, trade_type):
 *      quantity summed, unit price = weighted average in paise, fills_count
 *      recorded. order_id is the canonical external reference:
 *      external_ref = `zerodha:eq:<order_id>`.
 *   5. classifyZerodhaOrdersAgainstLedger resolves each order's instrument_key
 *      via holdingsByIsin FIRST (stock holdings are keyed by ISIN — see
 *      lib/investments/nseSymbols.ts), falling back to SYMBOL.NS / SYMBOL.BO,
 *      then classifies 'duplicate_exact' / 'duplicate_cross_source' / 'new'.
 *
 * Sign convention (migration 20261220 comment, vrExcelParser.ts): outflow
 * (buy) negative, inflow (sell) positive. unit_price_minor is always positive.
 *
 * This file does NOT write to Supabase. It only parses, consolidates and
 * classifies; the uploader decides what to insert.
 */
import { parseDateToISO } from '@/lib/dates';
import { fnv1a } from './vrExcelParser';
import { splitCsvLine } from './npsCsvParser';
import type {
  ZerodhaClassifiedOrder,
  ZerodhaConsolidatedOrder,
  ZerodhaExistingTxnLike,
  ZerodhaHoldingLike,
  ZerodhaOrderStatus,
  ZerodhaTradebookFill,
  ZerodhaTradebookParseResult,
  ZerodhaTradebookStats,
} from './types';

/** Header cells that identify a Zerodha Equity Tradebook CSV. */
const REQUIRED_HEADERS = [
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

/** Quantities differ when one source rounds (3 vs 3.000000). */
const CROSS_SOURCE_QTY_TOLERANCE = 1e-4;

const norm = (v: string): string => String(v ?? '').replace(/\s+/g, ' ').trim();

/** Strip a UTF-8 BOM if present. */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** True when `headers` carries every required Zerodha tradebook column. */
export function isZerodhaTradebookCsv(headers: string[]): boolean {
  const present = new Set(headers.map((h) => norm(h).toLowerCase()));
  return (REQUIRED_HEADERS as readonly string[]).every((h) => present.has(h));
}

/** "3.000000" -> "3"; "1.500000" -> "1.5"; "100" untouched. */
function normaliseQuantityText(raw: string): string {
  const s = raw.trim();
  if (!s.includes('.')) return s;
  const trimmed = s.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '' || trimmed === '-' ? '0' : trimmed;
}

interface HeaderMap {
  colMap: Record<string, number>;
}

/** Find the first row (within maxScan) that carries every required header. */
function findHeaderRow(rows: readonly string[][], maxScan = 10): HeaderMap | null {
  const limit = Math.min(rows.length, maxScan);
  for (let r = 0; r < limit; r++) {
    const colMap: Record<string, number> = {};
    const cells = rows[r];
    for (let c = 0; c < cells.length; c++) {
      const token = norm(cells[c]).toLowerCase();
      if (token && !(token in colMap)) colMap[token] = c;
    }
    if (isZerodhaTradebookCsv(Object.keys(colMap))) return { colMap };
  }
  return null;
}

/** Canonical external reference stored in investment_transactions.external_ref. */
export function zerodhaExternalRef(orderId: string): string {
  return `zerodha:eq:${orderId}`;
}

/** Fallback ticker key: SYMBOL.NS for NSE, SYMBOL.BO for BSE. */
function fallbackInstrumentKey(symbol: string, exchange: string): string {
  const suffix = exchange.toUpperCase() === 'BSE' ? 'BO' : 'NS';
  return `${symbol.toUpperCase()}.${suffix}`;
}

/**
 * Parse an already-read Zerodha Equity Tradebook CSV string. Exported
 * separately (like parseNpsCraCsvText) so callers and tests can feed text
 * without a File. Throws when the header is missing — callers gate with
 * isZerodhaTradebookCsv first.
 */
export function parseZerodhaTradebookCsvText(text: string): ZerodhaTradebookParseResult {
  const warnings: string[] = [];
  const warn = (msg: string) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(msg);
    else if (warnings.length === MAX_WARNINGS) warnings.push('… further warnings truncated.');
  };

  const rows = stripBom(text)
    .split(/\r?\n/)
    .map(splitCsvLine)
    .filter((cells) => cells.some((c) => c !== '')); // blank / trailing lines

  const header = findHeaderRow(rows);
  if (!header) {
    throw new Error(
      'Zerodha tradebook header not found (expected: symbol, isin, trade_date, exchange, segment, trade_type, quantity, price, trade_id, order_id).',
    );
  }
  const col = header.colMap;
  const at = (cells: string[], name: string): string => norm(cells[col[name]] ?? '');

  // ---- Layer 0: clean per-row ------------------------------------------------
  const fills: ZerodhaTradebookFill[] = [];
  let rawRows = 0;
  let ignoredRows = 0; // non-EQ segments and unrecognised trade types
  const seenTradeIds = new Set<string>();
  let inFileDuplicateTrades = 0;

  for (let r = 0; r < rows.length; r++) {
    const cells = rows[r];
    // Skip the header row(s) themselves.
    if (norm(cells[col['symbol']]).toLowerCase() === 'symbol') continue;

    rawRows += 1;
    const line = r + 1; // 1-based file line, for warnings

    const segment = at(cells, 'segment').toUpperCase();
    if (segment !== 'EQ') {
      ignoredRows += 1;
      continue;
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

    // Layer 1 — in-file trade_id dedupe (stitched / double-pasted CSVs).
    if (seenTradeIds.has(tradeId)) {
      inFileDuplicateTrades += 1;
      continue;
    }
    seenTradeIds.add(tradeId);

    const tradeDateRaw = at(cells, 'trade_date');
    let tradeDate: string;
    try {
      tradeDate = parseDateToISO(tradeDateRaw);
    } catch {
      ignoredRows += 1;
      warn(`Row ${line}: unrecognised trade_date "${tradeDateRaw}" — ignored.`);
      continue;
    }

    const qtyText = normaliseQuantityText(at(cells, 'quantity'));
    const quantity = Number(qtyText);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      ignoredRows += 1;
      warn(`Row ${line}: invalid quantity "${qtyText}" — ignored.`);
      continue;
    }

    const priceText = at(cells, 'price').replace(/,/g, '');
    const price = Number(priceText);
    if (!priceText || !Number.isFinite(price)) {
      ignoredRows += 1;
      warn(`Row ${line}: invalid price "${priceText}" — ignored.`);
      continue;
    }
    // float32 noise ("284.450012") rounds to the nearest paise (28445).
    const priceMinor = Math.round(price * 100);

    const symbol = at(cells, 'symbol');
    const isinRaw = at(cells, 'isin');
    const isin = isinRaw && isinRaw.toUpperCase() !== 'NA' ? isinRaw.toUpperCase() : null;
    const exchange = at(cells, 'exchange');

    fills.push({
      trade_id: tradeId,
      order_id: orderId,
      trade_date: tradeDate,
      trade_type: tradeType,
      exchange,
      symbol,
      isin,
      quantity,
      price_minor: priceMinor,
      instrument_key: fallbackInstrumentKey(symbol, exchange),
    });
  }

  if (ignoredRows > 0) {
    warn(`Ignored ${ignoredRows} non-EQ / unrecognised row(s).`);
  }
  if (inFileDuplicateTrades > 0) {
    warn(`Dropped ${inFileDuplicateTrades} duplicate trade_id row(s) (double-pasted file?).`);
  }

  // ---- Partial-fill consolidation by (order_id, isin, trade_date, type) ------
  const groups = new Map<string, ZerodhaTradebookFill[]>();
  for (const fill of fills) {
    const key = [fill.order_id, fill.isin ?? '', fill.trade_date, fill.trade_type].join('|');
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
    // price_minor is positive per unit; amount sign is applied at the order.
    const totalMagnitudeMinor = group.reduce((sum, f) => sum + f.price_minor * f.quantity, 0);
    const unitPriceMinor = Math.round(totalMagnitudeMinor / totalQty);
    const sign = first.trade_type === 'buy' ? -1 : 1;
    const amountMinor = sign * totalMagnitudeMinor;

    const baseKey = [first.order_id, first.isin ?? '', first.trade_date, first.trade_type].join('|');
    const idx = seenBase.get(baseKey) ?? 0;
    seenBase.set(baseKey, idx + 1);

    if (group.length > 1) partialFillOrders += 1;

    orders.push({
      order_id: first.order_id,
      external_ref: zerodhaExternalRef(first.order_id),
      trade_date: first.trade_date,
      trade_type: first.trade_type,
      exchange: first.exchange,
      symbol: first.symbol,
      isin: first.isin,
      instrument_key: first.instrument_key,
      quantity: totalQty,
      unit_price_minor: unitPriceMinor,
      amount_minor: amountMinor,
      fills_count: group.length,
      trade_ids: group.map((f) => f.trade_id),
      dedup_hash: `${fnv1a(`zerodha-tradebook|${baseKey}`)}#${idx}`,
    });
  }

  const stats: ZerodhaTradebookStats = {
    rawRows,
    inFileDuplicateTrades,
    consolidatedOrders: orders.length,
    partialFillOrders,
  };

  return { orders, warnings, stats };
}

/** File-based entry point (matches the shape of parseNpsCraFile). */
export async function parseZerodhaTradebookFile(file: File): Promise<ZerodhaTradebookParseResult> {
  const text = await file.text();
  return parseZerodhaTradebookCsvText(text);
}

// ---------------------------------------------------------------------------
// Cross-source dedupe against saved investment_transactions.
// ---------------------------------------------------------------------------

/**
 * Resolve an order's instrument_key: holdingsByIsin FIRST (stock holdings are
 * keyed by ISIN), then the SYMBOL.NS / SYMBOL.BO fallback baked into the order.
 */
function resolveInstrumentKey(
  order: ZerodhaConsolidatedOrder,
  holdingsByIsin: ReadonlyMap<string, ZerodhaHoldingLike | string>,
): string {
  if (order.isin) {
    const hit = holdingsByIsin.get(order.isin);
    if (hit !== undefined) return typeof hit === 'string' ? hit : hit.instrument_key;
  }
  return order.instrument_key;
}

/** Identity match: same instrument_key (resolved) or same ISIN. */
function sameInstrument(t: ZerodhaExistingTxnLike, order: ZerodhaConsolidatedOrder, resolvedKey: string): boolean {
  if (t.instrument_key === resolvedKey) return true;
  if (t.instrument_key === order.instrument_key) return true;
  if (order.isin && t.isin != null && t.isin.toUpperCase() === order.isin) return true;
  return false;
}

/**
 * Classify consolidated Zerodha orders against rows already saved for the
 * owner:
 *   - duplicate_exact:          an existing row already carries the same
 *                               `zerodha:eq:<order_id>` external_ref (or the
 *                               same dedup_hash) — a repeat upload.
 *   - duplicate_cross_source:   an existing row for the same (owner,
 *                               instrument_key/ISIN, trade_date, buy/sell) has
 *                               the same quantity (within 1e-4), even if it was
 *                               imported earlier from Value Research or keyed
 *                               manually.
 *   - new:                      safe to import.
 * `selectedByDefault` is true only for 'new' — both duplicate statuses start
 * deselected in the uploader.
 */
export function classifyZerodhaOrdersAgainstLedger(
  orders: readonly ZerodhaConsolidatedOrder[],
  existingTxns: readonly ZerodhaExistingTxnLike[],
  holdingsByIsin: ReadonlyMap<string, ZerodhaHoldingLike | string>,
): ZerodhaClassifiedOrder[] {
  // Layer 1: exact references already saved.
  const savedRefs = new Set<string>();
  const savedHashes = new Set<string>();
  for (const t of existingTxns) {
    if (t.external_ref) savedRefs.add(t.external_ref);
    if (t.dedup_hash) savedHashes.add(t.dedup_hash);
  }

  // Layer 2: cross-source candidates indexed by date + type.
  const byDateType = new Map<string, ZerodhaExistingTxnLike[]>();
  for (const t of existingTxns) {
    const key = `${t.txn_date}|${t.txn_type}`;
    const arr = byDateType.get(key);
    if (arr) arr.push(t);
    else byDateType.set(key, [t]);
  }

  return orders.map((order): ZerodhaClassifiedOrder => {
    const resolvedInstrumentKey = resolveInstrumentKey(order, holdingsByIsin);

    if (savedRefs.has(order.external_ref) || savedHashes.has(order.dedup_hash)) {
      return {
        order,
        status: 'duplicate_exact' satisfies ZerodhaOrderStatus,
        resolvedInstrumentKey,
        selectedByDefault: false,
        reason: `Already imported as ${order.external_ref}.`,
      };
    }

    for (const t of byDateType.get(`${order.trade_date}|${order.trade_type}`) ?? []) {
      if (!sameInstrument(t, order, resolvedInstrumentKey)) continue;
      if (t.units === null || Math.abs(t.units - order.quantity) > CROSS_SOURCE_QTY_TOLERANCE) continue;
      return {
        order,
        status: 'duplicate_cross_source' satisfies ZerodhaOrderStatus,
        resolvedInstrumentKey,
        selectedByDefault: false,
        reason: `Matches existing ${t.source} ${t.txn_type} on ${t.txn_date}`,
        matchedSource: t.source,
      };
    }

    return {
      order,
      status: 'new' satisfies ZerodhaOrderStatus,
      resolvedInstrumentKey,
      selectedByDefault: true,
    };
  });
}