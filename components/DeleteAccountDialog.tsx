'use client';

import { useEffect, useRef, useState } from 'react';
import {
  getAccountDeleteImpact,
  removeAccount,
  type AccountDeleteImpact,
  type RemoveAccountMode,
} from '@/lib/accounts';
import { formatINR } from '@/lib/money';
import type { AccountRow } from '@/lib/types';

type Props = {
  account: AccountRow | null;
  onClose: () => void;
  onSuccess: (msg: string) => void;
};

export default function DeleteAccountDialog({ account, onClose, onSuccess }: Props) {
  const [impact, setImpact] = useState<AccountDeleteImpact | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!account) return;
    let cancelled = false;

    setLoading(true);
    setImpact(null);
    setError(null);
    setConfirmPurge(false);

    getAccountDeleteImpact(account.id)
      .then((res) => {
        if (!cancelled) setImpact(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to check account history.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [account]);

  // A11y: focus the dialog panel on open (tabIndex -1 — never auto-focus the
  // destructive buttons) and close on Escape, matching EditTxnModal.
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!account) return;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [account, onClose]);

  if (!account) return null;

  const handleAction = async (mode: RemoveAccountMode) => {
    setSubmitting(true);
    setError(null);
    try {
      await removeAccount(account.id, mode);
      const msg =
        mode === 'archive'
          ? `Archived "${account.name}". Past transactions are preserved.`
          : mode === 'delete_all'
            ? `Deleted "${account.name}" and all related records.`
            : `Deleted "${account.name}".`;
      onSuccess(msg);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const hasActive = (impact?.active_txn_count ?? 0) > 0;
  const hasVoided = (impact?.voided_txn_count ?? 0) > 0;
  const hasLinkedTransfers = (impact?.active_linked_transfer_count ?? 0) > 0;
  const shownBalance = impact
    ? account.type === 'liability'
      ? -impact.balance_minor
      : impact.balance_minor
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-account-title"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="w-full max-w-md rounded-xl border border-gray-800 bg-gray-900 p-5 text-gray-100 shadow-2xl focus:outline-none"
      >
        <h2 id="delete-account-title" className="text-base font-semibold text-white">
          Remove &ldquo;{account.name}&rdquo;
        </h2>

        {loading ? (
          <p className="mt-3 text-sm text-gray-400">Checking transaction history...</p>
        ) : null}

        {error ? (
          <div className="mt-3 rounded-lg border border-red-900/70 bg-red-950/50 p-3 text-xs text-red-300">
            {error}
          </div>
        ) : null}

        {!loading && impact ? (
          <div className="mt-3 space-y-4 text-sm">
            {!hasActive ? (
              <>
                <p className="text-gray-300">
                  This account has <strong className="text-white">0 active transactions</strong>
                  {hasVoided ? ` and ${impact.voided_txn_count} voided record(s).` : '.'} Deleting it
                  will not affect any active balances or reports.
                </p>

                <div className="flex flex-col gap-2 pt-1">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleAction('delete_unused')}
                    className="cursor-pointer rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:opacity-50"
                  >
                    {submitting
                      ? 'Deleting...'
                      : hasVoided
                        ? 'Delete account & clean up voided records'
                        : 'Delete account permanently'}
                  </button>

                  {hasVoided ? (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleAction('archive')}
                      className="cursor-pointer rounded-lg border border-gray-700 bg-gray-800 px-4 py-2.5 text-sm font-medium text-gray-200 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:opacity-50"
                    >
                      Archive instead (keep voided audit trail)
                    </button>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <div className="rounded-lg border border-amber-900/60 bg-amber-950/40 p-3 text-xs text-amber-200">
                  <p className="font-semibold text-amber-100">This account has active history:</p>
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
                    <li>{impact.active_txn_count} active transaction(s)</li>
                    {hasLinkedTransfers ? (
                      <li>
                        {impact.active_linked_transfer_count} transfer(s) linked to other accounts
                      </li>
                    ) : null}
                    <li>
                      Current balance: {formatINR(shownBalance)}
                      {account.type === 'liability' ? ' owed' : ''}
                    </li>
                  </ul>
                </div>

                <p className="text-xs leading-relaxed text-gray-300">
                  <strong className="text-white">Recommended:</strong> Archive this account to close
                  it for new entries while keeping all past transactions, transfers, and reports
                  intact.
                </p>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleAction('archive')}
                  className="w-full cursor-pointer rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-sky-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:opacity-50"
                >
                  {submitting ? 'Archiving...' : 'Archive account & keep history'}
                </button>

                <div className="border-t border-gray-800 pt-3">
                  <label className="flex cursor-pointer items-start gap-2 text-xs text-gray-400">
                    <input
                      type="checkbox"
                      checked={confirmPurge}
                      onChange={(e) => setConfirmPurge(e.target.checked)}
                      className="mt-0.5 accent-red-500"
                    />
                    <span>
                      I understand that deleting all records will permanently remove{' '}
                      {impact.active_txn_count} transaction(s)
                      {hasLinkedTransfers ? ' and change balances on linked accounts' : ''}.
                    </span>
                  </label>

                  <button
                    type="button"
                    disabled={submitting || !confirmPurge}
                    onClick={() => handleAction('delete_all')}
                    className="mt-2.5 w-full cursor-pointer rounded-lg border border-red-900/70 bg-red-950/30 px-4 py-2 text-xs font-medium text-red-300 hover:bg-red-950/60 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Delete account &amp; all records
                  </button>
                </div>
              </>
            )}
          </div>
        ) : null}

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="cursor-pointer rounded px-3 py-1.5 text-xs text-gray-400 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}