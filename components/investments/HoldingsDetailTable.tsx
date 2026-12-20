'use client';

import { useState } from 'react';
import { formatINR, formatINRSigned } from '@/lib/money';
import { holdingXirrKey, xirrDisplayable, xirrTone } from '@/lib/investments/xirr';
import type { InvestmentHoldingRow } from '@/lib/investments/types';

const EDIT_CLS =
  'inline-flex min-h-10 items-center rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-xs text-gray-200 transition-colors hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const SAVE_CLS =
  'inline-flex min-h-10 items-center rounded-lg bg-blue-600 px-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const FIELD_CLS =
  'min-h-10 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
/** Subtle inline trigger for the optional NSE ticker editor. */
const TICKER_LINK_CLS =
  'mt-1 cursor-pointer rounded text-xs text-blue-400 transition-colors hover:text-blue-300 hover:underline focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const PILL_CLS =
  'rounded-full px-1.5 py-0.5 text-xs font-semibold tabular';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "18 Dec" from a YYYY-MM-DD price date; null when absent. Exported so the
 * browser toolbar can show a single shared "Prices as of" caption. */
export function shortDate(iso: string | null): string | null {
  if (!iso) return null;
  const parts = iso.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || Number.isNaN(parts[0])) return null;
  return `${parts[2]} ${MONTHS[parts[1] - 1] ?? ''}`;
}

/** Units with class-appropriate precision: 2 decimals for MF and NPS, whole for stocks. */
function unitsLabel(r: InvestmentHoldingRow): string {
  if (r.asset_class === 'mf' || r.asset_class === 'nps') return r.units.toFixed(2);
  return String(Math.round(r.units));
}

/** Single-line XIRR value for the dedicated XIRR column ('+96.1%' / '—').
 * The column header carries "p.a.", so the value never repeats it. */
function formatXirrShort(rate: number | null): string {
  if (!xirrDisplayable(rate)) return '\u2014';
  const pct = ((rate as number) * 100).toFixed(1);
  return `${(rate as number) >= 0 ? '+' : ''}${pct}%`;
}

/** Clean NSE ticker for display: RELIANCE.NS → RELIANCE (strips .NS / .BO). */
function tickerOf(symbol: string | null): string | null {
  if (!symbol) return null;
  const t = symbol.replace(/\.(NS|BO)$/i, '').trim();
  return t || null;
}

function pnlTone(pnl: number): string {
  return pnl >= 0 ? 'text-emerald-400' : 'text-red-400';
}

function pnlPillCls(pnl: number): string {
  return pnl >= 0 ? 'bg-emerald-500/10 text-emerald-400' : 'bg-red-500/10 text-red-400';
}

