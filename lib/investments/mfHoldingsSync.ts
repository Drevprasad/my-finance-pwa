/**
 * MF holdings sync — keeps public.investment_holdings in step with the
 * investment_transactions ledger so broker transaction uploads (Groww MF)
 * work WITHOUT a VR Holdings export.
 *
 * - recomputeMfHoldingFifo is PURE: replays buy / sell / switch chronologically
 *   with FIFO lot depletion and returns exact remaining units, cost and avg.
 * - syncTouchedMfHoldings is the thin Supabase wrapper: reads the saved ledger
 *   for the touched instrument keys, recomputes each, and UPSERTS the holding.
 *   It NEVER deletes holdings rows and preserves price / source / category /
 *   folio / symbol (those columns are simply absent from the upsert payload,
 *   so ON CONFLICT DO UPDATE leaves them untouched).
 *
 * Sign conventions (Groww parser): buy & switch-in rows carry negative
 * amount_minor, sell & switch-out positive. FIFO cost basis: a buy adds
 * |amount| to the pool; a depletion removes units from the oldest lots, so
 * remaining cost falls by each lot's own acquisition cost (NOT by proceeds).
 */
import { getSupabase } from '@/lib/supabase';

type Db = ReturnType<typeof getSupabase>;

const PAGE = 1000;
/** Unit-epsilon for float comparisons (numeric columns carry 3-6 decimals). */
const EPS = 1e-9;

/** A saved investment_transactions row shape the FIFO replay accepts. */
export interface MfFifoTxnLike {
  txn_date: string;
  txn_type: string;
  units: number | null;
  /** Signed paise (buy/switch-in negative, sell/switch-out positive). */
  amount_minor: number;
}

export interface MfFifoResult {
  units: number;
  purchase_cost_minor: number;
  avg_cost_minor: number | null;
  /** Latest txn_date replayed (all types count as history). */
  holdings_as_of_date: string | null;
  warnings: string[];
}

interface Lot {
  units: number;
  /** Acquisition cost per unit, paise (float — rounded only at the end). */
  costPerUnit: number;
}

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * Replay one instrument key's transactions FIFO. `txns` may be in any order
 * (the function sorts by txn_date; same-day rows keep their input order —
 * callers should pass ledger order, i.e. ordered by id).
 *
 * Types with no units/cost effect (dividend, expense, bonus, split,
 * demerger_*) are replayed for the as-of date only: Groww MF exports emit no
 * corporate actions, and a VR Holdings re-upload stays the authority for
 * bonus/split unit changes.
 */
