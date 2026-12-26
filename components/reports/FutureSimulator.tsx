'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Area, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { getSupabase } from '@/lib/supabase';
import { formatINR, formatINRCompact, MINOR_PER_RUPEE } from '@/lib/money';
import { addDaysISO, startOfMonthISO } from '@/lib/dates';
import { useToday } from '@/lib/use-today';
import { pricedMarketMinor } from '@/lib/investments/xirr';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';
import {
  hasMainLedger, matchesOwnerBroker, ownerLabel, type ScopeOwner,
} from '@/lib/investments/owners';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from '@/lib/investments/types';
import type { DashboardSummary, NetWorthPoint, NetWorthTrajectory, SummaryPeriod } from '@/lib/types';

type Horizon = 1 | 3 | 5 | 10 | 15;
type Mode = 'nominal' | 'real';
type ChartMode = 'anatomy' | 'cone';

const HORIZONS: { key: Horizon; label: string }[] = [
  { key: 1, label: '1Y' },
  { key: 3, label: '3Y' },
  { key: 5, label: '5Y' },
  { key: 10, label: '10Y' },
  { key: 15, label: '15Y' },
];

const CHART_MODES: { key: ChartMode; label: string }[] = [
  { key: 'anatomy', label: 'Wealth Anatomy' },
  { key: 'cone', label: 'Scenario Cone' },
];

type Baseline = 'live' | 'ledger';
const BASELINES: { key: Baseline; label: string }[] = [
  { key: 'live', label: 'Live Portfolio' },
  { key: 'ledger', label: 'Ledger Only' },
];

const SLIDER_MAX_RUPEES = 200000;   // ₹2,00,000 per month
const SLIDER_STEP_RUPEES = 1000;    // ₹1,000
const SEED_STEP_MINOR = 500 * MINOR_PER_RUPEE; // round to nearest ₹500
const FALLBACK_SEED_MINOR = 25000 * MINOR_PER_RUPEE; // ₹25,000 default (family / ledger-linked)
const STANDALONE_FALLBACK_SEED_MINOR = 10000 * MINOR_PER_RUPEE; // ₹10,000 default (standalone owners)

// Palette (docs/DESIGN_MASTER.md): slate corpus, blue SIPs, emerald gains.
const COLORS = {
  corpus: '#64748b',  // slate-500 — starting corpus baseline
  sips: '#3b82f6',    // blue-500 — cumulative contributions
  gains: '#10b981',   // emerald-500 — compounding gains
  bear: '#64748b',    // slate-500 — conservative trajectory
  base: '#3b82f6',    // blue-500 — base trajectory
  bull: '#10b981',    // emerald-500 — optimistic trajectory
  band: '#3b82f6',    // translucent cone between bear and bull
};

// Indian wealth milestones, in paise: ₹15L … ₹10Cr.
const MILESTONES_RUPEES = [15e5, 25e5, 50e5, 75e5, 1e7, 2e7, 3e7, 5e7, 1e8];
const MILESTONE_MINOR = MILESTONES_RUPEES.map(r => r * MINOR_PER_RUPEE);

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Pure month arithmetic from an ISO date: no Date objects, locale-independent. */
function monthLabel(iso: string, offsetMonths: number): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const total = y * 12 + (m - 1) + offsetMonths;
  return `${MONTH_SHORT[total % 12]} ${Math.floor(total / 12)}`;
}

/** ₹15.0L → ₹15L, ₹1.0Cr → ₹1Cr (formatINRCompact-based, never hand-formatted). */
function milestoneLabel(minor: number): string {
  return formatINRCompact(minor).replace(/\.0(?=[LC])/g, '');
}

/** Last up to 3 COMPLETE calendar months (never the current one), as one range —
 *  same pattern as SnapshotStrip's runway range. */
function trailing3Range(today: string): { from: string; to: string } | null {
  const curStart = startOfMonthISO(today);
  const to = addDaysISO(curStart, -1);
  const twoBack = startOfMonthISO(addDaysISO(startOfMonthISO(to), -1));
  const from = startOfMonthISO(addDaysISO(twoBack, -1));
  return { from, to };
}

