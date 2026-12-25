'use client';

/**
 * Ledger calendar view — month grid of daily income/expense subtotals.
 *
 * Pure presentation: all grouping/aggregation comes from lib/ledgerCalendar
 * (pure TS engine). Hydration-safe: never calls `new Date()` during render —
 * `today` is passed in from useToday() (`string | null`).
 */
import { useMemo, useState } from 'react';
import {
  buildMonthGrid,
  groupTxnsByDay,
  summarizeMonthBuckets,
} from '@/lib/ledgerCalendar';
import type { TxnRow } from '@/lib/types';
import { longDateLabel, monthYearLabel } from '@/lib/dates';
import { formatINR, formatINRCompact, formatINRSigned } from '@/lib/money';

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const pad2 = (n: number) => String(n).padStart(2, '0');

const navBtnCls =
  'min-h-10 min-w-10 cursor-pointer rounded-lg border border-gray-700 bg-gray-900 px-2 text-base font-bold text-gray-400 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60';

const KIND_BADGE_CLS: Record<TxnRow['kind'], string> = {
  income: 'bg-emerald-950/60 text-emerald-300',
  expense: 'bg-rose-950/60 text-rose-300',
  transfer: 'bg-blue-950/60 text-blue-300',
  reversal: 'bg-slate-800 text-slate-300',
  opening: 'bg-slate-800 text-slate-300',
  trade: 'bg-blue-950/60 text-blue-300',
  dividend: 'bg-emerald-950/60 text-emerald-300',
  fee: 'bg-amber-950/60 text-amber-300',
  refund: 'bg-emerald-950/60 text-emerald-300',
};

/** Mirrors the PostingAmounts convention in app/page.tsx: system legs muted,
    negative rose, positive emerald, all amounts formatINRSigned (paise). */
