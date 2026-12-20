'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Banner, Card, CardTitle } from '@/components/ui';
import HoldingsDetailTable from '@/components/investments/HoldingsDetailTable';
import PortfolioSwitcher from '@/components/investments/PortfolioSwitcher';
import { getSupabase } from '@/lib/supabase';
import { useToday } from '@/lib/use-today';
import { holdingsXirrBy } from '@/lib/investments/xirr';
import type {
  InvestmentHoldingRow,
  InvestmentTransactionRow,
  VrAssetClass,
} from '@/lib/investments/types';

type TxnLite = Pick<
  InvestmentTransactionRow,
  'portfolio_owner' | 'instrument_key' | 'txn_date' | 'amount_minor' | 'txn_type'
>;

const TAB_LABEL: Record<VrAssetClass, string> = {
  mf: 'Mutual Funds',
  stock: 'Stocks & ETFs',
  sgb: 'SGBs',
};
const TAB_ORDER: VrAssetClass[] = ['mf', 'stock', 'sgb'];

const TAB_CLS = {
  active: 'bg-blue-600 text-white',
  idle: 'bg-gray-800 text-gray-300 hover:text-white',
};

type SortKey = 'market' | 'pnl' | 'invested' | 'name';

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'market', label: 'Market Value (high → low)' },
  { key: 'pnl', label: 'Unrealised P&L (high → low)' },
  { key: 'invested', label: 'Invested (high → low)' },
  { key: 'name', label: 'Name (A → Z)' },
];

const selectCls =
  'min-h-10 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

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
 * SGB holdings exist) plus name/ISIN search and sorting. ?owner= and ?asset=
 * set the initial selection. Owner discovery mirrors PortfolioSection (union of
 * holdings + transaction owners) and the Portfolio Switcher is HIDDEN while
 * only one owner exists, so it reappears automatically when a second family
 * member is saved.
 *
 * Read-only apart from the inline NSE ticker editor on stock rows with no
 * resolved symbol — that writes investment_holdings.symbol only.
 * Must be mounted inside a <Suspense> boundary (useSearchParams + Next 16
 * static prerendering).
 */
export default function HoldingsBrowser() {
  const params = useSearchParams();
  const [owners, setOwners] = useState<string[]>([]);
  const [rows, setRows] = useState<InvestmentHoldingRow[] | null>(null);
  const [txnRows, setTxnRows] = useState<TxnLite[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [owner, setOwner] = useState(() => params.get('owner') ?? 'all');
  const [assetChoice, setAssetChoice] = useState<VrAssetClass>(() => {
    const a = params.get('asset');
    return a === 'stock' || a === 'sgb' ? (a as VrAssetClass) : 'mf';
  });
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('market');
  const [symbolError, setSymbolError] = useState<string | null>(null);
  const req = useRef(0);

  const load = useCallback(async () => {
    const my = ++req.current;
    const db = getSupabase();
    const [holdingsRes, txnsRes] = await Promise.all([
      db.from('investment_holdings').select('*').order('name'),
      db
        .from('investment_transactions')
        .select('portfolio_owner, instrument_key, txn_date, amount_minor, txn_type'),
    ]);
    if (my !== req.current) return;
    setLoadError(holdingsRes.error?.message ?? txnsRes.error?.message ?? null);
    const hRows = ((holdingsRes.data as InvestmentHoldingRow[]) ?? []).map((r) => ({
      ...r,
      units: Number(r.units),
    }));
    setRows(hRows);
    const tRows = (txnsRes.data as TxnLite[]) ?? [];
    setTxnRows(tRows);
    const ownerSet = new Set<string>();
    for (const r of hRows) ownerSet.add(r.portfolio_owner);
    for (const r of tRows) ownerSet.add(r.portfolio_owner);
    setOwners(Array.from(ownerSet).sort());
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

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

  const q = query.trim().toLowerCase();
  const classRows = scopedRows.filter((r) => r.asset_class === activeAsset);
  const searched = q
    ? classRows.filter((r) =>
        [r.name, r.symbol ?? '', r.folio ?? '', r.category ?? '', r.instrument_key]
          .some((v) => v.toLowerCase().includes(q)),
      )
    : classRows;

  const metricOf = (r: InvestmentHoldingRow): number | null =>
    sort === 'invested' ? investedOf(r) : sort === 'pnl' ? pnlOf(r) : pricedMarketOf(r);
  const sorted = [...searched].sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name);
    const va = metricOf(a);
    const vb = metricOf(b);
    return (vb ?? Number.NEGATIVE_INFINITY) - (va ?? Number.NEGATIVE_INFINITY);
  });

  const loading = rows === null;

  // Per-holding XIRR (null until mounted or when not computable); keyed by
  // `${portfolio_owner}|${instrument_key}` and consumed by HoldingsDetailTable.
  const today = useToday();
  const xirrBy =
    rows !== null && txnRows !== null && today !== null
      ? holdingsXirrBy(txnRows, rows, today)
      : null;

  return (
    <Card>
      <CardTitle>Investment Holdings</CardTitle>
      <div className="space-y-4">
        {owners.length > 1 ? (
          <PortfolioSwitcher owners={owners} value={owner} onChange={setOwner} />
        ) : null}

        {loadError ? (
          <Banner kind="error">{loadError}</Banner>
        ) : loading ? (
          <p className="text-sm text-gray-400">Loading holdings…</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-gray-400">
            No stored holdings yet. Upload a Value Research Holdings Statement (.xls) on the
            Investments page.
          </p>
        ) : (
          <>
            {symbolError ? <Banner kind="error">{symbolError}</Banner> : null}
            <div className="flex flex-wrap items-center gap-3">
              <div role="group" aria-label="Asset class" className="flex flex-wrap gap-2">
                {available.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={activeAsset === c}
                    onClick={() => setAssetChoice(c)}
                    className={`min-h-10 rounded-lg px-3 text-sm font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                      activeAsset === c ? TAB_CLS.active : TAB_CLS.idle
                    }`}
                  >
                    {TAB_LABEL[c]} ({scopedRows.filter((r) => r.asset_class === c).length})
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
              <label className="sr-only" htmlFor="holdings-sort">Sort holdings</label>
              <select
                id="holdings-sort"
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
                className={selectCls}
              >
                {SORT_OPTIONS.map((o) => (
                  <option key={o.key} value={o.key}>{o.label}</option>
                ))}
              </select>
            </div>

            <HoldingsDetailTable
              key={`${owner}:${activeAsset}`}
              rows={sorted}
              owner={owner}
              onSymbolSave={saveSymbol}
              xirrBy={xirrBy ?? undefined}
            />
          </>
        )}
      </div>
    </Card>
  );
}