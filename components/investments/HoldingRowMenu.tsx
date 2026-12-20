'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { getSupabase } from '@/lib/supabase';
import type { InvestmentHoldingRow } from '@/lib/investments/types';

/** Width of the portal dropdown (px). Position is computed from the trigger's
 * getBoundingClientRect(); the menu flips upward near the viewport bottom. */
const MENU_WIDTH = 216;
const ITEM_H = 40;

const TRIGGER_CLS =
  'min-h-10 min-w-10 cursor-pointer rounded text-sm text-slate-400 transition-colors hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

const MENU_ITEM_CLS =
  'block w-full cursor-pointer rounded-lg px-3 py-2 text-left text-sm text-gray-200 transition-colors hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

const MODAL_CLS =
  'w-full max-w-md rounded-2xl border border-slate-700/80 bg-slate-900 p-4 shadow-2xl';

const FIELD_CLS =
  'min-h-10 w-full rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

const BTN_CLS =
  'min-h-10 cursor-pointer rounded-lg px-3 text-sm font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60';

function ownerLabel(owner: string): string {
  return owner === 'unknown' ? owner : owner.charAt(0).toUpperCase() + owner.slice(1);
}

/** Small header shared by the built-in modals: holding name + owner badge. */
function ModalHeading({ holding }: { holding: InvestmentHoldingRow }) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <span className="text-sm font-semibold text-gray-100">{holding.name}</span>
      <span className="rounded-full bg-slate-800/70 px-1.5 py-0.5 text-xs text-slate-400">
        {ownerLabel(holding.portfolio_owner)}
      </span>
    </div>
  );
}

