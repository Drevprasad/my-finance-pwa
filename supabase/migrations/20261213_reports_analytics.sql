-- Phase 2a: read-only reports analytics RPC.
-- Mirrors dashboard_summary(p_ranges, p_account_ids, p_category_ids) filtering so
-- income_minor / expense_minor match it exactly for the same inputs; adds category
-- breakdowns (expense + income), explicit granularity (incl. week for >62-day spans)
-- and a Top Payees aggregate. dashboard_summary is NOT modified.
create or replace function public.reports_analytics(
  p_ranges       jsonb    default null,
  p_account_ids  bigint[] default null,
  p_category_ids bigint[] default null,
  p_granularity  text     default 'auto',   -- 'auto' | 'day' | 'week' | 'month'
  p_top_n        integer  default 6
) returns jsonb
language sql stable
as $$
with r as (
  select (e->>'from')::date as f, (e->>'to')::date as t
  from jsonb_array_elements(
         case when jsonb_typeof(p_ranges) = 'array' then p_ranges else '[]'::jsonb end) e
),
matched as (
  select t.id, t.txn_date, t.payee
  from public.transactions t
  where t.voided_at is null
    and t.kind <> 'opening'
    and (not exists (select 1 from r)
         or exists (select 1 from r where t.txn_date between r.f and r.t))
    and (coalesce(cardinality(p_account_ids), 0) = 0
         or exists (select 1 from public.postings pa
                    where pa.txn_id = t.id and pa.account_id = any(p_account_ids)))
    -- category filter; -1 in p_category_ids matches category_id IS NULL legs
    and (coalesce(cardinality(p_category_ids), 0) = 0
         or exists (select 1 from public.postings pc
                    join public.accounts pca on pca.id = pc.account_id
                    where pc.txn_id = t.id
                      and (pc.category_id = any(p_category_ids)
                           or (pc.category_id is null
                               and pca.type in ('income', 'expense')
                               and -1 = any(p_category_ids)))))
),
post as (
  select p.txn_id, p.amount_minor, p.category_id, a.type as acc_type,
         m.txn_date, m.payee
  from public.postings p
  join matched m on m.id = p.txn_id
  join public.accounts a on a.id = p.account_id
  -- with a category filter, count only the selected category's income/expense legs
  -- (so split bills don't pull in their other categories); -1 matches category_id IS NULL
  where coalesce(cardinality(p_category_ids), 0) = 0
     or a.type not in ('income', 'expense')
     or p.category_id = any(p_category_ids)
     or (p.category_id is null and -1 = any(p_category_ids))
),
span as (select coalesce(max(txn_date) - min(txn_date), 0) as days from post),
-- 'auto' mirrors dashboard_summary: <= 62 days -> 'day', else 'month';
-- any invalid p_granularity value also falls back to 'auto'.
gran as (
  select case
           when p_granularity in ('day', 'week', 'month') then p_granularity
           when (select days from span) <= 62 then 'day'
           else 'month'
         end as g
),
tot as (
  select coalesce(sum(case when acc_type = 'income'  then -amount_minor end), 0) as income_minor,
         coalesce(sum(case when acc_type = 'expense' then  amount_minor end), 0) as expense_minor
  from post
),
ecats as (
  select coalesce(p.category_id, -1) as category_id,
         coalesce(c.name, 'Uncategorised') as name,
         sum(p.amount_minor) as amount_minor
  from post p
  left join public.categories c on c.id = p.category_id
  where p.acc_type = 'expense'
  group by 1, 2
  having sum(p.amount_minor) <> 0
),
incats as (
  select coalesce(p.category_id, -1) as category_id,
         coalesce(c.name, 'Uncategorised') as name,
         sum(-p.amount_minor) as amount_minor
  from post p
  left join public.categories c on c.id = p.category_id
  where p.acc_type = 'income'
  group by 1, 2
  having sum(-p.amount_minor) <> 0
),
periods as (
  select case g.g
           when 'day'   then to_char(p.txn_date, 'YYYY-MM-DD')
           when 'week'  then to_char(date_trunc('week', p.txn_date)::date, 'YYYY-MM-DD')
           else              to_char(p.txn_date, 'YYYY-MM')
         end as period,
         coalesce(sum(case when p.acc_type = 'income'  then -p.amount_minor end), 0) as income_minor,
         coalesce(sum(case when p.acc_type = 'expense' then  p.amount_minor end), 0) as expense_minor
  from post p cross join gran g
  group by 1
),
payees as (
  select lower(btrim(p.payee)) as pkey,
         min(btrim(p.payee)) as payee,
         sum(p.amount_minor) as amount_minor,
         count(distinct p.txn_id) as txn_count
  from post p
  where p.acc_type = 'expense'
    and nullif(btrim(coalesce(p.payee, '')), '') is not null
  group by 1
  having sum(p.amount_minor) > 0
)
select jsonb_build_object(
  'granularity', (select g from gran),
  'income_minor',  (select income_minor  from tot),
  'expense_minor', (select expense_minor from tot),
  'expenses_by_category', coalesce((
     select jsonb_agg(jsonb_build_object('category_id', category_id, 'name', name,
                                         'amount_minor', amount_minor)
                      order by amount_minor desc)
     from ecats), '[]'::jsonb),
  'income_by_category', coalesce((
     select jsonb_agg(jsonb_build_object('category_id', category_id, 'name', name,
                                         'amount_minor', amount_minor)
                      order by amount_minor desc)
     from incats), '[]'::jsonb),
  'by_period', coalesce((
     select jsonb_agg(jsonb_build_object('period', period,
                                         'income_minor', income_minor,
                                         'expense_minor', expense_minor)
                      order by period)
     from periods), '[]'::jsonb),
  'top_payees', coalesce((
     select jsonb_agg(jsonb_build_object('payee', payee,
                                         'amount_minor', amount_minor,
                                         'txn_count', txn_count)
                      order by amount_minor desc, payee asc)
     from (
       select payee, amount_minor, txn_count
       from payees
       order by amount_minor desc, payee asc
       limit greatest(1, least(coalesce(p_top_n, 6), 50))
     ) top_p), '[]'::jsonb)
);
$$;

revoke all on function public.reports_analytics(jsonb, bigint[], bigint[], text, integer) from public, anon;
grant execute on function public.reports_analytics(jsonb, bigint[], bigint[], text, integer) to authenticated;