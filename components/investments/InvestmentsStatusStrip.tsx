'use client';

// Exact classes of the freshness pills as they lived in PortfolioSection —
// moved verbatim so the green/amber dots and tones are unchanged.
const PILL_CLS =
  'inline-flex min-h-10 items-center gap-2 rounded-full border border-slate-700/80 bg-slate-900/80 px-3 text-xs';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** YYYY-MM-DD → "18 Dec 2026" (locale-independent, no Date parsing needed). */
function fmtAsOf(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

/** Freshness facts PortfolioSection reports up for this strip (via its
 *  onSyncChange effect). `null` until the section has loaded. */
export interface PortfolioSyncInfo {
  loading: boolean;
  loadError: string | null;
  holdingsLatest: string | null;
  txnCount: number;
  txnLatest: string | null;
}

/**
 * Slim status row between the top toolbar (InvestmentsToolbar) and
 * PortfolioSummaryHero on /investments: the Holdings / History freshness
 * pills that used to sit at the bottom of the Accounts card, moved verbatim.
 * The amber "Missing (click to upload)" variants keep their click-to-upload
 * behavior: the page wires them to PortfolioSection's hidden HoldingsUpload
 * through the imperative handle (openHoldingsPicker / openHistoryUpload).
 *
 * Renders NOTHING while loading or on load error (same rule as the old
 * in-card pill row), so the Hero never gets pushed down by an empty row.
 * The Recent imports (N) ▾ toggle + expandable panel that briefly lived
 * here were removed in the cleanup phase — the Recent Imports (Last 5)
 * panel with its batch-undo action lives on /investments/import (and
 * inside the HoldingsUpload modal), not on the Overview.
 */
export default function InvestmentsStatusStrip({
  sync,
  onUploadHoldings,
  onUploadHistory,
}: {
  /** Freshness facts reported by PortfolioSection; null until it has loaded. */
  sync: PortfolioSyncInfo | null;
  /** Amber Holdings pill → open the hidden holdings picker. */
  onUploadHoldings: () => void;
  /** Amber History pill → open the hidden upload for the current scope. */
  onUploadHistory: () => void;
}) {
  if (sync === null || sync.loading || sync.loadError !== null) return null;

  const holdingsMissing = sync.holdingsLatest === null;
  const historyMissing = sync.txnCount === 0;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {holdingsMissing ? (
        <button
          type="button"
          className={`${PILL_CLS} cursor-pointer border-amber-500/50 text-amber-400 transition-colors hover:bg-amber-500/10 focus:outline-none focus:ring-2 focus:ring-blue-400/60`}
          onClick={onUploadHoldings}
        >
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
          Holdings · Missing (click to upload)
        </button>
      ) : (
        <span className={`${PILL_CLS} text-gray-200`}>
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
          Holdings · {fmtAsOf(sync.holdingsLatest ?? '')}
        </span>
      )}
      {historyMissing ? (
        <button
          type="button"
          className={`${PILL_CLS} cursor-pointer border-amber-500/50 text-amber-400 transition-colors hover:bg-amber-500/10 focus:outline-none focus:ring-2 focus:ring-blue-400/60`}
          onClick={onUploadHistory}
        >
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
          History · Missing (click to upload)
        </button>
      ) : (
        <span className={`${PILL_CLS} text-gray-200`}>
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
          History · {sync.txnCount} txns
          {sync.txnLatest !== null ? ` (last ${fmtAsOf(sync.txnLatest)})` : ''}
        </span>
      )}
    </div>
  );
}