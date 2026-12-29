/**
 * Value Research (.xls) parser — auto-detects and parses EITHER a
 * "Holdings Statement" OR a "Transaction History" export.
 *
 * Holdings: reads MF / Stocks & ETFs / Sovereign Gold Bond sections and maps
 * columns BY HEADER NAME inside each section (the SGB section has shifted
 * columns such as "Maturity Date" / "Quantity"), never by hardcoded index.
 * The whole sheet is scanned end to end: after a "... Total" row the active
 * section is closed and scanning continues, so every section is parsed
 * (Mutual Funds + Stocks & ETFs + SGBs). Money cells keep paise precision
 * ("9029.32" -> 902932) via parseMoneyToMinor's string math.
 *
 * Transaction History: parses both worksheets (MF "Scheme Name" / Stocks & ETFs
 * "Stock/ETF Name") by header name; maps VR Transaction Type → DB txn_type;
 * negates VR amounts so outflow (buy) is negative and inflow (sell/dividend)
 * positive; builds a deterministic per-occurrence dedup_hash for idempotent
 * re-uploads into public.investment_transactions.
 *
 * SheetJS parses the OLE2/BIFF .xls natively — same proven read path as
 * lib/csv.ts:598-600 (`XLSX.read(arrayBuffer, { type: 'array' })`).
 *
 * Skips "... Total" summary rows and footnote rows; captures the portfolio
 * owner from the "Name:" header (normalized lowercase) and the "as on" date.
 * Money is integer paise via parseMoneyToMinor; dates are YYYY-MM-DD
 * (VR's DD-Mon-YY two-digit years resolve via lib/dates.ts).
 */
import { parseDateToISO } from '@/lib/dates';
import { parseMoneyToMinor } from '@/lib/money';
import type {
  VrAssetClass,
  VrHoldingsRow,
  VrHoldingsStatement,
  VrParsedUpload,
  VrTxnRow,
  VrTxnStatement,
  VrTxnType,
} from './types';

type XlsxModule = typeof import('xlsx');
type XlsxWorkbook = ReturnType<XlsxModule['read']>;

const norm = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();

/**
 * Section-title detection. Only the FIRST cell (col 0) is inspected, anchored
 * to the whole cell, so a data row whose instrument name merely contains
 * "ETF" (or "SIF") never re-keys the active section. The trailing "As of …"
 * part of the title cell is stripped before matching.
 *
 * Phase 7A adds the NPS section ("NPS", "National Pension Scheme", …), whose
 * header row is Scheme Name / Permanent Retirement A/c No. / Units held /
 * Invested Amount / Market Value / Portfolio Weight / Total Return* / XIRR /
 * NAV / Scheme ID.
 */
function sectionTitleOf(cells: string[]): VrAssetClass | null {
  const first = norm(cells[0] ?? '')
    .replace(/\s*\b(?:as of|as on)\b.*$/i, '')
    .trim()
    .toLowerCase();
  if (!first) return null;
  if (/^(sovereign gold bonds?|sgbs?)$/.test(first)) return 'sgb';
  if (/^(stocks?|stocks\s*[&and]\s*etfs?|etfs?)$/.test(first)) return 'stock';
  if (/^(mutual funds?|mutual funds\s*\/\s*sifs?|sifs?)$/.test(first)) return 'mf';
  if (/^(nps|nps\s+schemes?|national\s+pension\s+schemes?|pension\s+schemes?|nps\s+pension)$/.test(first)) {
    return 'nps';
  }
  return null;
}

/**
 * PRAN -> clean digits-only string ("'123456789012", "123456789012.0",
 * "123 456 789 012" all become "123456789012"). null when nothing numeric.
 */
export function pranOf(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/[^0-9]/g, '');
  return digits ? digits : null;
}

