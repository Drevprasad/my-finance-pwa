/**
 * ITR-2 Section 234C advance-tax quarters — pure statutory bucketing.
 *
 * Every Indian FY (Apr 1 – Mar 31) splits into the five quarters used for
 * advance-tax instalments (s.234C) and ITR-2 estimates:
 *
 *   q1  Apr 1  – Jun 15   ("Up to 15 Jun")
 *   q2  Jun 16 – Sep 15
 *   q3  Sep 16 – Dec 15
 *   q4  Dec 16 – Mar 15   (wraps the New Year)
 *   q5  Mar 16 – Mar 31   (stub window; gains here need no advance tax)
 *
 * No Supabase, no React, no clock reads: YYYY-MM-DD strings only, compared as
 * 'MM-DD' text — the same house pattern as `getAdvanceTaxBucket` in
 * lib/investments/taxEngine.ts (which labels the CG report's instalment
 * buckets); this module is the generic, key-based twin reused by dividend and
 * realized-gain splits.
 */

export type ItrQuarterKey = 'q1' | 'q2' | 'q3' | 'q4' | 'q5';

export interface ItrQuarterDef {
  key: ItrQuarterKey;
  /** Statutory period label within any FY. */
  label: string;
  /** Inclusive MM-DD bounds; q4 wraps the year, so it is not a single range. */
  startMd: string;
  endMd: string;
}

/** Statutory order: q1 → q5. */
export const ITR_QUARTER_ORDER: readonly ItrQuarterKey[] = ['q1', 'q2', 'q3', 'q4', 'q5'];

export const ITR_QUARTERS: readonly ItrQuarterDef[] = [
  { key: 'q1', label: 'Up to 15 Jun', startMd: '04-01', endMd: '06-15' },
  { key: 'q2', label: '16 Jun – 15 Sep', startMd: '06-16', endMd: '09-15' },
  { key: 'q3', label: '16 Sep – 15 Dec', startMd: '09-16', endMd: '12-15' },
  { key: 'q4', label: '16 Dec – 15 Mar', startMd: '12-16', endMd: '03-15' },
  { key: 'q5', label: '16 Mar – 31 Mar', startMd: '03-16', endMd: '03-31' },
];

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 'MM-DD' of a YYYY-MM-DD string, or null when the shape is malformed or the
 * date falls outside any Indian FY window (Apr 1 – Mar 31, string order).
 */
function fiscalMonthDay(isoDate: string): string | null {
  const m = ISO_DATE_RE.exec(String(isoDate ?? '').trim());
  if (m === null) return null;
  const month = Number(m[2]);
  if (!Number.isFinite(month) || month < 1 || month > 12) return null;
  const md = `${m[2]}-${m[3]}`;
  const inFy = (md >= '04-01' && md <= '12-31') || (md >= '01-01' && md <= '03-31');
  return inFy ? md : null;
}

function quarterOfMonthDay(md: string): ItrQuarterKey {
  if (md >= '04-01' && md <= '06-15') return 'q1';
  if (md >= '06-16' && md <= '09-15') return 'q2';
  if (md >= '09-16' && md <= '12-15') return 'q3';
  if (md >= '12-16' || md <= '03-15') return 'q4'; // wraps the New Year
  return 'q5'; // 03-16 .. 03-31
}

/**
 * Statutory 234C quarter for any date inside an Indian FY (Apr 1 – Mar 31).
 * Throws RangeError on malformed dates or dates outside the FY window —
 * callers holding unvalidated rows should use `bucketByItrQuarter`, which
 * skips them instead.
 */
export function getItrQuarter(isoDate: string): ItrQuarterKey {
  const md = fiscalMonthDay(isoDate);
  if (md === null) {
    throw new RangeError(`itrQuarters: not a date inside an Indian FY (Apr–Mar): ${String(isoDate)}`);
  }
  return quarterOfMonthDay(md);
}

export interface ItrQuarterBucket {
  key: ItrQuarterKey;
  count: number;
  totalMinor: number;
}

export interface ItrQuarterSplit {
  /** All five buckets in statutory order; count/total are 0 when nothing falls in. */
  quarters: ItrQuarterBucket[];
  /** Exact sum (paise) of every bucketed item's amount. */
  totalMinor: number;
  /** Items skipped: date malformed or outside any statutory quarter. */
  skipped: number;
}

/**
 * Bucket items into the five statutory quarters, statutory order. `totalMinor`
 * always reconciles to the exact sum of the bucketed items' amounts; items
 * whose date cannot fall in a quarter (malformed / outside Apr–Mar) are
 * skipped and counted in `skipped`.
 */
export function bucketByItrQuarter<T>(
  items: readonly T[],
  getDate: (item: T) => string,
  getAmountMinor: (item: T) => number,
): ItrQuarterSplit {
  const quarters: ItrQuarterBucket[] = ITR_QUARTER_ORDER.map((key) => ({ key, count: 0, totalMinor: 0 }));
  const byKey = new Map<ItrQuarterKey, ItrQuarterBucket>(quarters.map((q) => [q.key, q]));
  let totalMinor = 0;
  let skipped = 0;
  for (const item of items) {
    const md = fiscalMonthDay(getDate(item));
    if (md === null) {
      skipped += 1;
      continue;
    }
    const bucket = byKey.get(quarterOfMonthDay(md)) as ItrQuarterBucket;
    const amount = getAmountMinor(item);
    bucket.count += 1;
    bucket.totalMinor += amount;
    totalMinor += amount;
  }
  return { quarters, totalMinor, skipped };
}