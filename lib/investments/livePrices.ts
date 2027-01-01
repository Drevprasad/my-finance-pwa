/**
 * Live price sources for Phase 2 — server-side helpers used ONLY by
 * app/api/holdings/refresh/route.ts. Nothing here writes to Supabase; it only
 * fetches and parses. All prices are integer paise (lib/money.ts) and all
 * dates are YYYY-MM-DD strings.
 *
 * Sources:
 *   Mutual funds  -> AMFI daily NAV feed (semicolon-delimited text).
 *   ISIN -> ticker -> NSE's own equity master CSV (one request, cached 24h),
 *                   then Yahoo Finance search as a last resort.
 *   Stocks / ETFs -> Yahoo Finance v8 chart quotes.
 *   SGBs          -> intentionally not refreshed (owner decision 3: 0 SGB rows).
 *
 * VERIFIED from this machine (2026-12): Yahoo answers HTTP 429 unless the
 * request carries `Origin`/`Referer` from finance.yahoo.com; with those headers
 * chart AND search both return 200. Hence every Yahoo call below goes through
 * yahooGetJson(), which sends them and retries with a short backoff across
 * query1/query2, reporting a concise diagnostic instead of throwing.
 */
import { parseMoneyToMinor } from '@/lib/money';

/** Plain UA keeps Yahoo off its 401 "crumb" path. */
export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export const AMFI_NAV_URL = 'https://www.amfiindia.com/spages/NAVAll.txt';
/** NSE's official equity master: SYMBOL + ISIN NUMBER, one request per day. */
export const NSE_EQUITY_CSV_URL =
  'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv';
const NSE_CACHE_MS = 24 * 60 * 60 * 1000;
/** Hard cap on the NSE CSV fetch so a stalled connection cannot hang the route. */
const NSE_TIMEOUT_MS = 10_000;
const YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

/**
 * Module-memory cache of the NSE equity master. Lives for one server process
 * (a refresh is a manual button, so a cold process simply re-fetches once).
 */
let nseCache: { at: number; symbols: Map<string, string> } | null = null;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Indian MF ISINs are ALPHANUMERIC, not digits — e.g. INF879O01027,
 * INF769K01DM9. `/^INF\d{9}$/` matches none of them (owner correction 1).
 */
const ISIN_RE = /^INF[A-Z0-9]{9}$/i;

export interface AmfiNav {
  isin: string;
  navMinor: number;
  /** YYYY-MM-DD from the feed's date column, or null when absent. */
  date: string | null;
  /** AMFI scheme code (first feed column, e.g. "119551"), or null when absent.
   * Used as the mfapi.in `/mf/{schemeCode}` lookup key for true prior-day NAVs. */
  schemeCode: string | null;
}

/**
 * NAV string -> integer paise, ROUNDED to the nearest paisa (NOT truncated).
 * AMFI/mfapi NAVs carry 4 decimals ("96.4192"); truncation via
 * `parseMoneyToMinor` loses up to ₹0.01 and skews 1-Day deltas. Returns null
 * for anything non-numeric, non-finite, or ≤ 0.
 */
