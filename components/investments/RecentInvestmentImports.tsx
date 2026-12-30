'use client';

import { useCallback, useEffect, useState } from 'react';
import { Banner } from '@/components/ui';
import { getSupabase } from '@/lib/supabase';
import {
  listRecentInvestmentBatches,
  rollbackInvestmentImportBatch,
  type InvestmentImportBatch,
} from '@/lib/investments/importBatches';

/** Source codes written by the importers (createInvestmentImportBatch). */
const SOURCE_LABEL: Record<string, string> = {
  zerodha: 'Zerodha',
  groww_mf: 'Groww MF',
  nps_cra: 'NPS',
  value_research: 'Value Research',
};

const SOURCE_BADGE: Record<string, string> = {
  zerodha: 'border-sky-700/60 bg-sky-950/40 text-sky-300',
  groww_mf: 'border-emerald-700/60 bg-emerald-950/40 text-emerald-300',
  nps_cra: 'border-violet-700/60 bg-violet-950/40 text-violet-300',
  value_research: 'border-amber-700/60 bg-amber-950/40 text-amber-300',
};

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
 * Phase 2 of import history / rollback: the last 5 ACTIVE investment imports
 * (Zerodha / Groww MF / NPS CRA / Value Research) with a 2-step inline undo.
 *
 * Rendered inside HoldingsUpload, so it shows on /investments (PortfolioSection),
 * /investments/holdings and /investments/transactions. Undo deletes the batch's
 * investment_transactions, replays the FIFO holding recompute (and drops
 * holdings the batch created when nothing remains), then refreshes the list
 * and fires onSaved / onImportSuccess so holdings, transactions and /tax
 * update immediately.
 *
 * Degrades gracefully: listRecentInvestmentBatches returns [] while the
 * 20261231_investment_import_batches migration is not applied yet, and any
 * unexpected fetch error is treated as "no imports" — the panel is auxiliary
 * and never blocks the upload flow.
 */
export default function RecentInvestmentImports({
  onSaved,
  onImportSuccess,
}: {
  /** Refresh the surrounding holdings / transactions / tax views. */
  onSaved: () => void;
  /** Same contract as HoldingsUpload's: the rolled-back portfolio's owner key. */
  onImportSuccess?: (confirmedOwner: string) => void;
}) {
  const [batches, setBatches] = useState<InvestmentImportBatch[]>([]);
  const [loaded, setLoaded] = useState(false);
  /** Row id currently showing the 2-step confirmation (null = collapsed). */
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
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
      setBatches(await listRecentInvestmentBatches(db, userId, 5));
    } catch {
      // Missing schema degrades inside the helper; anything else (offline,
      // RLS …) must not break the page — treat as "no imports recorded".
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

  async function undo(batch: InvestmentImportBatch) {
    setBusy(true);
    setError(null);
    try {
      const db = getSupabase();
      const { data } = await db.auth.getUser();
      const userId = data.user?.id;
      if (!userId) throw new Error('Please sign in to undo an import.');
      const res = await rollbackInvestmentImportBatch(db, userId, batch.id);
      const removedPart =
        res.holdingsRemoved > 0 ? `, ${res.holdingsRemoved} holdings removed` : '';
      setSummary(
        `Rolled back ${batch.filename}: ${res.deletedTxns} transactions removed, ` +
          `${res.holdingsRecomputed} holdings updated${removedPart}.`,
      );
      setConfirmingId(null);
      await refresh();
      onSaved();
      onImportSuccess?.(batch.portfolio_owner);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Undo failed.');
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return null;

  return (
    <details className="group surface-panel rounded-2xl">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-2.5 text-xs font-semibold text-slate-300 [&::-webkit-details-marker]:hidden">
        <span>Recent Imports (Last 5)</span>
        <span
          aria-hidden="true"
          className="text-[11px] font-normal text-slate-500 transition-transform group-open:rotate-180"
        >
          ▾
        </span>
      </summary>
      <div className="space-y-2 border-t border-slate-700/40 px-4 py-3">
        {error ? <Banner kind="error">{error}</Banner> : null}
        {summary ? <Banner kind="success">{summary}</Banner> : null}
        {batches.length === 0 ? (
          <p className="text-xs text-slate-500">
            No recent investment imports recorded yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {batches.map((b) => (
              <li
                key={b.id}
                className="rounded-lg border border-slate-700/40 bg-slate-900/40 px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${
                      SOURCE_BADGE[b.source] ?? 'border-gray-700 bg-gray-800 text-gray-300'
                    }`}
                  >
                    {SOURCE_LABEL[b.source] ?? b.source}
                  </span>
                  <span className="rounded-full border border-gray-700 bg-gray-800/70 px-2 py-0.5 text-[11px] text-gray-300">
                    {b.portfolio_owner}
                  </span>
                  <span
                    className="min-w-0 truncate text-xs font-medium text-gray-200"
                    title={b.filename}
                  >
                    {b.filename}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {fmtTimestamp(b.created_at)}
                  </span>
                  <span className="text-[11px] text-slate-400 tabular-nums">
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
                          {busy ? 'Undoing…' : `Confirm delete ${b.row_count} rows`}
                        </button>
                        <button
                          type="button"
                          className="cursor-pointer rounded-md px-2 py-1 text-xs text-slate-400 transition hover:text-gray-200 focus:ring-2 focus:ring-blue-400/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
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
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    Deletes the {b.row_count} transaction rows this import created and
                    recomputes the affected holdings. This cannot be undone.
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