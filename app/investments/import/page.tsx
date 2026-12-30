'use client';

import { Suspense } from 'react';
import AppShell from '@/components/AppShell';
import InvestmentImportWorkspace from '@/components/investments/InvestmentImportWorkspace';

/**
 * Investment import workspace (/investments/import). useSearchParams()
 * inside InvestmentImportWorkspace is wrapped in <Suspense> so Next 16
 * static prerendering stays clean (same pattern as
 * /investments/holdings and /investments/transactions). The ?owner= param
 * pre-selects the freshness owner filter pill.
 */
export default function InvestmentImportPage() {
  return (
    <AppShell
      wide
      title="Investment Imports"
      subtitle="Check cutoff dates and load Zerodha, Groww MF, NPS, or Value Research files"
    >
      <Suspense fallback={<p className="text-sm text-gray-400">Loading import workspace…</p>}>
        <InvestmentImportWorkspace />
      </Suspense>
    </AppShell>
  );
}