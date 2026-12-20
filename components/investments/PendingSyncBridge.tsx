'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatINR, formatINRSigned } from '@/lib/money';
import { brokerAccounts, type BrokerAccount } from '@/lib/investments/broker';
import { getSupabase } from '@/lib/supabase';
import type { InvestmentHoldingRow } from '@/lib/investments/types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const TOGGLE_CLS =
  'inline-flex min-h-10 items-center rounded-lg border border-slate-700/80 bg-slate-900/80 px-3 text-xs text-gray-200 transition-colors hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

function fmtAsOf(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

/** Strict market value: only when a price and units exist (never a cost fallback). */
function pricedMarketOf(r: InvestmentHoldingRow): number | null {
  if (r.price_minor === null || r.units <= 0) return null;
  return Math.round(r.price_minor * r.units);
}

interface PendingRow {
  txnId: number;
  txnDate: string;
  label: string;
  /** Signed paise on the broker leg: deposit positive, withdrawal back to bank negative. */
  amountMinor: number;
}

/**
 * Pending Zerodha Sync bridge on /investments.
 *
 * The broker account already holds every fund injected into it, but purchases
 * made AFTER the uploaded Holdings Statement date are not yet reflected in the
 * stored holdings, so their value is missing from the live number.
 *
 *   Total Investment Value = Live Holdings (market value) + Pending Zerodha Sync
 *
 * Cutoff = the selected owner's latest `holdings_as_of_date` (for 'all', the
 * latest across every owner). The pending amount sums SIGNED broker-leg
 * postings (deposits +, withdrawals back to bank −) for non-voided transactions
 * after that date, so the net is accurate. All matching broker account ids count
 * (never LIMIT 1) per owner decision 4.
 *
 * Pending Sync is deliberately NOT fed into Unrealised P&L or XIRR — it is an
 * uncovered cash amount, not an investment with a cost basis.
 * The ledger tiles (Net Worth / Wealth Trajectory) stay untouched and keep
 * reporting cost-basis funds, per owner decision 1(a).
 */
export default function PendingSyncBridge({
  holdings,
  owner,
}: {
  holdings: InvestmentHoldingRow[];
  /** Selected portfolio owner, or 'all'. */
  owner: string;
}) {
  const [pending, setPending] = useState<PendingRow[] | null>(null);
  const [brokerNames, setBrokerNames] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const req = useRef(0);

  // Latest holdings as-of date for the selected scope.
  let asOf: string | null = null;
  for (const r of holdings) {
    const d = r.holdings_as_of_date;
    if (d !== null && (asOf === null || d > asOf)) asOf = d;
  }

  const load = useCallback(async () => {
    if (asOf === null) {
      setPending(null);
      return;
    }
    const my = ++req.current;
    const db = getSupabase();
    const { data: accData, error: accError } = await db
      .from('accounts')
      .select('id,name,subtype,is_active');
    if (my !== req.current) return;
    if (accError) {
      setError(accError.message);
      return;
    }
    const brokers = brokerAccounts((accData ?? []) as BrokerAccount[]);
    if (brokers.length === 0) {
      setPending([]);
      setBrokerNames([]);
      return;
    }
    setBrokerNames(brokers.map((b) => b.name));

    // Aliased postings embed (app/ledger-query.ts convention) so only
    // transactions that actually touch a broker account are fetched.
    const results = await Promise.all(
      brokers.map((b) =>
        db
          .from('transactions')
          .select('id,txn_date,payee,narration,kind,voided_at,broker_postings:postings!inner(id,account_id,amount_minor)')
          .is('voided_at', null)
          .gt('txn_date', asOf as string)
          .eq('broker_postings.account_id', b.id),
      ),
    );
    if (my !== req.current) return;
    const failed = results.find((r) => r.error);
    if (failed?.error) {
      setError(failed.error.message);
      return;
    }

    const brokerIds = new Set(brokers.map((b) => b.id));
    const rows: PendingRow[] = [];
    const seen = new Set<number>();
    for (const res of results) {
      for (const txn of (res.data ?? []) as {
        id: number;
        txn_date: string;
        payee: string | null;
        narration: string | null;
        broker_postings: { id: number; account_id: number; amount_minor: number }[];
      }[]) {
        if (seen.has(txn.id)) continue;
        const legs = (txn.broker_postings ?? []).filter((p) => brokerIds.has(p.account_id));
        if (legs.length === 0) continue;
        seen.add(txn.id);
        rows.push({
          txnId: txn.id,
          txnDate: txn.txn_date,
          label: txn.payee?.trim() || txn.narration?.trim() || 'Transfer',
          amountMinor: legs.reduce((a, p) => a + p.amount_minor, 0),
        });
      }
    }
    rows.sort((a, b) => (a.txnDate < b.txnDate ? 1 : a.txnDate > b.txnDate ? -1 : 0));
    setPending(rows);
  }, [asOf]);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  const liveMarket = holdings.reduce((a, r) => a + (pricedMarketOf(r) ?? 0), 0);
  const pendingMinor = (pending ?? []).reduce((a, r) => a + r.amountMinor, 0);
  const total = liveMarket + pendingMinor;
  const hasPriced = holdings.some((r) => pricedMarketOf(r) !== null);

  return (
    <div className="surface-panel rounded-2xl p-4">
      <p className="mb-2 text-xs font-semibold text-slate-400">Total Investment Value</p>
      {asOf === null ? (
        <p className="text-sm text-gray-400">
          No holdings snapshot yet — upload a Value Research Holdings Statement to get a live total.
        </p>
      ) : (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <p className="text-xs text-slate-400">Live Holdings</p>
              <p className="text-lg font-bold tabular text-gray-100">{formatINR(liveMarket)}</p>
              {hasPriced ? null : (
                <p className="mt-0.5 text-xs text-slate-400">Refresh live prices to price holdings</p>
              )}
            </div>
            <div>
              <p className="text-xs text-slate-400">Pending Zerodha Sync</p>
              <p
                className={`text-lg font-bold tabular ${
                  pendingMinor > 0 ? 'text-amber-400' : pendingMinor < 0 ? 'text-red-400' : 'text-gray-100'
                }`}
              >
                {formatINRSigned(pendingMinor)}
              </p>
              <p className="mt-0.5 text-xs text-slate-400">
                {pending === null
                  ? 'Checking…'
                  : `${pending.length} transfer${pending.length === 1 ? '' : 's'} after ${fmtAsOf(asOf)}${
                      owner !== 'all' ? ` · ${owner}` : ''
                    }`}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Total</p>
              <p className="text-xl font-bold tabular text-gray-100">{formatINR(total)}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={open}
              className={TOGGLE_CLS}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? 'Hide breakdown' : 'Show breakdown'}
            </button>
            <span className="text-xs text-slate-400">
              Broker account: {brokerNames.length > 0 ? brokerNames.join(', ') : 'none matched'}
            </span>
          </div>
          {open ? (
            pending === null ? (
              <p className="text-sm text-gray-400">Loading pending transfers…</p>
            ) : pending.length === 0 ? (
              <p className="text-sm text-gray-400">
                No transfers into the broker account after {fmtAsOf(asOf)} — nothing pending.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-slate-400">
                      <th className="pb-2 pr-3">Date</th>
                      <th className="pb-2 pr-3">Transfer</th>
                      <th className="pb-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="text-gray-200">
                    {pending.map((r) => (
                      <tr key={r.txnId} className="border-t border-gray-800">
                        <td className="py-2 pr-3 tabular">{fmtAsOf(r.txnDate)}</td>
                        <td className="py-2 pr-3">{r.label}</td>
                        <td
                          className={`py-2 text-right tabular ${
                            r.amountMinor >= 0 ? 'text-amber-400' : 'text-red-400'
                          }`}
                        >
                          {formatINRSigned(r.amountMinor)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
          {error ? <p className="text-xs text-red-300">{error}</p> : null}
        </div>
      )}
      <p className="mt-2 text-xs text-slate-400">
        Pending Sync is uncovered cash: it is excluded from Unrealised P&amp;L and XIRR. The
        Net Worth and Wealth Trajectory tiles stay on ledger cost-basis funds and are not changed
        by this bridge.
      </p>
    </div>
  );
}