export function navStringToMinor(navRaw: string): number | null {
  const n = Number(navRaw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}

export interface YahooQuote {
  priceMinor: number;
  /** NSE trading date (YYYY-MM-DD) of the quote, or null. */
  asOf: string | null;
  /**
   * Previous session close in paise: the newest valid daily bar whose IST
   * trading date is strictly older than the quote's session date (on `range=5d`,
   * `chartPreviousClose` is ~4 sessions back, so it is only a fallback), or
   * null when no source is usable.
   */
  prevCloseMinor: number | null;
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/**
 * Normalise "18-Dec-2026", "18-12-2026", "18/12/2026", "2026-12-18" to
 * YYYY-MM-DD. Day-first is assumed for the numeric form (AMFI is Indian).
 * Returns null for anything unrecognised — callers keep their snapshot date.
 */
export function normaliseDate(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const named = /^(\d{1,2})[-/.\s]+([A-Za-z]{3,9})[-/.\s]+(\d{2,4})$/.exec(s);
  if (named) {
    const month = MONTHS[named[2].slice(0, 3).toLowerCase()];
    if (month) return `${pad4(named[3])}-${month}-${pad2(named[1])}`;
  }
  const numeric = /^(\d{1,2})[-/.\s]+(\d{1,2})[-/.\s]+(\d{2,4})$/.exec(s);
  if (numeric) return `${pad4(numeric[3])}-${pad2(numeric[2])}-${pad2(numeric[1])}`;
  return null;
}

function pad2(v: string): string {
  return v.padStart(2, '0');
}
function pad4(v: string): string {
  return v.padStart(4, '0');
}

/** Epoch seconds -> IST calendar date (YYYY-MM-DD), the NSE trading-day form. */
function epochToIstDate(epochSeconds: number): string {
  const ist = new Date(epochSeconds * 1000 + 5.5 * 60 * 60 * 1000);
  return `${pad4(String(ist.getUTCFullYear()))}-${pad2(String(ist.getUTCMonth() + 1))}-${pad2(
    String(ist.getUTCDate()),
  )}`;
}

/**
 * Parse the AMFI NAV feed into an ISIN -> NAV map.
 *
 * The documented row layout is
 *   `Scheme Code;ISIN Div Payout/Growth;ISIN Div Reinvestment;Scheme Name;NAV;Date`
 * so the last two non-ISIN fields are NAV and Date. When a line does not have
 * that shape we fall back to heuristics (decimal-looking numeric field = NAV,
 * any field that normalises to a date = date) so a format change cannot blank
 * the whole feed. Both ISIN columns are checked against
 * `investment_holdings.instrument_key`.
 */
export function parseAmfiNav(text: string): Map<string, AmfiNav> {
  const out = new Map<string, AmfiNav>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split(';').map((f) => f.trim());
    const isins = fields.filter((f) => ISIN_RE.test(f));
    if (isins.length === 0) continue; // header / junk line
    const rest = fields.filter((f) => !ISIN_RE.test(f));

    let navRaw: string | null = null;
    if (fields.length === 6 && rest.length >= 2) {
      navRaw = rest[rest.length - 2];
    }
    if (navRaw === null || !/^\d+(\.\d+)?$/.test(navRaw)) {
      const decimals = rest.filter((f) => /^\d+\.\d{1,4}$/.test(f));
      navRaw = decimals[0] ?? null;
    }
    if (navRaw === null) continue;

    const navMinor = navStringToMinor(navRaw);
    if (navMinor === null) continue;

    const date = normaliseDate(rest.find((f) => normaliseDate(f) !== null) ?? null);
    // Documented layout: rest = [schemeCode, schemeName, NAV, Date?]; best-effort
    // scheme code for the mfapi.in lookup (null on malformed lines).
    const schemeCode = rest.length > 0 ? rest[0].trim() || null : null;

    for (const isin of isins) {
      const key = isin.toUpperCase();
      // Same ISIN can appear twice (dividend-payout / growth variants): keep the
      // entry with the newer date when both carry one.
      const prev = out.get(key);
      if (prev === undefined || (date !== null && (prev.date === null || date > prev.date))) {
        out.set(key, { isin: key, navMinor, date, schemeCode });
      }
    }
  }
  return out;
}

export async function fetchAmfiNav(): Promise<{ nav: Map<string, AmfiNav>; asOf: string | null }> {
  const res = await fetch(AMFI_NAV_URL, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain,*/*' },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`AMFI NAV feed HTTP ${res.status}`);
  const nav = parseAmfiNav(await res.text());
  if (nav.size === 0) throw new Error('AMFI NAV feed parsed to 0 entries');
  let asOf: string | null = null;
  for (const entry of nav.values()) {
    if (entry.date !== null && (asOf === null || entry.date > asOf)) asOf = entry.date;
  }
  return { nav, asOf };
}

// ---------------------------------------------------------------------------
// mfapi.in — true prior-session NAV per scheme (Phase 8).
// ---------------------------------------------------------------------------

/** Community AMFI mirror; scheme code comes from the NAVAll.txt first column. */
export const MFAPI_BASE_URL = 'https://api.mfapi.in';
/** Hard cap per scheme request so one slow scheme cannot stall the refresh. */
const MFAPI_TIMEOUT_MS = 5000;

export interface MfApiNav {
  /** Latest NAV, rounded to the nearest paisa. */
  navMinor: number;
  /** YYYY-MM-DD of the latest NAV, or null when the feed date is unreadable. */
  date: string | null;
  /** True PRIOR trading day's NAV (data[1]), rounded — or null when absent. */
  prevNavMinor: number | null;
  prevDate: string | null;
  /**
   * Dated sessions, NEWEST FIRST (feed order), top 3, each `{ date, navMinor }`
   * with an ISO date. Lets the caller pick the latest session across the AMFI
   * feed (NAVAll.txt may run 1 day AHEAD of this mirror) and find the newest
   * entry strictly older than that date. Entries with an unparseable NAV are
   * skipped; `entries[0]` always equals `{ date, navMinor }` of data[0].
   */
  entries: { date: string | null; navMinor: number }[];
}

/**
 * Latest + true prior-session NAV for one scheme from mfapi.in
 * (`GET /mf/{schemeCode}`, `data[0]` = latest, `data[1]` = prior session).
 * Returns `null` on ANY problem (network, timeout, HTTP, bad payload) so the
 * caller falls back to the NAVAll.txt feed — this helper never throws.
 */
export async function fetchMfApiLatestAndPrev(schemeCode: string): Promise<MfApiNav | null> {
  const code = schemeCode.trim();
  if (!code) return null;
  try {
    const res = await fetch(`${MFAPI_BASE_URL}/mf/${encodeURIComponent(code)}`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(MFAPI_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { date?: unknown; nav?: unknown }[] };
    const rows = Array.isArray(json.data) ? json.data : [];
    if (rows.length === 0) return null;
    const navMinor = navStringToMinor(String(rows[0].nav ?? ''));
    if (navMinor === null) return null;
    const prev = rows.length >= 2 ? rows[1] : null;
    // Dated top-3 sessions (newest first) for the AMFI/mfapi date-aware merge.
    const entries: { date: string | null; navMinor: number }[] = [];
    for (const r of rows) {
      const m = navStringToMinor(String(r.nav ?? ''));
      if (m === null) continue;
      entries.push({ date: normaliseDate(r.date == null ? null : String(r.date)), navMinor: m });
      if (entries.length >= 3) break;
    }
    return {
      navMinor,
      date: normaliseDate(rows[0].date == null ? null : String(rows[0].date)),
      prevNavMinor: prev === null || prev === undefined ? null : navStringToMinor(String(prev.nav ?? '')),
      prevDate: prev === null || prev === undefined ? null : normaliseDate(prev.date == null ? null : String(prev.date)),
      entries,
    };
  } catch {
    return null;
  }
}

/**
 * Browser-like Yahoo request with retry.
 *
 * VERIFIED from this machine: Yahoo answers HTTP 429 in bursts regardless of
 * headers, but requests carrying `Origin`/`Referer` from finance.yahoo.com get
 * through, and a bare request (no User-Agent) also gets through when Yahoo is
 * throttling by UA. So this tries, in order: query1 (full browser headers, one
 * backoff retry), query2 (same), then query1 with the UA dropped. Each failure
 * is returned as a concise diagnostic (`Yahoo 429 (query1)`) instead of thrown.
 */
const YAHOO_PLANS: { host: string; label: string; headers: Record<string, string>; retries: number }[] = [
  { host: YAHOO_HOSTS[0], label: 'query1', retries: 2, headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      'Accept-Language': 'en-US,en;q=0.9',
      Origin: 'https://finance.yahoo.com',
      Referer: 'https://finance.yahoo.com/',
    } },
  { host: YAHOO_HOSTS[1], label: 'query2', retries: 2, headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      'Accept-Language': 'en-US,en;q=0.9',
      Origin: 'https://finance.yahoo.com',
      Referer: 'https://finance.yahoo.com/',
    } },
  // Last resort: no User-Agent at all (verified 200 while the UA was throttled).
  { host: YAHOO_HOSTS[0], label: 'query1 no-UA', retries: 1, headers: {
      Accept: 'application/json',
      Origin: 'https://finance.yahoo.com',
      Referer: 'https://finance.yahoo.com/',
    } },
];

/** Hard cap per fetch attempt — a stalled Yahoo connection must not hang the
 * route forever (undici would otherwise hold it for minutes). */
const YAHOO_TIMEOUT_MS = 7000;

/** Dividend-sync-only plan order (VERIFIED 2026-12-29: UA-bearing requests
 * got 429 while bare no-UA requests got 200 in <300ms): the working no-UA
 * plan first with one retry, then the UA plans trimmed to a single attempt
 * each so a 429 burst cannot burn the full 4-attempt UA retry budget.
 * fetchYahooQuote keeps the default YAHOO_PLANS order unchanged. */
const YAHOO_PLANS_NO_UA_FIRST: typeof YAHOO_PLANS = [
  { host: YAHOO_HOSTS[0], label: 'query1 no-UA', retries: 2, headers: YAHOO_PLANS[2].headers },
  { host: YAHOO_HOSTS[0], label: 'query1', retries: 1, headers: YAHOO_PLANS[0].headers },
  { host: YAHOO_HOSTS[1], label: 'query2', retries: 1, headers: YAHOO_PLANS[1].headers },
];

export interface YahooGetJsonOptions {
  /** Hard cap per fetch attempt (default YAHOO_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Try the no-UA plan first — dividend sync only (YAHOO_PLANS_NO_UA_FIRST). */
  preferNoUa?: boolean;
}

export async function yahooGetJson(
  path: string,
  options: YahooGetJsonOptions = {},
): Promise<{ json: unknown; error: string | null }> {
  const timeoutMs = options.timeoutMs ?? YAHOO_TIMEOUT_MS;
  const plans = options.preferNoUa ? YAHOO_PLANS_NO_UA_FIRST : YAHOO_PLANS;
  let error = 'Yahoo request failed';
  for (const plan of plans) {
    for (let attempt = 0; attempt < plan.retries; attempt += 1) {
      if (attempt > 0) await sleep(attempt * 800);
      try {
        const res = await fetch(`${plan.host}${path}`, {
          headers: plan.headers,
          cache: 'no-store',
          signal: AbortSignal.timeout(timeoutMs),
        });
        error = `Yahoo ${res.status} (${plan.label})`;
        if (res.ok) {
          try {
            return { json: (await res.json()) as unknown, error: null };
          } catch {
            error = `Yahoo unreadable body (${plan.label})`;
            continue;
          }
        }
        if (res.status !== 429 && res.status < 500) break;
      } catch (err) {
        error =
          err instanceof Error && err.name === 'TimeoutError'
            ? `Yahoo timed out after ${timeoutMs}ms (${plan.label})`
            : `Yahoo network error (${plan.label}): ${
                err instanceof Error ? err.message : String(err)
              }`;
      }
    }
  }
  return { json: null, error };
}

/**
 * Resolve a ticker for an instrument. Prefers `.NS` (NSE) over `.BO` (BSE),
 * and prefers EQUITY/ETF quote types. Returns null when nothing usable is found
 * — the caller keeps the snapshot price and reports the row as unresolved.
 */
export async function searchNseSymbol(query: string, timeoutMs?: number): Promise<string | null> {
  const q = query.trim();
  if (!q) return null;
  const { json } = await yahooGetJson(
    `/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=5&newsCount=0`,
    { timeoutMs },
  );
  const quotes = (json as { quotes?: { symbol?: string; quoteType?: string }[] } | null)?.quotes ?? [];
  const usable = quotes.filter((r) => typeof r.symbol === 'string' && /\.(NS|BO)$/i.test(r.symbol));
  const preferred = usable.filter(
    (r) => typeof r.symbol === 'string' && /\.NS$/i.test(r.symbol),
  );
  const pool = preferred.length > 0 ? preferred : usable;
  const best =
    pool.find((r) => r.quoteType === 'EQUITY' || r.quoteType === 'ETF') ?? pool[0];
  return typeof best?.symbol === 'string' ? best.symbol.trim() : null;
}

/**
 * Live quote via the v8 chart endpoint (works without a Yahoo crumb).
 * `meta.regularMarketPrice` + `meta.regularMarketTime`; the trading date is
 * computed at UTC+5:30 (Asia/Kolkata) so it matches the exchange's calendar
 * day, then formatted YYYY-MM-DD. Returns `{ quote: null, error }` on any
 * upstream problem so the caller can push the diagnostic into `errors[]`.
 */
export async function fetchYahooQuote(
  symbol: string,
): Promise<{ quote: YahooQuote | null; error: string | null }> {
  const { json, error } = await yahooGetJson(
    `/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`,
  );
  if (error !== null) return { quote: null, error };
  const result = (json as {
    chart?: {
      result?: {
        meta?: {
          regularMarketPrice?: number;
          regularMarketTime?: number;
          /** Fallback previous close (see below — NOT the prior session on 5d). */
          chartPreviousClose?: number;
          regularMarketPreviousClose?: number;
        };
        /** Bar timestamps (epoch seconds), parallel to the close series. */
        timestamp?: number[];
        indicators?: { quote?: { close?: (number | null)[] }[] };
      }[];
    };
  })?.chart?.result?.[0];
  const meta = result?.meta;
  const price = meta?.regularMarketPrice;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    return { quote: null, error: 'Yahoo returned no usable price' };
  }
  const time = meta?.regularMarketTime;
  // VERIFIED: normaliseDate() only accepts day-first/named dates, so a Yahoo
  // epoch timestamp must be shifted to UTC+5:30 here instead (the NSE trading
  // day), otherwise every quote came back with asOf = null.
  let asOf: string | null = null;
  if (typeof time === 'number' && Number.isFinite(time) && time > 0) {
    asOf = epochToIstDate(time);
  }
  // Date-aware prev-close lookup. The old `validCloses[length - 2]` was wrong
  // whenever the bar series and regularMarketPrice disagreed on the session:
  // on the 31 Dec refresh close[] ended at the 30 Dec bar while
  // regularMarketPrice was already 31 Dec, so `length - 2` grabbed the 29 Dec
  // close instead of 30 Dec (MCX 3869 vs 3809.80). Instead, pair each valid
  // close with its IST trading date (the bar's epoch in `timestamp`) and pick
  // the LAST bar whose date is strictly older than the quote's session date —
  // the true prior session whether the series ends on the session itself or
  // one bar behind it. Fall back to the meta fields only when no bar qualifies.
  const closes = result?.indicators?.quote?.[0]?.close;
  const barEpochs = result?.timestamp;
  const bars: { date: string | null; close: number }[] = [];
  if (Array.isArray(closes)) {
    for (let i = 0; i < closes.length; i += 1) {
      const c = closes[i];
      if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue;
      const t = Array.isArray(barEpochs) ? barEpochs[i] : undefined;
      bars.push({
        date: typeof t === 'number' && Number.isFinite(t) && t > 0 ? epochToIstDate(t) : null,
        close: c,
      });
    }
  }
  let prevClose: number | null = null;
  if (asOf !== null) {
    for (let i = bars.length - 1; i >= 0; i -= 1) {
      const bar = bars[i];
      if (bar.date !== null && bar.date < asOf) {
        prevClose = bar.close;
        break;
      }
    }
  } else if (bars.length >= 2) {
    // No usable session date (regularMarketTime missing): legacy second-to-last
    // valid close — the best prior-session guess available.
    prevClose = bars[bars.length - 2].close;
  }
  if (prevClose === null) {
    prevClose =
      typeof meta?.chartPreviousClose === 'number' &&
      Number.isFinite(meta.chartPreviousClose) &&
      meta.chartPreviousClose > 0
        ? meta.chartPreviousClose
        : typeof meta?.regularMarketPreviousClose === 'number' &&
            Number.isFinite(meta.regularMarketPreviousClose) &&
            meta.regularMarketPreviousClose > 0
          ? meta.regularMarketPreviousClose
          : null;
  }
  return {
    quote: {
      priceMinor: parseMoneyToMinor(price),
      asOf,
      prevCloseMinor: prevClose === null ? null : parseMoneyToMinor(prevClose),
    },
    error: null,
  };
}

/** RFC-4180-ish CSV row split, so quoted `"A, B"` company names cannot shift columns. */
function splitCsvRow(line: string): string[] {
  const cells: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { field += '"'; i += 1; continue; }
        quoted = false; continue;
      }
      field += ch; continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ',') { cells.push(field); field = ''; continue; }
    field += ch;
  }
  cells.push(field);
  return cells.map((c) => c.trim());
}

