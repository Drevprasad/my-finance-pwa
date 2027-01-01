'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Banner, btn } from '@/components/ui';
import HoldingsUpload from '@/components/investments/HoldingsUpload';
import FdPdfImportPanel from '@/components/investments/FdPdfImportPanel';
import RecentInvestmentImports from '@/components/investments/RecentInvestmentImports';
import { getSupabase } from '@/lib/supabase';
import { useToday } from '@/lib/use-today';
import { formatINRSigned } from '@/lib/money';
import { ownerLabel } from '@/lib/investments/owners';
import type { VrTxnType } from '@/lib/investments/types';
import {
  buildInvestmentFreshnessCards,
  fetchInvestmentFreshnessData,
  type InvestmentFreshnessData,
} from '@/lib/investments/importFreshness';

/** Same staleness threshold as the /import account panel (14) scaled to
 *  statements: over 30 days without an import => amber warning. */
const STALE_DAYS = 30;

const SEG_ACTIVE = 'bg-blue-600 text-white';
const SEG_IDLE = 'bg-gray-800 text-gray-300 hover:text-white';

/** Compact type labels for the cutoff table (TransactionsTable convention).
 *  NOTE: SIP instalments are stored as txn_type 'buy' (Groww parser maps
 *  PURCHASE|SIP -> 'buy', lib/investments/growwMfParser.ts:141), so they
 *  badge as 'Buy' — the DB row cannot distinguish them without new columns. */
const TYPE_BADGE: Record<VrTxnType, string> = {
  buy: 'Buy',
  sell: 'Sell',
  bonus: 'Bonus',
  split: 'Split',
  dividend: 'Div',
  switch: 'Switch',
  demerger_in: 'Dem. In',
  demerger_out: 'Dem. Out',
  expense: 'Expense',
};

type TypeGroup = 'buy' | 'sell' | 'dividend' | 'other';

function typeGroup(t: VrTxnType): TypeGroup {
  return t === 'buy' || t === 'sell' || t === 'dividend' ? t : 'other';
}

/** Semantic colour mirrored from TransactionsTable PILL_CLS: outflows red,
 *  inflows emerald, corporate actions amber. */
const PILL_CLS: Record<TypeGroup, string> = {
  buy: 'border-red-800 bg-red-950/50 text-red-300',
  sell: 'border-emerald-800 bg-emerald-950/40 text-emerald-300',
  dividend: 'border-emerald-800 bg-emerald-950/40 text-emerald-300',
  other: 'border-amber-800 bg-amber-950/40 text-amber-300',
};

/** Source codes written by the importers — same labels/badges as
 *  RecentInvestmentImports (kept local; that file does not export them). */
const SOURCE_LABEL: Record<string, string> = {
  zerodha: 'Zerodha',
  groww_mf: 'Groww MF',
  nps_cra: 'NPS',
  value_research: 'Value Research',
};

const SOURCE_BADGE: Record<string, string> = {
  zerodha: 'border-sky-700/60 bg-sky-950/40 text-sky-300',
  groww_mf: 'border-emerald-700/60 bg-emerald-950/40 text-emerald-300',
  nps_cra: 'border-violet-700/60 bg-violet-950/40 text-violet-300',
  value_research: 'border-amber-700/60 bg-amber-950/40 text-amber-300',
};

/** Age caption mirroring ImportReferencePanel's ageLabel: 'Today' for
 *  same-day, 'Nd ago' otherwise, raw date pre-mount, muted 'No imports yet'. */
function ageLabel(daysAgo: number | null, lastTxnDate: string | null): string {
  if (!lastTxnDate) return 'No imports yet';
  if (daysAgo === null) return lastTxnDate;
  if (daysAgo <= 0) return 'Today';
  return `${daysAgo}d ago`;
}

/**
 * Phase B — /investments/import freshness & cutoff workspace.
 *
 * Mirrors the /import account-first flow (components/csv-import/
 * ImportReferencePanel.tsx) for investment statements: an owner filter pill
 * strip (?owner= synced), a left "Portfolio freshness" card list built by
 * buildInvestmentFreshnessCards, a right column with the shared
 * HoldingsUpload (pre-targeted at the selected card's portfolio_owner) above
 * a "Last imported records" cutoff table, and the full-width
 * RecentInvestmentImports undo panel at the bottom.
 *
 * The dropped-file flow feeds HoldingsUpload's hidden file input via a
 * DataTransfer + native change dispatch (HoldingsUpload has no file-injection
 * prop); if the input is unreachable it falls back to opening the picker.
 */
