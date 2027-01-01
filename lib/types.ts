export type AccountType = 'asset' | 'liability' | 'income' | 'expense' | 'equity';
export type AccountSubtype =
  | 'bank' | 'cash' | 'wallet' | 'investment' | 'fd' | 'system'
  | 'credit_card' | 'loan' | 'other';
export type TxnKind =
  | 'expense' | 'income' | 'transfer' | 'reversal' | 'opening' | 'trade' | 'dividend' | 'fee' | 'refund';

export interface AccountRow {
  id: number; name: string; type: AccountType; subtype: AccountSubtype;
  currency: string; is_active: boolean;
  credit_limit_minor: number | null; statement_day: number | null; due_day: number | null;
}
export interface CategoryRow {
  id: number; name: string; kind: 'income' | 'expense' | 'transfer';
  parent_id: number | null; is_active: boolean;
}
export interface RuleRow {
  id: number; name: string | null; search_term: string; payee_name: string | null;
  category_id: number | null; priority: number; is_active: boolean;
}
export interface PostingRow {
  id: number; txn_id: number; account_id: number; amount_minor: number;
  category_id: number | null;
  accounts: { name: string; type: AccountType } | null;
}
export interface TxnRow {
  id: number; txn_date: string; payee: string | null; narration: string | null;
  notes: string | null; kind: TxnKind; voided_at: string | null; postings: PostingRow[];
}
export interface BalanceRow {
  id: number; name: string; type: AccountType; subtype: AccountSubtype;
  balance_minor: number; is_active: boolean;
}
export interface SummaryCategory { category_id: number | null; name: string; amount_minor: number }
export interface SummaryPeriod { period: string; income_minor: number; expense_minor: number }
export interface DashboardSummary {
  income_minor: number; expense_minor: number;
  by_category: SummaryCategory[]; by_period: SummaryPeriod[];
}
export type ReportsGranularity = 'day' | 'week' | 'month';
/** Category slice from `reports_analytics`; category_id -1 is the NULL-leg sentinel. */
export interface AnalyticsCategory { category_id: number; name: string; amount_minor: number }
export interface TopPayee { payee: string; amount_minor: number; txn_count: number }
/** Result shape of the public.reports_analytics(...) RPC (jsonb). */
export interface ReportsAnalytics {
  granularity: ReportsGranularity;
  income_minor: number; expense_minor: number;
  expenses_by_category: AnalyticsCategory[];
  income_by_category: AnalyticsCategory[];
  by_period: SummaryPeriod[];
  top_payees: TopPayee[];
}
export interface ImportFailure { row: number; reason: string }
/** One row the server skipped during import_statement (audit Batch 2 —
 *  additive; older RPC responses simply omit skipped_detail). */
export interface ImportSkippedRow {
  row: number;
  date: string;
  amount_minor: number;
  narration: string;
  reason: 'duplicate' | 'mirrored_transfer';
  matched_txn_id?: number | null;
}
export interface ImportResult {
  batch_id: number | null; inserted: number; skipped: number; failed: ImportFailure[];
  skipped_detail?: ImportSkippedRow[];
}
export interface CanonicalRow {
  txn_date: string; amount_minor: number; narration: string;
  payee: string | null; ref: string | null;
  notes?: string | null;
}

/** Month-end cost-basis balance per investment / FD account (minor units). */
export interface InvestmentTrendAccount {
  account_id: number; name: string; subtype: AccountSubtype; by_month: number[];
}
export interface InvestmentTrend {
  months: string[];   // 'YYYY-MM'
  as_of: string[];    // 'YYYY-MM-DD', parallel to months (last one can be today / range end)
  accounts: InvestmentTrendAccount[];
}

/** One month-end net-worth split (minor units) from net_worth_trajectory. */
export interface NetWorthPoint {
  period: string;            // 'YYYY-MM'
  as_of: string;             // 'YYYY-MM-DD' (latest month can be today)
  liquid_minor: number;      // bank + cash + wallet assets
  fd_minor: number;          // fixed-deposit assets
  investments_minor: number; // investment assets, cost basis (can be negative)
  other_minor: number;       // other-subtype assets (can be negative)
  liabilities_minor: number; // positive owed on liability accounts (>= 0)
  net_worth_minor: number;   // liquid + fd + investments + other - liabilities
}
export interface NetWorthTrajectory {
  months: NetWorthPoint[];   // chronological; leading all-zero months already trimmed
}