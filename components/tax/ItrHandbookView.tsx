'use client';

/**
 * ITR-2 Handbook & Report (Phase 4B) — the /tax hub's filing-pack view.
 *
 * Renders the pure `buildItrHandbookPack` output (lib/tax/itrHandbook.ts) as
 * portal-ordered schedule cards with 1-click whole-rupee Copy values, a
 * persisted AIS/TIS pre-flight checklist, a Schedule 112A CSV export and a
 * print/save-PDF stylesheet. Data loading mirrors TaxForecastView exactly
 * (loadTaxProfile + fetchAllInvestmentRows + computeTaxReport +
 * computeTaxComparison); ITR-2 is filed per PAN, so Family ('all') gets a
 * pick-an-individual prompt instead of a pack.
 *
 * House rules honoured: money is integer paise formatted via lib/money,
 * dates are YYYY-MM-DD strings read post-mount (useToday), localStorage is
 * only touched inside effects/handlers, clickable buttons carry cursor-pointer,
 * toggles use aria-pressed, and every setState inside an effect lives in the
 * async-IIFE pattern (react-hooks/set-state-in-effect clean).
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Banner, Card, CardTitle, btn } from '@/components/ui';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';
import { ownerLabel } from '@/lib/investments/owners';
import { computeTaxReport, getIndianFY } from '@/lib/investments/taxEngine';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from '@/lib/investments/types';
import { longDateLabel } from '@/lib/dates';
import { formatINR, formatINRWhole } from '@/lib/money';
import { getSupabase } from '@/lib/supabase';
import { bucketByItrQuarter } from '@/lib/tax/itrQuarters';
import {
  buildItrHandbookPack,
  buildSchedule112aCsv,
  type ItrPortalRow,
  type Schedule112aLot,
} from '@/lib/tax/itrHandbook';
import type { AgeGroup, TaxRegime } from '@/lib/tax/rules';
import { computeTaxComparison, type TaxProfileData } from '@/lib/tax/taxProfileCalc';
import { emptyTaxProfile, loadTaxProfile } from '@/lib/tax/taxProfileStore';
import { useToday } from '@/lib/use-today';

// ---------------------------------------------------------------------------
// Constants & pure helpers
// ---------------------------------------------------------------------------

/** Individual PAN holders offered when Family is selected (ITR-2 is per-PAN). */
const PAN_OWNERS = ['dattprasad', 'ashokrao', 'mandakini'] as const;

/** localStorage key shared with TaxHarvesterBrowser (brought-forward STCL/LTCL). */
const BF_LOSSES_KEY = 'my_finance_tax_bf_losses_v1';
type BfLosses = Record<string, { stclMinor: number; ltclMinor: number }>;

/** All-zero payslip block — keeps the pack builder's resolveSalarySide
 *  crash-free on a half-empty profile (mirrors TaxForecastView's guard). */
const ZERO_PAYSLIP = {
  monthsElapsed: 0,
  grossSalaryYtdMinor: 0,
  grossSalaryMonthlyMinor: 0,
  basicYtdMinor: 0,
  basicMonthlyMinor: 0,
  employerNpsYtdMinor: 0,
  employerNpsMonthlyMinor: 0,
  profTaxYtdMinor: 0,
  profTaxMonthlyMinor: 0,
  tdsYtdMinor: 0,
  tdsMonthlyMinor: 0,
};

/**
 * Guarantee the salary block matching `inputMode` exists, so
 * buildItrHandbookPack never throws RangeError on a missing payslip / Form 16.
 */
function withSalaryBlock(profile: TaxProfileData): TaxProfileData {
  if (profile.inputMode === 'payslip') {
    return profile.payslip !== undefined ? profile : { ...profile, payslip: { ...ZERO_PAYSLIP } };
  }
  return profile.form16 !== undefined
    ? profile
    : {
        ...profile,
        form16: {
          grossSalaryMinor: 0,
          basicMinor: 0,
          employerNpsMinor: 0,
          profTaxMinor: 0,
          tdsMinor: 0,
        },
      };
}

