// components/csv-import/types.ts
// Shared prop types for the CSV import modal sub-components. All state stays
// lifted in CsvImport.tsx; these are presentational prop contracts only.

import type { RowStatus, StagedRow } from '@/lib/csvImportTypes';

/** A row as rendered in the staging table (grouped or all-rows view). */
export interface ViewRow extends StagedRow {
  _groupCount: number;
  _groupTotal: number;
  /** Flagged if any row in the group still needs a counterpart. */
  _transferFlagged: boolean;
  _transferMixed: boolean;
  _groupFirst: string;
  _groupLast: string;
  _status: RowStatus;
  _groupRows: StagedRow[];
}

export interface DeletionCheck {
  newOnlyNetMinor: number;
  effectiveOpeningMinor: number;
  diffMinor: number;
  deletedCount: number;
  deletedNetMinor: number;
  deletedBeforeStmt: number;
  deletedWithinStmt: number;
  explained: boolean;
}

export interface StagingMetrics {
  netChangeMinor: number;
  csvOpeningMinor: number | null;
  csvClosingMinor: number | null;
  projectedLedgerMinor: number;
  alreadyReconciled: boolean;
}

/** Fixed-position payee hover tooltip (rendered by CsvImport via a portal). */
export interface PayeeTooltipState {
  text: string;
  left: number;
  top: number;
  below: boolean;
}