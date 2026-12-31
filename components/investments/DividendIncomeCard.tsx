'use client';

import { useMemo, useState } from 'react';
import { formatINR } from '@/lib/money';
import { ownerLabel } from '@/lib/investments/owners';
import {
  getIndianFY,
  groupDividendsByFY,
  groupDividendsByStock,
} from '@/lib/investments/dividendSummary';
import { ITR_QUARTERS, bucketByItrQuarter } from '@/lib/tax/itrQuarters';
import type { InvestmentTransactionRow } from '@/lib/investments/types';

/**
 * FY Dividend Income card for /investments/tax (feat/dividend-views, Step 2).
 * Pure presentation over the dividendSummary.ts helpers — no fetching, no
 * clock reads, no capital-gains math (dividends are slab-rate "Income from
 * Other Sources" and never mix into the FIFO STCG/LTCG report).
 *
 * Driven by the page's existing FY selector (`fy`) and Owner filter
 * (`owner`; 'all' = Family): the headline is the selected FY total for the
 * selected scope, the owner strip appears only in Family view, and the
 * stock-wise table is the selected FY's payouts.
 */

/**
 * 194 TDS bar per stock per owner, in paise: ₹10,000 from FY 2025-26
 * onward, ₹5,000 for earlier FYs. Returns null when the FY label carries
 * no parseable start year (badge then never shows).
 */
function tdsThresholdMinor(fy: string): number | null {
  const startYear = Number.parseInt(fy.slice(3, 7), 10);
  if (!Number.isFinite(startYear)) return null;
  return startYear >= 2025 ? 1_000_000 : 500_000;
}

