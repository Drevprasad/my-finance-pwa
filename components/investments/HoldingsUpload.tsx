'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Banner, btn, inputCls } from '@/components/ui';
import RecentInvestmentImports from '@/components/investments/RecentInvestmentImports';
import { formatINR, formatINRSigned } from '@/lib/money';
import { isNpsCraCsv, parseNpsCraCsvText, splitCsvLine } from '@/lib/investments/npsCsvParser';
import { importNpsStatement } from '@/lib/investments/npsImport';
import {
  classifyZerodhaOrdersAgainstLedger,
  isZerodhaTradebookCsv,
  parseZerodhaTradebookCsvText,
} from '@/lib/investments/zerodhaTradebookParser';
import {
  fetchZerodhaLedgerForOwner,
  importZerodhaTradebook,
  type ZerodhaLedgerForOwner,
} from '@/lib/investments/zerodhaImport';
import { importZerodhaMfOrders } from '@/lib/investments/zerodhaMfImport';
import { parseZerodhaXlsxWorkbook } from '@/lib/investments/zerodhaXlsxTradebookParser';
import {
  classifyGrowwRows,
  isGrowwMfWorkbook,
  matchGrowwScheme,
  parseGrowwMfWorkbook,
} from '@/lib/investments/growwMfParser';
import { syncTouchedMfHoldings } from '@/lib/investments/mfHoldingsSync';
import { createInvestmentImportBatch } from '@/lib/investments/importBatches';
import { fnv1a, parseVrFile } from '@/lib/investments/vrExcelParser';
import { looksLikeFdAdvice } from '@/lib/investments/fdPdfParser';
import type {
  GrowwDedupeVerdict,
  GrowwExistingTxnLike,
  GrowwHoldingLike,
  GrowwMfRow,
  GrowwMfStatement,
  NpsCraStatement,
  VrAssetClass,
  VrHoldingsRow,
  VrHoldingsStatement,
  VrParsedUpload,
  VrTxnRow,
  VrTxnStatement,
  VrTxnType,
  ZerodhaClassifiedOrder,
  ZerodhaTradebookParseResult,
} from '@/lib/investments/types';
import { getSupabase } from '@/lib/supabase';

const CLASS_LABEL: Record<VrAssetClass, string> = {
  mf: 'Mutual Funds',
  stock: 'Stocks & ETFs',
  sgb: 'Sovereign Gold Bonds',
  nps: 'NPS',
};

const TXN_LABEL: Record<VrTxnType, string> = {
  buy: 'Investment',
  sell: 'Redemption',
  bonus: 'Bonus',
  split: 'Stock Split',
  dividend: 'Dividend',
  switch: 'Switch',
  demerger_in: 'Demerger In',
  demerger_out: 'Demerger Out',
  expense: 'Expense',
};

function Kpi({ label, value, tone }: { label: string; value: string; tone?: 'pos' | 'neg' }) {
  return (
    <div>
      <p className="text-xs text-gray-400">{label}</p>
      <p
        className={`text-lg sm:text-xl font-bold tabular ${
          tone === 'pos' ? 'text-emerald-400' : tone === 'neg' ? 'text-red-400' : 'text-gray-100'
        }`}
      >
        {value}
      </p>
    </div>
  );
}

/** Compact breakdown badge (emerald = new, amber = duplicates/updates, slate = unchanged/removed). */
function Badge({ text, tone }: { text: string; tone: 'new' | 'warn' | 'muted' }) {
  const cls = {
    new: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400',
    warn: 'border-amber-500/40 bg-amber-500/10 text-amber-400',
    muted: 'border-slate-600/60 bg-slate-800/60 text-slate-300',
  }[tone];
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${cls}`}>
      {text}
    </span>
  );
}

/** True when a parsed file has nothing new to insert (frontend dedup says skip). */
function entryUpToDate(entry: ParsedEntry): boolean {
  if (entry.parsed.kind === 'txn') {
    const d = entry.txnDiff;
    return d !== undefined && d.newRows.length === 0;
  }
  const d = entry.holdDiff;
  return (
    d !== undefined &&
    d.newRows.length === 0 &&
    d.updatedRows.length === 0 &&
    d.removedKeys.length === 0
  );
}

function diffSummaryOf(entry: ParsedEntry): string {
  if (entry.parsed.kind === 'txn') {
    const d = entry.txnDiff;
    if (!d) return '';
    return `${d.newRows.length} new · ${d.duplicateCount} duplicates`;
  }
  const d = entry.holdDiff;
  if (!d) return '';
  return `${d.newRows.length} new · ${d.updatedRows.length} updated · ${d.unchangedCount} unchanged · ${d.removedKeys.length} removed`;
}

function upToDateNote(entry: ParsedEntry): string | null {
  if (entry.parsed.kind === 'txn') {
    const d = entry.txnDiff;
    return d !== undefined && d.newRows.length === 0
      ? `Already up to date — all ${d.duplicateCount} transactions already imported (0 new). ${entry.fileName}`
      : null;
  }
  const d = entry.holdDiff;
  return entryUpToDate(entry) && d !== undefined
    ? `Already up to date — all ${d.unchangedCount} holdings match saved data. ${entry.fileName}`
    : null;
}

/**
 * Resolve a detected owner onto an existing portfolio owner. Exact key first,
 * then a prefix match in either direction, because the CRA prints a full
 * subscriber name ("DATTPRASAD ASHOKRAO SALUNKE") while the saved portfolio is
 * a short slug ("dattprasad"). Matching avoids creating a duplicate card.
 */
function matchOwnerKey(known: string[], key: string): string | null {
  if (key === '') return null;
  const exact = known.find((o) => ownerKey(o) === key);
  if (exact !== undefined) return exact;
  let best: string | null = null;
  for (const o of known) {
    const k = ownerKey(o);
    if (k.length < 4) continue;
    if (!(key.startsWith(k) || k.startsWith(key))) continue;
    if (best === null || ownerKey(best).length < k.length) best = o;
  }
  return best;
}

interface ParsedEntry {
  fileName: string;
  parsed: VrParsedUpload;
  /** Frontend dedup results computed at parse time (zero SQL changes). */
  txnDiff?: TxnDiff;
  holdDiff?: HoldDiff;
}

/** One parsed Protean/NSDL CRA "NPS Transaction Statement" .csv. */
interface NpsEntry {
  fileName: string;
  parsed: NpsCraStatement;
}

/** Workbook shape accepted by isGrowwMfWorkbook (SheetJS `XLSX.read` result). */
type GrowwWorkbook = Parameters<typeof isGrowwMfWorkbook>[0];

/** One parsed Groww MF workbook entry. `file` is kept so the statement can be
 * re-parsed for the user-CONFIRMED owner at save time — the dedup_hash embeds
 * the owner slug, so the pick-time parse is only a preview seed. */
interface GrowwEntry {
  fileName: string;
  file: File;
  /** Parsed at pick time with a provisional owner slug (the detected hint). */
  parsed: GrowwMfStatement;
}

/**
 * One parsed Zerodha Tradebook entry (.csv EQ or .xlsx "Mutual Funds" /
 * "Equity" sheet; no owner hint in the file). `kind` picks the save path:
 * 'mf' → importZerodhaMfOrders (asset_class 'mf', ISIN key, fractional
 * units), 'eq' → importZerodhaTradebook (unchanged stock semantics).
 */
interface ZerodhaEntry {
  fileName: string;
  kind: 'mf' | 'eq';
  parsed: ZerodhaTradebookParseResult;
}

/** A preview row: parsed Groww row + dedupe verdict + stable row key. */
interface GrowwRowView {
  rowKey: string;
  fileName: string;
  row: GrowwMfRow;
  verdict: GrowwDedupeVerdict;
  matchedSource?: string;
}

/**
 * Parse a Groww workbook with the best-guess owner slug: the clicked portfolio
 * card wins, else the row-4 "Name" hint resolved onto a known portfolio. This
 * only seeds the preview; the confirmation picker stays authoritative and
 * save() re-parses for the confirmed owner.
 */
function parseGrowwProvisional(
  wb: GrowwWorkbook,
  file: File,
  knownOwners: readonly string[],
  externalTargetOwner: string | null,
): GrowwEntry {
  // Probe pass — the row-4 hint is only known after a parse.
  const probe = parseGrowwMfWorkbook(wb, 'provisional', file.name);
  const clicked =
    externalTargetOwner != null && externalTargetOwner.trim() !== ''
      ? ownerKey(externalTargetOwner)
      : null;
  const hintKey = probe.ownerHint !== null ? ownerKey(probe.ownerHint) : '';
  const resolved = hintKey !== '' ? (matchOwnerKey([...knownOwners], hintKey) ?? hintKey) : null;
  const slug = clicked ?? resolved ?? 'unknown';
  return { fileName: file.name, file, parsed: parseGrowwMfWorkbook(wb, slug, file.name) };
}

/** Transactions partitioned against `dedup_hash` values already saved. */
interface TxnDiff {
  newRows: VrTxnRow[];
  duplicateCount: number;
}

/** Holdings diffed against saved rows by `instrument_key`. */
interface HoldDiff {
  newRows: VrHoldingsRow[];
  updatedRows: VrHoldingsRow[];
  unchangedCount: number;
  removedKeys: string[];
}

const DIFF_PAGE = 1000;

/**
 * True when any of the first 10 non-empty CSV rows carries every required
 * Zerodha Equity Tradebook header (mirrors the parser's findHeaderRow scan).
 */
function hasZerodhaTradebookHeader(text: string): boolean {
  const rows = text.split(/\r?\n/).map(splitCsvLine).filter((cells) => cells.some((c) => c !== ''));
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const tokens = rows[r].map((c) => c.replace(/\s+/g, ' ').trim().toLowerCase()).filter((t) => t !== '');
    if (isZerodhaTradebookCsv(tokens)) return true;
  }
  return false;
}

/** Stable row key for a consolidated Zerodha order (preview + save selection). */
function zerodhaRowKey(fileName: string, orderId: string, idx: number): string {
  return `${fileName}#${orderId}#${idx}`;
}

/**
 * Fetch every saved `dedup_hash` for this owner (paginated) and partition the
 * parsed rows into new vs already-imported. RLS scopes rows to this user.
 */
async function diffTxns(db: ReturnType<typeof getSupabase>, st: VrTxnStatement): Promise<TxnDiff> {
  const existing = new Set<string>();
  for (let from = 0; ; from += DIFF_PAGE) {
    const { data, error } = await db
      .from('investment_transactions')
      .select('dedup_hash')
      .eq('portfolio_owner', st.portfolio_owner)
      .range(from, from + DIFF_PAGE - 1);
    if (error) throw new Error(`Could not check duplicates: ${error.message}`);
    for (const r of data ?? []) existing.add(String(r.dedup_hash));
    if (!data || data.length < DIFF_PAGE) break;
  }
  const newRows = st.rows.filter((r) => !existing.has(r.dedup_hash));
  return { newRows, duplicateCount: st.rows.length - newRows.length };
}

