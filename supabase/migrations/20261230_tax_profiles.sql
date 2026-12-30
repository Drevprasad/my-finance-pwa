-- Tax Hub Phase 2A — `tax_profiles`: one row per (user, portfolio_owner, FY)
-- holding the owner's salary-profile inputs (payslip or Form 16), old-regime
-- deduction caps, other income and taxes already paid, so the pure
-- New-vs-Old comparison engine (lib/tax/rules.ts + lib/tax/taxProfileCalc.ts)
-- can project a full FY and recommend a regime.
--
-- Conventions (match supabase/migrations/20261220_investment_holdings.sql):
--   portfolio_owner  = normalized-lowercase VR "Name:" header key, NOT NULL.
--   fy               = 'FY 2026-27' label, exactly as getIndianFY() in
--                      lib/investments/taxEngine.ts emits it.
--   data             = structured JSONB; every money field inside is integer
--                      paise ('*_minor'), never rupees/floats.
--   RLS              = owner-only, user_id = auth.uid(), mirroring the
--                      *_owner_all policies above. Owner-scoped table: no
--                      viewer/sharing policy (unlike the lite_* tables in
--                      20261119_dad_sharing.sql).

create table if not exists public.tax_profiles (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid        not null default auth.uid()
                    references auth.users(id) on delete cascade,
  portfolio_owner   text        not null,
  fy                text        not null,
  age_group         text        not null default 'below_60'
                    check (age_group in ('below_60','senior_60_79','super_80_plus')),
  input_mode        text        not null default 'payslip'
                    check (input_mode in ('payslip','form16')),
  data              jsonb       not null default '{}'::jsonb,
  updated_at        timestamptz not null default now(),
  unique (user_id, portfolio_owner, fy)
);

alter table public.tax_profiles enable row level security;
alter table public.tax_profiles force row level security;

-- updated_at trigger (reuses public.set_updated_at from
-- supabase/migrations/20261119_dad_sharing.sql).
create trigger tax_profiles_set_updated_at
  before update on public.tax_profiles
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS: owner-only select/insert/update/delete, standard auth.uid() = user_id.
-- ---------------------------------------------------------------------------
create policy tax_profiles_select on public.tax_profiles
  for select to authenticated
  using (user_id = auth.uid());

create policy tax_profiles_insert on public.tax_profiles
  for insert to authenticated
  with check (user_id = auth.uid());

create policy tax_profiles_update on public.tax_profiles
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy tax_profiles_delete on public.tax_profiles
  for delete to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- READ-ONLY verification (run after the migration):
--
-- select polname, pg_get_policydef(oid)
-- from pg_policy
-- where polrelid = 'public.tax_profiles'::regclass;
--
-- Expect four rows: tax_profiles_select / _insert / _update / _delete, each
-- scoped to user_id = auth.uid().
-- ---------------------------------------------------------------------------