/** Per-scope persisted checklist key: itr_checklist:<owner>:<fy>. */
function checklistStorageKey(owner: string, fy: string): string {
  return `itr_checklist:${owner}:${fy}`;
}

/** Stored checklist booleans, or null when absent/unreadable/shape-wrong. */
function readStoredChecklist(owner: string, fy: string): boolean[] | null {
  try {
    const raw = window.localStorage.getItem(checklistStorageKey(owner, fy));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.map((v) => v === true);
  } catch {
    return null;
  }
}

interface ProfileState {
  exists: boolean;
  ageGroup: AgeGroup;
  data: TaxProfileData;
}

// ---------------------------------------------------------------------------
// Presentation sub-components (module-level; hoisted for the view below)
// ---------------------------------------------------------------------------

/** 1-click copy of the clean integer-rupee string, with brief feedback. */
function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    if (typeof navigator === 'undefined' || navigator.clipboard === undefined) return;
    navigator.clipboard.writeText(value).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => {
        // Clipboard denied / unavailable — stay quiet, the value stays visible.
      },
    );
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={copied ? 'Copied to clipboard' : `Copy ${value} for the portal`}
      className="min-w-14 cursor-pointer rounded-md border border-slate-700/80 bg-slate-900/80 px-2 py-1 text-[11px] font-semibold text-slate-400 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60 print:hidden"
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/** One portal row: exact field label, section hint, ₹ value + Copy button.
 *  `tone: 'net'` colours the value by sign (rose payable / emerald refund). */
function PortalRow({
  row,
  strong = false,
  tone,
}: {
  row: ItrPortalRow;
  strong?: boolean;
  tone?: 'net';
}) {
  const valueCls = !row.applicable
    ? 'text-slate-500'
    : tone === 'net'
      ? row.amountMinor > 0
        ? 'text-rose-400'
        : row.amountMinor < 0
          ? 'text-emerald-400'
          : 'text-gray-100'
      : 'text-gray-100';
  return (
    <li className={`flex items-start justify-between gap-3 py-2 ${strong ? 'font-semibold' : ''}`}>
      <div className="min-w-0">
        <p className={`text-sm ${row.applicable ? 'text-gray-200' : 'text-slate-500'}`}>
          {row.label}
        </p>
        <p className="text-[11px] leading-snug text-slate-500">{row.portalHint}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className={`text-sm tabular ${valueCls}`}>{formatINR(row.amountMinor)}</span>
        <CopyButton value={row.copyValue} />
      </div>
    </li>
  );
}

/** Schedule card shell: portal order title + break-inside-avoid print box. */
function ScheduleCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="break-inside-avoid print:border-slate-300 print:bg-white print:p-3 print:shadow-none">
      <h3 className="mb-1 text-sm font-semibold text-gray-100 sm:text-base print:text-black">
        {title}
      </h3>
      {children}
    </Card>
  );
}

