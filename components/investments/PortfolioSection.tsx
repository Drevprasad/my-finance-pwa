'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Banner, Card, CardTitle } from '@/components/ui';
import FamilyAccountCards from '@/components/investments/FamilyAccountCards';
import HoldingsUpload from '@/components/investments/HoldingsUpload';
import LivePricesButton from '@/components/investments/LivePricesButton';
import MemberFilterBanner from '@/components/investments/MemberFilterBanner';
import SyncDividendsButton from '@/components/investments/SyncDividendsButton';
import { formatRefreshDateTime, useLastManualRefreshAt } from '@/lib/investments/formatRefreshTime';
import { getSupabase } from '@/lib/supabase';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from '@/lib/investments/types';

const PILL_CLS =
  'inline-flex min-h-10 items-center gap-2 rounded-full border border-slate-700/80 bg-slate-900/80 px-3 text-xs';
// Quick links to the Tax & Benchmark pages in the Overview header: same dark
// slate pill language as the sync pills, 48px tap target, focus ring per
// docs/DESIGN_MASTER.md.
const QUICK_LINK_CLS =
  'inline-flex min-h-10 items-center rounded-lg border border-slate-700/80 bg-slate-900/80 px-3 text-sm font-semibold text-gray-200 transition-colors hover:border-slate-600 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60';
// Compact header buttons (Tweak #2): "+ Add" and the Details/Compact toggle.
// Same pill language as the quick links; 48px tap target, focus ring per
// docs/DESIGN_MASTER.md.
const HEADER_BTN_CLS =
  'inline-flex min-h-10 cursor-pointer items-center rounded-lg border border-slate-700/80 bg-slate-900/80 px-3 text-sm font-semibold text-gray-200 transition-colors hover:border-slate-600 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** YYYY-MM-DD → "18 Dec 2026" (locale-independent, no Date parsing needed). */
