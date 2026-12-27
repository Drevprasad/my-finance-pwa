'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import AppShell from '@/components/AppShell';
import AssetClassCards from '@/components/investments/AssetClassCards';
import PortfolioSection from '@/components/investments/PortfolioSection';
import PortfolioSummaryHero from '@/components/investments/PortfolioSummaryHero';
import FutureSimulator from '@/components/reports/FutureSimulator';
import WealthTrajectory from '@/components/investments/WealthTrajectory';

/**
 * Investments overview. `?owner=` (default 'all' = Family) is read here and
 * threaded into AssetClassCards, WealthTrajectory and FutureSimulator; PortfolioSection reads
 * and rewrites the same param on scope switch, so the whole body lives inside
 * a <Suspense> boundary (useSearchParams + Next 16 static prerendering).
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

  return (
    <div className="space-y-6">
      <PortfolioSummaryHero owner={owner} />
      <AssetClassCards owner={owner} />
      <PortfolioSection />
      <WealthTrajectory owner={owner} />
      <FutureSimulator owner={owner} />
    </div>
  );
}