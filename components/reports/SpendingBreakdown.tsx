'use client';

// Donut chart backup preserved in ./SpendingDonutBackup.tsx
import { useMemo, useState } from 'react';
import { Card, CardTitle } from '@/components/ui';
import { formatINR } from '@/lib/money';
import type { AnalyticsCategory, ReportsAnalytics } from '@/lib/types';

const COLORS = ['#3b82f6','#10b981','#8b5cf6','#f59e0b','#ef4444','#06b6d4','#f43f5e','#ec4899'];
const OTHER_COLOR = '#6b7280';
const TOP_N = 6;
// The real 'Uncategorised' category (id 13). reports_analytics also uses -1 as the
// NULL-leg sentinel, which can never be clicked (it has no FK match in the txn list).
export const UNCAT_CATEGORY_ID = 13;

/** Inspect-only focus for the right-hand "Matching transactions" list. Set by
 *  clicking a breakdown row; never touches the global filters, so no refetch. */
export interface ListFocus {
  type: 'category' | 'payee';
  /** Category id to match; `null` for the Uncategorised focus. */
  id: number | null;
  /** Row label shown in the focus bar ("Showing: …"). */
  label: string;
  /** Expense/income side the focused rows live on. */
  side: 'expense' | 'income';
}

type AmountMode = 'expense' | 'income';
type ViewMode = 'category' | 'payee';

/** One row/segment of the strip or bar list — shared shape for categories and payees. */
interface Row {
  key: string;
  name: string;
  amountMinor: number;
  /** Payees mode only: transaction count for the `N txns` pill. */
  txnCount: number | null;
  color: string;
  clickable: boolean;
  /** Categories mode only. */
  categoryId: number | null;
  /** Payees mode only. */
  payee: string | null;
}

