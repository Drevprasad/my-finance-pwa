'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import AppShell from '@/components/AppShell';
import CashflowCharts from '@/components/CashflowCharts';
import CategoryTrend from '@/components/CategoryTrend';
import InvestmentsPanel from '@/components/InvestmentsPanel';
import EditTxnModal from '@/components/EditTxnModal';
import ReportFilters, { FilterChips } from '@/components/ReportFilters';
import SnapshotStrip from '@/components/reports/SnapshotStrip';
import { Banner, Card, CardTitle, Field, btn, inputCls } from '@/components/ui';
import {
  addDaysISO, dayRange, endOfMonthISO, monthRange, shortMonthLabel, startOfMonthISO, yearRange, type DateRange,
} from '@/lib/dates';
import { formatINR, formatINRSigned } from '@/lib/money';
import {
  EMPTY_FILTERS, activeFilterCount, filterLabel, idsOrNull, rangesToPayload, spanOf,
  type RangePayload, type ReportFilterState,
} from '@/lib/reportFilters';
import { supabase } from '@/lib/supabase';
import type {
  AccountRow, CategoryRow, CategoryTrend as TrendData, DashboardSummary, InvestmentTrend, TxnRow,
} from '@/lib/types';
import { useToday } from '@/lib/use-today';

type Mode = 'months' | 'range' | 'years' | 'days';
type KindFilter = 'all' | 'expense' | 'income' | 'transfer';
type SortField = 'date' | 'amount' | 'payee' | 'category';
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const LIST_LIMIT = 500;
/** Category trend needs the latest month + 3 earlier months to compare against. */
const TREND_LOOKBACK = 4;

