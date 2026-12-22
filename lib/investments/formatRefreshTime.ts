'use client';

import { useSyncExternalStore } from 'react';

/**
 * "Last Refreshed" timestamp helpers, shared by LivePricesButton,
 * HoldingsBrowser and BenchmarkBrowser.
 *
 * Formatting is pinned to Asia/Kolkata with formatToParts, so the SAME input
 * string renders identically on server and client — but every call site only
 * feeds it values that exist post-mount (server clock from a fetch, or a
 * localStorage read whose server snapshot is null), so no timezone-dependent
 * output ever leaks into SSR markup.
 */

const IST_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

/** "22 Dec, 09:38 AM" from an ISO timestamp; null on empty/invalid input. */
export function formatRefreshDateTime(iso: string | null | undefined): string | null {
  if (typeof iso !== 'string' || iso.trim() === '') return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const parts = IST_FMT.formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  const day = get('day');
  const month = get('month');
  const hour = get('hour');
  const minute = get('minute');
  const ampm = get('dayPeriod');
  if (!day || !month || !hour || !minute) return null;
  return `${day} ${month}, ${hour}:${minute}${ampm ? ` ${ampm}` : ''}`;
}

/**
 * The newest `updated_at` ISO string among PRICED rows (a non-null, finite
 * price_minor). Null when no row qualifies — callers then hide the caption.
 */
export function latestUpdatedAt(
  rows: { updated_at?: string | null; price_minor?: number | null }[],
): string | null {
  let best: string | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const r of rows) {
    if (r.price_minor === null || r.price_minor === undefined || !Number.isFinite(r.price_minor)) {
      continue;
    }
    const iso = r.updated_at;
    if (typeof iso !== 'string' || iso === '') continue;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) continue;
    if (ms > bestMs) {
      bestMs = ms;
      best = iso;
    }
  }
  return best;
}

const listeners = new Set<() => void>();

/** localStorage key for the last MANUAL "Refresh Live Prices" click. */
export const LAST_REFRESH_AT_KEY = 'my_finance_prices_refreshed_at_v1';

/** Reads the stored timestamp; null when absent or unparseable (never throws). */
export function readLastRefreshAt(): string | null {
  try {
    const raw = window.localStorage.getItem(LAST_REFRESH_AT_KEY);
    if (raw === null || raw === '') return null;
    return Number.isFinite(Date.parse(raw)) ? raw : null;
  } catch {
    return null;
  }
}

/** Persists the timestamp and notifies same-tab subscribers. Never throws. */
export function writeLastRefreshAt(iso: string): void {
  try {
    window.localStorage.setItem(LAST_REFRESH_AT_KEY, iso);
  } catch {
    // Private mode / quota: the caption simply won't survive a reload.
  }
  for (const listener of listeners) listener();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === LAST_REFRESH_AT_KEY) cb();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * Last manual-refresh timestamp, SSR-safe: the server snapshot is null, so the
 * caption is hidden during prerender and appears after hydration. Same
 * useSyncExternalStore pattern as the persisted sort in HoldingsDetailTable.
 */
export function useLastManualRefreshAt(): string | null {
  return useSyncExternalStore(
    subscribe,
    readLastRefreshAt,
    () => null,
  );
}