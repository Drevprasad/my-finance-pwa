/**
 * Reports Excel export — report model builder (Phase E1).
 *
 * Reuses the exact queries the Reports page runs, so every exported total
 * equals the Reports cards by construction:
 *  - `dashboard_summary` — ALWAYS the 3-arg overload (the 1-arg overload does
 *    NOT exclude kind='opening'); current + previous period with the page's
 *    exact RPC args.
 *  - `reports_analytics` — same args as the page's primary call. Owner
 *    decision 3: with a category filter the Categories and Category x Month
 *    sheets show only the selected categories, so they reconcile with cards.
 *  - the aliased-embed transactions query (`fa`/`fc` postings!inner), ordered
 *    txn_date then id, page size 500, de-duplicated by id (owner decision 4).
 *
 * Owner decisions (2027-01):
 *  - any fetch error or safety-cap hit THROWS — the caller saves NO file;
 *  - transfers are listed but never counted as income or expense;
 *  - the category filter prunes income/expense legs exactly like
 *    dashboard_summary's `post` CTE (split bills count selected categories
 *    only);
 *  - balances ignore the category filter; the account filter selects accounts;
 *  - Opening = postings dated before `from` PLUS kind='opening' postings
 *    dated within the period; Closing = all postings up to `to`;
 *    Change = Closing − Opening. Non-contiguous selections span first start
 *    → last end (flagged via `nonContiguous` for the sheet header).
 *
 * No new SQL. Not imported by the normal Reports render path.
 */

import { addDaysISO } from '@/lib/dates';
import { getSupabase } from '@/lib/supabase';
import { idsOrNull, spanOf, type RangePayload } from '@/lib/reportFilters';
import type { AccountRow, CategoryRow, DashboardSummary, ReportsAnalytics, TxnRow } from '@/lib/types';

/** Page size for every paginated fetch (owner decision 4). */
const PAGE_SIZE = 500;
/** Safety caps — hitting either aborts the export (no file), owner decision 4. */
const TXN_CAP = 20_000;
const POSTING_CAP = 50_000;

export interface BuildReportInput {
  /** RPC date ranges — identical to the page's `payload` (empty = all time). */
  ranges: RangePayload[];
  /** Previous-period window (the page's prevInfo); null = no fair comparison. */
  prevRanges: RangePayload[] | null;
  accountIds: number[];
  categoryIds: number[];
  today: string;
  /** Human period text for the Summary header (the page's periodText). */
  periodText: string;
  /** Selectable accounts (active, non income/expense/equity) — the Accounts sheet set. */
  accounts: AccountRow[];
  categories: CategoryRow[];
}

export interface ExportTransaction {
  id: number;
  txnDate: string;
  payee: string;
  narration: string;
  category: string;
  kind: string;
  fromAccount: string | null;
  toAccount: string | null;
  /** Signed amount of the From leg when present, else the To leg; null if no real leg. */
  amountMinor: number | null;
  /** Pruned income sum (signed; refunds stay negative). Null for transfers / zero. */
  incomeMinor: number | null;
  /** Pruned expense sum (signed; refunds stay negative). Null for transfers / zero. */
  expenseMinor: number | null;
  notes: string;
  isTransfer: boolean;
}

export interface AccountBalanceRow {
  accountId: number;
  name: string;
  subtype: string;
  openingMinor: number;
  changeMinor: number;
  closingMinor: number;
}

export interface CatMonthRow {
  categoryId: number | null; // null = NULL-leg 'Uncategorised'
  name: string;
  byMonth: Record<string, number>; // 'YYYY-MM' -> expense minor
  totalMinor: number;
}

