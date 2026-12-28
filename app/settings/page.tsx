'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import AppShell from '@/components/AppShell';
import { dueDayFromGrace, fmtDate, previewCard } from '@/lib/creditCard';
import { Banner, CardTitle, Field, btn, inputCls } from '@/components/ui';
import { formatINR, parseMoneyToMinor } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { AccountRow, BalanceRow, CategoryRow, AccountSubtype } from '@/lib/types';
import { useToday } from '@/lib/use-today';
import DeleteAccountDialog from '@/components/DeleteAccountDialog';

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

const KINDS: { key: string; label: string; type: 'asset' | 'liability'; subtype: AccountSubtype }[] = [
  { key: 'bank',        label: 'Bank account', type: 'asset',     subtype: 'bank' },
  { key: 'cash',        label: 'Cash in hand', type: 'asset',     subtype: 'cash' },
  { key: 'wallet',      label: 'Wallet / UPI', type: 'asset',     subtype: 'wallet' },
  { key: 'investment',  label: 'Investments',  type: 'asset',     subtype: 'investment' },
  { key: 'fd',          label: 'FD / RD',      type: 'asset',     subtype: 'fd' },
  { key: 'credit_card', label: 'Credit card',  type: 'liability', subtype: 'credit_card' },
  { key: 'loan',        label: 'Loan',         type: 'liability', subtype: 'loan' },
];

