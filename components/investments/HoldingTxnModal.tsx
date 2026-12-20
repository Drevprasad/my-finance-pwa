'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { getSupabase } from '@/lib/supabase';
import { Banner, btn } from '@/components/ui';
import { MINOR_PER_RUPEE } from '@/lib/money';
import { useToday } from '@/lib/use-today';
import type { InvestmentHoldingRow, VrTxnType } from '@/lib/investments/types';
import type { TxnUndoPayload } from '@/components/investments/TxnUndoToast';

/**
 * Owner-facing "add a transaction" form for ONE holding (Per-Row `⋮` menu →
 * "Add a transaction"). Writes exactly one row into `investment_transactions`
 * and then updates the clicked `investment_holdings` row by id, so the row the
 * user clicked always stays the source of `portfolio_owner` / `instrument_key` /
 * `asset_class` (they are shown read-only in the header).
 *
 * Zero SQL changes. Two mapping decisions follow the live schema:
 *  - `investment_transactions` has NO `symbol` column (migration
 *    20261220_investment_holdings.sql:60-78), so no symbol is written.
 *  - `txn_type` CHECK allows only buy/sell/split/bonus/dividend/switch/expense/
 *    demerger_in/demerger_out (migration 20261220:68-70, deliberately NOT widened
 *    by 20261227). So UI choices 'sip' -> 'buy' and 'interest' -> 'dividend'.
 */

/** UI-level transaction kinds. `db` is the value written to txn_type. */
interface TxnChoice {
  key: string;
  label: string;
  db: VrTxnType;
  /** True when the kind moves units (buy/sip/sell/bonus/split). */
  units: boolean;
  /** True when cash leaves the owner (buy/sip/expense). */
  outflow: boolean;
  /** True when the kind has no cash leg at all (split/bonus). */
  noCash: boolean;
}

const CHOICES: TxnChoice[] = [
  { key: 'buy', label: 'Buy', db: 'buy', units: true, outflow: true, noCash: false },
  { key: 'sip', label: 'SIP instalment', db: 'buy', units: true, outflow: true, noCash: false },
  { key: 'sell', label: 'Sell / redeem', db: 'sell', units: true, outflow: false, noCash: false },
  { key: 'dividend', label: 'Dividend', db: 'dividend', units: false, outflow: false, noCash: false },
  { key: 'bonus', label: 'Bonus issue', db: 'bonus', units: true, outflow: false, noCash: true },
  { key: 'split', label: 'Split', db: 'split', units: true, outflow: false, noCash: true },
  { key: 'interest', label: 'Interest', db: 'dividend', units: false, outflow: false, noCash: false },
  { key: 'expense', label: 'Expense / charge', db: 'expense', units: false, outflow: true, noCash: false },
];

const ASSET_LABEL: Record<string, string> = {
  mf: 'Mutual fund',
  stock: 'Stock',
  sgb: 'SGB',
  nps: 'NPS',
};

const FIELD_CLS =
  'min-h-10 w-full rounded-lg border border-slate-700/80 bg-slate-900/80 px-2 text-sm text-gray-200 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-400/60';

const MODAL_CLS =
  'w-full max-w-lg rounded-2xl border border-slate-700/80 bg-slate-900 p-4 shadow-2xl';

function ownerLabel(owner: string): string {
  return owner === 'unknown' ? owner : owner.charAt(0).toUpperCase() + owner.slice(1);
}

/** Dark slate modal shell: backdrop click + Escape both close. */
function ModalShell({
  ariaLabel,
  onClose,
  children,
}: {
  ariaLabel: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-16"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={ariaLabel} className={MODAL_CLS}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function LabeledField({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={htmlFor} className="mb-1 block text-xs font-medium text-gray-400">
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1 text-[11px] text-slate-400">{hint}</p> : null}
    </div>
  );
}

/** Reads "1234.56"-style text into paise. Returns null for blank/NaN input. */
function rupeesToMinor(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * MINOR_PER_RUPEE);
}

export interface HoldingTxnModalProps {
  /** The clicked holding. Its owner / key / asset class are the write target. */
  holding: InvestmentHoldingRow;
  onClose: () => void;
  /** Refetch holdings + transactions in HoldingsBrowser, then this modal is
   * closed by the caller. Also the refresh hook an Undo re-uses. */
  onSaved: () => Promise<void> | void;
  /** Optional: hand the exact-snapshot Undo payload up to the page so the
   * toast outlives this modal. */
  onUndo?: (payload: TxnUndoPayload) => void;
}

