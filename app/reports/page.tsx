'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppShell from '@/components/AppShell';
import EditTxnModal from '@/components/EditTxnModal';
import ReportFilters, { FilterChips } from '@/components/ReportFilters';
import CashflowCombo from '@/components/reports/CashflowCombo';
import PeriodKpiRow from '@/components/reports/PeriodKpiRow';
import ReportPrintView from '@/components/reports/ReportPrintView';
import SnapshotStrip from '@/components/reports/SnapshotStrip';
import SpendingBreakdown, { UNCAT_CATEGORY_ID, type ListFocus } from '@/components/reports/SpendingBreakdown';
import SpendingPace from '@/components/reports/SpendingPace';
import { Banner, Card, Field, btn, inputCls } from '@/components/ui';
import {
  addDaysISO, dayRange, endOfMonthISO, monthRange, shortMonthLabel, startOfMonthISO, yearRange, type DateRange,
} from '@/lib/dates';
import { formatINR, formatINRSigned } from '@/lib/money';
import {
  EMPTY_FILTERS, activeFilterCount, filterLabel, idsOrNull, rangesToPayload, spanOf, toggleId,
  type RangePayload, type ReportFilterState,
} from '@/lib/reportFilters';
import { buildReportModel, type ReportModel } from '@/lib/reports/buildReport';
import { exportReportExcel } from '@/lib/reports/exportExcel';
import { supabase } from '@/lib/supabase';
import type {
  AccountRow, CategoryRow, DashboardSummary,
  ReportsAnalytics, TxnRow,
} from '@/lib/types';
import { useToday } from '@/lib/use-today';

type Mode = 'months' | 'range' | 'years' | 'days';
type KindFilter = 'all' | 'expense' | 'income' | 'transfer';
type SortField = 'date' | 'amount' | 'payee' | 'category';
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const LIST_LIMIT = 500;

/* Monochrome stroke icons — same ICON pattern as app/page.tsx so the row-action
   buttons' hover:text-* classes actually recolor them (emoji glyphs ignore color). */
