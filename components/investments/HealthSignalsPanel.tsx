'use client';

import { useState } from 'react';
import { Card } from '@/components/ui';
import { type HealthSignal, type HealthSignalsResult, type SignalSeverity } from '@/lib/investments/healthSignals';
import { formatINR } from '@/lib/money';

export type SeverityFilter = 'all' | SignalSeverity;

const SEVERITY_PILL: Record<SignalSeverity, string> = {
  action: 'bg-red-950/60 text-red-300 border-red-800',
  watch: 'bg-amber-950/60 text-amber-300 border-amber-800',
  ok: 'bg-emerald-950/60 text-emerald-300 border-emerald-800',
};

const FILTER_BTN =
  'inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-semibold tabular transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60';

function scoreTone(score: number): string {
  if (score >= 80) return 'bg-emerald-950/60 text-emerald-300 border-emerald-700';
  if (score >= 60) return 'bg-amber-950/60 text-amber-300 border-amber-700';
  return 'bg-red-950/60 text-red-300 border-red-700';
}

function SignalCard({ signal }: { signal: HealthSignal }) {
  return (
    <div className="min-w-0 rounded-lg border border-slate-700/70 bg-slate-900/60 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex min-h-10 items-center rounded-full border px-2.5 text-xs font-semibold uppercase tracking-wide ${SEVERITY_PILL[signal.severity]}`}>
          {signal.severity}
        </span>
        <span className="text-xs text-slate-400">{signal.category}</span>
        <span className="tabular text-xs font-semibold text-slate-300 sm:ml-auto">{signal.metricLabel}</span>
      </div>
      <p className="mt-1.5 text-sm font-semibold text-gray-100">{signal.title}</p>
      <p className="mt-0.5 text-xs text-slate-400">{signal.detail}</p>
      {signal.affectedItems !== undefined && signal.affectedItems.length > 0 ? (
        <details className="mt-2">
          <summary className="min-h-10 cursor-pointer text-xs font-semibold text-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-400/60">
            Affected ({signal.affectedItems.length})
          </summary>
          <ul className="mt-1 space-y-0.5 text-xs text-slate-300">
            {signal.affectedItems.map((item, idx) => (
              <li key={`${signal.id}-${idx}-${item}`} className="truncate">{item}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/**
 * Pure presentation for the Health Signals tab: 0–100 score badge, severity
 * filter pills, the signals grid, and the AMC concentration bar breakdown.
 * No data fetching — BenchmarkBrowser owns the computation.
 */
export default function HealthSignalsPanel({
  result,
  benchmarkLoading,
}: {
  result: HealthSignalsResult;
  benchmarkLoading: boolean;
}) {
  const [filter, setFilter] = useState<SeverityFilter>('all');
  const visible = filter === 'all'
    ? result.signals
    : result.signals.filter((s) => s.severity === filter);
  const maxAmcMinor = result.amcBreakdown.reduce((m, a) => Math.max(m, a.valueMinor), 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className={`inline-flex min-h-10 items-center rounded-full border px-4 text-sm font-bold tabular ${scoreTone(result.score)}`}
          title="Portfolio health score: starts at 100, −12 per Action, −5 per Watch"
        >
          Health Score {result.score}/100
        </span>
        <div role="group" aria-label="Filter signals by severity" className="flex flex-wrap gap-2">
          {([
            { key: 'all' as const, label: 'All' },
            { key: 'action' as const, label: `Action (${result.counts.action})` },
            { key: 'watch' as const, label: `Watch (${result.counts.watch})` },
            { key: 'ok' as const, label: `OK (${result.counts.ok})` },
          ]).map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={`${FILTER_BTN} ${
                filter === f.key ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:text-white'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {benchmarkLoading ? (
        <p className="text-xs text-slate-500">
          Benchmark data still loading — the “Alpha laggards (&gt;1Y)” signal will appear once it arrives.
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        {visible.map((s) => (
          <SignalCard key={s.id} signal={s} />
        ))}
      </div>
      {visible.length === 0 ? (
        <p className="text-sm text-slate-400">No signals match this filter.</p>
      ) : null}

      {result.amcBreakdown.length > 0 ? (
        <Card>
          <h3 className="text-sm font-semibold text-gray-100">AMC concentration</h3>
          <p className="mt-0.5 text-xs text-gray-500">
            Mutual-fund value by inferred fund house — watch above 35% of MF value.
          </p>
          <ul className="mt-3 space-y-2">
            {result.amcBreakdown.map((slice) => {
              const widthPct = maxAmcMinor > 0 ? (slice.valueMinor / maxAmcMinor) * 100 : 0;
              const hot = slice.pct > 35;
              return (
                <li key={slice.amc} className="min-w-0">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                    <span className="truncate font-semibold text-gray-200">{slice.amc}</span>
                    <span className="tabular text-slate-400">
                      {formatINR(slice.valueMinor)} ·{' '}
                      <span className={hot ? 'font-semibold text-amber-400' : undefined}>
                        {slice.pct.toFixed(1)}% of MF
                      </span>
                    </span>
                  </div>
                  <div className="mt-1 h-2 w-full rounded-full bg-slate-800">
                    <div
                      className={`h-2 rounded-full ${hot ? 'bg-amber-500' : 'bg-blue-500'}`}
                      style={{ width: `${Math.max(2, widthPct)}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}