/** Shift a 'YYYY-MM-01' string by whole months (calendar-safe, no Date math). */
function shiftMonth(firstISO: string, delta: number): string {
  const y = Number(firstISO.slice(0, 4));
  const m = Number(firstISO.slice(5, 7));
  const idx = y * 12 + (m - 1) + delta;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-01`;
}

/** Chip/label text for a month range, always with the year: "Apr '26". */
function monthChipLabel(firstISO: string): string {
  return shortMonthLabel(firstISO);
}

/** A whole calendar month built from its 'YYYY-MM-01' first day. */
function monthFromFirst(firstISO: string): DateRange {
  return { from: firstISO, to: endOfMonthISO(firstISO), label: monthChipLabel(firstISO) };
}

/** `count` months ending at the month containing `fromISO` (0 = that month). */
function lastNMonths(fromISO: string, count: number): DateRange[] {
  const first = startOfMonthISO(fromISO);
  return Array.from({ length: count }, (_, i) => monthFromFirst(shiftMonth(first, -i)));
}

/** Indian financial year (April to March) containing `fromISO`; its start year. */
function fyStartYear(fromISO: string): number {
  const y = Number(fromISO.slice(0, 4));
  return Number(fromISO.slice(5, 7)) >= 4 ? y : y - 1;
}

/** The 12 months of the FY starting in April `startYear`. */
function fyMonths(startYear: number): DateRange[] {
  return Array.from({ length: 12 }, (_, i) => monthFromFirst(shiftMonth(`${startYear}-04-01`, i)));
}

interface Preset { key: string; label: string; ranges: (todayISO: string) => DateRange[] }

/** Quick presets. Each one only produces the same DateRange[] the month buttons produce. */
const PRESETS: Preset[] = [
  { key: 'thisMonth', label: 'This month', ranges: t => [monthFromFirst(startOfMonthISO(t))] },
  { key: 'lastMonth', label: 'Last month', ranges: t => lastNMonths(t, 2).slice(1) },
  { key: 'last3', label: 'Last 3 months', ranges: t => lastNMonths(t, 3) },
  { key: 'thisFY', label: 'This FY', ranges: t => fyMonths(fyStartYear(t)) },
  { key: 'lastFY', label: 'Last FY', ranges: t => fyMonths(fyStartYear(t) - 1) },
  { key: 'last12', label: 'Last 12 months', ranges: t => lastNMonths(t, 12) },
  // No ranges = the RPC's all-time branch, which is also what an empty selection means.
  { key: 'all', label: 'All time', ranges: () => [] },
];

/** Day number of a fixed ISO date (deterministic UTC arithmetic, not "now"). */
function isoDayNum(iso: string): number {
  return Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;
}

function isLeapYear(y: number): boolean {
  return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
}

/** Clamp a day-of-month to the length of `firstISO`'s month. */
function clampDayISO(firstISO: string, day: number): string {
  const last = endOfMonthISO(firstISO);
  return `${firstISO.slice(0, 8)}${String(Math.min(day, +last.slice(8, 10))).padStart(2, '0')}`;
}

/** Order-insensitive exact comparison of two selections (same months, same span). */
function sameRanges(a: DateRange[], b: DateRange[]): boolean {
  if (a.length !== b.length) return false;
  const key = (r: DateRange) => `${r.from ?? ''}..${r.to ?? ''}`;
  const left = new Set(a.map(key));
  return a.every(r => left.has(key(r))) && b.every(r => left.has(key(r)));
}

export default function Reports() {
  const today = useToday();
  const nowYear = today ? Number(today.slice(0, 4)) : null;
  const [mode, setMode] = useState<Mode>('months');
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [prevSummary, setPrevSummary] = useState<DashboardSummary | null>(null);
  const [trend, setTrend] = useState<TrendData | null>(null);
  const [invTrend, setInvTrend] = useState<InvestmentTrend | null>(null);
  const [txns, setTxns] = useState<TxnRow[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [sysExpenseAcc, setSysExpenseAcc] = useState<number | null>(null);
  const [sysIncomeAcc, setSysIncomeAcc] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  // Account / category filters (applied in SQL)
  const [filters, setFilters] = useState<ReportFilterState>(EMPTY_FILTERS);

  // List-only: kind filter, sort & edit
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [sortBy, setSortBy] = useState<SortField>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [editingTxn, setEditingTxn] = useState<TxnRow | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');
  const [pickerYear, setPickerYear] = useState<number | null>(null);
  const [months, setMonths] = useState<DateRange[]>([]);
  const [years, setYears] = useState<number[]>([]);
  const [dayInput, setDayInput] = useState('');
  const [days, setDays] = useState<DateRange[]>([]);

  // Newest request wins; older responses are ignored.
  const mainReq = useRef(0);
  const sideReq = useRef(0);

  useEffect(() => {
    if (!today) return;
    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7));

    setRangeFrom(prev => prev || `${y}-01-01`);
    setRangeTo(prev => prev || today);
    setPickerYear(prev => prev ?? y);
    setYears(prev => (prev.length ? prev : [y]));
    setMonths(prev => (prev.length ? prev : [monthRange(y, m)]));
    setDays(prev => (prev.length ? prev : [dayRange(today)]));
  }, [today]);

  const ranges: DateRange[] = useMemo(() => {
    if (mode === 'months') return months;
    if (mode === 'years') return years.map(y => yearRange(y));
    if (mode === 'days') return days;
    return [{ from: rangeFrom || null, to: rangeTo || null, label: 'Custom range' }];
  }, [mode, months, years, days, rangeFrom, rangeTo]);

  const payload = useMemo(() => rangesToPayload(ranges), [ranges]);
  const span = useMemo(() => spanOf(payload), [payload]);

  // Previous-period window for the KPI comparison lines; null when no fair comparison exists
  // (days mode, all time, non-contiguous months, half-set custom range, window not reached).
  const prevInfo = useMemo(() => {
    if (mode === 'days' || payload.length === 0 || !span || !today) return null;
    const includesToday = today >= span.from && today <= span.to;
    let prev: RangePayload[] | null = null;
    if (mode === 'months') {
      const firsts = months.map(r => r.from!).slice().sort();
      if (!firsts.length) return null;
      for (let i = 1; i < firsts.length; i++) {
        if (shiftMonth(firsts[i - 1], 1) !== firsts[i]) return null; // non-contiguous run
      }
      const from = shiftMonth(firsts[0], -firsts.length);
      // Fair cut: only the FINAL previous month is trimmed to today's day-of-month.
      const to = includesToday
        ? clampDayISO(shiftMonth(firsts[0], -1), +today.slice(8, 10))
        : endOfMonthISO(shiftMonth(firsts[0], -1));
      prev = [{ from, to }];
    } else if (mode === 'years') {
      if (!years.length) return null;
      const shiftY = (iso: string) => `${Number(iso.slice(0, 4)) - years.length}${iso.slice(4)}`;
      const from = shiftY(span.from);
      let to = shiftY(span.to);
      if (includesToday) {
        let sameDate = shiftY(today);
        if (sameDate.slice(5) === '02-29' && !isLeapYear(Number(sameDate.slice(0, 4)))) {
          sameDate = `${sameDate.slice(0, 8)}28`;
        }
        if (sameDate < to) to = sameDate;
      }
      prev = [{ from, to }];
    } else {
      if (!rangeFrom || !rangeTo) return null; // half-set custom range = effectively all time
      const len = isoDayNum(rangeTo) - isoDayNum(rangeFrom) + 1;
      const from = addDaysISO(rangeFrom, -len);
      let to = addDaysISO(rangeTo, -len);
      if (includesToday) {
        // Cut at the same number of elapsed days.
        const cut = addDaysISO(from, isoDayNum(today) - isoDayNum(rangeFrom));
        if (cut < to) to = cut;
      }
      prev = [{ from, to }];
    }
    if (prev[0].from > today) return null; // previous window not reached yet
    return prev;
  }, [mode, payload, span, today, months, years, rangeFrom, rangeTo]);

  // Category trend window: the user's selection PLUS the 3 months before its last month,
  // so bars/comparisons have real history even when a single month is picked.
  // Widening only ever extends the window (a longer selection is never shrunk), and
  // account/category filters stay applied in SQL. p_ranges must cover the lookback
  // months, otherwise the RPC's range `exists` filter drops them.
  const trendRanges = useMemo(() => {
    const endISO = span?.to ?? today;
    if (!endISO) return { payload: [] as RangePayload[], span: null as RangePayload | null };
    const endFirst = startOfMonthISO(endISO);
    const wide: DateRange[] = [];
    for (let i = TREND_LOOKBACK - 1; i >= 0; i--) {
      const first = shiftMonth(endFirst, -i);
      wide.push({ from: first, to: endOfMonthISO(first), label: shortMonthLabel(first) });
    }
    const seen = new Set(wide.map(r => `${r.from}..${r.to}`));
    for (const r of ranges) {
      const key = `${r.from}..${r.to}`;
      if (!seen.has(key)) { seen.add(key); wide.push(r); }
    }
    const payloadT = rangesToPayload(wide);
    return { payload: payloadT, span: spanOf(payloadT) };
  }, [ranges, span, today]);

  const catNameById = useMemo(() => {
    const m: Record<number, string> = {};
    categories.forEach(c => { m[c.id] = c.name; });
    return m;
  }, [categories]);

  const toggleMonthRange = (r: DateRange) =>
    setMonths(prev => {
      const exists = prev.some(x => x.from === r.from);
      return exists ? prev.filter(x => x.from !== r.from) : [...prev, r].sort((a, b) => (a.from! < b.from! ? -1 : 1));
    });

  const toggleYear = (y: number) =>
    setYears(prev => (prev.includes(y) ? prev.filter(x => x !== y) : [...prev, y].sort()));

  // Period + Filters live in one panel that is collapsed until "Change" is tapped.
  const [panelOpen, setPanelOpen] = useState(false);

  /** Presets only ever write the state the month buttons write, so loading is untouched. */
  const applyPreset = useCallback((p: Preset) => {
    if (!today) return;
    const r = p.ranges(today);
    setMode('months');
    setMonths(r);
    if (r.length) {
      const last = r[r.length - 1];
      if (last.from) setPickerYear(Number(last.from.slice(0, 4)));
    }
  }, [today]);

  // Highlighted only on an exact match, and only while the Months tab is showing it.
  const activePreset = useMemo(() => {
    if (!today || mode !== 'months') return null;
    return PRESETS.find(p => sameRanges(p.ranges(today), months))?.key ?? null;
  }, [today, mode, months]);

  // Accounts + categories: loaded once (they feed the filter UI and the edit modal).
  const loadReference = useCallback(async () => {
    const db = supabase();
    const [accRes, catRes] = await Promise.all([
      db.from('accounts').select('id,name,type,subtype,currency,is_active,credit_limit_minor,statement_day,due_day').eq('is_active', true).order('name'),
      db.from('categories').select('id,name,kind,parent_id,is_active').eq('is_active', true).order('name'),
    ]);
    if (accRes.error || catRes.error) {
      setErr(accRes.error?.message ?? catRes.error?.message ?? 'Unknown error');
    }
    const allAcc = (accRes.data ?? []) as AccountRow[];
    setAccounts(allAcc.filter(a => a.type !== 'income' && a.type !== 'expense' && a.type !== 'equity'));
    setSysExpenseAcc(allAcc.find(a => a.type === 'expense')?.id ?? null);
    setSysIncomeAcc(allAcc.find(a => a.type === 'income')?.id ?? null);
    setCategories((catRes.data ?? []) as CategoryRow[]);
  }, []);
  useEffect(() => { void loadReference(); }, [loadReference]);

  // Summary cards + charts + transaction list: same date ranges and filters, all in SQL.
  const load = useCallback(async () => {
    if (!today) return;
    const my = ++mainReq.current;
    setIsLoading(true);
    setErr(null);
    setPrevSummary(null); // never show a stale comparison while loading

    const db = supabase();
    const accIds = filters.accountIds;
    const catIds = filters.categoryIds;

    // Extra aliased inner-joins filter the parent rows but keep the full `postings` list intact.
    const select = [
      'id,txn_date,payee,narration,notes,kind,voided_at',
      'postings(id,txn_id,account_id,amount_minor,category_id,accounts(name,type))',
      accIds.length ? 'fa:postings!inner(account_id)' : '',
      catIds.length ? 'fc:postings!inner(category_id)' : '',
    ].filter(Boolean).join(',');

    let q = db
      .from('transactions')
      .select(select)
      .is('voided_at', null)
      .neq('kind', 'opening')
      .order('txn_date', { ascending: false })
      .order('id', { ascending: false })
      .limit(LIST_LIMIT);
    if (payload.length) {
      const or = payload
        .map(r => `and(txn_date.gte.${r.from},txn_date.lte.${r.to})`)
        .join(',');
      q = q.or(or);
    }
    if (accIds.length) q = q.in('fa.account_id', accIds);
    if (catIds.length) q = q.in('fc.category_id', catIds);

    const [sumRes, prevRes, txnRes] = await Promise.all([
      db.rpc('dashboard_summary', {
        p_ranges: payload,
        p_account_ids: idsOrNull(accIds),
        p_category_ids: idsOrNull(catIds),
      }),
      // Previous period, same filters. Skipped entirely when no comparison applies.
      prevInfo
        ? db.rpc('dashboard_summary', {
            p_ranges: prevInfo,
            p_account_ids: idsOrNull(accIds),
            p_category_ids: idsOrNull(catIds),
          })
        : Promise.resolve({ data: null, error: null }),
      q,
    ]);
    if (my !== mainReq.current) return;

    if (sumRes.error || txnRes.error) {
      setErr(sumRes.error?.message ?? txnRes.error?.message ?? 'Unknown error');
    }
    setSummary((sumRes.data as DashboardSummary) ?? null);
    setTxns(((txnRes.data ?? []) as unknown) as TxnRow[]);
    // Previous-period errors are ignored on purpose: main figures stand alone.
    setPrevSummary(prevRes && !prevRes.error ? ((prevRes.data as DashboardSummary | null) ?? null) : null);
    setIsLoading(false);
  }, [today, payload, filters, prevInfo]);
  useEffect(() => { void load(); }, [load]);

  // Category trend + investment balances: same period and filters.
  const loadSide = useCallback(async () => {
    if (!today) return;
    const my = ++sideReq.current;
    const db = supabase();
    const accParam = idsOrNull(filters.accountIds);

    const [trRes, invRes] = await Promise.all([
      db.rpc('category_trend', {
        p_from: trendRanges.span?.from ?? null,
        p_to: trendRanges.span?.to ?? null,
        p_account_ids: accParam,
        p_category_ids: idsOrNull(filters.categoryIds),
        p_ranges: trendRanges.payload,
      }),
      db.rpc('investment_trend', {
        p_from: span?.from ?? null,
        p_to: span?.to ?? null,
        p_account_ids: accParam,
      }),
    ]);
    if (my !== sideReq.current) return;

    if (trRes.error || invRes.error) {
      setErr(trRes.error?.message ?? invRes.error?.message ?? 'Unknown error');
    }
    setTrend((trRes.data as TrendData) ?? null);
    setInvTrend((invRes.data as InvestmentTrend) ?? null);
  }, [today, span, trendRanges, filters]);
  useEffect(() => { void loadSide(); }, [loadSide]);

  const visibleTxns = useMemo(() => {
    const getTxnAmount = (t: TxnRow) => {
      const nonSys = t.postings.find(p => p.accounts?.type !== 'expense' && p.accounts?.type !== 'income');
      return Math.abs(nonSys?.amount_minor ?? t.postings[0]?.amount_minor ?? 0);
    };
    const getTxnCategory = (t: TxnRow) => {
      const catLeg = t.postings.find(p => p.category_id != null);
      if (catLeg?.category_id && catNameById[catLeg.category_id]) return catNameById[catLeg.category_id];
      return t.kind === 'transfer' ? 'Transfer' : 'Uncategorized';
    };

    const filtered = txns.filter(t => {
      // 1. Filter by kind
      if (kindFilter !== 'all' && t.kind !== kindFilter) return false;

      // 2. Filter by search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const payeeMatch = (t.payee || '').toLowerCase().includes(q);
        const catMatch = getTxnCategory(t).toLowerCase().includes(q);
        const noteMatch = (t.notes || t.narration || '').toLowerCase().includes(q);
        
        const amountMatch = (getTxnAmount(t) / 100).toString().includes(q);

        return payeeMatch || catMatch || noteMatch || amountMatch;
      }
      
      return true;
    });

    const mult = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sortBy === 'date') {
        if (a.txn_date !== b.txn_date) return a.txn_date < b.txn_date ? -1 * mult : 1 * mult;
        return (a.id - b.id) * mult;
      }
      if (sortBy === 'amount') return (getTxnAmount(a) - getTxnAmount(b)) * mult;
      if (sortBy === 'payee') return (a.payee ?? '').localeCompare(b.payee ?? '') * mult;
      if (sortBy === 'category') return getTxnCategory(a).localeCompare(getTxnCategory(b)) * mult;
      return 0;
    });
  }, [txns, kindFilter, sortBy, sortDir, catNameById, searchQuery]); 
  

  // Same maths as the SQL: income = -(income-account legs), expense = +(expense-account legs).
  const listTotals = useMemo(() => {
    let income = 0;
    let expense = 0;
    for (const t of visibleTxns) {
      for (const p of t.postings) {
        if (p.accounts?.type === 'income') income -= p.amount_minor;
        else if (p.accounts?.type === 'expense') expense += p.amount_minor;
      }
    }
    return { income, expense };
  }, [visibleTxns]);

  const voidOne = async (id: number) => {
    const { error } = await supabase().rpc('void_transactions', {
      p_ids: [id],
      p_reason: 'voided from reports',
    });
    if (error) { setErr(error.message); return; }
    await Promise.all([load(), loadSide()]);
  };

  if (!today || nowYear === null || pickerYear === null) {
    return (
      <AppShell title="Reports & Trends" subtitle="Loading…">
        <Card>
          <div className="p-6 text-center text-sm text-gray-400">Loading reports…</div>
        </Card>
      </AppShell>
    );
  }

  const label = ranges.length ? ranges.map(r => r.label).join(', ') : 'All time';
  const filterText = filterLabel(filters);
  const isFiltered = activeFilterCount(filters) > 0;

  // Summary bar text: "Dec '26 · All accounts · All categories".
  const periodText = mode === 'range'
    ? (rangeFrom || rangeTo ? `${rangeFrom || 'start'} → ${rangeTo || 'end'}` : 'All time')
    : label;
  const accountText = filters.accountIds.length
    ? `${filters.accountIds.length} account${filters.accountIds.length > 1 ? 's' : ''}`
    : 'All accounts';
  const categoryText = filters.categoryIds.length
    ? `${filters.categoryIds.length} categor${filters.categoryIds.length > 1 ? 'ies' : 'y'}`
    : 'All categories';
  const summaryText = `${periodText} · ${accountText} · ${categoryText}`;

  // The same removable chips, shown in the bar while the panel is collapsed.
  const periodChips = mode === 'months'
    ? months.map(r => ({ key: r.from!, text: monthChipLabel(r.from!) }))
    : mode === 'years'
      ? years.map(y => ({ key: String(y), text: String(y) }))
      : mode === 'days'
        ? days.map(r => ({ key: r.from!, text: r.label }))
        : [];
  const removePeriodChip = (key: string) => {
    if (mode === 'months') setMonths(prev => prev.filter(r => r.from !== key));
    else if (mode === 'years') setYears(prev => prev.filter(y => String(y) !== key));
    else if (mode === 'days') setDays(prev => prev.filter(r => r.from !== key));
  };
  const clearPeriod = () => {
    if (mode === 'months') setMonths([]);
    else if (mode === 'years') setYears([]);
    else if (mode === 'days') setDays([]);
  };

  // KPI comparison lines vs the previous period (from the second dashboard_summary call).
  const incomeNow = summary?.income_minor ?? 0;
  const expenseNow = summary?.expense_minor ?? 0;
  const netNow = incomeNow - expenseNow;
  const prevLabel = mode === 'months' && months.length === 1 && prevInfo
    ? monthChipLabel(prevInfo[0].from)
    : 'previous period';
  const pctCmp = (cur: number, prev: number | null, upGood: boolean): ReactNode => {
    if (prev === null || (cur === 0 && prev === 0)) return null;
    const diff = cur - prev;
    const body = prev === 0
      ? 'new'
      : `${diff >= 0 ? '▲' : '▼'} ${Math.round((Math.abs(diff) / prev) * 100)}% vs ${prevLabel}`;
    const good = upGood ? diff >= 0 : diff <= 0;
    return (
      <div title={formatINRSigned(diff)}
           className={`mt-0.5 break-words text-xs ${good ? 'text-emerald-400' : 'text-red-400'}`}>
        {body}
      </div>
    );
  };
  const prevNet = prevSummary ? prevSummary.income_minor - prevSummary.expense_minor : null;
  const netDiff = prevNet === null ? null : netNow - prevNet;
  const netCmp = netDiff === null || (netNow === 0 && prevNet === 0) ? null : (
    <div title={formatINRSigned(netDiff)}
         className={`mt-0.5 break-words text-xs ${netDiff >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
      {netDiff >= 0 ? '▲' : '▼'} {formatINRSigned(netDiff)} vs {prevLabel}
    </div>
  );
  // Average spend per day: elapsed days up to today when the period includes today.
  const spendDays = span
    ? isoDayNum(span.to < (today ?? span.to) ? span.to : (today ?? span.to)) - isoDayNum(span.from) + 1
    : 0;

  return (
    <AppShell title="Reports & Trends" subtitle={filterText ? `${label} · ${filterText}` : label}>
      {err ? <div className="mb-4"><Banner kind="error">{err}</Banner></div> : null}

      <div className="flex flex-col gap-4 sm:gap-6">
        {/* As-of-today snapshot: balances + runway, independent of period/filters. */}
        <SnapshotStrip />

        {/* Compact summary bar: the current selection + the Change button that opens the panel. */}
        <div className="rounded-lg border border-gray-800 bg-gray-900/60 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-gray-300" title={summaryText}>
              {summaryText}
            </span>
            <button type="button" onClick={() => setPanelOpen(o => !o)} aria-expanded={panelOpen}
                    className={`ml-auto min-h-10 shrink-0 rounded-lg border px-3 text-xs font-semibold ${
                      panelOpen ? 'border-blue-400 bg-blue-600 text-white'
                                : 'border-gray-700 bg-gray-900 text-gray-300 hover:text-white'
                    }`}>
              {panelOpen ? 'Done' : 'Change'}
            </button>
          </div>

          {periodChips.length || isFiltered ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {mode === 'range' ? null : (
                <Chips items={periodChips} onRemove={removePeriodChip} onClear={clearPeriod} />
              )}
              <FilterChips accounts={accounts} categories={categories}
                           value={filters} onChange={setFilters} />
            </div>
          ) : null}
        </div>

        <div>
          <div className="mb-1 text-[11px] font-semibold tracking-wide text-gray-500 uppercase">
            Selected period
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6">
          <Kpi label="Income" value={formatINR(incomeNow)} tone="text-emerald-400"
               sub={pctCmp(incomeNow, prevSummary?.income_minor ?? null, true)} />
          <Kpi label="Expenses" value={formatINR(expenseNow)} tone="text-red-400"
               sub={pctCmp(expenseNow, prevSummary?.expense_minor ?? null, false)} />
          <Kpi
            label="Net"
            className="col-span-2 sm:col-span-1"
            value={formatINRSigned(netNow)}
            tone={netNow >= 0 ? 'text-blue-400' : 'text-amber-400'}
            sub={netCmp}
          />
          {incomeNow > 0 ? (
            <Kpi label="Savings rate"
                 value={`${Math.round((netNow / incomeNow) * 100)}%`}
                 tone={netNow < 0 ? 'text-red-400' : 'text-gray-200'} />
          ) : null}
          {spendDays > 0 ? (
            <Kpi label="Avg spend/day"
                 value={formatINR(Math.round(expenseNow / spendDays))}
                 tone="text-gray-200" />
          ) : null}
          </div>
        </div>

        {panelOpen ? (
        <div className="flex flex-col gap-4 sm:gap-6">
        <Card>
          <CardTitle>Period</CardTitle>

          <div className="hide-scrollbar mb-3 flex items-center gap-2 overflow-x-auto pb-1">
            {PRESETS.map(p => (
              <button key={p.key} type="button" onClick={() => applyPreset(p)}
                      aria-pressed={activePreset === p.key}
                      className={`min-h-10 shrink-0 rounded-lg border px-3 text-xs font-semibold ${
                        activePreset === p.key
                          ? 'border-blue-400 bg-blue-600 text-white'
                          : 'border-gray-700 bg-gray-900 text-gray-400 hover:text-white'
                      }`}>
                {p.label}
              </button>
            ))}
          </div>

          <div className="mb-4 flex flex-wrap gap-1 rounded-lg border border-gray-700 bg-gray-900 p-1">
            {([
              ['months', 'Months'],
              ['range', 'Date range'],
              ['years', 'Years'],
              ['days', 'Days'],
            ] as [Mode, string][]).map(([id, text]) => (
              <button
                key={id}
                type="button"
                onClick={() => setMode(id)}
                aria-pressed={mode === id}
                className={`min-h-9 flex-1 rounded-md px-3 text-xs font-semibold sm:flex-none ${
                  mode === id ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
                }`}
              >
                {text}
              </button>
            ))}
          </div>

          {mode === 'months' ? (
            <div className="space-y-3">
              <div className="hide-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
                <span className="shrink-0 text-xs text-gray-400">Year</span>
                {[nowYear - 2, nowYear - 1, nowYear, nowYear + 1].map(y => (
                  <button key={y} type="button" onClick={() => setPickerYear(y)}
                          className={`min-h-9 shrink-0 rounded-md border px-3 text-xs font-bold ${
                            pickerYear === y
                              ? 'border-purple-500 bg-purple-600 text-white'
                              : 'border-gray-700 bg-gray-900 text-gray-400'
                          }`}>
                    {y}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-12">
                {MONTHS.map((m, i) => {
                  const r = monthRange(pickerYear, i + 1);
                  const on = months.some(x => x.from === r.from);
                  // Months after the current one are not selectable (today comes from useToday).
                  const future = pickerYear > nowYear
                    || (pickerYear === nowYear && i + 1 > Number(today.slice(5, 7)));
                  return (
                    <button key={m} type="button" onClick={() => toggleMonthRange(r)}
                            aria-pressed={on} disabled={future}
                            className={`min-h-11 rounded-lg border text-xs font-semibold ${
                              future ? 'cursor-not-allowed border-gray-800 bg-gray-900 text-gray-600 opacity-40'
                                     : on ? 'border-blue-400 bg-blue-600 text-white'
                                          : 'border-gray-700 bg-gray-900 text-gray-400 hover:text-white'
                            }`}>
                      {m}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {mode === 'range' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="From" htmlFor="rg-from">
                <input id="rg-from" type="date" value={rangeFrom}
                       onChange={e => setRangeFrom(e.target.value)} className={inputCls} />
              </Field>
              <Field label="To" htmlFor="rg-to">
                <input id="rg-to" type="date" value={rangeTo}
                       onChange={e => setRangeTo(e.target.value)} className={inputCls} />
              </Field>
            </div>
          ) : null}

          {mode === 'years' ? (
            <div className="flex flex-wrap gap-2">
              {[nowYear - 4, nowYear - 3, nowYear - 2, nowYear - 1, nowYear, nowYear + 1].map(y => (
                <button key={y} type="button" onClick={() => toggleYear(y)} aria-pressed={years.includes(y)}
                        className={`min-h-11 rounded-lg border px-4 text-sm font-bold ${
                          years.includes(y) ? 'border-blue-400 bg-blue-600 text-white'
                                            : 'border-gray-700 bg-gray-900 text-gray-400'
                        }`}>
                  {y}
                </button>
              ))}
            </div>
          ) : null}

          {mode === 'days' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Add a day" htmlFor="day-input">
                  <input id="day-input" type="date" value={dayInput}
                         onChange={e => setDayInput(e.target.value)} className={inputCls} />
                </Field>
                <button type="button" className={btn('primary')}
                        onClick={() => {
                          if (!dayInput) return;
                          const r = dayRange(dayInput);
                          setDays(prev => (prev.some(x => x.from === r.from) ? prev : [...prev, r].sort((a, b) => (a.from! < b.from! ? -1 : 1))));
                          setDayInput('');
                        }}>
                  Add
                </button>
              </div>
            </div>
          ) : null}
        </Card>

        <ReportFilters
          accounts={accounts}
          categories={categories}
          value={filters}
          onChange={setFilters}
        />
        </div>
        ) : null}

        <CashflowCharts summary={summary} filtered={isFiltered} />

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6">
          <CategoryTrend trend={trend} filtered={isFiltered} categories={categories} />
          <InvestmentsPanel trend={invTrend} categoryFilterActive={filters.categoryIds.length > 0} />
        </div>

        <Card className="p-0 sm:p-0">
          <div className="flex flex-col gap-3 border-b border-gray-800 p-4">
            <h2 className="text-base font-semibold text-gray-100 sm:text-lg">
              Matching transactions ({visibleTxns.length}{txns.length === LIST_LIMIT ? '+' : ''})
            </h2>
            <p className="tabular text-xs text-gray-400">
              On this list: Income <span className="text-emerald-400">{formatINR(listTotals.income)}</span>
              {' · '}Expenses <span className="text-red-400">{formatINR(listTotals.expense)}</span>
              {txns.length === LIST_LIMIT ? ` · first ${LIST_LIMIT} only` : ''}
            </p>

            <div className="flex flex-wrap items-center justify-between gap-2">
              
              {/* Group the toggle and search together */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex rounded-lg border border-gray-700 bg-gray-900 p-0.5">
                  {(['all', 'expense', 'income', 'transfer'] as KindFilter[]).map(k => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setKindFilter(k)}
                      className={`min-h-8 rounded-md px-2.5 text-xs font-semibold capitalize transition-colors ${
                        kindFilter === k ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      {k}
                    </button>
                  ))}
                </div>

                <input
                  type="search"
                  placeholder="Search transactions..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="min-h-8 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-white placeholder-gray-500 sm:w-48"
                />
              </div>

              {/* Sort controls remain here */}
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-gray-400">Sort:</span>
                <select
                  aria-label="Sort transactions by"
                  value={sortBy}
                  onChange={e => setSortBy(e.target.value as SortField)}
                  className="min-h-8 rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-white"
                >
                  <option value="date">Date</option>
                  <option value="amount">Amount</option>
                  <option value="payee">Payee</option>
                  <option value="category">Category</option>
                </select>
                <button
                  type="button"
                  onClick={() => setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'))}
                  className="min-h-8 rounded-lg border border-gray-700 bg-gray-900 px-2.5 text-xs font-bold text-gray-300 hover:text-white"
                >
                  {sortDir === 'asc' ? '↑ Asc' : '↓ Desc'}
                </button>
              </div>
            </div>
          </div>

          {isLoading ? (
            <div className="p-8 text-center text-sm text-gray-500">Loading ledger…</div>
          ) : visibleTxns.length === 0 ? (
            <div className="p-8 text-center text-sm text-gray-500">Nothing matches this selection.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-gray-800 bg-gray-900/50 text-xs text-gray-400">
                    <th className="p-3">Date</th>
                    <th className="p-3">Payee / Category</th>
                    <th className="p-3">Postings</th>
                    <th className="w-24 p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleTxns.map(t => {
                    const catLeg = t.postings.find(p => p.category_id != null);
                    const catLabel = catLeg?.category_id ? catNameById[catLeg.category_id] : (t.kind === 'transfer' ? 'Transfer' : null);
                    return (
                      <tr key={t.id} className="border-b border-gray-800/60 hover:bg-gray-700/20">
                        <td className="tabular whitespace-nowrap p-3 text-sm text-gray-300">{t.txn_date}</td>
                        <td className="p-3">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-gray-100">{t.payee || '—'}</span>
                            {catLabel ? (
                              <span className="rounded bg-gray-900 px-1.5 py-0.5 text-[10px] font-medium text-blue-300">
                                {catLabel}
                              </span>
                            ) : null}
                          </div>
                          <div className="max-w-xs truncate font-mono text-[11px] text-gray-500">{t.notes || t.narration}</div>
                        </td>
                        <td className="p-3">
                          {t.postings.map(p => (
                            <div key={p.id} className="flex items-baseline justify-between gap-3">
                              <span className="min-w-0 truncate text-xs text-gray-400">{p.accounts?.name ?? '—'}</span>
                              <span className={`tabular shrink-0 text-xs ${
                                p.accounts?.type === 'expense' || p.accounts?.type === 'income'
                                  ? 'text-gray-500'
                                  : p.amount_minor < 0 ? 'text-red-400' : 'text-emerald-400'
                              }`}>
                                {formatINRSigned(p.amount_minor)}
                              </span>
                            </div>
                          ))}
                        </td>
                        <td className="p-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => setEditingTxn(t)}
                              title="Edit Transaction"
                              className="min-h-9 min-w-9 rounded text-gray-400 hover:bg-gray-700 hover:text-blue-400"
                            >
                              ✏️
                            </button>
                            <button
                              type="button"
                              onClick={() => void voidOne(t.id)}
                              title="Void Transaction"
                              className="min-h-9 min-w-9 rounded text-gray-400 hover:bg-gray-700 hover:text-red-400"
                            >
                              🗑️
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      <EditTxnModal
        txn={editingTxn}
        accounts={accounts}
        categories={categories}
        sysExpenseAcc={sysExpenseAcc}
        sysIncomeAcc={sysIncomeAcc}
        onClose={() => setEditingTxn(null)}
        onSaved={async () => { await Promise.all([load(), loadSide()]); }}
      />
    </AppShell>
  );
}

function Kpi({ label, value, tone, sub, className }: {
  label: string; value: string; tone: string; sub?: ReactNode; className?: string;
}) {
  return (
    <div className={`min-w-0 rounded-xl border border-gray-800 bg-gray-800/60 p-4 ${className ?? ''}`}>
      <div className="text-xs text-gray-400">{label}</div>
      <div className={`tabular mt-1 text-lg sm:text-xl font-bold ${tone}`}>{value}</div>
      {sub}
    </div>
  );
}

function Chips({
  items, onRemove, onClear,
}: { items: { key: string; text: string }[]; onRemove: (key: string) => void; onClear: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {items.length === 0 ? <span className="text-xs text-gray-500">All time</span> : null}
      {items.map(i => (
        <span key={i.key} className="flex items-center gap-1.5 rounded-full border border-blue-700 bg-blue-900/50 px-2.5 py-1 text-xs text-blue-200">
          {i.text}
          <button type="button" onClick={() => onRemove(i.key)} aria-label={`Remove ${i.text}`}
                  className="font-bold hover:text-red-400">×</button>
        </span>
      ))}
      {items.length > 0 ? (
        <button type="button" onClick={onClear} className="ml-1 text-xs text-gray-500 underline hover:text-red-400">
          Clear all
        </button>
      ) : null}
    </div>
  );
}