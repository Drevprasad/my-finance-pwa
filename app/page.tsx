'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppShell from '@/components/AppShell';
import Link from 'next/link';
import EditTxnModal from '@/components/EditTxnModal';
import VoidConfirmDialog, { type VoidTarget } from '@/components/VoidConfirmDialog';
import AccountCards from '@/components/AccountCards';
import LedgerCalendar from '@/components/LedgerCalendar';
import type { CardSummary } from '@/lib/creditCard';
import { Banner, CardTitle, Field, btn } from '@/components/ui';
import {
  addDaysISO, endOfMonthISO, longDateLabel, monthYearLabel, shortMonthLabel,
  startOfMonthISO, startOfYearISO, type DateRange, type RangeKey,
} from '@/lib/dates';
import { formatINR, formatINRSigned, parseMoneyToMinor } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import { LEDGER_SELECT } from '@/app/ledger-query';
import type {
  AccountRow, BalanceRow, CategoryRow, DashboardSummary, TxnRow,
} from '@/lib/types';
import { idsOrNull, rangesToPayload } from '@/lib/reportFilters';
import { parseYearMonth } from '@/lib/ledgerCalendar';
import { useToday } from '@/lib/use-today';

const PAGE_SIZE = 100;
const RANGE_KEYS: RangeKey[] = ['daily', 'weekly', 'monthly', 'yearly', 'all'];
type TxnType = 'income' | 'expense' | 'transfer';
type KindFilter = 'all' | 'expense' | 'income' | 'transfer';
type SortField = 'date' | 'amount' | 'payee' | 'category';
type Status = { kind: 'info' | 'error' | 'success'; msg: string } | null;

/** Recessed field fill for the raised Quick entry card (dashboard only — the
    shared inputCls stays untouched: it is also used inside /lite, whose palette
    is remapped, and on Settings/Reports/Login). */
