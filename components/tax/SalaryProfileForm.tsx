'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Banner, Card, CardTitle, Field, btn, inputCls } from '@/components/ui';
import { ownerLabel } from '@/lib/investments/owners';
import { getSupabase } from '@/lib/supabase';
import { formatINR, formatINRWhole, parseMoneyToMinor } from '@/lib/money';
import { toISODate } from '@/lib/dates';
import { parseFyStartYear, type AgeGroup } from '@/lib/tax/rules';
import {
  projectAnnualFromPayslip,
  type Form16Inputs,
  type PayslipInputs,
  type TaxProfileData,
} from '@/lib/tax/taxProfileCalc';
import {
  loadTaxProfile,
  saveTaxProfile,
  deleteTaxProfile,
  type TaxProfilePayload,
} from '@/lib/tax/taxProfileStore';

// ---------------------------------------------------------------------------
// Constants & pure helpers
// ---------------------------------------------------------------------------

const AGE_ORDER: AgeGroup[] = ['below_60', 'senior_60_79', 'super_80_plus'];
const AGE_LABELS: Record<AgeGroup, string> = {
  below_60: 'Below 60',
  senior_60_79: 'Senior 60–79',
  super_80_plus: 'Super Senior 80+',
};
const MODE_LABELS: Record<'payslip' | 'form16', string> = {
  payslip: 'Payslip Forecast (In-Year)',
  form16: 'Form 16 (Final)',
};

/** Every text state key of the form (ageGroup / inputMode are not strings). */
type TextKey =
  | 'monthsRemaining'
  | 'grossYtd' | 'grossMonthly' | 'basicMonthly' | 'npsMonthly' | 'profTaxMonthly' | 'tdsYtd' | 'tdsMonthly'
  | 'form16Gross' | 'form16Exempt' | 'form16Basic' | 'form16Nps' | 'form16ProfTax' | 'form16Tds'
  | 'savingsInterest' | 'fdInterest' | 'sgbInterest'
  | 'sec80C' | 'sec80D' | 'sec80CCD1B' | 'sec80TT' | 'sec24b'
  | 'otherTds' | 'advanceTax';

interface SalaryFormState {
  ageGroup: AgeGroup;
  inputMode: 'payslip' | 'form16';
  monthsRemaining: string;
  grossYtd: string;
  grossMonthly: string;
  basicMonthly: string;
  npsMonthly: string;
  profTaxMonthly: string;
  tdsYtd: string;
  tdsMonthly: string;
  form16Gross: string;
  form16Exempt: string;
  form16Basic: string;
  form16Nps: string;
  form16ProfTax: string;
  form16Tds: string;
  savingsInterest: string;
  fdInterest: string;
  sgbInterest: string;
  sec80C: string;
  sec80D: string;
  sec80CCD1B: string;
  sec80TT: string;
  sec24b: string;
  otherTds: string;
  advanceTax: string;
}

/** Rupee string → integer paise. Empty = 0; unparseable = 0 (calc clamps anyway). */
function toMinor(s: string): number {
  const t = s.trim();
  if (t === '') return 0;
  try {
    return parseMoneyToMinor(t);
  } catch {
    return 0;
  }
}

/** Integer paise → editable rupee string ('' for zero, so fields read clean). */
function rupeeInput(minor: number): string {
  return minor > 0 ? String(minor / 100) : '';
}

function clampMonths(s: string): number {
  const n = Math.round(Number(s));
  return Number.isFinite(n) ? Math.min(12, Math.max(0, n)) : 0;
}

/**
 * Months remaining in the FY, suggested from today's date (ISO strings compare
 * lexicographically). Past FY → 0, future FY → 12, current FY → whole months
 * left after April 1. Must only run post-mount (uses `new Date()`).
 */
function suggestMonthsRemaining(fy: string, today: string): number {
  const startYear = parseFyStartYear(fy);
  if (startYear === null) return 12;
  if (today < `${startYear}-04-01`) return 12;
  if (today > `${startYear + 1}-03-31`) return 0;
  const elapsed = (Number(today.slice(0, 4)) - startYear) * 12 + (Number(today.slice(5, 7)) - 4);
  return Math.min(12, Math.max(0, 12 - elapsed));
}

