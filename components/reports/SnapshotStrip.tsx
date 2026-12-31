'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { getSupabase } from '@/lib/supabase';
import { formatINR, formatINRCompact } from '@/lib/money';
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
  /** dashboard_summary (runway) failed on its own: balances still render, Runway shows "—". */
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // Independent of period and filters: own query, no account/category filters.
  // `balances` stays null until the first success, so it doubles as the loading
  // flag; Retry keeps the banner up (no skeleton flash) until fresh data lands.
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
      setFailed(false);
      setSummaryFailed(Boolean(sumRes.error));
      setBalances(((balRes.data ?? []) as BalanceRow[]));
      setSummary((sumRes.data as DashboardSummary | null) ?? null);
    })();
    return () => { cancelled = true; };
  }, [today, reloadKey]);

  if (!today) return null;

  if (failed) {
    if (compact) return null; // slim fixed band: no room for a banner
    return (
      <section aria-label="As of today snapshot">
        <div className="mb-1 surface-label">
          As of today
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-900/60 bg-rose-950/40 px-4 py-3">
          <span className="text-xs text-rose-300">Couldn&apos;t load balances — net worth and runway are unavailable.</span>
          <button type="button" onClick={() => setReloadKey(k => k + 1)}
                  className="min-h-8 shrink-0 cursor-pointer rounded-lg border border-rose-800 px-2.5 py-1 text-xs font-semibold text-rose-200 transition-colors hover:bg-rose-900/40 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
            Retry
          </button>
        </div>
      </section>
    );
  }

  if (!balances) {
    if (compact) return null; // slim fixed band: KPIs fill in once balances land
    // Skeleton sized to the 3-tile strip so the real tiles don't pop in.
    return (
      <section aria-label="As of today snapshot">
        <div className="mb-1 surface-label">
          As of today
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3" aria-hidden>
          {[0, 1, 2].map(i => (
            <div key={i} className="rounded-xl border border-slate-700/80 border-l-2 border-l-slate-600 bg-slate-900/80 px-4 py-3">
              <div className="h-3 w-20 animate-pulse rounded bg-slate-800/60" />
              <div className="mt-2 h-5 w-24 animate-pulse rounded bg-slate-800/60" />
              <div className="mt-1.5 h-3 w-14 animate-pulse rounded bg-slate-800/60" />
            </div>
          ))}
        </div>
      </section>
    );
  }

  // Mirror app/page.tsx + AccountCards: active, non-system only; liabilities are
  // already stored negative, so a plain sum of asset + liability rows is net worth.
  // Investment-kind accounts count toward Net worth here (matched by subtype,
  // never by name — future investment accounts are picked up automatically);
  // only Liquid cash / Runway exclude them via LIQUID_SUBTYPES.
  const active = balances.filter(
    b =>
      b.is_active &&
      b.subtype !== 'system' &&
      (b.type === 'asset' || b.type === 'liability'),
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
  const cardOwed = -active
    .filter(b => b.subtype === 'credit_card' && b.balance_minor < 0)
    .reduce((s, b) => s + b.balance_minor, 0);
  // Investment-kind contribution to Net worth (exactly the rows netWorth sums),
  // plus a one-line breakdown caption shown whenever Net worth can differ from
  // Liquid cash: ledger investments and/or card debt.
  const invTotal = active
    .filter(b => b.subtype === 'investment')
    .reduce((s, b) => s + b.balance_minor, 0);
  const netWorthParts: string[] = [];
  if (invTotal !== 0) netWorthParts.push(`Cash ${formatINRCompact(liquid)} + Inv ${formatINRCompact(invTotal)}`);
  if (cardOwed > 0) netWorthParts.push(`Card owed ${formatINR(cardOwed)}`);
  const netWorthSub = netWorthParts.length > 0 ? netWorthParts.join(' · ') : null;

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
  const showRunway = !summaryFailed && nMonths > 0 && avgExpense > 0 && liquid > 0;
  const runwayMonths = showRunway ? liquid / avgExpense : 0;

  return (
    <section aria-label="As of today snapshot">
      <div className="mb-1 surface-label">
        As of today
      </div>
      <div className={`grid grid-cols-2 gap-3 ${showRunway || summaryFailed ? 'lg:grid-cols-3' : 'lg:grid-cols-2'}`}>
        <Card label="Net worth" value={formatINR(netWorth)} accent="border-l-blue-400"
              sub={netWorthSub} />
        <Card label="Liquid cash" value={formatINR(liquid)} accent="border-l-cyan-400" />
        {showRunway ? (
          <Card label="Runway" value={`${runwayMonths.toFixed(1)} months`} accent="border-l-amber-400"
                sub={`based on ${nMonths} month${nMonths === 1 ? '' : 's'}`} />
        ) : summaryFailed ? (
          <Card label="Runway" value="—" accent="border-l-amber-400" sub="Unavailable" />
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
