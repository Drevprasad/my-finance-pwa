-- Bank Import Batch Tracking — closes the import_batches gap on the bank /
-- savings-account CSV side (investment side: 20261231_investment_import_batches.sql).
--
-- VERIFIED gap (database/database_schema.sql + database/migrations/
-- 2026_import_statement_notes.sql, identical bodies): import_statement never
-- inserted an import_batches row and never stamped transactions.import_batch_id
-- — it returned 'batch_id', NULL. So public.import_batches stayed empty and
-- the recent-imports UI (components/csv-import/RecentBankImports.tsx) had
-- nothing to list or roll back.
--
-- This migration (additive only — no existing rows/columns are changed):
--   1. ensures import_batches has filename / account_id / row_count /
--      rolled_back_at / created_at (account_id + created_at already exist in
--      the legacy table, database/database_schema.sql:1120; the add-column-
--      if-not-exists for them is a harmless no-op). The legacy columns
--      (file_name, rows_total/committed/duplicate/failed, status, source_type)
--      are LEFT IN PLACE and untouched.
--   2. indexes transactions (user_id, import_batch_id) for the rollback and
--      date-range lookups (the column exists but was unindexed).
--   3. adds four explicit owner-only RLS policies (user_id = auth.uid()),
--      mirroring investment_import_batches_* / tax_profiles_*. They coexist
--      with the legacy FOR ALL policy import_batches_owner_all
--      (database/database_schema.sql:1574) — permissive policies are OR-ed
--      and every one of them requires user_id = auth.uid(), so nothing is
--      weakened.
--   4. replaces import_statement with the identical legacy body PLUS:
--        - collects the ids of the transactions it inserts (v_txn_ids);
--        - after the loop, when inserted > 0, inserts ONE import_batches row
--          (user_id, account_id, filename = p_file_name, row_count =
--          inserted) and stamps import_batch_id onto those transactions;
--        - returns the real batch_id instead of NULL.
--      The batch block is guarded by an information_schema check
--      (v_has_batch_cols): while this migration is not applied yet the
--      import still succeeds exactly as before, just without batch tracking
--      (same graceful-degradation convention as
--      lib/investments/importBatches.ts). SECURITY DEFINER + search_path
--      are unchanged; import_batches has FORCE RLS but the definer role
--      bypasses it, exactly like the existing transactions/postings inserts.
--
-- Rollback semantics (client side, lib/bankImportBatches.ts): void every
-- non-voided transaction of the batch via void_transactions (never delete —
-- the deferred assert_ledger_integrity trigger rejects transactions whose
-- postings disappear) and stamp rolled_back_at = now(). Active batches are
-- those with rolled_back_at IS NULL.

alter table public.import_batches
  add column if not exists filename text;

alter table public.import_batches
  add column if not exists account_id bigint;

alter table public.import_batches
  add column if not exists row_count integer;

alter table public.import_batches
  add column if not exists rolled_back_at timestamptz;

alter table public.import_batches
  add column if not exists created_at timestamptz not null default now();

-- Rollback / date-range lookup path (transactions.import_batch_id is legacy,
-- database/database_schema.sql:1031; it had no index).
create index if not exists transactions_user_batch_idx
  on public.transactions (user_id, import_batch_id);

-- ---------------------------------------------------------------------------
-- RLS: owner-only select/insert/update/delete, standard auth.uid() = user_id.
-- drop-if-exists keeps the migration re-runnable (CREATE POLICY has no IF
-- NOT EXISTS).
-- ---------------------------------------------------------------------------
alter table public.import_batches enable row level security;
alter table public.import_batches force row level security;

