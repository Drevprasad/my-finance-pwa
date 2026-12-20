'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Area, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { getSupabase } from '@/lib/supabase';
import { formatINR, formatINRCompact, MINOR_PER_RUPEE } from '@/lib/money';
import { addDaysISO, startOfMonthISO } from '@/lib/dates';
import { useToday } from '@/lib/use-today';
import { brokerAccounts } from '@/lib/investments/broker';
import { pricedMarketMinor } from '@/lib/investments/xirr';
import type { InvestmentHoldingRow } from '@/lib/investments/types';
import type { DashboardSummary, NetWorthPoint, NetWorthTrajectory, SummaryPeriod } from '@/lib/types';

type Horizon = 1 | 3 | 5;
type Mode = 'nominal' | 'real';

const HORIZONS: { key: Horizon; label: string }[] = [
  { key: 1, label: '1Y' },
  { key: 3, label: '3Y' },
  { key: 5, label: '5Y' },
];

type Baseline = 'live' | 'ledger';
const BASELINES: { key: Baseline; label: string }[] = [
  { key: 'live', label: 'Live Portfolio' },
  { key: 'ledger', label: 'Ledger Only' },
];

const SLIDER_MAX_RUPEES = 200000;   // ₹2,00,000 per month
const SLIDER_STEP_RUPEES = 1000;    // ₹1,000
const SEED_STEP_MINOR = 500 * MINOR_PER_RUPEE; // round to nearest ₹500
const FALLBACK_SEED_MINOR = 25000 * MINOR_PER_RUPEE; // ₹25,000 default

const COLORS = {
  projected: '#34d399', // emerald-400
  contributed: '#94a3b8', // slate-400
};

/** Last up to 3 COMPLETE calendar months (never the current one), as one range —
 *  same pattern as SnapshotStrip's runway range. */
function trailing3Range(today: string): { from: string; to: string } | null {
  const curStart = startOfMonthISO(today);
  const to = addDaysISO(curStart, -1);
  const twoBack = startOfMonthISO(addDaysISO(startOfMonthISO(to), -1));
  const from = startOfMonthISO(addDaysISO(twoBack, -1));
  return { from, to };
}

interface ChartRow { label: string; projected: number; contributed: number; }

function SimTooltip({ active, payload }: {
  active?: boolean;
  payload?: { payload?: ChartRow }[];
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  if (!d) return null;
  return (
    <div className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs">
      <div className="mb-1 font-semibold text-gray-200">{d.label}</div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.projected }} />
          Projected balance
        </span>
        <span className="tabular font-medium text-gray-100">{formatINR(d.projected)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.contributed }} />
          Cumulative contributions
        </span>
        <span className="tabular font-medium text-gray-100">{formatINR(d.contributed)}</span>
      </div>
    </div>
  );
}

function KpiTile({ label, value, sub, accent }: {
  label: string; value: string; sub?: string | null; accent: string;
}) {
  return (
    <div className={`rounded-xl border border-slate-700/80 border-l-2 ${accent} bg-slate-900/80 px-4 py-3`}>
      <div className="truncate text-xs text-gray-400" title={label}>{label}</div>
      <div className="mt-0.5 truncate text-base font-semibold text-gray-100 tabular-nums" title={value}>
        {value}
      </div>
      {sub ? <div className="truncate text-[11px] text-slate-400 tabular-nums" title={sub}>{sub}</div> : null}
    </div>
  );
}

function SliderRow({ label, value, suffix, min, max, step, display, onChange }: {
  label: string; value: number; suffix: string;
  min: number; max: number; step: number; display: string;
  onChange: (v: number) => void;
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <label className="text-xs text-gray-400">{label}</label>
        <span className="tabular text-xs font-semibold text-gray-100">{display}</span>
      </div>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={e => onChange(Number(e.target.value))}
        className="min-h-10 w-full accent-blue-500"
        aria-label={label}
      />
      <div className="mt-0.5 flex justify-between text-[11px] text-slate-400">
        <span>{suffix}{min.toLocaleString('en-IN')}</span>
        <span>{suffix}{max.toLocaleString('en-IN')}</span>
      </div>
    </div>
  );
}

/**
 * Act 3 — Future simulator: pure client-side projection of net worth forward
 * from today's net worth with a monthly contribution. Frontend-only: seeds the
 * starting balance from net_worth_trajectory(1) and the savings default from the
 * trailing-3-complete-months average net cash flow via dashboard_summary; no data
 * or calculations leave the client.
 *
 * Baseline toggle (Phase 3): "Live Portfolio" replaces the ledger baseline with
 * ledgerStart − broker cash + priced live-holdings market + pending Zerodha Sync
 * (option (b), zero SQL); "Ledger Only" keeps the original ledger net worth.
 * Defaults to "Live Portfolio" when a live baseline is computable.
 */