export interface ReportModel {
  ranges: RangePayload[];
  span: RangePayload | null;
  /** Previous-period window span (null = no fair comparison) — header metadata. */
  prevSpan: RangePayload | null;
  /** True when the selection leaves a gap: balances span first start → last end. */
  nonContiguous: boolean;
  today: string;
  summary: DashboardSummary;
  /** Null when no comparison window exists or its call failed — render blank, never zero. */
  prevSummary: DashboardSummary | null;
  /** Prev-period expense minor keyed by category name (Phase E2 print view).
   *  Null when no fair comparison exists — render blank, never zero. */
  prevExpenseByCategory: Record<string, number> | null;
  analytics: ReportsAnalytics;
  transactions: ExportTransaction[];
  catMonth: { months: string[]; rows: CatMonthRow[] };
  accountBalances: AccountBalanceRow[];
  transferCount: number;
  /** True when a category filter was active — the Accounts sheet must say balances ignore it. */
  categoryFilterActive: boolean;
  periodText: string;
  /** Resolved filter names for the Summary header (empty = no filter). */
  accountFilterNames: string[];
  categoryFilterNames: string[];
}

const REAL_TYPES = new Set(['asset', 'liability']);

/** Consecutive ranges touch (prev.to + 1 day === next.from)? */
function isContiguous(ranges: RangePayload[]): boolean {
  const sorted = [...ranges].sort((a, b) => (a.from < b.from ? -1 : 1));
  for (let i = 1; i < sorted.length; i++) {
    if (addDaysISO(sorted[i - 1].to, 1) !== sorted[i].from) return false;
  }
  return true;
}

/**
 * Build the full export model for the current period + account/category
 * filters. Throws (with a human-readable message) on any fetch error or
 * safety-cap hit — the caller must then save NO file.
 */