/**
 * Parse NSE's EQUITY_L.csv into `UPPERCASE ISIN -> SYMBOL.NS`. Columns are
 * matched by header NAME (not position) because NSE has re-ordered this file
 * before: SYMBOL,NAME OF COMPANY,SERIES,DATE OF LISTING,PAID UP VALUE,MARKET
 * LOT,ISIN NUMBER,FACE VALUE. Duplicate ISINs keep the first occurrence.
 */
export function parseEquityCsv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  const header = lines.length > 0 ? splitCsvRow(lines[0]) : [];
  const key = (s: string): string => s.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  const find = (wanted: string): number => {
    for (let i = 0; i < header.length; i += 1) if (key(header[i]) === key(wanted)) return i;
    return -1;
  };
  const symbolCol = find('SYMBOL');
  const isinCol = find('ISIN NUMBER');
  if (symbolCol < 0 || isinCol < 0) return out;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const cells = splitCsvRow(line);
    const symbol = cells[symbolCol] ?? '';
    const isin = (cells[isinCol] ?? '').toUpperCase();
    if (!symbol || !isin) continue;
    if (out.has(isin)) continue;
    out.set(isin, `${symbol.toUpperCase()}.NS`);
  }
  return out;
}

/**
 * NSE equity master, fetched ONCE per refresh and cached 24h in module memory.
 * Throws `NSE CSV fetch failed: HTTP <status>` when upstream refuses, so the
 * caller can surface it once instead of per holding.
 */
