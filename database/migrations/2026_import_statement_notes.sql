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

      v_inserted := v_inserted + 1;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed || jsonb_build_array(
        jsonb_build_object('row', v_idx, 'reason', SQLERRM)
      );
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'batch_id', NULL,
    'inserted', v_inserted,
    'skipped', v_skipped,
    'failed', v_failed
  );
END;
$$;
