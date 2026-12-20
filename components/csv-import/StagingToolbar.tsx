// components/csv-import/StagingToolbar.tsx
// Triage tab bar (Needs Review / New / Merchants / All) plus overlap, deleted
// and unresolved-transfer chips and the search box. Presentational — all state
// stays lifted in CsvImport.tsx. The reconciliation health drawer (formerly the
// compact summary bar inside this toolbar) lives in the sticky top bar now.

'use client';

import type { CrossCheck } from '@/lib/csvImportTypes';
import type { TriageTab } from './types';

export interface StagingToolbarProps {
  tab: TriageTab;
  reviewCount: number;
  newCount: number;
  merchantCount: number;
  allCount: number;
  onTabChange: (tab: TriageTab) => void;
  overlapRowCount: number;
  hideOverlaps: boolean;
  onToggleHideOverlaps: () => void;
  searchFilter: string;
  onSearchChange: (value: string) => void;
  crossCheck: CrossCheck | null;
  deletedRowCount: number;
  hideDeleted: boolean;
  onToggleHideDeleted: () => void;
  restoredDeletedCount: number;
  onlyUnresolvedTransfers: boolean;
  unconfirmedTransferCount: number;
  onShowAllTransfers: () => void;
  onToggleOnlyUnresolvedTransfers: () => void;
  gpayBusy: boolean;
  gpayStatus: string | null;
  stagedCount: number;
  onEnrichGPayFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onDownloadCsv: () => void;
}

const TAB_LABELS: Record<TriageTab, string> = {
  review: 'Needs Review',
  new: 'New',
  merchants: 'Merchants',
  all: 'All',
};