export default function Settings() {
  const router = useRouter();
  const today = useToday();
  const [status, setStatus] = useState<Status>(null);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [balances, setBalances] = useState<Record<number, number>>({});
  const [openingMap, setOpeningMap] = useState<Record<number, { amount_minor: number; date: string }>>({});
  const [deleteTarget, setDeleteTarget] = useState<AccountRow | null>(null);

  // Desktop sub-tab for the two settings sections (visual only — nothing is unloaded or refetched)
  const [tab, setTab] = useState<'accounts' | 'categories'>('accounts');

  const [catName, setCatName] = useState('');
  const [catKind, setCatKind] = useState<'expense' | 'income'>('expense');

  // Category list filter (client-side only, over the loaded list) + inline name edit
  const [catFilter, setCatFilter] = useState('all');   // 'all' | kind
  const [catEditId, setCatEditId] = useState<number | null>(null);
  const [catEditName, setCatEditName] = useState('');

  const [accName, setAccName] = useState('');
  const [accKind, setAccKind] = useState('bank');
  const [initialBal, setInitialBal] = useState('');
  const [initialDate, setInitialDate] = useState('2025-08-14');
  const [creditLimit, setCreditLimit] = useState('');
  const [statementDay, setStatementDay] = useState('');
  const [graceDays, setGraceDays] = useState('20');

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

  const fetchData = useCallback(async () => {
    const db = supabase();
    const [catRes, accRes, balRes, openRes] = await Promise.all([
      db.from('categories').select('id,name,kind,parent_id,is_active').eq('is_active', true).order('kind').order('name'),
      db.from('accounts').select('id,name,type,subtype,currency,is_active,credit_limit_minor,statement_day,due_day').eq('is_active', true).order('name'),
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
    (openRes.data ?? []).forEach((t: any) => {
      (t.postings ?? []).forEach((p: any) => {
        oMap[p.account_id] = { amount_minor: p.amount_minor, date: t.txn_date };
      });
    });
    setOpeningMap(oMap);
  }, []);

  useEffect(() => { void fetchData(); }, [fetchData]);

  const catCounts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const c of categories) m[c.kind] = (m[c.kind] ?? 0) + 1;
    return m;
  }, [categories]);

  const catKinds = useMemo(() => Object.keys(catCounts).sort(), [catCounts]);

  const activeFilter = catFilter === 'all' || catKinds.includes(catFilter) ? catFilter : 'all';

  const visibleCats = useMemo(
    () => (activeFilter === 'all' ? categories : categories.filter(c => c.kind === activeFilter)),
    [categories, activeFilter],
  );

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
    const dup = categories.some(x =>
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

  const deleteAccount = (acc: AccountRow) => {
    setDeleteTarget(acc);
  };

  const archive = async (table: 'accounts' | 'categories', id: number, name: string) => {
    if (!window.confirm(`Archive "${name}"? Past transactions are preserved.`)) return;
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

  const signOut = async () => {
    await supabase().auth.signOut();
    router.replace('/login');
  };

  const accountsCount = accounts.filter(a => a.type !== 'expense' && a.type !== 'income' && a.type !== 'equity').length;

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
            {t} (<span className="tabular">{t === 'accounts' ? accountsCount : categories.length}</span>)
          </button>
        ))}
      </div>

      {tab === 'categories' ? (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,448px)_minmax(0,1fr)]">
          <section className="surface-panel min-w-0 max-w-md p-4 sm:p-6">
            <CardTitle>New category</CardTitle>
            <form onSubmit={addCategory} className="space-y-3">
              <Field label="Name" htmlFor="cat-name">
                <input id="cat-name" required value={catName} onChange={e => setCatName(e.target.value)}
                       placeholder="e.g. Travel, Gym, Salary" className={inputCls} />
              </Field>
              <Field label="Type" htmlFor="cat-kind">
                <select id="cat-kind" value={catKind}
                        onChange={e => setCatKind(e.target.value as 'expense' | 'income')} className={inputCls}>
                  <option value="expense">Expense</option>
                  <option value="income">Income</option>
                </select>
              </Field>
              <button type="submit" className={btn('primary', 'w-full')}>Save category</button>
            </form>
          </section>

          <section className="surface-panel min-w-0 p-4 sm:p-6">
            <CardTitle>Categories ({categories.length})</CardTitle>

            <div className="mb-3 flex flex-wrap gap-1.5">
              {['all', ...catKinds].map(k => (
                <button key={k} type="button" onClick={() => setCatFilter(k)}
                        aria-pressed={activeFilter === k}
                        className={`min-h-9 cursor-pointer rounded border px-2.5 text-xs font-medium capitalize focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                          activeFilter === k
                            ? 'border-blue-700 bg-blue-900/40 text-blue-200'
                            : 'border-gray-700 bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>
                  {k === 'all' ? 'All' : k} <span className="tabular">({k === 'all' ? categories.length : catCounts[k]})</span>
                </button>
              ))}
            </div>

            <ul className="max-h-96 space-y-2 overflow-y-auto pr-1">
              {visibleCats.length === 0 ? (
                <li className="text-xs text-gray-400">No categories in this type.</li>
              ) : null}
              {visibleCats.map(c => {
                const isEditing = catEditId === c.id;
                const isImportDefault = isImportDefaultName(c.name);
                return (
                  <li key={c.id} className="rounded-lg border border-gray-800 bg-gray-900 p-2.5">
                    <div className="flex items-center justify-between gap-3">
                      {isEditing ? (
                        <input id={`cat-${c.id}`} value={catEditName}
                               onChange={e => setCatEditName(e.target.value)}
                               onKeyDown={e => {
                                 if (e.key === 'Enter') { e.preventDefault(); void saveCatEdit(c); }
                                 else if (e.key === 'Escape') { e.preventDefault(); setCatEditId(null); }
                               }}
                               className={inputCls} />
                      ) : (
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-gray-100">{c.name}</div>
                          <div className="text-xs capitalize text-gray-400">{c.kind}</div>
                        </div>
                      )}

                      <div className="flex shrink-0 items-center gap-1">
                        {isEditing ? (
                          <>
                            <button type="button" onClick={() => void saveCatEdit(c)}
                                    className="min-h-9 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2.5 text-xs font-medium text-blue-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                              Save
                            </button>
                            <button type="button" onClick={() => setCatEditId(null)}
                                    className="min-h-9 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2.5 text-xs font-medium text-gray-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                              Cancel
                            </button>
                          </>
                        ) : isImportDefault ? (
                          <span title="Used by CSV import defaults"
                                className="min-h-9 rounded border border-gray-700 bg-gray-800 px-2.5 text-xs text-gray-400">
                            import default
                          </span>
                        ) : (
                          <button type="button" onClick={() => startCatEdit(c)}
                                  aria-label={`Edit ${c.name}`}
                                  className="min-h-9 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2.5 text-xs font-medium text-blue-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                            Edit
                          </button>
                        )}
                        <button type="button" onClick={() => archive('categories', c.id, c.name)}
                                aria-label={`Archive ${c.name}`}
                                className="min-h-11 min-w-11 shrink-0 cursor-pointer rounded text-xs text-gray-400 hover:text-red-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
                          Archive
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,448px)_minmax(0,1fr)]">
          <section className="surface-panel min-w-0 max-w-md p-4 sm:p-6">
            <CardTitle>New account</CardTitle>
            <form onSubmit={addAccount} className="space-y-3">
              <Field label="Name" htmlFor="acc-name">
                <input id="acc-name" required value={accName} onChange={e => setAccName(e.target.value)}
                       placeholder="e.g. ICICI Bank 6432" className={inputCls} />
              </Field>
              <Field label="Kind" htmlFor="acc-kind">
                <select id="acc-kind" value={accKind} onChange={e => setAccKind(e.target.value)} className={inputCls}>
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

              <button type="submit" className={btn('primary', 'w-full')}>Save account</button>
            </form>
          </section>

          <section className="surface-panel min-w-0 p-4 sm:p-6">
            <CardTitle>Accounts ({accountsCount})</CardTitle>
            <ul className="max-h-96 space-y-2.5 overflow-y-auto pr-1">
              {accounts
                .filter(a => a.type !== 'expense' && a.type !== 'income' && a.type !== 'equity')
                .map(a => {
                  const openInfo = openingMap[a.id];
                  const openMinor = openInfo
                    ? (a.type === 'liability' ? Math.abs(openInfo.amount_minor) : openInfo.amount_minor)
                    : 0;
                  const currBal = balances[a.id] ?? 0;
                  const displayCurr = a.type === 'liability' ? -currBal : currBal;
                  const isEditing = editingAccId === a.id;
                  const isNameEditing = editNameId === a.id;
                  const isCredit = a.subtype.includes('credit');

                  return (
                    <li key={a.id} className="rounded-lg border border-gray-800 bg-gray-900 p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-gray-100">{a.name}</div>
                          <div className="mt-0.5 text-xs capitalize text-gray-400">
                            {a.type} · {a.subtype.replace('_', ' ')} · Current: <span className="tabular text-gray-300">{formatINR(displayCurr)}</span>
                          </div>
                          {a.subtype.includes('credit') && a.statement_day ? (
                            <div className="mt-0.5 text-xs text-gray-400">
                              Statement on the {ord(a.statement_day)}{a.due_day ? `, due ${ord(a.due_day)}` : ''}
                            </div>
                          ) : null}
                          <div className="mt-0.5 text-xs text-gray-400">
                            Opening balance: <span className="tabular text-blue-300">{formatINR(openMinor)}</span>
                            {openInfo ? ` (as of ${openInfo.date})` : ' (not set)'}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingAccId(null);
                              } else {
                                setEditingAccId(a.id);
                                setEditOpenAmt((openMinor / 100).toFixed(2));
                                setEditOpenDate(openInfo?.date ?? '2025-08-14');
                              }
                            }}
                            className="min-h-9 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2.5 text-xs font-medium text-blue-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                          >
                            {isEditing ? 'Close' : 'Edit initial ₹'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isNameEditing) setEditNameId(null);
                              else startEdit(a);
                            }}
                            aria-label={`Edit ${a.name}`}
                            className="min-h-9 cursor-pointer rounded border border-gray-700 bg-gray-800 px-2.5 text-xs font-medium text-blue-300 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                          >
                            {isNameEditing ? 'Close' : 'Edit'}
                          </button>
                          <button
                            type="button"
                            onClick={() => archive('accounts', a.id, a.name)}
                            aria-label={`Archive ${a.name}`}
                            className="min-h-9 cursor-pointer px-2 text-xs text-gray-400 hover:text-red-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                          >
                            Archive
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteAccount(a)}
                            aria-label={`Delete ${a.name}`}
                            className="min-h-9 cursor-pointer px-2 text-xs font-medium text-red-400 hover:text-red-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                          >
                            Delete
                          </button>
                        </div>
                      </div>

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
                            <button
                              type="button"
                              onClick={() => void saveEdit(a)}
                              className={btn('primary', 'text-xs')}
                            >
                              Save changes
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditNameId(null)}
                              className={btn('neutral', 'text-xs')}
                            >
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
                            <button
                              type="button"
                              onClick={() => void saveOpeningBalance(a)}
                              className={btn('primary', 'w-full text-xs')}
                            >
                              Save initial ₹
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
            </ul>
          </section>
        </div>
      )}

      <DeleteAccountDialog
        account={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onSuccess={async (msg) => {
          setStatus({ kind: 'success', msg });
          await fetchData();
        }}
      />
    </AppShell>
  );
}
