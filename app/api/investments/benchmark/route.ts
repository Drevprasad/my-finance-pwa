/**
 * GET /api/investments/benchmark — daily historical closes for benchmark symbols.
 *
 * Mirrors app/api/holdings/refresh/route.ts auth: the caller's Supabase JWT is
 * passed as `Authorization: Bearer <jwt>` and verified with a per-request
 * client (no service-role key anywhere). Nothing is written anywhere.
 *
 * Query params:
 *   from    — YYYY-MM-DD, default 10 years ago. A 7-day buffer before `from`
 *             is fetched so weekend/holiday first txns find a prior close.
 *   symbols — comma-separated; whitelist ONLY ^NSEI, ^BSESN, NIFTYBEES.NS
 *             (unknown symbols are rejected with 400).
 *
 * Yahoo: v8 chart with period1/period2, interval=1d, via yahooGetJson()
 * (retry plans + Origin/Referer headers live in lib/investments/livePrices.ts).
 * `indicators.adjclose[0].adjclose` is preferred (split/dividend-adjusted,
 * matters for NIFTYBEES.NS), falling back to `indicators.quote[0].close`.
 *
 * A 6-hour module-level in-memory cache keyed `${symbol}|${from}` keeps reloads
 * and `?owner=` switches from re-hitting Yahoo — error results are NOT cached,
 * so a transient Yahoo failure retries on the next request; the response also
 * carries `Cache-Control: private, max-age=3600`. One failing symbol never 500s
 * the request: it is returned in `series[symbol].error` alongside partial series.
 */
import { createClient } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';
import { mapLimit, yahooGetJson } from '@/lib/investments/livePrices';
import {
  BENCHMARK_SYMBOLS,
  isBenchmarkSymbol,
  type BenchmarkPoint,
  type BenchmarkSeries,
  type BenchmarkSymbol,
} from '@/lib/investments/benchmarkEngine';

export const dynamic = 'force-dynamic';

/** Yahoo symbol -> human label + whether it is an investable proxy, not an index. */
const SYMBOL_META: Record<BenchmarkSymbol, { label: string; isTriProxy: boolean }> = {
  '^NSEI': { label: 'Nifty 50', isTriProxy: false },
  '^BSESN': { label: 'Sensex', isTriProxy: false },
  'NIFTYBEES.NS': { label: 'NiftyBees ETF', isTriProxy: true },
};

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const BUFFER_DAYS = 7;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const seriesCache = new Map<string, { at: number; series: BenchmarkSeries }>();

function pad2(v: number): string {
  return String(v).padStart(2, '0');
}

/** Epoch seconds -> NSE trading-day YYYY-MM-DD (UTC+5:30), same shift as livePrices. */
function epochToIsoDate(epochSec: number): string | null {
  if (!Number.isFinite(epochSec) || epochSec <= 0) return null;
  const ist = new Date(epochSec * 1000 + 5.5 * 60 * 60 * 1000);
  return `${ist.getUTCFullYear()}-${pad2(ist.getUTCMonth() + 1)}-${pad2(ist.getUTCDate())}`;
}

interface ChartJson {
  chart?: {
    result?: {
      timestamp?: number[];
      indicators?: {
        adjclose?: { adjclose?: (number | null)[] }[];
        quote?: { close?: (number | null)[] }[];
      };
    }[];
  };
}

/**
 * Parse one v8 chart payload into ascending, deduplicated daily points.
 * Prefers adjclose (split-adjusted); falls back to raw close. Null points are
 * skipped; when a date repeats the last valid value wins.
 */
