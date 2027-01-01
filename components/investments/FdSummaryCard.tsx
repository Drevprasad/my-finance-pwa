'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { formatINR, formatINRCompact, formatINRCompactSigned } from '@/lib/money';
import { useToday } from '@/lib/use-today';
import { getSupabase } from '@/lib/supabase';
import {
  FD_CHANGED_EVENT,
  normaliseFixedDepositRow,
  sumActiveFdValuations,
  type FixedDeposit,
} from '@/lib/investments/fd';
import FixedDepositModal from '@/components/investments/FixedDepositModal';

/**
 * Compact Fixed Deposits summary card on /investments Overview — replaces
 * the old full-width FixedDepositsPanel table (app/investments/page.tsx).
 * Sits directly below AssetClassCards in the same visual language
 * (surface-panel shell, slate-400 labels, tabular figures, blue footer link)
 * and shows ONE row of headline numbers instead of the FD table.
 *
 * Data + wiring mirror the old panel:
 *  - self-fetches `public.fixed_deposits` (+ investment_holdings owners for
 *    the modal's owner dropdown, best-effort), owner-only RLS, zero SQL;
 *  - respects the page's `?owner=` filter — metrics scope to active FDs of
 *    the selected owner ('all' = Family);
 *  - "+ Add FD" opens FixedDepositModal in create mode (manual / Import FD
 *    PDF(s) tabs); FD advice PDFs diverted from the "+ Add" upload arrive via
 *    `externalFdFiles` and pre-load that tab;
 *  - every save/close re-fetches AND dispatches FD_CHANGED_EVENT so siblings
 *    (FamilyAccountCards, PortfolioSummaryHero) refresh; the card itself also
 *    listens, so edits made on /investments/holdings' FD tab update it too.
 *
 * Full table (Owner / Bank & label / Principal / Rate & mode / dates /
 * actions) lives on /investments/holdings?tab=fd — the footer link goes
 * there, scoped to the selected owner.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "9 Apr 2027" — compact, locale-independent (no Date parsing). */
function fmtDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

/** Compact primary action button (matches the panel's + Add FD tone, one
 *  size down — Tailwind v4 needs the explicit cursor-pointer house rule). */
const ADD_CLS =
  'inline-flex min-h-9 cursor-pointer items-center justify-center rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** Footer link — same treatment as the AssetClassCards footer links. */
const LINK_CLS =
  'inline-flex min-h-10 items-center rounded-lg px-1 text-sm font-semibold text-blue-400 transition-colors hover:text-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** Loading skeleton mirroring the real card (header + 4 metric cells). */
function SummarySkeleton() {
  return (
    <div className="surface-panel rounded-2xl p-4" aria-busy="true" aria-label="Loading fixed deposits summary">
      <div className="flex items-center justify-between gap-2">
        <div className="h-5 w-40 animate-pulse rounded bg-slate-800" />
        <div className="h-9 w-24 animate-pulse rounded-lg bg-slate-800" />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i}>
            <div className="h-4 w-16 animate-pulse rounded bg-slate-800/60" />
            <div className="mt-0.5 h-6 w-20 animate-pulse rounded bg-slate-800/60" />
          </div>
        ))}
      </div>
    </div>
  );
}

function Kpi({ label, value, title, tone }: { label: string; value: string; title?: string; tone?: 'pos' }) {
  return (
    <div>
      <p className="text-xs text-slate-400">{label}</p>
      <p
        title={title}
        className={`text-base font-bold tabular ${tone === 'pos' ? 'text-emerald-400' : 'text-gray-100'}`}
      >
        {value}
      </p>
    </div>
  );
}

