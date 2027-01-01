'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatINR, formatINRCompact, formatINRSigned } from '@/lib/money';
import { shortDate } from '@/components/investments/HoldingsDetailTable';
import {
  computeAssetMix,
  computeDayChange,
  computePassiveIncome12M,
} from '@/lib/investments/overviewMetrics';
import { useToday } from '@/lib/use-today';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';
import {
  FD_CHANGED_EVENT,
  normaliseFixedDepositRow,
  sumActiveFdValuations,
  type FixedDeposit,
} from '@/lib/investments/fd';
import { brokerOwnersForAccount, hasMappedBroker, ownerLabel } from '@/lib/investments/owners';
import { getSupabase } from '@/lib/supabase';
import {
  formatXirr,
  pooledXirrMinor,
  pricedMarketMinor,
  xirrTone,
} from '@/lib/investments/xirr';
import type {
  InvestmentHoldingRow,
  InvestmentTransactionRow,
  VrAssetClass,
} from '@/lib/investments/types';

const CLASS_LABEL: Record<VrAssetClass, string> = {
  mf: 'Mutual Funds',
  stock: 'Stocks & ETFs',
  sgb: 'Sovereign Gold Bonds',
  nps: 'NPS',
};

const CLASSES: VrAssetClass[] = ['mf', 'stock', 'sgb'];

/** Allocation-bar segment colours (reuse the house ramps, no new hex). */
const SEGMENT_COLOR: Record<VrAssetClass, string> = {
  mf: 'bg-emerald-400',
  stock: 'bg-blue-400',
  sgb: 'bg-amber-400',
  nps: 'bg-indigo-500',
};

/** True Mix segment colours — DailyPulseStrip's exact ramp, no new hex. */
const MIX_COLOR: Record<'Equity' | 'Debt' | 'Gold', string> = {
  Equity: 'bg-emerald-400',
  Debt: 'bg-blue-400',
  Gold: 'bg-amber-400',
};

/** One segment of the allocation bar, in either By Product or True Mix mode. */
interface AllocSlice {
  key: string;
  label: string;
  color: string;
  mvMinor: number;
  pct: number;
}

