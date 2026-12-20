'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { getSupabase } from '@/lib/supabase';
import { Banner } from '@/components/ui';
import { MINOR_PER_RUPEE, formatINR } from '@/lib/money';
import HoldingTxnModal from '@/components/investments/HoldingTxnModal';
import type {
  InvestmentHoldingRow,
  InvestmentTransactionRow,
  VrTxnType,
} from '@/lib/investments/types';
import type { TxnUndoPayload } from '@/components/investments/TxnUndoToast';

/**
 * Per-Row `⋮` menu → "Edit / view transactions" (Part 3 of 3).
 *
 * A right-hand slide-over drawer scoped to ONE clicked holding. It lists that
 * holding's own `investment_transactions` rows newest-first and allows inline
 * edit / delete, each followed by a safe unit + cost delta on the clicked
 * `investment_holdings` row. Zero SQL changes and no new packages: every write
 * uses the existing tables through the RLS-scoped client (`getSupabase()`).
 *
 * Two schema facts drive the matching rules:
 *  - `investment_transactions` has NO `symbol` column, so scoping is
 *    `portfolio_owner` + (`holding_id`, else `instrument_key` when present,
 *    else a case-insensitive `name` match).
 *  - `txn_type` CHECK allows only buy/sell/split/bonus/dividend/switch/expense/
 *    demerger_in/demerger_out, so the edit form only offers those kinds.
 */

const TXN_COLS =
  'id, portfolio_owner, holding_id, txn_date, txn_type, instrument_key, name, units, price_minor, amount_minor';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "18 Dec 2024" from a YYYY-MM-DD date; the raw value when unparseable. */
function dayLabel(iso: string): string {
  const p = iso.slice(0, 10).split('-').map(Number);
  if (p.length !== 3 || Number.isNaN(p[0]) || Number.isNaN(p[1])) return iso;
  return `${p[2]} ${MONTHS[p[1] - 1] ?? ''} ${p[0]}`.trim();
}

function ownerLabel(owner: string): string {
  return owner === 'unknown' ? owner : owner.charAt(0).toUpperCase() + owner.slice(1);
}

/** An editable transaction kind and its cash / unit semantics. */
interface Kind {
  /** Value written to `investment_transactions.txn_type`. */
  key: VrTxnType;
  label: string;
  /** True when the kind moves units (buy/sell/bonus/split). */
  movesUnits: boolean;
  /** True when cash leaves the owner (buy/expense). */
  outflow: boolean;
  /** True when the kind has no cash leg at all (bonus/split). */
  noCash: boolean;
}

const KINDS: Kind[] = [
  { key: 'buy', label: 'Buy', movesUnits: true, outflow: true, noCash: false },
  { key: 'sell', label: 'Sell / redeem', movesUnits: true, outflow: false, noCash: false },
  { key: 'dividend', label: 'Dividend', movesUnits: false, outflow: false, noCash: false },
  { key: 'bonus', label: 'Bonus issue', movesUnits: true, outflow: false, noCash: true },
  { key: 'split', label: 'Split', movesUnits: true, outflow: false, noCash: true },
  { key: 'expense', label: 'Expense / charge', movesUnits: false, outflow: true, noCash: false },
];

const KIND_BY_KEY = new Map<VrTxnType, Kind>(KINDS.map((k) => [k.key, k]));

/** Metadata for a stored txn_type; unknown values fall back to 'Buy' metadata
 * only for the EDIT form defaults — display falls back to the raw label. */
function kindOf(type: string): Kind | null {
  return KIND_BY_KEY.get(type as VrTxnType) ?? null;
}

/** DB sign convention: buy/expense negative, sell/dividend positive, and
 * bonus/split carry no cash leg (same rules as HoldingTxnModal). */
function signedMinor(kind: Kind | null, minor: number): number {
  if (kind === null || kind.noCash) return 0;
  return kind.outflow ? -Math.abs(minor) : Math.abs(minor);
}

/** "1,234.56"-style text into paise; null when blank or unparseable.
 * String-based (never parseFloat) to match the project convention. */
function rupeesToMinor(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * MINOR_PER_RUPEE);
}

