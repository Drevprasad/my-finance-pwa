'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { btn } from '@/components/ui';
import { formatINR } from '@/lib/money';
import { useToday } from '@/lib/use-today';
import { ownerLabel } from '@/lib/investments/owners';
import { getSupabase } from '@/lib/supabase';
import {
  FD_CHANGED_EVENT,
  computeFdValuation,
  fdPeriodicInterestMinor,
  normaliseFixedDepositRow,
  sumActiveFdValuations,
  type FixedDeposit,
  type PayoutMode,
} from '@/lib/investments/fd';
import FixedDepositModal, { type FdModalMode } from '@/components/investments/FixedDepositModal';

/**
 * Native Family Fixed Deposits panel on /investments Overview, mounted
 * full-width directly below AssetClassCards (app/investments/page.tsx).
 *
 * Data: `public.fixed_deposits` (migration 20270101_fixed_deposits.sql),
 * owner-only RLS, fetched straight from the client like the rest of the
 * /investments panels — zero SQL functions. FDs never touch transactions /
 * postings / investment_holdings, so pooled XIRR, the 1D change and the tax
 * engine stay untouched (locked decisions 2–3).
 *
 * Scope: respects the page's `?owner=` filter — 'all' (Family) shows an Owner
 * column and every slug; an individual owner filters rows to that slug.
 *
 * Totals: header Principal / Current Value / Accrued Interest sum ACTIVE FDs
 * only (matured/closed are history; overdue-maturity actives still count).
 * Accrual maths is pure in lib/investments/fd.ts (quarterly compounding for
 * cumulative; payout modes value = principal with an informational periodic
 * estimate).
 *
 * Refresh: every successful save/close re-fetches this panel AND dispatches
 * FD_CHANGED_EVENT on window, so PortfolioSummaryHero and FamilyAccountCards
 * (siblings mounted at different levels) update without a page reload.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const PAYOUT_SHORT: Record<PayoutMode, string> = {
  cumulative: 'Cumulative',
  monthly: 'Monthly payout',
  quarterly: 'Quarterly payout',
  annual: 'Annual payout',
};

// Full PayoutMode record so the table cell can index without a narrowing
// cast — the `periodic !== null` guard already excludes cumulative rows.
const PERIOD_LABEL: Record<PayoutMode, string> = {
  cumulative: 'year',
  monthly: 'month',
  quarterly: 'quarter',
  annual: 'year',
};

/** "12 Jan 2027" — compact, locale-independent (no Date parsing). */
function fmtDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

/** Subtle header toggle (house SUBTLE_TOGGLE_CLS pattern). */
const TOGGLE_CLS =
  'inline-flex min-h-10 cursor-pointer items-center rounded-lg px-2 text-xs text-slate-500 transition-colors hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** Compact action button in the table (text, monochrome, hover recolors). */
const ACTION_CLS =
  'min-h-8 cursor-pointer rounded-md px-2 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** Loading skeleton sized to the final layout (animate-pulse, no spinner).
 *  `embedded` drops the panel's own surface shell — used when the panel is
 *  rendered inside another Card (HoldingsBrowser's Fixed Deposits tab). */
function PanelSkeleton({ embedded = false }: { embedded?: boolean }) {
  return (
    <div
      className={embedded ? undefined : 'surface-panel rounded-2xl p-4'}
      aria-busy="true"
      aria-label="Loading fixed deposits"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="h-5 w-44 animate-pulse rounded bg-slate-800" />
        <div className="h-10 w-24 animate-pulse rounded-lg bg-slate-800" />
      </div>
      <div className="mt-4 space-y-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-11 animate-pulse rounded-lg bg-slate-800/60" />
        ))}
      </div>
    </div>
  );
}

interface ModalState {
  mode: FdModalMode;
  fd?: FixedDeposit | null;
}

