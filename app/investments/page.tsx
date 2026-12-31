'use client';

import { Suspense, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import AppShell from '@/components/AppShell';
import AssetClassCards from '@/components/investments/AssetClassCards';
import InvestmentsToolbar from '@/components/investments/InvestmentsToolbar';
import PortfolioSection from '@/components/investments/PortfolioSection';
import type { PortfolioSectionHandle } from '@/components/investments/PortfolioSection';
import PortfolioSummaryHero from '@/components/investments/PortfolioSummaryHero';
import FutureSimulator from '@/components/reports/FutureSimulator';
import WealthTrajectory from '@/components/investments/WealthTrajectory';

/**
 * Investments overview. `?owner=` (default 'all' = Family) is read here and
 * threaded into AssetClassCards, WealthTrajectory and FutureSimulator; PortfolioSection reads
 * and rewrites the same param on scope switch, so the whole body lives inside
 * a <Suspense> boundary (useSearchParams + Next 16 static prerendering).
 *
 * The action toolbar (InvestmentsToolbar) sits at the very top of the body —
 * above PortfolioSummaryHero — matching the top-of-page rhythm of
 * /investments/benchmark and /reports.
 */
export default function Investments() {
  return (
    <AppShell wide title="Investments" subtitle="Cost-basis balance history & accounts">
      <Suspense fallback={<p className="text-sm text-gray-400">Loading portfolio…</p>}>
        <InvestmentsBody />
      </Suspense>
    </AppShell>
  );
}

function InvestmentsBody() {
  const params = useSearchParams();
  const owner = params.get('owner') ?? 'all';

  // The top toolbar drives PortfolioSection through its imperative handle:
  // reload the numbers after a price refresh / dividend sync, and open the
  // hidden upload picker ("+ Add"). The Details ▾ in-place expand toggle lives
  // inside PortfolioSection's bottom pill row (client-side state there — no
  // page-level wiring).
  const portfolioRef = useRef<PortfolioSectionHandle>(null);

  return (
    <div className="space-y-6">
      <InvestmentsToolbar
        owner={owner}
        onAddPortfolio={() => portfolioRef.current?.openAddPortfolio()}
        onReload={() => portfolioRef.current?.reload()}
      />
      <PortfolioSummaryHero owner={owner} />
      <AssetClassCards owner={owner} />
      <PortfolioSection ref={portfolioRef} />
      <WealthTrajectory owner={owner} />
      <FutureSimulator owner={owner} />
    </div>
  );
}