/** Units text into a finite number; null when blank or unparseable. */
function unitsOf(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Never a negative holding figure: units and cost clamp at zero. */
function clampUnits(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function clampMinor(v: number): number {
  return Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}

/** This transaction row belongs to the clicked holding.
 * `holding_id` is the strongest link (manual writes set it to the holding's
 * own id); otherwise the owner must match and the instrument must agree —
 * `instrument_key` when the row has one, else a case-insensitive name match
 * (there is no symbol column on investment_transactions). */
function matchesHolding(t: InvestmentTransactionRow, h: InvestmentHoldingRow): boolean {
  if (t.portfolio_owner !== h.portfolio_owner) return false;
  if (t.holding_id !== null && t.holding_id === h.id) return true;
  if (t.instrument_key && t.instrument_key === h.instrument_key) return true;
  const a = (t.name ?? '').trim().toLowerCase();
  const b = (h.name ?? '').trim().toLowerCase();
  return a !== '' && a === b;
}

const FIELD_CLS =
  'min-h-10 w-full rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const ROW_CLS = 'border-t border-slate-800/70 px-3 py-2.5';
const TYPE_BADGE =
  'rounded-full bg-slate-800/70 px-1.5 py-0.5 text-xs font-semibold text-slate-300';
const LINK_CLS =
  'inline-flex min-h-10 items-center rounded px-2 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60';
const LINK_EDIT_CLS = `${LINK_CLS} text-blue-400 hover:text-blue-300`;
const LINK_DELETE_CLS = `${LINK_CLS} text-red-400 hover:text-red-300`;
const LINK_SAVE_CLS = `${LINK_CLS} rounded-lg bg-blue-600 px-2 text-white hover:bg-blue-500`;
const LINK_CANCEL_CLS = `${LINK_CLS} rounded-lg border border-slate-700/80 px-2 text-slate-300 hover:text-white`;
const HINT_CLS = 'mt-1 text-[11px] text-slate-400';
const OWNER_BADGE =
  'rounded-full bg-slate-800/70 px-1.5 py-0.5 text-xs font-semibold text-slate-300';
const CLOSE_CLS =
  'min-h-10 min-w-10 cursor-pointer rounded-lg border border-slate-700/80 text-slate-300 transition-colors hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60';

/** Asset class label for the drawer subtitle. */
const ASSET_LABEL: Record<string, string> = {
  mf: 'Mutual fund',
  stock: 'Stock',
  sgb: 'SGB',
  nps: 'NPS',
};

/**
 * Right-edge slide-over shell. Backdrop click and Escape both close; the panel
 * animates in from the right edge on the first paint (no new dependency).
 */
function DrawerShell({
  ariaLabel,
  busy,
  onClose,
  children,
}: {
  ariaLabel: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(raf);
  }, []);
  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/60"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        className={`fixed inset-y-0 right-0 w-full max-w-md overflow-y-auto border-l border-slate-700/80 bg-gray-900 shadow-2xl transition-transform duration-200 ease-out ${
          shown ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Values collected by the inline edit form. */
interface EditValues {
  txnDate: string;
  type: VrTxnType;
  unitsText: string;
  priceText: string;
  amountText: string;
}

/**
 * One transaction row expanded into inline inputs (Date, Type, Units, Price/NAV,
 * Amount) with Save / Cancel. No window.confirm anywhere; the row is replaced in
 * place so the drawer stays open and the table underneath can refetch.
 */
function EditableRow({
  row,
  onSave,
  onCancel,
}: {
  row: InvestmentTransactionRow;
  onSave: (values: EditValues) => Promise<void>;
  onCancel: () => void;
}) {
  const [txnDate, setTxnDate] = useState(row.txn_date);
  const [type, setType] = useState<VrTxnType>(row.txn_type);
  const [unitsText, setUnitsText] = useState(row.units !== null ? String(row.units) : '');
  const [priceText, setPriceText] = useState(
    row.price_minor !== null ? String(row.price_minor / MINOR_PER_RUPEE) : '',
  );
  const [amountText, setAmountText] = useState(String(Math.abs(row.amount_minor) / MINOR_PER_RUPEE));
  const id = row.id;

  return (
    <div className={`${ROW_CLS} bg-slate-900/60`}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="min-w-0">
          <label htmlFor={`d-date-${id}`} className="mb-1 block text-xs font-medium text-gray-400">
            Date
          </label>
          <input
            id={`d-date-${id}`}
            type="date"
            value={txnDate}
            onChange={(e) => setTxnDate(e.target.value)}
            className={FIELD_CLS}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor={`d-type-${id}`} className="mb-1 block text-xs font-medium text-gray-400">
            Type
          </label>
          <select
            id={`d-type-${id}`}
            value={type}
            onChange={(e) => setType(e.target.value as VrTxnType)}
            className={FIELD_CLS}
          >
            {KINDS.map((k) => (
              <option key={k.key} value={k.key}>
                {k.label}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0">
          <label htmlFor={`d-units-${id}`} className="mb-1 block text-xs font-medium text-gray-400">
            Units
          </label>
          <input
            id={`d-units-${id}`}
            type="number"
            step="any"
            inputMode="decimal"
            value={unitsText}
            onChange={(e) => setUnitsText(e.target.value)}
            placeholder="0"
            className={FIELD_CLS}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor={`d-price-${id}`} className="mb-1 block text-xs font-medium text-gray-400">
            Price / NAV (₹)
          </label>
          <input
            id={`d-price-${id}`}
            type="number"
            step="any"
            inputMode="decimal"
            value={priceText}
            onChange={(e) => setPriceText(e.target.value)}
            placeholder="0.00"
            className={FIELD_CLS}
          />
        </div>
        <div className="min-w-0 sm:col-span-2">
          <label htmlFor={`d-amount-${id}`} className="mb-1 block text-xs font-medium text-gray-400">
            Amount (₹)
          </label>
          <input
            id={`d-amount-${id}`}
            type="number"
            step="any"
            inputMode="decimal"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            placeholder="0.00"
            className={FIELD_CLS}
          />
          <p className={HINT_CLS}>
            Sign is re-derived from the type; the units and cost of the holding
            follow the delta.
          </p>
        </div>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={() => { void onSave({ txnDate, type, unitsText, priceText, amountText }); }}
          className={LINK_SAVE_CLS}
        >
          Save
        </button>
        <button type="button" onClick={onCancel} className={LINK_CANCEL_CLS}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * One transaction row in read mode: Date, Type badge, Units, Price/NAV and
 * Amount, plus compact inline Edit / Delete. Delete swaps the row's action area
 * for inline Confirm / Cancel (never window.confirm).
 */
function ListRow({
  row,
  confirming,
  busy,
  onEdit,
  onDelete,
  onConfirm,
  onCancel,
}: {
  row: InvestmentTransactionRow;
  confirming: boolean;
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const kind = kindOf(row.txn_type);
  const outflow = row.amount_minor < 0;
  return (
    <div className={ROW_CLS}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-medium text-gray-100 tabular">{dayLabel(row.txn_date)}</span>
        <span className={TYPE_BADGE}>{kind?.label ?? row.txn_type}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 text-xs text-slate-400">
        <span>
          Units{' '}
          <span className="tabular text-gray-200">
            {row.units !== null ? row.units.toFixed(2) : '\u2014'}
          </span>
        </span>
        <span>
          Price / NAV{' '}
          <span className="tabular text-gray-200">
            {row.price_minor !== null ? formatINR(row.price_minor) : '\u2014'}
          </span>
        </span>
        <span>
          Amount{' '}
          <span className={`tabular ${outflow ? 'text-red-400' : 'text-emerald-400'}`}>
            {formatINR(Math.abs(row.amount_minor))}
          </span>
        </span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {confirming ? (
          <>
            <span className="text-xs text-slate-400">
              Delete{' '}
              <span className="tabular text-gray-200">
                {dayLabel(row.txn_date)}
                {' \u00b7 '}
                {kind?.label ?? row.txn_type}
                {' \u00b7 '}
                {formatINR(Math.abs(row.amount_minor))}
              </span>
              ?
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={onConfirm}
              className={LINK_DELETE_CLS}
            >
              Confirm
            </button>
            <button type="button" disabled={busy} onClick={onCancel} className={LINK_CANCEL_CLS}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={onEdit} className={LINK_EDIT_CLS}>
              Edit
            </button>
            <button type="button" disabled={busy} onClick={onDelete} className={LINK_DELETE_CLS}>
              Delete
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Units this transaction contributes to its holding. Buy/bonus/split add units;
 * sell removes them; dividend and expense contribute none.
 */
function unitContribution(kind: Kind | null, units: number | null): number {
  if (kind === null || !kind.movesUnits || units === null || !Number.isFinite(units)) return 0;
  return kind.key === 'sell' ? -units : units;
}

/** Cost basis this transaction contributes: buy adds, sell removes, and
 * everything else none. Bonus/split add units only, mirroring HoldingTxnModal.
 */
function costContribution(kind: Kind | null, absMinor: number): number {
  if (kind === null || kind.noCash || !Number.isFinite(absMinor)) return 0;
  if (kind.key === 'buy') return Math.abs(absMinor);
  if (kind.key === 'sell') return -Math.abs(absMinor);
  return 0;
}

/** Write the recomputed units / cost back to the clicked holding row. The
 * "Avg. cost" cell is only re-derived when the edit actually moved units. */
async function patchHolding(
  target: InvestmentHoldingRow,
  units: number,
  costMinor: number,
  recomputeAvg: boolean,
): Promise<void> {
  const patch: Record<string, unknown> = {
    units,
    purchase_cost_minor: costMinor,
    updated_at: new Date().toISOString(),
  };
  if (recomputeAvg) {
    patch.avg_cost_minor = units > 0 && costMinor > 0 ? Math.round(costMinor / units) : null;
  }
  const { error } = await getSupabase()
    .from('investment_holdings')
    .update(patch)
    .eq('id', target.id);
  if (error) throw new Error(error.message);
}

/** The holding's stored values, captured before any write. */
interface HoldingSnapshot {
  units: number;
  costMinor: number;
  avgCost: number | null;
}

/** Put the clicked holding back to its exact captured snapshot. Used by Undo on
 * both the edit and delete flows. */
async function restoreHolding(
  target: InvestmentHoldingRow,
  snap: HoldingSnapshot,
): Promise<void> {
  const { error } = await getSupabase()
    .from('investment_holdings')
    .update({
      units: snap.units,
      purchase_cost_minor: snap.costMinor,
      avg_cost_minor: snap.avgCost,
      updated_at: new Date().toISOString(),
    })
    .eq('id', target.id);
  if (error) throw new Error(error.message);
}

export interface HoldingTxnDrawerProps {
  /** The clicked holding. Its id is the holding row every delta is applied to. */
  holding: InvestmentHoldingRow;
  onClose: () => void;
  /** Refetch holdings + transactions so the table, KPIs and XIRR stay live.
   * Also the refresh hook an Undo re-uses. */
  onMutated: () => Promise<void> | void;
  /** Optional: hand the exact-snapshot Undo payload up to the page so the
   * toast outlives this drawer. */
  onUndo?: (payload: TxnUndoPayload) => void;
}

export default function HoldingTxnDrawer({
  holding,
  onClose,
  onMutated,
  onUndo,
}: HoldingTxnDrawerProps) {
  // Read through a ref: the parent hands us a fresh holding object after every
  // refetch, and the fetch below must not depend on that identity.
  const holdingRef = useRef(holding);
  useEffect(() => {
    holdingRef.current = holding;
  }, [holding]);

  const [rows, setRows] = useState<InvestmentTransactionRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [confirmingId, setConfirmingId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  /** Scoped transaction list: this owner + this instrument, newest first. */
  const load = useCallback(async () => {
    const target = holdingRef.current;
    const { data, error: qErr } = await getSupabase()
      .from('investment_transactions')
      .select(TXN_COLS)
      .eq('portfolio_owner', target.portfolio_owner)
      .order('txn_date', { ascending: false });
    if (qErr) {
      setLoadError(qErr.message);
      return;
    }
    setLoadError(null);
    const all = (data ?? []) as InvestmentTransactionRow[];
    setRows(all.filter((r) => matchesHolding(r, target)));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Escape closes the drawer, never mid-write.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  /**
   * Save an edited transaction row, then apply the unit / cost DELTA to the
   * clicked holding: the old row's contribution is removed and the edited one
   * re-applied, so the historical VR cost basis is never overwritten — only the
   * difference moves. Units and cost clamp at zero.
   */
  const saveEdit = async (row: InvestmentTransactionRow, values: EditValues) => {
    setBusy(true);
    setError(null);
    try {
      const newKind = kindOf(values.type) ?? kindOf(row.txn_type) ?? KINDS[0];
      const units = unitsOf(values.unitsText);
      if (newKind.movesUnits && (units === null || units <= 0)) {
        throw new Error('Enter units greater than zero for this transaction type.');
      }
      const amountMinor = rupeesToMinor(values.amountText);
      if (amountMinor === null || amountMinor <= 0) {
        throw new Error('Enter an amount for this transaction.');
      }
      const nextUnits = newKind.movesUnits ? units : row.units;

      // EXACT SNAPSHOT before any write: the clicked holding's stored values.
      // Undo restores these instead of re-deriving deltas.
      const preTarget = holdingRef.current;
      const snap: HoldingSnapshot = {
        units: Number(preTarget.units ?? 0),
        costMinor: preTarget.purchase_cost_minor ?? 0,
        avgCost: preTarget.avg_cost_minor ?? null,
      };

      const db = getSupabase();
      const { error: txnErr } = await db
        .from('investment_transactions')
        .update({
          txn_date: values.txnDate,
          txn_type: newKind.key,
          units: nextUnits,
          price_minor: rupeesToMinor(values.priceText),
          amount_minor: signedMinor(newKind, amountMinor),
        })
        .eq('id', row.id);
      if (txnErr) throw new Error(txnErr.message);

      const target = holdingRef.current;
      const oldKind = kindOf(row.txn_type);
      const movesUnits = newKind.movesUnits || (oldKind?.movesUnits ?? false);
      const nextHoldingUnits = clampUnits(
        Number(target.units ?? 0) -
          unitContribution(oldKind, Number(row.units ?? 0)) +
          unitContribution(newKind, nextUnits),
      );
      const nextHoldingCost = clampMinor(
        Number(target.purchase_cost_minor ?? 0) -
          costContribution(oldKind, Math.abs(row.amount_minor)) +
          costContribution(newKind, amountMinor),
      );
      await patchHolding(target, nextHoldingUnits, nextHoldingCost, movesUnits);

      // Undo payload: put the transaction row back to its original fields and
      // the holding back to its captured snapshot, then refetch.
      if (onUndo !== undefined) {
        onUndo({
          action: 'edit',
          holdingName: target.name,
          owner: target.portfolio_owner,
          txnSummary: {
            date: values.txnDate,
            type: newKind.label,
            units: nextUnits ?? 0,
            priceMinor: rupeesToMinor(values.priceText) ?? 0,
            amountMinor: signedMinor(newKind, amountMinor),
            prevAmountMinor: amountMinor !== row.amount_minor ? row.amount_minor : undefined,
          },
          undo: async () => {
            const db = getSupabase();
            const { error: restoreErr } = await db
              .from('investment_transactions')
              .update({
                txn_date: row.txn_date,
                txn_type: row.txn_type,
                units: row.units,
                price_minor: row.price_minor,
                amount_minor: row.amount_minor,
              })
              .eq('id', row.id);
            if (restoreErr) throw new Error(restoreErr.message);
            await restoreHolding(target, snap);
            await onMutated();
          },
        });
      }

      setEditingId(null);
      await load();
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this transaction.');
    } finally {
      setBusy(false);
    }
  };

  /** Delete the row, then reverse its unit / cost contribution (clamped ≥ 0). */
  const removeRow = async (row: InvestmentTransactionRow) => {
    setBusy(true);
    setError(null);
    try {
      const db = getSupabase();

      // EXACT SNAPSHOT before the delete: holding stored values + the full row.
      const target = holdingRef.current;
      const snap: HoldingSnapshot = {
        units: Number(target.units ?? 0),
        costMinor: target.purchase_cost_minor ?? 0,
        avgCost: target.avg_cost_minor ?? null,
      };

      const { error: delErr } = await db.from('investment_transactions').delete().eq('id', row.id);
      if (delErr) throw new Error(delErr.message);

      const kind = kindOf(row.txn_type);
      const movesUnits = kind?.movesUnits ?? false;
      const nextHoldingUnits = clampUnits(
        Number(target.units ?? 0) - unitContribution(kind, Number(row.units ?? 0)),
      );
      const nextHoldingCost = clampMinor(
        Number(target.purchase_cost_minor ?? 0) - costContribution(kind, Math.abs(row.amount_minor)),
      );
      await patchHolding(target, nextHoldingUnits, nextHoldingCost, movesUnits);

      // Undo payload: re-insert the deleted row (fetched in full BEFORE the
      // delete so every column is restored) and restore the holding snapshot.
      if (onUndo !== undefined) {
        const { data: fullRow } = await db
          .from('investment_transactions')
          .select('*')
          .eq('id', row.id)
          .single();
        onUndo({
          action: 'delete',
          holdingName: target.name,
          owner: target.portfolio_owner,
          txnSummary: {
            date: row.txn_date,
            type: kind?.label ?? row.txn_type,
            units: row.units ?? 0,
            priceMinor: row.price_minor ?? 0,
            amountMinor: row.amount_minor,
          },
          undo: async () => {
            const undoDb = getSupabase();
            if (fullRow !== null) {
              const reinsert: Record<string, unknown> = { ...fullRow };
              delete reinsert.id;
              const { error: insErr } = await undoDb
                .from('investment_transactions')
                .insert(reinsert);
              if (insErr) throw new Error(insErr.message);
            }
            await restoreHolding(target, snap);
            await onMutated();
          },
        });
      }

      setConfirmingId(null);
      await load();
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete this transaction.');
    } finally {
      setBusy(false);
    }
  };

  // Subtitle carries the identifier the owner recognises: folio, else symbol.
  const subtitle = holding.folio ?? holding.symbol ?? null;
  const list = rows ?? [];

  return (
    <DrawerShell ariaLabel={`Transactions for ${holding.name}`} busy={busy} onClose={onClose}>
      <div className="sticky top-0 border-b border-slate-800/70 bg-gray-900 px-3 py-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-gray-100">{holding.name}</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className={OWNER_BADGE}>{ownerLabel(holding.portfolio_owner)}</span>
              <span className="text-xs text-slate-400">
                {ASSET_LABEL[holding.asset_class] ?? holding.asset_class}
                {subtitle !== null ? ` · ${subtitle}` : ''}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400 tabular">
              {rows === null
                ? 'Loading transactions…'
                : `${list.length} transaction${list.length === 1 ? '' : 's'}`}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button type="button" onClick={() => setAddOpen(true)} className={LINK_SAVE_CLS}>
              + Add
            </button>
            <button
              type="button"
              aria-label="Close transaction list"
              disabled={busy}
              onClick={onClose}
              className={CLOSE_CLS}
            >
              {'✕'}
            </button>
          </div>
        </div>
      </div>

      {loadError !== null ? (
        <div className="px-3 pt-3">
          <Banner kind="error">{loadError}</Banner>
        </div>
      ) : null}
      {error !== null ? (
        <div className="px-3 pt-3">
          <Banner kind="error">{error}</Banner>
        </div>
      ) : null}

      {rows === null ? null : list.length === 0 ? (
        <p className="px-3 py-3 text-sm text-gray-400">
          No transactions on record for this holding. Use + Add to record one.
        </p>
      ) : (
        <div className="pb-6">
          {list.map((r) =>
            editingId === r.id ? (
              <EditableRow
                key={r.id}
                row={r}
                onCancel={() => setEditingId(null)}
                onSave={(values) => saveEdit(r, values)}
              />
            ) : (
              <ListRow
                key={r.id}
                row={r}
                confirming={confirmingId === r.id}
                busy={busy}
                onEdit={() => {
                  setEditingId(r.id);
                  setConfirmingId(null);
                }}
                onDelete={() => {
                  setConfirmingId(r.id);
                  setEditingId(null);
                }}
                onConfirm={() => {
                  void removeRow(r);
                }}
                onCancel={() => setConfirmingId(null)}
              />
            ),
          )}
        </div>
      )}

      {addOpen ? (
        <HoldingTxnModal
          holding={holding}
          onClose={() => setAddOpen(false)}
          onSaved={async () => {
            setAddOpen(false);
            await load();
            await onMutated();
          }}
          onUndo={onUndo}
        />
      ) : null}
    </DrawerShell>
  );
}
