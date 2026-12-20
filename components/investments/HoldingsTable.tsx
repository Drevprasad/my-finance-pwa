'use client';

import { formatINR, formatINRSigned } from '@/lib/money';
import type { InvestmentHoldingRow, VrAssetClass } from '@/lib/investments/types';

const CLASS_LABEL: Record<VrAssetClass, string> = {
  mf: 'Mutual Funds',
  stock: 'Stocks & ETFs',
  sgb: 'Sovereign Gold Bonds',
  nps: 'NPS',
};

const CLASS_ORDER: VrAssetClass[] = ['mf', 'stock', 'sgb'];

/**
 * Grouped holdings table for /investments, filtered by the selected
 * portfolio owner ('all' shows every owner). Read-only: rows are fetched and
 * passed down by PortfolioSection so the same data feeds the summary cards.
 */
export default function HoldingsTable({
  rows,
  owner,
  txnCounts = {},
}: {
  rows: InvestmentHoldingRow[];
  owner: string;
  txnCounts?: Record<string, number>;
}) {
  const scoped = owner === 'all' ? rows : rows.filter((r) => r.portfolio_owner === owner);

  if (scoped.length === 0) {
    const storedCount =
      owner === 'all'
        ? Object.values(txnCounts).reduce((a, n) => a + n, 0)
        : (txnCounts[owner] ?? 0);
    return (
      <p className="text-sm text-gray-400">
        {storedCount > 0
          ? owner === 'all'
            ? `${storedCount} transactions stored. Upload a Value Research Holdings Statement (.xls) to see live holdings & P&L.`
            : `${storedCount} transactions stored for ${labelOf(owner)}. Upload a Value Research Holdings Statement (.xls) to see live holdings & P&L.`
          : 'No holdings yet. Upload a Value Research Holdings Statement to get started.'}
      </p>
    );
  }

  const groups = CLASS_ORDER
    .map((c) => ({
      asset_class: c,
      rows: scoped.filter((r) => r.asset_class === c),
    }))
    .filter((g) => g.rows.length > 0);

  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <section key={g.asset_class}>
          <h3 className="mb-2 text-sm font-semibold text-gray-100">
            {CLASS_LABEL[g.asset_class]} · {g.rows.length}
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-400">
                  <th className="pb-2 pr-3">Instrument</th>
                  <th className="pb-2 pr-3 text-right">Units</th>
                  <th className="pb-2 pr-3 text-right">Invested</th>
                  <th className="pb-2 pr-3 text-right">Market Value</th>
                  <th className="pb-2 text-right">Unrealised P&L</th>
                </tr>
              </thead>
              <tbody className="text-gray-200">
                {g.rows.map((r) => {
                  const mv = r.price_minor !== null && r.units > 0
                    ? Math.round(r.price_minor * r.units)
                    : (r.purchase_cost_minor ?? 0);
                  const inv = r.purchase_cost_minor ?? 0;
                  const pnl = mv - inv;
                  return (
                    <tr key={`${r.portfolio_owner}:${r.instrument_key}`} className="border-t border-gray-800">
                      <td className="py-2 pr-3">
                        <span>{r.name}</span>
                        {owner === 'all' ? (
                          <span className="ml-2 text-xs text-gray-500">{r.portfolio_owner}</span>
                        ) : null}
                        {r.symbol ? <span className="ml-2 text-xs text-gray-500">{r.symbol}</span> : null}
                        {r.folio ? <span className="ml-2 text-xs text-gray-500">Folio {r.folio}</span> : null}
                      </td>
                      <td className="py-2 pr-3 text-right tabular">{r.units}</td>
                      <td className="py-2 pr-3 text-right tabular">{formatINR(inv)}</td>
                      <td className="py-2 pr-3 text-right tabular">{formatINR(mv)}</td>
                      <td className={`py-2 text-right tabular ${pnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {formatINRSigned(pnl)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}

function labelOf(owner: string): string {
  return owner === 'unknown' ? owner : owner.charAt(0).toUpperCase() + owner.slice(1);
}