-- Fix import accounting-integrity issues #1 (cross-account transfers) and
-- #2 (false-positive duplicate skips) — audit Batch 2.
--
-- Replaces public.import_statement with the body from
-- 20261231_bank_import_batch_tracking.sql plus:
--
-- A. Ownership validation (hardening):
--    - p_account_id ownership check is kept verbatim.
--    - a row-supplied category_id must belong to v_uid, else the row is
--      rejected into v_failed.
--    - transfer rows with a missing, self-referencing, foreign or system
--      counterpart account are REJECTED ('transfer: missing or invalid
--      counterpart account') instead of silently falling back to
--      income/expense (the legacy IF/ELSIF downgraded them). The
--      counterpart must also belong to v_uid — this function is
--      SECURITY DEFINER, so RLS would not catch a foreign account id.
--
-- B. Dual-hash dedupe (fixes #2):
--    - v_hash_legacy is the previous formula verbatim (account_id |
--      date|amount|ref-or-upper-48-narration | seq=N). Existing rows keep
--      their legacy hashes — NO backfill — so re-importing pre-migration
--      statements still matches and skips exactly as before.
--    - v_hash_new is built from RAW statement fields only (account id,
--      date, amount, ref, FULL narration, balance) plus a content-derived
--      occurrence index n (identical keys seen in THIS call + 1).
--      User-editable payee/rule_key are excluded and the weak 48-char
--      narration prefix is gone, so two genuinely distinct transactions
--      with a generic/reused ref no longer collide.
--    - a row is skipped when an ACTIVE (voided_at IS NULL) transaction of
--      this user matches EITHER hash; newly inserted rows store
--      v_hash_new. The partial unique index uq_transactions_active_dedupe
--      (database/database_schema.sql:1416) stays as the backstop.
--    - NOTE: occurrence n is per-call, so a file containing 2+ identical
--      rows can still renumber on a PARTIAL re-import — unavoidable
--      ambiguity, same class as the legacy seq behaviour.
--
-- C. Mirrored cross-account transfer detection (fixes #1a):
--    - after hash dedupe, a transfer row checks whether an ACTIVE
--      transfer txn of this user within txn_date +/- 3 days already has
--      BOTH legs of this exact movement (posting on p_account_id equal to
--      v_minor AND posting on the counterpart equal to -v_minor).
--    - each existing txn absorbs at most ONE row of this call
--      (v_matched_txn_ids), and txns inserted by THIS call are never
--      mirrors of each other (v_txn_ids exclusion), so two identical
--      same-day transfers in one statement both import when no external
--      mirror exists.
--    - a matched row is skipped and reported with reason
--      'mirrored_transfer' + matched_txn_id.
--
-- D. Additive return payload: batch_id / inserted / skipped / failed are
--    unchanged; skipped_detail is added:
--      [{row, date, amount_minor, narration,
--        reason: 'duplicate' | 'mirrored_transfer', matched_txn_id?}]
--
-- No existing rows or columns are touched. Signature, SECURITY DEFINER and
-- search_path are unchanged.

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
  v_skipped_detail jsonb := '[]'::jsonb;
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
  v_key_map jsonb := '{}'::jsonb;
  v_key_new text;
  v_occurrence integer;
  v_hash_legacy text;
  v_hash_new text;
  v_txn_id bigint;
  v_txn_ids bigint[] := '{}';
  v_matched_txn_ids bigint[] := '{}';
  v_matched_txn_id bigint;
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

      -- A row-supplied category must belong to this user.
      IF v_cat_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.categories WHERE id = v_cat_id AND user_id = v_uid
      ) THEN
        RAISE EXCEPTION 'Category does not belong to this user';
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

      -- Legacy hash: previous formula verbatim, so pre-migration rows keep
      -- matching on re-import (no backfill).
      v_seq_key := v_date::text || '|' || v_minor::text || '|' || COALESCE(v_ref, upper(left(v_narr, 48)));
      v_day_seq := COALESCE((v_seq_map->>v_seq_key)::integer, 0) + 1;
      v_seq_map := jsonb_set(v_seq_map, ARRAY[v_seq_key], to_jsonb(v_day_seq), true);

      v_hash_legacy := encode(
        sha256(
          convert_to(
            p_account_id::text || '|' || v_seq_key || '|seq=' || v_day_seq::text,
            'UTF8'
          )
        ),
        'hex'
      );

      -- New hash: raw statement fields only (no user-editable payee/rule_key),
      -- full narration, plus a content-derived occurrence index so N identical
      -- rows in one file still get N distinct hashes.
      v_key_new := p_account_id::text || '|' || v_date::text || '|' || v_minor::text
        || '|' || COALESCE(v_ref, '') || '|' || v_narr || '|' || COALESCE(v_bal_minor::text, '');
      v_occurrence := COALESCE((v_key_map->>v_key_new)::integer, 0) + 1;
      v_key_map := jsonb_set(v_key_map, ARRAY[v_key_new], to_jsonb(v_occurrence), true);

      v_hash_new := encode(
        sha256(
          convert_to(v_key_new || '|n=' || v_occurrence::text, 'UTF8'),
          'hex'
        ),
        'hex'
      );

      IF EXISTS (
        SELECT 1 FROM public.transactions
        WHERE user_id = v_uid
          AND voided_at IS NULL
          AND (dedupe_hash = v_hash_legacy OR dedupe_hash = v_hash_new)
      ) THEN
        v_skipped := v_skipped + 1;
        v_skipped_detail := v_skipped_detail || jsonb_build_array(
          jsonb_build_object(
            'row', v_idx,
            'date', v_date,
            'amount_minor', v_minor,
            'narration', v_narr,
            'reason', 'duplicate'
          )
        );
        CONTINUE;
      END IF;

      IF v_kind = 'transfer' THEN
        -- Transfer rows must name a real, owned, non-system counterpart
        -- account other than the import target — never silently fall back
        -- to income/expense.
        IF v_transfer_acc_id IS NULL
          OR v_transfer_acc_id = p_account_id
          OR NOT EXISTS (
            SELECT 1 FROM public.accounts
            WHERE id = v_transfer_acc_id
              AND user_id = v_uid
              AND subtype <> 'system'
          )
        THEN
          RAISE EXCEPTION 'transfer: missing or invalid counterpart account';
        END IF;

        v_counter_acc := v_transfer_acc_id;
        v_cat_id := NULL;

        -- Mirrored cross-account transfer: the counterpart side may have
        -- already booked this exact movement. Each existing txn absorbs at
        -- most one row of this call so identical same-day transfers still
        -- both import when no mirror exists.
        v_matched_txn_id := NULL;
        SELECT t.id INTO v_matched_txn_id
        FROM public.transactions t
        WHERE t.user_id = v_uid
          AND t.kind = 'transfer'
          AND t.voided_at IS NULL
          AND t.txn_date BETWEEN v_date - 3 AND v_date + 3
          AND NOT (t.id = ANY (v_matched_txn_ids))
          AND NOT (t.id = ANY (v_txn_ids))
          AND EXISTS (
            SELECT 1 FROM public.postings p
            WHERE p.txn_id = t.id
              AND p.user_id = v_uid
              AND p.account_id = p_account_id
              AND p.amount_minor = v_minor
          )
          AND EXISTS (
            SELECT 1 FROM public.postings p
            WHERE p.txn_id = t.id
              AND p.user_id = v_uid
              AND p.account_id = v_transfer_acc_id
              AND p.amount_minor = -v_minor
          )
        ORDER BY t.txn_date, t.id
        LIMIT 1;

        IF v_matched_txn_id IS NOT NULL THEN
          v_skipped := v_skipped + 1;
          v_skipped_detail := v_skipped_detail || jsonb_build_array(
            jsonb_build_object(
              'row', v_idx,
              'date', v_date,
              'amount_minor', v_minor,
              'narration', left(v_narr, 80),
              'reason', 'mirrored_transfer',
              'matched_txn_id', v_matched_txn_id
            )
          );
          v_matched_txn_ids := array_append(v_matched_txn_ids, v_matched_txn_id);
          CONTINUE;
        END IF;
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
        v_uid, v_date, COALESCE(v_payee, 'Bank Import'), v_narr, v_notes, v_kind, v_hash_new, v_ref, v_bal_minor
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
    'failed', v_failed,
    'skipped_detail', v_skipped_detail
  );
END;
$$;

-- Execution grants: authenticated only (mirrors
-- 20270101_security_audit_batch1.sql; REVOKE ALL on a function is EXECUTE and
-- is idempotent).
REVOKE ALL ON FUNCTION public.import_statement(bigint, jsonb, text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.import_statement(bigint, jsonb, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- READ-ONLY verification (run after the migration):
--
-- select pg_get_functiondef('public.import_statement(bigint, jsonb, text, text)'::regprocedure)
--   like '%mirrored_transfer%';
-- -- Expect true (new body deployed).
--
-- select count(*) from public.import_batches;
-- -- Unchanged by this migration (additive only).
--
-- -- Re-importing a pre-migration statement still skips via the legacy hash:
-- select count(*) from public.transactions
-- where user_id = auth.uid() and voided_at is null and dedupe_hash is not null;
-- -- Legacy rows keep their old hashes; new imports store v_hash_new.
-- ---------------------------------------------------------------------------
