'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { getSupabase } from '@/lib/supabase';
import { formatINR, formatINRCompact, formatINRSigned } from '@/lib/money';
import { periodLabel, todayISO } from '@/lib/dates';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';
import { hasMainLedger, ownerLabel, type ScopeOwner } from '@/lib/investments/owners';
import type { InvestmentTransactionRow } from '@/lib/investments/types';
import type { DashboardSummary } from '@/lib/types';

type RangeKey = '3M' | '6M' | '1Y' | 'All';
const RANGES: { key: RangeKey; months: number }[] = [
  { key: '3M', months: 3 },
  { key: '6M', months: 6 },
  { key: '1Y', months: 12 },
  { key: 'All', months: Number.POSITIVE_INFINITY },
];

/** House palette only — no new hex (docs/DESIGN_MASTER.md §1). */
const INCOME_COLOR = '#64748b';  // slate-500 — muted income bars
const INVEST_COLOR = '#34d399';  // emerald-400 — net invested (positive)
const NEG_COLOR = '#fb7185';     // rose-400 — net redemption months
const RATE_COLOR = '#60a5fa';    // blue-400 — investment-rate line
const AXIS_TICK = { fill: '#94a3b8', fontSize: 11 }; // slate-400

/** One calendar month of the discipline chart. `ratePct` is null when the
 *  month has no income — the rate is undefined then, never plotted as 0%. */
interface MonthRow {
  period: string;        // 'YYYY-MM'
  label: string;         // "Jan '25"
  incomeMinor: number;
  investedMinor: number; // buys − redemptions, signed paise
  ratePct: number | null;
}

