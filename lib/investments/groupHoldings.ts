/**
 * Clubbed Holdings (Part 1 of 2) — pure grouping helper.
 *
 * No React, no Supabase, no money/date parsing: it only folds already-typed rows.
 * Part 2 wires `HoldingsDetailTable` to it.
 */

/**
 * Structural subset of a holding row this helper needs. Optional/nullable so it
 * accepts `InvestmentHoldingRow` (lib/investments/types.ts) unchanged, and also
 * the richer in-app rows that carry ISIN / current value.
 *
 * `instrument_key` is accepted in the ISIN slot because `InvestmentHoldingRow`
 * has no `isin` column — the VR parser writes the ISIN into `instrument_key`
 * (lib/investments/vrExcelParser.ts line 362).
 */
export interface GroupableHoldingInput {
  portfolio_owner?: string | null;
  name?: string | null;
  symbol?: string | null;
  isin?: string | null;
  instrument_key?: string | null;
  units?: number | null;
  purchase_cost_minor?: number | null;
  /** In-app current market value (paise). Derived from price×units when absent. */
  currentValueMinor?: number | null;
  price_minor?: number | null;
  price_as_of?: string | null;
  /** Previous session close (paise), as supplied by live-price refresh. */
  prev_close_minor?: number | null;
  xirr?: number | null;
}

export interface GroupedHolding<T extends GroupableHoldingInput> {
  /** ISIN (upper) → symbol (upper) → name (lower). */
  groupKey: string;
  /** True when more than one row collapsed into this group. */
  isGrouped: boolean;
  /** Original rows, unchanged, sorted by current value desc. */
  children: T[];
  /** Sum of `units` across children. */
  units: number;
  /** Sum of `purchase_cost_minor` across children (paise). */
  investedMinor: number;
  /** investedMinor / units, rounded; 0 when units <= 0. */
  avgCostMinor: number;
  /** Sum of current value across children (paise). */
  currentValueMinor: number;
  /** currentValueMinor - investedMinor (paise). */
  pnlMinor: number;
  /** pnl as a percentage of invested, or null when nothing was invested. */
  pnlPct: number | null;
  /** currentValueMinor as a percentage of the tab's total market value. */
  portfolioPct: number;
  /** Last price of the freshest priced child, or null when none is priced. */
  ltpMinor: number | null;
  /** `price_as_of` of that freshest priced child (YYYY-MM-DD), or null. */
  priceAsOf: string | null;
  /**
   * 1-Day change (paise): sum of `computeRowDayChange(child)` across children
   * that have BOTH `price_minor` and `prev_close_minor`. `null` when no child
   * carries a `prev_close_minor` at all.
   */
  dayChangeMinor: number | null;
  /**
   * `dayChangeMinor / prevMarketMinor` as a RATIO (e.g. -0.0084 = -0.84%),
   * or null when `dayChangeMinor` is null or the prev-close base is not > 0.
   */
  dayChangePct: number | null;
  /** `price_minor` of the child with the newest non-null `price_as_of`; null when no child has a dated price. */
  latestPriceMinor: number | null;
  /** The newest non-null `price_as_of` across the group (YYYY-MM-DD), or null. */
  latestPriceAsOf: string | null;
  /** Distinct `portfolio_owner` count — lets the UI say "3 accounts" vs "3 folios". */
  ownerCount: number;
  /**
   * Single child: its own `xirr`. Grouped: `computeGroupXirr(children)` when
   * supplied, otherwise null (XIRRs are never averaged).
   */
  xirr: number | null;
}

export type GroupXirrCompute<T extends GroupableHoldingInput> = (children: T[]) => number | null;

export interface GroupHoldingsOptions {
  /**
   * Optional XIRR for a group of >1 child rows. Never averages child XIRRs;
   * omitting it yields `xirr: null` for grouped rows.
   */
  computeGroupXirr?: GroupXirrCompute<GroupableHoldingInput>;
}

/** Current value (paise): supplied value, else price×units, else 0. Never a cost fallback. */
function currentValueOf(r: GroupableHoldingInput): number {
  if (typeof r.currentValueMinor === 'number' && Number.isFinite(r.currentValueMinor)) {
    return r.currentValueMinor;
  }
  if (typeof r.price_minor === 'number' && Number.isFinite(r.price_minor)) {
    const units = typeof r.units === 'number' && Number.isFinite(r.units) ? r.units : 0;
    if (units > 0) return Math.round(r.price_minor * units);
  }
  return 0;
}

/**
 * Group key: ISIN upper → symbol upper → name lower.
 * Exported so callers (HoldingsDetailTable) can map an already-sorted row list
 * onto the groups it produced instead of re-deriving the key themselves.
 */
export function groupKeyOf(r: GroupableHoldingInput): string {
  const isin = (r.isin ?? r.instrument_key ?? '').trim();
  if (isin) return isin.toUpperCase();
  const symbol = (r.symbol ?? '').trim();
  if (symbol) return symbol.toUpperCase();
  return (r.name ?? '').trim().toLowerCase();
}

/**
 * 1-Day change of a SINGLE row (paise): `Math.round(units * (price - prevClose))`.
 * Returns `null` when either `price_minor` or `prev_close_minor` is missing.
 * Exported so parent groups and expanded child rows share identical math.
 */