export async function fetchNseEquitySymbols(timeoutMs = NSE_TIMEOUT_MS): Promise<{ symbols: Map<string, string>; cached: boolean }> {
  if (nseCache !== null && Date.now() - nseCache.at < NSE_CACHE_MS) {
    return { symbols: nseCache.symbols, cached: true };
  }
  const res = await fetch(NSE_EQUITY_CSV_URL, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/csv,*/*' },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`NSE CSV fetch failed: HTTP ${res.status}`);
  const symbols = parseEquityCsv(await res.text());
  if (symbols.size === 0) throw new Error('NSE CSV parsed to 0 symbols');
  nseCache = { at: Date.now(), symbols };
  return { symbols, cached: false };
}

/**
 * Run `fn` over `items` with at most `limit` in flight (5 keeps 33 stocks fast
 * without tripping Yahoo's rate limits). Results keep input order.
 */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker),
  );
  return out;
}

// ---------------------------------------------------------------------------
// Dividend history (Yahoo `events=div,splits`) — backfill support for
// app/api/investments/dividends/sync/route.ts.
// ---------------------------------------------------------------------------

/** One Yahoo dividend event: ex-date (IST) + dividend per share in the quote
 * currency (INR for .NS symbols). `dps` keeps FULL precision — fractional
 * payouts exist (e.g. 1.487784); the caller rounds to paise exactly once. */
