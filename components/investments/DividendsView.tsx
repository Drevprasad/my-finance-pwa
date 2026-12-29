'use client';

import { useMemo, useState } from 'react';
import { formatINR, formatINRSigned } from '@/lib/money';
import { useToday } from '@/lib/use-today';
import { ownerLabel } from '@/lib/investments/owners';
import {
  getIndianFY,
  groupDividendsByFY,
  groupDividendsByOwner,
  groupDividendsByStock,
  summarizeDividends,
} from '@/lib/investments/dividendSummary';
import type { InvestmentTransactionRow } from '@/lib/investments/types';

/**
 * Dividends tab of /investments/transactions (feat/dividend-views, Step 3).
 * Pure view over dividendSummary.ts helpers + the page's owner-scoped rows;
 * no fetching, no capital-gains math. The FY dropdown (default "All FYs")
 * scopes the KPI "Total (filtered)" / "Payouts" and every group view; the two
 * today-anchored metrics ("Current FY" KPI, "Trailing 12M" KPI and the Owner
 * view's Trailing column) always roll from `useToday()` (null until mounted),
 * because a 12-month window is incoherent inside an FY filter.
 */

type GroupBy = 'fy' | 'owner' | 'stock' | 'ledger';

const GROUP_TABS: { key: GroupBy; label: string }[] = [
  { key: 'fy', label: 'FY' },
  { key: 'owner', label: 'Owner' },
  { key: 'stock', label: 'Stock' },
  { key: 'ledger', label: 'Ledger' },
];

const GROUP_CLS = {
  active: 'bg-blue-600 text-white',
  idle: 'bg-gray-800 text-gray-300 hover:text-white',
};

const selectCls =
  'min-h-10 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

const thCls = 'pb-2 pr-3 text-xs font-medium text-slate-400';
const tdCls = 'py-2 pr-3 text-sm text-gray-200';

/** Dividend ledger rows arrive from VR imports or the Yahoo sync route. */
function sourceBadge(source: string): string {
  return source.includes('yahoo') ? 'Yahoo' : 'VR';
}

function KpiTile({ label, value, sub, accent }: { label: string; value: string; sub: string; accent: string }) {
  return (
    <div className={`rounded-xl border border-slate-700/80 border-l-2 ${accent} bg-slate-900/80 px-4 py-3`}>
      <p className="text-xs text-slate-400">{label}</p>
      <p className="mt-0.5 text-lg font-bold tabular text-gray-100">{value}</p>
      <p className="mt-0.5 text-xs text-slate-500">{sub}</p>
    </div>
  );
}

