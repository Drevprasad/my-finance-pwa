/**
 * Phase A — Investment import freshness (pure helpers + Supabase loader).
 *
 * Mirrors the `/import` "Account freshness" visual semantics
 * (components/csv-import/ImportReferencePanel.tsx):
 *   - whole-day age via UTC arithmetic so DST/timezone cannot shift it,
 *   - stale when the age EXCEEDS the threshold (30 days = fresh, 31 = stale),
 *   - "last records" preview capped at 7, sorted txn_date desc then
 *     created_at desc.
 *
 * The pure helpers (daysBetweenIso, nextDayIso, buildInvestmentFreshnessCards)
 * never touch Supabase and are Node-testable; only
 * fetchInvestmentFreshnessData talks to the database.
 *
 * NOTE: investment_transactions has NO `instrument_name` column — the DB
 * column is `name` (migration 20261220_investment_holdings.sql). The loader
 * fetches `name` and the cards surface it as `instrument_name`.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { ownerLabel } from '@/lib/investments/owners';
import type { VrAssetClass, VrTxnType } from '@/lib/investments/types';

const DAY_MS = 86_400_000;

/** The 3 asset classes an import source can produce ('sgb' is holdings-only). */
export const IMPORTABLE_ASSET_CLASSES = ['stock', 'mf', 'nps'] as const;
export type ImportableAssetClass = (typeof IMPORTABLE_ASSET_CLASSES)[number];

interface ClassMeta {
  title: string;
  sourceHint: string;
}

const CLASS_META: Record<ImportableAssetClass, ClassMeta> = {
  stock: { title: 'Stocks & ETFs', sourceHint: 'Zerodha / VR' },
  mf: { title: 'Mutual Funds', sourceHint: 'Groww / VR' },
  nps: { title: 'NPS', sourceHint: 'Protean CRA' },
};

/** Minimal investment_transactions row shape the cards need. */
export interface FreshnessTxnInput {
  id: number;
  portfolio_owner: string;
  asset_class: VrAssetClass;
  /** DB column `name` — surfaced as `instrument_name` on recent records. */
  name: string | null;
  txn_date: string;
  txn_type: VrTxnType;
  units: number | null;
  price_minor: number | null;
  amount_minor: number;
  source: string;
  created_at: string;
}

/** Minimal investment_holdings row shape the cards need. */
export interface FreshnessHoldingInput {
  portfolio_owner: string;
  asset_class: VrAssetClass;
  instrument_key: string;
  name: string;
}

/** One transaction in a card's "last records" preview. */
export interface FreshnessRecentRecord {
  id: number;
  txn_date: string;
  instrument_name: string | null;
  txn_type: VrTxnType;
  units: number | null;
  price_minor: number | null;
  amount_minor: number;
  source: string;
}

/** One owner × importable-class freshness card. */
export interface InvestmentFreshnessCard {
  /** `${owner}:${assetClass}` — stable React key. */
  key: string;
  owner: string;
  ownerLabel: string;
  assetClass: ImportableAssetClass;
  title: string;
  sourceHint: string;
  holdingCount: number;
  txnCount: number;
  lastTxnDate: string | null;
  daysAgo: number | null;
  isStale: boolean;
  /** Day AFTER the last imported txn — suggested "Export from YYYY-MM-DD". */
  suggestedFromDate: string | null;
  /** Latest 7 txns for the group, txn_date desc then created_at desc. */
  recentRecords: FreshnessRecentRecord[];
}

/** Whole days between two YYYY-MM-DD strings — UTC arithmetic so DST/TZ
 *  cannot shift it. Positive when `toYmd` is after `fromYmd` (the /import
 *  age label computes `daysBetween(lastDate, today)` the same way). */
export function daysBetweenIso(fromYmd: string, toYmd: string): number {
  return Math.round(
    (Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / DAY_MS,
  );
}

/** The calendar day after `ymd` — UTC arithmetic, leap/year-boundary safe
 *  ('2026-12-31' -> '2027-01-01', '2024-02-28' -> '2024-02-29'). */
export function nextDayIso(ymd: string): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
}

const RECENT_LIMIT = 7;

/**
 * Builds one freshness card per (known owner × importable class).
 *
 * - 'stock' and 'mf' are ALWAYS emitted for a known owner (so an empty
 *   target still renders its "No imports yet" state); 'nps' only when the
 *   owner has at least 1 holding or 1 transaction in that class.
 * - 'sgb' data never produces a card, but an owner seen only via sgb rows is
 *   still "known" (they get the stock/mf empty cards).
 * - Card order: owners alphabetically, then stock → mf → nps.
 */