export interface YahooDividendEvent {
  exDate: string;
  dps: number;
}

export interface YahooSplitEvent {
  date: string;
  /** Ratio string as Yahoo reports it, e.g. "5:1". */
  ratio: string;
}

export interface YahooDividendHistory {
  dividends: YahooDividendEvent[];
  splits: YahooSplitEvent[];
}

/** Epoch seconds → YYYY-MM-DD in Asia/Kolkata (+5:30, no DST) — same shift as
 * fetchYahooQuote's asOf, so event days match the exchange's calendar day. */
function epochSecondsToIsoDateIST(epochSeconds: number): string {
  const ist = new Date(epochSeconds * 1000 + 5.5 * 60 * 60 * 1000);
  return `${pad4(String(ist.getUTCFullYear()))}-${pad2(String(ist.getUTCMonth() + 1))}-${pad2(
    String(ist.getUTCDate()),
  )}`;
}

/**
 * Dividend + split history for one Yahoo symbol via the same v8 chart endpoint
 * as fetchYahooQuote (`events=div,splits&range=1y&interval=1d`). Uses the
 * no-UA-first plan order (verified working while UA-bearing requests get 429)
 * with a per-attempt timeout, so a throttled or stalled Yahoo can never hang
 * the caller. Returns `{ history: null, error }` on ANY upstream problem
 * (timeout/429/network) so the caller surfaces it in `errors[]`.
 */
