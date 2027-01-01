'use client';

import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { formatINR, formatINRCompact, formatINRCompactSigned, formatINRSigned } from '@/lib/money';
import { useToday } from '@/lib/use-today';
import { getSupabase } from '@/lib/supabase';
import {
  FD_CHANGED_EVENT,
  normaliseFixedDepositRow,
  sumActiveFdValuations,
  type FixedDeposit,
} from '@/lib/investments/fd';
import { ownerLabel } from '@/lib/investments/owners';
import {
  formatXirr,
  pooledXirrMinor,
  pricedMarketMinor,
  xirrTone,
} from '@/lib/investments/xirr';
import { computeDayChange, type DayChangeResult } from '@/lib/investments/overviewMetrics';
import { summarizeDividends } from '@/lib/investments/dividendSummary';
import type {
  InvestmentHoldingRow,
  InvestmentTransactionRow,
  VrAssetClass,
} from '@/lib/investments/types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short labels for the pooled-XIRR exclusion note (full class names elsewhere). */
const EXCLUDED_CLASS_LABEL: Record<VrAssetClass, string> = {
  mf: 'Mutual Funds',
  stock: 'Stocks',
  sgb: 'SGB',
  nps: 'NPS',
};

/** Market value of one holding: priced when both price and units exist, else cost. */
function marketOf(r: InvestmentHoldingRow): number {
  return r.price_minor !== null && r.units > 0
    ? Math.round(r.price_minor * r.units)
    : (r.purchase_cost_minor ?? 0);
}

interface Metric {
  /** Market value (priced holdings with cost fallback) PLUS active FD current
   *  value; null when neither exists. */
  market: number | null;
  /** Unrealised P&L % — priced holdings strictly, plus active FD accrual over
   *  FD principal in the basis; null when not computable. */
  pnlPct: number | null;
  pnlPctLabel: string | null;
  /** Pooled XIRR rate (fraction) or null; classes with a null per-class XIRR are excluded. */
  xirr: number | null;
  /** Asset classes left out of the pooled XIRR (their own per-class XIRR is null). */
  xirrExcluded: VrAssetClass[];
  holdingsCount: number;
  holdingsLatest: string | null;
  txnCount: number;
  txnLatest: string | null;
  /** 1-day change vs previous session close for this scope (computeDayChange —
   *  same prev-close formula as the hero and the holdings table). FDs never
   *  contribute here — they have no prev_close, so the 1D line stays "—". */
  day: DayChangeResult;
  /** Active FD principal in scope (paise); 0 when the scope has no active FDs.
   *  Shown as an "incl. FD" subline on the expanded cards. */
  fdPrincipalMinor: number;
  /** True when the scope has at least one active FD — drives the "Fixed
   *  Deposits excluded from XIRR" note. */
  hasFd: boolean;
}

/** Active-FD rollup for one scope — the shape sumActiveFdValuations returns. */
type FdScopeTotals = {
  count: number;
  principalMinor: number;
  currentMinor: number;
  accruedMinor: number;
};

/** Metrics for one scope (an owner slug, or every row for the Family card).
 *  Read-only derivation over rows already fetched by PortfolioSection, plus
 *  the scope's active-FD rollup (null/absent when the scope has no FDs). */
