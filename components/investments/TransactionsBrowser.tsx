'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Banner, Card, CardTitle } from '@/components/ui';
import InvestmentsSubNav from '@/components/investments/InvestmentsSubNav';
import TransactionsTable from '@/components/investments/TransactionsTable';
import type { InvestmentHoldingRow, InvestmentTransactionRow, VrAssetClass } from '@/lib/investments/types';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';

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

/**
 * Dedicated transactions browse (mounted at /investments/transactions).
 * Owner discovery mirrors PortfolioSection (union of holdings + transactions
 * owners). Owners switch via the quiet dropdown in InvestmentsSubNav; the
 * top-level asset tabs list only classes with transactions for the active
 * owner and the row is hidden when there is just one class. ?owner= and
 * ?asset= set the initial selection and stay in sync on both controls.
 * Renders TransactionsTable with the externally controlled asset prop (no
 * redundant "All assets" dropdown). Must be mounted
 * inside a <Suspense> boundary (useSearchParams + static prerendering).
 */
export default function TransactionsBrowser() {
  const router = useRouter();
  const params = useSearchParams();
  const [owners, setOwners] = useState<string[]>([]);
  const [rows, setRows] = useState<InvestmentTransactionRow[] | null>(null);
  // Per-owner holdings counts (one holdings row = one holding) for the sub-nav.
  const [holdingsCountByOwner, setHoldingsCountByOwner] = useState<Record<string, number>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [owner, setOwnerState] = useState(() => params.get('owner') ?? 'all');
  const [assetChoice, setAssetChoice] = useState<VrAssetClass>(() => {
    const a = params.get('asset');
    return a === 'stock' || a === 'sgb' || a === 'nps' ? (a as VrAssetClass) : 'mf';
  });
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
      router.replace(s ? `?${s}` : '/investments/transactions', { scroll: false });
    },
    [router, params],
  );
  // URL sync: switching the asset tab rewrites ?asset= (owner kept), so the
  // InvestmentsSubNav segment links carry the same owner + asset scope.
  const setAsset = useCallback(
    (next: VrAssetClass) => {
      setAssetChoice(next);
      const qs = new URLSearchParams(params);
      qs.set('asset', next);
      router.replace(`?${qs.toString()}`, { scroll: false });
    },
    [router, params],
  );

  const load = useCallback(async () => {
    const my = ++req.current;
    // Paginated fetch (1000-row PostgREST cap; the table already has >1000 rows).
    const [rowsRes, holdingsRes] = await Promise.all([
      fetchAllInvestmentRows<InvestmentTransactionRow>('investment_transactions', '*', 'txn_date'),
      fetchAllInvestmentRows<Pick<InvestmentHoldingRow, 'portfolio_owner'>>('investment_holdings', 'portfolio_owner'),
    ]);
    if (my !== req.current) return;
    setLoadError(rowsRes.error ?? holdingsRes.error);
    setRows(rowsRes.rows);
    const ownerSet = new Set<string>();
    for (const r of rowsRes.rows) ownerSet.add(r.portfolio_owner);
    const countsByOwner: Record<string, number> = {};
    for (const r of holdingsRes.rows) {
      ownerSet.add(r.portfolio_owner);
      countsByOwner[r.portfolio_owner] = (countsByOwner[r.portfolio_owner] ?? 0) + 1;
    }
    setHoldingsCountByOwner(countsByOwner);
    setOwners(Array.from(ownerSet).sort());
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  const scopedRows = rows === null
    ? []
    : owner === 'all'
      ? rows
      : rows.filter((r) => r.portfolio_owner === owner);

  // Available asset tabs = classes with stored transactions for this owner;
  // SGB only when SGB rows exist. Falls back to MF when the requested class
  // has no rows (never change state here — derive, don't set).
  const available = TAB_ORDER.filter((c) => scopedRows.some((r) => r.asset_class === c));
  const activeAsset = available.includes(assetChoice) ? assetChoice : (available[0] ?? 'mf');

  const loading = rows === null;

  return (
    <Card>
      <CardTitle>Investment Transactions</CardTitle>
      <div className="space-y-4">
        <InvestmentsSubNav
          active="transactions"
          owner={owner}
          holdingsCount={
            rows === null
              ? undefined
              : owner === 'all'
                ? Object.values(holdingsCountByOwner).reduce((a, c) => a + c, 0)
                : (holdingsCountByOwner[owner] ?? 0)
          }
          activeAsset={activeAsset}
          txnCount={
            rows === null
              ? undefined
              : owner === 'all'
                ? rows.length
                : rows.filter((r) => r.portfolio_owner === owner).length
          }
          owners={owners}
          onOwnerChange={setOwner}
        />

        {loadError ? (
          <Banner kind="error">{loadError}</Banner>
        ) : loading ? (
          <p className="text-sm text-gray-400">Loading transactions…</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-gray-400">
            No stored transactions yet. Upload a Value Research Transaction History on the
            Investments page.
          </p>
        ) : (
          <>
            {available.length > 1 ? (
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
              </div>
            ) : null}
            <TransactionsTable
              key={`${owner}:${activeAsset}`}
              rows={scopedRows}
              owner={owner}
              asset={activeAsset}
            />
          </>
        )}
      </div>
    </Card>
  );
}