export async function fetchYahooDividendEvents(
  symbol: string,
  timeoutMs?: number,
): Promise<{ history: YahooDividendHistory | null; error: string | null }> {
  const { json, error } = await yahooGetJson(
    `/v8/finance/chart/${encodeURIComponent(symbol)}?events=div,splits&range=1y&interval=1d`,
    { preferNoUa: true, timeoutMs },
  );
  if (error !== null) return { history: null, error };
  const result = (json as {
    chart?: {
      result?: {
        events?: {
          /** VERIFIED 2026-12-29 against live API: Yahoo's key is `dividends`
           * (plural) — reading `dividend` silently yielded zero events. */
          dividends?: Record<string, { amount?: unknown }>;
          splits?: Record<string, { ratio?: unknown; numerator?: unknown; denominator?: unknown }>;
        };
      }[];
    };
  })?.chart?.result?.[0];
  const events = result?.events ?? {};

  const dividends: YahooDividendEvent[] = [];
  for (const [epochStr, ev] of Object.entries(events.dividends ?? {})) {
    const epoch = Number(epochStr);
    const dps = Number(ev?.amount);
    if (!Number.isFinite(epoch) || !Number.isFinite(dps) || dps <= 0) continue;
    dividends.push({ exDate: epochSecondsToIsoDateIST(epoch), dps });
  }
  // Deterministic order: ex-date asc, then amount asc (same-day tie-break).
  dividends.sort((a, b) => (a.exDate === b.exDate ? a.dps - b.dps : a.exDate < b.exDate ? -1 : 1));

  const splits: YahooSplitEvent[] = [];
  for (const [epochStr, ev] of Object.entries(events.splits ?? {})) {
    const epoch = Number(epochStr);
    if (!Number.isFinite(epoch)) continue;
    let ratio = typeof ev?.ratio === 'string' ? ev.ratio : null;
    if (ratio === null && ev?.numerator != null && ev?.denominator != null) {
      ratio = `${String(ev.numerator)}:${String(ev.denominator)}`;
    }
    splits.push({ date: epochSecondsToIsoDateIST(epoch), ratio: ratio ?? 'unknown' });
  }
  splits.sort((a, b) => (a.date === b.date ? a.ratio.localeCompare(b.ratio) : a.date < b.date ? -1 : 1));

  return { history: { dividends, splits }, error: null };
}
// ---------------------------------------------------------------------------
// Phase 7A — NPS scheme NAVs from npsnav.in (PFRDA-derived).
// ---------------------------------------------------------------------------

