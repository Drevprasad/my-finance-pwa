'use client';

import { ownerLabel } from '@/lib/investments/owners';

/**
 * Compact filter banner shown above the Overview summary strip whenever one or
 * more family member cards are selected. Names the selected members and offers
 * a one-click "Reset to Family" (empty selection = All Family).
 */
export default function MemberFilterBanner({
  selectedOwners,
  onReset,
}: {
  /** Selected family member slugs (never empty when this renders). */
  selectedOwners: Set<string>;
  onReset: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-500/60 bg-blue-500/10 px-3 py-2">
      <p className="text-sm font-semibold text-blue-300">
        Showing: {Array.from(selectedOwners).map((o) => ownerLabel(o)).join(' + ')}
      </p>
      <button
        type="button"
        onClick={onReset}
        className="min-h-10 cursor-pointer rounded-lg border border-slate-700/80 bg-slate-800/80 px-3 text-xs font-semibold text-gray-200 transition-colors hover:bg-slate-700/80 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
      >
        Reset to Family
      </button>
    </div>
  );
}
