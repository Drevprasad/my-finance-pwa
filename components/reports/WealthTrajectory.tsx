'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Area, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { getSupabase } from '@/lib/supabase';
import { formatINR, formatINRCompact, formatINRSigned } from '@/lib/money';
import { endOfMonthISO, periodLabel } from '@/lib/dates';
import { pricedMarketMinor } from '@/lib/investments/xirr';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';
import {
  hasMainLedger, matchesOwnerBroker, ownerLabel, type ScopeOwner,
} from '@/lib/investments/owners';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from '@/lib/investments/types';
import type { NetWorthPoint, NetWorthTrajectory } from '@/lib/types';

type RangeKey = '3M' | '6M' | '1Y' | 'All';
const RANGES: { key: RangeKey; months: number }[] = [
  { key: '3M', months: 3 },
  { key: '6M', months: 6 },
  { key: '1Y', months: 12 },
  { key: 'All', months: Number.POSITIVE_INFINITY },
];

const COLORS = {
  liquid: '#22d3ee',      // cyan-400
  fd: '#f59e0b',          // amber-500
  investments: '#34d399', // emerald-400
  netWorth: '#f1f5f9',    // slate-100
};

type Baseline = 'live' | 'ledger';
const BASELINES: { key: Baseline; label: string }[] = [
  { key: 'live', label: 'Live Portfolio' },
  { key: 'ledger', label: 'Ledger Only' },
];

/** Client-side inputs for the coupled Live Portfolio trajectory (frontend-only,
 *  zero SQL): current priced holdings market value, pending Zerodha sync cash,
 *  all broker-leg postings (for per-month ledger balance), and buy/sell cash flows
 *  (for back-anchoring prior months). */
interface LiveInputs {
  holdingsMarketMinor: number;
  pendingSyncMinor: number;
  brokerPostings: { txn_date: string; amount_minor: number }[];
  investFlows: { txn_date: string; amount_minor: number }[];
}

/** Row shape handed to Recharts; `invStack` clamps negative cost-basis months to 0
 *  so they don't eat into the stacked gross-asset bands, `invRaw` keeps the exact value. */
interface ChartRow {
  label: string;
  liquid: number;
  fd: number;
  invStack: number;
  invRaw: number;
  net: number;
  liab: number;
}