function emptyForm(): SalaryFormState {
  return {
    ageGroup: 'below_60',
    inputMode: 'payslip',
    monthsRemaining: '',
    grossYtd: '', grossMonthly: '', basicMonthly: '', npsMonthly: '',
    profTaxMonthly: '', tdsYtd: '', tdsMonthly: '',
    form16Gross: '', form16Exempt: '', form16Basic: '', form16Nps: '',
    form16ProfTax: '', form16Tds: '',
    savingsInterest: '', fdInterest: '', sgbInterest: '',
    sec80C: '', sec80D: '', sec80CCD1B: '', sec80TT: '', sec24b: '',
    otherTds: '', advanceTax: '',
  };
}

/** Stored profile → form strings. Missing payslip block gets the date-based suggestion. */
function formFromProfile(profile: TaxProfileData, ageGroup: AgeGroup, fy: string): SalaryFormState {
  const p = profile.payslip;
  const f = profile.form16;
  const d = profile.deductions;
  const o = profile.otherIncome;
  const t = profile.taxesPaid;
  const monthsRemaining = p !== undefined
    ? String(12 - Math.min(12, Math.max(0, p.monthsElapsed)))
    : String(suggestMonthsRemaining(fy, toISODate(new Date())));
  return {
    ...emptyForm(),
    ageGroup,
    inputMode: profile.inputMode,
    monthsRemaining,
    grossYtd: rupeeInput(p?.grossSalaryYtdMinor ?? 0),
    grossMonthly: rupeeInput(p?.grossSalaryMonthlyMinor ?? 0),
    basicMonthly: rupeeInput(p?.basicMonthlyMinor ?? 0),
    npsMonthly: rupeeInput(p?.employerNpsMonthlyMinor ?? 0),
    profTaxMonthly: rupeeInput(p?.profTaxMonthlyMinor ?? 0),
    tdsYtd: rupeeInput(p?.tdsYtdMinor ?? 0),
    tdsMonthly: rupeeInput(p?.tdsMonthlyMinor ?? 0),
    form16Gross: rupeeInput(f?.grossSalaryMinor ?? 0),
    form16Exempt: rupeeInput(f?.exemptAllowancesMinor ?? 0),
    form16Basic: rupeeInput(f?.basicMinor ?? 0),
    form16Nps: rupeeInput(f?.employerNpsMinor ?? 0),
    form16ProfTax: rupeeInput(f?.profTaxMinor ?? 0),
    form16Tds: rupeeInput(f?.tdsMinor ?? 0),
    savingsInterest: rupeeInput(o.interestIncomeMinor),
    fdInterest: rupeeInput(o.fdInterestMinor ?? 0),
    sgbInterest: rupeeInput(o.sgbInterestMinor ?? 0),
    sec80C: rupeeInput(d.sec80CMinor),
    sec80D: rupeeInput(d.sec80DMinor ?? 0),
    sec80CCD1B: rupeeInput(d.sec80CCD1BMinor),
    // One field feeds both 80TTA/80TTB; the calc picks by age group.
    sec80TT: rupeeInput(Math.max(d.sec80TTAMinor, d.sec80TTBMinor)),
    sec24b: rupeeInput(d.sec24bMinor),
    otherTds: rupeeInput(t.otherTdsMinor ?? 0),
    advanceTax: rupeeInput(t.advanceTaxMinor),
  };
}

function buildPayslipInputs(f: SalaryFormState): PayslipInputs {
  const remaining = clampMonths(f.monthsRemaining);
  const elapsed = 12 - remaining;
  const basicMonthly = toMinor(f.basicMonthly);
  const npsMonthly = toMinor(f.npsMonthly);
  const profTaxMonthly = toMinor(f.profTaxMonthly);
  return {
    monthsElapsed: elapsed,
    grossSalaryYtdMinor: toMinor(f.grossYtd),
    grossSalaryMonthlyMinor: toMinor(f.grossMonthly),
    // YTD Basic/NPS/Prof-Tax are not collected: flat-run-rate derivation
    // (monthly × months elapsed) keeps them consistent with the projection.
    basicYtdMinor: basicMonthly * elapsed,
    basicMonthlyMinor: basicMonthly,
    employerNpsYtdMinor: npsMonthly * elapsed,
    employerNpsMonthlyMinor: npsMonthly,
    profTaxYtdMinor: profTaxMonthly * elapsed,
    profTaxMonthlyMinor: profTaxMonthly,
    tdsYtdMinor: toMinor(f.tdsYtd),
    tdsMonthlyMinor: toMinor(f.tdsMonthly),
  };
}