function parseChartPoints(json: unknown): BenchmarkPoint[] {
  const result = (json as ChartJson)?.chart?.result?.[0];
  const timestamps = result?.timestamp;
  if (!Array.isArray(timestamps)) return [];
  const adj = result?.indicators?.adjclose?.[0]?.adjclose;
  const raw = result?.indicators?.quote?.[0]?.close;
  const series =
    Array.isArray(adj) && adj.some((v) => typeof v === 'number') ? adj : Array.isArray(raw) ? raw : [];

  const byDate = new Map<string, number>();
  for (let i = 0; i < timestamps.length; i += 1) {
    const value = series[i];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;
    const date = epochToIsoDate(timestamps[i]);
    if (date !== null) byDate.set(date, value);
  }
  return [...byDate.entries()]
    .map(([date, close]) => ({ date, close }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

async function fetchBenchmarkSeries(symbol: BenchmarkSymbol, fromIso: string): Promise<BenchmarkSeries> {
  const meta = SYMBOL_META[symbol];
  const buffered = new Date(Date.parse(`${fromIso}T00:00:00Z`) - BUFFER_DAYS * 86_400_000);
  const period1 = Math.floor(buffered.getTime() / 1000);
  const period2 = Math.floor(Date.now() / 1000);
  const path = `/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d`;

  const { json, error } = await yahooGetJson(path);
  if (error !== null || json === null) {
    return { symbol, label: meta.label, isTriProxy: meta.isTriProxy, points: [], error: error ?? 'fetch failed' };
  }
  const points = parseChartPoints(json);
  if (points.length === 0) {
    return { symbol, label: meta.label, isTriProxy: meta.isTriProxy, points: [], error: 'Yahoo returned no usable closes' };
  }
  return { symbol, label: meta.label, isTriProxy: meta.isTriProxy, points };
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const authHeader = request.headers.get('authorization') ?? '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return NextResponse.json({ ok: false, error: 'missing bearer token' }, { status: 401 });
  }
  const jwt = authHeader.slice(7).trim();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return NextResponse.json({ ok: false, error: 'supabase env missing' }, { status: 500 });
  }

  // Per-request client carrying the caller's JWT -> session verification only;
  // this route reads nothing from Supabase.
  const sb = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await sb.auth.getUser(jwt);
  if (authError || !authData.user) {
    return NextResponse.json({ ok: false, error: 'invalid session' }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const fromParam = params.get('from');
  let from = fromParam ?? '';
  if (from !== '' && !DATE_RE.test(from)) {
    return NextResponse.json({ ok: false, error: 'invalid from: expected YYYY-MM-DD' }, { status: 400 });
  }
  if (from === '') {
    const tenYearsAgo = new Date(Date.now() - 10 * 365.25 * 86_400_000);
    from = tenYearsAgo.toISOString().slice(0, 10);
  }

  let symbols: BenchmarkSymbol[] = [...BENCHMARK_SYMBOLS];
  const symbolsParam = params.get('symbols');
  if (symbolsParam !== null && symbolsParam.trim() !== '') {
    const requested = symbolsParam
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '');
    const unknown = requested.filter((s) => !isBenchmarkSymbol(s));
    if (unknown.length > 0) {
      return NextResponse.json(
        { ok: false, error: `unknown benchmark symbol(s): ${unknown.join(', ')}` },
        { status: 400 },
      );
    }
    symbols = requested as BenchmarkSymbol[];
  }

  const series: Partial<Record<BenchmarkSymbol, BenchmarkSeries>> = {};
  const now = Date.now();
  const stale: BenchmarkSymbol[] = [];
  for (const symbol of symbols) {
    const key = `${symbol}|${from}`;
    const hit = seriesCache.get(key);
    if (hit !== undefined && now - hit.at < CACHE_TTL_MS) {
      series[symbol] = hit.series;
    } else {
      stale.push(symbol);
    }
  }
  if (stale.length > 0) {
    const fetched = await mapLimit(stale, 3, (symbol) => fetchBenchmarkSeries(symbol, from));
    for (const s of fetched) {
      series[s.symbol] = s;
      // Never cache error responses: a transient failure must not stick for the
      // full 6h TTL.
      if (s.error === undefined) {
        seriesCache.set(`${s.symbol}|${from}`, { at: now, series: s });
      }
    }
  }

  return NextResponse.json(
    { series, fetchedAt: new Date(now).toISOString() },
    { headers: { 'Cache-Control': 'private, max-age=3600' } },
  );
}