'use client';

// components/investments/FdPdfImportPanel.tsx
// FD Advice (PDF) upload flow for /investments/import (feat/investments-fd-pdf-import).
// Multi-file picker + drop zone → lib/investments/fdPdfParser.ts (IDFC FIRST +
// generic Indian bank parsers) → editable preview rows → duplicate check against
// fixed_deposits → insert + FD_CHANGED_EVENT → success summary with a link back
// to /investments. Zero new packages; pdf.js loads only when a PDF is picked.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Banner, btn } from '@/components/ui';
import { getSupabase } from '@/lib/supabase';
import { ownerLabel } from '@/lib/investments/owners';
import { formatINR, MINOR_PER_RUPEE, parseMoneyToMinor } from '@/lib/money';
import { FD_CHANGED_EVENT, type PayoutMode } from '@/lib/investments/fd';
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

const FIELD_CLS =
  'min-h-10 w-full rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

const PAYOUT_OPTIONS: { value: PayoutMode; label: string }[] = [
  { value: 'cumulative', label: 'Cumulative' },
  { value: 'monthly', label: 'Monthly payout' },
  { value: 'quarterly', label: 'Quarterly payout' },
  { value: 'annual', label: 'Annual payout' },
];

/** One editable preview row — a parsed FD advice awaiting review/insert. */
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
}

/** Minimal fixed_deposits projection for duplicate flagging + owner discovery. */
interface ExistingFd {
  portfolio_owner: string;
  bank_name: string;
  label: string | null;
  start_date: string;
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
  /** Parent refreshes its data after a successful import. */
  onImported: () => void;
}

function rupeesText(minor: number): string {
  return String(minor / MINOR_PER_RUPEE);
}

/** First validation issue for a row, or null when the row is insert-ready.
 *  Mirrors FixedDepositModal.validateForm rules (owner, bank, principal > 0,
 *  rate 0–30, dates present and ordered). */
function validateRow(row: FdRow): string | null {
  const slug = (row.ownerChoice === NEW_OWNER_CHOICE ? row.newOwnerText : row.ownerChoice)
    .trim()
    .toLowerCase();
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

/** Build an editable row from one parsed advice. Owner prefill order:
 *  holder-name fuzzy match → route ?owner= → first known owner → sentinel. */
function rowFromParse(
  key: string,
  fileName: string,
  parsed: Awaited<ReturnType<typeof parseFdPdf>>,
  owners: string[],
  defaultOwner: string | null,
): FdRow {
  const matched = matchOwnerSlug(parsed.holderName, owners);
  const owner =
    matched ??
    (defaultOwner !== null && owners.includes(defaultOwner) ? defaultOwner : null) ??
    (owners.length > 0 ? owners[0] : NEW_OWNER_CHOICE);
  return {
    key,
    fileName,
    parser: parsed.parser,
    ownerChoice: owner,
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
  };
}

function MiniField({
  label,
  htmlFor,
  children,
  className = '',
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`min-w-0 ${className}`}>
      <label htmlFor={htmlFor} className="mb-1 block text-xs font-medium text-gray-400">
        {label}
      </label>
      {children}
    </div>
  );
}

