'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { formatINR, formatINRCompact, formatINRCompactSigned, formatINRSigned } from '@/lib/money';
import { useToday } from '@/lib/use-today';
import { fetchAllInvestmentRows } from '@/lib/investments/fetchAll';
import { aggregateXirrMinor, formatXirr, xirrTone } from '@/lib/investments/xirr';
import { computeDayChange, type DayChangeResult } from '@/lib/investments/overviewMetrics';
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

const PAGE_CAPTION = 'Upload Holdings Statement for live value';

/** Single horizontal row on desktop: 1 column mobile, 2 at sm, 4 at xl.
 *  Shared by the loading skeleton and the real card grid so both occupy the
 *  same layout — /investments doesn't jump when the data lands. */
const gridCls = 'grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4';

/** Loading skeleton — animate-pulse cards mirroring the real card structure
 *  (house pattern: WealthTrajectory / SpendingPace / FutureSimulator
 *  skeletons). h-[272px] ≈ the real holdings card height (p-4 32 + header
 *  20+12 + stats grid 160 + footer 8+40) so /investments doesn't jump when
 *  data lands. The 2×2 pulse grid is a placeholder for the real 2×3 grid —
 *  the pinned footer keeps the header/stats top baseline identical. */
function CardsSkeleton() {
  return (
    <div className={gridCls} aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="surface-panel flex h-[272px] flex-col rounded-2xl p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="h-5 w-28 animate-pulse rounded bg-slate-800/60" />
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            {[0, 1, 2, 3].map((j) => (
              <div key={j}>
                <div className="h-4 w-16 animate-pulse rounded bg-slate-800/60" />
                <div className="mt-0.5 h-6 w-20 animate-pulse rounded bg-slate-800/60" />
              </div>
            ))}
          </div>
          <div className="mt-auto flex flex-wrap items-center gap-x-4 pt-2">
            <div className="h-4 w-24 animate-pulse rounded bg-slate-800/60" />
          </div>
        </div>
      ))}
    </div>
  );
}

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

/** 1D Change cell: signed compact rupees + signed 1-decimal % vs the previous
 *  session close — reuses computeDayChange (prev_close_minor vs price_minor,
 *  dayChange / prev-close market value), the same formula as the hero and the
 *  holdings table. Exact rupees live in the title tooltip; "—" (slate,
 *  never colour-alone) when no holding in this class has prev_close_minor
 *  (e.g. SGB). */
function DayChangeKpi({ day }: { day: DayChangeResult | undefined }) {
  if (day === undefined || day.pricedCount === 0) {
    return (
      <div>
        <p className="text-xs text-slate-400">1D Change</p>
        <p className="text-base font-bold tabular-nums text-slate-400">—</p>
        {/* Reserved sub-line — keeps this cell the same 56px height as the
            priced state so the XIRR row below aligns across all 4 cards. */}
        <p className="min-h-4 text-xs text-slate-400" aria-hidden>
          {'\u00A0'}
        </p>
      </div>
    );
  }
  return (
    <div>
      <p className="text-xs text-slate-400">1D Change</p>
      <p
        title={formatINRSigned(day.dayChangeMinor)}
        className={`text-base font-bold tabular-nums ${
          day.dayChangeMinor >= 0 ? 'text-emerald-400' : 'text-rose-400'
        }`}
      >
        {formatINRCompactSigned(day.dayChangeMinor)}
      </p>
      {/* Pct on its own block sub-line (same treatment as Unrealised P&L):
          a wrapped inline pct would make this cell taller than the P&L cell
          and push the XIRR row out of alignment on this card only. */}
      <p
        className={`min-h-4 text-xs tabular ${
          day.dayChangeMinor >= 0 ? 'text-emerald-400' : 'text-rose-400'
        }`}
      >
        ({day.dayChangePct >= 0 ? '+' : ''}
        {day.dayChangePct.toFixed(1)}%)
      </p>
    </div>
  );
}

function XirrRow({ rate }: { rate: number | null }) {
  const tone = xirrTone(rate);
  return (
    <div>
      <p className="text-xs text-slate-400">XIRR (p.a.)</p>
      <p
        className={`text-base font-bold tabular ${
          tone === 'pos' ? 'text-emerald-400' : tone === 'neg' ? 'text-red-400' : 'text-slate-400'
        }`}
      >
        {formatXirr(rate)}
      </p>
    </div>
  );
}

function Kpi({ label, value, title, tone, muted = false }: { label: string; value: string; title?: string; tone?: 'pos' | 'neg'; muted?: boolean }) {
  return (
    <div>
      <p className="text-xs text-slate-400">{label}</p>
      <p
        title={title}
        className={`text-base font-semibold tabular ${
          muted ? 'text-slate-400' : tone === 'pos' ? 'text-emerald-400' : tone === 'neg' ? 'text-red-400' : 'text-gray-100'
        }`}
      >
        {value}
      </p>
    </div>
  );
}

