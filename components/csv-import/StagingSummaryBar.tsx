// components/csv-import/StagingSummaryBar.tsx
// Compact Statement Balance Bar (Opening / Effective Opening / New Net / Closing)
// shown at the right end of the staging toolbar. Presentational — all values
// and state come from props.

'use client';

import { formatINR, formatINRSigned } from '@/lib/money';
import type { CrossCheck } from '@/lib/csvImportTypes';
import type { DeletionCheck, StagingMetrics } from './types';

export interface StagingSummaryBarProps {
  stagingMetrics: StagingMetrics;
  crossCheck: CrossCheck | null;
  deletionCheck: DeletionCheck | null;
  /** True while any rows are skipped (calibrate is disabled then). */
  hasSkippedRows: boolean;
  syncOpeningBalance: boolean;
  onSyncOpeningBalanceChange: (value: boolean) => void;
}

export function StagingSummaryBar({
  stagingMetrics,
  crossCheck,
  deletionCheck,
  hasSkippedRows,
  syncOpeningBalance,
  onSyncOpeningBalanceChange,
}: StagingSummaryBarProps) {
  return (
    <div className="flex flex-wrap items-end gap-x-5 gap-y-2">
      {stagingMetrics.csvOpeningMinor != null && (
        <div>
          <div className="text-[11px] text-gray-400">Opening</div>
          <strong className="tabular text-sm text-gray-200">
            {formatINR(stagingMetrics.csvOpeningMinor)}
          </strong>
        </div>
      )}
      {crossCheck && crossCheck.overlapCount > 0 && deletionCheck ? (
        <>
          <div>
            <div className="text-[11px] text-gray-400">Effective Opening</div>
            <strong
              className="tabular text-sm text-slate-300"
              title="Statement closing balance minus the net of the new (non-overlapping) rows — matches the rows that will actually be committed"
            >
              {formatINR(deletionCheck.effectiveOpeningMinor)}
            </strong>
          </div>
          <div>
            <div className="text-[11px] text-gray-400">New Net</div>
            <strong
              className={`tabular text-sm ${
                deletionCheck.newOnlyNetMinor < 0 ? 'text-red-400' : 'text-emerald-400'
              }`}
              title="Net of the rows that will be committed (overlaps and un-restored deleted rows excluded)"
            >
              {formatINRSigned(deletionCheck.newOnlyNetMinor)}
            </strong>
          </div>
        </>
      ) : null}
      <div>
        <div className="text-[11px] text-gray-400">Net</div>
        <strong
          className={`tabular text-sm ${
            stagingMetrics.netChangeMinor < 0 ? 'text-red-400' : 'text-emerald-400'
          }`}
        >
          {formatINRSigned(stagingMetrics.netChangeMinor)}
        </strong>
      </div>
      {stagingMetrics.csvClosingMinor != null && (
        <div>
          <div className="text-[11px] text-gray-400">Closing Bal</div>
          <strong className="tabular text-sm text-emerald-400">
            {formatINR(stagingMetrics.csvClosingMinor)}
          </strong>
        </div>
      )}
      {stagingMetrics.csvOpeningMinor != null && (
        <label
          className={`flex min-h-10 items-center gap-1.5 rounded border border-gray-700 bg-gray-900 px-2.5 text-[11px] text-gray-300 ${
            hasSkippedRows ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
          }`}
          title={
            hasSkippedRows
              ? 'Disabled while rows are skipped — calibrating would hide the balance difference the skipped rows create'
              : crossCheck
                ? crossCheck.verified === true
                  ? 'Auto-checked against the ledger — the opening balance matches'
                  : 'Could not be verified against the ledger automatically — review before committing'
                : undefined
          }
        >
          <input
            type="checkbox"
            disabled={hasSkippedRows}
            checked={syncOpeningBalance}
            onChange={e => onSyncOpeningBalanceChange(e.target.checked)}
            className="rounded border-gray-600 bg-gray-950 text-blue-500"
          />
          <span>Calibrate Opening Bal</span>
        </label>
      )}
    </div>
  );
}