function buildForm16Inputs(f: SalaryFormState): Form16Inputs {
  return {
    grossSalaryMinor: toMinor(f.form16Gross),
    exemptAllowancesMinor: toMinor(f.form16Exempt),
    basicMinor: toMinor(f.form16Basic),
    employerNpsMinor: toMinor(f.form16Nps),
    profTaxMinor: toMinor(f.form16ProfTax),
    tdsMinor: toMinor(f.form16Tds),
  };
}

function buildPayload(form: SalaryFormState): TaxProfilePayload {
  return {
    ageGroup: form.ageGroup,
    data: {
      inputMode: form.inputMode,
      payslip: form.inputMode === 'payslip' ? buildPayslipInputs(form) : undefined,
      form16: form.inputMode === 'form16' ? buildForm16Inputs(form) : undefined,
      deductions: {
        sec80CMinor: toMinor(form.sec80C),
        sec80DMinor: toMinor(form.sec80D),
        sec80CCD1BMinor: toMinor(form.sec80CCD1B),
        sec80TTAMinor: toMinor(form.sec80TT),
        sec80TTBMinor: toMinor(form.sec80TT),
        sec24bMinor: toMinor(form.sec24b),
      },
      otherIncome: {
        interestIncomeMinor: toMinor(form.savingsInterest),
        fdInterestMinor: toMinor(form.fdInterest),
        sgbInterestMinor: toMinor(form.sgbInterest),
        otherIncomeMinor: 0,
      },
      taxesPaid: {
        tdsMinor: 0, // salary-side TDS lives in the payslip / Form 16 block
        otherTdsMinor: toMinor(form.otherTds),
        advanceTaxMinor: toMinor(form.advanceTax),
      },
    },
  };
}

/** Read-only dividend total from the investment ledger for (owner, FY). */
async function loadDividendsMinor(supabase: SupabaseClient, owner: string, fy: string): Promise<number> {
  const startYear = parseFyStartYear(fy);
  if (startYear === null) return 0;
  const { data, error } = await supabase
    .from('investment_transactions')
    .select('amount_minor')
    .eq('portfolio_owner', owner)
    .eq('txn_type', 'dividend')
    .gte('txn_date', `${startYear}-04-01`)
    .lte('txn_date', `${startYear + 1}-03-31`);
  if (error !== null || data === null) return 0;
  let total = 0;
  for (const r of data) {
    if (typeof r.amount_minor === 'number' && Number.isFinite(r.amount_minor)) total += r.amount_minor;
  }
  return total;
}

// ---------------------------------------------------------------------------
// Small presentational helpers
// ---------------------------------------------------------------------------

interface NumFieldProps {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onCh: (value: string) => void;
  type?: string;
  min?: number;
  max?: number;
}

function NumField({ id, label, hint, value, onCh, type, min, max }: NumFieldProps) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <input
        id={id}
        type={type ?? 'text'}
        inputMode={type === 'number' ? 'numeric' : undefined}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onCh(e.target.value)}
        className={`${inputCls} tabular`}
      />
    </Field>
  );
}

function SectionGrid({ title, cols, children }: { title: string; cols: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">{title}</legend>
      <div className={`grid gap-4 ${cols}`}>{children}</div>
    </fieldset>
  );
}

type Status = 'idle' | 'loading' | 'dirty' | 'saving' | 'saved' | 'error';

// Field grids (data-driven; labels carry the statutory caps as hints).
const PAYSLIP_FIELDS: { key: TextKey; id: string; label: string; hint?: string }[] = [
  { key: 'grossYtd', id: 'sp-gross-ytd', label: 'YTD Gross Salary (₹)' },
  { key: 'grossMonthly', id: 'sp-gross-m', label: 'Monthly Gross Salary (₹)' },
  { key: 'basicMonthly', id: 'sp-basic-m', label: 'Monthly Basic + DA (₹)', hint: 'Base for the 80CCD(2) 14% NPS cap' },
  { key: 'npsMonthly', id: 'sp-nps-m', label: 'Monthly Employer NPS (₹)' },
  { key: 'profTaxMonthly', id: 'sp-proftax-m', label: 'Monthly Prof. Tax (₹)' },
  { key: 'tdsYtd', id: 'sp-tds-ytd', label: 'YTD TDS (₹)' },
  { key: 'tdsMonthly', id: 'sp-tds-m', label: 'Monthly TDS (₹)' },
];

