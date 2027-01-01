'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Banner, btn } from '@/components/ui';
import { getSupabase } from '@/lib/supabase';
import { formatINR, MINOR_PER_RUPEE, parseMoneyToMinor } from '@/lib/money';
import { useToday } from '@/lib/use-today';
import { ownerLabel } from '@/lib/investments/owners';
import FdPdfImportPanel from '@/components/investments/FdPdfImportPanel';
import type { FixedDeposit, PayoutMode } from '@/lib/investments/fd';
import { buildFdDupKey } from '@/lib/investments/fdDedup';
import { buildFdLabel, matchOwnerSlug, parseFdPdf } from '@/lib/investments/fdPdfParser';

/**
 * Add / Edit / Close-Mature modal for one `public.fixed_deposits` row.
 *
 * Shell pattern is duplicated from HoldingTxnModal.tsx (ModalShell: createPortal
 * to document.body, backdrop mousedown + Escape close, role="dialog",
 * focus:ring-2 focus:ring-blue-400/60 fields) — every modal in this codebase
 * keeps its own local shell (EditTxnModal, DeleteAccountDialog), so nothing is
 * shared here either.
 *
 * Modes:
 *  - add:  opens on a 2-tab switch — "Import FD PDF(s)" (FdPdfImportPanel:
 *          multi-PDF batch upload with duplicate detection, widened shell)
 *          and "Manual entry" (blank form; the Owner dropdown pre-selects
 *          the panel's scoped member when individual, else the first known
 *          owner (Family view); "+ New owner…" reveals a slug input for a
 *          brand-new member). The manual tab keeps the "Fill from FD PDF"
 *          trigger, now multi-file: one bank FD advice PDF populates the
 *          form (owner fuzzy-matched from the holder name) with a notice
 *          listing anything that needs manual review; 2+ PDFs jump to the
 *          batch tab pre-loaded. `initialFiles` pre-loads the batch tab
 *          (the "+ Add" smart-routing flow).
 *  - edit: every field prefilled from `fd`; Owner pre-selects the FD's own
 *          slug (kept selectable even when unknown), written with
 *          `updated_at = now()`.
 *  - close: "Mark Matured / Close" — optional end date (defaults to today) +
 *          optional final maturity amount, a Matured/Closed segmented choice,
 *          and an INLINE TWO-STEP CONFIRM (locked guardrail: no one-click
 *          destructive actions). matured/closed rows are history — the row is
 *          updated, never deleted.
 *
 * On success the parent refetches and dispatches FD_CHANGED_EVENT so
 * PortfolioSummaryHero / FamilyAccountCards update without a page reload.
 */

export type FdModalMode = 'add' | 'edit' | 'close';

export interface FixedDepositModalProps {
  mode: FdModalMode;
  /** The FD being edited / closed. Null for add. */
  fd?: FixedDeposit | null;
  /** Owner slug prefilled for add when the panel is scoped to one member. */
  defaultOwner?: string | null;
  /** Existing individual owner slugs for the dropdown (discovered from
   *  investment_holdings + fixed_deposits by the panel; never 'all' /
   *  'family' / 'nps'). */
  knownOwners?: string[];
  /** FD advice PDFs pre-loaded into the Import FD PDF(s) tab (add mode —
   *  the "+ Add" smart-routing flow opens the modal this way). */
  initialFiles?: File[];
  onClose: () => void;
  /** Parent refetches + notifies siblings, then closes this modal. */
  onSaved: () => Promise<void> | void;
}

const FIELD_CLS =
  'min-h-10 w-full rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

const MODAL_CLS =
  'w-full max-w-lg rounded-2xl border border-slate-700/80 bg-slate-900 p-4 shadow-2xl';

/** Wider shell for the add modal's Import FD PDF(s) tab — the batch preview
 *  table needs the room. */
const MODAL_CLS_WIDE =
  'w-full max-w-4xl rounded-2xl border border-slate-700/80 bg-slate-900 p-4 shadow-2xl';

