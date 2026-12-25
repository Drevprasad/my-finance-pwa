'use client';

import type { ReactNode } from 'react';
import { formatINR, formatINRSigned } from '@/lib/money';
import type { RangePayload } from '@/lib/reportFilters';
import type { DashboardSummary } from '@/lib/types';

interface PeriodKpiRowProps {
  summary: DashboardSummary | null;
  prevSummary: DashboardSummary | null;
  prevLabel: string;
  span: RangePayload | null;
  today: string | null;
  firstTxnDate: string | null;
  /** Reports matching-transactions kind filter; used only to highlight Income/Expenses tiles. */
  kindFilter?: 'all' | 'income' | 'expense';
  /** Toggles the kind filter: same kind again clears it back to 'all'. */
  onToggleKind?: (kind: 'income' | 'expense') => void;
}

/** Day number of a fixed ISO date (deterministic UTC arithmetic, same as the Reports page). */
function isoDayNum(iso: string): number {
  return Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;
}

/**
 * The "Selected period" KPI row: Income, Expenses, Net Cash Flow and Savings Rate
 * (with Avg spend/day as secondary text). Purely props-driven — the page owns all
 * data loading; this component never fetches and never computes dates in render.
 */
export default function PeriodKpiRow({
  summary, prevSummary, prevLabel, span, today, firstTxnDate, kindFilter, onToggleKind,
}: PeriodKpiRowProps) {
  const incomeNow = summary?.income_minor ?? 0;
  const expenseNow = summary?.expense_minor ?? 0;
  const netNow = incomeNow - expenseNow;

  // Prior-period comparison lines only when the previous period actually had data;
  // per-card deltas are omitted when that card's prior value is 0 (never a "new" badge).
  const hasPrevData = Boolean(prevSummary && (prevSummary.income_minor !== 0 || prevSummary.expense_minor !== 0));
  const pctCmp = (cur: number, prev: number | null, upGood: boolean): ReactNode => {
    if (!hasPrevData || prev === null || prev === 0) return null;
    const diff = cur - prev;
    const good = upGood ? diff >= 0 : diff <= 0;
    return (
      <div title={formatINRSigned(diff)}
           className={`mt-0.5 break-words text-xs ${good ? 'text-emerald-400' : 'text-rose-400'}`}>
        {diff >= 0 ? '▲' : '▼'} {Math.round((Math.abs(diff) / prev) * 100)}% vs {prevLabel}
      </div>
    );
  };
  const prevNet = hasPrevData && prevSummary ? prevSummary.income_minor - prevSummary.expense_minor : null;
  const netDiff = prevNet === null ? null : netNow - prevNet;
  const netCmp = netDiff === null || (netNow === 0 && prevNet === 0) ? null : (
    <div title={formatINRSigned(netDiff)}
         className={`mt-0.5 break-words text-xs ${netDiff >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
      {netDiff >= 0 ? '▲' : '▼'} {formatINRSigned(netDiff)} vs {prevLabel}
    </div>
  );

  // Avg spend/day: days from the FIRST matching transaction in the period up to today
  // (or the selected period's end, whichever is earlier) — not the raw preset span,
  // so empty leading days are never counted.
  let spendBasis: string | null = null;
  if (today !== null && firstTxnDate !== null) {
    const effectiveEnd = span ? (span.to < today ? span.to : today) : today;
    const days = firstTxnDate <= effectiveEnd
      ? Math.max(1, isoDayNum(effectiveEnd) - isoDayNum(firstTxnDate) + 1)
      : 0;
    if (days > 0) {
      spendBasis = `Avg ${formatINR(Math.round(expenseNow / days))}/day · ${days} day${days === 1 ? '' : 's'}`;
    }
  }

  return (
    <div>
      <div className="mb-1 surface-label">
        Selected period
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 lg:gap-6">
        <Kpi label="Income" value={formatINR(incomeNow)} tone="text-emerald-400"
             accent="border-l-emerald-400"
             active={kindFilter === 'income'}
             onClick={onToggleKind ? () => onToggleKind('income') : undefined}
             sub={pctCmp(incomeNow, prevSummary?.income_minor ?? null, true)} />
        <Kpi label="Expenses" value={formatINR(expenseNow)} tone="text-rose-400"
             accent="border-l-rose-400"
             active={kindFilter === 'expense'}
             onClick={onToggleKind ? () => onToggleKind('expense') : undefined}
             sub={pctCmp(expenseNow, prevSummary?.expense_minor ?? null, false)} />
        <Kpi label="Net Cash Flow" value={formatINRSigned(netNow)}
             tone={netNow >= 0 ? 'text-blue-400' : 'text-amber-400'} accent="border-l-blue-400" sub={netCmp} />
        <Kpi label="Savings rate"
             value={incomeNow > 0 ? `${Math.round((netNow / incomeNow) * 100)}%` : '—'}
             tone={netNow < 0 ? 'text-rose-400' : 'text-gray-200'} accent="border-l-amber-400"
             sub={spendBasis
               ? <div className="mt-0.5 break-words text-xs text-gray-400">{spendBasis}</div>
               : null} />
      </div>
    </div>
  );
}

function Kpi({ label, value, tone, sub, accent, onClick, active }: {
  label: string; value: string; tone: string; sub?: ReactNode;
  accent: string; onClick?: () => void; active?: boolean;
}) {
  const cardCls = `min-w-0 rounded-xl border border-slate-700/80 border-l-2 ${accent} bg-slate-900/80 px-4 py-3 text-left`;
  const inner = (
    <>
      <div className="text-xs text-gray-400">{label}</div>
      <div className={`tabular mt-0.5 text-lg sm:text-xl font-bold ${tone}`}>{value}</div>
      {sub}
    </>
  );
  if (!onClick) {
    return <div className={cardCls}>{inner}</div>;
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={active ? 'Clear kind filter' : `Show matching ${label.toLowerCase()} transactions`}
      className={`${cardCls} cursor-pointer transition-colors hover:border-slate-500 hover:bg-slate-900${
        active ? ' ring-2 ring-blue-400/60' : ''
      }`}
    >
      {inner}
    </button>
  );
}
