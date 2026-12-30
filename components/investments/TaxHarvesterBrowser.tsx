'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Banner, Card } from '@/components/ui';
import InvestmentsSubNav from '@/components/investments/InvestmentsSubNav';
import TaxSummaryTable, { type SummaryRow } from '@/components/investments/TaxSummaryTable';
import DividendIncomeCard from '@/components/investments/DividendIncomeCard';
import {
  LossHarvestPanel,
  ScheduleCgTable,
  TurningLtcgRadar,
  summarizeScheduleBuckets,
} from '@/components/investments/TaxRadarPanels';
import { buildTaxReportCsv, downloadTextFile } from '@/lib/investments/taxExport';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';
import { ownerLabel } from '@/lib/investments/owners';
import { formatINR, formatINRSigned, parseMoneyToMinor } from '@/lib/money';
import { toISODate } from '@/lib/dates';
import {
  computeTaxReport,
  getAvailableFYs,
  getFyDaysRemaining,
  getIndianFY,
  groupHarvestCandidatesByFund,
  type FundHarvestGroup,
  type HarvestCandidate,
  type RealizedGainBucket,
  type RealizedGainRow,
} from '@/lib/investments/taxEngine';
import { ITR_QUARTERS, bucketByItrQuarter } from '@/lib/tax/itrQuarters';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from '@/lib/investments/types';

type Tab = 'harvest' | 'realized' | 'radar';
type BucketFilter = 'all' | RealizedGainBucket;
type BfLosses = Record<string, { stclMinor: number; ltclMinor: number }>;

const BF_LOSSES_KEY = 'my_finance_tax_bf_losses_v1';

const CHIP_CLS = {
  active: 'bg-blue-600 text-white',
  idle: 'bg-gray-800 text-gray-300 hover:text-white',
};

const BUCKET_FILTERS: { key: BucketFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'equity_ltcg', label: 'Equity LTCG' },
  { key: 'equity_stcg', label: 'Equity STCG' },
  { key: 'non_equity', label: 'Non-Equity' },
];

const BUCKET_BADGE: Record<RealizedGainBucket, { label: string; cls: string }> = {
  equity_ltcg: { label: 'LTCG >1Y', cls: 'bg-emerald-500/10 text-emerald-400' },
  equity_stcg: { label: 'STCG ≤1Y', cls: 'bg-blue-500/10 text-blue-300' },
  non_equity: { label: 'Non-Equity', cls: 'bg-slate-700/60 text-slate-300' },
};

const selectCls =
  'min-h-10 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const bfInputCls =
  'min-h-10 w-32 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm tabular text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

function fmtUnits(u: number): string {
  return Number(u.toFixed(2)).toLocaleString('en-IN');
}

function ownerBadgeCls(owner: string): string {
  return owner === 'all' ? 'bg-slate-700/60 text-slate-300' : 'bg-blue-500/10 text-blue-300';
}

/** 'nps' (any casing/trim) is never a selectable owner in this UI. */
function isNpsOwner(owner: string): boolean {
  return String(owner ?? '').trim().toLowerCase() === 'nps';
}

/**
 * Hub-embedded scope control (Phase 2B): the /tax tab shell owns the shared
 * Owner + FY selectors and passes them down. Every prop is optional — omit
 * them for the legacy standalone behaviour (internal state + ?owner= URL
 * sync), so the browser stays drop-in identical when mounted bare.
 */
export interface TaxHarvesterBrowserProps {
  /** Controlled owner scope ('all' = Family). Omit → internal ?owner= state. */
  owner?: string;
  /** Controlled FY label ('FY 2026-27'). Omit → internal default. */
  fy?: string;
  /** Receives owner changes instead of internal state + URL rewrite. */
  onOwnerChange?: (owner: string) => void;
  /** Receives FY changes instead of internal state. */
  onFyChange?: (fy: string) => void;
}

/**
 * Read-only FIFO capital-gains browser (mounted at /tax; /investments/tax
 * redirects here preserving the query string).
 * Loads holdings + transactions via the paginated fetchAll helper (same pattern
 * as HoldingsBrowser), scopes them by ?owner=, and renders computeTaxReport
 * outputs: a combined per-PAN/family summary table, KPI strip, grouped Harvest
 * Plan (FIFO lots expandable) and bucket-filtered Realized Gains. Brought-
 * forward STCL/LTCL losses persist per-owner in localStorage. Must be mounted
 * inside a <Suspense> boundary (useSearchParams + Next 16 static prerendering).
 */
