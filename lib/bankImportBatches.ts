/**
 * Bank / savings-account CSV import batch helpers.
 *
 * Pairs with the investment side (lib/investments/importBatches.ts) but uses
 * the LEGACY bank tables from database/database_schema.sql:
 *  - public.import_batches (:1120) — one row per CSV statement import. The
 *    legacy table carries file_name / rows_committed / status, but migration
 *    20261231_bank_import_batch_tracking.sql adds the canonical columns this
 *    module reads: filename, account_id, row_count, rolled_back_at,
 *    created_at (the legacy columns are left untouched).
 *  - public.transactions (:1016) — has a nullable `import_batch_id bigint`
 *    column (:1031) that links a transaction to its batch.
 *  - public.void_transactions(p_ids bigint[], p_reason) (:941) — the house
 *    void path: sets voided_at, clears dedupe_hash, appends the reason to
 *    notes; user-scoped SECURITY DEFINER.
 *
 * WHY VOID AND NEVER DELETE (the repo's exact double-entry rules):
 *  - postings_txn_id_fkey is ON DELETE CASCADE (:1487), but the deferred
 *    constraint trigger assert_ledger_integrity (:40-64, :1423) raises
 *    'transaction % has no postings … Void the transaction; never delete its
 *    postings.' the moment a transaction's postings disappear → deleting a
 *    bank transaction rolls the whole statement back at COMMIT.
 *  - void_transactions keeps both postings (the ledger stays balanced) and
 *    the account_balances view (:1041) filters `t.voided_at IS NULL`, so
 *    bank balances revert IMMEDIATELY on void.
 *  - voiding also sets dedupe_hash = NULL, so re-importing the same cleaned
 *    CSV afterwards is not blocked by the dedupe layer.
 *
 * BATCH STAMPING (fixed by migration 20261231_bank_import_batch_tracking.sql):
 *  - the legacy import_statement (database/database_schema.sql:558 AND
 *    database/migrations/2026_import_statement_notes.sql, identical bodies)
 *    never inserted an import_batches row and never set
 *    transactions.import_batch_id — it returned 'batch_id', NULL. The
 *    migration's CREATE OR REPLACE now inserts ONE batch row per import with
 *    inserted > 0 (filename = p_file_name, row_count = inserted) and stamps
 *    import_batch_id on the inserted transactions, returning the real
 *    batch_id. While the migration is not applied yet the function degrades
 *    to the old behaviour (batch_id NULL, no tracking).
 *  - Deployed-DB state still needs a data check (repo schema files may lag
 *    the deployed database):
 *      select count(*) from public.import_batches;
 *      select count(*) from public.transactions
 *      where import_batch_id is not null;
 */
import { getSupabase } from '@/lib/supabase';

type Db = ReturnType<typeof getSupabase>;

const PAGE = 1000;

/**
 * True for "the batch schema is not deployed yet" errors (missing column /
 * table / stale schema cache) — same convention as
 * lib/investments/importBatches.ts. Everything else must surface.
 */
function isMissingSchemaError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === '42P01' || error.code === '42703' || error.code === 'PGRST205') return true;
  return /does not exist|schema cache/i.test(error.message ?? '');
}

/** One recent bank CSV import, as returned by listRecentBankImportBatches. */
export interface BankImportBatch {
  id: number;
  filename: string | null;
  account_name: string | null;
  /** row_count — rows actually inserted by the import. */
  row_count: number;
  created_at: string;
  /** txn_date range of the batch's NON-VOIDED transactions (null if none). */
  date_min: string | null;
  date_max: string | null;
}

export interface BankImportRollbackResult {
  /** Non-voided transactions voided by the rollback. */
  voidedTxns: number;
}

/**
 * The last `limit` ACTIVE bank CSV imports (rolled_back_at IS NULL), newest
 * first, with the account name embedded and the transaction date range
 * computed from the batch's non-voided transactions. Returns [] while the
 * migration is not applied yet.
 */