function TrajTooltip({ active, payload }: {
  active?: boolean;
  payload?: { payload?: ChartRow }[];
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  if (!d) return null;
  const rows: { name: string; value: number; color: string }[] = [
    { name: 'Net worth', value: d.net, color: COLORS.netWorth },
    { name: 'Liquid cash', value: d.liquid, color: COLORS.liquid },
    { name: 'Investments', value: d.invRaw, color: COLORS.investments },
  ];
  if (d.fd > 0) rows.push({ name: 'FD / RD', value: d.fd, color: COLORS.fd });
  if (d.liab > 0) rows.push({ name: 'Liabilities owed', value: d.liab, color: '#f87171' });
  return (
    <div className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs">
      <div className="mb-1 font-semibold text-gray-200">{d.label}</div>
      {rows.map(r => (
        <div key={r.name} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-gray-400">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: r.color }} />
            {r.name}
          </span>
          <span className="tabular font-medium text-gray-100">{formatINR(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

function LegendItem({ color, name }: { color: string; name: string }) {
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
      {name}
    </span>
  );
}

/**
 * Act 3 — Wealth trajectory: month-end gross assets stacked as shaded bands with
 * exact net worth overlaid as a line. Own fetch of net_worth_trajectory(24), sliced
 * client-side by the range switcher; never shares filters with /reports.
 *
 * Phase 5 (owner scoping, zero SQL): `owner` is the active `?owner=` scope —
 * 'all' (Family) keeps the family-wide ledger and all owners' holdings; a
 * ledger-linked individual (`hasMainLedger`) scopes holdings, broker sinks and
 * investment cash flows to that owner while keeping the main ledger; a
 * standalone owner (`hasMainLedger: false`) gets ZERO main-ledger cash — the
 * curve is built purely from the owner's own investment cash flows.
 */
export default function WealthTrajectory({ owner = 'all' }: { owner?: ScopeOwner }) {
  const [trajectory, setTrajectory] = useState<NetWorthTrajectory | null>(null);
  const [range, setRange] = useState<RangeKey | null>(null);
  const [failed, setFailed] = useState(false);
  const [liveInputs, setLiveInputs] = useState<LiveInputs | null>(null); // null until loaded or uncomputable
  const [baseline, setBaseline] = useState<Baseline | null>(null); // null until loaded

  useEffect(() => {
    let cancelled = false;
    const db = getSupabase();
    const ledgerLinked = hasMainLedger(owner);
    void (async () => {
      if (ledgerLinked) {
        const { data, error } = await db.rpc('net_worth_trajectory', { p_months: 24 });
        if (cancelled) return;
        if (error) { setFailed(true); return; }
        const months = ((data as NetWorthTrajectory | null)?.months ?? []) as NetWorthPoint[];
        setTrajectory({ months });
        setRange(months.length <= 6 ? 'All' : '6M');
      }

      // Owner-scoped inputs (client-side filtering, zero SQL): holdings and
      // investment transactions filtered by `portfolio_owner`; broker accounts
      // matched via owners.ts `matchesOwnerBroker` (never LIMIT 1).
      const [accRes, holdRes, txnRes] = await Promise.all([
        db.from('accounts').select('id,name,subtype,is_active'),
        fetchAllInvestmentRows<InvestmentHoldingRow>('investment_holdings', '*'),
        fetchAllInvestmentRows<InvestmentTransactionRow>(
          'investment_transactions',
          'txn_date,amount_minor,txn_type,portfolio_owner',
        ),
      ]);
      if (cancelled) return;
      let hRows = holdRes.rows;
      let tRows = txnRes.rows;
      if (owner !== 'all') {
        hRows = hRows.filter(r => r.portfolio_owner === owner);
        tRows = tRows.filter(t => t.portfolio_owner === owner);
      }
      const accRows = ((accRes.data ?? []) as {
        id: number; name: string; subtype?: string | null; is_active?: boolean | null;
      }[]).filter(a => a.is_active !== false);
      const brokers = accRows.filter(a => matchesOwnerBroker(a, owner));
      const holdingsMarket = hRows.reduce((a, r) => a + (pricedMarketMinor(r) ?? 0), 0);
      const pricedCount = hRows.filter(r => pricedMarketMinor(r) !== null).length;
      let asOf: string | null = null;
      for (const r of hRows) {
        const d = r.holdings_as_of_date;
        if (d !== null && (asOf === null || d > asOf)) asOf = d;
      }

      // Pending broker sync: signed broker-leg postings after the latest
      // holdings snapshot (FutureSimulator pattern — dedupe by transaction id).
      let pending = 0;
      if (asOf !== null && brokers.length > 0) {
        const results = await Promise.all(brokers.map((b) =>
          db.from('transactions')
            .select('id, broker_postings:postings!inner(id, account_id, amount_minor)')
            .is('voided_at', null)
            .gt('txn_date', asOf as string)
            .eq('broker_postings.account_id', b.id),
        ));
        if (cancelled) return;
        const brokerIds = new Set(brokers.map((b) => b.id));
        const seen = new Set<number>();
        for (const res of results) {
          for (const txn of (res.data ?? []) as {
            id: number;
            broker_postings: { id: number; account_id: number; amount_minor: number }[];
          }[]) {
            if (seen.has(txn.id)) continue;
            seen.add(txn.id);
            pending += (txn.broker_postings ?? [])
              .filter((p) => brokerIds.has(p.account_id))
              .reduce((a, p) => a + p.amount_minor, 0);
          }
        }
      }

      // ALL broker-leg postings (cumulative ledger balance per month-end) —
      // ledger-linked scopes only; standalone owners have zero main-ledger cash.
      const brokerPostings: { txn_date: string; amount_minor: number }[] = [];
      if (ledgerLinked && brokers.length > 0) {
        const results = await Promise.all(brokers.map((b) =>
          db.from('transactions')
            .select('id, txn_date, broker_postings:postings!inner(id, account_id, amount_minor)')
            .is('voided_at', null)
            .eq('broker_postings.account_id', b.id)
            .limit(10000),
        ));
        if (cancelled) return;
        const brokerIds = new Set(brokers.map((b) => b.id));
        const seen = new Set<number>();
        for (const res of results) {
          for (const txn of (res.data ?? []) as {
            id: number; txn_date: string;
            broker_postings: { id: number; account_id: number; amount_minor: number }[];
          }[]) {
            if (seen.has(txn.id)) continue;
            seen.add(txn.id);
            for (const p of txn.broker_postings ?? []) {
              if (brokerIds.has(p.account_id)) {
                brokerPostings.push({ txn_date: txn.txn_date, amount_minor: p.amount_minor });
              }
            }
          }
        }
      }

      const investFlows = tRows
        .filter(t => t.txn_type === 'buy' || t.txn_type === 'sell')
        .map(t => ({ txn_date: t.txn_date, amount_minor: t.amount_minor }));

      if (!ledgerLinked) {
        // Standalone owner: ZERO main-ledger cash. Build the trajectory purely
        // from the owner's own investment cash-flow curve, back-anchored from
        // the live market value (or the net-invested sum when nothing is priced).
        const todayIso = new Date().toISOString().slice(0, 10);
        const periods = new Set<string>();
        for (const f of investFlows) periods.add(f.txn_date.slice(0, 7));
        periods.add(todayIso.slice(0, 7));
        const sorted = [...periods].sort();
        const totalNet = investFlows.reduce((a, f) => a + -f.amount_minor, 0);
        const months: NetWorthPoint[] = sorted.map(period => {
          const monthEnd = endOfMonthISO(`${period}-01`);
          let investedAfter = 0;
          for (const f of investFlows) {
            if (f.txn_date > monthEnd) investedAfter += -f.amount_minor;
          }
          const isLatest = period === sorted[sorted.length - 1];
          const value = isLatest
            ? Math.max(0, holdingsMarket + pending)
            : Math.max(0, (pricedCount > 0 ? holdingsMarket : totalNet) - investedAfter);
          return {
            period, as_of: monthEnd,
            liquid_minor: 0, fd_minor: 0,
            investments_minor: value,
            liabilities_minor: 0,
            net_worth_minor: value,
          };
        });
        if (cancelled) return;
        setTrajectory({ months });
        setRange(months.length <= 6 ? 'All' : '6M');
        setLiveInputs(null);
        setBaseline('live');
        return;
      }

      // Ledger-linked scopes: live coupling (same helpers as FutureSimulator).
      let live: LiveInputs | null = null;
      if (pricedCount > 0) {
        live = {
          holdingsMarketMinor: holdingsMarket,
          pendingSyncMinor: pending,
          brokerPostings,
          investFlows,
        };
      }
      if (cancelled) return;
      setLiveInputs(live);
      setBaseline(live !== null ? 'live' : 'ledger');
    })();
    return () => { cancelled = true; };
  }, [owner]);

  const all = useMemo(() => trajectory?.months ?? [], [trajectory]);

  // Coupled Live Portfolio points: strip the Zerodha ledger sink, replace the
  // investment band with live holdings (latest month) or cash-flow-back-anchored
  // estimates (prior months), and recompute net worth. Zero double-counting.
  const liveMonths = useMemo<NetWorthPoint[] | null>(() => {
    if (!liveInputs || all.length === 0) return null;
    const latestPeriod = all[all.length - 1].period;
    return all.map(p => {
      const monthEnd = endOfMonthISO(`${p.period}-01`);
      let zerodha = 0;
      for (const b of liveInputs.brokerPostings) {
        if (b.txn_date <= monthEnd) zerodha += b.amount_minor;
      }
      const nonBrokerInvestments = p.investments_minor - zerodha;
      let liveInvestments: number;
      if (p.period === latestPeriod) {
        liveInvestments = nonBrokerInvestments + liveInputs.holdingsMarketMinor + liveInputs.pendingSyncMinor;
      } else {
        let investedAfter = 0;
        for (const f of liveInputs.investFlows) {
          if (f.txn_date > monthEnd) investedAfter += -f.amount_minor;
        }
        liveInvestments = nonBrokerInvestments + Math.max(0, liveInputs.holdingsMarketMinor - investedAfter);
      }
      const liveNetWorth = (p.net_worth_minor - p.investments_minor) + liveInvestments;
      return {
        period: p.period, as_of: p.as_of,
        liquid_minor: p.liquid_minor, fd_minor: p.fd_minor,
        investments_minor: liveInvestments,
        liabilities_minor: p.liabilities_minor,
        net_worth_minor: liveNetWorth,
      };
    });
  }, [all, liveInputs]);

  const activeMonths = baseline === 'live' && liveMonths ? liveMonths : all;

  const visible = useMemo(() => {
    const n = RANGES.find(r => r.key === (range ?? '6M'))?.months ?? 6;
    return activeMonths.slice(-n);
  }, [activeMonths, range]);

  const chartData: ChartRow[] = visible.map(p => ({
    label: periodLabel(p.period),
    liquid: p.liquid_minor,
    fd: p.fd_minor,
    invStack: Math.max(0, p.investments_minor),
    invRaw: p.investments_minor,
    net: p.net_worth_minor,
    liab: p.liabilities_minor,
  }));

  if (failed) {
    return (
      <section className="surface-panel p-5" aria-label="Wealth trajectory">
        <p className="text-sm text-red-400">Could not load the wealth trajectory.</p>
      </section>
    );
  }
  if (!trajectory) {
    return (
      <section className="surface-panel p-5" aria-label="Wealth trajectory" aria-busy="true">
        <div className="animate-pulse space-y-4">
          <div className="h-5 w-56 rounded bg-gray-800" />
          <div className="h-64 rounded-lg bg-gray-800/60" />
        </div>
      </section>
    );
  }
  if (all.length === 0 || visible.length === 0) {
    return (
      <section className="surface-panel p-5" aria-label="Wealth trajectory">
        <h2 className="mb-1 text-base font-semibold text-gray-100 sm:text-lg">Wealth trajectory</h2>
        <p className="text-sm text-slate-400">No balance history yet.</p>
      </section>
    );
  }

  const latest = visible[visible.length - 1];
  const first = visible[0];
  const delta = latest.net_worth_minor - first.net_worth_minor;
  const pct = first.net_worth_minor !== 0
    ? (delta / Math.abs(first.net_worth_minor)) * 100
    : null;

  const hasFd = visible.some(p => p.fd_minor > 0);

  // Allocation breakdown at the latest visible month (gross assets exclude liabilities).
  const gross = latest.liquid_minor + latest.fd_minor + Math.max(0, latest.investments_minor);
  const alloc: { name: string; value: number; color: string }[] = [
    { name: 'Liquid cash', value: latest.liquid_minor, color: COLORS.liquid },
    { name: 'Investments', value: latest.investments_minor, color: COLORS.investments },
  ];
  if (latest.fd_minor > 0) alloc.push({ name: 'FD / RD', value: latest.fd_minor, color: COLORS.fd });

  return (
    <section className="surface-panel p-5" aria-label="Wealth trajectory">
      {/* Header: title, current net worth + range-change badge, range switcher */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-gray-100 sm:text-lg">Wealth trajectory</h2>
          <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="tabular font-semibold text-white">{formatINR(latest.net_worth_minor)}</span>
            <span className={`tabular text-xs ${
              delta > 0 ? 'text-emerald-400' : delta < 0 ? 'text-red-400' : 'text-slate-400'}`}>
              {formatINRSigned(delta)}{pct !== null ? ` (${delta >= 0 ? '+' : ''}${pct.toFixed(1)}%)` : ''}{' '}
              over {range === 'All' ? 'all months' : `the last ${range}`}
            </span>
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          {baseline !== null ? (
            <div className="flex gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1" role="group" aria-label="Baseline">
              {BASELINES.filter(b => hasMainLedger(owner) || b.key === 'live').map((b) => (
                <button key={b.key} type="button" onClick={() => setBaseline(b.key)}
                        aria-pressed={baseline === b.key}
                        disabled={b.key === 'live' && liveInputs === null}
                        className={`min-h-10 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 ring-blue-400/60 ${
                          baseline === b.key ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white disabled:text-gray-600 disabled:hover:text-gray-600'}`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          ) : null}
          <div className="flex gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1" role="group" aria-label="Range">
            {RANGES.map(r => (
              <button key={r.key} type="button" onClick={() => setRange(r.key)}
                      aria-pressed={range === r.key}
                      className={`min-h-10 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 ring-blue-400/60 ${
                        range === r.key ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'}`}>
                {r.key}
              </button>
            ))}
          </div>
        </div>
      </div>

      {owner !== 'all' && !hasMainLedger(owner) ? (
        <p className="mb-2 text-[11px] text-slate-400">
          Portfolio trajectory for {ownerLabel(owner)} — investment holdings &amp; cash flows.
        </p>
      ) : null}
      {all.length < 3 ? (
        <p className="mb-2 text-[11px] text-slate-400">
          Based on {all.length} month{all.length === 1 ? '' : 's'} of data.
        </p>
      ) : null}

      {/* Stacked gross-asset bands + exact net worth line */}
      <div className="h-64 min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartData} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
            <XAxis dataKey="label" stroke="#94a3b8" fontSize={11} interval="preserveStartEnd" minTickGap={16} />
            <YAxis width={56} stroke="#94a3b8" fontSize={11}
                   tickFormatter={v => formatINRCompact(Number(v))} />
            <Tooltip content={<TrajTooltip />} cursor={{ stroke: '#475569' }} />
            <Area type="monotone" dataKey="liquid" name="Liquid cash" stackId="gross"
                  stroke={COLORS.liquid} strokeOpacity={0.7} fill={COLORS.liquid} fillOpacity={0.22} />
            {hasFd ? (
              <Area type="monotone" dataKey="fd" name="FD / RD" stackId="gross"
                    stroke={COLORS.fd} strokeOpacity={0.7} fill={COLORS.fd} fillOpacity={0.22} />
            ) : null}
            <Area type="monotone" dataKey="invStack" name="Investments" stackId="gross"
                  stroke={COLORS.investments} strokeOpacity={0.7} fill={COLORS.investments} fillOpacity={0.22} />
            <Line type="monotone" dataKey="net" name="Net worth" stroke={COLORS.netWorth}
                  strokeWidth={2} dot={false} activeDot={{ r: 3 }} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        <LegendItem color={COLORS.liquid} name="Liquid cash" />
        <LegendItem color={COLORS.investments} name="Investments" />
        {hasFd ? <LegendItem color={COLORS.fd} name="FD / RD" /> : null}
        <LegendItem color={COLORS.netWorth} name="Net worth" />
      </div>

      {/* Allocation breakdown at the latest visible month */}
      {gross > 0 ? (
        <div className="mt-4 border-t border-gray-800 pt-3">
          <div className="mb-2 flex items-center justify-between text-xs text-gray-400">
            <span>Asset allocation ({periodLabel(latest.period)})</span>
            <span className="tabular">{formatINR(gross)} gross assets</span>
          </div>
          <div className="flex h-2 overflow-hidden rounded-full bg-gray-800" aria-hidden="true">
            {alloc.map(a => (
              <span key={a.name} style={{
                width: `${(Math.max(0, a.value) / gross) * 100}%`, backgroundColor: a.color,
              }} />
            ))}
          </div>
          <ul className="mt-2 space-y-1">
            {alloc.map(a => (
              <li key={a.name} className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 text-gray-400">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: a.color }} />
                  {a.name}
                </span>
                <span className="tabular text-gray-200">
                  {formatINR(a.value)}
                  <span className="ml-2 text-slate-400">{(Math.max(0, a.value) / gross * 100).toFixed(1)}%</span>
                </span>
              </li>
            ))}
          </ul>
          {latest.liabilities_minor > 0 ? (
            <p className="mt-2 text-[11px] text-slate-400">
              Liabilities owed {formatINR(latest.liabilities_minor)} are excluded from gross assets
              (net worth = gross assets − liabilities).
            </p>
          ) : null}
        </div>
      ) : null}

      <p className="mt-3 text-[11px] text-slate-400">
        {baseline === 'live'
          ? hasMainLedger(owner)
            ? 'Current month uses live holdings + pending sync (excl. broker ledger sink); prior months back-anchored from investment cash flows.'
            : 'Trajectory built only from this owner’s own investment cash flows — no main-ledger cash included.'
          : 'Month-end balances (cost basis = running sum of postings, not market value).'}
      </p>
    </section>
  );
}
