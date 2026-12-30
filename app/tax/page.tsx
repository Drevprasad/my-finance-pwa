'use client';

import { Suspense, useCallback, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import AppShell from '@/components/AppShell';
import ItrHandbookView from '@/components/tax/ItrHandbookView';
import SalaryProfileForm from '@/components/tax/SalaryProfileForm';
import TaxForecastView from '@/components/tax/TaxForecastView';
import TaxHarvesterBrowser from '@/components/investments/TaxHarvesterBrowser';
import { Banner, Card, CardTitle } from '@/components/ui';
import { ownerLabel } from '@/lib/investments/owners';
import { getFyDaysRemaining, getIndianFY } from '@/lib/investments/taxEngine';
import { useToday } from '@/lib/use-today';

/** Individual PAN holders offered in the Salary tab prompt (ITR-2 is per-PAN). */
const PAN_OWNERS = ['dattprasad', 'ashokrao', 'mandakini'] as const;

const TABS = [
  { id: 'forecast', label: 'Forecast & Regime' },
  { id: 'salary', label: 'Salary & Other Income' },
  { id: 'cg', label: 'Capital Gains & Harvesting' },
  { id: 'handbook', label: 'ITR-2 Handbook' },
] as const;
type TabId = (typeof TABS)[number]['id'];
/** Clean default: the existing harvester stays the landing tab (no ?tab= needed). */
const DEFAULT_TAB: TabId = 'cg';
const TAB_IDS: readonly string[] = TABS.map((t) => t.id);

function parseTab(raw: string | null): TabId {
  return TAB_IDS.includes(raw ?? '') ? (raw as TabId) : DEFAULT_TAB;
}

const selectCls =
  'min-h-10 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/**
 * Tax hub: four accessible tabs (URL-synced ?tab=) sharing one Owner + FY
 * scope bar. Forecast & Regime renders the Phase 2C TaxForecastView (regime
 * comparison + tax-saver suggestions); Salary & Other Income edits the
 * tax_profiles row via SalaryProfileForm; Capital Gains hosts the existing
 * TaxHarvesterBrowser unchanged (controlled scope props only — with no props
 * it behaves exactly as before); ITR-2 Handbook renders the Phase 4B filing
 * pack (ItrHandbookView). The tab strip hides on print so the handbook's
 * Print / Save PDF Pack outputs a clean document.
 */
function TaxHub() {
  const router = useRouter();
  const params = useSearchParams();
  const today = useToday();

  const [tab, setTabState] = useState<TabId>(() => parseTab(params.get('tab')));
  const [owner, setOwnerState] = useState<string>(() => params.get('owner') ?? 'all');
  const [fy, setFyState] = useState<string | null>(() => params.get('fy'));

  // Current FY is date-derived → post-mount only (useToday is null on SSR).
  const currentFy = today !== null ? getIndianFY(today) : null;
  const effectiveFy = fy ?? currentFy ?? '';

  // FY options: three years back through next year, centred on the current FY.
  const fyOptions = useMemo(() => {
    if (currentFy === null) return [];
    const start = Number(currentFy.slice(3, 7));
    const out: string[] = [];
    for (let y = start - 3; y <= start + 1; y += 1) {
      out.push(`FY ${y}-${String((y + 1) % 100).padStart(2, '0')}`);
    }
    return out;
  }, [currentFy]);

  /** Single writer for the three scope params (?tab= dropped at default,
   *  ?owner= dropped for Family, ?fy= dropped when it equals the current FY). */
  const pushParams = useCallback(
    (next: { tab?: TabId; owner?: string; fy?: string }) => {
      const nextTab = next.tab ?? tab;
      const nextOwner = next.owner ?? owner;
      const nextFy = next.fy ?? fy;
      const qs = new URLSearchParams(params);
      if (nextTab === DEFAULT_TAB) qs.delete('tab');
      else qs.set('tab', nextTab);
      if (nextOwner === 'all') qs.delete('owner');
      else qs.set('owner', nextOwner);
      if (nextFy !== null && currentFy !== null && nextFy !== currentFy) qs.set('fy', nextFy);
      else qs.delete('fy');
      const s = qs.toString();
      router.replace(s ? `?${s}` : '/tax', { scroll: false });
      if (next.tab !== undefined) setTabState(next.tab);
      if (next.owner !== undefined) setOwnerState(nextOwner);
      if (next.fy !== undefined) setFyState(nextFy);
    },
    [params, router, tab, owner, fy, currentFy],
  );

  const setTab = useCallback((t: TabId) => pushParams({ tab: t }), [pushParams]);
  const setOwner = useCallback((o: string) => pushParams({ owner: o }), [pushParams]);
  const setFy = useCallback((f: string) => pushParams({ fy: f }), [pushParams]);

  const daysLeft =
    today !== null && effectiveFy !== '' ? getFyDaysRemaining(effectiveFy, today) : 0;

  return (
    <div className="space-y-4">
      {/* Shared scope bar: Owner + FY apply to all tabs (print header already
          carries Owner / FY / AY, so the controls are hidden in the PDF pack) */}
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <label className="sr-only" htmlFor="tax-hub-owner-select">Owner</label>
        <select
          id="tax-hub-owner-select"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
          className={`${selectCls} cursor-pointer`}
        >
          <option value="all">{ownerLabel('all')}</option>
          {PAN_OWNERS.map((o) => (
            <option key={o} value={o}>{ownerLabel(o)}</option>
          ))}
        </select>
        <label className="sr-only" htmlFor="tax-hub-fy-select">Financial year</label>
        <select
          id="tax-hub-fy-select"
          value={effectiveFy}
          onChange={(e) => setFy(e.target.value)}
          disabled={fyOptions.length === 0}
          className={`${selectCls} cursor-pointer`}
        >
          {fyOptions.map((f) => (
            <option key={f} value={f}>{f}</option>
          ))}
        </select>
        {/* Single countdown for every tab: TaxHarvesterBrowser suppresses its
            own pill when hub-embedded (controlled props), so no duplication. */}
        {daysLeft > 0 && (
          <span
            className={`rounded-full border px-2.5 py-1 text-xs tabular ${
              daysLeft <= 30
                ? 'border-amber-500/40 bg-amber-500/10 font-semibold text-amber-300'
                : 'border-slate-700/80 bg-slate-900/80 text-slate-400'
            }`}
          >
            {daysLeft} days left in {effectiveFy}
          </span>
        )}
      </div>

      {/* Accessible tablist (aria-selected; panels wired via aria-controls) */}
      <div role="tablist" aria-label="Tax hub sections" className="flex flex-wrap gap-1 border-b border-slate-800 print:hidden">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tax-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`tax-panel-${t.id}`}
            onClick={() => setTab(t.id)}
            className={`-mb-px cursor-pointer rounded-t-lg border-b-2 px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
              tab === t.id
                ? 'border-blue-400 bg-slate-900/60 text-gray-100'
                : 'border-transparent text-slate-400 hover:text-gray-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Active panel */}
      <div role="tabpanel" id={`tax-panel-${tab}`} aria-labelledby={`tax-tab-${tab}`}>
        {tab === 'forecast' && (
          <TaxForecastView owner={owner} fy={effectiveFy} onGoToTab={setTab} />
        )}
        {tab === 'salary' &&
          (owner === 'all' ? (
            <Card>
              <CardTitle>Pick an individual PAN</CardTitle>
              <Banner kind="info">
                ITR-2 is filed per PAN, so a salary profile belongs to one person — Family
                aggregates everyone. Choose whose profile to open:
                <span className="mt-2 flex flex-wrap gap-2">
                  {PAN_OWNERS.map((o) => (
                    <button
                      key={o}
                      type="button"
                      onClick={() => setOwner(o)}
                      className="cursor-pointer rounded-md border border-slate-700/80 bg-slate-900/80 px-3 py-1.5 text-sm font-semibold text-blue-300 hover:text-blue-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
                    >
                      {ownerLabel(o)}
                    </button>
                  ))}
                </span>
              </Banner>
            </Card>
          ) : (
            <SalaryProfileForm owner={owner} fy={effectiveFy} />
          ))}
        {tab === 'cg' && (
          <TaxHarvesterBrowser
            owner={owner}
            fy={effectiveFy !== '' ? effectiveFy : undefined}
            onOwnerChange={setOwner}
            onFyChange={setFy}
          />
        )}
        {tab === 'handbook' && (
          <ItrHandbookView owner={owner} fy={effectiveFy} onPickOwner={setOwner} />
        )}
      </div>
    </div>
  );
}

export default function TaxPage() {
  return (
    <AppShell wide title="Tax Hub" subtitle="Regime forecast · salary & other income · capital-gains harvesting">
      <Suspense fallback={<p className="text-sm text-gray-400">Loading tax view…</p>}>
        <TaxHub />
      </Suspense>
    </AppShell>
  );
}