function metricFor(
  holdings: InvestmentHoldingRow[],
  txns: InvestmentTransactionRow[],
  today: string | null,
  fd: FdScopeTotals | null = null,
): Metric {
  const priced = holdings.filter(
    (r) => r.purchase_cost_minor !== null && pricedMarketMinor(r) !== null,
  );
  const pricedInvested = priced.reduce((a, r) => a + (r.purchase_cost_minor ?? 0), 0);
  const pricedMarket = priced.reduce((a, r) => a + (pricedMarketMinor(r) ?? 0), 0);

  // --- Fixed deposits (locked decision 3): active FD principal + current
  // value fold into market; FD accrual folds into the P&L basis. FDs stay
  // OUT of pooled XIRR and the 1D change. ---
  const hasFd = fd !== null && fd.count > 0;
  const fdPrincipal = hasFd ? fd.principalMinor : 0;
  const fdCurrent = hasFd ? fd.currentMinor : 0;
  const fdAccrued = hasFd ? fd.accruedMinor : 0;

  let market: number | null =
    holdings.length > 0 ? holdings.reduce((a, r) => a + marketOf(r), 0) : null;
  if (hasFd) market = (market ?? 0) + fdCurrent;

  const basisInvested = pricedInvested + fdPrincipal;
  const basisPnl = (priced.length > 0 ? pricedMarket - pricedInvested : 0) + fdAccrued;
  const pnlPct = basisInvested > 0 ? (basisPnl / basisInvested) * 100 : null;

  let holdingsLatest: string | null = null;
  for (const r of holdings) {
    const d = r.holdings_as_of_date;
    if (d !== null && (holdingsLatest === null || d > holdingsLatest)) holdingsLatest = d;
  }
  let txnLatest: string | null = null;
  for (const t of txns) {
    if (txnLatest === null || t.txn_date > txnLatest) txnLatest = t.txn_date;
  }

  // Pooled XIRR excludes asset classes whose OWN per-class XIRR is null (e.g.
  // SGB with zero txns, NPS with partial rows): their terminal value would
  // otherwise inflate the pooled rate. See pooledXirrMinor in lib/investments/xirr.
  const pooled =
    today === null
      ? { rate: null, excludedClasses: [] as VrAssetClass[] }
      : pooledXirrMinor(txns, holdings, today);

  return {
    day: computeDayChange(holdings),
    market,
    pnlPct,
    pnlPctLabel: pnlPct === null ? null : `${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%`,
    xirr: pooled.rate,
    xirrExcluded: pooled.excludedClasses,
    holdingsCount: holdings.length,
    holdingsLatest,
    txnCount: txns.length,
    txnLatest,
    fdPrincipalMinor: fdPrincipal,
    hasFd,
  };
}

