/**
 * Dividend backfill — PURE classification helpers for
 * app/api/investments/dividends/sync/route.ts. No Supabase, no I/O: the route
 * fetches holdings + transactions + Yahoo events; this module decides what
 * may be inserted. Client components import the TYPES only (`import type`).
 *
 * Rules (spec 2026-12):
 * - Backward replay per (owner, instrument_key): start at holding.units and
 *   walk transactions with txn_date >= exDate in REVERSE date order —
 *   buy/sip subtract units, sell adds units, dividend/expense are unit
 *   neutral. bonus/split/demerger_in/demerger_out/switch rows in the window
 *   change units in ways replay cannot reverse -> needs_review.
 * - A Yahoo split dated ON/AFTER the ex-date -> needs_review (the ex-date
 *   holding is pre-split while the payout is per pre-split share).
 * - A buy/sell inside the window with null units -> needs_review.
 * - unitsAtExDate <= 1e-6 -> skip silently (not held on the ex-date).
 * - Total paise rounds ONCE at the end: Math.round(units * dps * 100).
 *   Fractional DPS (e.g. NATCOPHARM 1.487784) must NOT be pre-rounded:
 *   10 units -> 1488 paise, never 1490.
 * - ±10 calendar days, date-only dedupe against existing txn_type='dividend'
 *   rows for the same (owner, instrument_key) -> skipped_existing (VR
 *   uploads the same cash payout under its own dedup_hash).
 * - dedup_hash = fnv1a('yahoo_div|owner|instrumentKey|exDate') + '#' + idx.
 *   The base EXCLUDES dps and units; idx orders same-day events by amount
 *   ascending, so re-syncs are deterministic and idempotent.
 */
import { addDaysISO } from '@/lib/dates';
import { fnv1a } from './vrExcelParser';

/** One Yahoo dividend event (see lib/investments/livePrices.ts). */
export interface DividendSyncEvent {
  /** Ex-date, YYYY-MM-DD (IST). */
  exDate: string;
  /** Dividend per share, FULL-precision rupees — never pre-rounded. */
  dps: number;
}

export interface DividendSyncSplit {
  date: string;
  ratio: string;
}

export interface DividendSyncHolding {
  portfolioOwner: string;
  instrumentKey: string;
  name: string;
  /** Current holding units — the replay starts here and walks backward. */
  units: number;
}

/** The subset of an investment_transactions row the replay needs. */
export interface DividendSyncTxn {
  txnDate: string;
  txnType: string;
  units: number | null;
}

export type NeedsReviewReason = 'yahoo_split' | 'db_corporate_action' | 'missing_units';

/** A dividend row the route may insert (preview shows it; apply upserts it). */
export interface EligibleDividendRow {
  dedupHash: string;
  portfolioOwner: string;
  instrumentKey: string;
  name: string;
  /** Yahoo symbol the events came from (display only). */
  symbol: string | null;
  exDate: string;
  dps: number;
  unitsAtExDate: number;
  /** Positive paise, rounded once from units * dps * 100. */
  amountMinor: number;
}

export interface SkippedExistingRow {
  portfolioOwner: string;
  instrumentKey: string;
  name: string;
  exDate: string;
  dps: number;
  amountMinor: number;
  /** txn_date of the existing dividend row that matched within ±10 days. */
  matchedTxnDate: string;
}

export interface NeedsReviewRow {
  portfolioOwner: string;
  instrumentKey: string;
  name: string;
  exDate: string;
  dps: number;
  reason: NeedsReviewReason;
}

/** Date-only dedupe window around the ex-date, in calendar days. */
export const DEDUP_WINDOW_DAYS = 10;

/** txn_types whose unit changes backward replay cannot reverse. */
const UNREPLAYABLE_TYPES = new Set(['bonus', 'split', 'demerger_in', 'demerger_out', 'switch']);
/** txn_types with no unit effect at all. */
const NEUTRAL_TYPES = new Set(['dividend', 'expense']);

export interface ReplayOutcome {
  unitsAtExDate: number;
  /** A unit-changing corporate action exists on/after the ex-date. */
  corporateAction: boolean;
  /** A buy/sell inside the window has null units. */
  missingUnits: boolean;
}

/**
 * Walk transactions on/after exDate BACKWARD from currentUnits to estimate
 * the units held on the ex-date. Sort is date-descending and stable, so
 * same-day rows keep input order (their +/- effects commute anyway).
 * Unknown txn_types are treated like corporate actions (defensive — the DB
 * CHECK constrains the set, but a future type must not silently replay).
 */