export default function InvestmentImportWorkspace() {
  const router = useRouter();
  const params = useSearchParams();
  const today = useToday(); // null until mounted — never produced during render
  const [ownerState, setOwnerState] = useState(() => params.get('owner') ?? 'all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [fresh, setFresh] = useState<InvestmentFreshnessData | null>(null);
  /** Controlled open for the card's Import button (reset-then-open yields a
   *  false -> true edge even after a cancelled native file dialog). */
  const [uploadOpen, setUploadOpen] = useState(false);
  /** Import-type toggle: the holdings/transactions importer or the dedicated
   *  FD advice (PDF) upload flow. Local state — not a URL param. */
  const [importTab, setImportTab] = useState<'holdings' | 'fd'>('holdings');
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);
  const req = useRef(0);
  const copyTimer = useRef<number | null>(null);
  const uploadWrapRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const my = ++req.current;
    try {
      const db = getSupabase();
      const { data } = await db.auth.getUser();
      const userId = data.user?.id;
      if (!userId) {
        if (my === req.current) setFresh(null);
        return;
      }
      const res = await fetchInvestmentFreshnessData(db, userId);
      if (my !== req.current) return;
      setFresh(res);
    } catch {
      // Offline / RLS … must not break the page — keep the last data.
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  // Clear the "Copied" pill timer on unmount.
  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const cards = useMemo(
    () =>
      fresh && today
        ? buildInvestmentFreshnessCards(fresh.txns, fresh.holdings, today)
        : [],
    [fresh, today],
  );

  const owners = useMemo(
    () => Array.from(new Set(cards.map((c) => c.owner))).sort(),
    [cards],
  );

  const visibleCards = ownerState === 'all' ? cards : cards.filter((c) => c.owner === ownerState);

  // Derive, don't set: fall back to the first visible card so the right
  // column always has a target once any card exists.
  const activeCard =
    visibleCards.find((c) => c.key === selectedKey) ?? visibleCards[0] ?? null;

  // URL sync: switching scope rewrites ?owner= (dropped for 'all' = Family),
  // preserving other params, so the sub-nav links stay scoped. `scroll:
  // false` never jumps the page.
  const setOwner = useCallback(
    (next: string) => {
      setOwnerState(next);
      const qs = new URLSearchParams(params);
      if (next === 'all') qs.delete('owner');
      else qs.set('owner', next);
      const s = qs.toString();
      router.replace(s ? `/investments/import?${s}` : '/investments/import', {
        scroll: false,
      });
    },
    [router, params],
  );

  const openUpload = useCallback(() => {
    setUploadOpen(false);
    window.setTimeout(() => setUploadOpen(true), 0);
  }, []);

  /** Feed dropped files straight into HoldingsUpload's hidden input
   *  (React picks up the native change event); fall back to the picker.
   *  ALL dropped files go in as one DataTransfer — the input has
   *  `multiple`, so a multi-file drop stages the whole batch. */
  const feedFileToUpload = useCallback(
    (files: File[]) => {
      const input = uploadWrapRef.current?.querySelector<HTMLInputElement>(
        'input[type="file"]',
      );
      if (!input) {
        openUpload();
        return;
      }
      try {
        const dt = new DataTransfer();
        for (const f of files) dt.items.add(f);
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      } catch {
        openUpload();
      }
    },
    [openUpload],
  );

  const copySuggested = useCallback(() => {
    const d = activeCard?.suggestedFromDate;
    if (!d) return;
    try {
      void navigator.clipboard
        ?.writeText(d)
        .then(() => {
          setCopied(true);
          if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
          copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
        })
        .catch(() => {
          // Clipboard denied / insecure context — the date stays readable.
        });
    } catch {
      // navigator.clipboard unavailable — no-op, the pill still shows the date.
    }
  }, [activeCard]);

  const loading = fresh === null || today === null;
  const error = fresh?.error ?? null;

  return (
    <div className="flex w-full flex-col gap-4">
      {/* ── Owner filter pill strip (?owner= synced) ── */}
      <div role="group" aria-label="Filter by portfolio owner" className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={ownerState === 'all'}
          onClick={() => setOwner('all')}
          className={`inline-flex min-h-10 cursor-pointer items-center rounded-lg px-3 text-sm font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
            ownerState === 'all' ? SEG_ACTIVE : SEG_IDLE
          }`}
        >
          All
        </button>
        {owners.map((o) => (
          <button
            key={o}
            type="button"
            aria-pressed={ownerState === o}
            onClick={() => setOwner(o)}
            className={`inline-flex min-h-10 cursor-pointer items-center rounded-lg px-3 text-sm font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
              ownerState === o ? SEG_ACTIVE : SEG_IDLE
            }`}
          >
            {ownerLabel(o)}
          </button>
        ))}
      </div>

      {/* ── Import-type toggle: holdings/transactions vs FD advice PDFs ── */}
      <div role="group" aria-label="Import type" className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={importTab === 'holdings'}
          onClick={() => setImportTab('holdings')}
          className={`inline-flex min-h-10 cursor-pointer items-center rounded-lg px-3 text-sm font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
            importTab === 'holdings' ? SEG_ACTIVE : SEG_IDLE
          }`}
        >
          Holdings / Transactions
        </button>
        <button
          type="button"
          aria-pressed={importTab === 'fd'}
          onClick={() => setImportTab('fd')}
          className={`inline-flex min-h-10 cursor-pointer items-center rounded-lg px-3 text-sm font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
            importTab === 'fd' ? SEG_ACTIVE : SEG_IDLE
          }`}
        >
          FD Advice (PDF)
        </button>
      </div>

      {error ? <Banner kind="error">{error}</Banner> : null}

      {importTab === 'fd' ? (
        /* ── FD advice PDF flow — dedicated upload workspace; the owner pill
            strip above still drives the ?owner= prefill for new rows. ── */
        <FdPdfImportPanel
          knownOwners={owners}
          defaultOwner={ownerState !== 'all' ? ownerState : null}
          onImported={() => void load()}
        />
      ) : (
        <>
      {/* ── 2-column grid — exact mirror of the /import reference grid ── */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* ── Portfolio freshness (left) ── */}
        <section className="surface-panel p-4 lg:col-span-5" aria-label="Portfolio freshness">
          <h3 className="text-sm sm:text-base font-semibold text-gray-100">
            Portfolio freshness
          </h3>
          <p className="mt-0.5 text-xs text-gray-400">
            Last import date per portfolio and asset class — click a card to
            preview its records, set it as the import target, then choose or
            drop the statement.
          </p>
          {loading ? (
            <div className="mt-3 flex flex-col gap-2" aria-hidden="true">
              {Array.from({ length: 3 }, (_, i) => (
                <div key={i} className="h-11 animate-pulse rounded-lg bg-gray-800/70" />
              ))}
            </div>
          ) : visibleCards.length === 0 ? (
            <p className="mt-3 text-xs text-slate-400">
              {ownerState === 'all'
                ? 'No investment portfolios yet — upload a statement to get started.'
                : `No ${ownerLabel(ownerState)} portfolios yet.`}
            </p>
          ) : (
            <div className="mt-3 flex flex-col gap-2">
              {visibleCards.map((card) => {
                const active = activeCard !== null && card.key === activeCard.key;
                return (
                  <div
                    key={card.key}
                    onDragOver={
                      active
                        ? (e) => {
                            e.preventDefault();
                            setDragging(true);
                          }
                        : undefined
                    }
                    onDragLeave={active ? () => setDragging(false) : undefined}
                    onDrop={
                      active
                        ? (e) => {
                            e.preventDefault();
                            setDragging(false);
                            const files = Array.from(e.dataTransfer.files ?? []);
                            if (files.length > 0) feedFileToUpload(files);
                          }
                        : undefined
                    }
                    className={`rounded-lg border transition-colors ${
                      active
                        ? 'border-blue-400/70 bg-blue-950/40'
                        : 'border-gray-700 bg-gray-900/50 hover:border-gray-600'
                    } ${dragging && active ? 'border-emerald-400 bg-emerald-950/20' : ''}`}
                  >
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedKey(card.key)}
                      className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/70"
                    >
                      <span className="min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="block truncate text-sm font-medium text-gray-100">
                            {card.title}
                          </span>
                          <span className="shrink-0 rounded-full border border-gray-700 bg-gray-800/70 px-2 py-0.5 text-[11px] text-gray-300">
                            {card.ownerLabel}
                          </span>
                        </span>
                        <span className="mt-0.5 block text-xs text-gray-400 tabular">
                          {card.holdingCount} holdings · {card.txnCount} txns
                        </span>
                        {card.isStale ? (
                          <span className="block text-xs text-amber-400">
                            Stale — over {STALE_DAYS} days without an import
                          </span>
                        ) : null}
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-0.5">
                        <span
                          className={`text-xs ${card.isStale ? 'text-amber-400' : 'text-gray-400'}`}
                        >
                          {ageLabel(card.daysAgo, card.lastTxnDate)}
                        </span>
                        {card.lastTxnDate ? (
                          <span className="text-xs text-gray-400 tabular">
                            {card.lastTxnDate}
                          </span>
                        ) : null}
                      </span>
                    </button>
                    {active ? (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-blue-400/30 px-3 py-2">
                        <button
                          type="button"
                          onClick={openUpload}
                          className={btn('primary', 'text-xs')}
                        >
                          Import CSV / Excel
                        </button>
                        <span className="text-xs text-gray-400">
                          {dragging
                            ? 'Release to stage the statements'
                            : '…or drop one or more files on this card'}
                        </span>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* ── Upload box + Last imported records (right) ── */}
        <section className="surface-panel p-4 lg:col-span-7">
          {/* HoldingsUpload pre-targeted at the selected card's owner. The
              embedded Recent Imports <details> is hidden here — the
              full-width panel below replaces it with freshness refresh. */}
          <div ref={uploadWrapRef} className="[&>details]:hidden">
            <HoldingsUpload
              existingOwners={owners}
              externalOpen={uploadOpen}
              externalTargetOwner={activeCard?.owner ?? null}
              onExternalClose={() => setUploadOpen(false)}
              onSaved={() => void load()}
            />
          </div>

          <h3 className="mt-4 text-sm sm:text-base font-semibold text-gray-100">
            Last imported records
          </h3>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="text-xs text-gray-400">
              {activeCard
                ? `${activeCard.ownerLabel} · ${activeCard.title} — latest 7 records — check the cutoff row before exporting`
                : 'Select a portfolio card to preview its records.'}
            </p>
            {activeCard?.suggestedFromDate ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full border border-gray-700 bg-gray-800/70 px-2.5 py-0.5 text-[11px] text-gray-300">
                  Suggested export from:{' '}
                  <span className="font-semibold text-gray-100 tabular">
                    {activeCard.suggestedFromDate}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={copySuggested}
                  className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
                    copied
                      ? 'border-emerald-700/60 bg-emerald-950/40 text-emerald-300'
                      : 'border-gray-600 bg-gray-800/60 text-gray-300 hover:bg-gray-700'
                  }`}
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </span>
            ) : null}
          </div>
          {loading ? (
            <div className="mt-3 flex flex-col gap-2" aria-hidden="true">
              {Array.from({ length: 5 }, (_, i) => (
                <div key={i} className="h-4 animate-pulse rounded bg-gray-800/70" />
              ))}
            </div>
          ) : !activeCard ? (
            <p className="mt-3 text-xs text-slate-400">
              No portfolio selected — upload a statement above to get started.
            </p>
          ) : activeCard.recentRecords.length === 0 ? (
            <p className="mt-3 text-xs text-slate-400">
              No imported transactions yet for this portfolio.
            </p>
          ) : (
            <div className="overflow-x-auto">
            <table className="mt-3 w-full text-sm">
              <thead>
                <tr className="border-b border-gray-800 text-left text-xs text-gray-400">
                  <th className="py-1.5 pr-2 font-medium">Date</th>
                  <th className="py-1.5 pr-2 font-medium">Instrument</th>
                  <th className="py-1.5 pr-2 font-medium">Type</th>
                  <th className="py-1.5 pr-2 text-right font-medium">Units</th>
                  <th className="py-1.5 pr-2 text-right font-medium">Amount</th>
                  <th className="py-1.5 font-medium">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800/60">
                {activeCard.recentRecords.map((r) => (
                  <tr key={r.id} className="text-gray-200">
                    <td className="py-1.5 pr-2 text-gray-300 tabular">{r.txn_date}</td>
                    <td className="py-1.5 pr-2">
                      <span
                        className="block max-w-[16ch] truncate sm:max-w-[24ch]"
                        title={r.instrument_name ?? undefined}
                      >
                        {r.instrument_name ?? '—'}
                      </span>
                    </td>
                    <td className="py-1.5 pr-2">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-xs ${PILL_CLS[typeGroup(r.txn_type)]}`}
                      >
                        {TYPE_BADGE[r.txn_type]}
                      </span>
                    </td>
                    <td className="py-1.5 pr-2 text-right text-gray-300 tabular">
                      {r.units !== null ? r.units : '—'}
                    </td>
                    <td
                      className={`py-1.5 pr-2 text-right tabular ${
                        r.amount_minor >= 0 ? 'text-emerald-400' : 'text-gray-200'
                      }`}
                    >
                      {formatINRSigned(r.amount_minor)}
                    </td>
                    <td className="py-1.5">
                      <span
                        className={`inline-flex rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${
                          SOURCE_BADGE[r.source] ?? 'border-gray-700 bg-gray-800 text-gray-300'
                        }`}
                      >
                        {SOURCE_LABEL[r.source] ?? r.source}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </section>
      </div>

      {/* ── Bottom full-width panel: last 5 imports + 1-click batch undo.
          Undo refreshes the freshness cards + cutoff table via load(). ── */}
      <RecentInvestmentImports onSaved={() => void load()} />
        </>
      )}
    </div>
  );
}