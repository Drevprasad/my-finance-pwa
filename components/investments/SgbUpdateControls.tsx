'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Banner, Field, btn, inputCls } from '@/components/ui';
import { getSupabase } from '@/lib/supabase';
import type { InvestmentHoldingRow } from '@/lib/investments/types';

/**
 * SGBs-tab update controls (rendered by HoldingsBrowser only on the SGB tab).
 *
 * - Local dev: "Sync SGB (NSE)" runs the local Chrome-CDP scraper through
 *   POST /api/holdings/sync-sgb (45s, spinner + status banner), with a
 *   secondary "Edit Price" opening the manual modal.
 * - Production: "Update Price" opens the manual modal, which saves via
 *   PATCH /api/holdings/sgb-price.
 * Both success paths refetch holdings through `onMutated`.
 */

const IS_DEV = process.env.NODE_ENV === 'development';

const MODAL_CLS =
  'w-full max-w-md rounded-2xl border border-slate-700/80 bg-slate-900 p-4 shadow-2xl';

/** Minor paise → editable rupee string (trailing zeros dropped). */
function minorToInput(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return '';
  return String(minor / 100);
}

/** Monochrome refresh glyph (currentColor), spin animation while busy. */
function SyncIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-4 w-4 ${spinning ? 'animate-spin' : ''}`}
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

/** Monochrome pencil glyph (currentColor). */
function EditIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
      aria-hidden="true"
    >
      <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    </svg>
  );
}

type Status =
  | { kind: 'idle' }
  | { kind: 'syncing' }
  | { kind: 'success'; message: string }
  | { kind: 'error'; message: string };

interface SgbPriceModalProps {
  rows: InvestmentHoldingRow[];
  onClose: () => void;
  /** Called after a successful PATCH; parent closes the modal + refetches. */
  onSaved: () => void;
}

/** Manual price modal: pick the SGB row, edit LTP / prev close / date. */
function SgbPriceModal({ rows, onClose, onSaved }: SgbPriceModalProps) {
  const [rowIdx, setRowIdx] = useState(0);
  const [price, setPrice] = useState(() => minorToInput(rows[0]?.price_minor));
  const [prevClose, setPrevClose] = useState(() => minorToInput(rows[0]?.prev_close_minor));
  const [asOf, setAsOf] = useState(() => rows[0]?.price_as_of ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Escape closes the modal (matches the txn modal/drawer), never mid-write.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const pickRow = (idx: number) => {
    setRowIdx(idx);
    const row = rows[idx];
    setPrice(minorToInput(row?.price_minor));
    setPrevClose(minorToInput(row?.prev_close_minor));
    setAsOf(row?.price_as_of ?? '');
    setError(null);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await getSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setError('Not signed in — sign in again to update the SGB price.');
        return;
      }
      const res = await fetch('/api/holdings/sgb-price', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          id: rows[rowIdx]?.id,
          price_inr: Number(price),
          prev_close_inr: Number(prevClose),
          price_as_of: asOf,
        }),
      });
      const payload = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setError(payload.error ?? `Update failed (HTTP ${res.status}).`);
        return;
      }
      onSaved();
    } catch {
      setError('Network error — the SGB price was not updated.');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-16"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label="Update SGB price" className={MODAL_CLS}>
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-gray-100">Update SGB price</h2>
          <button
            type="button"
            onClick={() => { if (!busy) onClose(); }}
            aria-label="Close"
            className="min-h-10 cursor-pointer rounded-lg px-2 text-lg text-slate-400 transition-colors hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
          >
            ×
          </button>
        </div>

        <div className="mt-3 space-y-3">
          {rows.length > 1 ? (
            <Field label="Holding" htmlFor="sgb-row">
              <select
                id="sgb-row"
                value={rowIdx}
                disabled={busy}
                onChange={(e) => pickRow(Number(e.target.value))}
                className={inputCls}
              >
                {rows.map((r, i) => (
                  <option key={r.id} value={i}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          <Field label="LTP (₹)" htmlFor="sgb-price">
            <input
              id="sgb-price"
              type="number"
              min="0"
              step="0.01"
              value={price}
              disabled={busy}
              onChange={(e) => setPrice(e.target.value)}
              className={inputCls}
            />
          </Field>
          <Field label="Prev close (₹)" htmlFor="sgb-prev">
            <input
              id="sgb-prev"
              type="number"
              min="0"
              step="0.01"
              value={prevClose}
              disabled={busy}
              onChange={(e) => setPrevClose(e.target.value)}
              className={inputCls}
            />
          </Field>
          <Field label="Price as of" htmlFor="sgb-asof">
            <input
              id="sgb-asof"
              type="date"
              value={asOf}
              disabled={busy}
              onChange={(e) => setAsOf(e.target.value)}
              className={inputCls}
            />
          </Field>

          {error !== null ? <Banner kind="error">{error}</Banner> : null}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => { if (!busy) onClose(); }}
              disabled={busy}
              className={btn('neutral')}
            >
              Cancel
            </button>
            <button type="button" onClick={() => void save()} disabled={busy} className={btn('primary')}>
              {busy ? 'Saving…' : 'Save price'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default function SgbUpdateControls({
  rows,
  onMutated,
}: {
  /** The SGB-class holdings rows in scope (never empty — parent gates this). */
  rows: InvestmentHoldingRow[];
  /** Refetch holdings after any successful write/sync. */
  onMutated: () => void | Promise<void>;
}) {
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [modalOpen, setModalOpen] = useState(false);

  const busy = status.kind === 'syncing';

  const runSync = async () => {
    setStatus({ kind: 'syncing' });
    try {
      const { data } = await getSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setStatus({ kind: 'error', message: 'Not signed in — sign in again to sync SGB prices.' });
        return;
      }
      const res = await fetch('/api/holdings/sync-sgb', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const payload = (await res.json()) as { ok?: boolean; output?: string; error?: string };
      if (!res.ok || !payload.ok) {
        setStatus({ kind: 'error', message: payload.error ?? `Sync failed (HTTP ${res.status}).` });
        return;
      }
      setStatus({ kind: 'success', message: 'SGB prices synced from NSE.' });
      await onMutated();
    } catch {
      setStatus({ kind: 'error', message: 'Network error — SGB sync did not run.' });
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {IS_DEV ? (
          <>
            <button
              type="button"
              onClick={() => void runSync()}
              disabled={busy}
              className={btn('primary')}
            >
              <SyncIcon spinning={busy} />
              {busy ? 'Syncing SGB…' : 'Sync SGB (NSE)'}
            </button>
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              disabled={busy}
              className={btn('neutral')}
            >
              <EditIcon />
              Edit Price
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            disabled={busy}
            className={btn('primary')}
          >
            <EditIcon />
            Update Price
          </button>
        )}
        <p className="text-xs text-slate-500">
          {IS_DEV
            ? 'Local sync reads SGB prices from Chrome (CDP on port 9222).'
            : 'SGBs are priced manually — live auto-refresh does not cover them.'}
        </p>
      </div>

      {status.kind === 'success' ? (
        <Banner kind="success">{status.message}</Banner>
      ) : null}
      {status.kind === 'error' ? (
        <Banner kind="error">
          <span className="whitespace-pre-line">{status.message}</span>
        </Banner>
      ) : null}

      {modalOpen && rows.length > 0 ? (
        <SgbPriceModal
          rows={rows}
          onClose={() => setModalOpen(false)}
          onSaved={async () => {
            setModalOpen(false);
            setStatus({ kind: 'success', message: 'SGB price updated.' });
            await onMutated();
          }}
        />
      ) : null}
    </div>
  );
}