export default function DividendIncomeCard({
  txns,
  owner,
  fy,
}: {
  /** ALL investment transaction rows (the card scopes by `owner` itself). */
  txns: InvestmentTransactionRow[];
  /** 'all' = Family, else an owner slug. */
  owner: string;
  /** FY label from the page selector, e.g. 'FY 2026-27'. */
  fy: string;
}) {
  const scopedTxns = useMemo(
    () => (owner === 'all' ? txns : txns.filter((t) => t.portfolio_owner === owner)),
    [txns, owner],
  );

  // Headline: selected-FY total + payout count; `byOwner` feeds the Family strip.
  const fyGroup = useMemo(
    () => groupDividendsByFY(scopedTxns).find((g) => g.fy === fy) ?? null,
    [scopedTxns, fy],
  );

  // Selected-FY dividend rows, owner-scoped (drives the stock table + TDS map).
  // Invalid txn_date rows yield fy '' and drop out, matching groupDividendsByFY.
  const fyDivRows = useMemo(
    () => scopedTxns.filter((t) => t.txn_type === 'dividend' && getIndianFY(t.txn_date) === fy),
    [scopedTxns, fy],
  );
  const stockGroups = useMemo(() => groupDividendsByStock(fyDivRows), [fyDivRows]);

  // 194 TDS is per payee: a stock shared across owners is flagged only when
  // ONE owner's dividends in this FY cross the threshold.
  const tdsStocks = useMemo(() => {
    const threshold = tdsThresholdMinor(fy);
    if (threshold === null) return new Set<string>();
    const byStock = new Map<string, Map<string, number>>();
    for (const d of fyDivRows) {
      let perOwner = byStock.get(d.instrument_key);
      if (!perOwner) {
        perOwner = new Map();
        byStock.set(d.instrument_key, perOwner);
      }
      perOwner.set(d.portfolio_owner, (perOwner.get(d.portfolio_owner) ?? 0) + d.amount_minor);
    }
    const hit = new Set<string>();
    for (const [stock, perOwner] of byStock) {
      for (const total of perOwner.values()) {
        if (total > threshold) {
          hit.add(stock);
          break;
        }
      }
    }
    return hit;
  }, [fyDivRows, fy]);

  const threshold = tdsThresholdMinor(fy);
  const totalMinor = fyGroup?.totalMinor ?? 0;
  const count = fyGroup?.count ?? 0;
  const ownerStrip = owner === 'all' && fyGroup !== null ? Object.entries(fyGroup.byOwner) : [];

  // ITR-2 Sec 234C statutory quarters for the selected FY. fyDivRows are all
  // valid FY dates (getIndianFY === fy), so skipped stays 0 and totalMinor
  // reconciles to the headline total above.
  const itrSplit = useMemo(
    () => bucketByItrQuarter(fyDivRows, (d) => d.txn_date, (d) => d.amount_minor),
    [fyDivRows],
  );

  // Subtle 1-click copy feedback: which row (quarter key or 'all') was copied.
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyText = (key: string, text: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedKey(key);
        window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
      },
      () => undefined,
    );
  };
  const copyAllTsv = () => {
    const header = ['Quarter', 'Period', 'Payouts', 'Amount'].join('\t');
    const rows = itrSplit.quarters.map((q, i) =>
      [ITR_QUARTERS[i].key.toUpperCase(), ITR_QUARTERS[i].label, String(q.count), formatINR(q.totalMinor)].join('\t'),
    );
    copyText('all', [header, ...rows].join('\n'));
  };

  return (
    <section aria-label="Dividend income" className="rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-gray-100">Dividend Income</h3>
        <span className="ml-auto text-lg font-bold tabular text-emerald-400">{formatINR(totalMinor)}</span>
        <span className="text-xs tabular text-slate-400">
          {count} payout{count === 1 ? '' : 's'}
        </span>
      </div>
      <p className="mt-0.5 text-xs text-slate-500">
        Taxed at slab rate · Income from Other Sources (excluded from Capital Gains)
      </p>

      {ownerStrip.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {ownerStrip.map(([o, minor]) => (
            <span
              key={o}
              className="rounded-full bg-slate-800/80 px-2 py-0.5 text-xs tabular text-slate-400"
            >
              {ownerLabel(o)}{' '}
              <span className="font-semibold text-gray-200">{formatINR(minor)}</span>
            </span>
          ))}
        </div>
      ) : null}

      <details className="mt-2">
        <summary className="cursor-pointer text-xs font-semibold text-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
          Stock-wise breakdown ({stockGroups.length})
        </summary>
        {stockGroups.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">No dividend payouts in {fy}.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-700/80 text-left text-xs text-slate-400">
                  <th className="pb-2 pr-3 font-medium">Stock</th>
                  <th className="pb-2 pr-3 text-right font-medium">Payouts</th>
                  <th className="pb-2 pr-3 text-right font-medium">Total</th>
                  <th className="pb-2 font-medium">Last Ex-Date</th>
                </tr>
              </thead>
              <tbody>
                {stockGroups.map((g) => (
                  <tr key={g.instrumentKey} className="border-b border-slate-800/80 last:border-b-0">
                    <td className="py-2 pr-3 text-gray-100">
                      {g.name}
                      {threshold !== null && tdsStocks.has(g.instrumentKey) ? (
                        <span
                          title={`Dividends from this stock crossed ${formatINR(threshold)} for one owner in ${fy} — TDS u/s 194 may apply`}
                          className="ml-2 rounded-full bg-amber-500/10 px-1.5 py-0.5 text-xs font-semibold text-amber-400"
                        >
                          TDS threshold
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3 text-right tabular text-slate-300">{g.count}</td>
                    <td className="py-2 pr-3 text-right font-semibold tabular text-emerald-400">
                      {formatINR(g.totalMinor)}
                    </td>
                    <td className="py-2 tabular text-slate-300">{g.lastDate}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>

      <details className="mt-2">
        <summary className="cursor-pointer text-xs font-semibold text-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
          ITR-2 Quarterly Split (Sec 234C)
        </summary>
        <p className="mt-2 text-xs text-slate-500">
          Advance-tax quarters for {fy} · instalment planning only — dividends stay slab-rate income.
        </p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-700/80 text-left text-xs text-slate-400">
                <th className="pb-2 pr-3 font-medium">Quarter</th>
                <th className="pb-2 pr-3 text-right font-medium">Payouts</th>
                <th className="pb-2 pr-3 text-right font-medium">Amount</th>
                <th className="pb-2 text-right font-medium"><span className="sr-only">Copy</span></th>
              </tr>
            </thead>
            <tbody>
              {itrSplit.quarters.map((q, i) => (
                <tr key={q.key} className="border-b border-slate-800/80">
                  <td className="py-2 pr-3">
                    <span className="font-semibold tabular text-slate-300">{ITR_QUARTERS[i].key.toUpperCase()}</span>
                    <span className="ml-2 text-slate-400">{ITR_QUARTERS[i].label}</span>
                  </td>
                  <td className="py-2 pr-3 text-right tabular text-slate-300">{q.count}</td>
                  <td className="py-2 pr-3 text-right font-semibold tabular text-emerald-400">
                    {formatINR(q.totalMinor)}
                  </td>
                  <td className="py-2 text-right">
                    {q.totalMinor !== 0 ? (
                      <button
                        type="button"
                        aria-label={`Copy ${ITR_QUARTERS[i].label} amount`}
                        onClick={() => copyText(q.key, formatINR(q.totalMinor))}
                        className="min-h-10 cursor-pointer rounded px-1.5 text-xs text-slate-500 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                      >
                        {copiedKey === q.key ? 'Copied' : '⧉'}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              <tr>
                <td className="pt-2 pr-3 text-xs font-semibold text-slate-300">Total</td>
                <td className="pt-2 pr-3 text-right tabular text-slate-300">{count}</td>
                <td className="pt-2 pr-3 text-right font-bold tabular text-emerald-400">{formatINR(itrSplit.totalMinor)}</td>
                <td className="pt-2 text-right">
                  <button
                    type="button"
                    aria-label="Copy all quarters as TSV"
                    onClick={copyAllTsv}
                    className="min-h-10 cursor-pointer rounded px-1.5 text-xs text-slate-500 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                  >
                    {copiedKey === 'all' ? 'Copied' : 'Copy TSV'}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
