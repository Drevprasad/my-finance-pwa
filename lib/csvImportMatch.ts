// lib/csvImportMatch.ts
// Pure matching / classification helpers for the CSV import flow, extracted
// from components/CsvImport.tsx. No React, no side effects.

import type { CategoryRow } from '@/lib/types';
import {
  BALANCE_TOLERANCE_MINOR,
  type Acc,
  type CrossCheck,
  type LedgerCtx,
  type StagedRow,
} from '@/lib/csvImportTypes';

/** A Transfer row still needs a counterpart the user has explicitly confirmed.
 *  Card-payment rows are no longer exempt: when the counterpart is
 *  ambiguous (0 or 2+ candidate accounts) _transferChosen stays false and
 *  the user must pick, like any other transfer. */
export const transferNeedsCounterpart = (r: StagedRow): boolean =>
  r.kind === 'transfer' && !r._transferChosen;

/** Group key shared by the Unique Merchants memo and group-wide edits. */
export const groupKeyOf = (r: StagedRow): string => {
  const rKind = r.kind ?? (r.amount_minor < 0 ? 'expense' : 'income');
  return `${(r.rule_key || r.payee || r.narration).trim().toUpperCase()}|${rKind}`;
};

/** True when a group's transfer rows disagree on the counterpart account.
 *  Card-payment rows are excluded: they keep their default by design. */
export const groupTransferMixed = (rows: StagedRow[]): boolean => {
  const t = rows.filter(r => r.kind === 'transfer' && !r.is_card_payment);
  if (t.length < 2) return false;
  return (
    new Set(t.map(r => (r.transfer_account_id != null ? String(r.transfer_account_id) : null)))
      .size > 1
  );
};

/** Classify the upload and run the opening/closing cross-check (pure). */
export function classifyCrossCheck(
  ledger: LedgerCtx,
  stmtStart: string,
  stmtEnd: string,
  stmtOpeningMinor: number | null,
  stmtClosingMinor: number | null,
  hasBalCol: boolean,
): CrossCheck {
  const ledgerOpeningMinor = ledger.openingMinor ?? 0;
  const overlapCount = ledger.txns.filter(
    t => t.date >= stmtStart && t.date <= stmtEnd,
  ).length;
  const base = {
    stmtStart,
    stmtEnd,
    overlapCount,
    verified: null as boolean | null,
    diffMinor: null as number | null,
    compareLedgerMinor: null as number | null,
    compareStmtMinor: null as number | null,
    ledgerOpeningMinor,
    ledgerStart: ledger.earliestDate,
  };

  // Case A — fresh account: nothing in the ledger yet.
  if (ledger.txCount === 0 && ledgerOpeningMinor === 0) {
    return { ...base, case: 'A', verified: hasBalCol };
  }

  // Case D — non-empty account but no running-balance column: cannot verify.
  if (!hasBalCol || stmtOpeningMinor == null) {
    return { ...base, case: 'D' };
  }

  // Case B — statement starts on/after the earliest ledger transaction.
  if (stmtStart >= (ledger.earliestDate ?? '')) {
    const ledgerBeforeStart =
      ledgerOpeningMinor +
      ledger.txns.filter(t => t.date < stmtStart).reduce((a, t) => a + t.minor, 0);
    const diffMinor = ledgerBeforeStart - stmtOpeningMinor;
    return {
      ...base,
      case: 'B',
      diffMinor,
      compareLedgerMinor: ledgerBeforeStart,
      compareStmtMinor: stmtOpeningMinor,
      verified: Math.abs(diffMinor) <= BALANCE_TOLERANCE_MINOR,
    };
  }

  // Case C — older backfill: statement starts before the earliest ledger txn.
  let expectedClosing: number;
  if (stmtEnd < ledger.earliestDate!) {
    // Statement ends before the ledger starts → the ledger opening balance
    // should already equal the statement's closing balance.
    expectedClosing = ledgerOpeningMinor;
  } else {
    // Overlapping backfill → ledger opening + postings through stmtEnd
    // should equal the statement's closing balance.
    expectedClosing =
      ledgerOpeningMinor +
      ledger.txns
        .filter(t => t.date <= stmtEnd)
        .reduce((a, t) => a + t.minor, 0);
  }
  const diffMinor =
    expectedClosing - (stmtClosingMinor ?? expectedClosing);
  return {
    ...base,
    case: 'C',
    diffMinor,
    compareLedgerMinor: expectedClosing,
    compareStmtMinor: stmtClosingMinor,
    verified: Math.abs(diffMinor) <= BALANCE_TOLERANCE_MINOR,
  };
}

/** Default state of the Calibrate Opening Bal checkbox per case. */
export function defaultCalibrateFor(c: CrossCheck): boolean {
  if (c.case === 'A' || c.case === 'C') return c.verified === true;
  return false; // B (always) and D
}

/** Brokerage keywords that identify a transfer row on their own (no account match needed). */
export const isBrokerageKeyword = (upperNarr: string, upperPayee: string, upperKey: string): boolean =>
  upperKey === 'ZERODHA' ||
  upperKey.startsWith('ZERODHA') ||
  upperPayee.startsWith('ZERODHA') ||
  upperNarr.includes('ZERODHA BROKING') ||
  upperNarr.includes('UPI/ZERODHA');

/** Picks the investment account whose name matches the brokerage row.
 *  A name word of 4+ letters must appear as a whole word (case-insensitive, word
 *  boundaries) in the narration/payee/rule key — plain substring matches are not
 *  enough. Longest matching word wins; a tie leaves the row unrouted. */
export const matchBrokerAccount = (
  investmentAccs: Acc[],
  upperNarr: string,
  upperPayee: string,
  upperKey: string,
): number | null => {
  let bestId: number | null = null;
  let bestLen = 0;
  for (const a of investmentAccs) {
    const words = a.name
      .trim()
      .split(/\s+/)
      .filter(w => w.replace(/[^A-Za-z]/g, '').length >= 4);
    const hitLen = words.reduce(
      (max, w) =>
        new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(
          `${upperNarr} ${upperPayee} ${upperKey}`,
        )
          ? Math.max(max, w.length)
          : max,
      0,
    );
    if (hitLen === 0) continue;
    if (hitLen > bestLen) {
      bestLen = hitLen;
      bestId = a.id;
    } else if (hitLen === bestLen) {
      // Two accounts match on words of equal length — do not guess.
      bestId = null;
      bestLen = hitLen;
    }
  }
  return bestId;
};

export const pickDefaultCat = (cats: CategoryRow[], kind: 'expense' | 'income'): number | null =>
  cats.find(
    c => c.kind === kind && /^(uncategori[sz]ed|general income|other income)$/i.test(c.name.trim()),
  )?.id ??
  cats.find(c => c.kind === kind)?.id ??
  null;

/**
 * Matches a pipe-delimited category hint (e.g. "groceries|supermarket|food")
 * against the user's actual active categories in Supabase.
 */
export function matchCategoryFromHint(
  cats: CategoryRow[],
  kind: 'expense' | 'income',
  hint: string | null | undefined,
): number | null {
  if (!hint) return null;
  const keywords = hint
    .toLowerCase()
    .split('|')
    .map(k => k.trim())
    .filter(Boolean);

  const kindCats = cats.filter(c => c.kind === kind);
  for (const kw of keywords) {
    const exactOrPartial = kindCats.find(c => c.name.toLowerCase().includes(kw));
    if (exactOrPartial) return exactOrPartial.id;
  }
  return null;
}