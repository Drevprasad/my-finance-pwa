/**
 * Ledger Calendar engine — pure calendar grouping & daily subtotals.
 *
 * ZERO React, ZERO Supabase, ZERO network. Integer paise only (never float
 * rupee maths). Hydration/timezone-safe: no argument-less `new Date()` and no
 * local-timezone reads — day arithmetic goes through the UTC helpers in
 * lib/dates.ts, and the single Date usage is pinned to UTC (`T00:00:00Z` +
 * getUTCDay) so SSR and CSR always agree.
 */
import type { TxnRow } from '@/lib/types';
import { addDaysISO, endOfMonthISO } from '@/lib/dates';

const pad = (n: number) => String(n).padStart(2, '0');

/** Aggregated activity for one calendar day. All amounts are paise. */
export interface DayBucket {
  /** `YYYY-MM-DD` */
  date: string;
  /** Non-negative paise from kind='income' txns (excludes transfers). */
  incomeMinor: number;
  /** Non-negative paise from kind='expense' txns (excludes transfers). */
  expenseMinor: number;
  /** incomeMinor - expenseMinor (may be negative). */
  netMinor: number;
  /** Non-negative paise from kind='transfer' txns — NOT counted in income/expense/net. */
  transferMinor: number;
  /** Number of kind='transfer' txns on this day. */
  transferCount: number;
  /** All non-voided, non-opening txns dated this day (any kind). */
  txns: TxnRow[];
}

/** One cell of a month calendar grid (7 columns wide). */
export interface CalendarCell {
  /** `YYYY-MM-DD` */
  date: string;
  /** Day-of-month of THIS cell's date (padding cells carry their own date). */
  dayOfMonth: number;
  /** True when the cell belongs to the requested month (false for padding). */
  inMonth: boolean;
  /** Day totals when there is activity, otherwise null. */
  bucket: DayBucket | null;
}

/** Strictly (year, month1to12)-scoped totals over a bucket map. Paise only. */
export interface MonthBucketSummary {
  incomeMinor: number;
  expenseMinor: number;
  netMinor: number;
  transferCount: number;
  /** Days with at least one grouped txn. */
  activeDays: number;
  /** Total txns across matching days. */
  txnCount: number;
}

/**
 * Displayed/sorted magnitude of a txn: the first NON-SYSTEM posting
 * (account type neither 'income' nor 'expense'), falling back to the first
 * posting; absolute paise. Mirrors `getTxnAmount` in app/page.tsx. 0 if there
 * are no postings.
 */
export function txnMagnitudeMinor(txn: TxnRow): number {
  const nonSys = txn.postings.find(
    (p) => p.accounts?.type !== 'income' && p.accounts?.type !== 'expense',
  );
  const p = nonSys ?? txn.postings[0];
  return p ? Math.abs(p.amount_minor) : 0;
}

/**
 * Group txns into per-day buckets. Defensively skips voided txns
 * (`voided_at != null`) and `kind === 'opening'`. income/expense add to their
 * respective paise totals; transfer adds to transferMinor/transferCount only
 * (never touches income/expense/net). Other kinds (reversal, trade, ...) are
 * kept in `txns` but contribute no amount.
 */
export function groupTxnsByDay(txns: TxnRow[]): Map<string, DayBucket> {
  const buckets = new Map<string, DayBucket>();
  for (const txn of txns) {
    if (txn.voided_at != null || txn.kind === 'opening') continue;
    const date = txn.txn_date;
    if (!date) continue;
    let bucket = buckets.get(date);
    if (!bucket) {
      bucket = {
        date,
        incomeMinor: 0,
        expenseMinor: 0,
        netMinor: 0,
        transferMinor: 0,
        transferCount: 0,
        txns: [],
      };
      buckets.set(date, bucket);
    }
    bucket.txns.push(txn);
    const magnitude = txnMagnitudeMinor(txn);
    if (txn.kind === 'income') bucket.incomeMinor += magnitude;
    else if (txn.kind === 'expense') bucket.expenseMinor += magnitude;
    else if (txn.kind === 'transfer') {
      bucket.transferMinor += magnitude;
      bucket.transferCount += 1;
    }
  }
  for (const bucket of buckets.values()) {
    bucket.netMinor = bucket.incomeMinor - bucket.expenseMinor;
  }
  return buckets;
}

/** Buckets sorted by ISO date (string order = chronological). */
export function sortedDayBuckets(
  buckets: Map<string, DayBucket>,
  dir: 'desc' | 'asc' = 'desc',
): DayBucket[] {
  const list = [...buckets.values()];
  list.sort((a, b) => (dir === 'desc' ? (a.date < b.date ? 1 : -1) : a.date < b.date ? -1 : 1));
  return list;
}

/**
 * Month grid padded to whole weeks (35 or 42 cells). `weekStartsOn`:
 * 0 = Sunday, 1 = Monday (default). Weekday is computed in UTC so the grid is
 * identical on server and client regardless of the viewer's timezone.
 */
export function buildMonthGrid(
  year: number,
  month1to12: number,
  buckets: Map<string, DayBucket>,
  weekStartsOn: 0 | 1 = 1,
): CalendarCell[] {
  const firstIso = `${year}-${pad(month1to12)}-01`;
  const lastIso = endOfMonthISO(firstIso);
  const daysInMonth = Number(lastIso.slice(8, 10));
  const firstWeekday = new Date(`${firstIso}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const lead = (firstWeekday - weekStartsOn + 7) % 7;
  const padded = Math.ceil((lead + daysInMonth) / 7) * 7;

  const cells: CalendarCell[] = [];
  let iso = addDaysISO(firstIso, -lead);
  for (let i = 0; i < padded; i++) {
    cells.push({
      date: iso,
      dayOfMonth: Number(iso.slice(8, 10)),
      inMonth: i >= lead && i < lead + daysInMonth,
      bucket: buckets.get(iso) ?? null,
    });
    iso = addDaysISO(iso, 1);
  }
  return cells;
}

/** Totals strictly for `YYYY-MM` of (year, month1to12). Paise only. */
export function summarizeMonthBuckets(
  buckets: Map<string, DayBucket>,
  year: number,
  month1to12: number,
): MonthBucketSummary {
  const prefix = `${year}-${pad(month1to12)}`;
  const summary: MonthBucketSummary = {
    incomeMinor: 0,
    expenseMinor: 0,
    netMinor: 0,
    transferCount: 0,
    activeDays: 0,
    txnCount: 0,
  };
  for (const bucket of buckets.values()) {
    if (!bucket.date.startsWith(prefix)) continue;
    summary.incomeMinor += bucket.incomeMinor;
    summary.expenseMinor += bucket.expenseMinor;
    summary.netMinor += bucket.netMinor;
    summary.transferCount += bucket.transferCount;
    summary.txnCount += bucket.txns.length;
    if (bucket.txns.length > 0) summary.activeDays += 1;
  }
  return summary;
}

/** Safe `YYYY-MM-DD` parser → { year, month (1–12) }, or null on bad input. */
export function parseYearMonth(isoDate: string): { year: number; month: number } | null {
  const m = /^\d{4}-\d{2}-\d{2}$/.exec(isoDate);
  if (!m) return null;
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month };
}