export function recomputeMfHoldingFifo(txns: readonly MfFifoTxnLike[]): MfFifoResult {
  const warnings: string[] = [];
  const sorted = [...txns].sort((a, b) =>
    a.txn_date < b.txn_date ? -1 : a.txn_date > b.txn_date ? 1 : 0,
  );

  const lots: Lot[] = [];
  let asOf: string | null = null;

  /** Deplete `u` units from the oldest lots (FIFO). */
  const deplete = (u: number, label: string): void => {
    let remaining = u;
    while (remaining > EPS && lots.length > 0) {
      const lot = lots[0];
      const take = Math.min(lot.units, remaining);
      lot.units -= take;
      remaining -= take;
      if (lot.units <= EPS) lots.shift();
    }
    if (remaining > EPS) {
      warnings.push(`${label}: more units redeemed than held — clamped at 0 (extra ${round6(remaining)}).`);
    }
  };

  const addLot = (u: number, costMinor: number, label: string): void => {
    if (u <= EPS) {
      warnings.push(`${label}: no units — skipped.`);
      return;
    }
    if (costMinor <= 0) {
      warnings.push(`${label}: no amount — skipped.`);
      return;
    }
    lots.push({ units: u, costPerUnit: costMinor / u });
  };

  for (const t of sorted) {
    if (!asOf || t.txn_date > asOf) asOf = t.txn_date;
    const u = t.units ?? 0;

    if (t.txn_type === 'buy') {
      addLot(u, Math.abs(t.amount_minor), `buy on ${t.txn_date}`);
    } else if (t.txn_type === 'sell') {
      if (u <= EPS) warnings.push(`sell on ${t.txn_date}: no units — skipped.`);
      else deplete(u, `sell on ${t.txn_date}`);
    } else if (t.txn_type === 'switch') {
      // Groww convention: SWITCH-IN rows carry a negative amount (value enters
      // the scheme), SWITCH-OUT a positive one (value leaves it).
      if (t.amount_minor < 0) addLot(u, Math.abs(t.amount_minor), `switch-in on ${t.txn_date}`);
      else if (u <= EPS) warnings.push(`switch-out on ${t.txn_date}: no units — skipped.`);
      else deplete(u, `switch-out on ${t.txn_date}`);
    }
    // dividend / expense / bonus / split / demerger_*: no units-or-cost effect.
  }

  let units = 0;
  let cost = 0;
  for (const lot of lots) {
    units += lot.units;
    cost += lot.units * lot.costPerUnit;
  }
  units = round6(units);
  if (units <= EPS) {
    units = 0;
    cost = 0; // fully exited: row is kept (never deleted) but zeroes out
  } else {
    cost = Math.round(cost);
  }

  return {
    units,
    purchase_cost_minor: cost,
    avg_cost_minor: units > 0 && cost > 0 ? Math.round(cost / units) : null,
    holdings_as_of_date: asOf,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Thin Supabase layer
// ---------------------------------------------------------------------------

export interface MfHoldingSyncRowSummary {
  instrument_key: string;
  units: number;
  avg_cost_minor: number | null;
  purchase_cost_minor: number;
}

export interface MfHoldingSyncSummary {
  /** Holdings upserted. */
  synced: number;
  perKey: MfHoldingSyncRowSummary[];
  /** FIFO replay warnings (missing units/amount, over-redemption, …). */
  warnings: string[];
}

/**
 * Recompute and upsert the MF holdings touched by a transaction upload.
 * Reads the FULL saved ledger for (owner, touchedKeys) — not just the new
 * rows — so the result is self-healing even if an earlier import was partial.
 * Never deletes: a key with no ledger rows is left untouched, and a fully
 * exited position keeps its row at units 0.
 */
export async function syncTouchedMfHoldings(
  db: Db,
  userId: string,
  owner: string,
  touchedKeys: readonly string[],
): Promise<MfHoldingSyncSummary> {
  const keys = [...new Set(touchedKeys)];
  if (keys.length === 0) return { synced: 0, perKey: [], warnings: [] };

  // 1. Full ledger history for the touched keys (chronological, ledger order).
  const txns: Array<MfFifoTxnLike & { instrument_key: string; name: string | null }> = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('investment_transactions')
      .select('instrument_key, name, txn_date, txn_type, units, amount_minor')
      .eq('portfolio_owner', owner)
      .eq('asset_class', 'mf')
      .in('instrument_key', keys)
      .order('txn_date')
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not load transactions: ${error.message}`);
    for (const r of data ?? []) txns.push(r as MfFifoTxnLike & { instrument_key: string; name: string | null });
    if (!data || data.length < PAGE) break;
  }

  // 2. Group by instrument key (ledger order preserved for same-day ties).
  const byKey = new Map<string, MfFifoTxnLike[]>();
  const lastNameByKey = new Map<string, string>();
  for (const t of txns) {
    const arr = byKey.get(t.instrument_key);
    if (arr) arr.push(t);
    else byKey.set(t.instrument_key, [t]);
    if (t.name) lastNameByKey.set(t.instrument_key, t.name);
  }

  // 3. Existing holdings, to preserve name/price/category on the upsert.
  const existingByName = new Map<string, string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('investment_holdings')
      .select('instrument_key, name')
      .eq('portfolio_owner', owner)
      .eq('asset_class', 'mf')
      .in('instrument_key', keys)
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not load holdings: ${error.message}`);
    for (const r of data ?? []) existingByName.set(String(r.instrument_key), String(r.name));
    if (!data || data.length < PAGE) break;
  }

  // 4. FIFO replay + payload. Price/source/category/folio/symbol columns are
  //    deliberately absent: ON CONFLICT DO UPDATE only sets payload columns,
  //    so existing values survive; brand-new rows take DB defaults.
  const now = new Date().toISOString();
  const warnings: string[] = [];
  const perKey: MfHoldingSyncRowSummary[] = [];
  const payload: Array<Record<string, unknown>> = [];

  for (const key of keys) {
    const list = byKey.get(key);
    if (!list || list.length === 0) continue; // no ledger rows → leave untouched
    const res = recomputeMfHoldingFifo(list);
    for (const w of res.warnings) warnings.push(`${key}: ${w}`);

    const name = existingByName.get(key) ?? lastNameByKey.get(key) ?? key;
    payload.push({
      user_id: userId,
      portfolio_owner: owner,
      instrument_key: key,
      asset_class: 'mf',
      name, // NOT NULL column: keep the stored name, else the latest ledger name
      units: res.units,
      avg_cost_minor: res.avg_cost_minor,
      purchase_cost_minor: res.purchase_cost_minor,
      holdings_as_of_date: res.holdings_as_of_date,
      updated_at: now,
    });
    perKey.push({
      instrument_key: key,
      units: res.units,
      avg_cost_minor: res.avg_cost_minor,
      purchase_cost_minor: res.purchase_cost_minor,
    });
  }

  if (payload.length > 0) {
    const { error } = await db
      .from('investment_holdings')
      .upsert(payload, { onConflict: 'user_id,portfolio_owner,instrument_key' });
    if (error) throw new Error(error.message);
  }

  return { synced: payload.length, perKey, warnings };
}