const qaFieldCls =
  'w-full rounded-lg border border-slate-700/80 bg-slate-950/75 px-3 py-2 text-white placeholder:text-gray-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/* Monochrome stroke icons — same ICON pattern as AppShell.tsx so the buttons'
   hover:text-* classes actually recolor them (emoji glyphs ignore color). */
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
const DownloadIcon = (<svg {...ICON}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" /></svg>);

export default function Home() {
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [balances, setBalances] = useState<BalanceRow[]>([]);
  const [cards, setCards] = useState<CardSummary[]>([]);

  const [txns, setTxns] = useState<TxnRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const [sysExpenseAcc, setSysExpenseAcc] = useState<number | null>(null);
  const [sysIncomeAcc, setSysIncomeAcc] = useState<number | null>(null);

  const today = useToday();
  const [timeRange, setTimeRange] = useState<RangeKey>('monthly');
  // Shifted period anchor (null = current period, i.e. "today").
  const [anchor, setAnchor] = useState<string | null>(null);
  const anchorIso = anchor ?? today ?? '';

  const range: DateRange | null = useMemo(() => {
    if (!today) return null;
    if (timeRange === 'all') return { from: null, to: null, label: 'All time' };
    return periodRangeFor(timeRange, anchorIso, today);
  }, [today, timeRange, anchorIso]);

  const atCurrentPeriod = today ? isCurrentPeriod(timeRange, anchorIso, today) : true;
  const stepPeriod = useCallback((dir: 1 | -1) => {
    if (!today) return;
    const next = shiftAnchor(timeRange, anchorIso, dir);
    // Clamp: never step into a future period. (Monthly/next lands on the 1st of
    // next month, which is > today, so this is what disables the forward edge.)
    if (next > today) return;
    setAnchor(next);
  }, [today, timeRange, anchorIso]);
  const pickRange = (k: RangeKey) => {
    setTimeRange(k);
    setAnchor(null); // switching granularity always resets the anchor to today
  };

  // Filter & Sort state
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  // Debounced copy of searchQuery: what actually drives the server-side search.
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState<SortField>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [editingTxn, setEditingTxn] = useState<TxnRow | null>(null);
  const [voidTarget, setVoidTarget] = useState<VoidTarget | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedAccountId, setSelectedAccountId] = useState<number | null>(null); // click-to-filter from account cards

  // Quick add
  const [txnType, setTxnType] = useState<TxnType>('expense');
  const [payee, setPayee] = useState('');
  const [amount, setAmount] = useState('');
  const [txnDate, setTxnDate] = useState('');
  const [accountId, setAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [showNote, setShowNote] = useState(false);
  const [note, setNote] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // Calendar view: own month-scoped fetch (ledger rows are search/list scoped).
  const [ledgerView, setLedgerView] = useState<'list' | 'calendar'>('list');
  const [calAnchor, setCalAnchor] = useState<{ year: number; month: number } | null>(null);
  const [calTxns, setCalTxns] = useState<TxnRow[]>([]);
  const [calLoading, setCalLoading] = useState(false);
  const [calTruncated, setCalTruncated] = useState(false);
  const calReqSeq = useRef(0);

  // Request sequence counter: ignore stale (older/slower) responses.
  const txnReqSeq = useRef(0);
  // Separate counter so a slow list response can't clobber fresh totals.
  const summaryReqSeq = useRef(0);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);

  useEffect(() => {
    if (today) setTxnDate(prev => prev || today);
  }, [today]);

  // Bulk selection must never include rows hidden by the current filter/search/account.
  useEffect(() => {
    setSelectedIds([]);
  }, [kindFilter, debouncedSearch, selectedAccountId]);

  // 300 ms debounce on the search box.
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedSearch(searchQuery), 300);
    return () => window.clearTimeout(id);
  }, [searchQuery]);

  useEffect(() => {
    if (txnType === 'transfer') return;
    // Auto-select must pick an ACTIVE category (the dropdown only lists active ones).
    const matching = categories.filter(c => c.is_active && c.kind === txnType);
    if (matching.length && !matching.some(c => String(c.id) === categoryId)) {
      setCategoryId(String(matching[0].id));
    }
  }, [txnType, categories, categoryId]);

  const catNameById = useMemo(() => {
    const m: Record<number, string> = {};
    categories.forEach(c => { m[c.id] = c.name; });
    return m;
  }, [categories]);

  const loadReference = useCallback(async () => {
    const db = supabase();
    const [accRes, catRes, balRes, cardRes] = await Promise.all([
      db.from('accounts')
        .select('id,name,type,subtype,currency,is_active,credit_limit_minor,statement_day,due_day')
        .eq('is_active', true).order('name'),
      // Fetch ALL categories (incl. archived) so historical transactions keep their names.
      db.from('categories').select('id,name,kind,parent_id,is_active').order('name'),
      db.from('account_balances').select('id,name,type,subtype,balance_minor,is_active'),
      db.rpc('credit_card_summary'),
    ]);

    const refErr = accRes.error ?? catRes.error ?? balRes.error ?? cardRes.error;
    if (refErr) {
      setStatus({ kind: 'error', msg: `Reference load failed: ${refErr.message}` });
      return;
    }

    const all = (accRes.data ?? []) as AccountRow[];
    const disp = all.filter(a => a.type !== 'income' && a.type !== 'expense' && a.type !== 'equity');
    setAccounts(disp);
    setSysExpenseAcc(all.find(a => a.type === 'expense')?.id ?? null);
    setSysIncomeAcc(all.find(a => a.type === 'income')?.id ?? null);
    setCategories((catRes.data ?? []) as CategoryRow[]);
    setBalances(((balRes.data ?? []) as BalanceRow[]).filter(b => b.type !== 'income' && b.type !== 'expense' && b.type !== 'equity' && b.is_active));
    
    setCards(Array.isArray(cardRes.data) ? (cardRes.data as CardSummary[]) : []);

    if (disp.length) {
      setAccountId(prev => prev || String(disp[0].id));
      setFromId(prev => prev || String(disp[0].id));
      setToId(prev => prev || String((disp[1] ?? disp[0]).id));
    }
  }, []);

  const loadTxns = useCallback(async (offset: number) => {
    if (!range) return [];
    const seq = ++txnReqSeq.current;

    const term = debouncedSearch.trim();
    let rows: TxnRow[];
    let hitLimit: boolean;

    if (term) {
      // Search goes through search_transaction_ids(): matches payee / narration /
      // notes / category name / amount / kind words, already ordered and paginated
      // server-side, excluding voided and opening transactions.
      const { data, error } = await supabase()
        .rpc('search_transaction_ids', {
          p_query: term,
          p_from: range.from ?? null,
          p_to: range.to ?? null,
          p_kind: kindFilter === 'all' ? null : kindFilter,
          p_account_id: selectedAccountId,
          p_limit: PAGE_SIZE,
          p_offset: offset,
        });
      // A newer request started while this one was in flight — drop the stale response.
      if (seq !== txnReqSeq.current) return [];
      if (error) { setStatus({ kind: 'error', msg: `Ledger load failed: ${error.message}` }); return []; }

      // Defensive: accept either an array of numbers or an array of objects with one
      // numeric field (e.g. { id: 42 }).
      const ids = ((data ?? []) as unknown[])
        .map((r: unknown) => (typeof r === 'number' ? r : Number(Object.values(r as Record<string, unknown>)[0])))
        .filter((n: number) => Number.isFinite(n));
      hitLimit = ids.length === PAGE_SIZE;

      if (ids.length === 0) {
        rows = [];
      } else {
        const { data: txData, error: txError } = await supabase()
          .from('transactions')
          .select(LEDGER_SELECT)
          .in('id', ids);
        // A newer request started while this one was in flight — drop the stale response.
        if (seq !== txnReqSeq.current) return [];
        if (txError) { setStatus({ kind: 'error', msg: `Ledger load failed: ${txError.message}` }); return []; }

        // Keep the order of the ids returned by the RPC (txn_date desc, id desc).
        const byId = new Map<number, TxnRow>(
          ((txData ?? []) as unknown as TxnRow[]).map(t => [t.id, t]),
        );
        rows = ids.map((id: number) => byId.get(id)).filter((t): t is TxnRow => t != null);
      }
    } else {
      let q = supabase()
        .from('transactions')
        // `postings` is the displayed embed (all legs); `ledger_postings` is a second,
        // aliased embed used ONLY to filter by account server-side, so no leg is dropped
        // from the displayed postings.
        .select(LEDGER_SELECT)
        .is('voided_at', null)
        .neq('kind', 'opening')
        .order('txn_date', { ascending: false })
        .order('id', { ascending: false });

      if (range.from) q = q.gte('txn_date', range.from);
      if (range.to) q = q.lte('txn_date', range.to);
      if (kindFilter !== 'all') q = q.eq('kind', kindFilter);
      if (selectedAccountId !== null) q = q.eq('ledger_postings.account_id', selectedAccountId);
      q = q.range(offset, offset + PAGE_SIZE - 1);

      const { data, error } = await q;
      // A newer request started while this one was in flight — drop the stale response.
      if (seq !== txnReqSeq.current) return [];
      if (error) { setStatus({ kind: 'error', msg: `Ledger load failed: ${error.message}` }); return []; }

      rows = (data ?? []) as unknown as TxnRow[];
      hitLimit = rows.length === PAGE_SIZE;
    }

    setTxns(prev => (offset === 0 ? rows : [...prev, ...rows]));
    setHasMore(hitLimit);
    return rows;
  }, [range, kindFilter, selectedAccountId, debouncedSearch]);

  const refreshAll = useCallback(async () => {
    if (!range) return;
    setIsLoading(true);
    setSelectedIds([]);
    await Promise.all([loadReference(), loadTxns(0)]);
    setIsLoading(false);
  }, [range, loadReference, loadTxns]);

  // Any change to period / account / tab / search resets to page 0 and re-fetches.
  // (refreshAll already depends on range, loadTxns on the rest.)
  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  /* ---------------- Calendar view (month grid via lib/ledgerCalendar) ---------------- */

  // Calendar month = explicit calendar anchor, else the list period anchor
  // (daily/weekly/monthly/yearly), else the current month. Hydration-safe:
  // only uses `today` from useToday().
  const calYearMonth = useMemo(() => {
    if (calAnchor) return calAnchor;
    const fromAnchor = anchorIso ? parseYearMonth(anchorIso) : null;
    if (fromAnchor) return fromAnchor;
    return today ? parseYearMonth(today) : null;
  }, [calAnchor, anchorIso, today]);

  // One month of rows per fetch; exactly at the cap the month is truncated.
  const CAL_MONTH_CAP = 1000;

  const loadCalMonth = useCallback(async () => {
    if (ledgerView !== 'calendar' || !calYearMonth) return;
    const seq = ++calReqSeq.current;
    setCalLoading(true);
    const from = `${calYearMonth.year}-${String(calYearMonth.month).padStart(2, '0')}-01`;
    const to = endOfMonthISO(from);
    let q = supabase()
      .from('transactions')
      .select(LEDGER_SELECT)
      .is('voided_at', null)
      .neq('kind', 'opening')
      .gte('txn_date', from)
      .lte('txn_date', to)
      .order('txn_date', { ascending: false })
      .order('id', { ascending: false })
      .range(0, CAL_MONTH_CAP - 1);
    if (kindFilter !== 'all') q = q.eq('kind', kindFilter);
    if (selectedAccountId !== null) q = q.eq('ledger_postings.account_id', selectedAccountId);
    const { data, error } = await q;
    if (seq !== calReqSeq.current) return; // a newer request superseded this one
    setCalLoading(false);
    if (error) {
      setStatus({ kind: 'error', msg: `Calendar load failed: ${error.message}` });
      setCalTxns([]);
      setCalTruncated(false);
      return;
    }
    const rows = (data ?? []) as unknown as TxnRow[];
    setCalTxns(rows);
    setCalTruncated(rows.length === CAL_MONTH_CAP);
  }, [ledgerView, calYearMonth, kindFilter, selectedAccountId]);

  useEffect(() => {
    // Deferred by a timeout so the loader's setState calls don't fire
    // synchronously inside the effect body (react-hooks/set-state-in-effect).
    const id = window.setTimeout(() => { void loadCalMonth(); }, 0);
    return () => window.clearTimeout(id);
  }, [loadCalMonth]);

  const stepCalMonth = useCallback((dir: 1 | -1) => {
    if (!calYearMonth || !today) return;
    const firstIso = `${calYearMonth.year}-${String(calYearMonth.month).padStart(2, '0')}-01`;
    const next = shiftAnchor('monthly', firstIso, dir);
    // Clamp: never step into a future month (same rule as stepPeriod).
    if (next > today) return;
    setCalAnchor(parseYearMonth(next));
  }, [calYearMonth, today]);

  /* ---------------- Sorting (kind/account/search are applied server-side) ---------------- */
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

    const mult = sortDir === 'asc' ? 1 : -1;
    return [...txns].sort((a, b) => {
      if (sortBy === 'date') {
        if (a.txn_date !== b.txn_date) return a.txn_date < b.txn_date ? -1 * mult : 1 * mult;
        return (a.id - b.id) * mult;
      }
      if (sortBy === 'amount') {
        return (getTxnAmount(a) - getTxnAmount(b)) * mult;
      }
      if (sortBy === 'payee') {
        return (a.payee ?? '').localeCompare(b.payee ?? '') * mult;
      }
      if (sortBy === 'category') {
        return getTxnCategory(a).localeCompare(getTxnCategory(b)) * mult;
      }
      return 0;
    });
  }, [txns, sortBy, sortDir, catNameById]);

  // In/Out/Net come from the dashboard_summary RPC for the selected period and
  // account only (not search / tabs). Same p_ranges payload shape as Reports.
  useEffect(() => {
    if (!range) return;
    const seq = ++summaryReqSeq.current;
    const payload = range.from && range.to ? rangesToPayload([range]) : [];
    void supabase()
      .rpc('dashboard_summary', {
        p_ranges: payload,
        p_account_ids: idsOrNull(selectedAccountId === null ? [] : [selectedAccountId]),
        p_category_ids: null,
      })
      .then(({ data, error }) => {
        if (seq !== summaryReqSeq.current) return; // stale — a newer request is in flight
        if (error) { setStatus({ kind: 'error', msg: `Summary load failed: ${error.message}` }); return; }
        setSummary((data as DashboardSummary) ?? null);
      });
  }, [range, selectedAccountId]);

  const periodTotals = useMemo(() => {
    const income = summary?.income_minor ?? 0;
    const expense = summary?.expense_minor ?? 0;
    return { income, expense, net: income - expense };
  }, [summary]);

  const selectedAccName = accounts.find(a => a.id === selectedAccountId)?.name ?? null;
  const prevPeriodLabel = today
    ? periodRangeFor(timeRange, shiftAnchor(timeRange, anchorIso, -1), today).label
    : '';

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus(null);

    let minor: number;
    try {
      minor = Math.abs(parseMoneyToMinor(amount));
      if (minor === 0) throw new Error('Amount must be greater than zero.');
    } catch (err) {
      setStatus({ kind: 'error', msg: err instanceof Error ? err.message : String(err) });
      return;
    }

    let postings: { account_id: number; amount_minor: number; category_id: number | null }[] = [];

    if (txnType === 'expense') {
      if (!accountId || !sysExpenseAcc) {
        setStatus({ kind: 'error', msg: 'Select an account (and ensure system accounts exist).' });
        return;
      }
      postings = [
        { account_id: Number(accountId), amount_minor: -minor, category_id: null },
        { account_id: sysExpenseAcc, amount_minor: minor, category_id: categoryId ? Number(categoryId) : null },
      ];
    } else if (txnType === 'income') {
      if (!accountId || !sysIncomeAcc) {
        setStatus({ kind: 'error', msg: 'Select an account (and ensure system accounts exist).' });
        return;
      }
      postings = [
        { account_id: Number(accountId), amount_minor: minor, category_id: null },
        { account_id: sysIncomeAcc, amount_minor: -minor, category_id: categoryId ? Number(categoryId) : null },
      ];
    } else {
      if (!fromId || !toId || fromId === toId) {
        setStatus({ kind: 'error', msg: 'Choose two different accounts for a transfer.' });
        return;
      }
      postings = [
        { account_id: Number(fromId), amount_minor: -minor, category_id: null },
        { account_id: Number(toId), amount_minor: minor, category_id: null },
      ];
    }

    setIsSubmitting(true);
    const { error } = await supabase().rpc('create_transaction', {
      p_date: txnDate,
      p_payee: txnType === 'transfer' ? 'Internal Transfer' : payee.trim(),
      p_narration: `Manual-${payee.trim() || 'Transfer'}`,
      p_kind: txnType,
      p_postings: postings,
      p_notes: note.trim() || null,
    });
    setIsSubmitting(false);

    if (error) {
      setStatus({ kind: 'error', msg: error.message });
      return;
    }

    setPayee('');
    setAmount('');
    setNote('');
    setShowNote(false);
    setStatus({ kind: 'success', msg: 'Transaction recorded.' });
    await refreshAll();
  };

  const voidIds = async (ids: number[], reason: string): Promise<boolean> => {
    if (!ids.length) return false;
    const { data, error } = await supabase().rpc('void_transactions', {
      p_ids: ids,
      p_reason: reason,
    });
    if (error) {
      setStatus({ kind: 'error', msg: `Void failed: ${error.message}` });
      return false;
    }
    const count = Number(data ?? 0);
    setStatus({ kind: 'success', msg: `Voided ${count} transaction(s).` });
    await refreshAll();
    return true;
  };

  // Confirmation-gated wrapper for VoidConfirmDialog: resolves null on success
  // (dialog closes), or an error message the dialog shows inline.
  const handleVoidConfirm = async (): Promise<string | null> => {
    if (!voidTarget) return 'Nothing to void.';
    const ids = voidTarget.kind === 'single' ? [voidTarget.txn.id] : selectedIds;
    const reason = voidTarget.kind === 'single' ? 'manual void' : 'bulk void';
    const ok = await voidIds(ids, reason);
    if (!ok) return 'Void failed — see the status banner above.';
    // Drop voided ids from the bulk selection so a stale "Void selected"
    // button cannot re-void rows that are already voided.
    setSelectedIds(prev => prev.filter(id => !ids.includes(id)));
    setVoidTarget(null);
    return null;
  };

  const loadMore = async () => {
    if (isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      await loadTxns(txns.length);
    } finally {
      setIsLoadingMore(false);
    }
  };

  const toggleAll = (checked: boolean) => {
    // Only visible rows can be bulk-selected.
    setSelectedIds(checked ? visibleTxns.map(t => t.id) : []);
  };

  const toggleOne = (id: number, checked: boolean) => {
    setSelectedIds(prev => (checked ? [...prev, id] : prev.filter(x => x !== id)));
  };

  const rangePills = (
    <div className="hide-scrollbar flex max-w-full overflow-x-auto rounded-lg border border-gray-700 bg-gray-900 p-0.5">
      
      {RANGE_KEYS.map(k => (
        <button
          key={k}
          type="button"
          onClick={() => pickRange(k)}
          aria-pressed={timeRange === k}
          className={`min-h-10 shrink-0 cursor-pointer whitespace-nowrap rounded-md px-3 text-xs font-semibold capitalize transition-colors ${
            timeRange === k ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
          }`}
        >
          {k}
        </button>
      ))}
    </div>
  );
    
  const stepperControl = timeRange !== 'all' && today ? (
    <div className="hide-scrollbar flex max-w-full items-center gap-1 rounded-lg border border-gray-700 bg-gray-900 p-0.5">
      <button
        type="button"
        onClick={() => stepPeriod(-1)}
        aria-label={`Previous ${timeRange} period`}
        className="min-h-10 min-w-10 shrink-0 cursor-pointer rounded-md px-2 text-base font-bold text-gray-400 hover:text-white"
      >
        ‹
      </button>
      <span className="min-w-0 truncate px-1 text-xs font-semibold text-gray-200">
        {periodLabelFor(timeRange, anchorIso)}
      </span>
      <button
        type="button"
        onClick={() => stepPeriod(1)}
        disabled={atCurrentPeriod}
        aria-label={`Next ${timeRange} period`}
        className="min-h-10 min-w-10 shrink-0 cursor-pointer rounded-md px-2 text-base font-bold text-gray-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
      >
        ›
      </button>
      {atCurrentPeriod ? null : (
        <button
          type="button"
          onClick={() => setAnchor(null)}
          className="min-h-10 shrink-0 cursor-pointer rounded-md px-2 text-xs font-semibold text-blue-300 hover:text-white"
        >
          Today
        </button>
      )}
    </div>
  ) : null;

  return (
    <AppShell
      wide
      contentWidth="max-w-[1440px] 2xl:max-w-[1680px]"
      title="Dashboard"
      subtitle={range?.label ?? 'Loading…'}
      actions={<>{rangePills}{stepperControl}</>}
    >
      {status ? <div className="mb-4"><Banner kind={status.kind}>{status.msg}</Banner></div> : null}

      <div className="flex flex-col gap-4 sm:gap-6">
        <AccountCards
          accounts={accounts} balances={balances} cards={cards} today={today}
          selectedAccountId={selectedAccountId}
          onSelectAccountId={id => setSelectedAccountId(prev => (prev === id ? null : id))}
        />

        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-4 sm:gap-6 lg:col-start-2 lg:row-start-1 lg:sticky lg:top-20">
            <section className="surface-panel min-w-0 p-5">
              <CardTitle>Quick entry</CardTitle>
              <div className="mb-4 flex rounded-lg border border-gray-700 bg-gray-900 p-1">
                {(['income', 'expense', 'transfer'] as TxnType[]).map(t => {
                  const activeTone =
                    t === 'income' ? 'bg-emerald-600 text-white'
                    : t === 'expense' ? 'bg-blue-600 text-white'
                    : 'bg-purple-600 text-white';
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTxnType(t)}
                      aria-pressed={txnType === t}
                      className={`min-h-10 flex-1 cursor-pointer rounded-md text-xs font-semibold capitalize transition-colors ${
                        txnType === t ? activeTone : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      {t}
                    </button>
                  );
                })}
              </div>

              <form onSubmit={handleQuickAdd} className="space-y-3">
                <Field label="Date" htmlFor="qa-date">
                  <input id="qa-date" type="date" required value={txnDate}
                         onChange={e => setTxnDate(e.target.value)} className={qaFieldCls} />
                </Field>
                <Field label="Amount (₹)" htmlFor="qa-amount">
                  <input id="qa-amount" type="text" inputMode="decimal" required value={amount}
                         onChange={e => setAmount(e.target.value)} placeholder="0.00" className={qaFieldCls} />
                </Field>

                {txnType !== 'transfer' ? (
                  <>
                    <Field label="Payee" htmlFor="qa-payee">
                      <input id="qa-payee" type="text" required value={payee}
                             onChange={e => setPayee(e.target.value)} placeholder="Merchant or person" className={qaFieldCls} />
                    </Field>
                    <Field label="Account" htmlFor="qa-account">
                      <select id="qa-account" value={accountId}
                              onChange={e => setAccountId(e.target.value)} className={qaFieldCls}>
                        {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </Field>
                    <Field label="Category" htmlFor="qa-category">
                      <select id="qa-category" value={categoryId}
                              onChange={e => setCategoryId(e.target.value)} className={qaFieldCls}>
                        {categories.filter(c => c.is_active && c.kind === txnType).map(c => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                    </Field>
                  </>
                ) : (
                  <>
                    <Field label="From account" htmlFor="qa-from">
                      <select id="qa-from" value={fromId}
                              onChange={e => setFromId(e.target.value)} className={qaFieldCls}>
                        {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </Field>
                    <Field label="To account" htmlFor="qa-to">
                      <select id="qa-to" value={toId}
                              onChange={e => setToId(e.target.value)} className={qaFieldCls}>
                        {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </Field>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setShowNote(prev => {
                      if (prev) setNote(''); // collapsing resets the note
                      return !prev;
                    });
                  }}
                  className="inline-flex min-h-8 cursor-pointer items-center rounded text-xs text-gray-400 hover:text-amber-300"
                >
                  {showNote ? '− Remove note' : '+ Add note'}
                </button>
                {showNote ? (
                  <input
                    id="qa-note"
                    type="text"
                    value={note}
                    onChange={e => setNote(e.target.value)}
                    placeholder="Optional note / memo"
                    maxLength={200}
                    className={qaFieldCls}
                  />
                ) : null}

                <button type="submit" disabled={isSubmitting} className={btn('primary', 'w-full shadow-md shadow-blue-600/25')}>
                  {isSubmitting ? 'Saving…' : txnType === 'income' ? 'Add income' : txnType === 'expense' ? 'Add expense' : 'Record transfer'}
                </button>
              </form>

              {/* Import lives on its own page; link straight to it. */}
              <div className="mt-4 border-t border-slate-800/80 pt-3">
                <Link href="/import" className={btn('neutral', 'w-full')}>{DownloadIcon} Import bank CSV / Excel</Link>
              </div>
            </section>
          </div>

          <div className="min-w-0 lg:col-start-1 lg:row-start-1">
            <section className="surface-panel min-w-0 overflow-hidden">
              {/* Header + Filter & Sort Controls */}
              <div className="flex flex-col gap-3 border-b border-gray-800 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-base font-semibold text-gray-100 sm:text-lg">
                      Transactions ({visibleTxns.length})
                    </h2>
                    <div className="flex rounded-lg border border-gray-700 bg-gray-900 p-0.5">
                      {(['list', 'calendar'] as const).map(v => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => { setLedgerView(v); setSelectedIds([]); }}
                          aria-pressed={ledgerView === v}
                          className={`min-h-10 cursor-pointer rounded-md px-3 text-xs font-semibold capitalize transition-colors ${
                            ledgerView === v ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
                          }`}
                        >
                          {v}
                        </button>
                      ))}
                    </div>
                  </div>
                  {selectedIds.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setVoidTarget({ kind: 'bulk', count: selectedIds.length })}
                      className={btn('danger', 'text-xs')}
                    >
                      Void selected ({selectedIds.length})
                    </button>
                  ) : null}
                </div>

                {/* Period summary (transfers excluded from In/Out) */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400">
                  {ledgerView === 'list' ? (
                    <span>In: <span className="tabular font-semibold text-emerald-300">{formatINR(periodTotals.income)}</span></span>
                  ) : null}
                  {ledgerView === 'list' ? (
                    <span>Out: <span className="tabular font-semibold text-rose-300">{formatINR(periodTotals.expense)}</span></span>
                  ) : null}
                  {ledgerView === 'list' ? (
                    <span>Net: <span className={`tabular font-semibold ${periodTotals.net >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{formatINRSigned(periodTotals.net)}</span></span>
                  ) : null}
                  {ledgerView === 'list' ? (
                    <span className="text-slate-400">for the selected period and account</span>
                  ) : null}
                  {selectedAccountId !== null ? (
                    <button
                      type="button"
                      onClick={() => setSelectedAccountId(null)}
                      aria-label="Clear account filter"
                      className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-blue-700 bg-blue-950/40 px-2.5 font-semibold text-blue-200 hover:text-white"
                    >
                      Account: {selectedAccName ?? 'account'}
                      <span aria-hidden className="text-gray-300">×</span>
                    </button>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Type toggle: All / Expense / Income / Transfer */}
                  <div className="flex rounded-lg border border-gray-700 bg-gray-900 p-0.5">
                    {(['all', 'expense', 'income', 'transfer'] as KindFilter[]).map(k => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setKindFilter(k)}
                        aria-pressed={kindFilter === k}
                        className={`min-h-10 cursor-pointer rounded-md px-2.5 text-xs font-semibold capitalize transition-colors ${
                          kindFilter === k ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
                        }`}
                      >
                        {k}
                      </button>
                    ))}
                  </div>

                  {ledgerView === 'list' ? (
                    <input
                      type="search"
                      placeholder="Search transactions..."
                      value={searchQuery}
                      onChange={e => setSearchQuery(e.target.value)}
                      className="min-h-10 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-white placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60 sm:w-48"
                    />
                  ) : null}

                  {/* Sort controls (list view only) */}
                  {ledgerView === 'list' ? (
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-gray-400">Sort:</span>
                    <select
                      aria-label="Sort transactions by"
                      value={sortBy}
                      onChange={e => setSortBy(e.target.value as SortField)}
                      className="min-h-10 cursor-pointer rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                    >
                      <option value="date">Date</option>
                      <option value="amount">Amount</option>
                      <option value="payee">Payee</option>
                      <option value="category">Category</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'))}
                      title={sortDir === 'asc' ? 'Ascending' : 'Descending'}
                      className="min-h-10 cursor-pointer rounded-lg border border-gray-700 bg-gray-900 px-2.5 text-xs font-bold text-gray-300 hover:text-white"
                    >
                      {sortDir === 'asc' ? '↑ Asc' : '↓ Desc'}
                    </button>
                  </div>
                  ) : null}
                </div>
              </div>

              {isLoading ? (
                <div className="p-8 text-center text-sm text-slate-400">Loading secure ledger…</div>
              ) : ledgerView === 'calendar' ? (
                calYearMonth ? (
                  <LedgerCalendar
                    year={calYearMonth.year}
                    month={calYearMonth.month}
                    txns={calTxns}
                    today={today}
                    loading={calLoading}
                    truncated={calTruncated}
                    onPrevMonth={() => stepCalMonth(-1)}
                    onNextMonth={() => stepCalMonth(1)}
                    onToday={() => setCalAnchor(null)}
                    onEditTxn={setEditingTxn}
                  />
                ) : (
                  <div className="p-8 text-center text-sm text-slate-400">Loading secure ledger…</div>
                )
              ) : visibleTxns.length === 0 ? (
                kindFilter === 'all' && !searchQuery.trim() && selectedAccountId === null && timeRange !== 'all' ? (
                  <div className="p-8 text-center text-sm text-slate-400">
                    <p>No transactions in {range?.label ?? 'this period'}.</p>
                    {today ? (
                      <button
                        type="button"
                        onClick={() => stepPeriod(-1)}
                        className={btn('neutral', 'mt-3 text-xs')}
                      >
                        View {prevPeriodLabel} →
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <div className="p-8 text-center text-sm text-slate-400">No transactions match this filter.</div>
                )
              ) : (
                <>
                  <ul className="divide-y divide-gray-800 sm:hidden">
                    {visibleTxns.map(t => {
                      const catLeg = t.postings.find(p => p.category_id != null);
                      const catLabel = catLeg?.category_id ? catNameById[catLeg.category_id] : (t.kind === 'transfer' ? 'Transfer' : null);
                      return (
                        <li key={t.id} className="flex items-start justify-between gap-2 p-3.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="truncate text-sm font-medium text-gray-100">{t.payee || '—'}</span>
                              <span className="tabular shrink-0 text-xs text-gray-400">{t.txn_date}</span>
                            </div>
                            {catLabel ? (
                              <span className="mt-0.5 inline-block rounded bg-gray-900 px-1.5 py-0.5 text-[10px] text-blue-300">
                                {catLabel}
                              </span>
                            ) : null}
                            {t.notes || t.narration ? (
                              <div className="mt-0.5 truncate font-mono text-[11px] text-gray-400">{t.notes || t.narration}</div>
                            ) : null}
                            <PostingAmounts postings={t.postings} compact />
                          </div>
                          <div className="flex shrink-0 items-center">
                            <button
                              type="button"
                              onClick={() => setEditingTxn(t)}
                              aria-label="Edit transaction"
                              className="inline-flex min-h-10 min-w-10 cursor-pointer items-center justify-center rounded text-gray-400 hover:text-blue-400"
                            >
                              {PencilIcon}
                            </button>
                            <button
                              type="button"
                              onClick={() => setVoidTarget({ kind: 'single', txn: t })}
                              aria-label="Void transaction"
                              className="inline-flex min-h-10 min-w-10 cursor-pointer items-center justify-center rounded text-gray-400 hover:text-red-400"
                            >
                              {TrashIcon}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>

                  <div className="hidden overflow-x-auto sm:block">
                    <table className="w-full min-w-[640px] border-collapse text-left">
                      <thead>
                        <tr className="border-b border-gray-800 bg-slate-950/60 text-xs text-gray-400">
                          <th className="w-10 p-3">
                            <input
                              type="checkbox"
                              aria-label="Select all transactions"
                              className="h-4 w-4 cursor-pointer rounded accent-blue-500"
                              checked={visibleTxns.length > 0 && selectedIds.length === visibleTxns.length}
                              onChange={e => toggleAll(e.target.checked)}
                            />
                          </th>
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
                            <tr key={t.id} className="group border-b border-gray-800/60 transition-colors hover:bg-slate-800/45">
                              <td className="p-3">
                                <input
                                  type="checkbox"
                                  aria-label="Select transaction"
                                  className="h-4 w-4 cursor-pointer rounded accent-blue-500"
                                  checked={selectedIds.includes(t.id)}
                                  onChange={e => toggleOne(t.id, e.target.checked)}
                                />
                              </td>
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
                                <div className="max-w-xs truncate font-mono text-[11px] text-gray-400">{t.notes || t.narration}</div>
                              </td>
                              <td className="p-3">
                                <PostingAmounts postings={t.postings} />
                              </td>
                              <td className="p-3 text-right">
                                <div className="inline-flex items-center justify-end gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setEditingTxn(t)}
                                    title="Edit Transaction"
                                    className="inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded text-gray-400 hover:bg-gray-700 hover:text-blue-400"
                                  >
                                    {PencilIcon}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setVoidTarget({ kind: 'single', txn: t })}
                                    title="Void Transaction"
                                    className="inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded text-gray-400 hover:bg-gray-700 hover:text-red-400"
                                  >
                                    {TrashIcon}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {hasMore ? (
                    <div className="border-t border-gray-800 p-3 text-center">
                      <button
                        type="button"
                        onClick={loadMore}
                        disabled={isLoadingMore}
                        className={btn('neutral', 'text-xs')}
                      >
                        {isLoadingMore ? 'Loading…' : 'Load more'}
                      </button>
                    </div>
                  ) : null}
                </>
              )}
            </section>
          </div>
        </div>
      </div>

      <EditTxnModal
        txn={editingTxn}
        accounts={accounts}
        categories={categories}
        sysExpenseAcc={sysExpenseAcc}
        sysIncomeAcc={sysIncomeAcc}
        onClose={() => setEditingTxn(null)}
        onSaved={refreshAll}
      />

      <VoidConfirmDialog
        key={voidTarget ? 'void-open' : 'void-closed'}
        target={voidTarget}
        onClose={() => setVoidTarget(null)}
        onConfirm={handleVoidConfirm}
      />
    </AppShell>
  );
}

/* ---------------- Period stepper helpers (pure, locale-independent) ---------------- */

function weeklyLabel(from: string, to: string): string {
  const day = (iso: string) => Number(iso.slice(8, 10));
  if (from.slice(0, 7) === to.slice(0, 7)) {
    const mon = shortMonthLabel(from).split(' ')[0];
    return `${day(from)}–${day(to)} ${mon} ${to.slice(0, 4)}`;
  }
  return `${day(from)} ${shortMonthLabel(from)} – ${day(to)} ${shortMonthLabel(to)}`;
}

/** Compact label shown between ‹ and ›. */
function periodLabelFor(key: RangeKey, anchor: string): string {
  switch (key) {
    case 'daily': return longDateLabel(anchor);
    case 'weekly': return weeklyLabel(addDaysISO(anchor, -6), anchor);
    case 'monthly': return shortMonthLabel(anchor);
    case 'yearly': return anchor.slice(0, 4);
    case 'all':
    default: return 'All';
  }
}

/**
 * Range for a shifted period. Current periods stay "to date" (partial),
 * past periods cover the whole period (e.g. all of November 2026).
 */
function periodRangeFor(key: RangeKey, anchor: string, today: string): DateRange {
  switch (key) {
    case 'daily':
      return { from: anchor, to: anchor, label: longDateLabel(anchor) };
    case 'weekly': {
      const from = addDaysISO(anchor, -6);
      return {
        from,
        to: anchor,
        label: anchor >= today ? 'Last 7 days (incl. today)' : weeklyLabel(from, anchor),
      };
    }
    case 'monthly': {
      const current = startOfMonthISO(anchor) === startOfMonthISO(today);
      return {
        from: startOfMonthISO(anchor),
        to: current ? today : endOfMonthISO(anchor),
        label: current ? `${monthYearLabel(anchor)} · month to date` : monthYearLabel(anchor),
      };
    }
    case 'yearly': {
      const year = anchor.slice(0, 4);
      const current = year === today.slice(0, 4);
      return {
        from: startOfYearISO(anchor),
        to: current ? today : `${year}-12-31`,
        label: current ? `${year} · year to date` : year,
      };
    }
    case 'all':
    default:
      return { from: null, to: null, label: 'All time' };
  }
}

/** Move the anchor by one period in the given granularity. */
function shiftAnchor(key: RangeKey, anchor: string, dir: 1 | -1): string {
  switch (key) {
    case 'daily': return addDaysISO(anchor, dir);
    case 'weekly': return addDaysISO(anchor, dir * 7);
    case 'monthly':
      return dir < 0
        ? addDaysISO(startOfMonthISO(anchor), -1)          // last day of previous month
        : startOfMonthISO(addDaysISO(endOfMonthISO(anchor), 1)); // first day of next month
    case 'yearly': {
      const y = Number(anchor.slice(0, 4));
      return dir < 0 ? `${y - 1}-12-31` : `${y + 1}-01-01`;
    }
    case 'all':
    default:
      return anchor;
  }
}

function isCurrentPeriod(key: RangeKey, anchor: string, today: string): boolean {
  switch (key) {
    case 'daily':
    case 'weekly':
      return anchor >= today;
    case 'monthly':
      return startOfMonthISO(anchor) === startOfMonthISO(today);
    case 'yearly':
      return anchor.slice(0, 4) === today.slice(0, 4);
    case 'all':
    default:
      return true;
  }
}

function PostingAmounts({
  postings, compact = false,
}: { postings: TxnRow['postings']; compact?: boolean }) {
  return (
    <div className={compact ? 'mt-1 space-y-0.5' : 'space-y-0.5'}>
      {postings.map(p => {
        const isSystem = p.accounts?.type === 'expense' || p.accounts?.type === 'income';
        const cls = isSystem ? 'text-slate-400' : p.amount_minor < 0 ? 'text-rose-400' : 'text-emerald-400';
        return (
          <div key={p.id} className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-xs text-gray-400">{p.accounts?.name ?? '—'}</span>
            <span className={`tabular shrink-0 text-xs font-medium ${cls}`}>
              {formatINRSigned(p.amount_minor)}
            </span>
          </div>
        );
      })}
    </div>
  );
}