// lib/csvImportRowStatus.ts
// Fingerprint + row-status helpers for the CSV import flow, extracted from
// components/CsvImport.tsx. Pure functions only — no React, no side effects.

import type { CanonicalRow } from '@/lib/csv';
import { type RowStatus, type StagedRow } from '@/lib/csvImportTypes';

/** Same shape as import_statement's v_seq_key: txn_date | amount_minor | ref,
 *  falling back to the first 48 characters of the narration (upper-cased).
 *  Frontend-only mirror — the SQL hash itself is never recomputed. */
export const fingerprintTail = (ref: string | null | undefined, narration: string): string => {
  const trimmedRef = (ref ?? '').trim();
  const narr = (narration ?? '').trim().replace(/\s+/g, ' ');
  return trimmedRef || narr.toUpperCase().slice(0, 48);
};

export const stagedFingerprint = (r: Pick<CanonicalRow, 'txn_date' | 'amount_minor' | 'ref' | 'narration'>): string =>
  `${r.txn_date}|${r.amount_minor}|${fingerprintTail(r.ref, r.narration ?? '')}`;

export const bumpCount = (map: Map<string, number>, key: string): void => {
  map.set(key, (map.get(key) ?? 0) + 1);
};

/** Classify every staged row against the ledger (1-to-1 on fingerprints).
 *  overlap = matches an active row · deleted = matches a voided row or a
 *  previously ×-dismissed fingerprint · new = neither. */
export function classifyRowStatuses(
  rows: StagedRow[],
  activeFps: string[],
  deletedFps: string[],
  memoryFps: Set<string>,
): Record<string, RowStatus> {
  const active = new Map<string, number>();
  const deleted = new Map<string, number>();
  for (const k of activeFps) bumpCount(active, k);
  for (const k of deletedFps) bumpCount(deleted, k);

  const out: Record<string, RowStatus> = {};
  for (const r of rows) {
    const fp = stagedFingerprint(r);
    const activeHits = active.get(fp) ?? 0;
    if (activeHits > 0) {
      active.set(fp, activeHits - 1);
      out[r._uid] = 'overlap';
      continue;
    }
    const deletedHits = deleted.get(fp) ?? 0;
    if (deletedHits > 0) {
      deleted.set(fp, deletedHits - 1);
      out[r._uid] = 'deleted';
      continue;
    }
    out[r._uid] = memoryFps.has(fp) ? 'deleted' : 'new';
  }
  return out;
}

export const getRowKey = (r: CanonicalRow, idx: number): string =>
  r.row_no != null
    ? `r:${r.row_no}|${r.txn_date}|${r.amount_minor}`
    : `i:${idx}|${r.txn_date}|${r.amount_minor}|${r.narration.slice(0, 24)}`;