/** Section-level PRAN text, e.g. "Permanent Retirement A/c No. 123456789012". */
function pranLineOf(text: string): string | null {
  const labelled =
    /permanent\s+retirement\s+(?:a\/c|account|ac)?\s*(?:no\.?\s*)?[:\-]?\s*([0-9][0-9 ]{6,20})/i.exec(text);
  if (labelled) return pranOf(labelled[1]);
  const short = /\bpran\s*[:\-]?\s*([0-9]{6,20})/i.exec(text);
  return short ? pranOf(short[1]) : null;
}

/**
 * Folio matcher: the standalone word "folio" ONLY — "Portfolio Weight"
 * (or any header containing portfolio / weight / %) is never treated as a
 * folio. 'Not Applicable' / 'Not Available' / 'N.A.' normalise to null.
 */
function folioOf(cells: string[], idx: number): string | null {
  if (idx < 0) return null;
  const raw = norm(cells[idx] ?? '');
  if (!raw) return null;
  if (/^(not\s*(applicable|available)\b|n\.?\s*a\.?)$/i.test(raw)) return null;
  return raw;
}

interface ColMap {
  name: number;
  units: number;
  nav: number;
  invested: number;
  value: number;
  pnl: number;
  isin: number;
  symbol: number;
  folio: number;
  category: number;
  maturity: number;
  /** Phase 7A (NPS): PFRDA "Scheme ID" / "Scheme Code" (e.g. SM008001). */
  schemeId: number;
  /** Phase 7A (NPS): "Permanent Retirement A/c No." column. */
  pran: number;
}

const EMPTY_COL: ColMap = {
  name: -1, units: -1, nav: -1, invested: -1, value: -1, pnl: -1,
  isin: -1, symbol: -1, folio: -1, category: -1, maturity: -1,
  schemeId: -1, pran: -1,
};

/**
 * Detect a column-header row and map columns BY HEADER NAME. Every header
 * variant VR emits is matched on a whitespace/punctuation-insensitive key:
 *   name:     Scheme Name | Stock/ETF Name | SGB Name
 *   units:    Units held | Quantity
 *   price:    NAV | Market Price
 *   cost:     Invested Amount
 *   category: Scheme Category | Sub-Industry
 *   isin:     ISIN
 */
function matchHeader(cells: string[]): ColMap | null {
  const m: ColMap = { ...EMPTY_COL };
  cells.forEach((raw, i) => {
    const h = norm(raw).toLowerCase();
    const key = h.replace(/[^a-z0-9]+/g, '');
    if (!key) return;
    if (key.startsWith('isin')) m.isin = i;
    // Standalone "folio" only — Portfolio Weight (1.19%) never becomes a folio.
    else if (/\bfolio\b/i.test(h) && !/portfolio|weight|%/i.test(h)) m.folio = i;
    else if (key.startsWith('symbol') || key === 'ticker') m.symbol = i;
    // Phase 7A (NPS) identifiers, checked before the generic name match.
    else if (key === 'schemeid' || key === 'schemecode' || key === 'pfrdaschemeid') m.schemeId = i;
    else if (key === 'pran' || key.startsWith('permanentretirement')) m.pran = i;
    else if (key.startsWith('totalreturn')) m.pnl = i;
    else if (key === 'schemecategory' || key === 'subindustry' || key === 'category') m.category = i;
    else if (key.includes('maturity')) m.maturity = i;
    else if (
      key === 'schemename' || key === 'fundname' || key === 'stockname' ||
      key === 'stocketfname' || key === 'etfname' || key === 'sgbname' ||
      key === 'instrumentname' || key === 'instrument' || key === 'name'
    ) m.name = i;
    else if (key === 'unitsheld' || key === 'units' || key === 'quantity' || key === 'qty') m.units = i;
    else if (key === 'nav' || key === 'marketprice' || key === 'currentprice' || key === 'cmp' || key === 'price') m.nav = i;
    else if (key.startsWith('invested') || key === 'investmentamount' || key === 'investedamount' || key === 'cost') m.invested = i;
    else if (key === 'marketvalue' || key === 'currentvalue' || key === 'value') m.value = i;
    else if (key === 'pnl' || key === 'pl' || key === 'profitandloss' || key.includes('profit') || key.includes('gain')) m.pnl = i;
  });
  // A real header row needs a name column and at least units or invested.
  if (m.name < 0 || (m.units < 0 && m.invested < 0)) return null;
  return m;
}

