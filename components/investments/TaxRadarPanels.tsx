'use client';

// Panels for the Tax Harvester "90-Day Radar & Losses" tab plus the
// Schedule CG Q1–Q5 advance-tax roll-up shown on the Realized Gains tab.
// Read-only presentation components over taxEngine output types — no fetching,
// no engine logic here.

import { formatINR, formatINRSigned } from '@/lib/money';
import { ownerLabel } from '@/lib/investments/owners';
import type {
  AdvanceTaxBucket,
  CgBucketRow,
  LossHarvestCandidate,
  TurningLtcgLot,
} from '@/lib/investments/taxEngine';

/** Canonical instalment order (matches the AdvanceTaxBucket union). */
export const SCHEDULE_ORDER: AdvanceTaxBucket[] = [
  'Q1 (Apr 1–Jun 15)',
  'Q2 (Jun 16–Sep 15)',
  'Q3 (Sep 16–Dec 15)',
  'Q4 (Dec 16–Mar 15)',
  'Q5 (Mar 16–Mar 31)',
];

function fmtUnits(u: number): string {
  return Number(u.toFixed(2)).toLocaleString('en-IN');
}

function ownerBadgeCls(owner: string): string {
  return owner === 'all' ? 'bg-slate-700/60 text-slate-300' : 'bg-blue-500/10 text-blue-300';
}

/**
 * Sum per-owner scheduleCgBuckets across the visible owners into one
 * Q1…Q5-ordered roll-up. Buckets absent from every owner are omitted.
 */
export function summarizeScheduleBuckets(perOwner: CgBucketRow[][]): CgBucketRow[] {
  const m = new Map<AdvanceTaxBucket, CgBucketRow>();
  for (const list of perOwner) {
    for (const b of list) {
      const cur = m.get(b.bucket);
      if (cur) {
        cur.ltcgMinor += b.ltcgMinor;
        cur.stcgMinor += b.stcgMinor;
        cur.nonEquityMinor += b.nonEquityMinor;
        cur.estimatedTaxMinor += b.estimatedTaxMinor;
      } else {
        m.set(b.bucket, { ...b });
      }
    }
  }
  return SCHEDULE_ORDER.filter((q) => m.has(q)).map((q) => m.get(q) as CgBucketRow);
}

/** Compact 5-period advance-tax summary (ITR Schedule CG / advance tax). */
export function ScheduleCgTable({ rows, fyLabel }: { rows: CgBucketRow[]; fyLabel: string }) {
  const total = rows.reduce(
    (t, r) => ({
      ltcg: t.ltcg + r.ltcgMinor,
      stcg: t.stcg + r.stcgMinor,
      nonEquity: t.nonEquity + r.nonEquityMinor,
      tax: t.tax + r.estimatedTaxMinor,
    }),
    { ltcg: 0, stcg: 0, nonEquity: 0, tax: 0 },
  );
  return (
    <section aria-label="Advance-tax schedule by instalment">
      <h3 className="text-sm font-semibold text-gray-100">
        Advance-tax schedule — {fyLabel} (ITR Schedule CG)
      </h3>
      <p className="mt-0.5 text-xs text-slate-500">
        Gains bucketed by sell date across the five advance-tax instalment windows; Q5 (Mar 16–Mar 31)
        needs no advance tax.
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-700/80 text-left text-xs text-slate-400">
              <th className="py-1.5 pr-3 font-medium">Instalment</th>
              <th className="py-1.5 pr-3 text-right font-medium">Equity LTCG</th>
              <th className="py-1.5 pr-3 text-right font-medium">Equity STCG</th>
              <th className="py-1.5 pr-3 text-right font-medium">Non-Equity</th>
              <th className="py-1.5 pr-3 text-right font-medium">Est. tax</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.bucket} className="border-b border-slate-800/80">
                <td className="py-2 pr-3 text-slate-300">{r.bucket}</td>
                <td className="py-2 pr-3 text-right tabular text-slate-300">{formatINR(r.ltcgMinor)}</td>
                <td className="py-2 pr-3 text-right tabular text-slate-300">{formatINR(r.stcgMinor)}</td>
                <td className="py-2 pr-3 text-right tabular text-slate-300">{formatINR(r.nonEquityMinor)}</td>
                <td className="py-2 pr-3 text-right font-semibold tabular text-gray-100">
                  {formatINR(r.estimatedTaxMinor)}
                </td>
              </tr>
            ))}
            <tr className="border-b border-slate-700/80 font-semibold">
              <td className="py-2 pr-3 text-gray-100">Total</td>
              <td className="py-2 pr-3 text-right tabular text-emerald-400">{formatINRSigned(total.ltcg)}</td>
              <td className="py-2 pr-3 text-right tabular text-blue-300">{formatINRSigned(total.stcg)}</td>
              <td className="py-2 pr-3 text-right tabular text-slate-300">{formatINRSigned(total.nonEquity)}</td>
              <td className="py-2 pr-3 text-right tabular text-gray-100">{formatINR(total.tax)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        Indicative bucket tax: 20% STCG + 12.5% LTCG each period; the ₹1.25L exemption is applied per
        owner at filing (not per bucket), so bucket taxes sum above the estimated annual tax.
      </p>
    </section>
  );
}