/** Next calendar month of a 'YYYY-MM' string — pure, no Date/DST drift. */
function nextMonthISO(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

function RateTooltip({ active, payload }: {
  active?: boolean;
  payload?: { payload?: MonthRow }[];
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  if (!d) return null;
  return (
    <div className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs">
      <div className="mb-1 font-semibold text-gray-200">{d.label}</div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: INCOME_COLOR }} />
          Income
        </span>
        <span className="tabular font-medium text-gray-100">{formatINR(d.incomeMinor)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: d.investedMinor < 0 ? NEG_COLOR : INVEST_COLOR }}
          />
          Net invested
        </span>
        <span className={`tabular font-medium ${d.investedMinor < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
          {formatINRSigned(d.investedMinor)}
        </span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: RATE_COLOR }} />
          Investment rate
        </span>
        <span className="tabular font-medium text-gray-100">
          {d.ratePct === null ? '—' : `${d.ratePct.toFixed(1)}%`}
        </span>
      </div>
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
 * Monthly Investing Discipline & Investment Rate — a dual-axis combo chart:
 * muted income bars + emerald/rose net-invested bars on the ₹ axis, the
 * investment-rate % line (with a dashed period-average reference) on the
 * right axis. Live asset allocation is rendered by the Current Value card
 * on /investments, so this component no longer fetches holdings.
 *
 * Zero new SQL: income comes from the shared `dashboard_summary` RPC (the
 * same source /reports uses), invested from `investment_transactions`
 * (buys − redemptions, owner-filtered). Never shares filters with /reports.
 */
export default function WealthTrajectory({ owner = 'all' }: { owner?: ScopeOwner }) {
  const [range, setRange] = useState<RangeKey>('6M');
  const [months, setMonths] = useState<MonthRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Retry bumps this key so the effect re-runs without a page refresh; the
  // effect resets failed/months on entry, so the skeleton replaces the banner.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setFailed(false);
      setMonths(null);
      try {
        const db = getSupabase();
        const ledgerLinked = hasMainLedger(owner);
        const [summaryRes, txnRes] = await Promise.all([
          ledgerLinked
            ? db.rpc('dashboard_summary', { p_ranges: [], p_account_ids: null, p_category_ids: null })
            : Promise.resolve({ data: null, error: null }),
          fetchAllInvestmentRows<InvestmentTransactionRow>(
            'investment_transactions',
            'txn_date,amount_minor,txn_type,portfolio_owner',
            'txn_date',
          ),
        ]);
        if (cancelled) return;
        if (ledgerLinked && summaryRes.error) {
          setFailed(true);
          return;
        }

        // Monthly income ('YYYY-MM'); daily periods aggregate defensively.
        const incomeByMonth = new Map<string, number>();
        const summary = summaryRes.data as DashboardSummary | null;
        if (ledgerLinked && summary) {
          for (const p of summary.by_period) {
            const month = p.period.length === 7 ? p.period : p.period.slice(0, 7);
            incomeByMonth.set(month, (incomeByMonth.get(month) ?? 0) + p.income_minor);
          }
        }

        // Net invested per month: buys add (amount_minor is negative paise),
        // sells/redemptions subtract. Dividends/switches are not cash moved in.
        const investedByMonth = new Map<string, number>();
        for (const t of txnRes.rows) {
          if (owner !== 'all' && t.portfolio_owner !== owner) continue;
          if (t.txn_type !== 'buy' && t.txn_type !== 'sell') continue;
          const month = t.txn_date.slice(0, 7);
          investedByMonth.set(month, (investedByMonth.get(month) ?? 0) - t.amount_minor);
        }

        // Month axis: first month with any data through the current month, so
        // gaps read as honest zero months rather than being skipped.
        const dataMonths = [...new Set([...incomeByMonth.keys(), ...investedByMonth.keys()])].sort();
        const currentMonth = todayISO().slice(0, 7);
        const lastDataMonth = dataMonths.length > 0 ? dataMonths[dataMonths.length - 1] : currentMonth;
        const endMonth = currentMonth > lastDataMonth ? currentMonth : lastDataMonth;

        const rows: MonthRow[] = [];
        if (dataMonths.length > 0) {
          for (let m = dataMonths[0]; m <= endMonth && rows.length < 240; m = nextMonthISO(m)) {
            const incomeMinor = incomeByMonth.get(m) ?? 0;
            const investedMinor = investedByMonth.get(m) ?? 0;
            rows.push({
              period: m,
              label: periodLabel(m),
              incomeMinor,
              investedMinor,
              ratePct: incomeMinor > 0 ? (investedMinor / incomeMinor) * 100 : null,
            });
          }
        }
        setMonths(rows);
      } catch (err) {
        if (!cancelled) {
          console.error('[WealthTrajectory] load failed:', err);
          setFailed(true);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [owner, reloadKey]);

  const visible = useMemo(() => {
    const all = months ?? [];
    const cfg = RANGES.find((r) => r.key === range);
    if (!cfg || cfg.months === Number.POSITIVE_INFINITY) return all;
    return all.slice(Math.max(0, all.length - cfg.months));
  }, [months, range]);

  const totals = useMemo(() => {
    let incomeMinor = 0;
    let investedMinor = 0;
    // The period rate only uses months that HAVE income: dividing by a total
    // that also includes zero-income months understates the ratio, and the
    // plotted line already nulls those months — the hero must match the line.
    let matchedIncomeMinor = 0;
    let matchedInvestedMinor = 0;
    for (const m of visible) {
      incomeMinor += m.incomeMinor;
      investedMinor += m.investedMinor;
      if (m.incomeMinor > 0) {
        matchedIncomeMinor += m.incomeMinor;
        matchedInvestedMinor += m.investedMinor;
      }
    }
    return {
      incomeMinor,
      investedMinor,
      ratePct:
        matchedIncomeMinor > 0 ? (matchedInvestedMinor / matchedIncomeMinor) * 100 : null,
      avgInvestedMinor: visible.length > 0 ? investedMinor / visible.length : 0,
    };
  }, [visible]);

  return (
    <section
      aria-label="Monthly investing discipline and investment rate"
      className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            Monthly Investing Discipline &amp; Investment Rate
          </h3>
          <p className="mt-0.5 text-xs text-slate-400">
            {owner === 'all'
              ? 'Net invested (buys − redemptions) vs. ledger income, month by month.'
              : `Net invested is ${ownerLabel(owner)}-only; income and rate use the shared ledger.`}
          </p>
        </div>
        <div role="group" aria-label="Chart timeframe" className="flex flex-wrap gap-1.5">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              aria-pressed={range === r.key}
              onClick={() => setRange(r.key)}
              className={`min-h-10 cursor-pointer rounded-md border px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                range === r.key
                  ? 'border-blue-500 bg-blue-600 text-white'
                  : 'border-slate-700 bg-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              {r.key}
            </button>
          ))}
        </div>
      </div>

      {failed ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-900/60 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
          <p>Could not load investment history. Check your connection and retry.</p>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="min-h-10 cursor-pointer rounded-md border border-rose-700/60 bg-rose-900/40 px-3 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-800/50 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          {months === null ? (
            <div className="mt-4 h-[300px] animate-pulse rounded-lg bg-slate-800/60" aria-hidden />
          ) : months.length === 0 ? (
            <p className="mt-4 text-xs text-slate-400">
              No investment or ledger history yet — this chart appears once there are transactions.
            </p>
          ) : (
            <>
              {/* hero rate + period KPIs */}
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <p className="text-xs text-slate-400">Investment rate</p>
                  <p className="mt-0.5 text-2xl font-bold tabular text-slate-100 sm:text-3xl">
                    {totals.ratePct === null ? '—' : `${totals.ratePct.toFixed(1)}%`}
                  </p>
                  <p className="text-xs text-slate-400">net invested / income (matched months)</p>
                </div>
                <div>
                  <p className="text-xs text-slate-400">Total invested</p>
                  <p
                    className={`mt-0.5 text-lg font-bold tabular sm:text-xl ${
                      totals.investedMinor < 0
                        ? 'text-rose-400'
                        : totals.investedMinor > 0
                          ? 'text-emerald-400'
                          : 'text-slate-300'
                    }`}
                  >
                    {totals.investedMinor < 0
                      ? formatINRSigned(totals.investedMinor)
                      : formatINR(totals.investedMinor)}
                  </p>
                  <p className="text-xs text-slate-400">buys − redemptions</p>
                </div>
                <div>
                  <p className="text-xs text-slate-400">Total income</p>
                  <p className="mt-0.5 text-lg font-bold tabular text-slate-100 sm:text-xl">
                    {formatINR(totals.incomeMinor)}
                  </p>
                  <p className="text-xs text-slate-400">ledger income, this period</p>
                </div>
                <div>
                  <p className="text-xs text-slate-400">Avg / month invested</p>
                  <p className="mt-0.5 text-lg font-bold tabular text-slate-100 sm:text-xl">
                    {formatINR(totals.avgInvestedMinor)}
                  </p>
                  <p className="text-xs text-slate-400">
                    across {visible.length} month{visible.length === 1 ? '' : 's'}
                  </p>
                </div>
              </div>

              {/* legend — colour is always paired with a text label */}
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
                <LegendItem color={INCOME_COLOR} name="Income" />
                <LegendItem color={INVEST_COLOR} name="Net invested (rose = net redemptions)" />
                <LegendItem color={RATE_COLOR} name="Investment rate %" />
              </div>

              {/* dual-axis combo: ₹ bars (left) + rate % line (right) */}
              <div className="mt-2 h-[300px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={visible} margin={{ top: 8, right: 0, bottom: 0, left: 0 }}>
                    <CartesianGrid vertical={false} stroke="#1e293b" />
                    <XAxis
                      dataKey="label" tick={AXIS_TICK} tickLine={false}
                      axisLine={{ stroke: '#334155' }} minTickGap={12}
                    />
                    <YAxis
                      yAxisId="inr" width={54} tickFormatter={formatINRCompact}
                      tick={AXIS_TICK} tickLine={false} axisLine={false}
                    />
                    <YAxis
                      yAxisId="pct" orientation="right" width={44}
                      tickFormatter={(v: number) => `${Math.round(v)}%`}
                      tick={AXIS_TICK} tickLine={false} axisLine={false}
                    />
                    <Tooltip
                      content={<RateTooltip />}
                      cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                    />
                    {totals.ratePct !== null && (
                      <ReferenceLine
                        yAxisId="pct" y={totals.ratePct}
                        stroke="#94a3b8" strokeDasharray="4 4"
                        label={{
                          value: `avg ${totals.ratePct.toFixed(1)}%`,
                          position: 'insideTopRight', fill: '#94a3b8', fontSize: 10,
                        }}
                      />
                    )}
                    <Bar
                      yAxisId="inr" dataKey="incomeMinor" name="Income"
                      fill={INCOME_COLOR} fillOpacity={0.55}
                      radius={[3, 3, 0, 0]} maxBarSize={20}
                    />
                    <Bar
                      yAxisId="inr" dataKey="investedMinor" name="Net invested"
                      radius={[3, 3, 0, 0]} maxBarSize={20}
                    >
                      {visible.map((m) => (
                        <Cell key={m.period} fill={m.investedMinor < 0 ? NEG_COLOR : INVEST_COLOR} />
                      ))}
                    </Bar>
                    <Line
                      yAxisId="pct" dataKey="ratePct" name="Investment rate"
                      stroke={RATE_COLOR} strokeWidth={2}
                      dot={{ r: 2.5, fill: RATE_COLOR, strokeWidth: 0 }}
                      activeDot={{ r: 4 }} isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