export function replayUnitsAtExDate(
  currentUnits: number,
  txns: readonly DividendSyncTxn[],
  exDate: string,
): ReplayOutcome {
  let units = currentUnits;
  let corporateAction = false;
  let missingUnits = false;
  const inWindow = txns.filter((t) => t.txnDate >= exDate);
  inWindow.sort((a, b) => (a.txnDate < b.txnDate ? 1 : a.txnDate > b.txnDate ? -1 : 0));
  for (const t of inWindow) {
    if (UNREPLAYABLE_TYPES.has(t.txnType)) {
      corporateAction = true;
      continue;
    }
    if (NEUTRAL_TYPES.has(t.txnType)) continue;
    if (t.txnType === 'buy' || t.txnType === 'sip') {
      if (t.units == null) {
        missingUnits = true;
        continue;
      }
      units -= t.units;
    } else if (t.txnType === 'sell') {
      if (t.units == null) {
        missingUnits = true;
        continue;
      }
      units += t.units;
    } else {
      corporateAction = true;
    }
  }
  return { unitsAtExDate: units, corporateAction, missingUnits };
}

/** Deterministic dedup base for one (owner, instrument, ex-date) group. */
export function yahooDivDedupHash(owner: string, instrumentKey: string, exDate: string): string {
  return fnv1a(`yahoo_div|${owner}|${instrumentKey}|${exDate}`);
}

/**
 * Closest existing dividend txn_date within [exDate - 10d, exDate + 10d]
 * (calendar days, date-only), or null. Same payout VR already recorded.
 */
export function findExistingDividendMatch(
  existingDates: readonly string[],
  exDate: string,
): string | null {
  const lo = addDaysISO(exDate, -DEDUP_WINDOW_DAYS);
  const hi = addDaysISO(exDate, DEDUP_WINDOW_DAYS);
  let best: string | null = null;
  for (const d of existingDates) {
    if (d >= lo && d <= hi && (best === null || d < best)) best = d;
  }
  return best;
}

export interface ClassifyDividendsInput {
  holding: DividendSyncHolding;
  symbol: string | null;
  events: {
    dividends: readonly DividendSyncEvent[];
    splits: readonly DividendSyncSplit[];
  };
  /** ALL transactions for this (owner, instrument_key), any date. */
  ownerTxns: readonly DividendSyncTxn[];
  /** txn_date of every existing txn_type='dividend' row for this pair. */
  existingDividendDates: readonly string[];
}

export interface ClassifyDividendsResult {
  eligible: EligibleDividendRow[];
  skippedExisting: SkippedExistingRow[];
  needsReview: NeedsReviewRow[];
}

/**
 * Classify one holding's Yahoo dividend events into insert-eligible,
 * already-covered, and needs-human-review buckets. Deterministic: events are
 * processed ex-date asc, amount asc, so the same-day '#' idx is stable.
 */
export function classifyDividends(input: ClassifyDividendsInput): ClassifyDividendsResult {
  const eligible: EligibleDividendRow[] = [];
  const skippedExisting: SkippedExistingRow[] = [];
  const needsReview: NeedsReviewRow[] = [];

  const events = [...input.events.dividends].sort(
    (a, b) => (a.exDate === b.exDate ? a.dps - b.dps : a.exDate < b.exDate ? -1 : 1),
  );
  const idxByExDate = new Map<string, number>();

  const base = {
    portfolioOwner: input.holding.portfolioOwner,
    instrumentKey: input.holding.instrumentKey,
    name: input.holding.name,
  };

  for (const ev of events) {
    const yahooSplitOnAfter = input.events.splits.some((s) => s.date >= ev.exDate);
    const replay = replayUnitsAtExDate(input.holding.units, input.ownerTxns, ev.exDate);

    if (yahooSplitOnAfter) {
      needsReview.push({ ...base, exDate: ev.exDate, dps: ev.dps, reason: 'yahoo_split' });
      continue;
    }
    if (replay.corporateAction) {
      needsReview.push({ ...base, exDate: ev.exDate, dps: ev.dps, reason: 'db_corporate_action' });
      continue;
    }
    if (replay.missingUnits) {
      needsReview.push({ ...base, exDate: ev.exDate, dps: ev.dps, reason: 'missing_units' });
      continue;
    }
    if (replay.unitsAtExDate <= 1e-6) continue; // not held on the ex-date
    const amountMinor = Math.round(replay.unitsAtExDate * ev.dps * 100);
    if (amountMinor <= 0) continue;

    const matched = findExistingDividendMatch(input.existingDividendDates, ev.exDate);
    if (matched !== null) {
      skippedExisting.push({ ...base, exDate: ev.exDate, dps: ev.dps, amountMinor, matchedTxnDate: matched });
      continue;
    }

    const idx = idxByExDate.get(ev.exDate) ?? 0;
    idxByExDate.set(ev.exDate, idx + 1);
    eligible.push({
      dedupHash: `${yahooDivDedupHash(base.portfolioOwner, base.instrumentKey, ev.exDate)}#${idx}`,
      ...base,
      symbol: input.symbol,
      exDate: ev.exDate,
      dps: ev.dps,
      unitsAtExDate: replay.unitsAtExDate,
      amountMinor,
    });
  }

  return { eligible, skippedExisting, needsReview };
}