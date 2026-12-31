'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Banner, Card, CardTitle, btn } from '@/components/ui';
import HoldingsUpload from '@/components/investments/HoldingsUpload';
import HoldingsDetailTable, { shortDate } from '@/components/investments/HoldingsDetailTable';
import SgbUpdateControls from '@/components/investments/SgbUpdateControls';
import HoldingTxnModal from '@/components/investments/HoldingTxnModal';
import HoldingTxnDrawer from '@/components/investments/HoldingTxnDrawer';
import TxnUndoToast, { type TxnUndoPayload } from '@/components/investments/TxnUndoToast';
import InvestmentsSubNav from '@/components/investments/InvestmentsSubNav';
import FixedDepositsPanel from '@/components/investments/FixedDepositsPanel';
import { getSupabase } from '@/lib/supabase';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';
import { useToday } from '@/lib/use-today';
import type { GroupableHoldingInput } from '@/lib/investments/groupHoldings';
import { holdingsXirrBy, aggregateXirrMinor, xirrOf, formatXirr, xirrTone, type XirrFlow } from '@/lib/investments/xirr';
import { computeDayChange } from '@/lib/investments/overviewMetrics';
import {
  FD_CHANGED_EVENT,
  normaliseFixedDepositRow,
  type FixedDeposit,
} from '@/lib/investments/fd';
import {
  formatRefreshDateTime,
  latestUpdatedAt,
  useLastManualRefreshAt,
} from '@/lib/investments/formatRefreshTime';
import { formatINR, formatINRSigned } from '@/lib/money';
import type {
  InvestmentHoldingRow,
  InvestmentTransactionRow,
  VrAssetClass,
} from '@/lib/investments/types';

type TxnLite = Pick<
  InvestmentTransactionRow,
  'portfolio_owner' | 'instrument_key' | 'txn_date' | 'amount_minor' | 'txn_type' | 'asset_class'
>;

const TAB_LABEL: Record<VrAssetClass, string> = {
  mf: 'Mutual Funds',
  stock: 'Stocks & ETFs',
  sgb: 'SGBs',
  nps: 'NPS',
};
const TAB_ORDER: VrAssetClass[] = ['mf', 'stock', 'sgb', 'nps'];

const TAB_CLS = {
  active: 'bg-blue-600 text-white',
  idle: 'bg-gray-800 text-gray-300 hover:text-white',
};

// Compact All | Gainers | Losers filter chips (rows without a strict P&L are
// excluded from Gainers/Losers).
type PerfFilter = 'all' | 'gainers' | 'losers';
const PERF_CHIPS: { key: PerfFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'gainers', label: 'Gainers' },
  { key: 'losers', label: 'Losers' },
];

/** Market value only when price + units exist; null otherwise (no cost fallback). */
function pricedMarketOf(r: InvestmentHoldingRow): number | null {
  if (r.price_minor === null || r.units <= 0) return null;
  return Math.round(r.price_minor * r.units);
}

function investedOf(r: InvestmentHoldingRow): number | null {
  if (r.purchase_cost_minor !== null) return r.purchase_cost_minor;
  if (r.avg_cost_minor !== null && r.units > 0) return Math.round(r.avg_cost_minor * r.units);
  return null;
}

/** Strict P&L: only rows with BOTH cost and a priced market value. */
function pnlOf(r: InvestmentHoldingRow): number | null {
  const mv = pricedMarketOf(r);
  const inv = investedOf(r);
  return mv !== null && inv !== null ? mv - inv : null;
}

