'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import AppShell from '@/components/AppShell';
import { dueDayFromGrace, fmtDate, parseIso, previewCard } from '@/lib/creditCard';
import { Banner, CardTitle, Field, btn, inputCls } from '@/components/ui';
import { formatINR, parseMoneyToMinor } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { AccountRow, BalanceRow, CategoryRow, AccountSubtype } from '@/lib/types';
import { useToday } from '@/lib/use-today';
import { getAccountDeleteImpact, removeAccount, type AccountDeleteImpact } from '@/lib/accounts';

type Status = { kind: 'info' | 'error' | 'success'; msg: string } | null;

/** Names the CSV import path uses as default categories — renaming them breaks auto-matching. */
function isImportDefaultName(name: string): boolean {
  return /^(uncategori[sz]ed|general income|other income)$/i.test(name.trim());
}

function ord(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** "05 Mar 2025" — DD MMM YYYY for opening-balance lines. Client-rendered only (post-fetch data). */
function fmtDateY(iso: string): string {
  return parseIso(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

const KINDS: { key: string; label: string; type: 'asset' | 'liability'; subtype: AccountSubtype }[] = [
  { key: 'bank',        label: 'Bank account', type: 'asset',     subtype: 'bank' },
  { key: 'cash',        label: 'Cash in hand', type: 'asset',     subtype: 'cash' },
  { key: 'wallet',      label: 'Wallet / UPI', type: 'asset',     subtype: 'wallet' },
  { key: 'investment',  label: 'Investments',  type: 'asset',     subtype: 'investment' },
  { key: 'fd',          label: 'FD / RD',      type: 'asset',     subtype: 'fd' },
  { key: 'credit_card', label: 'Credit card',  type: 'liability', subtype: 'credit_card' },
  { key: 'loan',        label: 'Loan',         type: 'liability', subtype: 'loan' },
];

/** Short badge labels for account subtypes. */
const SUBTYPE_LABEL: Record<string, string> = {
  bank: 'Bank', cash: 'Cash', wallet: 'Wallet', investment: 'Investment',
  fd: 'FD / RD', credit_card: 'Credit Card', loan: 'Loan', other: 'Other', system: 'System',
};

/** Always-visible account kind pills, in spec order. Extras (wallet/fd/loan) render only when accounts exist. */
const ACC_CORE_PILLS: { key: string; label: string }[] = [
  { key: 'bank', label: 'Bank' },
  { key: 'credit_card', label: 'Credit Card' },
  { key: 'cash', label: 'Cash' },
  { key: 'investment', label: 'Investment' },
];
const ACC_EXTRA_PILLS: { key: string; label: string }[] = [
  { key: 'wallet', label: 'Wallet' },
  { key: 'fd', label: 'FD / RD' },
  { key: 'loan', label: 'Loan' },
];

/** Group headers for the All view, in spec order; extra groups appended only when non-empty. */
const ACC_CORE_GROUPS: { key: string; label: string }[] = [
  { key: 'bank', label: 'Bank Accounts' },
  { key: 'credit_card', label: 'Credit Cards' },
  { key: 'cash', label: 'Cash' },
  { key: 'investment', label: 'Investments' },
];
const ACC_EXTRA_GROUPS: { key: string; label: string }[] = [
  { key: 'wallet', label: 'Wallets / UPI' },
  { key: 'fd', label: 'FD / RD' },
  { key: 'loan', label: 'Loans' },
];

const CAT_CORE_PILLS: { key: string; label: string }[] = [
  { key: 'expense', label: 'Expense' },
  { key: 'income', label: 'Income' },
];

/** Legacy account types that are never real bank/cash accounts (kept out of every list). */
function isRealAccount(a: AccountRow): boolean {
  return a.type !== 'expense' && a.type !== 'income' && a.type !== 'equity';
}

/** Shape of the opening-balance transactions select (postings embed). */
type OpeningTxnRow = {
  txn_date: string;
  postings: { account_id: number; amount_minor: number }[] | null;
};

/** Shared filter-pill class (aria-pressed drives the selected state). */
function pillCls(active: boolean): string {
  return `min-h-9 cursor-pointer rounded border px-2.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
    active
      ? 'border-blue-700 bg-blue-900/40 text-blue-200'
      : 'border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700'}`;
}

export default function Settings() {
  const router = useRouter();
  const today = useToday();
  const [status, setStatus] = useState<Status>(null);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [balances, setBalances] = useState<Record<number, number>>({});
  const [openingMap, setOpeningMap] = useState<Record<number, { amount_minor: number; date: string }>>({});

  // Desktop sub-tab for the two settings sections (visual only — nothing is unloaded or refetched)
  const [tab, setTab] = useState<'accounts' | 'categories'>('accounts');

  const [catName, setCatName] = useState('');
  const [catKind, setCatKind] = useState<'expense' | 'income'>('expense');

  // Category list: kind filter + live search + inline name edit
  const [catFilter, setCatFilter] = useState('all');   // 'all' | kind
  const [catSearch, setCatSearch] = useState('');
  const [catEditId, setCatEditId] = useState<number | null>(null);
  const [catEditName, setCatEditName] = useState('');
  const [catDelId, setCatDelId] = useState<number | null>(null);
  const [catDelBusy, setCatDelBusy] = useState(false);

  const [accName, setAccName] = useState('');
  const [accKind, setAccKind] = useState('bank');
  const [initialBal, setInitialBal] = useState('');
  const [initialDate, setInitialDate] = useState('2025-08-14');
  const [creditLimit, setCreditLimit] = useState('');
  const [statementDay, setStatementDay] = useState('');
  const [graceDays, setGraceDays] = useState('20');

  // Accounts list kind filter (synced from the New-account Kind dropdown; pills override manually)
  const [accFilter, setAccFilter] = useState('all');

  // Inline Opening Balance Editor state
  const [editingAccId, setEditingAccId] = useState<number | null>(null);
  const [editOpenAmt, setEditOpenAmt] = useState('');
  const [editOpenDate, setEditOpenDate] = useState('');

  // Inline Account Editor state (name + credit card fields)
  const [editNameId, setEditNameId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editLimit, setEditLimit] = useState('');
  const [editStmtDay, setEditStmtDay] = useState('');
  const [editDueDay, setEditDueDay] = useState('');

  // 2-step inline delete confirmation (replaces window.confirm / modal dialog).
  // Impact (txn counts) is fetched on step 1 so the guard/tooltip survives inline.
  const [delConfirmId, setDelConfirmId] = useState<number | null>(null);
  const [delImpact, setDelImpact] = useState<AccountDeleteImpact | null>(null);
  const [delImpactLoading, setDelImpactLoading] = useState(false);
  const [delError, setDelError] = useState<string | null>(null);
  const [delBusy, setDelBusy] = useState(false);

  const fetchData = useCallback(async () => {
    const db = supabase();
    const [catRes, accRes, balRes, openRes] = await Promise.all([
      db.from('categories').select('id,name,kind,parent_id,is_active').order('kind').order('name'),
      db.from('accounts').select('id,name,type,subtype,currency,is_active,credit_limit_minor,statement_day,due_day').order('name'),
      db.from('account_balances').select('id,balance_minor'),
      db.from('transactions')
        .select('id,txn_date,postings(account_id,amount_minor)')
        .eq('kind', 'opening')
        .is('voided_at', null),
    ]);
    if (catRes.error) setStatus({ kind: 'error', msg: catRes.error.message });
    if (accRes.error) setStatus({ kind: 'error', msg: accRes.error.message });
    setCategories((catRes.data ?? []) as CategoryRow[]);
    setAccounts((accRes.data ?? []) as AccountRow[]);

    const bMap: Record<number, number> = {};
    ((balRes.data ?? []) as BalanceRow[]).forEach(b => { bMap[b.id] = b.balance_minor; });
    setBalances(bMap);

    const oMap: Record<number, { amount_minor: number; date: string }> = {};
    const openingRows = (openRes.data ?? []) as OpeningTxnRow[];
    openingRows.forEach(t => {
      (t.postings ?? []).forEach(p => {
        oMap[p.account_id] = { amount_minor: p.amount_minor, date: t.txn_date };
      });
    });
    setOpeningMap(oMap);
  }, []);

  // Deferred to a microtask callback so the mount fetch's setState calls do not
  // run synchronously in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    queueMicrotask(() => { void fetchData(); });
  }, [fetchData]);

  // ---- Derived lists ----
  const activeCats = useMemo(() => categories.filter(c => c.is_active), [categories]);
  const archivedCats = useMemo(() => categories.filter(c => !c.is_active), [categories]);
  const realAccounts = useMemo(() => accounts.filter(isRealAccount), [accounts]);
  const activeAccounts = useMemo(() => realAccounts.filter(a => a.is_active), [realAccounts]);
  const archivedAccounts = useMemo(() => realAccounts.filter(a => !a.is_active), [realAccounts]);

  const accCounts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const a of activeAccounts) m[a.subtype] = (m[a.subtype] ?? 0) + 1;
    return m;
  }, [activeAccounts]);

  // Core pills always render; extras appear when accounts exist (or while that filter is synced).
  const accPills = useMemo(() => {
    const extras = ACC_EXTRA_PILLS.filter(p => (accCounts[p.key] ?? 0) > 0 || accFilter === p.key);
    return [...ACC_CORE_PILLS, ...extras];
  }, [accCounts, accFilter]);

  const accFilterLabel = useMemo(() => {
    if (accFilter === 'all') return 'accounts';
    return accPills.find(p => p.key === accFilter)?.label ?? accFilter.replace('_', ' ');
  }, [accFilter, accPills]);

  const visibleAccounts = useMemo(
    () => (accFilter === 'all' ? activeAccounts : activeAccounts.filter(a => a.subtype === accFilter)),
    [activeAccounts, accFilter],
  );

  // Grouped view only for All; groups render in spec order, extras appended when non-empty.
  const accountGroups = useMemo(() => {
    if (accFilter !== 'all') return [];
    const bySubtype: Record<string, AccountRow[]> = {};
    for (const a of visibleAccounts) (bySubtype[a.subtype] ??= []).push(a);
    const groups = ACC_CORE_GROUPS
      .filter(g => (bySubtype[g.key] ?? []).length > 0)
      .map(g => ({ ...g, items: bySubtype[g.key] }));
    for (const g of ACC_EXTRA_GROUPS) {
      if ((bySubtype[g.key] ?? []).length > 0) groups.push({ ...g, items: bySubtype[g.key] });
    }
    const covered = new Set([...ACC_CORE_GROUPS, ...ACC_EXTRA_GROUPS].map(g => g.key));
    const rest = Object.keys(bySubtype).filter(k => !covered.has(k));
    if (rest.length > 0) {
      groups.push({ key: '__other', label: 'Other accounts', items: rest.flatMap(k => bySubtype[k]) });
    }
    return groups;
  }, [accFilter, visibleAccounts]);

  const catCounts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const c of activeCats) m[c.kind] = (m[c.kind] ?? 0) + 1;
    return m;
  }, [activeCats]);

  // Core pills always render; any other kind present in the data (e.g. transfer) gets one too.
  const catPills = useMemo(() => {
    const extras = Object.keys(catCounts)
      .filter(k => !CAT_CORE_PILLS.some(p => p.key === k))
      .sort()
      .map(k => ({ key: k, label: k.charAt(0).toUpperCase() + k.slice(1) }));
    return [...CAT_CORE_PILLS, ...extras];
  }, [catCounts]);

  const activeCatFilter = catFilter === 'all' || catPills.some(p => p.key === catFilter) ? catFilter : 'all';

  const visibleCats = useMemo(() => {
    const q = catSearch.trim().toLowerCase();
    return activeCats.filter(c =>
      (activeCatFilter === 'all' || c.kind === activeCatFilter) &&
      (!q || c.name.toLowerCase().includes(q)),
    );
  }, [activeCats, activeCatFilter, catSearch]);

  // ---- Category handlers ----
  const addCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = catName.trim();
    if (!name) return;
    const { error } = await supabase().from('categories').insert({ name, kind: catKind });
    if (error) { setStatus({ kind: 'error', msg: error.message }); return; }
    setStatus({ kind: 'success', msg: `Added category "${name}".` });
    setCatName('');
    await fetchData();
  };

  const startCatEdit = (c: CategoryRow) => {
    setCatEditId(c.id);
    setCatEditName(c.name);
  };

  const saveCatEdit = async (c: CategoryRow) => {
    const name = catEditName.trim();
    if (!name) { setStatus({ kind: 'error', msg: 'Category name cannot be empty.' }); return; }
    const dup = activeCats.some(x =>
      x.id !== c.id && x.kind === c.kind && x.name.trim().toLowerCase() === name.toLowerCase());
    if (dup) { setStatus({ kind: 'error', msg: `A "${name}" ${c.kind} category already exists.` }); return; }

    const { data, error } = await supabase().from('categories').update({ name }).eq('id', c.id).select('id');
    if (error) { setStatus({ kind: 'error', msg: error.message }); return; }
    if (!data || data.length === 0) {
      setStatus({ kind: 'error', msg: 'Nothing was updated (no matching row was returned).' });
      return;
    }

    setCatEditId(null);
    setStatus({ kind: 'success', msg: `Renamed "${c.name}" to "${name}".` });
    await fetchData();
  };

  /** 2-step inline delete for categories. select('id') makes an RLS-blocked delete visible
   *  (PostgREST returns 0 rows instead of an error when no DELETE policy matches). */
  const deleteCategory = async (c: CategoryRow) => {
    setCatDelBusy(true);
    const { data, error } = await supabase().from('categories').delete().eq('id', c.id).select('id');
    setCatDelBusy(false);
    if (error) {
      setStatus({
        kind: 'error',
        msg: error.code === '23503'
          ? `"${c.name}" is still referenced by existing transactions or sub-categories — delete not possible. Archive it instead.`
          : error.message,
      });
      setCatDelId(null);
      return;
    }
    if (!data || data.length === 0) {
      setStatus({ kind: 'error', msg: `Delete was blocked (no permission to delete "${c.name}"). Archive it instead.` });
      setCatDelId(null);
      return;
    }
    setCatDelId(null);
    setStatus({ kind: 'success', msg: `Deleted category "${c.name}".` });
    await fetchData();
  };

  // ---- Account handlers ----
  const addAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = accName.trim();
    if (!name) return;
    const kind = KINDS.find(k => k.key === accKind) ?? KINDS[0];

    const sd = Number(statementDay);
    if (kind.subtype === 'credit_card' && statementDay && (!Number.isInteger(sd) || sd < 1 || sd > 31)) {
      setStatus({ kind: 'error', msg: 'Statement day must be between 1 and 31.' });
      return;
    }

    let openMinor = 0;
    if (initialBal.trim()) {
      try {
        openMinor = parseMoneyToMinor(initialBal);
      } catch (ex) {
        setStatus({ kind: 'error', msg: ex instanceof Error ? ex.message : String(ex) });
        return;
      }
    }

    const { data: inserted, error } = await supabase().from('accounts').insert({
      name,
      type: kind.type,
      subtype: kind.subtype,
      credit_limit_minor: kind.subtype === 'credit_card' && creditLimit
        ? Math.round(Number(creditLimit) * 100) : null,
      statement_day: kind.subtype === 'credit_card' && statementDay ? Number(statementDay) : null,
      due_day: kind.subtype === 'credit_card' && statementDay
        ? dueDayFromGrace(Number(statementDay), Number(graceDays) || 20) : null,
    }).select('id').single();

    if (error) { setStatus({ kind: 'error', msg: error.message }); return; }

    if (inserted && openMinor !== 0) {
      const { error: openErr } = await supabase().rpc('set_account_opening_balance', {
        p_account_id: inserted.id,
        p_amount_minor: openMinor,
        p_date: initialDate || today || '2025-08-14',
      });
      if (openErr) {
        setStatus({ kind: 'error', msg: `Account created, but opening balance failed: ${openErr.message}` });
        await fetchData();
        return;
      }
    }

    setStatus({ kind: 'success', msg: `Added account "${name}".` });
    setAccName(''); setInitialBal(''); setCreditLimit(''); setStatementDay(''); setGraceDays('20');
    await fetchData();
  };

  const saveOpeningBalance = async (acc: AccountRow) => {
    let minor = 0;
    try {
      minor = editOpenAmt.trim() ? parseMoneyToMinor(editOpenAmt) : 0;
    } catch (ex) {
      setStatus({ kind: 'error', msg: ex instanceof Error ? ex.message : String(ex) });
      return;
    }

    const { error } = await supabase().rpc('set_account_opening_balance', {
      p_account_id: acc.id,
      p_amount_minor: minor,
      p_date: editOpenDate || today || '2025-08-14',
    });

    if (error) {
      setStatus({ kind: 'error', msg: error.message });
      return;
    }

    setEditingAccId(null);
    setStatus({ kind: 'success', msg: `Updated opening balance for "${acc.name}".` });
    await fetchData();
  };

  const startEdit = (acc: AccountRow) => {
    setEditNameId(acc.id);
    setEditName(acc.name);
    setEditLimit(acc.credit_limit_minor != null ? (acc.credit_limit_minor / 100).toFixed(2) : '');
    setEditStmtDay(acc.statement_day != null ? String(acc.statement_day) : '');
    setEditDueDay(acc.due_day != null ? String(acc.due_day) : '');
  };

  const saveEdit = async (acc: AccountRow) => {
    const isCredit = acc.subtype.includes('credit');
    const name = editName.trim();
    if (!name) { setStatus({ kind: 'error', msg: 'Account name cannot be empty.' }); return; }

    const patch: Record<string, unknown> = { name };

    if (isCredit) {
      if (editStmtDay.trim()) {
        const sd = Number(editStmtDay);
        if (!Number.isInteger(sd) || sd < 1 || sd > 31) {
          setStatus({ kind: 'error', msg: 'Statement day must be between 1 and 31.' });
          return;
        }
        patch.statement_day = sd;
      } else {
        patch.statement_day = null;
      }

      if (editDueDay.trim()) {
        const dd = Number(editDueDay);
        if (!Number.isInteger(dd) || dd < 1 || dd > 31) {
          setStatus({ kind: 'error', msg: 'Due day must be between 1 and 31.' });
          return;
        }
        patch.due_day = dd;
      } else {
        patch.due_day = null;
      }

      if (editLimit.trim()) {
        let limitMinor: number;
        try {
          limitMinor = parseMoneyToMinor(editLimit);
        } catch (ex) {
          setStatus({ kind: 'error', msg: ex instanceof Error ? ex.message : String(ex) });
          return;
        }
        if (limitMinor < 0) {
          setStatus({ kind: 'error', msg: 'Credit limit cannot be negative.' });
          return;
        }
        patch.credit_limit_minor = limitMinor;
      } else {
        patch.credit_limit_minor = null;
      }
    }

    const { error } = await supabase().from('accounts').update(patch).eq('id', acc.id);
    if (error) { setStatus({ kind: 'error', msg: error.message }); return; }

    setEditNameId(null);
    setStatus({ kind: 'success', msg: `Updated "${name}".` });
    await fetchData();
  };

  const archive = async (table: 'accounts' | 'categories', id: number, name: string) => {
    // No confirm dialog: archiving is reversible (Archived section → Restore) and Postgres
    // rejects it with 23503 while transactions still reference the row.
    const { error } = await supabase().from(table).update({ is_active: false }).eq('id', id);
    if (error) {
      setStatus({
        kind: 'error',
        msg: error.code === '23503'
          ? `"${name}" is still referenced by existing transactions — archive not possible.`
          : error.message,
      });
      return;
    }
    setStatus({ kind: 'success', msg: `Archived "${name}".` });
    await fetchData();
  };

  const restore = async (table: 'accounts' | 'categories', id: number, name: string) => {
    const { error } = await supabase().from(table).update({ is_active: true }).eq('id', id);
    if (error) { setStatus({ kind: 'error', msg: error.message }); return; }
    setStatus({ kind: 'success', msg: `Restored "${name}".` });
    await fetchData();
  };

  // ---- 2-step account delete (keeps get_account_delete_impact / remove_account RPCs) ----
  const beginDelete = async (acc: AccountRow) => {
    setDelConfirmId(acc.id);
    setDelImpact(null);
    setDelError(null);
    setDelImpactLoading(true);
    try {
      setDelImpact(await getAccountDeleteImpact(acc.id));
    } catch (err: unknown) {
      setDelError(err instanceof Error ? err.message : 'Failed to check account history.');
    } finally {
      setDelImpactLoading(false);
    }
  };

  const confirmDelete = async (acc: AccountRow) => {
    setDelBusy(true);
    setDelError(null);
    try {
      const hasActive = (delImpact?.active_txn_count ?? 0) > 0;
      await removeAccount(acc.id, hasActive ? 'delete_all' : 'delete_unused');
      setDelConfirmId(null);
      setStatus({ kind: 'success', msg: `Deleted "${acc.name}".` });
      await fetchData();
    } catch (err: unknown) {
      setDelError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setDelBusy(false);
    }
  };

  const signOut = async () => {
    await supabase().auth.signOut();
    router.replace('/login');
  };

  // ---- Account card renderer (called inline in .map — not a component, so no remount/focus loss) ----
  const renderAccountCard = (a: AccountRow) => {
    const openInfo = openingMap[a.id];
    const openMinor = openInfo
      ? (a.type === 'liability' ? Math.abs(openInfo.amount_minor) : openInfo.amount_minor)
      : 0;
    const currBal = balances[a.id] ?? 0;
    const displayCurr = a.type === 'liability' ? -currBal : currBal;
    const isEditing = editingAccId === a.id;
    const isNameEditing = editNameId === a.id;
    const isCredit = a.subtype.includes('credit');
    const isDelConfirm = delConfirmId === a.id;
    const hasActiveTxns = (delImpact?.active_txn_count ?? 0) > 0;

    return (
      <li key={a.id} className="rounded-lg border border-gray-800 bg-gray-900 p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium text-gray-100">{a.name}</span>
              <span className="shrink-0 rounded border border-gray-700 bg-gray-800 px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-gray-400">
                {SUBTYPE_LABEL[a.subtype] ?? a.subtype}
              </span>
            </div>
            <div className="mt-1 text-xs text-gray-400">
              {openInfo ? (
                <>Opening: <span className="tabular text-gray-300">{formatINR(openMinor)}</span> · {fmtDateY(openInfo.date)}</>
              ) : (
                'Opening not set'
              )}
            </div>
            {isCredit && a.statement_day ? (
              <div className="mt-0.5 text-xs text-gray-400">
                Statement on the {ord(a.statement_day)}{a.due_day ? `, due ${ord(a.due_day)}` : ''}
              </div>
            ) : null}
          </div>
          <div className="shrink-0 text-right">
            <span className="sr-only">Current balance: </span>
            <span className="text-sm font-bold tabular-nums text-gray-100" title="Current balance">
              {formatINR(displayCurr)}
            </span>
          </div>
        </div>

        {isDelConfirm ? (
          <div className="mt-2.5 rounded-lg border border-red-900/60 bg-red-950/30 p-2.5">
            {delImpactLoading ? (
              <p className="text-xs text-gray-400">Checking transaction history...</p>
            ) : (
              <>
                {delError ? (
                  <p className="text-xs text-red-300">{delError}</p>
                ) : (
                  <p className="text-xs text-gray-300">
                    {hasActiveTxns ? (
                      <>
                        This account has <strong className="text-white">{delImpact?.active_txn_count} active transaction(s)</strong>
                        {delImpact && delImpact.active_linked_transfer_count > 0
                          ? ` and ${delImpact.active_linked_transfer_count} linked transfer(s)`
                          : ''}. Confirming will permanently delete them.
                      </>
                    ) : (
                      <>
                        No active transactions
                        {delImpact && delImpact.voided_txn_count > 0
                          ? ` (${delImpact.voided_txn_count} voided record(s) will be cleaned up)`
                          : ''}. Delete this account permanently?
                      </>
                    )}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={delBusy || !!delError}
                    onClick={() => void confirmDelete(a)}
                    title={hasActiveTxns
                      ? `Permanently deletes ${delImpact?.active_txn_count} transaction(s)`
                      : 'Delete account permanently'}
                    className="min-h-8 cursor-pointer rounded border border-red-900/70 bg-red-950/50 px-2.5 text-xs font-medium text-red-300 hover:bg-red-950/80 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {delBusy ? 'Deleting...' : 'Confirm delete'}
                  </button>
                  <button
                    type="button"
                    disabled={delBusy}
                    onClick={() => { setDelConfirmId(null); setDelError(null); }}
                    className="min-h-8 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2.5 text-xs font-medium text-gray-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-gray-800/70 pt-2.5">
            <button
              type="button"
              aria-pressed={isEditing}
              onClick={() => {
                if (isEditing) {
                  setEditingAccId(null);
                } else {
                  setEditingAccId(a.id);
                  setEditOpenAmt((openMinor / 100).toFixed(2));
                  setEditOpenDate(openInfo?.date ?? '2025-08-14');
                }
              }}
              className={`min-h-8 cursor-pointer rounded border px-2 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                isEditing
                  ? 'border-blue-700 bg-blue-900/40 text-blue-200'
                  : 'border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
            >
              {isEditing ? 'Close opening' : 'Opening ₹'}
            </button>
            <button
              type="button"
              aria-pressed={isNameEditing}
              onClick={() => {
                if (isNameEditing) setEditNameId(null);
                else startEdit(a);
              }}
              aria-label={`Edit ${a.name}`}
              className={`min-h-8 cursor-pointer rounded border px-2 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                isNameEditing
                  ? 'border-blue-700 bg-blue-900/40 text-blue-200'
                  : 'border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
            >
              {isNameEditing ? 'Close edit' : 'Edit'}
            </button>
            <button
              type="button"
              onClick={() => void archive('accounts', a.id, a.name)}
              aria-label={`Archive ${a.name}`}
              className="min-h-8 cursor-pointer rounded px-2 text-xs text-gray-400 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
            >
              Archive
            </button>
            <button
              type="button"
              onClick={() => void beginDelete(a)}
              aria-label={`Delete ${a.name}`}
              className="min-h-8 cursor-pointer rounded px-2 text-xs font-medium text-red-400 hover:text-red-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
            >
              Delete
            </button>
          </div>
        )}

        {isNameEditing ? (
          <div className="mt-3 border-t border-gray-800 pt-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label="Account name" htmlFor={`nm-${a.id}`}>
                <input
                  id={`nm-${a.id}`}
                  type="text"
                  value={editName}
                  onChange={e => setEditName(e.target.value)}
                  className={inputCls}
                />
              </Field>
              {isCredit ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Field label="Statement day (1–31)" htmlFor={`sd-${a.id}`}>
                    <input
                      id={`sd-${a.id}`}
                      inputMode="numeric"
                      value={editStmtDay}
                      onChange={e => setEditStmtDay(e.target.value)}
                      className={inputCls}
                    />
                  </Field>
                  <Field label="Due day (1–31)" htmlFor={`dd-${a.id}`}>
                    <input
                      id={`dd-${a.id}`}
                      inputMode="numeric"
                      value={editDueDay}
                      onChange={e => setEditDueDay(e.target.value)}
                      className={inputCls}
                    />
                  </Field>
                  <Field label="Credit limit (₹)" htmlFor={`cl-${a.id}`}>
                    <input
                      id={`cl-${a.id}`}
                      type="text"
                      inputMode="decimal"
                      value={editLimit}
                      onChange={e => setEditLimit(e.target.value)}
                      className={inputCls}
                    />
                  </Field>
                </div>
              ) : null}
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => void saveEdit(a)} className={btn('primary', 'text-xs')}>
                Save changes
              </button>
              <button type="button" onClick={() => setEditNameId(null)} className={btn('neutral', 'text-xs')}>
                Cancel
              </button>
            </div>
          </div>
        ) : null}

        {isEditing ? (
          <div className="mt-3 grid grid-cols-1 gap-2 border-t border-gray-800 pt-3 sm:grid-cols-3">
            <Field label="Opening Balance (₹)" htmlFor={`ob-amt-${a.id}`}>
              <input
                id={`ob-amt-${a.id}`}
                type="text"
                inputMode="decimal"
                value={editOpenAmt}
                onChange={e => setEditOpenAmt(e.target.value)}
                className={inputCls}
              />
            </Field>
            <Field label="As of date" htmlFor={`ob-dt-${a.id}`}>
              <input
                id={`ob-dt-${a.id}`}
                type="date"
                value={editOpenDate}
                onChange={e => setEditOpenDate(e.target.value)}
                className={inputCls}
              />
            </Field>
            <div className="flex items-end">
              <button type="button" onClick={() => void saveOpeningBalance(a)} className={btn('primary', 'w-full text-xs')}>
                Save initial ₹
              </button>
            </div>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <AppShell wide
      title="Settings"
      subtitle="Accounts, opening balances, categories and session"
      actions={<button type="button" onClick={signOut} className={btn('neutral', 'text-xs')}>Sign out</button>}
    >
      {status ? <div className="mb-4"><Banner kind={status.kind}>{status.msg}</Banner></div> : null}

      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Settings sections">
        {(['accounts', 'categories'] as const).map(t => (
          <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}
                  className={`min-h-10 cursor-pointer rounded-lg border px-4 text-sm font-semibold capitalize transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                    tab === t
                      ? 'border-blue-700 bg-blue-900/40 text-blue-200'
                      : 'border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>
            {t} (<span className="tabular">{t === 'accounts' ? activeAccounts.length : activeCats.length}</span>)
          </button>
        ))}
      </div>

      {tab === 'categories' ? (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,448px)_minmax(0,1fr)]">
          <section className="surface-panel min-w-0 max-w-md p-4 sm:p-6 self-start lg:sticky lg:top-6">
            <CardTitle>New category</CardTitle>
            <form onSubmit={addCategory} className="space-y-3">
              <Field label="Name" htmlFor="cat-name">
                <input id="cat-name" required value={catName} onChange={e => setCatName(e.target.value)}
                       placeholder="e.g. Travel, Gym, Salary" className={inputCls} />
              </Field>
              <Field label="Type" htmlFor="cat-kind" hint="Filters the categories list to this kind.">
                <select id="cat-kind" value={catKind}
                        onChange={e => {
                          const v = e.target.value as 'expense' | 'income';
                          setCatKind(v);
                          setCatFilter(v);
                        }}
                        className={inputCls}>
                  <option value="expense">Expense</option>
                  <option value="income">Income</option>
                </select>
              </Field>
              <button type="submit" className={btn('primary', 'w-full')}>Create category</button>
            </form>
          </section>

          <section className="surface-panel min-w-0 p-4 sm:p-6">
            <CardTitle>Categories ({activeCats.length})</CardTitle>

            <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label="Filter categories by kind">
              <button type="button" onClick={() => setCatFilter('all')}
                      aria-pressed={activeCatFilter === 'all'} className={pillCls(activeCatFilter === 'all')}>
                All <span className="tabular">({activeCats.length})</span>
              </button>
              {catPills.map(p => (
                <button key={p.key} type="button" onClick={() => setCatFilter(p.key)}
                        aria-pressed={activeCatFilter === p.key} className={pillCls(activeCatFilter === p.key)}>
                  {p.label} <span className="tabular">({catCounts[p.key] ?? 0})</span>
                </button>
              ))}
            </div>

            <div className="mb-3">
              <input
                type="search"
                value={catSearch}
                onChange={e => setCatSearch(e.target.value)}
                placeholder="Search categories..."
                aria-label="Search categories"
                className={`${inputCls} sm:max-w-xs`}
              />
            </div>

            <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {visibleCats.length === 0 ? (
                <li className="rounded-lg border border-gray-800 bg-gray-900 p-3 text-xs text-gray-400 sm:col-span-2">
                  No categories match the current filter.
                </li>
              ) : null}
              {visibleCats.map(c => {
                const isEditing = catEditId === c.id;
                const isImportDefault = isImportDefaultName(c.name);
                const isDelConfirm = catDelId === c.id;
                return (
                  <li key={c.id} className="rounded-lg border border-gray-800 bg-gray-900 p-2.5">
                    {isEditing ? (
                      <div>
                        <input id={`cat-${c.id}`} value={catEditName}
                               onChange={e => setCatEditName(e.target.value)}
                               onKeyDown={e => {
                                 if (e.key === 'Enter') { e.preventDefault(); void saveCatEdit(c); }
                                 else if (e.key === 'Escape') { e.preventDefault(); setCatEditId(null); }
                               }}
                               aria-label={`Rename ${c.name}`}
                               className={inputCls} />
                        <div className="mt-2 flex gap-1.5">
                          <button type="button" onClick={() => void saveCatEdit(c)}
                                  className="min-h-8 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2.5 text-xs font-medium text-blue-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                            Save changes
                          </button>
                          <button type="button" onClick={() => setCatEditId(null)}
                                  className="min-h-8 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2.5 text-xs font-medium text-gray-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : isDelConfirm ? (
                      <div className="rounded border border-red-900/60 bg-red-950/30 p-2">
                        <p className="text-xs text-gray-300">Delete &ldquo;{c.name}&rdquo; permanently?</p>
                        <div className="mt-1.5 flex gap-1.5">
                          <button type="button" disabled={catDelBusy}
                                  onClick={() => void deleteCategory(c)}
                                  className="min-h-8 cursor-pointer rounded border border-red-900/70 bg-red-950/50 px-2.5 text-xs font-medium text-red-300 hover:bg-red-950/80 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50">
                            {catDelBusy ? 'Deleting...' : 'Confirm delete'}
                          </button>
                          <button type="button" disabled={catDelBusy}
                                  onClick={() => setCatDelId(null)}
                                  className="min-h-8 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2.5 text-xs font-medium text-gray-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50">
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-gray-100">{c.name}</span>
                          <span className="shrink-0 rounded border border-gray-700 bg-gray-800 px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-gray-400">
                            {c.kind}
                          </span>
                        </div>
                        <div className="mt-2 flex items-center gap-1">
                          {isImportDefault ? (
                            <span title="Used by CSV import defaults"
                                  className="min-h-8 rounded border border-gray-700 bg-gray-800 px-2 text-xs text-gray-400">
                              import default
                            </span>
                          ) : (
                            <button type="button" onClick={() => startCatEdit(c)}
                                    aria-label={`Edit ${c.name}`}
                                    className="min-h-8 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2 text-xs font-medium text-gray-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                              Edit
                            </button>
                          )}
                          <button type="button" onClick={() => void archive('categories', c.id, c.name)}
                                  aria-label={`Archive ${c.name}`}
                                  className="min-h-8 cursor-pointer rounded px-2 text-xs text-gray-400 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                            Archive
                          </button>
                          <button type="button" onClick={() => setCatDelId(c.id)}
                                  aria-label={`Delete ${c.name}`}
                                  className="min-h-8 cursor-pointer rounded px-2 text-xs font-medium text-red-400 hover:text-red-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                            Delete
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>

            {archivedCats.length > 0 ? (
              <details className="mt-4 rounded-lg border border-gray-800 bg-gray-900/50">
                <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-gray-400 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                  Archived ({archivedCats.length})
                </summary>
                <ul className="space-y-1.5 px-3 pb-3">
                  {archivedCats.map(c => (
                    <li key={c.id} className="flex items-center justify-between gap-2 rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5">
                      <span className="min-w-0 truncate text-xs text-gray-300">
                        {c.name} <span className="text-gray-500">· {c.kind}</span>
                      </span>
                      <button type="button" onClick={() => void restore('categories', c.id, c.name)}
                              className="min-h-8 shrink-0 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2 text-xs font-medium text-gray-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                        Restore
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,448px)_minmax(0,1fr)]">
          <section className="surface-panel min-w-0 max-w-md p-4 sm:p-6 self-start lg:sticky lg:top-6">
            <CardTitle>New account</CardTitle>
            <form onSubmit={addAccount} className="space-y-3">
              <Field label="Name" htmlFor="acc-name">
                <input id="acc-name" required value={accName} onChange={e => setAccName(e.target.value)}
                       placeholder="e.g. ICICI Bank 6432" className={inputCls} />
              </Field>
              <Field label="Kind" htmlFor="acc-kind" hint="Filters the accounts list to this kind.">
                <select id="acc-kind" value={accKind}
                        onChange={e => {
                          const v = e.target.value;
                          setAccKind(v);
                          setAccFilter(v);
                        }}
                        className={inputCls}>
                  {KINDS.map(k => <option key={k.key} value={k.key}>{k.label}</option>)}
                </select>
              </Field>

              <div className="grid grid-cols-2 gap-3">
                <Field label="Initial / Opening Balance (₹)" htmlFor="acc-open">
                  <input id="acc-open" type="text" inputMode="decimal" value={initialBal}
                         onChange={e => setInitialBal(e.target.value)} placeholder="0.00" className={inputCls} />
                </Field>
                <Field label="Opening date" htmlFor="acc-open-date">
                  <input id="acc-open-date" type="date" value={initialDate}
                         onChange={e => setInitialDate(e.target.value)} className={inputCls} />
                </Field>
              </div>

              {accKind === 'credit_card' ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-3">
                    <Field label="Credit limit (₹)" htmlFor="acc-limit">
                      <input id="acc-limit" inputMode="decimal" value={creditLimit}
                             onChange={e => setCreditLimit(e.target.value)} placeholder="100000" className={inputCls} />
                    </Field>
                    <Field label="Statement day" htmlFor="acc-stmt">
                      <input id="acc-stmt" inputMode="numeric" value={statementDay}
                             onChange={e => setStatementDay(e.target.value)} placeholder="15" className={inputCls} />
                    </Field>
                    <Field label="Days to pay" htmlFor="acc-grace">
                      <input id="acc-grace" inputMode="numeric" value={graceDays}
                             onChange={e => setGraceDays(e.target.value)} placeholder="20" className={inputCls} />
                    </Field>
                  </div>
                  {(() => {
                    const sd = Number(statementDay);
                    if (!today || !Number.isInteger(sd) || sd < 1 || sd > 31) return null;
                    const p = previewCard(sd, Number(graceDays) || 20, today);
                    return (
                      <p className="text-xs text-gray-400">
                        Next statement {fmtDate(p.nextStatement)}, payment due {fmtDate(p.nextDue)} (day {p.dueDay} of the month).
                        Check your card app: if the bank prints a different due date, change “Days to pay”.
                      </p>
                    );
                  })()}
                </div>
              ) : null}

              <button type="submit" className={btn('primary', 'w-full')}>Create account</button>
            </form>
          </section>

          <section className="surface-panel min-w-0 p-4 sm:p-6">
            <CardTitle>Accounts ({activeAccounts.length})</CardTitle>

            <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter accounts by kind">
              <button type="button" onClick={() => setAccFilter('all')}
                      aria-pressed={accFilter === 'all'} className={pillCls(accFilter === 'all')}>
                All <span className="tabular">({activeAccounts.length})</span>
              </button>
              {accPills.map(p => (
                <button key={p.key} type="button" onClick={() => setAccFilter(p.key)}
                        aria-pressed={accFilter === p.key} className={pillCls(accFilter === p.key)}>
                  {p.label} <span className="tabular">({accCounts[p.key] ?? 0})</span>
                </button>
              ))}
            </div>

            {visibleAccounts.length === 0 ? (
              <p className="py-6 text-center text-xs text-gray-400">
                {accFilter === 'all'
                  ? 'No accounts yet — create one with the form.'
                  : `No ${accFilterLabel} accounts yet.`}
              </p>
            ) : accountGroups.length > 0 ? (
              <div className="space-y-4">
                {accountGroups.map(g => (
                  <section key={g.key}>
                    <h3 className="px-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                      {g.label} <span className="tabular font-normal text-gray-600">({g.items.length})</span>
                    </h3>
                    <ul className="space-y-2.5">
                      {g.items.map(a => renderAccountCard(a))}
                    </ul>
                  </section>
                ))}
              </div>
            ) : (
              <ul className="space-y-2.5">
                {visibleAccounts.map(a => renderAccountCard(a))}
              </ul>
            )}

            {archivedAccounts.length > 0 ? (
              <details className="mt-4 rounded-lg border border-gray-800 bg-gray-900/50">
                <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-gray-400 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                  Archived ({archivedAccounts.length})
                </summary>
                <ul className="space-y-1.5 px-3 pb-3">
                  {archivedAccounts.map(a => (
                    <li key={a.id} className="flex items-center justify-between gap-2 rounded border border-gray-800 bg-gray-900 px-2.5 py-1.5">
                      <span className="min-w-0 truncate text-xs text-gray-300">
                        {a.name} <span className="text-gray-500">· {SUBTYPE_LABEL[a.subtype] ?? a.subtype}</span>
                      </span>
                      <button type="button" onClick={() => void restore('accounts', a.id, a.name)}
                              className="min-h-8 shrink-0 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2 text-xs font-medium text-gray-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                        Restore
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>
        </div>
      )}
    </AppShell>
  );
}