/**
 * Lots whose 12-month LTCG clock expires within 90 days of refDate:
 * selling today books 20% STCG; waiting drops it to 0% (inside the unused
 * ₹1.25L headroom) or 12.5% (rate gap).
 */
export function TurningLtcgRadar({ lots, showOwner }: { lots: TurningLtcgLot[]; showOwner: boolean }) {
  return (
    <section aria-label="Turning long-term soon (next 90 days)">
      <h3 className="text-sm font-semibold text-gray-100">Turning long-term soon (next 90 days)</h3>
      <p className="mt-0.5 text-xs text-slate-500">
        Lots that cross 12 calendar months within 90 days — selling now books 20% STCG; waiting cuts
        the equity LTCG rate to 12.5% (or 0% inside the unused ₹1.25L exemption).
      </p>
      {lots.length === 0 ? (
        <p className="mt-2 text-sm text-gray-400">
          No profitable lots cross the 12-month LTCG mark in the next 90 days.
        </p>
      ) : (
        <>
          {/* Desktop table */}
          <div className="mt-2 hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-700/80 text-left text-xs text-slate-400">
                  <th className="py-1.5 pr-3 font-medium">Security</th>
                  {showOwner ? <th className="py-1.5 pr-3 font-medium">Owner</th> : null}
                  <th className="py-1.5 pr-3 font-medium">Bought</th>
                  <th className="py-1.5 pr-3 font-medium">LTCG from</th>
                  <th className="py-1.5 pr-3 font-medium">Days</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Unrealized gain</th>
                  <th className="py-1.5 pr-3 text-right font-medium">STCG tax if sold now</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Tax saved by waiting</th>
                </tr>
              </thead>
              <tbody>
                {lots.map((l) => (
                  <tr
                    key={`${l.group_key}|${l.buyTxnId}|${l.buyDate}`}
                    className="border-b border-slate-800/80 hover:bg-slate-800/40"
                  >
                    <td className="py-2.5 pr-3 text-gray-100">
                      {l.name}
                      {l.exitLoadWarning ? (
                        <span className="mt-0.5 block text-xs text-amber-400">{l.exitLoadWarning}</span>
                      ) : null}
                    </td>
                    {showOwner ? (
                      <td className="py-2.5 pr-3">
                        <span className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${ownerBadgeCls(l.portfolio_owner)}`}>
                          {ownerLabel(l.portfolio_owner)}
                        </span>
                      </td>
                    ) : null}
                    <td className="py-2.5 pr-3 tabular text-slate-300">{l.buyDate}</td>
                    <td className="py-2.5 pr-3 tabular text-slate-300">{l.ltcgEligibleDate}</td>
                    <td className="py-2.5 pr-3">
                      <span className="rounded-full bg-amber-500/10 px-1.5 py-0.5 text-xs font-semibold tabular text-amber-300">
                        {l.daysToLtcg}d
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 text-right font-semibold tabular text-emerald-400">
                      {formatINRSigned(l.unrealizedGainMinor)}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular text-red-400">
                      {formatINR(l.stcgTaxIfSoldNowMinor)}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular">
                      <span className="font-semibold text-emerald-400">
                        {formatINR(l.estTaxSavedIfWaitBaseMinor)}
                      </span>
                      <span
                        title={
                          l.withinUnusedHeadroom
                            ? 'Gain fits the owner’s unused ₹1.25L LTCG exemption — waiting pays 0%.'
                            : 'Saving is the 20% → 12.5% equity LTCG rate gap.'
                        }
                        className="mt-0.5 block text-xs text-slate-500"
                      >
                        {l.withinUnusedHeadroom ? '20% → 0% inside ₹1.25L headroom' : '20% → 12.5% rate gap'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Mobile cards */}
          <div className="mt-2 space-y-2 md:hidden">
            {lots.map((l) => (
              <div
                key={`${l.group_key}|${l.buyTxnId}|${l.buyDate}`}
                className="rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-3"
              >
                <p className="text-sm font-semibold text-gray-100">
                  {l.name}
                  {showOwner ? (
                    <span className={`ml-2 rounded-full px-1.5 py-0.5 text-xs font-semibold ${ownerBadgeCls(l.portfolio_owner)}`}>
                      {ownerLabel(l.portfolio_owner)}
                    </span>
                  ) : null}
                  <span className="ml-2 rounded-full bg-amber-500/10 px-1.5 py-0.5 text-xs font-semibold tabular text-amber-300">
                    {l.daysToLtcg}d
                  </span>
                </p>
                <p className="mt-1 text-xs tabular text-slate-400">
                  Bought {l.buyDate} · LTCG from {l.ltcgEligibleDate} · {fmtUnits(l.units)} units
                </p>
                <p className="mt-1 text-sm tabular">
                  <span className="font-semibold text-emerald-400">{formatINRSigned(l.unrealizedGainMinor)}</span>{' '}
                  <span className="text-slate-400">gain · sell now</span>{' '}
                  <span className="font-semibold text-red-400">{formatINR(l.stcgTaxIfSoldNowMinor)}</span>{' '}
                  <span className="text-slate-400">STCG tax · save</span>{' '}
                  <span className="font-semibold text-emerald-400">{formatINR(l.estTaxSavedIfWaitBaseMinor)}</span>
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {l.withinUnusedHeadroom
                    ? '20% → 0%: fits the unused ₹1.25L LTCG headroom if you wait.'
                    : '20% → 12.5% rate gap if you wait.'}
                </p>
                {l.exitLoadWarning ? <p className="mt-0.5 text-xs text-amber-400">{l.exitLoadWarning}</p> : null}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/**
 * Open lots in loss. LTCL candidates with no taxable LTCG above ₹1.25L this FY
 * get the "₹1.25L Trap" warning: LTCL cannot offset STCG, and booking now only
 * wastes the loss against already-exempt LTCG.
 */
export function LossHarvestPanel({ candidates, showOwner }: { candidates: LossHarvestCandidate[]; showOwner: boolean }) {
  return (
    <section aria-label="Tax-loss harvesting candidates">
      <h3 className="mt-4 text-sm font-semibold text-gray-100">Tax-loss harvesting candidates</h3>
      <p className="mt-0.5 text-xs text-slate-500">
        Open equity lots in loss (ELSS-locked lots excluded). File ITR-2 / ITR-3 by the due date to
        carry unused losses forward up to 8 assessment years — late filing forfeits the set-off.
      </p>
      {candidates.length === 0 ? (
        <p className="mt-2 text-sm text-gray-400">No open equity lots are in loss right now.</p>
      ) : (
        <>
          {/* Desktop table */}
          <div className="mt-2 hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-700/80 text-left text-xs text-slate-400">
                  <th className="py-1.5 pr-3 font-medium">Security</th>
                  {showOwner ? <th className="py-1.5 pr-3 font-medium">Owner</th> : null}
                  <th className="py-1.5 pr-3 font-medium">Loss kind</th>
                  <th className="py-1.5 pr-3 font-medium">Bought</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Unrealized loss</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Est. tax value</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((c) => (
                  <tr
                    key={`${c.group_key}|${c.buyTxnId}|${c.buyDate}`}
                    className="border-b border-slate-800/80 hover:bg-slate-800/40"
                  >
                    <td className="py-2.5 pr-3 text-gray-100">{c.name}</td>
                    {showOwner ? (
                      <td className="py-2.5 pr-3">
                        <span className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${ownerBadgeCls(c.portfolio_owner)}`}>
                          {ownerLabel(c.portfolio_owner)}
                        </span>
                      </td>
                    ) : null}
                    <td className="py-2.5 pr-3">
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-xs font-semibold ${
                          c.kind === 'stcl' ? 'bg-blue-500/10 text-blue-300' : 'bg-slate-700/60 text-slate-300'
                        }`}
                      >
                        {c.kind.toUpperCase()}
                      </span>
                      {c.isWastedLtcl ? (
                        <span
                          title="Offsets already-exempt LTCG first — no net tax saved unless taxable LTCG > ₹1.25L"
                          className="ml-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-xs font-semibold text-amber-300"
                        >
                          ₹1.25L Trap
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2.5 pr-3 tabular text-slate-300">{c.buyDate}</td>
                    <td className="py-2.5 pr-3 text-right font-semibold tabular text-red-400">
                      {formatINRSigned(c.unrealizedLossMinor)}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular">
                      <span className="font-semibold text-emerald-400">{formatINR(c.estTaxValueMinor)}</span>
                      {c.isWastedLtcl ? (
                        <span className="mt-0.5 block text-xs text-amber-400">
                          Wasted unless taxable LTCG &gt; ₹1.25L
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Mobile cards */}
          <div className="mt-2 space-y-2 md:hidden">
            {candidates.map((c) => (
              <div
                key={`${c.group_key}|${c.buyTxnId}|${c.buyDate}`}
                className="rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-3"
              >
                <p className="text-sm font-semibold text-gray-100">
                  {c.name}
                  {showOwner ? (
                    <span className={`ml-2 rounded-full px-1.5 py-0.5 text-xs font-semibold ${ownerBadgeCls(c.portfolio_owner)}`}>
                      {ownerLabel(c.portfolio_owner)}
                    </span>
                  ) : null}
                  <span
                    className={`ml-2 rounded-full px-1.5 py-0.5 text-xs font-semibold ${
                      c.kind === 'stcl' ? 'bg-blue-500/10 text-blue-300' : 'bg-slate-700/60 text-slate-300'
                    }`}
                  >
                    {c.kind.toUpperCase()}
                  </span>
                </p>
                <p className="mt-1 text-xs tabular text-slate-400">
                  Bought {c.buyDate} · {fmtUnits(c.units)} units
                </p>
                <p className="mt-1 text-sm tabular">
                  <span className="font-semibold text-red-400">{formatINRSigned(c.unrealizedLossMinor)}</span>{' '}
                  <span className="text-slate-400">loss · tax value</span>{' '}
                  <span className="font-semibold text-emerald-400">{formatINR(c.estTaxValueMinor)}</span>
                </p>
                {c.isWastedLtcl ? (
                  <p className="mt-1 rounded-md bg-amber-500/10 px-2 py-1 text-xs font-semibold text-amber-300">
                    ₹1.25L Trap — offsets already-exempt LTCG first; no net tax saved unless taxable
                    LTCG &gt; ₹1.25L
                  </p>
                ) : null}
                {c.exitLoadWarning ? <p className="mt-0.5 text-xs text-amber-400">{c.exitLoadWarning}</p> : null}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}