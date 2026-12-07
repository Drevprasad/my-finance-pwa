create or replace function public.search_transaction_ids(
  p_query      text    default null,
  p_from       date    default null,
  p_to         date    default null,
  p_kind       text    default null,
  p_account_id bigint  default null,
  p_limit      integer default 100,
  p_offset     integer default 0
) returns setof bigint
language sql stable
as $$
  with parsed as (
    select
      nullif(btrim(coalesce(p_query, '')), '') as txt,
      '%' || replace(replace(replace(btrim(coalesce(p_query, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pat,
      regexp_replace(btrim(coalesce(p_query, '')), '[₹,[:space:]]', '', 'g') as num_txt,
      lower(btrim(coalesce(p_query, ''))) as lq
  ),
  flags as (
    select txt, pat, lq,
           case when num_txt ~ '^[0-9]{1,12}$'
                then num_txt::bigint end as int_val,
           case when num_txt ~ '^[0-9]{1,12}\.[0-9]{1,2}$'
                then round(num_txt::numeric * 100)::bigint end as dec_minor
    from parsed
  )
  select t.id
  from public.transactions t
  cross join flags f
  where t.voided_at is null
    and t.kind <> 'opening'
    and (p_from is null or t.txn_date >= p_from)
    and (p_to   is null or t.txn_date <= p_to)
    and (p_kind is null or p_kind = 'all' or t.kind = p_kind)
    and (p_account_id is null or exists (
          select 1 from public.postings a
          where a.txn_id = t.id and a.account_id = p_account_id))
    and (
      f.txt is null
      or coalesce(t.payee, '')     ilike f.pat escape '\'
      or coalesce(t.narration, '') ilike f.pat escape '\'
      or coalesce(t.notes, '')     ilike f.pat escape '\'
      or exists (select 1
                 from public.postings sp
                 join public.categories c on c.id = sp.category_id
                 where sp.txn_id = t.id and c.name ilike f.pat escape '\')
      or (f.int_val is not null and exists (select 1 from public.postings sp
                 where sp.txn_id = t.id and abs(sp.amount_minor) / 100 = f.int_val))
      or (f.dec_minor is not null and exists (select 1 from public.postings sp
                 where sp.txn_id = t.id and abs(sp.amount_minor) = f.dec_minor))
      or (f.lq in ('expense','expenses','income','transfer','transfers')
          and t.kind = rtrim(f.lq, 's'))
    )
  order by t.txn_date desc, t.id desc
  limit greatest(p_limit, 1) offset greatest(p_offset, 0);
$$;

revoke all on function public.search_transaction_ids(text, date, date, text, bigint, integer, integer) from public, anon;
grant execute on function public.search_transaction_ids(text, date, date, text, bigint, integer, integer) to authenticated;
