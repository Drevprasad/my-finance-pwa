'use client';

import Link from 'next/link';
import { ownerLabel } from '@/lib/investments/owners';

export type InvestmentsSection =
  | 'overview'
  | 'holdings'
  | 'transactions'
  | 'tax'
  | 'benchmark'
  | 'import';

const SEG_ACTIVE = 'bg-blue-600 text-white';
const SEG_IDLE = 'bg-gray-800 text-gray-300 hover:text-white';

/**
 * Compact single-bar header for the investment views.
 * Left: `← Overview` ghost link to /investments plus, ONLY when `owners` and
 * `onOwnerChange` are supplied, a quiet owner dropdown (Family + each owner)
 * styled in dark slate. Right: a 3-option segment switch —
 * Holdings (N) | Transactions (N) | Tax | Benchmark | Import — preserving
 * BOTH `?owner=` and `?asset=` so flipping between views stays scoped to the
 * same card + asset class.
 * Counts render only when supplied. `?owner=` is dropped for 'all' (Family).
 */
export default function InvestmentsSubNav({
  active,
  owner = 'all',
  holdingsCount,
  txnCount,
  owners,
  onOwnerChange,
  activeAsset,
}: {
  active: InvestmentsSection;
  /** Selected portfolio owner; 'all' (default) carries no query param. */
  owner?: string;
  /** Scoped holdings count — rendered when provided. */
  holdingsCount?: number;
  /** Scoped transaction count — rendered when provided. */
  txnCount?: number;
  /** Optional owner list; renders the quiet dropdown when provided with a handler. */
  owners?: string[];
  /** Optional owner-change handler (URL sync lives in the caller). */
  onOwnerChange?: (owner: string) => void;
  /** Optional asset class; preserved as ?asset= on the segment links. */
  activeAsset?: string;
}) {
  const qs = new URLSearchParams();
  if (owner !== 'all') qs.set('owner', owner);
  if (activeAsset) qs.set('asset', activeAsset);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';

  const segments: {
    key: InvestmentsSection;
    href: string;
    label: string;
    count?: number;
  }[] = [
    {
      key: 'holdings',
      href: `/investments/holdings${suffix}`,
      label: 'Holdings',
      count: holdingsCount,
    },
    {
      key: 'transactions',
      href: `/investments/transactions${suffix}`,
      label: 'Transactions',
      count: txnCount,
    },
    {
      key: 'tax',
      href: `/tax${suffix}`,
      label: 'Tax',
    },
    {
      key: 'benchmark',
      href: `/investments/benchmark${suffix}`,
      label: 'Benchmark',
    },
    {
      key: 'import',
      href: `/investments/import${suffix}`,
      label: 'Import',
    },
  ];

  return (
    <nav
      aria-label="Investment sections"
      className="flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href="/investments"
          aria-current={active === 'overview' ? 'page' : undefined}
          className="inline-flex min-h-10 items-center rounded-lg px-2.5 text-sm text-slate-300 hover:text-white transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60"
        >
          ← Overview
        </Link>
        {owners !== undefined && onOwnerChange !== undefined ? (
          <>
            <span className="h-6 w-px bg-slate-700" aria-hidden="true" />
            <label className="sr-only" htmlFor="investments-owner-select">
              Portfolio owner
            </label>
            <select
              id="investments-owner-select"
              value={owner}
              onChange={(e) => onOwnerChange(e.target.value)}
              className="min-h-10 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
            >
              <option value="all">Family</option>
              {owners.map((o) => (
                <option key={o} value={o}>{ownerLabel(o)}</option>
              ))}
            </select>
          </>
        ) : null}
      </div>

      <div role="group" aria-label="Investments view" className="flex flex-wrap gap-2">
        {segments.map((item) => (
          <Link
            key={item.key}
            href={item.href}
            aria-current={active === item.key ? 'page' : undefined}
            className={`inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
              active === item.key ? SEG_ACTIVE : SEG_IDLE
            }`}
          >
            {item.label}
            {item.count !== undefined ? ` (${item.count})` : ''}
          </Link>
        ))}
      </div>
    </nav>
  );
}