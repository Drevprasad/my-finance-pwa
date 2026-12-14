'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Card, CardTitle, btn } from '@/components/ui';
import { activeFilterCount, toggleId, type ReportFilterState } from '@/lib/reportFilters';
import type { AccountRow, CategoryRow } from '@/lib/types';

type Panel = 'accounts' | 'categories' | null;
const KIND_ORDER: CategoryRow['kind'][] = ['expense', 'income', 'transfer'];

/** Accounts are grouped by subtype, in this order; anything else lands in "Other". */
const SUBTYPE_ORDER: AccountRow['subtype'][] = [
  'bank', 'cash', 'wallet', 'credit_card', 'investment', 'fd', 'loan', 'other', 'system',
];
const SUBTYPE_LABEL: Record<AccountRow['subtype'], string> = {
  bank: 'Bank', cash: 'Cash', wallet: 'Wallet', credit_card: 'Cards',
  investment: 'Investments', fd: 'FD / RD', loan: 'Loans', other: 'Other', system: 'System',
};

type Item = { id: number; name: string; hint?: string };
type Group = { heading: string; items: Item[] };

/** Order-stable union with no duplicates (existing ticks keep their position). */
function mergeIds(cur: number[], ids: number[]): number[] {
  return Array.from(new Set([...cur, ...ids]));
}

export default function ReportFilters({
  accounts, categories, value, onChange,
}: {
  accounts: AccountRow[];
  categories: CategoryRow[];
  value: ReportFilterState;
  onChange: (next: ReportFilterState) => void;
}) {
  const [open, setOpen] = useState<Panel>(null);
  const active = activeFilterCount(value);

  const toggle = useCallback(
    (p: Exclude<Panel, null>) => setOpen(prev => (prev === p ? null : p)),
    [],
  );

  const accGroups: Group[] = [
    ...SUBTYPE_ORDER.map(st => ({
      heading: SUBTYPE_LABEL[st],
      items: accounts.filter(a => a.subtype === st).map(a => ({ id: a.id, name: a.name })),
    })),
    {
      heading: SUBTYPE_LABEL.other,
      items: accounts
        .filter(a => !SUBTYPE_ORDER.includes(a.subtype))
        .map(a => ({ id: a.id, name: a.name })),
    },
  ].filter(g => g.items.length > 0);

  const catGroups: Group[] = KIND_ORDER.map(kind => ({
    heading: kind,
    items: categories.filter(c => c.kind === kind).map(c => ({ id: c.id, name: c.name })),
  })).filter(g => g.items.length > 0);

  return (
    <Card>
      <CardTitle
        right={active ? (
          <span className="rounded-full bg-blue-900/60 px-2 py-0.5 text-[11px] font-semibold text-blue-200">
            {active} active
          </span>
        ) : undefined}
      >
        Filters
      </CardTitle>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <MultiSelect
          id="flt-acc" label="Accounts" allText="All accounts" unit="accounts"
          count={value.accountIds.length} selected={value.accountIds}
          groups={accGroups} open={open === 'accounts'} emptyText="No accounts yet."
          onToggle={() => toggle('accounts')}
          onClear={() => onChange({ ...value, accountIds: [] })}
          onSelectIds={ids => onChange({ ...value, accountIds: mergeIds(value.accountIds, ids) })}
          onUnselectIds={ids => onChange({ ...value, accountIds: value.accountIds.filter(x => !ids.includes(x)) })}
          onToggleId={id => onChange({ ...value, accountIds: toggleId(value.accountIds, id) })}
        />

        <MultiSelect
          id="flt-cat" label="Categories" allText="All categories" unit="categories"
          count={value.categoryIds.length} selected={value.categoryIds}
          groups={catGroups} open={open === 'categories'} emptyText="No categories yet."
          onToggle={() => toggle('categories')}
          onClear={() => onChange({ ...value, categoryIds: [] })}
          onSelectIds={ids => onChange({ ...value, categoryIds: mergeIds(value.categoryIds, ids) })}
          onUnselectIds={ids => onChange({ ...value, categoryIds: value.categoryIds.filter(x => !ids.includes(x)) })}
          onToggleId={id => onChange({ ...value, categoryIds: toggleId(value.categoryIds, id) })}
        />
      </div>

      {active > 0 ? (
        <div className="mt-4">
          <FilterChips accounts={accounts} categories={categories} value={value} onChange={onChange} />
        </div>
      ) : null}

      <p className="mt-3 text-[11px] leading-relaxed text-gray-500">
        Nothing ticked = no filter. Account: a transaction shows if any of its legs touches a selected account
        (a transfer shows once). Category: transfers have no category, so they are hidden.
      </p>
    </Card>
  );
}

function MultiSelect({
  id, label, allText, unit, count, selected, groups, open, emptyText,
  onToggle, onClear, onSelectIds, onUnselectIds, onToggleId,
}: {
  id: string; label: string; allText: string; unit: string; count: number;
  selected: number[]; groups: Group[]; open: boolean; emptyText: string;
  onToggle: () => void; onClear: () => void; onSelectIds: (ids: number[]) => void;
  onUnselectIds: (ids: number[]) => void; onToggleId: (id: number) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const lowerLabel = label.toLowerCase();

  // `onToggle` is stable (useCallback in the parent), so these listeners bind once per open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      onToggle();
      triggerRef.current?.focus();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) onToggle();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, onToggle]);
  return (
    <div ref={wrapRef} className="min-w-0">
      <div className="mb-1 text-xs font-medium text-gray-400">{label}</div>
      <button
        ref={triggerRef}
        type="button" onClick={onToggle}
        aria-expanded={open} aria-controls={`${id}-panel`}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-gray-700 bg-gray-900 px-3 text-sm text-white hover:border-gray-500"
      >
        <span className="min-w-0 truncate">
          {count === 0 ? allText : `${count} ${count === 1 ? unit.replace(/s$/, '') : unit}`}
        </span>
        <span aria-hidden className="shrink-0 text-gray-400">{open ? '▴' : '▾'}</span>
      </button>

      {open ? (
        <div id={`${id}-panel`} className="mt-2 rounded-lg border border-gray-700 bg-gray-900">
          {/* Mounted only while open, so the search text resets on close. */}
          <PanelBody
            lowerLabel={lowerLabel} groups={groups} selected={selected}
            emptyText={emptyText} onClear={onClear}
            onSelectIds={onSelectIds} onUnselectIds={onUnselectIds} onToggleId={onToggleId}
          />
        </div>
      ) : null}
    </div>
  );
}

