/**
 * Pure-TS portfolio health signals for the Benchmark tab.
 * No React, no Supabase, no network. Reuses `computeAssetMix` / `classifyAsset`
 * from overviewMetrics and the per-holding alphas from benchmarkEngine.
 *
 * Every signal carries: id, category, severity ('ok' | 'watch' | 'action'),
 * title, detail, metricLabel and optional affectedItems (holding names, suffixed
 * with the owner label when holdings span multiple portfolio_owners). Lists are
 * deduplicated so the panel never prints the same line twice.
 * The 0–100 score starts at 100 and loses 12 per 'action' + 5 per 'watch'.
 */

import { classifyAsset, computeAssetMix } from './overviewMetrics';
import { ownerLabel } from './owners';
import type { BenchmarkComparison } from './benchmarkEngine';
import type { InvestmentHoldingRow, InvestmentTransactionRow } from './types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SignalSeverity = 'ok' | 'watch' | 'action';

export interface HealthSignal {
  id: string;
  category: string;
  severity: SignalSeverity;
  title: string;
  detail: string;
  metricLabel: string;
  affectedItems?: string[];
}

export interface AmcSlice {
  amc: string;
  valueMinor: number;
  /** Percentage of total mutual-fund value. */
  pct: number;
}

export interface HealthSignalsResult {
  /** 0–100; 100 when nothing is flagged. */
  score: number;
  counts: { action: number; watch: number; ok: number };
  signals: HealthSignal[];
  /** MF holdings grouped by inferred fund house, largest first. */
  amcBreakdown: AmcSlice[];
  /** MF holdings whose name looks like a Regular (commission) plan. */
  regularPlanHoldings: { name: string; valueMinor: number }[];
  /** Active holdings missing price/cost or with a price older than 7 days. */
  staleHoldings: { name: string; reason: string }[];
}

// ---------------------------------------------------------------------------
// AMC inference from MF name prefixes
// ---------------------------------------------------------------------------

/** Known Indian AMCs — longest prefix wins; matched against the UPPERCASE name. */
const AMC_PREFIXES: ReadonlyArray<readonly [prefix: string, amc: string]> = [
  ['ADITYA BIRLA', 'Aditya Birla'],
  ['PARAG PARIKH', 'Parag Parikh'],
  ['PPFAS', 'Parag Parikh'],
  ['MIRAE', 'Mirae Asset'],
  ['EDELWEISS', 'Edelweiss'],
  ['SUNDARAM', 'Sundaram'],
  ['MOTILAL', 'Motilal Oswal'],
  ['FRANKLIN', 'Franklin'],
  ['CANARA', 'Canara'],
  ['BANDHAN', 'Bandhan'],
  ['NIPPON', 'Nippon'],
  ['INVESCO', 'Invesco'],
  ['KOTAK', 'Kotak'],
  ['ICICI', 'ICICI'],
  ['AXIS', 'Axis'],
  ['HDFC', 'HDFC'],
  ['SBI', 'SBI'],
  ['UTI', 'UTI'],
  ['QUANT', 'Quant'],
  ['TATA', 'Tata'],
  ['DSP', 'DSP'],
  ['PGIM', 'PGIM'],
];

/** Infer the fund house (longest known prefix wins); falls back to the first word. */
export function inferAmc(name: string): string {
  const upper = String(name ?? '').toUpperCase();
  let best: string | null = null;
  for (const [prefix, amc] of AMC_PREFIXES) {
    if (upper.startsWith(prefix) && (best === null || prefix.length > best.length)) {
      best = amc;
    }
  }
  if (best !== null) return best;
  const firstWord = upper.split(/\s+/)[0] ?? '';
  return firstWord.charAt(0) + firstWord.slice(1).toLowerCase();
}

