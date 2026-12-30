/** Shared types for the Live Investment Tracking feature (Phase 1). */

/** Phase 7A: 'nps' added — CHECK widened by migration 20261227_add_nps_asset_class.sql. */
export type VrAssetClass = 'mf' | 'stock' | 'sgb' | 'nps';

/** Maps to public.investment_transactions.txn_type CHECK (migration 20261220).
 * 'switch' is already permitted by the DB CHECK — added for Groww MF
 * SWITCH-IN / SWITCH-OUT rows (Phase 1B-1). */
export type VrTxnType =
  | 'buy'
  | 'sell'
  | 'bonus'
  | 'split'
  | 'dividend'
  | 'switch'
  | 'demerger_in'
  | 'demerger_out'
  | 'expense';

/** NPS scheme letters used by CRA / PFRDA scheme names ("... SCHEME E - ...", "SCHEME C", "SCHEME G"). */
export type NpsSchemeLetter = 'E' | 'C' | 'G';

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
  /**
   * Phase 7A: per-row price date. NPS rows carry the VR statement's "as on"
   * date here (the NPS section reports no per-scheme date). Optional so the
   * existing MF/stock/SGB paths are unaffected.
   */
  price_as_of?: string | null;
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
  /**
   * Phase 7A: PRAN detected in an NPS section (digits only). Present only when
   * an NPS section header/footer carried "Permanent Retirement A/c No.".
   */
  pran?: string | null;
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
  /**
   * Previous session close in paise, captured during live price refresh.
   * Stocks/SGBs: Yahoo `chartPreviousClose`/`regularMarketPreviousClose`.
   * AMFI & NPS: the prior stored `price_minor` rolled forward when the feed's
   * `price_as_of` strictly advanced. Optional: predates this column.
   */
  prev_close_minor?: number | null;
  source: string;
  /** Owner-written free-text note (investment_holdings.notes text). Optional:
   * rows predating the column read as undefined. */
  notes?: string | null;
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

// ---------------------------------------------------------------------------
// Phase 7A — Protean / NSDL CRA "NPS Transaction Statement" (.csv).
// ---------------------------------------------------------------------------

/**
 * CRA transaction kinds. The DB CHECK on investment_transactions.txn_type is
 * deliberately NOT widened (migration 20261227 only touches asset_class and
 * price_source), so:
 *   contribution ("By Contribution ...") -> 'buy'     (already permitted)
 *   billing      ("Billing for Q...")    -> 'expense' (already permitted)
 * A future 'fee' type would need another CHECK widening — ask first.
 */
export type NpsCraTxnType = 'buy' | 'expense';

/** Human-readable CRA row kind, kept alongside the DB-safe txn_type. */
export type NpsCraRowKind = 'contribution' | 'billing' | 'other';

/** One scheme row from the CRA "Investment Details - Scheme Wise Summary". */
export interface NpsCraSchemeSummary {
  scheme_letter: NpsSchemeLetter | null;
  /** Full CRA scheme name, e.g. "... SCHEME E - TIER I POP". */
  name: string;
  /** PFRDA scheme code when the file carries one (e.g. SM008001), else null. */
  scheme_id: string | null;
  units: number | null;
  price_minor: number | null;
  market_value_minor: number | null;
}

/** One parsed transaction row from a CRA "Transaction Details" section. */
export interface NpsCraTxnRow {
  txn_date: string;
  /** DB-safe type: contributions are 'buy', billing rows are 'expense'. */
  txn_type: NpsCraTxnType;
  kind: NpsCraRowKind;
  scheme_letter: NpsSchemeLetter | null;
  scheme_name: string;
  scheme_id: string | null;
  units: number | null;
  price_minor: number | null;
  /** Signed paise: contribution (outflow) negative, matching the DB convention. */
  amount_minor: number;
  dedup_hash: string;
}

/** The whole parsed CRA statement. */
export interface NpsCraStatement {
  /** Raw subscriber name as printed in the file (NOT normalized/owner slug). */
  detectedOwner: string;
  /** Digits-only PRAN, leading apostrophe stripped. */
  pran: string | null;
  /** YYYY-MM-DD from "NAV as on DD-Mon-YYYY", else the statement generation date. */
  as_of_date: string | null;
  schemeSummaries: NpsCraSchemeSummary[];
  transactions: NpsCraTxnRow[];
  warnings: string[];
  fileName: string;
}

