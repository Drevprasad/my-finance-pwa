'use client';

import { useMemo } from 'react';
import {
  Cell, Pie, PieChart, ResponsiveContainer, Tooltip,
} from 'recharts';
import { Card, CardTitle } from '@/components/ui';
import { formatINR } from '@/lib/money';
import type { DashboardSummary } from '@/lib/types';
import CashflowCombo from '@/components/reports/CashflowCombo';

const COLORS = ['#3b82f6','#10b981','#8b5cf6','#f59e0b','#ef4444','#06b6d4','#f43f5e','#ec4899'];
const OTHER_COLOR = '#6b7280';
const TOP_N = 8;

const tooltipStyle = { backgroundColor: '#1f2937', borderColor: '#374151', color: '#fff' };

export default function CashflowCharts({
  summary, filtered = false, span,
}: { summary: DashboardSummary | null; filtered?: boolean; span: { from: string; to: string } | null }) {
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

      <CashflowCombo summary={summary} filtered={filtered} span={span} />
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="flex h-40 items-center justify-center px-2 text-center text-sm text-gray-500">{text}</div>;
}