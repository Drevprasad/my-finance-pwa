'use client';

import { useMemo, useState } from 'react';
import {
  Bar, BarChart, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { Card, CardTitle } from '@/components/ui';
import { formatINR, formatINRCompact } from '@/lib/money';
import { periodLabel, toISODate } from '@/lib/dates';
import type { DashboardSummary } from '@/lib/types';

const COLORS = ['#3b82f6','#10b981','#8b5cf6','#f59e0b','#ef4444','#06b6d4','#f43f5e','#ec4899'];
const OTHER_COLOR = '#6b7280';
const TOP_N = 8;

const tooltipStyle = { backgroundColor: '#1f2937', borderColor: '#374151', color: '#fff' };

type Gran = 'daily' | 'weekly' | 'monthly';
const MONTH_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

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

export default function CashflowCharts({
  summary, filtered = false,
}: { summary: DashboardSummary | null; filtered?: boolean }) {
  const [gran, setGran] = useState<Gran>('daily');

  const catsAll = useMemo(() => summary?.by_category ?? [], [summary]);
  // Top N categories + an "Other" slice; by_category arrives amount-desc from the RPC.
  const cats = useMemo(() => {
    if (catsAll.length <= TOP_N) {
      return catsAll.map((c, i) => ({ ...c, key: `${c.category_id ?? 'none'}-${c.name}`, color: COLORS[i % COLORS.length] }));
    }
    const rest = catsAll.slice(TOP_N);
    return [
      ...catsAll.slice(0, TOP_N).map((c, i) => ({ ...c, key: `${c.category_id ?? 'none'}-${c.name}`, color: COLORS[i] })),
      { category_id: null, name: `Other (${rest.length})`, amount_minor: rest.reduce((s, c) => s + c.amount_minor, 0), key: 'other', color: OTHER_COLOR },
    ];
  }, [catsAll]);
  const uncategorised = catsAll.find(c => c.category_id === null);
  const totalExpense = catsAll.reduce((s, c) => s + c.amount_minor, 0);

  // by_period is daily for spans <= 62 days, else monthly (dashboard_summary decides).
  const raw = useMemo(() => summary?.by_period ?? [], [summary]);
  const isDaily = raw.length > 0 && raw.every(p => p.period.length === 10);
  const eff: Gran = isDaily ? gran : 'monthly';
  const periods = useMemo(() => {
    const out: { label: string; Income: number; Expense: number }[] = [];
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
          Income: 0, Expense: 0,
        });
      }
      out[i].Income += p.income_minor / 100;
      out[i].Expense += p.expense_minor / 100;
    }
    return out;
  }, [raw, eff]);
  const suffix = filtered ? 'match these filters in this period.' : 'in this period.';

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6">
      <Card>
        <CardTitle>Expenses by category</CardTitle>
        {catsAll.length === 0 ? (
          <Empty text={`No expenses ${suffix}`} />
        ) : (
          <div className="flex flex-col gap-4 sm:flex-row">
            <div className="h-52 min-w-0 flex-1">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={cats} dataKey="amount_minor" nameKey="name"
                       cx="50%" cy="50%" innerRadius={48} outerRadius={80} paddingAngle={3}>
                    {cats.map((c, i) => <Cell key={i} fill={c.color} />)}
                  </Pie>
                  <Tooltip contentStyle={tooltipStyle}
                           formatter={(v) => formatINR(Number(v ?? 0))} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            {/* Own legend list instead of <Legend>: never clips, always readable */}
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              {uncategorised && (
                <div className="rounded border border-amber-700/50 bg-amber-950/40 px-2.5 py-2 text-xs text-amber-300">
                  {formatINR(uncategorised.amount_minor)} is uncategorised — add categories for a clearer breakdown.
                </div>
              )}
              <ul className="max-h-52 min-w-0 space-y-1.5 overflow-y-auto pr-1">
                {cats.map(c => (
                  <li key={c.key}
                      className="flex items-center justify-between gap-2 rounded border border-gray-800 bg-gray-900 px-2 py-1.5 text-xs">
                    <span className="flex min-w-0 items-center gap-2">
                      <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: c.color }} />
                      <span className="truncate text-gray-200">{c.name}</span>
                    </span>
                    <span className="tabular shrink-0 text-right">
                      <span className="block font-semibold text-white">{formatINR(c.amount_minor)}</span>
                      <span className="block text-[11px] text-gray-500">
                        {totalExpense ? ((c.amount_minor / totalExpense) * 100).toFixed(1) : '0'}%
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </Card>

      <Card>
        <CardTitle>Cash flow</CardTitle>
        {raw.length === 0 ? (
          <Empty text={`No transactions ${suffix}`} />
        ) : (
          <>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1 rounded-lg border border-gray-800 p-0.5" role="group" aria-label="Cash flow granularity">
                {(['daily','weekly','monthly'] as Gran[]).map(g => (
                  <button key={g} type="button" disabled={!isDaily && g !== 'monthly'}
                          onClick={() => setGran(g)}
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
              </div>
            </div>
            <div className="h-56 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={periods} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
                  <XAxis dataKey="label" stroke="#9ca3af" fontSize={11} interval="preserveStartEnd" />
                  {/* explicit width + compact ticks: ₹12,34,567 labels ate the chart */}
                  <YAxis width={56} stroke="#9ca3af" fontSize={11} tickFormatter={v => formatINRCompact(Number(v) * 100)} />
                  <Tooltip cursor={{ fill: '#374151' }} contentStyle={tooltipStyle}
                           formatter={(v) => formatINR(Number(v ?? 0) * 100)} />
                  <Bar dataKey="Income"  fill="#10b981" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Expense" fill="#ef4444" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="flex h-40 items-center justify-center px-2 text-center text-sm text-gray-500">{text}</div>;
}