export default function FdSummaryCard({
  owner = 'all',
  refreshKey = 0,
  externalFdFiles = null,
  onExternalFdFilesHandled,
}: {
  owner?: string;
  /** Bumped by /investments after a price refresh / dividend sync (same prop
   *  contract as AssetClassCards) — re-fetches the FD rows in place. */
  refreshKey?: number;
  /** FD advice PDFs pre-loaded into the add modal's Import FD PDF(s) tab —
   *  the /investments "+ Add" upload smart-routes FD advice PDFs here. */
  externalFdFiles?: File[] | null;
  /** Called when a modal opened from `externalFdFiles` closes, so the parent
   *  can clear its queue. */
  onExternalFdFilesHandled?: () => void;
}) {
  const today = useToday(); // null until mounted; accrual/value stay '—' then
  const [fds, setFds] = useState<FixedDeposit[] | null>(null);
  // Owner-dropdown discovery: individual slugs from investment_holdings
  // (best-effort, merged with FD owners in `knownOwners` below).
  const [holdingOwners, setHoldingOwners] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Retry bumps this key so the fetch effect re-runs without a full page
  // refresh; the banner stays up while retrying (no flash of empty state).
  const [reloadKey, setReloadKey] = useState(0);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const db = getSupabase();
      const [fdRes, holdingRes] = await Promise.all([
        db.from('fixed_deposits').select('*').order('start_date', { ascending: false }),
        // Owner-dropdown discovery — best-effort: a failed holdings fetch
        // leaves FD-only owners (the '+ New owner…' option covers the rest)
        // and never fails the card.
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
    // refreshKey: bumped by /investments so the card re-fetches in place.
  }, [reloadKey, refreshKey]);

  // Re-fetch whenever ANY FixedDepositsPanel (e.g. the /investments/holdings
  // FD tab) saves or closes an FD — the window event keeps siblings in sync
  // without a page reload (same wiring as FamilyAccountCards).
  useEffect(() => {
    const onFdChanged = () => setReloadKey((k) => k + 1);
    window.addEventListener(FD_CHANGED_EVENT, onFdChanged);
    return () => window.removeEventListener(FD_CHANGED_EVENT, onFdChanged);
  }, []);

  // Owner scope — client-side filter on portfolio_owner, same rule as the
  // hero / class cards. 'all' (Family) keeps every row.
  const scoped = useMemo(() => {
    const rows = fds ?? [];
    return owner === 'all' ? rows : rows.filter((r) => r.portfolio_owner === owner);
  }, [fds, owner]);

  const activeFd = useMemo(() => scoped.filter((r) => r.status === 'active'), [scoped]);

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

  // --- Headline metrics (ACTIVE FDs only — locked decision 2) ---

  // Principal is date-independent; value/accrual need `today` (null until
  // mounted, rendered as '—').
  const principalTotal = activeFd.reduce((a, r) => a + r.principal_minor, 0);
  const fdTotals = today !== null ? sumActiveFdValuations(activeFd, today) : null;

  // Weighted average rate — principal-weighted across active FDs (a plain
  // mean would over-weight a ₹10k FD against a ₹10L one).
  const avgRatePct =
    activeFd.length > 0 && principalTotal > 0
      ? activeFd.reduce((a, r) => a + r.principal_minor * Number(r.interest_rate_pct), 0) /
        principalTotal
      : null;

  // Earliest upcoming maturity among active FDs (overdue actives included —
  // their maturity is the most urgent date, never hidden).
  const nextMaturityIso = useMemo(() => {
    let best: string | null = null;
    for (const r of activeFd) {
      if (best === null || r.maturity_date < best) best = r.maturity_date;
    }
    return best;
  }, [activeFd]);

  // Accrued as % of active principal (payout-mode FDs accrue 0 → "+0.0%").
  const accruedPct =
    fdTotals !== null && fdTotals.principalMinor > 0
      ? (fdTotals.accruedMinor / fdTotals.principalMinor) * 100
      : null;

  /** Save/close from the modal: close it, tell the siblings, re-fetch. */
  const handleSaved = useCallback(() => {
    setAdding(false);
    window.dispatchEvent(new Event(FD_CHANGED_EVENT));
    setReloadKey((k) => k + 1);
  }, []);

  const ownerQuery = owner === 'all' ? '' : `&owner=${encodeURIComponent(owner)}`;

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

  if (fds === null) return <SummarySkeleton />;

  return (
    <section className="surface-panel rounded-2xl p-4" aria-label="Fixed deposits summary">
      {/* Header: title + active count on the left, compact + Add FD right. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-gray-100">Fixed Deposits</h3>
          <span className="rounded-full border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-xs font-semibold tabular text-slate-400">
            {activeFd.length} active
          </span>
        </div>
        <button type="button" className={ADD_CLS} onClick={() => setAdding(true)}>
          + Add FD
        </button>
      </div>

      {/* Metric row — same 2-col-on-mobile / 4-col-on-wide rhythm as the
          AssetClassCards stat grids. */}
      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Kpi
          label="Principal"
          value={activeFd.length > 0 ? formatINRCompact(principalTotal) : '—'}
          title={activeFd.length > 0 ? formatINR(principalTotal) : undefined}
        />
        <Kpi
          label="Current Value"
          value={fdTotals !== null ? formatINRCompact(fdTotals.currentMinor) : '—'}
          title={fdTotals !== null ? formatINR(fdTotals.currentMinor) : undefined}
        />
        <div>
          <p className="text-xs text-slate-400">Accrued Interest</p>
          <p className="text-base font-bold tabular text-emerald-400" title={fdTotals !== null ? formatINR(fdTotals.accruedMinor) : undefined}>
            {fdTotals !== null ? formatINRCompactSigned(fdTotals.accruedMinor) : '—'}
          </p>
          <p className="min-h-4 text-xs tabular text-emerald-400">
            {accruedPct !== null ? `${accruedPct >= 0 ? '+' : ''}${accruedPct.toFixed(1)}%` : '\u00A0'}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-400">Avg. Rate / Next Maturity</p>
          <p className="text-base font-bold tabular text-gray-100">
            {avgRatePct !== null && nextMaturityIso !== null
              ? `${avgRatePct.toFixed(2)}% · Next: ${fmtDate(nextMaturityIso)}`
              : '—'}
          </p>
        </div>
      </div>

      {/* Footer: deep link to the full FD table on /investments/holdings. */}
      <div className="mt-2 border-t border-slate-800/80 pt-2">
        <Link href={`/investments/holdings?tab=fd${ownerQuery}`} className={LINK_CLS}>
          View FDs ({activeFd.length}) →
        </Link>
      </div>

      {adding ? (
        <FixedDepositModal
          mode="add"
          fd={null}
          defaultOwner={owner !== 'all' ? owner : null}
          knownOwners={knownOwners}
          onClose={() => setAdding(false)}
          onSaved={handleSaved}
        />
      ) : externalFdFiles !== null && externalFdFiles.length > 0 ? (
        /* Smart-routed FD advice PDFs from the "+ Add" upload: add modal on
           the Import FD PDF(s) tab with those files pre-loaded. Closing
           hands the queue back to the parent so the same files can be
           re-routed later. */
        <FixedDepositModal
          mode="add"
          fd={null}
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