interface ChartRow {
  label: string;      // 'Now', '1Y', … axis tick
  month: number;      // months from today
  dateLabel: string;  // 'Oct 2033' for tooltip/ETA
  corpus: number;     // starting corpus (flat baseline)
  sips: number;       // cumulative contributions (excl. corpus)
  gains: number;      // clamped ≥ 0
  total: number;      // base-case projected value (mode-adjusted)
  bear: number;       // conservative trajectory
  bull: number;       // optimistic trajectory
}

function AnatomyTooltip({ active, payload }: {
  active?: boolean;
  payload?: { payload?: ChartRow }[];
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  if (!d) return null;
  const gainsPct = d.total > 0 ? (d.gains / d.total) * 100 : 0;
  return (
    <div className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs">
      <div className="mb-1 font-semibold text-gray-200">{d.dateLabel || d.label}</div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-gray-400">Total projected wealth</span>
        <span className="tabular font-medium text-gray-100">{formatINR(d.total)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.corpus }} />
          Starting corpus
        </span>
        <span className="tabular font-medium text-gray-100">{formatINR(d.corpus)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.sips }} />
          Your contributions (SIPs)
        </span>
        <span className="tabular font-medium text-gray-100">{formatINR(d.sips)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.gains }} />
          Compounding gains ({gainsPct.toFixed(1)}% of total)
        </span>
        <span className="tabular font-medium text-gray-100">{formatINR(d.gains)}</span>
      </div>
    </div>
  );
}

function ConeTooltip({ active, payload }: {
  active?: boolean;
  payload?: { payload?: ChartRow }[];
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  if (!d) return null;
  return (
    <div className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs">
      <div className="mb-1 font-semibold text-gray-200">{d.dateLabel || d.label}</div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.bull }} />
          Optimistic
        </span>
        <span className="tabular font-medium text-gray-100">{formatINR(d.bull)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.base }} />
          Base
        </span>
        <span className="tabular font-medium text-gray-100">{formatINR(d.total)}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="flex items-center gap-1.5 text-gray-400">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.bear }} />
          Conservative
        </span>
        <span className="tabular font-medium text-gray-100">{formatINR(d.bear)}</span>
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
 *
 * Chart modes: "Wealth Anatomy" stacks corpus + SIPs + clamped gains;
 * "Scenario Cone" fans Bear (max(2, r−4)%) / Base (r%) / Bull (r+3%) trajectories.
 * Milestone ETAs and the compounding-inflection callout update live with the sliders.
 *
 * Phase 5 (owner scoping, zero SQL): `owner` is the active `?owner=` scope —
 * 'all' (Family) keeps the family-wide ledger baseline, all owners' holdings and
 * the dashboard_summary seed; a ledger-linked individual scopes holdings/broker
 * sinks to that owner; a standalone owner (`hasMainLedger: false`) starts from
 * its OWN live holdings only (zero main-ledger cash), seeds the monthly SIP
 * from its own investment inflows, and hides the "Ledger Only" toggle.
 */
