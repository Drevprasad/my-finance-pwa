'use client';

import { useState } from 'react';
import Link from 'next/link';
import LivePricesButton, {
  RefreshBanner,
  type RefreshBannerState,
} from '@/components/investments/LivePricesButton';
import SyncDividendsButton from '@/components/investments/SyncDividendsButton';
import { formatRefreshDateTime, useLastManualRefreshAt } from '@/lib/investments/formatRefreshTime';

/* Monochrome stroke icons — same ICON pattern as AppShell / app/page.tsx so
   hover:text-* recoloring works (emoji glyphs ignore color). */
const ICON = {
  viewBox: '0 0 24 24',
  className: 'h-4 w-4 shrink-0',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
} as const;
const PlusIcon = (
  <svg {...ICON}>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </svg>
);

// Navigation pill (Benchmark): subtle ghost — no border or fill, so the
// action group on the right carries the heavier hierarchy. 40px touch target
// + visible focus ring per docs/DESIGN_MASTER.md.
const NAV_CLS =
  'inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-slate-300 transition-colors hover:bg-slate-800/60 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60';
// "+ Add": crisp secondary outline — border only, no fill, between ghost and
// the emerald primary CTA.
const OUTLINE_CLS =
  'inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-600/80 px-3 text-sm font-semibold text-gray-200 transition-colors hover:border-slate-500 hover:bg-slate-800/40 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/**
 * Top toolbar for /investments — sits above PortfolioSummaryHero and matches
 * the top-of-page rhythm of /investments/benchmark and /reports.
 *
 * Left: a clean "Live investments" title with the subtle last-refreshed cue
 * (post-mount only; SSR snapshot null → hydration-safe). Right, two visually
 * distinct groups separated by a hairline divider (hidden on mobile):
 *   • navigation — Benchmark (ghost pill; Tax has a dedicated top-level nav
 *                 page, and the Details ▾ quick-nav menu lives subtly at the
 *                 right end of PortfolioSection's bottom pill row),
 *   • actions    — Sync Div (ghost), + Add (outline), Refresh Prices (primary,
 *                 far right).
 *
 * Handlers/routes live with the caller (app/investments/page.tsx): owner
 * scoping, reload-after-sync and the upload picker are threaded in as props.
 * On mobile the bar wraps: title on row 1, nav/action pills wrap neatly below,
 * zero horizontal overflow.
 *
 * The refresh result / error banner (RefreshBanner) is lifted out of
 * LivePricesButton into this component's state and rendered as a full-width
 * row DIRECTLY UNDERNEATH the toolbar, so the single-line flex row never
 * stretches or shifts when a refresh finishes. The banner carries a × dismiss.
 */
export default function InvestmentsToolbar({
  owner,
  onAddPortfolio,
  onReload,
}: {
  /** Selected portfolio owner ('all' = Family); carried on the Benchmark link. */
  owner: string;
  /** Opens the hidden HoldingsUpload picker ("+ Add"). */
  onAddPortfolio: () => void;
  /** Reloads portfolio numbers after a price refresh / dividend sync. */
  onReload: () => void;
}) {
  // Last manual refresh (survives reloads via localStorage; SSR snapshot null,
  // so the cue never renders during prerender).
  const lastRefreshedAt = useLastManualRefreshAt();
  const refreshedCaption = formatRefreshDateTime(lastRefreshedAt);
  // The Benchmark link carries the active ?owner= scope (dropped for 'all' =
  // Family), matching the InvestmentsSubNav pattern.
  const ownerSuffix = owner === 'all' ? '' : `?owner=${encodeURIComponent(owner)}`;
  // Refresh banner state — LivePricesButton reports via onBanner; cleared by
  // the × dismiss and at the start of every new refresh run.
  const [refreshBanner, setRefreshBanner] = useState<RefreshBannerState | null>(null);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Left — clean page title, no heavy box framing. */}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h2 className="truncate text-base font-semibold text-gray-100 sm:text-lg">
            Live investments
          </h2>
          {refreshedCaption !== null ? (
            <p className="text-xs text-slate-400">
              Refreshed <span className="tabular">{refreshedCaption}</span>
            </p>
          ) : null}
        </div>

        {/* Right — navigation group | hairline divider | actions group. */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div role="group" aria-label="Investment views" className="flex flex-wrap items-center gap-1">
            <Link href={`/investments/benchmark${ownerSuffix}`} className={NAV_CLS}>
              Benchmark
            </Link>
          </div>
          <span className="hidden h-5 w-px bg-slate-800 sm:block" aria-hidden="true" />
          <div className="flex flex-wrap items-center gap-2">
            <SyncDividendsButton
              owner={owner}
              onDone={onReload}
            />
            <button
              type="button"
              className={OUTLINE_CLS}
              onClick={onAddPortfolio}
              title="Upload a Holdings Statement or Transaction History to add a portfolio"
              aria-label="Add portfolio"
            >
              {PlusIcon}
              Add
            </button>
            <LivePricesButton
              owner={owner}
              onDone={onReload}
              onBanner={setRefreshBanner}
              hideTimestamp
            />
          </div>
        </div>
      </div>
      {refreshBanner !== null ? (
        <RefreshBanner banner={refreshBanner} onDismiss={() => setRefreshBanner(null)} />
      ) : null}
    </div>
  );
}