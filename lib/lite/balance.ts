import type { LiteEntryRow, LiteKind } from './types';

/** Selected month as "YYYY-MM". */
export function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

/** Shift a "YYYY-MM" month by `delta` months (UTC-based, DST-safe). */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** e.g. "Feb 2025" */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
}

/** Signed cash effect of an entry (paise). */
export function signedAmount(kind: LiteKind, amountMinor: number): number {
  return kind === 'received' ? amountMinor : -amountMinor;
}

/**
 * Opening (carry-forward) balance: all-time Received minus Spent for
 * entries strictly before the 1st of `month`. Comparing the "YYYY-MM"
 * prefix of entry_date is a strict string comparison against `month`,
 * which is exactly "date < month-01".
 */
export function openingBalance(entries: LiteEntryRow[], month: string): number {
  return entries.reduce(
    (sum, e) => (e.entry_date.slice(0, 7) < month ? sum + signedAmount(e.kind, e.amount_minor) : sum),
    0,
  );
}

/** Received / Spent totals scoped to `month` (paise). */
export function monthTotals(entries: LiteEntryRow[], month: string): { received: number; spent: number } {
  let received = 0;
  let spent = 0;
  for (const e of entries) {
    if (e.entry_date.slice(0, 7) !== month) continue;
    if (e.kind === 'received') received += e.amount_minor;
    else spent += e.amount_minor;
  }
  return { received, spent };
}

/** Remaining = openingBalance + monthReceived - monthSpent. */
export function remainingBalance(entries: LiteEntryRow[], month: string): number {
  const { received, spent } = monthTotals(entries, month);
  return openingBalance(entries, month) + received - spent;
}
