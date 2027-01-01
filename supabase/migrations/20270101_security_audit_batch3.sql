-- ---------------------------------------------------------------------------
-- Security audit — Batch 3 (final hardening) — 2027-01-01
--
-- Fixes audit items #8 and #3 at the trigger level, plus create_transaction
-- RPC hardening (matching Batch 1). NO foreign keys or table columns are
-- altered — this migration is additive only (function + trigger + ACLs).
--
-- #8: a posting can never be moved off an existing transaction — txn_id is
--     immutable after INSERT.
-- #3: a posting's user_id must match the owner of its transaction, its
--     account and (when set) its category. Foreign keys alone do not prevent
--     cross-user references.
-- RPC: revoke anon/PUBLIC EXECUTE on create_transaction, grant to
--     authenticated (only caller is the owner app via .rpc()).
-- ---------------------------------------------------------------------------

-- 1. Owner-integrity guard on public.postings ---------------------------------
CREATE OR REPLACE FUNCTION public.enforce_posting_owner_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
declare
  v_txn_owner  uuid;
  v_acct_owner uuid;
  v_cat_owner  uuid;
begin
  -- #8: postings may never be re-parented onto a different transaction.
  if TG_OP = 'UPDATE' and NEW.txn_id <> OLD.txn_id then
    raise exception 'postings: txn_id cannot be changed (posting % is locked to transaction %)',
      NEW.id, OLD.txn_id
      using hint = 'Void the transaction instead; a posting can never be re-parented.';
  end if;

  -- #3: the posting owner must own every referenced row.
  if NEW.user_id is null then
    raise exception 'postings: user_id must be set';
  end if;

  select user_id into v_txn_owner
    from public.transactions
   where id = NEW.txn_id;
  if not found or v_txn_owner is distinct from NEW.user_id then
    raise exception 'postings: transaction % does not exist or belongs to another user',
      NEW.txn_id;
  end if;

  select user_id into v_acct_owner
    from public.accounts
   where id = NEW.account_id;
  if not found or v_acct_owner is distinct from NEW.user_id then
    raise exception 'postings: account % does not exist or belongs to another user',
      NEW.account_id;
  end if;

  if NEW.category_id is not null then
    select user_id into v_cat_owner
      from public.categories
     where id = NEW.category_id;
    if not found or v_cat_owner is distinct from NEW.user_id then
      raise exception 'postings: category % does not exist or belongs to another user',
        NEW.category_id;
    end if;
  end if;

  return NEW;
end;
$$;

DROP TRIGGER IF EXISTS postings_enforce_owner_integrity ON public.postings;
CREATE TRIGGER postings_enforce_owner_integrity
  BEFORE INSERT OR UPDATE ON public.postings
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_posting_owner_integrity();

-- 2. RPC hardening (matching Batch 1): create_transaction ----------------------
-- Only caller is the owner app (app/page.tsx:465, authenticated role).
REVOKE EXECUTE ON FUNCTION public.create_transaction(date, text, text, text, jsonb, text)
  FROM anon, PUBLIC;

GRANT EXECUTE ON FUNCTION public.create_transaction(date, text, text, text, jsonb, text)
  TO authenticated;

-- ---------------------------------------------------------------------------
-- READ-ONLY verification (run after the migration):
--
-- select tgname from pg_trigger
--  where tgrelid = 'public.postings'::regclass and not tgisinternal;
-- -- Expect BOTH: postings_ledger_integrity (existing) AND
-- --              postings_enforce_owner_integrity (new).
--
-- select has_function_privilege('anon',
--          'public.create_transaction(date, text, text, text, jsonb, text)', 'EXECUTE');
-- -- Expect: false
-- select has_function_privilege('authenticated',
--          'public.create_transaction(date, text, text, text, jsonb, text)', 'EXECUTE');
-- -- Expect: true
-- ---------------------------------------------------------------------------
