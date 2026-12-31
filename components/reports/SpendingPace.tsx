'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { Card } from '@/components/ui';
import { formatINR, formatINRCompact, formatINRSigned } from '@/lib/money';
import { addDaysISO, endOfMonthISO, shortMonthLabel, startOfMonthISO } from '@/lib/dates';
import { idsOrNull } from '@/lib/reportFilters';
import { getSupabase } from '@/lib/supabase';
import type { DashboardSummary, ReportsAnalytics } from '@/lib/types';

/** Sub-₹500 movers are noise (50000 paise); skip them. */
const MIN_MOVER_MINOR = 50000;
/** Show this many movers until "Show all" is pressed. */
const MOVER_LIMIT = 6;
/** Day < 5 → month-end projection is too noisy to show (decision D3). */
const PROJECT_MIN_DAY = 5;

const ACTUAL_COLOR = '#3b82f6';
const ACTUAL_OVER_COLOR = '#fb7185';
const PACE_COLOR = '#4b5563';
const PROJ_COLOR = '#8b5cf6';

/** How far back the header month switcher can step. */
const MAX_MONTHS_BACK = 11;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Shift a 'YYYY-MM-01' string by whole months (calendar-safe, no Date math). */
function shiftMonthISO(firstISO: string, delta: number): string {
  const y = Number(firstISO.slice(0, 4));
  const m = Number(firstISO.slice(5, 7));
  const idx = y * 12 + (m - 1) + delta;
  return `${String(Math.floor(idx / 12)).padStart(4, '0')}-${String((idx % 12) + 1).padStart(2, '0')}-01`;
}

/** True when spend so far already exceeds the trailing-average pace to this day. */
function overPaceBase(mtdMinor: number, avgMinor: number, basis: number, dayEnd: number, daysInMonth: number): boolean {
  return basis > 0 && mtdMinor > avgMinor * (dayEnd / daysInMonth);
}

type Mover = {
  categoryId: number;
  name: string;
  curr: number;
  prev: number;
  delta: number;
  /** null when prev is 0 → render "New" instead of a misleading %. */
  pct: number | null;
};

type PaceState = {
  loading: boolean;
  err: string | null;
  /** Cumulative expense in rupees keyed by day-of-month (1..daysInMonth). */
  cumByDay: Map<number, number>;
  mtdMinor: number;
  /** Trailing complete-month average expense (paise) and how many months back it reaches. */
  avgMinor: number;
  basis: number;
  movers: Mover[];
  moverLabel: string;
  earlyMonth: boolean;
  /** Latest day-of-month with a non-zero expense in the viewed month (freshness badge). */
  latestExpenseDay: number | null;
  /** One of the two mover-window RPCs failed: the comparison is unavailable. */
  moversErr: boolean;
};

const EMPTY_STATE: PaceState = {
  loading: true,
  err: null,
  cumByDay: new Map(),
  mtdMinor: 0,
  avgMinor: 0,
  basis: 0,
  movers: [],
  moverLabel: '',
  earlyMonth: false,
  latestExpenseDay: null,
  moversErr: false,
};

function PaceTooltip({ active, payload, label }: {
  active?: boolean;
  payload?: Array<{ dataKey?: string | number; value?: number }>;
  label?: string | number;
}) {
  if (!active || !payload?.length) return null;
  // 'last' is the handoff dot on the final actual point — not a tooltip series.
  const rows = payload.filter(p => typeof p.value === 'number' && p.dataKey !== 'last');
  if (!rows.length) return null;
  const nameFor = (key: string) =>
    key === 'actual' ? 'Spent so far' : key === 'pace' ? 'Trailing pace' : 'Projected';
  return (
    <div className="rounded-md border border-slate-600 bg-slate-800 px-3 py-2 text-xs text-white shadow-lg">
      <div className="mb-1 font-semibold">Day {label}</div>
      {rows.map(r => (
        <div key={String(r.dataKey)} className="flex items-center justify-between gap-4">
          <span className="text-gray-400">{nameFor(String(r.dataKey))}</span>
          <span className="tabular-nums">{formatINR(Math.round(r.value!) * 100)}</span>
        </div>
      ))}
    </div>
  );
}

