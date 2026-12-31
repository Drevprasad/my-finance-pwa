'use client';

/**
 * "Sync Div" toolbar button + dark modal for backfilling Yahoo dividend
 * events into investment_transactions (POST /api/investments/dividends/sync).
 *
 * Opening the modal runs a PREVIEW (never writes); the footer "Apply (N)"
 * upserts only the checked rows. Skipped (±10d VR match), needs-review and
 * error buckets render as muted, collapsible summaries. Shell + a11y mirror
 * HoldingTxnModal (portal, backdrop mousedown + Escape close, role=dialog).
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Banner } from '@/components/ui';
import { formatINR } from '@/lib/money';
import { getSupabase } from '@/lib/supabase';
import type { NeedsReviewRow, NeedsReviewReason } from '@/lib/investments/dividendSync';

interface SyncErrorRow {
  instrument_key: string;
  name: string;
  reason: string;
}

interface SyncDividendsResponse {
  ok: boolean;
  mode: 'preview' | 'apply';
  owner: string | null;
  eligible: {
    dedupHash: string;
    portfolioOwner: string;
    instrumentKey: string;
    name: string;
    symbol: string | null;
    exDate: string;
    dps: number;
    unitsAtExDate: number;
    amountMinor: number;
  }[];
  skippedExisting: {
    portfolioOwner: string;
    instrumentKey: string;
    name: string;
    exDate: string;
    dps: number;
    amountMinor: number;
    matchedTxnDate: string;
  }[];
  needsReview: NeedsReviewRow[];
  errors: SyncErrorRow[];
  /** In-scope holdings actually checked (symbol resolved + history fetched). */
  checkedHoldings: number;
  /** Distinct symbols whose Yahoo history fetch succeeded. */
  checkedSymbols: number;
  inserted: number | null;
  truncated: boolean;
  syncedAt: string;
  error?: string;
}

const BTN_CLS =
  'inline-flex min-h-10 cursor-pointer items-center rounded-lg border border-slate-700/80 bg-slate-900/80 px-3 text-sm font-semibold text-gray-200 transition-colors hover:border-slate-600 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-60';
// Toolbar trigger (InvestmentsToolbar): subtle ghost — no border or fill, so
// the action group's outline/primary buttons read as the heavier hierarchy.
// 40px touch target + visible focus ring per docs/DESIGN_MASTER.md. The modal
// footer buttons keep the slate pill BTN_CLS above.
const TRIGGER_CLS =
  'inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-slate-300 transition-colors hover:bg-slate-800/60 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-60';

/** Dividend-download glyph (house ICON pattern) for the toolbar trigger. */
const SyncIcon = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className="h-4 w-4 shrink-0"
  >
    <path d="M12 3v12" />
    <path d="m7 10 5 5 5-5" />
    <path d="M5 21h14" />
  </svg>
);
const MODAL_CLS = 'w-full max-w-2xl rounded-2xl border border-slate-700/80 bg-slate-900 p-4 shadow-2xl';
const LINK_CLS =
  'min-h-10 cursor-pointer rounded-md px-1 text-xs font-semibold text-blue-400 underline hover:text-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const ROW_CLS =
  'flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border border-slate-700/80 bg-slate-900/60 px-3 py-2';

const REVIEW_LABEL: Record<NeedsReviewReason, string> = {
  yahoo_split: 'Yahoo split on/after the ex-date',
  db_corporate_action: 'bonus/split/demerger in your uploaded history',
  missing_units: 'a transaction is missing units',
};

function ownerLabel(owner: string): string {
  return owner === 'unknown' ? owner : owner.charAt(0).toUpperCase() + owner.slice(1);
}

/** Units with at most 4 decimals, trailing zeros trimmed (50 -> "50"). */
function fmtUnits(u: number): string {
  return String(Math.round(u * 10_000) / 10_000);
}

