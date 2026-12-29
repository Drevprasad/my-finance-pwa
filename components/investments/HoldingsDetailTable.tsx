'use client';

import { Fragment, useMemo, useState, useSyncExternalStore } from 'react';
import { formatINR, formatINRSigned } from '@/lib/money';
import HoldingRowMenu from '@/components/investments/HoldingRowMenu';
import { holdingXirrKey, xirrDisplayable } from '@/lib/investments/xirr';
import {
  computeRowDayChange,
  groupHoldings,
  type GroupableHoldingInput,
  type GroupedHolding,
  type GroupXirrCompute,
} from '@/lib/investments/groupHoldings';
import type { InvestmentHoldingRow, VrAssetClass } from '@/lib/investments/types';

const EDIT_CLS =
  'inline-flex min-h-10 items-center rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-xs text-gray-200 transition-colors hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const SAVE_CLS =
  'inline-flex min-h-10 items-center rounded-lg bg-blue-600 px-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const FIELD_CLS =
  'min-h-10 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
/** Subtle inline trigger for the optional NSE ticker editor. */
const TICKER_LINK_CLS =
  'mt-1 cursor-pointer rounded text-xs text-blue-400 transition-colors hover:text-blue-300 hover:underline focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const PILL_CLS =
  'rounded-full px-1.5 py-0.5 text-xs font-semibold tabular';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "18 Dec" from a YYYY-MM-DD price date; null when absent. Exported so the
 * browser toolbar can show a single shared "Prices as of" caption. */
export function shortDate(iso: string | null): string | null {
  if (!iso) return null;
  const parts = iso.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || Number.isNaN(parts[0])) return null;
  return `${parts[2]} ${MONTHS[parts[1] - 1] ?? ''}`;
}

