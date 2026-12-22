'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { formatINR } from '@/lib/money';
import { toISODate } from '@/lib/dates';
import {
  computeBenchmarkComparison,
  type BenchmarkComparison,
  type BenchmarkScope,
  type BenchmarkSeries,
  type BenchmarkSeriesMap,
} from '@/lib/investments/benchmarkEngine';
import { computeHealthSignals, type HealthSignalsResult } from '@/lib/investments/healthSignals';
import { formatRefreshDateTime } from '@/lib/investments/formatRefreshTime';
import { formatXirr, xirrTone } from '@/lib/investments/xirr';
import { ownerLabel } from '@/lib/investments/owners';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from '@/lib/investments/types';

type Tab = 'benchmark' | 'health';
type AlphaSort = 'laggards' | 'outperformers';

const XIRR_TONE_CLS = { pos: 'text-emerald-400', neg: 'text-red-400', muted: 'text-slate-500' } as const;

const PILL_ON = 'bg-blue-600 text-white';
const PILL_OFF = 'bg-gray-800 text-gray-300 hover:text-white';
const PILL_CLS =
  'inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** formatXirr rate as '+3.2% p.a.' / '−4.7% p.a.' with tone colour. */
function AlphaBadge({ alpha }: { alpha: number | null }) {
  if (alpha === null || !Number.isFinite(alpha)) {
    return <span className="tabular text-slate-500">—</span>;
  }
  const pct = `${alpha >= 0 ? '+' : '−'}${Math.abs(alpha * 100).toFixed(1)}%`;
  return (
    <span
      className={`tabular text-sm font-semibold ${alpha >= 0 ? 'text-emerald-400' : 'text-red-400'}`}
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
  const [scope, setScope] = useState<BenchmarkScope>('equity_only');
  const [tab, setTab] = useState<Tab>('benchmark');
  const [alphaSort, setAlphaSort] = useState<AlphaSort>('laggards');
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

  const holdingAlphas = useMemo(() => {
    if (comparison === null) return [];
    const rows = [...comparison.holdingAlphas];
    if (alphaSort === 'laggards') return rows; // engine already sorts laggards-first
    rows.sort((a, b) => {
      if (a.alpha === null && b.alpha === null) return 0;
      if (a.alpha === null) return 1;
      if (b.alpha === null) return -1;
      return b.alpha - a.alpha;
    });
    return rows;
  }, [comparison, alphaSort]);

  const chartRows: ChartRow[] = useMemo(() => {
    if (comparison === null) return [];
    return comparison.timeline.map((p, i) => ({
      date: p.date,
      netInvested: p.netInvestedMinor / 100,
      benchmarkValue: p.benchmarkValueMinor / 100,
      actualValue:
        i === comparison.timeline.length - 1 && comparison.primarySymbol !== null
          ? comparison.marketValueMinor / 100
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
          <button
            type="button"
            aria-pressed={scope === 'equity_only'}
            onClick={() => setScope('equity_only')}
            className={`${PILL_CLS} ${scope === 'equity_only' ? PILL_ON : PILL_OFF}`}
          >
            Equity Only (Fair)
          </button>
          <button
            type="button"
            aria-pressed={scope === 'all_assets'}
            onClick={() => setScope('all_assets')}
            className={`${PILL_CLS} ${scope === 'all_assets' ? PILL_ON : PILL_OFF}`}
          >
            All Assets
          </button>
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
                          <span className={`tabular font-semibold ${comparison.marketValueMinor - b.terminalValueMinor >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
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

              {/* Per-holding alpha (>1Y) */}
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-gray-100">Per-holding Alpha (&gt;1Y held)</h3>
                    <p className="mt-0.5 text-xs text-gray-500">
                      Holding XIRR vs. PME of the primary benchmark on this holding&rsquo;s exact cash flows.
                    </p>
                  </div>
                  <div role="group" aria-label="Sort holdings" className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      aria-pressed={alphaSort === 'laggards'}
                      onClick={() => setAlphaSort('laggards')}
                      className={`${PILL_CLS} ${alphaSort === 'laggards' ? PILL_ON : PILL_OFF}`}
                    >
                      Laggards first
                    </button>
                    <button
                      type="button"
                      aria-pressed={alphaSort === 'outperformers'}
                      onClick={() => setAlphaSort('outperformers')}
                      className={`${PILL_CLS} ${alphaSort === 'outperformers' ? PILL_ON : PILL_OFF}`}
                    >
                      Outperformers first
                    </button>
                  </div>
                </div>
                {holdingAlphas.length > 0 ? (
                  <>
                    {/* Desktop table */}
                    <div className="mt-3 hidden overflow-x-auto sm:block">
                      <table className="w-full text-left text-sm">
                        <thead className="text-xs text-slate-400">
                          <tr>
                            <th className="py-2 pr-3 font-semibold">Security</th>
                            {owner === 'all' ? <th className="py-2 pr-3 font-semibold">Owner</th> : null}
                            <th className="py-2 pr-3 font-semibold">Asset Class</th>
                            <th className="py-2 pr-3 text-right font-semibold">Value</th>
                            <th className="py-2 pr-3 text-right font-semibold">Held</th>
                            <th className="py-2 pr-3 text-right font-semibold">Holding XIRR</th>
                            <th className="py-2 pr-3 text-right font-semibold">Benchmark XIRR</th>
                            <th className="py-2 text-right font-semibold">Alpha</th>
                          </tr>
                        </thead>
                        <tbody className="border-t border-slate-800">
                          {holdingAlphas.map((a) => {
                            const y = Math.floor(a.heldDays / 365);
                            const m = Math.floor((a.heldDays % 365) / 30);
                            return (
                              <tr key={`${a.portfolioOwner}|${a.instrumentKey}|${a.name}`} className="border-t border-slate-800/60">
                                <td className="max-w-[220px] truncate py-2 pr-3 text-gray-200" title={a.name}>{a.name}</td>
                                {owner === 'all' ? (
                                  <td className="py-2 pr-3 text-xs text-slate-400">{ownerLabel(a.portfolioOwner)}</td>
                                ) : null}
                                <td className="py-2 pr-3 text-xs text-slate-400">{a.assetClass}</td>
                                <td className="tabular py-2 pr-3 text-right text-gray-200">{formatINR(a.marketValueMinor)}</td>
                                <td className="tabular py-2 pr-3 text-right text-slate-300">{y}y {m}m</td>
                                <td className={`tabular py-2 pr-3 text-right ${XIRR_TONE_CLS[xirrTone(a.holdingXirr)]}`}>
                                  {formatXirr(a.holdingXirr)}
                                </td>
                                <td className={`tabular py-2 pr-3 text-right ${XIRR_TONE_CLS[xirrTone(a.benchmarkXirr)]}`}>
                                  {formatXirr(a.benchmarkXirr)}
                                </td>
                                <td className="py-2 text-right"><AlphaBadge alpha={a.alpha} /></td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {/* Mobile cards */}
                    <div className="mt-3 space-y-2 sm:hidden">
                      {holdingAlphas.map((a) => {
                        const y = Math.floor(a.heldDays / 365);
                        const m = Math.floor((a.heldDays % 365) / 30);
                        return (
                          <div key={`${a.portfolioOwner}|${a.instrumentKey}|${a.name}`} className="rounded-lg border border-slate-700/70 bg-slate-900/60 p-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-gray-100" title={a.name}>{a.name}</p>
                                <p className="text-xs text-slate-400">
                                  {a.assetClass}{owner === 'all' ? ` · ${ownerLabel(a.portfolioOwner)}` : ''} · held {y}y {m}m
                                </p>
                              </div>
                              <AlphaBadge alpha={a.alpha} />
                            </div>
                            <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                              <p className="text-slate-400">Value<br /><span className="tabular text-gray-200">{formatINR(a.marketValueMinor)}</span></p>
                              <p className="text-slate-400">Holding XIRR<br /><span className={`tabular ${XIRR_TONE_CLS[xirrTone(a.holdingXirr)]}`}>{formatXirr(a.holdingXirr)}</span></p>
                              <p className="text-slate-400">Benchmark XIRR<br /><span className={`tabular ${XIRR_TONE_CLS[xirrTone(a.benchmarkXirr)]}`}>{formatXirr(a.benchmarkXirr)}</span></p>
                            </div>
                          </div>
                        );
                      })}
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