const FORM16_FIELDS: { key: TextKey; id: string; label: string; hint?: string }[] = [
  { key: 'form16Gross', id: 'sp16-gross', label: 'Part B Gross Salary (₹)' },
  { key: 'form16Exempt', id: 'sp16-exempt', label: 'Exempt Allowances — HRA / LTA (₹)', hint: 'Not taxable; netted off Part B gross' },
  { key: 'form16Basic', id: 'sp16-basic', label: 'Basic + DA (₹)', hint: 'Base for the 80CCD(2) 14% NPS cap' },
  { key: 'form16Nps', id: 'sp16-nps', label: 'Employer NPS (₹)' },
  { key: 'form16ProfTax', id: 'sp16-proftax', label: 'Prof. Tax (₹)' },
  { key: 'form16Tds', id: 'sp16-tds', label: 'Part A Total TDS Deducted (₹)' },
];

const INTEREST_FIELDS: { key: TextKey; id: string; label: string; hint?: string }[] = [
  { key: 'savingsInterest', id: 'sp-sav-int', label: 'Savings Bank Interest (₹)', hint: 'Base for the 80TTA / 80TTB deduction' },
  { key: 'fdInterest', id: 'sp-fd-int', label: 'FD / Other Interest (₹)' },
  { key: 'sgbInterest', id: 'sp-sgb-int', label: 'SGB Interest (₹)', hint: 'SGB redemption gains at maturity are exempt' },
];

const DEDUCTION_FIELDS: { key: TextKey; id: string; label: string; hint?: string }[] = [
  { key: 'sec80C', id: 'sp-80c', label: '80C (₹)', hint: 'Cap ₹1.5L (80CCE)' },
  { key: 'sec80D', id: 'sp-80d', label: '80D — Self + Parents (₹)', hint: 'Cap ₹50k below 60 / ₹1L senior' },
  { key: 'sec80CCD1B', id: 'sp-80ccd1b', label: '80CCD(1B) — NPS (₹)', hint: 'Cap ₹50k' },
  { key: 'sec80TT', id: 'sp-80tt', label: '80TTA / 80TTB — Interest (₹)', hint: 'Below 60: 80TTA cap ₹10k · 60+: 80TTB cap ₹50k' },
  { key: 'sec24b', id: 'sp-24b', label: '24(b) — Home Loan Interest (₹)', hint: 'Cap ₹2L (self-occupied)' },
];

