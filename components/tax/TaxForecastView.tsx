'use client';

import { useEffect, useMemo, useState } from 'react';
import { Banner, Card, CardTitle, btn } from '@/components/ui';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';
import { groupDividendsByFY } from '@/lib/investments/dividendSummary';
import { ownerLabel } from '@/lib/investments/owners';
import { computeTaxReport } from '@/lib/investments/taxEngine';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from '@/lib/investments/types';
import { formatINR, formatINRWhole } from '@/lib/money';
import { getSupabase } from '@/lib/supabase';
import { parseFyStartYear, type AgeGroup } from '@/lib/tax/rules';
import {
  computeTaxComparison,
  type RegimeOutcome,
  type TaxProfileData,
} from '@/lib/tax/taxProfileCalc';
import { emptyTaxProfile, loadTaxProfile } from '@/lib/tax/taxProfileStore';
import { useToday } from '@/lib/use-today';

// ---------------------------------------------------------------------------
// Types & constants
// ---------------------------------------------------------------------------

/** Tabs this view can deep-link to from its CTAs / suggestion cards. */
export type ForecastTabId = 'salary' | 'cg';

export interface TaxForecastViewProps {
  /** Scope owner slug ('all' = Family). Profiles are per-PAN, so 'all' has none. */
  owner: string;
  /** FY label in getIndianFY format ('FY 2026-27'); '' while unresolved. */
  fy: string;
  /** Deep-link callback: CTA → 'salary', LTCG-headroom card → 'cg'. */
  onGoToTab: (tab: ForecastTabId) => void;
}

interface ProfileState {
  exists: boolean;
  ageGroup: AgeGroup;
  data: TaxProfileData;
}

/** localStorage key shared with TaxHarvesterBrowser (brought-forward STCL/LTCL). */
const BF_LOSSES_KEY = 'my_finance_tax_bf_losses_v1';
type BfLosses = Record<string, { stclMinor: number; ltclMinor: number }>;

/** All-zero payslip block — keeps computeTaxComparison crash-free on empty profiles. */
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

/** 'nps' (any casing/trim) never contributes dividends to a forecast. */
function isNpsOwner(owner: string): boolean {
  return String(owner ?? '').trim().toLowerCase() === 'nps';
}

/**
 * Guarantee the salary block matching `inputMode` exists, so
 * computeTaxComparison never throws on a half-empty profile: a missing
 * payslip / Form 16 block is filled with all-zero figures (CG + dividend
 * estimates still render).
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

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * Next statutory advance-tax deadline (15 Jun / 15 Sep / 15 Dec / 15 Mar) on
 * or after `todayIso`, for the FY starting in `startYear`. The Mar deadline
 * falls in the next calendar year; past 15 Mar the next one is 15 Jun of
 * `startYear + 1`. ISO strings compare lexicographically.
 */
function nextAdvanceDeadline(todayIso: string, startYear: number): string {
  const candidates: { month: number; year: number }[] = [
    { month: 6, year: startYear },
    { month: 9, year: startYear },
    { month: 12, year: startYear },
    { month: 3, year: startYear + 1 },
  ];
  for (const c of candidates) {
    const iso = `${c.year}-${String(c.month).padStart(2, '0')}-15`;
    if (iso >= todayIso) return `${MONTH_SHORT[c.month - 1]} 15, ${c.year}`;
  }
  return `Jun 15, ${startYear + 1}`;
}

/** Effective rate = total tax / gross income, '—' when there is no income. */
function effectiveRatePct(outcome: RegimeOutcome): string {
  if (outcome.grossIncomeMinor <= 0) return '—';
  return `${((outcome.totalTaxMinor / outcome.grossIncomeMinor) * 100).toFixed(2)}%`;
}
// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Phase 2C Forecast & Regime dashboard for the /tax hub. Combines the
 * active owner's saved tax_profiles row (Salary & Other Income tab), live
 * ledger dividends (dividendSummary grouping) and the taxEngine capital-gains
 * report (realized STCG / taxable LTCG / ₹1.25L headroom / non-equity gains)
 * into computeTaxComparison, then renders the Quicko-style regime winner
 * banner, the full side-by-side liability table, the Sec 234B/234C advance-
 * tax alert and prioritised tax-saver cards. No salary profile yet → clean
 * CTA to the Salary tab, while the CG + dividend estimate still shows.
 *
 * All date reads happen post-mount (useToday / the load effect), never during
 * render; investment rows load via the same paginated fetchAll + computeTaxReport
 * pattern TaxHarvesterBrowser uses (brought-forward losses included).
 */