export default function FixedDepositsPanel({
  owner = 'all',
  embedded = false,
  externalFdFiles = null,
  onExternalFdFilesHandled,
}: {
  owner?: string;
  /** Render without the panel's own surface-panel shell (for hosting inside
   *  another Card, e.g. the HoldingsBrowser "Fixed Deposits" tab). */
  embedded?: boolean;
  /** FD advice PDFs pre-loaded into the add modal's Import FD PDF(s) tab —
   *  the /investments "+ Add" upload smart-routes FD advice PDFs here. */
  externalFdFiles?: File[] | null;
  /** Called when a modal opened from `externalFdFiles` closes, so the parent
   *  can clear its queue. */
  onExternalFdFilesHandled?: () => void;
}) {
  const today = useToday(); // null until mounted; accrual/badges stay '—' then
  const [fds, setFds] = useState<FixedDeposit[] | null>(null);
  // Owner-dropdown discovery: individual slugs from investment_holdings
  // (best-effort, merged with FD owners in `knownOwners` below).
  const [holdingOwners, setHoldingOwners] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Retry bumps this key so the fetch effect re-runs without a full page
  // refresh; the banner stays up while retrying (no flash of empty state).
  const [reloadKey, setReloadKey] = useState(0);
  const [showClosed, setShowClosed] = useState(false);
  const [modal, setModal] = useState<ModalState | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const db = getSupabase();
      const [fdRes, holdingRes] = await Promise.all([
        db.from('fixed_deposits').select('*').order('start_date', { ascending: false }),
        // Owner-dropdown discovery — best-effort: a failed holdings fetch
        // leaves FD-only owners (the '+ New owner…' option covers the rest)
        // and never fails the panel.
        db.from('investment_holdings').select('portfolio_owner'),
      ]);
      if (cancelled) return;
      if (fdRes.error) {
        setError(fdRes.error.message);
        return;
      }
      setFds(((fdRes.data ?? []) as Record<string, unknown>[]).map(normaliseFixedDepositRow));
      setHoldingOwners(
        Array.from(
          new Set(
            ((holdingRes.data ?? []) as { portfolio_owner: string | null }[])
              .map((r) => String(r.portfolio_owner ?? '').trim().toLowerCase())
              .filter((o) => o !== ''),
          ),
        ),
      );
      setError(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  // Owner scope — client-side filter on portfolio_owner, same rule as the
  // hero / class cards. 'all' (Family) keeps every row and shows Owner.
  const scoped = useMemo(() => {
    const rows = fds ?? [];
    return owner === 'all' ? rows : rows.filter((r) => r.portfolio_owner === owner);
  }, [fds, owner]);

  const activeFd = useMemo(() => scoped.filter((r) => r.status === 'active'), [scoped]);
  const closedCount = useMemo(() => scoped.filter((r) => r.status === 'closed').length, [scoped]);
  const visible = useMemo(
    () => (showClosed ? scoped : scoped.filter((r) => r.status !== 'closed')),
    [scoped, showClosed],
  );

  // Owner-dropdown options — individual slugs discovered from investment
  // holdings + existing FD rows, sorted; 'all' / 'family' / 'nps' are never
  // selectable (locked decision 4: FDs belong to individual members).
  const knownOwners = useMemo(() => {
    const set = new Set<string>();
    for (const o of holdingOwners) set.add(o);
    for (const r of fds ?? []) set.add(String(r.portfolio_owner).trim().toLowerCase());
    return Array.from(set)
      .filter((o) => o !== '' && o !== 'all' && o !== 'family' && o !== 'nps')
      .sort();
  }, [holdingOwners, fds]);

  // Header totals — ACTIVE FDs only (locked decision 2). Principal is
  // date-independent; value/accrual need `today` (null until mounted).
  const principalTotal = activeFd.reduce((a, r) => a + r.principal_minor, 0);
  const fdTotals = today !== null ? sumActiveFdValuations(activeFd, today) : null;

  /** Save/close from the modal: close it, tell the siblings, re-fetch. */
  const handleSaved = useCallback(() => {
    setModal(null);
    window.dispatchEvent(new Event(FD_CHANGED_EVENT));
    setReloadKey((k) => k + 1);
  }, []);

  if (error !== null) {
    return (
      <div className="surface-panel rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-rose-300">
            Could not load fixed deposits. Check your connection and retry.
          </p>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="min-h-10 cursor-pointer rounded-md border border-rose-700/60 bg-rose-900/40 px-3 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-800/50 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (fds === null) return <PanelSkeleton embedded={embedded} />;

  return (
    <section
      className={embedded ? undefined : 'surface-panel rounded-2xl p-4'}
      aria-label="Fixed deposits"
    >
      {/* Header: title + active count + totals on the left, controls right. */}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-gray-100 sm:text-base">Fixed Deposits</h2>
            <span className="rounded-full border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-xs font-semibold tabular text-slate-400">
              {activeFd.length} active
            </span>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
            <div>
              <p className="text-xs text-slate-400">Principal</p>
              <p className="text-base font-bold tabular text-gray-100">{formatINR(principalTotal)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Current Value</p>
              <p className="text-base font-bold tabular text-gray-100">
                {fdTotals !== null ? formatINR(fdTotals.currentMinor) : '—'}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Accrued Interest</p>
              <p className="text-base font-bold tabular text-emerald-400">
                {fdTotals !== null ? formatINR(fdTotals.accruedMinor) : '—'}
              </p>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {closedCount > 0 ? (
            <button
              type="button"
              aria-pressed={showClosed}
              onClick={() => setShowClosed((v) => !v)}
              className={TOGGLE_CLS}
            >
              {showClosed ? 'Hide closed' : 'Show closed'}
            </button>
          ) : null}
          <button
            type="button"
            className={btn('primary')}
            onClick={() => setModal({ mode: 'add' })}
          >
            + Add FD
          </button>
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="mt-3 rounded-lg border border-dashed border-slate-700/80 p-6 text-center">
          <p className="text-sm text-gray-400">
            {owner === 'all'
              ? 'No fixed deposits yet.'
              : `No fixed deposits for ${ownerLabel(owner)} yet.`}
          </p>
          <button
            type="button"
            className={btn('primary', 'mt-3')}
            onClick={() => setModal({ mode: 'add' })}
          >
            + Add FD
          </button>
        </div>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-400">
                {owner === 'all' ? (
                  <th scope="col" className="pb-2 pr-3 font-medium">Owner</th>
                ) : null}
                <th scope="col" className="pb-2 pr-3 font-medium">Bank &amp; label</th>
                <th scope="col" className="pb-2 pr-3 text-right font-medium">Principal</th>
                <th scope="col" className="pb-2 pr-3 font-medium">Rate &amp; mode</th>
                <th scope="col" className="pb-2 pr-3 font-medium">Start → maturity</th>
                <th scope="col" className="pb-2 pr-3 text-right font-medium">Current value</th>
                <th scope="col" className="pb-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="text-gray-200">
              {visible.map((fd) => {
                const v = today !== null ? computeFdValuation(fd, today) : null;
                const periodic = fdPeriodicInterestMinor(fd);
                const terminal = fd.status !== 'active';
                return (
                  <tr
                    key={fd.id}
                    className={`border-t border-gray-800 transition-colors hover:bg-slate-800/40 ${
                      terminal ? 'opacity-70' : ''
                    }`}
                  >
                    {owner === 'all' ? (
                      <td className="py-2 pr-3 text-slate-400">{ownerLabel(fd.portfolio_owner)}</td>
                    ) : null}
                    <td className="py-2 pr-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-gray-100">{fd.bank_name}</span>
                        {terminal ? (
                          <span className="rounded-full border border-slate-700/80 bg-slate-800/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                            {fd.status}
                          </span>
                        ) : null}
                      </div>
                      {fd.label ? (
                        <p className="mt-0.5 text-xs text-slate-400">{fd.label}</p>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatINR(fd.principal_minor)}
                    </td>
                    <td className="py-2 pr-3">
                      <span className="tabular-nums">{Number(fd.interest_rate_pct).toFixed(2)}%</span>
                      <p className="mt-0.5 text-xs text-slate-400">{PAYOUT_SHORT[fd.payout_mode]}</p>
                    </td>
                    <td className="py-2 pr-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="whitespace-nowrap text-xs tabular-nums text-gray-200">
                          {fmtDate(fd.start_date)} → {fmtDate(fd.maturity_date)}
                        </span>
                        {v !== null && !terminal ? (
                          v.isOverdueMaturity ? (
                            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">
                              Overdue {Math.abs(v.daysToMaturity)}d
                            </span>
                          ) : v.daysToMaturity === 0 ? (
                            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">
                              Matures today
                            </span>
                          ) : v.daysToMaturity <= 30 ? (
                            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">
                              In {v.daysToMaturity}d
                            </span>
                          ) : null
                        ) : null}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-right">
                      <p className="tabular-nums">
                        {v !== null ? formatINR(v.currentValueMinor) : '—'}
                      </p>
                      {v !== null && !terminal && fd.payout_mode === 'cumulative' && v.accruedMinor > 0 ? (
                        <p className="mt-0.5 text-xs tabular-nums text-emerald-400">
                          + {formatINR(v.accruedMinor)} accrued
                        </p>
                      ) : null}
                      {v !== null && !terminal && periodic !== null ? (
                        <p className="mt-0.5 text-xs tabular-nums text-slate-400">
                          ≈ {formatINR(periodic)} /{PERIOD_LABEL[fd.payout_mode]} paid out
                        </p>
                      ) : null}
                      {terminal && fd.maturity_amount_minor !== null ? (
                        <p className="mt-0.5 text-xs text-slate-400">final amount</p>
                      ) : null}
                    </td>
                    <td className="py-2">
                      {terminal && fd.status === 'closed' ? (
                        <span className="text-xs text-slate-500">—</span>
                      ) : (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            className={`${ACTION_CLS} text-slate-300 hover:text-gray-100`}
                            onClick={() => setModal({ mode: 'edit', fd })}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className={`${ACTION_CLS} text-slate-400 hover:text-amber-400`}
                            onClick={() => setModal({ mode: 'close', fd })}
                          >
                            {fd.status === 'matured' ? 'Close' : 'Close / Mature'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {modal ? (
        <FixedDepositModal
          mode={modal.mode}
          fd={modal.fd ?? null}
          defaultOwner={owner !== 'all' ? owner : null}
          knownOwners={knownOwners}
          onClose={() => setModal(null)}
          onSaved={handleSaved}
        />
      ) : externalFdFiles !== null && externalFdFiles.length > 0 ? (
        /* Smart-routed FD advice PDFs from the "+ Add" upload: add modal on
           the Import FD PDF(s) tab with those files pre-loaded. Closing
           hands the queue back to the parent so the same files can be
           re-routed later. */
        <FixedDepositModal
          mode="add"
          initialFiles={externalFdFiles}
          defaultOwner={owner !== 'all' ? owner : null}
          knownOwners={knownOwners}
          onClose={() => onExternalFdFilesHandled?.()}
          onSaved={() => {
            onExternalFdFilesHandled?.();
            handleSaved();
          }}
        />
      ) : null}
    </section>
  );
}