const TAXES_PAID_FIELDS: { key: TextKey; id: string; label: string; hint?: string }[] = [
  { key: 'otherTds', id: 'sp-other-tds', label: 'Other TDS — 194 / 195 (₹)', hint: 'Dividends, FD interest, rent — non-salary TDS' },
  { key: 'advanceTax', id: 'sp-advance-tax', label: 'Advance / Self-Assessment Tax (₹)' },
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Phase 2B salary / other-income input panel for the /tax hub. Persists one
 * (owner, FY) row in public.tax_profiles via lib/tax/taxProfileStore; all
 * money inputs are rupee strings converted cleanly to/from integer paise.
 * Dividends are read-only (auto-pulled from the investment ledger).
 */
export default function SalaryProfileForm({ owner, fy }: { owner: string; fy: string }) {
  const [form, setForm] = useState<SalaryFormState>(emptyForm);
  const [status, setStatus] = useState<Status>('loading');
  const [loadNotice, setLoadNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [dividendsMinor, setDividendsMinor] = useState<number | null>(null);
  const [profileExists, setProfileExists] = useState<boolean>(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<boolean>(false);

  // Load the stored profile + ledger dividends whenever the scope changes.
  // Post-mount only (the suggestion path reads `new Date()`).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setStatus('loading');
      setSaveError(null);
      const supabase = getSupabase();
      const { data: auth } = await supabase.auth.getUser();
      const userId = auth.user?.id;
      if (userId === undefined) {
        if (!cancelled) {
          setForm(emptyForm());
          setDividendsMinor(0);
          setLoadNotice('Sign in to load your saved tax profile.');
          setStatus('idle');
        }
        return;
      }
      const [loaded, divs] = await Promise.all([
        loadTaxProfile(supabase, userId, owner, fy),
        loadDividendsMinor(supabase, owner, fy),
      ]);
      if (cancelled) return;
      setForm(formFromProfile(loaded.data, loaded.ageGroup, fy));
      setDividendsMinor(divs);
      setProfileExists(loaded.exists);
      setShowDeleteConfirm(false);
      setDeleteError(null);
      setLoadNotice(
        loaded.error !== null
          ? `Tax profile table unavailable — showing empty defaults (${loaded.error}).`
          : null,
      );
      setStatus('idle');
    })();
    return () => {
      cancelled = true;
    };
  }, [owner, fy]);

  const set = useCallback(<K extends keyof SalaryFormState>(key: K, value: SalaryFormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setStatus((s) => (s === 'loading' || s === 'saving' ? s : 'dirty'));
  }, []);

  const projection = useMemo(
    () => (form.inputMode === 'payslip' ? projectAnnualFromPayslip(buildPayslipInputs(form)) : null),
    [form],
  );

  const onSave = useCallback(async () => {
    setStatus('saving');
    setSaveError(null);
    const supabase = getSupabase();
    const { data: auth } = await supabase.auth.getUser();
    const userId = auth.user?.id;
    if (userId === undefined) {
      setSaveError('Sign in to save your tax profile.');
      setStatus('error');
      return;
    }
    const result = await saveTaxProfile(supabase, userId, owner, fy, buildPayload(form));
    if (result.ok) {
      setStatus('saved');
      setProfileExists(true);
      setShowDeleteConfirm(false);
    } else {
      setSaveError(result.error);
      setStatus('error');
    }
  }, [form, owner, fy]);

  const onDelete = useCallback(async () => {
    setStatus('saving');
    setDeleteError(null);
    const supabase = getSupabase();
    const { data: auth } = await supabase.auth.getUser();
    const userId = auth.user?.id;
    if (userId === undefined) {
      setDeleteError('Sign in to delete your tax profile.');
      setStatus('error');
      return;
    }
    const result = await deleteTaxProfile(supabase, userId, owner, fy);
    if (result.ok) {
      setForm(emptyForm());
      setProfileExists(false);
      setShowDeleteConfirm(false);
      setStatus('saved');
    } else {
      setDeleteError(result.error);
      setStatus('error');
    }
  }, [owner, fy]);

  const remaining = clampMonths(form.monthsRemaining);
  const statusLine =
    status === 'saved' ? <span className="text-emerald-400">Saved ✓</span>
    : status === 'dirty' ? <span className="text-amber-300">Unsaved changes</span>
    : status === 'saving' ? <span className="text-gray-400">Saving…</span>
    : status === 'loading' ? <span className="text-gray-400">Loading stored profile…</span>
    : null;

  return (
    <Card>
      <CardTitle right={<span aria-live="polite" className="text-xs tabular">{statusLine}</span>}>
        Salary &amp; Other Income — {ownerLabel(owner)} · {fy}
      </CardTitle>

      {loadNotice !== null && (
        <div className="mb-4"><Banner kind="info">{loadNotice}</Banner></div>
      )}
      {saveError !== null && (
        <div className="mb-4"><Banner kind="error">{saveError}</Banner></div>
      )}

      {deleteError !== null && (
        <div className="mb-4"><Banner kind="error">{deleteError}</Banner></div>
      )}

      <div className="space-y-6">
        {/* Profile basics: age bracket + input-mode toggle */}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Age bracket" htmlFor="sp-age">
            <select
              id="sp-age"
              value={form.ageGroup}
              onChange={(e) => set('ageGroup', e.target.value as AgeGroup)}
              className={`${inputCls} cursor-pointer`}
            >
              {AGE_ORDER.map((a) => (
                <option key={a} value={a}>{AGE_LABELS[a]}</option>
              ))}
            </select>
          </Field>
          <div className="min-w-0">
            <span id="sp-mode-label" className="mb-1 block text-xs font-medium text-gray-400">Input mode</span>
            <div role="group" aria-labelledby="sp-mode-label" className="flex gap-2">
              {(Object.keys(MODE_LABELS) as ('payslip' | 'form16')[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={form.inputMode === m}
                  onClick={() => set('inputMode', m)}
                  className={`${btn(form.inputMode === m ? 'primary' : 'neutral')} flex-1 text-xs`}
                >
                  {MODE_LABELS[m]}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Salary inputs (mode-dependent) */}
        {form.inputMode === 'payslip' ? (
          <SectionGrid title="Payslip — in-year run rate" cols="sm:grid-cols-3">
            <Field label="Months remaining in FY" htmlFor="sp-rem" hint="Auto-suggested from today · 0–12">
              <input
                id="sp-rem"
                type="number"
                min={0}
                max={12}
                inputMode="numeric"
                value={form.monthsRemaining}
                onChange={(e) => set('monthsRemaining', e.target.value)}
                className={`${inputCls} tabular`}
              />
            </Field>
            {PAYSLIP_FIELDS.map((f) => (
              <NumField key={f.key} id={f.id} label={f.label} hint={f.hint} value={form[f.key]} onCh={(v) => set(f.key, v)} />
            ))}
          </SectionGrid>
        ) : (
          <SectionGrid title="Form 16 — final figures" cols="sm:grid-cols-3">
            {FORM16_FIELDS.map((f) => (
              <NumField key={f.key} id={f.id} label={f.label} hint={f.hint} value={form[f.key]} onCh={(v) => set(f.key, v)} />
            ))}
          </SectionGrid>
        )}

        {/* Live read-only projection strip (payslip mode only) */}
        {projection !== null && (
          <div aria-label="Projected full-FY summary" className="rounded-lg border border-slate-700/80 bg-slate-900/80 px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
              Projected full-FY summary · {12 - remaining} mo elapsed / {remaining} mo remaining
            </p>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-5">
              {([
                ['Gross Salary', projection.grossSalaryMinor],
                ['Basic + DA', projection.basicMinor],
                ['Employer NPS', projection.employerNpsMinor],
                ['Prof. Tax', projection.profTaxMinor],
                ['TDS', projection.tdsMinor],
              ] as const).map(([label, minor]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-[11px] text-slate-500">{label}</dt>
                  <dd className="truncate text-sm tabular text-gray-100">{formatINRWhole(minor)}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}

        {/* Other income */}
        <SectionGrid title="Other income" cols="sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Dividends — from ledger (read-only)" htmlFor="sp-div" hint={`Auto-pulled for ${owner} · ${fy}`}>
            <input
              id="sp-div"
              readOnly
              value={dividendsMinor === null ? '…' : formatINR(dividendsMinor)}
              className={`${inputCls} tabular cursor-default text-gray-300`}
            />
          </Field>
          {INTEREST_FIELDS.map((f) => (
            <NumField key={f.key} id={f.id} label={f.label} hint={f.hint} value={form[f.key]} onCh={(v) => set(f.key, v)} />
          ))}
        </SectionGrid>

        {/* Deductions (old regime; 80CCD(2) employer NPS rides with salary) */}
        <SectionGrid title="Deductions — old regime" cols="sm:grid-cols-2 lg:grid-cols-5">
          {DEDUCTION_FIELDS.map((f) => (
            <NumField key={f.key} id={f.id} label={f.label} hint={f.hint} value={form[f.key]} onCh={(v) => set(f.key, v)} />
          ))}
        </SectionGrid>

        {/* Taxes paid */}
        <SectionGrid title="Taxes paid" cols="sm:grid-cols-2">
          {TAXES_PAID_FIELDS.map((f) => (
            <NumField key={f.key} id={f.id} label={f.label} hint={f.hint} value={form[f.key]} onCh={(v) => set(f.key, v)} />
          ))}
        </SectionGrid>

        {/* Save row */}
        <div className="flex flex-wrap items-center gap-3 border-t border-gray-800 pt-4">
          <button
            type="button"
            onClick={() => void onSave()}
            disabled={status === 'saving' || status === 'loading'}
            className={btn('primary')}
          >
            {status === 'saving' ? 'Saving…' : 'Save profile'}
          </button>
          {profileExists && (
            <button
              type="button"
              onClick={() => setShowDeleteConfirm(!showDeleteConfirm)}
              disabled={status === 'saving' || status === 'loading'}
              className={btn('danger')}
            >
              {showDeleteConfirm ? 'Cancel' : 'Delete profile'}
            </button>
          )}
          {showDeleteConfirm && (
            <button
              type="button"
              onClick={() => void onDelete()}
              disabled={status === 'saving' || status === 'loading'}
              className={`${btn('danger')} ring-2 ring-red-500`}
            >
              Confirm delete
            </button>
          )}
          <span className="ml-auto text-[11px] text-gray-500">
            Stored per PAN &amp; FY in tax_profiles · inputs in ₹, saved as paise
          </span>
        </div>
      </div>
    </Card>
  );
}