/** Single JSON request; no auth, no paging. */
export const NPS_NAV_URL = 'https://npsnav.in/api/latest';

export interface NpsNav {
  /** PFRDA scheme code, e.g. "SM008001" (matches investment_holdings.symbol). */
  schemeId: string | null;
  schemeName: string;
  /** Integer paise (feed NAV is a decimal string like "56.6487"). */
  navMinor: number;
  /** YYYY-MM-DD from the feed's "Last Updated" column, else null. */
  date: string | null;
}

export interface NpsNavIndex {
  /** Uppercase scheme code -> entry (primary match key). */
  bySchemeId: Map<string, NpsNav>;
  /** Normalized scheme name -> entry (fallback match key). */
  byName: Map<string, NpsNav>;
  /** Newest "Last Updated" date seen in the feed, else null. */
  asOf: string | null;
}

/** Collapse a scheme name to a comparable key (case/punctuation-insensitive). */
export function normalizeSchemeName(name: string): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * Parse the npsnav.in `/api/latest` payload.
 *
 * VERIFIED shape (HTTP 200, 303 entries):
 *   { data: [ { "PFM Code", "PFM Name", "Scheme Code": "SM008001",
 *               "Scheme Name": "... SCHEME E - TIER I POP", "NAV": "56.6487",
 *               "Last Updated": "18-12-2026", ... } ] }
 * Unrecognised field names degrade to null rather than throwing, so a feed
 * change cannot blank the whole index.
 */