export default function SpendingPace({ today, accountIds, categoryIds, selectedCategoryIds, onSelectCategory }: {
  today: string;
  accountIds: number[];
  categoryIds: number[];
  /** For the active highlight when a mover doubles as a category filter. */
  selectedCategoryIds: number[];
  onSelectCategory: (id: number) => void;
}) {
  const [state, setState] = useState<PaceState>(EMPTY_STATE);
  const [showAll, setShowAll] = useState(false);
  /** 0 = current month, -1 = last month, … (header month switcher). */
  const [monthOffset, setMonthOffset] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const req = useRef(0);

  useEffect(() => {
    const my = ++req.current;
    const db = getSupabase();
    const acc = idsOrNull(accountIds);
    const cat = idsOrNull(categoryIds);

    const viewFirst = shiftMonthISO(startOfMonthISO(today), monthOffset);
    const isCurrent = monthOffset === 0;
    const daysInView = Number(endOfMonthISO(viewFirst).slice(8, 10));
    const dayEnd = isCurrent ? Number(today.slice(8, 10)) : daysInView;
    const prevFirst = shiftMonthISO(viewFirst, -1);
    const prevDays = Number(endOfMonthISO(prevFirst).slice(8, 10));
    const earlyMonth = isCurrent && dayEnd < PROJECT_MIN_DAY;

    // Movers windows (decision D4): strict like-for-like for the current month, a
    // complete-month pair when it has barely started, full-month pair for past months.
    const viewRange = { from: viewFirst, to: isCurrent ? today : endOfMonthISO(viewFirst) };
    const curRange = earlyMonth
      ? { from: prevFirst, to: endOfMonthISO(prevFirst) }
      : viewRange;
    const prevRange = earlyMonth
      ? { from: shiftMonthISO(prevFirst, -1), to: endOfMonthISO(shiftMonthISO(prevFirst, -1)) }
      : {
          from: prevFirst,
          to: isCurrent ? addDaysISO(prevFirst, Math.min(dayEnd, prevDays) - 1) : endOfMonthISO(prevFirst),
        };

    // Current month MTD (≤ 31 days → dashboard_summary returns daily by_period),
    // trailing up-to-3 complete months (monthly by_period), and both mover windows.
    Promise.all([
      db.rpc('dashboard_summary', {
        p_ranges: [viewRange],
        p_account_ids: acc,
        p_category_ids: cat,
      }),
      db.rpc('dashboard_summary', {
        p_ranges: [{ from: startOfMonthISO(shiftMonthISO(viewFirst, -3)), to: endOfMonthISO(prevFirst) }],
        p_account_ids: acc,
        p_category_ids: cat,
      }),
      db.rpc('reports_analytics', {
        p_ranges: [curRange],
        p_account_ids: acc,
        p_category_ids: cat,
        p_granularity: 'auto',
        p_top_n: 6,
      }),
      db.rpc('reports_analytics', {
        p_ranges: [prevRange],
        p_account_ids: acc,
        p_category_ids: cat,
        p_granularity: 'auto',
        p_top_n: 6,
      }),
    ]).then(([mtdRes, trailRes, curRes, prevRes]) => {
      if (my !== req.current) return;

      const mtd = mtdRes.error ? null : (mtdRes.data as DashboardSummary | null);
      const trail = trailRes.error ? null : (trailRes.data as DashboardSummary | null);
      const cur = curRes.error ? null : (curRes.data as ReportsAnalytics | null);
      const prev = prevRes.error ? null : (prevRes.data as ReportsAnalytics | null);
      if (mtdRes.error && trailRes.error) {
        setState({ ...EMPTY_STATE, loading: false, err: mtdRes.error.message ?? 'Unknown error' });
        return;
      }

      // Movers compare two windows; if either RPC failed the comparison is
      // unavailable — never render fake "vs ₹0" rows or a fake "no movers" claim.
      const moversErr = Boolean(curRes.error || prevRes.error);

      // Cumulative daily spend for the current month.
      const cumByDay = new Map<number, number>();
      let mtdMinor = 0;
      let latestExpenseDay: number | null = null;
      if (mtd) {
        const byDay = new Map<number, number>();
        for (const p of mtd.by_period) {
          const day = Number(p.period.slice(8, 10));
          byDay.set(day, (byDay.get(day) ?? 0) + p.expense_minor);
        }
        let running = 0;
        for (let d = 1; d <= dayEnd; d++) {
          const dayMinor = byDay.get(d) ?? 0;
          if (dayMinor > 0) latestExpenseDay = d;
          running += dayMinor;
          cumByDay.set(d, running / 100); // rupees, for the chart
        }
        mtdMinor = running;
      }

      // Trailing average over complete months with postings (up to 3), basis count.
      let avgMinor = 0;
      let basis = 0;
      if (trail) {
        const months = new Map<string, number>();
        for (const p of trail.by_period) {
          const key = p.period.slice(0, 7);
          months.set(key, (months.get(key) ?? 0) + p.expense_minor);
        }
        const withSpend = [...months.entries()]
          .filter(([, v]) => v > 0)
          .sort((a, b) => (a[0] < b[0] ? -1 : 1))
          .slice(-3);
        basis = withSpend.length;
        if (basis > 0) avgMinor = withSpend.reduce((s, [, v]) => s + v, 0) / basis;
      }

      // Like-for-like movers: merge both windows on category_id (reports_analytics
      // sentinel for NULL-leg categories is -1), drop noise, sort by |delta|.
      const movers: Mover[] = [];
      if (cur && prev) {
        const merged = new Map<number, { name: string; curr: number; prevAmt: number }>();
        for (const c of cur.expenses_by_category) {
          const e = merged.get(c.category_id) ?? { name: c.name, curr: 0, prevAmt: 0 };
          e.curr += c.amount_minor;
          merged.set(c.category_id, e);
        }
        for (const c of prev.expenses_by_category) {
          const e = merged.get(c.category_id) ?? { name: c.name, curr: 0, prevAmt: 0 };
          e.prevAmt += c.amount_minor;
          merged.set(c.category_id, e);
        }
        for (const [categoryId, e] of merged) {
          if (Math.max(e.curr, e.prevAmt) < MIN_MOVER_MINOR) continue;
          const delta = e.curr - e.prevAmt;
          movers.push({
            categoryId,
            name: e.name || 'Uncategorised',
            curr: e.curr,
            prev: e.prevAmt,
            delta,
            pct: e.prevAmt > 0 ? (delta / e.prevAmt) * 100 : null,
          });
        }
        movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || b.curr - a.curr);
      }

      const moverLabel = earlyMonth
        ? `${shortMonthLabel(prevFirst)} vs ${shortMonthLabel(shiftMonthISO(prevFirst, -1))} (early month)`
        : isCurrent
          ? `Days 1–${dayEnd} of ${shortMonthLabel(viewFirst)} vs same days of ${shortMonthLabel(prevFirst)}`
          : `${shortMonthLabel(viewFirst)} vs ${shortMonthLabel(prevFirst)} (full month)`;

      setState({ loading: false, err: null, cumByDay, mtdMinor, avgMinor, basis, movers, moverLabel, earlyMonth, latestExpenseDay, moversErr });
    });
  }, [today, accountIds, categoryIds, monthOffset, reloadKey]);

  const dayNum = Number(today.slice(8, 10));
  const viewFirst = shiftMonthISO(startOfMonthISO(today), monthOffset);
  const isCurrent = monthOffset === 0;
  const daysInMonth = Number(endOfMonthISO(viewFirst).slice(8, 10));
  const dayEnd = isCurrent ? dayNum : daysInMonth;
  const { loading, err, cumByDay, mtdMinor, avgMinor, basis, movers, moverLabel, earlyMonth, latestExpenseDay, moversErr } = state;

  if (loading) {
    return (
      <Card padded={false} className="surface-panel p-5">
        <div className="animate-pulse space-y-4">
          <div className="h-4 w-40 rounded bg-gray-800" />
          <div className="h-[240px] rounded bg-gray-800/60" />
          <div className="h-3 w-56 rounded bg-gray-800" />
        </div>
      </Card>
    );
  }

  if (err) {
    return (
      <Card padded={false} className="surface-panel p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-gray-100">Spending pace</div>
            <div className="mt-2 text-sm text-red-400">{err}</div>
          </div>
          <button type="button" onClick={() => setReloadKey(k => k + 1)}
                  className="min-h-9 shrink-0 cursor-pointer rounded-lg border border-gray-700 px-3 py-1.5 text-xs font-semibold text-gray-300 transition-colors hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60">
            Retry
          </button>
        </div>
      </Card>
    );
  }

  // Chart series (values in rupees, matching CashflowCombo's ×100 tick formatter).
  const paceAtDay = (d: number) => (basis > 0 ? (avgMinor / 100) * (d / daysInMonth) : null);
  const projAtDay = (d: number) => (mtdMinor > 0 ? (mtdMinor / 100) * (d / dayEnd) : null);
  const lineColor = overPaceBase(mtdMinor, avgMinor, basis, dayEnd, daysInMonth) ? ACTUAL_OVER_COLOR : ACTUAL_COLOR;
  const projectedMinor = isCurrent && !earlyMonth && basis > 0 ? (mtdMinor / dayEnd) * daysInMonth : null;
  const projVsAvgPct = projectedMinor !== null && avgMinor > 0
    ? ((projectedMinor - avgMinor) / avgMinor) * 100
    : null;
  // Single pace badge (deduped): projection vs avg when it exists, else pace-to-date.
  let badge: { text: string; over: boolean } | null = null;
  if (projectedMinor !== null && projVsAvgPct !== null) {
    badge = {
      text: `Projected: ${projVsAvgPct > 0 ? '+' : '−'}${Math.abs(projVsAvgPct).toFixed(0)}% vs avg`,
      over: projVsAvgPct > 0,
    };
  } else if (basis > 0 && avgMinor > 0) {
    const paceToDate = (avgMinor * dayEnd) / daysInMonth;
    const pct = ((mtdMinor - paceToDate) / paceToDate) * 100;
    badge = {
      text: `${Math.abs(pct).toFixed(0)}% ${pct > 0 ? 'over' : 'under'} ${isCurrent ? 'pace to date' : 'avg'}`,
      over: pct > 0,
    };
  }

  // Freshness note (current month only): stale feed → pace undercounts real spend.
  const freshnessNote = isCurrent && (latestExpenseDay === null || dayNum - latestExpenseDay > 3)
    ? (latestExpenseDay === null
        ? 'No expenses logged yet this month — pace may be incomplete'
        : `Latest expense: ${latestExpenseDay} ${MONTH_NAMES[Number(today.slice(5, 7)) - 1]} — pace may be incomplete`)
    : null;

  // Fixed, clean ticks so labels never collide ("Day 6 Day 7 Day 8").
  const xTicks = [...new Set([1, 5, 10, 15, 20, 25, daysInMonth])].sort((a, b) => a - b);

  const rows = [];
  for (let d = 1; d <= daysInMonth; d++) {
    rows.push({
      day: d,
      actual: d <= dayEnd ? (cumByDay.get(d) ?? 0) : null,
      // Handoff dot: value on the final actual point only (current-month view).
      last: isCurrent && d === dayEnd ? (cumByDay.get(d) ?? 0) : null,
      pace: paceAtDay(d),
      proj: isCurrent && !earlyMonth && d >= dayEnd ? projAtDay(d) : null,
    });
  }

  const visibleMovers = showAll ? movers : movers.slice(0, MOVER_LIMIT);

  return (
    <Card padded={false} className="surface-panel p-5">
      {/* ── Monthly Spending Pace ── */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="text-sm font-semibold text-gray-100 sm:text-base">Spending pace</div>
            <div className="flex items-center gap-1 rounded-lg border border-gray-800 bg-gray-900/40 px-1 py-0.5">
              <button type="button" aria-label="Previous month"
                      onClick={() => setMonthOffset(o => Math.max(-MAX_MONTHS_BACK, o - 1))}
                      disabled={monthOffset <= -MAX_MONTHS_BACK}
                      className="cursor-pointer rounded px-1.5 py-0.5 text-xs text-gray-400 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-30">‹</button>
              <span className="min-w-[58px] text-center text-xs font-semibold tabular-nums text-gray-200">
                {shortMonthLabel(viewFirst)}
              </span>
              <button type="button" aria-label="Next month"
                      onClick={() => setMonthOffset(o => Math.min(0, o + 1))}
                      disabled={monthOffset === 0}
                      className="cursor-pointer rounded px-1.5 py-0.5 text-xs text-gray-400 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-30">›</button>
            </div>
          </div>
          <div className="mt-0.5 text-xs text-slate-400">
            {basis > 0 ? `vs ${basis}-mo avg${isCurrent ? '' : ' of prior months'}` : 'no prior complete months yet'}
            {' · ignores period filter'}
          </div>
          {freshnessNote && (
            <div className="mt-1 text-xs text-amber-400">{freshnessNote}</div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
          <div>
            <div className="text-slate-400">{isCurrent ? 'MTD actual' : 'Month total'}</div>
            <div className="tabular-nums font-semibold text-gray-100">{formatINR(mtdMinor)}</div>
          </div>
          <div>
            <div className="text-slate-400">Trailing avg{basis > 0 ? ` (${basis}-mo)` : ''}</div>
            <div className="tabular-nums font-semibold text-gray-100">{basis > 0 ? formatINR(avgMinor) : '—'}</div>
          </div>
          {isCurrent && (
            <div>
              <div className="text-slate-400">Projected month-end</div>
              {earlyMonth || projectedMinor === null ? (
                <div className="text-gray-400">Too early to project (day {dayNum} of {daysInMonth})</div>
              ) : (
                <div className="tabular-nums font-semibold text-gray-100">{formatINR(projectedMinor)}</div>
              )}
            </div>
          )}
          {badge && (
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
              badge.over ? 'bg-rose-900/50 text-rose-300' : 'bg-emerald-900/50 text-emerald-300'}`}>
              {badge.text}
            </span>
          )}
        </div>
      </div>

      <div className="mt-2 min-h-[240px]">
        {basis === 0 ? (
          <div className="mb-1 text-xs text-slate-400">
            No prior complete months yet{isCurrent ? ' — showing spend so far this month' : ' — no pace comparison available'}.
          </div>
        ) : null}
        <ResponsiveContainer width="100%" height={240}>
          <ComposedChart data={rows} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
            <XAxis dataKey="day" ticks={xTicks} stroke="#9ca3af" fontSize={11} tickFormatter={d => `Day ${d}`} />
            <YAxis width={56} stroke="#9ca3af" fontSize={11} tickFormatter={v => formatINRCompact(Number(v) * 100)} />
            <Tooltip content={<PaceTooltip />} cursor={{ stroke: '#475569' }} />
            {isCurrent && (
              <ReferenceLine x={dayNum} stroke="#64748b" strokeDasharray="3 3"
                             label={{ value: 'Today', position: 'insideTopRight', fill: '#9ca3af', fontSize: 10 }} />
            )}
            {basis > 0 && (
              <Line type="linear" dataKey="pace" stroke={PACE_COLOR} strokeWidth={1.5}
                    strokeDasharray="4 4" dot={false} isAnimationActive={false} />
            )}
            {isCurrent && !earlyMonth && basis > 0 && (
              <Line type="linear" dataKey="proj" stroke={PROJ_COLOR} strokeWidth={1.5}
                    strokeDasharray="6 4" dot={false} isAnimationActive={false} />
            )}
            <Line type="monotone" dataKey="actual" stroke={lineColor}
                  strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
            {/* Visible dot on the final "Spent so far" point (current month only) —
                the handoff to the dashed projection. */}
            {isCurrent && (
              <Line type="monotone" dataKey="last" stroke={lineColor} strokeWidth={2}
                    dot={{ r: 3, fill: lineColor, strokeWidth: 0 }} activeDot={false}
                    connectNulls={false} isAnimationActive={false} />
            )}
          </ComposedChart>
        </ResponsiveContainer>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-gray-400">
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="h-0 w-3 border-t-2" style={{ borderColor: lineColor }} />
            {isCurrent ? 'Spent so far' : 'Cumulative spend'}
          </span>
          {basis > 0 && (
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="h-0 w-3 border-t border-dashed" style={{ borderColor: PACE_COLOR }} /> Trailing pace
            </span>
          )}
          {isCurrent && !earlyMonth && basis > 0 && (
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="h-0 w-3 border-t border-dashed" style={{ borderColor: PROJ_COLOR }} /> Projected
            </span>
          )}
        </div>
      </div>

      {/* ── Top Category Movers ── */}
      <div className="mt-5 border-t border-slate-800/80 pt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="text-sm font-semibold text-gray-100">Top category movers</div>
          {moversErr ? null : <div className="text-xs text-slate-400">{moverLabel}</div>}
        </div>
        {moversErr ? (
          <div className="mt-3 text-xs text-amber-400">
            Couldn&apos;t load one of the spending windows — category movers are unavailable right now.
          </div>
        ) : movers.length === 0 ? (
          <div className="mt-3 text-sm text-slate-400">No movers yet — nothing moved enough to matter in these windows.</div>
        ) : (
          <>
            <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {visibleMovers.map(m => {
                const up = m.delta > 0;
                const selected = selectedCategoryIds.includes(m.categoryId);
                return (
                  <button
                    key={m.categoryId}
                    type="button"
                    onClick={() => onSelectCategory(m.categoryId)}
                    title={selected ? 'Click to clear this category filter' : 'Click to filter reports by this category'}
                    className={`flex flex-wrap cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                      selected
                        ? 'border-blue-600 bg-blue-900/40'
                        : 'border-gray-800 hover:border-gray-600'}`}
                  >
                    <span className="min-w-0 truncate text-xs font-medium text-gray-200">{m.name}</span>
                    <span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums text-gray-400">
                      <span className="min-w-0 truncate text-gray-200">{formatINR(m.curr)}</span>
                      <span className="text-slate-400">vs</span>
                      <span className="min-w-0 truncate">{formatINR(m.prev)}</span>
                      <span className={`rounded-full px-1.5 py-0.5 font-semibold ${
                        up ? 'bg-rose-900/50 text-rose-300' : 'bg-emerald-900/50 text-emerald-300'}`}>
                        {m.pct === null ? 'New' : formatINRSigned(m.delta)}
                        {m.pct !== null && ` (${m.pct > 0 ? '+' : '−'}${Math.abs(m.pct).toFixed(0)}%)`}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            {movers.length > MOVER_LIMIT && (
              <button type="button" onClick={() => setShowAll(v => !v)}
                      className="mt-2.5 cursor-pointer text-xs font-medium text-blue-400 hover:text-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                {showAll ? 'Show top 6' : `Show all (${movers.length})`}
              </button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}