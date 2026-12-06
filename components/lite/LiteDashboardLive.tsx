'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import { Banner } from '@/components/ui';
import { LiteCharts } from '@/components/lite/LiteCharts';
import { LiteEntryForm, LiteManagePanel } from '@/components/lite/LiteControls';
import {
  currentMonth,
  monthLabel,
  monthTotals,
  openingBalance,
  shiftMonth,
} from '@/lib/lite/balance';
import type { LiteCategoryRow, LiteEntryRow, LitePayeeRow, LiteKind } from '@/lib/lite/types';

const inr = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function fmtMinor(amountMinor: number): string {
  return `₹${inr.format(amountMinor / 100)}`;
}

function fmtDay(date: string): string {
  return new Date(date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

function mapName(map: Map<number, string>, id: number | null): string | undefined {
  return id == null ? undefined : map.get(id);
}

type Tab = 'entries' | 'charts' | 'manage';
type ModalState = { editing: LiteEntryRow | null; defaultKind?: LiteKind } | null;

const CARD = 'rounded-2xl border border-white/10 bg-slate-900/60 p-4';
const TEXT_BTN = 'min-h-[44px] inline-flex items-center text-sm text-slate-400';
const NAV_BTN =
  'min-h-14 w-11 shrink-0 rounded-xl border border-white/10 bg-slate-900/60 text-lg leading-none text-slate-200';
/** min-h-12 = 48px, w-26 = 104px: large touch targets for phone use. */
const ACTION_BTN =
  'inline-flex min-h-12 w-26 items-center justify-center gap-2 rounded-xl px-4 text-base font-semibold';
const EDIT_BTN = `${ACTION_BTN} bg-blue-600 text-white hover:bg-blue-500`;
const DELETE_BTN = `${ACTION_BTN} border-2 border-red-500 bg-red-50 text-red-500 hover:bg-red-100`;

export function LiteDashboardLive({
  ownerId,
  readOnly,
  title,
}: {
  ownerId: string;
  readOnly: boolean;
  title?: string;
}) {
  const [month, setMonth] = useState(currentMonth);
  const [entries, setEntries] = useState<LiteEntryRow[]>([]);
  const [categories, setCategories] = useState<LiteCategoryRow[]>([]);
  const [payees, setPayees] = useState<LitePayeeRow[]>([]);
  const [tab, setTab] = useState<Tab>('entries');
  const [modal, setModal] = useState<ModalState>(null);
  const [pendingDelete, setPendingDelete] = useState<LiteEntryRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    const supabase = getSupabase();
    const [entriesRes, categoriesRes, payeesRes] = await Promise.all([
      supabase.from('lite_entries').select('*').eq('user_id', ownerId).order('entry_date', { ascending: false }),
      supabase.from('lite_categories').select('*').eq('user_id', ownerId).order('name'),
      supabase.from('lite_payees').select('*').eq('user_id', ownerId).order('name'),
    ]);
    if (entriesRes.error || categoriesRes.error || payeesRes.error) {
      setError(entriesRes.error?.message ?? categoriesRes.error?.message ?? payeesRes.error?.message ?? 'Failed to load data');
    } else {
      setEntries(entriesRes.data as LiteEntryRow[]);
      setCategories(categoriesRes.data as LiteCategoryRow[]);
      setPayees(payeesRes.data as LitePayeeRow[]);
    }
    setBusy(false);
  }, [ownerId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!modal && !pendingDelete) return;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  }, [modal, pendingDelete]);

  const monthEntries = useMemo(
    () => entries.filter((e) => e.entry_date.slice(0, 7) === month),
    [entries, month],
  );

  const carriedOver = useMemo(() => openingBalance(entries, month), [entries, month]);
  const { received, spent } = useMemo(() => monthTotals(monthEntries, month), [monthEntries, month]);
  const remaining = carriedOver + received - spent;

  const prevMonth = shiftMonth(month, -1);

  const catName = new Map(categories.map((c) => [c.id, c.name]));
  const payeeName = new Map(payees.map((p) => [p.id, p.name]));

  const tabs: Tab[] = readOnly ? ['entries', 'charts'] : ['entries', 'charts', 'manage'];
  const activeTab = tabs.includes(tab) ? tab : 'entries';

  // Compact Remaining in the sticky bar, shown only once the big summary card has
  // scrolled out from under it. Defaults to true so SSR and first paint agree.
  const summaryRef = useRef<HTMLDivElement | null>(null);
  const [summaryVisible, setSummaryVisible] = useState(true);

  useEffect(() => {
    const el = summaryRef.current;
    // -160px top inset: "intersecting" only while the card is still below the bar.
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      ([entry]) => setSummaryVisible(entry.isIntersecting),
      { rootMargin: '-160px 0px 0px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  async function signOut() {
    setBusy(true);
    const { error: err } = await getSupabase().auth.signOut();
    setBusy(false);
    if (err) {
      setError(err.message);
      return;
    }
    window.location.reload();
  }

  /** Only ever called from the "Yes, delete" button of the confirm dialog. */
  async function removeEntry(entry: LiteEntryRow) {
    setBusy(true);
    setError(null);
    const { error: err } = await getSupabase().from('lite_entries').delete().eq('id', entry.id);
    setBusy(false);
    if (err) {
      setError(err.message);
      return;
    }
    if (modal?.editing?.id === entry.id) setModal(null);
    await refresh();
  }

  return (
    <div className={`lite-light mx-auto max-w-xl space-y-4 p-4 ${readOnly ? '' : 'pb-[calc(5.5rem+env(safe-area-inset-bottom))]'}`}>
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-slate-100">{title ?? 'Lite Finance'}</h1>
        {!readOnly && (
          <button className={TEXT_BTN} onClick={signOut} disabled={busy}>Sign Out</button>
        )}
      </div>

      <div className="sticky top-0 z-40 -mx-4 space-y-1.5 border-b border-slate-600 bg-slate-950 px-4 pb-2 pt-2 sm:-mx-6 sm:px-6">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Previous month"
            className={NAV_BTN}
            onClick={() => setMonth(shiftMonth(month, -1))}
          >
            ‹
          </button>
          <input
            type="month"
            aria-label="Month"
            className="min-h-14 w-full flex-1 rounded-xl border border-white/10 bg-slate-900/60 px-3 text-base font-semibold text-slate-200"
            value={month}
            onChange={(e) => setMonth(e.target.value || currentMonth())}
          />
          <button
            type="button"
            aria-label="Next month"
            className={NAV_BTN}
            onClick={() => setMonth(shiftMonth(month, 1))}
          >
            ›
          </button>
        </div>
        {!summaryVisible && (
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-base font-semibold text-slate-400">Remaining</span>
            <span className="text-xl font-bold text-slate-100">{fmtMinor(remaining)}</span>
          </div>
        )}
        <div className="flex gap-2">
          {tabs.map((t) => (
            <button
              key={t}
              className={`min-h-12 flex-1 rounded-xl px-3 text-base font-semibold ${
                activeTab === t ? 'bg-slate-800 text-slate-100' : 'text-slate-400'
              }`}
              onClick={() => setTab(t)}
            >
              {t === 'entries' ? 'Entries' : t === 'charts' ? 'Charts' : 'Manage'}
            </button>
          ))}
        </div>
      </div>

      {error && <Banner kind="error">{error}</Banner>}

      <div className={CARD} ref={summaryRef}>
        <div className="text-base font-semibold uppercase tracking-wide text-slate-400">Remaining</div>
        <div className="mt-1 text-4xl font-bold text-slate-100">{fmtMinor(remaining)}</div>
        <div className="mt-3 grid grid-cols-3 gap-2">
          <div>
            <div className="text-base font-semibold text-slate-400">Carried over</div>
            <div className="text-lg font-bold text-slate-300">{fmtMinor(carriedOver)}</div>
          </div>
          <div>
            <div className="text-base font-semibold text-slate-400">Received</div>
            <div className="text-lg font-bold text-emerald-400">{fmtMinor(received)}</div>
          </div>
          <div>
            <div className="text-base font-semibold text-slate-400">Spent</div>
            <div className="text-lg font-bold text-rose-400">{fmtMinor(spent)}</div>
          </div>
        </div>
      </div>

      {activeTab === 'entries' && (
        <div className="space-y-2">
          {monthEntries.length === 0 && (
            <div className={`${CARD} text-sm text-slate-400`}>
              <div>No entries in {monthLabel(month)}.</div>
              <button
                type="button"
                className="mt-3 min-h-[44px] rounded-xl border border-white/10 bg-slate-800 px-3 text-sm font-medium text-slate-200"
                onClick={() => setMonth(prevMonth)}
              >
                View {monthLabel(prevMonth)} →
              </button>
            </div>
          )}
          {monthEntries.map((e) => (
            <div key={e.id} className={CARD}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-lg font-semibold text-slate-200">
                    {mapName(catName, e.category_id) ?? (e.kind === 'expense' ? 'Expense' : 'Received')}
                    {mapName(payeeName, e.payee_id) ? ` · ${mapName(payeeName, e.payee_id)}` : ''}
                  </div>
                </div>
                <div className={`shrink-0 text-xl font-bold ${e.kind === 'expense' ? 'text-rose-400' : 'text-emerald-400'}`}>
                  {e.kind === 'expense' ? '−' : '+'}{fmtMinor(e.amount_minor)}
                </div>
              </div>
              <div className="mt-1 min-w-0 break-words text-base font-medium text-slate-400">
                {fmtDay(e.entry_date)}
                {e.notes ? <span className="ml-2 break-words">{e.notes}</span> : null}
              </div>
              {!readOnly && (
                <div className="mt-3 flex justify-between gap-4 border-t border-white/10 pt-3">
                  <button type="button" className={EDIT_BTN} onClick={() => setModal({ editing: e })}>
                    <span aria-hidden="true">✎</span>
                    Edit
                  </button>
                  <button
                    type="button"
                    className={DELETE_BTN}
                    onClick={() => setPendingDelete(e)}
                    disabled={busy}
                  >
                    <span aria-hidden="true">🗑</span>
                    Delete
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {activeTab === 'charts' && (
        <LiteCharts
          entries={monthEntries}
          allEntries={entries}
          categories={categories}
          payees={payees}
        />
      )}

      {activeTab === 'manage' && !readOnly && (
        <LiteManagePanel
          ownerId={ownerId}
          categories={categories}
          payees={payees}
          onChanged={refresh}
        />
      )}

      {/* Fixed add bar — write-only, so read-only viewers never see it. */}
      {!readOnly && (
        <nav
          aria-label="Add entry"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-600 bg-slate-950 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        >
          <div className="mx-auto flex max-w-xl gap-2">
            <button
              className="min-h-14 flex-1 rounded-xl border border-rose-500/30 bg-rose-500/10 text-lg font-bold text-rose-300"
              onClick={() => setModal({ editing: null, defaultKind: 'expense' })}
            >
              + Expense
            </button>
            <button
              className="min-h-14 flex-1 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-lg font-bold text-emerald-300"
              onClick={() => setModal({ editing: null, defaultKind: 'received' })}
            >
              + Received
            </button>
          </div>
        </nav>
      )}

      {modal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60"
          onClick={() => setModal(null)}
        >
          <div
            className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-2xl bg-slate-950 p-4"
            onClick={(ev) => ev.stopPropagation()}
          >
            <LiteEntryForm
              key={`${modal.editing?.id ?? 'new'}-${modal.defaultKind ?? 'default'}`}
              ownerId={ownerId}
              categories={categories}
              payees={payees}
              editing={modal.editing}
              defaultKind={modal.defaultKind}
              onSaved={() => {
                setModal(null);
                void refresh();
              }}
              onCancel={() => setModal(null)}
            />
          </div>
        </div>
      )}

      {pendingDelete && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60"
          onClick={() => setPendingDelete(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Delete this entry?"
            className="w-full max-w-xl rounded-t-2xl bg-slate-950 p-4"
            onClick={(ev) => ev.stopPropagation()}
          >
            <div className="text-xl font-bold text-slate-100">Delete this entry?</div>
            <div className="mt-1 text-base font-medium text-slate-400">
              {mapName(catName, pendingDelete.category_id) ??
                (pendingDelete.kind === 'expense' ? 'Expense' : 'Received')}
              {' · '}
              {fmtMinor(pendingDelete.amount_minor)}
              {' · '}
              {fmtDay(pendingDelete.entry_date)}
            </div>
            <div className="mt-4 flex gap-3">
              <button
                type="button"
                className={`${ACTION_BTN} flex-1 bg-slate-800 text-slate-100`}
                onClick={() => setPendingDelete(null)}
                disabled={busy}
              >
                No, keep it
              </button>
              <button
                type="button"
                className={`${DELETE_BTN} flex-1`}
                disabled={busy}
                onClick={() => {
                  const entry = pendingDelete;
                  setPendingDelete(null);
                  void removeEntry(entry);
                }}
              >
                Yes, delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default LiteDashboardLive;