export function parseNpsNavJson(json: unknown): NpsNavIndex {
  const index: NpsNavIndex = {
    bySchemeId: new Map(),
    byName: new Map(),
    asOf: null,
  };
  const data = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return index;

  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const pick = (...keys: string[]): string | null => {
      for (const k of keys) {
        const v = rec[k];
        if (typeof v === 'string' && v.trim()) return v.trim();
        if (typeof v === 'number' && Number.isFinite(v)) return String(v);
      }
      return null;
    };
    const schemeId = pick('Scheme Code', 'schemeCode', 'scheme_code');
    const schemeName = pick('Scheme Name', 'schemeName', 'scheme_name') ?? '';
    const navRaw = pick('NAV', 'nav');
    const updated = pick('Last Updated', 'lastUpdated', 'last_updated');
    if (!navRaw) continue;
    let navMinor: number;
    try {
      navMinor = parseMoneyToMinor(navRaw);
    } catch {
      continue;
    }
    if (navMinor <= 0) continue;
    const date = normaliseDate(updated);
    const entry: NpsNav = {
      schemeId: schemeId ? schemeId.toUpperCase() : null,
      schemeName,
      navMinor,
      date,
    };
    if (entry.schemeId) {
      // Same code twice: keep the newer-dated entry.
      const prev = index.bySchemeId.get(entry.schemeId);
      if (!prev || (entry.date !== null && (prev.date === null || entry.date > prev.date))) {
        index.bySchemeId.set(entry.schemeId, entry);
      }
    }
    const key = normalizeSchemeName(schemeName);
    if (key) {
      const prev = index.byName.get(key);
      if (!prev || (entry.date !== null && (prev.date === null || entry.date > prev.date))) {
        index.byName.set(key, entry);
      }
    }
    if (entry.date !== null && (index.asOf === null || entry.date > index.asOf)) {
      index.asOf = entry.date;
    }
  }
  return index;
}

/**
 * Fetch the NPS NAV index. Throws on HTTP failure or an empty index; the
 * caller (app/api/holdings/refresh/route.ts) catches and degrades gracefully.
 */
export async function fetchNpsLatestNav(): Promise<NpsNavIndex> {
  const res = await fetch(NPS_NAV_URL, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json,*/*' },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`NPS NAV feed HTTP ${res.status}`);
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new Error('NPS NAV feed returned unreadable JSON');
  }
  const index = parseNpsNavJson(json);
  if (index.bySchemeId.size === 0 && index.byName.size === 0) {
    throw new Error('NPS NAV feed parsed to 0 entries');
  }
  return index;
}