function money(cells: string[], idx: number): number | null {
  if (idx < 0 || !cells[idx]) return null;
  try {
    return parseMoneyToMinor(cells[idx]);
  } catch {
    return null;
  }
}

function unitsOf(cells: string[], idx: number): number | null {
  if (idx < 0 || !cells[idx]) return null;
  const s = norm(cells[idx]).replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Auto-detecting entry point: inspects the workbook and parses it as EITHER a
 * Value Research Holdings Statement OR a Transaction History export. The
 * uploader renders a different preview per `kind`.
 */
export async function parseVrFile(file: File): Promise<VrParsedUpload> {
  const buf = await file.arrayBuffer();
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buf, { type: 'array' });
  if (isTxnHistory(wb, XLSX)) {
    return { kind: 'txn', statement: parseTxnHistory(wb, XLSX, file.name) };
  }
  return { kind: 'holdings', statement: parseHoldings(wb, XLSX, file.name) };
}

/** Holdings-only convenience wrapper (kept for existing callers). */
export async function parseVrHoldings(file: File): Promise<VrHoldingsStatement> {
  const res = await parseVrFile(file);
  if (res.kind === 'txn') {
    throw new Error(
      'This looks like a Value Research Transaction History export, not a Holdings Statement.',
    );
  }
  return res.statement;
}

/** Transaction-history-only convenience wrapper. */
export async function parseVrTransactionHistory(file: File): Promise<VrTxnStatement> {
  const res = await parseVrFile(file);
  if (res.kind === 'holdings') {
    throw new Error(
      'This looks like a Value Research Holdings Statement, not a Transaction History export.',
    );
  }
  return res.statement;
}

/** Scan the top rows of every sheet for Transaction-History markers. */
function isTxnHistory(wb: XlsxWorkbook, XLSX: XlsxModule): boolean {
  for (const ws of Object.values(wb.Sheets)) {
    const probe = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1, raw: false, defval: '',
    }) as unknown[][];
    const head = probe.slice(0, 15).flatMap((r) => r.map(norm));
    if (
      head.some((c) => /transaction history/i.test(c)) ||
      (head.some((c) => /^transaction date$/i.test(c)) &&
        head.some((c) => /^transaction type$/i.test(c)))
    ) {
      return true;
    }
  }
  return false;
}

