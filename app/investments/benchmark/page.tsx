'use client';

import { Suspense } from 'react';
import AppShell from '@/components/AppShell';
import BenchmarkBrowser from '@/components/investments/BenchmarkBrowser';

/**
 * Benchmark & health-signals page: portfolio XIRR vs. index PME comparison
 * (Public Market Equivalent) + 8-check portfolio health panel. Data fetching
 * lives inside BenchmarkBrowser (mirrors TaxHarvesterBrowser: fetchAll for
 * holdings + transactions, ?owner= URL sync). useSearchParams() is wrapped in
 * <Suspense> so Next 16 static prerendering stays clean.
 */
export default function InvestmentBenchmarkPage() {
  return (
    <AppShell wide title="Investments Benchmark" subtitle="Portfolio XIRR vs. index benchmarks & portfolio health signals">
      <Suspense fallback={<p className="text-sm text-gray-400">Loading benchmark view…</p>}>
        <BenchmarkBrowser />
      </Suspense>
    </AppShell>
  );
}