export default function SpendingBreakdown({
  analytics, breakdown = null, filtered = false, categoryFilterIds, onCategoryClick,
  activePayee = null, listFocus = null, onToggleFocus, scopedTxnCount = null,
}: {
  analytics: ReportsAnalytics | null;
  /** Unfiltered-by-category copy (category rows) used while categories are
   *  selected, so the panel stays stable; Top payees always come from `analytics`. */
  breakdown?: ReportsAnalytics | null;
  filtered?: boolean;
  categoryFilterIds: number[];
  onCategoryClick: (id: number) => void;
  /** Current transactions search-filter text (marks the matching payee row active). */
  activePayee?: string | null;
  /** Inspect-only focus on the right-hand transaction list (row highlight). */
  listFocus?: ListFocus | null;
  /** Toggle the inspect focus (clicking the already-focused row clears it). */
  onToggleFocus: (f: ListFocus) => void;
  /** Scoped transaction count (SQL-filtered list length) for an exact
   *  `N txns` label in Payees mode; falls back to summed payee counts. */
  scopedTxnCount?: number | null;
}) {
  const [amountMode, setAmountMode] = useState<AmountMode>('expense');
  const [viewMode, setViewMode] = useState<ViewMode>('category');
  const [hover, setHover] = useState<number | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; i: number } | null>(null);
  // Expandable "Other (N)" row (Categories mode): shows the remaining items below it.
  const [otherExpanded, setOtherExpanded] = useState(false);
  const [hoverOther, setHoverOther] = useState<number | null>(null);

  // Drill-down: exactly one selected category forces Payees mode; leaving the
  // drill returns to Categories mode. Derive-during-render (same pattern as the
  // reports page seeding its default ranges) so no effect is needed.
  const drillKey = categoryFilterIds.length === 1 ? `cat-${categoryFilterIds[0]}` : 'all';
  const [prevDrillKey, setPrevDrillKey] = useState(drillKey);
  if (drillKey !== prevDrillKey) {
    setPrevDrillKey(drillKey);
    setViewMode(categoryFilterIds.length === 1 ? 'payee' : 'category');
    setOtherExpanded(false);
  }
  const activeCategoryId = categoryFilterIds.length === 1 ? categoryFilterIds[0] : null;

  // While a category filter is active, keep every category visible (from
  // `breakdown`) and highlight the selected ones instead of collapsing to a row.
  const source = categoryFilterIds.length > 0 && breakdown ? breakdown : analytics;

  // The RPC filters `having sum <> 0`; sort defensively amount-desc like by_category.
  const catsAll = useMemo<AnalyticsCategory[]>(() => {
    const rows = amountMode === 'expense'
      ? source?.expenses_by_category ?? []
      : source?.income_by_category ?? [];
    return [...rows].sort((a, b) => b.amount_minor - a.amount_minor);
  }, [source, amountMode]);

  // Categories-mode rows: top N + a non-clickable "Other" so shares stay readable.
  const catRows = useMemo<Row[]>(() => {
    const shown = catsAll.length <= TOP_N ? catsAll : catsAll.slice(0, TOP_N);
    const rows: Row[] = shown.map((c, i) => ({
      key: `${c.category_id}-${c.name}`, name: c.name, amountMinor: c.amount_minor,
      txnCount: null, color: COLORS[i % COLORS.length],
      clickable: c.category_id > 0, categoryId: c.category_id, payee: null,
    }));
    if (catsAll.length > TOP_N) {
      const rest = catsAll.slice(TOP_N);
      rows.push({
        key: 'other', name: `Other (${rest.length})`,
        amountMinor: rest.reduce((s, c) => s + c.amount_minor, 0),
        txnCount: null, color: OTHER_COLOR, clickable: false, categoryId: null, payee: null,
      });
    }
    return rows;
  }, [catsAll]);

  // Categories beyond TOP_N — rendered under the expandable "Other (N)" row when open.
  const otherRest = useMemo<Row[]>(() => (catsAll.length <= TOP_N ? []
    : catsAll.slice(TOP_N).map((c) => ({
        key: `${c.category_id}-${c.name}`, name: c.name, amountMinor: c.amount_minor,
        txnCount: null, color: OTHER_COLOR,
        clickable: c.category_id > 0, categoryId: c.category_id, payee: null,
      }))), [catsAll]);

  const total = amountMode === 'expense' ? source?.expense_minor ?? 0 : source?.income_minor ?? 0;

  // Payees always come from the (category-filtered) `analytics` call, so drilling
  // into one category scopes them automatically. An "Other" row keeps shares at 100%.
  const topPayees = useMemo(() => analytics?.top_payees ?? [], [analytics]);
  const payeeTotal = analytics?.expense_minor ?? 0;
  const payeeTxnCount = topPayees.reduce((s, p) => s + p.txn_count, 0);
  const payeeRows = useMemo<Row[]>(() => {
    const rows: Row[] = topPayees.map((p, i) => ({
      key: `payee-${p.payee}`, name: p.payee, amountMinor: p.amount_minor,
      txnCount: p.txn_count, color: COLORS[i % COLORS.length],
      clickable: true, categoryId: null, payee: p.payee,
    }));
    const other = payeeTotal - rows.reduce((s, r) => s + r.amountMinor, 0);
    if (other > 0) {
      rows.push({
        key: 'payee-other', name: 'Other', amountMinor: other,
        txnCount: null, color: OTHER_COLOR, clickable: false, categoryId: null, payee: null,
      });
    }
    return rows;
  }, [topPayees, payeeTotal]);
  const payeeHasOther = payeeRows.some(r => r.key === 'payee-other');

  // Payee breakdown only exists for expenses (reports_analytics aggregates expense postings).
  const payeeMode = viewMode === 'payee' && amountMode === 'expense';
  const rows = payeeMode ? payeeRows : catRows;
  const scopedTotal = payeeMode ? payeeTotal : total;

  const activeCategoryName = activeCategoryId !== null
    ? catsAll.find(c => c.category_id === activeCategoryId)?.name ?? 'Category'
    : null;

  const uncategorised = !payeeMode && amountMode === 'expense'
    ? catsAll.find(c => c.category_id === UNCAT_CATEGORY_ID && c.amount_minor > 0)
    : undefined;
  const suffix = filtered ? 'match these filters in this period.' : 'in this period.';

  const pct = (amount: number) => (scopedTotal ? (amount / scopedTotal) * 100 : 0);
  const pctText = (amount: number) => `${pct(amount).toFixed(1)}%`;
  // Payee shares stay relative to the filtered expense total (they come from `analytics`).
  const pctPayee = (amount: number) => (payeeTotal ? (amount / payeeTotal) * 100 : 0);

  // Single click = inspect the right-hand list only (no global filter mutation,
  // no Supabase refetch); re-clicking the focused row is a no-op clear handled
  // by the page's toggle.
  const onRowClick = (r: Row) => {
    if (r.categoryId !== null) {
      onToggleFocus({ type: 'category', id: r.categoryId, label: r.name, side: amountMode });
    } else if (r.payee !== null) {
      onToggleFocus({ type: 'payee', id: null, label: r.payee, side: 'expense' });
    }
  };

  /** True when this row is the current inspect focus (Uncategorised id-null
   *  focus never matches a row here — the amber banner highlights itself). */
  const isFocused = (r: Row) => listFocus != null && (
    listFocus.type === 'payee'
      ? r.payee !== null && r.payee.toLowerCase() === listFocus.label.toLowerCase()
      : r.categoryId !== null && r.categoryId === listFocus.id
  );
  const focusCls = 'border-blue-500/70 bg-blue-500/10 ring-1 ring-blue-500/70';

  const toggleCls = (active: boolean) =>
    `rounded-md px-2.5 py-1 text-xs font-semibold transition ${
      active ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'}`;

  const tipRow = tip && rows[tip.i] ? rows[tip.i] : null;

  return (
    <Card className="surface-panel">
      <CardTitle right={
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Breakdown view"
               className="flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-900 p-1">
            {(['category', 'payee'] as const).map(v => (
              <button key={v} type="button"
                      onClick={() => { setViewMode(v); setHover(null); setTip(null); setOtherExpanded(false); }}
                      aria-pressed={viewMode === v} className={toggleCls(viewMode === v)}>
                {v === 'category' ? 'Categories' : 'Payees'}
              </button>
            ))}
          </div>
          <div role="group" aria-label="Amount type"
               className="flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-900 p-1">
            {(['expense', 'income'] as const).map(m => (
              <button key={m} type="button"
                      onClick={() => { setAmountMode(m); setHover(null); setTip(null); setOtherExpanded(false); }}
                      aria-pressed={amountMode === m} className={toggleCls(amountMode === m)}>
                {m === 'expense' ? 'Expenses' : 'Income'}
              </button>
            ))}
          </div>
        </div>
      }>
        {activeCategoryId !== null ? (
          <span className="flex min-w-0 items-center gap-2">
            <button type="button" onClick={() => onCategoryClick(activeCategoryId)}
                    title="Clear the category filter and go back to all categories"
                    className="rounded-md border border-gray-700 px-2 py-1 text-xs font-semibold text-gray-300 transition hover:text-white">
              ← All categories
            </button>
            <span className="truncate text-sm font-semibold text-gray-100">{activeCategoryName}</span>
          </span>
        ) : 'Spending breakdown'}
      </CardTitle>

      {rows.length === 0 ? (
        <Empty text={
          payeeMode ? 'No payees match these filters.'
            : amountMode === 'expense' ? `No expenses ${suffix}`
              : `No income ${suffix}`} />
      ) : (
        <div className="flex flex-col gap-3">
          {/* Scoped total + item count. */}
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-xs text-slate-400">
              {amountMode === 'expense' ? 'Total expenses' : 'Total income'}
              {payeeMode
                ? (scopedTxnCount != null
                    ? ` · ${topPayees.length} ${topPayees.length === 1 ? 'top payee' : 'top payees'}${payeeHasOther ? ' + Other' : ''} · ${scopedTxnCount} ${scopedTxnCount === 1 ? 'txn' : 'txns'}`
                    : payeeHasOther
                      // With an Other remainder the summed counts under-count; don't claim a total.
                      ? ` · ${topPayees.length} ${topPayees.length === 1 ? 'top payee' : 'top payees'} + Other`
                      : ` · ${topPayees.length} payees · ${payeeTxnCount} ${payeeTxnCount === 1 ? 'txn' : 'txns'}`)
                : ` · ${catsAll.length} ${catsAll.length === 1 ? 'category' : 'categories'}`}
            </span>
            <span className="text-sm font-semibold tabular-nums text-white">{formatINR(scopedTotal)}</span>
          </div>

          {/* Segmented 100% strip: hover highlights the matching row (custom tooltip
              below); clicking a segment performs the same action as clicking its row. */}
          <div role="group" aria-label="Share strip"
               className="flex h-3 w-full gap-px overflow-hidden rounded-full bg-gray-700/60">
            {rows.map((r, i) => (
              <button key={r.key} type="button" disabled={!r.clickable}
                      onClick={() => onRowClick(r)}
                      onMouseEnter={(e) => { setHover(i); setTip({ x: e.clientX, y: e.clientY, i }); }}
                      onMouseMove={(e) => setTip({ x: e.clientX, y: e.clientY, i })}
                      onMouseLeave={() => { setHover(null); setTip(null); }}
                      aria-label={`${r.name} — ${formatINR(r.amountMinor)} (${pctText(r.amountMinor)})`}
                      className={`h-full ${r.amountMinor > 0 ? 'min-w-[4px]' : 'min-w-0'} ${r.clickable ? 'cursor-pointer' : 'cursor-default'} transition-opacity ${
                        hover === i ? 'opacity-100' : 'opacity-85'}`}
                      style={{ width: `${Math.min(100, Math.max(0, pct(r.amountMinor)))}%`, backgroundColor: r.color }} />
            ))}
          </div>

          {/* Clean hover tooltip: Name · ₹Amount · X%. */}
          {tip && tipRow && (
            <div className="pointer-events-none fixed z-50 rounded-md border border-slate-600 bg-gray-800 px-2 py-1 text-xs text-white shadow-lg"
                 style={{ left: tip.x, top: tip.y, transform: 'translate(-50%, calc(-100% - 10px))' }}>
              {tipRow.name} · {formatINR(tipRow.amountMinor)} · {pctText(tipRow.amountMinor)}
            </div>
          )}

          {/* Uncategorised amber callout — Categories view only. */}
          {uncategorised && (
            <button type="button"
                    onClick={() => onToggleFocus({ type: 'category', id: null, label: 'Uncategorised', side: 'expense' })}
                    aria-pressed={listFocus?.type === 'category' && listFocus.id === null}
                    title="Inspect these transactions in the list (does not change the global filters)"
                    className={`rounded border px-2.5 py-2 text-left text-xs transition ${
                      listFocus?.type === 'category' && listFocus.id === null
                        ? 'border-amber-500 bg-amber-950/60 ring-1 ring-amber-500/70'
                        : 'border-amber-700/50 bg-amber-950/40 hover:border-amber-500'}`}>
              <span className="font-semibold tabular-nums">{formatINR(uncategorised.amount_minor)}</span> is
              uncategorised — click to inspect just these in the list.
            </button>
          )}

          {/* Full-width ranked horizontal bars; click a row to filter / set search. */}
          <ul className="flex min-w-0 flex-col gap-1.5">
            {rows.map((r, i) => {
              const catActive = r.categoryId !== null && categoryFilterIds.includes(r.categoryId);
              const payeeActive = r.payee !== null && activePayee != null
                && activePayee.toLowerCase() === r.payee.toLowerCase();
              const dimmed = !payeeMode && categoryFilterIds.length > 0 && !catActive;
              const isOtherToggle = r.key === 'other';
              const focused = isFocused(r);
              const borderCls = focused ? focusCls
                : catActive || payeeActive
                  ? 'border-blue-500 bg-blue-950/30'
                  : hover === i ? 'border-slate-600 bg-gray-800'
                    : 'border-gray-800 bg-gray-900';
              return (
                <li key={r.key}>
                  <button type="button" disabled={!r.clickable && !isOtherToggle}
                          aria-expanded={isOtherToggle ? otherExpanded : undefined}
                          aria-pressed={r.clickable ? focused : undefined}
                          onClick={() => (isOtherToggle ? setOtherExpanded(v => !v) : onRowClick(r))}
                          onMouseEnter={() => setHover(i)}
                          onMouseLeave={() => setHover(null)}
                          title={isOtherToggle
                            ? (otherExpanded ? 'Hide the remaining categories' : 'Show the remaining categories')
                            : r.clickable
                              ? (focused ? 'Focused — click again to clear'
                                  : r.categoryId !== null
                                    ? 'Click to inspect this category in the transaction list'
                                    : 'Click to inspect this payee in the transaction list')
                              : undefined}
                          className={`w-full rounded border px-2.5 py-2 text-left text-xs transition ${borderCls} ${
                            r.clickable || isOtherToggle ? 'cursor-pointer hover:border-gray-600' : 'cursor-default'} ${
                            dimmed ? 'opacity-55 hover:opacity-100' : ''}`}>
                    <span className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: r.color }} />
                        {isOtherToggle && (
                          <span aria-hidden className="shrink-0 text-[10px] text-slate-500">
                            {otherExpanded ? '▾' : '▸'}
                          </span>
                        )}
                        <span className="truncate text-gray-200">{r.name}</span>
                        {r.txnCount !== null && (
                          <span className="shrink-0 rounded bg-gray-800 px-1.5 py-0.5 text-[11px] tabular-nums text-slate-400">
                            {r.txnCount} {r.txnCount === 1 ? 'txn' : 'txns'}
                          </span>
                        )}
                        {(catActive || payeeActive) && (
                          <span className="shrink-0 rounded bg-blue-600/30 px-1.5 py-0.5 text-[11px] font-semibold text-blue-300">
                            filtered
                          </span>
                        )}
                        {focused && (
                          <span className="shrink-0 rounded bg-blue-500/25 px-1.5 py-0.5 text-[11px] font-semibold text-blue-200">
                            showing
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-semibold tabular-nums text-white">
                          {formatINR(r.amountMinor)}
                        </span>
                        <span className="block text-[11px] tabular-nums text-slate-400">
                          {pctText(r.amountMinor)}
                        </span>
                      </span>
                    </span>
                    <span aria-hidden className="mt-1.5 block h-1.5 w-full overflow-hidden rounded bg-gray-800">
                      <span className={`block h-full rounded${r.amountMinor > 0 ? ' min-w-[4px]' : ''}`}
                            style={{ width: `${Math.min(100, pct(r.amountMinor))}%`, backgroundColor: r.color }} />
                    </span>
                  </button>
                  {isOtherToggle && otherExpanded && otherRest.length > 0 && (
                    <div className="mt-1.5 flex flex-col gap-1.5 border-l-2 border-slate-700/70 pl-3">
                      {otherRest.map((er, j) => {
                        const erActive = er.categoryId !== null && categoryFilterIds.includes(er.categoryId);
                        const erDimmed = categoryFilterIds.length > 0 && !erActive;
                        const erFocused = isFocused(er);
                        return (
                          <button key={er.key} type="button" disabled={!er.clickable}
                                  aria-pressed={er.clickable ? erFocused : undefined}
                                  onClick={() => onRowClick(er)}
                                  onMouseEnter={() => setHoverOther(j)}
                                  onMouseLeave={() => setHoverOther(null)}
                                  title={er.clickable
                                    ? (erFocused ? 'Focused — click again to clear' : 'Click to inspect this category in the transaction list')
                                    : undefined}
                                  className={`w-full rounded border px-2.5 py-2 text-left text-xs transition ${
                                    erFocused ? focusCls
                                      : erActive ? 'border-blue-500 bg-blue-950/30'
                                        : hoverOther === j ? 'border-slate-600 bg-gray-800'
                                          : 'border-gray-800 bg-gray-900'} ${
                                    er.clickable ? 'cursor-pointer hover:border-gray-600' : 'cursor-default'} ${
                                    erDimmed ? 'opacity-55 hover:opacity-100' : ''}`}>
                            <span className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-2">
                                <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full"
                                      style={{ backgroundColor: OTHER_COLOR }} />
                                <span className="truncate text-gray-200">{er.name}</span>
                                {erActive && (
                                  <span className="shrink-0 rounded bg-blue-600/30 px-1.5 py-0.5 text-[11px] font-semibold text-blue-300">
                                    filtered
                                  </span>
                                )}
                                {erFocused && (
                                  <span className="shrink-0 rounded bg-blue-500/25 px-1.5 py-0.5 text-[11px] font-semibold text-blue-200">
                                    showing
                                  </span>
                                )}
                              </span>
                              <span className="shrink-0 text-right">
                                <span className="block font-semibold tabular-nums text-white">
                                  {formatINR(er.amountMinor)}
                                </span>
                                <span className="block text-[11px] tabular-nums text-slate-400">
                                  {pctText(er.amountMinor)}
                                </span>
                              </span>
                            </span>
                            <span aria-hidden className="mt-1.5 block h-1.5 w-full overflow-hidden rounded bg-gray-800">
                              <span className={`block h-full rounded${er.amountMinor > 0 ? ' min-w-[4px]' : ''}`}
                                    style={{ width: `${Math.min(100, pct(er.amountMinor))}%`, backgroundColor: OTHER_COLOR }} />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Top payees card strip — hidden while in Payees mode (redundant there). */}
      {!payeeMode && topPayees.length > 0 && (
        <div className="mt-4 border-t border-gray-800 pt-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-400">
            Top payees
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {topPayees.map(p => (
              <div key={p.payee}
                   className="rounded border border-gray-800 bg-gray-900 px-2.5 py-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-gray-200" title={p.payee}>{p.payee}</span>
                  <span className="shrink-0 font-semibold tabular-nums text-white">
                    {formatINR(p.amount_minor)}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] tabular-nums text-slate-400">
                  <span>{p.txn_count} {p.txn_count === 1 ? 'txn' : 'txns'}</span>
                  <span>{pctPayee(p.amount_minor).toFixed(1)}%</span>
                </div>
                <span aria-hidden className="mt-1.5 block h-1.5 w-full overflow-hidden rounded bg-gray-800">
                  <span className={`block h-full rounded bg-blue-500${p.amount_minor > 0 ? ' min-w-[4px]' : ''}`}
                        style={{ width: `${Math.min(100, pctPayee(p.amount_minor))}%` }} />
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="flex h-40 items-center justify-center px-2 text-center text-sm text-slate-400">{text}</div>;
}