interface ClassCardData {
  asset_class: VrAssetClass;
  kind: 'holdings' | 'txns';
  /** holdings-kind fields */
  count?: number;
  invested?: number;
  market?: number;
  pnl?: number;
  /** txns-only-kind fields */
  bought?: number;
  sold?: number;
  netInvested?: number;
  /** shared */
  dividends: number;
  /** XIRR rate (fraction) or null when not computable. */
  xirr: number | null;
  /** 1-day change vs previous close (holdings-kind only); undefined for
   *  transactions-only cards. */
  day?: DayChangeResult;
}

/**
 * Per-asset-class breakdown cards for the selected portfolio owner. Read-only:
 * self-fetches investment_holdings + investment_transactions (same pattern as
 * PortfolioSummaryHero) and scopes to `owner` client-side via portfolio_owner
 * (zero SQL), rendered directly under PortfolioSummaryHero on /investments so
 * both top sections stay in sync. Skeleton grid while loading, rose error
 * banner + Retry on fetch failure, hidden when there are no cards for the
 * owner.
 *  - With holdings: Invested / Market Value / Unrealised P&L (+₹ / +%) /
 *    1D Change (prev-close delta, "—" when no prev_close_minor) / holdings
 *    count / Dividends (when any), laid out in a 2-column grid.
 * - Transactions-only (no holdings yet): Net Invested, Bought/Sold caption,
 *    Dividends received, Market Value "—" + upload hint caption.
 * Each card links to /investments/transactions scoped to that asset class
 * (preserving the selected owner); holdings-kind cards also link to
 * /investments/holdings?asset=<class>.
 */