/**
 * Fetch saved holdings for this owner and diff by `instrument_key` comparing
 * units, purchase_cost_minor, price_minor, holdings_as_of_date, folio, name,
 * category. Rows only in the DB become `removed` (position fully exited).
 */
async function diffHoldings(
  db: ReturnType<typeof getSupabase>,
  st: VrHoldingsStatement,
): Promise<HoldDiff> {
  const existing: Array<{
    instrument_key: string;
    units: number | null;
    purchase_cost_minor: number | null;
    price_minor: number | null;
    holdings_as_of_date: string | null;
    folio: string | null;
    name: string | null;
    category: string | null;
  }> = [];
  for (let from = 0; ; from += DIFF_PAGE) {
    const { data, error } = await db
      .from('investment_holdings')
      .select(
        'instrument_key, units, purchase_cost_minor, price_minor, holdings_as_of_date, folio, name, category',
      )
      .eq('portfolio_owner', st.portfolio_owner)
      .range(from, from + DIFF_PAGE - 1);
    if (error) throw new Error(`Could not compare holdings: ${error.message}`);
    for (const r of data ?? []) existing.push(r);
    if (!data || data.length < DIFF_PAGE) break;
  }

  const byKey = new Map(existing.map((r) => [r.instrument_key, r]));
  const newRows: VrHoldingsRow[] = [];
  const updatedRows: VrHoldingsRow[] = [];
  let unchangedCount = 0;
  for (const r of st.rows) {
    const ex = byKey.get(r.instrument_key);
    if (!ex) {
      newRows.push(r);
      continue;
    }
    const changed =
      ex.units !== r.units ||
      (ex.purchase_cost_minor ?? null) !== (r.purchase_cost_minor ?? null) ||
      (ex.price_minor ?? null) !== (r.price_minor ?? null) ||
      (ex.holdings_as_of_date ?? null) !== (st.as_of_date ?? null) ||
      (ex.folio ?? null) !== (r.folio ?? null) ||
      ex.name !== r.name ||
      (ex.category ?? null) !== (r.category ?? null);
    if (changed) updatedRows.push(r);
    else unchangedCount += 1;
  }

  const keys = new Set(st.rows.map((r) => r.instrument_key));
  const removedKeys = existing
    .filter((e) => !keys.has(e.instrument_key))
    .map((e) => e.instrument_key);

  return { newRows, updatedRows, unchangedCount, removedKeys };
}

/** Every saved MF holding for `owner` — the scheme-mapper dropdown source. */
async function fetchMfHoldings(
  db: ReturnType<typeof getSupabase>,
  owner: string,
): Promise<GrowwHoldingLike[]> {
  const out: GrowwHoldingLike[] = [];
  for (let from = 0; ; from += DIFF_PAGE) {
    const { data, error } = await db
      .from('investment_holdings')
      .select('instrument_key, name')
      .eq('portfolio_owner', owner)
      .eq('asset_class', 'mf')
      .order('name')
      .range(from, from + DIFF_PAGE - 1);
    if (error) throw new Error(`Could not load MF holdings: ${error.message}`);
    for (const r of data ?? []) {
      out.push({ instrument_key: String(r.instrument_key), name: String(r.name), asset_class: 'mf' });
    }
    if (!data || data.length < DIFF_PAGE) break;
  }
  return out;
}

/** Every saved transaction for `owner` in the shape classifyGrowwRows accepts. */
async function fetchGrowwExistingTxns(
  db: ReturnType<typeof getSupabase>,
  owner: string,
): Promise<GrowwExistingTxnLike[]> {
  const out: GrowwExistingTxnLike[] = [];
  for (let from = 0; ; from += DIFF_PAGE) {
    const { data, error } = await db
      .from('investment_transactions')
      .select('dedup_hash, instrument_key, txn_type, txn_date, amount_minor, units, source')
      .eq('portfolio_owner', owner)
      .range(from, from + DIFF_PAGE - 1);
    if (error) throw new Error(`Could not check duplicates: ${error.message}`);
    for (const r of data ?? []) {
      out.push({
        dedup_hash: String(r.dedup_hash),
        instrument_key: String(r.instrument_key),
        txn_type: String(r.txn_type),
        txn_date: String(r.txn_date),
        amount_minor: Number(r.amount_minor),
        units: r.units === null || r.units === undefined ? null : Number(r.units),
        source: String(r.source),
      });
    }
    if (!data || data.length < DIFF_PAGE) break;
  }
  return out;
}

/**
 * Apply the scheme mapping and recompute dedup_hash exactly like
 * growwMfParser (fnv1a(baseKey)#occurrence) so remapped rows keep 100%
 * idempotent re-uploads. Unmapped rows reproduce the parser's hash verbatim.
 */
function rehashGrowwRows(
  rows: readonly GrowwMfRow[],
  mapping: Readonly<Record<string, string>>,
): GrowwMfRow[] {
  const seenBase = new Map<string, number>();
  return rows.map((row) => {
    const mappedKey = mapping[row.name];
    const key = mappedKey && mappedKey !== '' ? mappedKey : row.instrument_key;
    const baseKey = [
      row.portfolio_owner,
      row.txn_date,
      key,
      row.txn_type,
      row.amount_minor,
      row.units ?? 'null',
    ].join('|');
    const idx = seenBase.get(baseKey) ?? 0;
    seenBase.set(baseKey, idx + 1);
    const dedup_hash = `${fnv1a(baseKey)}#${idx}`;
    return key === row.instrument_key && dedup_hash === row.dedup_hash
      ? row
      : { ...row, instrument_key: key, dedup_hash };
  });
}

/**
 * Upload one or both Value Research files at once — Holdings Statement and/or
 * Transaction History .xls (the parser auto-detects which is which). At parse
 * time each file is diffed against rows already saved for that portfolio
 * owner (frontend dedup — zero SQL changes):
 *  - Transactions → partition by saved `dedup_hash`; only NEW rows are
 *    inserted (upsert on user_id,portfolio_owner,dedup_hash with
 *    ignoreDuplicates as a safety net). Exact "X new · Y duplicates skipped"
 *    counts are reported — never a raw "Saved 612".
 *  - Holdings → diff by `instrument_key` (units, cost, price, as-of date,
 *    folio, name, category); only new + updated rows are upserted and removed
 *    positions are deleted. "X new · Y updated · Z unchanged · W removed".
 * `registerOpen` lets the parent trigger this hidden file picker from an
 * external button (per-owner sync status strip).
 *
 * Phase 6A — heading-detected confirmation & mismatch guard. The trigger stays
 * uncontrolled (works exactly as before), and optional props let Part 6B owner
 * cards drive it: `externalOpen` opens the picker programmatically,
 * `externalTargetOwner` names the portfolio the upload was opened from, and the
 * review panel asks the user to confirm the target portfolio (existing pick or
 * new name pre-filled from the detected file heading) before importing.
 */