export default function TaxForecastView({ owner, fy, onGoToTab }: TaxForecastViewProps) {
  const today = useToday();
  const [profileState, setProfileState] = useState<ProfileState | null>(null);
  const [holdings, setHoldings] = useState<InvestmentHoldingRow[] | null>(null);
  const [txns, setTxns] = useState<InvestmentTransactionRow[] | null>(null);
  const [bfLosses, setBfLosses] = useState<BfLosses>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Load profile + ledger rows whenever the scope changes. The FY selector
  // resolves to '' on the very first render (date-derived post-mount), so an
  // empty fy waits for the page to supply it.
  useEffect(() => {
    if (fy.trim() === '') return;
    let cancelled = false;
    void (async () => {
      setProfileState(null);
      setHoldings(null);
      setTxns(null);
      setNotice(null);
      setLoadError(null);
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
    () => (holdings === null ? [] : owner === 'all' ? holdings : holdings.filter((h) => h.portfolio_owner === owner)),
    [holdings, owner],
  );
  const scopedTxns = useMemo(
    () => (txns === null ? [] : owner === 'all' ? txns : txns.filter((t) => t.portfolio_owner === owner)),
    [txns, owner],
  );

  // FIFO capital-gains report over the owner-scoped rows — same inputs and
  // refDate discipline as TaxHarvesterBrowser (refDate is the mounted today).
  const report = useMemo(() => {
    if (holdings === null || txns === null || today === null || fy.trim() === '') return null;
    return computeTaxReport(scopedHoldings, scopedTxns, fy, {
      refDate: today,
      broughtForwardLosses: bfLosses,
    });
  }, [holdings, txns, today, fy, scopedHoldings, scopedTxns, bfLosses]);

  // CG heads feeding the comparison: equity STCG, LTCG above the ₹1.25L
  // exemption, remaining headroom, and slab-rate non-equity gains.
  const cgInputs = useMemo(() => {
    if (report === null) return null;
    if (owner === 'all') {
      const f = report.familyTotals;
      let usefulLtcg = 0;
      for (const o of report.owners) usefulLtcg += o.usefulLtclMinor;
      return {
        equityStcgMinor: f.realizedEquityStcgMinor,
        equityLtcgTaxableMinor: usefulLtcg,
        ltcgHeadroomMinor: f.totalLtcgHeadroomMinor,
        nonEquityGainMinor: f.realizedNonEquityMinor,
      };
    }
    const s = report.owners.find((o) => o.portfolio_owner === owner);
    return {
      equityStcgMinor: s?.realizedEquityStcgMinor ?? 0,
      equityLtcgTaxableMinor: s?.usefulLtclMinor ?? 0,
      ltcgHeadroomMinor: s?.ltcgHeadroomMinor ?? 0,
      nonEquityGainMinor: s?.realizedNonEquityMinor ?? 0,
    };
  }, [report, owner]);

  // Live FY dividends for the scope, via the shared dividendSummary grouping.
  const dividendsMinor = useMemo(() => {
    if (txns === null || fy.trim() === '') return 0;
    const rows = owner === 'all' ? txns.filter((t) => !isNpsOwner(t.portfolio_owner)) : scopedTxns;
    const group = groupDividendsByFY(rows).find((g) => g.fy === fy);
    return group?.totalMinor ?? 0;
  }, [txns, scopedTxns, owner, fy]);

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

  const ready =
    profileState !== null && holdings !== null && txns !== null && today !== null && comparison !== null;

  // Pre-computed, narrowed values (TS cannot narrow through the `ready` flag).
  const startYear = parseFyStartYear(fy);
  const deadlineLabel =
    today !== null && startYear !== null ? nextAdvanceDeadline(today, startYear) : null;
  const regimeDiffMinor =
    comparison === null
      ? 0
      : Math.abs(comparison.newRegime.totalTaxMinor - comparison.oldRegime.totalTaxMinor);
  const showProfileCta = profileState !== null && !profileState.exists;

  return (
    <Card>
      <CardTitle>
        Forecast &amp; Regime — {ownerLabel(owner)} · {fy}
      </CardTitle>

      {notice !== null && (
        <div className="mb-4"><Banner kind="info">{notice}</Banner></div>
      )}
      {loadError !== null && (
        <div className="mb-4"><Banner kind="error">{loadError}</Banner></div>
      )}

      {!ready || comparison === null ? (
        <p className="text-sm text-gray-400">Loading forecast…</p>
      ) : (
        <div className="space-y-5">
          {/* Empty state: no salary profile yet — still show the CG + dividend estimate. */}
          {showProfileCta && (
            <div className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-4">
              <p className="text-sm text-gray-200">
                No salary profile saved for {ownerLabel(owner)} · {fy} yet. The comparison below
                still estimates tax on your live dividends &amp; capital gains — add a payslip or
                Form 16 for the full New-vs-Old picture.
              </p>
              <button
                type="button"
                onClick={() => onGoToTab('salary')}
                className={btn('primary', 'mt-3')}
              >
                Add Payslip / Form 16
              </button>
            </div>
          )}

          {/* Winner banner: New vs Old side by side, recommended regime highlighted. */}
          <div>
            <div className="grid gap-3 sm:grid-cols-2">
              <RegimePanel
                outcome={comparison.newRegime}
                recommended={comparison.recommendedRegime === 'new'}
                diffMinor={regimeDiffMinor}
                otherLabel="Old Regime"
              />
              <RegimePanel
                outcome={comparison.oldRegime}
                recommended={comparison.recommendedRegime === 'old'}
                diffMinor={regimeDiffMinor}
                otherLabel="New Regime"
                breakEvenMinor={comparison.oldRegimeBreakEvenExtraDeductionMinor}
              />
            </div>
            <p className="mt-2 text-[11px] text-slate-500">
              Special-rate CG tax (111A/112A) and the 4% cess are identical under both regimes —
              only the slab side differs.
            </p>
          </div>


          {/* Side-by-side liability table (tabular-nums; recommended column tinted). */}
          <div className="overflow-x-auto rounded-lg border border-slate-700/80">
            <table className="w-full min-w-[600px] text-sm">
              <thead>
                <tr className="bg-slate-900/80 text-left">
                  <th className="px-3 py-2 font-medium text-slate-400">Particulars</th>
                  <th
                    className={`px-3 py-2 text-right font-semibold ${
                      comparison.recommendedRegime === 'new'
                        ? 'bg-emerald-500/5 text-emerald-300'
                        : 'text-slate-300'
                    }`}
                  >
                    New Regime{comparison.recommendedRegime === 'new' ? ' ✓' : ''}
                  </th>
                  <th
                    className={`px-3 py-2 text-right font-semibold ${
                      comparison.recommendedRegime === 'old'
                        ? 'bg-emerald-500/5 text-emerald-300'
                        : 'text-slate-300'
                    }`}
                  >
                    Old Regime{comparison.recommendedRegime === 'old' ? ' ✓' : ''}
                  </th>
                </tr>
              </thead>
              <tbody>
                {TABLE_ROWS.map((row) => {
                  const newCell = row.render !== undefined
                    ? row.render(comparison.newRegime)
                    : formatINR(row.value(comparison.newRegime));
                  const oldCell = row.render !== undefined
                    ? row.render(comparison.oldRegime)
                    : formatINR(row.value(comparison.oldRegime));
                  return (
                    <tr
                      key={row.label}
                      className={row.strong
                        ? 'border-t border-slate-700/80 font-semibold'
                        : 'border-t border-slate-800/60'}
                    >
                      <td className="px-3 py-2 text-slate-300">
                        {row.label}
                        {row.hint !== undefined && (
                          <span className="block text-[11px] font-normal text-slate-500">{row.hint}</span>
                        )}
                      </td>
                      <td className={`px-3 py-2 text-right tabular ${
                          comparison.recommendedRegime === 'new' ? 'bg-emerald-500/5' : ''
                        } ${netCellCls(row, comparison.newRegime)}`}>
                        {newCell}
                      </td>
                      <td className={`px-3 py-2 text-right tabular ${
                          comparison.recommendedRegime === 'old' ? 'bg-emerald-500/5' : ''
                        } ${netCellCls(row, comparison.oldRegime)}`}>
                        {oldCell}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Advance-tax alert (Sec 234B/234C): only above the ₹10,000 net threshold. */}
          {comparison.advanceTaxWarning && deadlineLabel !== null && (
            <div
              role="status"
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200"
            >
              <span className="font-semibold">Advance tax due — Sec 234B/234C:</span>{' '}
              you still owe {formatINR(
                (comparison.recommendedRegime === 'new'
                  ? comparison.newRegime
                  : comparison.oldRegime
                ).netPayableMinor,
              )}{' '}
              under the {comparison.recommendedRegime === 'new' ? 'new' : 'old'} regime, above the
              ₹10,000 threshold where interest applies. Next instalment deadline:{' '}
              <span className="font-semibold tabular">{deadlineLabel}</span> — pay by then to keep
              the ~1%/month s.234C interest off the shortfall.
            </div>
          )}

          {/* Prioritised tax-saver cards with estimated ₹ savings. */}
          {comparison.suggestions.length > 0 && (
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                Tax-saving suggestions — prioritised
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                {comparison.suggestions.map((s, index) => (
                  <div
                    key={s.id}
                    className="min-w-0 rounded-lg border border-slate-700/80 bg-slate-900/80 p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 text-sm font-semibold text-gray-100">
                        <span className="mr-1.5 tabular text-slate-500">{index + 1}.</span>
                        {s.title}
                      </p>
                      <span className="shrink-0 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold tabular text-emerald-400">
                        save {formatINRWhole(s.estimatedSavingMinor)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{s.detail}</p>
                    {s.id === 'ltcg-headroom' && (
                      <button
                        type="button"
                        onClick={() => onGoToTab('cg')}
                        className={btn('ghost', 'mt-3 border border-slate-700/80 bg-slate-900/80 text-xs hover:bg-slate-800')}
                      >
                        Open Capital Gains &amp; Harvesting →
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Presentation helpers (module-level; hoisted for the component above)
// ---------------------------------------------------------------------------

/** Old-regime break-even line: extra deductions needed to match the New regime. */
function breakEvenLine(breakEvenMinor: number): string {
  if (breakEvenMinor <= 0) return 'Not needed — Old already pays ≤ New';
  if (!Number.isFinite(breakEvenMinor)) return 'Not reachable at your slab';
  return `+${formatINRWhole(breakEvenMinor)} extra deductions`;
}

/** One regime's side of the winner banner: total tax, savings, effective rate. */
function RegimePanel({
  outcome,
  recommended,
  diffMinor,
  otherLabel,
  breakEvenMinor,
}: {
  outcome: RegimeOutcome;
  recommended: boolean;
  diffMinor: number;
  otherLabel: string;
  /** Old-regime break-even extra deductions (paise); omitted on the New panel. */
  breakEvenMinor?: number;
}) {
  const badge = recommended
    ? { text: '✓ Recommended', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400' }
    : diffMinor > 0
      ? { text: 'Pays more', cls: 'border-slate-700 bg-slate-800/80 text-slate-400' }
      : { text: 'Tied', cls: 'border-slate-700 bg-slate-800/80 text-slate-400' };
  return (
    <div
      className={`min-w-0 rounded-lg border p-4 ${
        recommended ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-slate-700/80 bg-slate-900/80'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-100">
          {outcome.regime === 'new' ? 'New Regime' : 'Old Regime'}
        </h3>
        <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}>
          {badge.text}
        </span>
      </div>
      <p className="mt-2 text-2xl font-bold tabular text-gray-100">
        {formatINRWhole(outcome.totalTaxMinor)}
      </p>
      <p className="text-[11px] text-slate-500">Total tax liability (incl. CG tax + cess)</p>
      <dl className="mt-3 space-y-1.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-slate-400">Savings vs {otherLabel}</dt>
          <dd
            className={`tabular font-semibold ${
              diffMinor <= 0
                ? 'text-slate-300'
                : recommended
                  ? 'text-emerald-400'
                  : 'text-rose-400'
            }`}
          >
            {diffMinor <= 0
              ? 'Even'
              : recommended
                ? `${formatINRWhole(diffMinor)} saved`
                : `${formatINRWhole(diffMinor)} more`}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-slate-400">Effective rate</dt>
          <dd className="tabular font-semibold text-slate-200">{effectiveRatePct(outcome)}</dd>
        </div>
        {breakEvenMinor !== undefined && (
          <div className="flex items-center justify-between gap-2">
            <dt className="text-slate-400">Break-even Old-regime deductions</dt>
            <dd className="tabular text-right font-semibold text-slate-200">
              {breakEvenLine(breakEvenMinor)}
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

interface TableRow {
  label: string;
  hint?: string;
  strong?: boolean;
  /** 'net' rows colour by payable (rose) vs refund (emerald). */
  kind?: 'net';
  /** Mute the cell (e.g. 'Not allowed' under the new regime). */
  muted?: (r: RegimeOutcome) => boolean;
  /** Custom cell text when the plain ₹ value isn't enough. */
  render?: (r: RegimeOutcome) => string;
  value: (r: RegimeOutcome) => number;
}

const TABLE_ROWS: TableRow[] = [
  { label: 'Gross Income', value: (r) => r.grossIncomeMinor },
  {
    label: 'Less: Standard Deduction & Exemptions',
    hint: 'New regime: standard deduction + employer NPS u/s 80CCD(2)',
    value: (r) => -r.exemptionsMinor,
  },
  {
    label: 'Less: Chapter VI-A Deductions',
    hint: '80C / 80D / 80CCD(1B) / 80TTA(B) / 24(b) — Old regime only',
    muted: (r) => r.regime === 'new',
    render: (r) => (r.regime === 'new' ? 'Not allowed' : formatINR(-r.deductionsMinor)),
    value: (r) => -r.deductionsMinor,
  },
  { label: 'Taxable Slab Income', strong: true, value: (r) => r.taxableIncomeMinor },
  { label: 'Slab Tax (after 87A rebate / marginal relief)', value: (r) => r.taxAfterRebateMinor },
  {
    label: 'Special-Rate CG Tax (111A / 112A)',
    hint: 'STCG 20% · LTCG 12.5% above ₹1.25L — same in both regimes',
    value: (r) => r.specialCgTaxMinor,
  },
  { label: 'Add: Cess @ 4%', value: (r) => r.cessMinor },
  { label: 'Total Tax Liability', strong: true, value: (r) => r.totalTaxMinor },
  { label: 'Less: TDS & Advance Tax Paid', value: (r) => -(r.tdsCreditMinor + r.advanceTaxMinor) },
  {
    label: 'Net Tax Payable / Expected Refund',
    kind: 'net',
    strong: true,
    render: (r) =>
      r.netPayableMinor > 0
        ? `Pay ${formatINR(r.netPayableMinor)}`
        : r.netPayableMinor < 0
          ? `Refund ${formatINR(-r.netPayableMinor)}`
          : 'Settled — ₹0',
    value: (r) => r.netPayableMinor,
  },
];

/** Cell text colour: muted → slate, net row → rose/emerald by sign, else rose when negative. */
function netCellCls(row: TableRow, r: RegimeOutcome): string {
  if (row.muted !== undefined && row.muted(r)) return 'text-slate-500';
  if (row.kind === 'net') {
    const v = row.value(r);
    return v > 0 ? 'text-rose-400' : v < 0 ? 'text-emerald-400' : 'text-slate-300';
  }
  return row.value(r) < 0 ? 'text-rose-400' : 'text-gray-100';
}