/** A holdings row shape the CRA matcher accepts (subset of InvestmentHoldingRow). */
export interface NpsHoldingLike {
  instrument_key: string;
  asset_class: string;
  name: string;
  symbol: string | null;
  folio: string | null;
  units: number;
  purchase_cost_minor: number | null;
  price_minor: number | null;
}

/**
 * One planned update per CRA scheme: what an upload would write into the
 * matching NPS holding, plus how many contribution amounts are genuinely NEW
 * (already-seen dedup hashes are excluded, so a re-upload never double-counts).
 */
export interface NpsSchemePlan {
  scheme_letter: NpsSchemeLetter | null;
  scheme_name: string;
  scheme_id: string | null;
  /** Matched holding (null when no NPS holding matches this scheme). */
  matched_key: string | null;
  matched_name: string | null;
  /** True when the holding's stored PRAN equals the statement PRAN. */
  pran_matched: boolean;
  units: number | null;
  price_minor: number | null;
  price_as_of: string | null;
  /** Absolute rupee sum of NEW 'buy' contributions (paise, unsigned). */
  new_purchase_cost_minor: number;
  /** Same sum over contributions already present in the DB (skipped). */
  duplicate_purchase_cost_minor: number;
  duplicate_count: number;
}

// ---------------------------------------------------------------------------
// Groww MF transaction export (.xlsx) — Phase 1B-1.
// ---------------------------------------------------------------------------

/**
 * One parsed transaction row from a Groww "Transactions" sheet export.
 * Mirrors VrTxnRow's DB payload shape (no folio/brokerage columns in this
 * export). `instrument_key` defaults to `mf:<SCHEME NAME>` — the scheme
 * mapper (matchGrowwScheme) may remap it onto an existing holding key.
 */
export interface GrowwMfRow {
  portfolio_owner: string;
  txn_date: string;
  txn_type: VrTxnType;
  asset_class: 'mf';
  /** Scheme name exactly as printed in the file. */
  name: string;
  instrument_key: string;
  units: number | null;
  /** NAV in paise. */
  price_minor: number | null;
  /** Signed paise: buy/switch-in/expense negative, sell/dividend/switch-out positive. */
  amount_minor: number;
  /** Deterministic idempotency key: fnv1a(baseKey) + per-occurrence index. */
  dedup_hash: string;
}

/** The whole parsed Groww MF workbook. */
export interface GrowwMfStatement {
  fileName: string;
  /** Raw row-4 "Name" hint from the file (NOT normalized/owner slug). */
  ownerHint: string | null;
  /** The user-confirmed portfolio owner slug the rows were parsed for. */
  portfolioOwner: string;
  rows: GrowwMfRow[];
  warnings: string[];
}

/** Two-layer dedupe verdict for a parsed Groww row (classifyGrowwRows). */
export type GrowwDedupeVerdict = 'new' | 'exact_dup' | 'cross_source_dup';

/** A saved investment_transactions row shape the cross-source matcher accepts. */
export interface GrowwExistingTxnLike {
  dedup_hash: string;
  instrument_key: string;
  txn_type: string;
  txn_date: string;
  amount_minor: number;
  units: number | null;
  /** e.g. 'vr_history' — Groww-sourced rows are excluded from cross-source matching. */
  source: string;
}

/** One parsed Groww row plus its dedupe verdict against saved rows. */
export interface GrowwClassifiedRow {
  row: GrowwMfRow;
  verdict: GrowwDedupeVerdict;
  /** For cross_source_dup: the saved row's source that matched (e.g. 'vr_history'). */
  matchedSource?: string;
}

/** A holdings row shape the Groww scheme matcher accepts (subset of InvestmentHoldingRow). */
export interface GrowwHoldingLike {
  instrument_key: string;
  name: string;
  asset_class: string;
}

