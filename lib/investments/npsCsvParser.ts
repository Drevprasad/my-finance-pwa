/**
 * Phase 7A — Protean / NSDL (CRA) "NPS Transaction Statement" (.csv) parser.
 *
 * Detects files whose header says "NPS Transaction Statement" and extracts:
 *   - detectedOwner  : the raw "Subscriber Name,<NAME>" text (NOT normalized,
 *                      unlike the VR "Name:" slug — this file is a different
 *                      source and the slug is decided by the caller).
 *   - pran           : digits only; the leading apostrophe CRA emits
 *                      (PRAN,'123456789012) is stripped.
 *   - as_of_date     : "NAV as on DD-Mon-YYYY"; falls back to
 *                      "Statement Generation Date".
 *   - schemeSummaries: rows under "Investment Details - Scheme Wise Summary"
 *                      (scheme letter E/C/G, total units, latest NAV, market value).
 *   - transactions   : per-scheme "Transaction Details" rows.
 *                        "By Contribution ..." -> txn_type 'buy'
 *                        "Billing for Q..."     -> txn_type 'expense'
 *                        "Opening balance" / "Closing Balance" rows are skipped.
 *
 * Sign convention (matches supabase/migrations/20261220_investment_holdings.sql:
 * "amount_minor = signed paise; outflow (buy/expense) negative, sell/+ inflow
 * positive", and lib/investments/vrExcelParser.ts:614-615):
 * a contribution is money leaving the subscriber, so amount_minor is NEGATIVE
 * and units are positive. The absolute rupee value is what feeds
 * purchase_cost_minor (see planNpsUpdates).
 *
 * txn_type mapping note: the DB CHECK is ('buy','sell','split','bonus','dividend',
 * 'switch','expense','demerger_in','demerger_out') — there is no 'fee'/'other',
 * so billing rows (tax/fees billed by the fund) are stored as 'expense'. Adding
 * a 'fee' type would need a CHECK widening — ask first.
 *
 * This file does NOT write to Supabase. It only parses and plans (Part 7B wires
 * it into the uploader; the NPS holdings refresh lives in
 * app/api/holdings/refresh/route.ts).
 */
import { parseDateToISO } from '@/lib/dates';
import { parseMoneyToMinor } from '@/lib/money';
import { fnv1a } from './vrExcelParser';
import type {
  NpsCraRowKind,
  NpsCraSchemeSummary,
  NpsCraStatement,
  NpsCraTxnRow,
  NpsCraTxnType,
  NpsHoldingLike,
  NpsSchemeLetter,
  NpsSchemePlan,
} from './types';

/** Header marker that identifies a CRA NPS statement. */
const NPS_CRA_MARKER = /nps\s+transaction\s+statement/i;

/** True when the first lines of `text` identify a CRA NPS statement. */
export function isNpsCraCsv(text: string): boolean {
  return text
    .split(/\r?\n/)
    .slice(0, 15)
    .some((line) => NPS_CRA_MARKER.test(line));
}

/**
 * Minimal RFC4180 CSV line splitter: handles double quotes and escaped ""
 * inside quoted cells. No new dependency (papaparse is not used elsewhere in
 * lib/).
 */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      out.push(cell);
      cell = '';
    } else {
      cell += ch;
    }
  }
  out.push(cell);
  return out.map((c) => c.trim());
}

/** Normalized (lowercase, alphanumerics + spaces) text of a whole row. */
function rowText(cells: string[]): string {
  return cells.join(' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** "123456789012" / "'123456789012" / "123456 789012" -> digits, else null. */
export function pranOf(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/[^0-9]/g, '');
  return digits ? digits : null;
}

/** Scheme letter from CRA scheme text, e.g. "... SCHEME E - TIER I POP". */
export function schemeLetterOf(text: string): NpsSchemeLetter | null {
  const m = /\bscheme\s*([a-g])\b/i.exec(text);
  const letter = m ? m[1].toUpperCase() : null;
  if (letter === 'E' || letter === 'C' || letter === 'G') return letter;
  return null;
}

/** PFRDA scheme code, e.g. "SM008001". */
function schemeIdOf(text: string): string | null {
  const m = /\bSM\d{6}\b/i.exec(text);
  return m ? m[0].toUpperCase() : null;
}

/** "56.6487" / "1,234.50" / "₹56.64" -> integer paise, else null. */
function moneyMinor(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s || s === '-' || /^[-—]+$/.test(s)) return null;
  try {
    return parseMoneyToMinor(s);
  } catch {
    return null;
  }
}

