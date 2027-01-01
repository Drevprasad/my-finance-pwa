'use client';

// components/investments/FdPdfImportPanel.tsx
// FD Advice (PDF) upload flow for /investments/import
// (feat/investments-fd-pdf-import; batch + dedup rework in
// feat/investments-fd-batch-dedup). Multi-file picker + drop zone →
// lib/investments/fdPdfParser.ts (IDFC FIRST + generic Indian bank parsers) →
// compact batch preview table with per-row status badges (New / Duplicate —
// already exists / Duplicate in batch / Parse error) → ONE batch insert of
// the checked rows + FD_CHANGED_EVENT → success summary with a link back to
// /investments. Zero new packages; pdf.js loads only when a PDF is picked.
//
// Duplicate rule (lib/investments/fdDedup.ts, locked): with an FD-number
// label → (owner, bank, label); label-less → (owner, bank, principal, start,
// maturity, rate bps). Duplicates start unchecked + disabled; the CTA
// imports only checked New rows.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Banner, btn } from '@/components/ui';
import { getSupabase } from '@/lib/supabase';
import { ownerLabel } from '@/lib/investments/owners';
import { longDateLabel } from '@/lib/dates';
import { formatINR, MINOR_PER_RUPEE, parseMoneyToMinor } from '@/lib/money';
import { FD_CHANGED_EVENT, type PayoutMode } from '@/lib/investments/fd';
import { buildFdDupKey } from '@/lib/investments/fdDedup';
import {
  buildFdLabel,
  matchOwnerSlug,
  parseFdPdf,
  type FdPdfParserKind,
} from '@/lib/investments/fdPdfParser';

/** Select sentinel: "+ New owner…" reveals the free-text slug input (same
 *  convention as FixedDepositModal). Slugs are lowercase words, so this can
 *  never collide with a real owner. */
const NEW_OWNER_CHOICE = '__new__';

const PAYOUT_OPTIONS: { value: PayoutMode; label: string }[] = [
  { value: 'cumulative', label: 'Cumulative' },
  { value: 'monthly', label: 'Monthly payout' },
  { value: 'quarterly', label: 'Quarterly payout' },
  { value: 'annual', label: 'Annual payout' },
];

/** Per-row status in the compact batch table. */
type RowStatus = 'new' | 'exists' | 'batch' | 'parse-error';
/** One parsed FD advice awaiting review in the batch table. */
interface FdRow {
  key: string;
  fileName: string;
  parser: FdPdfParserKind;
  /** Selected owner slug, or the NEW_OWNER_CHOICE sentinel. */
  ownerChoice: string;
  newOwnerText: string;
  bankName: string;
  label: string;
  /** Rupee text (the form edits rupees; paise only at insert). */
  principalText: string;
  rateText: string;
  startDate: string;
  maturityDate: string;
  payoutMode: PayoutMode;
  notes: string;
  warnings: string[];
  /** User tick for the batch CTA; duplicates / parse errors start false. */
  checked: boolean;
  /** True when the file could not be parsed at all — badge + disabled. */
  parseError: boolean;
}

/** Minimal fixed_deposits projection for duplicate flagging + owner
 *  discovery. Covers BOTH dedup keys: the label key (owner/bank/label) and
 *  the label-less fallback (owner/bank/principal/start/maturity/rate). */
interface ExistingFd {
  portfolio_owner: string;
  bank_name: string;
  label: string | null;
  principal_minor: number;
  interest_rate_pct: number;
  start_date: string;
  maturity_date: string;
}

interface ImportedSummaryItem {
  bankName: string;
  label: string | null;
  principalMinor: number;
  owner: string;
}

export interface FdPdfImportPanelProps {
  /** Owner slugs discovered elsewhere (freshness cards); may be empty — the
   *  panel merges in slugs found in fixed_deposits itself. */
  knownOwners: string[];
  /** Route ?owner= prefill when the workspace is scoped to one member. */
  defaultOwner: string | null;
  /** Parent refreshes its data after a successful import. Optional so the
   *  panel can also be hosted inside FixedDepositModal's Import FD PDF(s)
   *  tab (the modal closes the parent on import). */
  onImported?: () => void;
  /** FD advice PDFs pre-loaded into the batch (FixedDepositModal's Import
   *  tab / the "+ Add" smart-routing flow). Parsed once per mount. */
  initialFiles?: File[];
}