// ---------------------------------------------------------------------------
// Zerodha Console "Equity Tradebook" CSV — Phase A (pure parser, no Supabase).
// ---------------------------------------------------------------------------

/** One EQ trade (fill) row from a Zerodha tradebook, pre-consolidation. */
export interface ZerodhaTradebookFill {
  trade_id: string;
  order_id: string;
  trade_date: string;
  trade_type: 'buy' | 'sell';
  exchange: string;
  symbol: string;
  isin: string | null;
  quantity: number;
  /** Per-unit price in paise (float32 noise rounded to the nearest paise). */
  price_minor: number;
  /** Fallback `SYMBOL.NS` / `SYMBOL.BO` key when no holding matches by ISIN. */
  instrument_key: string;
}

/**
 * One consolidated order: partial fills sharing
 * (order_id, isin, trade_date, trade_type) summed into a single order.
 * `external_ref` (`zerodha:eq:<order_id>`) is the canonical reference stored
 * in investment_transactions.external_ref; `instrument_key` is the FALLBACK
 * key — the importer resolves holdings by ISIN first (see classify helper).
 */
export interface ZerodhaConsolidatedOrder {
  order_id: string;
  external_ref: string;
  trade_date: string;
  trade_type: 'buy' | 'sell';
  exchange: string;
  symbol: string;
  isin: string | null;
  /** Fallback `SYMBOL.NS` / `SYMBOL.BO`; holdings are matched by ISIN first. */
  instrument_key: string;
  /** Summed quantity across all fills of the order. */
  quantity: number;
  /** Weighted-average unit price, always positive paise. */
  unit_price_minor: number;
  /** Signed paise: buy (outflow) negative, sell (inflow) positive. */
  amount_minor: number;
  /** Number of fills merged into this order (1 = single fill). */
  fills_count: number;
  /** Every trade_id merged into this order, in file order. */
  trade_ids: string[];
  /** Deterministic idempotency key: fnv1a(baseKey) + per-occurrence index. */
  dedup_hash: string;
}

export interface ZerodhaTradebookStats {
  /** Data rows seen in the file (before dedupe/consolidation, excl. header/blank). */
  rawRows: number;
  /** Rows dropped by the in-file trade_id dedupe layer. */
  inFileDuplicateTrades: number;
  /** Consolidated orders produced. */
  consolidatedOrders: number;
  /** Orders that merged more than one fill (partial fills). */
  partialFillOrders: number;
}

export interface ZerodhaTradebookParseResult {
  orders: ZerodhaConsolidatedOrder[];
  warnings: string[];
  stats: ZerodhaTradebookStats;
}

/** Cross-source dedupe verdict for a consolidated Zerodha order. */
export type ZerodhaOrderStatus = 'new' | 'duplicate_exact' | 'duplicate_cross_source';

/** A saved investment_transactions row shape the Zerodha matcher accepts. */
export interface ZerodhaExistingTxnLike {
  instrument_key: string;
  txn_type: string;
  txn_date: string;
  units: number | null;
  /** e.g. 'vr_history' — the source that originally saved the row. */
  source: string;
  /** Canonical broker reference, e.g. 'zerodha:eq:1300000061690562'. */
  external_ref?: string | null;
  dedup_hash?: string;
  /** When set, orders are only compared against the same owner's rows. */
  portfolio_owner?: string;
  /** When set, used for identity matching alongside instrument_key. */
  isin?: string | null;
  name?: string | null;
}

/** A holdings row shape the Zerodha ISIN resolver accepts. */
export interface ZerodhaHoldingLike {
  instrument_key: string;
}

/** One parsed order plus its dedupe verdict against saved rows. */
export interface ZerodhaClassifiedOrder {
  order: ZerodhaConsolidatedOrder;
  status: ZerodhaOrderStatus;
  /** holdingsByIsin hit, else the SYMBOL.NS/.BO fallback key. */
  resolvedInstrumentKey: string;
  /** 'new' orders are selected by default; both duplicate statuses are not. */
  selectedByDefault: boolean;
  /** Human-readable reason for duplicate statuses. */
  reason?: string;
  /** For duplicate_cross_source: the saved row's source that matched. */
  matchedSource?: string;
}