function PanelBody({
  lowerLabel, groups, selected, emptyText, onClear, onSelectIds, onUnselectIds, onToggleId,
}: {
  lowerLabel: string; groups: Group[]; selected: number[];
  emptyText: string; onClear: () => void; onSelectIds: (ids: number[]) => void;
  onUnselectIds: (ids: number[]) => void; onToggleId: (id: number) => void;
}) {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();

  // Search matches the item name or its group heading; ticks always live in `selected`.
  const shown = groups
    .map(g => ({
      heading: g.heading,
      items: g.items.filter(
        it => it.name.toLowerCase().includes(needle) || g.heading.toLowerCase().includes(needle),
      ),
    }))
    .filter(g => g.items.length > 0);
  const flat = shown.flatMap(g => g.items);
  const allShownTicked = flat.length > 0 && flat.every(it => selected.includes(it.id));

  return (
    <>
      <div className="space-y-1 border-b border-gray-800 p-2">
        <input
          type="search" value={q} onChange={e => setQ(e.target.value)}
          placeholder={`Search ${lowerLabel}`} aria-label={`Search ${lowerLabel}`}
          className="min-h-10 w-full rounded-md border border-gray-700 bg-gray-800 px-2 text-sm text-white placeholder:text-gray-500"
        />
        <div className="flex items-center justify-between gap-2">
          <div className="flex gap-1">
            {flat.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  const shownIds = flat.map(it => it.id);
                  if (allShownTicked) onUnselectIds(shownIds);
                  else onSelectIds(shownIds);
                }}
                className="min-h-9 rounded-md px-2 text-xs font-semibold text-gray-300 hover:bg-gray-800 hover:text-white"
              >
                {allShownTicked ? 'Unselect shown' : 'Select all shown'}
              </button>
            ) : null}
            {selected.length > 0 ? (
              <button type="button" onClick={onClear}
                      className="min-h-9 rounded-md px-2 text-xs text-gray-300 underline hover:text-white">
                Clear
              </button>
            ) : null}
          </div>
          <span className="shrink-0 text-[11px] text-gray-500">Tick to include</span>
        </div>
      </div>
      <div className="max-h-60 overflow-y-auto p-1">
        {flat.length === 0 ? (
          <p className="p-3 text-xs text-gray-500">{needle ? 'No matches' : emptyText}</p>
        ) : (
          shown.map(g => (
            <div key={g.heading}>
              <div className="px-2 pt-2 text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                {g.heading}
              </div>
              {g.items.map(it => (
                <Option key={it.id} label={it.name} title={it.name}
                        checked={selected.includes(it.id)}
                        onChange={() => onToggleId(it.id)} />
              ))}
            </div>
          ))
        )}
      </div>
    </>
  );
}

function Option({
  checked, onChange, label, hint, title,
}: { checked: boolean; onChange: () => void; label: string; hint?: string; title?: string }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-gray-800">
      <input type="checkbox" checked={checked} onChange={onChange}
             className="h-5 w-5 shrink-0 accent-blue-500" />
      <span className="min-w-0 flex-1 truncate text-sm text-gray-200" title={title}>{label}</span>
      {hint ? <span className="shrink-0 text-[11px] capitalize text-gray-500">{hint}</span> : null}
    </label>
  );
}

/**
 * Removable account/category chips + "Clear filters".
 * Rendered inside the filters panel and also in the reports summary bar, so it is shared.
 */
export function FilterChips({
  accounts, categories, value, onChange, showClear = true,
}: {
  accounts: AccountRow[];
  categories: CategoryRow[];
  value: ReportFilterState;
  onChange: (next: ReportFilterState) => void;
  showClear?: boolean;
}) {
  const name = (list: { id: number; name: string }[], id: number) =>
    list.find(x => x.id === id)?.name ?? `#${id}`;
  if (!activeFilterCount(value)) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {value.accountIds.map(id => (
        <Chip key={`a${id}`} text={name(accounts, id)}
              onRemove={() => onChange({ ...value, accountIds: value.accountIds.filter(x => x !== id) })} />
      ))}
      {value.categoryIds.map(id => (
        <Chip key={`c${id}`} text={name(categories, id)}
              onRemove={() => onChange({ ...value, categoryIds: value.categoryIds.filter(x => x !== id) })} />
      ))}
      {showClear ? (
        <button type="button" className={btn('neutral', 'text-xs')}
                onClick={() => onChange({ accountIds: [], categoryIds: [] })}>
          Clear filters
        </button>
      ) : null}
    </div>
  );
}

export function Chip({ text, onRemove }: { text: string; onRemove: () => void }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-blue-700 bg-blue-900/50 py-0.5 pl-2.5 pr-1 text-xs text-blue-200">
      <span className="truncate">{text}</span>
      <button type="button" onClick={onRemove} aria-label={`Remove ${text}`}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-bold hover:text-red-400">
        ×
      </button>
    </span>
  );
}