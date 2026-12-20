'use client';

export type HealthStatus = 'good' | 'warn' | 'bad';

export interface HealthPillProps {
  /** Reconciliation health: good = verified/no issue, warn = unverified or
   *  explained deleted records, bad = unverifiable or unexplained diff. */
  status: HealthStatus;
  /** Compact headline, e.g. "✓ Opening matches ledger · Closing ₹1,234". */
  label: string;
  expanded: boolean;
  onToggle: () => void;
}

const TONE: Record<HealthStatus, string> = {
  good: 'border-emerald-600/60 bg-emerald-950/40 text-emerald-300',
  warn: 'border-amber-600/60 bg-amber-950/40 text-amber-300',
  bad: 'border-red-600/60 bg-red-950/40 text-red-300',
};

/** Clickable reconciliation-health pill in the sticky top bar. Toggles the
 *  health drawer (Opening / Effective Opening / New Net / Closing + restore
 *  controls). The full cross-check numbers live inside the drawer. */
export function HealthPill({ status, label, expanded, onToggle }: HealthPillProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      title="Opening balance, effective opening, new net and closing check — click to review"
      className={`tabular flex min-h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${TONE[status]}`}
    >
      <span className="max-w-[24rem] truncate">{label}</span>
      <span aria-hidden className="text-[10px]">
        {expanded ? '▴' : '▾'}
      </span>
    </button>
  );
}