/**
 * Phase 7B-1 — Supabase import for a parsed CRA NPS statement.
 *
 * The Supabase write logic for Protean/NSDL "NPS Transaction Statement" CSVs
 * lives here so components/investments/HoldingsUpload.tsx stays small.
 *
 * Steps (all client-side, zero SQL/schema changes):
 *  1. Fetch every saved `dedup_hash` for `confirmedOwner` and insert ONLY the
 *     transactions whose hash is not already saved (upsert with
 *     ignoreDuplicates as a safety net), so re-uploading the same statement
 *     never double-counts contribution cost. When rows are sent, an
 *     investment_import_batches row is created FIRST and every transaction
 *     row is stamped with its import_batch_id (createInvestmentImportBatch
 *     degrades to null while the batch migration is not applied).
 *  2. Fetch existing `asset_class = 'nps'` holdings for `confirmedOwner`:
 *     - matched schemes (PFRDA scheme code -> scheme letter E/C/G -> normalized
 *       name; PRAN surfaced separately) get `units` and grow
 *       `purchase_cost_minor` by ONLY the newly inserted 'buy' contribution
 *       amounts attributed to that scheme (via planNpsUpdates).
 *     - `price_minor`/`price_as_of` move FORWARD ONLY: a CSV date newer than
 *       the stored `price_as_of` applies the new NAV and rolls the stored
 *       `price_minor` into `prev_close_minor` (same rule as the refresh
 *       route); an older or undated CSV never downgrades a newer NAV.
 *     - unmatched schemes are inserted as new holdings from `schemeSummaries`,
 *       with the total NEW contribution apportioned by market-value weight
 *       (market values all zero -> the per-scheme attributed new cost).
 *
 * Returns a clean summary `{ holdingsUpdated, txnsInserted, txnsSkipped }`.
 */
import { getSupabase } from '@/lib/supabase';
import { createInvestmentImportBatch } from './importBatches';
import { planNpsUpdates } from './npsCsvParser';
import type { NpsCraStatement } from './types';

type Db = ReturnType<typeof getSupabase>;

const DIFF_PAGE = 1000;

export interface NpsImportSummary {
  /** Holdings updated OR inserted for this owner. */
  holdingsUpdated: number;
  /** New transaction rows inserted (duplicates skipped). */
  txnsInserted: number;
  /** Transaction rows skipped as duplicates. */
  txnsSkipped: number;
  /** investment_import_batches row for this import; null when the batch
   *  migration is not applied yet or nothing was sent. */
  batchId: string | null;
}

/** A saved NPS holding row as fetched for import. */
interface NpsHoldingRecord {
  id: number;
  instrument_key: string;
  asset_class: string;
  name: string;
  symbol: string | null;
  folio: string | null;
  units: number;
  purchase_cost_minor: number | null;
  price_minor: number | null;
  price_as_of: string | null;
  prev_close_minor: number | null;
}

function normName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Instrument key for NPS rows: PFRDA scheme code when known, else nps:<name>. */
function npsInstrumentKey(schemeId: string | null, name: string): string {
  return schemeId ? schemeId : `nps:${normName(name)}`;
}

/** Every saved dedup_hash for this owner (paginated), like diffTxns in the uploader. */
async function fetchExistingDedupHashes(db: Db, owner: string): Promise<Set<string>> {
  const existing = new Set<string>();
  for (let from = 0; ; from += DIFF_PAGE) {
    const { data, error } = await db
      .from('investment_transactions')
      .select('dedup_hash')
      .eq('portfolio_owner', owner)
      .range(from, from + DIFF_PAGE - 1);
    if (error) throw new Error(`Could not check duplicates: ${error.message}`);
    for (const r of data ?? []) existing.add(String(r.dedup_hash));
    if (!data || data.length < DIFF_PAGE) break;
  }
  return existing;
}

/** Existing NPS holdings for this owner (paginated). */
async function fetchNpsHoldings(db: Db, owner: string): Promise<NpsHoldingRecord[]> {
  const out: NpsHoldingRecord[] = [];
  for (let from = 0; ; from += DIFF_PAGE) {
    const { data, error } = await db
      .from('investment_holdings')
      .select(
        'id, instrument_key, asset_class, name, symbol, folio, units, purchase_cost_minor, price_minor, price_as_of, prev_close_minor',
      )
      .eq('portfolio_owner', owner)
      .eq('asset_class', 'nps')
      .range(from, from + DIFF_PAGE - 1);
    if (error) throw new Error(`Could not load NPS holdings: ${error.message}`);
    for (const r of data ?? []) out.push(r as NpsHoldingRecord);
    if (!data || data.length < DIFF_PAGE) break;
  }
  return out;
}

/**
 * Import a parsed CRA NPS statement into `confirmedOwner`.
 * `parsedNps` comes from lib/investments/npsCsvParser.ts (parseNpsCraFile /
 * parseNpsCraText); `confirmedOwner` is the user-confirmed portfolio owner
 * slug, NOT the file's raw detectedOwner.
 */
