/** Shared types for the Live Investment Tracking feature (Phase 1). */

export type VrAssetClass = 'mf' | 'stock' | 'sgb';

/** Maps to public.investment_transactions.txn_type CHECK (migration 20261220). */
export type VrTxnType =
  | 'buy'
  | 'sell'
  | 'bonus'
  | 'split'
  | 'dividend'
  | 'demerger_in'
  | 'demerger_out';

/** One parsed row from a Value Research Holdings Statement. */
export interface VrHoldingsRow {
  instrument_key: string;
  name: string;
  asset_class: VrAssetClass;
  folio: string | null;
  symbol: string | null;
  category: string | null;
  units: number;
  avg_cost_minor: number | null;
  purchase_cost_minor: number | null;
  price_minor: number | null;
  market_value_minor: number | null;
  unrealised_minor: number | null;
}

/** The whole parsed statement, ready for preview + upsert. */
export interface VrHoldingsStatement {
  portfolio_owner: string;
  as_of_date: string | null;
  rows: VrHoldingsRow[];
  totals: {
    invested_minor: number | null;
    market_value_minor: number | null;
    unrealised_minor: number | null;
  };
  warnings: string[];
  fileName: string;
}

/** One parsed row from a Value Research Transaction History export. */
export interface VrTxnRow {
  portfolio_owner: string;
  txn_date: string;
  txn_type: VrTxnType;
  asset_class: VrAssetClass;
  instrument_key: string;
  name: string;
  folio: string | null;
  units: number | null;
  price_minor: number | null;
  amount_minor: number;
  brokerage_minor: number | null;
  demat: string | null;
  /** Deterministic idempotency key: base key + per-occurrence index. */
  dedup_hash: string;
}

/** The whole parsed Transaction History workbook. */
export interface VrTxnStatement {
  portfolio_owner: string;
  as_of_date: string | null;
  rows: VrTxnRow[];
  counts: Record<VrTxnType, number>;
  totals: {
    invested_minor: number;
    realised_minor: number;
  };
  warnings: string[];
  fileName: string;
}

/** Auto-detect result: the uploader renders a different preview per kind. */
export type VrParsedUpload =
  | { kind: 'holdings'; statement: VrHoldingsStatement }
  | { kind: 'txn'; statement: VrTxnStatement };

/** Row shape of public.investment_holdings (migration 20261220). */
export interface InvestmentHoldingRow {  id: number;
  user_id: string;
  portfolio_owner: string;
  instrument_key: string;
  asset_class: VrAssetClass;
  name: string;
  folio: string | null;
  symbol: string | null;
  category: string | null;
  units: number;
  avg_cost_minor: number | null;
  purchase_cost_minor: number | null;
  holdings_as_of_date: string | null;
  price_minor: number | null;
  price_as_of: string | null;
  price_source: string;
  source: string;
  created_at: string;
  updated_at: string;
}

/** Row shape of public.investment_transactions (migration 20261220). */
export interface InvestmentTransactionRow {
  id: number;
  user_id: string;
  portfolio_owner: string;
  holding_id: number | null;
  txn_date: string;
  txn_type: VrTxnType;
  instrument_key: string;
  asset_class: VrAssetClass;
  name: string | null;
  units: number | null;
  price_minor: number | null;
  amount_minor: number; // signed paise: outflow negative, inflow positive
  source: string;
  external_ref: string | null;
  dedup_hash: string;
  created_at: string;
}
