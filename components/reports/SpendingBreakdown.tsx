'use client';

import { useMemo, useState } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { Card, CardTitle } from '@/components/ui';
import { formatINR } from '@/lib/money';
import type { AnalyticsCategory, ReportsAnalytics } from '@/lib/types';

const COLORS = ['#3b82f6','#10b981','#8b5cf6','#f59e0b','#ef4444','#06b6d4','#f43f5e','#ec4899'];
const OTHER_COLOR = '#6b7280';
const TOP_N = 6;
// The real 'Uncategorised' category (id 13). reports_analytics also uses -1 as the
// NULL-leg sentinel, which can never be clicked (it has no FK match in the txn list).
const UNCAT_CATEGORY_ID = 13;

const tooltipStyle = { backgroundColor: '#1f2937', borderColor: '#374151', color: '#fff' };

type Mode = 'expense' | 'income';

interface Slice extends AnalyticsCategory {
  key: string;
  color: string;
  clickable: boolean;
}

export default function SpendingBreakdown({
  analytics, breakdown = null, filtered = false, categoryFilterIds, onCategoryClick,
}: {
  analytics: ReportsAnalytics | null;
  /** Unfiltered-by-category copy (donut + category rows) used while categories are
   *  selected, so the panel stays stable; Top payees always come from `analytics`. */
  breakdown?: ReportsAnalytics | null;
  filtered?: boolean;
  categoryFilterIds: number[];
  onCategoryClick: (id: number) => void;
}) {
  const [mode, setMode] = useState<Mode>('expense');
  const [hover, setHover] = useState<number | null>(null);

  // While a category filter is active, keep every category visible (from `breakdown`)
  // and highlight the selected ones instead of collapsing to a single row.
  const source = categoryFilterIds.length > 0 && breakdown ? breakdown : analytics;

  // The RPC filters `having sum <> 0`; sort defensively amount-desc like by_category.
  const catsAll = useMemo<AnalyticsCategory[]>(() => {
    const rows = mode === 'expense'
      ? source?.expenses_by_category ?? []
      : source?.income_by_category ?? [];
    return [...rows].sort((a, b) => b.amount_minor - a.amount_minor);
  }, [source, mode]);

  // Top 6 + a non-clickable "Other" slice; only real categories (id > 0) are clickable.
  const slices = useMemo<Slice[]>(() => {
    if (catsAll.length <= TOP_N) {
      return catsAll.map((c, i) => ({
        ...c, key: `${c.category_id}-${c.name}`, color: COLORS[i % COLORS.length],
        clickable: c.category_id > 0,
      }));
    }
    const rest = catsAll.slice(TOP_N);
    return [
      ...catsAll.slice(0, TOP_N).map((c, i) => ({
        ...c, key: `${c.category_id}-${c.name}`, color: COLORS[i], clickable: c.category_id > 0,
      })),
      {
        category_id: -1, name: `Other (${rest.length})`,
        amount_minor: rest.reduce((s, c) => s + c.amount_minor, 0),
        key: 'other', color: OTHER_COLOR, clickable: false,
      },
    ];
  }, [catsAll]);

  const total = mode === 'expense' ? source?.expense_minor ?? 0 : source?.income_minor ?? 0;
  const center = hover !== null && slices[hover] ? slices[hover] : null;
  const uncategorised = mode === 'expense'
    ? catsAll.find(c => c.category_id === UNCAT_CATEGORY_ID && c.amount_minor > 0)
    : undefined;
  const topPayees = mode === 'expense' ? analytics?.top_payees ?? [] : [];
  const suffix = filtered ? 'match these filters in this period.' : 'in this period.';

  const pct = (amount: number) => (total ? (amount / total) * 100 : 0);
  const pctText = (amount: number) => `${pct(amount).toFixed(1)}%`;
  // Payee shares stay relative to the filtered expense total (they come from `analytics`).
  const payeeTotal = analytics?.expense_minor ?? 0;
  const pctPayee = (amount: number) => (payeeTotal ? (amount / payeeTotal) * 100 : 0);

  return (
    <Card className="surface-panel">
      <CardTitle right={
        <div className="flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-900 p-1">
          {(['expense', 'income'] as const).map(m => (
            <button key={m} type="button" onClick={() => { setMode(m); setHover(null); }}
                    aria-pressed={mode === m}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                      mode === m ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
                    }`}>
              {m === 'expense' ? 'Expenses' : 'Income'}
            </button>
          ))}
        </div>
      }>
        Spending breakdown
      </CardTitle>

      {catsAll.length === 0 ? (
        <Empty text={mode === 'expense'
          ? `No expenses ${suffix}`
          : `No income ${suffix}`} />
      ) : (
        <div className="flex flex-col gap-4 xl:flex-row">
          {/* Donut with active center readout: Total by default, hovered slice on hover. */}
          <div className="relative h-56 min-w-0 flex-1">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={slices} dataKey="amount_minor" nameKey="name"
                     cx="50%" cy="50%" innerRadius="58%" outerRadius="85%" paddingAngle={3}
                     onMouseEnter={(_d, i) => setHover(i)} onMouseLeave={() => setHover(null)}>
                  {slices.map((s, i) => (
                    <Cell key={i} fill={s.color}
                          fillOpacity={categoryFilterIds.length > 0 && !categoryFilterIds.includes(s.category_id)
                            ? 0.55 : 1} />
                  ))}
                </Pie>
                <Tooltip contentStyle={tooltipStyle}
                         formatter={(v) => formatINR(Number(v ?? 0))} />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-10 text-center">
              <span className="w-full truncate text-[11px] text-gray-400">
                {center ? center.name : 'Total'}
              </span>
              <span className="w-full truncate text-sm font-semibold tabular-nums text-white">
                {formatINR(center ? center.amount_minor : total)}
              </span>
            </div>
          </div>

          {/* Non-scrolling Top 6 + Other list with inline share bars; click a row to filter. */}
          <div className="flex min-w-0 flex-col gap-1.5 xl:w-[26rem]">
            {uncategorised && (
              <button type="button" onClick={() => onCategoryClick(UNCAT_CATEGORY_ID)}
                      title="Filter transactions to this category"
                      className="rounded border border-amber-700/50 bg-amber-950/40 px-2.5 py-2 text-left text-xs text-amber-300 transition hover:border-amber-500">
                <span className="font-semibold tabular-nums">{formatINR(uncategorised.amount_minor)}</span> is
                uncategorised — click to filter just this.
              </button>
            )}
            <ul className="min-w-0 space-y-1.5">
              {slices.map(s => {
                const active = s.clickable && categoryFilterIds.includes(s.category_id);
                const dimmed = categoryFilterIds.length > 0 && !active;
                return (
                  <li key={s.key}>
                    <button type="button" disabled={!s.clickable}
                            onClick={() => onCategoryClick(s.category_id)}
                            title={s.clickable ? 'Click to filter this category' : undefined}
                            className={`w-full rounded border px-2.5 py-2 text-left text-xs transition ${
                              active
                                ? 'border-blue-500 bg-blue-950/30'
                                : 'border-gray-800 bg-gray-900'
                            } ${s.clickable ? 'cursor-pointer hover:border-gray-600' : 'cursor-default'} ${
                              dimmed ? 'opacity-55 hover:opacity-100' : ''
                            }`}>
                      <span className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-2">
                          <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: s.color }} />
                          <span className="truncate text-gray-200">{s.name}</span>
                          {active ? (
                            <span className="shrink-0 rounded bg-blue-600/30 px-1.5 py-0.5 text-[10px] font-semibold text-blue-300">
                              filtered
                            </span>
                          ) : null}
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block font-semibold tabular-nums text-white">
                            {formatINR(s.amount_minor)}
                          </span>
                          <span className="block text-[11px] tabular-nums text-gray-500">
                            {pctText(s.amount_minor)}
                          </span>
                        </span>
                      </span>
                      <span aria-hidden className="mt-1.5 block h-1.5 w-full overflow-hidden rounded bg-gray-800">
                        <span className="block h-full rounded"
                              style={{ width: `${Math.min(100, pct(s.amount_minor))}%`, backgroundColor: s.color }} />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}

      {/* Top payees (expenses only — reports_analytics aggregates expense postings). */}
      {topPayees.length > 0 && (
        <div className="mt-4 border-t border-gray-800 pt-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-400">
            Top payees
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {topPayees.map(p => (
              <div key={p.payee}
                   className="rounded border border-gray-800 bg-gray-900 px-2.5 py-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-gray-200" title={p.payee}>{p.payee}</span>
                  <span className="shrink-0 font-semibold tabular-nums text-white">
                    {formatINR(p.amount_minor)}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] tabular-nums text-gray-500">
                  <span>{p.txn_count} {p.txn_count === 1 ? 'txn' : 'txns'}</span>
                  <span>{pctPayee(p.amount_minor).toFixed(1)}%</span>
                </div>
                <span aria-hidden className="mt-1.5 block h-1.5 w-full overflow-hidden rounded bg-gray-800">
                  <span className="block h-full rounded bg-blue-500"
                        style={{ width: `${Math.min(100, pctPayee(p.amount_minor))}%` }} />
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="flex h-40 items-center justify-center px-2 text-center text-sm text-gray-500">{text}</div>;
}