'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Area, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { getSupabase } from '@/lib/supabase';
import { formatINR, formatINRCompact, formatINRSigned } from '@/lib/money';
import { periodLabel } from '@/lib/dates';
import type { NetWorthPoint, NetWorthTrajectory } from '@/lib/types';

type RangeKey = '3M' | '6M' | '1Y' | 'All';
const RANGES: { key: RangeKey; months: number }[] = [
  { key: '3M', months: 3 },
  { key: '6M', months: 6 },
  { key: '1Y', months: 12 },
  { key: 'All', months: Number.POSITIVE_INFINITY },
];

const COLORS = {
  liquid: '#22d3ee',      // cyan-400
  fd: '#f59e0b',          // amber-500
  investments: '#34d399', // emerald-400
  netWorth: '#f1f5f9',    // slate-100
};

/** Row shape handed to Recharts; `invStack` clamps negative cost-basis months to 0
 *  so they don't eat into the stacked gross-asset bands, `invRaw` keeps the exact value. */
interface ChartRow {
  label: string;
  liquid: number;
  fd: number;
  invStack: number;
  invRaw: number;
  net: number;
  liab: number;
}

function TrajTooltip({ active, payload }: {
  active?: boolean;
  payload?: { payload?: ChartRow }[];
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  if (!d) return null;
  const rows: { name: string; value: number; color: string }[] = [
    { name: 'Net worth', value: d.net, color: COLORS.netWorth },
    { name: 'Liquid cash', value: d.liquid, color: COLORS.liquid },
    { name: 'Investments', value: d.invRaw, color: COLORS.investments },
  ];
  if (d.fd > 0) rows.push({ name: 'FD / RD', value: d.fd, color: COLORS.fd });
  if (d.liab > 0) rows.push({ name: 'Liabilities owed', value: d.liab, color: '#f87171' });
  return (
    <div className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs">
      <div className="mb-1 font-semibold text-gray-200">{d.label}</div>
      {rows.map(r => (
        <div key={r.name} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-gray-400">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: r.color }} />
            {r.name}
          </span>
          <span className="tabular font-medium text-gray-100">{formatINR(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

function LegendItem({ color, name }: { color: string; name: string }) {
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
      {name}
    </span>
  );
}

/**
 * Act 3 — Wealth trajectory: month-end gross assets stacked as shaded bands with
 * exact net worth overlaid as a line. Own fetch of net_worth_trajectory(24), sliced
 * client-side by the range switcher; never shares filters with /reports.
 */
export default function WealthTrajectory() {
  const [trajectory, setTrajectory] = useState<NetWorthTrajectory | null>(null);
  const [range, setRange] = useState<RangeKey | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { data, error } = await getSupabase().rpc('net_worth_trajectory', { p_months: 24 });
      if (cancelled) return;
      if (error) { setFailed(true); return; }
      const months = ((data as NetWorthTrajectory | null)?.months ?? []) as NetWorthPoint[];
      setTrajectory({ months });
      setRange(months.length <= 6 ? 'All' : '6M');
    })();
    return () => { cancelled = true; };
  }, []);

  const all = useMemo(() => trajectory?.months ?? [], [trajectory]);
  const visible = useMemo(() => {
    const n = RANGES.find(r => r.key === (range ?? '6M'))?.months ?? 6;
    return all.slice(-n);
  }, [all, range]);

  const chartData: ChartRow[] = visible.map(p => ({
    label: periodLabel(p.period),
    liquid: p.liquid_minor,
    fd: p.fd_minor,
    invStack: Math.max(0, p.investments_minor),
    invRaw: p.investments_minor,
    net: p.net_worth_minor,
    liab: p.liabilities_minor,
  }));

  if (failed) {
    return (
      <section className="surface-panel p-5" aria-label="Wealth trajectory">
        <p className="text-sm text-red-400">Could not load the wealth trajectory.</p>
      </section>
    );
  }
  if (!trajectory) {
    return (
      <section className="surface-panel p-5" aria-label="Wealth trajectory" aria-busy="true">
        <div className="animate-pulse space-y-4">
          <div className="h-5 w-56 rounded bg-gray-800" />
          <div className="h-64 rounded-lg bg-gray-800/60" />
        </div>
      </section>
    );
  }
  if (all.length === 0 || visible.length === 0) {
    return (
      <section className="surface-panel p-5" aria-label="Wealth trajectory">
        <h2 className="mb-1 text-base font-semibold text-gray-100 sm:text-lg">Wealth trajectory</h2>
        <p className="text-sm text-slate-400">No balance history yet.</p>
      </section>
    );
  }

  const latest = visible[visible.length - 1];
  const first = visible[0];
  const delta = latest.net_worth_minor - first.net_worth_minor;
  const pct = first.net_worth_minor !== 0
    ? (delta / Math.abs(first.net_worth_minor)) * 100
    : null;

  const hasFd = visible.some(p => p.fd_minor > 0);

  // Allocation breakdown at the latest visible month (gross assets exclude liabilities).
  const gross = latest.liquid_minor + latest.fd_minor + Math.max(0, latest.investments_minor);
  const alloc: { name: string; value: number; color: string }[] = [
    { name: 'Liquid cash', value: latest.liquid_minor, color: COLORS.liquid },
    { name: 'Investments', value: latest.investments_minor, color: COLORS.investments },
  ];
  if (latest.fd_minor > 0) alloc.push({ name: 'FD / RD', value: latest.fd_minor, color: COLORS.fd });

  return (
    <section className="surface-panel p-5" aria-label="Wealth trajectory">
      {/* Header: title, current net worth + range-change badge, range switcher */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-gray-100 sm:text-lg">Wealth trajectory</h2>
          <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="tabular font-semibold text-white">{formatINR(latest.net_worth_minor)}</span>
            <span className={`tabular text-xs ${
              delta > 0 ? 'text-emerald-400' : delta < 0 ? 'text-red-400' : 'text-slate-400'}`}>
              {formatINRSigned(delta)}{pct !== null ? ` (${delta >= 0 ? '+' : ''}${pct.toFixed(1)}%)` : ''}{' '}
              over {range === 'All' ? 'all months' : `the last ${range}`}
            </span>
          </p>
        </div>
        <div className="flex gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1" role="group" aria-label="Range">
          {RANGES.map(r => (
            <button key={r.key} type="button" onClick={() => setRange(r.key)}
                    aria-pressed={range === r.key}
                    className={`min-h-10 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 ring-blue-400/60 ${
                      range === r.key ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'}`}>
              {r.key}
            </button>
          ))}
        </div>
      </div>

      {all.length < 3 ? (
        <p className="mb-2 text-[11px] text-slate-400">
          Based on {all.length} month{all.length === 1 ? '' : 's'} of data.
        </p>
      ) : null}

      {/* Stacked gross-asset bands + exact net worth line */}
      <div className="h-64 min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartData} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
            <XAxis dataKey="label" stroke="#94a3b8" fontSize={11} interval="preserveStartEnd" minTickGap={16} />
            <YAxis width={56} stroke="#94a3b8" fontSize={11}
                   tickFormatter={v => formatINRCompact(Number(v))} />
            <Tooltip content={<TrajTooltip />} cursor={{ stroke: '#475569' }} />
            <Area type="monotone" dataKey="liquid" name="Liquid cash" stackId="gross"
                  stroke={COLORS.liquid} strokeOpacity={0.7} fill={COLORS.liquid} fillOpacity={0.22} />
            {hasFd ? (
              <Area type="monotone" dataKey="fd" name="FD / RD" stackId="gross"
                    stroke={COLORS.fd} strokeOpacity={0.7} fill={COLORS.fd} fillOpacity={0.22} />
            ) : null}
            <Area type="monotone" dataKey="invStack" name="Investments" stackId="gross"
                  stroke={COLORS.investments} strokeOpacity={0.7} fill={COLORS.investments} fillOpacity={0.22} />
            <Line type="monotone" dataKey="net" name="Net worth" stroke={COLORS.netWorth}
                  strokeWidth={2} dot={false} activeDot={{ r: 3 }} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        <LegendItem color={COLORS.liquid} name="Liquid cash" />
        <LegendItem color={COLORS.investments} name="Investments" />
        {hasFd ? <LegendItem color={COLORS.fd} name="FD / RD" /> : null}
        <LegendItem color={COLORS.netWorth} name="Net worth" />
      </div>

      {/* Allocation breakdown at the latest visible month */}
      {gross > 0 ? (
        <div className="mt-4 border-t border-gray-800 pt-3">
          <div className="mb-2 flex items-center justify-between text-xs text-gray-400">
            <span>Asset allocation ({periodLabel(latest.period)})</span>
            <span className="tabular">{formatINR(gross)} gross assets</span>
          </div>
          <div className="flex h-2 overflow-hidden rounded-full bg-gray-800" aria-hidden="true">
            {alloc.map(a => (
              <span key={a.name} style={{
                width: `${(Math.max(0, a.value) / gross) * 100}%`, backgroundColor: a.color,
              }} />
            ))}
          </div>
          <ul className="mt-2 space-y-1">
            {alloc.map(a => (
              <li key={a.name} className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 text-gray-400">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: a.color }} />
                  {a.name}
                </span>
                <span className="tabular text-gray-200">
                  {formatINR(a.value)}
                  <span className="ml-2 text-slate-400">{(Math.max(0, a.value) / gross * 100).toFixed(1)}%</span>
                </span>
              </li>
            ))}
          </ul>
          {latest.liabilities_minor > 0 ? (
            <p className="mt-2 text-[11px] text-slate-400">
              Liabilities owed {formatINR(latest.liabilities_minor)} are excluded from gross assets
              (net worth = gross assets − liabilities).
            </p>
          ) : null}
        </div>
      ) : null}

      <p className="mt-3 text-[11px] text-slate-400">
        Month-end balances (cost basis = running sum of postings, not market value).
      </p>
    </section>
  );
}