/** Compact signed % string for the P&L pill. */
function pnlPctLabel(pnl: number, invested: number | null): string | null {
  if (invested === null || invested <= 0) return null;
  const pct = (pnl / invested) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

/**
 * Inline NSE ticker editor for a stock whose symbol could not be resolved.
 * The ticker is stored in investment_holdings.symbol so later live-price
 * refreshes skip the Yahoo symbol search. The trigger is a subtle text link.
 */
function SymbolEditor({ name, onSave }: { name: string; onSave: (symbol: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  if (!open) {
    return (
      <button
        type="button"
        className={TICKER_LINK_CLS}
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
 * HoldingsBrowser (already filtered + sorted). Kite-style decluttered layout:
 * single-line numeric columns, hairline row dividers, hover highlight, a
 * sticky Total footer, and no repeated per-row noise (no "units", no per-row
 * "as of" dates, no weight bar column).
 *
 * Strict P&L math: a row contributes ONLY when it has both a purchase cost
 * and a priced market value; otherwise the cell renders a muted "—".
 *
 * Instrument column: Stocks & ETFs lead with the clean NSE ticker (bold) and
 * the company name muted below (sub-industry kept in the title tooltip);
 * Mutual Funds lead with the scheme name and show the category muted below.
 * The owner tag is hidden when only one owner exists.
 *
 * Responsive columns keep mobile overflow-free: 2 columns (Instrument left,
 * Current Value + stacked P&L right); every other numeric column appears
 * progressively (Qty sm, LTP/Invested md, Avg. cost lg, XIRR xl).
 *
 * The sticky <tfoot> totals reflect the CURRENT filtered rows and update
 * whenever the browser re-sorts or filters.
 */
export default function HoldingsDetailTable({
  rows,
  owner,
  ownersCount,
  onSymbolSave,
  xirrBy,
}: {
  rows: InvestmentHoldingRow[];
  owner: string;
  /** Number of distinct owners — the owner tag shows only when > 1. */
  ownersCount?: number;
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

  // Owner tag only when multiple owners exist in one "all" view.
  const showOwner = owner === 'all' && ownersCount !== undefined && ownersCount > 1;

  let invested = 0;
  let market = 0;
  let pnl = 0;
  let pnlInvested = 0;
  for (const r of rows) {
    const inv = investedOf(r);
    const mv = pricedMarketOf(r);
    if (inv !== null) invested += inv;
    if (mv !== null) market += mv;
    if (inv !== null && mv !== null) {
      pnl += mv - inv;
      pnlInvested += inv;
    }
  }
  const totalPct = pnlPctLabel(pnl, pnlInvested);

  return (
    <div className="min-w-0">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-slate-400">
              <th className="pb-2 pr-3 font-medium">Instrument</th>
              <th className="pb-2 pr-3 text-right font-medium hidden sm:table-cell">Qty</th>
              <th className="pb-2 pr-3 text-right font-medium hidden lg:table-cell">Avg. cost</th>
              <th className="pb-2 pr-3 text-right font-medium hidden md:table-cell">LTP</th>
              <th className="pb-2 pr-3 text-right font-medium hidden md:table-cell">Invested</th>
              <th className="pb-2 pr-3 text-right font-medium">Cur. value</th>
              <th className="pb-2 pr-3 text-right font-medium hidden sm:table-cell">P&L</th>
              <th className="pb-2 text-right font-medium hidden xl:table-cell">XIRR p.a.</th>
            </tr>
          </thead>
          <tbody className="text-gray-200">
            {rows.map((r) => {
              const inv = investedOf(r);
              const mv = pricedMarketOf(r);
              const rowPnl = inv !== null && mv !== null ? mv - inv : null;
              const pct = rowPnl !== null ? pnlPctLabel(rowPnl, inv) : null;
              const avgCost =
                r.avg_cost_minor !== null
                  ? r.avg_cost_minor
                  : inv !== null && r.units > 0
                    ? Math.round(inv / r.units)
                    : null;
              const xirr = xirrBy?.get(holdingXirrKey(r)) ?? null;
              const xirrToneVal = xirrTone(xirr);
              const ticker = r.asset_class === 'stock' ? tickerOf(r.symbol) : null;
              const fullTitle = [
                r.name,
                r.category,
                r.folio ? `${r.asset_class === 'nps' ? 'PRAN ' : 'Folio '}${r.folio}` : null,
                r.instrument_key,
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <tr
                  key={`${r.portfolio_owner}:${r.instrument_key}`}
                  className="border-t border-slate-800/70 transition-colors hover:bg-slate-800/40"
                >
                  <td className="py-3 pr-3 align-top">
                    <span className="font-semibold text-gray-100" title={fullTitle}>
                      {ticker ?? r.name}
                    </span>
                    {showOwner ? (
                      <span className="ml-2 text-xs text-slate-400">{labelOf(r.portfolio_owner)}</span>
                    ) : null}
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2">
                      {ticker ? (
                        <span
                          className="max-w-[220px] truncate text-xs text-slate-400"
                          title={fullTitle}
                        >
                          {r.name}
                        </span>
                      ) : r.asset_class === 'nps' && r.folio ? (
                        <span className="max-w-[220px] truncate text-xs text-slate-400">
                          PRAN {r.folio}
                        </span>
                      ) : r.category ? (
                        <span
                          className="max-w-[220px] truncate text-xs text-slate-400"
                          title={r.category}
                        >
                          {r.category}
                        </span>
                      ) : null}
                      {!ticker && onSymbolSave && r.asset_class === 'stock' ? (
                        <SymbolEditor
                          name={r.name}
                          onSave={(symbol) => {
                            void onSymbolSave(r, symbol);
                          }}
                        />
                      ) : null}
                    </div>
                  </td>
                  <td className="py-3 pr-3 text-right tabular hidden sm:table-cell">
                    {unitsLabel(r)}
                  </td>
                  <td className="py-3 pr-3 text-right tabular hidden lg:table-cell">
                    {avgCost !== null ? formatINR(avgCost) : '—'}
                  </td>
                  <td className="py-3 pr-3 text-right tabular hidden md:table-cell">
                    {r.price_minor !== null ? formatINR(r.price_minor) : '—'}
                  </td>
                  <td className="py-3 pr-3 text-right tabular hidden md:table-cell">
                    {inv !== null ? formatINR(inv) : '—'}
                  </td>
                  <td className="py-3 pr-3 text-right tabular">
                    <span className="font-semibold text-gray-100">
                      {mv !== null ? formatINR(mv) : '—'}
                    </span>
                    {/* Mobile-only stacked P&L (the separate P&L column is sm+). */}
                    <span
                      className={`mt-0.5 block text-xs sm:hidden ${
                        rowPnl !== null ? pnlTone(rowPnl) : 'text-slate-400'
                      }`}
                    >
                      {rowPnl !== null
                        ? `${formatINRSigned(rowPnl)}${pct !== null ? ` · ${pct}` : ''}`
                        : '—'}
                    </span>
                  </td>
                  <td className="py-3 pr-3 text-right tabular hidden sm:table-cell">
                    {rowPnl !== null ? (
                      <>
                        <span className={pnlTone(rowPnl)}>{formatINRSigned(rowPnl)}</span>
                        {pct !== null ? (
                          <span className={`ml-1.5 ${PILL_CLS} ${pnlPillCls(rowPnl)}`}>{pct}</span>
                        ) : null}
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-3 text-right tabular hidden xl:table-cell">
                    <span
                      className={
                        xirrToneVal === 'pos'
                          ? 'text-emerald-400'
                          : xirrToneVal === 'neg'
                            ? 'text-red-400'
                            : 'text-slate-400'
                      }
                    >
                      {xirrBy ? formatXirrShort(xirr) : '—'}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="text-gray-100">
              <td className="sticky bottom-0 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-sm font-semibold">
                Total
              </td>
              <td className="sticky bottom-0 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right hidden sm:table-cell" />
              <td className="sticky bottom-0 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right hidden lg:table-cell" />
              <td className="sticky bottom-0 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right hidden md:table-cell" />
              <td className="sticky bottom-0 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular hidden md:table-cell">
                {formatINR(invested)}
              </td>
              <td className="sticky bottom-0 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular font-semibold">
                {formatINR(market)}
              </td>
              <td className="sticky bottom-0 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular hidden sm:table-cell">
                <span className={pnlTone(pnl)}>{formatINRSigned(pnl)}</span>
                {totalPct !== null ? (
                  <span className={`ml-1.5 ${PILL_CLS} ${pnlPillCls(pnl)}`}>{totalPct}</span>
                ) : null}
              </td>
              <td className="sticky bottom-0 border-t border-slate-700/80 bg-gray-900 py-3 text-right hidden xl:table-cell" />
            </tr>
          </tfoot>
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