function parseHoldings(
  wb: XlsxWorkbook,
  XLSX: XlsxModule,
  fileName: string,
): VrHoldingsStatement {
  const warnings: string[] = [];
  const rows: VrHoldingsRow[] = [];
  const seen = new Set<string>();
  let dupCount = 0;
  let owner: string | null = null;
  let asOf: string | null = null;
  // Phase 7A: PRAN (12 digits) from an NPS section, "Permanent Retirement A/c No.".
  let pran: string | null = null;
  // Per-section "... Total" rows are collected so the statement total sums
  // every section (MF Total + Stocks & ETFs Total + SGBs Total) instead of
  // keeping only whichever section was scanned last.
  const sectionTotals = new Map<VrAssetClass, { invested: number | null; value: number | null }>();
  const totals = {
    invested_minor: null as number | null,
    market_value_minor: null as number | null,
    unrealised_minor: null as number | null,
  };

  for (const ws of Object.values(wb.Sheets)) {
    const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1, raw: false, defval: '',
    }) as unknown[][];

    let section: VrAssetClass | null = null;
    let col: ColMap | null = null;

    // NOTE: the sheet is scanned end to end — a "... Total" row closes the
    // current section, and scanning CONTINUES so later sections
    // (Stocks & ETFs, Sovereign Gold Bonds) are still parsed.
    for (const rawRow of grid) {
      const cells = rawRow.map(norm);
      if (cells.every((c) => !c)) continue;
      const joined = cells.join(' ');

      // Portfolio owner from the "Name:" header.
      if (!owner) {
        const m = joined.match(/\bname:\s*([a-z0-9][a-z0-9 ._-]*)/i);
        if (m) {
          owner = norm(m[1]).toLowerCase().replace(/[^a-z0-9]+/g, '');
        }
      }

      // "As of 18-Dec-2026" / "HOLDINGS STATEMENT as on 18-Dec-2026" —
      // keep the latest seen date.
      const asMatch = joined.match(/(?:as of|as on)\s*[:\s]*([0-9]{1,2}[-/ ][A-Za-z]{3,4}[-/ ][0-9]{2,4})/i);
      if (asMatch) {
        try {
          const iso = parseDateToISO(asMatch[1]);
          if (!asOf || iso > asOf) asOf = iso;
        } catch {
          warnings.push(`Unrecognised "as of" date: ${asMatch[1]}`);
        }
      }

      // Phase 7A: section-level PRAN text (not a table cell), e.g.
      // "Permanent Retirement A/c No. 123456789012". Keep the first one seen.
      if (!pran && /nps|permanent retirement/i.test(joined)) {
        const pr = pranLineOf(joined);
        if (pr) {
          pran = pr;
          // Also adopt it as the active section's PRAN column.
          if (col && col.pran < 0) {
            const idx = cells.findIndex((c) => c !== pr && pr === pranOf(c));
            if (idx >= 0) col.pran = idx;
          }
        }
      }

      const sec = sectionTitleOf(cells);
      if (sec) {
        section = sec;
        col = null;
        continue;
      }

      const hdr = matchHeader(cells);
      if (hdr) {
        col = hdr;
        continue;
      }

      if (!section || !col) continue;

      const name = col.name >= 0 ? cells[col.name] : '';
      if (!name) continue;
      // Summary + footnote rows. A "... Total" row CLOSES the current section
      // and the scan continues (later sections are still parsed).
      if (/\b(total|grand total)\b/i.test(name) || /^\*/.test(name)) {
        const isGrand = /grand total/i.test(name);
        const invested = money(cells, col.invested);
        const value = money(cells, col.value);
        const pnl = money(cells, col.pnl);
        if (!isGrand && section && (invested !== null || value !== null)) {
          const prev = sectionTotals.get(section) ?? { invested: null, value: null };
          sectionTotals.set(section, {
            invested: invested ?? prev.invested,
            value: value ?? prev.value,
          });
        }
        if (invested !== null) totals.invested_minor = invested;
        if (value !== null) totals.market_value_minor = value;
        if (pnl !== null) totals.unrealised_minor = pnl;
        section = null;
        col = null;
        continue;
      }

      const isin = col.isin >= 0 ? cells[col.isin] : '';
      const symbol = col.symbol >= 0 ? cells[col.symbol] : '';
      // Phase 7A (NPS): PFRDA scheme id + per-row PRAN column.
      const schemeId = col.schemeId >= 0 ? norm(cells[col.schemeId]) : '';
      const rowPran = col.pran >= 0 ? pranOf(cells[col.pran]) : null;
      if (section === 'nps' && rowPran && !pran) pran = rowPran;
      let instrument_key: string;
      if (section === 'nps') {
        // The PFRDA Scheme ID (e.g. SM008001) is the stable NPS identity.
        if (schemeId) instrument_key = schemeId.toUpperCase();
        else instrument_key = `nps:${name.toUpperCase()}`;
      } else if (isin) instrument_key = norm(isin).toUpperCase();
      else if (symbol) instrument_key = norm(symbol).toUpperCase();
      else instrument_key = `${section}:${name.toUpperCase()}`;

      if (seen.has(instrument_key)) {
        dupCount += 1;
        continue;
      }
      seen.add(instrument_key);

      const u = unitsOf(cells, col.units);
      const units = u ?? 0;
      if (u === null) warnings.push(`Missing/odd units for: ${name}`);

      const invested = money(cells, col.invested);
      const value = money(cells, col.value);
      const nav = money(cells, col.nav);
      const pnl = money(cells, col.pnl);

      rows.push({
        instrument_key,
        name,
        asset_class: section,
        folio:
          section === 'nps'
            ? (rowPran ?? folioOf(cells, col.folio) ?? pran)
            : folioOf(cells, col.folio),
        symbol: section === 'nps' ? schemeId || null : symbol || null,
        category: col.category >= 0 && cells[col.category] ? cells[col.category] : null,
        units,
        avg_cost_minor: invested !== null && units > 0 ? Math.round(invested / units) : null,
        purchase_cost_minor: invested,
        price_minor: nav ?? (value !== null && units > 0 ? Math.round(value / units) : null),
        market_value_minor:
          value ?? (nav !== null && units > 0 ? Math.round(nav * units) : null),
        unrealised_minor: pnl ?? (value !== null && invested !== null ? value - invested : null),
        // The NPS section carries no per-scheme date; the statement's own
        // "as on" date is the price date.
        ...(section === 'nps' ? { price_as_of: asOf } : {}),
      });
    }
  }

  if (rows.length === 0) throw new Error('No holdings rows found in this file.');
  // Surface ONE clear warning count for intra-file duplicate instrument rows
  // (keeps the first occurrence; avoids duplicate React keys downstream).
  if (dupCount > 0) {
    warnings.push(
      `${dupCount} duplicate instrument row${dupCount > 1 ? 's' : ''} skipped within the file (first occurrence kept).`,
    );
  }
  if (!owner) warnings.push('Could not find a "Name:" header — portfolio owner unknown.');
  if (!asOf) warnings.push('Could not find an "As of" date — using none.');

  // Statement totals: sum every section's "... Total" row (MF + Stocks & ETFs
  // + SGBs). Only used when at least one section total was read.
  let sectionInv: number | null = null;
  let sectionVal: number | null = null;
  for (const t of sectionTotals.values()) {
    if (t.invested !== null) sectionInv = (sectionInv ?? 0) + t.invested;
    if (t.value !== null) sectionVal = (sectionVal ?? 0) + t.value;
  }
  if (sectionInv !== null) totals.invested_minor = sectionInv;
  if (sectionVal !== null) totals.market_value_minor = sectionVal;

  // Fall back to computed totals when the sheet has no total row.
  if (totals.invested_minor === null) {
    const sum = rows.reduce((a, r) => a + (r.purchase_cost_minor ?? 0), 0);
    totals.invested_minor = sum;
  }
  if (totals.market_value_minor === null) {
    const sum = rows.reduce((a, r) => a + (r.market_value_minor ?? 0), 0);
    totals.market_value_minor = sum;
  }
  if (totals.unrealised_minor === null) {
    totals.unrealised_minor = totals.market_value_minor - totals.invested_minor;
  }

  return {
    portfolio_owner: owner ?? 'unknown',
    as_of_date: asOf,
    rows,
    totals,
    warnings,
    fileName,
    // Phase 7A: PRAN when an NPS section exposed one, else null.
    pran,
  };
}

