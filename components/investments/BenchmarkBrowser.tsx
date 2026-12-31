'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  CartesianGrid, ComposedChart, Line, ReferenceDot, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from 'recharts';
import { Banner, Card } from '@/components/ui';
import InvestmentsSubNav from '@/components/investments/InvestmentsSubNav';
import HealthSignalsPanel from '@/components/investments/HealthSignalsPanel';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';
import { getSupabase } from '@/lib/supabase';
import { formatINR, formatINRCompactSigned, formatINRSigned } from '@/lib/money';
import { toISODate } from '@/lib/dates';
import {
  computeBenchmarkComparison,
  type BenchmarkComparison,
  type BenchmarkScope,
  type BenchmarkSeries,
  type BenchmarkSeriesMap,
  type HoldingAlpha,
  type OwnerBenchmarkRollup,
} from '@/lib/investments/benchmarkEngine';
import { computeHealthSignals, type HealthSignalsResult } from '@/lib/investments/healthSignals';
import { formatRefreshDateTime } from '@/lib/investments/formatRefreshTime';
import { formatXirr, xirrTone } from '@/lib/investments/xirr';
import { ownerLabel } from '@/lib/investments/owners';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from '@/lib/investments/types';

type Tab = 'benchmark' | 'health';
/** Sortable numeric columns of the per-holding alpha table. */
type AlphaSortCol = 'value' | 'invested' | 'actual' | 'xirr' | 'alphaRupee' | 'alphaPct' | 'held';
type AlphaSortDir = 'asc' | 'desc';
interface AlphaSort {
  col: AlphaSortCol;
  dir: AlphaSortDir;
}
/** Sub-tab class of a holding row inside the alpha table. */
type AlphaClassTab = 'mf' | 'stock' | 'other';

/** Sortable numeric columns of the Performance by Owner rollup table. */
type OwnerRollupSortCol = 'value' | 'invested' | 'actual' | 'xirr' | 'alphaRupee' | 'alphaPct';
interface OwnerRollupSort {
  col: OwnerRollupSortCol;
  dir: AlphaSortDir;
}

/** One rendered row of the alpha table: a family-consolidated group row
 * (ownerCount > 1, `members` set) or a flat single-owner row. */
interface AlphaTableRow {
  key: string;
  name: string;
  assetClass: string;
  /** Quiet owner tag for flat rows in Family view; null otherwise. */
  ownerTag: string | null;
  ownerCount: number;
  marketValueMinor: number;
  investedMinor: number;
  heldDays: number;
  holdingXirr: number | null;
  alpha: number | null;
  alphaRupeeMinor: number | null;
  /** Member rows when consolidated (multi-owner); null for flat rows. */
  members: HoldingAlpha[] | null;
}

const XIRR_TONE_CLS = { pos: 'text-emerald-400', neg: 'text-rose-400', muted: 'text-slate-500' } as const;

const PILL_ON = 'bg-blue-600 text-white';
const PILL_OFF = 'bg-gray-800 text-gray-300 hover:text-white';
const PILL_CLS =
  'inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** Top scope pills — all equity-classified, stocks only, MFs only, everything. */
const SCOPES: { value: BenchmarkScope; label: string; title: string }[] = [
  { value: 'all_equity', label: 'All Equity', title: 'All equity-classified holdings (excludes debt funds, SGBs, NPS)' },
  { value: 'stocks', label: 'Stocks', title: 'Stock holdings only' },
  { value: 'mutual_funds', label: 'Mutual Funds', title: 'Mutual fund holdings only' },
  { value: 'all_assets', label: 'All Assets', title: 'Every holding, including SGBs and NPS' },
];

/** Quick-sort presets; the first is the default table order. */
const QUICK_SORTS: { label: string; title: string; col: AlphaSortCol; dir: AlphaSortDir }[] = [
  { label: 'Rupee Laggards', title: 'Biggest rupee underperformance first (Alpha ₹ ascending)', col: 'alphaRupee', dir: 'asc' },
  { label: 'Rupee Leaders', title: 'Biggest rupee outperformance first (Alpha ₹ descending)', col: 'alphaRupee', dir: 'desc' },
  { label: '% Laggards', title: 'Biggest percentage underperformance first (Alpha % p.a. ascending)', col: 'alphaPct', dir: 'asc' },
];

/** '2y 10m' holding-age label from a day count. */
function heldLabel(heldDays: number): string {
  const y = Math.floor(heldDays / 365);
  const m = Math.floor((heldDays % 365) / 30);
  return `${y}y ${m}m`;
}

/** Raw asset_class -> alpha-table sub-tab ('etf' does not exist; VrAssetClass
 * is mf | stock | sgb | nps, so 'other' catches SGBs and any future class). */
function classOf(assetClass: string): AlphaClassTab {
  if (assetClass === 'mf') return 'mf';
  if (assetClass === 'stock') return 'stock';
  return 'other';
}

/** Numeric value a row sorts by for a column; null sorts last in both dirs. */
function sortValueOf(r: AlphaTableRow, col: AlphaSortCol): number | null {
  switch (col) {
    case 'value':
      return r.marketValueMinor;
    case 'invested':
      return r.investedMinor;
    case 'actual':
      return r.marketValueMinor - r.investedMinor;
    case 'xirr':
      return r.holdingXirr;
    case 'alphaRupee':
      return r.alphaRupeeMinor;
    case 'alphaPct':
      return r.alpha;
    case 'held':
      return r.heldDays;
  }
}

/** Numeric value an owner rollup row sorts by for a column; null sorts last in both dirs. */
function ownerRollupSortValueOf(r: OwnerBenchmarkRollup, col: OwnerRollupSortCol): number | null {
  switch (col) {
    case 'value':
      return r.currentValueMinor;
    case 'invested':
      return r.investedMinor;
    case 'actual':
      return r.gainMinor;
    case 'xirr':
      return r.xirr;
    case 'alphaRupee':
      return r.alphaRupeeMinor;
    case 'alphaPct':
      return r.alphaPct;
  }
}

/** Right-aligned rupee delta cell: compact signed value, emerald/rose polarity,
 * exact paise figure in the tooltip. Null renders a muted dash (tooltip kept). */