function rupeesText(minor: number): string {
  return String(minor / MINOR_PER_RUPEE);
}

/** The slug a row saves: the selected option, or the typed new slug. */
function resolvedOwnerOf(row: FdRow): string {
  return (row.ownerChoice === NEW_OWNER_CHOICE ? row.newOwnerText : row.ownerChoice)
    .trim()
    .toLowerCase();
}

/** First validation issue for a row, or null when the row is insert-ready.
 *  Mirrors FixedDepositModal.validateForm rules (owner, bank, principal > 0,
 *  rate 0–30, dates present and ordered). */
function validateRow(row: FdRow): string | null {
  const slug = resolvedOwnerOf(row);
  if (slug === '') {
    return row.ownerChoice === NEW_OWNER_CHOICE
      ? 'Enter a slug for the new owner, or pick an existing family member.'
      : 'Owner is required — an individual family member slug.';
  }
  if (slug === 'all' || slug === 'family') {
    return "Owner must be an individual slug (e.g. dattprasad) — never 'all' or 'family'.";
  }
  if (row.bankName.trim() === '') return 'Bank name is required.';
  let principalMinor: number;
  try {
    principalMinor = parseMoneyToMinor(row.principalText);
  } catch {
    return 'Principal must be a valid amount greater than ₹0.';
  }
  if (principalMinor <= 0) return 'Principal must be greater than ₹0.';
  if (row.rateText.trim() === '') return 'Interest rate is required.';
  const rate = Number(row.rateText);
  if (!Number.isFinite(rate) || rate < 0 || rate > 30) {
    return 'Interest rate must be between 0% and 30%.';
  }
  if (row.startDate === '' || row.maturityDate === '') {
    return 'Start date and maturity date are required.';
  }
  if (row.maturityDate < row.startDate) {
    return 'Maturity date cannot be before the start date.';
  }
  return null;
}

/** Owner prefill order: holder-name fuzzy match → route ?owner= → first
 *  known owner → sentinel. Shared by parsed rows and parse-error rows. */
function resolveOwnerChoice(
  holderName: string | null,
  owners: string[],
  defaultOwner: string | null,
): string {
  const matched = matchOwnerSlug(holderName, owners);
  return (
    matched ??
    (defaultOwner !== null && owners.includes(defaultOwner) ? defaultOwner : null) ??
    (owners.length > 0 ? owners[0] : NEW_OWNER_CHOICE)
  );
}

/** Build a preview row from one parsed advice (checked by default). */
function rowFromParse(
  key: string,
  fileName: string,
  parsed: Awaited<ReturnType<typeof parseFdPdf>>,
  owners: string[],
  defaultOwner: string | null,
): FdRow {
  return {
    key,
    fileName,
    parser: parsed.parser,
    ownerChoice: resolveOwnerChoice(parsed.holderName, owners, defaultOwner),
    newOwnerText: '',
    bankName: parsed.bankName ?? '',
    label: buildFdLabel(parsed.depositNumber) ?? '',
    principalText: parsed.principalMinor !== null ? rupeesText(parsed.principalMinor) : '',
    rateText: parsed.interestRatePct !== null ? String(parsed.interestRatePct) : '',
    startDate: parsed.startDate ?? '',
    maturityDate: parsed.maturityDate ?? '',
    payoutMode: parsed.payoutMode ?? 'cumulative',
    notes: parsed.notes ?? '',
    warnings: parsed.warnings,
    checked: true,
    parseError: false,
  };
}

/** A file that could not be parsed at all — stays in the table with a
 *  Parse-error badge, unchecked + disabled, so nothing is silently dropped. */
