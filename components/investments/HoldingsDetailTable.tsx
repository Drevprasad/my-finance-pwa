'use client';

import { Fragment, useMemo, useState, useSyncExternalStore } from 'react';
import { formatINR, formatINRSigned } from '@/lib/money';
import HoldingRowMenu from '@/components/investments/HoldingRowMenu';
import { holdingXirrKey, xirrDisplayable, xirrTone } from '@/lib/investments/xirr';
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

function pnlPillCls(pnl: number): string {
  return pnl >= 0 ? 'bg-emerald-500/10 text-emerald-400' : 'bg-red-500/10 text-red-400';
}

/** Compact signed % string for the P&L pill. */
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
 * The seven numeric cells shared by clubbed parent rows and child rows, so both
 * keep the same column order, `tabular` formatting and responsive hiding.
 * `null` renders a muted "\u2014"; the mobile stacked P&L under Cur. value is
 * unchanged. `showXirr` is false when no XIRR source is wired at all.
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
  portfolioPct: number | null;
  pnlMinor: number | null;
  xirr: number | null;
  showXirr: boolean;
}) {
  const pct = pnlPctLabel(pnlMinor ?? 0, investedMinor);
  const xTone = xirrTone(xirr);
  const dayTone =
    dayChangeMinor === null || dayChangeMinor === 0
      ? 'text-slate-400'
      : dayChangeMinor > 0
        ? 'text-emerald-400'
        : 'text-red-400';
  const dayPctLabel = pctRatioLabel(dayChangePct);
  return (
    <>
      <td className="py-3 pr-3 text-right tabular hidden sm:table-cell">{unitsText}</td>
      <td className="py-3 pr-3 text-right tabular hidden lg:table-cell">
        {avgCostMinor !== null ? formatINR(avgCostMinor) : '\u2014'}
      </td>
      <td className="py-3 pr-3 text-right tabular">
        <span className={dayTone}>
          {dayChangeMinor !== null ? formatINRSigned(dayChangeMinor) : '\u2014'}
        </span>
        {dayPctLabel !== null ? (
          <span className="block text-xs text-slate-500">{dayPctLabel}</span>
        ) : null}
      </td>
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
      <td className="py-3 pr-3 text-right tabular hidden md:table-cell">
        {investedMinor !== null ? formatINR(investedMinor) : '\u2014'}
      </td>
      <td className="py-3 pr-3 text-right tabular">
        <span className="font-semibold text-gray-100">
          {currentValueMinor !== null ? formatINR(currentValueMinor) : '\u2014'}
        </span>
        {/* Mobile-only stacked P&L (the separate P&L column is sm+). */}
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
      <td className="py-3 pr-3 text-right tabular hidden sm:table-cell text-slate-400">
        {shareLabel(portfolioPct)}
      </td>
      <td className="py-3 pr-3 text-right tabular hidden sm:table-cell">
        {pnlMinor !== null ? (
          <>
            <span className={pnlTone(pnlMinor)}>{formatINRSigned(pnlMinor)}</span>
            {pct !== null ? (
              <span className={`ml-1.5 ${PILL_CLS} ${pnlPillCls(pnlMinor)}`}>{pct}</span>
            ) : null}
          </>
        ) : (
          <span className="text-slate-400">\u2014</span>
        )}
      </td>
      <td className="py-3 text-right tabular hidden xl:table-cell">
        <span
          className={
            xTone === 'pos'
              ? 'text-emerald-400'
              : xTone === 'neg'
                ? 'text-red-400'
                : 'text-slate-400'
          }
        >
          {showXirr ? formatXirrShort(xirr) : '\u2014'}
        </span>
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
        className="group cursor-pointer rounded text-xs font-medium text-slate-400 transition-colors hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-400/60"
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

/** Strict per-row figures — the arithmetic every cell already used. */
function figuresOf(r: InvestmentHoldingRow, tabTotalMarket: number) {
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
    portfolioPct: mv !== null && tabTotalMarket > 0 ? (mv / tabTotalMarket) * 100 : null,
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
  const fig = figuresOf(row, tabTotalMarket);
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
  tabTotalMarket: number;
  today: string | null;
  xirrBy?: Map<string, number | null>;
  onMutated?: () => Promise<void> | void;
  onAddTxn?: (row: InvestmentHoldingRow) => void;
  onViewTxns?: (row: InvestmentHoldingRow) => void;
}) {
  const fig = figuresOf(row, tabTotalMarket);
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
 * single-line numeric columns, hairline row dividers, hover highlight, a
 * sticky Total footer, and no repeated per-row noise (no "units", no per-row
 * "as of" dates, no weight bar column).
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
 * name). A "% of Portfolio" column sorts and reports the share of THIS tab's
 * total market value.
 *
 * Responsive columns keep mobile overflow-free: 2 columns (Instrument left,
 * Current Value + stacked P&L right); every other numeric column appears
 * progressively (Qty sm, LTP/Invested md, Avg. cost lg, XIRR xl).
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

  // "% of portfolio" is measured against the ACTIVE TAB's total market value:
  // every row counts, so the column sums to 100% and stays stable across sorts.
  const tabTotalMarket = useMemo(
    () => rows.reduce((sum, r) => sum + (pricedMarketOf(r) ?? 0), 0),
    [rows],
  );

  const groups = useMemo(
    () => groupHoldings(rows, tabTotalMarket, computeGroupXirr ? { computeGroupXirr } : {}),
    [rows, tabTotalMarket, computeGroupXirr],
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
  for (const g of orderedGroups) {
    for (const r of g.children) {
      const inv = investedOf(r);
      const mv = pricedMarketOf(r);
      if (inv !== null) invested += inv;
      if (mv !== null) market += mv;
      if (inv !== null && mv !== null) {
        pnl += mv - inv;
        pnlInvested += inv;
      }
    }
  }
  const totalPct = pnlPctLabel(pnl, pnlInvested);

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
              <th className="sticky top-0 z-10 border-b border-slate-800 bg-gray-900 pb-2 pr-3 text-right font-medium hidden sm:table-cell">Qty</th>
              <th className="sticky top-0 z-10 border-b border-slate-800 bg-gray-900 pb-2 pr-3 text-right font-medium hidden lg:table-cell">Avg. cost</th>
              <SortHeader
                col="dayChange"
                label="1D change"
                title="Sort this column by 1-day change"
                active={sort?.col === 'dayChange'}
                desc={sort?.desc ?? true}
                onSort={changeSort}
              />
              <th className="sticky top-0 z-10 border-b border-slate-800 bg-gray-900 pb-2 pr-3 text-right font-medium hidden md:table-cell">LTP</th>
              <SortHeader
                col="invested"
                label="Invested"
                title="Sort this column by invested amount"
                active={sort?.col === 'invested'}
                desc={sort?.desc ?? true}
                onSort={changeSort}
                hideClass=" hidden md:table-cell"
              />
              <SortHeader
                col="value"
                label="Cur. value"
                title="Sort this column by current value"
                active={sort?.col === 'value'}
                desc={sort?.desc ?? true}
                onSort={changeSort}
              />
              <SortHeader
                col="share"
                label="% of port."
                title="Sort this column by share of this tab's portfolio"
                active={sort?.col === 'share'}
                desc={sort?.desc ?? true}
                onSort={changeSort}
                hideClass=" hidden sm:table-cell"
              />
              <SortHeader
                col="pnl"
                label="P&L"
                title="Sort this column by profit and loss"
                active={sort?.col === 'pnl'}
                desc={sort?.desc ?? true}
                onSort={changeSort}
                hideClass=" hidden sm:table-cell"
              />
              <SortHeader
                col="xirr"
                label="XIRR p.a."
                title="Sort this column by annualised return"
                active={sort?.col === 'xirr'}
                desc={sort?.desc ?? true}
                onSort={changeSort}
                hideClass=" hidden xl:table-cell"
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
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right hidden sm:table-cell" />
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right hidden lg:table-cell" />
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular" />
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right hidden md:table-cell" />
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular hidden md:table-cell">
                {formatINR(invested)}
              </td>
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular font-semibold">
                {formatINR(market)}
              </td>
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular hidden sm:table-cell text-slate-400">
                {tabTotalMarket > 0 ? '100.0%' : '—'}
              </td>
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 pr-3 text-right tabular hidden sm:table-cell">
                <span className={pnlTone(pnl)}>{formatINRSigned(pnl)}</span>
                {totalPct !== null ? (
                  <span className={`ml-1.5 ${PILL_CLS} ${pnlPillCls(pnl)}`}>{totalPct}</span>
                ) : null}
              </td>
              <td className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-gray-900 py-3 text-right hidden xl:table-cell" />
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