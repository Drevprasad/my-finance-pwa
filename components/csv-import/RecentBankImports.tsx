'use client';

import { useCallback, useEffect, useState } from 'react';
import { Banner } from '@/components/ui';
import { getSupabase } from '@/lib/supabase';
import {
  listRecentBankImportBatches,
  rollbackBankImportBatch,
  type BankImportBatch,
} from '@/lib/bankImportBatches';

/** Day-only label for a YYYY-MM-DD txn date, parsed as LOCAL time so the
 *  calendar day never shifts (house rule: lib/dates.ts does UTC-safe maths). */
function fmtDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
  });
}

/** Client-only caption (data exists post-mount) — house 'en-IN' locale. */
function fmtTimestamp(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * Phase 2 of import history / rollback — bank / savings-account counterpart
 * of components/investments/RecentInvestmentImports: the last 5 ACTIVE bank
 * CSV imports with a 2-step inline undo, rendered on /import.
 *
 * Undo VOIDS (never deletes) every non-voided transaction stamped with the
 * batch, via the void_transactions RPC — the only ledger-safe path (the
 * deferred assert_ledger_integrity trigger rejects transactions whose
 * postings disappear). Consequences, verified in database/database_schema.sql:
 *  - the account_balances view filters `voided_at IS NULL`, so balances
 *    revert immediately;
 *  - void_transactions sets `dedupe_hash = NULL`, so re-uploading the same
 *    CSV afterwards is NOT blocked by the DB dedupe layer;
 *  - CsvImport's per-account deleted-fingerprint memory (loadLedgerCtx →
 *    classifyRowStatuses) still flags matching rows as "previously deleted"
 *    when the SAME account is re-imported — one click of Restore puts them
 *    back — while a different target account imports cleanly, because the
 *    voided rows belong to the original account only.
 */
export function RecentBankImports({ onSaved }: { onSaved?: () => void }) {
  const [batches, setBatches] = useState<BankImportBatch[]>([]);
  const [loaded, setLoaded] = useState(false);
  /** Batch id currently showing the 2-step confirmation (null = collapsed). */
  const [confirmingId, setConfirmingId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const db = getSupabase();
      const { data } = await db.auth.getUser();
      const userId = data.user?.id;
      if (!userId) {
        setBatches([]);
        return;
      }
      setBatches(await listRecentBankImportBatches(db, userId, 5));
    } catch {
      // Auxiliary panel: never block the import flow on a list failure.
      setBatches([]);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      await refresh();
      if (alive) setLoaded(true);
    })();
    return () => {
      alive = false;
    };
  }, [refresh]);

  async function undo(batch: BankImportBatch) {
    setBusy(true);
    setError(null);
    try {
      const db = getSupabase();
      const { data } = await db.auth.getUser();
      const userId = data.user?.id;
      if (!userId) throw new Error('Please sign in to undo an import.');
      const res = await rollbackBankImportBatch(db, userId, batch.id);
      setSummary(
        `Rolled back ${batch.filename ?? 'the import'}: ${res.voidedTxns} ` +
          `transactions voided (kept in the database, balances reverted).`,
      );
      setConfirmingId(null);
      await refresh();
      onSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Undo failed.');
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return null;

  return (
    <details className="group rounded-xl border border-gray-800 bg-gray-900/60">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-2.5 text-xs font-semibold text-gray-300 [&::-webkit-details-marker]:hidden">
        <span>Recent Imports (Last 5)</span>
        <span
          aria-hidden="true"
          className="text-[11px] font-normal text-gray-500 transition-transform group-open:rotate-180"
        >
          ▾
        </span>
      </summary>
      <div className="space-y-2 border-t border-gray-800 px-4 py-3">
        {error ? <Banner kind="error">{error}</Banner> : null}
        {summary ? <Banner kind="success">{summary}</Banner> : null}
        {batches.length === 0 ? (
          <p className="text-xs text-gray-500">
            No recent bank statement imports recorded yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {batches.map((b) => (
              <li
                key={b.id}
                className="rounded-lg border border-gray-800 bg-gray-950/40 px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="rounded-md border border-blue-700/60 bg-blue-950/40 px-1.5 py-0.5 text-[11px] font-semibold text-blue-300">
                    {b.account_name ?? 'Account'}
                  </span>
                  <span
                    className="min-w-0 truncate text-xs font-medium text-gray-200"
                    title={b.filename ?? undefined}
                  >
                    {b.filename ?? 'statement'}
                  </span>
                  {b.date_min && b.date_max ? (
                    <span className="text-[11px] text-gray-500 tabular-nums">
                      {fmtDay(b.date_min)} – {fmtDay(b.date_max)}
                    </span>
                  ) : null}
                  <span className="text-[11px] text-gray-500">
                    {fmtTimestamp(b.created_at)}
                  </span>
                  <span className="text-[11px] text-gray-500 tabular-nums">
                    {b.row_count} rows
                  </span>
                  <span className="ml-auto flex flex-wrap items-center gap-2">
                    {confirmingId === b.id ? (
                      <>
                        <button
                          type="button"
                          className="cursor-pointer rounded-md border border-rose-600/60 bg-rose-950/40 px-2.5 py-1 text-xs font-semibold text-rose-300 transition hover:bg-rose-950/60 focus:ring-2 focus:ring-blue-400/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                          disabled={busy}
                          onClick={() => void undo(b)}
                        >
                          {busy ? 'Undoing…' : `Confirm undo ${b.row_count} rows`}
                        </button>
                        <button
                          type="button"
                          className="cursor-pointer rounded-md px-2 py-1 text-xs text-gray-400 transition hover:text-gray-200 focus:ring-2 focus:ring-blue-400/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                          disabled={busy}
                          onClick={() => setConfirmingId(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="cursor-pointer rounded-md border border-gray-600 bg-gray-800/60 px-2.5 py-1 text-xs text-gray-300 transition hover:bg-gray-700 focus:ring-2 focus:ring-blue-400/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                        disabled={busy}
                        onClick={() => {
                          setSummary(null);
                          setError(null);
                          setConfirmingId(b.id);
                        }}
                      >
                        Undo import
                      </button>
                    )}
                  </span>
                </div>
                {confirmingId === b.id ? (
                  <p className="mt-1.5 text-[11px] leading-relaxed text-gray-400">
                    Voids the {b.row_count} transaction(s) of this import — they stay in
                    the database marked voided (never deleted), so account balances
                    revert immediately. Voiding also clears each row&apos;s dedupe
                    fingerprint, so re-uploading the same CSV later is allowed: into a
                    different account it imports cleanly; into this same account the
                    rows are flagged &ldquo;previously deleted&rdquo; and need one click
                    of Restore.
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}