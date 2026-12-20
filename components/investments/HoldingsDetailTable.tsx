'use client';

import { useState } from 'react';
import { formatINR, formatINRSigned } from '@/lib/money';
import { formatXirr, holdingXirrKey, xirrTone } from '@/lib/investments/xirr';
import type { InvestmentHoldingRow } from '@/lib/investments/types';

const EDIT_CLS =
  'inline-flex min-h-10 items-center rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-xs text-gray-200 transition-colors hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const SAVE_CLS =
  'inline-flex min-h-10 items-center rounded-lg bg-blue-600 px-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const FIELD_CLS =
  'min-h-10 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/**
 * Inline NSE ticker editor for a stock whose symbol could not be resolved.
 * The ticker is stored in investment_holdings.symbol so later live-price
 * refreshes skip the Yahoo symbol search.
 */
function SymbolEditor({ name, onSave }: { name: string; onSave: (symbol: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  if (!open) {
    return (
      <button
        type="button"
        className={`${EDIT_CLS} mt-1`}
        onClick={() => setOpen(true)}
        aria-label={`Set the NSE ticker for ${name}`}
      >
        Set NSE ticker
      </button>
    );
  }
  return (
    <form
      className="mt-1 flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = value.trim();
        if (!trimmed) return;
        onSave(trimmed);
        setOpen(false);
        setValue('');
      }}
    >
      <label className="sr-only" htmlFor={`symbol-${name}`}>NSE ticker</label>
      <input
        id={`symbol-${name}`}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="e.g. RELIANCE.NS"
        className={`${FIELD_CLS} w-40`}
      />
      <button type="submit" className={SAVE_CLS}>Save</button>
      <button
        type="button"
        className={EDIT_CLS}
        onClick={() => {
          setOpen(false);
          setValue('');
        }}
      >
        Cancel
      </button>
    </form>
  );
}


/**
 * Read-only holdings detail table for one asset class / owner, fed by
 * HoldingsBrowser (already filtered + sorted).
 *
 * Strict P&L math: a row contributes to Unrealised P&L ONLY when it has both
 * a purchase cost and a priced market value; otherwise the cell renders a
 * muted "—". Nothing is ever derived from transactions here.
 *
 * The only edit control is the optional inline NSE ticker editor for stock rows
 * whose symbol could not be auto-resolved (`onSymbolSave`).
 *
 * The optional XIRR column is a display-only lookup from `xirrBy` (per-holding
 * rates precomputed by HoldingsBrowser via holdingsXirrBy); it renders a muted
 * "—" when a rate is absent or out of the displayable range.
 */