/** Dark slate modal shell: backdrop click + Escape both close. */
function ModalShell({
  ariaLabel,
  onClose,
  children,
}: {
  ariaLabel: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-16"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={ariaLabel} className={MODAL_CLS}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Built-in note editor: textarea pre-filled with the stored note; Save
 * writes investment_holdings.notes by id, Clear Note nulls it. */
function NoteModal({
  holding,
  onClose,
  onMutated,
}: {
  holding: InvestmentHoldingRow;
  onClose: () => void;
  onMutated?: () => Promise<void> | void;
}) {
  const [value, setValue] = useState(holding.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (next: string | null) => {
    setBusy(true);
    setError(null);
    const { error } = await getSupabase()
      .from('investment_holdings')
      .update({ notes: next, updated_at: new Date().toISOString() })
      .eq('id', holding.id);
    setBusy(false);
    if (error) {
      setError(error.message);
      return;
    }
    await onMutated?.();
    onClose();
  };

  return (
    <ModalShell ariaLabel="Add or edit a note" onClose={() => { if (!busy) onClose(); }}>
      <ModalHeading holding={holding} />
      <label className="sr-only" htmlFor={`note-${holding.id}`}>Note</label>
      <textarea
        id={`note-${holding.id}`}
        rows={4}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Add a note about this holding…"
        className={FIELD_CLS}
      />
      {error ? <p className="mt-2 text-xs text-red-400">{error}</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => { void save(value.trim() || null); }}
          className={`${BTN_CLS} bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50`}
        >
          Save
        </button>
        <button
          type="button"
          disabled={busy || value === ''}
          onClick={() => { void save(null); }}
          className={`${BTN_CLS} border border-slate-700/80 text-gray-200 hover:bg-slate-800 disabled:opacity-50`}
        >
          Clear Note
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          className={`${BTN_CLS} ml-auto border border-slate-700/80 text-gray-300 hover:bg-slate-800 disabled:opacity-50`}
        >
          Cancel
        </button>
      </div>
    </ModalShell>
  );
}

/** OR-filter matching linked transactions within the SAME owner. VERIFIED:
 * investment_transactions has instrument_key + name but NO symbol column
 * (migration 20261220_investment_holdings.sql), so the match is
 * instrument_key OR name; symbol cannot be matched against it. */
function linkedTxnFilter(holding: InvestmentHoldingRow): string {
  return [`instrument_key.eq."${holding.instrument_key}"`, `name.eq."${holding.name}"`].join(',');
}

/** Built-in remove confirmation: counts matching transactions up front and
 * offers an UNCHECKED-by-default "Also delete N linked transactions" box.
 * Confirm deletes the holding row by id (and the linked rows only if checked). */
function RemoveModal({
  holding,
  onClose,
  onMutated,
}: {
  holding: InvestmentHoldingRow;
  onClose: () => void;
  onMutated?: () => Promise<void> | void;
}) {
  const [count, setCount] = useState<number | null>(null);
  const [alsoDelete, setAlsoDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void getSupabase()
      .from('investment_transactions')
      .select('id', { count: 'exact', head: true })
      .eq('portfolio_owner', holding.portfolio_owner)
      .or(linkedTxnFilter(holding))
      .then((res) => {
        if (alive) setCount(res.error ? null : (res.count ?? 0));
      });
    return () => {
      alive = false;
    };
  }, [holding]);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    const { error: holdErr } = await getSupabase()
      .from('investment_holdings')
      .delete()
      .eq('id', holding.id);
    if (holdErr) {
      setError(holdErr.message);
      setBusy(false);
      return;
    }
    if (alsoDelete && (count ?? 0) > 0) {
      const { error: txnErr } = await getSupabase()
        .from('investment_transactions')
        .delete()
        .eq('portfolio_owner', holding.portfolio_owner)
        .or(linkedTxnFilter(holding));
      if (txnErr) {
        setError(txnErr.message);
        setBusy(false);
        return;
      }
    }
    setBusy(false);
    await onMutated?.();
    onClose();
  };

  return (
    <ModalShell ariaLabel="Remove holding" onClose={() => { if (!busy) onClose(); }}>
      <ModalHeading holding={holding} />
      <p className="text-sm text-gray-300">Remove this holding from the database?</p>
      {count !== null ? (
        <label className="mt-3 flex min-h-10 items-center gap-2 text-sm text-gray-200">
          <input
            type="checkbox"
            checked={alsoDelete}
            onChange={(e) => setAlsoDelete(e.target.checked)}
            className="h-4 w-4 accent-blue-600"
          />
          Also delete {count} linked transaction{count === 1 ? '' : 's'}
        </label>
      ) : (
        <p className="mt-3 text-xs text-slate-400">Could not count linked transactions.</p>
      )}
      {error ? <p className="mt-2 text-xs text-red-400">{error}</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => { void confirm(); }}
          className={`${BTN_CLS} bg-red-600 text-white hover:bg-red-500 disabled:opacity-50`}
        >
          Remove
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          className={`${BTN_CLS} ml-auto border border-slate-700/80 text-gray-300 hover:bg-slate-800 disabled:opacity-50`}
        >
          Cancel
        </button>
      </div>
    </ModalShell>
  );
}

export interface HoldingRowMenuProps {
  holding: InvestmentHoldingRow;
  /** Open the transaction history for this holding (Part 2 wiring). Omitted
   * while unwired — the menu item is then hidden. */
  onViewTxns?: (holding: InvestmentHoldingRow) => void;
  /** Start adding a transaction for this holding (Part 3 wiring). Same rule. */
  onAddTxn?: (holding: InvestmentHoldingRow) => void;
  /** Refetch holdings (and transactions when rows were removed) after a note
   * edit or a removal. */
  onMutated?: () => Promise<void> | void;
}

/** Compact '⋮' trigger + portal dropdown for one holding row. Positioned
 * fixed from the trigger's rect, flips upward near the viewport bottom,
 * dismissed by an outside click or Escape. Items 1–2 render only when their
 * callbacks are wired; items 3–4 open the built-in note/remove modals. */
export default function HoldingRowMenu({ holding, onViewTxns, onAddTxn, onMutated }: HoldingRowMenuProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);

  const openMenu = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const items = 2 + (onViewTxns ? 1 : 0) + (onAddTxn ? 1 : 0);
    const estHeight = items * ITEM_H + 12;
    const flipUp = window.innerHeight - rect.bottom < estHeight + 12;
    setMenuPos({
      top: flipUp ? Math.max(8, rect.top - estHeight - 6) : rect.bottom + 6,
      left: Math.max(8, rect.right - MENU_WIDTH),
    });
  };

  useEffect(() => {
    if (menuPos === null) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      setMenuPos(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuPos(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuPos]);

  const item = (label: string, run: () => void, danger = false) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        setMenuPos(null);
        run();
      }}
      className={`${MENU_ITEM_CLS}${danger ? ' text-red-400 hover:text-red-300' : ''}`}
    >
      {label}
    </button>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Holding actions"
        aria-haspopup="menu"
        aria-expanded={menuPos !== null}
        onClick={() => (menuPos !== null ? setMenuPos(null) : openMenu())}
        className={TRIGGER_CLS}
      >
        <span aria-hidden="true">{'\u22EE'}</span>
      </button>
      {menuPos !== null
        ? createPortal(
            <div
              ref={menuRef}
              role="menu"
              aria-label="Holding actions"
              className="fixed z-50 rounded-xl border border-slate-700/80 bg-slate-900 p-1 shadow-2xl"
              style={{ top: menuPos.top, left: menuPos.left, width: MENU_WIDTH }}
            >
              {onViewTxns ? item('Edit/view transactions', () => onViewTxns(holding)) : null}
              {onAddTxn ? item('Add a transaction', () => onAddTxn(holding)) : null}
              {item('Add/edit a note', () => setNoteOpen(true))}
              {item('Remove', () => setRemoveOpen(true), true)}
            </div>,
            document.body,
          )
        : null}
      {noteOpen ? (
        <NoteModal holding={holding} onClose={() => setNoteOpen(false)} onMutated={onMutated} />
      ) : null}
      {removeOpen ? (
        <RemoveModal holding={holding} onClose={() => setRemoveOpen(false)} onMutated={onMutated} />
      ) : null}
    </>
  );
}