export function computeRowDayChange(row: GroupableHoldingInput): number | null {
  if (typeof row.price_minor !== 'number' || !Number.isFinite(row.price_minor)) return null;
  if (typeof row.prev_close_minor !== 'number' || !Number.isFinite(row.prev_close_minor)) return null;
  const units = typeof row.units === 'number' && Number.isFinite(row.units) ? row.units : 0;
  return Math.round(units * (row.price_minor - row.prev_close_minor));
}

/** The child with the newest `price_as_of`; priced rows only. Ties keep the first. */
function freshestPriced(r: GroupableHoldingInput): { ltpMinor: number | null; priceAsOf: string | null } {
  if (typeof r.price_minor !== 'number' || !Number.isFinite(r.price_minor)) return { ltpMinor: null, priceAsOf: null };
  const date = r.price_as_of ?? null;
  return { ltpMinor: r.price_minor, priceAsOf: date };
}

function freshestPricedAmong<T extends GroupableHoldingInput>(children: T[]): {
  ltpMinor: number | null;
  priceAsOf: string | null;
} {
  let best: { ltpMinor: number | null; priceAsOf: string | null } | null = null;
  for (const child of children) {
    const cand = freshestPriced(child);
    if (cand.ltpMinor === null) continue;
    if (best === null) {
      best = cand;
      continue;
    }
    const betterDate = cand.priceAsOf !== null && (best.priceAsOf === null || cand.priceAsOf > best.priceAsOf);
    if (betterDate) best = cand;
  }
  return best ?? { ltpMinor: null, priceAsOf: null };
}

/**
 * Group repeated holdings by ISIN, then symbol, then name, and roll up totals.
 * Returned groups are ordered by rolled-up current value desc, then groupKey.
 *
 * @param rows  Holding rows (originals are preserved inside `children`).
 * @param totalTabMarketValue  Tab-wide market value in paise, used for `portfolioPct`.
 */
export function groupHoldings<T extends GroupableHoldingInput>(
  rows: T[],
  totalTabMarketValue: number,
  options: GroupHoldingsOptions = {},
): GroupedHolding<T>[] {
  const buckets = new Map<string, T[]>();
  for (const row of rows) {
    const key = groupKeyOf(row);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(row);
    else buckets.set(key, [row]);
  }

  const computeGroupXirr = options.computeGroupXirr;
  const groups: GroupedHolding<T>[] = [];

  for (const [groupKey, children] of buckets) {
    const sortedChildren = [...children].sort((a, b) => currentValueOf(b) - currentValueOf(a));

    let units = 0;
    let investedMinor = 0;
    let currentValueMinor = 0;
    let dayChangeMinor = 0;
    let prevMarketMinor = 0;
    let hasPrevClose = false;
    const owners = new Set<string>();

    for (const child of sortedChildren) {
      const childUnits = typeof child.units === 'number' && Number.isFinite(child.units) ? child.units : 0;
      units += childUnits;
      investedMinor +=
        typeof child.purchase_cost_minor === 'number' && Number.isFinite(child.purchase_cost_minor)
          ? child.purchase_cost_minor
          : 0;
      currentValueMinor += currentValueOf(child);
      if (typeof child.prev_close_minor === 'number' && Number.isFinite(child.prev_close_minor)) {
        hasPrevClose = true;
        const delta = computeRowDayChange(child);
        if (delta !== null) {
          dayChangeMinor += delta;
          prevMarketMinor += Math.round(child.prev_close_minor * childUnits);
        }
      }
      const owner = child.portfolio_owner;
      if (typeof owner === 'string' && owner.length > 0) owners.add(owner);
    }

    const isGrouped = sortedChildren.length > 1;
    const pnlMinor = currentValueMinor - investedMinor;
    const priced = freshestPricedAmong(sortedChildren);
    const single = isGrouped ? null : sortedChildren[0];
    const singleXirr = single && typeof single.xirr === 'number' && Number.isFinite(single.xirr) ? single.xirr : null;
    const groupXirr = isGrouped && computeGroupXirr ? computeGroupXirr(sortedChildren) : null;

    groups.push({
      groupKey,
      isGrouped,
      children: sortedChildren,
      units,
      investedMinor,
      avgCostMinor: units > 0 ? Math.round(investedMinor / units) : 0,
      currentValueMinor,
      pnlMinor,
      pnlPct: investedMinor > 0 ? (pnlMinor / investedMinor) * 100 : null,
      portfolioPct: totalTabMarketValue > 0 ? (currentValueMinor / totalTabMarketValue) * 100 : 0,
      ltpMinor: priced.ltpMinor,
      priceAsOf: priced.priceAsOf,
      dayChangeMinor: hasPrevClose ? dayChangeMinor : null,
      dayChangePct: hasPrevClose && dayChangeMinor !== null && prevMarketMinor > 0 ? dayChangeMinor / prevMarketMinor : null,
      latestPriceMinor: priced.priceAsOf !== null ? priced.ltpMinor : null,
      latestPriceAsOf: priced.priceAsOf,
      ownerCount: owners.size,
      xirr: isGrouped ? groupXirr : singleXirr,
    });
  }

  groups.sort((a, b) => b.currentValueMinor - a.currentValueMinor || a.groupKey.localeCompare(b.groupKey));
  return groups;
}