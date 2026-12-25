// components/CategoryCombobox.tsx
// Reusable searchable category picker (combobox). Pure React + Tailwind +
// createPortal — no new dependencies. Frontend-only: callers keep owning the
// value (number | null) and the onChange contract.
//
// Behavior contract:
// - Trigger button shows the selected category name, or a muted placeholder
//   ("Select category…") when value is null. Opens on click / Enter / Space /
//   ArrowDown.
// - Popover is portal-mounted to document.body (escapes overflow containers),
//   positioned from getBoundingClientRect(), auto-flips upward near the
//   viewport bottom, width = max(trigger width, 220px), z-[70].
// - Auto-focused search input filters case-insensitively; prefix matches rank
//   first, then substring matches. highlightedIndex resets to 0 on every query
//   change so typing + Enter selects the top match immediately.
// - ArrowDown/ArrowUp move the highlight (scroll-into-view); Enter selects the
//   highlighted item; Esc/Tab close and restore focus to the trigger.
// - Hard-closes on window/table-container scroll (scrolling inside the
//   popover's own option list does NOT close it) and on outside click.
// - "No matching category" one-line text-slate-400 empty state.

'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CategoryRow } from '@/lib/types';

export interface CategoryComboboxProps {
  /** All categories (already active-filtered by the caller in most cases). */
  categories: CategoryRow[];
  /** Kind filter — only categories of this kind are offered. */
  kind: 'expense' | 'income' | 'transfer';
  /** Current selection; null renders the muted placeholder. */
  value: number | null;
  onChange: (categoryId: number | null) => void;
  /** Prepend a synthetic "Uncategorised — none" (null) option. Default false. */
  allowClear?: boolean;
  disabled?: boolean;
  /** Extra Tailwind classes for the trigger button (callers style it). */
  triggerClassName?: string;
  /** Placeholder shown when value is null. Default "Select category…". */
  placeholder?: string;
  id?: string;
}

/** A row rendered inside the option list (null id = the clear option). */
interface OptionItem {
  id: number | null;
  name: string;
}

const OPTION_H = 40; // min-h-10 — matches the rendered option height
const SEARCH_H = 40;
const LIST_MAX_H = 280;
const CLEAR_LABEL = 'Uncategorised — none';

/** Case-insensitive ranking: prefix matches first, then substring matches. */
function rankMatches(pool: CategoryRow[], query: string): CategoryRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return pool;
  const prefix: CategoryRow[] = [];
  const substr: CategoryRow[] = [];
  for (const c of pool) {
    const n = c.name.toLowerCase();
    if (n.startsWith(q)) prefix.push(c);
    else if (n.includes(q)) substr.push(c);
  }
  return [...prefix, ...substr];
}