/** Short labels for the pooled-XIRR exclusion note (mirrors FamilyAccountCards). */
const EXCLUDED_CLASS_LABEL: Record<VrAssetClass, string> = {
  mf: 'Mutual Funds',
  stock: 'Stocks',
  sgb: 'SGB',
  nps: 'NPS',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const SUBTLE_TOGGLE_CLS =
  'inline-flex min-h-10 cursor-pointer items-center rounded-lg px-2 text-xs text-slate-500 transition-colors hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

interface BrokerAccountLite {
  id: number;
  name: string;
  subtype: string | null;
  is_active: boolean | null;
}

interface PendingRow {
  txnId: number;
  txnDate: string;
  label: string;
  /** Owner slugs of the broker account(s) this transfer touched (labels only). */
  ownerSlugs: string[];
  /** Signed paise on the broker leg: deposit positive, withdrawal back to bank negative. */
  amountMinor: number;
}

function fmtAsOf(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

/** Market value of one holding: priced when both price and units exist, else cost. */
function marketOf(r: InvestmentHoldingRow): number {
  return r.price_minor !== null && r.units > 0
    ? Math.round(r.price_minor * r.units)
    : (r.purchase_cost_minor ?? 0);
}

function pctOf(pnl: number, invested: number): string | null {
  if (invested <= 0) return null;
  const pct = (pnl / invested) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

function Kpi({
  label,
  value,
  tone,
  muted = false,
  sub,
}: {
  label: string;
  value: string;
  tone?: 'pos' | 'neg';
  muted?: boolean;
  /** Optional quiet subtext under the value (e.g. "₹1,234.00 (12M)"). */
  sub?: string;
}) {
  return (
    <div>
      <p className="text-xs text-slate-400">{label}</p>
      <p
        className={`text-lg sm:text-xl font-bold tabular ${
          muted
            ? 'text-slate-400'
            : tone === 'pos'
              ? 'text-emerald-400'
              : tone === 'neg'
                ? 'text-red-400'
                : 'text-gray-100'
        }`}
      >
        {value}
      </p>
      {sub ? <p className="mt-0.5 text-xs tabular text-slate-500">{sub}</p> : null}
    </div>
  );
}

/**
 * Portfolio Summary hero card — the page-top anchor: Current Value, Invested,
 * Unrealised P&L, XIRR (p.a.) and the asset-class allocation bar.
 *
 * Self-fetches investment_holdings + investment_transactions (same pattern as
 * FutureSimulator / WealthTrajectory) and scopes to `owner` client-side via
 * portfolio_owner (zero SQL). Moved out of AssetClassCards so it can sit above
 * the per-class grid on /investments.
 *
 * XIRR uses pooledXirrMinor (lib/investments/xirr): asset classes whose own
 * per-class XIRR is null are dropped before pooling, so a terminal value with
 * no dated outflows can't inflate the rate (matches FamilyAccountCards).
 *
 * Hidden while loading and when the owner has no holdings/txn classes — the
 * old hero lived inside AssetClassCards and rendered null when there were no
 * class cards, so the empty/loading behaviour is preserved here.
 *
 * Also hosts the pending broker sync (merged from the former standalone
 * PendingSyncBridge card, same data/calculation logic driven by
 * lib/investments/owners.ts): an inline "+ ₹X pending broker sync · Total ₹Y"
 * badge when transfers are pending, a quiet footer line when nothing is,
 * and an expandable transfer breakdown at the bottom of the hero.
 *
 * Also hosts the Daily Pulse metrics (merged from the former standalone
 * DailyPulseStrip card — same pure helpers in lib/investments/overviewMetrics):
 * an inline 1-Day Change next to Invested, a By Product / True Mix toggle on
 * the allocation bar, a holdings-priced status line, and a trailing-12M
 * dividends subtext on the Dividends KPI.
 *
 * Native Fixed Deposits (fixed_deposits table): active FD principal + current
 * value fold into Invested / Current Value / Unrealised P&L, and the totals
 * re-fetch on FD_CHANGED_EVENT from FixedDepositsPanel. FDs are deliberately
 * OUT of the pooled XIRR (interest accrual, not market cash flows) and the 1D
 * change. A failed FD fetch degrades safely — the hero keeps showing
 * holdings-only totals with a small amber note (FD rows are additive).
 */
export default function PortfolioSummaryHero({ owner = 'all', refreshKey = 0 }: { owner?: string; refreshKey?: number }) {
  const today = useToday(); // null until mounted; XIRR stays null then
  const [holdings, setHoldings] = useState<InvestmentHoldingRow[]>([]);
  const [txns, setTxns] = useState<InvestmentTransactionRow[]>([]);
  const [failed, setFailed] = useState(false);
  // Retry bumps this key so the fetch effect re-runs without a full page
  // refresh; the banner stays up while retrying (no flash of empty KPIs).
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [hRes, tRes] = await Promise.all([
        fetchAllInvestmentRows<InvestmentHoldingRow>('investment_holdings', '*'),
        fetchAllInvestmentRows<InvestmentTransactionRow>('investment_transactions', '*'),
      ]);
      if (cancelled) return;
      if (hRes.error || tRes.error) {
        setFailed(true);
        return;
      }
      setHoldings(hRes.rows.map((r) => ({ ...r, units: Number(r.units ?? 0) })));
      setTxns(tRes.rows);
      setFailed(false);
    })();
    return () => {
      cancelled = true;
    };
    // refreshKey: bumped by /investments after a price refresh / dividend sync
    // so Current Value, 1D Change and the as-of date re-fetch in place.
  }, [reloadKey, refreshKey]);

  // --- Native fixed deposits (own table; never pooled into XIRR or 1D change) ---
  const [fds, setFds] = useState<FixedDeposit[]>([]);
  const [fdError, setFdError] = useState<string | null>(null);
  const [fdReloadKey, setFdReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const db = getSupabase();
      const { data, error } = await db.from('fixed_deposits').select('*');
      if (cancelled) return;
      if (error) {
        // Safe fallback: FD rows are additive, so a failed FD fetch must
        // never blank the whole hero — keep holdings-only totals + amber note.
        setFdError(error.message);
        return;
      }
      setFds(((data ?? []) as Record<string, unknown>[]).map(normaliseFixedDepositRow));
      setFdError(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [fdReloadKey]);

  // Re-fetch FD totals whenever the panel saves / closes an FD.
  useEffect(() => {
    const onFdChanged = () => setFdReloadKey((k) => k + 1);
    window.addEventListener(FD_CHANGED_EVENT, onFdChanged);
    return () => window.removeEventListener(FD_CHANGED_EVENT, onFdChanged);
  }, []);

  // Owner scope — client-side filter on portfolio_owner (zero SQL), same as
  // FutureSimulator. 'all' (Family) keeps every row.
  const { scopedHoldings, scopedTxns } = useMemo(() => {
    if (owner === 'all') return { scopedHoldings: holdings, scopedTxns: txns };
    return {
      scopedHoldings: holdings.filter((r) => r.portfolio_owner === owner),
      scopedTxns: txns.filter((t) => t.portfolio_owner === owner),
    };
  }, [holdings, txns, owner]);

  // FD scope mirrors holdings/txns: 'all' (Family) keeps every row.
  const scopedFds = useMemo(() => {
    if (owner === 'all') return fds;
    return fds.filter((r) => r.portfolio_owner === owner);
  }, [fds, owner]);

  // --- Pending broker sync (merged from PendingSyncBridge) ---
  const [pending, setPending] = useState<PendingRow[] | null>(null);
  const [brokerNames, setBrokerNames] = useState<string[]>([]);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  /** Allocation bar mode: "By Product" (MF/Stocks/SGB/NPS) or "True Mix" (Equity/Debt/Gold). */
  const [allocView, setAllocView] = useState<'product' | 'mix'>('product');
  const pendingReq = useRef(0);
  const scopeMapped = hasMappedBroker(owner);

  // Latest holdings as-of date for the selected scope = pending-sync cutoff.
  let asOf: string | null = null;
  for (const r of scopedHoldings) {
    const d = r.holdings_as_of_date;
    if (d !== null && (asOf === null || d > asOf)) asOf = d;
  }

  const loadPending = useCallback(async () => {
    if (!scopeMapped || asOf === null) {
      setPending(null);
      return;
    }
    const my = ++pendingReq.current;
    const db = getSupabase();
    const { data: accData, error: accError } = await db
      .from('accounts')
      .select('id,name,subtype,is_active');
    if (my !== pendingReq.current) return;
    if (accError) {
      setPendingError(accError.message);
      return;
    }
    // Matching comes from lib/investments/owners.ts, not lib/investments/broker.ts:
    // active investment accounts whose name matches the selected scope's pattern.
    const brokers = ((accData ?? []) as BrokerAccountLite[]).filter(
      (a) => a.is_active !== false && brokerOwnersForAccount(a).length > 0,
    );
    if (brokers.length === 0) {
      setPending([]);
      setBrokerNames([]);
      return;
    }
    setBrokerNames(brokers.map((b) => b.name));
    const ownersByAccount = new Map<number, string[]>(
      brokers.map((b) => [b.id, brokerOwnersForAccount(b)]),
    );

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
    if (my !== pendingReq.current) return;
    const failedRes = results.find((r) => r.error);
    if (failedRes?.error) {
      setPendingError(failedRes.error.message);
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
        const ownerSlugs = new Set<string>();
        for (const p of legs) {
          for (const o of ownersByAccount.get(p.account_id) ?? []) ownerSlugs.add(o);
        }
        rows.push({
          txnId: txn.id,
          txnDate: txn.txn_date,
          label: txn.payee?.trim() || txn.narration?.trim() || 'Transfer',
          ownerSlugs: Array.from(ownerSlugs),
          amountMinor: legs.reduce((a, p) => a + p.amount_minor, 0),
        });
      }
    }
    rows.sort((a, b) => (a.txnDate < b.txnDate ? 1 : a.txnDate > b.txnDate ? -1 : 0));
    setPending(rows);
  }, [asOf, scopeMapped]);

  useEffect(() => {
    void (async () => {
      await loadPending();
    })();
  }, [loadPending]);

  if (failed) {
    return (
      <div className="surface-panel rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-rose-300">
            Could not load investment data. Check your connection and retry.
          </p>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="min-h-10 cursor-pointer rounded-md border border-rose-700/60 bg-rose-900/40 px-3 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-800/50 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  // Invested sums per-class totals (holdings purchase cost where holdings
  // exist, otherwise net transactions) so a transactions-only owner shows a
  // real combined Net Invested instead of ₹0.00. Mirrors the per-class cards
  // in AssetClassCards; transactions-only NPS has no cost basis and is skipped.
  let invInvested = 0;
  const txnOnlyLabels: string[] = [];
  for (const c of [...CLASSES, 'nps' as VrAssetClass]) {
    const h = scopedHoldings.filter((r) => r.asset_class === c);
    if (h.length > 0) {
      invInvested += h.reduce((a, r) => a + (r.purchase_cost_minor ?? 0), 0);
      continue;
    }
    if (c === 'nps') continue;
    const t = scopedTxns.filter((r) => r.asset_class === c);
    if (t.length === 0) continue;
    invInvested += t
      .filter((r) => r.txn_type === 'buy' || r.txn_type === 'sell')
      .reduce((a, r) => a - r.amount_minor, 0);
    txnOnlyLabels.push(CLASS_LABEL[c]);
  }

  const hasHoldings = scopedHoldings.length > 0;

  // --- Fixed-deposit rollup (locked decision 3): active FD principal +
  // current value fold into Invested / Current Value / Unrealised P&L. FDs
  // stay OUT of the pooled XIRR and the 1D change. Matured/closed rows are
  // history — excluded here, shown in the panel. ---
  const activeFds = scopedFds.filter((r) => r.status === 'active');
  const fdPrincipalTotal = activeFds.reduce((a, r) => a + r.principal_minor, 0);
  const fdVal = today !== null ? sumActiveFdValuations(activeFds, today) : null;
  const fdCurrentTotal = fdVal?.currentMinor ?? 0;
  const fdAccruedTotal = fdVal?.accruedMinor ?? 0;
  const hasFd = activeFds.length > 0;
  // Fold active FD principal into the Invested total (locked decision 3).
  invInvested += fdPrincipalTotal;

  // Unrealised P&L / Return % come strictly from holdings that have BOTH cost
  // and a priced market value; the transactions-only net-invested fallback is
  // never subtracted here, and no priced holdings yields a muted "—".
  const pricedRows = scopedHoldings.filter(
    (r) => r.purchase_cost_minor !== null && pricedMarketMinor(r) !== null,
  );
  const pricedInvested = pricedRows.reduce((a, r) => a + (r.purchase_cost_minor ?? 0), 0);
  const pricedMarket = pricedRows.reduce((a, r) => a + (pricedMarketMinor(r) ?? 0), 0);
  let invMarket: number | null = hasHoldings
    ? scopedHoldings.reduce((a, r) => a + marketOf(r), 0)
    : null;
  if (hasFd) invMarket = (invMarket ?? 0) + fdCurrentTotal;
  const holdingsPnl = pricedRows.length > 0 ? pricedMarket - pricedInvested : null;
  const invPnl = holdingsPnl !== null || hasFd ? (holdingsPnl ?? 0) + fdAccruedTotal : null;
  const totalDividends = scopedTxns
    .filter((r) => r.txn_type === 'dividend')
    .reduce((a, r) => a + r.amount_minor, 0);

  // Pooled XIRR: classes whose OWN per-class XIRR is null (incomplete or
  // non-convergent txn history — e.g. SGB with zero txns, NPS with partial
  // rows) are dropped before pooling, so their terminal value can't inflate
  // the rate. Same computation as FamilyAccountCards.
  const pooled =
    today === null
      ? { rate: null, excludedClasses: [] as VrAssetClass[] }
      : pooledXirrMinor(scopedTxns, scopedHoldings, today);
  const pooledTone = xirrTone(pooled.rate);

  // Allocation split of the LIVE market value (priced holdings only) across
  // asset classes, for the slim stacked bar under the hero.
  const allocSegments = [...CLASSES, 'nps' as VrAssetClass]
    .map((c) => {
      const mv = scopedHoldings
        .filter((r) => r.asset_class === c)
        .reduce((a, r) => a + (pricedMarketMinor(r) ?? 0), 0);
      return { cls: c, mv };
    })
    .filter((s) => s.mv > 0);
  const allocTotal = allocSegments.reduce((a, s) => a + s.mv, 0);

  // --- Daily Pulse metrics (merged from DailyPulseStrip — same pure helpers) ---
  const day = computeDayChange(scopedHoldings);
  const mix = computeAssetMix(scopedHoldings);
  const passive = computePassiveIncome12M(scopedTxns);

  // Latest PRICE date across scoped holdings (DailyPulseStrip's as-of rule) —
  // distinct from `asOf` above, which is the holdings-snapshot cutoff.
  let latestPriceAsOf: string | null = null;
  for (const r of scopedHoldings) {
    if (r.price_as_of !== null && (latestPriceAsOf === null || r.price_as_of > latestPriceAsOf)) {
      latestPriceAsOf = r.price_as_of;
    }
  }
  const priceAsOfLabel = shortDate(latestPriceAsOf);

  // The two allocation-bar modes share one slice shape; the toggle switches
  // which list feeds the bar + legend.
  const productSlices: AllocSlice[] = allocSegments.map((s) => ({
    key: s.cls,
    label: CLASS_LABEL[s.cls],
    color: SEGMENT_COLOR[s.cls],
    mvMinor: s.mv,
    pct: (s.mv / allocTotal) * 100,
  }));
  const mixSlices: AllocSlice[] = mix.slices
    .filter((s) => s.minor > 0)
    .map((s) => ({
      key: s.label,
      label: s.label,
      color: MIX_COLOR[s.label],
      mvMinor: s.minor,
      pct: s.pct,
    }));
  const activeSlices = allocView === 'product' ? productSlices : mixSlices;

  // Pending-sync figures (exact former PendingSyncBridge calculations):
  // strict priced market value (never a cost fallback) + signed pending sum.
  const pendingMinor = (pending ?? []).reduce((a, r) => a + r.amountMinor, 0);
  const strictLiveMarket = scopedHoldings.reduce((a, r) => a + (pricedMarketMinor(r) ?? 0), 0);
  const totalWithPending = strictLiveMarket + pendingMinor;

  // Hidden while loading and when the owner has no holdings, no txn classes
  // (mf/stock/sgb) AND no active FDs — matching the old hero inside
  // AssetClassCards, which rendered null when there were no class cards.
  if (
    !hasHoldings &&
    !scopedTxns.some((t) => CLASSES.includes(t.asset_class)) &&
    activeFds.length === 0
  ) {
    return null;
  }

  return (
    <div className="surface-panel rounded-2xl p-4">
      {/* Asymmetric hero: primary Current Value anchor (left) + secondary KPIs (right). */}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div>
          <p className="text-xs font-semibold text-slate-400">Current Value</p>
          <p className="text-2xl sm:text-3xl font-semibold tabular text-gray-100">
            {invMarket !== null ? formatINR(invMarket) : '—'}
          </p>
          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p className="text-xs text-slate-400 tabular">
              {hasHoldings ? 'Invested' : 'Net Invested'} {formatINR(invInvested)}
            </p>
            {day.pricedCount > 0 ? (
              <p
                className={`text-xs tabular ${
                  day.dayChangeMinor >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {formatINRSigned(day.dayChangeMinor)} ({day.dayChangePct >= 0 ? '+' : ''}
                {day.dayChangePct.toFixed(2)}%)
                {priceAsOfLabel ? ` · as of ${priceAsOfLabel}` : ''}
              </p>
            ) : null}
          </div>
          {hasHoldings && txnOnlyLabels.length > 0 ? (
            <p className="mt-0.5 text-xs text-slate-400">
              Excl. {txnOnlyLabels.join(' & ')} — upload full Holdings Statement
            </p>
          ) : null}
          {fdError !== null ? (
            <p className="mt-0.5 text-xs text-amber-400" title={fdError}>
              FD totals unavailable — showing holdings only.
            </p>
          ) : null}
          {scopeMapped && pendingMinor > 0 ? (
            <p className="mt-1.5 text-xs tabular text-amber-400">
              + {formatINR(pendingMinor)} pending broker sync · Total {formatINR(totalWithPending)}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
          <Kpi
            label="Unrealised P&L"
            value={
              invPnl !== null
                ? `${formatINRSigned(invPnl)}${
                    pctOf(invPnl, pricedInvested + fdPrincipalTotal)
                      ? ` (${pctOf(invPnl, pricedInvested + fdPrincipalTotal)})`
                      : ''
                  }`
                : '—'
            }
            tone={invPnl !== null ? (invPnl >= 0 ? 'pos' : 'neg') : undefined}
            muted={invPnl === null}
          />
          <div>
            <Kpi
              label="XIRR (p.a.)"
              value={formatXirr(pooled.rate)}
              tone={pooledTone === 'muted' ? undefined : pooledTone}
              muted={pooledTone === 'muted'}
            />
            {pooled.excludedClasses.length > 0 ? (
              <p
                className="mt-0.5 text-[10px] leading-tight text-slate-500"
                title="These classes' own XIRR has no usable txn history, so their terminal value is left out of the pooled rate"
              >
                Excludes{' '}
                {pooled.excludedClasses.map((c) => EXCLUDED_CLASS_LABEL[c]).join(', ')} (incomplete txn history)
              </p>
            ) : null}
            {hasFd ? (
              <p
                className="mt-0.5 text-[10px] leading-tight text-slate-500"
                title="Fixed Deposits accrue interest instead of trading at market prices, so they are left out of the pooled XIRR"
              >
                Fixed Deposits excluded from XIRR
              </p>
            ) : null}
          </div>
          {totalDividends > 0 || passive.dividendMinor > 0 ? (
            <Kpi
              label="Dividends"
              value={formatINR(totalDividends)}
              tone={totalDividends > 0 ? 'pos' : undefined}
              sub={
                passive.dividendMinor > 0 ? `${formatINR(passive.dividendMinor)} (12M)` : undefined
              }
            />
          ) : null}
        </div>
      </div>
      {allocTotal > 0 || mix.totalMinor > 0 ? (
        <div className="mt-3">
          <div
            role="group"
            aria-label="Allocation view"
            className="inline-flex rounded-full border border-slate-700/80 bg-slate-900/80 p-0.5"
          >
            <button
              type="button"
              aria-pressed={allocView === 'product'}
              onClick={() => setAllocView('product')}
              className={`min-h-8 cursor-pointer rounded-full px-3 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                allocView === 'product' ? 'bg-slate-700/80 text-gray-100' : 'text-slate-400 hover:text-gray-200'
              }`}
            >
              By Product
            </button>
            <button
              type="button"
              aria-pressed={allocView === 'mix'}
              onClick={() => setAllocView('mix')}
              className={`min-h-8 cursor-pointer rounded-full px-3 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                allocView === 'mix' ? 'bg-slate-700/80 text-gray-100' : 'text-slate-400 hover:text-gray-200'
              }`}
            >
              True Mix
            </button>
          </div>
          {activeSlices.length > 0 ? (
            <>
              <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-slate-800" aria-hidden="true">
                {activeSlices.map((s) => (
                  <span key={s.key} className={s.color} style={{ width: `${s.pct}%` }} />
                ))}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular text-slate-400">
                {activeSlices.map((s) => (
                  <span key={s.key} className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className={`h-2 w-2 rounded-full ${s.color}`} />
                    {s.label} {s.pct.toFixed(1)}% · {formatINRCompact(s.mvMinor)}
                  </span>
                ))}
              </div>
            </>
          ) : null}
        </div>
      ) : null}
      {(scopeMapped && pending !== null) || day.totalCount > 0 ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {scopeMapped && pending !== null ? (
              <>
                <p className="text-xs text-slate-500">
                  Broker sync: {formatINRSigned(pendingMinor)} pending (
                  {brokerNames.length > 0 ? brokerNames.join(', ') : 'none matched'})
                </p>
                <button
                  type="button"
                  aria-expanded={breakdownOpen}
                  className={SUBTLE_TOGGLE_CLS}
                  onClick={() => setBreakdownOpen((v) => !v)}
                >
                  {breakdownOpen ? 'Hide breakdown' : 'Show breakdown'}
                </button>
              </>
            ) : null}
          </div>
          {day.totalCount > 0 ? (
            <p className="text-xs tabular text-slate-500">
              {day.pricedCount} of {day.totalCount} holdings priced
            </p>
          ) : null}
        </div>
      ) : null}
      {pendingError ? <p className="mt-2 text-xs text-red-300">{pendingError}</p> : null}
      {scopeMapped && breakdownOpen ? (
        <div className="mt-3 border-t border-slate-800 pt-3">
          <p className="text-xs text-slate-400">
            Broker account: {brokerNames.length > 0 ? brokerNames.join(', ') : 'none matched'}
          </p>
          {asOf === null ? (
            <p className="mt-2 text-sm text-gray-400">
              No holdings snapshot yet — upload a Value Research Holdings Statement to get a live total.
            </p>
          ) : pending === null ? (
            <p className="mt-2 text-sm text-gray-400">Loading pending transfers…</p>
          ) : pending.length === 0 ? (
            <p className="mt-2 text-sm text-gray-400">
              No transfers into the broker account after {fmtAsOf(asOf)} — nothing pending.
            </p>
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-400">
                    <th className="pb-2 pr-3">Date</th>
                    <th className="pb-2 pr-3">Transfer</th>
                    {owner === 'all' ? <th className="pb-2 pr-3">Owner</th> : null}
                    <th className="pb-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="text-gray-200">
                  {pending.map((r) => (
                    <tr key={r.txnId} className="border-t border-gray-800">
                      <td className="py-2 pr-3 tabular">{fmtAsOf(r.txnDate)}</td>
                      <td className="py-2 pr-3">{r.label}</td>
                      {owner === 'all' ? (
                        <td className="py-2 pr-3 text-slate-400">
                          {r.ownerSlugs.length > 0
                            ? r.ownerSlugs.map((o) => ownerLabel(o)).join(', ')
                            : '—'}
                        </td>
                      ) : null}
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
          )}
          <p className="mt-2 text-xs text-slate-400">
            Pending Sync is uncovered cash: it is excluded from Unrealised P&amp;L and XIRR.
          </p>
        </div>
      ) : null}
    </div>
  );
}