'use client';

import { useEffect, useState } from 'react';
import { formatINR } from '@/lib/money';

/**
 * Transaction Summary + Exact Snapshot Undo toast for the per-row add / edit /
 * delete flows on /investments/holdings.
 *
 * The payload carries the exact pre-write snapshot (closing over it), so Undo
 * restores the affected `investment_transactions` row AND the clicked
 * `investment_holdings` row byte-for-byte, then refetches through the caller's
 * `onMutated`. Zero SQL changes, no new packages: this component only renders.
 */

export interface TxnUndoPayload {
  /** What the owner just did; drives the badge label and badge colour. */
  action: 'add' | 'edit' | 'delete';
  holdingName: string;
  /** Raw portfolio_owner slug; shown as a muted pill. */
  owner: string;
  txnSummary: {
    /** YYYY-MM-DD of the written transaction. */
    date: string;
    /** Human label of the transaction type ('Buy', 'SIP instalment', …). */
    type: string;
    /** Units written (0 when the kind carries none). */
    units: number;
    /** Price / NAV in paise (0 when none was recorded). */
    priceMinor: number;
    /** Signed paise actually written. */
    amountMinor: number;
    /** Signed paise BEFORE an edit; present only when the amount changed. */
    prevAmountMinor?: number;
  };
  /** Restores the exact snapshot and calls the caller's refresh hook. */
  undo: () => Promise<void>;
}

const AUTO_DISMISS_MS = 10000;

const ACTION_LABEL: Record<TxnUndoPayload['action'], string> = {
  add: 'Added',
  edit: 'Updated',
  delete: 'Deleted',
};

const ACTION_BADGE: Record<TxnUndoPayload['action'], string> = {
  add: 'bg-emerald-500/10 text-emerald-400',
  edit: 'bg-amber-500/10 text-amber-400',
  delete: 'bg-red-500/10 text-red-400',
};

const TOAST_CLS =
  'fixed bottom-4 right-4 z-50 w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700/80 bg-gray-900 p-3 shadow-2xl';

const BADGE_CLS =
  'rounded-full px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide';
const OWNER_CLS =
  'rounded-full bg-slate-800/70 px-1.5 py-0.5 text-xs text-slate-400';
const UNDO_CLS =
  'min-h-10 cursor-pointer rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white transition-colors hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50';
const CLOSE_CLS =
  'min-h-10 min-w-10 cursor-pointer rounded-lg border border-slate-700/80 text-slate-300 transition-colors hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60';

export interface TxnUndoToastProps {
  payload: TxnUndoPayload;
  /** Dismiss the toast. Undoing also dismisses once the restore succeeds. */
  onDismiss: () => void;
}

export default function TxnUndoToast({ payload, onDismiss }: TxnUndoToastProps) {
  const { action, holdingName, owner, txnSummary } = payload;
  const [hovering, setHovering] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Auto-dismiss after 10s, paused while the pointer is over the card or while
  // an undo is running. Re-armed whenever the payload changes.
  useEffect(() => {
    if (hovering || undoing) return;
    const timer = window.setTimeout(onDismiss, AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [hovering, undoing, onDismiss]);

  const runUndo = async () => {
    setUndoing(true);
    setError(null);
    try {
      await payload.undo();
      onDismiss();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not undo this change.');
      setUndoing(false);
    }
  };

  const unitsShown = Number.isFinite(txnSummary.units) && txnSummary.units !== 0;
  const priceChanged =
    action === 'edit' &&
    txnSummary.prevAmountMinor !== undefined &&
    txnSummary.prevAmountMinor !== txnSummary.amountMinor;

  const detail = [
    txnSummary.date,
    txnSummary.type,
    unitsShown
      ? `${txnSummary.units} @ ${formatINR(txnSummary.priceMinor)}`
      : null,
  ]
    .filter((v): v is string => v !== null)
    .join(' · ');

  return (
    <div
      role="status"
      aria-live="polite"
      className={TOAST_CLS}
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
    >
      <div className="flex items-center gap-2">
        <span className={`${BADGE_CLS} ${ACTION_BADGE[action]}`}>{ACTION_LABEL[action]}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-gray-100" title={holdingName}>
          {holdingName}
        </span>
        <span className={OWNER_CLS}>{owner}</span>
      </div>

      <div className="mt-1.5 text-xs text-slate-400">
        <span className="tabular">{detail}</span>
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-slate-400">Total</span>
        {priceChanged ? (
          <span className="tabular text-gray-100">
            <span className="text-slate-400 line-through">
              {formatINR(txnSummary.prevAmountMinor as number)}
            </span>
            {' → '}
            <span className="font-bold">{formatINR(txnSummary.amountMinor)}</span>
          </span>
        ) : (
          <span className="tabular font-bold text-gray-100">{formatINR(txnSummary.amountMinor)}</span>
        )}
      </div>

      {error !== null ? (
        <p className="mt-1.5 text-[11px] text-red-400">{error}</p>
      ) : null}

      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          disabled={undoing}
          onClick={() => { void runUndo(); }}
          className={UNDO_CLS}
        >
          {undoing ? 'Undoing…' : 'Undo'}
        </button>
        <button
          type="button"
          aria-label="Dismiss"
          disabled={undoing}
          onClick={onDismiss}
          className={CLOSE_CLS}
        >
          {'✕'}
        </button>
      </div>
    </div>
  );
}