export function StagingToolbar(props: StagingToolbarProps) {
  const {
    tab,
    reviewCount,
    newCount,
    merchantCount,
    allCount,
    onTabChange,
    overlapRowCount,
    hideOverlaps,
    onToggleHideOverlaps,
    searchFilter,
    onSearchChange,
    crossCheck,
    deletedRowCount,
    hideDeleted,
    onToggleHideDeleted,
    restoredDeletedCount,
    onlyUnresolvedTransfers,
    unconfirmedTransferCount,
    onShowAllTransfers,
    onToggleOnlyUnresolvedTransfers,
    gpayBusy,
    gpayStatus,
    stagedCount,
    onEnrichGPayFile,
    onDownloadCsv,
  } = props;

  const tabCounts: Record<TriageTab, number> = {
    review: reviewCount,
    new: newCount,
    merchants: merchantCount,
    all: allCount,
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 bg-gray-950/60 px-4 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {/* Triage tabs — Needs Review leads (exception-first workflow) */}
        <div className="inline-flex rounded-lg border border-gray-700 bg-gray-900 p-0.5" role="tablist">
          {(Object.keys(TAB_LABELS) as TriageTab[]).map(key => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              title={
                key === 'review'
                  ? 'Importable rows missing a real category or needing a transfer counterpart'
                  : key === 'new'
                    ? 'Rows that will actually be imported'
                    : key === 'merchants'
                      ? 'Group by merchant for bulk editing'
                      : 'Every staged row'
              }
              onClick={() => {
                onTabChange(key);
              }}
              className={`min-h-10 rounded-md px-3 text-xs font-medium transition focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                tab === key
                  ? key === 'review'
                    ? 'bg-amber-600 text-white'
                    : 'bg-blue-600 text-white'
                  : key === 'review'
                    ? 'text-amber-400 hover:text-amber-200'
                    : 'text-gray-400 hover:text-white'
              }`}
            >
              {TAB_LABELS[key]} ({tabCounts[key]})
            </button>
          ))}
        </div>

        {overlapRowCount > 0 ? (
          <button
            type="button"
            onClick={onToggleHideOverlaps}
            title={
              hideOverlaps
                ? 'Show the overlapping rows (they are skipped on commit)'
                : 'Hide the overlapping rows from the review'
            }
            className="min-h-10 rounded-md border border-slate-600/60 bg-slate-800/60 px-3 text-xs text-slate-300 transition hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
          >
            {hideOverlaps ? 'Show' : 'Hide'} overlapping ({overlapRowCount})
          </button>
        ) : null}

        <input
          type="search"
          value={searchFilter}
          onChange={e => onSearchChange(e.target.value)}
          placeholder="Filter payee, remarks, or notes…"
          className="min-h-10 w-48 rounded-lg border border-gray-700 bg-gray-900 px-2.5 text-xs text-white placeholder:text-gray-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
        />
        {crossCheck && crossCheck.overlapCount > 0 ? (
          <span
            title="Existing ledger transactions inside the uploaded file's date range — import_statement skips duplicates on commit"
            className="inline-block max-w-[22rem] truncate rounded-full border border-sky-700/60 bg-sky-950/40 px-2.5 py-1 text-[11px] text-sky-300"
          >
            Overlaps {crossCheck.overlapCount} existing txn(s) — duplicates skipped on
            commit
          </span>
        ) : null}
        {deletedRowCount > 0 ? (
          <span
            title={
              'Rows this account previously deleted (voided) or that you dismissed with × before — excluded from this import unless restored'
            }
            className="inline-block max-w-[22rem] truncate rounded-full border border-rose-700/60 bg-rose-950/40 px-2.5 py-1 text-[11px] text-rose-200"
          >
            {deletedRowCount} previously deleted record(s) detected — excluded by default
          </span>
        ) : null}
        {deletedRowCount > 0 ? (
          <button
            type="button"
            onClick={onToggleHideDeleted}
            className="min-h-10 cursor-pointer rounded-full border border-rose-600/60 bg-rose-950/40 px-3 text-xs text-rose-300 transition hover:bg-rose-950/60 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
          >
            {hideDeleted ? 'Show deleted' : 'Hide deleted'}
          </button>
        ) : null}
        {restoredDeletedCount > 0 ? (
          <span className="inline-block max-w-[22rem] truncate rounded-full border border-rose-500 bg-rose-900/50 px-2.5 py-1 text-[11px] text-rose-100">
            {restoredDeletedCount} restored row(s) will be committed
          </span>
        ) : null}
        {onlyUnresolvedTransfers ? (
          <button
            type="button"
            onClick={onShowAllTransfers}
            title="Show all rows again"
            className="min-h-10 cursor-pointer rounded-full border border-amber-600/60 bg-amber-950/40 px-3 text-xs text-amber-300 transition hover:bg-amber-950/60 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
          >
            Showing unresolved transfers · Show all
          </button>
        ) : null}
        {unconfirmedTransferCount > 0 ? (
          <button
            type="button"
            title={
              onlyUnresolvedTransfers
                ? 'Click to show all rows'
                : 'Click to show only unresolved transfers'
            }
            onClick={onToggleOnlyUnresolvedTransfers}
            className="inline-flex min-h-10 cursor-pointer items-center rounded px-2 text-xs text-amber-400 underline-offset-2 transition hover:bg-amber-950/40 hover:underline focus:outline-none focus:ring-2 focus:ring-blue-400/60"
          >
            {unconfirmedTransferCount} transfer row(s) need a counterpart account
          </button>
        ) : null}
      </div>

      {/* File-level actions: GPay PDF enrichment + Download Cleaned CSV */}
      <div className="flex flex-wrap items-center gap-2">
        <label
          className={`${btnClass(gpayBusy || stagedCount === 0)} ${
            gpayBusy || stagedCount === 0 ? 'opacity-60' : ''
          }`}
          title="Enrich staged payees from a Google Pay Transaction Statement PDF"
        >
          <input
            type="file"
            accept=".pdf,application/pdf"
            className="sr-only"
            disabled={gpayBusy || stagedCount === 0}
            onChange={e => onEnrichGPayFile(e)}
          />
          {gpayBusy ? 'Reading GPay PDF…' : 'Enrich with GPay PDF'}
        </label>
        {gpayStatus ? (
          <span className="rounded-full border border-emerald-700 bg-emerald-950/50 px-2 py-0.5 text-xs text-emerald-300">
            {gpayStatus}
          </span>
        ) : null}
        <button type="button" onClick={onDownloadCsv} className={btnClass(false)}>
          Download Cleaned CSV
        </button>
      </div>
    </div>
  );
}

const btnClass = (dimmed: boolean) =>
  `inline-flex min-h-10 cursor-pointer items-center rounded-lg border border-gray-700 bg-gray-900 px-3 text-xs text-gray-200 transition hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
    dimmed ? 'opacity-60' : ''
  }`;