/** Compact 5-quarter s.234C table (statutory q1…q5 order from the pack). */
function QuarterTable({
  caption,
  quarters,
}: {
  caption: string;
  quarters: readonly { key: string; label: string; amountMinor: number; copyValue: string; count: number }[];
}) {
  return (
    <div className="mt-3 break-inside-avoid">
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {caption}
      </p>
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-slate-700/80 text-left text-slate-500">
            <th className="py-1 pr-2 font-medium">Quarter (s.234C)</th>
            <th className="py-1 pr-2 text-right font-medium">Items</th>
            <th className="py-1 pr-2 text-right font-medium">Amount</th>
            <th className="py-1 text-right font-medium print:hidden" />
          </tr>
        </thead>
        <tbody>
          {quarters.map((q) => (
            <tr key={q.key} className="border-b border-slate-800/60 last:border-b-0">
              <td className="py-1 pr-2 text-gray-300">{q.label}</td>
              <td className="py-1 pr-2 text-right tabular text-slate-400">{q.count}</td>
              <td className="py-1 pr-2 text-right tabular text-gray-100">
                {formatINRWhole(q.amountMinor)}
              </td>
              <td className="py-1 text-right print:hidden">
                <CopyButton value={q.copyValue} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface ItrHandbookViewProps {
  /** Scope owner slug; 'all' (Family) triggers the per-PAN prompt. */
  owner: string;
  /** FY label in getIndianFY format ('FY 2026-27'); '' while unresolved. */
  fy: string;
  /** Family prompt → hub Owner selector (ITR-2 is filed per PAN). */
  onPickOwner: (owner: string) => void;
}

/**
 * Phase 4B ITR-2 filing pack: loads the owner's tax profile, live ledger
 * dividends and the taxEngine capital-gains report exactly like TaxForecastView,
 * feeds them through buildItrHandbookPack, and renders the portal-ordered
 * schedules with Copy-to-portal values, a persisted pre-flight checklist,
 * Schedule 112A CSV export and print/save-PDF styling.
 */
export default function ItrHandbookView({ owner, fy, onPickOwner }: ItrHandbookViewProps) {
  const today = useToday();
  const [profileState, setProfileState] = useState<ProfileState | null>(null);
  const [holdings, setHoldings] = useState<InvestmentHoldingRow[] | null>(null);
  const [txns, setTxns] = useState<InvestmentTransactionRow[] | null>(null);
  const [bfLosses, setBfLosses] = useState<BfLosses>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** null = follow the recommended regime; set once the user toggles. */
  const [regimeChoice, setRegimeChoice] = useState<TaxRegime | null>(null);
  const [storedChecklist, setStoredChecklist] = useState<boolean[] | null>(null);
  const [show112a, setShow112a] = useState(false);

  // Load profile + ledger rows whenever the scope changes (Family prompt
  // needs no data). FY resolves to '' on the first render (date-derived
  // post-mount), so an empty fy waits for the page to supply it.
  useEffect(() => {
    if (owner === 'all' || fy.trim() === '') return;
    let cancelled = false;
    void (async () => {
      // Reset per-scope UI state: regime re-defaults to the recommendation,
      // checklist re-hydrates from its own owner+fy key.
      setProfileState(null);
      setHoldings(null);
      setTxns(null);
      setNotice(null);
      setLoadError(null);
      setRegimeChoice(null);
      setStoredChecklist(readStoredChecklist(owner, fy));
      // Read stored brought-forward losses BEFORE any await (harvester pattern).
      let stored: BfLosses = {};
      try {
        const raw = window.localStorage.getItem(BF_LOSSES_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as BfLosses;
          if (parsed && typeof parsed === 'object') stored = parsed;
        }
      } catch {
        // ignore unreadable storage
      }
      setBfLosses(stored);
      const supabase = getSupabase();
      const { data: auth } = await supabase.auth.getUser();
      const userId = auth.user?.id;
      const [loaded, holdingsRes, txnsRes] = await Promise.all([
        userId !== undefined
          ? loadTaxProfile(supabase, userId, owner, fy)
          : Promise.resolve({
              exists: false,
              ageGroup: 'below_60' as AgeGroup,
              data: emptyTaxProfile(),
              error: 'Sign in to load your saved tax profile.',
            }),
        fetchAllInvestmentRows<InvestmentHoldingRow>('investment_holdings', '*', 'name'),
        fetchAllInvestmentRows<InvestmentTransactionRow>('investment_transactions', '*', 'txn_date'),
      ]);
      if (cancelled) return;
      setProfileState({ exists: loaded.exists, ageGroup: loaded.ageGroup, data: loaded.data });
      setNotice(loaded.error);
      setLoadError(holdingsRes.error ?? txnsRes.error);
      setHoldings(holdingsRes.rows.map((r) => ({ ...r, units: Number(r.units) })));
      setTxns(txnsRes.rows.map((r) => ({ ...r, units: r.units === null ? null : Number(r.units) })));
    })();
    return () => {
      cancelled = true;
    };
  }, [owner, fy]);

  const scopedHoldings = useMemo(
    () => (holdings === null ? [] : holdings.filter((h) => h.portfolio_owner === owner)),
    [holdings, owner],
  );
  const scopedTxns = useMemo(
    () => (txns === null ? [] : txns.filter((t) => t.portfolio_owner === owner)),
    [txns, owner],
  );

  // FIFO capital-gains report over the owner-scoped rows — same inputs and
  // refDate discipline as TaxForecastView / TaxHarvesterBrowser.
  const report = useMemo(() => {
    if (holdings === null || txns === null || today === null || fy.trim() === '' || owner === 'all') {
      return null;
    }
    return computeTaxReport(scopedHoldings, scopedTxns, fy, {
      refDate: today,
      broughtForwardLosses: bfLosses,
    });
  }, [holdings, txns, today, fy, owner, scopedHoldings, scopedTxns, bfLosses]);

  // Live FY dividends for this PAN (getIndianFY tagging, same rows the
  // dividendSummary grouping would surface).
  const fyDividendRows = useMemo(() => {
    if (txns === null || fy.trim() === '' || owner === 'all') return [];
    return scopedTxns.filter((t) => t.txn_type === 'dividend' && getIndianFY(t.txn_date) === fy);
  }, [txns, scopedTxns, fy, owner]);

  const dividendsMinor = useMemo(() => {
    let total = 0;
    for (const r of fyDividendRows) total += r.amount_minor;
    return total;
  }, [fyDividendRows]);

  // s.234C quarterly splits: dividends by txn_date, realized CG by sellDate.
  const dividendsByQuarter = useMemo(
    () => bucketByItrQuarter(fyDividendRows, (r) => r.txn_date, (r) => r.amount_minor),
    [fyDividendRows],
  );
  const ownerRealizedRows = useMemo(() => {
    if (report === null) return [];
    return report.realizedRows.filter((r) => r.portfolio_owner === owner);
  }, [report, owner]);
  const cgByQuarter = useMemo(
    () => bucketByItrQuarter(ownerRealizedRows, (r) => r.sellDate, (r) => r.gainMinor),
    [ownerRealizedRows],
  );

  // CG heads feeding the comparison (individual-PAN branch only).
  const cgInputs = useMemo(() => {
    if (report === null || owner === 'all') return null;
    const s = report.owners.find((o) => o.portfolio_owner === owner);
    return {
      equityStcgMinor: s?.realizedEquityStcgMinor ?? 0,
      equityLtcgTaxableMinor: s?.usefulLtclMinor ?? 0,
      ltcgHeadroomMinor: s?.ltcgHeadroomMinor ?? 0,
      nonEquityGainMinor: s?.realizedNonEquityMinor ?? 0,
    };
  }, [report, owner]);

  const comparison = useMemo(() => {
    if (profileState === null || cgInputs === null || fy.trim() === '') return null;
    return computeTaxComparison({
      fy,
      ageGroup: profileState.ageGroup,
      profile: withSalaryBlock(profileState.data),
      dividendsMinor,
      ...cgInputs,
    });
  }, [profileState, cgInputs, fy, dividendsMinor]);

  // Toggle default: the recommended winning regime; an explicit choice wins
  // until the owner/FY scope changes (the load effect resets regimeChoice).
  const regime: TaxRegime = regimeChoice ?? comparison?.recommendedRegime ?? 'new';

  const pack = useMemo(() => {
    if (profileState === null || comparison === null || report === null) return null;
    if (fy.trim() === '' || owner === 'all') return null;
    return buildItrHandbookPack({
      owner,
      fy,
      ageGroup: profileState.ageGroup,
      regime,
      comparison,
      profile: withSalaryBlock(profileState.data),
      taxReport: report,
      dividendsByQuarter,
      cgByQuarter,
    });
  }, [profileState, comparison, report, owner, fy, regime, dividendsByQuarter, cgByQuarter]);

  // Checklist rows: stored booleans when the length matches, else all-false.
  const checklistCount = pack?.preFlightChecklist.length ?? 0;
  const checkedItems = useMemo(() => {
    if (storedChecklist !== null && storedChecklist.length === checklistCount && checklistCount > 0) {
      return storedChecklist;
    }
    return Array.from({ length: checklistCount }, () => false);
  }, [storedChecklist, checklistCount]);
  const checkedCount = useMemo(() => {
    let n = 0;
    for (const v of checkedItems) if (v) n += 1;
    return n;
  }, [checkedItems]);

  const toggleChecklistItem = useCallback(
    (index: number) => {
      setStoredChecklist((prev) => {
        const base =
          prev !== null && prev.length === checklistCount
            ? prev
            : Array.from({ length: checklistCount }, () => false);
        const next = base.slice();
        next[index] = !next[index];
        try {
          window.localStorage.setItem(checklistStorageKey(owner, fy), JSON.stringify(next));
        } catch {
          // ignore unwritable storage — the toggle still works in-session.
        }
        return next;
      });
    },
    [checklistCount, owner, fy],
  );

  const resetChecklist = useCallback(() => {
    setStoredChecklist(Array.from({ length: checklistCount }, () => false));
    try {
      window.localStorage.removeItem(checklistStorageKey(owner, fy));
    } catch {
      // ignore unwritable storage
    }
  }, [checklistCount, owner, fy]);

  const exportSchedule112aCsv = useCallback(() => {
    if (pack === null || pack.schedule112a.lots.length === 0) return;
    const csvText = buildSchedule112aCsv(pack.schedule112a.lots);
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `schedule-112a-${owner}-${fy.replace(/\s+/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [pack, owner, fy]);

  const printPack = useCallback(() => {
    window.print();
  }, []);

  const lotCount = pack?.schedule112a.lots.length ?? 0;
  const todayLabel = today !== null ? longDateLabel(today) : '—';

  // Per-PAN guard: ITR-2 is filed per PAN — Family aggregates everyone, so a
  // pack needs one person's profile, capital gains and dividends.
  if (owner === 'all') {
    return (
      <Card>
        <CardTitle>Pick an individual PAN</CardTitle>
        <Banner kind="info">
          ITR-2 is filed per PAN, so the handbook needs one person&apos;s salary profile,
          capital gains and dividends — Family aggregates everyone. Choose whose ITR-2 pack
          to open:
          <span className="mt-2 flex flex-wrap gap-2">
            {PAN_OWNERS.map((o) => (
              <button
                key={o}
                type="button"
                onClick={() => onPickOwner(o)}
                className="min-h-10 cursor-pointer rounded-md border border-slate-700/80 bg-slate-900/80 px-3 py-1.5 text-sm font-semibold text-blue-300 hover:text-blue-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
              >
                {ownerLabel(o)}
              </button>
            ))}
          </span>
        </Banner>
      </Card>
    );
  }

  return (
    <div className="space-y-4 print:space-y-3">
      {notice !== null && (
        <div className="print:hidden"><Banner kind="info">{notice}</Banner></div>
      )}
      {loadError !== null && (
        <div className="print:hidden"><Banner kind="error">{loadError}</Banner></div>
      )}

      {pack === null ? (
        <Card>
          <CardTitle>ITR-2 Handbook — {ownerLabel(owner)} · {fy}</CardTitle>
          <p className="text-sm text-gray-400">Loading ITR-2 pack…</p>
        </Card>
      ) : (
        <>
          {/* Print-only header (screen-hidden): the pack's identity line. */}
          <header className="hidden break-inside-avoid border-b border-slate-400 pb-2 print:block">
            <p className="text-sm font-semibold text-black">
              ITR-2 Filing Pack · {ownerLabel(owner)} · {fy} ({pack.ay}) · {pack.regimeLabel} ·
              Generated {todayLabel}
            </p>
          </header>

          {/* Top action bar: title, export/print actions, badges, regime toggle. */}
          <div className="space-y-3 print:hidden">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-gray-100 sm:text-lg">
                ITR-2 Handbook — {ownerLabel(owner)} · {fy}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="inline-flex"
                  title={lotCount === 0 ? 'No equity LTCG lots realized in this FY — nothing to export.' : undefined}
                >
                  <button
                    type="button"
                    onClick={exportSchedule112aCsv}
                    disabled={lotCount === 0}
                    className={btn('neutral', lotCount === 0 ? 'pointer-events-none' : '')}
                  >
                    Export Schedule 112A CSV
                  </button>
                </span>
                <button type="button" onClick={printPack} className={btn('primary')}>
                  Print / Save PDF Pack
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-slate-700/80 bg-slate-900/80 px-2.5 py-1 text-xs font-semibold tabular text-slate-300">
                {pack.ay}
              </span>
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-300">
                {pack.recommendedForm}
              </span>
              <div
                className="flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/80 p-1"
                role="group"
                aria-label="Filing regime"
              >
                {(['new', 'old'] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={regime === r}
                    onClick={() => setRegimeChoice(r)}
                    className={`min-h-9 cursor-pointer rounded-md px-3 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                      regime === r ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-gray-200'
                    }`}
                  >
                    {r === 'new' ? 'New Regime' : 'Old Regime'}
                  </button>
                ))}
              </div>
            </div>
            {pack.isForecastMode && (
              <p className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-3 text-xs leading-relaxed text-blue-200">
                Built from in-year Payslip forecast — switch to Form 16 (Final) in Salary &amp;
                Other Income before filing on incometax.gov.in.
              </p>
            )}
          </div>

          {/* AIS / TIS pre-flight checklist (persisted per owner + FY). */}
          <Card className="break-inside-avoid print:border-slate-300 print:bg-white print:shadow-none">
            <CardTitle
              right={
                <span className="flex items-center gap-3">
                  <span className="text-xs tabular text-slate-400 print:text-slate-600">
                    {checkedCount} / {checklistCount} checked
                  </span>
                  <button
                    type="button"
                    onClick={resetChecklist}
                    className="cursor-pointer text-xs font-semibold text-slate-400 underline hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60 print:hidden"
                  >
                    Reset
                  </button>
                </span>
              }
            >
              AIS / TIS Pre-Flight Checklist
            </CardTitle>
            <ol className="space-y-2">
              {pack.preFlightChecklist.map((item, i) => (
                <li key={item}>
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                    <input
                      type="checkbox"
                      checked={checkedItems[i] === true}
                      onChange={() => toggleChecklistItem(i)}
                      className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-blue-500"
                    />
                    <span
                      className={
                        checkedItems[i] === true
                          ? 'text-slate-500 line-through'
                          : 'text-gray-300 print:text-black'
                      }
                    >
                      {item}
                    </span>
                  </label>
                </li>
              ))}
            </ol>
          </Card>

          {/* 1. Schedule S — Income from Salary */}
          <ScheduleCard title="1. Schedule S — Income from Salary">
            <ul className="divide-y divide-slate-800/60">
              {pack.scheduleS.map((row, i) => (
                <PortalRow key={row.label} row={row} strong={i === pack.scheduleS.length - 1} />
              ))}
            </ul>
          </ScheduleCard>

          {/* 2. Schedule CG — Capital Gains (+ 234C quarters + 112A preview) */}
          <ScheduleCard title="2. Schedule CG — Capital Gains">
            <ul className="divide-y divide-slate-800/60">
              {pack.scheduleCg.rows.map((row) => (
                <PortalRow key={row.label} row={row} />
              ))}
            </ul>
            <QuarterTable
              caption="Sec 234C — realized capital gains by quarter"
              quarters={pack.scheduleCg.quarters}
            />
            {lotCount > 0 && (
              <div className="mt-3 break-inside-avoid">
                <button
                  type="button"
                  aria-expanded={show112a}
                  onClick={() => setShow112a((v) => !v)}
                  className="cursor-pointer text-xs font-semibold text-blue-300 hover:text-blue-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60 print:hidden"
                >
                  {show112a ? '▾' : '▸'} Schedule 112A — scrip-wise equity LTCG ({lotCount}{' '}
                  {lotCount === 1 ? 'lot' : 'lots'})
                </button>
                <div className={`${show112a ? '' : 'hidden'} print:block`}>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px] text-xs">
                      <thead>
                        <tr className="border-b border-slate-700/80 text-left text-slate-500">
                          <th className="py-1 pr-2 font-medium">ISIN</th>
                          <th className="py-1 pr-2 font-medium">Name of the Share/Unit</th>
                          <th className="py-1 pr-2 text-right font-medium">Units</th>
                          <th className="py-1 pr-2 text-right font-medium">Sale Price/Unit</th>
                          <th className="py-1 pr-2 text-right font-medium">Full Value of Consideration</th>
                          <th className="py-1 pr-2 text-right font-medium">Cost of Acquisition</th>
                          <th className="py-1 pr-2 text-right font-medium">Balance / LTCG</th>
                          <th className="py-1 text-right font-medium">Sell Date</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pack.schedule112a.lots.map((lot: Schedule112aLot, lotIndex: number) => (
                          // Index in the key: Schedule112aLot carries no txn id, and
                          // same-day same-units FIFO lots would otherwise collide.
                          <tr key={`${lot.isin}|${lot.sellDate}|${lot.units}|${lotIndex}`} className="border-b border-slate-800/60">
                            <td className="py-1 pr-2 text-gray-300">{lot.isin === '' ? '—' : lot.isin}</td>
                            <td className="py-1 pr-2 text-gray-300">{lot.name}</td>
                            <td className="py-1 pr-2 text-right tabular text-gray-100">{lot.units}</td>
                            <td className="py-1 pr-2 text-right tabular text-gray-100">
                              {formatINRWhole(lot.salePricePerUnitMinor)}
                            </td>
                            <td className="py-1 pr-2 text-right tabular text-gray-100">
                              {formatINRWhole(lot.fullSaleValueMinor)}
                            </td>
                            <td className="py-1 pr-2 text-right tabular text-gray-100">
                              {formatINRWhole(lot.costOfAcquisitionMinor)}
                            </td>
                            <td className={`py-1 pr-2 text-right tabular ${lot.gainMinor >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {formatINRWhole(lot.gainMinor)}
                            </td>
                            <td className="py-1 text-right tabular text-gray-300">{lot.sellDate}</td>
                          </tr>
                        ))}
                        <tr className="font-semibold">
                          <td className="py-1 pr-2 text-gray-200" colSpan={4}>Total</td>
                          <td className="py-1 pr-2 text-right tabular text-gray-100">
                            {formatINRWhole(pack.schedule112a.fullSaleValueMinor)}
                          </td>
                          <td className="py-1 pr-2 text-right tabular text-gray-100">
                            {formatINRWhole(pack.schedule112a.costOfAcquisitionMinor)}
                          </td>
                          <td className="py-1 pr-2 text-right tabular text-emerald-400">
                            {formatINRWhole(pack.schedule112a.gainMinor)}
                          </td>
                          <td className="py-1" />
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-snug text-slate-500">
                    FMV on 31-Jan-2018 (grandfathering) is not in the ledger — enter it from broker
                    contract notes for lots bought before 01-Feb-2018. Total Expenditure = Cost of
                    Acquisition (no transfer-expense data).
                  </p>
                </div>
              </div>
            )}
          </ScheduleCard>

          {/* 3. Schedule OS — Income from Other Sources (+ 234C dividend quarters) */}
          <ScheduleCard title="3. Schedule OS — Income from Other Sources">
            <ul className="divide-y divide-slate-800/60">
              {pack.scheduleOs.rows.map((row, i) => (
                <PortalRow key={row.label} row={row} strong={i === pack.scheduleOs.rows.length - 1} />
              ))}
            </ul>
            <QuarterTable
              caption="Sec 234C — dividends by quarter"
              quarters={pack.scheduleOs.quarters}
            />
          </ScheduleCard>

          {/* 4. Schedule VI-A — Deductions */}
          <ScheduleCard title="4. Schedule VI-A — Deductions">
            <ul className="divide-y divide-slate-800/60">
              {pack.scheduleViA.map((row) => (
                <PortalRow key={row.label} row={row} />
              ))}
            </ul>
          </ScheduleCard>

          {/* 5. Schedule TDS & Part B-TTI — Final Tax Summary */}
          <ScheduleCard title="5. Schedule TDS & Part B-TTI — Final Tax Summary">
            <ul className="divide-y divide-slate-800/60">
              {pack.scheduleTds.map((row, i) => (
                <PortalRow
                  key={row.label}
                  row={row}
                  strong={i >= 3}
                  tone={i === pack.scheduleTds.length - 1 ? 'net' : undefined}
                />
              ))}
            </ul>
          </ScheduleCard>
        </>
      )}
    </div>
  );
}