export default function HoldingsUpload({
  onSaved,
  registerOpen,
  existingOwners,
  externalOpen,
  externalTargetOwner,
  onExternalClose,
  onImportSuccess,
  onFdPdfFiles,
  hideRecentImports = false,
}: {
  onSaved: () => void;
  registerOpen?: (open: () => void) => void;
  /** Existing `portfolio_owner` values, so a known portfolio can be chosen
   *  instead of creating a case-variant duplicate. */
  existingOwners?: string[];
  /** Controlled open: flipping this to true opens the hidden file picker. */
  externalOpen?: boolean;
  /** Portfolio the upload was opened from (`null` = "+ Add Portfolio"). */
  externalTargetOwner?: string | null;
  /** Called when the controlled flow ends (saved or cancelled). */
  onExternalClose?: () => void;
  /** Called with the user-confirmed owner key after a successful import. */
  onImportSuccess?: (confirmedOwner: string) => void;
  /** Diverted FD advice PDFs: when provided, text-based FD advice PDFs
   *  picked through this upload are handed to the parent (the /investments
   *  "+ Add" flow opens FixedDepositModal's Import FD PDF(s) tab) instead of
   *  failing in the Value Research parser. When absent, FD PDFs keep the
   *  legacy fall-through behaviour. */
  onFdPdfFiles?: (files: File[]) => void;
  /** Hide the embedded Recent Imports (Last 5) panel. /investments' Accounts
   *  card no longer shows it (the batch-undo panel lives on /investments/import
   *  and inside the holdings/transactions browsers' upload flows). Default:
   *  shown — every other caller keeps the existing rendering. */
  hideRecentImports?: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [parsedList, setParsedList] = useState<ParsedEntry[]>([]);
  const [npsList, setNpsList] = useState<NpsEntry[]>([]);
  const [growwList, setGrowwList] = useState<GrowwEntry[]>([]);
  // Scheme mapping: Groww scheme name -> instrument_key ('' = create new
  // holding). Only explicit user choices live here; the auto-match fills gaps.
  const [growwMapping, setGrowwMapping] = useState<Record<string, string>>({});
  // Explicit checkbox picks by rowKey; absent = verdict default (new = checked).
  const [growwSelection, setGrowwSelection] = useState<Record<string, boolean>>({});
  // Reference data for the confirmed owner (mapper dropdown + dedupe), plus
  // which owner it was fetched for so a mid-switch render never shows stale data.
  const [growwHoldings, setGrowwHoldings] = useState<GrowwHoldingLike[]>([]);
  const [growwExisting, setGrowwExisting] = useState<GrowwExistingTxnLike[]>([]);
  const [growwDataOwner, setGrowwDataOwner] = useState<string | null>(null);
  const [growwSyncWarnings, setGrowwSyncWarnings] = useState<string[]>([]);
  const [zerodhaList, setZerodhaList] = useState<ZerodhaEntry[]>([]);
  // Explicit checkbox picks by rowKey; absent = verdict default (new = checked).
  const [zerodhaSelection, setZerodhaSelection] = useState<Record<string, boolean>>({});
  // Saved ledger (txns + holdings ISIN map) for the CONFIRMED owner, fetched
  // for the dedupe preview; null / stale owner => "comparing" state.
  const [zerodhaLedger, setZerodhaLedger] = useState<
    (ZerodhaLedgerForOwner & { owner: string }) | null
  >(null);
  const [zerodhaWarnings, setZerodhaWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Owner confirmation state (Phase 6A). Seeded in onPick, never in an effect.
  const [ownerMode, setOwnerMode] = useState<'existing' | 'new'>('existing');
  const [existingPick, setExistingPick] = useState('');
  const [newOwnerText, setNewOwnerText] = useState('');
  const [ownerConfirmed, setOwnerConfirmed] = useState(false);
  const prevExternalOpen = useRef(false);

  const knownOwners = existingOwners ?? [];

  useEffect(() => {
    registerOpen?.(() => fileRef.current?.click());
  }, [registerOpen]);

  // Controlled open (Part 6B): open the picker on the false → true edge only.
  useEffect(() => {
    const open = externalOpen === true;
    if (open && !prevExternalOpen.current) fileRef.current?.click();
    prevExternalOpen.current = open;
  }, [externalOpen]);

  /** Seed the target portfolio from the detected heading + existing owners. */
  function seedOwnerConfirmation(names: string[]) {
    const keys = Array.from(
      new Set(names.map((n) => ownerKey(n)).filter((k) => k !== '' && k !== 'unknown')),
    );
    const detected = keys.length === 1 ? keys[0] : null;
    const clicked =
      externalTargetOwner != null && externalTargetOwner.trim() !== ''
        ? ownerKey(externalTargetOwner)
        : null;
    const wanted = clicked ?? detected;
    const match = wanted !== null ? matchOwnerKey(knownOwners, wanted) : null;
    if (match !== null) {
      setOwnerMode('existing');
      setExistingPick(match);
    } else if (wanted !== null) {
      setOwnerMode('new');
      setNewOwnerText(wanted);
    } else {
      setOwnerMode('new');
      setNewOwnerText('');
    }
    setOwnerConfirmed(false);
  }

  async function onPick(files: File[]) {
    setBusy(true);
    setError(null);
    setDone(null);
    const db = getSupabase();
    const entries: ParsedEntry[] = [];
    const npsEntries: NpsEntry[] = [];
    const growwEntries: GrowwEntry[] = [];
    const zerodhaEntries: ZerodhaEntry[] = [];
    const failures: string[] = [];
    const fdPdfFiles: File[] = [];
    for (const f of files) {
      try {
        // FD Advice smart routing: a text-based FD advice PDF is not a
        // Holdings statement — divert it to the FD batch-import flow (the
        // parent opens FixedDepositModal's Import FD PDF(s) tab) instead of
        // failing it in the Value Research parser below.
        if (
          onFdPdfFiles &&
          (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') &&
          (await looksLikeFdAdvice(f))
        ) {
          fdPdfFiles.push(f);
          continue;
        }
        if (/\.csv$/i.test(f.name)) {
          const text = await f.text();
          // Zerodha Console "Equity Tradebook" — header-name gate FIRST (the
          // tradebook has no PRAN, so it must not fall through to the NPS check).
          if (hasZerodhaTradebookHeader(text)) {
            zerodhaEntries.push({
              fileName: f.name,
              kind: 'eq',
              parsed: parseZerodhaTradebookCsvText(text),
            });
            continue;
          }
          // Protean/NSDL CRA "NPS Transaction Statement".
          if (!isNpsCraCsv(text)) {
            throw new Error('This .csv is not an NPS Transaction Statement (no PRAN found).');
          }
          npsEntries.push({ fileName: f.name, parsed: parseNpsCraCsvText(text, f.name) });
          continue;
        }
        if (/\.(xls|xlsx)$/i.test(f.name)) {
          // Groww MF export — sniff BEFORE falling back to Value Research.
          // cellDates: true so Zerodha tradebook date cells arrive as Date
          // objects (the Groww sniff below is unaffected — Groww dates are
          // text cells; parseVrFile re-reads the file with its own options).
          const XLSX = await import('xlsx');
          const wb = XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true });
          if (isGrowwMfWorkbook(wb)) {
            growwEntries.push(parseGrowwProvisional(wb, f, knownOwners, externalTargetOwner ?? null));
            continue;
          }
          // Zerodha Console .xlsx Tradebook ("Mutual Funds" / "Equity"
          // sheets, header ~row 15 from any column, blank column A) — sniff
          // BEFORE the Value Research fallback. MF sheets parse natively
          // (fractional units, ISIN keys); Equity sheets are re-emitted as
          // CSV text for the existing parseZerodhaTradebookCsvText.
          const xlsxEntries = parseZerodhaXlsxWorkbook(wb);
          if (xlsxEntries.length > 0) {
            for (const e of xlsxEntries) {
              zerodhaEntries.push({
                fileName: `${f.name} · ${e.sheetName}`,
                kind: e.kind,
                parsed: e.parsed,
              });
            }
            continue;
          }
        }
        const parsed = await parseVrFile(f);
        const entry: ParsedEntry = { fileName: f.name, parsed };
        // Frontend dedup: compare against rows already saved for this owner.
        if (parsed.kind === 'txn') {
          entry.txnDiff = await diffTxns(db, parsed.statement);
        } else {
          entry.holdDiff = await diffHoldings(db, parsed.statement);
        }
        entries.push(entry);
      } catch (e) {
        failures.push(
          `${f.name}: ${e instanceof Error ? e.message : 'Could not parse or compare this file.'}`,
        );
      }
    }
    setParsedList(entries);
    setNpsList(npsEntries);
    setGrowwList(growwEntries);
    setZerodhaList(zerodhaEntries);
    setZerodhaSelection({});
    setZerodhaLedger(null);
    setZerodhaWarnings([]);
    const names = [
      ...entries.map((e) => e.parsed.statement.portfolio_owner),
      ...npsEntries.map((e) => e.parsed.detectedOwner),
      // Groww row-4 "Name" hint — seeds the picker; the user stays authoritative.
      ...growwEntries.map((e) => e.parsed.ownerHint),
    ].filter((n): n is string => n !== null && n !== '');
    if (names.length > 0) seedOwnerConfirmation(names);
    if (failures.length > 0) setError(failures.join(' · '));
    // Divert any FD advice PDFs to the batch-import flow (parent-owned modal).
    if (fdPdfFiles.length > 0) onFdPdfFiles?.(fdPdfFiles);
    setBusy(false);
    if (fileRef.current) fileRef.current.value = '';
  }

  async function save() {
    if (
      parsedList.length === 0 &&
      npsList.length === 0 &&
      growwList.length === 0 &&
      zerodhaList.length === 0
    )
      return;
    if (confirmedOwner === '') {
      setError('Choose the portfolio to save into (or type a new one).');
      return;
    }
    // Zerodha Tradebook needs an individual portfolio (PAN) — 'all' is the
    // Family aggregate scope and is never a save target.
    if (zerodhaList.length > 0 && confirmedOwner === 'all') {
      setError(
        'Zerodha Tradebook needs an individual portfolio owner (PAN) — Family is an aggregate view. Pick a member portfolio.',
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const db = getSupabase();
      const { data } = await db.auth.getUser();
      const userId = data.user?.id;
      if (!userId) throw new Error('Please sign in to save.');

      // Write with the user-CONFIRMED portfolio owner, not the file heading:
      // the statement is re-keyed first, then re-diffed against that owner so
      // `dedup_hash` / conflict keys all land in the confirmed portfolio.
      const owner = confirmedOwner;

      let hNew = 0;
      let hUpdated = 0;
      let hRemoved = 0;
      let tNew = 0;
      let tDup = 0;
      let npsHoldings = 0;
      let npsTxnNew = 0;
      let npsTxnDup = 0;
      let gNew = 0;
      let gVrDup = 0;
      let gGrowwDup = 0;
      const growwTouchedKeys = new Set<string>();
      const growwWarnings: string[] = [];
      let zSaved = 0;
      let zDupSkipped = 0;
      let zHoldingsNew = 0;
      let zHoldingsRecomputed = 0;
      let zMfHoldingsSynced = 0;
      const zerodhaWarningsOut: string[] = [];
      for (const entry of npsList) {
        const sum = await importNpsStatement(db, entry.parsed, owner);
        npsHoldings += sum.holdingsUpdated;
        npsTxnNew += sum.txnsInserted;
        npsTxnDup += sum.txnsSkipped;
      }
      for (const entry of parsedList) {
        if (entry.parsed.kind === 'txn') {
          const st: VrTxnStatement = { ...entry.parsed.statement, portfolio_owner: owner };
          const diff = await diffTxns(db, st);
          // Insert ONLY new rows; duplicates are skipped, never re-saved.
          if (diff.newRows.length > 0) {
            await saveTxns(db, userId, st, diff.newRows, entry.fileName);
          }
          tNew += diff.newRows.length;
          tDup += diff.duplicateCount;
        } else {
          const st: VrHoldingsStatement = { ...entry.parsed.statement, portfolio_owner: owner };
          const diff = await diffHoldings(db, st);
          // Upsert only new + updated; delete only removed positions.
          if (diff.newRows.length + diff.updatedRows.length > 0 || diff.removedKeys.length > 0) {
            await saveHoldings(db, userId, st, diff);
          }
          hNew += diff.newRows.length;
          hUpdated += diff.updatedRows.length;
          hRemoved += diff.removedKeys.length;
        }
      }

      // Groww MF: re-parse for the CONFIRMED owner (dedup_hash embeds the
      // owner slug), apply the scheme mapping, re-check the ledger as it is
      // NOW, then insert only the selected new rows.
      for (const entry of growwList) {
        const XLSX = await import('xlsx');
        const wb = XLSX.read(await entry.file.arrayBuffer(), { type: 'array' });
        const st = parseGrowwMfWorkbook(wb, owner, entry.fileName);
        const mappedRows = rehashGrowwRows(st.rows, growwEffectiveMapping);
        const existing = await fetchGrowwExistingTxns(db, owner);
        const classified = classifyGrowwRows(mappedRows, existing);
        const payload: Array<Record<string, unknown>> = [];
        classified.forEach((c, i) => {
          const rowKey = `${entry.fileName}#${i}`;
          const checked = rowKey in growwSelection ? growwSelection[rowKey] : c.verdict === 'new';
          if (c.verdict === 'exact_dup') {
            gGrowwDup += 1;
            return;
          }
          if (c.verdict === 'cross_source_dup') gVrDup += 1;
          if (!checked) return;
          gNew += 1;
          growwTouchedKeys.add(c.row.instrument_key);
          payload.push({
            user_id: userId,
            portfolio_owner: owner,
            txn_date: c.row.txn_date,
            txn_type: c.row.txn_type,
            instrument_key: c.row.instrument_key,
            asset_class: 'mf',
            name: c.row.name,
            units: c.row.units,
            price_minor: c.row.price_minor,
            amount_minor: c.row.amount_minor,
            source: 'groww_mf',
            dedup_hash: c.row.dedup_hash,
          });
        });
        if (payload.length > 0) {
          // Batch row FIRST: touched keys = this file's checked rows; created
          // keys = touched keys with no holding row yet (syncTouchedMfHoldings
          // below upserts them into existence). Holdings are re-fetched per
          // entry because the previous entry's sync may have created some.
          const existingHoldingKeys = new Set<string>();
          for (let from = 0; ; from += 1000) {
            const { data: hData, error: hErr } = await db
              .from('investment_holdings')
              .select('instrument_key')
              .eq('user_id', userId)
              .eq('portfolio_owner', owner)
              .range(from, from + 999);
            if (hErr) throw new Error(hErr.message);
            for (const h of hData ?? []) existingHoldingKeys.add(String(h.instrument_key));
            if (!hData || hData.length < 1000) break;
          }
          const fileKeys = [...new Set(payload.map((p) => String(p.instrument_key)))];
          const batchId = await createInvestmentImportBatch(db, {
            userId,
            portfolioOwner: owner,
            source: 'groww_mf',
            assetClass: 'mf',
            filename: entry.fileName,
            rowCount: payload.length,
            touchedKeys: fileKeys,
            createdHoldingKeys: fileKeys.filter((k) => !existingHoldingKeys.has(k)),
          });
          if (batchId) for (const row of payload) row.import_batch_id = batchId;
          const { error: upErr } = await db
            .from('investment_transactions')
            .upsert(payload, { onConflict: 'user_id,portfolio_owner,dedup_hash', ignoreDuplicates: true });
          if (upErr) throw new Error(upErr.message);
        }
        // Units + FIFO avg cost follow from the ledger — no VR Holdings upload
        // needed. Never deletes; preserves price/source/category columns.
        const sync = await syncTouchedMfHoldings(db, userId, owner, [...growwTouchedKeys]);
        growwWarnings.push(...sync.warnings);
      }

      // Zerodha Tradebook: re-fetch the ledger for the CONFIRMED owner and
      // re-classify (same self-healing rule as Groww), then insert only the
      // checked rows; brand-new symbols get holdings rows, existing holdings
      // get their units / avg cost recomputed from the full ledger.
      for (const entry of zerodhaList) {
        const ledger = await fetchZerodhaLedgerForOwner(db, owner);
        const classified = classifyZerodhaOrdersAgainstLedger(
          entry.parsed.orders,
          ledger.existing,
          ledger.holdingsByIsin,
        );
        const selected: ZerodhaClassifiedOrder[] = [];
        entry.parsed.orders.forEach((order, i) => {
          const rowKey = zerodhaRowKey(entry.fileName, order.order_id, i);
          const checked =
            rowKey in zerodhaSelection ? zerodhaSelection[rowKey] : classified[i].selectedByDefault;
          if (checked) selected.push(classified[i]);
        });
        zDupSkipped += entry.parsed.orders.length - selected.length;
        if (selected.length === 0) continue;
        if (entry.kind === 'mf') {
          // MF: asset_class 'mf', ISIN instrument_key, fractional units;
          // holdings follow the Groww pattern (syncTouchedMfHoldings).
          const sum = await importZerodhaMfOrders(
            db,
            userId,
            owner,
            selected,
            ledger.holdingKeys,
            entry.fileName,
          );
          zSaved += sum.txnsInserted;
          zMfHoldingsSynced += sum.holdingsSynced;
          zerodhaWarningsOut.push(...sum.warnings);
          continue;
        }
        const sum = await importZerodhaTradebook(
          db,
          userId,
          owner,
          selected,
          ledger.holdingKeys,
          entry.fileName,
        );
        zSaved += sum.txnsInserted;
        zHoldingsNew += sum.holdingsInserted;
        zHoldingsRecomputed += sum.holdingsRecomputed;
        zerodhaWarningsOut.push(...sum.warnings);
      }

      const parts: string[] = [];
      if (hNew + hUpdated + hRemoved > 0) {
        parts.push(`Holdings: ${hNew} new, ${hUpdated} updated, ${hRemoved} removed`);
      }
      if (tNew > 0 || tDup > 0) {
        parts.push(`Transactions: ${tNew} new, ${tDup} duplicates skipped`);
      }
      if (npsHoldings > 0 || npsTxnNew > 0 || npsTxnDup > 0) {
        parts.push(
          `NPS: ${npsHoldings} holdings updated, ${npsTxnNew} new, ${npsTxnDup} duplicates skipped`,
        );
      }
      if (gNew + gVrDup + gGrowwDup > 0) {
        parts.push(
          `Groww MF: ${gNew} new, ${gVrDup} already in VR, ${gGrowwDup} duplicates skipped`,
        );
      }
      if (zSaved + zDupSkipped > 0) {
        parts.push(
          `Zerodha: ${zSaved} new orders, ${zDupSkipped} duplicates skipped${
            zHoldingsNew > 0 ? `, ${zHoldingsNew} new holdings` : ''
          }${zHoldingsRecomputed > 0 ? `, ${zHoldingsRecomputed} holdings recomputed` : ''}${
            zMfHoldingsSynced > 0 ? `, ${zMfHoldingsSynced} MF holdings synced` : ''
          }`,
        );
      }
      const fileCount =
        parsedList.length + npsList.length + growwList.length + zerodhaList.length;
      setDone(
        parts.length > 0
          ? `${parts.join(' · ')} → ${labelOf(owner)}${fileCount > 1 ? ` (${fileCount} files)` : ''}`
          : `Already up to date — nothing to save (${labelOf(owner)}).`,
      );
      setParsedList([]);
      setNpsList([]);
      setGrowwList([]);
      setZerodhaList([]);
      setGrowwMapping({});
      setGrowwSelection({});
      setZerodhaSelection({});
      setZerodhaLedger(null);
      setGrowwSyncWarnings(growwWarnings);
      setZerodhaWarnings(zerodhaWarningsOut);
      onSaved();
      onImportSuccess?.(owner);
      onExternalClose?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed.');
    } finally {
      setBusy(false);
    }
  }

  async function saveTxns(
    db: ReturnType<typeof getSupabase>,
    userId: string,
    st: VrTxnStatement,
    rows: VrTxnRow[],
    filename: string,
  ) {
    // Batch asset class: the DB CHECK allows stock/mf/nps/mixed only — an
    // sgb-only or multi-class file is recorded as 'mixed'.
    const classes = [...new Set(rows.map((r) => r.asset_class))];
    const batchAssetClass:
      | 'stock'
      | 'mf'
      | 'nps'
      | 'mixed' =
      classes.length === 1 &&
      (classes[0] === 'stock' || classes[0] === 'mf' || classes[0] === 'nps')
        ? classes[0]
        : 'mixed';
    // VR transaction uploads never create holdings (saveHoldings is the VR
    // Holdings path), so created_holding_keys stays empty.
    const batchId = await createInvestmentImportBatch(db, {
      userId,
      portfolioOwner: st.portfolio_owner,
      source: 'value_research',
      assetClass: batchAssetClass,
      filename,
      rowCount: rows.length,
      touchedKeys: [...new Set(rows.map((r) => r.instrument_key))],
      createdHoldingKeys: [],
    });

    const payload = rows.map((r) => ({
      user_id: userId,
      portfolio_owner: st.portfolio_owner,
      txn_date: r.txn_date,
      txn_type: r.txn_type,
      instrument_key: r.instrument_key,
      asset_class: r.asset_class,
      name: r.name,
      units: r.units,
      price_minor: r.price_minor,
      amount_minor: r.amount_minor,
      source: 'vr_history',
      external_ref: r.folio ?? r.demat,
      dedup_hash: r.dedup_hash,
      ...(batchId ? { import_batch_id: batchId } : {}),
    }));

    // ignoreDuplicates kept as a safety net on top of the frontend partition.
    const { error: upErr } = await db
      .from('investment_transactions')
      .upsert(payload, { onConflict: 'user_id,portfolio_owner,dedup_hash', ignoreDuplicates: true });
    if (upErr) throw new Error(upErr.message);
  }

  async function saveHoldings(
    db: ReturnType<typeof getSupabase>,
    userId: string,
    st: VrHoldingsStatement,
    diff: HoldDiff,
  ) {
    const now = new Date().toISOString();
    const rows = [...diff.newRows, ...diff.updatedRows].map((r) => ({
      user_id: userId,
      portfolio_owner: st.portfolio_owner,
      instrument_key: r.instrument_key,
      asset_class: r.asset_class,
      name: r.name,
      folio: r.folio,
      symbol: r.symbol,
      category: r.category,
      units: r.units,
      avg_cost_minor: r.avg_cost_minor,
      purchase_cost_minor: r.purchase_cost_minor,
      holdings_as_of_date: st.as_of_date,
      price_minor: r.price_minor,
      price_as_of: st.as_of_date,
      price_source: 'vr_snapshot',
      source: 'vr_holdings',
      updated_at: now,
    }));

    if (rows.length > 0) {
      const { error: upErr } = await db
        .from('investment_holdings')
        .upsert(rows, { onConflict: 'user_id,portfolio_owner,instrument_key' });
      if (upErr) throw new Error(upErr.message);
    }

    // Remove ONLY positions the diff found fully exited for this owner, and
    // ONLY asset classes present in THIS uploaded file (Phase 7B-1): an NPS-only
    // upload must never delete mf/stock/sgb rows, and vice versa.
    if (diff.removedKeys.length > 0) {
      const uploadedAssetClasses = Array.from(new Set(st.rows.map((r) => r.asset_class)));
      const { error: delErr } = await db
        .from('investment_holdings')
        .delete()
        .eq('portfolio_owner', st.portfolio_owner)
        .in('asset_class', uploadedAssetClasses)
        .in('instrument_key', diff.removedKeys);
      if (delErr) throw new Error(delErr.message);
    }
  }

  const hasFiles =
    parsedList.length > 0 || npsList.length > 0 || growwList.length > 0 || zerodhaList.length > 0;
  const fileCount =
    parsedList.length + npsList.length + growwList.length + zerodhaList.length;

  // --- Phase 6A: detected heading, mismatch guard, confirmed owner ---------
  // Phase 7B: a CRA subscriber name is a full printed name, so it is resolved
  // onto the saved portfolio slug before any heading comparison.
  const parsedOwnerKeys = [
    ...parsedList.map((e) => ownerKey(e.parsed.statement.portfolio_owner)),
    ...npsList.map((e) => ownerKey(e.parsed.detectedOwner)),
    // Groww row-4 hint: a display name, resolved like the others below.
    ...growwList.map((e) => ownerKey(e.parsed.ownerHint)),
  ]
    .map((k) => {
      const m = matchOwnerKey(knownOwners, k);
      return m !== null ? ownerKey(m) : k;
    })
    .filter((k) => k !== '');
  const headingsDisagree = parsedOwnerKeys.length > 1 && new Set(parsedOwnerKeys).size > 1;
  const detectedKey =
    parsedOwnerKeys.length > 0 && new Set(parsedOwnerKeys).size === 1 && parsedOwnerKeys[0] !== 'unknown'
      ? parsedOwnerKeys[0]
      : null;
  const detectedLabel = detectedKey !== null ? labelOf(detectedKey) : null;
  const clickedKey =
    externalTargetOwner != null && externalTargetOwner.trim() !== ''
      ? ownerKey(externalTargetOwner)
      : null;
  const clickedLabel = clickedKey !== null ? labelOf(clickedKey) : null;
  const confirmedOwner = ownerMode === 'existing' ? ownerKey(existingPick) : ownerKey(newOwnerText);
  // Amber guard: the clicked owner card differs from the file's own heading.
  const targetMismatch =
    clickedKey !== null && detectedKey !== null && clickedKey !== confirmedOwner;
  // Unknown heading, or files disagreeing: the user must confirm explicitly.
  const needsExplicitConfirm = hasFiles && (headingsDisagree || detectedKey === null);
  // Zerodha Tradebook: an individual portfolio owner (PAN) is required — 'all'
  // is the Family aggregate scope, never a save target.
  const zerodhaNeedsIndividualOwner = zerodhaList.length > 0 && confirmedOwner === 'all';
  const canSave =
    !busy &&
    confirmedOwner !== '' &&
    (!needsExplicitConfirm || ownerConfirmed) &&
    !zerodhaNeedsIndividualOwner;

  // --- Groww MF preview -----------------------------------------------------
  // Reference data (MF holdings + saved txns) for the CONFIRMED owner only —
  // a mid-switch render must never show the previous owner's dropdown data.
  // Plain derivations (not useMemo): the React-Compiler lint rejects manual
  // memoization here, and Groww exports are small enough to recompute per
  // render — which is exactly what keeps classifyGrowwRows accurate when the
  // user changes a scheme mapping.
  const growwHoldingsForOwner = growwDataOwner === confirmedOwner ? growwHoldings : [];
  const growwExistingForOwner = growwDataOwner === confirmedOwner ? growwExisting : [];
  const growwComparing = growwList.length > 0 && growwDataOwner !== confirmedOwner;

  useEffect(() => {
    if (growwList.length === 0 || confirmedOwner === '') return;
    let cancelled = false;
    void (async () => {
      try {
        const db = getSupabase();
        const owner = confirmedOwner;
        const [holdings, txns] = await Promise.all([
          fetchMfHoldings(db, owner),
          fetchGrowwExistingTxns(db, owner),
        ]);
        if (cancelled) return;
        setGrowwHoldings(holdings);
        setGrowwExisting(txns);
        setGrowwDataOwner(owner);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Could not load existing MF data for comparison.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [growwList, confirmedOwner]);

  // --- Zerodha Tradebook preview -------------------------------------------
  // Saved ledger (txns + holdings ISIN map) for the CONFIRMED owner only —
  // same stale-owner guard as the Groww reference data above.
  useEffect(() => {
    if (zerodhaList.length === 0 || confirmedOwner === '') return;
    let cancelled = false;
    void (async () => {
      try {
        const db = getSupabase();
        const owner = confirmedOwner;
        const ledger = await fetchZerodhaLedgerForOwner(db, owner);
        if (cancelled) return;
        setZerodhaLedger({ ...ledger, owner });
      } catch (e) {
        if (!cancelled) {
          setError(
            e instanceof Error ? e.message : 'Could not load existing Zerodha comparison data.',
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [zerodhaList, confirmedOwner]);

  const zerodhaLedgerForOwner =
    zerodhaLedger !== null && zerodhaLedger.owner === confirmedOwner ? zerodhaLedger : null;
  const zerodhaComparing = zerodhaList.length > 0 && zerodhaLedgerForOwner === null;

  // Classify every consolidated order against the saved ledger with plain
  // per-render derivations (the React-Compiler lint rejects manual memoization
  // here — same rule as the Groww preview above).
  const zerodhaClassified: ZerodhaClassifiedOrder[] = [];
  const zerodhaRowKeys: string[] = [];
  // Per-entry row ranges, recomputed every render from the CURRENT zerodhaList
  // (same pattern as growwRowRanges above).
  const zerodhaRowRanges: Array<{ start: number; end: number }> = [];
  for (const entry of zerodhaList) {
    const start = zerodhaRowKeys.length;
    entry.parsed.orders.forEach((order, i) => {
      zerodhaRowKeys.push(zerodhaRowKey(entry.fileName, order.order_id, i));
    });
    zerodhaClassified.push(
      ...classifyZerodhaOrdersAgainstLedger(
        entry.parsed.orders,
        zerodhaLedgerForOwner?.existing ?? [],
        zerodhaLedgerForOwner?.holdingsByIsin ?? new Map(),
      ),
    );
    zerodhaRowRanges.push({ start, end: zerodhaRowKeys.length });
  }

  /** Verdict default: new rows checked; duplicate rows unchecked. */
  const zerodhaIsChecked = (rowKey: string, c: ZerodhaClassifiedOrder): boolean =>
    rowKey in zerodhaSelection ? zerodhaSelection[rowKey] : c.selectedByDefault;

  const zerodhaSelectedCount = zerodhaClassified.filter((c, i) =>
    zerodhaIsChecked(zerodhaRowKeys[i], c),
  ).length;
  const zerodhaNewCount = zerodhaClassified.filter((c) => c.status === 'new').length;
  const zerodhaDupExact = zerodhaClassified.filter((c) => c.status === 'duplicate_exact').length;
  const zerodhaDupCross = zerodhaClassified.filter((c) => c.status === 'duplicate_cross_source').length;
  const zerodhaPartialFills = zerodhaList.reduce((sum, e) => sum + e.parsed.stats.partialFillOrders, 0);
  const zerodhaInFileDups = zerodhaList.reduce(
    (sum, e) => sum + e.parsed.stats.inFileDuplicateTrades,
    0,
  );
  const zerodhaUpToDate =
    zerodhaList.length > 0 && zerodhaClassified.length > 0 && zerodhaSelectedCount === 0;

  // Unique scheme names across the picked Groww files (the mapper rows).
  const growwSchemes = Array.from(
    new Set(growwList.flatMap((e) => e.parsed.rows.map((r) => r.name))),
  );
  // Auto-match per scheme (Jaccard token match); '' = no confident match.
  const growwAutoMatch: Record<string, string> = {};
  for (const s of growwSchemes) growwAutoMatch[s] = matchGrowwScheme(s, growwHoldingsForOwner) ?? '';
  // Effective mapping: explicit user choice wins, else auto-match, else new.
  const growwEffectiveMapping: Record<string, string> = {};
  for (const s of growwSchemes) growwEffectiveMapping[s] = growwMapping[s] ?? growwAutoMatch[s] ?? '';

  // Classify every parsed row against the saved ledger using EXACTLY the
  // same hashing pipeline as save(): override the parse-time provisional
  // owner with the CONFIRMED owner, apply the scheme mapping and recompute
  // dedup_hash via rehashGrowwRows (per file, so occurrence indices match
  // save()'s per-entry rehash), then classify. Hashing the parse-time rows
  // instead would make Layer 1 miss the saved groww_mf row (its hash embeds
  // the confirmed owner + mapped key) and Layer 2 skip it (groww sources are
  // excluded) — an already-imported row would then show as New on re-upload.
  const growwFlat: Array<{ rowKey: string; fileName: string; row: GrowwMfRow }> = [];
  // Per-entry row ranges, recomputed every render from the CURRENT growwList.
  const growwRowRanges: Array<{ start: number; end: number }> = [];
  const growwVerdicts: Array<{ verdict: GrowwDedupeVerdict; matchedSource?: string }> = [];
  growwList.forEach((entry) => {
    const start = growwFlat.length;
    // save() re-parses with the confirmed owner; the dedup_hash embeds the
    // owner slug, so the preview must hash against the same owner. While no
    // owner is confirmed the existing set is empty anyway (all rows = new).
    const ownerRows =
      confirmedOwner === ''
        ? entry.parsed.rows
        : entry.parsed.rows.map((row) =>
            row.portfolio_owner === confirmedOwner
              ? row
              : { ...row, portfolio_owner: confirmedOwner },
          );
    const mappedRows = rehashGrowwRows(ownerRows, growwEffectiveMapping);
    const classified = classifyGrowwRows(mappedRows, growwExistingForOwner);
    entry.parsed.rows.forEach((_, rowIdx) => {
      growwFlat.push({
        rowKey: `${entry.fileName}#${rowIdx}`,
        fileName: entry.fileName,
        row: mappedRows[rowIdx],
      });
      growwVerdicts.push(classified[rowIdx]);
    });
    growwRowRanges.push({ start, end: growwFlat.length });
  });
  const growwRowViews: GrowwRowView[] = growwFlat.map((f, i) => ({
    ...f,
    verdict: growwVerdicts[i].verdict,
    matchedSource: growwVerdicts[i].matchedSource,
  }));

  /** Verdict default: new rows checked; VR/duplicate rows unchecked. */
  const growwIsChecked = (rowKey: string, verdict: GrowwDedupeVerdict): boolean =>
    rowKey in growwSelection ? growwSelection[rowKey] : verdict === 'new';

  const growwSelectedCount = growwRowViews.filter(
    (v) => v.verdict !== 'exact_dup' && growwIsChecked(v.rowKey, v.verdict),
  ).length;

  const growwUpToDate =
    growwList.length > 0 && growwRowViews.length > 0 && growwSelectedCount === 0;
  const allUpToDate =
    (parsedList.length + growwList.length + zerodhaList.length) > 0 &&
    parsedList.every((entry) => entryUpToDate(entry)) &&
    growwUpToDate &&
    zerodhaUpToDate;

  /** 1-click "Switch target to <DetectedOwner>" (manual override stays free). */
  function switchTargetToDetected() {
    if (detectedKey === null) return;
    const match = matchOwnerKey(knownOwners, detectedKey);
    if (match !== null) {
      setOwnerMode('existing');
      setExistingPick(match);
    } else {
      setOwnerMode('new');
      setNewOwnerText(detectedKey);
    }
    setOwnerConfirmed(true);
  }

  function cancel() {
    setParsedList([]);
    setNpsList([]);
    setGrowwList([]);
    setZerodhaList([]);
    setGrowwMapping({});
    setGrowwSelection({});
    setZerodhaSelection({});
    setZerodhaLedger(null);
    setGrowwSyncWarnings([]);
    setZerodhaWarnings([]);
    setError(null);
    setDone(null);
    setOwnerConfirmed(false);
    onExternalClose?.();
    if (fileRef.current) fileRef.current.value = '';
  }

  function removeAt(idx: number) {
    setParsedList((list) => list.filter((_, i) => i !== idx));
  }

  function removeNpsAt(idx: number) {
    setNpsList((list) => list.filter((_, i) => i !== idx));
  }

  function removeGrowwAt(idx: number) {
    setGrowwList((list) => list.filter((_, i) => i !== idx));
  }

  function removeZerodhaAt(idx: number) {
    setZerodhaList((list) => list.filter((_, i) => i !== idx));
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={`${btn('primary')} focus:ring-2 focus:ring-blue-400/60 focus:outline-none`}
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          {busy ? 'Working…' : 'Upload Statements (.xls, .csv)'}
        </button>
        <p className="text-xs text-slate-400">
          Value Research Holdings Statement &amp; Transaction History (.xls), the
          Protean CRA NPS Transaction Statement (.csv), Zerodha Console Tradebook
          exports (Equity .csv, or Mutual Funds / Equity .xlsx), a Groww Mutual
          Fund Transactions export (.xlsx), or a bank FD Advice PDF (.pdf) — FD
          files open the Fixed Deposit batch import
        </p>
        <input
          ref={fileRef}
          type="file"
          accept=".xls,.xlsx,.csv,.pdf"
          multiple
          className="sr-only"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) void onPick(files);
          }}
        />
      </div>

      {error ? <Banner kind="error">{error}</Banner> : null}
      {done ? <Banner kind="success">{done}</Banner> : null}
      {growwSyncWarnings.length > 0 ? <Warnings warnings={growwSyncWarnings} /> : null}
      {zerodhaWarnings.length > 0 ? <Warnings warnings={zerodhaWarnings} /> : null}

      {/* Phase 2 rollback UI: last 5 active investment imports. A <details>
          (not a div), so the parent's `[&>div>div:first-child]:hidden` rule
          that hides the redundant trigger row never touches it. Hidden on
          /investments via hideRecentImports — the Accounts card no longer
          shows the bar; the batch-undo panel lives on /investments/import. */}
      {hideRecentImports ? null : (
        <RecentInvestmentImports onSaved={onSaved} onImportSuccess={onImportSuccess} />
      )}

      {hasFiles ? (
        <div className="surface-panel rounded-2xl p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-gray-100">Review before saving</h3>
              <p className="text-xs text-slate-400">
                {fileCount} file{fileCount > 1 ? 's' : ''} ready
              </p>
            </div>
            {allUpToDate ? (
              <button
                type="button"
                className={`${btn('primary')} focus:ring-2 focus:ring-blue-400/60 focus:outline-none`}
                disabled
              >
                Already up to date
              </button>
            ) : (
              <button
                type="button"
                className={`${btn('primary')} focus:ring-2 focus:ring-blue-400/60 focus:outline-none`}
                disabled={!canSave}
                title={confirmedOwner === '' ? 'Confirm the portfolio first' : undefined}
                onClick={() => void save()}
              >
                {busy
                  ? 'Saving…'
                  : confirmedOwner === ''
                    ? 'Confirm portfolio to save'
                    : fileCount > 1
                      ? `Save All into ${labelOf(confirmedOwner)} (${fileCount} files)`
                      : `Save into ${labelOf(confirmedOwner)}`}
              </button>
            )}
            <button
              type="button"
              className={`${btn('neutral')} focus:ring-2 focus:ring-blue-400/60 focus:outline-none`}
              disabled={busy}
              onClick={cancel}
            >
              Cancel
            </button>
          </div>
          {allUpToDate ? (
            <Banner kind="info">
              {parsedList.map((entry, idx) => {
                const note = upToDateNote(entry);
                return note ? (
                  <p key={`${entry.fileName}-${idx}`} className="text-xs">• {note}</p>
                ) : null;
              })}
              {growwList.map((entry, idx) => (
                <p key={`${entry.fileName}-${idx}`} className="text-xs">
                  • Already up to date — all {entry.parsed.rows.length} Groww MF
                  transactions already imported. {entry.fileName}
                </p>
              ))}
              {zerodhaList.map((entry, idx) => (
                <p key={`${entry.fileName}-${idx}`} className="text-xs">
                  • Already up to date — all {entry.parsed.orders.length} Zerodha orders already
                  imported. {entry.fileName}
                </p>
              ))}
            </Banner>
          ) : null}

          {targetMismatch && detectedLabel !== null ? (
            <div className="mb-3">
              <AmberBanner>
                <p>
                  File heading says &quot;{detectedLabel}&quot;, but you clicked Upload on
                  &quot;{clickedLabel}&quot;.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={`${btn('neutral')} focus:ring-2 focus:ring-blue-400/60 focus:outline-none`}
                    disabled={busy}
                    onClick={switchTargetToDetected}
                  >
                    Switch target to {detectedLabel}
                  </button>
                  <span className="text-xs text-amber-300">
                    Keep the manual choice below if this is intentional.
                  </span>
                </div>
              </AmberBanner>
            </div>
          ) : null}

          {headingsDisagree ? (
            <div className="mb-3">
              <AmberBanner>
                <p>The selected files disagree on the portfolio owner:</p>
                <ul className="mt-1 space-y-0.5 text-xs">
                  {parsedList.map((entry, idx) => (
                    <li key={`${entry.fileName}-${idx}`}>
                      • {entry.fileName} — heading &quot;
                      {labelOf(ownerKey(entry.parsed.statement.portfolio_owner))}&quot;
                    </li>
                  ))}
                  {growwList
                    .filter((e) => ownerKey(e.parsed.ownerHint) !== '')
                    .map((entry, idx) => (
                      <li key={`${entry.fileName}-${idx}`}>
                        • {entry.fileName} — heading &quot;
                        {labelOf(ownerKey(entry.parsed.ownerHint))}&quot;
                      </li>
                    ))}
                </ul>
                <p className="mt-2 text-xs">Confirm one portfolio below to import all files into it.</p>
              </AmberBanner>
            </div>
          ) : null}

          <fieldset className="mb-3 rounded-xl border border-slate-700/80 p-3">
            <legend className="px-1 text-xs font-semibold text-gray-100">Confirm the portfolio</legend>
            <p className="text-xs text-slate-400">
              {detectedLabel !== null ? (
                <>
                  Detected{' '}
                  <span className="font-semibold text-gray-100">&quot;{detectedLabel}&quot;</span>
                  {' '}
                  {parsedList.length === 0 && npsList.length > 0
                    ? 'from the CRA statement Subscriber Name (matched to the saved portfolio).'
                    : 'from file heading.'}
                </>
              ) : (
                <>No owner heading found in these files — choose the portfolio manually.</>
              )}
            </p>
            <div role="group" aria-label="Target portfolio" className="mt-2 space-y-1">
              <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-gray-200">
                <input
                  type="radio"
                  name="holdings-upload-target"
                  className="accent-blue-500 focus:ring-2 focus:ring-blue-400/60 focus:outline-none"
                  checked={ownerMode === 'existing'}
                  onChange={() => {
                    setOwnerMode('existing');
                    setOwnerConfirmed(true);
                  }}
                />
                Add to an existing portfolio
              </label>
              {ownerMode === 'existing' ? (
                <div className="pb-2 pl-6">
                  <select
                    aria-label="Existing portfolio"
                    className={`${inputCls} min-h-10 focus:ring-2 focus:ring-blue-400/60`}
                    value={existingPick}
                    disabled={knownOwners.length === 0 || busy}
                    onChange={(e) => {
                      setExistingPick(e.target.value);
                      setOwnerConfirmed(true);
                    }}
                  >
                    <option value="">Choose an existing portfolio…</option>
                    {knownOwners.map((o) => (
                      <option key={o} value={o}>
                        {labelOf(ownerKey(o))}
                      </option>
                    ))}
                  </select>
                  {knownOwners.length === 0 ? (
                    <p className="mt-1 text-xs text-slate-400">No saved portfolios found yet.</p>
                  ) : null}
                </div>
              ) : null}
              <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-gray-200">
                <input
                  type="radio"
                  name="holdings-upload-target"
                  className="accent-blue-500 focus:ring-2 focus:ring-blue-400/60 focus:outline-none"
                  checked={ownerMode === 'new'}
                  onChange={() => {
                    setOwnerMode('new');
                    setOwnerConfirmed(true);
                  }}
                />
                Create a new portfolio
              </label>
              {ownerMode === 'new' ? (
                <div className="pb-2 pl-6">
                  <input
                    type="text"
                    aria-label="New portfolio name"
                    className={`${inputCls} min-h-10 focus:ring-2 focus:ring-blue-400/60`}
                    value={newOwnerText}
                    placeholder="Portfolio owner name"
                    onChange={(e) => {
                      setNewOwnerText(e.target.value);
                      setOwnerConfirmed(true);
                    }}
                  />
                  <p className="mt-1 text-xs text-slate-400">
                    Saved as the portfolio key{' '}
                    <span className="tabular text-gray-200">{ownerKey(newOwnerText) || '—'}</span>
                    {' '}— matched case-insensitively so &quot;Ashokrao&quot; and
                    &quot;ashokrao&quot; never split.
                  </p>
                </div>
              ) : null}
            </div>
            {confirmedOwner !== '' ? (
              <p className="mt-2 text-xs text-slate-400">
                Importing into{' '}
                <span className="font-semibold text-gray-100">{labelOf(confirmedOwner)}</span>
                {' '}— holdings and transactions.
              </p>
            ) : null}
            {zerodhaNeedsIndividualOwner ? (
              <div className="mt-2">
                <AmberBanner>
                  <p>
                    Zerodha Tradebook needs an individual portfolio owner (PAN) —
                    &quot;Family&quot; is an aggregate view, not a save target. Choose a
                    member portfolio above, or type the account holder&apos;s name.
                  </p>
                </AmberBanner>
              </div>
            ) : null}
          </fieldset>
          <ul className="space-y-2">
            {parsedList.map((entry, idx) => (
              <li key={`${entry.fileName}-${idx}`} className="flex items-center gap-2 text-xs text-gray-200">
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    entryUpToDate(entry) ? 'bg-slate-400' : 'bg-emerald-400'
                  }`}
                />
                <span className="min-w-0 flex-1">
                  {entry.parsed.kind === 'holdings'
                    ? `Holdings Statement — ${labelOf(entry.parsed.statement.portfolio_owner)} · ${entry.parsed.statement.rows.length} holdings · ${entry.fileName}${diffSummaryOf(entry) ? ` · ${diffSummaryOf(entry)}` : ''}`
                    : `Transaction History — ${labelOf(entry.parsed.statement.portfolio_owner)} · ${entry.parsed.statement.rows.length} rows · ${entry.fileName}${diffSummaryOf(entry) ? ` · ${diffSummaryOf(entry)}` : ''}`}
                </span>
                {parsedList.length > 1 ? (
                  <button
                    type="button"
                    className="min-h-10 shrink-0 rounded-lg px-2 text-xs text-slate-400 transition-colors hover:text-gray-200 focus:ring-2 focus:ring-blue-400/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={`Remove ${entry.fileName}`}
                    disabled={busy}
                    onClick={() => removeAt(idx)}
                  >
                    ✕
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {npsList.length > 0 ? (
            <ul className="mt-2 space-y-2">
              {npsList.map((entry, idx) => (
                <li key={`${entry.fileName}-${idx}`} className="flex items-center gap-2 text-xs text-gray-200">
                  <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                  <span className="min-w-0 flex-1">
                    {`NPS (CRA) Statement — ${entryName(entry.parsed.detectedOwner)} · ${entry.parsed.schemeSummaries.length} schemes · ${entry.parsed.transactions.length} transactions · ${entry.fileName}`}
                  </span>
                  {npsList.length > 1 ? (
                    <button
                      type="button"
                      className="min-h-10 shrink-0 rounded-lg px-2 text-xs text-slate-400 transition-colors hover:text-gray-200 focus:ring-2 focus:ring-blue-400/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                      aria-label={`Remove ${entry.fileName}`}
                      disabled={busy}
                      onClick={() => removeNpsAt(idx)}
                    >
                      ✕
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {growwList.length > 0 ? (
            <ul className="mt-2 space-y-2">
              {growwList.map((entry, idx) => {
                const range = growwRowRanges[idx] ?? { start: 0, end: 0 };
                const entryViews = growwRowViews.slice(range.start, range.end);
                const fresh = entryViews.filter((v) => v.verdict === 'new').length;
                const vrDup = entryViews.filter((v) => v.verdict === 'cross_source_dup').length;
                const dup = entryViews.length - fresh - vrDup;
                return (
                  <li key={`${entry.fileName}-${idx}`} className="flex items-center gap-2 text-xs text-gray-200">
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 shrink-0 rounded-full ${fresh > 0 ? 'bg-emerald-400' : 'bg-slate-400'}`}
                    />
                    <span className="min-w-0 flex-1">
                      {`Groww MF Transactions — ${labelOf(confirmedOwner)} · ${entry.parsed.rows.length} rows · ${entry.fileName} · ${fresh} new · ${vrDup} already in VR · ${dup} duplicate`}
                    </span>
                    {growwList.length > 1 ? (
                      <button
                        type="button"
                        className="min-h-10 shrink-0 rounded-lg px-2 text-xs text-slate-400 transition-colors hover:text-gray-200 focus:ring-2 focus:ring-blue-400/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label={`Remove ${entry.fileName}`}
                        disabled={busy}
                        onClick={() => removeGrowwAt(idx)}
                      >
                        ✕
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {zerodhaList.length > 0 ? (
            <ul className="mt-2 space-y-2">
              {zerodhaList.map((entry, idx) => {
                const range = zerodhaRowRanges[idx] ?? { start: 0, end: 0 };
                const entryClassified = zerodhaClassified.slice(range.start, range.end);
                const fresh = entryClassified.filter((c) => c.status === 'new').length;
                const dups = entryClassified.length - fresh;
                return (
                  <li key={`${entry.fileName}-${idx}`} className="flex items-center gap-2 text-xs text-gray-200">
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 shrink-0 rounded-full ${fresh > 0 ? 'bg-emerald-400' : 'bg-slate-400'}`}
                    />
                    <span className="min-w-0 flex-1">
                      {`${entry.kind === 'mf' ? 'Zerodha Mutual Fund Tradebook' : 'Zerodha Equity Tradebook'} — ${labelOf(confirmedOwner)} · ${entry.parsed.orders.length} orders · ${entry.fileName} · ${fresh} new · ${dups} already in ledger${
                        entry.parsed.stats.partialFillOrders > 0
                          ? ` · ${entry.parsed.stats.partialFillOrders} partial fills consolidated`
                          : ''
                      }`}
                    </span>
                    {zerodhaList.length > 1 ? (
                      <button
                        type="button"
                        className="min-h-10 shrink-0 rounded-lg px-2 text-xs text-slate-400 transition-colors hover:text-gray-200 focus:ring-2 focus:ring-blue-400/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label={`Remove ${entry.fileName}`}
                        disabled={busy}
                        onClick={() => removeZerodhaAt(idx)}
                      >
                        ✕
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}

      {npsList.map((entry, idx) => (
        <NpsPreview key={`${entry.fileName}-${idx}`} st={entry.parsed} />
      ))}

      {parsedList.map((entry, idx) =>
        entry.parsed.kind === 'holdings' ? (
          <HoldingsPreview key={`${entry.fileName}-${idx}`} st={entry.parsed.statement} diff={entry.holdDiff} />
        ) : (
          <TxnPreview key={`${entry.fileName}-${idx}`} st={entry.parsed.statement} diff={entry.txnDiff} />
        ),
      )}

      {growwList.map((entry, idx) => (
        <GrowwPreview
          key={`${entry.fileName}-${idx}`}
          fileName={entry.fileName}
          rows={growwRowViews.slice(
            (growwRowRanges[idx] ?? { start: 0, end: 0 }).start,
            (growwRowRanges[idx] ?? { start: 0, end: 0 }).end,
          )}
          schemes={Array.from(new Set(entry.parsed.rows.map((r) => r.name)))}
          holdings={growwHoldingsForOwner}
          mapping={growwEffectiveMapping}
          ownerLabel={labelOf(confirmedOwner)}
          comparing={growwComparing}
          onMappingChange={(scheme, instrumentKey) =>
            setGrowwMapping((prev) => ({ ...prev, [scheme]: instrumentKey }))
          }
          isRowChecked={growwIsChecked}
          onToggleRow={(rowKey, checked) =>
            setGrowwSelection((prev) => ({ ...prev, [rowKey]: checked }))
          }
        />
      ))}

      {zerodhaList.length > 0 ? (
        <ZerodhaPreview
          fileName={zerodhaList.length === 1 ? zerodhaList[0].fileName : `${zerodhaList.length} files`}
          ownerLabel={labelOf(confirmedOwner)}
          comparing={zerodhaComparing}
          selectedCount={zerodhaSelectedCount}
          newCount={zerodhaNewCount}
          dupExact={zerodhaDupExact}
          dupCross={zerodhaDupCross}
          partialFills={zerodhaPartialFills}
          inFileDuplicates={zerodhaInFileDups}
          rows={zerodhaClassified.map((c, i) => ({ rowKey: zerodhaRowKeys[i], c }))}
          warnings={zerodhaList.flatMap((e) => e.parsed.warnings)}
          isRowChecked={zerodhaIsChecked}
          onToggleRow={(rowKey, checked) =>
            setZerodhaSelection((prev) => ({ ...prev, [rowKey]: checked }))
          }
        />
      ) : null}
    </div>
  );
}

/** CRA subscriber names carry middle initials; show the saved slug when matched. */
function entryName(detected: string): string {
  const key = ownerKey(detected);
  return key === '' ? detected : labelOf(key);
}

function NpsPreview({ st }: { st: NpsCraStatement }) {
  return (
    <div className="surface-panel rounded-2xl p-4">
      <div className="mb-3">
        <h3 className="text-sm font-semibold text-gray-100">NPS (CRA) Statement details</h3>
        <p className="text-xs text-gray-500">
          {st.fileName} · Subscriber: {entryName(st.detectedOwner)} · As of: {st.as_of_date ?? 'unknown'}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label="Subscriber" value={st.detectedOwner || 'unknown'} />
        <Kpi label="PRAN" value={st.pran ?? 'unknown'} />
        <Kpi label="Schemes" value={String(st.schemeSummaries.length)} />
        <Kpi label="Transactions" value={String(st.transactions.length)} />
      </div>
      {st.warnings.length > 0 ? (
        <Warnings warnings={st.warnings} />
      ) : null}
    </div>
  );
}

function HoldingsPreview({ st, diff }: { st: VrHoldingsStatement; diff?: HoldDiff }) {
  const counts = (['mf', 'stock', 'sgb'] as VrAssetClass[])
    .map((c) => ({ asset_class: c, count: st.rows.filter((r) => r.asset_class === c).length }))
    .filter((x) => x.count > 0);

  return (
    <div className="surface-panel rounded-2xl p-4">
      <div className="mb-3">
        <div>
          <h3 className="text-sm font-semibold text-gray-100">Holdings Statement details</h3>
          <p className="text-xs text-gray-500">
            {st.fileName} · Owner: {labelOf(st.portfolio_owner)} · As of:{' '}
            {st.as_of_date ?? 'unknown'}
          </p>
        </div>
      </div>

      {diff ? (
        <div className="mb-3 flex flex-wrap items-center gap-2" aria-label="Holdings diff">
          <Badge text={`${diff.newRows.length} new`} tone="new" />
          <Badge text={`${diff.updatedRows.length} updated`} tone="warn" />
          <Badge text={`${diff.unchangedCount} unchanged`} tone="muted" />
          <Badge text={`${diff.removedKeys.length} removed`} tone="muted" />
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {counts.map((c) => (
          <Kpi key={c.asset_class} label={CLASS_LABEL[c.asset_class]} value={String(c.count)} />
        ))}
        <Kpi label="Total Invested" value={formatINR(st.totals.invested_minor ?? 0)} />
        <Kpi label="Market Value" value={formatINR(st.totals.market_value_minor ?? 0)} />
        <Kpi
          label="Unrealised P&L"
          value={formatINRSigned(st.totals.unrealised_minor ?? 0)}
          tone={(st.totals.unrealised_minor ?? 0) >= 0 ? 'pos' : 'neg'}
        />
      </div>

      <Warnings warnings={st.warnings} />

      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-400">
              <th className="pb-2 pr-3">Instrument</th>
              <th className="pb-2 pr-3">Class</th>
              <th className="pb-2 pr-3 text-right">Units</th>
              <th className="pb-2 pr-3 text-right">Invested</th>
              <th className="pb-2 text-right">Market Value</th>
            </tr>
          </thead>
          <tbody className="text-gray-200">
            {st.rows.map((r) => (
              <tr key={r.instrument_key} className="border-t border-gray-800">
                <td className="py-2 pr-3">
                  {r.name}
                  {r.symbol ? <span className="ml-2 text-xs text-gray-500">{r.symbol}</span> : null}
                </td>
                <td className="py-2 pr-3 text-xs text-gray-400">{CLASS_LABEL[r.asset_class]}</td>
                <td className="py-2 pr-3 text-right tabular">{r.units}</td>
                <td className="py-2 pr-3 text-right tabular">
                  {r.purchase_cost_minor !== null ? formatINR(r.purchase_cost_minor) : '—'}
                </td>
                <td className="py-2 text-right tabular">
                  {r.market_value_minor !== null ? formatINR(r.market_value_minor) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TxnPreview({ st, diff }: { st: VrTxnStatement; diff?: TxnDiff }) {
  const typeCounts = (Object.keys(st.counts) as VrTxnType[])
    .map((t) => ({ txn_type: t, count: st.counts[t] }))
    .filter((x) => x.count > 0);

  return (
    <div className="surface-panel rounded-2xl p-4">
      <div className="mb-3">
        <div>
          <h3 className="text-sm font-semibold text-gray-100">Transaction History details</h3>
          <p className="text-xs text-gray-500">
            {st.fileName} · Owner: {labelOf(st.portfolio_owner)} · As of:{' '}
            {st.as_of_date ?? 'unknown'}
          </p>
        </div>
      </div>

      {diff ? (
        <div className="mb-3 flex flex-wrap items-center gap-2" aria-label="Transaction dedup">
          <Badge text={`${diff.newRows.length} new`} tone="new" />
          {diff.duplicateCount > 0 ? (
            <Badge text={`${diff.duplicateCount} duplicates skipped`} tone="warn" />
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {typeCounts.map((t) => (
          <Kpi key={t.txn_type} label={TXN_LABEL[t.txn_type]} value={String(t.count)} />
        ))}
        <Kpi label="Invested" value={formatINR(st.totals.invested_minor)} tone="neg" />
        <Kpi label="Realised" value={formatINR(st.totals.realised_minor)} tone="pos" />
      </div>

      <Warnings warnings={st.warnings} />

      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-400">
              <th className="pb-2 pr-3">Date</th>
              <th className="pb-2 pr-3">Instrument</th>
              <th className="pb-2 pr-3">Type</th>
              <th className="pb-2 pr-3 text-right">Units</th>
              <th className="pb-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody className="text-gray-200">
            {st.rows.map((r, i) => (
              <tr key={`${r.dedup_hash}-${i}`} className="border-t border-gray-800">
                <td className="py-2 pr-3 tabular text-xs">{r.txn_date}</td>
                <td className="py-2 pr-3">{r.name}</td>
                <td className="py-2 pr-3 text-xs text-gray-400">{TXN_LABEL[r.txn_type]}</td>
                <td className="py-2 pr-3 text-right tabular">
                  {r.units !== null ? r.units : '—'}
                </td>
                <td
                  className={`py-2 text-right tabular ${r.amount_minor >= 0 ? 'text-emerald-400' : 'text-gray-200'}`}
                >
                  {formatINRSigned(r.amount_minor)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Groww MF transaction export preview: the scheme mapper (Groww scheme →
 * existing MF holding, or a new one) plus the dedupe row list. Changing a
 * mapping re-runs classifyGrowwRows upstream, so badges/counts stay accurate.
 */
function GrowwPreview({
  fileName,
  rows,
  schemes,
  holdings,
  mapping,
  ownerLabel,
  comparing,
  onMappingChange,
  isRowChecked,
  onToggleRow,
}: {
  fileName: string;
  rows: GrowwRowView[];
  schemes: string[];
  holdings: GrowwHoldingLike[];
  mapping: Record<string, string>;
  ownerLabel: string;
  comparing: boolean;
  onMappingChange: (scheme: string, instrumentKey: string) => void;
  isRowChecked: (rowKey: string, verdict: GrowwDedupeVerdict) => boolean;
  onToggleRow: (rowKey: string, checked: boolean) => void;
}) {
  const counts = {
    fresh: rows.filter((v) => v.verdict === 'new').length,
    vrDup: rows.filter((v) => v.verdict === 'cross_source_dup').length,
    growwDup: rows.filter((v) => v.verdict === 'exact_dup').length,
  };

  return (
    <div className="surface-panel rounded-2xl p-4">
      <div className="mb-3">
        <h3 className="text-sm font-semibold text-gray-100">Groww MF Transactions details</h3>
        <p className="text-xs text-gray-500">
          {fileName} · Importing into {ownerLabel} · {rows.length} rows
        </p>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2" aria-label="Groww dedup summary">
        <Badge text={`${counts.fresh} new`} tone="new" />
        <Badge text={`${counts.vrDup} already in VR`} tone="warn" />
        <Badge text={`${counts.growwDup} duplicate`} tone="muted" />
      </div>

      {comparing ? (
        <p className="mb-3 text-xs text-slate-400">
          Comparing against the saved ledger for {ownerLabel}…
        </p>
      ) : null}

      <div className="mb-3 rounded-xl border border-slate-700/80 p-3">
        <h4 className="text-xs font-semibold text-gray-100">Scheme mapping</h4>
        <p className="mt-1 text-xs text-slate-400">
          Match each Groww scheme to an existing MF holding, or create a new one.
          Changing a mapping re-checks duplicates immediately.
        </p>
        {schemes.map((scheme) => (
          <div key={scheme} className="mt-2 flex flex-wrap items-center gap-2">
            <span className="min-w-40 flex-1 text-sm text-gray-200">{scheme}</span>
            <select
              aria-label={`Map scheme ${scheme}`}
              className="min-h-10 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60 sm:w-auto sm:max-w-80"
              value={mapping[scheme] ?? ''}
              onChange={(e) => onMappingChange(scheme, e.target.value)}
            >
              <option value="">+ Create new holding</option>
              {holdings.map((h) => (
                <option key={h.instrument_key} value={h.instrument_key}>
                  {h.name}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-400">
              <th className="pb-2 pr-3">Save</th>
              <th className="pb-2 pr-3">Date</th>
              <th className="pb-2 pr-3">Scheme</th>
              <th className="pb-2 pr-3">Type</th>
              <th className="pb-2 pr-3 text-right">Units</th>
              <th className="pb-2 pr-3 text-right">NAV</th>
              <th className="pb-2 pr-3 text-right">Amount</th>
              <th className="pb-2">Status</th>
            </tr>
          </thead>
          <tbody className="text-gray-200">
            {rows.map((v) => {
              const disabled = v.verdict === 'exact_dup';
              const checked = isRowChecked(v.rowKey, v.verdict) && !disabled;
              return (
                <tr key={v.rowKey} className="border-t border-gray-800">
                  <td className="py-2 pr-3">
                    <input
                      type="checkbox"
                      aria-label={`Save ${v.row.txn_date} ${v.row.name}`}
                      className="h-4 w-4 cursor-pointer accent-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                      checked={checked}
                      disabled={disabled}
                      onChange={(e) => onToggleRow(v.rowKey, e.target.checked)}
                    />
                  </td>
                  <td className="py-2 pr-3 tabular text-xs">{v.row.txn_date}</td>
                  <td className="py-2 pr-3">{v.row.name}</td>
                  <td className="py-2 pr-3 text-xs text-gray-400">{TXN_LABEL[v.row.txn_type]}</td>
                  <td className="py-2 pr-3 text-right tabular">
                    {v.row.units !== null ? v.row.units : '—'}
                  </td>
                  <td className="py-2 pr-3 text-right tabular">
                    {v.row.price_minor !== null ? formatINR(v.row.price_minor) : '—'}
                  </td>
                  <td
                    className={`py-2 pr-3 text-right tabular ${
                      v.row.amount_minor >= 0 ? 'text-emerald-400' : 'text-gray-200'
                    }`}
                  >
                    {formatINRSigned(v.row.amount_minor)}
                  </td>
                  <td className="py-2">
                    {v.verdict === 'new' ? (
                      <Badge text="New" tone="new" />
                    ) : v.verdict === 'cross_source_dup' ? (
                      <Badge
                        text={
                          v.matchedSource && v.matchedSource.startsWith('vr')
                            ? 'Already in ledger (VR)'
                            : `Already in ledger (${v.matchedSource ?? 'VR'})`
                        }
                        tone="warn"
                      />
                    ) : (
                      <Badge text="Duplicate (Groww)" tone="muted" />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Zerodha Equity Tradebook preview — double-entry guard UI. Duplicate rows
 * start UNCHECKED (exact order_id vs cross-source VR/manual matches are
 * distinguished); the user may tick one only if they genuinely placed two
 * identical same-day orders at different brokers.
 */
function ZerodhaPreview({
  fileName,
  ownerLabel,
  comparing,
  selectedCount,
  newCount,
  dupExact,
  dupCross,
  partialFills,
  inFileDuplicates,
  rows,
  warnings,
  isRowChecked,
  onToggleRow,
}: {
  fileName: string;
  ownerLabel: string;
  comparing: boolean;
  selectedCount: number;
  newCount: number;
  dupExact: number;
  dupCross: number;
  partialFills: number;
  inFileDuplicates: number;
  rows: Array<{ rowKey: string; c: ZerodhaClassifiedOrder }>;
  warnings: string[];
  isRowChecked: (rowKey: string, c: ZerodhaClassifiedOrder) => boolean;
  onToggleRow: (rowKey: string, checked: boolean) => void;
}) {
  return (
    <div className="surface-panel rounded-2xl p-4">
      <div className="mb-3">
        <h3 className="text-sm font-semibold text-gray-100">Zerodha Tradebook details</h3>
        <p className="text-xs text-gray-500">
          {fileName} · Importing into {ownerLabel} · {rows.length} orders
        </p>
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-2" aria-label="Zerodha dedup summary">
        <Badge text={`${newCount} new orders`} tone="new" />
        <Badge text={`${dupExact + dupCross} already in ledger (skipped)`} tone="warn" />
        {partialFills > 0 ? (
          <Badge text={`${partialFills} partial fills consolidated`} tone="muted" />
        ) : null}
      </div>
      <p className="mb-2 text-xs text-slate-400">
        {selectedCount} selected · exact order_id match: {dupExact} · cross-source (VR / manual)
        match: {dupCross}
        {inFileDuplicates > 0 ? ` · dropped ${inFileDuplicates} in-file duplicate trade row(s)` : ''}
      </p>
      <p className="mb-3 text-xs text-slate-500">
        Brokerage/STT not in the tradebook — gross value imported. Duplicates start unchecked;
        tick one only if you genuinely placed two identical same-day orders at different brokers.
      </p>

      {comparing ? (
        <p className="mb-3 text-xs text-slate-400">
          Comparing against the saved ledger for {ownerLabel}…
        </p>
      ) : null}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-400">
              <th className="pb-2 pr-3">Save</th>
              <th className="pb-2 pr-3">Date</th>
              <th className="pb-2 pr-3">Symbol</th>
              <th className="pb-2 pr-3">Side</th>
              <th className="pb-2 pr-3 text-right">Qty</th>
              <th className="pb-2 pr-3 text-right">Unit Price</th>
              <th className="pb-2 pr-3 text-right">Total</th>
              <th className="pb-2">Status</th>
            </tr>
          </thead>
          <tbody className="text-gray-200">
            {rows.map(({ rowKey, c }) => {
              const checked = isRowChecked(rowKey, c);
              return (
                <tr key={rowKey} className="border-t border-gray-800">
                  <td className="py-2 pr-3">
                    <input
                      type="checkbox"
                      aria-label={`Save ${c.order.trade_date} ${c.order.symbol} ${c.order.trade_type}`}
                      className="h-4 w-4 cursor-pointer accent-blue-500"
                      checked={checked}
                      onChange={(e) => onToggleRow(rowKey, e.target.checked)}
                    />
                  </td>
                  <td className="py-2 pr-3 tabular text-xs">{c.order.trade_date}</td>
                  <td className="py-2 pr-3">
                    {c.order.symbol}
                    {c.order.isin !== null ? (
                      <span className="block text-[10px] text-slate-500">{c.order.isin}</span>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3 text-xs text-gray-400">
                    {c.order.trade_type === 'buy' ? 'Buy' : 'Sell'}
                  </td>
                  <td className="py-2 pr-3 text-right tabular">
                    {c.order.quantity}
                    {c.order.fills_count > 1 ? (
                      <span className="ml-1.5 rounded-full border border-slate-600/80 px-1.5 py-px text-[10px] text-slate-400">
                        {c.order.fills_count} fills
                      </span>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3 text-right tabular">{formatINR(c.order.unit_price_minor)}</td>
                  <td
                    className={`py-2 pr-3 text-right tabular ${
                      c.order.amount_minor >= 0 ? 'text-emerald-400' : 'text-gray-200'
                    }`}
                  >
                    {formatINRSigned(c.order.amount_minor)}
                  </td>
                  <td className="py-2">
                    {c.status === 'new' ? (
                      <Badge text="New" tone="new" />
                    ) : c.status === 'duplicate_exact' ? (
                      <Badge text="Duplicate (Zerodha)" tone="muted" />
                    ) : (
                      <span title={c.reason}>
                        <Badge text="Duplicate (VR / Existing)" tone="warn" />
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <Warnings warnings={warnings} />
    </div>
  );
}

function Warnings({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return (
    <div className="mt-3">
      <Banner kind="info">
        {warnings.map((w, idx) => (
          <p key={`${idx}-${w}`} className="text-xs">• {w}</p>
        ))}
      </Banner>
    </div>
  );
}

function labelOf(owner: string): string {
  return owner === 'unknown' ? owner : owner.charAt(0).toUpperCase() + owner.slice(1);
}

/**
 * Canonical portfolio-owner key. Mirrors the parser's normalization exactly
 * (lowercase, alphanumerics only) so "Ashokrao" and "ashokrao" can never split
 * into two portfolios. Used for every case-insensitive comparison.
 */
function ownerKey(owner: string | null | undefined): string {
  return String(owner ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/** Amber notice — `components/ui`'s Banner has no amber kind and stays untouched. */
function AmberBanner({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="min-w-0 rounded-lg border border-amber-600/50 bg-amber-950/40 p-3 text-sm text-amber-200"
    >
      {children}
    </div>
  );
}