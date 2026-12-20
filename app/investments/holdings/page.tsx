'use client';

import { Suspense } from 'react';
import AppShell from '@/components/AppShell';
import HoldingsBrowser from '@/components/investments/HoldingsBrowser';

/**
 * Dedicated read-only holdings page. useSearchParams() inside
 * HoldingsBrowser is wrapped in <Suspense> so Next 16 static prerendering
 * stays clean. Owner / asset initial selection comes from ?owner= / ?asset=.
 * Section navigation lives in HoldingsBrowser (InvestmentsSubNav), which
 * replaces the old "← Back to Investments" link.
 */
export default function InvestmentHoldingsPage() {
  return (
    <AppShell wide title="Investment Holdings" subtitle="Stored Value Research holdings by owner">
      <Suspense fallback={<p className="text-sm text-gray-400">Loading holdings…</p>}>
        <HoldingsBrowser />
      </Suspense>
    </AppShell>
  );
}