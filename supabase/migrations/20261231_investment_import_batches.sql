-- Investment Import Batch Tracking — Phase 1 of import history / rollback.
-- One row per investment file import (Zerodha Tradebook, Groww MF, NPS CRA,
-- Value Research), so a later UI phase can list recent imports and roll one
-- back: delete the batch's investment_transactions, replay the FIFO holding
-- recompute for every touched instrument key, drop holdings the batch created
-- when nothing remains, and stamp rolled_back_at.
--
-- Conventions (match supabase/migrations/20261230_tax_profiles.sql):
--   portfolio_owner  = normalized-lowercase VR "Name:" header key, NOT NULL.
--   asset_class      = the batch's dominant class: 'stock' | 'mf' | 'nps' |
--                      'mixed' (a VR statement file can span classes).
--   touched_keys / created_holding_keys = instrument_key arrays the import
--                      touched / newly created (rollback inputs).
--   RLS              = owner-only, user_id = auth.uid(), four separate
--                      _select/_insert/_update/_delete policies, mirroring
--                      tax_profiles_*.
--
-- The link column on investment_transactions is ADDITIVE ONLY: nullable,
-- ON DELETE SET NULL, indexed for the rollback lookup. No existing rows are
-- changed; helpers in lib/investments/importBatches.ts stamp it at insert
-- time and degrade gracefully while this migration is not yet applied.

create table if not exists public.investment_import_batches (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid        not null
                        references auth.users(id) on delete cascade,
  portfolio_owner       text        not null,
  source                text        not null,
  asset_class           text        not null
                        check (asset_class in ('stock','mf','nps','mixed')),
  filename              text        not null,
  row_count             integer     not null default 0,
  touched_keys          text[]      not null default '{}',
  created_holding_keys  text[]      not null default '{}',
  rolled_back_at        timestamptz,
  created_at            timestamptz not null default now()
);

alter table public.investment_import_batches enable row level security;
alter table public.investment_import_batches force row level security;

-- ---------------------------------------------------------------------------
-- RLS: owner-only select/insert/update/delete, standard auth.uid() = user_id.
-- ---------------------------------------------------------------------------
drop policy if exists investment_import_batches_select on public.investment_import_batches;
create policy investment_import_batches_select on public.investment_import_batches
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists investment_import_batches_insert on public.investment_import_batches;
create policy investment_import_batches_insert on public.investment_import_batches
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists investment_import_batches_update on public.investment_import_batches;
create policy investment_import_batches_update on public.investment_import_batches
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists investment_import_batches_delete on public.investment_import_batches;
create policy investment_import_batches_delete on public.investment_import_batches
  for delete to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Nullable link: investment_transactions -> its import batch.
-- ON DELETE SET NULL so rolling a batch back by DELETING the batch row (not
-- just stamping rolled_back_at) never orphans transactions.
-- ---------------------------------------------------------------------------
alter table public.investment_transactions
  add column if not exists import_batch_id uuid
  references public.investment_import_batches(id) on delete set null;

create index if not exists investment_transactions_user_batch_idx
  on public.investment_transactions (user_id, import_batch_id);

-- ---------------------------------------------------------------------------
-- READ-ONLY verification (run after the migration):
--
-- select column_name, is_nullable
-- from information_schema.columns
-- where table_schema = 'public' and table_name = 'investment_transactions'
--   and column_name = 'import_batch_id';
-- -- Expect one row, is_nullable = YES.
--
-- select polname, pg_get_policydef(oid)
-- from pg_policy
-- where polrelid = 'public.investment_import_batches'::regclass;
-- -- Expect four rows: investment_import_batches_select / _insert / _update /
-- -- _delete, each scoped to user_id = auth.uid().
-- ---------------------------------------------------------------------------