export async function listRecentBankImportBatches(
  supabase: Db,
  userId: string,
  limit = 5,
): Promise<BankImportBatch[]> {
  const { data, error } = await supabase
    .from('import_batches')
    .select('id, filename, account_id, row_count, created_at, accounts(name)')
    .eq('user_id', userId)
    .is('rolled_back_at', null)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) {
    if (isMissingSchemaError(error)) return [];
    throw new Error(error.message);
  }
  const rows = (data ?? []) as Array<{
    id: number;
    filename: string | null;
    account_id: number | null;
    row_count: number;
    created_at: string;
    accounts: { name: string } | { name: string }[] | null;
  }>;
  if (rows.length === 0) return [];

  // Date range per batch from its NON-VOIDED transactions (indexed by the
  // migration's transactions_user_batch_idx on (user_id, import_batch_id)).
  const ids = rows.map((r) => r.id);
  const { data: txnRows, error: txnErr } = await supabase
    .from('transactions')
    .select('import_batch_id, txn_date')
    .eq('user_id', userId)
    .in('import_batch_id', ids)
    .is('voided_at', null);
  if (txnErr) throw new Error(txnErr.message);

  const rangeById = new Map<number, { min: string; max: string }>();
  for (const t of (txnRows ?? []) as Array<{ import_batch_id: number | null; txn_date: string }>) {
    if (t.import_batch_id === null) continue;
    const cur = rangeById.get(t.import_batch_id);
    if (!cur) rangeById.set(t.import_batch_id, { min: t.txn_date, max: t.txn_date });
    else {
      if (t.txn_date < cur.min) cur.min = t.txn_date;
      if (t.txn_date > cur.max) cur.max = t.txn_date;
    }
  }

  return rows.map((r) => {
    const acct = Array.isArray(r.accounts) ? r.accounts[0] : r.accounts;
    const range = rangeById.get(r.id);
    return {
      id: r.id,
      filename: r.filename,
      account_name: acct?.name ?? null,
      row_count: r.row_count,
      created_at: r.created_at,
      date_min: range?.min ?? null,
      date_max: range?.max ?? null,
    };
  });
}

/**
 * Roll one bank CSV import back: VOID every non-voided transaction stamped
 * with the batch id (via the void_transactions RPC — the only ledger-safe
 * path, see the header note), then stamp rolled_back_at = now() so it leaves
 * the active list in listRecentBankImportBatches. Balances revert immediately
 * (account_balances filters voided_at IS NULL) and the rows' dedupe hashes
 * are cleared, so re-importing the statement is not blocked.
 *
 * Throws when the batch is not found for this user or already rolled back.
 */
export async function rollbackBankImportBatch(
  supabase: Db,
  userId: string,
  batchId: number,
): Promise<BankImportRollbackResult> {
  const { data: batch, error: batchErr } = await supabase
    .from('import_batches')
    .select('id, rolled_back_at')
    .eq('user_id', userId)
    .eq('id', batchId)
    .maybeSingle();
  if (batchErr) throw new Error(batchErr.message);
  if (!batch) throw new Error('Import batch not found.');
  if (batch.rolled_back_at !== null) throw new Error('This import was already rolled back.');

  // Every non-voided transaction belonging to the batch (paginated).
  const ids: number[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('transactions')
      .select('id')
      .eq('user_id', userId)
      .eq('import_batch_id', batchId)
      .is('voided_at', null)
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) ids.push(Number(r.id));
    if (!data || data.length < PAGE) break;
  }

  let voidedTxns = 0;
  if (ids.length > 0) {
    const { data: count, error: rpcErr } = await supabase.rpc('void_transactions', {
      p_ids: ids,
      p_reason: 'rolled back import batch',
    });
    if (rpcErr) throw new Error(rpcErr.message);
    voidedTxns = typeof count === 'number' ? count : ids.length;
  }

  // Stamp the batch so it leaves the active recent-imports list.
  const { error: markErr } = await supabase
    .from('import_batches')
    .update({ rolled_back_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('id', batchId);
  if (markErr) throw new Error(markErr.message);

  return { voidedTxns };
}