// ---------------------------------------------------------------------------
// Transaction History parsing (auto-detected by parseVrFile).
// ---------------------------------------------------------------------------

interface TxnColMap {
  date: number;
  name: number;
  folio: number;
  type: number;
  amount: number;
  units: number;
  price: number;
  value: number;
  isin: number;
  brokerage: number;
  demat: number;
}

const EMPTY_TXN_COL: TxnColMap = {
  date: -1, name: -1, folio: -1, type: -1, amount: -1,
  units: -1, price: -1, value: -1, isin: -1, brokerage: -1, demat: -1,
};

/**
 * Map Transaction-History columns by header name. Returns the column map plus
 * a `stock` hint (Stock/ETF Name vs Scheme Name headers).
 */
function matchTxnHeader(cells: string[]): { col: TxnColMap; stock: boolean } | null {
  const m: TxnColMap = { ...EMPTY_TXN_COL };
  let stock = false;
  cells.forEach((raw, i) => {
    const h = norm(raw).toLowerCase();
    if (!h) return;
    if (/^transaction date/.test(h)) m.date = i;
    else if (/^transaction type/.test(h)) m.type = i;
    else if (/^amount\b/.test(h)) m.amount = i;
    else if (/^(stock\/\s*etf name|stock\/etf name|stock name)/.test(h)) {
      m.name = i;
      stock = true;
    } else if (/^(scheme name|fund name)/.test(h)) m.name = i;
    else if (/\bfolio\b/i.test(h) && !/portfolio|weight|%/.test(h)) m.folio = i;
    // Anchored so "Balance Units" / "Balance Quantity" do NOT match.
    else if (/^(units|quantity|qty)\b/.test(h)) m.units = i;
    else if (/^(nav|price)\b/.test(h)) m.price = i;
    else if (/market value/.test(h)) m.value = i;
    else if (/^isin/.test(h)) m.isin = i;
    else if (/brokerage/.test(h)) m.brokerage = i;
    else if (/demat/.test(h)) m.demat = i;
  });
  // A real header row needs date + type + amount + name.
  if (m.date < 0 || m.type < 0 || m.amount < 0 || m.name < 0) return null;
  return { col: m, stock };
}

