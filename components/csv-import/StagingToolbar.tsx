// components/csv-import/StagingToolbar.tsx
// Staging toolbar: view-mode toggle, overlap/deleted chips, search box, and the
// Compact Statement Balance Bar. Presentational — all state stays lifted in
// CsvImport.tsx.

'use client';

import type { CrossCheck } from '@/lib/csvImportTypes';
import { StagingSummaryBar, type StagingSummaryBarProps } from './StagingSummaryBar';

export interface StagingToolbarProps extends StagingSummaryBarProps {
  viewMode: 'all' | 'grouped';
  groupedCount: number;
  activeCount: number;
  overlapRowCount: number;
  hideOverlaps: boolean;
  searchFilter: string;
  crossCheck: CrossCheck | null;
  deletedRowCount: number;
  hideDeleted: boolean;
  restoredDeletedCount: number;
  onlyUnresolvedTransfers: boolean;
  onViewModeChange: (mode: 'all' | 'grouped') => void;
  onToggleHideOverlaps: () => void;
  onSearchChange: (value: string) => void;
  onToggleHideDeleted: () => void;
  onShowAllTransfers: () => void;
}

export function StagingToolbar(props: StagingToolbarProps) {
  const {
    viewMode,
    groupedCount,
    activeCount,
    overlapRowCount,
    hideOverlaps,
    searchFilter,
    crossCheck,
    deletedRowCount,
    hideDeleted,
    restoredDeletedCount,
    onlyUnresolvedTransfers,
    onViewModeChange,
    onToggleHideOverlaps,
    onSearchChange,
    onToggleHideDeleted,
    onShowAllTransfers,
    ...summaryProps
  } = props;

  return (
    // Toolbar: View Mode Toggle + Search + Statement Balance Summary
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 bg-gray-950/60 px-4 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-gray-700 bg-gray-900 p-0.5">
          <button
            type="button"
            onClick={() => onViewModeChange('grouped')}
            className={`rounded-md px-3 py-1 text-xs font-medium transition ${
              viewMode === 'grouped'
                ? 'bg-blue-600 text-white'
                : 'text-gray-400 hover:text-white'
            }`}
          >
            Unique Merchants ({groupedCount})
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange('all')}
            className={`rounded-md px-3 py-1 text-xs font-medium transition ${
              viewMode === 'all'
                ? 'bg-blue-600 text-white'
                : 'text-gray-400 hover:text-white'
            }`}
          >
            All Rows ({activeCount})
          </button>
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
            className="rounded-md border border-slate-600/60 bg-slate-800/60 px-2.5 py-1 text-xs text-slate-300 transition hover:bg-slate-800"
          >
            {hideOverlaps ? 'Show' : 'Hide'} overlapping ({overlapRowCount})
          </button>
        ) : null}

        <input
          type="search"
          value={searchFilter}
          onChange={e => onSearchChange(e.target.value)}
          placeholder="Filter payee, remarks, or notes…"
          className="w-48 rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
        />
        {crossCheck && crossCheck.overlapCount > 0 ? (
          <span
            title="Existing ledger transactions inside the uploaded file's date range — import_statement skips duplicates on commit"
            className="rounded-full border border-sky-700/60 bg-sky-950/40 px-2.5 py-1 text-[11px] text-sky-300"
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
            className="rounded-full border border-rose-700/60 bg-rose-950/40 px-2.5 py-1 text-[11px] text-rose-200"
          >
            {deletedRowCount} previously deleted record(s) detected — excluded by default
          </span>
        ) : null}
        {deletedRowCount > 0 ? (
          <button
            type="button"
            onClick={onToggleHideDeleted}
            className="cursor-pointer rounded-full border border-rose-600/60 bg-rose-950/40 px-2.5 py-1 text-xs text-rose-300 transition hover:bg-rose-950/60"
          >
            {hideDeleted ? 'Show deleted' : 'Hide deleted'}
          </button>
        ) : null}
        {restoredDeletedCount > 0 ? (
          <span className="rounded-full border border-rose-500 bg-rose-900/50 px-2.5 py-1 text-[11px] text-rose-100">
            {restoredDeletedCount} restored row(s) will be committed
          </span>
        ) : null}
        {onlyUnresolvedTransfers ? (
          <button
            type="button"
            onClick={onShowAllTransfers}
            title="Show all rows again"
            className="cursor-pointer rounded-full border border-amber-600/60 bg-amber-950/40 px-2.5 py-1 text-xs text-amber-300 transition hover:bg-amber-950/60"
          >
            Showing unresolved transfers · Show all
          </button>
        ) : null}
      </div>

      {/* Compact Statement Balance Bar */}
      <StagingSummaryBar {...summaryProps} crossCheck={crossCheck} />
    </div>
  );
}