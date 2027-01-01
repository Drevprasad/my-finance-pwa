-- 1. Fix #4: allow 'manual' SGB price updates
ALTER TABLE public.investment_holdings
  DROP CONSTRAINT investment_holdings_price_source_check,
  ADD CONSTRAINT investment_holdings_price_source_check
    CHECK (price_source = ANY (ARRAY['vr_snapshot'::text, 'amfi'::text, 'yahoo'::text, 'npsnav'::text, 'manual'::text]));

-- 2. Fix #9 (DB side): prevent duplicate system accounts on concurrent logins
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounts_user_type_system
  ON public.accounts (user_id, type)
  WHERE subtype = 'system';

-- 3. Hardening from Q2: revoke anon/PUBLIC execute on SECURITY DEFINER RPCs
REVOKE EXECUTE ON FUNCTION
  public.ensure_defaults(),
  public.import_statement(bigint, jsonb, text, text),
  public.remove_account(bigint, text),
  public.set_account_opening_balance(bigint, bigint, date),
  public.update_transaction(bigint, date, text, text, text, jsonb, text),
  public.void_transactions(bigint[], text)
FROM anon, PUBLIC;

GRANT EXECUTE ON FUNCTION
  public.ensure_defaults(),
  public.import_statement(bigint, jsonb, text, text),
  public.remove_account(bigint, text),
  public.set_account_opening_balance(bigint, bigint, date),
  public.update_transaction(bigint, date, text, text, text, jsonb, text),
  public.void_transactions(bigint[], text)
TO authenticated;

-- 4. Minor cleanup from Q1: drop redundant {public} delete policy on accounts
DROP POLICY IF EXISTS "users delete own accounts" ON public.accounts;