'use client';

import { useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import {
  formatRefreshDateTime,
  useLastManualRefreshAt,
  writeLastRefreshAt,
} from '@/lib/investments/formatRefreshTime';
import type { RefreshResult } from '@/app/api/holdings/refresh/route';

const BTN_CLS =
  'inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg bg-emerald-700 px-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-600 focus:outline-none focus:ring-2 focus:ring-blue-400/60 disabled:cursor-not-allowed disabled:opacity-60';

const BTN_BUSY_CLS =
  'inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg bg-gray-700 px-3 text-sm font-semibold text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** Refresh glyph (house ICON pattern) — spins while a refresh is in flight.
 *  The global prefers-reduced-motion block in globals.css flattens it. */
function RefreshIcon({ spinning }: { spinning?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={spinning ? 'h-4 w-4 shrink-0 animate-spin' : 'h-4 w-4 shrink-0'}
    >
      <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

type Tone = 'success' | 'warn' | 'error';
const TONE_CLS: Record<Tone, string> = {
  success: 'border-emerald-800 bg-emerald-950/40 text-emerald-300',
  // Amber, not emerald: some holdings are still unresolved.
  warn:    'border-amber-800 bg-amber-950/40 text-amber-200',
  error:   'border-red-800 bg-red-950/50 text-red-200',
};
const LINK_CLS =
  'min-h-10 rounded-md px-1 text-xs font-semibold underline focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** What a refresh attempt produced — handed up to the toolbar (InvestmentsToolbar),
 *  which renders <RefreshBanner> as a full-width row BELOW the toolbar so the
 *  single-line flex row never stretches vertically when a refresh finishes. */
export interface RefreshBannerState {
  /** Non-null after a successful POST; null when the attempt failed. */
  result: RefreshResult | null;
  /** Failure message (network / HTTP / not signed in); null on success. */
  error: string | null;
}

/**
 * Dismissible refresh summary banner (success / warn / error tones — Banner
 * only has info/error/success). Rendered by InvestmentsToolbar directly under
 * the toolbar row; the × dismiss button clears it via onDismiss.
 *
 * Banner tone: error when the attempt failed or upstream HTTP errors were
 * reported, amber when any holding is unresolved, emerald when everything
 * matched. With more than 3 unresolved holdings the names collapse to a count
 * behind a "Show list" toggle so a 33-stock miss does not flood the toolbar.
 */
export function RefreshBanner({
  banner,
  onDismiss,
}: {
  banner: RefreshBannerState;
  /** × button: clears the banner in the toolbar's state. */
  onDismiss: () => void;
}) {
  const [showUnresolved, setShowUnresolved] = useState(false);
  const { result, error } = banner;

  const tone: Tone =
    error !== null || (result !== null && result.errors.length > 0)
      ? 'error'
      : result !== null && result.unresolved.length > 0
        ? 'warn'
        : 'success';

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex items-start justify-between gap-2 rounded-lg border p-3 text-sm ${TONE_CLS[tone]}`}
    >
      <div className="min-w-0">
        {error !== null ? (
          <p className="text-sm">{error}</p>
        ) : result ? (
          <>
            <p className="text-sm">
              <span className="font-semibold">Live prices refreshed.</span>{' '}
              Updated <span className="tabular">{result.updated}</span> · unchanged{' '}
              <span className="tabular">{result.unchanged}</span> · unresolved{' '}
              <span className="tabular">{result.unresolved.length}</span>
              {result.resolvedSymbols.length > 0 ? (
                <>
                  {' '}· new tickers <span className="tabular">{result.resolvedSymbols.length}</span>{' '}
                  <span className="text-slate-400">
                    {result.resolvedSymbols.map((s) => s.symbol).join(', ')}
                  </span>
                </>
              ) : null}
              {result.skipped > 0 ? (
                <>
                  {' '}· SGBs left on snapshot <span className="tabular">{result.skipped}</span>
                </>
              ) : null}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              AMFI NAV as of{' '}
              <span className="tabular">{result.priceAsOf.amfi ?? '—'}</span> · Yahoo quotes as of{' '}
              <span className="tabular">{result.priceAsOf.yahoo ?? '—'}</span>. Ledger cost-basis
              tiles (Net Worth, Wealth Trajectory) are unchanged by this refresh.
            </p>
            {result.unresolved.length > 0 ? (
              <div className="mt-2">
                <p className="text-xs">
                  Unresolved:{' '}
                  <span className="tabular">{result.unresolved.length}</span>{' '}
                  {result.unresolved.length === 1
                    ? `holding (${result.unresolved[0].name}) kept on its snapshot price.`
                    : 'holdings kept on their snapshot prices.'}
                  {result.unresolved.length > 3 ? (
                    <>
                      {' '}
                      <button
                        type="button"
                        className={LINK_CLS}
                        aria-expanded={showUnresolved}
                        onClick={() => setShowUnresolved((v) => !v)}
                      >
                        {showUnresolved ? 'Hide list' : 'Show list'}
                      </button>
                    </>
                  ) : null}
                </p>
                {showUnresolved ? (
                  <ul className="mt-1 space-y-0.5 text-xs text-slate-400">
                    {result.unresolved.map((u) => (
                      <li key={`${u.asset_class}-${u.instrument_key}`} className="tabular">
                        {u.name} · {u.reason}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="mt-1 text-xs text-slate-400">
                  Set the NSE ticker on the holdings page to resolve a stock by hand.
                </p>
              </div>
            ) : null}
            {result.errors.length > 0 ? (
              <p className="mt-2 text-xs text-red-200">{result.errors.join(' · ')}</p>
            ) : null}
          </>
        ) : null}
      </div>
      <button
        type="button"
        aria-label="Dismiss refresh summary"
        onClick={onDismiss}
        className="min-h-10 shrink-0 cursor-pointer rounded-md px-2 text-base leading-none text-slate-400 transition-colors hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
      >
        ×
      </button>
    </div>
  );
}

/**
 * "Refresh Prices" primary CTA for the /investments top toolbar
 * (InvestmentsToolbar).
 *
 * Takes the caller's Supabase session token and POSTs it to
 * /api/holdings/refresh, which refreshes AMFI NAVs for mutual funds and Yahoo
 * quotes for Stocks & ETFs (writing ONLY into investment_holdings). SGBs stay
 * on their snapshot price.
 *
 * This component renders ONLY the button — the result / error banner state is
 * lifted to the toolbar via onBanner, which renders <RefreshBanner> as a
 * full-width row underneath the toolbar so the single-line flex row never
 * shifts when a refresh finishes. onDone fires after a successful refresh so
 * the page reloads its numbers (Hero, AssetClassCards, PortfolioSection).
 *
 * `hideTimestamp` moves the "Refreshed …" caption out of the button (the caller
 * renders it elsewhere, e.g. next to the InvestmentsToolbar title) so the
 * toolbar stays single-line on 13–14" screens.
 */
export default function LivePricesButton({
  owner,
  onDone,
  onBanner,
  hideTimestamp = false,
}: {
  /** Selected portfolio owner, or 'all'. */
  owner: string;
  /** Called after a successful refresh so the page reloads its numbers. */
  onDone: () => void;
  /** Reports the banner state up to the toolbar after every attempt
   *  (null at the start of a run, then { result } or { error }). */
  onBanner: (banner: RefreshBannerState | null) => void;
  /** Don't render the "Refreshed …" caption next to the button. */
  hideTimestamp?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  // Last manual refresh (survives reloads via localStorage; SSR snapshot null,
  // so the caption never renders during prerender).
  const lastRefreshedAt = useLastManualRefreshAt();
  const refreshedCaption = formatRefreshDateTime(lastRefreshedAt);

  const run = async () => {
    setBusy(true);
    // Clear any previous banner first; the await below guarantees a render
    // with the banner unmounted, so a new run starts with a fresh
    // showUnresolved state inside <RefreshBanner>.
    onBanner(null);
    try {
      const { data } = await getSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        onBanner({ result: null, error: 'Not signed in — sign in again to refresh live prices.' });
        return;
      }
      const res = await fetch('/api/holdings/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(owner === 'all' ? {} : { owner }),
      });
      const payload = (await res.json()) as RefreshResult & { error?: string };
      if (!res.ok) {
        onBanner({ result: null, error: payload.error ?? `Refresh failed (HTTP ${res.status}).` });
        return;
      }
      // Stamp the caption immediately: prefer the server clock from the route,
      // fall back to the local clock when it is missing/unparseable.
      const stamped =
        typeof payload.refreshedAt === 'string' && Number.isFinite(Date.parse(payload.refreshedAt))
          ? payload.refreshedAt
          : new Date().toISOString();
      writeLastRefreshAt(stamped);
      onBanner({ result: payload, error: null });
      onDone();
    } catch {
      onBanner({ result: null, error: 'Network error — live prices were not refreshed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={busy ? BTN_BUSY_CLS : BTN_CLS} onClick={() => void run()} disabled={busy}>
        <RefreshIcon spinning={busy} />
        {busy ? 'Refreshing…' : 'Refresh Prices'}
      </button>
      {!hideTimestamp && refreshedCaption !== null ? (
        <p className="text-xs text-slate-500">
          Refreshed <span className="tabular">{refreshedCaption}</span>
        </p>
      ) : null}
    </div>
  );
}