/**
 * Dedicated holdings browse (mounted at /investments/holdings).
 * Top-level asset tabs (Mutual Funds / Stocks & ETFs / SGBs — SGBs only when
 * SGB holdings exist) plus a Fixed Deposits tab (reuses FixedDepositsPanel;
 * visible when the selected owner has ≥1 FD or the tab is open via
 * ?asset=fd / ?tab=fd) plus name/ISIN search and sorting. ?owner= and ?asset=
 * set the initial selection. Owner discovery mirrors PortfolioSection (union
 * of holdings + transaction + FD owners); owners switch via the quiet owner
 * dropdown in InvestmentsSubNav. Asset tabs auto-hide classes with 0
 * holdings, and the tab row is hidden when only one asset class exists
 * (auto-selected) and no FDs.
 *
 * Read-only apart from the inline NSE ticker editor on stock rows with no
 * resolved symbol and the per-row '⋮' menu (notes + removal). Both write
 * investment_holdings (and removal may delete investment_transactions); the
 * menu's onMutated refetches BOTH tables via load(), keeping XIRR inputs and
 * owner discovery consistent. Must be mounted inside a <Suspense> boundary
 * (useSearchParams + Next 16 static prerendering).
 */
export default function HoldingsBrowser() {
  const router = useRouter();
  const params = useSearchParams();
  const [rows, setRows] = useState<InvestmentHoldingRow[] | null>(null);
  const [txnRows, setTxnRows] = useState<TxnLite[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [owner, setOwnerState] = useState(() => params.get('owner') ?? 'all');
  const [assetChoice, setAssetChoice] = useState<VrAssetClass>(() => {
    const a = params.get('asset');
    return a === 'stock' || a === 'sgb' || a === 'nps' ? (a as VrAssetClass) : 'mf';
  });
  /** The Fixed Deposits tab is open. Deep links: ?asset=fd or ?tab=fd. While
   *  open it stays selected even if the underlying assetChoice changes. */
  const [fdOpen, setFdOpen] = useState(
    () => params.get('asset') === 'fd' || params.get('tab') === 'fd',
  );
  /** All FD rows (best-effort count/owner source; the tab itself renders
   *  FixedDepositsPanel, which fetches its own copy). null = not loaded. */
  const [fdRows, setFdRows] = useState<FixedDeposit[] | null>(null);
  const [query, setQuery] = useState('');
  const [perf, setPerf] = useState<PerfFilter>('all');
  const [symbolError, setSymbolError] = useState<string | null>(null);
  /** The holding whose "add a transaction" modal is open (null = closed). */
  const [txnTarget, setTxnTarget] = useState<InvestmentHoldingRow | null>(null);
  /** The holding whose transaction drawer is open (null = closed). */
  const [drawerTarget, setDrawerTarget] = useState<InvestmentHoldingRow | null>(null);

  /** Transaction Summary + exact-snapshot Undo toast. Held HERE (not inside the
   * modal / drawer) so it survives their close, and outlives the 10s window. */
  const [undoToast, setUndoToast] = useState<TxnUndoPayload | null>(null);
  /** Controlled open for the header Upload button (opens HoldingsUpload's
   * hidden file picker); reset-then-open so every click yields a false -> true
   * edge, even after a cancelled native file dialog. */
  const [uploadOpen, setUploadOpen] = useState(false);
  const openUpload = useCallback(() => {
    setUploadOpen(false);
    window.setTimeout(() => setUploadOpen(true), 0);
  }, []);
  const req = useRef(0);
  // URL sync: switching scope rewrites ?owner= (dropped for 'all' = Family),
  // preserving ?asset=, so InvestmentsSubNav links keep the same scope on the
  // other two routes. `scroll: false` never jumps the page.
  const setOwner = useCallback(
    (next: string) => {
      setOwnerState(next);
      const qs = new URLSearchParams(params);
      if (next === 'all') qs.delete('owner');
      else qs.set('owner', next);
      const s = qs.toString();
      router.replace(s ? `?${s}` : '/investments/holdings', { scroll: false });
    },
    [router, params],
  );
  // URL sync: switching the asset tab rewrites ?asset= (owner kept), so the
  // InvestmentsSubNav segment links carry the same card + asset class.
  const setAsset = useCallback(
    (next: VrAssetClass) => {
      setAssetChoice(next);
      setFdOpen(false);
      const qs = new URLSearchParams(params);
      qs.set('asset', next);
      router.replace(`?${qs.toString()}`, { scroll: false });
    },
    [router, params],
  );
  // Opening the FD tab writes ?asset=fd (owner kept) so the selection
  // survives a refresh and matches the InvestmentsSubNav link contract.
  const openFd = useCallback(() => {
    setFdOpen(true);
    const qs = new URLSearchParams(params);
    qs.set('asset', 'fd');
    router.replace(`?${qs.toString()}`, { scroll: false });
  }, [router, params]);

  const load = useCallback(async () => {
    const my = ++req.current;
    // Paginated fetch (1000-row PostgREST cap; the table already has >1000 rows).
    const [holdingsRes, txnsRes] = await Promise.all([
      fetchAllInvestmentRows<InvestmentHoldingRow>('investment_holdings', '*', 'name'),
      fetchAllInvestmentRows<TxnLite>(
        'investment_transactions',
        'portfolio_owner, instrument_key, txn_date, amount_minor, txn_type, asset_class',
      ),
    ]);
    if (my !== req.current) return;
    setLoadError(holdingsRes.error ?? txnsRes.error);
    setRows(holdingsRes.rows.map((r) => ({
      ...r,
      units: Number(r.units),
    })));
    setTxnRows(txnsRes.rows);
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  // FD count + owner-dropdown source: best-effort (an error leaves fdRows
  // null — the FD tab simply stays hidden and the panel keeps its own retry
  // banner). Same fetch shape as FixedDepositsPanel; re-fetches on
  // FD_CHANGED_EVENT so saves/closes from the panel update the pill counts.
  const loadFds = useCallback(async () => {
    const { data } = await getSupabase()
      .from('fixed_deposits')
      .select('*')
      .order('start_date', { ascending: false });
    if (data) {
      setFdRows(((data ?? []) as Record<string, unknown>[]).map(normaliseFixedDepositRow));
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await loadFds();
    })();
  }, [loadFds]);

  useEffect(() => {
    const onFdChanged = () => {
      void loadFds();
    };
    window.addEventListener(FD_CHANGED_EVENT, onFdChanged);
    return () => window.removeEventListener(FD_CHANGED_EVENT, onFdChanged);
  }, [loadFds]);

  // Owner discovery: union of holdings + transaction + FD owners (FD-only
  // owners now appear in the dropdown too), sorted. Derived via memo — never
  // state — so it can never trip the synchronous-setState-in-effect rule.
  const owners = useMemo(() => {
    if (rows === null || txnRows === null) return [];
    const ownerSet = new Set<string>();
    for (const r of rows) ownerSet.add(r.portfolio_owner);
    for (const t of txnRows) ownerSet.add(t.portfolio_owner);
    for (const fd of fdRows ?? []) ownerSet.add(fd.portfolio_owner);
    return Array.from(ownerSet).sort();
  }, [rows, txnRows, fdRows]);

  /** Persist a manually supplied NSE ticker so live-price refreshes can quote it. */
  const saveSymbol = useCallback(
    async (row: InvestmentHoldingRow, symbol: string) => {
      const { error } = await getSupabase()
        .from('investment_holdings')
        .update({ symbol, updated_at: new Date().toISOString() })
        .eq('id', row.id);
      setSymbolError(error?.message ?? null);
      if (!error) await load();
    },
    [load],
  );

  const scopedRows = rows === null
    ? []
    : owner === 'all'
      ? rows
      : rows.filter((r) => r.portfolio_owner === owner);

  // Available tabs = classes with stored holdings for this owner; derive, never set.
  const available = TAB_ORDER.filter((c) => scopedRows.some((r) => r.asset_class === c));
  const activeAsset = available.includes(assetChoice) ? assetChoice : (available[0] ?? 'mf');

  // FD tab scope: every FD of the selected owner (any status) drives the
  // pill's visibility; ACTIVE FDs drive the pill count and the "Holdings (N)"
  // roll-up. Best-effort: fdRows null (fetch failed / not loaded yet) simply
  // hides the pill unless the user deep-linked onto it.
  const scopedFds = fdRows === null
    ? []
    : owner === 'all'
      ? fdRows
      : fdRows.filter((r) => r.portfolio_owner === owner);
  const fdActiveCount = scopedFds.filter((r) => r.status === 'active').length;
  // Show the FD pill when the selected owner has ≥1 FD (active or closed),
  // OR while the user is on the FD tab (so it never vanishes mid-view — e.g.
  // a ?asset=fd deep link for an owner whose FDs were all closed elsewhere).
  const fdTabVisible = scopedFds.length > 0 || fdOpen;
  const fdActive = fdOpen && fdTabVisible;

  // "% of port." denominator for the detail table: the TOTAL portfolio market
  // value (ALL asset classes) for the active owner scope — Value-Research
  // style, so a tab's rows report their share of the whole portfolio (the
  // tab's Total row shows its portfolio share, not 100%). Computed from the
  // UNFILTERED owner-scoped rows so search / Gainers-Losers never move it.
  const portfolioTotalMarket = scopedRows.reduce(
    (sum, r) => sum + (pricedMarketOf(r) ?? 0),
    0,
  );

  const q = query.trim().toLowerCase();
  const classRows = scopedRows.filter((r) => r.asset_class === activeAsset);
  const searched = q
    ? classRows.filter((r) =>
        [r.name, r.symbol ?? '', r.folio ?? '', r.category ?? '', r.instrument_key]
          .some((v) => v.toLowerCase().includes(q)),
      )
    : classRows;
  const perfFiltered = perf === 'all'
    ? searched
    : searched.filter((r) => {
        const p = pnlOf(r);
        if (p === null) return false;
        return perf === 'gainers' ? p >= 0 : p < 0;
      });

  const loading = rows === null;

  // Per-holding XIRR (null until mounted or when not computable); keyed by
  // `${portfolio_owner}|${instrument_key}` and consumed by HoldingsDetailTable.
  const today = useToday();
  const xirrBy =
    rows !== null && txnRows !== null && today !== null
      ? holdingsXirrBy(txnRows, rows, today)
      : null;

  // XIRR for a clubbed holding: its MERGED cash flows — every child row's
  // transactions plus ONE terminal inflow of the group's rolled-up value. Child
  // XIRRs are never averaged; nothing computable ⇒ null, which the table shows
  // as an em dash.
  const computeGroupXirr = useCallback(
    (children: GroupableHoldingInput[]): number | null => {
      if (txnRows === null || today === null || children.length === 0) return null;
      const keys = new Set(children.map((c) => c.instrument_key ?? '').filter(Boolean));
      if (keys.size === 0) return null;
      const flows: XirrFlow[] = txnRows
        .filter((t) => (owner === 'all' || t.portfolio_owner === owner) && keys.has(t.instrument_key))
        .map((t) => ({ date: t.txn_date, amountMinor: t.amount_minor }));
      let value = 0;
      let priceIso = '';
      for (const c of children) {
        const price = typeof c.price_minor === 'number' && Number.isFinite(c.price_minor) ? c.price_minor : 0;
        const units = typeof c.units === 'number' && Number.isFinite(c.units) ? c.units : 0;
        if (price > 0 && units > 0) value += Math.round(price * units);
        const asOf = c.price_as_of ?? null;
        if (asOf !== null && asOf > priceIso) priceIso = asOf;
      }
      if (flows.length === 0 || value <= 0) return null;
      flows.push({ date: priceIso || today, amountMinor: value });
      return xirrOf(flows);
    },
    [txnRows, today, owner],
  );

  // Scoped KPI strip for the active tab (owner + asset class, ignoring the
  // search box and Gainers/Losers chips): Current Value | Unrealised P&L (+XIRR
  // subline) | 1D change | Invested. Strict P&L math unchanged; the 1D figure
  // sums rows that have BOTH price and previous close (same rule as the table).
  let kInvested = 0;
  let kMarket = 0;
  let kPnl = 0;
  let kPricedInvested = 0;
  let latestPriceIso = '';
  for (const r of classRows) {
    const inv = investedOf(r);
    const mv = pricedMarketOf(r);
    if (inv !== null) kInvested += inv;
    if (mv !== null) kMarket += mv;
    if (inv !== null && mv !== null) {
      kPnl += mv - inv;
      kPricedInvested += inv;
    }
    if (r.price_as_of !== null && r.price_as_of > latestPriceIso) latestPriceIso = r.price_as_of;
  }
  const kPnlPct = kPricedInvested > 0 ? (kPnl / kPricedInvested) * 100 : null;
  const pricesAsOf = shortDate(latestPriceIso || null);

  // "Refreshed …" caption: the newer of the freshest DB `updated_at` among
  // priced rows and the last manual-refresh stamp. The localStorage read is
  // SSR-safe (server snapshot null → hidden until hydrated), and the formatter
  // pins Asia/Kolkata, so server and client markup agree.
  const lastManualRefresh = useLastManualRefreshAt();
  const dbRefreshIso = latestUpdatedAt(scopedRows);
  const refreshedAtIso =
    lastManualRefresh !== null &&
    dbRefreshIso !== null &&
    Date.parse(lastManualRefresh) > Date.parse(dbRefreshIso)
      ? lastManualRefresh
      : (dbRefreshIso ?? lastManualRefresh);
  const refreshedCaption = formatRefreshDateTime(refreshedAtIso);

  // Tab aggregate XIRR: EVERY transaction of this asset class + owner — including
  // fully-exited positions whose holdings rows were removed on re-upload — plus
  // one terminal inflow of the priced market value (latest price_as_of, fallback
  // today), mirroring aggregateXirrMinor on the portfolio cards.
  const classTxns = txnRows === null
    ? []
    : txnRows.filter(
        (t) => (owner === 'all' || t.portfolio_owner === owner) && t.asset_class === activeAsset,
      );
  const tabXirr =
    today !== null && classTxns.length > 0 && kMarket > 0
      ? aggregateXirrMinor(classTxns as InvestmentTransactionRow[], classRows, today)
      : null;
  const day = computeDayChange(classRows);
  const dayTone =
    day.dayChangeMinor === 0 ? 'text-gray-100' : day.dayChangeMinor > 0 ? 'text-emerald-400' : 'text-red-400';
  const dayPct = day.dayChangePct;
  const kPnlTone = kPnl >= 0 ? 'text-emerald-400' : 'text-red-400';
  const kPnlPill =
    kPnlPct === null ? '' : kPnl >= 0 ? 'bg-emerald-500/10 text-emerald-400' : 'bg-red-500/10 text-red-400';
  const kXirrToneVal = xirrTone(tabXirr);
  const kXirrCls =
    kXirrToneVal === 'pos'
      ? 'text-emerald-400'
      : kXirrToneVal === 'neg'
        ? 'text-red-400'
        : 'text-slate-400';

  return (
    <>
    <Card>
      <CardTitle
        right={
          <button
            type="button"
            className={btn('primary')}
            onClick={openUpload}
            title="Upload a Value Research Holdings Statement or Transaction History"
          >
            Upload
          </button>
        }
      >
        Investment Holdings
      </CardTitle>
      <div className="space-y-4">
        {/* HoldingsUpload stays mounted in controlled mode so the header
            Upload button can open its hidden file picker; its redundant
            trigger row is hidden via CSS (same pattern as PortfolioSection).
            The active owner pre-selects the portfolio confirmation; Family
            ('all') passes no forced owner so the file heading auto-detects. */}
        <div className="[&>div>div:first-child]:hidden">
          <HoldingsUpload
            existingOwners={owners}
            externalOpen={uploadOpen}
            externalTargetOwner={owner === 'all' ? undefined : owner}
            onExternalClose={() => setUploadOpen(false)}
            onSaved={() => {
              void load();
            }}
          />
        </div>
        <InvestmentsSubNav
          active="holdings"
          owner={owner}
          activeAsset={activeAsset}
          holdingsCount={scopedRows.length + fdActiveCount}
          txnCount={txnRows?.filter((t) => owner === 'all' || t.portfolio_owner === owner).length}
          owners={owners}
          onOwnerChange={setOwner}
        />

        {/* Asset tabs + Fixed Deposits pill: only classes with count > 0; the
            row hides entirely when the active owner has just one asset class
            (auto-selected) AND no FDs. The FD pill follows the same visibility
            rule (≥1 FD for the owner, or the tab is already open) and sits
            next to Mutual Funds / Stocks & ETFs / SGBs / NPS with identical
            pill styling. */}
        {!loading && (available.length > 1 || fdTabVisible) ? (
          <div className="flex flex-wrap items-center gap-3">
            <div role="group" aria-label="Asset class" className="flex flex-wrap gap-2">
              {available.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={activeAsset === c}
                  onClick={() => setAsset(c)}
                  className={`min-h-10 rounded-lg px-3 text-sm font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                    activeAsset === c ? TAB_CLS.active : TAB_CLS.idle
                  }`}
                >
                  {TAB_LABEL[c]} ({scopedRows.filter((r) => r.asset_class === c).length})
                </button>
              ))}
              {fdTabVisible ? (
                <button
                  type="button"
                  aria-pressed={fdActive}
                  onClick={openFd}
                  className={`min-h-10 rounded-lg px-3 text-sm font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                    fdActive ? TAB_CLS.active : TAB_CLS.idle
                  }`}
                >
                  Fixed Deposits ({fdActiveCount})
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {loadError ? (
          <Banner kind="error">{loadError}</Banner>
        ) : loading ? (
          <p className="text-sm text-gray-400">Loading holdings…</p>
        ) : fdActive ? (
          /* FD tab: FixedDepositsPanel owns the KPI summary, table, Show
             closed, + Add FD (with Fill from FD PDF), Edit and Close / Mature
             — identical to /investments, zero duplicated code. `embedded`
             drops its own surface shell so it nests inside this Card. */
          <FixedDepositsPanel owner={owner} embedded />
        ) : rows.length === 0 ? (
          <p className="text-sm text-gray-400">
            No stored holdings yet. Upload a Value Research Holdings Statement (.xls) on the
            Investments page.
          </p>
        ) : (
          <>
            {symbolError ? <Banner kind="error">{symbolError}</Banner> : null}

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-xl border border-slate-700/80 border-l-2 border-l-emerald-400 bg-slate-900/80 px-4 py-3">
                <p className="text-xs text-slate-400">Current Value</p>
                <p className="mt-0.5 text-lg font-bold tabular text-gray-100">{formatINR(kMarket)}</p>
                {pricesAsOf !== null ? (
                  <p className="mt-0.5 text-xs text-slate-500">
                    Prices as of {pricesAsOf}
                    {refreshedCaption !== null ? (
                      <> · Refreshed <span className="tabular">{refreshedCaption}</span></>
                    ) : null}
                  </p>
                ) : null}
              </div>
              <div className="rounded-xl border border-slate-700/80 border-l-2 border-l-blue-400 bg-slate-900/80 px-4 py-3">
                <p className="text-xs text-slate-400">Unrealised P&L</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  <span className={`text-lg font-bold tabular ${kPnlTone}`}>{formatINRSigned(kPnl)}</span>
                  {kPnlPct !== null ? (
                    <span className={`rounded-full px-1.5 py-0.5 text-xs font-semibold tabular ${kPnlPill}`}>
                      {`${kPnlPct >= 0 ? '+' : ''}${kPnlPct.toFixed(1)}%`}
                    </span>
                  ) : null}
                </p>
                <p className={`mt-0.5 text-xs tabular ${kXirrCls}`}>
                  XIRR {tabXirr !== null ? formatXirr(tabXirr) : '\u2014'}
                </p>
              </div>
              <div className="rounded-xl border border-slate-700/80 border-l-2 border-l-amber-400 bg-slate-900/80 px-4 py-3">
                <p className="text-xs text-slate-400">1D Change</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  <span className={`text-lg font-bold tabular ${dayTone}`}>{formatINRSigned(day.dayChangeMinor)}</span>
                  {day.pricedCount > 0 ? (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-xs font-semibold tabular ${
                        dayPct >= 0 ? 'bg-emerald-500/10 text-emerald-400' : 'bg-red-500/10 text-red-400'
                      }`}
                    >
                      {`${dayPct >= 0 ? '+' : ''}${dayPct.toFixed(1)}%`}
                    </span>
                  ) : null}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {day.pricedCount} of {day.totalCount} holdings priced
                </p>
              </div>
              <div className="rounded-xl border border-slate-700/80 border-l-2 border-l-slate-500 bg-slate-900/80 px-4 py-3">
                <p className="text-xs text-slate-400">Invested</p>
                <p className="mt-0.5 text-lg font-bold tabular text-gray-100">{formatINR(kInvested)}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div role="group" aria-label="Performance filter" className="flex flex-wrap gap-1.5">
                {PERF_CHIPS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    aria-pressed={perf === p.key}
                    onClick={() => setPerf(p.key)}
                    className={`min-h-10 cursor-pointer rounded-lg px-2.5 text-xs font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                      perf === p.key ? TAB_CLS.active : TAB_CLS.idle
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <label className="sr-only" htmlFor="holdings-search">Search holdings</label>
              <input
                id="holdings-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name, symbol, folio, ISIN…"
                className={`min-h-10 flex-1 min-w-40 rounded-lg border border-slate-700/80 bg-slate-900/80 px-3 text-sm text-gray-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60`}
              />
            </div>

            {activeAsset === 'sgb' ? (
              <div className="mb-2">
                <SgbUpdateControls rows={classRows} onMutated={load} />
              </div>
            ) : null}

            <HoldingsDetailTable
              key={`${owner}:${activeAsset}`}
              rows={perfFiltered}
              owner={owner}
              ownersCount={owners.length}
              today={today}
              onSymbolSave={saveSymbol}
              xirrBy={xirrBy ?? undefined}
              computeGroupXirr={computeGroupXirr}
              portfolioTotalMarket={portfolioTotalMarket}
              onMutated={load}
              onAddTxn={setTxnTarget}
              onViewTxns={setDrawerTarget}
            />
          </>
        )}
      </div>
    </Card>
    {/* "Add a transaction" for the clicked holding. Saving refetches BOTH tables. */}
    {txnTarget !== null ? (
      <HoldingTxnModal
        holding={txnTarget}
        onClose={() => setTxnTarget(null)}
        onSaved={async () => {
          setTxnTarget(null);
          await load();
        }}
        onUndo={setUndoToast}
      />
    ) : null}
    {/* Per-row transaction drawer: scoped list plus inline edit / delete, whose
        writes refetch BOTH tables. */}
    {drawerTarget !== null ? (
      <HoldingTxnDrawer
        holding={drawerTarget}
        onClose={() => setDrawerTarget(null)}
        onMutated={load}
        onUndo={setUndoToast}
      />
    ) : null}
    {/* Summary toast, bottom-right. Its undo() already refetches via load(). */}
    {undoToast !== null ? (
      <TxnUndoToast
        payload={undoToast}
        onDismiss={() => setUndoToast(null)}
      />
    ) : null}
    </>
  );
}