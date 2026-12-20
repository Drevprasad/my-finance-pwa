'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import AppShell from '@/components/AppShell';
import InvestmentsPanel from '@/components/InvestmentsPanel';
import PortfolioSection from '@/components/investments/PortfolioSection';
import FutureSimulator from '@/components/reports/FutureSimulator';
import WealthTrajectory from '@/components/reports/WealthTrajectory';
import { Banner } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import type { InvestmentTrend } from '@/lib/types';

export default function Investments() {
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
    <AppShell wide title="Investments" subtitle="Cost-basis balance history & accounts">
      {err ? <div className="mb-4"><Banner kind="error">{err}</Banner></div> : null}
      <div className="space-y-6">
        <PortfolioSection />
        <WealthTrajectory />
        <InvestmentsPanel trend={trend} />
        <FutureSimulator />
      </div>
    </AppShell>
  );
}
