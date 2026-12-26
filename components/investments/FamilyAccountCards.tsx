'use client';

import type { KeyboardEvent } from 'react';
import Link from 'next/link';
import { formatINR } from '@/lib/money';
import { useToday } from '@/lib/use-today';
import { ownerLabel } from '@/lib/investments/owners';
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
  /** Market value, or null when there are no holdings at all. */
  market: number | null;
  /** Unrealised P&L % from priced holdings only; null when not computable. */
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
}

/** Metrics for one scope (an owner slug, or every row for the Family card).
 *  Read-only derivation over rows already fetched by PortfolioSection. */
function metricFor(
  holdings: InvestmentHoldingRow[],
  txns: InvestmentTransactionRow[],
  today: string | null,
): Metric {
  const priced = holdings.filter(
    (r) => r.purchase_cost_minor !== null && pricedMarketMinor(r) !== null,
  );
  const pricedInvested = priced.reduce((a, r) => a + (r.purchase_cost_minor ?? 0), 0);
  const pricedMarket = priced.reduce((a, r) => a + (pricedMarketMinor(r) ?? 0), 0);
  const pnlPct =
    priced.length > 0 && pricedInvested > 0 ? ((pricedMarket - pricedInvested) / pricedInvested) * 100 : null;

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
    market: holdings.length > 0 ? holdings.reduce((a, r) => a + marketOf(r), 0) : null,
    pnlPct,
    pnlPctLabel: pnlPct === null ? null : `${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%`,
    xirr: pooled.rate,
    xirrExcluded: pooled.excludedClasses,
    holdingsCount: holdings.length,
    holdingsLatest,
    txnCount: txns.length,
    txnLatest,
  };
}

/** "20 Dec" — compact, locale-independent (no Date parsing). */
function fmtShort(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m}`;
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
  'rounded-2xl border bg-slate-900/80 px-4 py-3 transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const CARD_IDLE = 'border-slate-700/80 cursor-pointer hover:border-slate-500/90';
const CARD_ACTIVE = 'border-blue-500/70 bg-blue-500/5 cursor-pointer';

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

const FOOTER_CLS =
  'border-t border-slate-800/80 pt-3 mt-3 flex items-center justify-between gap-2 flex-wrap';
const pillCls =
  'rounded-full border border-slate-700/80 bg-slate-800/80 px-2 py-1 text-xs font-semibold text-gray-200 transition-colors hover:bg-slate-700/80 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** Footer nav pills. `owner === 'all'` links bare; owner cards get `?owner=`.
 *  stopPropagation keeps a pill click from also selecting the card scope. */
function FooterLinks({
  owner,
  holdingLabel,
  txnCount,
}: {
  owner: string;
  holdingLabel: string;
  txnCount: number;
}) {
  const suffix = owner === 'all' ? '' : `?owner=${owner}`;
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
  /** Dashed card — opens the upload with no pre-selected portfolio. */
  onAddPortfolio: () => void;
  /** Hide the grid while data is loading or failed (parent owns that state). */
  hidden?: boolean;
  /** Optional holding count shown on the footer pill (wired in Part 2). */
  holdingCount?: number;
  /** Optional NPS-only flag — relabels the owner upload to "Upload .csv" (Part 2). */
  isNpsOnly?: boolean;
}

/**
 * Family Portfolio Cards on the /investments Overview: one card per family
 * portfolio (a combined "Family" card when there is more than one owner, then
 * a card per `portfolio_owner`), plus a dashed "+ Add Portfolio" card.
 *
 * Multi-select scope: clicking a card's body toggles that family member in or
 * out of `selectedOwners` (an empty set = All Family); the Family card clears
 * the selection. The footer Holdings / Txns pills still navigate straight to
 * their pages (`stopPropagation`), so a pill click never toggles the card.
 *
 * Each owner card carries its own "Upload .xls" button that opens the same
 * HoldingsUpload flow targeted at that owner, and "+ Add Portfolio" opens it
 * with no pre-selected portfolio (zero empty DB records are created).
 *
 * Numbers mirror the summary cards: Market Value from priced holdings (cost
 * fallback when a price is missing), Unrealised P&L % strictly from holdings
 * with BOTH a cost and a priced value, and one XIRR over that scope's own
 * cash flows (never an average of per-owner XIRRs). `useToday()` is null until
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
  onAddPortfolio,
  hidden = false,
  holdingCount,
  isNpsOnly = false,
}: Props) {
  const today = useToday();
  if (hidden) return null;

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

  const familyMetric = metricFor(holdings, txns, today);

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
      {/* Family: combined scope. Shown only when more than one owner exists. */}
      {owners.length > 1 ? (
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
                    ? 'text-red-400'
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
          </div>
          <p className="mt-2 text-xs tabular text-slate-400">
            {familyMetric.holdingsCount} holding{familyMetric.holdingsCount === 1 ? '' : 's'}
          </p>
          <SyncLine metric={familyMetric} />
          <div className={FOOTER_CLS}>
            <FooterLinks
              owner="all"
              holdingLabel={
                holdingCount !== undefined ? `Holdings (${holdingCount})` : 'Holdings'
              }
              txnCount={familyMetric.txnCount}
            />
          </div>
        </div>
      ) : null}

      {/* One card per existing portfolio owner. */}
      {owners.map((o) => {
        const m = metricFor(
          holdings.filter((r) => r.portfolio_owner === o),
          txns.filter((t) => t.portfolio_owner === o),
          today,
        );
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
                      ? 'text-red-400'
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
            </div>
            <SyncLine metric={m} />
            <div className={FOOTER_CLS}>
              <FooterLinks
                owner={o}
                holdingLabel={`Holdings (${m.holdingsCount})`}
                txnCount={m.txnCount}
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

      {/* Dashed add-portfolio card — opens the upload with no pre-selected owner. */}
      <button
        type="button"
        onClick={onAddPortfolio}
        className="cursor-pointer rounded-2xl border border-dashed border-slate-700 bg-transparent px-4 py-3 text-left transition-colors hover:border-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
      >
        <h3 className="text-sm font-semibold text-gray-100">+ Add Portfolio</h3>
        <p className="mt-2 text-xs text-slate-400">
          Upload a Holdings Statement or Transaction History to start tracking a
          new family member or broker.
        </p>
      </button>
    </div>
  );
}