'use client';

import { formatINR, formatINRSigned } from '@/lib/money';
import { shortDate } from '@/components/investments/HoldingsDetailTable';
import {
  computeAssetMix,
  computeDayChange,
  computePassiveIncome12M,
} from '@/lib/investments/overviewMetrics';
import type {
  InvestmentHoldingRow,
  InvestmentTransactionRow,
} from '@/lib/investments/types';

/** Segment colours reuse the house ramps (AssetClassCards), no new hex. */
const SEGMENT_COLOR: Record<'Equity' | 'Debt' | 'Gold', string> = {
  Equity: 'bg-emerald-400',
  Debt: 'bg-blue-400',
  Gold: 'bg-amber-400',
};

const CAPTION_CLS = 'text-xs text-slate-400';

/**
 * Daily Pulse strip for the /investments Overview: 1-Day change vs the
 * previous session close, a True Asset Mix bar (Equity / Debt / Gold) and a
 * trailing-12-month Dividends & Interest total. Pure read-only derivations over
 * rows PortfolioSection already fetched (lib/investments/overviewMetrics.ts).
 *
 * Every metric recomputes for the currently selected family members; the parent
 * passes the already-scoped rows, so this component owns no filtering.
 */
export default function DailyPulseStrip({
  holdings,
  txns,
}: {
  holdings: InvestmentHoldingRow[];
  txns: InvestmentTransactionRow[];
}) {
  const day = computeDayChange(holdings);
  const mix = computeAssetMix(holdings);
  const passive = computePassiveIncome12M(txns);

  // Latest price date across holdings — captioned so the day change is not
  // mistaken for "today" when the feed is stale.
  let latestAsOf: string | null = null;
  for (const r of holdings) {
    if (r.price_as_of !== null && (latestAsOf === null || r.price_as_of > latestAsOf)) {
      latestAsOf = r.price_as_of;
    }
  }
  const asOfLabel = shortDate(latestAsOf);

  const dayToneCls = day.dayChangeMinor >= 0 ? 'text-emerald-400' : 'text-rose-400';
  const dayPctLabel = `${day.dayChangePct >= 0 ? '+' : ''}${day.dayChangePct.toFixed(2)}%`;

  return (
    <div className="surface-panel rounded-2xl p-4">
      <p className="text-xs font-semibold text-slate-400">Daily Pulse</p>
      <div className="mt-2 grid grid-cols-1 gap-x-6 gap-y-4 md:grid-cols-3">
        {/* 1-Day change */}
        <div>
          <p className={CAPTION_CLS}>
            1-Day Change{asOfLabel ? ` · as of ${asOfLabel}` : ''}
          </p>
          {day.pricedCount === 0 ? (
            <p className="mt-0.5 text-xs text-slate-400">Refresh prices for 1-Day</p>
          ) : (
            <p className={`mt-0.5 text-lg font-bold tabular ${dayToneCls}`}>
              {formatINRSigned(day.dayChangeMinor)} ({dayPctLabel})
            </p>
          )}
          {day.pricedCount > 0 && day.pricedCount < day.totalCount ? (
            <p className={`mt-0.5 ${CAPTION_CLS} tabular`}>
              {day.pricedCount} of {day.totalCount} holdings priced
            </p>
          ) : null}
        </div>

        {/* True Asset Mix */}
        <div>
          <p className={CAPTION_CLS}>True Asset Mix</p>
          {mix.totalMinor > 0 ? (
            <>
              <div
                className="mt-1 flex h-2 overflow-hidden rounded-full bg-slate-800"
                aria-hidden="true"
              >
                {mix.slices.map((s) =>
                  s.minor > 0 ? (
                    <span
                      key={s.label}
                      className={SEGMENT_COLOR[s.label]}
                      style={{ width: `${s.pct}%` }}
                    />
                  ) : null,
                )}
              </div>
              <p className={`mt-1.5 ${CAPTION_CLS} tabular`}>
                {mix.slices.map((s, i) => (
                  <span key={s.label}>
                    {i > 0 ? ' · ' : ''}
                    {s.label} {s.pct.toFixed(1)}% · {formatINR(s.minor)}
                  </span>
                ))}
              </p>
            </>
          ) : (
            <p className="mt-0.5 text-lg font-bold tabular text-slate-400">—</p>
          )}
        </div>

        {/* 12M Passive Income */}
        <div>
          <p className={CAPTION_CLS}>Passive Income (12M)</p>
          <p className="mt-0.5 text-lg font-bold tabular text-gray-100">
            {formatINR(passive.totalMinor)}
          </p>
          {passive.dividendMinor > 0 && passive.interestMinor > 0 ? (
            <p className={`mt-0.5 ${CAPTION_CLS} tabular`}>
              Dividends {formatINR(passive.dividendMinor)} · Interest{' '}
              {formatINR(passive.interestMinor)}
            </p>
          ) : (
            <p className={`mt-0.5 ${CAPTION_CLS}`}>
              {passive.count > 0 ? 'Dividends & Interest' : 'No dividends or interest in 12M'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
