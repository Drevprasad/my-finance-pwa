'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { getSupabase } from '@/lib/supabase';
import { formatINR } from '@/lib/money';
import { addDaysISO, startOfMonthISO } from '@/lib/dates';
import { useToday } from '@/lib/use-today';
import type { BalanceRow, DashboardSummary, SummaryPeriod } from '@/lib/types';

const LIQUID_SUBTYPES = new Set(['bank', 'cash', 'wallet']);

/** Last up to 3 COMPLETE calendar months (never the current one), as one range. */
function runwayRange(today: string): { from: string; to: string } | null {
  const curStart = startOfMonthISO(today); // first of this month
  const to = addDaysISO(curStart, -1); // last day of previous month
  const lastFullStart = startOfMonthISO(to); // first of previous month
  const twoBack = startOfMonthISO(addDaysISO(lastFullStart, -1)); // first of month -2
  const from = startOfMonthISO(addDaysISO(twoBack, -1)); // first of month -3
  return { from, to };
}

/**
 * As-of-today snapshot tiles. `compact` renders only the Net worth figure inline
 * (the Reports page passes the period KPIs as `children` for its compact band);
 * all balance/runway calculations stay here — never duplicated by the caller.
 */
export default function SnapshotStrip({ compact = false, children }: { compact?: boolean; children?: ReactNode }) {
  const today = useToday();
  const [balances, setBalances] = useState<BalanceRow[] | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [failed, setFailed] = useState(false);

  // Independent of period and filters: own query, no account/category filters.
  useEffect(() => {
    if (!today) return; // useToday() is null until mounted; never compute dates in render
    const db = getSupabase();
    const range = runwayRange(today);
    let cancelled = false;
    void (async () => {
      const [balRes, sumRes] = await Promise.all([
        db.from('account_balances').select('id,name,type,subtype,balance_minor,is_active'),
        range
          ? db.rpc('dashboard_summary', {
              p_ranges: [range],
              p_account_ids: null,
              p_category_ids: null,
            })
          : Promise.resolve({ data: null, error: null }),
      ]);
      if (cancelled) return;
      if (balRes.error) { setFailed(true); return; }
      setBalances(((balRes.data ?? []) as BalanceRow[]));
      setSummary((sumRes.data as DashboardSummary | null) ?? null);
    })();
    return () => { cancelled = true; };
  }, [today]);

  if (failed || !today || !balances) return null;

  // Mirror app/page.tsx + AccountCards: active, non-system only; liabilities are
  // already stored negative, so a plain sum of asset + liability rows is net worth.
  const active = balances.filter(
    b => b.is_active && b.subtype !== 'system' && (b.type === 'asset' || b.type === 'liability'),
  );
  const netWorth = active.reduce((s, b) => s + b.balance_minor, 0);

  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs tabular-nums" aria-label="Compact snapshot">
        <span className="whitespace-nowrap">
          <span className="text-gray-400">Net worth</span>{' '}
          <span className="font-semibold text-gray-100">{formatINR(netWorth)}</span>
        </span>
        {children}
      </div>
    );
  }

  const liquid = active
    .filter(b => b.type === 'asset' && LIQUID_SUBTYPES.has(b.subtype))
    .reduce((s, b) => s + b.balance_minor, 0);
  const invested = active
    .filter(b => b.type === 'asset' && b.subtype === 'investment')
    .reduce((s, b) => s + b.balance_minor, 0);
  const cardOwed = -active
    .filter(b => b.subtype === 'credit_card' && b.balance_minor < 0)
    .reduce((s, b) => s + b.balance_minor, 0);

  // Runway: liquid / avg monthly expenses of complete months that have data.
  // by_period rows can be daily (period.slice(0,7) === 'YYYY-MM' for both).
  const monthExpenses = new Map<string, number>();
  for (const p of (summary?.by_period ?? []) as SummaryPeriod[]) {
    const key = p.period.slice(0, 7);
    monthExpenses.set(key, (monthExpenses.get(key) ?? 0) + p.expense_minor);
  }
  let nMonths = 0;
  let totalExpense = 0;
  for (const v of monthExpenses.values()) {
    if (v > 0) { nMonths += 1; totalExpense += v; }
  }
  const avgExpense = nMonths > 0 ? totalExpense / nMonths : 0;
  const showRunway = nMonths > 0 && avgExpense > 0 && liquid > 0;
  const runwayMonths = showRunway ? liquid / avgExpense : 0;

  return (
    <section aria-label="As of today snapshot">
      <div className="mb-1 surface-label">
        As of today
      </div>
      <div className={`grid grid-cols-2 gap-3 ${showRunway ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
        <Card label="Net worth" value={formatINR(netWorth)} accent="border-l-blue-400"
              sub={cardOwed > 0 ? `Card owed ${formatINR(cardOwed)}` : null} />
        <Card label="Liquid cash" value={formatINR(liquid)} accent="border-l-cyan-400" />
        <Card label="Investments (cost)" value={formatINR(invested)} accent="border-l-emerald-400"
              href="/investments" />
        {showRunway ? (
          <Card label="Runway" value={`${runwayMonths.toFixed(1)} months`} accent="border-l-amber-400"
                sub={`based on ${nMonths} month${nMonths === 1 ? '' : 's'}`} />
        ) : null}
      </div>
    </section>
  );
}

function Card({ label, value, sub, accent, href }: {
  label: string; value: string; sub?: string | null; accent: string; href?: string;
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <div className="truncate text-xs text-gray-400" title={label}>{label}</div>
        {href ? (
          <span aria-hidden className="text-sm text-slate-400 transition-colors group-hover:text-white">→</span>
        ) : null}
      </div>
      <div className="mt-0.5 truncate text-base font-semibold text-gray-100 tabular-nums" title={value}>
        {value}
      </div>
      {sub ? <div className="truncate text-[11px] text-slate-400 tabular-nums" title={sub}>{sub}</div> : null}
    </>
  );
  const cardCls = `rounded-xl border border-slate-700/80 border-l-2 ${accent} bg-slate-900/80 px-4 py-3`;
  if (href) {
    return (
      <Link href={href}
            className={`${cardCls} group block transition-colors hover:border-slate-500 hover:bg-slate-900`}>
        {inner}
      </Link>
    );
  }
  return <div className={cardCls}>{inner}</div>;
}