/** "20 Dec" — compact, locale-independent (no Date parsing). */
function fmtShort(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m}`;
}

/** formatXirr with the " p.a." suffix stripped locally — compact tiles have
 *  no room for it (T3). Display rule (including '—' for rates outside the
 *  display range) is unchanged from formatXirr. */
function fmtXirrCompact(rate: number | null): string {
  return formatXirr(rate).replace(' p.a.', '');
}

/** Unrealised P&L % pill — colour is always paired with a +/- sign and "%". */
function PnlPill({ pct, label }: { pct: number | null; label: string | null }) {
  if (label === null) {
    return (
      <span className="inline-flex min-h-10 items-center rounded-full border border-slate-700/80 bg-slate-900/80 px-2 text-xs font-semibold tabular text-slate-400">
        —
      </span>
    );
  }
  const cls =
    (pct ?? 0) >= 0
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
      : 'border-amber-500/40 bg-amber-500/10 text-amber-400';
  return (
    <span className={`inline-flex min-h-10 items-center rounded-full border px-2 text-xs font-semibold tabular ${cls}`}>
      {label} unrealised
    </span>
  );
}

/** Compact sync line: "Holdings · 20 Dec · History · 612 txns". Amber text (never
 *  colour-alone) says "Missing" when a file has never been uploaded. */
function SyncLine({ metric }: { metric: Metric }) {
  const missingCls = 'text-amber-400';
  const okCls = 'text-slate-400';
  return (
    <p className="mt-2 text-xs tabular text-slate-400">
      <span className={metric.holdingsLatest === null ? missingCls : okCls}>
        Holdings · {metric.holdingsLatest === null ? 'Missing' : fmtShort(metric.holdingsLatest)}
      </span>
      <span aria-hidden="true"> · </span>
      <span className={metric.txnCount === 0 ? missingCls : okCls}>
        History · {metric.txnCount === 0 ? 'Missing' : `${metric.txnCount} txns`}
      </span>
    </p>
  );
}

const CARD_CLS =
  'flex flex-col rounded-2xl border bg-slate-900/80 px-4 py-3 transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const CARD_IDLE = 'border-slate-700/80 cursor-pointer hover:border-slate-500/90';
const CARD_ACTIVE = 'border-blue-500/70 bg-blue-500/5 cursor-pointer';

const TILE_CLS =
  'rounded-2xl border bg-slate-900/80 px-3 py-2.5 transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** Compact strip tile: name + selection marker, compact market value with the
 *  exact rupee-and-paisa figure one hover away (title), and the return pair
 *  (T3). Clicking anywhere toggles selection ONLY — no nested buttons/links
 *  in compact mode (T1). */
function CompactTile({
  label,
  metric,
  on,
  onToggle,
}: {
  label: string;
  metric: Metric;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={on}
      onClick={onToggle}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onToggle();
        }
      }}
      className={`snap-start w-[220px] shrink-0 md:w-auto ${TILE_CLS} ${on ? CARD_ACTIVE : CARD_IDLE}`}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="truncate text-sm font-semibold text-gray-100">{label}</h3>
        {on ? <SelectedMark /> : null}
      </div>
      <p className="mt-2 text-xs text-slate-400">Market Value</p>
      <p
        className="text-lg font-semibold tabular-nums text-gray-100"
        title={metric.market !== null ? formatINR(metric.market) : undefined}
      >
        {metric.market !== null ? formatINRCompact(metric.market) : '—'}
      </p>
      <ReturnsPair metric={metric} />
    </div>
  );
}

/** Compact return pair (T3 + Tweak #1): unrealised % and pooled XIRR as two
 *  independent `whitespace-nowrap tabular-nums` spans with NO literal "·"
 *  separator, so they sit on one line when they fit and wrap cleanly (never a
 *  dangling dot) when they don't. Visible text drops "unrealised" and " p.a.";
 *  the tooltip carries the full labels. Each metric renders independently
 *  (Tweak #3), so a scope with a real unrealised % (e.g. NPS) shows it
 *  alongside "— XIRR" instead of collapsing to "— · —". */
function ReturnsPair({ metric }: { metric: Metric }) {
  const tone = xirrTone(metric.xirr);
  return (
    <div
      className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
      title="Unrealised P&L · pooled XIRR"
    >
      <span
        className={`whitespace-nowrap text-sm font-semibold tabular-nums ${
          metric.pnlPct === null
            ? 'text-slate-400'
            : metric.pnlPct >= 0
              ? 'text-emerald-400'
              : 'text-rose-400'
        }`}
      >
        {metric.pnlPctLabel ?? '—'}
      </span>
      <span
        className={`whitespace-nowrap text-sm font-semibold tabular-nums ${
          tone === 'pos' ? 'text-emerald-400' : tone === 'neg' ? 'text-rose-400' : 'text-slate-400'
        }`}
      >
        {fmtXirrCompact(metric.xirr)}{' '}
        <span className="text-[10px] font-medium text-slate-500">XIRR</span>
      </span>
    </div>
  );
}

/** Compact 1D change line — EXPANDED cards only (the compact strip stays
 *  untouched). "1D" label + signed compact rupees & signed 1-decimal % in
 *  emerald-400/rose-400, exact rupees in the title tooltip; "—" (slate,
 *  never colour-alone) when no holding in scope has prev_close_minor.
 *  Reuses computeDayChange (prev_close_minor vs price_minor) — no second
 *  formula. */
function DayChangeLine({ day }: { day: DayChangeResult }) {
  if (day.pricedCount === 0) {
    return (
      <p className="mt-2 flex items-baseline gap-x-2">
        <span className="text-xs text-slate-400">1D</span>
        <span className="text-sm font-semibold tabular-nums text-slate-400">—</span>
      </p>
    );
  }
  return (
    <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
      <span className="text-xs text-slate-400">1D</span>
      <span
        title={formatINRSigned(day.dayChangeMinor)}
        className={`text-sm font-semibold tabular-nums ${
          day.dayChangeMinor >= 0 ? 'text-emerald-400' : 'text-rose-400'
        }`}
      >
        {formatINRCompactSigned(day.dayChangeMinor)} ({day.dayChangePct >= 0 ? '+' : ''}
        {day.dayChangePct.toFixed(1)}%)
      </span>
    </p>
  );
}

/** Dividends readout line — EXPANDED cards only (the compact strip stays
 *  untouched). Compact lifetime total (emerald-400, exact rupees in the title
 *  tooltip) + muted trailing-12M figure; "—" (slate, never colour-alone) for a
 *  zero total / the NPS scope (NPS pays no dividends). Links to the Dividends
 *  tab of /investments/transactions; stopPropagation keeps the click from
 *  toggling the card scope (same pattern as FooterLinks). `today` is null
 *  until mounted, so the 12M figure is simply absent on the first render. */
function DividendsLine({
  totalMinor,
  trailing12mMinor,
  href,
}: {
  totalMinor: number;
  trailing12mMinor: number | null;
  href: string;
}) {
  const has = totalMinor > 0;
  return (
    <Link
      href={href}
      onClick={(e) => e.stopPropagation()}
      title={
        has
          ? `Lifetime dividends ${formatINR(totalMinor)}` +
            (trailing12mMinor !== null ? ` · last 12M ${formatINR(trailing12mMinor)}` : '')
          : 'No dividends recorded'
      }
      className="mt-2 flex flex-wrap items-baseline gap-x-2 rounded focus:outline-none focus:ring-2 focus:ring-blue-400/60"
    >
      <span className="text-xs text-slate-400">Dividends</span>
      <span
        className={`text-sm font-bold tabular-nums ${has ? 'text-emerald-400' : 'text-slate-400'}`}
      >
        {has ? formatINRCompact(totalMinor) : '—'}
      </span>
      {has && trailing12mMinor !== null ? (
        <span className="text-xs tabular-nums text-slate-500">
          {formatINRCompact(trailing12mMinor)} 12M
        </span>
      ) : null}
    </Link>
  );
}

/** Selected marker — text, not colour alone. */
function SelectedMark({ label = 'Selected' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-blue-500/70 bg-blue-500/10 px-2 py-0.5 text-xs font-semibold text-blue-400">
      <span aria-hidden="true">✓</span>
      {label}
    </span>
  );
}

const btnCls =
  'min-h-10 cursor-pointer rounded-lg border border-slate-700/80 bg-slate-800/80 px-3 text-xs font-semibold text-gray-200 transition-colors hover:bg-slate-700/80 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

// mt-auto pins the action bar to the card bottom so every card in a grid
// row shares the same button baseline regardless of middle-section height.
const FOOTER_CLS =
  'border-t border-slate-800/80 pt-3 mt-auto flex items-center justify-between gap-2 flex-wrap';
const pillCls =
  'rounded-full border border-slate-700/80 bg-slate-800/80 px-2 py-1 text-xs font-semibold text-gray-200 transition-colors hover:bg-slate-700/80 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** Footer nav pills. `owner === 'all'` links bare; owner cards get `?owner=`.
 *  The FDs pill appears only when the scope has ≥1 active FD and deep-links
 *  to the full FD table on /investments/holdings (?tab=fd). stopPropagation
 *  keeps a pill click from also selecting the card scope. */
function FooterLinks({
  owner,
  holdingLabel,
  txnCount,
  fdCount,
}: {
  owner: string;
  holdingLabel: string;
  txnCount: number;
  /** Active FDs in this scope — 0 hides the FDs pill entirely. */
  fdCount: number;
}) {
  const suffix = owner === 'all' ? '' : `?owner=${owner}`;
  const fdSuffix = owner === 'all' ? '' : `&owner=${encodeURIComponent(owner)}`;
  return (
    <span className="flex items-center gap-2 flex-wrap">
      <Link
        href={`/investments/holdings${suffix}`}
        className={pillCls}
        onClick={(e) => e.stopPropagation()}
      >
        {holdingLabel}
      </Link>
      <Link
        href={`/investments/transactions${suffix}`}
        className={pillCls}
        onClick={(e) => e.stopPropagation()}
      >
        Txns ({txnCount})
      </Link>
      {fdCount > 0 ? (
        <Link
          href={`/investments/holdings?tab=fd${fdSuffix}`}
          className={pillCls}
          onClick={(e) => e.stopPropagation()}
        >
          FDs ({fdCount})
        </Link>
      ) : null}
    </span>
  );
}

interface Props {
  /** Discovered `portfolio_owner` slugs (sorted, never includes 'all'). */
  owners: string[];
  /** Selected family member slugs. An EMPTY set means All Family. */
  selectedOwners: Set<string>;
  holdings: InvestmentHoldingRow[];
  txns: InvestmentTransactionRow[];
  /** Toggle one family member in/out of the multi-selection. */
  onToggleOwner: (owner: string) => void;
  /** Clear the selection back to All Family. */
  onSelectFamily: () => void;
  /** Per-owner "Upload .xls" trigger. */
  onUploadForOwner: (owner: string) => void;
  /** Show the full cards (footer links + Upload buttons) instead of the
   *  compact tile strip. Toggled from PortfolioSection's header (in-memory,
   *  collapsed by default). */
  expanded?: boolean;
  /** Hide the grid while data is loading or failed (parent owns that state). */
  hidden?: boolean;
  /** Optional holding count shown on the footer pill (wired in Part 2). */
  holdingCount?: number;
  /** Optional NPS-only flag — relabels the owner upload to "Upload .csv" (Part 2). */
  isNpsOnly?: boolean;
}

/**
 * Family Portfolio Cards on the /investments Overview: one tile per family
 * portfolio (a combined "Family" tile when there is more than one owner, then
 * one per `portfolio_owner`). Default is a compact horizontal strip (T1) whose
 * tiles only toggle selection; `expanded` shows the full cards with footer
 * Holdings / Txns links and Upload buttons.
 *
 * Multi-select scope: clicking a card's body toggles that family member in or
 * out of `selectedOwners` (an empty set = All Family); the Family card clears
 * the selection. The footer Holdings / Txns pills still navigate straight to
 * their pages (`stopPropagation`), so a pill click never toggles the card.
 *
 * Each expanded owner card carries its own "Upload .xls" button that opens
 * the same HoldingsUpload flow targeted at that owner; the header's compact
 * "+ Add" button opens it with no pre-selected portfolio (zero empty DB
 * records are created).
 *
 * Numbers mirror the summary cards: Market Value from priced holdings (cost
 * fallback when a price is missing), Unrealised P&L % strictly from holdings
 * with BOTH a cost and a priced value, and one XIRR over that scope's own
 * cash flows (never an average of per-owner XIRRs). Expanded cards also carry
 * a compact 1D change line (computeDayChange, the same prev-close formula as
 * the hero); the compact strip stays untouched.
 *
 * Native Fixed Deposits (fixed_deposits table) fold their active principal +
 * current value into every card's Market Value and fold FD accrual into the
 * Unrealised % basis; FD-only owners (active FDs) merge into the card set and
 * the Family rollup — PortfolioSection discovers owners from holdings + txns
 * alone, so the merge happens here. FDs are deliberately OUT of the pooled
 * XIRR and the 1D change, and the totals re-fetch on FD_CHANGED_EVENT from
 * FixedDepositsPanel. A failed FD fetch degrades safely to holdings-only.
 * `useToday()` is null until
 * mounted, so XIRR renders "—" on the first render.
 */
export default function FamilyAccountCards({
  owners,
  selectedOwners,
  holdings,
  txns,
  onToggleOwner,
  onSelectFamily,
  onUploadForOwner,
  expanded = false,
  hidden = false,
  holdingCount,
  isNpsOnly = false,
}: Props) {
  const today = useToday();

  // --- Native fixed deposits (self-fetch, additive to every scope) ---
  const [fds, setFds] = useState<FixedDeposit[]>([]);
  const [fdReloadKey, setFdReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const db = getSupabase();
      const { data, error } = await db.from('fixed_deposits').select('*');
      if (cancelled) return;
      if (error) {
        // Safe fallback: FD rows are additive — a failed fetch leaves fds
        // empty, so the cards stay holdings-only. The FixedDepositsPanel
        // banner is the single place the FD error is surfaced.
        return;
      }
      setFds(((data ?? []) as Record<string, unknown>[]).map(normaliseFixedDepositRow));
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

  // Owners discovered from FDs only (active FDs) merge into the card set, so
  // a family member whose portfolio is purely FDs still gets a card and
  // rolls up into the Family card.
  const allOwners = useMemo(() => {
    const set = new Set(owners);
    for (const f of fds) {
      if (f.status === 'active') set.add(f.portfolio_owner);
    }
    return Array.from(set).sort();
  }, [owners, fds]);

  if (hidden) return null;

  // Active-FD rollup for one scope: null owner = Family (every row).
  const fdFor = (ownerSlug: string | null) =>
    today === null
      ? null
      : sumActiveFdValuations(
          ownerSlug === null ? fds : fds.filter((f) => f.portfolio_owner === ownerSlug),
          today,
        );

  const cardProps = (o: string) => {
    const on = selectedOwners.has(o);
    return {
      role: 'button' as const,
      tabIndex: 0,
      'aria-pressed': on,
      onClick: () => onToggleOwner(o),
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onToggleOwner(o);
        }
      },
    };
  };

  const familyOn = selectedOwners.size === 0;

  const familyMetric = metricFor(holdings, txns, today, fdFor(null));
  const familyDividends = summarizeDividends(txns, today);
  // Active-FD counts for the footer FDs pills — date-independent (never '—'
  // before mount), same rows the "incl. FD" sublines roll up.
  const familyFdCount = fds.filter((f) => f.status === 'active').length;

  // Compact strip (default, T1): Family tile first, compact market value
  // (hover title = exact rupees) and the clean return pair (T3); clicking a tile toggles selection
  // only — no nested buttons/links. Mobile: horizontal snap scroll; desktop:
  // auto-fit grid. Same id in both modes so the header toggle's aria-controls
  // always resolves.
  if (!expanded) {
    return (
      <div
        id="family-cards-strip"
        className="flex snap-x gap-3 overflow-x-auto py-1 md:grid md:grid-cols-[repeat(auto-fit,minmax(170px,1fr))] md:overflow-visible md:py-0"
      >
        {allOwners.length > 1 ? (
          <CompactTile
            key="all"
            label={ownerLabel('all')}
            metric={familyMetric}
            on={familyOn}
            onToggle={onSelectFamily}
          />
        ) : null}
        {allOwners.map((o) => (
          <CompactTile
            key={o}
            label={ownerLabel(o)}
            metric={metricFor(
              holdings.filter((r) => r.portfolio_owner === o),
              txns.filter((t) => t.portfolio_owner === o),
              today,
              fdFor(o),
            )}
            on={selectedOwners.has(o)}
            onToggle={() => onToggleOwner(o)}
          />
        ))}
      </div>
    );
  }

  return (
    <div id="family-cards-strip" className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-2 lg:grid-cols-3">
      {/* Family: combined scope. Shown only when more than one owner exists. */}
      {allOwners.length > 1 ? (
        <div
          key="all"
          role="button"
          tabIndex={0}
          aria-pressed={familyOn}
          onClick={onSelectFamily}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectFamily();
            }
          }}
          className={`${CARD_CLS} ${familyOn ? CARD_ACTIVE : CARD_IDLE}`}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-gray-100">{ownerLabel('all')}</h3>
            {familyOn ? <SelectedMark label="All Family" /> : null}
          </div>
          <p className="mt-2 text-xs text-slate-400">Market Value</p>
          <p className="text-xl font-semibold tabular text-gray-100">
            {familyMetric.market !== null ? formatINR(familyMetric.market) : '—'}
          </p>
          {familyMetric.fdPrincipalMinor > 0 ? (
            <p
              className="mt-0.5 text-xs tabular text-slate-400"
              title={`Active FD principal ${formatINR(familyMetric.fdPrincipalMinor)}`}
            >
              incl. FD {formatINRCompact(familyMetric.fdPrincipalMinor)} principal
            </p>
          ) : null}
          <DayChangeLine day={familyMetric.day} />
          <div className="mt-2">
            <PnlPill pct={familyMetric.pnlPct} label={familyMetric.pnlPctLabel} />
          </div>
          <div className="mt-2">
            <p className="text-xs text-slate-400">XIRR (p.a.)</p>
            <p
              className={`text-base font-bold tabular ${
                xirrTone(familyMetric.xirr) === 'pos'
                  ? 'text-emerald-400'
                  : xirrTone(familyMetric.xirr) === 'neg'
                    ? 'text-rose-400'
                    : 'text-slate-400'
              }`}
            >
              {formatXirr(familyMetric.xirr)}
            </p>
            {familyMetric.xirrExcluded.length > 0 ? (
              <p
                className="mt-0.5 text-[10px] leading-tight text-slate-500"
                title="These classes' own XIRR has no usable txn history, so their terminal value is left out of the pooled rate"
              >
                Excludes{' '}
                {familyMetric.xirrExcluded.map((c) => EXCLUDED_CLASS_LABEL[c]).join(', ')} (incomplete txn history)
              </p>
            ) : null}
            {familyMetric.hasFd ? (
              <p
                className="mt-0.5 text-[10px] leading-tight text-slate-500"
                title="Fixed Deposits accrue interest instead of trading at market prices, so they are left out of the pooled XIRR"
              >
                Fixed Deposits excluded from XIRR
              </p>
            ) : null}
          </div>
          <DividendsLine
            totalMinor={familyDividends.totalMinor}
            trailing12mMinor={familyDividends.trailing12mMinor}
            href="/investments/transactions?tab=dividends"
          />
          <SyncLine metric={familyMetric} />
          <div className={FOOTER_CLS}>
            <FooterLinks
              owner="all"
              holdingLabel={
                holdingCount !== undefined ? `Holdings (${holdingCount})` : 'Holdings'
              }
              txnCount={familyMetric.txnCount}
              fdCount={familyFdCount}
            />
          </div>
        </div>
      ) : null}

      {/* One card per existing portfolio owner. */}
      {allOwners.map((o) => {
        const ownerTxns = txns.filter((t) => t.portfolio_owner === o);
        const m = metricFor(
          holdings.filter((r) => r.portfolio_owner === o),
          ownerTxns,
          today,
          fdFor(o),
        );
        // NPS pays no dividends; its readout stays "—" like any zero scope.
        const divSummary =
          o.toLowerCase() === 'nps'
            ? { totalMinor: 0, trailing12mMinor: null }
            : summarizeDividends(ownerTxns, today);
        const on = selectedOwners.has(o);
        return (
          <div
            key={o}
            {...cardProps(o)}
            className={`${CARD_CLS} ${on ? CARD_ACTIVE : CARD_IDLE}`}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-gray-100">{ownerLabel(o)}</h3>
              {on ? <SelectedMark /> : null}
            </div>
            <p className="mt-2 text-xs text-slate-400">Market Value</p>
            <p className="text-xl font-semibold tabular text-gray-100">
              {m.market !== null ? formatINR(m.market) : '—'}
            </p>
            {m.fdPrincipalMinor > 0 ? (
              <p
                className="mt-0.5 text-xs tabular text-slate-400"
                title={`Active FD principal ${formatINR(m.fdPrincipalMinor)}`}
              >
                incl. FD {formatINRCompact(m.fdPrincipalMinor)} principal
              </p>
            ) : null}
            <DayChangeLine day={m.day} />
            <div className="mt-2">
              <PnlPill pct={m.pnlPct} label={m.pnlPctLabel} />
            </div>
            <div className="mt-2">
              <p className="text-xs text-slate-400">XIRR (p.a.)</p>
              <p
                className={`text-base font-bold tabular ${
                  xirrTone(m.xirr) === 'pos'
                    ? 'text-emerald-400'
                    : xirrTone(m.xirr) === 'neg'
                      ? 'text-rose-400'
                      : 'text-slate-400'
                }`}
              >
                {formatXirr(m.xirr)}
              </p>
              {m.xirrExcluded.length > 0 ? (
                <p
                  className="mt-0.5 text-[10px] leading-tight text-slate-500"
                  title="These classes' own XIRR has no usable txn history, so their terminal value is left out of the pooled rate"
                >
                  Excludes{' '}
                  {m.xirrExcluded.map((c) => EXCLUDED_CLASS_LABEL[c]).join(', ')} (incomplete txn history)
                </p>
              ) : null}
              {m.hasFd ? (
                <p
                  className="mt-0.5 text-[10px] leading-tight text-slate-500"
                  title="Fixed Deposits accrue interest instead of trading at market prices, so they are left out of the pooled XIRR"
                >
                  Fixed Deposits excluded from XIRR
                </p>
              ) : null}
            </div>
            <DividendsLine
              totalMinor={divSummary.totalMinor}
              trailing12mMinor={divSummary.trailing12mMinor}
              href={`/investments/transactions?tab=dividends&owner=${encodeURIComponent(o)}`}
            />
            <SyncLine metric={m} />
            <div className={FOOTER_CLS}>
              <FooterLinks
                owner={o}
                holdingLabel={`Holdings (${m.holdingsCount})`}
                txnCount={m.txnCount}
                fdCount={fds.filter((f) => f.status === 'active' && f.portfolio_owner === o).length}
              />
              <button
                type="button"
                className={btnCls}
                onClick={(e) => {
                  e.stopPropagation();
                  onUploadForOwner(o);
                }}
              >
                {isNpsOnly ? 'Upload .csv' : 'Upload'}
              </button>
            </div>
          </div>
        );
      })}

    </div>
  );
}