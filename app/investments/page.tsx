'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import AppShell from '@/components/AppShell';
import InvestmentsPanel from '@/components/InvestmentsPanel';
import AssetClassCards from '@/components/investments/AssetClassCards';
import PortfolioSection from '@/components/investments/PortfolioSection';
import PortfolioSummaryHero from '@/components/investments/PortfolioSummaryHero';
import FutureSimulator from '@/components/reports/FutureSimulator';
import WealthTrajectory from '@/components/investments/WealthTrajectory';
import { Banner } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import type { InvestmentTrend } from '@/lib/types';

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
  const [trend, setTrend] = useState<InvestmentTrend | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const req = useRef(0);

  // All-time, all accounts: investment_trend's arguments all default to NULL.
  // InvestmentsPanel renders its own loading / empty states from `trend`.
  const load = useCallback(async () => {
    const my = ++req.current;
    const db = supabase();
    const { data, error } = await db.rpc('investment_trend', {});
    if (my !== req.current) return;
    setErr(error?.message ?? null);
    setTrend((data as InvestmentTrend) ?? null);
  }, []);
  useEffect(() => { void load(); }, [load]);

  return (
    <div className="space-y-6">
      {err ? <div className="mb-4"><Banner kind="error">{err}</Banner></div> : null}
      <PortfolioSummaryHero owner={owner} />
      <AssetClassCards owner={owner} />
      <PortfolioSection />
      <WealthTrajectory owner={owner} />
      <InvestmentsPanel trend={trend} />
      <FutureSimulator owner={owner} />
    </div>
  );
}