/** Regular (commission) plan detection: 'Regular' / 'Reg-' / 'Reg ', not Direct/Dir. */
export function isRegularPlan(name: string): boolean {
  const upper = String(name ?? '').toUpperCase();
  if (upper.includes('DIRECT') || /\bDIR\b/.test(upper)) return false;
  return upper.includes('REGULAR') || /\bREG\b/.test(upper);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

function holdingValueMinor(row: InvestmentHoldingRow): number {
  const price = row.price_minor ?? 0;
  return Math.max(0, row.units) * price;
}

function isoMinusDays(iso: string, days: number): string {
  const ms = Date.parse(`${iso}T00:00:00Z`) - days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

function pct(part: number, total: number): number {
  return total > 0 ? (part / total) * 100 : 0;
}

/** True when the holdings span multiple portfolio_owners (Family view). */
function isMultiOwner(holdings: InvestmentHoldingRow[]): boolean {
  return new Set(holdings.map((h) => h.portfolio_owner)).size > 1;
}

/**
 * Display label for an affected-item line. In the Family view the owner is
 * appended ("XYZ Ltd (Dad)") so the same fund name held by two owners reads
 * as two distinct lines; single-owner scopes keep the bare name.
 */
function labeledName(name: string, portfolioOwner: string, multiOwner: boolean): string {
  return multiOwner ? `${name} (${ownerLabel(portfolioOwner)})` : name;
}

/** Order-preserving dedupe so the <details> dropdown never repeats a line. */
function dedupe(items: string[]): string[] {
  return Array.from(new Set(items));
}

function topItems(rows: { label: string; value: number }[], totalMinor: number, thresholdPct: number, limit: number): string[] {
  return dedupe(
    rows
      .filter((r) => pct(r.value, totalMinor) > thresholdPct)
      .sort((a, b) => b.value - a.value)
      .slice(0, limit)
      .map((r) => r.label),
  );
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Eight Indian-portfolio health checks. `benchmarkComparison` may be null
 * (benchmark not loaded yet) — the alpha-laggard signal is then omitted.
 */
export function computeHealthSignals(
  holdings: InvestmentHoldingRow[],
  _txns: InvestmentTransactionRow[],
  benchmarkComparison: BenchmarkComparison | null,
  today: string,
): HealthSignalsResult {
  const signals: HealthSignal[] = [];
  const active = holdings.filter((h) => h.units > 0);
  const totalValueMinor = active.reduce((sum, h) => sum + holdingValueMinor(h), 0);
  // Family view (multiple owners): affected-item lines carry owner context.
  const multiOwner = isMultiOwner(holdings);

  // 1. Single-stock concentration (>10% watch, >15% action)
  {
    const rows = active.map((h) => ({ label: labeledName(h.name, h.portfolio_owner, multiOwner), value: holdingValueMinor(h) }));
    const worst = rows.reduce((m, r) => (r.value > m.value ? r : m), { label: '', value: 0 });
    const worstPct = pct(worst.value, totalValueMinor);
    const severity: SignalSeverity = worstPct > 15 ? 'action' : worstPct > 10 ? 'watch' : 'ok';
    signals.push({
      id: 'single-stock-concentration',
      category: 'Concentration',
      severity,
      title: 'Single-stock concentration',
      detail:
        severity === 'ok'
          ? `Largest single position is ${worstPct.toFixed(1)}% of the portfolio (limit 10%).`
          : `Largest single position is ${worstPct.toFixed(1)}% of the portfolio (limit 10%).`,
      metricLabel: `${worstPct.toFixed(1)}% largest stock`,
      affectedItems: topItems(rows, totalValueMinor, 10, 5),
    });
  }

  // 2. Single-fund concentration (grouped by instrument_key; >25% watch, >35% action)
  {
    const byKey = new Map<string, { name: string; value: number }>();
    for (const h of active) {
      const cur = byKey.get(h.instrument_key) ?? { name: h.name, value: 0 };
      cur.value += holdingValueMinor(h);
      byKey.set(h.instrument_key, cur);
    }
    const rows = [...byKey.values()];
    const worst = rows.reduce((m, r) => (r.value > m.value ? r : m), { name: '', value: 0 });
    const worstPct = pct(worst.value, totalValueMinor);
    const severity: SignalSeverity = worstPct > 35 ? 'action' : worstPct > 25 ? 'watch' : 'ok';
    signals.push({
      id: 'single-fund-concentration',
      category: 'Concentration',
      severity,
      title: 'Single-fund concentration',
      detail: `Largest single fund is ${worstPct.toFixed(1)}% of the portfolio (limit 25%).`,
      metricLabel: `${worstPct.toFixed(1)}% largest fund`,
      affectedItems: topItems(rows.map((r) => ({ label: r.name, value: r.value })), totalValueMinor, 25, 5),
    });
  }

  // 3. AMC concentration (MF value only; >35% watch) + breakdown
  const mfHoldings = active.filter((h) => h.asset_class === 'mf');
  const mfTotalMinor = mfHoldings.reduce((sum, h) => sum + holdingValueMinor(h), 0);
  const amcAgg = new Map<string, number>();
  for (const h of mfHoldings) {
    const amc = inferAmc(h.name);
    amcAgg.set(amc, (amcAgg.get(amc) ?? 0) + holdingValueMinor(h));
  }
  const amcBreakdown: AmcSlice[] = [...amcAgg.entries()]
    .map(([amc, valueMinor]) => ({ amc, valueMinor, pct: pct(valueMinor, mfTotalMinor) }))
    .sort((a, b) => b.valueMinor - a.valueMinor);
  {
    const worst = amcBreakdown[0];
    const worstPct = worst?.pct ?? 0;
    const severity: SignalSeverity = worstPct > 35 ? 'watch' : 'ok';
    signals.push({
      id: 'amc-concentration',
      category: 'Concentration',
      severity,
      title: 'AMC (fund house) concentration',
      detail:
        mfTotalMinor === 0
          ? 'No mutual-fund holdings priced yet.'
          : `Top fund house holds ${worstPct.toFixed(1)}% of mutual-fund value (limit 35%).`,
      metricLabel: `${worstPct.toFixed(1)}% top AMC`,
      affectedItems: amcBreakdown
        .filter((a) => a.pct > 35)
        .slice(0, 3)
        .map((a) => a.amc),
    });
  }

  // 4. Regular vs. Direct plan drag
  const regularPlanHoldings = mfHoldings
    .filter((h) => isRegularPlan(h.name))
    .map((h) => ({ name: labeledName(h.name, h.portfolio_owner, multiOwner), valueMinor: holdingValueMinor(h) }));
  {
    const regulars = regularPlanHoldings;
    const severity: SignalSeverity = regulars.length > 0 ? 'watch' : 'ok';
    signals.push({
      id: 'regular-plan-drag',
      category: 'Costs',
      severity,
      title: 'Regular vs. Direct plan drag',
      detail:
        regulars.length === 0
          ? 'No Regular-plan mutual funds found — all plans look Direct.'
          : `${regulars.length} Regular-plan fund${regulars.length === 1 ? '' : 's'} pay distributor commission; Direct plans cost less.`,
      metricLabel: `${regulars.length} regular plan${regulars.length === 1 ? '' : 's'}`,
      affectedItems: dedupe(regulars.slice(0, 6).map((r) => r.name)),
    });
  }

  // 5. Asset allocation balance (reuse computeAssetMix)
  {
    const mix = computeAssetMix(holdings);
    const equityPct = mix.totalMinor > 0 ? (mix.equityMinor / mix.totalMinor) * 100 : 0;
    const goldPct = mix.totalMinor > 0 ? (mix.goldMinor / mix.totalMinor) * 100 : 0;
    const severity: SignalSeverity = equityPct > 90 || goldPct > 20 ? 'watch' : 'ok';
    signals.push({
      id: 'asset-allocation-balance',
      category: 'Allocation',
      severity,
      title: 'Asset allocation balance',
      detail:
        severity === 'ok'
          ? `Equity ${equityPct.toFixed(0)}% / Debt ${((mix.debtMinor / Math.max(1, mix.totalMinor)) * 100).toFixed(0)}% / Gold ${goldPct.toFixed(0)}%.`
          : `Equity ${equityPct.toFixed(0)}% (watch above 90%) or Gold ${goldPct.toFixed(0)}% (watch above 20%) — cushion is thin or gold-heavy.`,
      metricLabel: `E ${equityPct.toFixed(0)}% / D ${((mix.debtMinor / Math.max(1, mix.totalMinor)) * 100).toFixed(0)}% / G ${goldPct.toFixed(0)}%`,
    });
  }

  // 6. Stale / unpriced holdings (price missing, cost <= 0, or price_as_of > 7 days old)
  const staleHoldings: { name: string; reason: string }[] = [];
  for (const h of active) {
    const label = labeledName(h.name, h.portfolio_owner, multiOwner);
    if (h.price_minor === null || h.price_minor <= 0) {
      staleHoldings.push({ name: label, reason: 'no live price' });
    } else if ((h.avg_cost_minor ?? 0) <= 0) {
      staleHoldings.push({ name: label, reason: 'no cost basis' });
    } else if (h.price_as_of !== null && h.price_as_of < isoMinusDays(today, 7)) {
      staleHoldings.push({ name: label, reason: `price as of ${h.price_as_of}` });
    }
  }
  {
    const severity: SignalSeverity = staleHoldings.length > 0 ? 'watch' : 'ok';
    signals.push({
      id: 'stale-unpriced-holdings',
      category: 'Data quality',
      severity,
      title: 'Stale / unpriced holdings',
      detail:
        staleHoldings.length === 0
          ? 'All active holdings are priced and current (within 7 days).'
          : `${staleHoldings.length} active holding${staleHoldings.length === 1 ? '' : 's'} missing price/cost or priced more than 7 days ago.`,
      metricLabel: `${staleHoldings.length} stale`,
      affectedItems: dedupe(staleHoldings.slice(0, 6).map((s) => s.name)),
    });
  }

  // 7. Portfolio clutter / long tail (<1% tiny positions; >8 equity MFs or >6 tiny)
  {
    const tiny = active
      .map((h) => ({ label: labeledName(h.name, h.portfolio_owner, multiOwner), value: holdingValueMinor(h) }))
      .filter((r) => totalValueMinor > 0 && pct(r.value, totalValueMinor) < 1);
    const equityMfKeys = new Set(
      mfHoldings.filter((h) => classifyAsset(h) === 'Equity').map((h) => h.instrument_key),
    );
    const severity: SignalSeverity =
      equityMfKeys.size > 8 || tiny.length > 6 ? 'watch' : 'ok';
    signals.push({
      id: 'portfolio-clutter',
      category: 'Simplicity',
      severity,
      title: 'Portfolio clutter / long tail',
      detail: `${equityMfKeys.size} equity mutual funds and ${tiny.length} tiny positions (<1% each). Watch above 8 equity MFs or 6 tiny positions.`,
      metricLabel: `${equityMfKeys.size} MFs / ${tiny.length} tiny`,
      affectedItems: dedupe(tiny.slice(0, 6).map((t) => t.label)),
    });
  }

  // 8. Alpha laggards (>1Y) — holdings held > 365 days trailing the benchmark by >3% p.a.
  if (benchmarkComparison !== null && benchmarkComparison.primarySymbol !== null) {
    const laggards = benchmarkComparison.holdingAlphas.filter(
      (a) => a.alpha !== null && a.alpha < -0.03,
    );
    const severity: SignalSeverity = laggards.length >= 3 ? 'action' : laggards.length >= 1 ? 'watch' : 'ok';
    signals.push({
      id: 'alpha-laggards-1y',
      category: 'Performance',
      severity,
      title: 'Alpha laggards (>1Y)',
      detail:
        laggards.length === 0
          ? `No holding held >1 year trails ${benchmarkComparison.primarySymbol} by more than 3% p.a.`
          : `${laggards.length} holding${laggards.length === 1 ? '' : 's'} held >1 year trail ${benchmarkComparison.primarySymbol} by more than 3% p.a.`,
      metricLabel: `${laggards.length} laggard${laggards.length === 1 ? '' : 's'}`,
      affectedItems: dedupe(
        laggards.slice(0, 6).map((a) => labeledName(a.name, a.portfolioOwner, multiOwner)),
      ),
    });
  }

  let score = 100;
  let action = 0;
  let watch = 0;
  let ok = 0;
  for (const s of signals) {
    if (s.severity === 'action') {
      action += 1;
      score -= 12;
    } else if (s.severity === 'watch') {
      watch += 1;
      score -= 5;
    } else {
      ok += 1;
    }
  }

  return {
    score: Math.max(0, Math.min(100, score)),
    counts: { action, watch, ok },
    signals,
    amcBreakdown,
    regularPlanHoldings,
    staleHoldings,
  };
}