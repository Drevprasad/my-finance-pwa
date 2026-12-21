'use client';

import { ownerLabel } from '@/lib/investments/owners';
import { formatINR } from '@/lib/money';
import { LTCG_EXEMPTION_MINOR, type FamilyTotals, type OwnerTaxSummary } from '@/lib/investments/taxEngine';

/** One owner row for the combined summary table. `summary` is null when the
 *  owner has no realized gains / carried losses this FY (full headroom). */
export interface SummaryRow {
  owner: string;
  summary: OwnerTaxSummary | null;
}

interface Props {
  rows: SummaryRow[];
  /** 'all' = Family view (renders the bold Family Total footer row). */
  activeOwner: string;
  onSelectOwner: (owner: string) => void;
  familyTotals: FamilyTotals | null;
}

const TH = 'pb-2 pr-3 text-xs font-medium text-slate-400';
const TD = 'py-2.5 pr-3 text-sm';

function nums(r: SummaryRow) {
  const used = r.summary?.ltcgExemptionUsedMinor ?? 0;
  const headroom = r.summary?.ltcgHeadroomMinor ?? LTCG_EXEMPTION_MINOR;
  const pct = Math.min(100, Math.max(0, (used / LTCG_EXEMPTION_MINOR) * 100));
  return {
    used,
    headroom,
    pct,
    maxSell: r.summary?.harvestableProceedsMinor ?? 0,
    taxWithCess: r.summary?.estimatedTaxWithCessMinor ?? 0,
    netSaved: r.summary?.netHarvestBenefitMinor ?? 0,
    grossSaved: r.summary?.estTaxSavedWithCessMinor ?? 0,
    friction: r.summary?.harvestableFrictionMinor ?? 0,
  };
}

function bar(pct: number, exhausted: boolean) {
  return (
    <div
      className="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-slate-800"
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={`h-full rounded-full ${exhausted ? 'bg-amber-400' : 'bg-blue-500'}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/**
 * Combined owner/family tax summary: per-PAN ₹1.25L LTCG usage, headroom,
 * tax-free sell capacity, current tax and net harvest benefit. Clicking a row
 * (or card) drills into that owner; the bold Family Total footer appears in
 * the Family view.
 */
export default function TaxSummaryTable({ rows, activeOwner, onSelectOwner, familyTotals }: Props) {
  if (rows.length === 0) return null;
  const isFamily = activeOwner === 'all';
  const familyUsed = rows.reduce((s, r) => s + (r.summary?.ltcgExemptionUsedMinor ?? 0), 0);

  return (
    <section className="space-y-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
        Tax summary — per PAN{isFamily ? ' + family total' : ''}
      </h2>

      {/* Desktop table */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-700/80 text-left">
              <th className={TH}>Account (PAN)</th>
              <th className={TH}>LTCG Used / ₹1.25L</th>
              <th className={`${TH} text-right`}>Headroom Left</th>
              <th className={`${TH} text-right`}>Est. Max Tax-Free Sell (₹)</th>
              <th className={`${TH} text-right`}>Current Tax (incl. 4% cess)</th>
              <th className={`${TH} text-right`}>Est. Net Tax Saved</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const n = nums(r);
              const active = activeOwner === r.owner;
              return (
                <tr
                  key={r.owner}
                  tabIndex={0}
                  aria-current={active ? 'true' : undefined}
                  onClick={() => onSelectOwner(r.owner)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectOwner(r.owner);
                    }
                  }}
                  className={`cursor-pointer border-b border-slate-800/80 hover:bg-slate-800/40 focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                    active ? 'bg-blue-500/10' : ''
                  }`}
                >
                  <td className={`${TD} font-semibold text-gray-100`}>{ownerLabel(r.owner)}</td>
                  <td className={TD}>
                    <span className="tabular text-slate-300">
                      <span className="font-semibold text-gray-100">{formatINR(n.used)}</span> / ₹1.25L
                    </span>
                    {bar(n.pct, n.headroom <= 0)}
                  </td>
                  <td className={`${TD} text-right font-semibold tabular ${n.headroom <= 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                    {formatINR(n.headroom)}
                  </td>
                  <td className={`${TD} text-right tabular text-gray-100`}>{formatINR(n.maxSell)}</td>
                  <td className={`${TD} text-right tabular text-gray-100`}>{formatINR(n.taxWithCess)}</td>
                  <td className={`${TD} text-right tabular`}>
                    <span className="font-semibold text-emerald-400">{formatINR(n.netSaved)}</span>
                    {n.netSaved > 0 && n.friction > 0 ? (
                      <span className="block text-xs text-slate-500">
                        {formatINR(n.grossSaved)} saved − {formatINR(n.friction)} friction
                      </span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
          {isFamily && familyTotals ? (
            <tfoot>
              <tr className="border-t border-slate-700/80 font-bold text-gray-100">
                <td className={`${TD} font-bold`}>Family Total</td>
                <td className={`${TD} tabular`}>{formatINR(familyUsed)} / ₹1.25L×PANs</td>
                <td className={`${TD} text-right tabular`}>{formatINR(familyTotals.totalLtcgHeadroomMinor)}</td>
                <td className={`${TD} text-right tabular`}>{formatINR(familyTotals.harvestableProceedsMinor)}</td>
                <td className={`${TD} text-right tabular`}>{formatINR(familyTotals.estimatedTaxWithCessMinor)}</td>
                <td className={`${TD} text-right tabular text-emerald-400`}>{formatINR(familyTotals.netHarvestBenefitMinor)}</td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>

      {/* Mobile compact cards */}
      <div className="space-y-2 md:hidden">
        {rows.map((r) => {
          const n = nums(r);
          const active = activeOwner === r.owner;
          return (
            <button
              key={r.owner}
              type="button"
              aria-current={active ? 'true' : undefined}
              onClick={() => onSelectOwner(r.owner)}
              className={`block w-full cursor-pointer rounded-xl border bg-slate-900/80 px-4 py-3 text-left focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                active ? 'border-blue-500/60' : 'border-slate-700/80'
              }`}
            >
              <p className="text-sm font-semibold text-gray-100">{ownerLabel(r.owner)}</p>
              <p className="mt-1 text-xs tabular text-slate-400">
                LTCG used {formatINR(n.used)} / ₹1.25L · headroom{' '}
                <span className={n.headroom <= 0 ? 'font-semibold text-amber-400' : 'font-semibold text-emerald-400'}>
                  {formatINR(n.headroom)}
                </span>
              </p>
              {bar(n.pct, n.headroom <= 0)}
              <p className="mt-1.5 text-xs tabular text-slate-400">
                Tax-free sell {formatINR(n.maxSell)} · tax {formatINR(n.taxWithCess)} ·{' '}
                <span className="font-semibold text-emerald-400">save {formatINR(n.netSaved)}</span>
                {n.netSaved > 0 && n.friction > 0 ? (
                  <span className="block text-slate-500">
                    {formatINR(n.grossSaved)} saved − {formatINR(n.friction)} friction
                  </span>
                ) : null}
              </p>
            </button>
          );
        })}
      </div>
    </section>
  );
}