function parseErrorRow(
  key: string,
  fileName: string,
  owners: string[],
  defaultOwner: string | null,
): FdRow {
  return {
    key,
    fileName,
    parser: 'generic',
    ownerChoice: resolveOwnerChoice(null, owners, defaultOwner),
    newOwnerText: '',
    bankName: '',
    label: '',
    principalText: '',
    rateText: '',
    startDate: '',
    maturityDate: '',
    payoutMode: 'cumulative',
    notes: '',
    warnings: [
      'Could not read as PDF — check that it is a text-based FD advice (a scanned image has no extractable text).',
    ],
    checked: false,
    parseError: true,
  };
}

const STATUS_BADGE: Record<RowStatus, { text: string; cls: string }> = {
  new: { text: 'New', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' },
  exists: {
    text: 'Duplicate — already exists',
    cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200',
  },
  batch: {
    text: 'Duplicate in batch',
    cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200',
  },
  'parse-error': {
    text: 'Parse error',
    cls: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
  },
};

export default function FdPdfImportPanel({
  knownOwners,
  defaultOwner,
  onImported,
  initialFiles,
}: FdPdfImportPanelProps) {
  const [rows, setRows] = useState<FdRow[]>([]);
  const [existing, setExisting] = useState<ExistingFd[]>([]);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportedSummaryItem[] | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef(0);

  /** Fetch existing FDs once per mount (and again after each successful
   *  import): drives duplicate flagging + owner-slug discovery. Best-effort —
   *  a failed fetch only disables the duplicate check. The dedup key carries
   *  portfolio_owner, so one fetch covers every owner the batch may target. */
  const loadExisting = useCallback(async () => {
    try {
      const db = getSupabase();
      const { data } = await db
        .from('fixed_deposits')
        .select(
          'portfolio_owner, bank_name, label, principal_minor, interest_rate_pct, start_date, maturity_date',
        );
      if (Array.isArray(data)) setExisting(data as ExistingFd[]);
    } catch {
      // Offline / RLS … duplicate flagging is best-effort; never block import.
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await loadExisting();
    })();
  }, [loadExisting]);

  /** Selectable owner slugs: prop owners ∪ fixed_deposits owners, minus the
   *  non-individual scopes, sorted. */
  const ownerOptions = useMemo(() => {
    const set = new Set<string>();
    for (const o of knownOwners) {
      const s = String(o).trim().toLowerCase();
      if (s !== '' && s !== 'all' && s !== 'family' && s !== 'nps') set.add(s);
    }
    for (const fd of existing) {
      const s = String(fd.portfolio_owner ?? '').trim().toLowerCase();
      if (s !== '' && s !== 'all' && s !== 'family' && s !== 'nps') set.add(s);
    }
    return Array.from(set).sort();
  }, [knownOwners, existing]);

  /** Per-row status + the owner an existing duplicate belongs to. Live —
   *  recomputed as rows / existing change. The FIRST row carrying a key wins
   *  it; later copies are "Duplicate in batch". Rows whose key cannot be
   *  built (empty label + incomplete fallback fields, or a brand-new owner
   *  slug still being typed) stay 'new' — best effort, never guessed. */
  const rowStatuses = useMemo(() => {
    const existingByKey = new Map<string, ExistingFd>();
    for (const fd of existing) {
      const key = buildFdDupKey({
        portfolioOwner: fd.portfolio_owner,
        bankName: fd.bank_name,
        label: fd.label,
        principalMinor: Number(fd.principal_minor),
        startDate: fd.start_date,
        maturityDate: fd.maturity_date,
        ratePct: Number(fd.interest_rate_pct),
      });
      if (key !== null && !existingByKey.has(key)) existingByKey.set(key, fd);
    }
    const seenInBatch = new Set<string>();
    const out: { status: RowStatus; dupOwner: string | null }[] = [];
    for (const row of rows) {
      if (row.parseError) {
        out.push({ status: 'parse-error', dupOwner: null });
        continue;
      }
      let principalMinor: number | null = null;
      try {
        principalMinor = parseMoneyToMinor(row.principalText);
      } catch {
        principalMinor = null;
      }
      const rate = Number(row.rateText);
      const key = buildFdDupKey({
        portfolioOwner: resolvedOwnerOf(row),
        bankName: row.bankName,
        label: row.label,
        principalMinor,
        startDate: row.startDate,
        maturityDate: row.maturityDate,
        ratePct: Number.isFinite(rate) ? rate : null,
      });
      if (key !== null && existingByKey.has(key)) {
        out.push({
          status: 'exists',
          dupOwner: existingByKey.get(key)?.portfolio_owner ?? null,
        });
        continue;
      }
      if (key !== null && seenInBatch.has(key)) {
        out.push({ status: 'batch', dupOwner: null });
        continue;
      }
      if (key !== null) seenInBatch.add(key);
      out.push({ status: 'new', dupOwner: null });
    }
    return out;
  }, [rows, existing]);

  /** Count summary next to the CTA, e.g. "3 new · 2 duplicates skipped". */
  const summaryText = useMemo(() => {
    let newCount = 0;
    let dupCount = 0;
    let errCount = 0;
    for (const st of rowStatuses) {
      if (st.status === 'new') newCount += 1;
      else if (st.status === 'parse-error') errCount += 1;
      else dupCount += 1;
    }
    const parts = [
      `${newCount} new`,
      `${dupCount} duplicate${dupCount === 1 ? '' : 's'} skipped`,
    ];
    if (errCount > 0) parts.push(`${errCount} parse error${errCount === 1 ? '' : 's'}`);
    return parts.join(' · ');
  }, [rowStatuses]);

  /** Rows the CTA would import: New status AND user-checked. */
  const checkedCount = useMemo(
    () =>
      rows.reduce(
        (n, row, i) => n + (rowStatuses[i].status === 'new' && row.checked ? 1 : 0),
        0,
      ),
    [rows, rowStatuses],
  );

  const patchRow = useCallback((key: string, patch: Partial<FdRow>) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }, []);

  const removeRow = useCallback((key: string) => {
    setRows((prev) => prev.filter((r) => r.key !== key));
  }, []);

  /** One pass over every dropped/selected file: PDFs parse into preview
   *  rows, unreadable ones become Parse-error rows (never silently dropped),
   *  non-PDF files are skipped with a banner note. */
  const onFiles = useCallback(
    async (fileList: FileList | File[] | null) => {
      const all = Array.from(fileList ?? []);
      const files = all.filter(
        (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
      );
      const skipped = all.length - files.length;
      if (files.length === 0) {
        setParseError(
          skipped > 0
            ? `Only .pdf files are accepted — skipped ${skipped} file${skipped === 1 ? '' : 's'}.`
            : 'Choose at least one .pdf file.',
        );
        return;
      }
      setParsing(true);
      setParseError(
        skipped > 0
          ? `Skipped ${skipped} non-PDF file${skipped === 1 ? '' : 's'} — only .pdf files are accepted.`
          : null,
      );
      setImportError(null);
      const newRows: FdRow[] = [];
      for (const f of files) {
        keyRef.current += 1;
        const key = `fd-${keyRef.current}`;
        try {
          const parsed = await parseFdPdf(f);
          newRows.push(rowFromParse(key, f.name, parsed, ownerOptions, defaultOwner));
        } catch {
          newRows.push(parseErrorRow(key, f.name, ownerOptions, defaultOwner));
        }
      }
      if (newRows.length > 0) setRows((prev) => [...prev, ...newRows]);
      setParsing(false);
    },
    [ownerOptions, defaultOwner],
  );

  /** Seed the batch once from `initialFiles` (modal Import tab / "+ Add"
   *  smart routing). The ref guard keeps re-renders — including the
   *  ownerOptions-driven onFiles identity changes — from re-parsing the
   *  same files. Deferred a tick so the effect never calls setState
   *  synchronously (onFiles sets the parsing state up front); no cleanup on
   *  purpose, so the seed survives the StrictMode effect double-invoke. */
  const seededFilesRef = useRef(false);
  useEffect(() => {
    if (seededFilesRef.current) return;
    const files = (initialFiles ?? []).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
    );
    if (files.length === 0) return;
    seededFilesRef.current = true;
    window.setTimeout(() => {
      void onFiles(files);
    }, 0);
  }, [initialFiles, onFiles]);

  /** Batch insert of the CHECKED New rows only — duplicates and parse errors
   *  are unchecked + disabled upstream, so nothing else can reach the DB. */
  const runImport = useCallback(async () => {
    if (importing) return;
    const picked = rows.filter((_, i) => rowStatuses[i].status === 'new' && rows[i].checked);
    if (picked.length === 0) return;
    setImportError(null);
    // Validate every picked row first — one bad row blocks the whole batch so
    // the user never half-imports without noticing.
    for (let i = 0; i < picked.length; i += 1) {
      const issue = validateRow(picked[i]);
      if (issue !== null) {
        setImportError(
          `Row ${i + 1} (${picked[i].fileName}): ${issue} — remove this row or fix the PDF and re-upload.`,
        );
        return;
      }
    }
    setImporting(true);
    try {
      const db = getSupabase();
      const payloads = picked.map((row) => ({
        portfolio_owner: resolvedOwnerOf(row),
        bank_name: row.bankName.trim(),
        label: row.label.trim() === '' ? null : row.label.trim(),
        principal_minor: parseMoneyToMinor(row.principalText),
        interest_rate_pct: Number(row.rateText),
        start_date: row.startDate,
        maturity_date: row.maturityDate,
        payout_mode: row.payoutMode,
        notes: row.notes.trim() === '' ? null : row.notes.trim(),
      }));
      const { error: dbError } = await db.from('fixed_deposits').insert(payloads);
      if (dbError) throw new Error(dbError.message);
      // Sibling refresh: panel / hero / family cards re-fetch on this event.
      window.dispatchEvent(new Event(FD_CHANGED_EVENT));
      setResult(
        picked.map((row) => ({
          bankName: row.bankName.trim(),
          label: row.label.trim() === '' ? null : row.label.trim(),
          principalMinor: parseMoneyToMinor(row.principalText),
          owner: resolvedOwnerOf(row),
        })),
      );
      setRows([]);
      onImported?.();
      void loadExisting(); // next batch duplicate-checks against what we just added
    } catch (e) {
      setImportError(e instanceof Error ? e.message : 'Could not import the fixed deposits.');
    } finally {
      setImporting(false);
    }
  }, [rows, rowStatuses, importing, onImported, loadExisting]);

  const resetForNextBatch = useCallback(() => {
    setResult(null);
    setRows([]);
    setParseError(null);
    setImportError(null);
  }, []);

  return (
    <section
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void onFiles(e.dataTransfer.files);
      }}
      className="surface-panel p-4"
      aria-label="FD advice PDF import"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm sm:text-base font-semibold text-gray-100">
            FD Advice (PDF)
          </h3>
          <p className="mt-0.5 text-xs text-gray-400">
            Drop one or more bank Fixed Deposit advice PDFs — IDFC FIRST Bank
            is parsed natively, other Indian banks use the generic parser. The
            deposit number is stored as the label. Duplicates (same owner +
            bank + FD #, or an identical label-less FD) are pre-flagged and
            skipped; only the checked rows are imported.
          </p>
        </div>
      </div>

      {result !== null ? (
        <div className="mt-3">
          <Banner kind="success">
            Imported {result.length} fixed deposit{result.length === 1 ? '' : 's'}.
          </Banner>
          <ul className="mt-2 flex flex-col gap-1 text-xs text-gray-300">
            {result.map((item, i) => (
              <li key={i} className="tabular">
                {item.bankName}
                {item.label !== null ? ` — ${item.label}` : ''} ·{' '}
                {formatINR(item.principalMinor)} · {ownerLabel(item.owner)}
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href="/investments" className={btn('primary', 'text-xs')}>
              Back to /investments
            </Link>
            <button
              type="button"
              className={btn('neutral', 'text-xs')}
              onClick={resetForNextBatch}
            >
              Import more PDFs
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* ── Drop zone + picker (multi-file). The drag/drop handlers live
              on the <section> above, so a drop ANYWHERE in this panel lands
              in the batch — the dashed box is only the visual affordance. ── */}
          <div
            className={`mt-3 flex flex-col items-center gap-2 rounded-lg border border-dashed p-6 text-center transition-colors ${
              dragging ? 'border-emerald-400 bg-emerald-950/20' : 'border-gray-600 bg-gray-900/40'
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,application/pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                void onFiles(e.target.files);
                e.target.value = ''; // allow re-picking the same file
              }}
            />
            <button
              type="button"
              className={btn('primary', 'text-xs')}
              onClick={() => inputRef.current?.click()}
              disabled={parsing}
            >
              {parsing ? 'Parsing…' : 'Choose FD advice PDF(s)'}
            </button>
            <p className="text-xs text-gray-400">
              {dragging
                ? 'Release to parse the PDFs'
                : '…or drop one or more .pdf files anywhere in this panel. Duplicates are pre-flagged and skipped.'}
            </p>
          </div>

          {parseError !== null ? (
            <div className="mt-3">
              <Banner kind="error">{parseError}</Banner>
            </div>
          ) : null}
          {importError !== null ? (
            <div className="mt-3">
              <Banner kind="error">{importError}</Banner>
            </div>
          ) : null}

          {/* ── Compact batch preview table ── */}
          {rows.length > 0 ? (
            <div className="mt-3">
              <div className="overflow-x-auto rounded-lg border border-gray-700">
                <table className="w-full min-w-[920px] border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-gray-700 bg-gray-900/70 text-left text-[11px] font-medium text-gray-400">
                      <th scope="col" className="w-10 px-2 py-2">
                        <span className="sr-only">Import</span>
                      </th>
                      <th scope="col" className="px-2 py-2">File name</th>
                      <th scope="col" className="px-2 py-2">Owner</th>
                      <th scope="col" className="px-2 py-2">Bank &amp; FD #</th>
                      <th scope="col" className="px-2 py-2">Principal</th>
                      <th scope="col" className="px-2 py-2">Rate &amp; Mode</th>
                      <th scope="col" className="px-2 py-2">Start → Maturity</th>
                      <th scope="col" className="px-2 py-2">Status</th>
                      <th scope="col" className="w-10 px-2 py-2">
                        <span className="sr-only">Remove</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, i) => {
                      const st = rowStatuses[i];
                      const isPickable = st.status === 'new';
                      const badge = STATUS_BADGE[st.status];
                      // Defensive: keep the selected slug selectable even
                      // when it is not in the discovered list.
                      const ownerOpts =
                        row.ownerChoice === NEW_OWNER_CHOICE ||
                        ownerOptions.includes(row.ownerChoice)
                          ? ownerOptions
                          : [row.ownerChoice, ...ownerOptions];
                      let principalCell = '—';
                      if (row.principalText.trim() !== '') {
                        try {
                          principalCell = formatINR(parseMoneyToMinor(row.principalText));
                        } catch {
                          principalCell = row.principalText;
                        }
                      }
                      const rateCell =
                        row.rateText.trim() === ''
                          ? '—'
                          : `${row.rateText}% · ${
                              PAYOUT_OPTIONS.find((o) => o.value === row.payoutMode)?.label ??
                              row.payoutMode
                            }`;
                      const datesCell = `${
                        row.startDate === '' ? '—' : longDateLabel(row.startDate)
                      } → ${row.maturityDate === '' ? '—' : longDateLabel(row.maturityDate)}`;
                      const dupTitle =
                        st.status === 'exists' && st.dupOwner !== null
                          ? `Already exists for ${ownerLabel(st.dupOwner)} — same FD # at this bank.`
                          : st.status === 'batch'
                            ? 'The same FD is listed earlier in this batch.'
                            : undefined;
                      return (
                        <tr
                          key={row.key}
                          className={`border-b border-gray-800 align-top last:border-b-0 ${
                            st.status === 'parse-error' ? 'opacity-70' : ''
                          }`}
                        >
                          <td className="px-2 py-2">
                            <input
                              type="checkbox"
                              aria-label={`Import ${row.fileName}`}
                              checked={isPickable && row.checked}
                              disabled={!isPickable || importing}
                              onChange={(e) =>
                                patchRow(row.key, { checked: e.target.checked })
                              }
                              className="h-4 w-4 cursor-pointer accent-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                            />
                          </td>
                          <td className="px-2 py-2">
                            <div
                              className="max-w-[220px] truncate font-medium text-gray-200"
                              title={row.fileName}
                            >
                              {row.fileName}
                            </div>
                            {row.warnings.length > 0 ? (
                              <ul className="mt-0.5 max-w-[260px] list-inside list-disc text-[11px] leading-snug text-amber-300">
                                {row.warnings.map((w, wi) => (
                                  <li key={wi}>{w}</li>
                                ))}
                              </ul>
                            ) : null}
                          </td>
                          <td className="px-2 py-2">
                            <select
                              aria-label={`Owner for ${row.fileName}`}
                              value={row.ownerChoice}
                              onChange={(e) =>
                                patchRow(row.key, {
                                  ownerChoice: e.target.value,
                                  newOwnerText: '',
                                })
                              }
                              disabled={importing}
                              className="min-h-8 w-full max-w-[140px] cursor-pointer rounded-md border border-slate-700/80 bg-slate-900/80 px-1 text-xs text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                            >
                              {ownerOpts.map((o) => (
                                <option key={o} value={o}>
                                  {ownerLabel(o)}
                                </option>
                              ))}
                              <option value={NEW_OWNER_CHOICE}>+ New owner…</option>
                            </select>
                            {row.ownerChoice === NEW_OWNER_CHOICE ? (
                              <input
                                type="text"
                                value={row.newOwnerText}
                                onChange={(e) =>
                                  patchRow(row.key, { newOwnerText: e.target.value })
                                }
                                placeholder="newmember"
                                aria-label="New owner slug"
                                autoComplete="off"
                                disabled={importing}
                                className="mt-1 min-h-8 w-full max-w-[140px] rounded-md border border-slate-700/80 bg-slate-900/80 px-1 text-xs text-gray-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                              />
                            ) : null}
                          </td>
                          <td className="px-2 py-2">
                            <div className="font-medium text-gray-200">
                              {row.bankName.trim() === '' ? '—' : row.bankName}
                            </div>
                            {row.label.trim() !== '' ? (
                              <div className="mt-0.5 text-[11px] text-gray-400">{row.label}</div>
                            ) : null}
                          </td>
                          <td className="px-2 py-2 tabular text-gray-300">{principalCell}</td>
                          <td className="px-2 py-2 tabular text-gray-300">{rateCell}</td>
                          <td className="px-2 py-2 tabular text-gray-300">{datesCell}</td>
                          <td className="px-2 py-2">
                            <span
                              title={dupTitle}
                              className={`inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}
                            >
                              {badge.text}
                            </span>
                          </td>
                          <td className="px-2 py-2 text-right">
                            <button
                              type="button"
                              aria-label={`Remove ${row.fileName}`}
                              onClick={() => removeRow(row.key)}
                              disabled={importing}
                              className="min-h-8 cursor-pointer rounded-md px-1.5 text-base leading-none text-gray-400 transition-colors hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              ×
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-gray-400" aria-live="polite">
                  {summaryText}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={btn('neutral', 'text-xs')}
                    onClick={resetForNextBatch}
                    disabled={importing}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    className={btn('primary', 'text-xs')}
                    onClick={() => void runImport()}
                    disabled={importing || checkedCount === 0}
                  >
                    {importing
                      ? 'Importing…'
                      : `Import ${checkedCount} Fixed Deposit${checkedCount === 1 ? '' : 's'}`}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