export default function TaxHarvesterBrowser({
  owner: ownerProp,
  fy: fyProp,
  onOwnerChange,
  onFyChange,
}: TaxHarvesterBrowserProps = {}) {
  const router = useRouter();
  const params = useSearchParams();
  const [holdings, setHoldings] = useState<InvestmentHoldingRow[] | null>(null);
  const [txns, setTxns] = useState<InvestmentTransactionRow[] | null>(null);
  const [owners, setOwners] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ownerState, setOwnerState] = useState(() => params.get('owner') ?? 'all');
  const [fyState, setFyState] = useState<string | null>(null);
  // Controlled (hub) scope wins over internal state when provided.
  const owner = ownerProp ?? ownerState;
  const fy = fyProp ?? fyState;
  const [refDate, setRefDate] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('harvest');
  const [bucket, setBucket] = useState<BucketFilter>('all');
  const [bfInputs, setBfInputs] = useState<Record<string, { stcl: string; ltcl: string }>>({});
  const [bfLosses, setBfLosses] = useState<BfLosses>({});
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const req = useRef(0);

  // URL sync: switching scope rewrites ?owner= (dropped for 'all' = Family),
  // so the SubNav links keep the same scope on the other routes. In controlled
  // (hub) mode the parent owns the URL — just delegate the change upward.
  const setOwner = useCallback(
    (next: string) => {
      if (onOwnerChange !== undefined) {
        onOwnerChange(next);
        return;
      }
      setOwnerState(next);
      const qs = new URLSearchParams(params);
      if (next === 'all') qs.delete('owner');
      else qs.set('owner', next);
      const s = qs.toString();
      router.replace(s ? `?${s}` : '/tax', { scroll: false });
    },
    [onOwnerChange, router, params],
  );

  const load = useCallback(async () => {
    const my = ++req.current;
    // Read stored brought-forward losses synchronously BEFORE any await so the
    // persist effect below can never clobber them.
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
    const [holdingsRes, txnsRes] = await Promise.all([
      fetchAllInvestmentRows<InvestmentHoldingRow>('investment_holdings', '*', 'name'),
      fetchAllInvestmentRows<InvestmentTransactionRow>('investment_transactions', '*', 'txn_date'),
    ]);
    if (my !== req.current) return;
    setLoadError(holdingsRes.error ?? txnsRes.error);
    setHoldings(holdingsRes.rows.map((r) => ({ ...r, units: Number(r.units) })));
    setTxns(txnsRes.rows.map((r) => ({ ...r, units: r.units === null ? null : Number(r.units) })));
    // Default FY + refDate: computed post-mount, never during SSR render.
    const ref = toISODate(new Date());
    setRefDate(ref);
    setFyState(getIndianFY(ref));
    // Owner dropdown: normalized, 'nps' never selectable.
    const ownerSet = new Set<string>();
    for (const r of holdingsRes.rows) if (!isNpsOwner(r.portfolio_owner)) ownerSet.add(r.portfolio_owner);
    for (const r of txnsRes.rows) if (!isNpsOwner(r.portfolio_owner)) ownerSet.add(r.portfolio_owner);
    const list = Array.from(ownerSet).sort();
    setOwners(list);
    // Hydrate the brought-forward inputs/losses for known owners only.
    const inputs: Record<string, { stcl: string; ltcl: string }> = {};
    const losses: BfLosses = {};
    for (const o of list) {
      const s = stored[o];
      const stcl = s?.stclMinor ?? 0;
      const ltcl = s?.ltclMinor ?? 0;
      inputs[o] = { stcl: stcl > 0 ? String(stcl / 100) : '', ltcl: ltcl > 0 ? String(ltcl / 100) : '' };
      losses[o] = { stclMinor: stcl, ltclMinor: ltcl };
    }
    setBfInputs(inputs);
    setBfLosses(losses);
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  // Persist brought-forward losses (guarded).
  useEffect(() => {
    try {
      window.localStorage.setItem(BF_LOSSES_KEY, JSON.stringify(bfLosses));
    } catch {
      // ignore unwritable storage
    }
  }, [bfLosses]);

  const loading = holdings === null || txns === null || refDate === null;
  const scopedHoldings = useMemo(
    () => (holdings === null ? [] : owner === 'all' ? holdings : holdings.filter((h) => h.portfolio_owner === owner)),
    [holdings, owner],
  );
  const scopedTxns = useMemo(
    () => (txns === null ? [] : owner === 'all' ? txns : txns.filter((t) => t.portfolio_owner === owner)),
    [txns, owner],
  );

  const fys = useMemo(() => (txns === null ? [] : getAvailableFYs(txns)), [txns]);
  const effectiveFy = fy ?? fys[0] ?? '';

  // FIFO tax report over the owner-scoped rows (recomputed on scope/FY/input change).
  const report = useMemo(() => {
    if (holdings === null || txns === null || refDate === null) return null;
    return computeTaxReport(scopedHoldings, scopedTxns, effectiveFy, {
      refDate,
      broughtForwardLosses: bfLosses,
    });
  }, [holdings, txns, refDate, scopedHoldings, scopedTxns, effectiveFy, bfLosses]);

  // Holdings lookup for symbol/ISIN display on candidate rows: group_key is
  // `OWNER|INSTRUMENT_KEY`, so match on the uppercased instrument key.
  const holdingByGroupKey = useMemo(() => {
    const m = new Map<string, InvestmentHoldingRow>();
    for (const h of scopedHoldings) m.set(`${h.portfolio_owner}|${h.instrument_key.toUpperCase()}`, h);
    return m;
  }, [scopedHoldings]);

  // KPI totals: Family Total in family view, the selected owner's summary otherwise.
  const totals = useMemo(() => {
    if (report === null) return null;
    if (owner === 'all') {
      const f = report.familyTotals;
      return {
        ltcg: f.realizedEquityLtcgMinor,
        stcg: f.realizedEquityStcgMinor,
        taxBase: f.estimatedTaxBaseMinor,
        taxWithCess: f.estimatedTaxWithCessMinor,
        nonEquity: f.realizedNonEquityMinor,
      };
    }
    const s = report.owners.find((x) => x.portfolio_owner === owner) ?? null;
    return {
      ltcg: s?.realizedEquityLtcgMinor ?? 0,
      stcg: s?.realizedEquityStcgMinor ?? 0,
      taxBase: s?.estimatedTaxBaseMinor ?? 0,
      taxWithCess: s?.estimatedTaxWithCessMinor ?? 0,
      nonEquity: s?.realizedNonEquityMinor ?? 0,
    };
  }, [report, owner]);

  // Combined summary rows: every selectable owner, with the report's summary
  // (null when the owner has no realized gains / carried losses this FY).
  const summaryRows = useMemo<SummaryRow[]>(() => {
    const list = owner === 'all' ? owners : [owner];
    return list
      .filter((o) => !isNpsOwner(o))
      .map((o) => ({ owner: o, summary: report?.owners.find((x) => x.portfolio_owner === o) ?? null }));
  }, [owners, owner, report]);

  // Grouped harvest plan (strict FIFO, best net benefit first).
  const harvestGroups = useMemo<FundHarvestGroup[]>(
    () => (report === null ? [] : groupHarvestCandidatesByFund(report.harvestCandidates)),
    [report],
  );
  const allExhausted = harvestGroups.length > 0 && harvestGroups.every((g) => g.totalUnits <= 0);

  const toggleGroup = useCallback((key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const realizedRows: RealizedGainRow[] = (report?.realizedRows ?? []).filter(
    (r) => bucket === 'all' || r.bucket === bucket,
  );

  // Schedule CG Q1–Q5 roll-up across the visible owners (single owner or family).
  const scheduleRows = useMemo(
    () => (report === null ? [] : summarizeScheduleBuckets(report.owners.map((o) => o.scheduleCgBuckets))),
    [report],
  );

  // ITR-2 Sec 234C split of realized gains by each lot's sell date, per series.
  // Built from the UNFILTERED realizedRows (the bucket chips only filter the
  // list below), so every series total reconciles with the KPI cards above.
  const itrCgSplit = useMemo(() => {
    const rows = report?.realizedRows ?? [];
    const getDate = (r: RealizedGainRow) => r.sellDate;
    const getAmount = (r: RealizedGainRow) => r.gainMinor;
    return {
      stcg: bucketByItrQuarter(rows.filter((r) => r.bucket === 'equity_stcg'), getDate, getAmount),
      ltcg: bucketByItrQuarter(rows.filter((r) => r.bucket === 'equity_ltcg'), getDate, getAmount),
      nonEquity: bucketByItrQuarter(rows.filter((r) => r.bucket === 'non_equity'), getDate, getAmount),
    };
  }, [report]);

  const handleExportCsv = useCallback(() => {
    if (report === null) return;
    const scope = owner === 'all' ? 'family' : owner.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    downloadTextFile(`tax-report-${effectiveFy.toLowerCase().replace(/[^a-z0-9]+/g, '')}-${scope}.csv`, buildTaxReportCsv(report));
  }, [report, owner, effectiveFy]);

  const handlePrint = useCallback(() => window.print(), []);

  const fyDaysLeft = refDate !== null ? getFyDaysRemaining(effectiveFy, refDate) : 0;
  // Hub-embedded (controlled) mode: the /tax page renders the shared
  // "days left in FY" pill in its top scope bar — suppress the duplicate.
  const hubEmbedded = ownerProp !== undefined || fyProp !== undefined;
  const lockedElss = report?.lockedElssLots ?? [];
  const setBfField = (o: string, field: 'stcl' | 'ltcl', raw: string) => {
    setBfInputs((prev) => ({ ...prev, [o]: { ...prev[o], [field]: raw } }));
    const minor = Math.max(0, parseMoneyToMinor(raw));
    setBfLosses((prev) => ({
      ...prev,
      [o]: {
        stclMinor: field === 'stcl' ? minor : (prev[o]?.stclMinor ?? 0),
        ltclMinor: field === 'ltcl' ? minor : (prev[o]?.ltclMinor ?? 0),
      },
    }));
  };

  const clearBfLosses = () => {
    setBfInputs((prev) => {
      const next: Record<string, { stcl: string; ltcl: string }> = {};
      for (const o of Object.keys(prev)) next[o] = { stcl: '', ltcl: '' };
      return next;
    });
    setBfLosses((prev) => {
      const next: BfLosses = {};
      for (const o of Object.keys(prev)) next[o] = { stclMinor: 0, ltclMinor: 0 };
      return next;
    });
  };

  return (
    <Card>
      <div
        className="space-y-4 print:bg-white print:text-gray-900 print:[&_p]:text-gray-800 print:[&_span]:text-gray-800 print:[&_td]:text-gray-800 print:[&_th]:text-gray-600"
      >
        <div className="print:hidden">
          {/* Controlled (hub) mode: the page renders the shared owner select, so
              hide the SubNav's owner dropdown (owners=undefined) but keep links. */}
          <InvestmentsSubNav active="tax" owner={owner} owners={ownerProp === undefined ? owners : undefined} onOwnerChange={setOwner} />
        </div>

        {loadError ? (
          <Banner kind="error">{loadError}</Banner>
        ) : loading ? (
          <p className="text-sm text-gray-400">Loading tax data…</p>
        ) : report === null ? (
          <p className="text-sm text-gray-400">No data to compute a tax report.</p>
        ) : (
          <>
            {/* Controls: FY selector + NPS pill + FY countdown pill */}
            <div className="flex flex-wrap items-center gap-3">
              {/* Controlled (hub) mode: the page renders the shared FY select. */}
              {fyProp === undefined && (
                <>
                  <label className="sr-only" htmlFor="tax-fy-select">Financial year</label>
                  <select
                    id="tax-fy-select"
                    value={effectiveFy}
                    onChange={(e) => {
                      if (onFyChange !== undefined) onFyChange(e.target.value);
                      else setFyState(e.target.value);
                    }}
                    className={selectCls}
                  >
                    {fys.map((f) => (
                      <option key={f} value={f}>{f}</option>
                    ))}
                  </select>
                </>
              )}
              <span className="rounded-full border border-slate-700/80 bg-slate-900/80 px-2.5 py-1 text-xs text-slate-400">
                NPS excluded
              </span>
              {!hubEmbedded && fyDaysLeft > 0 ? (
                <span
                  title="Aim ~Mar 25 for settlement"
                  className={`rounded-full border px-2.5 py-1 text-xs tabular ${
                    fyDaysLeft <= 30
                      ? 'border-amber-500/40 bg-amber-500/10 font-semibold text-amber-300'
                      : 'border-slate-700/80 bg-slate-900/80 text-slate-400'
                  }`}
                >
                  {fyDaysLeft} days left in {effectiveFy}
                </span>
              ) : null}
              <span className="ml-auto flex gap-2 print:hidden">
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="min-h-10 cursor-pointer rounded-lg bg-gray-800 px-3 text-xs font-semibold text-gray-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                >
                  Export CSV
                </button>
                <button
                  type="button"
                  onClick={handlePrint}
                  className="min-h-10 cursor-pointer rounded-lg bg-gray-800 px-3 text-xs font-semibold text-gray-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                >
                  Print / PDF
                </button>
              </span>
            </div>

            {/* Combined per-PAN / family summary table */}
            <TaxSummaryTable
              rows={summaryRows}
              activeOwner={owner}
              onSelectOwner={setOwner}
              familyTotals={report.familyTotals}
            />
            {owner !== 'all' ? (
              <button
                type="button"
                onClick={() => setOwner('all')}
                className="min-h-10 cursor-pointer rounded-lg px-2 text-xs font-semibold text-blue-300 hover:text-blue-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
              >
                Show all PANs
              </button>
            ) : null}

            {/* Brought-forward losses (collapsed by default) */}
            {owners.length > 0 ? (
              <details className="rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-3 print:hidden">
                <summary className="cursor-pointer text-sm font-semibold text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                  Brought-forward losses
                </summary>
                <p className="mt-1 text-xs text-slate-500">
                  Enter earlier-year STCL / LTCL losses carried in (₹). They are set off this FY before tax — saved on this device only.
                </p>
                <div className="mt-2 space-y-2">
                  {owners.map((o) => (
                    <div key={o} className="flex flex-wrap items-center gap-3">
                      <span className="w-24 text-xs font-semibold text-gray-200">{ownerLabel(o)}</span>
                      <label className="flex items-center gap-1.5 text-xs text-slate-400">
                        STCL ₹
                        <input
                          type="text"
                          inputMode="decimal"
                          value={bfInputs[o]?.stcl ?? ''}
                          onChange={(e) => setBfField(o, 'stcl', e.target.value)}
                          placeholder="0"
                          className={bfInputCls}
                        />
                      </label>
                      <label className="flex items-center gap-1.5 text-xs text-slate-400">
                        LTCL ₹
                        <input
                          type="text"
                          inputMode="decimal"
                          value={bfInputs[o]?.ltcl ?? ''}
                          onChange={(e) => setBfField(o, 'ltcl', e.target.value)}
                          placeholder="0"
                          className={bfInputCls}
                        />
                      </label>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={clearBfLosses}
                  className="mt-3 min-h-10 cursor-pointer rounded-lg bg-gray-800 px-3 text-xs font-semibold text-gray-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                >
                  Clear
                </button>
              </details>
            ) : null}

            {/* KPI strip (scoped to Family or selected owner) */}
            {totals ? (
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-xl border border-slate-700/80 border-l-2 border-l-emerald-400 bg-slate-900/80 px-4 py-3">
                  <p className="text-xs text-slate-400">Equity LTCG (&gt;12M)</p>
                  <p className={`mt-0.5 text-lg font-bold tabular ${totals.ltcg >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {formatINRSigned(totals.ltcg)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">s.198 · 12.5% above ₹1.25L/PAN</p>
                </div>
                <div className="rounded-xl border border-slate-700/80 border-l-2 border-l-blue-400 bg-slate-900/80 px-4 py-3">
                  <p className="text-xs text-slate-400">Equity STCG (≤12M)</p>
                  <p className={`mt-0.5 text-lg font-bold tabular ${totals.stcg >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {formatINRSigned(totals.stcg)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">s.196 · 20% flat</p>
                </div>
                <div className="rounded-xl border border-slate-700/80 border-l-2 border-l-amber-400 bg-slate-900/80 px-4 py-3">
                  <p className="text-xs text-slate-400">Est. Equity Tax</p>
                  <p className="mt-0.5 text-lg font-bold tabular text-gray-100">{formatINR(totals.taxWithCess)}</p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    base {formatINR(totals.taxBase)} + 4% cess · surcharge excluded
                  </p>
                </div>
                <div className="rounded-xl border border-slate-700/80 border-l-2 border-l-slate-500 bg-slate-900/80 px-4 py-3">
                  <p className="text-xs text-slate-400">Non-Equity Gains</p>
                  <p className={`mt-0.5 text-lg font-bold tabular ${totals.nonEquity >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {formatINRSigned(totals.nonEquity)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Debt MF ≥Apr 2023 slab · Gold ETF &gt;12M @ 12.5% · SGB 2° market taxable from Apr 2026
                  </p>
                </div>
              </div>
            ) : null}

            {/* FY dividend income (slab-rate income; never part of the CG math) */}
            {txns !== null ? <DividendIncomeCard txns={txns} owner={owner} fy={effectiveFy} /> : null}

            {/* Tabs: Harvest Plan | Realized Gains | 90-Day Radar & Losses */}
            <div role="group" aria-label="Tax view" className="flex flex-wrap gap-2 print:hidden">
              {([
                { key: 'harvest' as Tab, label: 'Harvest Plan' },
                { key: 'realized' as Tab, label: 'Realized Gains' },
                { key: 'radar' as Tab, label: '90-Day Radar & Losses' },
              ]).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  aria-pressed={tab === t.key}
                  onClick={() => setTab(t.key)}
                  className={`min-h-10 cursor-pointer rounded-lg px-3 text-sm font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                    tab === t.key ? CHIP_CLS.active : CHIP_CLS.idle
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {tab === 'harvest' ? (
              harvestGroups.length === 0 ? (
                <p className="text-sm text-gray-400">
                  No open equity lots held &gt;12 months with unrealized gains for {effectiveFy}.
                </p>
              ) : (
                <>
                  {allExhausted ? (
                    <Banner kind="info">
                      ₹1.25L LTCG headroom is exhausted for every owner in this FY — no further
                      harvesting recommended until next FY.
                    </Banner>
                  ) : null}
                  {/* Desktop grouped table (rows collapsed by default) */}
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-700/80 text-left text-xs text-slate-400">
                          <th className="pb-2 pr-3 font-medium">Scheme</th>
                          {owner === 'all' ? <th className="pb-2 pr-3 font-medium">Owner</th> : null}
                          <th className="pb-2 pr-3 text-right font-medium">Eligible units</th>
                          <th className="pb-2 pr-3 text-right font-medium">Suggested sell qty</th>
                          <th className="pb-2 pr-3 text-right font-medium">Est. sale value</th>
                          <th className="pb-2 pr-3 text-right font-medium">Booked LTCG</th>
                          <th className="pb-2 pr-3 text-right font-medium">Net tax saved</th>
                        </tr>
                      </thead>
                      <tbody>
                        {harvestGroups.map((g) => (
                          <HarvestGroupRows
                            key={`${g.portfolio_owner}|${g.group_key}`}
                            group={g}
                            showOwner={owner === 'all'}
                            holding={holdingByGroupKey.get(g.group_key)}
                            expanded={expandedGroups.has(`${g.portfolio_owner}|${g.group_key}`)}
                            onToggle={() => toggleGroup(`${g.portfolio_owner}|${g.group_key}`)}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {/* Mobile grouped cards */}
                  <div className="space-y-2 md:hidden">
                    {harvestGroups.map((g) => {
                      const gKey = `${g.portfolio_owner}|${g.group_key}`;
                      const expanded = expandedGroups.has(gKey);
                      const eligible = g.lots.reduce((s, l) => s + l.eligibleUnits, 0);
                      return (
                        <div key={gKey} className="rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-3">
                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() => toggleGroup(gKey)}
                            className="block w-full cursor-pointer text-left focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                          >
                            <span className="flex items-baseline gap-2">
                              <span className={`text-slate-400 transition-transform ${expanded ? 'rotate-90' : ''}`} aria-hidden="true">▸</span>
                              <span className="text-sm font-semibold text-gray-100">{g.name}</span>
                              {owner === 'all' ? (
                                <span className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${ownerBadgeCls(g.portfolio_owner)}`}>
                                  {ownerLabel(g.portfolio_owner)}
                                </span>
                              ) : null}
                            </span>
                            <span className="mt-1 block text-xs tabular text-slate-400">
                              {fmtUnits(eligible)} eligible · sell{' '}
                              <span className="rounded bg-blue-500/15 px-1.5 py-0.5 font-bold text-blue-300">
                                {fmtUnits(g.totalUnits)}
                              </span>{' '}
                              · sale {formatINR(g.estProceedsMinor)}
                            </span>
                            <span className="mt-1 block text-sm tabular">
                              <span className="font-semibold text-emerald-400">{formatINRSigned(g.estBookedGainMinor)}</span>{' '}
                              <span className="text-slate-400">LTCG · save</span>{' '}
                              <span className="font-semibold text-emerald-400">{formatINR(g.netBenefitMinor)}</span>
                            </span>
                          </button>
                          {SafetyPills({ group: g })}
                          {expanded ? (
                            <div className="mt-2 space-y-2 border-t border-slate-800/80 pt-2">
                              {g.lots.map((lot, i) => (
                                <LotDetail
                                  key={lot.group_key && lot.buyDate && lot.buyTxnId
                                    ? `${lot.group_key}|${lot.buyDate}|${lot.buyTxnId}`
                                    : `${gKey}|${lot.buyDate}|${i}`}
                                  lot={lot}
                                />
                              ))}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </>
              )
            ) : tab === 'radar' ? (
              <>
                <TurningLtcgRadar lots={report.turningLtcgLots} showOwner={owner === 'all'} />
                <LossHarvestPanel candidates={report.lossCandidates} showOwner={owner === 'all'} />
              </>
            ) : (
              <>
                {(report?.realizedRows.length ?? 0) > 0 ? (
                  <details className="rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-3">
                    <summary className="cursor-pointer text-sm font-semibold text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                      ITR-2 Quarterly Split (Sec 234C)
                    </summary>
                    <p className="mt-1 text-xs text-slate-500">
                      Realized lots bucketed by sell date · {effectiveFy} · Total row reconciles with the KPI cards above.
                    </p>
                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-slate-700/80 text-left text-xs text-slate-400">
                            <th className="pb-2 pr-3 font-medium">Quarter</th>
                            <th className="pb-2 pr-3 text-right font-medium">Equity STCG (111A)</th>
                            <th className="pb-2 pr-3 text-right font-medium">Equity LTCG (112A)</th>
                            <th className="pb-2 pr-3 text-right font-medium">Non-Equity</th>
                            <th className="pb-2 text-right font-medium">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ITR_QUARTERS.map((def, i) => {
                            const stcg = itrCgSplit.stcg.quarters[i];
                            const ltcg = itrCgSplit.ltcg.quarters[i];
                            const nonEq = itrCgSplit.nonEquity.quarters[i];
                            const rowTotal = stcg.totalMinor + ltcg.totalMinor + nonEq.totalMinor;
                            const qCls = (minor: number) =>
                              `py-2 pr-3 text-right tabular ${minor < 0 ? 'text-red-400' : 'text-slate-300'}`;
                            return (
                              <tr key={def.key} className="border-b border-slate-800/80">
                                <td className="py-2 pr-3">
                                  <span className="font-semibold tabular text-slate-300">{def.key.toUpperCase()}</span>
                                  <span className="ml-2 text-slate-400">{def.label}</span>
                                </td>
                                <td className={qCls(stcg.totalMinor)}>{formatINRSigned(stcg.totalMinor)}</td>
                                <td className={qCls(ltcg.totalMinor)}>{formatINRSigned(ltcg.totalMinor)}</td>
                                <td className={qCls(nonEq.totalMinor)}>{formatINRSigned(nonEq.totalMinor)}</td>
                                <td className={`py-2 text-right tabular ${rowTotal < 0 ? 'text-red-400' : 'text-gray-100'}`}>
                                  {formatINRSigned(rowTotal)}
                                </td>
                              </tr>
                            );
                          })}
                          <tr>
                            <td className="pt-2 pr-3 text-xs font-semibold text-slate-300">Total</td>
                            <td className={`pt-2 pr-3 text-right font-bold tabular ${itrCgSplit.stcg.totalMinor >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {formatINRSigned(itrCgSplit.stcg.totalMinor)}
                            </td>
                            <td className={`pt-2 pr-3 text-right font-bold tabular ${itrCgSplit.ltcg.totalMinor >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {formatINRSigned(itrCgSplit.ltcg.totalMinor)}
                            </td>
                            <td className={`pt-2 pr-3 text-right font-bold tabular ${itrCgSplit.nonEquity.totalMinor >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {formatINRSigned(itrCgSplit.nonEquity.totalMinor)}
                            </td>
                            <td className="pt-2 text-right font-bold tabular text-gray-100">
                              {formatINRSigned(itrCgSplit.stcg.totalMinor + itrCgSplit.ltcg.totalMinor + itrCgSplit.nonEquity.totalMinor)}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </details>
                ) : null}
                {scheduleRows.length > 0 ? <ScheduleCgTable rows={scheduleRows} fyLabel={effectiveFy} /> : null}
                <div role="group" aria-label="Bucket filter" className="flex flex-wrap gap-1.5 print:hidden">
                  {BUCKET_FILTERS.map((b) => (
                    <button
                      key={b.key}
                      type="button"
                      aria-pressed={bucket === b.key}
                      onClick={() => setBucket(b.key)}
                      className={`min-h-10 cursor-pointer rounded-lg px-2.5 text-xs font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                        bucket === b.key ? CHIP_CLS.active : CHIP_CLS.idle
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
                {realizedRows.length === 0 ? (
                  <p className="text-sm text-gray-400">
                    No realized gains for {effectiveFy} in this bucket.
                  </p>
                ) : (
                  <>
                    {/* Desktop table */}
                    <div className="hidden overflow-x-auto md:block">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-slate-700/80 text-left text-xs text-slate-400">
                            <th className="pb-2 pr-3 font-medium">Sell date</th>
                            <th className="pb-2 pr-3 font-medium">Security</th>
                            {owner === 'all' ? <th className="pb-2 pr-3 font-medium">Owner</th> : null}
                            <th className="pb-2 pr-3 text-right font-medium">Qty</th>
                            <th className="pb-2 pr-3 text-right font-medium">Cost</th>
                            <th className="pb-2 pr-3 text-right font-medium">Proceeds</th>
                            <th className="pb-2 pr-3 text-right font-medium">Gain / loss</th>
                            <th className="pb-2 pr-3 font-medium">Bucket</th>
                            <th className="pb-2 pr-3 font-medium">Advance tax</th>
                          </tr>
                        </thead>
                        <tbody>
                          {realizedRows.map((r) => (
                            <tr key={`${r.group_key}|${r.sellTxnId}|${r.buyTxnId}`} className="border-b border-slate-800/80 hover:bg-slate-800/40">
                              <td className="py-2.5 pr-3 tabular text-slate-300">{r.sellDate}</td>
                              <td className="py-2.5 pr-3 text-gray-100">{r.name}</td>
                              {owner === 'all' ? (
                                <td className="py-2.5 pr-3">
                                  <span className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${ownerBadgeCls(r.portfolio_owner)}`}>
                                    {ownerLabel(r.portfolio_owner)}
                                  </span>
                                </td>
                              ) : null}
                              <td className="py-2.5 pr-3 text-right tabular">{fmtUnits(r.units)}</td>
                              <td className="py-2.5 pr-3 text-right tabular text-slate-300">{formatINR(r.buyCostMinor)}</td>
                              <td className="py-2.5 pr-3 text-right tabular text-slate-300">{formatINR(r.sellValueMinor)}</td>
                              <td className={`py-2.5 pr-3 text-right font-semibold tabular ${r.gainMinor >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                                {formatINRSigned(r.gainMinor)}
                              </td>
                              <td className="py-2.5 pr-3">
                                <span className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${BUCKET_BADGE[r.bucket].cls}`}>
                                  {BUCKET_BADGE[r.bucket].label}
                                </span>
                              </td>
                              <td className="py-2.5 pr-3">
                                {r.advanceTaxBucket ? (
                                  <span className="rounded-full bg-slate-700/40 px-1.5 py-0.5 text-xs text-slate-300">
                                    {r.advanceTaxBucket.split(' ')[0]}
                                  </span>
                                ) : null}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {/* Mobile compact cards */}
                    <div className="space-y-2 md:hidden">
                      {realizedRows.map((r) => (
                        <div key={`${r.group_key}|${r.sellTxnId}|${r.buyTxnId}`} className="rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-3">
                          <p className="text-sm font-semibold text-gray-100">
                            {r.name}
                            {owner === 'all' ? (
                              <span className={`ml-2 rounded-full px-1.5 py-0.5 text-xs font-semibold ${ownerBadgeCls(r.portfolio_owner)}`}>
                                {ownerLabel(r.portfolio_owner)}
                              </span>
                            ) : null}
                          </p>
                          <p className="mt-1 text-xs tabular text-slate-400">
                            {r.sellDate} · {fmtUnits(r.units)} units · cost {formatINR(r.buyCostMinor)} → proceeds{' '}
                            {formatINR(r.sellValueMinor)}
                          </p>
                          <p className="mt-1 text-sm tabular">
                            <span className={`font-semibold ${r.gainMinor >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {formatINRSigned(r.gainMinor)}
                            </span>
                            {' '}
                            <span className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${BUCKET_BADGE[r.bucket].cls}`}>
                              {BUCKET_BADGE[r.bucket].label}
                            </span>
                            {r.advanceTaxBucket ? (
                              <span className="ml-1 rounded-full bg-slate-700/40 px-1.5 py-0.5 text-xs text-slate-300">
                                {r.advanceTaxBucket.split(' ')[0]}
                              </span>
                            ) : null}
                          </p>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}

            {/* Locked ELSS lots excluded from the plan */}
            {lockedElss.length > 0 ? (
              <details className="rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-3">
                <summary className="cursor-pointer text-xs font-semibold text-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                  Locked ELSS lots excluded ({lockedElss.length})
                </summary>
                <ul className="mt-2 space-y-1">
                  {lockedElss.map((l, i) => (
                    <li key={l.buyTxnId ? `${l.group_key}|${l.buyTxnId}` : `${l.group_key}|${l.buyDate}|${i}`} className="text-xs tabular text-slate-400">
                      {l.name} · {fmtUnits(l.unitsRemaining)} units · bought {l.buyDate} · unlocks {l.unlockDate}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}

            <p className="text-xs text-slate-500">
              Indicative FIFO estimate only — surcharge, DP charges, brokerage and off-app trades
              excluded. Verify against your broker Tax P&amp;L / CAMS / KFintech before filing, and
              buy back harvested stocks on T+1 (not intraday).
            </p>
          </>
        )}
      </div>
    </Card>
  );
}

/** Safety pills for a harvest group (exit load / pre-2018 FMV). */
function SafetyPills({ group }: { group: FundHarvestGroup }) {
  if (!group.hasExitLoadWarning && !group.hasPreGrandfathering) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-1.5">
      {group.hasExitLoadWarning ? (
        <span className="rounded-full bg-amber-500/10 px-1.5 py-0.5 text-xs font-semibold text-amber-400">
          Exit load
        </span>
      ) : null}
      {group.hasPreGrandfathering ? (
        <span className="rounded-full bg-slate-700/60 px-1.5 py-0.5 text-xs font-semibold text-slate-300">
          Pre-2018 FMV
        </span>
      ) : null}
    </span>
  );
}

/** One FIFO lot detail row inside an expanded group. */
function LotDetail({ lot }: { lot: HarvestCandidate }) {
  return (
    <div className="rounded-lg bg-slate-800/40 px-3 py-2 text-xs tabular text-slate-300">
      <p>
        Bought {lot.buyDate} · {lot.holdingDays}d held · {fmtUnits(lot.eligibleUnits)} units
      </p>
      <p className="mt-0.5">
        Cost {formatINR(lot.lotCostPerUnitMinor)}/unit → live{' '}
        {lot.priceMinor !== null ? formatINR(lot.priceMinor) : '—'} · unrealized{' '}
        <span className="font-semibold text-emerald-400">{formatINRSigned(lot.unrealizedLtcgMinor)}</span>
      </p>
      {lot.exitLoadWarning ? (
        <p className="mt-0.5 text-amber-400">{lot.exitLoadWarning}</p>
      ) : null}
    </div>
  );
}

/** Desktop group row + optional expanded FIFO lot rows (oldest first). */
function HarvestGroupRows({
  group: g,
  showOwner,
  holding,
  expanded,
  onToggle,
}: {
  group: FundHarvestGroup;
  showOwner: boolean;
  holding: InvestmentHoldingRow | undefined;
  expanded: boolean;
  onToggle: () => void;
}) {
  const gKey = `${g.portfolio_owner}|${g.group_key}`;
  const eligible = g.lots.reduce((s, l) => s + l.eligibleUnits, 0);
  return (
    <>
      <tr className="border-b border-slate-800/80 hover:bg-slate-800/40">
        <td className="py-2.5 pr-3">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onToggle}
            className="flex cursor-pointer items-baseline gap-2 text-left focus:outline-none focus:ring-2 focus:ring-blue-400/60"
          >
            <span className={`text-slate-400 transition-transform ${expanded ? 'rotate-90' : ''}`} aria-hidden="true">▸</span>
            <span className="text-gray-100">{g.name}</span>
            {holding?.symbol ? (
              <span className="font-mono text-xs text-slate-400">{holding.symbol}</span>
            ) : holding ? (
              <span className="font-mono text-xs text-slate-400">{holding.instrument_key}</span>
            ) : null}
          </button>
          <span className="mt-1 flex flex-wrap gap-1.5">
            <SafetyPills group={g} />
          </span>
        </td>
        {showOwner ? (
          <td className="py-2.5 pr-3">
            <span className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${ownerBadgeCls(g.portfolio_owner)}`}>
              {ownerLabel(g.portfolio_owner)}
            </span>
          </td>
        ) : null}
        <td className="py-2.5 pr-3 text-right tabular text-slate-300">{fmtUnits(eligible)}</td>
        <td className="py-2.5 pr-3 text-right">
          <span className="tabular rounded-md bg-blue-500/15 px-2 py-1 font-bold text-blue-300">
            {fmtUnits(g.totalUnits)}
          </span>
        </td>
        <td className="py-2.5 pr-3 text-right tabular text-slate-300">{formatINR(g.estProceedsMinor)}</td>
        <td className="py-2.5 pr-3 text-right font-semibold tabular text-emerald-400">
          {formatINRSigned(g.estBookedGainMinor)}
        </td>
        <td className="py-2.5 pr-3 text-right tabular">
          <span className="font-semibold text-emerald-400">{formatINR(g.netBenefitMinor)}</span>
          {g.estFrictionMinor > 0 ? (
            <span className="block text-xs text-slate-500">−{formatINR(g.estFrictionMinor)} friction</span>
          ) : null}
        </td>
      </tr>
      {expanded
        ? g.lots.map((lot, i) => (
            <tr
              key={lot.group_key && lot.buyDate && lot.buyTxnId
                ? `${lot.group_key}|${lot.buyDate}|${lot.buyTxnId}`
                : `${gKey}|${lot.buyDate}|${i}`}
              className="border-b border-slate-800/80 bg-slate-800/30"
            >
              <td className="py-2 pl-10 pr-3 text-xs text-slate-400">
                FIFO lot · bought {lot.buyDate} · {lot.holdingDays}d held
                {lot.exitLoadWarning ? (
                  <span className="mt-0.5 block text-amber-400">{lot.exitLoadWarning}</span>
                ) : null}
              </td>
              {showOwner ? <td className="py-2 pr-3" /> : null}
              <td className="py-2 pr-3 text-right text-xs tabular text-slate-300">{fmtUnits(lot.eligibleUnits)}</td>
              <td className="py-2 pr-3 text-right text-xs tabular text-slate-300">
                sell {fmtUnits(lot.suggestedSellUnits)}
              </td>
              <td className="py-2 pr-3 text-right text-xs tabular text-slate-300">
                {formatINR(lot.lotCostPerUnitMinor)}/u → {lot.priceMinor !== null ? formatINR(lot.priceMinor) : '—'}
              </td>
              <td className="py-2 pr-3 text-right text-xs font-semibold tabular text-emerald-400">
                {formatINRSigned(lot.unrealizedLtcgMinor)}
              </td>
              <td className="py-2 pr-3 text-right text-xs tabular text-slate-400">
                {formatINR(lot.netBenefitMinor)} net
              </td>
            </tr>
          ))
        : null}
    </>
  );
}
