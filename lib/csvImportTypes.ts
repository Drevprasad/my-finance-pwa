// lib/csvImportTypes.ts
// Shared types for the CSV import flow, extracted from components/CsvImport.tsx.
// Pure type/constant definitions only — no React, no side effects.

import type { CanonicalRow } from '@/lib/csv';

export interface Acc {
  id: number;
  name: string;
  type: string;
  subtype: string;
  balance_minor: number;
}

export interface StagedRow extends CanonicalRow {
  _uid: string;
  /** True when the transfer counterpart is real: auto-routed to the investment
   *  account, kept for an ICICI card-payment row, or explicitly chosen/persisted. */
  _transferChosen: boolean;
}

/** One staged row's relationship to the target account's ledger. */
export type RowStatus = 'new' | 'overlap' | 'deleted';

export type RowOverride = Partial<
  Pick<StagedRow, 'payee' | 'category_id' | 'kind' | 'transfer_account_id' | 'notes'>
>;

/** Opening/closing cross-check tolerance: ₹0.01 = 1 paise. */
export const BALANCE_TOLERANCE_MINOR = 1;

/** Read-only ledger facts for the target account, fetched when a file is loaded. */
export interface LedgerCtx {
  /** Existing non-opening transactions on this account. */
  txCount: number;
  earliestDate: string | null;
  latestDate: string | null;
  /** Existing opening-balance posting amount (signed) + its date, when present. */
  openingMinor: number | null;
  openingDate: string | null;
  /** Every non-opening posting on this account (its own leg only). */
  txns: { date: string; minor: number }[];
  /** Fingerprints of active non-opening postings (1 entry per posting). */
  activeFps: string[];
  /** Fingerprints of soft-deleted (voided_at IS NOT NULL) postings. */
  deletedFps: string[];
  /** Deleted postings' own-leg dates/amounts/fingerprints, for the balance
   *  cross-check note. The same record can be voided more than once, so callers
   *  must dedupe by fingerprint before summing the net. */
  deletedTxns: { date: string; minor: number; fp: string }[];
}

/** Classification of the uploaded statement against the ledger context.
 *  A = fresh account · B = newer/overlapping · C = older backfill · D = unverifiable. */
export interface CrossCheck {
  case: 'A' | 'B' | 'C' | 'D';
  stmtStart: string;
  stmtEnd: string;
  overlapCount: number;
  /** true = opening/closing verified within ₹0.01, false = mismatch/gap, null = cannot verify. */
  verified: boolean | null;
  /** compareLedger − compareStmt, when a comparison was possible. */
  diffMinor: number | null;
  /** The two values compared, for the amber messages. */
  compareLedgerMinor: number | null;
  compareStmtMinor: number | null;
  ledgerOpeningMinor: number;
  ledgerStart: string | null;
}

export interface CardSetting {
  id: number;
  statement_day: number | null;
  due_day: number | null;
  credit_limit_minor: number | null;
}