export default function AssetClassCards({ owner = 'all', refreshKey = 0 }: { owner?: string; refreshKey?: number }) {
  const today = useToday(); // null until mounted; XIRR stays null then
  const [holdings, setHoldings] = useState<InvestmentHoldingRow[]>([]);
  const [txns, setTxns] = useState<InvestmentTransactionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  // Retry bumps this key so the effect re-runs the fetch without a full page
  // refresh; the banner stays up while retrying (no skeleton flash).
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
        setLoading(false);
        return;
      }
      setHoldings(hRes.rows.map((r) => ({ ...r, units: Number(r.units ?? 0) })));
      setTxns(tRes.rows);
      setFailed(false);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
    // refreshKey: bumped by /investments after a price refresh / dividend sync
    // so the per-class cards re-fetch in place (no route change needed).
  }, [reloadKey, refreshKey]);

  // Owner scope — client-side filter on portfolio_owner (zero SQL), same as
  // PortfolioSummaryHero. 'all' (Family) keeps every row.
  const { scopedHoldings, scopedTxns } = useMemo(() => {
    if (owner === 'all') return { scopedHoldings: holdings, scopedTxns: txns };
    return {
      scopedHoldings: holdings.filter((r) => r.portfolio_owner === owner),
      scopedTxns: txns.filter((t) => t.portfolio_owner === owner),
    };
  }, [holdings, txns, owner]);

  const cards: ClassCardData[] = [];
  for (const c of CLASSES) {
    const h = scopedHoldings.filter((r) => r.asset_class === c);
    const t = scopedTxns.filter((r) => r.asset_class === c);
    const dividends = t
      .filter((r) => r.txn_type === 'dividend')
      .reduce((a, r) => a + r.amount_minor, 0);
    const xirr = today === null ? null : aggregateXirrMinor(t, h, today);

    if (h.length > 0) {
      const invested = h.reduce((a, r) => a + (r.purchase_cost_minor ?? 0), 0);
      const market = h.reduce((a, r) => a + marketOf(r), 0);
      cards.push({ asset_class: c, kind: 'holdings', count: h.length, invested, market, pnl: market - invested, dividends, xirr, day: computeDayChange(h) });
      continue;
    }
    if (t.length === 0) continue;
    const buys = t.filter((r) => r.txn_type === 'buy');
    const sells = t.filter((r) => r.txn_type === 'sell');
    const netInvested = buys.concat(sells).reduce((a, r) => a - r.amount_minor, 0);
    cards.push({ asset_class: c, kind: 'txns', bought: buys.length, sold: sells.length, netInvested, dividends, xirr });
  }

  // NPS: a card ONLY when NPS holdings exist (CRA import stores PRAN in
  // folio and contribution cost in purchase_cost_minor). Transactions-only
  // NPS gets no card — no cost basis is stored.
  const nh = scopedHoldings.filter((r) => r.asset_class === 'nps');
  if (nh.length > 0) {
    const nt = scopedTxns.filter((r) => r.asset_class === 'nps');
    const invested = nh.reduce((a, r) => a + (r.purchase_cost_minor ?? 0), 0);
    const market = nh.reduce((a, r) => a + marketOf(r), 0);
    const dividends = nt
      .filter((r) => r.txn_type === 'dividend')
      .reduce((a, r) => a + r.amount_minor, 0);
    const xirr = today === null ? null : aggregateXirrMinor(nt, nh, today);
    cards.push({ asset_class: 'nps', kind: 'holdings', count: nh.length, invested, market, pnl: market - invested, dividends, xirr, day: computeDayChange(nh) });
  }

  if (failed) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-900/60 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
        <p>Could not load asset-class cards. Check your connection and retry.</p>
        <button
          type="button"
          onClick={() => setReloadKey((k) => k + 1)}
          className="min-h-10 cursor-pointer rounded-md border border-rose-700/60 bg-rose-900/40 px-3 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-800/50 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
        >
          Retry
        </button>
      </div>
    );
  }
  if (loading) return <CardsSkeleton />;
  if (cards.length === 0) return null;

  const ownerQuery = owner === 'all' ? '' : `&owner=${encodeURIComponent(owner)}`;
  const linkCls =
    'inline-flex min-h-10 items-center rounded-lg px-1 text-sm font-semibold text-blue-400 transition-colors hover:text-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

  return (
    <div className="space-y-3">
      <div className={gridCls}>
        {cards.map((card) => (
          <div key={card.asset_class} className="surface-panel flex flex-col rounded-2xl p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-100">{CLASS_LABEL[card.asset_class]}</h3>
              {card.kind === 'holdings' ? (
                <span className="text-xs tabular text-slate-400">
                  {card.count} holding{card.count === 1 ? '' : 's'}
                </span>
              ) : null}
            </div>

            {card.kind === 'holdings' ? (
              <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                <Kpi label="Invested" value={formatINRCompact(card.invested ?? 0)} title={formatINR(card.invested ?? 0)} />
                <Kpi label="Market Value" value={formatINRCompact(card.market ?? 0)} title={formatINR(card.market ?? 0)} />
                <div>
                  <p className="text-xs text-slate-400">Unrealised P&L</p>
                  <p
                    title={formatINRSigned(card.pnl ?? 0)}
                    className={`text-base font-bold tabular ${
                      (card.pnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {formatINRCompactSigned(card.pnl ?? 0)}
                  </p>
                  {/* Pct on its own block sub-line (never wraps): the inline
                      "+₹12.75L (+51.3%)" form wrapped to 2 lines on narrow
                      cards, pushing the XIRR row down on those cards only.
                      min-h-4 keeps the cell a constant 56px even when pctOf
                      is null (invested ≤ 0), so XIRR aligns on all 4 cards. */}
                  <p
                    className={`min-h-4 text-xs tabular ${
                      (card.pnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {pctOf(card.pnl ?? 0, card.invested ?? 0) ?? '\u00A0'}
                  </p>
                </div>
                <DayChangeKpi day={card.day} />
                <XirrRow rate={card.xirr} />
                {card.dividends > 0 ? (
                  <div>
                    <p className="text-xs text-slate-400">Dividends Received</p>
                    <p className="text-base font-bold tabular text-emerald-400" title={formatINR(card.dividends)}>
                      {formatINRCompact(card.dividends)}
                    </p>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="space-y-2">
                <div>
                  <p className="text-xs text-slate-400">Net Invested</p>
                  <p className="text-lg font-bold tabular text-gray-100" title={formatINR(card.netInvested ?? 0)}>
                    {formatINRCompact(card.netInvested ?? 0)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Bought {card.bought ?? 0} · Sold {card.sold ?? 0}
                  </p>
                </div>
                {card.dividends > 0 ? (
                  <div>
                    <p className="text-xs text-slate-400">Dividends Received</p>
                    <p className="text-base font-bold tabular text-emerald-400" title={formatINR(card.dividends)}>
                      {formatINRCompact(card.dividends)}
                    </p>
                  </div>
                ) : null}
                <div>
                  <p className="text-xs text-slate-400">Market Value</p>
                  <p className="text-base font-bold tabular text-gray-100">—</p>
                  <p className="mt-0.5 text-xs text-slate-400">{PAGE_CAPTION}</p>
                </div>
                <XirrRow rate={card.xirr} />
              </div>
            )}
            {/* mt-auto pins the links row to the card bottom; the header and
                stats block sit at the same top baseline on every card
                (justify-between used to vertically centre shorter stats
                blocks, sinking Invested / Market Value on some cards).
                pt-2 preserves the old mt-2 minimum gap when there's no slack. */}
            <div className="mt-auto flex flex-wrap items-center gap-x-4 pt-2">
              {card.kind === 'holdings' ? (
                <Link
                  href={`/investments/holdings?asset=${card.asset_class}${ownerQuery}`}
                  className={linkCls}
                >
                  View holdings ({card.count ?? 0}) →
                </Link>
              ) : null}
              <Link
                href={`/investments/transactions?asset=${card.asset_class}${ownerQuery}`}
                className={linkCls}
              >
                Transactions →
              </Link>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}