export default function SyncDividendsButton({
  owner,
  onDone,
}: {
  /** Selected portfolio owner, or 'all'. */
  owner: string;
  /** Called after a successful apply so the page reloads its numbers. */
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<SyncDividendsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [showSkipped, setShowSkipped] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  /** In-flight preview controller: a newer preview aborts the previous one so
   * at most one sync request is ever live, and closing the modal cancels it. */
  const abortRef = useRef<AbortController | null>(null);

  const post = async (
    mode: 'preview' | 'apply',
    opts: { signal?: AbortSignal; hashes?: string[] } = {},
  ): Promise<SyncDividendsResponse | null> => {
    try {
      const { data } = await getSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setError('Not signed in — sign in again to sync dividends.');
        return null;
      }
      const hashes = opts.hashes ?? [];
      const body =
        mode === 'preview'
          ? owner === 'all'
            ? { mode: 'preview' }
            : { mode: 'preview', owner }
          : owner === 'all'
            ? { mode: 'apply', selectedHashes: hashes }
            : { mode: 'apply', owner, selectedHashes: hashes };
      const res = await fetch('/api/investments/dividends/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: opts.signal,
      });
      const payload = (await res.json()) as SyncDividendsResponse & { error?: string };
      if (!res.ok) {
        setError(payload.error ?? `Dividend sync failed (HTTP ${res.status}).`);
        return null;
      }
      return payload;
    } catch {
      // A deliberate abort (modal closed / preview superseded) is not an error.
      if (opts.signal?.aborted) return null;
      setError('Network error — dividend sync did not complete.');
      return null;
    }
  };

  const runPreview = async () => {
    // Supersede any in-flight preview: opening/clicking twice can never leave
    // two live requests (the DevTools double-fire).
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setResult(null);
    setShowSkipped(false);
    setShowReview(false);
    setShowErrors(false);
    try {
      const payload = await post('preview', { signal: controller.signal });
      if (payload === null) return;
      setResult(payload);
      // Default: every eligible row checked.
      setSelected(new Set(payload.eligible.map((e) => e.dedupHash)));
    } finally {
      // Only the still-current controller clears busy — a newer preview owns it.
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  const runApply = async () => {
    setApplying(true);
    setError(null);
    const payload = await post('apply', { hashes: [...selected] });
    setApplying(false);
    if (payload === null) return;
    setResult(payload);
    onDone();
  };

  const toggle = (hash: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(hash)) next.delete(hash);
      else next.add(hash);
      return next;
    });
  };

  // Escape closes the modal (matches the note/remove modals); blocked while
  // an apply is in flight so the response cannot land in a closed dialog.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !applying) {
        abortRef.current?.abort();
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, applying]);

  // Abort any in-flight preview when the component unmounts.
  useEffect(() => () => abortRef.current?.abort(), []);

  /** Close + cancel any in-flight preview so its response cannot land late. */
  const closeModal = () => {
    abortRef.current?.abort();
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        className={TRIGGER_CLS}
        disabled={busy}
        title="Backfill Yahoo dividend events (ex-date, per-share amount) into your transaction history"
        onClick={() => {
          setOpen(true);
          void runPreview();
        }}
      >
        {SyncIcon}
        Sync Div
      </button>
      {open
        ? createPortal(
            <div
              className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-16"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget && !applying) closeModal();
              }}
            >
              <div role="dialog" aria-modal="true" aria-label="Sync dividends from Yahoo" className={MODAL_CLS}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-gray-100">Sync dividends from Yahoo</h2>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Dividend events from the trailing year, checked against your uploaded history.
                      Preview never writes; Apply inserts only the checked rows.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="min-h-10 cursor-pointer rounded-md px-2 text-lg text-slate-400 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                    aria-label="Close dividend sync"
                    disabled={applying}
                    onClick={closeModal}
                  >
                    ×
                  </button>
                </div>

                {error ? (
                  <div className="mt-3">
                    <Banner kind="error">{error}</Banner>
                  </div>
                ) : null}

                {busy ? (
                  <p className="mt-4 text-sm text-slate-300">Checking holdings for Yahoo dividend events…</p>
                ) : null}

                {result && !busy ? (
                  <div className="mt-3 space-y-3">
                    {result.inserted !== null ? (
                      <Banner kind="success">
                        Inserted <span className="tabular font-semibold">{result.inserted}</span>{' '}
                        dividend {result.inserted === 1 ? 'row' : 'rows'}. Existing rows were left
                        untouched.
                      </Banner>
                    ) : null}
                    {result.truncated ? (
                      <Banner kind="error">
                        Transaction history was truncated at the fetch cap — replayed unit counts may
                        be wrong. Re-run after trimming older uploads.
                      </Banner>
                    ) : null}

                    {/* Always-visible summary — shown even when eligible is empty
                        so checked/skipped/review/error counts are never hidden. */}
                    <p className="text-xs text-slate-400">
                      Checked <span className="tabular">{result.checkedHoldings}</span> holdings (
                      <span className="tabular">{result.checkedSymbols}</span> symbols) ·{' '}
                      <span className="tabular">{result.skippedExisting.length}</span> already
                      covered · <span className="tabular">{result.needsReview.length}</span> need
                      review · <span className="tabular">{result.errors.length}</span> error
                      {result.errors.length === 1 ? '' : 's'}
                    </p>

                    {result.eligible.length > 0 ? (
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-semibold text-gray-200">
                            <span className="tabular">{result.eligible.length}</span> dividend
                            {result.eligible.length === 1 ? '' : 's'} to backfill
                          </p>
                          {result.eligible.length > 1 ? (
                            <span className="flex items-center gap-1">
                              <button
                                type="button"
                                className={LINK_CLS}
                                onClick={() => setSelected(new Set(result.eligible.map((e) => e.dedupHash)))}
                              >
                                Select all
                              </button>
                              <button
                                type="button"
                                className={LINK_CLS}
                                onClick={() => setSelected(new Set())}
                              >
                                None
                              </button>
                            </span>
                          ) : null}
                        </div>
                        <ul className="mt-2 space-y-1.5">
                          {result.eligible.map((e) => (
                            <li key={e.dedupHash}>
                              <label className={ROW_CLS}>
                                <input
                                  type="checkbox"
                                  className="size-4 shrink-0 cursor-pointer accent-blue-500"
                                  checked={selected.has(e.dedupHash)}
                                  onChange={() => toggle(e.dedupHash)}
                                  aria-label={`Insert ${e.name} dividend of ex-date ${e.exDate}`}
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-sm font-semibold text-gray-100">
                                    {e.name}
                                  </span>
                                  <span className="block text-xs text-slate-400">
                                    {ownerLabel(e.portfolioOwner)} · ex <span className="tabular">{e.exDate}</span>
                                  </span>
                                </span>
                                <span className="shrink-0 text-right">
                                  <span className="block text-xs text-slate-300 tabular">
                                    {fmtUnits(e.unitsAtExDate)} × ₹{e.dps}
                                  </span>
                                  <span className="block text-sm font-semibold text-emerald-300 tabular">
                                    {formatINR(e.amountMinor)}
                                  </span>
                                </span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <p className="text-sm text-slate-300">
                        {result.inserted !== null
                          ? 'Nothing new to insert.'
                          : 'No new Yahoo dividend events for the holdings in scope.'}
                      </p>
                    )}

                    {result.skippedExisting.length > 0 ? (
                      <div className="text-xs text-slate-400">
                        <p>
                          <span className="tabular">{result.skippedExisting.length}</span> already
                          covered by an uploaded dividend (within ±10 days of the ex-date).{' '}
                          <button
                            type="button"
                            className={LINK_CLS}
                            aria-expanded={showSkipped}
                            onClick={() => setShowSkipped((v) => !v)}
                          >
                            {showSkipped ? 'Hide list' : 'Show list'}
                          </button>
                        </p>
                        {showSkipped ? (
                          <ul className="mt-1 space-y-0.5">
                            {result.skippedExisting.map((s, i) => (
                              <li key={`${s.portfolioOwner}|${s.instrumentKey}|${s.exDate}|${i}`} className="tabular">
                                {ownerLabel(s.portfolioOwner)} · {s.name} · ex <span className="tabular">{s.exDate}</span>{' '}
                                (uploaded {s.matchedTxnDate})
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ) : null}

                    {result.needsReview.length > 0 ? (
                      <div className="text-xs text-slate-400">
                        <p>
                          <span className="tabular">{result.needsReview.length}</span> need review —{' '}
                          {result.needsReview.length === 1 ? 'its' : 'their'} unit history cannot be
                          replayed safely.{' '}
                          <button
                            type="button"
                            className={LINK_CLS}
                            aria-expanded={showReview}
                            onClick={() => setShowReview((v) => !v)}
                          >
                            {showReview ? 'Hide list' : 'Show list'}
                          </button>
                        </p>
                        {showReview ? (
                          <ul className="mt-1 space-y-0.5">
                            {result.needsReview.map((r: NeedsReviewRow, i: number) => (
                              <li key={`${r.portfolioOwner}|${r.instrumentKey}|${r.exDate}|${i}`} className="tabular">
                                {ownerLabel(r.portfolioOwner)} · {r.name} · ex <span className="tabular">{r.exDate}</span>{' '}
                                — {REVIEW_LABEL[r.reason]}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ) : null}

                    {result.errors.length > 0 ? (
                      <div className="text-xs text-slate-400">
                        <p>
                          <span className="tabular">{result.errors.length}</span> could not be
                          checked.{' '}
                          <button
                            type="button"
                            className={LINK_CLS}
                            aria-expanded={showErrors}
                            onClick={() => setShowErrors((v) => !v)}
                          >
                            {showErrors ? 'Hide list' : 'Show list'}
                          </button>
                        </p>
                        {showErrors ? (
                          <ul className="mt-1 space-y-0.5">
                            {result.errors.map((er, i) => (
                              <li key={`${er.instrument_key}|${i}`}>
                                {er.name} — {er.reason}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div className="mt-4 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    className={BTN_CLS}
                    disabled={applying}
                    onClick={closeModal}
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    className={BTN_CLS}
                    disabled={applying || busy || selected.size === 0}
                    onClick={() => void runApply()}
                  >
                    {applying ? 'Applying…' : `Apply (${selected.size})`}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}