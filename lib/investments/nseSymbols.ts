/**
 * NSE symbol overrides for live price refresh (Phase 2).
 *
 * `investment_holdings.instrument_key` is the ISIN for both mutual funds and
 * stocks/ETFs (the VR statement has no Symbol/Ticker column — findings F62),
 * so the route must resolve a ticker before it can quote a stock.
 *
 * Resolution order used by app/api/holdings/refresh/route.ts:
 *   1. `investment_holdings.symbol` when it is already a usable ticker (cached).
 *   2. This override map, keyed by UPPER-CASE ISIN (deterministic, offline).
 *   3. NSE's own equity master CSV (lib/investments/livePrices.ts) — one request
 *      per refresh, cached 24h in module memory, O(1) ISIN lookup per holding.
 *   4. Yahoo `v1/finance/search` on the ISIN, then on the cleaned name, then on
 *      the legal-suffix-stripped name — only for stocks Steps 1–3 missed
 *      (typically BSE-only listings, which resolve to `.BO`).
 * Whatever 2–4 produces is written back to `investment_holdings.symbol`, so
 * every later refresh skips the lookup entirely.
 *
 * Add entries here only for instruments confirmed by hand — a wrong ticker
 * silently prices the wrong instrument. Key = uppercase ISIN.
 */
export const ISIN_SYMBOL_OVERRIDES: Record<string, string> = {
  // Verified against NSE's EQUITY_L.csv from this machine (2026-12):
  //   row 2108  SHILCTECH,Shilchar Technologies Limited,EQ,24-NOV-2025,INE024F01011
  //   -> it IS listed on NSE, so `.NS` wins over the BSE code 531201.
  INE024F01011: 'SHILCTECH.NS',
  //   row 2409  TMPV,Tata Motors Passenger Vehicles Limited,EQ,22-JUL-1998,INE155A01022
  //   -> the post-demerger NSE ticker is TMPV; TATAMOTORS is not in the NSE master.
  INE155A01022: 'TMPV.NS',
};

/**
 * True when a stored value is a usable Yahoo ticker: NSE (`.NS`) or BSE (`.BO`).
 * Both are accepted so a BSE-only resolution is reused on the next refresh
 * instead of being re-searched.
 */
export function isNseSymbol(value: string | null): boolean {
  return typeof value === 'string' && /^[A-Z0-9.&-]+\.(NS|BO)$/i.test(value.trim());
}

/** Override lookup by ISIN; returns a trimmed ticker or null. */
export function symbolOverride(isin: string | null): string | null {
  if (!isin) return null;
  const key = isin.trim().toUpperCase();
  const hit = ISIN_SYMBOL_OVERRIDES[key];
  return typeof hit === 'string' && hit.trim() ? hit.trim() : null;
}

/**
 * Strip VR's decorative noise from a stock name so the Yahoo search query stays
 * meaningful ("XYZ Ltd ETF (SERIES 1)" -> "XYZ Ltd"). Pure string work only.
 */
export function cleanStockName(name: string): string {
  return String(name ?? '')
    .replace(/[()\[\]]/g, ' ')
    .replace(/\b(etf|etfs|exchange\s+traded\s+funds?)\b/gi, ' ')
    .replace(/\b(series|scheme|units?|nos?)\s*\d+\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Drop corporate-suffix words that Yahoo's search index handles poorly
 * ("XYZ Technologies Limited" -> "XYZ Technologies"). Used only as a last-resort
 * search variant, after `cleanStockName`.
 */
export function stripLegalSuffix(name: string): string {
  return String(name ?? '')
    .replace(/\b(ltd|ltds|limited|india|corp|corpn|corporation|inc)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}