function RupeeDelta({ minor, title }: { minor: number | null; title?: string }) {
  if (minor === null) return <span className="tabular text-slate-500" title={title}>—</span>;
  return (
    <span
      className={`tabular font-semibold ${minor >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}
      title={title ?? formatINRSigned(minor)}
    >
      {formatINRCompactSigned(minor)}
    </span>
  );
}

/** Sortable table header cell — house pattern from HoldingsDetailTable
 * (rotating ▾ glyph, aria-sort on the th, cursor-pointer + focus ring).
 * Generic over the column id so the alpha table and the owner rollup table
 * share one implementation. */
function SortTh<C extends string>({
  label,
  title,
  col,
  sort,
  onSort,
  left = false,
  rowSpan,
}: {
  label: string;
  title: string;
  col: C;
  sort: { col: C; dir: AlphaSortDir };
  onSort: (col: C) => void;
  left?: boolean;
  rowSpan?: number;
}) {
  const active = sort.col === col;
  const desc = active && sort.dir === 'desc';
  return (
    <th
      scope="col"
      rowSpan={rowSpan}
      aria-sort={active ? (desc ? 'descending' : 'ascending') : 'none'}
      className={`pr-3 font-medium ${left ? 'text-left' : 'text-right'} ${rowSpan !== undefined ? 'py-2 align-bottom' : 'pb-2'}`}
    >
      <button
        type="button"
        title={title}
        onClick={() => onSort(col)}
        className="group cursor-pointer whitespace-nowrap rounded text-xs font-medium text-slate-400 transition-colors hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
      >
        {label}
        <span
          className={`ml-1 inline-block transition-transform duration-200${
            active ? '' : ' opacity-0 group-hover:opacity-40'
          }${active && !desc ? ' rotate-180' : ''}`}
          aria-hidden="true"
        >
          {'\u25be'}
        </span>
      </button>
    </th>
  );
}

/** formatXirr rate as '+3.2% p.a.' / '−4.7% p.a.' with tone colour. */
function AlphaBadge({ alpha }: { alpha: number | null }) {
  if (alpha === null || !Number.isFinite(alpha)) {
    return <span className="tabular text-slate-500">—</span>;
  }
  const pct = `${alpha >= 0 ? '+' : '−'}${Math.abs(alpha * 100).toFixed(1)}%`;
  return (
    <span
      className={`tabular text-sm font-semibold ${alpha >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}
      title={`${pct} p.a. vs. benchmark`}
    >
      {pct} p.a.
    </span>
  );
}

interface ChartRow {
  date: string;
  /** Rupees (not paise) so the Y axis stays readable; tooltip converts back. */
  netInvested: number;
  benchmarkValue: number;
  actualValue: number | null;
}

function PmeTooltip({ active, payload }: {
  active?: boolean;
  payload?: { payload?: ChartRow }[];
}) {
  const row = payload?.[0]?.payload;
  if (!active || row === undefined) return null;
  return (
    <div className="rounded-lg border border-slate-700 bg-slate-900/95 p-2.5 text-xs shadow-lg">
      <p className="tabular font-semibold text-gray-100">{row.date}</p>
      <p className="tabular mt-1 text-slate-300">
        <span className="text-slate-500">Net invested</span>{' '}{formatINR(row.netInvested * 100)}
      </p>
      <p className="tabular text-blue-300">
        <span className="text-slate-500">Benchmark PME</span>{' '}{formatINR(row.benchmarkValue * 100)}
      </p>
      {row.actualValue !== null ? (
        <p className="tabular text-emerald-300">
          <span className="text-slate-500">Actual current value</span>{' '}{formatINR(row.actualValue * 100)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Benchmark & Alpha tab: portfolio XIRR vs. three index benchmarks simulated
 * with Public Market Equivalent (exact cash-flow dates), a PME trajectory
 * chart, and per-holding alphas for anything held > 1 year. Data loads via
 * fetchAllInvestmentRows; the benchmark series come from
 * /api/investments/benchmark (fetched once, bearer-JWT). Must be mounted
 * inside a <Suspense> boundary (useSearchParams + Next 16 static prerendering).
 */
export default function BenchmarkBrowser() {
  const router = useRouter();
  const params = useSearchParams();
  const [holdings, setHoldings] = useState<InvestmentHoldingRow[] | null>(null);
  const [txns, setTxns] = useState<InvestmentTransactionRow[] | null>(null);
  const [owners, setOwners] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [owner, setOwnerState] = useState(() => params.get('owner') ?? 'all');
  const [today, setToday] = useState<string | null>(null);
  const [scope, setScope] = useState<BenchmarkScope>('all_equity');
  const [tab, setTab] = useState<Tab>('benchmark');
  /** Active table sort; default = Rupee Laggards (Alpha ₹ ascending). */
  const [sort, setSort] = useState<AlphaSort>({ col: 'alphaRupee', dir: 'asc' });
  /** Owner rollup table sort; default = Current Value descending. */
  const [ownerSort, setOwnerSort] = useState<OwnerRollupSort>({ col: 'value', dir: 'desc' });
  /** Alpha-table sub-tab selection; null = derive (first non-empty tab). */
  const [classTab, setClassTab] = useState<AlphaClassTab | null>(null);
  /** Expanded multi-owner family rows (instrument keys). */
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  // Benchmark series state — fetched once, so switching owner/scope is instant.
  const [seriesMap, setSeriesMap] = useState<BenchmarkSeriesMap>({});
  const [benchmarkLoading, setBenchmarkLoading] = useState(false);
  const [benchmarkError, setBenchmarkError] = useState<string | null>(null);
  /** Server timestamp of the benchmark fetch (client-only; null during SSR). */
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const benchmarkFetched = useRef(false);
  const indexDataCaption = formatRefreshDateTime(fetchedAt);

  // URL sync: switching scope rewrites ?owner= (dropped for 'all' = Family).
  const setOwner = useCallback(
    (next: string) => {
      setOwnerState(next);
      const qs = new URLSearchParams(params);
      if (next === 'all') qs.delete('owner');
      else qs.set('owner', next);
      const s = qs.toString();
      router.replace(s ? `?${s}` : '/investments/benchmark', { scroll: false });
    },
    [router, params],
  );

  const loadBenchmark = useCallback(async (from: string) => {
    setBenchmarkLoading(true);
    setBenchmarkError(null);
    try {
      const { data } = await getSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setBenchmarkError('Not signed in — sign in again to load benchmark data.');
        return;
      }
      const res = await fetch(`/api/investments/benchmark?from=${from}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const payload = (await res.json()) as {
        series?: BenchmarkSeriesMap;
        fetchedAt?: string;
        error?: string;
      };
      if (!res.ok) {
        setBenchmarkError(payload.error ?? `Benchmark fetch failed (HTTP ${res.status}).`);
        return;
      }
      setSeriesMap(payload.series ?? {});
      setFetchedAt(
        typeof payload.fetchedAt === 'string' && Number.isFinite(Date.parse(payload.fetchedAt))
          ? payload.fetchedAt
          : null,
      );
    } catch {
      setBenchmarkError('Network error — benchmark data could not be loaded.');
    } finally {
      setBenchmarkLoading(false);
    }
  }, []);

  useEffect(() => {
    const load = async () => {
      const [holdingsRes, txnsRes] = await Promise.all([
        fetchAllInvestmentRows<InvestmentHoldingRow>('investment_holdings', '*', 'name'),
        fetchAllInvestmentRows<InvestmentTransactionRow>('investment_transactions', '*', 'txn_date'),
      ]);
      setLoadError(holdingsRes.error ?? txnsRes.error);
      setHoldings(holdingsRes.rows.map((r) => ({ ...r, units: Number(r.units) })));
      setTxns(txnsRes.rows.map((r) => ({ ...r, units: r.units === null ? null : Number(r.units) })));
      // 'today' is computed post-mount only (hydration-safe; never during render).
      setToday(toISODate(new Date()));
      const ownerSet = new Set<string>();
      for (const r of holdingsRes.rows) if (r.portfolio_owner !== 'nps') ownerSet.add(r.portfolio_owner);
      for (const r of txnsRes.rows) if (r.portfolio_owner !== 'nps') ownerSet.add(r.portfolio_owner);
      setOwners(Array.from(ownerSet).sort());

      // Benchmark fetch: once per mount, from the earliest txn_date.
      if (!benchmarkFetched.current && txnsRes.rows.length > 0) {
        benchmarkFetched.current = true;
        let earliest = txnsRes.rows[0].txn_date;
        for (const t of txnsRes.rows) if (t.txn_date < earliest) earliest = t.txn_date;
        void loadBenchmark(earliest);
      }
    };
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const scopedHoldings = useMemo(
    () => (holdings === null ? [] : owner === 'all' ? holdings : holdings.filter((h) => h.portfolio_owner === owner)),
    [holdings, owner],
  );
  const scopedTxns = useMemo(
    () => (txns === null ? [] : owner === 'all' ? txns : txns.filter((t) => t.portfolio_owner === owner)),
    [txns, owner],
  );

  const hasSeriesPoints = useMemo(
    () => Object.values(seriesMap).some((s) => s !== undefined && s.points.length > 0),
    [seriesMap],
  );

  const comparison: BenchmarkComparison | null = useMemo(() => {
    if (today === null || txns === null || holdings === null || !hasSeriesPoints) return null;
    return computeBenchmarkComparison(scopedHoldings, scopedTxns, seriesMap, { scope, today });
  }, [today, txns, holdings, hasSeriesPoints, scopedHoldings, scopedTxns, seriesMap, scope]);

  const health: HealthSignalsResult | null = useMemo(() => {
    if (today === null) return null;
    return computeHealthSignals(scopedHoldings, scopedTxns, comparison, today);
  }, [today, scopedHoldings, scopedTxns, comparison]);

  const erroredSymbols = useMemo(
    () => Object.values(seriesMap).filter((s): s is BenchmarkSeries => s !== undefined && s.error !== undefined),
    [seriesMap],
  );

  const handleSort = useCallback((col: AlphaSortCol) => {
    setSort((prev) =>
      prev.col === col
        ? { col, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { col, dir: 'desc' },
    );
  }, []);

  const handleOwnerSort = useCallback((col: OwnerRollupSortCol) => {
    setOwnerSort((prev) =>
      prev.col === col
        ? { col, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { col, dir: 'desc' },
    );
  }, []);

  const toggleExpanded = useCallback((key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  /** Label of the benchmark the table compares against (first with points). */
  const activeBenchmarkLabel = useMemo(() => {
    if (comparison === null || comparison.primarySymbol === null) return 'Benchmark';
    const b = comparison.benchmarks.find((x) => x.symbol === comparison.primarySymbol);
    return b?.label ?? comparison.primarySymbol;
  }, [comparison]);

  /**
   * Rows for the alpha table. Family view consolidates per-instrument groups
   * (multi-owner groups keep their member rows for the expandable sub-rows);
   * a single owner renders flat rows with no consolidation.
   */
  const alphaRows: AlphaTableRow[] = useMemo(() => {
    if (comparison === null) return [];
    if (owner === 'all') {
      return comparison.instrumentGroups.map((g) => ({
        key: g.instrumentKey,
        name: g.name,
        assetClass: g.assetClass,
        ownerTag: g.ownerCount === 1 ? ownerLabel(g.owners[0].portfolioOwner) : null,
        ownerCount: g.ownerCount,
        marketValueMinor: g.marketValueMinor,
        investedMinor: g.investedMinor,
        heldDays: g.heldDays,
        holdingXirr: g.holdingXirr,
        alpha: g.alpha,
        alphaRupeeMinor: g.alphaRupeeMinor,
        members: g.ownerCount > 1 ? g.owners : null,
      }));
    }
    return comparison.holdingAlphas.map((a) => ({
      key: `${a.portfolioOwner}|${a.instrumentKey}`,
      name: a.name,
      assetClass: a.assetClass,
      ownerTag: null,
      ownerCount: 1,
      marketValueMinor: a.marketValueMinor,
      investedMinor: a.investedMinor,
      heldDays: a.heldDays,
      holdingXirr: a.holdingXirr,
      alpha: a.alpha,
      alphaRupeeMinor: a.alphaRupeeMinor,
      members: null,
    }));
  }, [comparison, owner]);

  /** Sub-tab counts — sub-tabs only render under the All Equity/All Assets scopes. */
  const showClassTabs = scope === 'all_equity' || scope === 'all_assets';
  const classCounts = useMemo(() => {
    const counts: Record<AlphaClassTab, number> = { mf: 0, stock: 0, other: 0 };
    for (const r of alphaRows) counts[classOf(r.assetClass)] += 1;
    return counts;
  }, [alphaRows]);

  // Derived during render (house pattern — no effect): an empty/invalid
  // selection falls back to the first non-empty tab in mf → stock → other order.
  const effectiveClassTab: AlphaClassTab =
    classTab !== null && classCounts[classTab] > 0
      ? classTab
      : classCounts.mf > 0
        ? 'mf'
        : classCounts.stock > 0
          ? 'stock'
          : 'other';

  /** Rows shown in the table: class-tab filter (when sub-tabs are on) + sort. */
  const visibleAlphaRows = useMemo(() => {
    const inTab = showClassTabs
      ? alphaRows.filter((r) => classOf(r.assetClass) === effectiveClassTab)
      : alphaRows;
    const rows = [...inTab];
    rows.sort((a, b) => {
      const av = sortValueOf(a, sort.col);
      const bv = sortValueOf(b, sort.col);
      if (av === null && bv === null) return a.name.localeCompare(b.name);
      if (av === null) return 1; // nulls always last
      if (bv === null) return -1;
      if (av !== bv) return sort.dir === 'asc' ? av - bv : bv - av;
      return a.name.localeCompare(b.name);
    });
    return rows;
  }, [alphaRows, showClassTabs, effectiveClassTab, sort]);

  /** Owner rollup rows (Family view only), sorted by the active owner sort. */
  const visibleOwnerRollups = useMemo(() => {
    if (comparison === null || owner !== 'all') return [];
    const rows = [...comparison.ownerRollups];
    rows.sort((a, b) => {
      const av = ownerRollupSortValueOf(a, ownerSort.col);
      const bv = ownerRollupSortValueOf(b, ownerSort.col);
      if (av === null && bv === null) return a.owner.localeCompare(b.owner);
      if (av === null) return 1; // nulls always last
      if (bv === null) return -1;
      if (av !== bv) return ownerSort.dir === 'asc' ? av - bv : bv - av;
      return a.owner.localeCompare(b.owner);
    });
    return rows;
  }, [comparison, owner, ownerSort]);

  /** Footer totals for the Performance by Owner table: rupee sums across ALL
   * owners (true cost basis), while Alpha ₹ / Alpha % come from the clean
   * pooled subset (incomplete-history owners excluded) — matching the KPI
   * strip's pooled portfolio XIRR. */
  const ownerTotals = useMemo(() => {
    const rollups = comparison?.ownerRollups ?? [];
    let currentValueMinor = 0;
    let investedMinor = 0;
    for (const r of rollups) {
      currentValueMinor += r.currentValueMinor;
      investedMinor += r.investedMinor;
    }
    const primary =
      comparison !== null && comparison.primarySymbol !== null
        ? comparison.benchmarks.find((b) => b.symbol === comparison.primarySymbol) ?? null
        : null;
    return {
      currentValueMinor,
      investedMinor,
      gainMinor: currentValueMinor - investedMinor,
      alphaRupeeMinor: primary?.wealthDiffMinor ?? null,
      alphaPct: primary?.alpha ?? null,
    };
  }, [comparison]);

  const chartRows: ChartRow[] = useMemo(() => {
    if (comparison === null) return [];
    // The trajectory dot tracks the clean subset: incomplete-history owners
    // are excluded from the PME curve, so the "actual value" dot must match
    // the curve rather than the all-owner rupee total.
    const excluded = new Set(comparison.excludedOwnersFromXirr);
    const cleanValueMinor = comparison.ownerRollups
      .filter((r) => !excluded.has(r.owner))
      .reduce((sum, r) => sum + r.currentValueMinor, 0);
    return comparison.timeline.map((p, i) => ({
      date: p.date,
      netInvested: p.netInvestedMinor / 100,
      benchmarkValue: p.benchmarkValueMinor / 100,
      actualValue:
        i === comparison.timeline.length - 1 && comparison.primarySymbol !== null
          ? cleanValueMinor / 100
          : null,
    }));
  }, [comparison]);

  if (loadError !== null) {
    return <Banner kind="error">{loadError}</Banner>;
  }
  if (holdings === null || txns === null || today === null) {
    return <p className="text-sm text-gray-400">Loading benchmark data…</p>;
  }

  return (
    <div className="space-y-4">
      <InvestmentsSubNav active="benchmark" owner={owner} owners={owners} onOwnerChange={setOwner} />

      {/* Controls: scope toggle + PME info + per-symbol warning chips */}
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Benchmark scope" className="flex flex-wrap gap-2">
          {SCOPES.map((s) => (
            <button
              key={s.value}
              type="button"
              aria-pressed={scope === s.value}
              onClick={() => setScope(s.value)}
              title={s.title}
              className={`${PILL_CLS} ${scope === s.value ? PILL_ON : PILL_OFF}`}
            >
              {s.label}
            </button>
          ))}
        </div>
        <span
          className="inline-flex min-h-10 items-center rounded-full border border-slate-700 bg-slate-900/70 px-3 text-xs text-slate-400"
          title="Public Market Equivalent: every buy/sell is replayed at the benchmark close on that exact date"
        >
          PME (exact cash-flow dates)
        </span>
        {indexDataCaption !== null ? (
          <span
            className="inline-flex min-h-10 items-center rounded-full border border-slate-700 bg-slate-900/70 px-3 text-xs text-slate-400"
            title="When the benchmark index series was last fetched"
          >
            Index data:&nbsp;<span className="tabular">{indexDataCaption}</span>
          </span>
        ) : null}
        {erroredSymbols.map((s) => (
          <span
            key={s.symbol}
            className="inline-flex min-h-10 items-center rounded-full border border-amber-800 bg-amber-950/50 px-3 text-xs text-amber-300"
            title={s.error}
          >
            {s.label}: {s.error}
          </span>
        ))}
      </div>

      {benchmarkError !== null ? (
        <div className="flex flex-wrap items-center gap-3">
          <Banner kind="error">{benchmarkError}</Banner>
          <button
            type="button"
            onClick={() => {
              let earliest = scopedTxns.length > 0 ? scopedTxns[0].txn_date : null;
              if (earliest !== null) for (const t of scopedTxns) if (t.txn_date < earliest) earliest = t.txn_date;
              void loadBenchmark(earliest ?? toISODate(new Date()));
            }}
            className={PILL_CLS + ' ' + PILL_OFF}
          >
            Retry
          </button>
        </div>
      ) : null}

      {/* Tab switcher */}
      <div role="group" aria-label="Benchmark view" className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={tab === 'benchmark'}
          onClick={() => setTab('benchmark')}
          className={`${PILL_CLS} ${tab === 'benchmark' ? PILL_ON : PILL_OFF}`}
        >
          Benchmark &amp; Alpha
        </button>
        <button
          type="button"
          aria-pressed={tab === 'health'}
          onClick={() => setTab('health')}
          className={`${PILL_CLS} ${tab === 'health' ? PILL_ON : PILL_OFF}`}
        >
          Health Signals
          {health !== null ? (
            <span className="tabular ml-2 rounded-full bg-slate-700 px-2 text-xs">{health.score}</span>
          ) : null}
        </button>
      </div>

      {tab === 'health' ? (
        health !== null ? (
          <HealthSignalsPanel result={health} benchmarkLoading={benchmarkLoading} />
        ) : (
          <p className="text-sm text-gray-400">Loading health signals…</p>
        )
      ) : (
        <div className="space-y-4">
          {comparison === null ? (
            benchmarkLoading ? (
              <p className="text-sm text-gray-400">Loading benchmark series…</p>
            ) : (
              <p className="text-sm text-slate-400">
                No benchmark data loaded yet — use Retry above, or check back shortly.
              </p>
            )
          ) : (
            <>
              {/* Hero portfolio strip */}
              <Card>
                <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
                  <div>
                    <p className="text-xs text-gray-500">Your Portfolio XIRR</p>
                    <p className={`text-lg sm:text-xl font-bold tabular ${XIRR_TONE_CLS[xirrTone(comparison.portfolioXirr)]}`}>
                      {formatXirr(comparison.portfolioXirr)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Net Invested</p>
                    <p className="text-lg sm:text-xl font-bold tabular text-gray-100">
                      {formatINR(comparison.netInvestedMinor)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Current Value</p>
                    <p className="text-lg sm:text-xl font-bold tabular text-gray-100">
                      {formatINR(comparison.marketValueMinor)}
                    </p>
                  </div>
                  {comparison.skippedTxnCount > 0 ? (
                    <p className="text-xs text-slate-500">
                      {comparison.skippedTxnCount} transaction{comparison.skippedTxnCount === 1 ? '' : 's'} skipped
                      (no benchmark close on/before the date)
                    </p>
                  ) : null}
                </div>
              </Card>

              {/* 3-benchmark comparison cards */}
              <div className="grid gap-3 sm:grid-cols-3">
                {comparison.benchmarks.map((b) => (
                  <Card key={b.symbol}>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-gray-100">{b.label}</h3>
                      {b.isTriProxy ? (
                        <span className="rounded-full border border-blue-800 bg-blue-950/50 px-2 py-0.5 text-xs text-blue-300">
                          TRI proxy
                        </span>
                      ) : null}
                      <span className="tabular ml-auto text-xs text-slate-500">{b.symbol}</span>
                    </div>
                    <div className="mt-2 space-y-1.5 text-sm">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xs text-gray-500">Benchmark XIRR</span>
                        <span className={`tabular font-semibold ${XIRR_TONE_CLS[xirrTone(b.benchmarkXirr)]}`}>
                          {formatXirr(b.benchmarkXirr)}
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xs text-gray-500">Alpha</span>
                        <AlphaBadge alpha={b.alpha} />
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xs text-gray-500">Wealth Diff</span>
                        <span className="text-right">
                          <span className={`tabular font-semibold ${comparison.marketValueMinor - b.terminalValueMinor >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {formatINR(Math.abs(comparison.marketValueMinor - b.terminalValueMinor))}
                          </span>
                          <span className="block text-xs text-slate-500">
                            {comparison.marketValueMinor - b.terminalValueMinor >= 0 ? 'ahead' : 'behind'}
                          </span>
                        </span>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
              <p className="text-xs text-slate-500">
                <sup className="tabular">^NSEI</sup> &amp; <sup className="tabular">^BSESN</sup> are Price Return
                Indices (excl. ~1.2%/yr dividends); <span className="tabular">NIFTYBEES.NS</span> approximates Total
                Return.
              </p>

              {/* PME trajectory chart */}
              <Card>
                <h3 className="text-sm font-semibold text-gray-100">
                  PME trajectory{comparison.primarySymbol !== null ? ` — ${comparison.primarySymbol}` : ''}
                </h3>
                <p className="mt-0.5 text-xs text-gray-500">
                  Simulated benchmark value using your exact buy/sell dates vs. Net Invested; dot marks actual
                  current value.
                </p>
                {chartRows.length > 0 ? (
                  <div className="mt-3 h-[280px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={chartRows} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
                        <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                        <XAxis
                          dataKey="date"
                          tick={{ fill: '#94a3b8', fontSize: 11 }}
                          tickFormatter={(d: string) => d.slice(0, 7)}
                          minTickGap={48}
                        />
                        <YAxis
                          tick={{ fill: '#94a3b8', fontSize: 11 }}
                          width={64}
                          tickFormatter={(v: number) =>
                            v >= 10000000 ? `₹${(v / 10000000).toFixed(1)}Cr`
                            : v >= 100000 ? `₹${(v / 100000).toFixed(1)}L`
                            : `₹${Math.round(v / 1000)}k`
                          }
                        />
                        <Tooltip content={<PmeTooltip />} cursor={{ stroke: '#475569' }} />
                        <Line
                          type="monotone"
                          dataKey="netInvested"
                          name="Net invested"
                          stroke="#64748b"
                          strokeWidth={1.5}
                          strokeDasharray="5 4"
                          dot={false}
                          isAnimationActive={false}
                        />
                        <Line
                          type="monotone"
                          dataKey="benchmarkValue"
                          name="Benchmark PME"
                          stroke="#3b82f6"
                          strokeWidth={2}
                          dot={false}
                          isAnimationActive={false}
                        />
                        {chartRows.length > 0
                        && chartRows[chartRows.length - 1].actualValue !== null ? (
                          <ReferenceDot
                            x={chartRows[chartRows.length - 1].date}
                            y={chartRows[chartRows.length - 1].actualValue as number}
                            r={5}
                            fill={
                              (chartRows[chartRows.length - 1].actualValue as number) >=
                              chartRows[chartRows.length - 1].benchmarkValue
                                ? '#34d399'
                                : '#f59e0b'
                            }
                            stroke="#0f172a"
                          />
                        ) : null}
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-slate-400">No timeline points to plot yet.</p>
                )}
              </Card>

              {/* Performance by Owner (Family view only) */}
              {owner === 'all' && comparison.ownerRollups.length > 1 ? (
                <Card>
                  <h3 className="text-sm font-semibold text-gray-100">Performance by Owner</h3>
                  <p className="mt-0.5 text-xs text-gray-500">
                    Pooled XIRR per owner on their exact cash flows vs. the PME of {activeBenchmarkLabel};
                    click a row to filter the page to that owner.
                  </p>
                  {visibleOwnerRollups.length > 0 ? (
                    <>
                      {/* Desktop table */}
                      <div className="mt-3 hidden overflow-x-auto sm:block">
                        <table className="w-full text-left text-sm">
                          <thead className="text-xs text-slate-400">
                            <tr>
                              <th rowSpan={2} scope="col" className="py-2 pr-3 text-left font-semibold">Owner</th>
                              <SortTh col="value" label="Current Value" title="Sort by current value" sort={ownerSort} onSort={handleOwnerSort} rowSpan={2} />
                              <SortTh col="invested" label="Invested" title="Sort by net invested" sort={ownerSort} onSort={handleOwnerSort} rowSpan={2} />
                              <th colSpan={2} scope="colgroup" className="px-3 pb-1 pt-2 text-center text-xs font-semibold text-slate-300">Gain / Loss</th>
                              <th colSpan={2} scope="colgroup" className="px-3 pb-1 pt-2 text-center text-xs font-semibold text-slate-300">vs {activeBenchmarkLabel}</th>
                            </tr>
                            <tr>
                              <SortTh col="actual" label="Actual ₹" title="Sort by actual gain / loss in rupees" sort={ownerSort} onSort={handleOwnerSort} />
                              <SortTh col="xirr" label="XIRR % p.a." title="Sort by pooled owner XIRR" sort={ownerSort} onSort={handleOwnerSort} />
                              <SortTh col="alphaRupee" label="Alpha ₹" title="Sort by rupee alpha vs the benchmark PME" sort={ownerSort} onSort={handleOwnerSort} />
                              <SortTh col="alphaPct" label="Alpha % p.a." title="Sort by annualised alpha vs the benchmark PME" sort={ownerSort} onSort={handleOwnerSort} />
                            </tr>
                          </thead>
                          <tbody className="border-t border-slate-800">
                            {visibleOwnerRollups.map((r) => (
                              <tr
                                key={r.owner}
                                tabIndex={0}
                                aria-current={r.owner === owner ? 'true' : undefined}
                                onClick={() => setOwner(r.owner)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    setOwner(r.owner);
                                  }
                                }}
                                title={`View ${ownerLabel(r.owner)} only`}
                                className="group cursor-pointer border-t border-slate-800/60 transition-colors hover:bg-slate-800/40 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                              >
                                <td className="max-w-[260px] py-2 pr-3">
                                  <span className="block truncate text-gray-200">
                                    {ownerLabel(r.owner)}
                                    <span className="ml-1.5 text-xs font-normal text-slate-500">
                                      · {r.holdingCount} holding{r.holdingCount === 1 ? '' : 's'}
                                    </span>
                                    <span aria-hidden="true" className="ml-1.5 text-xs text-slate-500 opacity-0 transition-opacity group-hover:opacity-100">{'\u2192'}</span>
                                  </span>
                                </td>
                                <td className="tabular py-2 pr-3 text-right text-gray-200">{formatINR(r.currentValueMinor)}</td>
                                <td className="tabular py-2 pr-3 text-right text-slate-300">{formatINR(r.investedMinor)}</td>
                                <td className="py-2 pr-3 text-right"><RupeeDelta minor={r.gainMinor} /></td>
                                <td className={`tabular py-2 pr-3 text-right ${XIRR_TONE_CLS[xirrTone(r.xirr)]}`}>
                                  {formatXirr(r.xirr)}
                                </td>
                                <td className="py-2 pr-3 text-right">
                                  <RupeeDelta
                                    minor={r.alphaRupeeMinor}
                                    title={r.xirr === null
                                      ? 'Incomplete transaction history — excluded from XIRR & Alpha'
                                      : 'Current value minus the benchmark PME terminal value'}
                                  />
                                </td>
                                <td className="py-2 pr-3 text-right"><AlphaBadge alpha={r.alphaPct} /></td>
                              </tr>
                            ))}
                            <tr className="border-t border-slate-700">
                              <td className="py-2 pr-3 font-bold text-gray-100">Total</td>
                              <td className="tabular py-2 pr-3 text-right font-bold text-gray-100">{formatINR(ownerTotals.currentValueMinor)}</td>
                              <td className="tabular py-2 pr-3 text-right font-bold text-gray-100">{formatINR(ownerTotals.investedMinor)}</td>
                              <td className="py-2 pr-3 text-right"><RupeeDelta minor={ownerTotals.gainMinor} /></td>
                              <td className={`tabular py-2 pr-3 text-right font-bold ${XIRR_TONE_CLS[xirrTone(comparison.portfolioXirr)]}`}>
                                {formatXirr(comparison.portfolioXirr)}
                              </td>
                              <td className="py-2 pr-3 text-right">
                                <RupeeDelta minor={ownerTotals.alphaRupeeMinor} title="Clean pooled rupee alpha vs the benchmark PME (incomplete-history owners excluded)" />
                              </td>
                              <td className="py-2 pr-3 text-right"><AlphaBadge alpha={ownerTotals.alphaPct} /></td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                      {/* Mobile cards */}
                      <div className="mt-3 space-y-2 sm:hidden">
                        {visibleOwnerRollups.map((r) => (
                          <div
                            key={r.owner}
                            tabIndex={0}
                            aria-current={r.owner === owner ? 'true' : undefined}
                            onClick={() => setOwner(r.owner)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setOwner(r.owner);
                              }
                            }}
                            title={`View ${ownerLabel(r.owner)} only`}
                            className="cursor-pointer rounded-lg border border-slate-700/70 bg-slate-900/60 p-3 transition-colors hover:bg-slate-800/60 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-gray-100">
                                  {ownerLabel(r.owner)}
                                  <span aria-hidden="true" className="ml-1.5 text-xs font-normal text-slate-500">{'\u2192'}</span>
                                </p>
                                <p className="text-xs text-slate-400">
                                  {r.holdingCount} holding{r.holdingCount === 1 ? '' : 's'}
                                </p>
                              </div>
                              <AlphaBadge alpha={r.alphaPct} />
                            </div>
                            <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                              <p className="text-slate-400">Current Value<br /><span className="tabular text-gray-200">{formatINR(r.currentValueMinor)}</span></p>
                              <p className="text-slate-400">Invested<br /><span className="tabular text-gray-300">{formatINR(r.investedMinor)}</span></p>
                              <p className="text-slate-400">Gain / Loss<br /><RupeeDelta minor={r.gainMinor} /></p>
                              <p className="text-slate-400">XIRR<br /><span className={`tabular ${XIRR_TONE_CLS[xirrTone(r.xirr)]}`}>{formatXirr(r.xirr)}</span></p>
                              <p className="text-slate-400">Alpha ₹<br /><RupeeDelta minor={r.alphaRupeeMinor} /></p>
                            </div>
                          </div>
                        ))}
                        <div className="rounded-lg border border-slate-700/70 bg-slate-900/60 p-3">
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-bold text-gray-100">Total</p>
                            <AlphaBadge alpha={ownerTotals.alphaPct} />
                          </div>
                          <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                            <p className="text-slate-400">Current Value<br /><span className="tabular font-bold text-gray-100">{formatINR(ownerTotals.currentValueMinor)}</span></p>
                            <p className="text-slate-400">Invested<br /><span className="tabular font-bold text-gray-100">{formatINR(ownerTotals.investedMinor)}</span></p>
                            <p className="text-slate-400">Gain / Loss<br /><RupeeDelta minor={ownerTotals.gainMinor} /></p>
                            <p className="text-slate-400">XIRR<br /><span className={`tabular font-bold ${XIRR_TONE_CLS[xirrTone(comparison.portfolioXirr)]}`}>{formatXirr(comparison.portfolioXirr)}</span></p>
                            <p className="text-slate-400">Alpha ₹<br /><RupeeDelta minor={ownerTotals.alphaRupeeMinor} /></p>
                          </div>
                        </div>
                      </div>
                    </>
                  ) : null}
                  {comparison.excludedOwnersFromXirr.length > 0 ? (
                    <p className="mt-2 text-xs text-slate-500">
                      XIRR &amp; Alpha exclude {comparison.excludedOwnersFromXirr.map((id) => ownerLabel(id)).join(', ')} (incomplete transaction history)
                    </p>
                  ) : null}
                </Card>
              ) : null}

              {/* Per-holding alpha (>1Y) */}
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-gray-100">Per-holding Alpha (&gt;1Y held)</h3>
                    <p className="mt-0.5 text-xs text-gray-500">
                      Holding XIRR vs. the PME of {activeBenchmarkLabel} on each holding&rsquo;s exact cash flows;
                      Alpha ₹ is the current value minus the simulated benchmark value.
                    </p>
                  </div>
                  <div role="group" aria-label="Quick sort" className="flex flex-wrap gap-2">
                    {QUICK_SORTS.map((q) => {
                      const active = sort.col === q.col && sort.dir === q.dir;
                      return (
                        <button
                          key={q.label}
                          type="button"
                          aria-pressed={active}
                          title={q.title}
                          onClick={() => setSort({ col: q.col, dir: q.dir })}
                          className={`${PILL_CLS} ${active ? PILL_ON : PILL_OFF}`}
                        >
                          {q.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {showClassTabs ? (
                  <div role="group" aria-label="Holding class" className="mt-3 flex flex-wrap gap-2">
                    {(['mf', 'stock', 'other'] as const)
                      .filter((t) => t !== 'other' || classCounts.other > 0)
                      .map((t) => (
                        <button
                          key={t}
                          type="button"
                          aria-pressed={effectiveClassTab === t}
                          onClick={() => setClassTab(t)}
                          className={`${PILL_CLS} ${effectiveClassTab === t ? PILL_ON : PILL_OFF}`}
                        >
                          {t === 'mf' ? 'Mutual Funds' : t === 'stock' ? 'Stocks' : 'Other'}
                          <span className="tabular ml-1.5 text-xs opacity-70">({classCounts[t]})</span>
                        </button>
                      ))}
                  </div>
                ) : null}
                {visibleAlphaRows.length > 0 ? (
                  <>
                    {/* Desktop table */}
                    <div className="mt-3 hidden overflow-x-auto sm:block">
                      <table className="w-full text-left text-sm">
                        <thead className="text-xs text-slate-400">
                          <tr>
                            <th rowSpan={2} scope="col" className="py-2 pr-3 text-left font-semibold">Security</th>
                            <SortTh col="value" label="Current Value" title="Sort by current value" sort={sort} onSort={handleSort} rowSpan={2} />
                            <SortTh col="invested" label="Invested" title="Sort by net invested" sort={sort} onSort={handleSort} rowSpan={2} />
                            <th colSpan={2} scope="colgroup" className="px-3 pb-1 pt-2 text-center text-xs font-semibold text-slate-300">Gain / Loss</th>
                            <th colSpan={2} scope="colgroup" className="px-3 pb-1 pt-2 text-center text-xs font-semibold text-slate-300">vs {activeBenchmarkLabel}</th>
                            <SortTh col="held" label="Held" title="Sort by holding age" sort={sort} onSort={handleSort} rowSpan={2} />
                          </tr>
                          <tr>
                            <SortTh col="actual" label="Actual ₹" title="Sort by actual gain / loss in rupees" sort={sort} onSort={handleSort} />
                            <SortTh col="xirr" label="XIRR % p.a." title="Sort by holding XIRR" sort={sort} onSort={handleSort} />
                            <SortTh col="alphaRupee" label="Alpha ₹" title="Sort by rupee alpha vs the benchmark PME" sort={sort} onSort={handleSort} />
                            <SortTh col="alphaPct" label="Alpha % p.a." title="Sort by annualised alpha vs the benchmark PME" sort={sort} onSort={handleSort} />
                          </tr>
                        </thead>
                        <tbody className="border-t border-slate-800">
                          {visibleAlphaRows.map((r) => {
                            const expanded = r.members !== null && expandedKeys.has(r.key);
                            const actualMinor = r.marketValueMinor - r.investedMinor;
                            return (
                              <Fragment key={r.key}>
                                <tr className="border-t border-slate-800/60">
                                  <td className="max-w-[260px] py-2 pr-3">
                                    {r.members !== null ? (
                                      <button
                                        type="button"
                                        onClick={() => toggleExpanded(r.key)}
                                        aria-expanded={expanded}
                                        title={`${r.ownerCount} family owners — ${expanded ? 'collapse' : 'expand'} owner rows`}
                                        className="flex max-w-full cursor-pointer items-center gap-1.5 rounded text-left focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                                      >
                                        <span aria-hidden="true" className="w-3 shrink-0 text-xs text-slate-500">{expanded ? '\u25be' : '\u25b8'}</span>
                                        <span className="truncate text-gray-200" title={r.name}>{r.name}</span>
                                        <span className="shrink-0 rounded-full border border-slate-700 bg-slate-800/80 px-1.5 text-[10px] tabular text-slate-400">×{r.ownerCount}</span>
                                      </button>
                                    ) : (
                                      <span className="block truncate text-gray-200" title={r.name}>
                                        {r.name}
                                        {r.ownerTag !== null ? (
                                          <span className="ml-1.5 text-xs font-normal text-slate-500">· {r.ownerTag}</span>
                                        ) : null}
                                      </span>
                                    )}
                                  </td>
                                  <td className="tabular py-2 pr-3 text-right text-gray-200">{formatINR(r.marketValueMinor)}</td>
                                  <td className="tabular py-2 pr-3 text-right text-slate-300">{formatINR(r.investedMinor)}</td>
                                  <td className="py-2 pr-3 text-right"><RupeeDelta minor={actualMinor} /></td>
                                  <td className={`tabular py-2 pr-3 text-right ${XIRR_TONE_CLS[xirrTone(r.holdingXirr)]}`}>
                                    {formatXirr(r.holdingXirr)}
                                  </td>
                                  <td className="py-2 pr-3 text-right">
                                    <RupeeDelta
                                      minor={r.alphaRupeeMinor}
                                      title={r.holdingXirr === null
                                        ? 'Incomplete transaction history — Alpha excluded'
                                        : 'Current value minus the benchmark PME terminal value'}
                                    />
                                  </td>
                                  <td className="py-2 pr-3 text-right"><AlphaBadge alpha={r.alpha} /></td>
                                  <td className="tabular py-2 pr-3 text-right text-slate-300">{heldLabel(r.heldDays)}</td>
                                </tr>
                                {expanded && r.members !== null
                                  ? r.members.map((m) => (
                                      <tr key={`${r.key}|${m.portfolioOwner}`} className="border-t border-slate-800/40 bg-slate-900/40">
                                        <td className="py-1.5 pl-7 pr-3 text-xs text-slate-400">{ownerLabel(m.portfolioOwner)}</td>
                                        <td className="tabular py-1.5 pr-3 text-right text-xs text-gray-300">{formatINR(m.marketValueMinor)}</td>
                                        <td className="tabular py-1.5 pr-3 text-right text-xs text-slate-400">{formatINR(m.investedMinor)}</td>
                                        <td className="py-1.5 pr-3 text-right"><RupeeDelta minor={m.marketValueMinor - m.investedMinor} /></td>
                                        <td className={`tabular py-1.5 pr-3 text-right text-xs ${XIRR_TONE_CLS[xirrTone(m.holdingXirr)]}`}>
                                          {formatXirr(m.holdingXirr)}
                                        </td>
                                        <td className="py-1.5 pr-3 text-right"><RupeeDelta minor={m.alphaRupeeMinor} /></td>
                                        <td className="py-1.5 pr-3 text-right"><AlphaBadge alpha={m.alpha} /></td>
                                        <td className="tabular py-1.5 pr-3 text-right text-xs text-slate-400">{heldLabel(m.heldDays)}</td>
                                      </tr>
                                    ))
                                  : null}
                              </Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {/* Mobile cards */}
                    <div className="mt-3 space-y-2 sm:hidden">
                      {visibleAlphaRows.map((r) => (
                        <div key={r.key} className="rounded-lg border border-slate-700/70 bg-slate-900/60 p-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-gray-100" title={r.name}>
                                {r.name}
                                {r.ownerCount > 1 ? (
                                  <span className="ml-1.5 rounded-full border border-slate-700 bg-slate-800/80 px-1.5 text-[10px] tabular text-slate-400">×{r.ownerCount}</span>
                                ) : null}
                              </p>
                              <p className="text-xs text-slate-400">
                                {r.ownerTag !== null
                                  ? `${r.ownerTag} · `
                                  : r.members !== null
                                    ? `${r.ownerCount} owners · `
                                    : ''}
                                held {heldLabel(r.heldDays)}
                              </p>
                            </div>
                            <AlphaBadge alpha={r.alpha} />
                          </div>
                          <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                            <p className="text-slate-400">Current Value<br /><span className="tabular text-gray-200">{formatINR(r.marketValueMinor)}</span></p>
                            <p className="text-slate-400">Invested<br /><span className="tabular text-gray-300">{formatINR(r.investedMinor)}</span></p>
                            <p className="text-slate-400">Gain / Loss<br /><RupeeDelta minor={r.marketValueMinor - r.investedMinor} /></p>
                            <p className="text-slate-400">XIRR<br /><span className={`tabular ${XIRR_TONE_CLS[xirrTone(r.holdingXirr)]}`}>{formatXirr(r.holdingXirr)}</span></p>
                            <p className="text-slate-400">Alpha ₹<br /><RupeeDelta minor={r.alphaRupeeMinor} /></p>
                          </div>
                          {r.members !== null ? (
                            <div className="mt-2 space-y-1 border-t border-slate-800 pt-2">
                              {r.members.map((m) => (
                                <div key={m.portfolioOwner} className="flex items-center justify-between gap-2 text-xs">
                                  <span className="truncate text-slate-400">{ownerLabel(m.portfolioOwner)}</span>
                                  <span className="tabular shrink-0 text-gray-300">{formatINR(m.marketValueMinor)}</span>
                                  <span className={`tabular shrink-0 ${XIRR_TONE_CLS[xirrTone(m.holdingXirr)]}`}>{formatXirr(m.holdingXirr)}</span>
                                  <RupeeDelta minor={m.alphaRupeeMinor} />
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="mt-3 text-sm text-slate-400">
                    No holdings are older than 365 days yet — per-holding alpha appears after one full year.
                  </p>
                )}
              </Card>
            </>
          )}
        </div>
      )}
    </div>
  );
}