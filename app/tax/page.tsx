'use client';

import { Suspense } from 'react';
import AppShell from '@/components/AppShell';
import TaxHarvesterBrowser from '@/components/investments/TaxHarvesterBrowser';

/**
 * Read-only capital-gains / tax-harvesting page (top-level /tax; the old
 * /investments/tax URL redirects here preserving its query string). Data
 * fetching lives inside TaxHarvesterBrowser (mirrors HoldingsBrowser:
 * paginated fetchAll for holdings + transactions). useSearchParams() inside
 * the browser is wrapped in <Suspense> so Next 16 static prerendering stays
 * clean. Initial owner selection comes from ?owner=.
 */
export default function TaxPage() {
  return (
    <AppShell wide title="Investments Tax" subtitle="FIFO capital-gains estimate & ₹1.25L LTCG harvesting">
      <Suspense fallback={<p className="text-sm text-gray-400">Loading tax view…</p>}>
        <TaxHarvesterBrowser />
      </Suspense>
    </AppShell>
  );
}