export async function buildReportModel(input: BuildReportInput): Promise<ReportModel> {
  const db = getSupabase();
  const { ranges, prevRanges, accountIds, categoryIds, today, accounts, categories, periodText } = input;
  const accIds = idsOrNull(accountIds);
  const catIds = idsOrNull(categoryIds);
  const span = spanOf(ranges);

  // 1. RPCs — identical args to the page's load(): cards reconcile by construction.
  const [sumRes, prevRes, analyticsRes] = await Promise.all([
    db.rpc('dashboard_summary', { p_ranges: ranges, p_account_ids: accIds, p_category_ids: catIds }),
    // Previous period, same filters. Failure or absence = blank comparison cells.
    prevRanges
      ? db.rpc('dashboard_summary', { p_ranges: prevRanges, p_account_ids: accIds, p_category_ids: catIds })
      : Promise.resolve({ data: null, error: null }),
    db.rpc('reports_analytics', {
      p_ranges: ranges,
      p_account_ids: accIds,
      p_category_ids: catIds,
      p_granularity: 'auto',
      p_top_n: 6,
    }),
  ]);
  if (sumRes.error) throw new Error(`dashboard_summary failed: ${sumRes.error.message}`);
  if (!sumRes.data) throw new Error('dashboard_summary returned no data.');
  if (analyticsRes.error) throw new Error(`reports_analytics failed: ${analyticsRes.error.message}`);
  const summary = sumRes.data as DashboardSummary;
  const analytics = analyticsRes.data as ReportsAnalytics;
  const prevSummary = prevRes && !prevRes.error ? ((prevRes.data as DashboardSummary | null) ?? null) : null;

  // 2. Transactions — ALL pages. Same select/embeds/filters as the page's list
  //    query, but ordered txn_date asc then id asc, page size 500, de-duped by id.
  const select = [
    'id,txn_date,payee,narration,notes,kind,voided_at',
    'postings(id,txn_id,account_id,amount_minor,category_id,accounts(name,type))',
    accountIds.length ? 'fa:postings!inner(account_id)' : '',
    categoryIds.length ? 'fc:postings!inner(category_id)' : '',
  ].filter(Boolean).join(',');
  const orFilter = ranges.map(r => `and(txn_date.gte.${r.from},txn_date.lte.${r.to})`).join(',');

  const txns: TxnRow[] = [];
  const seenIds = new Set<number>();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    let q = db
      .from('transactions')
      .select(select)
      .is('voided_at', null)
      .neq('kind', 'opening')
      .order('txn_date', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (ranges.length) q = q.or(orFilter);
    if (accountIds.length) q = q.in('fa.account_id', accountIds);
    if (categoryIds.length) q = q.in('fc.category_id', categoryIds);
    const { data, error } = await q;
    if (error) throw new Error(`Transactions fetch failed (offset ${offset}): ${error.message}`);
    const rows = (data ?? []) as unknown as TxnRow[];
    for (const r of rows) {
      if (!seenIds.has(r.id)) {
        seenIds.add(r.id);
        txns.push(r);
      }
    }
    if (rows.length < PAGE_SIZE) break;
    if (txns.length >= TXN_CAP) {
      throw new Error(`Transactions: safety cap of ${TXN_CAP} rows reached — export aborted, no file saved.`);
    }
  }

  // 3. Per-transaction export rows. Income/Expense apply dashboard_summary's
  //    leg-pruning rule; transfers stay listed but never counted.
  const catNameById = new Map<number, string>(categories.map(c => [c.id, c.name]));
  const transactions: ExportTransaction[] = txns.map(t => {
    const legs = t.postings ?? [];
    // Category label — house rule from the list UI (first leg carrying a category).
    const catLeg = legs.find(p => p.category_id != null);
    const category = (catLeg?.category_id != null && catNameById.get(catLeg.category_id))
      || (t.kind === 'transfer' ? 'Transfer' : 'Uncategorised');
    // Real (asset/liability) legs drive From/To/Amount.
    const realLegs = legs.filter(p => p.accounts != null && REAL_TYPES.has(p.accounts.type));
    const fromLeg = realLegs.find(p => p.amount_minor < 0) ?? null;
    const toLeg = realLegs.find(p => p.amount_minor > 0) ?? null;
    // Pruned sums — identical rule to dashboard_summary's `post` CTE: with a
    // category filter, only income/expense legs whose category_id is selected
    // count (NULL-leg rows never match; the UI never sends the -1 sentinel).
    let income = 0;
    let expense = 0;
    for (const p of legs) {
      const type = p.accounts?.type;
      if (type !== 'income' && type !== 'expense') continue;
      if (categoryIds.length && !(p.category_id != null && categoryIds.includes(p.category_id))) continue;
      if (type === 'income') income -= p.amount_minor;
      else expense += p.amount_minor;
    }
    const isTransfer = t.kind === 'transfer';
    return {
      id: t.id,
      txnDate: t.txn_date,
      payee: t.payee ?? '',
      narration: t.narration ?? '',
      category,
      kind: t.kind,
      fromAccount: fromLeg?.accounts?.name ?? null,
      toAccount: toLeg?.accounts?.name ?? null,
      amountMinor: fromLeg ? fromLeg.amount_minor : (toLeg ? toLeg.amount_minor : null),
      incomeMinor: isTransfer || income === 0 ? null : income,
      expenseMinor: isTransfer || expense === 0 ? null : expense,
      notes: t.notes ?? '',
      isTransfer,
    };
  });

  // 4. Category x Month — expense legs only (mirrors the Spending donut focus),
  //    pruned by the category filter like the RPCs; zero-total rows dropped
  //    (mirrors the SQL `having sum <> 0`).
  const catMonthMap = new Map<number | null, Record<string, number>>();
  for (const t of txns) {
    for (const p of t.postings ?? []) {
      if (p.accounts?.type !== 'expense') continue;
      if (categoryIds.length && !(p.category_id != null && categoryIds.includes(p.category_id))) continue;
      const key = p.category_id ?? null;
      const month = t.txn_date.slice(0, 7);
      const rec = catMonthMap.get(key) ?? {};
      rec[month] = (rec[month] ?? 0) + p.amount_minor;
      catMonthMap.set(key, rec);
    }
  }
  const months = [...new Set([...catMonthMap.values()].flatMap(r => Object.keys(r)))].sort();
  const catMonthRows: CatMonthRow[] = [...catMonthMap.entries()]
    .map(([categoryId, rec]) => ({
      categoryId,
      name: categoryId == null ? 'Uncategorised' : (catNameById.get(categoryId) ?? 'Uncategorised'),
      byMonth: rec,
      totalMinor: Object.values(rec).reduce((s, v) => s + v, 0),
    }))
    .filter(r => r.totalMinor !== 0)
    .sort((a, b) => b.totalMinor - a.totalMinor);

  // 5. Account opening / change / closing balances. The category filter never
  //    applies (owner decision 1); the account filter selects the accounts.
  //    Opening = postings dated before `from` + kind='opening' postings dated
  //    within the period; Closing = all postings up to `to`. Postings after
  //    `to` cannot affect any figure, so the fetch stops at `to` (all time =
  //    everything). Account filter: the page's selectable set when none is
  //    active (app/reports/page.tsx loadReference).
  const targetAccounts = accountIds.length
    ? accounts.filter(a => accountIds.includes(a.id))
    : accounts;
  const targetIds = targetAccounts.map(a => a.id);
  const agg = new Map<number, { opening: number; closing: number }>();
  for (const a of targetAccounts) agg.set(a.id, { opening: 0, closing: 0 });

  const fromISO = span?.from ?? null;
  const toISO = span?.to ?? null;
  let postingCount = 0;

  for (let offset = 0; ; offset += PAGE_SIZE) {
    let q = db
      .from('postings')
      .select('id,account_id,amount_minor,transactions!inner(txn_date,kind,voided_at)')
      .is('transactions.voided_at', null)
      .in('account_id', targetIds)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (toISO) q = q.lte('transactions.txn_date', toISO);
    const { data, error } = await q;
    if (error) throw new Error(`Postings fetch failed (offset ${offset}): ${error.message}`);
    const rows = (data ?? []) as unknown as {
      id: number;
      account_id: number;
      amount_minor: number;
      transactions: { txn_date: string; kind: string } | null;
    }[];
    for (const row of rows) {
      postingCount++;
      const acc = agg.get(row.account_id);
      const txn = row.transactions;
      if (!acc || !txn) continue;
      const d = txn.txn_date;
      // Closing: every posting up to the period end (the query caps at toISO).
      acc.closing += row.amount_minor;
      // Opening: postings dated before the period start, PLUS opening entries
      // dated within the period (owner decision 1). All time = opening entries
      // only (nothing precedes the beginning).
      const beforeFrom = fromISO != null && d < fromISO;
      const inPeriod = fromISO == null || d >= fromISO;
      if (beforeFrom || (txn.kind === 'opening' && inPeriod)) acc.opening += row.amount_minor;
    }
    if (rows.length < PAGE_SIZE) break;
    if (postingCount >= POSTING_CAP) {
      throw new Error(`Postings: safety cap of ${POSTING_CAP} rows reached — export aborted, no file saved.`);
    }
  }

  const accountBalances: AccountBalanceRow[] = targetAccounts.map(a => {
    const { opening, closing } = agg.get(a.id) ?? { opening: 0, closing: 0 };
    return {
      accountId: a.id,
      name: a.name,
      subtype: a.subtype,
      openingMinor: opening,
      changeMinor: closing - opening,
      closingMinor: closing,
    };
  });

  // 6. Prev-period expense per category name — the same `dashboard_summary`
  //    overload already returns by_category for the previous window, so no
  //    extra RPC or SQL. Kept UNFILTERED (dashboard_summary already drops
  //    zero-sum rows via `having <> 0`, but refunds can net negative) so the
  //    print view's Vs-prev column sums exactly to the total difference.
  //    Null when prevSummary is absent (blank cells).
  const prevExpenseByCategory: Record<string, number> | null = prevSummary
    ? Object.fromEntries(
        (prevSummary.by_category ?? []).map(c => [c.name, c.amount_minor] as const),
      )
    : null;

  return {
    ranges,
    span,
    prevSpan: prevRanges ? spanOf(prevRanges) : null,
    nonContiguous: ranges.length > 1 && !isContiguous(ranges),
    today,
    summary,
    prevSummary,
    prevExpenseByCategory,
    analytics,
    transactions,
    catMonth: { months, rows: catMonthRows },
    accountBalances,
    transferCount: transactions.filter(t => t.isTransfer).length,
    categoryFilterActive: categoryIds.length > 0,
    periodText,
    accountFilterNames: accountIds.length
      ? accounts.filter(a => accountIds.includes(a.id)).map(a => a.name)
      : [],
    categoryFilterNames: categoryIds.length
      ? categories.filter(c => categoryIds.includes(c.id)).map(c => c.name)
      : [],
  };
}