export default function DividendsView({ rows, owner }: { rows: InvestmentTransactionRow[]; owner: string }) {
  const today = useToday();
  const [fyChoice, setFyChoice] = useState('all');
  const [groupBy, setGroupBy] = useState<GroupBy>('fy');
  const [expandedFys, setExpandedFys] = useState<Set<string>>(new Set());

  const divRows = useMemo(() => rows.filter((r) => r.txn_type === 'dividend'), [rows]);

  // FY options from this owner's dividend rows, newest first; a stale choice
  // (owner switch wiped its FY) derives back to "All FYs" — never set in render.
  const fyOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of divRows) {
      const fy = getIndianFY(r.txn_date);
      if (fy !== '') set.add(fy);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [divRows]);
  const effectiveFy = fyChoice !== 'all' && fyOptions.includes(fyChoice) ? fyChoice : 'all';

  const fyFiltered = useMemo(
    () =>
      effectiveFy === 'all'
        ? divRows
        : divRows.filter((r) => getIndianFY(r.txn_date) === effectiveFy),
    [divRows, effectiveFy],
  );

  // ---- KPI strip ----------------------------------------------------------
  let totalFilteredMinor = 0;
  for (const r of fyFiltered) totalFilteredMinor += r.amount_minor;

  const currentFyMinor = useMemo(() => {
    if (today === null) return null;
    const cur = getIndianFY(today);
    let t = 0;
    for (const r of divRows) if (getIndianFY(r.txn_date) === cur) t += r.amount_minor;
    return t;
  }, [divRows, today]);

  const trailing = useMemo(
    () => summarizeDividends(divRows, today),
    [divRows, today],
  );

  // ---- Group-by data ------------------------------------------------------
  const fyGroups = useMemo(() => groupDividendsByFY(fyFiltered), [fyFiltered]);
  const ownerGroups = useMemo(() => groupDividendsByOwner(fyFiltered), [fyFiltered]);
  const stockGroups = useMemo(() => groupDividendsByStock(fyFiltered), [fyFiltered]);

  // Per-owner rows over FULL history (today-anchored Trailing 12M column).
  const rowsByOwner = useMemo(() => {
    const m = new Map<string, InvestmentTransactionRow[]>();
    for (const r of divRows) {
      let a = m.get(r.portfolio_owner);
      if (!a) {
        a = [];
        m.set(r.portfolio_owner, a);
      }
      a.push(r);
    }
    return m;
  }, [divRows]);

  // Ledger rows: newest ex-date first (id tie-break matches TransactionsTable).
  const ledgerRows = useMemo(
    () =>
      [...fyFiltered].sort((a, b) =>
        b.txn_date === a.txn_date ? b.id - a.id : b.txn_date.localeCompare(a.txn_date),
      ),
    [fyFiltered],
  );

  const toggleFy = (fy: string) => {
    setExpandedFys((prev) => {
      const next = new Set(prev);
      if (next.has(fy)) next.delete(fy);
      else next.add(fy);
      return next;
    });
  };

  const scopeLabel = owner === 'all' ? 'Family' : ownerLabel(owner);
  const fyLabel = effectiveFy === 'all' ? 'All FYs' : effectiveFy;

  return (
    <div className="space-y-3">
      {/* Controls: FY dropdown */}
      <div className="flex flex-wrap items-center gap-3">
        <label className="sr-only" htmlFor="div-fy-select">Financial year</label>
        <select
          id="div-fy-select"
          value={effectiveFy}
          onChange={(e) => setFyChoice(e.target.value)}
          className={selectCls}
        >
          <option value="all">All FYs</option>
          {fyOptions.map((f) => (
            <option key={f} value={f}>{f}</option>
          ))}
        </select>
        <span className="text-xs tabular text-slate-400">
          {fyFiltered.length} payout{fyFiltered.length === 1 ? '' : 's'} · {scopeLabel}
        </span>
      </div>

      {/* KPI strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiTile
          label="Total (filtered)"
          value={formatINR(totalFilteredMinor)}
          sub={`${scopeLabel} · ${fyLabel}`}
          accent="border-l-emerald-400"
        />
        <KpiTile
          label="Current FY"
          value={currentFyMinor === null ? '—' : formatINR(currentFyMinor)}
          sub={today === null ? 'current FY' : getIndianFY(today)}
          accent="border-l-blue-400"
        />
        <KpiTile
          label="Trailing 12M"
          value={trailing.trailing12mMinor === null ? '—' : formatINR(trailing.trailing12mMinor)}
          sub="last 12 months"
          accent="border-l-amber-400"
        />
        <KpiTile
          label="Payouts"
          value={String(fyFiltered.length)}
          sub={fyLabel}
          accent="border-l-slate-500"
        />
      </div>

      {divRows.length === 0 ? (
        <p className="text-sm text-slate-400">
          No dividend payouts stored for {scopeLabel} yet.
        </p>
      ) : (
        <>
          {/* Group-by segmented toggle */}
          <div role="group" aria-label="Group dividends by" className="flex flex-wrap gap-2">
            {GROUP_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                aria-pressed={groupBy === t.key}
                onClick={() => setGroupBy(t.key)}
                className={`min-h-10 cursor-pointer rounded-lg px-3 text-sm font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                  groupBy === t.key ? GROUP_CLS.active : GROUP_CLS.idle
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {fyFiltered.length === 0 ? (
            <p className="text-sm text-slate-400">No dividend payouts in {fyLabel}.</p>
          ) : groupBy === 'fy' ? (
            fyGroups.length === 0 ? (
              <p className="text-sm text-slate-400">
                No dividend payouts with a valid FY date in {fyLabel}.
              </p>
            ) : (
              <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-700/80 text-left">
                    <th className={thCls}>FY</th>
                    <th className={`${thCls} text-right`}>Payouts</th>
                    <th className={`${thCls} text-right`}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {fyGroups.map((g) => {
                    const expanded = expandedFys.has(g.fy);
                    const stockBreakdown = expanded
                      ? groupDividendsByStock(
                          fyFiltered.filter((r) => getIndianFY(r.txn_date) === g.fy),
                        )
                      : [];
                    return (
                      <FyGroupRows
                        key={g.fy}
                        group={g}
                        expanded={expanded}
                        onToggle={() => toggleFy(g.fy)}
                        stockBreakdown={stockBreakdown}
                      />
                    );
                  })}
                </tbody>
              </table>
              </div>
            )
          ) : groupBy === 'owner' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-700/80 text-left">
                    <th className={thCls}>Owner</th>
                    <th className={`${thCls} text-right`}>Payouts</th>
                    <th className={`${thCls} text-right`}>Trailing 12M</th>
                    <th className={`${thCls} text-right`}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {ownerGroups.map((g) => {
                    const t = summarizeDividends(rowsByOwner.get(g.owner) ?? [], today);
                    return (
                      <tr key={g.owner} className="border-b border-slate-800/80">
                        <td className={tdCls}>{ownerLabel(g.owner)}</td>
                        <td className={`${tdCls} text-right tabular text-slate-300`}>{g.count}</td>
                        <td className={`${tdCls} text-right tabular text-slate-300`}>
                          {t.trailing12mMinor === null ? '—' : formatINR(t.trailing12mMinor)}
                        </td>
                        <td className={`${tdCls} text-right font-semibold tabular text-emerald-400`}>
                          {formatINR(g.totalMinor)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : groupBy === 'stock' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-700/80 text-left">
                    <th className={thCls}>Stock</th>
                    <th className={`${thCls} text-right`}>Payouts</th>
                    <th className={thCls}>Last Ex-Date</th>
                    <th className={`${thCls} text-right`}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {stockGroups.map((g) => (
                    <tr key={g.instrumentKey} className="border-b border-slate-800/80">
                      <td className={tdCls}>{g.name}</td>
                      <td className={`${tdCls} text-right tabular text-slate-300`}>{g.count}</td>
                      <td className={`${tdCls} tabular text-slate-300`}>{g.lastDate}</td>
                      <td className={`${tdCls} text-right font-semibold tabular text-emerald-400`}>
                        {formatINR(g.totalMinor)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-700/80 text-left">
                    <th className={thCls}>Ex-Date</th>
                    {owner === 'all' ? <th className={thCls}>Owner</th> : null}
                    <th className={thCls}>Stock</th>
                    <th className={`${thCls} text-right`}>Amount</th>
                    <th className={thCls}>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {ledgerRows.map((r) => (
                    <tr key={r.dedup_hash} className="border-b border-slate-800/80">
                      <td className={`${tdCls} tabular text-xs text-slate-400`}>{r.txn_date}</td>
                      {owner === 'all' ? (
                        <td className={`${tdCls} text-xs text-slate-400`}>{ownerLabel(r.portfolio_owner)}</td>
                      ) : null}
                      <td className={tdCls}>{r.name ?? r.instrument_key}</td>
                      <td className={`${tdCls} text-right font-semibold tabular text-emerald-400`}>
                        {formatINRSigned(r.amount_minor)}
                      </td>
                      <td className={tdCls}>
                        <span className="rounded-full border border-gray-700 px-1.5 py-0.5 text-[10px] text-slate-400">
                          {sourceBadge(r.source)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** FY row + optional expanded per-stock breakdown rows (house ▸ pattern). */
function FyGroupRows({
  group: g,
  expanded,
  onToggle,
  stockBreakdown,
}: {
  group: { fy: string; totalMinor: number; count: number };
  expanded: boolean;
  onToggle: () => void;
  stockBreakdown: { instrumentKey: string; name: string; totalMinor: number; count: number; lastDate: string }[];
}) {
  return (
    <>
      <tr className="border-b border-slate-800/80 hover:bg-slate-800/40">
        <td className="py-2 pr-3">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onToggle}
            className="flex cursor-pointer items-baseline gap-2 text-left text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
          >
            <span className={`text-slate-400 transition-transform ${expanded ? 'rotate-90' : ''}`} aria-hidden="true">▸</span>
            {g.fy}
          </button>
        </td>
        <td className="py-2 pr-3 text-right text-sm tabular text-slate-300">{g.count}</td>
        <td className="py-2 pr-3 text-right text-sm font-semibold tabular text-emerald-400">
          {formatINR(g.totalMinor)}
        </td>
      </tr>
      {expanded
        ? stockBreakdown.map((s) => (
            <tr key={s.instrumentKey} className="border-b border-slate-800/80 bg-slate-800/30">
              <td className="py-2 pl-10 pr-3 text-xs text-slate-400">{s.name}</td>
              <td className="py-2 pr-3 text-right text-xs tabular text-slate-300">{s.count}</td>
              <td className="py-2 pr-3 text-right text-xs tabular text-slate-300">
                {formatINR(s.totalMinor)}
              </td>
            </tr>
          ))
        : null}
    </>
  );
}
