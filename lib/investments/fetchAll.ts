import { getSupabase } from '@/lib/supabase';

/**
 * PostgREST caps every response at 1000 rows (Supabase default), so a plain
 * `.select('*')` silently truncates tables larger than that — with 1,505
 * transaction rows the newest 505 would be dropped. Page through the table in
 * 1,000-row `.range()` chunks until a short page proves we have everything.
 */
const PAGE = 1000;
/** Hard cap: 20 pages × 1,000 rows = 20,000. Bounds the loop even if a page
 *  never returns short (pathological growth), so the fetch can't spin forever. */
const MAX_PAGES = 20;

export async function fetchAllInvestmentRows<T>(
  table: 'investment_transactions' | 'investment_holdings',
  select: string,
  order?: string,
): Promise<{ rows: T[]; error: string | null }> {
  const db = getSupabase();
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE;
    let query = db.from(table).select(select).range(from, from + PAGE - 1);
    if (order) query = query.order(order);
    const { data, error } = await query;
    if (error) return { rows, error: error.message };
    const chunk = (data as T[]) ?? [];
    rows.push(...chunk);
    if (chunk.length < PAGE) return { rows, error: null };
  }
  return { rows, error: null };
}