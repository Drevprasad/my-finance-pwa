'use client';

import { Suspense } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import HoldingsBrowser from '@/components/investments/HoldingsBrowser';
import { btn } from '@/components/ui';

/**
 * Dedicated read-only holdings page. useSearchParams() inside
 * HoldingsBrowser is wrapped in <Suspense> so Next 16 static prerendering
 * stays clean. Owner / asset initial selection comes from ?owner= / ?asset=.
 */
export default function InvestmentHoldingsPage() {
  return (
    <AppShell wide title="Investment Holdings" subtitle="Stored Value Research holdings by owner">
      <div className="mb-4">
        <Link
          href="/investments"
          className={btn('neutral', 'focus:outline-none focus:ring-2 focus:ring-blue-400/60')}
        >
          ← Back to Investments
        </Link>
      </div>
      <Suspense fallback={<p className="text-sm text-gray-400">Loading holdings…</p>}>
        <HoldingsBrowser />
      </Suspense>
    </AppShell>
  );
}