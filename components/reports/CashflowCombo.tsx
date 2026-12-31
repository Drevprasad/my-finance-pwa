'use client';

import { useMemo, useState } from 'react';
import {
  Bar, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { Card, CardTitle } from '@/components/ui';
import { formatINR, formatINRCompact, formatINRSigned } from '@/lib/money';
import { periodLabel, toISODate } from '@/lib/dates';
import type { DashboardSummary } from '@/lib/types';

type Gran = 'daily' | 'weekly' | 'monthly';
const MONTH_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

const NET_COLOR = '#3b82f6';

function parseISODate(p: string): Date {
  const [y, m, d] = p.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Monday on/before the given daily bucket, as YYYY-MM-DD (local, DST-safe). */
function weekStartISO(iso: string): string {
  const d = parseISODate(iso);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return toISODate(d);
}

/** "7–13 Dec", or "28 Dec – 3 Jan" when the week crosses a month boundary. */
function weekLabel(mondaysISO: string): string {
  const start = parseISODate(mondaysISO);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  if (start.getMonth() === end.getMonth()) {
    return `${start.getDate()}–${end.getDate()} ${MONTH_SHORT[start.getMonth()]}`;
  }
  return `${start.getDate()} ${MONTH_SHORT[start.getMonth()]} – ${end.getDate()} ${MONTH_SHORT[end.getMonth()]}`;
}

/** Inclusive day count of a span; ISO dates parse as UTC so this is exact. */
function spanDays(span: { from: string; to: string } | null): number | null {
  if (!span) return null;
  return Math.round((Date.parse(span.to) - Date.parse(span.from)) / 86400000) + 1;
}

/** Smart default: Monthly > 31 days (or All time), Weekly 15–31, Daily <= 14. */
function defaultGran(span: { from: string; to: string } | null): Gran {
  const days = spanDays(span);
  if (days === null || days > 31) return 'monthly';
  if (days >= 15) return 'weekly';
  return 'daily';
}

type PeriodRow = {
  label: string;
  Income: number;   // rupees, for the bars/line
  Expense: number;
  Net: number;
  incomeMinor: number;
  expenseMinor: number;
  netMinor: number;
};

/** Which side is non-zero-only: filters scoped to one category kind produce
 *  single-sided data, so the mirror series and Net line are dropped. */
type Side = 'income' | 'expense' | null;

function ComboTooltip({ active, payload, side = null }: {
  active?: boolean;
  payload?: Array<{ payload: PeriodRow }>;
  side?: Side;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const savings = row.incomeMinor > 0
    ? `${Math.round((row.netMinor / row.incomeMinor) * 100)}%`
    : '—';
  return (
    <div className="rounded-md border border-slate-600 bg-slate-800 px-3 py-2 text-xs text-white shadow-lg">
      <div className="mb-1 font-semibold">{row.label}</div>
      {side !== 'expense' && (
        <div className="flex items-center justify-between gap-4">
          <span className="text-gray-400">Income</span>
          <span className="tabular-nums">{formatINR(row.incomeMinor)}</span>
        </div>
      )}
      {side !== 'income' && (
        <div className="flex items-center justify-between gap-4">
          <span className="text-gray-400">Expense</span>
          <span className="tabular-nums">{formatINR(row.expenseMinor)}</span>
        </div>
      )}
      {side === null && (
        <>
          <div className="flex items-center justify-between gap-4">
            <span className="text-gray-400">Net</span>
            <span className="tabular-nums">{formatINRSigned(row.netMinor)}</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-gray-400">Savings rate</span>
            <span className="tabular-nums">{savings}</span>
          </div>
        </>
      )}
    </div>
  );
}

export default function CashflowCombo({ summary, filtered = false, span }: {
  summary: DashboardSummary | null;
  filtered?: boolean;
  span: { from: string; to: string } | null;
}) {
  // Manual picks are remembered per period; a new period re-derives the default.
  const [override, setOverride] = useState<{ spanKey: string; gran: Gran } | null>(null);

  const spanKey = span ? `${span.from}:${span.to}` : 'all';

  // by_period is daily for spans <= 62 days, else monthly (dashboard_summary decides).
  const raw = useMemo(() => summary?.by_period ?? [], [summary]);
  const isDaily = raw.length > 0 && raw.every(p => p.period.length === 10);
  const eff: Gran = isDaily
    ? (override?.spanKey === spanKey ? override.gran : defaultGran(span))
    : 'monthly';
  const periods = useMemo<PeriodRow[]>(() => {
    const out: PeriodRow[] = [];
    const index = new Map<string, number>();
    for (const p of raw) {
      let key: string;
      if (eff === 'daily') key = p.period;
      else if (eff === 'weekly') key = weekStartISO(p.period);
      else key = p.period.slice(0, 7);
      let i = index.get(key);
      if (i === undefined) {
        i = out.length;
        index.set(key, i);
        out.push({
          label: eff === 'daily' ? periodLabel(p.period) : eff === 'weekly' ? weekLabel(key) : periodLabel(key),
          Income: 0, Expense: 0, Net: 0,
          incomeMinor: 0, expenseMinor: 0, netMinor: 0,
        });
      }
      out[i].incomeMinor += p.income_minor;
      out[i].expenseMinor += p.expense_minor;
    }
    for (const row of out) {
      row.netMinor = row.incomeMinor - row.expenseMinor;
      row.Income = row.incomeMinor / 100;
      row.Expense = row.expenseMinor / 100;
      row.Net = row.netMinor / 100;
    }
    return out;
  }, [raw, eff]);

  const suffix = filtered ? 'match these filters in this period.' : 'in this period.';
  // Avg expense over data-present buckets only (by_period has no zero-filled rows).
  const avgExpense = periods.length
    ? periods.reduce((s, p) => s + p.Expense, 0) / periods.length
    : 0;
  const netNegative = periods.some(p => p.Net < 0);

  // Single-sided detection: one-sided category filters leave one series at 0
  // everywhere, so hide the redundant mirror bar, Net line and avg line.
  const hasIncome = periods.some(p => p.incomeMinor > 0);
  const hasExpense = periods.some(p => p.expenseMinor > 0);
  const expenseOnly = hasExpense && !hasIncome;
  const incomeOnly = hasIncome && !hasExpense;
  const side: Side = expenseOnly ? 'expense' : incomeOnly ? 'income' : null;
  // Sparse views (<= 6 buckets) get direct value labels above the bars.
  const sparse = periods.length > 0 && periods.length <= 6;
  const barLabel = (key: 'Income' | 'Expense') => {
    const barValueLabel = (p: { x?: string | number; y?: string | number; width?: string | number; payload?: PeriodRow }) => {
      const row = p.payload;
      const value = row?.[key === 'Income' ? 'incomeMinor' : 'expenseMinor'] ?? 0;
      if (!row || value <= 0) return <g />;
      return (
        <text x={Number(p.x ?? 0) + Number(p.width ?? 0) / 2} y={Number(p.y ?? 0) - 6}
              textAnchor="middle" fontSize={10} fill="#94a3b8" className="tabular">
          {formatINRCompact(value)}
        </text>
      );
    };
    return barValueLabel;
  };

  return (
    <Card className="surface-panel h-full flex flex-col">
      <CardTitle right={side ? (
        <span className="rounded-full border border-slate-700 px-2 py-0.5 text-[11px] text-slate-400">
          {expenseOnly ? 'Expense trend' : 'Income trend'}
        </span>
      ) : undefined}>Cash flow</CardTitle>
      {raw.length === 0 ? (
        <div className="flex h-40 items-center justify-center px-2 text-center text-sm text-slate-400">
          {`No transactions ${suffix}`}
        </div>
      ) : (
        <>
          {/* Empty periods get no controls at all — no dead disabled toggles,
              no legend for a chart that isn't drawn. */}
          {periods.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1 rounded-lg border border-gray-800 p-0.5" role="group" aria-label="Cash flow granularity">
                {(['daily','weekly','monthly'] as Gran[]).map(g => (
                  <button key={g} type="button" disabled={!isDaily && g !== 'monthly'}
                          onClick={() => setOverride({ spanKey, gran: g })}
                          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                            eff === g ? 'bg-gray-700 text-white'
                            : !isDaily && g !== 'monthly' ? 'text-gray-600'
                            : 'text-gray-400 hover:text-gray-200'}`}
                          title={!isDaily && g !== 'monthly' ? 'Daily/weekly unavailable for spans over 62 days' : undefined}>
                    {g === 'daily' ? 'Daily' : g === 'weekly' ? 'Weekly' : 'Monthly'}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-3 text-[11px] text-gray-400">
                {side !== 'expense' && (
                  <span className="flex items-center gap-1.5">
                    <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: '#10b981' }} /> Income
                  </span>
                )}
                {side !== 'income' && (
                  <span className="flex items-center gap-1.5">
                    <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: '#fb7185' }} /> Expense
                  </span>
                )}
                {side === null && (
                  <span className="flex items-center gap-1.5">
                    <span aria-hidden className="h-0.5 w-3 rounded-sm" style={{ backgroundColor: NET_COLOR }} /> Net
                  </span>
                )}
                {side !== 'income' && (
                  <span className="flex items-center gap-1.5">
                    <span aria-hidden className="h-0 w-3 border-t border-dashed border-gray-500" /> Avg expense
                  </span>
                )}
              </div>
            </div>
          )}
          <div className="min-h-[260px] min-w-0 flex-1">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={periods} margin={{ top: sparse ? 24 : 8, right: 4, left: 0, bottom: 0 }}>
                <XAxis dataKey="label" stroke="#9ca3af" fontSize={11} interval="preserveStartEnd" />
                {/* explicit width + compact ticks: ₹12,34,567 labels ate the chart */}
                <YAxis width={56} stroke="#9ca3af" fontSize={11}
                       domain={side !== null ? [0, 'auto'] : undefined}
                       tickFormatter={v => formatINRCompact(Number(v) * 100)} />
                <Tooltip content={<ComboTooltip side={side} />} cursor={{ fill: '#475569' }} />
                {side !== 'income' && (
                  <ReferenceLine y={avgExpense} stroke="#4b5563" strokeDasharray="4 4"
                    label={{ value: `Avg ${formatINRCompact(avgExpense * 100)}`, position: 'right',
                             fill: '#94a3b8', fontSize: 11, className: 'tabular' }} />
                )}
                {netNegative && side === null && <ReferenceLine y={0} stroke="#374151" />}
                {side !== 'expense' && (
                  <Bar dataKey="Income"  fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={44}
                       label={sparse ? barLabel('Income') : undefined} />
                )}
                {side !== 'income' && (
                  <Bar dataKey="Expense" fill="#fb7185" radius={[4, 4, 0, 0]} maxBarSize={44}
                       label={sparse ? barLabel('Expense') : undefined} />
                )}
                {side === null && (
                  <Line type="monotone" dataKey="Net" stroke={NET_COLOR} strokeWidth={2} dot={{ r: 2 }} />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Card>
  );
}