function fmtAsOf(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

interface OwnerSyncStats {
  holdingsLatest: string | null;
  txnCount: number;
  txnLatest: string | null;
}

/**
 * Live Investments block on /investments: owner discovery from BOTH
 * investment_holdings and investment_transactions (so owners who only have a
 * saved Transaction History still appear as family cards) + the
 * FamilyAccountCards multi-select. The full
 * holdings table now lives on the dedicated /investments/holdings page
 * (linked from the toolbar and from each summary card). Transactions browsing
 * lives on /investments/transactions. Existing panels (WealthTrajectory /
 * InvestmentsPanel / FutureSimulator) stay untouched.
 *
 * Owner selection on the Overview is the FamilyAccountCards multi-select
 * (empty selection = All Family); the standalone PortfolioSwitcher component
 * was removed as dead code — it was no longer rendered anywhere.
 *
 * The selected scope is URL-synced through `?owner=` (default 'all' = Family)
 * so Overview, Holdings and Transactions stay in sync; the component is mounted
 * inside a <Suspense> boundary on the page (useSearchParams + Next 16
 * static prerendering).
 *
 * Owner scoping is symmetric: 'all' (Family) aggregates every owner, an
 * individual shows only that owner. Family XIRR is one XIRR over the COMBINED
 * cash flows (all owners' transactions + one combined terminal live market
 * value from all owners' priced holdings) — never an average of per-owner
 * XIRRs; lib/investments/xirr.ts aggregateXirrMinor already builds exactly
 * that single combined flow set.
 */
export default function PortfolioSection() {
  const router = useRouter();
  const params = useSearchParams();
  const [owners, setOwners] = useState<string[]>([]);
  const [holdings, setHoldings] = useState<InvestmentHoldingRow[] | null>(null);
  const [txns, setTxns] = useState<InvestmentTransactionRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [owner, setOwnerState] = useState(() => params.get('owner') ?? 'all');
  const req = useRef(0);
  // URL sync: switching scope rewrites ?owner= (dropped for 'all' = Family) so
  // InvestmentsSubNav links carry the same scope on the other two routes.
  const setOwner = useCallback(
    (next: string) => {
      setOwnerState(next);
      const qs = new URLSearchParams(params);
      if (next === 'all') qs.delete('owner');
      else qs.set('owner', next);
      const s = qs.toString();
      router.replace(s ? `?${s}` : '/investments', { scroll: false });
    },
    [router, params],
  );
  // Multi-select family members for the Overview summary metrics. An EMPTY set
  // means All Family. Clicking a member card toggles that owner; the footer
  // Holdings / Txns pills still navigate on their own. The URL `?owner=` is
  // synced from the selection: exactly one member scopes the sub-nav / panels
  // to that owner, otherwise (empty or 2+) the scope stays Family.
  const [selectedOwners, setSelectedOwners] = useState<Set<string>>(new Set());
  const syncScopeFromSelection = useCallback(
    (set: Set<string>) => {
      setOwner(set.size === 1 ? Array.from(set)[0] : 'all');
    },
    [setOwner],
  );
  const toggleOwner = useCallback(
    (o: string) => {
      const next = new Set(selectedOwners);
      if (next.has(o)) next.delete(o);
      else next.add(o);
      setSelectedOwners(next);
      syncScopeFromSelection(next);
    },
    [selectedOwners, syncScopeFromSelection],
  );
  const resetToFamily = useCallback(() => {
    setSelectedOwners(new Set());
    syncScopeFromSelection(new Set());
  }, [syncScopeFromSelection]);
  // Tweak #2: compact tiles by default; "Details ▾" in the header expands the
  // full cards (footer links + Upload buttons). In-memory only — no URL sync,
  // no persistence (collapsed on every visit).
  const [expanded, setExpanded] = useState(false);
  // Held so the amber "Missing (click to upload)" status pills can trigger
  // the hidden file picker inside HoldingsUpload.
  const openPickerRef = useRef<(() => void) | null>(null);
  const registerOpen = useCallback((open: () => void) => {
    openPickerRef.current = open;
  }, []);

  // Tweak #2: the "Refreshed …" caption lives at the right end of the bottom
  // sync pill bar instead of the header, keeping the header single-line on
  // 13–14" screens. Post-mount only (SSR snapshot null → hydration-safe); the
  // module-level listeners in formatRefreshTime keep it live in this tab.
  const lastRefreshedAt = useLastManualRefreshAt();
  const refreshedCaption = formatRefreshDateTime(lastRefreshedAt);

  const loadAll = useCallback(async () => {
    const my = ++req.current;
    const db = getSupabase();
    // PostgREST caps every response at 1000 rows (Supabase default), so a
    // plain `.select('*')` silently truncates large tables — the oldest 1000
    // transactions excluded all 2026 rows, which made the Nps card report
    // "History · Missing" despite the nps_cra rows existing. Page through
    // until a short page proves we have everything.
    const PAGE = 1000;
    const fetchAll = async <T,>(table: string, order: string): Promise<{ rows: T[]; error: string | null }> => {
      const rows: T[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db
          .from(table)
          .select('*')
          .order(order)
          .range(from, from + PAGE - 1);
        if (error) return { rows, error: error.message };
        const page = (data as T[]) ?? [];
        rows.push(...page);
        if (page.length < PAGE) return { rows, error: null };
      }
    };
    // `select('*')` deliberately keeps every column, including `prev_close_minor`
    // (needed by computeDayChange for the Overview 1-Day change).
    const [holdingsRes, txnsRes] = await Promise.all([
      fetchAll<InvestmentHoldingRow>('investment_holdings', 'name'),
      fetchAll<InvestmentTransactionRow>('investment_transactions', 'txn_date'),
    ]);
    if (my !== req.current) return;
    setLoadError(holdingsRes.error ?? txnsRes.error ?? null);
    const hRows = holdingsRes.rows.map((r) => ({
      ...r,
      units: Number(r.units),
    }));
    setHoldings(hRows);
    setTxns(txnsRes.rows);

    const ownerSet = new Set<string>();
    for (const r of hRows) ownerSet.add(r.portfolio_owner);
    for (const r of txnsRes.rows) ownerSet.add(r.portfolio_owner);
    setOwners(Array.from(ownerSet).sort());
  }, []);

  // Part 6B: the family portfolio cards drive the SAME HoldingsUpload instance
  // in a controlled way. `uploadTarget` is the owner slug the upload was opened
  // from (null = "+ Add Portfolio", which pre-selects nothing), `uploadOpen`
  // toggles the hidden picker on the false -> true edge, and `fromAddRef`
  // remembers whether the flow came from "+ Add Portfolio" so a newly created
  // portfolio can be auto-selected on success.
  const [uploadTarget, setUploadTarget] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const fromAddRef = useRef(false);

  const openUpload = useCallback((target: string | null) => {
    fromAddRef.current = target === null;
    setUploadTarget(target);
    // Reset then re-open so every click produces a false -> true edge.
    setUploadOpen(false);
    window.setTimeout(() => setUploadOpen(true), 0);
  }, []);

  const closeUpload = useCallback(() => {
    setUploadOpen(false);
    setUploadTarget(null);
    fromAddRef.current = false;
  }, []);

  const handleImportSuccess = useCallback(
    (confirmedOwner: string) => {
      const openedFromAdd = fromAddRef.current;
      closeUpload();
      if (openedFromAdd) setOwner(confirmedOwner);
      void loadAll();
    },
    [closeUpload, loadAll, setOwner],
  );

  useEffect(() => {
    void (async () => {
      await loadAll();
    })();
  }, [loadAll]);

  const loading = holdings === null || txns === null;

  // Summary scope for the Overview: the selected family members, or everyone
  // when the selection is empty. Independent of the `?owner=` URL scope above,
  // which only drives the sync pills, the broker bridge and the live refresh.
  const selectionActive = selectedOwners.size > 0;
  const summaryHoldings =
    holdings === null || !selectionActive
      ? (holdings ?? [])
      : holdings.filter((r) => selectedOwners.has(r.portfolio_owner));

  // Per-owner sync stats: latest holdings as-of date + txn count/latest date.
  const ownerStats: Record<string, OwnerSyncStats> = {};
  const statOf = (o: string): OwnerSyncStats =>
    (ownerStats[o] ??= { holdingsLatest: null, txnCount: 0, txnLatest: null });
  for (const r of holdings ?? []) {
    const s = statOf(r.portfolio_owner);
    const d = r.holdings_as_of_date;
    if (d !== null && (s.holdingsLatest === null || d > s.holdingsLatest)) s.holdingsLatest = d;
  }
  for (const t of txns ?? []) {
    const s = statOf(t.portfolio_owner);
    s.txnCount += 1;
    if (s.txnLatest === null || t.txn_date > s.txnLatest) s.txnLatest = t.txn_date;
  }
  // Selected owner: that owner's stats; All: aggregate across every owner.
  const sync: OwnerSyncStats =
    owner === 'all'
      ? Object.values(ownerStats).reduce(
          (acc, s) => ({
            holdingsLatest:
              s.holdingsLatest !== null &&
              (acc.holdingsLatest === null || s.holdingsLatest > acc.holdingsLatest)
                ? s.holdingsLatest
                : acc.holdingsLatest,
            txnCount: acc.txnCount + s.txnCount,
            txnLatest:
              s.txnLatest !== null && (acc.txnLatest === null || s.txnLatest > acc.txnLatest)
                ? s.txnLatest
                : acc.txnLatest,
          }),
          { holdingsLatest: null, txnCount: 0, txnLatest: null },
        )
      : (ownerStats[owner] ?? { holdingsLatest: null, txnCount: 0, txnLatest: null });
  const holdingsMissing = sync.holdingsLatest === null;
  const historyMissing = sync.txnCount === 0;

  // Selected-scope facts for the Family cards: the footer Holdings pill count
  // (from the summary selection) and the NPS-only flag — true only when EVERY
  // holding in scope is `nps` (their statements are CRA .csv), which relabels
  // that owner's Upload button to "Upload .csv".
  const isNpsOnlyScope =
    summaryHoldings.length > 0 && summaryHoldings.every((r) => r.asset_class === 'nps');

  return (
    <Card>
      <CardTitle
        right={
          !loading && !loadError ? (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {/* Quick links carry the active ?owner= scope (dropped for
                  'all' = Family), matching the InvestmentsSubNav pattern. */}
              <Link href={`/investments/tax${owner === 'all' ? '' : `?owner=${encodeURIComponent(owner)}`}`} className={QUICK_LINK_CLS}>
                Tax
              </Link>
              <Link href={`/investments/benchmark${owner === 'all' ? '' : `?owner=${encodeURIComponent(owner)}`}`} className={QUICK_LINK_CLS}>
                Benchmark
              </Link>
              <LivePricesButton
                owner={owner}
                onDone={() => {
                  void loadAll();
                }}
                hideTimestamp
              />
              <SyncDividendsButton
                owner={owner}
                onDone={() => {
                  void loadAll();
                }}
              />
              {/* Tweak #2: "+ Add Portfolio" moved out of the card grid into
                  the header; Details/Compact toggles the Family strip between
                  compact tiles and full cards (in-memory, collapsed default). */}
              <button
                type="button"
                className={HEADER_BTN_CLS}
                onClick={() => openUpload(null)}
                title="Upload a Holdings Statement or Transaction History to add a portfolio"
                aria-label="Add portfolio"
              >
                + Add
              </button>
              <button
                type="button"
                className={HEADER_BTN_CLS}
                aria-expanded={expanded}
                aria-controls="family-cards-strip"
                onClick={() => setExpanded((v) => !v)}
                title={expanded ? 'Collapse to compact tiles' : 'Show full cards with Holdings / Txns links'}
              >
                {expanded ? 'Compact ▴' : 'Details ▾'}
              </button>
            </div>
          ) : null
        }
      >
        Live investments
      </CardTitle>
      <div className="space-y-4">
        {/* Family portfolio cards: compact tiles by default ("Details ▾" in
            the header expands the full cards); footers link straight to
            Holdings & Transactions; each owner's Upload button relabels to
            "Upload .csv" when that scope is all NPS. */}
        <FamilyAccountCards
          owners={owners}
          selectedOwners={selectedOwners}
          holdings={holdings ?? []}
          txns={txns ?? []}
          onToggleOwner={toggleOwner}
          onSelectFamily={resetToFamily}
          onUploadForOwner={(o) => openUpload(o)}
          expanded={expanded}
          hidden={loading || loadError !== null}
          holdingCount={summaryHoldings.length}
          isNpsOnly={isNpsOnlyScope}
        />
        {/* HoldingsUpload stays mounted in controlled mode so the card Upload
            buttons, the header "+ Add" and the sync pills still open it. Its
            redundant blue "Upload Statements" trigger row (the first row
            inside) is hidden via CSS. */}
        <div className="[&>div>div:first-child]:hidden">
          <HoldingsUpload
            registerOpen={registerOpen}
            existingOwners={owners}
            externalOpen={uploadOpen}
            externalTargetOwner={uploadTarget}
            onExternalClose={closeUpload}
            onImportSuccess={handleImportSuccess}
            onSaved={() => {
              void loadAll();
            }}
          />
        </div>
        {/* Sync status pills (live-price refresh moved into the header; the
            "Refreshed …" caption sits at the right end of this bar). */}
        <div className="flex flex-wrap items-center gap-3">
          {!loading && !loadError ? (
            <>
              {holdingsMissing ? (
              <button
                type="button"
                className={`${PILL_CLS} cursor-pointer border-amber-500/50 text-amber-400 transition-colors hover:bg-amber-500/10 focus:outline-none focus:ring-2 focus:ring-blue-400/60`}
                onClick={() => openPickerRef.current?.()}
              >
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                Holdings · Missing (click to upload)
              </button>
            ) : (
              <span className={`${PILL_CLS} text-gray-200`}>
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                Holdings · {fmtAsOf(sync.holdingsLatest ?? '')}
              </span>
            )}
            {historyMissing ? (
              <button
                type="button"
                className={`${PILL_CLS} cursor-pointer border-amber-500/50 text-amber-400 transition-colors hover:bg-amber-500/10 focus:outline-none focus:ring-2 focus:ring-blue-400/60`}
                onClick={() => openUpload(owner === 'all' ? null : owner)}
              >
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                History · Missing (click to upload)
              </button>
            ) : (
              <span className={`${PILL_CLS} text-gray-200`}>
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                History · {sync.txnCount} txns{sync.txnLatest !== null ? ` (last ${fmtAsOf(sync.txnLatest)})` : ''}
              </span>
            )}
            {refreshedCaption !== null ? (
              <span className={`${PILL_CLS} ml-auto text-slate-500`}>
                Refreshed <span className="tabular">{refreshedCaption}</span>
              </span>
            ) : null}
            </>
          ) : null}
        </div>

        {loadError ? (
          <Banner kind="error">{loadError}</Banner>
        ) : loading ? (
          <p className="text-sm text-gray-400">Loading portfolio…</p>
        ) : selectionActive ? (
          <MemberFilterBanner selectedOwners={selectedOwners} onReset={resetToFamily} />
        ) : null}
      </div>
    </Card>
  );
}