function PostingLines({ postings }: { postings: TxnRow['postings'] }) {
  // Hide the balancing system leg ("Expense"/"Income" type accounts) so each row
  // shows only real bank/card accounts; if nothing matches, fall back to all
  // postings (keeps both transfer legs visible).
  const real = postings.filter(
    p => p.accounts?.type !== 'income' && p.accounts?.type !== 'expense',
  );
  const lines = real.length > 0 ? real : postings;
  return (
    <div className="space-y-0.5">
      {lines.map(p => {
        const isSystem = p.accounts?.type === 'expense' || p.accounts?.type === 'income';
        const cls = isSystem
          ? 'text-slate-400'
          : p.amount_minor < 0
            ? 'text-rose-400'
            : 'text-emerald-400';
        return (
          <div key={p.id} className="flex items-baseline justify-between gap-3">
            <span
              className="min-w-0 truncate text-xs text-gray-400"
              title={p.accounts?.name ?? undefined}
            >
              {p.accounts?.name ?? '—'}
            </span>
            <span className={`tabular shrink-0 text-xs font-medium ${cls}`}>
              {formatINRSigned(p.amount_minor)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export interface LedgerCalendarProps {
  year: number;
  /** 1–12 */
  month: number;
  txns: TxnRow[];
  today: string | null;
  loading?: boolean;
  /** True when the month hit the 1,000-row safety cap — subtotals are partial. */
  truncated?: boolean;
  onPrevMonth: () => void;
  onNextMonth: () => void;
  onToday?: () => void;
  onEditTxn: (txn: TxnRow) => void;
}

export default function LedgerCalendar({
  year,
  month,
  txns,
  today,
  loading = false,
  truncated = false,
  onPrevMonth,
  onNextMonth,
  onToday,
  onEditTxn,
}: LedgerCalendarProps) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const buckets = useMemo(() => groupTxnsByDay(txns), [txns]);
  const summary = useMemo(
    () => summarizeMonthBuckets(buckets, year, month),
    [buckets, year, month],
  );
  const cells = useMemo(
    () => buildMonthGrid(year, month, buckets, 1),
    [year, month, buckets],
  );

  const monthPrefix = `${year}-${pad2(month)}`;
  const label = monthYearLabel(`${monthPrefix}-01`);
  // Only show the day panel while the selection belongs to the visible month —
  // navigating away simply hides it (no effect needed).
  const selectedBucket =
    selectedDate && selectedDate.startsWith(monthPrefix)
      ? buckets.get(selectedDate) ?? null
      : null;
  const emptySelectedDate =
    selectedDate && selectedDate.startsWith(monthPrefix) && !selectedBucket
      ? selectedDate
      : null;

  return (
    <div>
      {/* Header: month navigation + Today */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-4">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onPrevMonth}
            aria-label={`Previous month (${label})`}
            className={navBtnCls}
          >
            ‹
          </button>
          <span className="min-w-0 truncate px-1 text-sm font-semibold text-gray-200">
            {label}
          </span>
          <button
            type="button"
            onClick={onNextMonth}
            aria-label={`Next month (after ${label})`}
            className={navBtnCls}
          >
            ›
          </button>
          {onToday ? (
            <button
              type="button"
              onClick={onToday}
              className="min-h-10 shrink-0 cursor-pointer rounded-lg px-2 text-xs font-semibold text-blue-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
            >
              Today
            </button>
          ) : null}
        </div>
        {loading ? (
          <span className="text-xs text-slate-400">Loading…</span>
        ) : null}
      </div>

      {/* Month summary strip */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-gray-800 px-4 py-2 text-xs text-gray-400">
        <span>
          Income:{' '}
          <span className="tabular font-semibold text-emerald-400">
            {formatINR(summary.incomeMinor)}
          </span>
        </span>
        <span>
          Expenses:{' '}
          <span className="tabular font-semibold text-rose-400">
            {formatINR(summary.expenseMinor)}
          </span>
        </span>
        <span>
          Net:{' '}
          <span
            className={`tabular font-semibold ${summary.netMinor >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}
          >
            {formatINRSigned(summary.netMinor)}
          </span>
        </span>
        <span className="text-slate-400">
          {summary.activeDays} active day{summary.activeDays === 1 ? '' : 's'}
          {summary.transferCount > 0 ? ` · ${summary.transferCount} transfer${summary.transferCount === 1 ? '' : 's'}` : ''}
        </span>
        {truncated ? (
          <span className="inline-flex items-center rounded-full border border-amber-700/60 bg-amber-950/40 px-2 py-0.5 font-semibold text-amber-300">
            First 1,000 shown — subtotals partial
          </span>
        ) : null}
      </div>

      {/* Mon–Sun grid */}
      <div className="grid grid-cols-7 gap-1 border-t border-gray-800 p-2 sm:gap-1.5 sm:p-3">
        {WEEKDAY_LABELS.map(w => (
          <div key={w} className="pb-1 text-center text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            {w}
          </div>
        ))}
        {cells.map(cell => {
          const isToday = today != null && cell.date === today;
          const bucket = cell.bucket;
          const isSelected = selectedDate === cell.date;
          const cls = !cell.inMonth
            ? 'border-transparent opacity-40'
            : isSelected
              ? 'border-blue-500/60 bg-blue-950/40'
              : bucket
                ? 'border-gray-800 bg-slate-900/60 hover:border-slate-600'
                : 'border-gray-800/60 bg-slate-950/30 hover:border-slate-700';
          return (
            <button
              key={cell.date}
              type="button"
              disabled={!cell.inMonth}
              onClick={() => setSelectedDate(cell.date)}
              aria-label={`${longDateLabel(cell.date)}${bucket ? `, ${bucket.txns.length} transactions` : ', no transactions'}`}
              aria-pressed={isSelected}
              className={`flex min-h-[84px] cursor-pointer flex-col rounded-lg border p-1.5 text-left transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${cls}`}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className={`text-xs font-semibold ${
                    isToday
                      ? 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500 text-white'
                      : cell.inMonth
                        ? 'text-gray-300'
                        : 'text-slate-300'
                  }`}
                >
                  {cell.dayOfMonth}
                </span>
                {bucket && bucket.transferCount > 0 ? (
                  <span className="tabular text-[11px] leading-tight text-slate-400">
                    ⇄ {bucket.transferCount}
                  </span>
                ) : null}
              </div>
              {bucket && (bucket.incomeMinor > 0 || bucket.expenseMinor > 0) ? (
                <div className="mt-auto flex flex-col items-end gap-0.5">
                  {bucket.incomeMinor > 0 ? (
                    <span className="tabular text-xs font-semibold leading-tight text-emerald-400">
                      +{formatINRCompact(bucket.incomeMinor)}
                    </span>
                  ) : null}
                  {bucket.expenseMinor > 0 ? (
                    <span className="tabular text-xs font-semibold leading-tight text-rose-400">
                      -{formatINRCompact(bucket.expenseMinor)}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </button>
          );
        })}
      </div>

      {!loading && summary.txnCount === 0 ? (
        <p className="border-t border-gray-800 p-4 text-center text-sm text-slate-400">
          No transactions in {label}.
        </p>
      ) : null}

      {/* Day detail panel */}
      {selectedBucket ? (
        <div className="border-t border-gray-800 p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-gray-100">
                {longDateLabel(selectedBucket.date)}
              </h3>
              <p className="tabular text-xs text-gray-400">
                {selectedBucket.txns.length} transaction
                {selectedBucket.txns.length === 1 ? '' : 's'}
                {selectedBucket.incomeMinor > 0
                  ? ` · +${formatINR(selectedBucket.incomeMinor)} in`
                  : ''}
                {selectedBucket.expenseMinor > 0
                  ? ` · -${formatINR(selectedBucket.expenseMinor)} out`
                  : ''}
                {selectedBucket.transferCount > 0
                  ? ` · ${selectedBucket.transferCount} transfer${selectedBucket.transferCount === 1 ? '' : 's'}`
                  : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedDate(null)}
              aria-label="Close day detail"
              className="min-h-10 min-w-10 cursor-pointer rounded-lg text-gray-400 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
            >
              ×
            </button>
          </div>
          <ul className="divide-y divide-gray-800">
            {[...selectedBucket.txns]
              .sort((a, b) => (a.id < b.id ? 1 : -1))
              .map(t => (
                <li key={t.id} className="flex items-start justify-between gap-2 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate text-sm font-medium text-gray-100">
                        {t.payee || '—'}
                      </span>
                      <span
                        className={`shrink-0 rounded-full bg-gray-900 px-1.5 py-0.5 text-xs font-semibold capitalize ${KIND_BADGE_CLS[t.kind]}`}
                      >
                        {t.kind}
                      </span>
                    </div>
                    {t.notes || t.narration ? (
                      <div className="mt-0.5 truncate font-mono text-[11px] text-gray-400">
                        {t.notes || t.narration}
                      </div>
                    ) : null}
                    <div className="mt-1">
                      <PostingLines postings={t.postings} />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onEditTxn(t)}
                    aria-label="Edit transaction"
                    title="Edit transaction"
                    className="min-h-10 min-w-10 shrink-0 cursor-pointer rounded text-gray-400 hover:text-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                  >
                    ✎
                  </button>
                </li>
              ))}
          </ul>
        </div>
      ) : emptySelectedDate ? (
        <p className="border-t border-gray-800 p-4 text-center text-sm text-slate-400">
          No transactions on {longDateLabel(emptySelectedDate)}.
        </p>
      ) : null}
    </div>
  );
}