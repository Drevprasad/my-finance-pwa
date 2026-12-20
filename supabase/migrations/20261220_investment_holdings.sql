-- Live Investment Tracking — Phase 1 schema.
-- Supersedes the ROADMAP backlog "investment tracking tables (instruments,
-- investment_txns)" entry. Owner-only RLS mirrors accounts_owner_all
-- (database/database_schema.sql:1548). Price ticks (Phase 2) write ONLY here —
-- never into transactions / postings.
--
-- Conventions (owner decisions, 2026-12-20):
--   portfolio_owner  = normalized-lowercase from the VR "Name:" header
--                      ('dattprasad' | 'ashokrao' | ...), NOT NULL.
--   amount_minor     = signed paise; outflow (buy/expense) negative,
--                      inflow (sell/dividend) positive — matches the ledger
--                      and standard XIRR math.
--   price history    = latest snapshot only, on investment_holdings.

-- ---------------------------------------------------------------------------
-- Current per-instrument holdings, one row per (user, owner, instrument).
-- A monthly re-upload UPSERTS this row and stale instrument_keys for the same
-- owner are removed by the uploader (fully exited positions must not linger).
-- ---------------------------------------------------------------------------
create table public.investment_holdings (
  id                   bigint generated always as identity primary key,
  user_id              uuid        not null default auth.uid()
                       references auth.users(id) on delete cascade,
  portfolio_owner      text        not null,
  instrument_key       text        not null,
  asset_class          text        not null
                       check (asset_class in ('mf','stock','sgb')),
  name                 text        not null,
  folio                text,
  symbol               text,          -- Phase 2: NSE / Yahoo ticker mapping
  category             text,          -- scheme category / sub-industry
  units                numeric     not null default 0,
  avg_cost_minor       bigint,        -- average cost per unit, paise
  purchase_cost_minor  bigint,        -- total acquisition cost, paise
  holdings_as_of_date  date,          -- the VR statement's "As of" date
  price_minor          bigint,        -- latest price (NAV / market price), paise
  price_as_of          date,
  price_source         text        not null default 'vr_snapshot'
                       check (price_source in ('vr_snapshot','amfi','yahoo')),
  source               text        not null default 'vr_holdings',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (user_id, portfolio_owner, instrument_key)
);

alter table public.investment_holdings enable row level security;
alter table public.investment_holdings force row level security;

create policy investment_holdings_owner_all on public.investment_holdings
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Idempotent transaction history (Phase 3 upload target).
-- dedup_hash makes re-uploading the same file a no-op even when units is NULL
-- (dividends etc.). txn_type includes VR's "Demerger Investment" /
-- "Demerger Redemption" exports.
-- ---------------------------------------------------------------------------
create table public.investment_transactions (
  id               bigint generated always as identity primary key,
  user_id          uuid        not null default auth.uid()
                   references auth.users(id) on delete cascade,
  portfolio_owner  text        not null,
  holding_id       bigint      references public.investment_holdings(id)
                   on delete set null,
  txn_date         date        not null,
  txn_type         text        not null
                   check (txn_type in ('buy','sell','split','bonus','dividend',
                                      'switch','expense','demerger_in','demerger_out')),
  instrument_key   text        not null,
  asset_class      text        not null check (asset_class in ('mf','stock','sgb')),
  name             text,
  units            numeric,
  price_minor      bigint,
  amount_minor     bigint      not null,  -- signed paise: buy/expense -, sell/+ inflow +
  source           text        not null default 'vr_history',
  external_ref     text,
  dedup_hash       text        not null,
  created_at       timestamptz not null default now(),
  unique (user_id, portfolio_owner, dedup_hash)
);

alter table public.investment_transactions enable row level security;
alter table public.investment_transactions force row level security;

create policy investment_transactions_owner_all on public.investment_transactions
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());