drop policy if exists import_batches_select on public.import_batches;
create policy import_batches_select on public.import_batches
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists import_batches_insert on public.import_batches;
create policy import_batches_insert on public.import_batches
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists import_batches_update on public.import_batches;
create policy import_batches_update on public.import_batches
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists import_batches_delete on public.import_batches;
create policy import_batches_delete on public.import_batches
  for delete to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- import_statement: legacy body (database/migrations/
-- 2026_import_statement_notes.sql, identical to the database_schema.sql dump)
-- plus batch creation + import_batch_id stamping. See the header notes.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.import_statement(p_account_id bigint, p_rows jsonb, p_file_name text DEFAULT 'statement.csv'::text, p_source_type text DEFAULT 'csv'::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_exp_acc bigint;
  v_inc_acc bigint;
  v_default_exp_cat bigint;
  v_default_inc_cat bigint;
  v_row jsonb;
  v_idx integer := 0;
  v_inserted integer := 0;
  v_skipped integer := 0;
  v_failed jsonb := '[]'::jsonb;
  v_date date;
  v_minor bigint;
  v_bal_minor bigint;
  v_narr text;
  v_payee text;
  v_notes text;
  v_ref text;
  v_kind text;
  v_cat_id bigint;
  v_transfer_acc_id bigint;
  v_counter_acc bigint;
  v_rule_key text;
  v_day_seq integer;
  v_seq_map jsonb := '{}'::jsonb;
  v_seq_key text;
  v_hash text;
  v_txn_id bigint;
  v_txn_ids bigint[] := '{}';
  v_batch_id bigint;
  v_has_batch_cols boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.accounts WHERE id = p_account_id AND user_id = v_uid
  ) THEN
    RAISE EXCEPTION 'Target account not found';
  END IF;

  PERFORM public.ensure_defaults();

  SELECT id INTO v_exp_acc FROM public.accounts WHERE user_id = v_uid AND type = 'expense' LIMIT 1;
  SELECT id INTO v_inc_acc FROM public.accounts WHERE user_id = v_uid AND type = 'income' LIMIT 1;

  -- Direct scalar assignment (fixes 'column "id" does not exist')
  v_default_exp_cat := public.get_default_category(v_uid, 'expense');
  v_default_inc_cat := public.get_default_category(v_uid, 'income');

  -- Batch tracking is only available once this migration is applied; while
  -- it is not, the import proceeds exactly as before (no batch row, no
  -- import_batch_id stamping, batch_id returns NULL).
  v_has_batch_cols :=
    EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'import_batches'
        AND column_name IN ('filename', 'row_count')
    )
    AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'transactions'
        AND column_name = 'import_batch_id'
    );

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    v_idx := v_idx + 1;
    BEGIN
      v_date := (v_row->>'txn_date')::date;
      v_minor := (v_row->>'amount_minor')::bigint;
      v_bal_minor := NULLIF(v_row->>'balance_minor', '')::bigint;
      v_narr := COALESCE(NULLIF(btrim(v_row->>'narration'), ''), 'Imported');
      v_payee := NULLIF(btrim(v_row->>'payee'), '');
      v_notes := NULLIF(btrim(v_row->>'notes'), '');
      v_ref := NULLIF(btrim(v_row->>'ref'), '');
      v_kind := COALESCE(NULLIF(btrim(v_row->>'kind'), ''), CASE WHEN v_minor < 0 THEN 'expense' ELSE 'income' END);
      v_cat_id := NULLIF(v_row->>'category_id', '')::bigint;
      v_transfer_acc_id := NULLIF(v_row->>'transfer_account_id', '')::bigint;
      v_rule_key := NULLIF(btrim(v_row->>'rule_key'), '');

      IF v_date IS NULL OR v_minor IS NULL OR v_minor = 0 THEN
        RAISE EXCEPTION 'Invalid date or zero amount';
      END IF;

      IF v_payee IS NULL OR (v_cat_id IS NULL AND v_kind <> 'transfer') THEN
        SELECT
          COALESCE(v_payee, r.payee_name),
          COALESCE(v_cat_id, r.category_id)
        INTO v_payee, v_cat_id
        FROM public.rules r
        WHERE r.user_id = v_uid
          AND r.is_active = true
          AND upper(v_narr) LIKE '%' || upper(r.search_term) || '%'
        ORDER BY r.priority ASC, length(r.search_term) DESC
        LIMIT 1;
      END IF;

      IF v_rule_key IS NOT NULL AND length(v_rule_key) >= 3 AND v_payee IS NOT NULL THEN
        IF EXISTS (
          SELECT 1 FROM public.rules
          WHERE user_id = v_uid AND upper(search_term) = upper(v_rule_key)
        ) THEN
          UPDATE public.rules
          SET name = v_payee,
              payee_name = v_payee,
              category_id = COALESCE(v_cat_id, category_id),
              is_active = true
          WHERE user_id = v_uid AND upper(search_term) = upper(v_rule_key);
        ELSE
          INSERT INTO public.rules (user_id, name, search_term, payee_name, category_id, priority, is_active)
          VALUES (v_uid, v_payee, v_rule_key, v_payee, v_cat_id, 100, true);
        END IF;
      END IF;

      v_seq_key := v_date::text || '|' || v_minor::text || '|' || COALESCE(v_ref, upper(left(v_narr, 48)));
      v_day_seq := COALESCE((v_seq_map->>v_seq_key)::integer, 0) + 1;
      v_seq_map := jsonb_set(v_seq_map, ARRAY[v_seq_key], to_jsonb(v_day_seq), true);

      v_hash := encode(
        sha256(
          convert_to(
            p_account_id::text || '|' || v_seq_key || '|seq=' || v_day_seq::text,
            'UTF8'
          )
        ),
        'hex'
      );

      IF EXISTS (
        SELECT 1 FROM public.transactions
        WHERE user_id = v_uid AND dedupe_hash = v_hash AND voided_at IS NULL
      ) THEN
        v_skipped := v_skipped + 1;
        CONTINUE;
      END IF;

      IF v_kind = 'transfer' AND v_transfer_acc_id IS NOT NULL AND v_transfer_acc_id <> p_account_id THEN
        v_counter_acc := v_transfer_acc_id;
        v_cat_id := NULL;
      ELSIF v_minor < 0 THEN
        v_kind := 'expense';
        v_counter_acc := v_exp_acc;
        v_cat_id := COALESCE(v_cat_id, v_default_exp_cat);
      ELSE
        v_kind := 'income';
        v_counter_acc := v_inc_acc;
        v_cat_id := COALESCE(v_cat_id, v_default_inc_cat);
      END IF;

      INSERT INTO public.transactions (
        user_id, txn_date, payee, narration, notes, kind, dedupe_hash, external_ref, statement_balance_minor
      ) VALUES (
        v_uid, v_date, COALESCE(v_payee, 'Bank Import'), v_narr, v_notes, v_kind, v_hash, v_ref, v_bal_minor
      ) RETURNING id INTO v_txn_id;

      INSERT INTO public.postings (user_id, txn_id, account_id, amount_minor, category_id)
      VALUES
        (v_uid, v_txn_id, p_account_id, v_minor, NULL),
        (v_uid, v_txn_id, v_counter_acc, -v_minor, v_cat_id);

      v_txn_ids := array_append(v_txn_ids, v_txn_id);
      v_inserted := v_inserted + 1;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed || jsonb_build_array(
        jsonb_build_object('row', v_idx, 'reason', SQLERRM)
      );
    END;
  END LOOP;

  -- One batch row per import that actually inserted rows, stamped onto every
  -- transaction this call inserted. Skipped (duplicate) rows belong to no
  -- batch; failed rows were never inserted.
  IF v_inserted > 0 AND v_has_batch_cols THEN
    INSERT INTO public.import_batches (user_id, account_id, filename, row_count)
    VALUES (v_uid, p_account_id, p_file_name, v_inserted)
    RETURNING id INTO v_batch_id;

    UPDATE public.transactions
    SET import_batch_id = v_batch_id
    WHERE id = ANY (v_txn_ids);
  END IF;

  RETURN jsonb_build_object(
    'batch_id', v_batch_id,
    'inserted', v_inserted,
    'skipped', v_skipped,
    'failed', v_failed
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- READ-ONLY verification (run after the migration):
--
-- select column_name, is_nullable
-- from information_schema.columns
-- where table_schema = 'public' and table_name = 'import_batches'
--   and column_name in ('filename','account_id','row_count','rolled_back_at','created_at')
--   order by column_name;
-- -- Expect five rows (account_id/created_at already existed).
--
-- select polname, pg_get_policydef(oid)
-- from pg_policy
-- where polrelid = 'public.import_batches'::regclass;
-- -- Expect the four import_batches_select/_insert/_update/_delete policies
-- -- (plus the legacy import_batches_owner_all), each user_id = auth.uid().
--
-- select count(*) from public.import_batches;
-- select count(*) from public.transactions where import_batch_id is not null;
-- -- Both 0 until the next bank CSV import is committed.
-- ---------------------------------------------------------------------------