export default function FutureSimulator() {
  const today = useToday();
  const [ledgerStartMinor, setLedgerStartMinor] = useState<number | null>(null); // null until loaded
  const [liveStartMinor, setLiveStartMinor] = useState<number | null>(null); // null until loaded or uncomputable
  const [baseline, setBaseline] = useState<Baseline | null>(null); // null until loaded
  const startMinor = baseline === 'live' ? liveStartMinor : ledgerStartMinor;
  const [seededMonthly, setSeededMonthly] = useState<number | null>(null); // minor units
  const [seedMonths, setSeedMonths] = useState<number>(0);
  const [failed, setFailed] = useState(false);

  const [horizon, setHorizon] = useState<Horizon>(5);
  const [monthlyRupees, setMonthlyRupees] = useState<number>(0); // synced with seededMonthly
  const [returnPct, setReturnPct] = useState(10);
  const [inflationPct, setInflationPct] = useState(6);
  const [mode, setMode] = useState<Mode>('nominal');

  useEffect(() => {
    if (!today) return; // useToday() is null until mounted; never compute dates in render
    let cancelled = false;
    void (async () => {
      const db = getSupabase();
      const range = trailing3Range(today);
      const [trajRes, sumRes] = await Promise.all([
        db.rpc('net_worth_trajectory', { p_months: 1 }),
        range
          ? db.rpc('dashboard_summary', { p_ranges: [range], p_account_ids: null, p_category_ids: null })
          : Promise.resolve({ data: null, error: null }),
      ]);
      if (cancelled) return;
      if (trajRes.error) { setFailed(true); return; }
      const months = ((trajRes.data as NetWorthTrajectory | null)?.months ?? []) as NetWorthPoint[];
      if (months.length === 0) { setFailed(true); return; }
      const ledgerStart = months[months.length - 1].net_worth_minor;
      setLedgerStartMinor(ledgerStart);

      // Live-baseline inputs (owner decision 4: match ALL active `subtype =
      // 'investment'` /zerodha/i accounts, ignore /bhishi/i, never LIMIT 1).
      // Option (b), zero SQL:
      //   liveStart = ledgerStart − broker cash + priced live-holdings market
      //             + pending Zerodha Sync broker-leg postings after the latest
      //             holdings snapshot date.
      let liveStart: number | null = null;
      try {
        const [accRes, holdRes] = await Promise.all([
          db.from('accounts').select('id,name,subtype,is_active'),
          db.from('investment_holdings').select('*'),
        ]);
        if (cancelled) return;
        const hRows = ((holdRes.data as InvestmentHoldingRow[]) ?? []).map((r) => ({
          ...r,
          units: Number(r.units),
        }));
        if (!accRes.error && !holdRes.error && hRows.length > 0) {
          const brokers = brokerAccounts(
            (accRes.data ?? []) as {
              id: number; name: string; subtype?: string | null; is_active?: boolean | null;
            }[],
          );
          const liveMarket = hRows.reduce((a, r) => a + (pricedMarketMinor(r) ?? 0), 0);
          let asOf: string | null = null;
          for (const r of hRows) {
            const d = r.holdings_as_of_date;
            if (d !== null && (asOf === null || d > asOf)) asOf = d;
          }
          // Pending Zerodha Sync: signed broker-leg postings after the snapshot.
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
          let brokerCash = 0;
          if (brokers.length > 0) {
            const balRes = await db
              .from('account_balances')
              .select('id,balance_minor')
              .in('id', brokers.map((b) => b.id));
            if (cancelled) return;
            if (!balRes.error) {
              brokerCash = ((balRes.data ?? []) as { id: number; balance_minor: number }[])
                .reduce((a, r) => a + r.balance_minor, 0);
            }
          }
          liveStart = ledgerStart - brokerCash + liveMarket + pending;
        }
      } catch {
        // Any failure keeps the ledger-only baseline available.
      }
      if (cancelled) return;
      setLiveStartMinor(liveStart);
      setBaseline(liveStart !== null ? 'live' : 'ledger');

      // Trailing-3-month average net cash flow → round to nearest ₹500, clamp ≥ 0.
      const byMonth = new Map<string, number>();
      for (const p of ((sumRes.data as DashboardSummary | null)?.by_period ?? []) as SummaryPeriod[]) {
        const key = p.period.slice(0, 7);
        byMonth.set(key, (byMonth.get(key) ?? 0) + p.income_minor - p.expense_minor);
      }
      let n = 0;
      let total = 0;
      for (const v of byMonth.values()) { n += 1; total += v; }
      if (n > 0 && total > 0) {
        const rounded = Math.max(0, Math.round(total / n / SEED_STEP_MINOR) * SEED_STEP_MINOR);
        const seed = rounded > 0 ? rounded : FALLBACK_SEED_MINOR;
        setSeededMonthly(seed);
        setMonthlyRupees(seed / MINOR_PER_RUPEE);
        setSeedMonths(n);
      } else {
        setSeededMonthly(FALLBACK_SEED_MINOR);
        setMonthlyRupees(FALLBACK_SEED_MINOR / MINOR_PER_RUPEE);
        setSeedMonths(0);
      }
    })();
    return () => { cancelled = true; };
  }, [today]);

  const monthlyMinor = monthlyRupees * MINOR_PER_RUPEE;

  // Monthly compounding: balance_m = balance_(m-1) * (1 + r/12) + monthly;
  // Real mode deflates month m by (1 + inflation/12)^m (contributions stay today's ₹).
  const { rows, projectedEnd, contributedEnd } = useMemo(() => {
    const start = startMinor ?? 0;
    const months = horizon * 12;
    const r = returnPct / 100 / 12;
    const infl = inflationPct / 100 / 12;
    let bal = start;
    const out: ChartRow[] = [{ label: 'Now', projected: start, contributed: start }];
    for (let m = 1; m <= months; m++) {
      bal = bal * (1 + r) + monthlyMinor;
      const nominal = bal;
      const deflated = nominal / Math.pow(1 + infl, m);
      const value = mode === 'real' ? deflated : nominal;
      out.push({
        label: m % 12 === 0 ? `${m / 12}Y` : '',
        projected: Math.round(value),
        contributed: start + monthlyMinor * m,
      });
    }
    return {
      rows: out,
      projectedEnd: out[out.length - 1].projected,
      contributedEnd: start + monthlyMinor * months,
    };
  }, [startMinor, horizon, returnPct, inflationPct, mode, monthlyMinor]);

  if (failed) {
    return (
      <section className="surface-panel p-5" aria-label="Future simulator">
        <p className="text-sm text-red-400">Could not load balances for the simulator.</p>
      </section>
    );
  }
  if (startMinor === null || seededMonthly === null) {
    return (
      <section className="surface-panel p-5" aria-label="Future simulator" aria-busy="true">
        <div className="animate-pulse space-y-4">
          <div className="h-5 w-56 rounded bg-gray-800" />
          <div className="h-64 rounded-lg bg-gray-800/60" />
        </div>
      </section>
    );
  }

  const growth = projectedEnd - contributedEnd;
  const growthPct = contributedEnd > 0 ? (growth / contributedEnd) * 100 : null;
  const annualContribution = monthlyRupees * 12;

  return (
    <section className="surface-panel p-5" aria-label="Future simulator">
      {/* Header: title, "illustration" badge, horizon toggle */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-gray-100 sm:text-lg">
            Future simulator
            <span className="rounded-full border border-gray-700 bg-gray-900 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-400">
              Illustration, not a forecast
            </span>
          </h2>
          <p className="mt-0.5 text-sm text-gray-400">
            Projecting from today&apos;s net worth{' '}
            <span className="tabular font-semibold text-white">{formatINR(startMinor)}</span>
          </p>
          {baseline === 'live' ? (
            <p className="mt-0.5 text-[11px] text-slate-400">
              Live Portfolio baseline: broker cash excluded, live holdings + pending Zerodha
              sync included.
            </p>
          ) : null}
        </div>
        <div className="flex flex-col items-end gap-2">
          {baseline !== null ? (
            <div className="flex gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1" role="group" aria-label="Baseline">
              {BASELINES.map((b) => (
                <button key={b.key} type="button" onClick={() => setBaseline(b.key)}
                        aria-pressed={baseline === b.key}
                        disabled={b.key === 'live' && liveStartMinor === null}
                        className={`min-h-10 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 ring-blue-400/60 ${
                          baseline === b.key ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white disabled:text-gray-600 disabled:hover:text-gray-600'}`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          ) : null}
          <div className="flex gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1" role="group" aria-label="Horizon">
            {HORIZONS.map(h => (
              <button key={h.key} type="button" onClick={() => setHorizon(h.key)}
                      aria-pressed={horizon === h.key}
                      className={`min-h-10 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 ring-blue-400/60 ${
                        horizon === h.key ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'}`}>
                {h.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,300px)_1fr]">
        {/* Controls */}
        <div className="space-y-4">
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label htmlFor="sim-monthly" className="text-xs text-gray-400">Monthly savings (₹)</label>
              <input
                id="sim-monthly" type="number" min={0} max={SLIDER_MAX_RUPEES} step={SLIDER_STEP_RUPEES}
                value={monthlyRupees}
                onChange={e => {
                  const n = Number(e.target.value);
                  setMonthlyRupees(Number.isFinite(n) ? Math.max(0, n) : 0);
                }}
                className="min-h-10 w-28 rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-right text-xs text-gray-100 tabular-nums focus:border-blue-500 focus:outline-none"
              />
            </div>
            <input
              type="range" min={0} max={SLIDER_MAX_RUPEES} step={SLIDER_STEP_RUPEES}
              value={Math.min(monthlyRupees, SLIDER_MAX_RUPEES)}
              onChange={e => setMonthlyRupees(Number(e.target.value))}
              className="min-h-10 w-full accent-blue-500"
              aria-label="Monthly savings slider"
            />
            <div className="mt-0.5 flex justify-between text-[11px] text-slate-400">
              <span>₹0</span><span>₹2,00,000</span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              {seedMonths > 0
                ? `Seeded from your ${seedMonths}-mo avg net cash flow (editable)`
                : 'Default ₹25,000 placeholder (editable)'}
            </p>
          </div>

          <SliderRow
            label="Expected annual return (%)" value={returnPct} suffix=""
            min={0} max={20} step={0.5} display={`${returnPct}%`} onChange={setReturnPct}
          />
          <SliderRow
            label="Inflation (%)" value={inflationPct} suffix=""
            min={0} max={12} step={0.5} display={`${inflationPct}%`} onChange={setInflationPct}
          />

          <div className="flex gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1" role="group" aria-label="Values mode">
            {(['nominal', 'real'] as Mode[]).map(m => (
              <button key={m} type="button" onClick={() => setMode(m)}
                      aria-pressed={mode === m}
                      className={`min-h-10 flex-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 ring-blue-400/60 ${
                        mode === m ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'}`}>
                {m === 'nominal' ? 'Nominal' : "Real (today's ₹)"}
              </button>
            ))}
          </div>

          <p className="text-[11px] text-slate-400 tabular-nums">
            Annual contribution {formatINR(annualContribution)} · total contributions over {horizon}Y:{' '}
            {formatINR(contributedEnd)}
          </p>
        </div>

        {/* Outputs */}
        <div className="min-w-0">
          <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <KpiTile
              label={`Projected value (${horizon}Y${mode === 'real' ? ', real' : ''})`}
              value={formatINR(projectedEnd)} accent="border-l-emerald-400"
            />
            <KpiTile label="Total contributed" value={formatINR(contributedEnd)}
                     sub={`${formatINR(startMinor)} now + ₹${monthlyRupees.toLocaleString('en-IN')}/mo`}
                     accent="border-l-slate-400" />
            <KpiTile
              label="Estimated growth"
              value={formatINR(growth)}
              sub={growthPct !== null ? `${growth >= 0 ? '+' : ''}${growthPct.toFixed(1)}% gain` : null}
              accent="border-l-blue-400"
            />
          </div>

          <div className="h-64 min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={rows} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
                <XAxis dataKey="label" stroke="#94a3b8" fontSize={11} interval="preserveStartEnd" minTickGap={16} />
                <YAxis width={56} stroke="#94a3b8" fontSize={11}
                       tickFormatter={v => formatINRCompact(Number(v))} />
                <Tooltip content={<SimTooltip />} cursor={{ stroke: '#475569' }} />
                <Area type="monotone" dataKey="projected" name="Projected balance"
                      stroke={COLORS.projected} strokeOpacity={0.8} fill={COLORS.projected} fillOpacity={0.18} />
                <Line type="monotone" dataKey="contributed" name="Cumulative contributions"
                      stroke={COLORS.contributed} strokeWidth={2} strokeDasharray="5 4" dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.projected }} />
              Projected balance
            </span>
            <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
              <span className="h-4 w-0 border-l-2 border-dashed" style={{ borderColor: COLORS.contributed }} />
              Cumulative contributions
            </span>
          </div>

          <p className="mt-3 text-[11px] text-slate-400">
            Formula: balance grows by (1 + return ÷ 12) each month plus the monthly contribution;
            Real mode deflates month m by (1 + inflation ÷ 12)^m — contributions stay in today&apos;s ₹.
          </p>
        </div>
      </div>
    </section>
  );
}