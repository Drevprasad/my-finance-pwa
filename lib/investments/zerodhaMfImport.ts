/**
 * Supabase import for parsed Zerodha MF Tradebook orders (the pure parse lives
 * in zerodhaXlsxTradebookParser.ts; the equity path lives in zerodhaImport.ts).
 *
 * Mirrors importZerodhaTradebook but MF-shaped:
 *  - asset_class 'mf' on the batch row and every transaction row;
 *  - instrument_key = ISIN — the house MF key (no SYMBOL.NS/BO fallback; the
 *    parser already resolves holdings-by-ISIN via finalInstrumentKey, which
 *    prefers an existing holding's key and otherwise uses the order ISIN);
 *  - fractional units preserved (67.813); amount_minor =
 *    sign × Σ round(quantity × price × 100), computed by the parser;
 *  - external_ref `zerodha:mf:<order_id>` + the parser's dedup_hash feed the
 *    SAME Layer-1 dedupe as the equity path: frontend classify against the
 *    saved ledger, then a DB upsert conflict on
 *    (user_id, portfolio_owner, dedup_hash) with ignoreDuplicates — so
 *    overlapping re-uploads of the tradebook never create duplicates;
 *  - holdings follow the Groww MF pattern: syncTouchedMfHoldings replays the
 *    full saved ledger per touched key (self-healing FIFO, never deletes,
 *    preserves price/source/category columns).
 *
 * Zero SQL/schema changes: investment_transactions.asset_class CHECK already
 * allows 'mf'; source has no CHECK; investment_holdings has no isin column
 * (ISINs live in instrument_key, house-wide).
 */
import { getSupabase } from '@/lib/supabase';
import { createInvestmentImportBatch } from './importBatches';
import { syncTouchedMfHoldings } from './mfHoldingsSync';
import { finalInstrumentKey } from './zerodhaImport';
import type { ZerodhaClassifiedOrder } from './types';

type Db = ReturnType<typeof getSupabase>;

export interface ZerodhaMfImportSummary {
  /** Transaction rows sent to the DB (duplicates may be dropped by upsert). */
  txnsInserted: number;
  /** MF holdings rows upserted by the FIFO sync. */
  holdingsSynced: number;
  warnings: string[];
  batchId: string | null;
}

export async function importZerodhaMfOrders(
  db: Db,
  userId: string,
  owner: string,
  selected: readonly ZerodhaClassifiedOrder[],
  holdingKeys: ReadonlySet<string>,
  filename: string,
): Promise<ZerodhaMfImportSummary> {
  if (selected.length === 0)
    return { txnsInserted: 0, holdingsSynced: 0, warnings: [], batchId: null };

  // ---- 0. touched keys (needed for the batch row BEFORE insert) -----------
  // finalInstrumentKey resolves an EXISTING holding's key first, else the
  // order ISIN — brand-new MF keys are ISIN-keyed (the parser's instrument_key).
  const touched: Array<{ key: string; isNew: boolean }> = [];
  const seen = new Set<string>();
  for (const c of selected) {
    const key = finalInstrumentKey(c, holdingKeys);
    if (seen.has(key)) continue;
    seen.add(key);
    touched.push({ key, isNew: !holdingKeys.has(key) });
  }

  const batchId = await createInvestmentImportBatch(db, {
    userId,
    portfolioOwner: owner,
    source: 'zerodha',
    assetClass: 'mf',
    filename,
    rowCount: selected.length,
    touchedKeys: touched.map((t) => t.key),
    createdHoldingKeys: touched.filter((t) => t.isNew).map((t) => t.key),
  });

  // ---- 1. transactions ----------------------------------------------------
  const payload = selected.map((c) => ({
    user_id: userId,
    portfolio_owner: owner,
    txn_date: c.order.trade_date,
    txn_type: c.order.trade_type, // 'buy' | 'sell' — permitted by the CHECK
    instrument_key: finalInstrumentKey(c, holdingKeys),
    asset_class: 'mf',
    name: c.order.symbol, // full fund name (the Symbol column of an MF tradebook)
    units: c.order.quantity, // fractional units preserved
    price_minor: c.order.unit_price_minor,
    amount_minor: c.order.amount_minor, // signed paise: buy −, sell +
    source: 'zerodha',
    external_ref: c.order.external_ref, // zerodha:mf:<order_id>
    dedup_hash: c.order.dedup_hash,
    ...(batchId ? { import_batch_id: batchId } : {}),
  }));
  // ignoreDuplicates kept as a safety net on top of the frontend classification.
  const { error } = await db
    .from('investment_transactions')
    .upsert(payload, {
      onConflict: 'user_id,portfolio_owner,dedup_hash',
      ignoreDuplicates: true,
    });
  if (error) throw new Error(error.message);

  // ---- 2. holdings — the Groww MF pattern ----------------------------------
  // Full-ledger FIFO replay per touched key: self-healing, never deletes,
  // preserves name/price/category columns via ON CONFLICT DO UPDATE.
  const sync = await syncTouchedMfHoldings(db, userId, owner, touched.map((t) => t.key));

  return {
    txnsInserted: payload.length,
    holdingsSynced: sync.synced,
    warnings: sync.warnings,
    batchId,
  };
}