export default function HoldingsDetailTable({
  rows,
  owner,
  onSymbolSave,
  xirrBy,
}: {
  rows: InvestmentHoldingRow[];
  owner: string;
  /** Persist a manually supplied NSE ticker; omitted when editing is unavailable. */
  onSymbolSave?: (row: InvestmentHoldingRow, symbol: string) => Promise<void>;
  /** Per-holding XIRR rates keyed by `${portfolio_owner}|${instrument_key}`. */
  xirrBy?: Map<string, number | null>;
}) {
  if (rows.length === 0) {
    return (
      <p className="text-sm text-gray-400">
        No holdings match this view. Upload a Value Research Holdings Statement (.xls) on the
        Investments page.
      </p>
    );
  }

  let invested = 0;
  let market = 0;
  let pnl = 0;
  let priced = 0;
  for (const r of rows) {
    const inv = investedOf(r);
    const mv = pricedMarketOf(r);
    if (inv !== null) invested += inv;
    if (mv !== null) market += mv;
    if (inv !== null && mv !== null) {
      pnl += mv - inv;
      priced += 1;
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-400">
        {rows.length} holding{rows.length > 1 ? 's' : ''} · invested{' '}
        <span className="tabular text-gray-300">{formatINR(invested)}</span> · market value{' '}
        <span className="tabular text-gray-300">{formatINR(market)}</span> · Unrealised{' '}
        {priced > 0 ? (
          <span className={`tabular ${pnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
            {formatINRSigned(pnl)}
          </span>
        ) : (
          <span>—</span>
        )}
        {priced < rows.length ? ` (${priced} priced)` : null}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-slate-400">
              <th className="pb-2 pr-3">Instrument</th>
              <th className="pb-2 pr-3 text-right">Units</th>
              <th className="pb-2 pr-3 text-right">Invested</th>
              <th className="pb-2 pr-3 text-right">Market Value</th>
              <th className="pb-2 pr-3 text-right">Unrealised P&L</th>
              {xirrBy ? <th className="pb-2 text-right">XIRR</th> : null}
            </tr>
          </thead>
          <tbody className="text-gray-200">
            {rows.map((r) => {
              const inv = investedOf(r);
              const mv = pricedMarketOf(r);
              const rowPnl = inv !== null && mv !== null ? mv - inv : null;
              const pct =
                rowPnl !== null && inv !== null && inv > 0
                  ? ` (${((rowPnl / inv) * 100).toFixed(1)}%)`
                  : '';
              const xirr = xirrBy?.get(holdingXirrKey(r)) ?? null;
              const xirrToneVal = xirrTone(xirr);
              return (
                <tr key={`${r.portfolio_owner}:${r.instrument_key}`} className="border-t border-gray-800">
                  <td className="py-2 pr-3">
                    <span>{r.name}</span>
                    {owner === 'all' ? (
                      <span className="ml-2 text-xs text-slate-400">{labelOf(r.portfolio_owner)}</span>
                    ) : null}
                    {r.symbol ? (
                      <span className="ml-2 text-xs text-slate-400">{r.symbol}</span>
                    ) : onSymbolSave && r.asset_class === 'stock' ? (
                      <span className="ml-2 inline-flex">
                        <SymbolEditor
                          name={r.name}
                          onSave={(symbol) => {
                            void onSymbolSave(r, symbol);
                          }}
                        />
                      </span>
                    ) : null}
                    {r.folio ? <span className="ml-2 text-xs text-slate-400">Folio {r.folio}</span> : null}
                    {r.category ? (
                      <span className="ml-2 text-xs text-slate-400">{r.category}</span>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3 text-right tabular">{r.units}</td>
                  <td className="py-2 pr-3 text-right tabular">{inv !== null ? formatINR(inv) : '—'}</td>
                  <td className="py-2 pr-3 text-right tabular">{mv !== null ? formatINR(mv) : '—'}</td>
                  <td
                    className={`py-2 pr-3 text-right tabular ${
                      rowPnl !== null ? (rowPnl >= 0 ? 'text-emerald-400' : 'text-red-400') : 'text-slate-400'
                    }`}
                  >
                    {rowPnl !== null ? `${formatINRSigned(rowPnl)}${pct}` : '—'}
                  </td>
                  {xirrBy ? (
                    <td
                      className={`py-2 text-right tabular hidden md:table-cell ${
                        xirrToneVal === 'pos'
                          ? 'text-emerald-400'
                          : xirrToneVal === 'neg'
                            ? 'text-red-400'
                            : 'text-slate-400'
                      }`}
                    >
                      {formatXirr(xirr)}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function investedOf(r: InvestmentHoldingRow): number | null {
  if (r.purchase_cost_minor !== null) return r.purchase_cost_minor;
  if (r.avg_cost_minor !== null && r.units > 0) return Math.round(r.avg_cost_minor * r.units);
  return null;
}

/** Market value ONLY when a price and units exist — never a cost fallback. */
function pricedMarketOf(r: InvestmentHoldingRow): number | null {
  if (r.price_minor === null || r.units <= 0) return null;
  return Math.round(r.price_minor * r.units);
}

function labelOf(owner: string): string {
  return owner === 'unknown' ? owner : owner.charAt(0).toUpperCase() + owner.slice(1);
}