const ICON = {
  viewBox: '0 0 24 24',
  className: 'w-4 h-4 shrink-0',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
} as const;
const PencilIcon = (<svg {...ICON}><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" /></svg>);
const TrashIcon = (<svg {...ICON}><path d="M3 6h18" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /><path d="M10 11v6" /><path d="M14 11v6" /></svg>);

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
  { key: 'last3', label: '3M', ranges: t => lastNMonths(t, 3) },
  { key: 'thisFY', label: 'This FY', ranges: t => fyMonths(fyStartYear(t)) },
  { key: 'lastFY', label: 'Last FY', ranges: t => fyMonths(fyStartYear(t) - 1) },
  { key: 'last12', label: '12M', ranges: t => lastNMonths(t, 12) },
  // No ranges = the RPC's all-time branch, which is also what an empty selection means.
  { key: 'all', label: 'All', ranges: () => [] },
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
  const [analytics, setAnalytics] = useState<ReportsAnalytics | null>(null);
  // Unfiltered-by-category copy of reports_analytics (donut + category rows only);
  // Top payees keep the filtered call. Null when no category filter is active.
  const [analyticsAll, setAnalyticsAll] = useState<ReportsAnalytics | null>(null);
  const [firstTxnDate, setFirstTxnDate] = useState<string | null>(null);
  const [txns, setTxns] = useState<TxnRow[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [sysExpenseAcc, setSysExpenseAcc] = useState<number | null>(null);
  const [sysIncomeAcc, setSysIncomeAcc] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  // Phase E2: mounted only between "Export PDF" and afterprint.
  const [printModel, setPrintModel] = useState<ReportModel | null>(null);

  // Account / category filters (applied in SQL)
  const [filters, setFilters] = useState<ReportFilterState>(EMPTY_FILTERS);

  // List-only: kind filter, sort & edit
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [sortBy, setSortBy] = useState<SortField>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [editingTxn, setEditingTxn] = useState<TxnRow | null>(null);
  // Two-step inline void confirmation (house pattern, see app/settings/page.tsx):
  // the trash button swaps to "Confirm?" / "Cancel" on the row — no window.confirm.
  const [voidConfirmId, setVoidConfirmId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  // Inspect-only focus for the right-hand list: set by clicking a breakdown row,
  // never touches the global filters, so the SQL fetch is untouched.
  const [listFocus, setListFocus] = useState<ListFocus | null>(null);

  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');
  const [pickerYear, setPickerYear] = useState<number | null>(null);
  const [months, setMonths] = useState<DateRange[]>([]);
  const [years, setYears] = useState<number[]>([]);
  const [dayInput, setDayInput] = useState('');
  const [days, setDays] = useState<DateRange[]>([]);
  // Tracks the `today` value used to seed the default ranges, so we initialize
  // exactly once when `today` first becomes available (derive-during-render).
  const [seededToday, setSeededToday] = useState<string | null>(null);

  // Newest request wins; older responses are ignored.
  const mainReq = useRef(0);

  // Seed default ranges the first time `today` is known (derive state during
  // render rather than an effect; each setter keeps its "only if empty" guard).
  if (today && today !== seededToday) {
    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7));

    setSeededToday(today);
    setRangeFrom(prev => prev || `${y}-01-01`);
    setRangeTo(prev => prev || today);
    setPickerYear(prev => prev ?? y);
    setYears(prev => (prev.length ? prev : [y]));
    setMonths(prev => (prev.length ? prev : [monthRange(y, m)]));
    setDays(prev => (prev.length ? prev : [dayRange(today)]));
  }

  const ranges: DateRange[] = useMemo(() => {
    if (mode === 'months') return months;
    if (mode === 'years') return years.map(y => yearRange(y));
    if (mode === 'days') return days;
    return [{ from: rangeFrom || null, to: rangeTo || null, label: 'Custom range' }];
  }, [mode, months, years, days, rangeFrom, rangeTo]);

  const payload = useMemo(() => rangesToPayload(ranges), [ranges]);
  const span = useMemo(() => spanOf(payload), [payload]);

  // Auto-clear the inspect focus whenever a global filter changes (date ranges,
  // accounts, or categories). Derive-during-render (house pattern, same as the
  // range seeding below) instead of an effect.
  const globalFilterSig = JSON.stringify([payload, filters.accountIds, filters.categoryIds]);
  const [prevGlobalFilterSig, setPrevGlobalFilterSig] = useState(globalFilterSig);
  if (globalFilterSig !== prevGlobalFilterSig) {
    setPrevGlobalFilterSig(globalFilterSig);
    setListFocus(null);
  }

  /** Breakdown row click: focus that row's slice, or clear when already focused. */
  const toggleListFocus = (f: ListFocus) =>
    setListFocus(prev => (prev !== null
      && prev.type === f.type && prev.id === f.id && prev.side === f.side
      && prev.label.toLowerCase() === f.label.toLowerCase()
      ? null : f));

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

  // Esc closes the panel while it is open.
  useEffect(() => {
    if (!panelOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPanelOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panelOpen]);

  // Auto-compact overlay past scrollY > 220, hide below 180 (hysteresis, desktop
  // only). Setters live strictly inside the listeners — nothing synchronous in
  // the effect body.
  const [compactHeader, setCompactHeader] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onScroll = () => {
      if (!mq.matches) return;
      const y = window.scrollY;
      if (y > 220) setCompactHeader(true);
      else if (y < 180) setCompactHeader(false);
    };
    const onMqChange = (e: MediaQueryListEvent) => { if (!e.matches) setCompactHeader(false); };
    window.addEventListener('scroll', onScroll, { passive: true });
    mq.addEventListener('change', onMqChange);
    return () => {
      window.removeEventListener('scroll', onScroll);
      mq.removeEventListener('change', onMqChange);
    };
  }, []);

  // Compact band KPI values — same derivations/cues as PeriodKpiRow (props-driven).
  const compactIncome = summary?.income_minor ?? 0;
  const compactExpense = summary?.expense_minor ?? 0;
  const compactNet = compactIncome - compactExpense;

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
  useEffect(() => { void (async () => { await loadReference(); })(); }, [loadReference]);

  // Summary cards + charts + transaction list: same date ranges and filters, all in SQL.
  const load = useCallback(async () => {
    if (!today) return;
    const my = ++mainReq.current;
    setIsLoading(true);
    setErr(null);
    setPrevSummary(null); // never show a stale comparison while loading
    setAnalytics(null);   // never show a stale spending breakdown while loading
    setAnalyticsAll(null);
    setFirstTxnDate(null); // never show a stale Avg spend/day basis while loading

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
    const or = payload
      .map(r => `and(txn_date.gte.${r.from},txn_date.lte.${r.to})`)
      .join(',');
    if (payload.length) q = q.or(or);
    if (accIds.length) q = q.in('fa.account_id', accIds);
    if (catIds.length) q = q.in('fc.category_id', catIds);

    // Earliest matching transaction date (same filters as the list query) — the basis
    // for Avg spend/day. The 500-row `txns` slice is desc-ordered and can truncate,
    // so this is a separate ascending limit-1 read.
    let fq = db
      .from('transactions')
      .select([
        'txn_date',
        accIds.length ? 'fa:postings!inner(account_id)' : '',
        catIds.length ? 'fc:postings!inner(category_id)' : '',
      ].filter(Boolean).join(','))
      .is('voided_at', null)
      .neq('kind', 'opening')
      .order('txn_date', { ascending: true })
      .limit(1);
    if (payload.length) fq = fq.or(or);
    if (accIds.length) fq = fq.in('fa.account_id', accIds);
    if (catIds.length) fq = fq.in('fc.category_id', catIds);

    const [sumRes, prevRes, txnRes, firstTxnRes, analyticsRes, analyticsAllRes] = await Promise.all([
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
      fq,
      // Spending breakdown + Top payees: same ranges/filters as dashboard_summary.
      db.rpc('reports_analytics', {
        p_ranges: payload,
        p_account_ids: idsOrNull(accIds),
        p_category_ids: idsOrNull(catIds),
        p_granularity: 'auto',
        p_top_n: 6,
      }),
      // Category-highlight copy: unfiltered-by-category breakdown for the donut +
      // category rows; Top payees stay on the filtered call. Skipped when unfiltered
      // (no extra RPC), so the panel never collapses to a single row on selection.
      catIds.length
        ? db.rpc('reports_analytics', {
            p_ranges: payload,
            p_account_ids: idsOrNull(accIds),
            p_category_ids: null,
            p_granularity: 'auto',
            p_top_n: 6,
          })
        : Promise.resolve({ data: null, error: null }),
    ]);
    if (my !== mainReq.current) return;

    if (sumRes.error || txnRes.error || analyticsRes.error) {
      setErr(sumRes.error?.message ?? txnRes.error?.message ?? analyticsRes.error?.message ?? 'Unknown error');
    }
    setSummary((sumRes.data as DashboardSummary) ?? null);
    setTxns(((txnRes.data ?? []) as unknown) as TxnRow[]);
    // First-txn errors are ignored too: only the Avg spend/day basis depends on it.
    setFirstTxnDate(((firstTxnRes.data as { txn_date: string }[] | null)?.[0]?.txn_date) ?? null);
    // Previous-period errors are ignored on purpose: main figures stand alone.
    setPrevSummary(prevRes && !prevRes.error ? ((prevRes.data as DashboardSummary | null) ?? null) : null);
    setAnalytics(analyticsRes && !analyticsRes.error ? ((analyticsRes.data as ReportsAnalytics | null) ?? null) : null);
    // Highlight-copy errors are ignored on purpose: fall back to the filtered breakdown.
    setAnalyticsAll(analyticsAllRes && !analyticsAllRes.error ? ((analyticsAllRes.data as ReportsAnalytics | null) ?? null) : null);
    setIsLoading(false);
  }, [today, payload, filters, prevInfo]);
  useEffect(() => { void (async () => { await load(); })(); }, [load]);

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
      
      // 3. Inspect focus from a breakdown row click — client-side only; the
      //    global filters and the SQL fetch are untouched.
      if (listFocus) {
        const sideOk = listFocus.side === 'income'
          ? t.postings.some(p => p.accounts?.type === 'income')
          : t.postings.some(p => p.accounts?.type === 'expense');
        if (!sideOk) return false;
        if (listFocus.type === 'payee') {
          const want = listFocus.label.trim().toLowerCase();
          if ((t.payee ?? '').trim().toLowerCase() !== want) return false;
        } else if (listFocus.id === null) {
          // Uncategorised: no category leg at all, or the real 'Uncategorised'
          // category (id 13) — reports_analytics buckets NULL legs under -1.
          const catLeg = t.postings.find(p => p.category_id != null);
          if (catLeg && catLeg.category_id !== UNCAT_CATEGORY_ID) return false;
        } else if (t.postings.find(p => p.category_id != null)?.category_id !== listFocus.id) {
          return false;
        }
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
  }, [txns, kindFilter, sortBy, sortDir, catNameById, searchQuery, listFocus]); 
  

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
    await load();
  };

  // While the print view is mounted, temporarily retitle the tab so the
  // browser's "Save as PDF" suggests the same stem as the Excel export
  // (money-report_<from>_<to>, or money-report_all — exportExcel decision 6).
  useEffect(() => {
    if (!printModel) return;
    const prevTitle = document.title;
    document.title = printModel.span
      ? `money-report_${printModel.span.from}_${printModel.span.to}`
      : 'money-report_all';
    const afterPrint = () => {
      document.title = prevTitle;
      setPrintModel(null);
    };
    window.addEventListener('afterprint', afterPrint);
    return () => {
      window.removeEventListener('afterprint', afterPrint);
      document.title = prevTitle;
    };
  }, [printModel]);

  if (!today || nowYear === null || pickerYear === null) {
    return (
      <AppShell wide contentWidth="max-w-[1440px] 2xl:max-w-[1920px]" title="Reports & Trends" subtitle="Loading…">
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

  // Label for the KPI comparison lines (computed in PeriodKpiRow).
  const prevLabel = mode === 'months' && months.length === 1 && prevInfo
    ? monthChipLabel(prevInfo[0].from)
    : 'previous period';

  // Excel export (Phase E1): build the full model (all pages, RPCs, balances)
  // and hand it to the xlsx writer. Any failure shows an error and saves no
  // file — buildReportModel throws on fetch errors and safety-cap hits.
  const handleExportExcel = async () => {
    if (exporting || !today) return;
    setExporting(true);
    setExportError(null);
    try {
      const model = await buildReportModel({
        ranges: payload,
        prevRanges: prevInfo,
        accountIds: filters.accountIds,
        categoryIds: filters.categoryIds,
        today,
        accounts,
        categories,
        periodText,
      });
      await exportReportExcel(model);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  // PDF export (Phase E2): build the SAME model as Excel (fail-closed — any
  // fetch error or safety-cap hit shows the banner and opens NO dialog), mount
  // the print view, wait for it to commit AND paint, then open the browser
  // print dialog. afterprint (see effect below) restores the title and
  // unmounts the print view.
  const handleExportPdf = async () => {
    if (exporting || !today) return;
    setExporting(true);
    setExportError(null);
    try {
      const model = await buildReportModel({
        ranges: payload,
        prevRanges: prevInfo,
        accountIds: filters.accountIds,
        categoryIds: filters.categoryIds,
        today,
        accounts,
        categories,
        periodText,
      });
      setPrintModel(model);
      await new Promise<void>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
      window.print();
    } catch (e) {
      setPrintModel(null);
      setExportError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <AppShell wide contentWidth="max-w-[1440px] 2xl:max-w-[1920px]" title="Reports & Trends" subtitle={filterText ? `${label} · ${filterText}` : label}>
      {err ? <div className="mb-4 print:hidden"><Banner kind="error">{err}</Banner></div> : null}
      {exportError ? <div className="mb-4 print:hidden"><Banner kind="error">Export failed: {exportError}</Banner></div> : null}

      <div className="flex flex-col gap-4 sm:gap-6 print:hidden">
        {/* As-of-today snapshot: balances + runway, independent of period/filters. */}
        <SnapshotStrip />

        {/* Compact summary bar: selection + removable chips on the left, actions on the right. */}
        <div className="surface-panel flex flex-wrap items-center gap-2.5 py-2 px-3.5">
          <span className="min-w-0 truncate text-xs text-gray-300" title={summaryText}>
            {summaryText}
          </span>
          {mode !== 'range' && periodChips.length ? (
            <Chips items={periodChips} onRemove={removePeriodChip} onClear={clearPeriod} showClear={false} />
          ) : null}
          {isFiltered ? (
            <FilterChips accounts={accounts} categories={categories}
                         value={filters} onChange={setFilters} showClear={false} />
          ) : null}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button type="button" onClick={() => { void handleExportExcel(); }}
                    disabled={exporting || isLoading}
                    title="Download an Excel workbook of this report (investments excluded)"
                    className="min-h-10 shrink-0 cursor-pointer rounded-lg border border-gray-700 bg-gray-900 px-3 text-xs font-semibold text-gray-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50">
              {exporting ? 'Exporting…' : 'Export Excel'}
            </button>
            <button type="button" onClick={() => { void handleExportPdf(); }}
                    disabled={exporting || isLoading}
                    title="Open a print-ready PDF view of this report (investments excluded)"
                    className="min-h-10 shrink-0 cursor-pointer rounded-lg border border-gray-700 bg-gray-900 px-3 text-xs font-semibold text-gray-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50">
              {exporting ? 'Exporting…' : 'Export PDF'}
            </button>
            {periodChips.length || isFiltered ? (
              <button type="button"
                      onClick={() => { clearPeriod(); setFilters(EMPTY_FILTERS); }}
                      className="cursor-pointer text-xs text-slate-400 underline hover:text-red-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                Clear all
              </button>
            ) : null}
            <button type="button" onClick={() => setPanelOpen(o => !o)} aria-expanded={panelOpen}
                    className={`min-h-10 shrink-0 cursor-pointer rounded-lg border px-3 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                      panelOpen ? 'border-blue-400 bg-blue-600 text-white'
                                : 'border-gray-700 bg-gray-900 text-gray-300 hover:text-white'
                    }`}>
              {panelOpen ? 'Done' : 'Change'}
            </button>
          </div>
        </div>

        {/* Expanded filter panel, directly under the summary bar: Period left, Accounts & Categories right. */}
        {panelOpen ? (
          <div className="surface-panel grid grid-cols-1 gap-4 p-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(280px,1fr)] lg:gap-5">
            <div className="min-w-0">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <div className="flex w-fit items-center gap-1 rounded-lg border border-gray-700 bg-gray-900 p-1">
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
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                        mode === id ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      {text}
                    </button>
                  ))}
                </div>
                {mode === 'months' ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-gray-400">Year</span>
                    {[nowYear - 2, nowYear - 1, nowYear, nowYear + 1].map(y => (
                      <button key={y} type="button" onClick={() => setPickerYear(y)}
                              aria-pressed={pickerYear === y}
                              className={`cursor-pointer rounded-md border px-2 py-1 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                                pickerYear === y
                                  ? 'border-blue-400 bg-blue-600 text-white'
                                  : 'border-gray-700 bg-gray-900 text-gray-400 hover:text-white'
                              }`}>
                        {y}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="mb-3 flex flex-wrap items-center gap-1.5">
                {PRESETS.map(p => (
                  <button key={p.key} type="button" onClick={() => applyPreset(p)}
                          aria-pressed={activePreset === p.key}
                          className={`shrink-0 cursor-pointer rounded-full border px-2.5 py-1 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                            activePreset === p.key
                              ? 'border-blue-400 bg-blue-600 text-white'
                              : 'border-gray-700 bg-gray-900 text-gray-400 hover:text-white'
                          }`}>
                    {p.label}
                  </button>
                ))}
              </div>

              {mode === 'months' ? (
                <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                  {MONTHS.map((m, i) => {
                    const r = monthRange(pickerYear, i + 1);
                    const on = months.some(x => x.from === r.from);
                    // Months after the current one are not selectable (today comes from useToday).
                    const future = pickerYear > nowYear
                      || (pickerYear === nowYear && i + 1 > Number(today.slice(5, 7)));
                    return (
                      <button key={m} type="button" onClick={() => toggleMonthRange(r)}
                              aria-pressed={on} disabled={future}
                              className={`cursor-pointer rounded-lg border py-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed ${
                                future ? 'border-gray-800 bg-gray-900 text-gray-600 opacity-40'
                                       : on ? 'border-blue-400 bg-blue-600 text-white'
                                            : 'border-gray-700 bg-gray-900 text-gray-400 hover:text-white'
                              }`}>
                        {m}
                      </button>
                    );
                  })}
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
                            className={`cursor-pointer rounded-lg border px-3 py-1.5 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                              years.includes(y) ? 'border-blue-400 bg-blue-600 text-white'
                                                : 'border-gray-700 bg-gray-900 text-gray-400'
                            }`}>
                      {y}
                    </button>
                  ))}
                </div>
              ) : null}

              {mode === 'days' ? (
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
              ) : null}
            </div>

            <div className="min-w-0 lg:border-l lg:border-slate-800/80 lg:pl-5">
              <ReportFilters
                accounts={accounts}
                categories={categories}
                value={filters}
                onChange={setFilters}
              />
            </div>
          </div>
        ) : null}

        {(isLoading || err) && summary === null ? (
          <KpiRowSkeleton />
        ) : (
          <PeriodKpiRow
            summary={summary}
            prevSummary={prevSummary}
            prevLabel={prevLabel}
            span={span}
            today={today}
            firstTxnDate={firstTxnDate}
            kindFilter={kindFilter === 'transfer' ? 'all' : kindFilter}
            onToggleKind={k => setKindFilter(prev => (prev === k ? 'all' : k))}
          />
        )}

        {/* Compact bar overlay: fixed flush under the AppShell wide header (77px),
            slides in past scrollY > 220 and out below 180. The in-flow 3-row block
            above never changes height, so the page cannot shift/flicker. */}
        <div aria-hidden={!compactHeader} inert={!compactHeader}
             className={`hidden md:block fixed left-56 right-0 top-[77px] z-20 border-b border-slate-800/80 bg-gray-950/95 backdrop-blur transition-all duration-150 print:hidden ${
               compactHeader ? 'opacity-100 translate-y-0 pointer-events-auto'
                             : 'opacity-0 -translate-y-2 pointer-events-none'
             }`}>
          <div className="mx-auto w-full max-w-[1440px] 2xl:max-w-[1920px] px-6 py-2">
            <div className="space-y-1.5">
              <div className="surface-panel flex flex-wrap items-center gap-2 px-3 py-1.5">
                <span className="min-w-0 truncate text-xs text-gray-300" title={summaryText}>
                  {summaryText}
                </span>
                <button type="button" onClick={() => { void handleExportExcel(); }}
                        disabled={exporting || isLoading}
                        title="Download an Excel workbook of this report (investments excluded)"
                        className="shrink-0 cursor-pointer rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs font-semibold text-gray-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50">
                  {exporting ? 'Exporting…' : 'Export Excel'}
                </button>
                <button type="button" onClick={() => { void handleExportPdf(); }}
                        disabled={exporting || isLoading}
                        title="Open a print-ready PDF view of this report (investments excluded)"
                        className="shrink-0 cursor-pointer rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs font-semibold text-gray-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50">
                  {exporting ? 'Exporting…' : 'Export PDF'}
                </button>
                <button type="button" onClick={() => setPanelOpen(o => !o)} aria-expanded={panelOpen}
                        className={`shrink-0 cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                          panelOpen ? 'border-blue-400 bg-blue-600 text-white'
                                    : 'border-gray-700 bg-gray-900 text-gray-300 hover:text-white'
                        }`}>
                  {panelOpen ? 'Done' : 'Change'}
                </button>
                {periodChips.length || isFiltered ? (
                  <>
                    {mode === 'range' ? null : (
                      <Chips items={periodChips} onRemove={removePeriodChip} onClear={clearPeriod} showClear={false} />
                    )}
                    <FilterChips accounts={accounts} categories={categories}
                                 value={filters} onChange={setFilters} showClear={false} />
                    <button type="button"
                            onClick={() => { clearPeriod(); setFilters(EMPTY_FILTERS); }}
                            className="cursor-pointer text-xs text-slate-400 underline hover:text-red-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                      Clear all
                    </button>
                  </>
                ) : null}
              </div>
              <SnapshotStrip compact>
                <span className="whitespace-nowrap border-l border-slate-700 pl-4">
                  <span className="text-gray-400">Income</span>{' '}
                  <span className="font-semibold text-emerald-400">{formatINR(compactIncome)}</span>
                </span>
                <span className="whitespace-nowrap">
                  <span className="text-gray-400">Expenses</span>{' '}
                  <span className="font-semibold text-rose-400">{formatINR(compactExpense)}</span>
                </span>
                <span className="whitespace-nowrap">
                  <span className="text-gray-400">Net</span>{' '}
                  <span className={`font-semibold ${compactNet >= 0 ? 'text-blue-400' : 'text-amber-400'}`}>
                    {formatINRSigned(compactNet)}
                  </span>
                </span>
                <span className="whitespace-nowrap">
                  <span className="text-gray-400">Savings rate</span>{' '}
                  <span className={`font-semibold ${compactNet < 0 ? 'text-rose-400' : 'text-gray-200'}`}>
                    {compactIncome > 0 ? `${Math.round((compactNet / compactIncome) * 100)}%` : '—'}
                  </span>
                </span>
              </SnapshotStrip>
            </div>
          </div>
        </div>

        {/* 2xl split workspace: charts/trends left (~60%), sticky transactions right (~40%).
            Below 2xl the wrapper collapses to the current single-column stack. */}
        <div className="grid grid-cols-1 gap-6 2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] 2xl:items-start">
          <div className="min-w-0 flex flex-col gap-6">
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch 2xl:grid-cols-1">
              <div className="min-w-0 lg:col-span-7 2xl:col-span-1">
                {(isLoading || err) && analytics === null ? (
                  <BreakdownSkeleton />
                ) : (
                  <SpendingBreakdown
                    analytics={analytics}
                    breakdown={analyticsAll}
                    filtered={isFiltered}
                    categoryFilterIds={filters.categoryIds}
                    onCategoryClick={id => setFilters(f => ({ ...f, categoryIds: toggleId(f.categoryIds, id) }))}
                    activePayee={searchQuery.trim() ? searchQuery : null}
                    listFocus={listFocus}
                    onToggleFocus={toggleListFocus}
                    scopedTxnCount={txns.length}
                  />
                )}
              </div>
              <div className="min-w-0 lg:col-span-5 2xl:col-span-1">
                {(isLoading || err) && summary === null ? (
                  <CashflowSkeleton />
                ) : (
                  <CashflowCombo summary={summary} filtered={isFiltered} span={span} />
                )}
              </div>
            </div>

            <SpendingPace
              today={today}
              accountIds={filters.accountIds}
              categoryIds={filters.categoryIds}
              selectedCategoryIds={filters.categoryIds}
              onSelectCategory={id => setFilters(f => ({ ...f, categoryIds: toggleId(f.categoryIds, id) }))}
            />
          </div>

          {/* Right: sticky, independently scrollable matching transactions */}
          <Card className={`surface-panel p-0 sm:p-0 transition-[top,max-height] duration-150 2xl:sticky 2xl:flex 2xl:flex-col 2xl:overflow-hidden ${
            compactHeader
              ? '2xl:top-[170px] 2xl:max-h-[calc(100vh-186px)]'
              : '2xl:top-[93px] 2xl:max-h-[calc(100vh-110px)]'
          }`}>
          <div className="flex shrink-0 flex-col gap-3 border-b border-gray-800 p-4">
            <h2 className="text-base font-semibold text-gray-100 sm:text-lg">
              Matching transactions ({visibleTxns.length}{txns.length === LIST_LIMIT ? '+' : ''})
            </h2>
            <p className="tabular text-xs text-gray-400">
              On this list: Income <span className="text-emerald-400">{formatINR(listTotals.income)}</span>
              {' · '}Expenses <span className="text-rose-400">{formatINR(listTotals.expense)}</span>
              {txns.length === LIST_LIMIT ? ` · first ${LIST_LIMIT} only` : ''}
            </p>

            {/* Inspect-focus bar: shown whenever a breakdown row focuses this list. */}
            {listFocus ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-500/40 bg-blue-500/10 px-2.5 py-1.5 text-xs">
                <span className="min-w-0 truncate text-gray-200">
                  Showing: <span className="font-semibold text-blue-300">{listFocus.label}</span>
                </span>
                <span className="ml-auto flex shrink-0 items-center gap-1.5">
                  {listFocus.type === 'category' && listFocus.id !== null ? (
                    <button
                      type="button"
                      onClick={() => {
                        const id = listFocus.id as number;
                        setListFocus(null);
                        setFilters(f => ({ ...f, categoryIds: [id] }));
                      }}
                      title="Apply this category as a global page filter (KPIs, payees, cashflow)"
                      className="min-h-8 cursor-pointer rounded-md border border-blue-500/50 bg-blue-600/20 px-2 py-1 font-semibold text-blue-200 transition hover:bg-blue-600/40 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                    >
                      Filter whole page ↗
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setListFocus(null)}
                    title="Clear the focus and restore the full list"
                    className="min-h-8 cursor-pointer rounded-md border border-gray-600 px-2 py-1 font-semibold text-gray-300 transition hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                  >
                    Clear ×
                  </button>
                </span>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              
              {/* Group the toggle and search together */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex rounded-lg border border-gray-700 bg-gray-900 p-0.5">
                  {(['all', 'expense', 'income', 'transfer'] as KindFilter[]).map(k => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setKindFilter(k)}
                      aria-pressed={kindFilter === k}
                      className={`min-h-10 cursor-pointer rounded-md px-2.5 text-xs font-semibold capitalize transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                        kindFilter === k ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      {k}
                    </button>
                  ))}
                </div>

                <input
                  type="search"
                  aria-label="Search transactions"
                  placeholder="Search transactions..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="min-h-10 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-white placeholder:text-gray-400 sm:w-48"
                />
              </div>

              {/* Sort controls remain here */}
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-gray-400">Sort:</span>
                <select
                  aria-label="Sort transactions by"
                  value={sortBy}
                  onChange={e => setSortBy(e.target.value as SortField)}
                  className="min-h-10 rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-white"
                >
                  <option value="date">Date</option>
                  <option value="amount">Amount</option>
                  <option value="payee">Payee</option>
                  <option value="category">Category</option>
                </select>
                <button
                  type="button"
                  onClick={() => setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'))}
                  className="min-h-10 cursor-pointer rounded-lg border border-gray-700 bg-gray-900 px-2.5 text-xs font-bold text-gray-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                >
                  {sortDir === 'asc' ? '↑ Asc' : '↓ Desc'}
                </button>
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
          {isLoading ? (
            <div className="p-8 text-center text-sm text-slate-400">Loading ledger…</div>
          ) : visibleTxns.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">Nothing matches this selection.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] 2xl:min-w-0 2xl:table-fixed border-collapse text-left">
                <thead>
                  <tr className="border-b border-gray-800 bg-gray-900/50 text-xs text-gray-400">
                    <th className="p-3 2xl:w-[92px] 2xl:p-2">Date</th>
                    <th className="p-3 2xl:p-2">Payee / Category</th>
                    <th className="p-3 2xl:p-2">Postings</th>
                    <th className="w-24 p-3 2xl:p-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleTxns.map(t => {
                    const catLeg = t.postings.find(p => p.category_id != null);
                    const catLabel = catLeg?.category_id ? catNameById[catLeg.category_id] : (t.kind === 'transfer' ? 'Transfer' : null);
                    return (
                      <tr key={t.id} className="border-b border-gray-800/60 hover:bg-gray-700/20">
                        <td className="tabular whitespace-nowrap p-3 2xl:p-2 text-sm text-gray-300">{t.txn_date}</td>
                        <td className="p-3 2xl:p-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-sm font-medium text-gray-100">{t.payee || '—'}</span>
                            {catLabel ? (
                              <span className="shrink-0 rounded bg-gray-900 px-1.5 py-0.5 text-[11px] font-medium text-blue-300">
                                {catLabel}
                              </span>
                            ) : null}
                          </div>
                          <div className="max-w-xs truncate 2xl:max-w-[180px] font-mono text-[11px] text-slate-400">{t.notes || t.narration}</div>
                        </td>
                        <td className="p-3 2xl:p-2">
                          {t.postings.map(p => (
                            <div key={p.id} className="flex items-baseline justify-between gap-3">
                              <span className="min-w-0 truncate text-xs text-gray-400">{p.accounts?.name ?? '—'}</span>
                              <span className={`tabular shrink-0 text-xs ${
                                p.accounts?.type === 'expense' || p.accounts?.type === 'income'
                                  ? 'text-slate-400'
                                  : p.amount_minor < 0 ? 'text-rose-400' : 'text-emerald-400'
                              }`}>
                                {formatINRSigned(p.amount_minor)}
                              </span>
                            </div>
                          ))}
                        </td>
                        <td className="p-3 2xl:p-2 text-right">
                          {voidConfirmId === t.id ? (
                            <span className="inline-flex flex-wrap items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => { setVoidConfirmId(null); void voidOne(t.id); }}
                                title="Confirm void — the row stays in the database, hidden from balances"
                                className="min-h-9 cursor-pointer rounded border border-red-900/60 bg-red-950/40 px-2 text-xs font-semibold text-red-300 transition-colors hover:bg-red-900/40 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                              >
                                Confirm?
                              </button>
                              <button
                                type="button"
                                onClick={() => setVoidConfirmId(null)}
                                aria-label="Cancel void"
                                className="min-h-9 cursor-pointer rounded px-1.5 text-xs text-gray-400 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <div className="inline-flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => setEditingTxn(t)}
                                title="Edit Transaction"
                                className="inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded text-gray-400 hover:bg-gray-700 hover:text-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                              >
                                {PencilIcon}
                              </button>
                              <button
                                type="button"
                                onClick={() => setVoidConfirmId(t.id)}
                                title="Void Transaction"
                                className="inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded text-gray-400 hover:bg-gray-700 hover:text-red-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                              >
                                {TrashIcon}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          </div>
          </Card>
        </div>
      </div>

      <EditTxnModal
        txn={editingTxn}
        accounts={accounts}
        categories={categories}
        sysExpenseAcc={sysExpenseAcc}
        sysIncomeAcc={sysIncomeAcc}
        onClose={() => setEditingTxn(null)}
        onSaved={async () => { await load(); }}
      />
      {/* Phase E2: print-only report view — `hidden print:block` inside, so it
          never appears on screen; the screen UI above is `print:hidden`. */}
      {printModel ? <ReportPrintView model={printModel} /> : null}
    </AppShell>
  );
}

function Chips({
  items, onRemove, onClear, showClear = true,
}: { items: { key: string; text: string }[]; onRemove: (key: string) => void; onClear: () => void; showClear?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {items.length === 0 ? <span className="text-xs text-slate-400">All time</span> : null}
      {items.map(i => (
        <span key={i.key} className="flex items-center gap-1.5 rounded-full border border-blue-700 bg-blue-900/50 px-2.5 py-1 text-xs text-blue-200">
          {i.text}
          <button type="button" onClick={() => onRemove(i.key)} aria-label={`Remove ${i.text}`}
                  className="cursor-pointer font-bold hover:text-red-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60">×</button>
        </span>
      ))}
      {items.length > 0 && showClear ? (
        <button type="button" onClick={onClear} className="ml-1 cursor-pointer text-xs text-slate-400 underline hover:text-red-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
          Clear all
        </button>
      ) : null}
    </div>
  );
}

/* ── Loading skeletons ── Sized to each section's real layout (Card chrome, grid
   gaps, chart heights) so data landing never pops in over a fake ₹0 or
   "No transactions in this period." empty state. */

function KpiRowSkeleton() {
  return (
    <div aria-hidden>
      <div className="mb-1 surface-label">Selected period</div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 lg:gap-6">
        {[0, 1, 2, 3].map(i => (
          <div key={i} className="rounded-xl border border-slate-700/80 border-l-2 border-l-slate-600 bg-slate-900/80 px-4 py-3">
            <div className="h-3 w-16 animate-pulse rounded bg-slate-800/60" />
            <div className="mt-2 h-6 w-20 animate-pulse rounded bg-slate-800/60" />
          </div>
        ))}
      </div>
    </div>
  );
}

function CashflowSkeleton() {
  return (
    <section aria-hidden className="surface-panel min-w-0 rounded-xl border border-gray-800 bg-gray-800/60 p-4 shadow-sm sm:p-6">
      <div className="mb-4 h-6 w-28 animate-pulse rounded bg-gray-700/60" />
      <div className="min-h-[260px] animate-pulse rounded bg-gray-700/40" />
    </section>
  );
}

function BreakdownSkeleton() {
  return (
    <section aria-hidden className="surface-panel min-w-0 rounded-xl border border-gray-800 bg-gray-800/60 p-4 shadow-sm sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="h-6 w-40 animate-pulse rounded bg-gray-700/60" />
        <div className="h-8 w-44 animate-pulse rounded bg-gray-700/40" />
      </div>
      <div className="flex flex-col gap-3">
        <div className="h-3 w-full animate-pulse rounded-full bg-gray-700/40" />
        {[0, 1, 2, 3].map(i => (
          <div key={i} className="h-10 animate-pulse rounded border border-gray-800 bg-gray-900" />
        ))}
      </div>
    </section>
  );
}