/** VR "Transaction Type" text → DB txn_type. Demerger checked BEFORE the
 * generic investment/sell patterns ("Demerger Investment" also says investment).
 */
function txnTypeOf(raw: string): VrTxnType | null {
  const t = norm(raw).toLowerCase();
  if (/demerger/.test(t) && /investment|\bin\b/.test(t)) return 'demerger_in';
  if (/demerger/.test(t)) return 'demerger_out';
  if (/investment|purchase|buy/.test(t)) return 'buy';
  if (/sell|redeem|redemption/.test(t)) return 'sell';
  if (/dividend/.test(t)) return 'dividend';
  if (/bonus/.test(t)) return 'bonus';
  if (/split/.test(t)) return 'split';
  return null;
}

/** FNV-1a 32-bit → 8-hex-char string (deterministic dedup component). */
/** FNV-1a -> 8 hex chars. Exported so lib/investments/npsCsvParser.ts reuses it. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function parseTxnHistory(
  wb: XlsxWorkbook,
  XLSX: XlsxModule,
  fileName: string,
): VrTxnStatement {
  const warnings: string[] = [];
  const rows: VrTxnRow[] = [];
  const counts: Record<VrTxnType, number> = {
    buy: 0, sell: 0, bonus: 0, split: 0, dividend: 0, switch: 0, demerger_in: 0, demerger_out: 0, expense: 0,
  };
  const seenBase = new Map<string, number>();
  let owner: string | null = null;
  let asOf: string | null = null;

  for (const [sheetName, ws] of Object.entries(wb.Sheets)) {
    const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1, raw: false, defval: '',
    }) as unknown[][];

    let col: TxnColMap | null = null;
    let assetClass: VrAssetClass | null = null;

    for (const rawRow of grid) {
      const cells = rawRow.map(norm);
      if (cells.every((c) => !c)) continue;
      const joined = cells.join(' ');

      // Owner from the "Name: dattprasad" header.
      if (!owner) {
        const m = joined.match(/\bname:\s*([a-z0-9][a-z0-9 ._-]*)/i);
        if (m) owner = norm(m[1]).toLowerCase().replace(/[^a-z0-9]+/g, '');
      }
      // "TRANSACTION HISTORY as on 18-Dec-2026" — keep the latest date seen.
      const asMatch = joined.match(/(?:as of|as on)\s*[:\s]*([0-9]{1,2}[-/ ][A-Za-z]{3,4}[-/ ][0-9]{2,4})/i);
      if (asMatch) {
        try {
          const iso = parseDateToISO(asMatch[1]);
          if (!asOf || iso > asOf) asOf = iso;
        } catch {
          warnings.push(`Unrecognised "as of" date: ${asMatch[1]}`);
        }
      }

      const hdr = matchTxnHeader(cells);
      if (hdr) {
        col = hdr.col;
        // Sheet name first; header column (Stock/ETF Name vs Scheme Name) as hint.
        if (/stock|etf/i.test(sheetName)) assetClass = 'stock';
        else if (/mutual fund|sif/i.test(sheetName)) assetClass = 'mf';
        else assetClass = hdr.stock ? 'stock' : 'mf';
        continue;
      }
      if (!col || !assetClass) continue;

      const name = col.name >= 0 ? cells[col.name] : '';
      if (!name) continue;
      // "... Total" summary rows and footnote rows.
      if (/\b(total|grand total)\b/i.test(name) || /^\*/.test(name)) continue;

      let txn_date: string;
      try {
        txn_date = parseDateToISO(cells[col.date]);
      } catch {
        continue; // not a data row (blank cell / stray header text)
      }

      const txnType = txnTypeOf(cells[col.type]);
      if (!txnType) {
        warnings.push(`Unmapped transaction type "${cells[col.type]}" — row skipped: ${name}`);
        continue;
      }

      const amountRaw = money(cells, col.amount);
      // Non-cash corporate actions (Bonus / Stock Split) legitimately carry no
      // cash amount ('--' or blank): default amount_minor to 0 and keep the row
      // instead of skipping it with a "Missing amount" warning. A non-empty
      // amount (e.g. fractional cash-in-lieu on a Bonus) is still preserved.
      const nonCash = txnType === 'bonus' || txnType === 'split';
      if (amountRaw === null && !nonCash) {
        warnings.push(`Missing amount for: ${name} ${txn_date}`);
        continue;
      }
      // Sign normalisation: VR stores buys as +, sells/dividends as -.
      // DB convention: outflow (buy) negative, inflow (sell/dividend) positive.
      const amount_minor = amountRaw === null ? 0 : -amountRaw;

      const units = unitsOf(cells, col.units); // '--' → null
      const price = money(cells, col.price); // '--' → null
      const isin = col.isin >= 0 ? cells[col.isin] : '';
      const instrument_key = isin
        ? norm(isin).toUpperCase()
        : `${assetClass}:${name.toUpperCase()}`;

      // Idempotent dedup: same-day partial fills share a base key; a
      // per-occurrence index (#0, #1, #2 … in sheet order) keeps every row
      // distinct while re-uploads stay 100% idempotent.
      const baseKey = [
        owner ?? 'unknown',
        txn_date,
        instrument_key,
        txnType,
        amount_minor,
        units ?? 'null',
      ].join('|');
      const idx = seenBase.get(baseKey) ?? 0;
      seenBase.set(baseKey, idx + 1);

      rows.push({
        portfolio_owner: owner ?? 'unknown',
        txn_date,
        txn_type: txnType,
        asset_class: assetClass,
        instrument_key,
        name,
        folio: folioOf(cells, col.folio),
        units,
        price_minor: price,
        amount_minor,
        brokerage_minor: money(cells, col.brokerage),
        demat: col.demat >= 0 && cells[col.demat] ? cells[col.demat] : null,
        dedup_hash: `${fnv1a(baseKey)}#${idx}`,
      });
      counts[txnType] += 1;
    }
  }

  if (rows.length === 0) throw new Error('No transaction rows found in this file.');
  if (!owner) warnings.push('Could not find a "Name:" header — portfolio owner unknown.');
  if (!asOf) warnings.push('Could not find an "as on" date — using none.');

  const invested_minor = rows
    .filter((r) => r.amount_minor < 0)
    .reduce((a, r) => a - r.amount_minor, 0);
  const realised_minor = rows
    .filter((r) => r.amount_minor > 0)
    .reduce((a, r) => a + r.amount_minor, 0);

  return {
    portfolio_owner: owner ?? 'unknown',
    as_of_date: asOf,
    rows,
    counts,
    totals: { invested_minor, realised_minor },
    warnings,
    fileName,
  };
}