export default function FutureSimulator({ owner = 'all' }: { owner?: ScopeOwner }) {
  const today = useToday();
  const [ledgerStartMinor, setLedgerStartMinor] = useState<number | null>(null); // null until loaded
  const [liveStartMinor, setLiveStartMinor] = useState<number | null>(null); // null until loaded or uncomputable
  const [baseline, setBaseline] = useState<Baseline | null>(null); // null until loaded
  const startMinor = baseline === 'live' ? liveStartMinor : ledgerStartMinor;
  const [seededMonthly, setSeededMonthly] = useState<number | null>(null); // minor units
  const [seedMonths, setSeedMonths] = useState<number>(0);
  const [failed, setFailed] = useState(false);

  const [horizon, setHorizon] = useState<Horizon>(10);
  const [chartMode, setChartMode] = useState<ChartMode>('anatomy');
  const [monthlyRupees, setMonthlyRupees] = useState<number>(0); // synced with seededMonthly
  const [returnPct, setReturnPct] = useState(10);
  const [inflationPct, setInflationPct] = useState(6);
  const [mode, setMode] = useState<Mode>('nominal');

  useEffect(() => {
    if (!today) return; // useToday() is null until mounted; never compute dates in render
    let cancelled = false;
    void (async () => {
      const db = getSupabase();
      const ledgerLinked = hasMainLedger(owner);
      const range = trailing3Range(today);
      let ledgerStart: number | null = null;
      let liveStart: number | null = null;

      if (ledgerLinked) {
        // Ledger-linked scope: ledger baseline from net_worth_trajectory(1).
        // Family additionally seeds from the trailing-3-complete-months average
        // net cash flow via dashboard_summary; individuals seed from their own
        // investment inflows below.
        const [trajRes, sumRes] = await Promise.all([
          db.rpc('net_worth_trajectory', { p_months: 1 }),
          owner === 'all' && range
            ? db.rpc('dashboard_summary', { p_ranges: [range], p_account_ids: null, p_category_ids: null })
            : Promise.resolve({ data: null, error: null }),
        ]);
        if (cancelled) return;
        if (trajRes.error) { setFailed(true); return; }
        const months = ((trajRes.data as NetWorthTrajectory | null)?.months ?? []) as NetWorthPoint[];
        if (months.length === 0) { setFailed(true); return; }
        ledgerStart = months[months.length - 1].net_worth_minor;
        setLedgerStartMinor(ledgerStart);

        if (owner === 'all') {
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
        }
      }

      // Owner-scoped live inputs (client-side filtering, zero SQL): holdings and
      // investment transactions filtered by `portfolio_owner`; broker accounts
      // matched via owners.ts `matchesOwnerBroker` (owner decision 4: ALL active
      // `subtype = 'investment'` matches, ignore /bhishi/i, never LIMIT 1).
      const [accRes, holdRes, txnRes] = await Promise.all([
        db.from('accounts').select('id,name,subtype,is_active'),
        fetchAllInvestmentRows<InvestmentHoldingRow>('investment_holdings', '*'),
        fetchAllInvestmentRows<InvestmentTransactionRow>(
          'investment_transactions',
          'txn_date,amount_minor,txn_type,portfolio_owner',
        ),
      ]);
      if (cancelled) return;
      let hRows = holdRes.rows.map((r) => ({
        ...r,
        units: Number(r.units),
      }));
      let tRows = txnRes.rows;
      if (owner !== 'all') {
        hRows = hRows.filter(r => r.portfolio_owner === owner);
        tRows = tRows.filter(t => t.portfolio_owner === owner);
      }
      const brokers = ((accRes.data ?? []) as {
        id: number; name: string; subtype?: string | null; is_active?: boolean | null;
      }[]).filter(a => a.is_active !== false && matchesOwnerBroker(a, owner));

      // Individual owners: seed the monthly SIP from their OWN investment
      // inflows — mean monthly buy outflow across the trailing 3 complete months
      // (round to nearest ₹500), with the scope-appropriate fallback.
      if (owner !== 'all') {
        const byMonth = new Map<string, number>();
        if (range) {
          for (const t of tRows) {
            if (t.txn_type === 'buy' && t.txn_date >= range.from && t.txn_date <= range.to) {
              const key = t.txn_date.slice(0, 7);
              byMonth.set(key, (byMonth.get(key) ?? 0) + -t.amount_minor);
            }
          }
        }
        let n = 0;
        let total = 0;
        for (const v of byMonth.values()) { n += 1; total += v; }
        const fallback = ledgerLinked ? FALLBACK_SEED_MINOR : STANDALONE_FALLBACK_SEED_MINOR;
        if (n > 0 && total > 0) {
          const rounded = Math.max(0, Math.round(total / n / SEED_STEP_MINOR) * SEED_STEP_MINOR);
          const seed = rounded > 0 ? rounded : fallback;
          setSeededMonthly(seed);
          setMonthlyRupees(seed / MINOR_PER_RUPEE);
          setSeedMonths(n);
        } else {
          setSeededMonthly(fallback);
          setMonthlyRupees(fallback / MINOR_PER_RUPEE);
          setSeedMonths(0);
        }
      }

      if (!accRes.error && !holdRes.error && hRows.length > 0) {
        // Option (b), zero SQL:
        //   ledger-linked: liveStart = ledgerStart − broker cash + priced live
        //                    holdings + pending broker sync after the latest
        //                    holdings snapshot; standalone: live holdings only
        //                    (ZERO main-ledger cash — no ledger subtraction).
        const liveMarket = hRows.reduce((a, r) => a + (pricedMarketMinor(r) ?? 0), 0);
        let asOf: string | null = null;
        for (const r of hRows) {
          const d = r.holdings_as_of_date;
          if (d !== null && (asOf === null || d > asOf)) asOf = d;
        }
        // Pending broker sync: signed broker-leg postings after the snapshot.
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
        if (ledgerLinked && brokers.length > 0) {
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
        liveStart = (ledgerLinked && ledgerStart !== null ? ledgerStart - brokerCash : 0)
          + liveMarket + pending;
      }
      if (cancelled) return;
      if (!ledgerLinked && liveStart === null) {
        // Standalone owner with no holdings rows yet: start from ₹0 (SIP-only).
        setLiveStartMinor(0);
        setBaseline('live');
      } else {
        setLiveStartMinor(liveStart);
        setBaseline(liveStart !== null ? 'live' : 'ledger');
      }
    })();
    return () => { cancelled = true; };
  }, [today, owner]);

  const monthlyMinor = monthlyRupees * MINOR_PER_RUPEE;

  // Monthly compounding of three trajectories: Base = user's r, Bear = max(2, r−4)%,
  // Bull = (r+3)%; each adds the monthly contribution. Real mode deflates every
  // trajectory by (1 + inflation/12)^m (contributions stay today's ₹). The anatomy
  // layers split the base-case value into corpus + SIPs + clamped gains, and the
  // milestone ETAs + compounding-inflection month are computed from the same series.
  const { rows, projectedEnd, contributedEnd, milestones, inflectionMonth, maxTotal } = useMemo(() => {
    const start = startMinor ?? 0;
    const months = horizon * 12;
    const infl = inflationPct / 100 / 12;
    const rates = [
      Math.max(2, returnPct - 4) / 100 / 12, // bear
      returnPct / 100 / 12,                  // base
      (returnPct + 3) / 100 / 12,            // bull
    ];
    let balBear = start;
    let balBase = start;
    let balBull = start;
    const out: ChartRow[] = [];
    for (let m = 0; m <= months; m++) {
      if (m > 0) {
        balBear = balBear * (1 + rates[0]) + monthlyMinor;
        balBase = balBase * (1 + rates[1]) + monthlyMinor;
        balBull = balBull * (1 + rates[2]) + monthlyMinor;
      }
      const deflate = Math.pow(1 + infl, m);
      const adj = (v: number) => (mode === 'real' ? Math.round(v / deflate) : Math.round(v));
      const total = adj(balBase);
      const sips = monthlyMinor * m;
      out.push({
        label: m === 0 ? 'Now' : m % 12 === 0 ? `${m / 12}Y` : '',
        month: m,
        dateLabel: today ? monthLabel(today, m) : '',
        corpus: start,
        sips,
        gains: Math.max(0, total - start - sips),
        total,
        bear: adj(balBear),
        bull: adj(balBull),
      });
    }
    const maxTotal = out.reduce((a, r) => Math.max(a, r.total, r.bull), 0);
    // Next 3 milestones strictly above the starting corpus; exact crossing month
    // under the base case (null = beyond the selected horizon).
    const milestones = MILESTONE_MINOR.filter(v => v > start).slice(0, 3).map(v => {
      const row = out.find(r => r.month > 0 && r.total >= v);
      return { value: v, month: row ? row.month : null };
    });
    // First month where cumulative gains overtake cumulative SIPs.
    let inflectionMonth: number | null = null;
    for (const r of out) {
      if (r.month > 0 && r.total - start > 2 * r.sips) { inflectionMonth = r.month; break; }
    }
    return {
      rows: out,
      projectedEnd: out[out.length - 1].total,
      contributedEnd: start + monthlyMinor * months,
      milestones,
      inflectionMonth,
      maxTotal,
    };
  }, [startMinor, horizon, returnPct, inflationPct, mode, monthlyMinor, today]);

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
  // monthlyRupees is in RUPEES but formatINR renders paise — convert here
  // (this value has exactly one consumer: the summary line further down).
  const annualContribution = monthlyRupees * 12 * MINOR_PER_RUPEE;
  const finalRow = rows[rows.length - 1];
  const stackEnd = finalRow.corpus + finalRow.sips + finalRow.gains;
  const gainsPctOfFinal = stackEnd > 0 ? (finalRow.gains / stackEnd) * 100 : 0;
  const bearPct = Math.max(2, returnPct - 4);
  const bullPct = returnPct + 3;
  const visibleMilestones = milestones.filter(m => m.value <= maxTotal);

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
          {owner !== 'all' && !hasMainLedger(owner) ? (
            <p className="mt-0.5 text-[11px] text-slate-400">
              Portfolio trajectory for {ownerLabel(owner)} — investment holdings &amp; cash
              flows.
            </p>
          ) : null}
        </div>
        <div className="flex flex-col items-end gap-2">
          {baseline !== null ? (
            <div className="flex gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1" role="group" aria-label="Baseline">
              {BASELINES.filter(b => hasMainLedger(owner) || b.key === 'live').map((b) => (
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
                : `Default ${formatINR(seededMonthly)} placeholder (editable)`}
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

          {/* Chart header: 2-mode switcher */}
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="surface-label">Wealth projection ({horizon}Y)</span>
            <div className="flex gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1" role="group" aria-label="Chart mode">
              {CHART_MODES.map(c => (
                <button key={c.key} type="button" onClick={() => setChartMode(c.key)}
                        aria-pressed={chartMode === c.key}
                        className={`min-h-10 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 ring-blue-400/60 ${
                          chartMode === c.key ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'}`}>
                {c.label}
              </button>
            ))}
            </div>
          </div>

          {/* Milestone ETA strip (both modes) */}
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400">Milestone ETAs (base case):</span>
            {milestones.map(m => (
              <span key={m.value} className="rounded-full border border-gray-700 bg-gray-900 px-2 py-0.5 text-[11px]">
                <span className="tabular font-semibold text-gray-100">{milestoneLabel(m.value)}</span>
                <span className="tabular text-slate-400">
                  {' · '}
                  {m.month !== null && today ? monthLabel(today, m.month) : `> ${horizon}Y`}
                </span>
              </span>
            ))}
          </div>

          <div className="h-64 min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              {chartMode === 'anatomy' ? (
                <ComposedChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <XAxis dataKey="label" stroke="#94a3b8" fontSize={11} interval="preserveStartEnd" minTickGap={16} />
                  <YAxis width={56} stroke="#94a3b8" fontSize={11}
                         tickFormatter={v => formatINRCompact(Number(v))} />
                  <Tooltip content={<AnatomyTooltip />} cursor={{ stroke: '#475569' }} />
                  {visibleMilestones.map(m => (
                    <ReferenceLine key={m.value} y={m.value} stroke="#64748b" strokeDasharray="4 4" strokeOpacity={0.6}
                                   label={{ value: milestoneLabel(m.value), fill: '#94a3b8', fontSize: 10, position: 'insideRight' }} />
                  ))}
                  <Area type="monotone" dataKey="corpus" stackId="layers" name="Starting corpus"
                        stroke={COLORS.corpus} strokeOpacity={0.8} fill={COLORS.corpus} fillOpacity={0.35} />
                  <Area type="monotone" dataKey="sips" stackId="layers" name="Your contributions (SIPs)"
                        stroke={COLORS.sips} strokeOpacity={0.8} fill={COLORS.sips} fillOpacity={0.45} />
                  <Area type="monotone" dataKey="gains" stackId="layers" name="Compounding gains"
                        stroke={COLORS.gains} strokeOpacity={0.9} fill={COLORS.gains} fillOpacity={0.5} />
                </ComposedChart>
              ) : (
                <ComposedChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <XAxis dataKey="label" stroke="#94a3b8" fontSize={11} interval="preserveStartEnd" minTickGap={16} />
                  <YAxis width={56} stroke="#94a3b8" fontSize={11}
                         tickFormatter={v => formatINRCompact(Number(v))} />
                  <Tooltip content={<ConeTooltip />} cursor={{ stroke: '#475569' }} />
                  {visibleMilestones.map(m => (
                    <ReferenceLine key={m.value} y={m.value} stroke="#64748b" strokeDasharray="4 4" strokeOpacity={0.6}
                                   label={{ value: milestoneLabel(m.value), fill: '#94a3b8', fontSize: 10, position: 'insideRight' }} />
                  ))}
                  <Area type="monotone" dataKey={(d: ChartRow) => [d.bear, d.bull]} stroke="none"
                        fill={COLORS.band} fillOpacity={0.12} name="Scenario band" />
                  <Line type="monotone" dataKey="bear" name="Conservative"
                        stroke={COLORS.bear} strokeWidth={1.5} strokeDasharray="5 4" dot={false} />
                  <Line type="monotone" dataKey="total" name="Base"
                        stroke={COLORS.base} strokeWidth={2.5} dot={false} />
                  <Line type="monotone" dataKey="bull" name="Optimistic"
                        stroke={COLORS.bull} strokeWidth={1.5} strokeDasharray="5 4" dot={false} />
                </ComposedChart>
              )}
            </ResponsiveContainer>
          </div>

          {/* Summary strip */}
          {chartMode === 'anatomy' ? (
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="min-w-0 rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-1.5">
                <div className="truncate text-[11px] text-slate-400">Starting corpus</div>
                <div className="truncate text-sm font-semibold text-gray-100 tabular" title={formatINR(startMinor)}>
                  {formatINRCompact(startMinor)}
                </div>
              </div>
              <div className="min-w-0 rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-1.5">
                <div className="truncate text-[11px] text-slate-400">+ New SIPs</div>
                <div className="truncate text-sm font-semibold text-gray-100 tabular" title={formatINR(finalRow.sips)}>
                  {formatINRCompact(finalRow.sips)}
                </div>
              </div>
              <div className="min-w-0 rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-1.5">
                <div className="truncate text-[11px] text-slate-400">+ Compounding gains</div>
                <div className="truncate text-sm font-semibold text-gray-100 tabular"
                     title={formatINR(finalRow.gains)}>
                  {formatINRCompact(finalRow.gains)}
                </div>
                <div className="truncate text-[11px] text-emerald-400 tabular">
                  {gainsPctOfFinal.toFixed(1)}% of final
                </div>
              </div>
              <div className="min-w-0 rounded-lg border border-emerald-500/40 bg-gray-900 px-2.5 py-1.5">
                <div className="truncate text-[11px] text-slate-400">= Projected total</div>
                <div className="truncate text-sm font-semibold text-emerald-400 tabular" title={formatINR(projectedEnd)}>
                  {formatINRCompact(projectedEnd)}
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-2 grid grid-cols-3 gap-2">
              <div className="min-w-0 rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-1.5">
                <div className="truncate text-[11px] text-slate-400">Bear ({bearPct}%)</div>
                <div className="truncate text-sm font-semibold text-slate-300 tabular" title={formatINR(finalRow.bear)}>
                  {formatINRCompact(finalRow.bear)}
                </div>
              </div>
              <div className="min-w-0 rounded-lg border border-blue-500/40 bg-gray-900 px-2.5 py-1.5">
                <div className="truncate text-[11px] text-slate-400">Base ({returnPct}%)</div>
                <div className="truncate text-sm font-semibold text-blue-300 tabular" title={formatINR(projectedEnd)}>
                  {formatINRCompact(projectedEnd)}
                </div>
              </div>
              <div className="min-w-0 rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-1.5">
                <div className="truncate text-[11px] text-slate-400">Bull ({bullPct}%)</div>
                <div className="truncate text-sm font-semibold text-emerald-300 tabular" title={formatINR(finalRow.bull)}>
                  {formatINRCompact(finalRow.bull)}
                </div>
              </div>
            </div>
          )}

          {/* Compounding inflection callout (Wealth Anatomy mode) */}
          {chartMode === 'anatomy' && inflectionMonth !== null && today ? (
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300">
              Compounding overtakes your SIPs in Year {Math.ceil(inflectionMonth / 12)} ({monthLabel(today, inflectionMonth)})
            </div>
          ) : null}

          {/* Legend */}
          {chartMode === 'anatomy' ? (
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.corpus }} />
                Starting corpus
              </span>
              <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.sips }} />
                Your contributions (SIPs)
              </span>
              <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.gains }} />
                Compounding gains
              </span>
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.bear }} />
                Conservative ({bearPct}%)
              </span>
              <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.base }} />
                Base ({returnPct}%)
              </span>
              <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: COLORS.bull }} />
                Optimistic ({bullPct}%)
              </span>
              <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
                <span className="h-2 w-3 rounded-sm bg-blue-500/20" />
                Scenario band
              </span>
            </div>
          )}

          <p className="mt-3 text-[11px] text-slate-400">
            Formula: balance grows by (1 + return ÷ 12) each month plus the monthly contribution;
            Real mode deflates month m by (1 + inflation ÷ 12)^m — contributions stay in today&apos;s ₹.
            Scenario cone: Conservative = max(2, return − 4)%, Optimistic = return + 3%.
          </p>
        </div>
      </div>
    </section>
  );
}
