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

function ComboTooltip({ active, payload }: {
  active?: boolean;
  payload?: Array<{ payload: PeriodRow }>;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const savings = row.incomeMinor > 0
    ? `${Math.round((row.netMinor / row.incomeMinor) * 100)}%`
    : '—';
  return (
    <div className="rounded border border-gray-700 bg-gray-800 px-3 py-2 text-xs text-white shadow-lg">
      <div className="mb-1 font-semibold">{row.label}</div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-gray-400">Income</span>
        <span className="tabular-nums">{formatINR(row.incomeMinor)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-gray-400">Expense</span>
        <span className="tabular-nums">{formatINR(row.expenseMinor)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-gray-400">Net</span>
        <span className="tabular-nums">{formatINRSigned(row.netMinor)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-gray-400">Savings rate</span>
        <span className="tabular-nums">{savings}</span>
      </div>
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

  return (
    <Card className="surface-panel h-full flex flex-col">
      <CardTitle>Cash flow</CardTitle>
      {raw.length === 0 ? (
        <div className="flex h-40 items-center justify-center px-2 text-center text-sm text-gray-500">
          {`No transactions ${suffix}`}
        </div>
      ) : (
        <>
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
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: '#10b981' }} /> Income
              </span>
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: '#ef4444' }} /> Expense
              </span>
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="h-0.5 w-3 rounded-sm" style={{ backgroundColor: NET_COLOR }} /> Net
              </span>
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="h-0 w-3 border-t border-dashed border-gray-500" /> Avg expense
              </span>
            </div>
          </div>
          <div className="min-h-[260px] min-w-0 flex-1">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={periods} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
                <XAxis dataKey="label" stroke="#9ca3af" fontSize={11} interval="preserveStartEnd" />
                {/* explicit width + compact ticks: ₹12,34,567 labels ate the chart */}
                <YAxis width={56} stroke="#9ca3af" fontSize={11} tickFormatter={v => formatINRCompact(Number(v) * 100)} />
                <Tooltip content={<ComboTooltip />} cursor={{ fill: '#374151' }} />
                <ReferenceLine y={avgExpense} stroke="#4b5563" strokeDasharray="4 4" />
                {netNegative && <ReferenceLine y={0} stroke="#374151" />}
                <Bar dataKey="Income"  fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={44} />
                <Bar dataKey="Expense" fill="#ef4444" radius={[4, 4, 0, 0]} maxBarSize={44} />
                <Line type="monotone" dataKey="Net" stroke={NET_COLOR} strokeWidth={2} dot={{ r: 2 }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Card>
  );
}