/** Whole days between two YYYY-MM-DD dates (UTC math; DST cannot shift it). */
function daysBetweenISO(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/** A price is stale when its "as of" date is more than 7 days before today. */
const STALE_PRICE_DAYS = 7;
function isStalePrice(priceAsOf: string | null, today: string | null): boolean {
  if (!priceAsOf || !today) return false;
  return daysBetweenISO(priceAsOf, today) > STALE_PRICE_DAYS;
}

/**
 * Row-level 1-day change: paise via the shared `computeRowDayChange`, plus the
 * percent as a RATIO (dayChange / prev-close market value). Nulls when the row
 * carries no prev close or no units.
 */
function rowDayChangeOf(r: InvestmentHoldingRow): { minor: number | null; pct: number | null } {
  const minor = computeRowDayChange(r);
  if (minor === null || typeof r.prev_close_minor !== 'number' || r.units <= 0) {
    return { minor, pct: null };
  }
  const baseMinor = Math.round(r.prev_close_minor * r.units);
  return { minor, pct: baseMinor > 0 ? minor / baseMinor : null };
}

/** Signed one-decimal percent label from a RATIO (e.g. -0.0084 → '-0.8%'). */
function pctRatioLabel(pct: number | null): string | null {
  if (pct === null || !Number.isFinite(pct)) return null;
  const v = pct * 100;
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
}

/** Units with class-appropriate precision: 2 decimals for MF and NPS, whole for stocks. */
function unitsTextOf(units: number, assetClass: VrAssetClass): string {
  if (assetClass === 'mf' || assetClass === 'nps') return units.toFixed(2);
  return String(Math.round(units));
}

/** Single-line XIRR value for the dedicated XIRR column ('+96.1%' / '—').
 * The column header carries "p.a.", so the value never repeats it. */
function formatXirrShort(rate: number | null): string {
  if (!xirrDisplayable(rate)) return '\u2014';
  const pct = ((rate as number) * 100).toFixed(1);
  return `${(rate as number) >= 0 ? '+' : ''}${pct}%`;
}

/** Clean NSE ticker for display: RELIANCE.NS → RELIANCE (strips .NS / .BO). */
function tickerOf(symbol: string | null): string | null {
  if (!symbol) return null;
  const t = symbol.replace(/\.(NS|BO)$/i, '').trim();
  return t || null;
}

function pnlTone(pnl: number): string {
  return pnl >= 0 ? 'text-emerald-400' : 'text-red-400';
}

/** Subtle note indicator: a muted pencil glyph whose title carries the note.
 * Rendered only when holding.notes is non-empty. */
function NoteIcon({ notes }: { notes?: string | null }) {
  if (!notes || !notes.trim()) return null;
  return (
    <span title={notes} aria-hidden="true" className="text-xs text-slate-400">
      {'\u270E'}
    </span>
  );
}

/** Compact signed % string for the P&L sub-line. */
function pnlPctLabel(pnl: number, invested: number | null): string | null {
  if (invested === null || invested <= 0) return null;
  const pct = (pnl / invested) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

/** "% of portfolio" cell text: one decimal, muted "\u2014" when unknown. */
function shareLabel(pct: number | null): string {
  return pct === null ? '\u2014' : `${pct.toFixed(1)}%`;
}

/**
 * Owner / account label. `prominent` is the Family-view child label (a clear
 * pill in the first column); otherwise it is the muted tag that sits under a
 * flat row so every row still shows which account owns it.
 */
function OwnerPill({ owner, prominent }: { owner: string; prominent: boolean }) {
  return (
    <span
      className={
        prominent
          ? 'inline-flex min-h-10 items-center rounded-lg border border-blue-500/40 bg-blue-500/10 px-2 text-sm font-semibold text-blue-200'
          : `${PILL_CLS} bg-slate-800/70 text-slate-400`
      }
    >
      {labelOf(owner)}
    </span>
  );
}

/**
 * The six numeric cells shared by clubbed parent rows and child rows, so both
 * keep the same column order, `tabular` formatting and responsive hiding.
 * Paired columns stack a muted sub-line under the primary figure (LTP + as-of
 * date, 1D change + %, Invested + avg. cost, Cur. value + qty, % of port. +
 * % of class, P&L + % return · XIRR). `null` renders a muted "\u2014"; the
 * mobile stacked P&L under Cur. value is unchanged. `showXirr` is false when
 * no XIRR source is wired at all.
 */
function NumericCells({
  unitsText,
  investedMinor,
  avgCostMinor,
  ltpMinor,
  priceAsOf,
  today,
  dayChangeMinor,
  dayChangePct,
  currentValueMinor,
  portfolioPct,
  classPct,
  pnlMinor,
  xirr,
  showXirr,
}: {
  unitsText: string;
  investedMinor: number | null;
  avgCostMinor: number | null;
  ltpMinor: number | null;
  /** `price_as_of` behind the price, for the freshness caption. */
  priceAsOf: string | null;
  /** Today's YYYY-MM-DD; staleness is suppressed when null. */
  today: string | null;
  /** 1-day change in paise; null when no prev close exists. */
  dayChangeMinor: number | null;
  /** 1-day change as a RATIO (-0.0084 = -0.84%); null when unknown. */
  dayChangePct: number | null;
  currentValueMinor: number | null;
  /** Share of the TOTAL portfolio (all classes, active owner), in percent. */
  portfolioPct: number | null;
  /** Share of THIS tab's total market value, in percent ("% of class"). */
  classPct: number | null;
  pnlMinor: number | null;
  xirr: number | null;
  showXirr: boolean;
}) {
  const pct = pnlPctLabel(pnlMinor ?? 0, investedMinor);
  const dayTone =
    dayChangeMinor === null || dayChangeMinor === 0
      ? 'text-slate-400'
      : dayChangeMinor > 0
        ? 'text-emerald-400'
        : 'text-red-400';
  const dayPctLabel = pctRatioLabel(dayChangePct);
  return (
    <>
      <td className="py-3 pr-3 text-right tabular hidden md:table-cell">
        {ltpMinor !== null ? (
          <span className="block">
            <span>{formatINR(ltpMinor)}</span>
            <span
              className={`block text-xs ${isStalePrice(priceAsOf, today) ? 'text-amber-400' : 'text-slate-500'}`}
            >
              {shortDate(priceAsOf) ?? '\u2014'}
            </span>
          </span>
        ) : (
          <span className="text-slate-400">{'\u2014'}</span>
        )}
      </td>
      <td className="py-3 pr-3 text-right tabular whitespace-nowrap">
        <span className={dayTone}>
          {dayChangeMinor !== null ? formatINRSigned(dayChangeMinor) : '\u2014'}
        </span>
        {dayPctLabel !== null ? (
          <span className="block text-xs text-slate-500">{dayPctLabel}</span>
        ) : null}
      </td>
      <td className="py-3 pr-3 text-right tabular whitespace-nowrap hidden md:table-cell">
        {investedMinor !== null ? formatINR(investedMinor) : '\u2014'}
        {avgCostMinor !== null ? (
          <span className="block text-xs text-slate-500">{formatINR(avgCostMinor)}</span>
        ) : null}
      </td>
      <td className="py-3 pr-3 text-right tabular whitespace-nowrap">
        <span className="font-semibold text-gray-100">
          {currentValueMinor !== null ? formatINR(currentValueMinor) : '\u2014'}
        </span>
        <span className="block text-xs text-slate-500">{unitsText}</span>
        {/* Mobile-only stacked P&L (the P&L / XIRR column is sm+). */}
        <span
          className={`mt-0.5 block text-xs sm:hidden ${
            pnlMinor !== null ? pnlTone(pnlMinor) : 'text-slate-400'
          }`}
        >
          {pnlMinor !== null
            ? `${formatINRSigned(pnlMinor)}${pct !== null ? ` \u00b7 ${pct}` : ''}`
            : '\u2014'}
        </span>
      </td>
      <td className="py-3 pr-3 text-right tabular whitespace-nowrap hidden sm:table-cell text-slate-400">
        {shareLabel(portfolioPct)}
        {classPct !== null ? (
          <span className="block text-xs text-slate-500">{shareLabel(classPct)}</span>
        ) : null}
      </td>
      <td className="py-3 pr-3 text-right tabular whitespace-nowrap hidden sm:table-cell">
        {pnlMinor !== null ? (
          <>
            <span className={pnlTone(pnlMinor)}>{formatINRSigned(pnlMinor)}</span>
            <span className="block text-xs text-slate-500">
              {pct !== null ? pct : '\u2014'}
              {showXirr ? ` \u00b7 XIRR ${formatXirrShort(xirr)}` : ''}
            </span>
          </>
        ) : (
          <span className="text-slate-400">{'\u2014'}</span>
        )}
      </td>
    </>
  );
}

/**
 * Columns whose header sorts the TOP-LEVEL rows only. Clubbed children always
 * stay inside their parent, sorted by current value desc (groupHoldings).
 * `share` and `value` are the same monotonic metric (share = value / tab total),
 * kept as two labelled options because the UI names them differently.
 */
type SortCol = 'value' | 'share' | 'invested' | 'pnl' | 'xirr' | 'dayChange' | 'name';

const SORT_METRICS: Record<SortCol, (g: GroupedHolding<InvestmentHoldingRow>) => number | string> = {
  value: (g) => g.currentValueMinor,
  share: (g) => g.portfolioPct,
  invested: (g) => g.investedMinor,
  pnl: (g) => g.pnlMinor,
  xirr: (g) => (g.xirr === null ? Number.NEGATIVE_INFINITY : g.xirr),
  dayChange: (g) => g.dayChangeMinor ?? Number.NEGATIVE_INFINITY,
  name: (g) => (g.children[0]?.name ?? '').toUpperCase(),
};

type SortState = { col: SortCol; desc: boolean };

/** Default sort: Cur. value, descending. */
const DEFAULT_SORT: SortState = { col: 'value', desc: true };

/** Persisted sort choice; localStorage is optional, so reads are defensive. */
const SORT_STORE_KEY = 'my_finance_holdings_sort_v1';

/** Re-render on cross-tab storage changes; the read itself happens in the component. */
function subscribeToSortStore(onStoreChange: () => void): () => void {
  window.addEventListener('storage', onStoreChange);
  return () => window.removeEventListener('storage', onStoreChange);
}

/** Parse a stored sort value; unknown/corrupt entries fall back to the default. */
function parseStoredSort(raw: string | null): SortState {
  if (!raw) return DEFAULT_SORT;
  try {
    const parsed = JSON.parse(raw) as { col?: unknown; desc?: unknown };
    const col =
      typeof parsed.col === 'string' && parsed.col in SORT_METRICS ? (parsed.col as SortCol) : null;
    return col === null ? DEFAULT_SORT : { col, desc: parsed.desc !== false };
  } catch {
    return DEFAULT_SORT;
  }
}

/** Right-aligned sortable column header with a ▲/▼ indicator. */
function SortHeader({
  col,
  label,
  title,
  active,
  desc,
  onSort,
  hideClass,
  left,
}: {
  col: SortCol;
  label: string;
  title: string;
  active: boolean;
  desc: boolean;
  onSort: (col: SortCol) => void;
  hideClass?: string;
  /** Left-align the header (used by the Instrument column). */
  left?: boolean;
}) {
  const cls = `sticky top-0 z-10 border-b border-slate-800 bg-gray-900 pb-2 pr-3 font-medium ${left ? 'text-left' : 'text-right'}${hideClass ?? ''}`;

  return (
    <th className={cls} aria-sort={active ? (desc ? 'descending' : 'ascending') : 'none'}>
      <button
        type="button"
        title={title}
        onClick={() => onSort(col)}
        className="group cursor-pointer whitespace-nowrap rounded text-xs font-medium text-slate-400 transition-colors hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
      >
        {label}
        <span
          className={`ml-1 inline-block transition-transform duration-200${
            active ? '' : ' opacity-0 group-hover:opacity-40'
          }${active && !desc ? ' rotate-180' : ''}`}
          aria-hidden="true"
        >
          {'\u25be'}
        </span>
      </button>
    </th>
  );
}

/**
 * Merged header for the stacked "P&L / XIRR" column: BOTH legacy sorts stay
 * clickable — "P&L" sorts by profit and loss, "XIRR p.a." by annualised
 * return — joined by a muted slash so the header still reads as one column.
 * At most one of the two is the active sort, so `aria-sort` lives on the th.
 */
function DualSortHeader({
  pnlActive,
  pnlDesc,
  xirrActive,
  xirrDesc,
  onSort,
}: {
  pnlActive: boolean;
  pnlDesc: boolean;
  xirrActive: boolean;
  xirrDesc: boolean;
  onSort: (col: SortCol) => void;
}) {
  const btnCls =
    'group cursor-pointer whitespace-nowrap rounded text-xs font-medium text-slate-400 transition-colors hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
  const arrow = (active: boolean, desc: boolean) => (
    <span
      className={`ml-1 inline-block transition-transform duration-200${
        active ? '' : ' opacity-0 group-hover:opacity-40'
      }${active && !desc ? ' rotate-180' : ''}`}
      aria-hidden="true"
    >
      {'\u25be'}
    </span>
  );
  return (
    <th
      className="sticky top-0 z-10 hidden border-b border-slate-800 bg-gray-900 pb-2 pr-3 text-right font-medium sm:table-cell"
      aria-sort={
        pnlActive
          ? pnlDesc
            ? 'descending'
            : 'ascending'
          : xirrActive
            ? xirrDesc
              ? 'descending'
              : 'ascending'
            : 'none'
      }
    >
      <button
        type="button"
        title="Sort this column by profit and loss"
        onClick={() => onSort('pnl')}
        className={btnCls}
      >
        P&L
        {arrow(pnlActive, pnlDesc)}
      </button>
      <span className="mx-1 text-xs text-slate-600" aria-hidden="true">
        {'/'}
      </span>
      <button
        type="button"
        title="Sort this column by annualised return (XIRR p.a.)"
        onClick={() => onSort('xirr')}
        className={btnCls}
      >
        XIRR p.a.
        {arrow(xirrActive, xirrDesc)}
      </button>
    </th>
  );
}

/**
 * Top-level name cell: Stocks & ETFs lead with the clean NSE ticker (company
 * name muted below); Mutual Funds lead with the scheme name and show the
 * category muted below. NPS shows its PRAN. Unchanged presentation.
 */
function NameCell({ row }: { row: InvestmentHoldingRow }) {
  const ticker = row.asset_class === 'stock' ? tickerOf(row.symbol) : null;
  const fullTitle = [row.name, row.category, row.folio ? `${row.asset_class === 'nps' ? 'PRAN ' : 'Folio '}${row.folio}` : null, row.instrument_key]
    .filter(Boolean)
    .join(' \u00b7 ');
  return (
    <>
      <span className="font-semibold text-gray-100" title={fullTitle}>
        {ticker ?? row.name}
      </span>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2">
        {ticker ? (
          <span className="max-w-[220px] truncate text-xs text-slate-400" title={fullTitle}>
            {row.name}
          </span>
        ) : row.asset_class === 'nps' && row.folio ? (
          <span className="max-w-[220px] truncate text-xs text-slate-400">PRAN {row.folio}</span>
        ) : row.category ? (
          <span className="max-w-[220px] truncate text-xs text-slate-400" title={row.category}>
            {row.category}
          </span>
        ) : null}
      </div>
    </>
  );
}

/** Account/folio caption for a clubbed child row ('Folio N' when none stored). */
function accountLabelOf(r: InvestmentHoldingRow, index: number): string {
  if (r.folio) return `${r.asset_class === 'nps' ? 'PRAN' : 'Folio'} ${r.folio}`;
  return `Folio ${index + 1}`;
}

/** Strict per-row figures — the arithmetic every cell already used.
 * `portfolioTotalMarket` (ALL classes, active owner) drives "% of port.";
 * `tabTotalMarket` (this tab only) drives the muted "% of class" sub-line. */
function figuresOf(
  r: InvestmentHoldingRow,
  portfolioTotalMarket: number,
  tabTotalMarket: number,
) {
  const inv = investedOf(r);
  const mv = pricedMarketOf(r);
  const avgCost =
    r.avg_cost_minor !== null
      ? r.avg_cost_minor
      : inv !== null && r.units > 0
        ? Math.round(inv / r.units)
        : null;
  return {
    investedMinor: inv,
    currentValueMinor: mv,
    avgCostMinor: avgCost,
    pnlMinor: inv !== null && mv !== null ? mv - inv : null,
    portfolioPct: mv !== null && portfolioTotalMarket > 0 ? (mv / portfolioTotalMarket) * 100 : null,
    classPct: mv !== null && tabTotalMarket > 0 ? (mv / tabTotalMarket) * 100 : null,
  };
}

/**
 * One row that is NOT clubbed — presentation unchanged from the flat table,
 * plus the subtle owner tag in the family view.
 */
function FlatRow({
  row,
  showOwner,
  isFamilyView,
  portfolioTotalMarket,
  tabTotalMarket,
  today,
  xirrBy,
  onSymbolSave,
  onMutated,
  onAddTxn,
  onViewTxns,
}: {
  row: InvestmentHoldingRow;
  showOwner: boolean;
  isFamilyView: boolean;
  /** Total market value of the WHOLE portfolio (all classes) for "% of port.". */
  portfolioTotalMarket: number;
  tabTotalMarket: number;
  today: string | null;
  xirrBy?: Map<string, number | null>;
  onSymbolSave?: (row: InvestmentHoldingRow, symbol: string) => Promise<void>;
  onMutated?: () => Promise<void> | void;
  /** Opens the "add a transaction" modal for this row. Omitted hides the menu item. */
  onAddTxn?: (row: InvestmentHoldingRow) => void;
  /** Opens this row's transaction drawer (view / edit its transactions).
   * Omitted hides the menu item. */
  onViewTxns?: (row: InvestmentHoldingRow) => void;
}) {
  const fig = figuresOf(row, portfolioTotalMarket, tabTotalMarket);
  const day = rowDayChangeOf(row);
  const ticker = row.asset_class === 'stock' ? tickerOf(row.symbol) : null;
  return (
    <tr className="[&>td]:border-t [&>td]:border-slate-800/70 transition-colors hover:bg-slate-800/40">
      <td className="py-3 pr-3 align-top">
        <div className="flex flex-wrap items-center gap-x-2">
          <NameCell row={row} />
          <NoteIcon notes={row.notes} />
          {showOwner || isFamilyView ? (
            <OwnerPill owner={row.portfolio_owner} prominent={false} />
          ) : null}
        </div>
        {!ticker && onSymbolSave && row.asset_class === 'stock' ? (
          <div className="mt-1.5">
            <SymbolEditor
              name={row.name}
              onSave={(symbol) => {
                void onSymbolSave(row, symbol);
              }}
            />
          </div>
        ) : null}
      </td>
      <NumericCells
        unitsText={unitsTextOf(row.units, row.asset_class)}
        investedMinor={fig.investedMinor}
        avgCostMinor={fig.avgCostMinor}
        ltpMinor={row.price_minor}
        priceAsOf={row.price_as_of ?? null}
        today={today}
        dayChangeMinor={day.minor}
        dayChangePct={day.pct}
        currentValueMinor={fig.currentValueMinor}
        portfolioPct={fig.portfolioPct}
        classPct={fig.classPct}
        pnlMinor={fig.pnlMinor}
        xirr={xirrBy?.get(holdingXirrKey(row)) ?? null}
        showXirr={Boolean(xirrBy)}
      />
      <td className="py-3 pl-1 text-right align-top">
        {onMutated ? (
          <HoldingRowMenu
            holding={row}
            onMutated={onMutated}
            onAddTxn={onAddTxn}
            onViewTxns={onViewTxns}
          />
        ) : null}
      </td>
    </tr>
  );
}

/**
 * A clubbed holding: one collapsed parent row (chevron, muted badge, rolled-up
 * numbers, combined XIRR) and — only when expanded — the child rows beneath it.
 */
function GroupRow({
  group,
  isFamilyView,
  expanded,
  onToggle,
  portfolioTotalMarket,
  tabTotalMarket,
  today,
  xirrBy,
  onMutated,
  onAddTxn,
  onViewTxns,
}: {
  group: GroupedHolding<InvestmentHoldingRow>;
  isFamilyView: boolean;
  expanded: boolean;
  onToggle: () => void;
  /** Forwarded to expanded child rows for their "% of port." share. */
  portfolioTotalMarket: number;
  tabTotalMarket: number;
  today: string | null;
  xirrBy?: Map<string, number | null>;
  onMutated?: () => Promise<void> | void;
  onAddTxn?: (row: InvestmentHoldingRow) => void;
  onViewTxns?: (row: InvestmentHoldingRow) => void;
}) {
  const first = group.children[0];

  return (
    <Fragment key={group.groupKey}>
      <tr
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
        tabIndex={0}
        aria-expanded={expanded}
        className={`cursor-pointer [&>td]:border-t [&>td]:border-slate-800/70 transition-colors hover:bg-slate-800/40 focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
          expanded ? 'bg-slate-800/40' : ''
        }`}
      >
        <td className="py-3 pr-3 align-top">
          <div className="flex flex-wrap items-center gap-x-2">
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={`${expanded ? 'Collapse' : 'Expand'} ${first.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggle();
              }}
              className="min-h-10 min-w-10 cursor-pointer rounded focus:outline-none focus:ring-2 focus:ring-blue-400/60"
            >
              <span aria-hidden className="text-sm text-slate-400">
                {expanded ? '\u25be' : '\u25b8'}
              </span>
            </button>
            <NameCell row={first} />
            <span className={PILL_CLS}>
              {group.ownerCount > 1
                ? `${group.ownerCount} accounts`
                : `${group.children.length} folios`}
            </span>
          </div>
        </td>
        <NumericCells
          unitsText={unitsTextOf(group.units, first.asset_class)}
          investedMinor={group.investedMinor}
          avgCostMinor={group.avgCostMinor}
          ltpMinor={group.ltpMinor}
          priceAsOf={group.latestPriceAsOf}
          today={today}
          dayChangeMinor={group.dayChangeMinor}
          dayChangePct={group.dayChangePct}
          currentValueMinor={group.currentValueMinor}
          portfolioPct={group.portfolioPct}
          classPct={tabTotalMarket > 0 ? (group.currentValueMinor / tabTotalMarket) * 100 : null}
          pnlMinor={group.pnlMinor}
          // Grouped rows only ever show the combined XIRR; the table never
          // averages child XIRRs. Nothing computable ⇒ em dash.
          xirr={group.xirr}
          showXirr={group.xirr !== null}
        />
      </tr>
      {expanded
        ? group.children.map((child, i) => (
            <ChildRow
              key={`${child.portfolio_owner}:${child.instrument_key}:${i}`}
              row={child}
              index={i}
              isFamilyView={isFamilyView}
              portfolioTotalMarket={portfolioTotalMarket}
              tabTotalMarket={tabTotalMarket}
              today={today}
              xirrBy={xirrBy}
              onMutated={onMutated}
              onAddTxn={onAddTxn}
              onViewTxns={onViewTxns}
            />
          ))
        : null}
    </Fragment>
  );
}

/**
 * A clubbed child row: indented under its parent, carrying the ACCOUNT (owner /
 * folio) rather than repeating the holding name, with its own numbers and its
 * own per-folio XIRR.
 */
function ChildRow({
  row,
  index,
  isFamilyView,
  portfolioTotalMarket,
  tabTotalMarket,
  today,
  xirrBy,
  onMutated,
  onAddTxn,
  onViewTxns,
}: {
  row: InvestmentHoldingRow;
  index: number;
  isFamilyView: boolean;
  /** Total market value of the WHOLE portfolio (all classes) for "% of port.". */
  portfolioTotalMarket: number;
  tabTotalMarket: number;
  today: string | null;
  xirrBy?: Map<string, number | null>;
  onMutated?: () => Promise<void> | void;
  onAddTxn?: (row: InvestmentHoldingRow) => void;
  onViewTxns?: (row: InvestmentHoldingRow) => void;
}) {
  const fig = figuresOf(row, portfolioTotalMarket, tabTotalMarket);
  const day = rowDayChangeOf(row);
  return (
    <tr className="[&>td]:border-t [&>td]:border-slate-800/70 [&>td:first-child]:border-l-2 [&>td:first-child]:border-l-blue-500/40 bg-slate-900/60">
      <td className="py-2.5 pl-7 pr-3 align-top">
        {isFamilyView ? (
          <div className="flex flex-wrap items-center gap-x-2">
            <OwnerPill owner={row.portfolio_owner} prominent />
            <span className="text-xs text-slate-400">{accountLabelOf(row, index)}</span>
            <NoteIcon notes={row.notes} />
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-2">
            <span className="text-sm text-gray-200">{accountLabelOf(row, index)}</span>
            <span className="text-xs text-slate-400">{labelOf(row.portfolio_owner)}</span>
            <NoteIcon notes={row.notes} />
          </div>
        )}
      </td>
      <NumericCells
        unitsText={unitsTextOf(row.units, row.asset_class)}
        investedMinor={fig.investedMinor}
        avgCostMinor={fig.avgCostMinor}
        ltpMinor={row.price_minor}
        priceAsOf={row.price_as_of ?? null}
        today={today}
        dayChangeMinor={day.minor}
        dayChangePct={day.pct}
        currentValueMinor={fig.currentValueMinor}
        portfolioPct={fig.portfolioPct}
        classPct={fig.classPct}
        pnlMinor={fig.pnlMinor}
        xirr={xirrBy?.get(holdingXirrKey(row)) ?? null}
        showXirr={Boolean(xirrBy)}
      />
      <td className="py-2.5 pl-1 text-right align-top">
        {onMutated ? (
          <HoldingRowMenu
            holding={row}
            onMutated={onMutated}
            onAddTxn={onAddTxn}
            onViewTxns={onViewTxns}
          />
        ) : null}
      </td>
    </tr>
  );
}

/**
 * Inline NSE ticker editor for a stock whose symbol could not be resolved.
 * The ticker is stored in investment_holdings.symbol so later live-price
 * refreshes skip the Yahoo symbol search. The trigger is a subtle text link.
 */
function SymbolEditor({ name, onSave }: { name: string; onSave: (symbol: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  if (!open) {
    return (
      <button
        type="button"
        className={TICKER_LINK_CLS}
        onClick={() => setOpen(true)}
        aria-label={`Set the NSE ticker for ${name}`}
      >
        Set NSE ticker
      </button>
    );
  }
  return (
    <form
      className="mt-1 flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = value.trim();
        if (!trimmed) return;
        onSave(trimmed);
        setOpen(false);
        setValue('');
      }}
    >
      <label className="sr-only" htmlFor={`symbol-${name}`}>NSE ticker</label>
      <input
        id={`symbol-${name}`}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="e.g. RELIANCE.NS"
        className={`${FIELD_CLS} w-40`}
      />
      <button type="submit" className={SAVE_CLS}>Save</button>
      <button
        type="button"
        className={EDIT_CLS}
        onClick={() => {
          setOpen(false);
          setValue('');
        }}
      >
        Cancel
      </button>
    </form>
  );
}

/**
 * Read-only holdings detail table for one asset class / owner, fed by
 * HoldingsBrowser (already filtered + sorted). Kite-style decluttered layout:
 * stacked two-line numeric columns (primary figure + muted sub-line), hairline
 * row dividers, hover highlight, a sticky Total footer, and no repeated
 * per-row noise (no weight bar column, no repeated folio lines).
 *
 * Strict P&L math: a row contributes ONLY when it has both a purchase cost
 * and a priced market value; otherwise the cell renders a muted "—".
 *
 * Instrument column: Stocks & ETFs lead with the clean NSE ticker (bold) and
 * the company name muted below (sub-industry kept in the title tooltip);
 * Mutual Funds lead with the scheme name and show the category muted below.
 * The owner tag is hidden when only one owner exists.
 *
 * Clubbed Holdings (Part 2 of 2): rows sharing an ISIN/symbol/name are folded
 * by lib/investments/groupHoldings into ONE parent row that starts COLLAPSED and
 * carries the rolled-up numbers, a muted "3 accounts" / "3 folios" badge and the
 * combined XIRR of the group's merged cash flows (never an average of child
 * XIRRs). Clicking the row or its chevron expands the children underneath
 * (indented, left-bordered, account-labelled instead of repeating the holding
 * name). "% of port." sorts and reports the share of the TOTAL portfolio
 * (all asset classes, active owner — Value-Research style, so a tab's Total
 * row sums to its portfolio share, not 100%), with a muted "% of class"
 * sub-line against this tab's total.
 *
 * Responsive columns keep mobile overflow-free: Instrument, 1D change and
 * Cur. value/Qty (with the mobile-only stacked P&L line) always render;
 * % of port. and P&L/XIRR appear from sm; LTP and Invested/Avg. cost from md.
 * Every signed money/% cell is `whitespace-nowrap tabular-nums` so a `+` sign
 * can never split onto its own line.
 *
 * The sticky <tfoot> totals sum the TOP-LEVEL rows only (the groups partition
 * `rows`, so an expanded child is never counted twice).
 */
export default function HoldingsDetailTable({
  rows,
  owner,
  ownersCount,
  today,
  onSymbolSave,
  onMutated,
  onAddTxn,
  onViewTxns,
  xirrBy,
  computeGroupXirr,
  portfolioTotalMarket,
}: {
  rows: InvestmentHoldingRow[];
  owner: string;
  /** Number of distinct owners — the family-view owner tag shows only when > 1. */
  ownersCount?: number;
  /** Today's YYYY-MM-DD (from useToday); price-freshness captions need it. */
  today?: string | null;
  /** Persist a manually supplied NSE ticker; omitted when editing is unavailable. */
  onSymbolSave?: (row: InvestmentHoldingRow, symbol: string) => Promise<void>;
  /** Per-row '⋮' menu refetch handler (note edit / remove). Omitted hides the
   * action column entirely. */
  onMutated?: () => Promise<void> | void;
  /** Opens the "add a transaction" modal for a clicked holding. Omitted keeps
   * that menu item hidden. */
  onAddTxn?: (row: InvestmentHoldingRow) => void;
  /** Opens the per-row transaction drawer for a clicked holding (view / edit
   * its transactions). Omitted keeps that menu item hidden. */
  onViewTxns?: (row: InvestmentHoldingRow) => void;
  /** Per-holding XIRR rates keyed by `${portfolio_owner}|${instrument_key}`. */
  xirrBy?: Map<string, number | null>;
  /**
   * XIRR for a clubbed group computed from the group's MERGED cash flows
   * (supplied by HoldingsBrowser). Child XIRRs are never averaged; omit it and
   * grouped rows render an em dash.
   */
  computeGroupXirr?: GroupXirrCompute<GroupableHoldingInput>;
  /** Total priced market value of the WHOLE portfolio (all asset classes,
   * active owner) — the "% of port." denominator (Value-Research style). */
  portfolioTotalMarket: number;
}) {
  // Clubbed rows start COLLAPSED: nothing is expanded on mount or on re-sort.
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  // Sort persists across reloads. useSyncExternalStore reads localStorage
  // without a setState-in-effect and stays SSR-safe (server snapshot: null).
  const [sortOverride, setSortOverride] = useState<SortState | null>(null);
  const storedRaw = useSyncExternalStore(
    subscribeToSortStore,
    () => {
      try {
        return window.localStorage.getItem(SORT_STORE_KEY);
      } catch {
        return null;
      }
    },
    () => null,
  );
  const sort = useMemo(
    () => (sortOverride !== null ? sortOverride : parseStoredSort(storedRaw)),
    [sortOverride, storedRaw],
  );

  const isFamilyView = owner === 'all';

  // Owner tag only when multiple owners exist in one "all" view.
  const showOwner = owner === 'all' && ownersCount !== undefined && ownersCount > 1;

  // "% of port." is measured against the TOTAL portfolio (all classes, active
  // owner), supplied by HoldingsBrowser; this tab's own total drives the muted
  // "% of class" sub-line. Both are monotonic rescalings of the same values,
  // so row order is stable across sorts either way.
  const tabTotalMarket = useMemo(
    () => rows.reduce((sum, r) => sum + (pricedMarketOf(r) ?? 0), 0),
    [rows],
  );

  const groups = useMemo(
    () => groupHoldings(rows, portfolioTotalMarket, computeGroupXirr ? { computeGroupXirr } : {}),
    [rows, portfolioTotalMarket, computeGroupXirr],
  );

  // Sorting applies to TOP-LEVEL rows only; children keep their own ordering.
  // Numeric metrics sort by value; the name metric sorts by upper-cased text.
  const orderedGroups = useMemo(() => {
    const list = [...groups];
    const metric = SORT_METRICS[sort.col];
    list.sort((a, b) => {
      const av = metric(a);
      const bv = metric(b);
      const cmp =
        typeof av === 'string' || typeof bv === 'string'
          ? String(av).localeCompare(String(bv))
          : (av as number) - (bv as number);
      return (sort.desc ? -cmp : cmp) || a.groupKey.localeCompare(b.groupKey);
    });
    return list;
  }, [groups, sort]);

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const changeSort = (col: SortCol) => {
    const next: SortState =
      sort.col === col ? { col, desc: !sort.desc } : { col, desc: true };
    setSortOverride(next);
    try {
      window.localStorage.setItem(SORT_STORE_KEY, JSON.stringify(next));
    } catch {
      // Storage unavailable: the in-memory sort still applies this session.
    }
  };

  if (rows.length === 0) {
    return (
      <p className="text-sm text-gray-400">
        No holdings match this view. Upload a Value Research Holdings Statement (.xls) on the
        Investments page.
      </p>
    );
  }

  // Totals come from the TOP-LEVEL rows only. The groups partition `rows`, so
  // walking each group once never double-counts an expanded child, and the
  // strict P&L math is unchanged (a row counts only when it has BOTH cost and
  // price; a price-only row is excluded from P&L but still in Cur. value).
  let invested = 0;
  let market = 0;
  let pnl = 0;
  let pnlInvested = 0;
  let unitsTotal = 0;
  for (const g of orderedGroups) {
    for (const r of g.children) {
      const inv = investedOf(r);
      const mv = pricedMarketOf(r);
      if (inv !== null) invested += inv;
      if (mv !== null) market += mv;
      if (typeof r.units === 'number' && Number.isFinite(r.units)) unitsTotal += r.units;
      if (inv !== null && mv !== null) {
        pnl += mv - inv;
        pnlInvested += inv;
      }
    }
  }
  const totalPct = pnlPctLabel(pnl, pnlInvested);
  // Footer sub-lines mirror the stacked columns: avg. cost under Invested,
  // total qty under Cur. value. One tab = one asset class, so the qty
  // precision follows the first row's class.
  const totalAvgCost = unitsTotal > 0 ? Math.round(invested / unitsTotal) : null;
  const totalUnitsText =
    rows.length > 0 ? unitsTextOf(unitsTotal, rows[0].asset_class) : null;
  // Total-row "% of port." = this tab's market as a share of the TOTAL
  // portfolio (Value-Research style: a tab sums to its portfolio share, not
  // 100%); the muted sub-line keeps the 100%-of-class reading.
  const totalPortPct =
    portfolioTotalMarket > 0 ? `${((market / portfolioTotalMarket) * 100).toFixed(1)}%` : null;

  return (
    <div className="min-w-0">
      <div className="overflow-x-auto max-h-[calc(100vh-260px)] overflow-y-auto">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr className="text-left text-xs text-slate-400">
              <SortHeader
                col="name"
                label="Instrument"
                title="Sort this column by name"
                active={sort.col === 'name'}
                desc={sort.desc}
                onSort={changeSort}
                left
              />
              <th className="sticky top-0 z-10 whitespace-nowrap border-b border-slate-800 bg-gray-900 pb-2 pr-3 text-right font-medium hidden md:table-cell">LTP</th>
              <SortHeader
                col="dayChange"
                label="1D change"
                title="Sort this column by 1-day change"
                active={sort?.col === 'dayChange'}
                desc={sort?.desc ?? true}
                onSort={changeSort}
              />
              <SortHeader
                col="invested"
                label="Invested / Avg. cost"
                title="Sort this column by invested amount (avg. cost stacks under it)"
                active={sort?.col === 'invested'}
                desc={sort?.desc ?? true}
                onSort={changeSort}
                hideClass=" hidden md:table-cell"
              />
              <SortHeader
                col="value"
                label="Cur. value / Qty"
                title="Sort this column by current value (quantity stacks under it)"
                active={sort?.col === 'value'}
                desc={sort?.desc ?? true}
                onSort={changeSort}
              />
              <SortHeader
                col="share"
                label="% of port."
                title="Share of the TOTAL portfolio (all asset classes, active owner); the muted sub-line is the share of this tab"
                active={sort?.col === 'share'}
                desc={sort?.desc ?? true}
                onSort={changeSort}
                hideClass=" hidden sm:table-cell"
              />
              <DualSortHeader
                pnlActive={sort.col === 'pnl'}
                pnlDesc={sort.desc}
                xirrActive={sort.col === 'xirr'}
                xirrDesc={sort.desc}
                onSort={changeSort}
              />
              {onMutated ? (
                <th className="sticky top-0 z-10 border-b border-slate-800 bg-gray-900 w-12 pb-2 pr-1 font-medium" aria-label="Row actions" />
              ) : null}
            </tr>
          </thead>
          <tbody className="text-gray-200">
            {orderedGroups.map((g) =>
              g.isGrouped ? (
                <GroupRow
                  key={g.groupKey}
                  group={g}
                  isFamilyView={isFamilyView}
                  expanded={expandedKeys.has(g.groupKey)}
                  onToggle={() => toggleExpand(g.groupKey)}
                  portfolioTotalMarket={portfolioTotalMarket}
                  tabTotalMarket={tabTotalMarket}
                  today={today ?? null}
                  xirrBy={xirrBy}
                  onMutated={onMutated}
                  onAddTxn={onAddTxn}
                  onViewTxns={onViewTxns}
                />
              ) : (
                <FlatRow
                  key={g.groupKey}
                  row={g.children[0]}
                  showOwner={showOwner}
                  isFamilyView={isFamilyView}
                  portfolioTotalMarket={portfolioTotalMarket}
                  tabTotalMarket={tabTotalMarket}
                  today={today ?? null}
                  xirrBy={xirrBy}
                  onSymbolSave={onSymbolSave}
                  onMutated={onMutated}
                  onAddTxn={onAddTxn}
                  onViewTxns={onViewTxns}
                />
              ),
            )}
          </tbody>
          <tfoot>
            <tr className="text-gray-100">
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-sm font-semibold">
                Total
              </td>
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular hidden md:table-cell" />
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular whitespace-nowrap" />
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular whitespace-nowrap hidden md:table-cell">
                {formatINR(invested)}
                {totalAvgCost !== null ? (
                  <span className="block text-xs font-normal text-slate-500">{formatINR(totalAvgCost)}</span>
                ) : null}
              </td>
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular whitespace-nowrap font-semibold">
                {formatINR(market)}
                {totalUnitsText !== null ? (
                  <span className="block text-xs font-normal text-slate-500">{totalUnitsText}</span>
                ) : null}
              </td>
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular whitespace-nowrap hidden sm:table-cell text-slate-400">
                {totalPortPct !== null ? totalPortPct : '\u2014'}
                <span className="block text-xs text-slate-500">{tabTotalMarket > 0 ? '100.0%' : '\u2014'}</span>
              </td>
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular whitespace-nowrap hidden sm:table-cell">
                <span className={pnlTone(pnl)}>{formatINRSigned(pnl)}</span>
                <span className="block text-xs font-normal text-slate-500">
                  {totalPct !== null ? totalPct : '\u2014'}
                </span>
              </td>
              {onMutated ? (
                <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-1" />
              ) : null}
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function investedOf(r: InvestmentHoldingRow): number | null {
  if (r.purchase_cost_minor !== null) return r.purchase_cost_minor;
  if (r.avg_cost_minor !== null && r.units > 0) return Math.round(r.avg_cost_minor * r.units);
  return null;
}

/** Market value ONLY when a price and units exist — never a cost fallback. */
function pricedMarketOf(r: InvestmentHoldingRow): number | null {
  if (r.price_minor === null || r.units <= 0) return null;
  return Math.round(r.price_minor * r.units);
}

function labelOf(owner: string): string {
  return owner === 'unknown' ? owner : owner.charAt(0).toUpperCase() + owner.slice(1);
}