export default function FdPdfImportPanel({
  knownOwners,
  defaultOwner,
  onImported,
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
   *  a failed fetch only disables the duplicate check. */
  const loadExisting = useCallback(async () => {
    try {
      const db = getSupabase();
      const { data } = await db
        .from('fixed_deposits')
        .select('portfolio_owner, bank_name, label, start_date');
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

  /** Duplicate flag per row: an existing (or earlier batch) FD with the same
   *  label + bank + start date. Live — recomputed as the user edits rows. */
  const duplicateFlags = useMemo(() => {
    const norm = (s: string) => s.trim().toLowerCase();
    const seen: ExistingFd[] = [];
    return rows.map((row) => {
      const pool = [...existing, ...seen];
      const label = norm(row.label);
      const bank = norm(row.bankName);
      const hit =
        label !== '' &&
        row.startDate !== '' &&
        pool.find(
          (fd) =>
            norm(fd.label ?? '') === label &&
            norm(fd.bank_name) === bank &&
            fd.start_date === row.startDate,
        );
      if (hit) seen.push({ ...hit, label: row.label, bank_name: row.bankName });
      return hit
        ? `Possible duplicate — ${ownerLabel(hit.portfolio_owner)} already has "${row.label}" at ${row.bankName} starting ${row.startDate}.`
        : null;
    });
  }, [rows, existing]);

  const patchRow = useCallback((key: string, patch: Partial<FdRow>) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }, []);

  const removeRow = useCallback((key: string) => {
    setRows((prev) => prev.filter((r) => r.key !== key));
  }, []);

  const onFiles = useCallback(
    async (fileList: FileList | null) => {
      const files = Array.from(fileList ?? []).filter(
        (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
      );
      if (files.length === 0) {
        setParseError('Choose at least one .pdf file.');
        return;
      }
      setParsing(true);
      setParseError(null);
      setImportError(null);
      const newRows: FdRow[] = [];
      const failed: string[] = [];
      for (const f of files) {
        try {
          const parsed = await parseFdPdf(f);
          keyRef.current += 1;
          newRows.push(rowFromParse(`fd-${keyRef.current}`, f.name, parsed, ownerOptions, defaultOwner));
        } catch {
          failed.push(f.name);
        }
      }
      if (newRows.length > 0) setRows((prev) => [...prev, ...newRows]);
      if (failed.length > 0) {
        setParseError(`Could not read as PDF: ${failed.join(', ')}.`);
      }
      setParsing(false);
    },
    [ownerOptions, defaultOwner],
  );

  const runImport = useCallback(async () => {
    if (rows.length === 0 || importing) return;
    setImportError(null);
    // Validate every row first — one bad row blocks the whole batch so the
    // user never half-imports without noticing.
    for (let i = 0; i < rows.length; i += 1) {
      const issue = validateRow(rows[i]);
      if (issue !== null) {
        setImportError(`Row ${i + 1} (${rows[i].fileName}): ${issue} — fix it before importing.`);
        return;
      }
    }
    setImporting(true);
    try {
      const db = getSupabase();
      const payloads = rows.map((row) => ({
        portfolio_owner: (row.ownerChoice === NEW_OWNER_CHOICE ? row.newOwnerText : row.ownerChoice)
          .trim()
          .toLowerCase(),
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
        rows.map((row) => ({
          bankName: row.bankName.trim(),
          label: row.label.trim() === '' ? null : row.label.trim(),
          principalMinor: parseMoneyToMinor(row.principalText),
          owner: (row.ownerChoice === NEW_OWNER_CHOICE ? row.newOwnerText : row.ownerChoice)
            .trim()
            .toLowerCase(),
        })),
      );
      setRows([]);
      onImported();
      void loadExisting(); // next batch duplicate-checks against what we just added
    } catch (e) {
      setImportError(e instanceof Error ? e.message : 'Could not import the fixed deposits.');
    } finally {
      setImporting(false);
    }
  }, [rows, importing, onImported, loadExisting]);

  const resetForNextBatch = useCallback(() => {
    setResult(null);
    setRows([]);
    setParseError(null);
    setImportError(null);
  }, []);

  return (
    <section className="surface-panel p-4" aria-label="FD advice PDF import">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm sm:text-base font-semibold text-gray-100">
            FD Advice (PDF)
          </h3>
          <p className="mt-0.5 text-xs text-gray-400">
            Upload bank Fixed Deposit advice PDFs — IDFC FIRST Bank is parsed
            natively, other Indian banks use the generic parser. The deposit
            number is stored as the label; branch, maturity instruction and
            indicative maturity value go to notes.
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
          {/* ── Drop zone + picker ── */}
          <div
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
                : '…or drop one or more .pdf files here. Review every field before importing.'}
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

          {/* ── Editable preview rows ── */}
          {rows.length > 0 ? (
            <div className="mt-3 flex flex-col gap-3">
              {rows.map((row, i) => {
                const duplicate = duplicateFlags[i];
                const isNewOwner = row.ownerChoice === NEW_OWNER_CHOICE;
                // Defensive: keep the selected slug selectable even when it is
                // not in the discovered list (e.g. owners fetched later).
                const ownerOpts =
                  row.ownerChoice === NEW_OWNER_CHOICE || ownerOptions.includes(row.ownerChoice)
                    ? ownerOptions
                    : [row.ownerChoice, ...ownerOptions];
                return (
                  <div
                    key={row.key}
                    className="rounded-lg border border-gray-700 bg-gray-900/50 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-gray-100">
                          {row.fileName}
                        </span>
                        <span className="shrink-0 rounded-full border border-gray-700 bg-gray-800/70 px-2 py-0.5 text-[11px] text-gray-300">
                          {row.parser === 'idfc-first' ? 'IDFC FIRST' : 'Generic parser'}
                        </span>
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove ${row.fileName}`}
                        onClick={() => removeRow(row.key)}
                        className="min-h-9 cursor-pointer rounded-md px-2 text-lg leading-none text-gray-400 transition-colors hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                      >
                        ×
                      </button>
                    </div>

                    {duplicate !== null ? (
                      <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-200">
                        {duplicate}
                      </p>
                    ) : null}
                    {row.warnings.length > 0 ? (
                      <ul className="mt-2 list-inside list-disc text-xs text-amber-300">
                        {row.warnings.map((w, wi) => (
                          <li key={wi}>{w}</li>
                        ))}
                      </ul>
                    ) : null}

                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      <MiniField label="Owner" htmlFor={`${row.key}-owner`}>
                        <select
                          id={`${row.key}-owner`}
                          value={row.ownerChoice}
                          onChange={(e) =>
                            patchRow(row.key, { ownerChoice: e.target.value, newOwnerText: '' })
                          }
                          className={FIELD_CLS}
                        >
                          {ownerOpts.map((o) => (
                            <option key={o} value={o}>
                              {ownerLabel(o)}
                            </option>
                          ))}
                          <option value={NEW_OWNER_CHOICE}>+ New owner…</option>
                        </select>
                        {isNewOwner ? (
                          <input
                            type="text"
                            value={row.newOwnerText}
                            onChange={(e) => patchRow(row.key, { newOwnerText: e.target.value })}
                            placeholder="e.g. newmember"
                            aria-label="New owner slug"
                            autoComplete="off"
                            className={`${FIELD_CLS} mt-1`}
                          />
                        ) : null}
                      </MiniField>
                      <MiniField label="Bank" htmlFor={`${row.key}-bank`}>
                        <input
                          id={`${row.key}-bank`}
                          type="text"
                          value={row.bankName}
                          onChange={(e) => patchRow(row.key, { bankName: e.target.value })}
                          className={FIELD_CLS}
                        />
                      </MiniField>
                      <MiniField label="Label / deposit #" htmlFor={`${row.key}-label`}>
                        <input
                          id={`${row.key}-label`}
                          type="text"
                          value={row.label}
                          onChange={(e) => patchRow(row.key, { label: e.target.value })}
                          placeholder="FD #123456"
                          className={FIELD_CLS}
                        />
                      </MiniField>
                      <MiniField label="Principal (₹)" htmlFor={`${row.key}-principal`}>
                        <input
                          id={`${row.key}-principal`}
                          type="number"
                          step="any"
                          inputMode="decimal"
                          value={row.principalText}
                          onChange={(e) => patchRow(row.key, { principalText: e.target.value })}
                          placeholder="0.00"
                          className={FIELD_CLS}
                        />
                      </MiniField>
                      <MiniField label="Rate (% p.a.)" htmlFor={`${row.key}-rate`}>
                        <input
                          id={`${row.key}-rate`}
                          type="number"
                          step="0.01"
                          inputMode="decimal"
                          value={row.rateText}
                          onChange={(e) => patchRow(row.key, { rateText: e.target.value })}
                          placeholder="7.25"
                          className={FIELD_CLS}
                        />
                      </MiniField>
                      <MiniField label="Start date" htmlFor={`${row.key}-start`}>
                        <input
                          id={`${row.key}-start`}
                          type="date"
                          value={row.startDate}
                          onChange={(e) => patchRow(row.key, { startDate: e.target.value })}
                          className={FIELD_CLS}
                        />
                      </MiniField>
                      <MiniField label="Maturity date" htmlFor={`${row.key}-maturity`}>
                        <input
                          id={`${row.key}-maturity`}
                          type="date"
                          value={row.maturityDate}
                          onChange={(e) => patchRow(row.key, { maturityDate: e.target.value })}
                          className={FIELD_CLS}
                        />
                      </MiniField>
                      <MiniField label="Payout mode" htmlFor={`${row.key}-payout`}>
                        <select
                          id={`${row.key}-payout`}
                          value={row.payoutMode}
                          onChange={(e) =>
                            patchRow(row.key, { payoutMode: e.target.value as PayoutMode })
                          }
                          className={FIELD_CLS}
                        >
                          {PAYOUT_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      </MiniField>
                      <MiniField
                        label="Notes"
                        htmlFor={`${row.key}-notes`}
                        className="sm:col-span-2 lg:col-span-4"
                      >
                        <textarea
                          id={`${row.key}-notes`}
                          rows={2}
                          value={row.notes}
                          onChange={(e) => patchRow(row.key, { notes: e.target.value })}
                          className={`${FIELD_CLS} min-h-14 resize-y py-2`}
                        />
                      </MiniField>
                    </div>
                  </div>
                );
              })}

              <div className="flex flex-wrap items-center justify-end gap-2">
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
                  disabled={importing}
                >
                  {importing
                    ? 'Importing…'
                    : `Import ${rows.length} FD${rows.length === 1 ? '' : 's'}`}
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
