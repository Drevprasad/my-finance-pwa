-- Phase 7A — allow asset_class = 'nps' on the Live Investment tables.
-- ADDITIVE ONLY: no table changes, no data changes, no RLS changes.
--
-- The Phase 1 CHECKs (supabase/migrations/20261220_investment_holdings.sql:
--   investment_holdings.asset_class     check (asset_class in ('mf','stock','sgb'))
--   investment_transactions.asset_class check (asset_class in ('mf','stock','sgb'))
--   investment_holdings.price_source    check (price_source in ('vr_snapshot','amfi','yahoo'))
-- ) reject 'nps', so NPS holdings parsed from the VR NPS section and the
-- Protean/NSDL CRA transactions could not be inserted. This widens all three.
-- price_source gains 'npsnav' so the live refresh route can record where an NPS
-- NAV came from (app/api/holdings/refresh/route.ts) without lying with 'amfi'.
--
-- Constraint names are resolved from pg_catalog rather than hardcoded, so this
-- is safe even if the deployed database named them differently, and re-running
-- it is a no-op (the new constraint simply replaces the old one).

-- ---------------------------------------------------------------------------
do $$
declare
  c text;
begin
  -- investment_holdings.asset_class -> allow 'nps'
  for c in
    select conname from pg_constraint
    where conrelid = 'public.investment_holdings'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%asset_class%'
  loop
    execute format('alter table public.investment_holdings drop constraint %I', c);
  end loop;
  alter table public.investment_holdings
    add constraint investment_holdings_asset_class_check
    check (asset_class in ('mf','stock','sgb','nps'));

  -- investment_holdings.price_source -> allow 'npsnav'
  for c in
    select conname from pg_constraint
    where conrelid = 'public.investment_holdings'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%price_source%'
  loop
    execute format('alter table public.investment_holdings drop constraint %I', c);
  end loop;
  alter table public.investment_holdings
    add constraint investment_holdings_price_source_check
    check (price_source in ('vr_snapshot','amfi','yahoo','npsnav'));

  -- investment_transactions.asset_class -> allow 'nps'
  for c in
    select conname from pg_constraint
    where conrelid = 'public.investment_transactions'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%asset_class%'
  loop
    execute format('alter table public.investment_transactions drop constraint %I', c);
  end loop;
  alter table public.investment_transactions
    add constraint investment_transactions_asset_class_check
    check (asset_class in ('mf','stock','sgb','nps'));
end $$;

-- NOTE: investment_transactions.txn_type is deliberately NOT widened here.
-- CRA billing rows ("Billing for Q...") are stored as the already-permitted
-- 'expense'; lib/investments/npsCsvParser.ts maps them to 'expense'.

-- ---------------------------------------------------------------------------
-- READ-ONLY verification (run after the migration):
--
-- select conname, pg_get_constraintdef(oid)
-- from pg_constraint
-- where conrelid in ('public.investment_holdings'::regclass,
--                    'public.investment_transactions'::regclass)
--   and contype = 'c';
--
-- Expect three rows mentioning asset_class containing 'nps' and one
-- price_source containing 'npsnav'.