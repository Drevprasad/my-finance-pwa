// components/csv-import/types.ts
// Shared prop types for the CSV import modal sub-components. All state stays
// lifted in CsvImport.tsx; these are presentational prop contracts only.

import type { RowStatus, StagedRow } from '@/lib/csvImportTypes';

/** Triage tab selection (decision 2/4):
 *  - 'review'    — importable rows needing a real category or transfer counterpart
 *  - 'new'       — rows that will actually be imported
 *  - 'merchants' — grouped-by-merchant bulk view
 *  - 'all'       — every staged row */
export type TriageTab = 'review' | 'new' | 'merchants' | 'all';

/** A row as rendered in the staging table (grouped or all-rows view). */
export interface ViewRow extends StagedRow {
  _groupCount: number;
  _groupTotal: number;
  /** Flagged if any row in the group still needs a counterpart. */
  _transferFlagged: boolean;
  /** True when any row in the group needs review (missing category, category
   * literally named "Uncategorised", or an unresolved transfer counterpart).
   * Drives the amber/blue 2px status accent on grouped rows. */
  _needsReview: boolean;
  /** True when the category is missing or literally named "Uncategorised"
   * (amber accent); unresolved-transfer rows get the blue accent instead. */
  _uncategorised: boolean;
  /** True when the user just assigned a category / transfer counterpart to
   * this row in the Needs Review tab; it stays listed there with a green ✓
   * until the tab changes or the workspace resets. */
  _touchedReview: boolean;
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