export function CategoryCombobox({
  categories,
  kind,
  value,
  onChange,
  allowClear = false,
  disabled = false,
  triggerClassName = '',
  placeholder = 'Select category…',
  id,
}: CategoryComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlighted, setHighlighted] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLLIElement | null)[]>([]);
  // Stable per-instance listbox id for option ids + aria-activedescendant.
  const listId = useId();

  // Only categories of this kind; callers usually pass an already-active list,
  // but filtering again is harmless and keeps the contract self-contained.
  const pool = useMemo(
    () => categories.filter(c => c.kind === kind && c.is_active),
    [categories, kind],
  );

  const filtered = useMemo(() => rankMatches(pool, query), [pool, query]);

  const items = useMemo<OptionItem[]>(() => {
    if (allowClear) {
      const q = query.trim().toLowerCase();
      const showClear = q === '' || CLEAR_LABEL.toLowerCase().includes(q);
      const clear: OptionItem[] = showClear
        ? [{ id: null, name: CLEAR_LABEL }]
        : [];
      return [...clear, ...filtered.map(c => ({ id: c.id, name: c.name }))];
    }
    return filtered.map(c => ({ id: c.id, name: c.name }));
  }, [allowClear, filtered, query]);

  const selected = useMemo(
    () => (value == null ? null : categories.find(c => c.id === value) ?? null),
    [categories, value],
  );

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setQuery('');
    setHighlighted(0);
    setPos(null);
    if (refocus) triggerRef.current?.focus();
  }, []);

  const openMenu = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect || typeof window === 'undefined') return;
    // Estimated popover height for the flip decision (query is empty on open).
    const estH =
      SEARCH_H + Math.min(pool.length, Math.floor(LIST_MAX_H / OPTION_H)) * OPTION_H + 8;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estH + 8 && rect.top > spaceBelow;
    const width = Math.max(rect.width, 220);
    const left = Math.min(
      Math.max(4, rect.left),
      Math.max(4, window.innerWidth - width - 4),
    );
    const top = openUp
      ? Math.max(4, rect.top - estH - 4)
      : rect.bottom + 4;
    setQuery('');
    setHighlighted(0);
    setPos({ left, top, width });
    setOpen(true);
  }, [pool.length]);

  const select = useCallback(
    (categoryId: number | null) => {
      onChange(categoryId);
      close(true);
    },
    [onChange, close],
  );

  // Auto-focus the search input when the popover opens.
  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  // Keep the highlighted option visible while arrow-navigating.
  useEffect(() => {
    if (open) itemRefs.current[highlighted]?.scrollIntoView({ block: 'nearest' });
  }, [open, highlighted]);

  // Hard-close on any scroll (window or table container) — capture:true also
  // catches scrollable descendants. Scrolls inside the popover are ignored so
  // scrolling the option list itself does NOT close it.
  useEffect(() => {
    if (!open) return;
    const onScroll = (e: Event) => {
      const t = e.target as Node | null;
      if (t && popRef.current?.contains(t)) return;
      close(false);
    };
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [open, close]);

  // Close on outside click (mousedown so it fires before any blur games).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (t && (popRef.current?.contains(t) || triggerRef.current?.contains(t))) return;
      close(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, close]);

  const onTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open) openMenu();
    }
  };

  const onQueryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value);
    setHighlighted(0); // typing + Enter selects the top match immediately
  };

  // Keyboard nav lives on the popover wrapper (search input holds focus;
  // events bubble up). Enter selects the highlighted item even with 1 match.
  const onPopKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlighted(h => Math.min(h + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlighted(h => Math.max(h - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = items[highlighted];
      if (item) select(item.id);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      // Stop native propagation too so a parent dialog's window-level
      // Escape listener doesn't close the modal at the same time.
      e.stopPropagation();
      close(true);
    }
  };

  return (
    <>
      <button
        type="button"
        id={id}
        ref={triggerRef}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={selected ? `Category: ${selected.name}` : `Category: ${placeholder}`}
        onClick={() => (open ? close(true) : openMenu())}
        onKeyDown={onTriggerKeyDown}
        className={`flex min-h-10 w-full items-center justify-between gap-1.5 text-left focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-60 ${triggerClassName}`}
      >
        <span className={`min-w-0 flex-1 truncate ${selected ? '' : 'text-slate-400'}`}>
          {selected ? selected.name : placeholder}
        </span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          aria-hidden="true"
          className={`shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
        >
          <path d="M2 3.5L5 6.5L8 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>

      {open &&
        pos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popRef}
            style={{
              position: 'fixed',
              left: pos.left,
              top: pos.top,
              width: pos.width,
              zIndex: 70,
            }}
            className="rounded-lg border border-slate-600 bg-slate-800 shadow-2xl"
            onKeyDown={onPopKeyDown}
          >
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={onQueryChange}
              placeholder="Search category…"
              aria-label="Search category"
              aria-activedescendant={items[highlighted] ? `${listId}-opt-${highlighted}` : undefined}
              className="w-full rounded-t-lg border-b border-slate-600 bg-slate-950/75 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
            />
            {items.length === 0 ? (
              <p className="px-3 py-2.5 text-xs text-slate-400">No matching category</p>
            ) : (
              <ul id={listId} role="listbox" aria-label="Categories" className="max-h-[280px] overflow-y-auto p-1">
                {items.map((item, i) => {
                  const isCurrent = item.id !== null && item.id === value;
                  const isHighlight = i === highlighted;
                  return (
                    <li
                      key={item.id === null ? '__clear' : item.id}
                      id={`${listId}-opt-${i}`}
                      role="option"
                      aria-selected={isCurrent}
                      ref={el => {
                        itemRefs.current[i] = el;
                      }}
                      onMouseEnter={() => setHighlighted(i)}
                      onClick={() => select(item.id)}
                      className={`flex min-h-10 cursor-pointer select-none items-center justify-between gap-2 rounded px-2.5 text-sm ${
                        isHighlight
                          ? 'bg-slate-700 text-slate-100'
                          : 'text-slate-100 hover:bg-slate-700/60'
                      }`}
                    >
                      <span className={`min-w-0 flex-1 truncate ${item.id === null ? 'text-slate-400' : ''}`}>
                        {item.name}
                      </span>
                      {isCurrent ? <span aria-hidden="true">✓</span> : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}