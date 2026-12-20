'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Banner, Card, CardTitle } from '@/components/ui';
import AssetClassCards from '@/components/investments/AssetClassCards';
import HoldingsUpload from '@/components/investments/HoldingsUpload';
import LivePricesButton from '@/components/investments/LivePricesButton';
import PendingSyncBridge from '@/components/investments/PendingSyncBridge';
import PortfolioSwitcher from '@/components/investments/PortfolioSwitcher';
import { getSupabase } from '@/lib/supabase';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from '@/lib/investments/types';

const LINK_CLS =
  'inline-flex min-h-10 items-center rounded-lg bg-gray-700 px-3 text-sm font-semibold text-white transition-colors hover:bg-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

const PILL_CLS =
  'inline-flex min-h-10 items-center gap-2 rounded-full border border-slate-700/80 bg-slate-900/80 px-3 text-xs';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** YYYY-MM-DD → "18 Dec 2026" (locale-independent, no Date parsing needed). */
function fmtAsOf(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

interface OwnerSyncStats {
  holdingsLatest: string | null;
  txnCount: number;
  txnLatest: string | null;
}

/**
 * Live Investments block on /investments: owner discovery from BOTH
 * investment_holdings and investment_transactions (so owners who only have a
 * saved Transaction History still appear in the switcher) + Portfolio
 * Switcher + per-asset-class summary cards. The full holdings table now lives
 * on the dedicated /investments/holdings page (linked from the toolbar and
 * from each summary card). Transactions browsing lives on
 * /investments/transactions. Existing panels (WealthTrajectory /
 * InvestmentsPanel / FutureSimulator) stay untouched.
 *
 * The Portfolio Switcher is HIDDEN (not removed) while only one owner exists,
 * so it reappears automatically once a second family member is saved.
 */
export default function PortfolioSection() {
  const [owners, setOwners] = useState<string[]>([]);
  const [holdings, setHoldings] = useState<InvestmentHoldingRow[] | null>(null);
  const [txns, setTxns] = useState<InvestmentTransactionRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [owner, setOwner] = useState('all');
  const req = useRef(0);
  // Held so the amber "Missing (click to upload)" status pills can trigger
  // the hidden file picker inside HoldingsUpload.
  const openPickerRef = useRef<(() => void) | null>(null);
  const registerOpen = useCallback((open: () => void) => {
    openPickerRef.current = open;
  }, []);

  const loadAll = useCallback(async () => {
    const my = ++req.current;
    const db = getSupabase();
    const [holdingsRes, txnsRes] = await Promise.all([
      db.from('investment_holdings').select('*').order('name'),
      db.from('investment_transactions').select('*').order('txn_date'),
    ]);
    if (my !== req.current) return;
    setLoadError(holdingsRes.error?.message ?? txnsRes.error?.message ?? null);
    const hRows = ((holdingsRes.data as InvestmentHoldingRow[]) ?? []).map((r) => ({
      ...r,
      units: Number(r.units),
    }));
    setHoldings(hRows);
    setTxns(((txnsRes.data as InvestmentTransactionRow[]) ?? []));

    const ownerSet = new Set<string>();
    for (const r of hRows) ownerSet.add(r.portfolio_owner);
    for (const r of (txnsRes.data as InvestmentTransactionRow[] | null) ?? []) {
      ownerSet.add(r.portfolio_owner);
    }
    setOwners(Array.from(ownerSet).sort());
  }, []);

  useEffect(() => {
    void (async () => {
      await loadAll();
    })();
  }, [loadAll]);

  const scopedHoldings =
    holdings === null
      ? []
      : owner === 'all'
        ? holdings
        : holdings.filter((r) => r.portfolio_owner === owner);
  const scopedTxns =
    txns === null
      ? []
      : owner === 'all'
        ? txns
        : txns.filter((r) => r.portfolio_owner === owner);

  const loading = holdings === null || txns === null;

  // Carry the selected owner onto the dedicated transactions / holdings pages.
  const ownerQuery = owner === 'all' ? '' : `?owner=${encodeURIComponent(owner)}`;
  const txnHref = `/investments/transactions${ownerQuery}`;
  const holdingsHref = `/investments/holdings${ownerQuery}`;

  // Per-owner sync stats: latest holdings as-of date + txn count/latest date.
  const ownerStats: Record<string, OwnerSyncStats> = {};
  const statOf = (o: string): OwnerSyncStats =>
    (ownerStats[o] ??= { holdingsLatest: null, txnCount: 0, txnLatest: null });
  for (const r of holdings ?? []) {
    const s = statOf(r.portfolio_owner);
    const d = r.holdings_as_of_date;
    if (d !== null && (s.holdingsLatest === null || d > s.holdingsLatest)) s.holdingsLatest = d;
  }
  for (const t of txns ?? []) {
    const s = statOf(t.portfolio_owner);
    s.txnCount += 1;
    if (s.txnLatest === null || t.txn_date > s.txnLatest) s.txnLatest = t.txn_date;
  }
  // Selected owner: that owner's stats; All: aggregate across every owner.
  const sync: OwnerSyncStats =
    owner === 'all'
      ? Object.values(ownerStats).reduce(
          (acc, s) => ({
            holdingsLatest:
              s.holdingsLatest !== null &&
              (acc.holdingsLatest === null || s.holdingsLatest > acc.holdingsLatest)
                ? s.holdingsLatest
                : acc.holdingsLatest,
            txnCount: acc.txnCount + s.txnCount,
            txnLatest:
              s.txnLatest !== null && (acc.txnLatest === null || s.txnLatest > acc.txnLatest)
                ? s.txnLatest
                : acc.txnLatest,
          }),
          { holdingsLatest: null, txnCount: 0, txnLatest: null },
        )
      : (ownerStats[owner] ?? { holdingsLatest: null, txnCount: 0, txnLatest: null });
  const holdingsMissing = sync.holdingsLatest === null;
  const historyMissing = sync.txnCount === 0;

  return (
    <Card>
      <CardTitle
        right={
          <HoldingsUpload
            registerOpen={registerOpen}
            onSaved={() => {
              void loadAll();
            }}
          />
        }
      >
        Live Investments
      </CardTitle>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          {owners.length > 1 ? (
            <PortfolioSwitcher owners={owners} value={owner} onChange={setOwner} />
          ) : null}
          <Link href={holdingsHref} className={LINK_CLS}>
            Holdings ({scopedHoldings.length}) →
          </Link>
          <Link href={txnHref} className={LINK_CLS}>
            Transactions ({scopedTxns.length}) →
          </Link>
        </div>

        {!loading && !loadError ? (
          <div className="flex flex-wrap items-center gap-3">
            <LivePricesButton
              owner={owner}
              onDone={() => {
                void loadAll();
              }}
            />
          </div>
        ) : null}

        {!loading && !loadError ? (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Sync status">
            {holdingsMissing ? (
              <button
                type="button"
                className={`${PILL_CLS} cursor-pointer border-amber-500/50 text-amber-400 transition-colors hover:bg-amber-500/10 focus:outline-none focus:ring-2 focus:ring-blue-400/60`}
                onClick={() => openPickerRef.current?.()}
              >
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                Holdings · Missing (click to upload)
              </button>
            ) : (
              <span className={`${PILL_CLS} text-gray-200`}>
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                Holdings · {fmtAsOf(sync.holdingsLatest ?? '')}
              </span>
            )}
            {historyMissing ? (
              <button
                type="button"
                className={`${PILL_CLS} cursor-pointer border-amber-500/50 text-amber-400 transition-colors hover:bg-amber-500/10 focus:outline-none focus:ring-2 focus:ring-blue-400/60`}
                onClick={() => openPickerRef.current?.()}
              >
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                History · Missing (click to upload)
              </button>
            ) : (
              <span className={`${PILL_CLS} text-gray-200`}>
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                History · {sync.txnCount} txns{sync.txnLatest !== null ? ` (last ${fmtAsOf(sync.txnLatest)})` : ''}
              </span>
            )}
          </div>
        ) : null}

        {loadError ? (
          <Banner kind="error">{loadError}</Banner>
        ) : loading ? (
          <p className="text-sm text-gray-400">Loading portfolio…</p>
        ) : (
          <>
            <PendingSyncBridge holdings={scopedHoldings} owner={owner} />
            <AssetClassCards holdings={scopedHoldings} txns={scopedTxns} owner={owner} />
            <p className="text-xs text-slate-400">
              Summary cards below report ledger cost-basis funds (Invested, Market Value at the
              stored price). Net Worth and Wealth Trajectory are unchanged — they still count the
              funds moved into the broker account, not live market value.
            </p>
          </>
        )}
      </div>
    </Card>
  );
}