export default function HoldingTxnModal({ holding, onClose, onSaved, onUndo }: HoldingTxnModalProps) {
  const today = useToday();
  const [txnType, setTxnType] = useState('buy');
  const [txnDate, setTxnDate] = useState<string>('');
  const [unitsText, setUnitsText] = useState('');
  // Pre-filled with the holding's latest price / NAV as a convenience; fully
  // editable. Blank price = "store none".
  const [priceText, setPriceText] = useState(
    holding.price_minor !== null ? String(holding.price_minor / MINOR_PER_RUPEE) : '',
  );
  /** Manual override of the auto-calculated amount; null = "use auto". */
  const [amountText, setAmountText] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choice = CHOICES.find((c) => c.key === txnType) ?? CHOICES[0];
  const uid = holding.id;

  // Date defaults to today, but only after mount (useToday is null on the first
  // render — Next 16 cacheComponents blocks reading the clock during render).
  if (txnDate === '' && today !== null) setTxnDate(today);

  const unitsNum = Number(unitsText.trim() === '' ? 0 : unitsText);
  const priceNum = Number(priceText.trim() === '' ? 0 : priceText);
  const autoAmount =
    choice.units && unitsNum > 0 && priceNum > 0
      ? String(Math.round(unitsNum * priceNum * 100) / 100)
      : '';
  const amountShown = amountText !== null ? amountText : autoAmount;

  const changeType = (next: string) => {
    setTxnType(next);
    // Re-derive the amount for the new kind instead of keeping a stale figure.
    setAmountText(null);
  };

  /** One insert into investment_transactions + one update of this holding. */
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const txnUnits = choice.units && Number.isFinite(unitsNum) ? unitsNum : null;
      if (choice.units && (txnUnits === null || txnUnits <= 0)) {
        throw new Error('Enter units greater than zero for this transaction type.');
      }
      const typedAmount = rupeesToMinor(amountShown);
      const amountMinor =
        typedAmount !== null ? Math.abs(typedAmount) : autoAmount !== '' ? Math.abs(Number(autoAmount) * MINOR_PER_RUPEE) : 0;
      if (amountMinor === 0 && !choice.noCash) {
        throw new Error('Enter an amount (or units × price) for this transaction type.');
      }
      // DB sign convention (migration 20261220:71): buy/expense negative,
      // sell/dividend positive, and split/bonus carry no cash leg.
      const signedAmount = choice.noCash
        ? 0
        : choice.outflow
          ? -amountMinor
          : amountMinor;
      // Price: what the owner typed, else the holding's stored latest price.
      const typedPrice = rupeesToMinor(priceText);
      const priceMinor =
        typedPrice !== null ? typedPrice : holding.price_minor ?? (choice.noCash ? 0 : null);

      // EXACT SNAPSHOT of the holding row, taken before any write: Undo puts
      // units / cost / avg cost back to these stored values.
      const snapUnits = Number(holding.units ?? 0);
      const snapCost = holding.purchase_cost_minor ?? 0;
      const snapAvg = holding.avg_cost_minor ?? null;

      const db = getSupabase();
      const { data: auth } = await db.auth.getUser();
      const userId = auth.user?.id;
      if (!userId) throw new Error('Please sign in to save.');

      const { data: inserted, error: txnError } = await db.from('investment_transactions').insert({
        user_id: userId,
        portfolio_owner: holding.portfolio_owner,
        holding_id: holding.id,
        txn_date: txnDate,
        txn_type: choice.db,
        instrument_key: holding.instrument_key,
        asset_class: holding.asset_class,
        name: holding.name,
        units: txnUnits,
        price_minor: priceMinor,
        amount_minor: signedAmount,
        source: 'manual',
        // investment_transactions has no notes column; the note is parked in
        // external_ref (VR uploads use it for PRAN / demat references).
        external_ref: notes.trim() === '' ? null : notes.trim(),
        // NOT NULL + unique(user_id, portfolio_owner, dedup_hash): the random
        // suffix lets the same owner record repeat manual rows safely.
        dedup_hash: `manual:${holding.id}:${Date.now()}:${Math.random().toString(36).slice(2)}`,
      })
        .select('id')
        .single();
      if (txnError) throw new Error(txnError.message);
      const insertedId = inserted?.id ?? null;

      // --- holding update by id -----------------------------------------
      const oldUnits = Number(holding.units ?? 0);
      const oldCost = holding.purchase_cost_minor ?? 0;
      let nextUnits = oldUnits;
      let nextCost = oldCost;
      if (txnUnits !== null && choice.key !== 'sell') {
        nextUnits = oldUnits + txnUnits;
        // buy / sip add acquisition cost; bonus / split add units only.
        if (choice.key === 'buy' || choice.key === 'sip') nextCost = oldCost + amountMinor;
      } else if (txnUnits !== null) {
        const reduced = Math.max(0, oldUnits - txnUnits);
        nextCost = oldUnits > 0 ? Math.round(oldCost * (reduced / oldUnits)) : 0;
        nextUnits = reduced;
      }
      const patch: Record<string, unknown> = {
        units: nextUnits,
        purchase_cost_minor: nextCost,
        updated_at: new Date().toISOString(),
      };
      // Keep the "Avg cost" cell consistent with the cost we just wrote.
      if (choice.units) {
        patch.avg_cost_minor = nextUnits > 0 && nextCost > 0 ? Math.round(nextCost / nextUnits) : null;
      }
      const { error: holdError } = await db
        .from('investment_holdings')
        .update(patch)
        .eq('id', holding.id);
      if (holdError) throw new Error(holdError.message);

      // Undo payload for the toast: delete the row we just inserted and put the
      // holding's units / cost / avg cost back to the captured snapshot, then
      // refetch through the caller's onSaved hook.
      if (onUndo !== undefined && insertedId !== null) {
        onUndo({
          action: 'add',
          holdingName: holding.name,
          owner: holding.portfolio_owner,
          txnSummary: {
            date: txnDate,
            type: choice.label,
            units: txnUnits ?? 0,
            priceMinor: priceMinor ?? 0,
            amountMinor: signedAmount,
          },
          undo: async () => {
            const undoDb = getSupabase();
            const { error: delErr } = await undoDb
              .from('investment_transactions')
              .delete()
              .eq('id', insertedId);
            if (delErr) throw new Error(delErr.message);
            const { error: holdErr } = await undoDb
              .from('investment_holdings')
              .update({
                units: snapUnits,
                purchase_cost_minor: snapCost,
                avg_cost_minor: snapAvg,
                updated_at: new Date().toISOString(),
              })
              .eq('id', holding.id);
            if (holdErr) throw new Error(holdErr.message);
            await onSaved();
          },
        });
      }

      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the transaction.');
      setBusy(false);
    }
  };

  // Escape closes the modal (matches the note/remove modals).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const priceHint =
    holding.price_minor !== null
      ? `Latest price / NAV on record: ₹${(holding.price_minor / MINOR_PER_RUPEE).toFixed(2)}`
      : 'No price on record — leave blank to store none.';

  return (
    <ModalShell ariaLabel="Add a transaction" onClose={() => { if (!busy) onClose(); }}>
      {/* Locked context: this row's owner + asset class decide where the
          transaction attaches, so they are shown read-only. */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-gray-100">{holding.name}</span>
        <span className="rounded-full bg-slate-800/70 px-1.5 py-0.5 text-xs text-slate-400">
          {ownerLabel(holding.portfolio_owner)}
        </span>
        <span className="rounded-full border border-slate-700/80 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-300">
          {ASSET_LABEL[holding.asset_class] ?? holding.asset_class}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <LabeledField label="Date" htmlFor={`txn-date-${uid}`}>
          <input
            id={`txn-date-${uid}`}
            type="date"
            value={txnDate}
            onChange={(e) => setTxnDate(e.target.value)}
            className={FIELD_CLS}
          />
        </LabeledField>
        <LabeledField label="Type" htmlFor={`txn-type-${uid}`}>
          <select
            id={`txn-type-${uid}`}
            value={txnType}
            onChange={(e) => changeType(e.target.value)}
            className={FIELD_CLS}
          >
            {CHOICES.map((c) => (
              <option key={c.key} value={c.key}>{c.label}</option>
            ))}
          </select>
        </LabeledField>
        <LabeledField
          label="Units"
          htmlFor={`txn-units-${uid}`}
          hint={choice.units ? 'Units added to / taken from this holding.' : 'Optional for this type.'}
        >
          <input
            id={`txn-units-${uid}`}
            type="number"
            step="any"
            inputMode="decimal"
            value={unitsText}
            onChange={(e) => setUnitsText(e.target.value)}
            placeholder="0"
            className={FIELD_CLS}
          />
        </LabeledField>
        <LabeledField label="Price / NAV (₹)" htmlFor={`txn-price-${uid}`} hint={priceHint}>
          <input
            id={`txn-price-${uid}`}
            type="number"
            step="any"
            inputMode="decimal"
            value={priceText}
            onChange={(e) => setPriceText(e.target.value)}
            placeholder="0.00"
            className={FIELD_CLS}
          />
        </LabeledField>
        <LabeledField
          label="Amount (₹)"
          htmlFor={`txn-amount-${uid}`}
          hint={choice.noCash ? 'No cash leg for this type.' : 'Auto = units × price; edit to include brokerage or a flat total.'}
        >
          <input
            id={`txn-amount-${uid}`}
            type="number"
            step="any"
            inputMode="decimal"
            value={amountShown}
            onChange={(e) => setAmountText(e.target.value)}
            placeholder="0.00"
            className={FIELD_CLS}
          />
        </LabeledField>
      </div>

      <div className="mt-3">
        <LabeledField label="Notes (optional)" htmlFor={`txn-notes-${uid}`}>
          <input
            id={`txn-notes-${uid}`}
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Brokerage, source, remark…"
            className={FIELD_CLS}
          />
        </LabeledField>
      </div>

      {error ? <div className="mt-3"><Banner kind="error">{error}</Banner></div> : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || txnDate === ''}
          onClick={() => { void save(); }}
          className={btn('primary')}
        >
          Save transaction
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          className={`${btn('neutral')} border border-slate-700/80`}
        >
          Cancel
        </button>
      </div>
    </ModalShell>
  );
}
