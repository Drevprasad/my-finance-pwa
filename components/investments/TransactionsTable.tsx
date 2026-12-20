'use client';

import { useMemo, useState } from 'react';
import { btn } from '@/components/ui';
import { formatINR, formatINRSigned } from '@/lib/money';
import type { InvestmentTransactionRow, VrAssetClass, VrTxnType } from '@/lib/investments/types';

const PAGE_SIZE = 50;

const TYPE_LABEL: Record<VrTxnType, string> = {
  buy: 'Buy',
  sell: 'Sell',
  bonus: 'Bonus',
  split: 'Split',
  dividend: 'Dividend',
  demerger_in: 'Demerger In',
  demerger_out: 'Demerger Out',
};

const CLASS_BADGE: Record<string, string> = {
  mf: 'MF',
  stock: 'Stock',
  sgb: 'SGB',
};

type TypeGroup = 'buy' | 'sell' | 'dividend' | 'other';

function typeGroup(t: VrTxnType): TypeGroup {
  return t === 'buy' || t === 'sell' || t === 'dividend' ? t : 'other';
}

/** Semantic colour: inflows emerald, outflows red, corporate actions amber. */
const PILL_CLS: Record<TypeGroup, string> = {
  buy: 'border-red-800 bg-red-950/50 text-red-300',
  sell: 'border-emerald-800 bg-emerald-950/40 text-emerald-300',
  dividend: 'border-emerald-800 bg-emerald-950/40 text-emerald-300',
  other: 'border-amber-800 bg-amber-950/40 text-amber-300',
};

const selectCls =
  'min-h-10 rounded-lg border border-gray-700 bg-gray-900 px-3 text-sm text-white focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

function labelOf(owner: string): string {
  return owner === 'unknown' ? owner : owner.charAt(0).toUpperCase() + owner.slice(1);
}

/**
 * Read-only, owner-filtered browse of stored investment_transactions rows.
 * Compact filter bar (type + search by name or ISIN), date-desc table with
 * "Show 50 more" pagination so 600+ rows render smoothly. Units & Price
 * columns hide on narrow screens.
 *
 * Asset filtering is controlled externally by the page-level asset tabs
 * (`asset` prop — when given, the redundant "All assets" dropdown is hidden).
 */
export default function TransactionsTable({
  rows,
  owner,
  asset,
}: {
  rows: InvestmentTransactionRow[];
  owner: string;
  /** Externally-controlled asset tab; hides the internal asset dropdown. */
  asset?: VrAssetClass;
}) {
  const [internalAsset, setInternalAsset] = useState('all');
  const effectiveAsset = asset ?? internalAsset;
  const [type, setType] = useState('all');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE_SIZE);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter((r) => (owner === 'all' ? true : r.portfolio_owner === owner))
      .filter((r) => (effectiveAsset === 'all' ? true : r.asset_class === effectiveAsset))
      .filter((r) => (type === 'all' ? true : typeGroup(r.txn_type) === type))
      .filter((r) =>
        q === ''
          ? true
          : (r.name ?? '').toLowerCase().includes(q) || r.instrument_key.toLowerCase().includes(q),
      )
      .sort((a, b) =>
        b.txn_date === a.txn_date ? b.id - a.id : b.txn_date.localeCompare(a.txn_date),
      );
  }, [rows, owner, effectiveAsset, type, query]);

  const visible = filtered.slice(0, shown);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {asset === undefined ? (
          <select
            aria-label="Asset class filter"
            className={selectCls}
            value={internalAsset}
            onChange={(e) => {
              setInternalAsset(e.target.value);
              setShown(PAGE_SIZE);
            }}
          >
            <option value="all">All assets</option>
            <option value="mf">MF</option>
            <option value="stock">Stocks</option>
          </select>
        ) : null}
        <select
          aria-label="Transaction type filter"
          className={selectCls}
          value={type}
          onChange={(e) => {
            setType(e.target.value);
            setShown(PAGE_SIZE);
          }}
        >
          <option value="all">All types</option>
          <option value="buy">Buy</option>
          <option value="sell">Sell</option>
          <option value="dividend">Dividend</option>
          <option value="other">Other</option>
        </select>
        <input
          type="search"
          placeholder="Search name or ISIN…"
          aria-label="Search transactions"
          className={`${selectCls} min-w-0 flex-1`}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setShown(PAGE_SIZE);
          }}
        />
        <span className="text-xs tabular text-slate-400">
          {filtered.length} transactions
        </span>
      </div>

      {visible.length === 0 ? (
        <p className="text-sm text-slate-400">No transactions match these filters.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-400">
                <th className="pb-2 pr-3">Date</th>
                <th className="pb-2 pr-3">Instrument</th>
                <th className="pb-2 pr-3">Type</th>
                <th className="hidden pb-2 pr-3 text-right sm:table-cell">Units</th>
                <th className="hidden pb-2 pr-3 text-right sm:table-cell">Price</th>
                <th className="pb-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="text-gray-200">
              {visible.map((r) => (
                <tr key={r.dedup_hash} className="border-t border-gray-800">
                  <td className="py-2 pr-3 tabular text-xs text-slate-400">{r.txn_date}</td>
                  <td className="py-2 pr-3">
                    <span>{r.name ?? r.instrument_key}</span>
                    <span className="ml-2 rounded border border-gray-700 px-1 text-[10px] text-slate-400">
                      {CLASS_BADGE[r.asset_class] ?? r.asset_class}
                    </span>
                    {owner === 'all' ? (
                      <span className="ml-2 text-xs text-slate-400">{labelOf(r.portfolio_owner)}</span>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-xs ${PILL_CLS[typeGroup(r.txn_type)]}`}
                    >
                      {TYPE_LABEL[r.txn_type]}
                    </span>
                  </td>
                  <td className="hidden py-2 pr-3 text-right tabular sm:table-cell">
                    {r.units !== null ? r.units : '—'}
                  </td>
                  <td className="hidden py-2 pr-3 text-right tabular sm:table-cell">
                    {r.price_minor !== null ? formatINR(r.price_minor) : '—'}
                  </td>
                  <td
                    className={`py-2 text-right tabular ${r.amount_minor >= 0 ? 'text-emerald-400' : 'text-gray-200'}`}
                  >
                    {formatINRSigned(r.amount_minor)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {shown < filtered.length ? (
        <button type="button" className={btn('neutral')} onClick={() => setShown((n) => n + PAGE_SIZE)}>
          Show 50 more
        </button>
      ) : null}
    </div>
  );
}