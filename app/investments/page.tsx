'use client';

import { Suspense, useCallback, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import AppShell from '@/components/AppShell';
import AssetClassCards from '@/components/investments/AssetClassCards';
import FdSummaryCard from '@/components/investments/FdSummaryCard';
import InvestmentsStatusStrip from '@/components/investments/InvestmentsStatusStrip';
import type { PortfolioSyncInfo } from '@/components/investments/InvestmentsStatusStrip';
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
 * /investments/benchmark and /reports. Directly beneath it, the slim status
 * strip (InvestmentsStatusStrip) carries the Holdings / History freshness
 * pills — moved out of the Accounts card so zero chrome sits between the
 * toolbar and the Hero. The compact Fixed Deposits summary card
 * (FdSummaryCard) mounts directly below AssetClassCards in the same visual
 * language; it shares the ?owner= scope and broadcasts FD_CHANGED_EVENT so the
 * Hero and family cards refresh with it. The full FD table lives on
 * /investments/holdings?tab=fd (linked from the card footer). FD advice PDFs
 * picked through the "+ Add" upload are diverted by PortfolioSection /
 * HoldingsUpload into this card's add modal (Import FD PDF(s) tab) via the
 * `fdPdfFiles` queue below.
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
  // reload the numbers after a price refresh / dividend sync, open the hidden
  // upload picker ("+ Add"), and trigger the status strip's amber upload
  // pills. The Details ▾ in-place expand toggle lives in the Accounts card
  // header (client-side state there — no page-level wiring).
  const portfolioRef = useRef<PortfolioSectionHandle>(null);

  // Bumped on every reload trigger (price refresh / dividend sync) so the
  // self-fetching sections (PortfolioSummaryHero, AssetClassCards) re-fetch
  // fresh investment_holdings rows immediately — they used to fetch once on
  // mount only, leaving stale Current Value / 1D Change until a route change.
  // PortfolioSection (FamilyAccountCards) reloads through its imperative
  // handle instead.
  const [pricesReloadKey, setPricesReloadKey] = useState(0);
  const handleReload = useCallback(() => {
    setPricesReloadKey((k) => k + 1);
    portfolioRef.current?.reload();
  }, []);

  // Freshness facts PortfolioSection reports up (onSyncChange) for the slim
  // status strip between the toolbar and the hero. null until it has loaded —
  // the strip then renders nothing (hydration-safe; no empty row above the
  // Hero).
  const [syncInfo, setSyncInfo] = useState<PortfolioSyncInfo | null>(null);
  const handleSyncChange = useCallback((info: PortfolioSyncInfo) => {
    setSyncInfo(info);
  }, []);

  // FD advice PDFs diverted from the "+ Add" upload (HoldingsUpload smart
  // routing): queued into FdSummaryCard's add modal (Import FD PDF(s)
  // tab); cleared when that modal closes so the same files can be re-routed.
  const [fdPdfFiles, setFdPdfFiles] = useState<File[] | null>(null);
  const handleFdPdfFiles = useCallback((files: File[]) => {
    setFdPdfFiles(files);
  }, []);
  const handleExternalFdFilesHandled = useCallback(() => {
    setFdPdfFiles(null);
  }, []);

  return (
    <div className="space-y-6">
      <InvestmentsToolbar
        owner={owner}
        onAddPortfolio={() => portfolioRef.current?.openAddPortfolio()}
        onReload={handleReload}
      />
      <InvestmentsStatusStrip
        sync={syncInfo}
        onUploadHoldings={() => portfolioRef.current?.openHoldingsPicker()}
        onUploadHistory={() => portfolioRef.current?.openHistoryUpload()}
      />
      <PortfolioSummaryHero owner={owner} refreshKey={pricesReloadKey} />
      <AssetClassCards owner={owner} refreshKey={pricesReloadKey} />
      <FdSummaryCard
        owner={owner}
        refreshKey={pricesReloadKey}
        externalFdFiles={fdPdfFiles}
        onExternalFdFilesHandled={handleExternalFdFilesHandled}
      />
      <PortfolioSection
        ref={portfolioRef}
        onSyncChange={handleSyncChange}
        onFdPdfFiles={handleFdPdfFiles}
      />
      <WealthTrajectory owner={owner} />
      <FutureSimulator owner={owner} />
    </div>
  );
}