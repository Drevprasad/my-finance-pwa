-- Native Family Fixed Deposits — schema for the /investments FixedDepositsPanel.
-- Owner-only RLS mirrors 20261220_investment_holdings.sql (enable + FORCE row
-- level security, policy `user_id = auth.uid()`). FDs are tracked natively
-- here — never written into transactions / postings / investment_holdings, so
-- balances, XIRR and the tax engine stay untouched.
--
-- Conventions (owner decisions, locked Phase 1 audit):
--   portfolio_owner      = individual owner slug ('dattprasad' | 'ashokrao' |
--                          'mandakini' | ...), NEVER 'all' / 'family'; the
--                          Family view is a client-side rollup of slugs.
--   principal_minor      = signed-free paise, always > 0 (an FD is an outflow).
--   interest_rate_pct    = annual rate in percent, 0–30 (numeric(5,2)).
--   payout_mode          = 'cumulative' (quarterly compounding accrues into
--                          value) | 'monthly' | 'quarterly' | 'annual'
--                          (interest pays out to the bank; value = principal).
--   status               = 'active' | 'matured' | 'closed'. matured/closed are
--                          history — kept, never hard-deleted; only 'active'
--                          (including overdue-maturity rows) counts toward
--                          active portfolio totals.
--   maturity_amount_minor = actual amount received at maturity/close, entered
--                          via the Close / Mature modal; NULL when unknown.

create table public.fixed_deposits (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid        not null default auth.uid()
                         references auth.users(id) on delete cascade,
  portfolio_owner        text        not null,
  bank_name              text        not null,
  label                  text,
  principal_minor        bigint      not null
                         check (principal_minor > 0),
  interest_rate_pct      numeric(5,2) not null
                         check (interest_rate_pct >= 0 and interest_rate_pct <= 30),
  start_date             date        not null,
  maturity_date          date        not null
                         check (maturity_date >= start_date),
  payout_mode            text        not null
                         check (payout_mode in ('cumulative','monthly','quarterly','annual')),
  status                 text        not null default 'active'
                         check (status in ('active','matured','closed')),
  matured_on             date,
  maturity_amount_minor  bigint,
  notes                  text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

-- Owner-scoped lookups: the panel filters by (user_id, portfolio_owner, status).
create index fixed_deposits_owner_status_idx
  on public.fixed_deposits (user_id, portfolio_owner, status);

alter table public.fixed_deposits enable row level security;
alter table public.fixed_deposits force row level security;

create policy fixed_deposits_owner_all on public.fixed_deposits
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