/** "33.84" / "(33.84)" -> signed paise (parentheses = negative), else null. */
function signedMoneyMinor(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const neg = /^\(.*\)$/.test(s);
  const stripped = s.replace(/[()₹,\s]/g, '');
  if (!/^[-+]?[0-9]*\.?[0-9]+$/.test(stripped)) return null;
  const minor = Math.abs(moneyMinor(stripped) ?? 0);
  return neg ? -minor : minor;
}

/** "0.000" / "1,234.5678" -> number, else null. */
function numberOf(raw: unknown): number | null {
  const s = String(raw ?? '').trim().replace(/,/g, '');
  if (!s) return null;
  if (!/^\(?[0-9]*\.?[0-9]+\)?$/.test(s)) return null;
  const n = Number(s.replace(/[()]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Any of the CRA date shapes -> YYYY-MM-DD, else null. */
function dateMinorOf(raw: unknown): string | null {
  try {
    return parseDateToISO(String(raw ?? '').trim());
  } catch {
    return null;
  }
}

function isBlank(cells: string[]): boolean {
  return cells.every((c) => !c);
}

/** Balance rows carry no per-transaction meaning. */
function isBalanceRow(text: string): boolean {
  return /\b(opening|closing)\s+balance\b/i.test(text);
}

/** Header row of a scheme-wise summary block. */
function isSummaryHeader(cells: string[]): boolean {
  const t = rowText(cells);
  return /\bscheme\b/i.test(t) && /\b(units|nav|market value)\b/i.test(t);
}

/** Header row of a transaction-details block. */
function isTxnHeader(cells: string[]): boolean {
  const t = rowText(cells);
  return /\bdate\b/i.test(t) && /\b(amount|units)\b/i.test(t);
}

/**
 * Parse an already-read CSV string. Exported separately so callers (and tests)
 * can feed text without a File.
 */
export function parseNpsCraCsvText(text: string, fileName: string): NpsCraStatement {
  const warnings: string[] = [];
  if (!isNpsCraCsv(text)) {
    warnings.push('File does not start with an "NPS Transaction Statement" header.');
  }

  const rows = text.split(/\r?\n/).map(splitCsvLine);

  let detectedOwner: string | null = null;
  let pran: string | null = null;
  let asOfDate: string | null = null;
  const schemeSummaries: NpsCraSchemeSummary[] = [];
  const transactions: NpsCraTxnRow[] = [];

  let mode: 'none' | 'summary' | 'txn' = 'none';
  let summaryCols: { name: number; units: number; nav: number; value: number; letter: number } | null = null;
  let txnCols: { date: number; amount: number; units: number; name: number } | null = null;

  for (const cells of rows) {
    if (isBlank(cells)) continue;
    const text0 = rowText(cells);

    // ---- header fields -------------------------------------------------
    const ownerMatch = /^(?:subscriber\s*name|name)\s*[,:\-]\s*(.+)$/i.exec(cells.join(','));
    if (ownerMatch && !detectedOwner) {
      detectedOwner = ownerMatch[1].trim().replace(/^["']|["']$/g, '');
    }
    if (!pran) {
      const pranMatch = /^\s*pran\s*[,:\-]\s*["']?([0-9 ]{6,20})/i.exec(cells.join(','));
      if (pranMatch) {
        const digits = pranOf(pranMatch[1]);
        if (digits) pran = digits;
      }
    }
    if (!asOfDate) {
      const navAsOn = /\bnav\s+as\s+on\s*[:\s]*([0-9]{1,2}[-/ ][A-Za-z]{3,4}[-/ ][0-9]{2,4})/i.exec(text0);
      if (navAsOn) {
        const iso = dateMinorOf(navAsOn[1]);
        if (iso) asOfDate = iso;
        else warnings.push(`Unrecognised "NAV as on" date: ${navAsOn[1]}`);
      }
    }
    if (!asOfDate) {
      const genDate = /\bstatement\s+generation\s+date\s*[,:\-]?\s*([0-9]{1,2}[-/ ][A-Za-z]{3,4}[-/ ][0-9]{2,4})/i.exec(
        text0,
      );
      if (genDate) {
        const iso = dateMinorOf(genDate[1]);
        if (iso) asOfDate = iso;
      }
    }

    // ---- section switching ---------------------------------------------
    if (/investment\s+details.*scheme\s+wise\s+summary/i.test(text0)) {
      mode = 'summary';
      summaryCols = null;
      txnCols = null;
      continue;
    }
    if (/\btransaction\s+details\b/i.test(text0)) {
      mode = 'txn';
      txnCols = null;
      continue;
    }
    if (/\b(opening|closing)\s+balance\b/i.test(text0) && !isTxnHeader(cells)) {
      // Balance lines are not transactions; do not switch mode.
      continue;
    }

    if (mode === 'summary' && isSummaryHeader(cells)) {
      summaryCols = {
        letter: cells.findIndex((c) => /scheme/i.test(c)),
        name: cells.findIndex((c) => /scheme\s*name|scheme/i.test(c)),
        units: cells.findIndex((c) => /\bunits\b/i.test(c)),
        nav: cells.findIndex((c) => /\bnav\b/i.test(c)),
        value: cells.findIndex((c) => /market\s*value|value/i.test(c)),
      };
      continue;
    }

    if (mode === 'txn' && isTxnHeader(cells)) {
      txnCols = {
        date: cells.findIndex((c) => /\bdate\b/i.test(c)),
        amount: cells.findIndex((c) => /\bamount\b/i.test(c)),
        units: cells.findIndex((c) => /\bunits\b/i.test(c)),
        name: cells.findIndex((c) => /description|particulars|scheme|narration/i.test(c)),
      };
      continue;
    }

    // ---- data rows ------------------------------------------------------
    if (mode === 'summary') {
      const joined = cells.join(' ');
      const letter = schemeLetterOf(joined);
      const nameMatch = /\bscheme\s+name\s*[,:\-]?\s*(.+?)(?=\s+[0-9]|$)/i.exec(joined);
      // Prefer the labelled column; otherwise the inline "Scheme Name: X" form;
      // otherwise the row with trailing numeric fields trimmed off.
      const name =
        summaryCols && summaryCols.name >= 0 && cells[summaryCols.name]
          ? cells[summaryCols.name].trim()
          : nameMatch
            ? nameMatch[1].trim()
            : joined.replace(/\s+[0-9][^A-Za-z]*$/, '').trim();
      const units =
        summaryCols && summaryCols.units >= 0 ? numberOf(cells[summaryCols.units]) : numberOf(joined.match(/[0-9][0-9,]*\.[0-9]{3,}/)?.[0] ?? '');
      const nav =
        summaryCols && summaryCols.nav >= 0 ? moneyMinor(cells[summaryCols.nav]) : moneyMinor(joined.match(/\b[0-9][0-9,]*\.[0-9]{2,4}\b/)?.[0] ?? '');
      const value =
        summaryCols && summaryCols.value >= 0
          ? moneyMinor(cells[summaryCols.value])
          : moneyMinor(joined.match(/\b[0-9][0-9,]*\.[0-9]{2}\b(?!.*\.[0-9]{2})/)?.[0] ?? '');
      if (letter || name) {
        schemeSummaries.push({
          scheme_letter: letter,
          name,
          scheme_id: schemeIdOf(joined),
          units: units === null ? null : units,
          price_minor: nav,
          market_value_minor: value,
        });
      }
      continue;
    }

    if (mode === 'txn') {
      if (isBalanceRow(text0)) continue;
      const dateIdx = txnCols && txnCols.date >= 0 ? txnCols.date : cells.findIndex((c) => /^[0-9]{1,2}[-/ ][A-Za-z]{3,4}[-/ ][0-9]{2,4}$/.test(c));
      const dateIdxUsed = dateIdx;
      const txnDate = dateIdxUsed >= 0 ? dateMinorOf(cells[dateIdxUsed]) : null;
      const amountIdx =
        txnCols && txnCols.amount >= 0 ? txnCols.amount : cells.findIndex((c) => /^[(-]?[0-9][0-9,]*\.[0-9]{2}[)]?$/.test(c));
      const unitsIdx =
        txnCols && txnCols.units >= 0 ? txnCols.units : -1;
      const nameIdx =
        txnCols && txnCols.name >= 0
          ? txnCols.name
          : cells.findIndex((c) => /by\s+contribution|billing/i.test(c));
      const amountRaw = amountIdx >= 0 ? cells[amountIdx] : '';
      const amount = signedMoneyMinor(amountRaw);
      const units = unitsIdx >= 0 ? numberOf(cells[unitsIdx]) : numberOf(amountRaw);
      const schemeName = nameIdx >= 0 ? cells[nameIdx] : '';
      const letter = schemeLetterOf(`${schemeName} ${cells.join(' ')}`);

      // Skip header-ish / unparseable rows.
      if (!txnDate && amount === null) continue;

      let kind: NpsCraRowKind;
      let txnType: NpsCraTxnType;
      if (/^\s*by\s+contribution\b/i.test(schemeName) || /\bby\s+contribution\b/i.test(cells.join(' '))) {
        kind = 'contribution';
        txnType = 'buy';
      } else if (/^\s*billing\b/i.test(schemeName) || /\bbilling\b/i.test(cells.join(' '))) {
        // 'fee'/'other' are not permitted by the txn_type CHECK -> 'expense'.
        kind = 'billing';
        txnType = 'expense';
      } else if (isBalanceRow(cells.join(' '))) {
        continue;
      } else {
        kind = 'other';
        txnType = 'expense';
        warnings.push(`Unrecognised transaction row kept as expense: ${cells.join(' | ').slice(0, 120)}`);
      }

      if (!txnDate) warnings.push(`Transaction row without a date: ${cells.join(' | ').slice(0, 120)}`);

      // DB convention: outflow (buy / expense) is negative.
      const magnitude = amount === null ? 0 : Math.abs(amount);
      const amount_minor = -magnitude;

      transactions.push({
        txn_date: txnDate ?? '',
        txn_type: txnType,
        kind,
        scheme_letter: letter,
        scheme_name: schemeName || cells.join(' ').slice(0, 120),
        scheme_id: schemeIdOf(cells.join(' ')),
        units,
        price_minor: amount !== null && units && units > 0 ? Math.round(Math.abs(amount) / units) : null,
        amount_minor,
        dedup_hash: `${fnv1a(`nps-cra|${pran ?? ''}|${txnDate ?? ''}|${kind}|${magnitude}|${schemeName}`)}#${transactions.length}`,
      });
    }
  }

  if (!detectedOwner) warnings.push('Could not find "Subscriber Name".');
  if (!pran) warnings.push('Could not find a PRAN in this file.');
  if (!asOfDate) warnings.push('Could not find "NAV as on" or a statement generation date.');
  if (schemeSummaries.length === 0) warnings.push('No scheme-wise summary rows parsed.');
  if (transactions.length === 0) warnings.push('No transaction rows parsed.');

  return {
    detectedOwner: detectedOwner ?? '',
    pran,
    as_of_date: asOfDate,
    schemeSummaries,
    transactions,
    warnings,
    fileName,
  };
}

/** File-based entry point (matches the shape of parseVrFile). */
export async function parseNpsCraFile(file: File): Promise<NpsCraStatement> {
  const text = await file.text();
  return parseNpsCraCsvText(text, file.name);
}

/**
 * Match a CRA scheme summary/transaction to an existing NPS holding by scheme
 * letter + PRAN. Holdings are matched by asset_class === 'nps' only; the PRAN
 * comparison is digits-only (see pranMatches).
 */
export function matchNpsHolding(
  stmt: Pick<NpsCraStatement, 'pran'>,
  scheme: Pick<NpsCraSchemeSummary, 'scheme_letter' | 'scheme_id' | 'name'>,
  holdings: NpsHoldingLike[],
): NpsHoldingLike | null {
  const nps = holdings.filter((h) => h.asset_class === 'nps');
  if (nps.length === 0) return null;

  // 1) PFRDA scheme code (SM008001) — the most stable identity; check both
  // symbol and instrument_key so a seeded row is never duplicated.
  if (scheme.scheme_id) {
    const byId = nps.find(
      (h) =>
        (h.symbol ?? '').toUpperCase() === scheme.scheme_id ||
        h.instrument_key.toUpperCase() === scheme.scheme_id,
    );
    if (byId) return byId;
  }
  // 2) Scheme letter E/C/G from the holding name/symbol.
  if (scheme.scheme_letter) {
    const byLetter = nps.find(
      (h) => schemeLetterOf(`${h.name} ${h.symbol ?? ''}`) === scheme.scheme_letter,
    );
    if (byLetter) return byLetter;
  }
  // 3) Normalized full scheme-name equality.
  const byName = nps.find((h) => normScheme(h.name) === normScheme(scheme.name));
  return byName ?? null;
}

/** True when the stored folio's digits equal the statement PRAN. */
export function pranMatches(pran: string | null, folio: string | null): boolean {
  const stored = pranOf(folio);
  if (!stored || !pran) return false;
  return stored === pran;
}

function normScheme(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Build the planned update set for one CRA upload:
 *  - units / price_minor / price_as_of come from the scheme summary,
 *  - purchase_cost_minor grows ONLY by contributions whose dedup_hash is NOT
 *    already stored (so re-uploading the same statement never double-counts),
 *  - matched holdings are found by scheme letter + PRAN.
 *
 * Pure planning: no Supabase access here. `existing_dedup_hashes` should be the
 * set of dedup_hash values already saved for the owner (same shape as
 * components/investments/HoldingsUpload.tsx:128-143).
 */
export function planNpsUpdates(
  stmt: NpsCraStatement,
  holdings: NpsHoldingLike[],
  existing_dedup_hashes: ReadonlySet<string>,
): NpsSchemePlan[] {
  const price_as_of = stmt.as_of_date;
  const plans: NpsSchemePlan[] = [];

  for (const scheme of stmt.schemeSummaries) {
    const matched = matchNpsHolding(stmt, scheme, holdings);
    let newCost = 0;
    let dupCost = 0;
    let dupCount = 0;
    for (const t of stmt.transactions) {
      if (t.kind !== 'contribution') continue;
      if (!schemeMatchesTransaction(scheme, t)) continue;
      if (existing_dedup_hashes.has(t.dedup_hash)) {
        dupCost += Math.abs(t.amount_minor);
        dupCount += 1;
      } else {
        newCost += Math.abs(t.amount_minor);
      }
    }
    plans.push({
      scheme_letter: scheme.scheme_letter,
      scheme_name: scheme.name,
      scheme_id: scheme.scheme_id,
      matched_key: matched ? matched.instrument_key : null,
      matched_name: matched ? matched.name : null,
      pran_matched: pranMatches(stmt.pran, matched?.folio ?? null),
      units: scheme.units,
      price_minor: scheme.price_minor,
      price_as_of,
      new_purchase_cost_minor: newCost,
      duplicate_purchase_cost_minor: dupCost,
      duplicate_count: dupCount,
    });
  }
  return plans;
}

/** Whether a transaction belongs to a given scheme summary entry. */
function schemeMatchesTransaction(
  scheme: Pick<NpsCraSchemeSummary, 'scheme_letter' | 'scheme_id' | 'name'>,
  t: Pick<NpsCraTxnRow, 'scheme_letter' | 'scheme_id' | 'scheme_name'>,
): boolean {
  if (scheme.scheme_id && t.scheme_id) return scheme.scheme_id === t.scheme_id;
  if (scheme.scheme_letter && t.scheme_letter) return scheme.scheme_letter === t.scheme_letter;
  return normScheme(scheme.name) === normScheme(t.scheme_name);
}