export function buildInvestmentFreshnessCards(
  txns: FreshnessTxnInput[],
  holdings: FreshnessHoldingInput[],
  todayYmd: string,
  staleAfterDays = 30,
): InvestmentFreshnessCard[] {
  const txnGroups = new Map<string, FreshnessTxnInput[]>();
  const holdingCounts = new Map<string, number>();
  const owners = new Set<string>();

  for (const h of holdings) {
    owners.add(h.portfolio_owner);
    const k = `${h.portfolio_owner}|${h.asset_class}`;
    holdingCounts.set(k, (holdingCounts.get(k) ?? 0) + 1);
  }
  for (const t of txns) {
    owners.add(t.portfolio_owner);
    const k = `${t.portfolio_owner}|${t.asset_class}`;
    const g = txnGroups.get(k);
    if (g) g.push(t);
    else txnGroups.set(k, [t]);
  }

  const cards: InvestmentFreshnessCard[] = [];
  for (const owner of [...owners].sort()) {
    for (const assetClass of IMPORTABLE_ASSET_CLASSES) {
      const k = `${owner}|${assetClass}`;
      const holdingCount = holdingCounts.get(k) ?? 0;
      const group = txnGroups.get(k) ?? [];
      const alwaysShow = assetClass === 'stock' || assetClass === 'mf';
      if (!alwaysShow && holdingCount === 0 && group.length === 0) continue;

      // Latest txn date (ISO strings compare chronologically).
      let lastTxnDate: string | null = null;
      for (const t of group) {
        if (lastTxnDate === null || t.txn_date > lastTxnDate) lastTxnDate = t.txn_date;
      }
      const daysAgo = lastTxnDate !== null ? daysBetweenIso(lastTxnDate, todayYmd) : null;

      // Latest 7, txn_date desc then created_at desc (matches /import preview).
      const recentRecords: FreshnessRecentRecord[] = [...group]
        .sort(
          (a, b) =>
            b.txn_date.localeCompare(a.txn_date) || b.created_at.localeCompare(a.created_at),
        )
        .slice(0, RECENT_LIMIT)
        .map((t) => ({
          id: t.id,
          txn_date: t.txn_date,
          instrument_name: t.name,
          txn_type: t.txn_type,
          units: t.units,
          price_minor: t.price_minor,
          amount_minor: t.amount_minor,
          source: t.source,
        }));

      cards.push({
        key: `${owner}:${assetClass}`,
        owner,
        ownerLabel: ownerLabel(owner),
        assetClass,
        title: CLASS_META[assetClass].title,
        sourceHint: CLASS_META[assetClass].sourceHint,
        holdingCount,
        txnCount: group.length,
        lastTxnDate,
        daysAgo,
        isStale: daysAgo !== null && daysAgo > staleAfterDays,
        suggestedFromDate: lastTxnDate !== null ? nextDayIso(lastTxnDate) : null,
        recentRecords,
      });
    }
  }
  return cards;
}

// ---------------------------------------------------------------------------
// Supabase loader — the ONLY function in this file that touches the database.
// ---------------------------------------------------------------------------

const PAGE = 1000;
/** Hard cap matching lib/investments/fetchAll.ts (20 × 1,000 = 20,000 rows). */
const MAX_PAGES = 20;

const TXN_COLUMNS =
  'id,portfolio_owner,asset_class,instrument_key,name,txn_date,txn_type,units,price_minor,amount_minor,source,created_at';
const HOLDING_COLUMNS = 'portfolio_owner,asset_class,instrument_key,name';

export interface InvestmentFreshnessData {
  holdings: FreshnessHoldingInput[];
  txns: FreshnessTxnInput[];
  error: string | null;
}

/**
 * Fetches the user's lightweight holdings + (paginated) transactions rows and
 * returns them ready to feed into buildInvestmentFreshnessCards. Paging
 * follows the house pattern in lib/investments/fetchAll.ts (1,000-row
 * `.range()` chunks until a short page, hard-capped at MAX_PAGES).
 */
export async function fetchInvestmentFreshnessData(
  supabase: SupabaseClient,
  userId: string,
): Promise<InvestmentFreshnessData> {
  const holdingsQ = await supabase
    .from('investment_holdings')
    .select(HOLDING_COLUMNS)
    .eq('user_id', userId);
  if (holdingsQ.error) {
    return { holdings: [], txns: [], error: holdingsQ.error.message };
  }
  const holdings = (holdingsQ.data as FreshnessHoldingInput[] | null) ?? [];

  const txns: FreshnessTxnInput[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE;
    const { data, error } = await supabase
      .from('investment_transactions')
      .select(TXN_COLUMNS)
      .eq('user_id', userId)
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) return { holdings, txns, error: error.message };
    const chunk = (data as FreshnessTxnInput[] | null) ?? [];
    txns.push(...chunk);
    if (chunk.length < PAGE) break;
  }

  return { holdings, txns, error: null };
}