export async function importNpsStatement(
  db: Db,
  parsedNps: NpsCraStatement,
  confirmedOwner: string,
): Promise<NpsImportSummary> {
  const { data: auth } = await db.auth.getUser();
  const userId = auth.user?.id;
  if (!userId) throw new Error('Please sign in to save.');
  const owner = confirmedOwner;

  // ---- 1. dedup transactions -------------------------------------------
  const existingHashes = await fetchExistingDedupHashes(db, owner);
  const newTxns = parsedNps.transactions.filter((t) => !existingHashes.has(t.dedup_hash));
  const txnsInserted = newTxns.length;
  const txnsSkipped = parsedNps.transactions.length - newTxns.length;

  // Holdings + update plans are computed BEFORE the transaction insert: the
  // batch row must record which holding keys this import will CREATE
  // (unmatched schemes) so a later rollback can remove them.
  const holdings = await fetchNpsHoldings(db, owner);
  const byKey = new Map(holdings.map((h) => [h.instrument_key, h]));
  // plans[i] corresponds to parsedNps.schemeSummaries[i] (same iteration order).
  const plans = planNpsUpdates(parsedNps, holdings, existingHashes);

  // Touched instrument keys (from the rows actually sent) + created keys.
  // An unmatched plan inserts a holding with the SAME key expression the
  // holdings loop below uses (plan.scheme_id ?? nps:<normalized name>).
  const touchedKeys = [...new Set(newTxns.map((t) => npsInstrumentKey(t.scheme_id, t.scheme_name)))];
  const createdHoldingKeys = [
    ...new Set(
      plans
        .map((plan, i) => ({ plan, scheme: parsedNps.schemeSummaries[i] }))
        .filter((x) => x.plan.matched_key === null || x.plan.matched_name === null)
        .map((x) => x.plan.scheme_id ?? npsInstrumentKey(null, x.scheme.name)),
    ),
  ];

  const batchId = await createInvestmentImportBatch(db, {
    userId,
    portfolioOwner: owner,
    source: 'nps_cra',
    assetClass: 'nps',
    filename: parsedNps.fileName,
    rowCount: newTxns.length,
    touchedKeys,
    createdHoldingKeys,
  });

  if (newTxns.length > 0) {
    const payload = newTxns.map((t) => ({
      user_id: userId,
      portfolio_owner: owner,
      txn_date: t.txn_date,
      txn_type: t.txn_type,
      instrument_key: npsInstrumentKey(t.scheme_id, t.scheme_name),
      asset_class: 'nps',
      name: t.scheme_name,
      units: t.units,
      price_minor: t.price_minor,
      amount_minor: t.amount_minor, // already signed: outflow negative
      source: 'nps_cra',
      external_ref: parsedNps.pran,
      dedup_hash: t.dedup_hash,
      ...(batchId ? { import_batch_id: batchId } : {}),
    }));
    const { error } = await db
      .from('investment_transactions')
      .upsert(payload, { onConflict: 'user_id,portfolio_owner,dedup_hash', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }

  // ---- 2. holdings ------------------------------------------------------

  const totalNewContrib = newTxns
    .filter((t) => t.kind === 'contribution')
    .reduce((sum, t) => sum + Math.abs(t.amount_minor), 0);
  const totalMarketValue = parsedNps.schemeSummaries.reduce(
    (sum, s) => sum + Math.max(0, s.market_value_minor ?? 0),
    0,
  );

  let holdingsUpdated = 0;
  const errors: string[] = [];

  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i];
    const scheme = parsedNps.schemeSummaries[i];
    try {
      if (plan.matched_key !== null && plan.matched_name !== null) {
        const holding = byKey.get(plan.matched_key);
        if (holding) {
          const patch: Record<string, unknown> = {
            units: plan.units ?? holding.units,
            purchase_cost_minor: (holding.purchase_cost_minor ?? 0) + plan.new_purchase_cost_minor,
            updated_at: new Date().toISOString(),
          };
          // Only move forward in time: apply the CSV NAV when its statement
          // date strictly advances the stored price_as_of; never downgrade a
          // newer NAV and never null the date for an undated statement.
          const csvDate = plan.price_as_of;
          const curDate = holding.price_as_of;
          if (plan.price_minor !== null && (curDate === null || (csvDate !== null && csvDate > curDate))) {
            // Roll the stored price forward as the previous close ONLY when
            // the date strictly advanced (house rule, refresh route).
            if (curDate !== null && csvDate !== null && curDate < csvDate && holding.price_minor !== null) {
              patch.prev_close_minor = holding.price_minor;
            }
            patch.price_minor = plan.price_minor;
            if (csvDate !== null) patch.price_as_of = csvDate;
            patch.price_source = 'vr_snapshot';
          }
          const { error } = await db.from('investment_holdings').update(patch).eq('id', holding.id);
          if (error) throw new Error(error.message);
          holdingsUpdated += 1;
        }
      } else {
        // No matching holding: insert from the scheme summary. The NEW
        // contribution is apportioned by market-value weight when market
        // values are available; otherwise use the attributed new cost.
        const mv = Math.max(0, scheme.market_value_minor ?? 0);
        const purchase =
          totalMarketValue > 0 && totalNewContrib > 0
            ? Math.round((totalNewContrib * mv) / totalMarketValue)
            : plan.new_purchase_cost_minor;
        const instrument_key = plan.scheme_id ?? npsInstrumentKey(null, scheme.name);
        const { error } = await db.from('investment_holdings').insert({
          user_id: userId,
          portfolio_owner: owner,
          instrument_key,
          asset_class: 'nps',
          name: scheme.name,
          folio: parsedNps.pran,
          symbol: plan.scheme_id,
          category: null,
          units: plan.units ?? 0,
          avg_cost_minor: plan.units && plan.units > 0 ? Math.round(purchase / plan.units) : null,
          purchase_cost_minor: purchase,
          holdings_as_of_date: plan.price_as_of,
          price_minor: plan.price_minor,
          price_as_of: plan.price_as_of,
          price_source: 'vr_snapshot',
          source: 'nps_cra',
        });
        if (error) throw new Error(error.message);
        holdingsUpdated += 1;
      }
    } catch (e) {
      errors.push(`${scheme.name}: ${e instanceof Error ? e.message : 'save failed'}`);
    }
  }
  if (errors.length > 0) throw new Error(errors.join(' · '));

  return { holdingsUpdated, txnsInserted, txnsSkipped, batchId };
}
