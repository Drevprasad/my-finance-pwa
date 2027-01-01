-- Audit fix #6: net_worth_trajectory corrections (supersedes 20261215_net_worth_trajectory.sql).
-- 1) Historical monthly balances now INCLUDE inactive/deactivated accounts: the global
--    `is_active` filter is removed, because a month-end balance must reflect every
--    posting up to that month even if the account is deactivated today.
-- 2) Asset accounts with subtype = 'other' are no longer dropped from net worth: they
--    roll up into a new `other_minor` bucket and are included in net_worth_minor:
--      net_worth_minor = liquid + fd + investments + other - liabilities
--    (NetWorthPoint in lib/types.ts gains the matching `other_minor` field.)
-- Everything else is unchanged from 20261215: system subtype excluded, opening rows
-- included, voided rows excluded, contiguous zero-filled months, leading all-zero
-- months trimmed, LANGUAGE sql => security invoker (caller RLS on
-- accounts/postings/transactions applies, same pattern as investment_trend).
create or replace function public.net_worth_trajectory(p_months integer default 24)
returns jsonb
language sql stable
as $$
with today as (
  select (now() at time zone 'Asia/Kolkata')::date as d
),
bounds as (
  select t.d as today,
         date_trunc('month', t.d)::date as first_month,
         least(greatest(coalesce(p_months, 24), 1), 60)::int as n_months
  from today t
),
months as (
  select to_char(g, 'YYYY-MM') as period,
         least((g + interval '1 month' - interval '1 day')::date, b.today) as as_of
  from bounds b,
       lateral generate_series(b.first_month - (b.n_months - 1) * interval '1 month',
                               b.first_month, interval '1 month') g
),
accts as (
  -- No is_active filter: deactivated accounts still count for their historical months.
  select a.id, a.type, a.subtype
  from public.accounts a
  where a.subtype <> 'system'
    and a.type in ('asset', 'liability')
),
bal as (
  select m.period, m.as_of,
         coalesce(sum(p.amount_minor) filter (
           where a.type = 'asset' and a.subtype in ('bank', 'cash', 'wallet')), 0)::bigint as liquid_minor,
         coalesce(sum(p.amount_minor) filter (
           where a.type = 'asset' and a.subtype = 'fd'), 0)::bigint as fd_minor,
         coalesce(sum(p.amount_minor) filter (
           where a.type = 'asset' and a.subtype = 'investment'), 0)::bigint as investments_minor,
         coalesce(sum(p.amount_minor) filter (
           where a.type = 'asset' and a.subtype = 'other'), 0)::bigint as other_minor,
         (-coalesce(sum(p.amount_minor) filter (where a.type = 'liability'), 0))::bigint as liabilities_minor
  from months m
  join accts a on true
  join public.postings p on p.account_id = a.id
  join public.transactions t on t.id = p.txn_id
   and t.voided_at is null
   and t.txn_date <= m.as_of
  group by m.period, m.as_of
),
filled as (
  -- Zero-fill months with no postings so the series stays contiguous.
  select m.period, m.as_of,
         coalesce(b.liquid_minor, 0)      as liquid_minor,
         coalesce(b.fd_minor, 0)          as fd_minor,
         coalesce(b.investments_minor, 0) as investments_minor,
         coalesce(b.other_minor, 0)       as other_minor,
         coalesce(b.liabilities_minor, 0) as liabilities_minor
  from months m
  left join bal b on b.period = m.period
),
first_kept as (
  -- D3: trim leading all-zero months; if every month is all-zero, keep only the latest.
  select coalesce(
           (select min(period) from filled
             where liquid_minor <> 0 or fd_minor <> 0
                or investments_minor <> 0 or other_minor <> 0
                or liabilities_minor <> 0),
           (select max(period) from filled)
         ) as p
)
select jsonb_build_object('months', coalesce(jsonb_agg(jsonb_build_object(
    'period',            f.period,
    'as_of',             f.as_of,
    'liquid_minor',      f.liquid_minor,
    'fd_minor',          f.fd_minor,
    'investments_minor', f.investments_minor,
    'other_minor',       f.other_minor,
    'liabilities_minor', f.liabilities_minor,
    'net_worth_minor',   f.liquid_minor + f.fd_minor + f.investments_minor + f.other_minor - f.liabilities_minor
  ) order by f.period), '[]'::jsonb))
from filled f
where f.period >= (select p from first_kept);
$$;

revoke all on function public.net_worth_trajectory(integer) from public, anon;
grant execute on function public.net_worth_trajectory(integer) to authenticated;
