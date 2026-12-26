'use client';

import Link from 'next/link';
import { formatINR, formatINRSigned } from '@/lib/money';
import { useToday } from '@/lib/use-today';
import { aggregateXirrMinor, formatXirr, xirrTone } from '@/lib/investments/xirr';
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

const PAGE_CAPTION = 'Upload Holdings Statement for live value';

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

/**
 * Market value of a holding ONLY when it has both a price and units; null
 * otherwise (never falls back to cost, so P&L math stays honest).
 */
function pricedMarketOf(r: InvestmentHoldingRow): number | null {
  if (r.price_minor === null || r.units <= 0) return null;
  return Math.round(r.price_minor * r.units);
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

function Kpi({ label, value, tone, muted = false }: { label: string; value: string; tone?: 'pos' | 'neg'; muted?: boolean }) {
  return (
    <div>
      <p className="text-xs text-slate-400">{label}</p>
      <p
        className={`text-lg sm:text-xl font-bold tabular ${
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
}

/**
 * Per-asset-class breakdown cards + combined headline KPI strip for the
 * selected portfolio owner. Read-only: derived from investment_holdings and
 * investment_transactions rows already fetched by PortfolioSection.
 *  - With holdings: Invested / Market Value / Unrealised P&L (+₹ / +%) /
 *    holdings count / Dividends (when any).
 * - Transactions-only (no holdings yet): Net Invested, Bought/Sold caption,
 *    Dividends received, Market Value "—" + upload hint caption.
 * Portfolio summary Unrealised P&L / Return % come strictly from holdings that
 * have BOTH a purchase cost and a priced market value — the transactions-only
 * net-invested fallback is NEVER subtracted from anything, and a class with 0
 * holdings contributes nothing (P&L renders a muted "—").
 * Each card links to /investments/transactions scoped to that asset class
 * (preserving the selected owner); holdings-kind cards also link to
 * /investments/holdings?asset=<class>.
 */
export default function AssetClassCards({
  holdings,
  txns,
  owner = 'all',
}: {
  holdings: InvestmentHoldingRow[];
  txns: InvestmentTransactionRow[];
  /** Selected portfolio owner — preserved on the per-card transaction links. */
  owner?: string;
}) {
  const today = useToday(); // null until mounted; XIRR stays null then
  const cards: ClassCardData[] = [];
  for (const c of CLASSES) {
    const h = holdings.filter((r) => r.asset_class === c);
    const t = txns.filter((r) => r.asset_class === c);
    const dividends = t
      .filter((r) => r.txn_type === 'dividend')
      .reduce((a, r) => a + r.amount_minor, 0);
    const xirr = today === null ? null : aggregateXirrMinor(t, h, today);

    if (h.length > 0) {
      const invested = h.reduce((a, r) => a + (r.purchase_cost_minor ?? 0), 0);
      const market = h.reduce((a, r) => a + marketOf(r), 0);
      cards.push({ asset_class: c, kind: 'holdings', count: h.length, invested, market, pnl: market - invested, dividends, xirr });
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
  const nh = holdings.filter((r) => r.asset_class === 'nps');
  if (nh.length > 0) {
    const nt = txns.filter((r) => r.asset_class === 'nps');
    const invested = nh.reduce((a, r) => a + (r.purchase_cost_minor ?? 0), 0);
    const market = nh.reduce((a, r) => a + marketOf(r), 0);
    const dividends = nt
      .filter((r) => r.txn_type === 'dividend')
      .reduce((a, r) => a + r.amount_minor, 0);
    const xirr = today === null ? null : aggregateXirrMinor(nt, nh, today);
    cards.push({ asset_class: 'nps', kind: 'holdings', count: nh.length, invested, market, pnl: market - invested, dividends, xirr });
  }

  if (cards.length === 0) return null;

  // Asset classes the user has trades for but no Holdings Statement yet —
  // their value is missing from the Portfolio summary Market Value.
  const txnOnlyLabels = cards.filter((c) => c.kind === 'txns').map((c) => CLASS_LABEL[c.asset_class]);

  // Headline strip: Invested sums per-class totals (holdings purchase cost
  // where holdings exist, otherwise net transactions) so a transactions-only
  // owner shows a real combined Net Invested instead of ₹0.00. Market Value
  // and Unrealised P&L need holdings — muted "—" when none exist. Dividends
  // come from all transactions of this owner (shown when any exist).
  let invInvested = 0;
  for (const card of cards) {
    invInvested += card.kind === 'holdings' ? (card.invested ?? 0) : (card.netInvested ?? 0);
  }
  const hasHoldings = holdings.length > 0;
  // Portfolio summary Unrealised P&L / Return % come strictly from holdings
  // that have BOTH cost and a priced market value. The transactions-only
  // net-invested fallback is never subtracted here, and a class with 0
  // holdings (or no priced holdings at all) yields a muted "—".
  const pricedRows = holdings.filter(
    (r) => r.purchase_cost_minor !== null && pricedMarketOf(r) !== null,
  );
  const pricedInvested = pricedRows.reduce((a, r) => a + (r.purchase_cost_minor ?? 0), 0);
  const pricedMarket = pricedRows.reduce((a, r) => a + (pricedMarketOf(r) ?? 0), 0);
  const invMarket = hasHoldings ? holdings.reduce((a, r) => a + marketOf(r), 0) : null;
  const invPnl = pricedRows.length > 0 ? pricedMarket - pricedInvested : null;
  const totalDividends = txns
    .filter((r) => r.txn_type === 'dividend')
    .reduce((a, r) => a + r.amount_minor, 0);
  // Overall XIRR: every transaction of this owner + one terminal flow of the
  // summed priced market value (needs at least one priced holding + one txn).
  const overallXirr = today === null ? null : aggregateXirrMinor(txns, holdings, today);
  const overallTone = xirrTone(overallXirr);

  // Allocation split of the LIVE market value (priced holdings only) across
  // asset classes, for the slim stacked bar under the hero.
  const allocSegments = [...CLASSES, 'nps' as VrAssetClass].map((c) => {
    const mv = holdings
      .filter((r) => r.asset_class === c)
      .reduce((a, r) => a + (pricedMarketOf(r) ?? 0), 0);
    return { cls: c, mv };
  }).filter((s) => s.mv > 0);
  const allocTotal = allocSegments.reduce((a, s) => a + s.mv, 0);

  // 2-column grid for 2 cards; widen to 3 columns only when SGBs exist,
  // so an empty third column never appears.
  const gridCls = cards.length >= 3
    ? 'grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3'
    : 'grid grid-cols-1 gap-3 md:grid-cols-2';

  const ownerQuery = owner === 'all' ? '' : `&owner=${encodeURIComponent(owner)}`;
  const linkCls =
    'inline-flex min-h-10 items-center rounded-lg px-1 text-sm font-semibold text-blue-400 transition-colors hover:text-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

  return (
    <div className="space-y-3">
      {/* Asymmetric hero: primary Current Value anchor (left) + secondary KPIs (right). */}
      <div className="surface-panel rounded-2xl p-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div>
            <p className="text-xs font-semibold text-slate-400">Current Value</p>
            <p className="text-2xl sm:text-3xl font-semibold tabular text-gray-100">
              {invMarket !== null ? formatINR(invMarket) : '—'}
            </p>
            <p className="mt-0.5 text-xs text-slate-400 tabular">
              {hasHoldings ? 'Invested' : 'Net Invested'} {formatINR(invInvested)}
            </p>
            {hasHoldings && txnOnlyLabels.length > 0 ? (
              <p className="mt-0.5 text-xs text-slate-400">
                Excl. {txnOnlyLabels.join(' & ')} — upload full Holdings Statement
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
            <Kpi
              label="Unrealised P&L"
              value={invPnl !== null ? `${formatINRSigned(invPnl)}${pctOf(invPnl, pricedInvested) ? ` (${pctOf(invPnl, pricedInvested)})` : ''}` : '—'}
              tone={invPnl !== null ? (invPnl >= 0 ? 'pos' : 'neg') : undefined}
              muted={invPnl === null}
            />
            <Kpi
              label="XIRR (p.a.)"
              value={formatXirr(overallXirr)}
              tone={overallTone === 'muted' ? undefined : overallTone}
              muted={overallTone === 'muted'}
            />
            {totalDividends > 0 ? (
              <Kpi label="Dividends Received" value={formatINR(totalDividends)} tone="pos" />
            ) : null}
          </div>
        </div>
        {allocTotal > 0 ? (
          <div className="mt-3">
            <div className="flex h-2 overflow-hidden rounded-full bg-slate-800" aria-hidden="true">
              {allocSegments.map((s) => (
                <span
                  key={s.cls}
                  className={SEGMENT_COLOR[s.cls]}
                  style={{ width: `${(s.mv / allocTotal) * 100}%` }}
                />
              ))}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular text-slate-400">
              {allocSegments.map((s) => (
                <span key={s.cls} className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className={`h-2 w-2 rounded-full ${SEGMENT_COLOR[s.cls]}`} />
                  {CLASS_LABEL[s.cls]} {(((s.mv / allocTotal) * 100).toFixed(1))}%
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <div className={gridCls}>
        {cards.map((card) => (
          <div key={card.asset_class} className="surface-panel rounded-2xl p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-100">{CLASS_LABEL[card.asset_class]}</h3>
              {card.kind === 'holdings' ? (
                <span className="text-xs tabular text-slate-400">
                  {card.count} holding{card.count === 1 ? '' : 's'}
                </span>
              ) : null}
            </div>

            {card.kind === 'holdings' ? (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <Kpi label="Invested" value={formatINR(card.invested ?? 0)} />
                  <Kpi label="Market Value" value={formatINR(card.market ?? 0)} />
                </div>
                <div>
                  <p className="text-xs text-slate-400">Unrealised P&L</p>
                  <p
                    className={`text-base font-bold tabular ${
                      (card.pnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {formatINRSigned(card.pnl ?? 0)}
                    {pctOf(card.pnl ?? 0, card.invested ?? 0)
                      ? ` (${pctOf(card.pnl ?? 0, card.invested ?? 0)})`
                      : ''}
                  </p>
                </div>
                {card.dividends > 0 ? (
                  <div>
                    <p className="text-xs text-slate-400">Dividends Received</p>
                    <p className="text-base font-bold tabular text-emerald-400">
                      {formatINR(card.dividends)}
                    </p>
                  </div>
                ) : null}
                <XirrRow rate={card.xirr} />
              </div>
            ) : (
              <div className="space-y-2">
                <div>
                  <p className="text-xs text-slate-400">Net Invested</p>
                  <p className="text-lg font-bold tabular text-gray-100">
                    {formatINR(card.netInvested ?? 0)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Bought {card.bought ?? 0} · Sold {card.sold ?? 0}
                  </p>
                </div>
                {card.dividends > 0 ? (
                  <div>
                    <p className="text-xs text-slate-400">Dividends Received</p>
                    <p className="text-base font-bold tabular text-emerald-400">
                      {formatINR(card.dividends)}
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
            <div className="mt-2 flex flex-wrap items-center gap-x-4">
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