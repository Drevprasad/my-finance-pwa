'use client';

import { useEffect, useRef, useState } from 'react';
import { formatINRSigned } from '@/lib/money';
import type { TxnRow } from '@/lib/types';

/** What the user asked to void: one ledger row, or a bulk selection. */
export type VoidTarget =
  | { kind: 'single'; txn: TxnRow }
  | { kind: 'bulk'; count: number };

type Props = {
  /** null = dialog closed. */
  target: VoidTarget | null;
  onClose: () => void;
  /**
   * Runs the void RPC. Resolve `null` on success (the parent then closes the
   * dialog); resolve an error message to keep the dialog open and show it.
   */
  onConfirm: () => Promise<string | null>;
};

/**
 * Confirmation gate in front of the void_transactions RPC (Dashboard ledger).
 * Matches the DeleteAccountDialog dark-modal pattern: Escape closes, Cancel
 * takes the safe default focus, and the destructive button shows a loading /
 * disabled state while the RPC runs. Never uses window.confirm().
 */
export default function VoidConfirmDialog({ target, onClose, onConfirm }: Props) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // Focus Cancel on open (never auto-focus the destructive button); Escape
  // closes, matching EditTxnModal / DeleteAccountDialog. Transient state is
  // reset by the parent remounting this dialog via `key` on open/close, so no
  // setState runs inside the effect.
  useEffect(() => {
    if (!target) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  if (!target) return null;

  const single = target.kind === 'single' ? target.txn : null;
  const bulkCount = target.kind === 'bulk' ? target.count : 0;
  // The leg the user recognises: first non-system account leg, else the first posting.
  const primaryLeg = single
    ? single.postings.find(
        p => p.accounts && p.accounts.type !== 'expense' && p.accounts.type !== 'income',
      ) ?? single.postings[0]
    : null;
  const title = single ? single.payee || single.narration || single.notes || '—' : '';
  const subLine = single && single.payee ? single.narration || single.notes || null : null;

  const handleConfirm = async () => {
    setSubmitting(true);
    setError(null);
    const err = await onConfirm();
    setSubmitting(false);
    if (err) setError(err);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="void-confirm-title"
    >
      <div className="w-full max-w-md rounded-xl border border-gray-800 bg-gray-900 p-5 text-gray-100 shadow-2xl">
        <h2 id="void-confirm-title" className="text-base font-semibold text-white">
          {single
            ? 'Void this transaction?'
            : `Void ${bulkCount} transaction${bulkCount === 1 ? '' : 's'}?`}
        </h2>

        {single ? (
          <div className="mt-3 rounded-lg border border-gray-800 bg-gray-800/60 p-3 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate font-medium text-gray-100">{title}</span>
              <span className="tabular shrink-0 text-xs text-gray-400">{single.txn_date}</span>
            </div>
            {subLine ? (
              <div className="mt-0.5 truncate font-mono text-[11px] text-gray-400">{subLine}</div>
            ) : null}
            {primaryLeg ? (
              <div className="mt-1.5 flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-xs text-gray-400">
                  {primaryLeg.accounts?.name ?? '—'}
                </span>
                <span
                  className={`tabular shrink-0 text-sm font-semibold ${
                    primaryLeg.amount_minor < 0 ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {formatINRSigned(primaryLeg.amount_minor)}
                </span>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="mt-3 text-sm text-gray-300">
            You are about to void <strong className="text-white">{bulkCount}</strong> selected
            transaction{bulkCount === 1 ? '' : 's'}.
          </p>
        )}

        <p className="mt-3 text-xs leading-relaxed text-gray-400">
          Voided rows stay in the database but are hidden from balances and reports — nothing is
          deleted.
        </p>

        {error ? (
          <div className="mt-3 rounded-lg border border-red-900/70 bg-red-950/50 p-3 text-xs text-red-300">
            {error}
          </div>
        ) : null}

        <div className="mt-4 flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="cursor-pointer rounded-lg border border-gray-700 bg-gray-800 px-4 py-2.5 text-sm font-medium text-gray-200 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => { void handleConfirm(); }}
            className="cursor-pointer rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting
              ? 'Voiding…'
              : single
                ? 'Void transaction'
                : `Void ${bulkCount}`}
          </button>
        </div>
      </div>
    </div>
  );
}