const PAYOUT_OPTIONS: { value: PayoutMode; label: string; hint: string }[] = [
  {
    value: 'cumulative',
    label: 'Cumulative',
    hint: 'Interest compounds quarterly into the current value.',
  },
  {
    value: 'monthly',
    label: 'Monthly payout',
    hint: 'Interest pays out every month; current value stays at principal.',
  },
  {
    value: 'quarterly',
    label: 'Quarterly payout',
    hint: 'Interest pays out every quarter; current value stays at principal.',
  },
  {
    value: 'annual',
    label: 'Annual payout',
    hint: 'Interest pays out yearly; current value stays at principal.',
  },
];

/** Select sentinel: "+ New owner…" reveals the free-text slug input. Slugs
 *  are lowercase words, so this can never collide with a real owner. */
const NEW_OWNER_CHOICE = '__new__';

/** "100000" / "100000.5" — rupee text for a paise amount. */
function rupeesText(minor: number): string {
  return String(minor / MINOR_PER_RUPEE);
}

/** Dark slate modal shell: backdrop click + Escape both close (house pattern). */
function ModalShell({
  ariaLabel,
  onClose,
  wide = false,
  children,
}: {
  ariaLabel: string;
  onClose: () => void;
  /** max-w-4xl instead of max-w-lg (add mode's Import FD PDF(s) tab). */
  wide?: boolean;
  children: ReactNode;
}) {
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-16"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        className={wide ? MODAL_CLS_WIDE : MODAL_CLS}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

function LabeledField({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={htmlFor} className="mb-1 block text-xs font-medium text-gray-400">
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1 text-[11px] text-slate-400">{hint}</p> : null}
    </div>
  );
}

export default function FixedDepositModal({
  mode,
  fd,
  defaultOwner = null,
  knownOwners = [],
  initialFiles,
  onClose,
  onSaved,
}: FixedDepositModalProps) {
  const today = useToday();

  // --- add/edit form state (prefilled once per open — the parent mounts the
  // modal fresh for every open) ---
  // Owner dropdown: an existing slug, or the sentinel that reveals the
  // free-text "new owner" input. Pre-select: edit → the FD's own slug; add →
  // the panel's scoped member when individual, else the first known owner
  // (Family view), else the sentinel when no owners are known yet.
  const [ownerChoice, setOwnerChoice] = useState<string>(() => {
    if (mode === 'edit' && fd) return fd.portfolio_owner;
    if (defaultOwner !== null && defaultOwner !== '') return defaultOwner;
    return knownOwners.length > 0 ? knownOwners[0] : NEW_OWNER_CHOICE;
  });
  const [newOwnerText, setNewOwnerText] = useState('');
  const isNewOwner = ownerChoice === NEW_OWNER_CHOICE;

  /** Selectable slugs — known owners plus a defensive inclusion of the edit
   *  FD's own slug / the scoped default, so the select never renders blank. */
  const ownerOptions = useMemo(() => {
    const list = [...knownOwners];
    const extra = mode === 'edit' && fd ? fd.portfolio_owner : defaultOwner;
    if (extra !== null && extra !== '' && !list.includes(extra)) list.unshift(extra);
    return list;
  }, [knownOwners, mode, fd, defaultOwner]);

  /** The slug the form saves: the selected option, or the typed new slug. */
  const resolvedOwnerSlug = (): string =>
    (isNewOwner ? newOwnerText : ownerChoice).trim().toLowerCase();
  const [bankName, setBankName] = useState(() => (mode === 'edit' && fd ? fd.bank_name : ''));
  const [label, setLabel] = useState(() => (mode === 'edit' && fd ? (fd.label ?? '') : ''));
  const [principalText, setPrincipalText] = useState(() =>
    mode === 'edit' && fd ? rupeesText(fd.principal_minor) : '',
  );
  const [rateText, setRateText] = useState(() =>
    mode === 'edit' && fd ? String(Number(fd.interest_rate_pct)) : '',
  );
  const [startDate, setStartDate] = useState(() => (mode === 'edit' && fd ? fd.start_date : ''));
  const [maturityDate, setMaturityDate] = useState(() =>
    mode === 'edit' && fd ? fd.maturity_date : '',
  );
  const [payoutMode, setPayoutMode] = useState<PayoutMode>(() =>
    mode === 'edit' && fd ? fd.payout_mode : 'cumulative',
  );
  const [notes, setNotes] = useState(() => (mode === 'edit' && fd ? (fd.notes ?? '') : ''));

  // --- close-mode state ---
  const [endChoice, setEndChoice] = useState<'matured' | 'closed'>('matured');
  const [endDate, setEndDate] = useState('');
  const [amountText, setAmountText] = useState('');
  const [confirmStep, setConfirmStep] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // --- FD PDF auto-fill (add mode only): one advice PDF populates the form;
  // pdfFilled keeps the source file name + the fields needing manual review. ---
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfFilled, setPdfFilled] = useState<{ fileName: string; warnings: string[] } | null>(
    null,
  );

  // --- add-mode tabs + batch files ---
  // Add mode opens on the batch import tab; the manual form lives behind the
  // "Manual entry" tab. `batchFiles` carries FD advice PDFs into the panel —
  // the `initialFiles` prop ("+ Add" smart routing) or 2+ PDFs picked via the
  // manual tab's multi-file "Fill from FD PDF" input.
  const [addTab, setAddTab] = useState<'import' | 'manual'>('import');
  const [batchFiles, setBatchFiles] = useState<File[] | null>(initialFiles ?? null);

  // End date defaults to today, but only after mount (useToday is null on the
  // first render — Next 16 cacheComponents blocks reading the clock in render).
  if (mode === 'close' && endDate === '' && today !== null) setEndDate(today);

  // Escape closes the modal; while the two-step confirm is open it first
  // steps back out of the confirm (matches the note/remove modals).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy || pdfBusy) return;
      if (confirmStep) setConfirmStep(false);
      else onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, pdfBusy, confirmStep, onClose]);

  const isClose = mode === 'close';
  const title =
    mode === 'add'
      ? 'Add fixed deposit'
      : mode === 'edit'
        ? 'Edit fixed deposit'
        : fd
          ? `Close ${fd.bank_name}${fd.label ? ` — ${fd.label}` : ''}`
          : 'Close fixed deposit';

  /** Validates add/edit inputs; returns an error message or null. */
  const validateForm = (): string | null => {
    const slug = resolvedOwnerSlug();
    if (slug === '')
      return isNewOwner
        ? 'Enter a slug for the new owner, or pick an existing family member.'
        : 'Owner is required — an individual family member slug.';
    if (slug === 'all' || slug === 'family') {
      return "Owner must be an individual slug (e.g. dattprasad) — never 'all' or 'family'.";
    }
    if (bankName.trim() === '') return 'Bank name is required.';
    let principalMinor: number;
    try {
      principalMinor = parseMoneyToMinor(principalText);
    } catch {
      return 'Principal must be a valid amount greater than ₹0.';
    }
    if (principalMinor <= 0) return 'Principal must be greater than ₹0.';
    if (rateText.trim() === '') return 'Interest rate is required.';
    const rate = Number(rateText);
    if (!Number.isFinite(rate) || rate < 0 || rate > 30) {
      return 'Interest rate must be between 0% and 30%.';
    }
    if (startDate === '' || maturityDate === '') return 'Start date and maturity date are required.';
    if (maturityDate < startDate) return 'Maturity date cannot be before the start date.';
    return null;
  };

  const submitForm = async () => {
    const invalid = validateForm();
    if (invalid !== null) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const db = getSupabase();
      const owner = resolvedOwnerSlug();
      const labelTrimmed = label.trim() === '' ? null : label.trim();
      const principalMinor = parseMoneyToMinor(principalText);
      const ratePct = Number(rateText);

      // Duplicate guard (feat/investments-fd-batch-dedup): block saving a row
      // whose dedup key already exists for this owner — same owner + bank +
      // FD # when labelled, else same owner + bank + amount + dates + rate.
      // In edit mode the row's own id is skipped so re-saving a row never
      // conflicts with itself. A failed lookup never blocks a legitimate
      // save (best effort, same philosophy as the import panel).
      const dupKey = buildFdDupKey({
        portfolioOwner: owner,
        bankName: bankName,
        label: labelTrimmed,
        principalMinor,
        startDate,
        maturityDate,
        ratePct: Number.isFinite(ratePct) ? ratePct : null,
      });
      if (dupKey !== null) {
        const { data: candidates } = await db
          .from('fixed_deposits')
          .select(
            'id, portfolio_owner, bank_name, label, principal_minor, interest_rate_pct, start_date, maturity_date',
          )
          .eq('portfolio_owner', owner);
        if (Array.isArray(candidates)) {
          for (const cand of candidates) {
            if (fd && cand.id === fd.id) continue; // own row in edit mode
            const candRate = Number(cand.interest_rate_pct);
            const candKey = buildFdDupKey({
              portfolioOwner: String(cand.portfolio_owner ?? ''),
              bankName: String(cand.bank_name ?? ''),
              label:
                cand.label === null || cand.label === undefined
                  ? null
                  : String(cand.label),
              principalMinor: Number(cand.principal_minor),
              startDate: String(cand.start_date ?? ''),
              maturityDate: String(cand.maturity_date ?? ''),
              ratePct: Number.isFinite(candRate) ? candRate : null,
            });
            if (candKey === dupKey) {
              throw new Error(
                labelTrimmed !== null
                  ? `${labelTrimmed} already exists for ${ownerLabel(owner)}.`
                  : `An identical FD (same bank, amount, dates and rate) already exists for ${ownerLabel(owner)}.`,
              );
            }
          }
        }
      }

      const payload = {
        portfolio_owner: owner,
        bank_name: bankName.trim(),
        label: labelTrimmed,
        principal_minor: principalMinor,
        interest_rate_pct: ratePct,
        start_date: startDate,
        maturity_date: maturityDate,
        payout_mode: payoutMode,
        notes: notes.trim() === '' ? null : notes.trim(),
      };
      let dbError: { message: string } | null;
      if (mode === 'add') {
        ({ error: dbError } = await db.from('fixed_deposits').insert(payload));
      } else if (fd) {
        ({ error: dbError } = await db
          .from('fixed_deposits')
          .update({ ...payload, updated_at: new Date().toISOString() })
          .eq('id', fd.id));
      } else {
        dbError = { message: 'No fixed deposit selected.' };
      }
      if (dbError) throw new Error(dbError.message);
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the fixed deposit.');
      setBusy(false);
    }
  };

  const submitClose = async () => {
    if (!fd) return;
    setBusy(true);
    setError(null);
    try {
      let amountMinor: number | null = null;
      if (amountText.trim() !== '') {
        try {
          amountMinor = parseMoneyToMinor(amountText);
        } catch {
          throw new Error('Final maturity amount must be a valid amount.');
        }
      }
      const db = getSupabase();
      const { error: dbError } = await db
        .from('fixed_deposits')
        .update({
          status: endChoice,
          matured_on: endDate === '' ? null : endDate,
          maturity_amount_minor: amountMinor,
          updated_at: new Date().toISOString(),
        })
        .eq('id', fd.id);
      if (dbError) throw new Error(dbError.message);
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the fixed deposit.');
      setBusy(false);
    }
  };

  /** Add-mode-only: parse one FD advice PDF and populate the form fields.
   *  Parsed fields overwrite; fields the parser missed keep their current
   *  value and are listed in the warning notice for manual review. */
  const fillFromPdf = async (file: File) => {
    if (mode !== 'add' || busy || pdfBusy) return;
    setPdfBusy(true);
    setPdfFilled(null);
    try {
      const parsed = await parseFdPdf(file);
      if (parsed.bankName !== null) setBankName(parsed.bankName);
      const fdLabel = buildFdLabel(parsed.depositNumber);
      if (fdLabel !== null) setLabel(fdLabel);
      if (parsed.principalMinor !== null) setPrincipalText(rupeesText(parsed.principalMinor));
      if (parsed.interestRatePct !== null) setRateText(String(parsed.interestRatePct));
      if (parsed.startDate !== null) setStartDate(parsed.startDate);
      if (parsed.maturityDate !== null) setMaturityDate(parsed.maturityDate);
      if (parsed.payoutMode !== null) setPayoutMode(parsed.payoutMode);
      if (parsed.notes !== null) setNotes(parsed.notes);
      const matchedOwner = matchOwnerSlug(parsed.holderName, ownerOptions);
      if (matchedOwner !== null) {
        setOwnerChoice(matchedOwner);
        setNewOwnerText('');
      }
      setPdfFilled({ fileName: file.name, warnings: parsed.warnings });
    } catch {
      setPdfFilled({
        fileName: file.name,
        warnings: [
          'Could not read this PDF — check that it is a text-based FD advice (a scanned image has no extractable text).',
        ],
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <ModalShell
      ariaLabel={title}
      wide={mode === 'add' && addTab === 'import'}
      onClose={() => { if (!busy && !pdfBusy) { if (confirmStep) setConfirmStep(false); else onClose(); } }}
    >
      {/* Locked context header: which FD this is. */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-gray-100">
          {isClose && fd ? fd.bank_name : mode === 'add' ? 'New fixed deposit' : (fd?.bank_name ?? '')}
        </span>
        {isClose && fd?.label ? (
          <span className="rounded-full bg-slate-800/70 px-1.5 py-0.5 text-xs text-slate-400">
            {fd.label}
          </span>
        ) : null}
        {isClose && fd ? (
          <span className="rounded-full border border-slate-700/80 px-1.5 py-0.5 text-[10px] font-semibold tabular text-slate-300">
            {formatINR(fd.principal_minor)} · {Number(fd.interest_rate_pct)}%
          </span>
        ) : null}
      </div>

      {mode === 'add' ? (
        /* 2-tab switch (add mode only): batch FD PDF import vs manual form. */
        <div
          role="group"
          aria-label="Fixed deposit input mode"
          className="mb-3 inline-flex rounded-full border border-slate-700/80 bg-slate-900/80 p-0.5"
        >
          {([
            ['import', 'Import FD PDF(s)'],
            ['manual', 'Manual entry'],
          ] as const).map(([value, tabLabel]) => (
            <button
              key={value}
              type="button"
              aria-pressed={addTab === value}
              onClick={() => setAddTab(value)}
              className={`min-h-9 cursor-pointer rounded-full px-3 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                addTab === value
                  ? 'bg-slate-700/80 text-gray-100'
                  : 'text-slate-400 hover:text-gray-200'
              }`}
            >
              {tabLabel}
            </button>
          ))}
        </div>
      ) : null}

      {mode === 'add' && addTab === 'manual' ? (
        /* Multi-file "Fill from FD PDF" (manual tab): one advice PDF fills
           the form; 2+ PDFs jump to the batch import tab pre-loaded. */
        <div className="mb-3 flex items-center justify-end gap-2">
          <input
            ref={pdfInputRef}
            type="file"
            accept=".pdf,application/pdf"
            multiple
            className="hidden"
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              e.target.value = ''; // allow re-picking the same file
              if (picked.length === 1) {
                void fillFromPdf(picked[0]);
              } else if (picked.length > 1) {
                setBatchFiles(picked);
                setAddTab('import');
              }
            }}
          />
          <button
            type="button"
            className={btn('neutral', 'min-h-9 px-2 text-xs')}
            onClick={() => pdfInputRef.current?.click()}
            disabled={busy || pdfBusy}
          >
            {pdfBusy ? 'Parsing…' : 'Fill from FD PDF'}
          </button>
        </div>
      ) : null}

      {pdfFilled !== null && (mode !== 'add' || addTab === 'manual') ? (
        pdfFilled.warnings.length > 0 ? (
          <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs leading-relaxed text-amber-200">
            <p className="font-semibold">Filled from {pdfFilled.fileName} — please review:</p>
            <ul className="mt-1 list-inside list-disc">
              {pdfFilled.warnings.map((w, wi) => (
                <li key={wi}>{w}</li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="mb-3">
            <Banner kind="success">
              Filled from {pdfFilled.fileName} — please review before saving.
            </Banner>
          </div>
        )
      ) : null}

      {error ? (
        <div className="mb-3">
          <Banner kind="error">{error}</Banner>
        </div>
      ) : null}

      {mode === 'add' && addTab === 'import' ? (
        <FdPdfImportPanel
          knownOwners={knownOwners}
          defaultOwner={defaultOwner}
          initialFiles={batchFiles ?? undefined}
          onImported={() => {
            void onSaved();
          }}
        />
      ) : isClose ? (
        <div className="space-y-3">
          {/* Segmented Matured / Closed choice — aria-pressed house pattern. */}
          <div role="group" aria-label="End state" className="inline-flex rounded-full border border-slate-700/80 bg-slate-900/80 p-0.5">
            {(['matured', 'closed'] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={endChoice === choice}
                onClick={() => { setEndChoice(choice); setConfirmStep(false); }}
                disabled={busy}
                className={`min-h-9 cursor-pointer rounded-full px-3 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50 ${
                  endChoice === choice ? 'bg-slate-700/80 text-gray-100' : 'text-slate-400 hover:text-gray-200'
                }`}
              >
                {choice === 'matured' ? 'Matured' : 'Closed'}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-slate-400">
            {endChoice === 'matured'
              ? 'The FD reached its maturity date. It leaves the active totals and is kept as history.'
              : 'The FD was closed or renewed early. It leaves the active totals, is hidden by default, and is kept as history.'}
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <LabeledField
              label={endChoice === 'matured' ? 'Matured on' : 'Closed on'}
              htmlFor="fd-end-date"
              hint="Optional — defaults to today. Blank stores no date."
            >
              <input
                id="fd-end-date"
                type="date"
                value={endDate}
                onChange={(e) => { setEndDate(e.target.value); setConfirmStep(false); }}
                disabled={busy}
                className={FIELD_CLS}
              />
            </LabeledField>
            <LabeledField
              label="Final maturity amount (₹)"
              htmlFor="fd-end-amount"
              hint="Optional — the amount actually received. Blank keeps the computed value."
            >
              <input
                id="fd-end-amount"
                type="number"
                step="any"
                inputMode="decimal"
                value={amountText}
                onChange={(e) => { setAmountText(e.target.value); setConfirmStep(false); }}
                disabled={busy}
                placeholder="0.00"
                className={FIELD_CLS}
              />
            </LabeledField>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <LabeledField
            label="Owner"
            htmlFor="fd-owner"
            hint={
              isNewOwner
                ? "Type the new member's lowercase slug — never 'all' or 'family'."
                : "Individual family member — never 'all' or 'family'."
            }
          >
            <select
              id="fd-owner"
              value={ownerChoice}
              onChange={(e) => {
                setOwnerChoice(e.target.value);
                setNewOwnerText('');
              }}
              disabled={busy}
              className={FIELD_CLS}
            >
              {ownerOptions.map((o) => (
                <option key={o} value={o}>
                  {ownerLabel(o)}
                </option>
              ))}
              <option value={NEW_OWNER_CHOICE}>+ New owner…</option>
            </select>
            {isNewOwner ? (
              <input
                id="fd-owner-new"
                type="text"
                value={newOwnerText}
                onChange={(e) => setNewOwnerText(e.target.value)}
                disabled={busy}
                autoComplete="off"
                placeholder="e.g. newmember"
                aria-label="New owner slug"
                className={`${FIELD_CLS} mt-2`}
              />
            ) : null}
          </LabeledField>
          <LabeledField label="Bank name" htmlFor="fd-bank">
            <input
              id="fd-bank"
              type="text"
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              disabled={busy}
              placeholder="e.g. SBI"
              className={FIELD_CLS}
            />
          </LabeledField>
          <LabeledField label="Label" htmlFor="fd-label" hint="Optional — e.g. Retirement corpus.">
            <input
              id="fd-label"
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              disabled={busy}
              className={FIELD_CLS}
            />
          </LabeledField>
          <LabeledField label="Principal (₹)" htmlFor="fd-principal">
            <input
              id="fd-principal"
              type="number"
              step="any"
              inputMode="decimal"
              value={principalText}
              onChange={(e) => setPrincipalText(e.target.value)}
              disabled={busy}
              placeholder="0.00"
              className={FIELD_CLS}
            />
          </LabeledField>
          <LabeledField label="Interest rate (% p.a.)" htmlFor="fd-rate" hint="0–30, up to 2 decimals.">
            <input
              id="fd-rate"
              type="number"
              step="0.01"
              inputMode="decimal"
              value={rateText}
              onChange={(e) => setRateText(e.target.value)}
              disabled={busy}
              placeholder="7.25"
              className={FIELD_CLS}
            />
          </LabeledField>
          <LabeledField label="Payout mode" htmlFor="fd-payout" hint={PAYOUT_OPTIONS.find((o) => o.value === payoutMode)?.hint}>
            <select
              id="fd-payout"
              value={payoutMode}
              onChange={(e) => setPayoutMode(e.target.value as PayoutMode)}
              disabled={busy}
              className={FIELD_CLS}
            >
              {PAYOUT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </LabeledField>
          <LabeledField label="Start date" htmlFor="fd-start">
            <input
              id="fd-start"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              disabled={busy}
              className={FIELD_CLS}
            />
          </LabeledField>
          <LabeledField label="Maturity date" htmlFor="fd-maturity">
            <input
              id="fd-maturity"
              type="date"
              value={maturityDate}
              onChange={(e) => setMaturityDate(e.target.value)}
              disabled={busy}
              className={FIELD_CLS}
            />
          </LabeledField>
          <div className="sm:col-span-2">
            <LabeledField label="Notes" htmlFor="fd-notes" hint="Optional — renewal terms, TDS notes, etc.">
              <textarea
                id="fd-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={busy}
                className={`${FIELD_CLS} min-h-14 resize-y py-2`}
              />
            </LabeledField>
          </div>
        </div>
      )}

      {/* Footer: normal actions, or the inline two-step confirm for close. */}
      {isClose ? (
        confirmStep ? (
          <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
            <p className="text-xs leading-relaxed text-amber-200">
              {endChoice === 'matured'
                ? 'Mark this FD as matured? It leaves the active totals and stays as history — nothing is deleted.'
                : 'Close this FD? It leaves the active totals, is hidden by default, and stays as history — nothing is deleted.'}
            </p>
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                className={btn('neutral', 'min-h-9')}
                onClick={() => setConfirmStep(false)}
                disabled={busy}
              >
                Back
              </button>
              <button
                type="button"
                className={btn(endChoice === 'matured' ? 'primary' : 'danger', 'min-h-9')}
                onClick={() => void submitClose()}
                disabled={busy}
              >
                {busy ? 'Saving…' : 'Confirm'}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className={btn('neutral')} onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className={btn(endChoice === 'matured' ? 'primary' : 'danger')}
              onClick={() => setConfirmStep(true)}
              disabled={busy || !fd}
            >
              {endChoice === 'matured' ? 'Mark matured' : 'Close FD'}
            </button>
          </div>
        )
      ) : (
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={btn('neutral')} onClick={onClose} disabled={busy}>
            Cancel
          </button>
          {mode === 'add' && addTab === 'import' ? null : (
            <button
              type="button"
              className={btn('primary')}
              onClick={() => void submitForm()}
              disabled={busy}
            >
              {busy ? 'Saving…' : mode === 'add' ? 'Add FD' : 'Save changes'}
            </button>
          )}
        </div>
      )}
    </ModalShell>
  );
}
