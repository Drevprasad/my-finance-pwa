'use client';

import Link from 'next/link';

export type InvestmentsSection = 'overview' | 'holdings' | 'transactions';

const SEG_ACTIVE = 'bg-blue-600 text-white';
const SEG_IDLE = 'bg-gray-800 text-gray-300 hover:text-white';

/**
 * Unified segmented navigation across the three investment views:
 * Overview (/investments) | Holdings (N) (/investments/holdings) |
 * Transactions (N) (/investments/transactions). The active route is marked
 * with `aria-current="page"`; `?owner=` is preserved when a specific
 * portfolio owner is active. Counts render only when supplied.
 */
export default function InvestmentsSubNav({
  active,
  owner = 'all',
  holdingsCount,
  txnCount,
}: {
  active: InvestmentsSection;
  /** Selected portfolio owner; 'all' (default) carries no query param. */
  owner?: string;
  /** Scoped holdings count — rendered when provided. */
  holdingsCount?: number;
  /** Scoped transaction count — rendered when provided. */
  txnCount?: number;
}) {
  const ownerQuery = owner === 'all' ? '' : `?owner=${encodeURIComponent(owner)}`;
  const items: { key: InvestmentsSection; href: string; label: string; count?: number }[] = [
    { key: 'overview', href: '/investments', label: 'Overview' },
    { key: 'holdings', href: `/investments/holdings${ownerQuery}`, label: 'Holdings', count: holdingsCount },
    { key: 'transactions', href: `/investments/transactions${ownerQuery}`, label: 'Transactions', count: txnCount },
  ];

  return (
    <nav role="group" aria-label="Investment sections" className="flex flex-wrap gap-2">
      {items.map((item) => (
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
    </nav>
  );
}