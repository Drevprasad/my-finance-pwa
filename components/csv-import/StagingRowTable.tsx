// components/csv-import/StagingRowTable.tsx
// The staging table itself: header + per-row rendering (grouped/all view-mode
// branching, transfer counterpart select, per-group expansion with skip
// checkboxes, note editors). Presentational — all state and mutations stay
// lifted in CsvImport.tsx.

'use client';

import { Fragment } from 'react';
import { formatINR, formatINRSigned } from '@/lib/money';
import { groupKeyOf } from '@/lib/csvImportMatch';
import type { Acc } from '@/lib/csvImportTypes';
import type { CategoryRow } from '@/lib/types';
import type { PayeeTooltipState, ViewRow } from './types';
import { CategoryCombobox } from '@/components/CategoryCombobox';

export interface StagingRowTableProps {
  visibleRows: ViewRow[];
  viewMode: 'all' | 'grouped';
  accounts: Acc[];
  categories: CategoryRow[];
  accountId: string;
  skippedSel: Record<string, boolean>;
  openNotes: Record<string, boolean>;
  openGroups: Record<string, boolean>;
  restoredDeleted: Record<string, boolean>;
  transferSelRefs: React.RefObject<Map<string, HTMLSelectElement>>;
  onPayeeTooltip: (tooltip: PayeeTooltipState | null) => void;
  onUpdateRowPayee: (uid: string, value: string) => void;
  onUpdateRowKind: (uid: string, kind: 'expense' | 'income' | 'transfer') => void;
  onUpdateRowTransferAcc: (uid: string, targetAccId: number | null) => void;
  onUpdateRowCategory: (uid: string, categoryId: number | null) => void;
  onUpdateRowNote: (uid: string, value: string) => void;
  onUpdateRowNoteOnly: (uid: string, value: string) => void;
  onToggleNoteEditor: (uid: string) => void;
  onToggleGroup: (groupKey: string) => void;
  onSkipRow: (uid: string) => void;
  onSkipRows: (uids: string[]) => void;
  onSkipMerchantGroup: (uid: string) => void;
  onRestoreDeletedRow: (uid: string) => void;
  onToggleRowSelection: (uid: string) => void;
}

export function StagingRowTable({
  visibleRows,
  viewMode,
  accounts,
  categories,
  accountId,
  skippedSel,
  openNotes,
  openGroups,
  restoredDeleted,
  transferSelRefs,
  onPayeeTooltip,
  onUpdateRowPayee,
  onUpdateRowKind,
  onUpdateRowTransferAcc,
  onUpdateRowCategory,
  onUpdateRowNote,
  onUpdateRowNoteOnly,
  onToggleNoteEditor,
  onToggleGroup,
  onSkipRow,
  onSkipRows,
  onSkipMerchantGroup,
  onRestoreDeletedRow,
  onToggleRowSelection,
}: StagingRowTableProps) {
  return (
    // Staging Table: scrollable container (clears any payee tooltip on scroll)
    <div
      className="flex-1 overflow-auto p-3 sm:p-4"
      onScroll={() => onPayeeTooltip(null)}
    >
      <table className="w-full min-w-[1020px] border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-gray-800 bg-gray-950/70 text-gray-400">
            <th className="w-28 p-2.5">
              {viewMode === 'grouped' ? 'Count / Date' : 'Date'}
            </th>
            <th className="w-64 p-2.5">Payee (Auto-Extracted)</th>
            <th className="p-2.5">Sample Transaction Remarks</th>
            <th className="w-28 p-2.5">Type</th>
            <th className="w-52 p-2.5">Category / Transfer To</th>
            <th className="w-32 border-l border-gray-800/60 p-2.5 text-right">
              {viewMode === 'grouped' ? 'Total Amount' : 'Amount'}
            </th>
            {viewMode === 'all' && (
              <th className="w-32 p-2.5 text-right">Running Bal</th>
            )}
            <th className="w-10 p-2.5"></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-800/70">
          {visibleRows.map(row => {
            const rowKind = row.kind ?? (row.amount_minor < 0 ? 'expense' : 'income');
            const displayAmount =
              viewMode === 'grouped' ? row._groupTotal : row.amount_minor;
            const hasNote = Boolean((row.notes ?? '').trim());
            const needTransferAcc = row._transferFlagged;
            const noteOpen = Boolean(openNotes[row._uid]);
            const groupKey = groupKeyOf(row);
            const groupOpen = Boolean(openGroups[groupKey]);
            const selectedInGroup = row._groupRows.filter(r => skippedSel[r._uid]).length;
            const colSpan = viewMode === 'all' ? 8 : 7;

            return (
              <Fragment key={row._uid}>
                <tr
                  key={row._uid}
                  className={`hover:bg-gray-800/40 ${
                    row._status === 'overlap'
                      ? 'bg-slate-800/35 opacity-70'
                      : row._status === 'deleted'
                        ? 'bg-rose-500/[0.08] border-l-2 border-rose-500/70'
                        : needTransferAcc
                          ? 'bg-blue-500/[0.06] border-l-2 border-blue-400/70'
                          : row._uncategorised
                            ? 'bg-amber-500/[0.06] border-l-2 border-amber-400/70'
                            : row._needsReview
                              ? 'bg-blue-500/[0.06] border-l-2 border-blue-400/70'
                              : ''
                  }`}
                >
                  <td className="tabular whitespace-nowrap p-2 font-mono text-gray-300">
                    {viewMode === 'grouped' ? (
                      row._groupCount > 1 ? (
                        <div className="flex flex-col gap-1">
                          <button
                            type="button"
                            onClick={() => onToggleGroup(groupKey)}
                            title={
                              groupOpen
                                ? 'Hide transactions in this group'
                                : 'Show transactions in this group'
                            }
                            aria-expanded={groupOpen}
                            className="inline-flex w-fit cursor-pointer items-center rounded-md border border-blue-800/60 bg-blue-950/70 px-2 py-0.5 text-xs font-semibold text-blue-300 hover:bg-blue-900/70"
                          >
                            {row._groupCount}×
                          </button>
                          <span className="flex flex-col">
                            <span className="whitespace-nowrap text-[11px] text-gray-400">
                              {row._groupFirst}
                            </span>
                            {row._groupLast !== row._groupFirst ? (
                              <span className="whitespace-nowrap text-[11px] text-gray-400">
                                {row._groupLast}
                              </span>
                            ) : null}
                          </span>
                        </div>
                      ) : (
                        row.txn_date
                      )
                    ) : (
                      row.txn_date
                    )}
                  </td>
                  <td className="p-2">
                    <input
                      type="text"
                      value={row.payee ?? ''}
                      onChange={e => onUpdateRowPayee(row._uid, e.target.value)}
                      placeholder="Enter Payee"
                      title={row.payee ?? ''}
                      onMouseEnter={e => {
                        const text = row.payee ?? '';
                        if (!text) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        onPayeeTooltip({
                          text,
                          left: rect.left,
                          top: rect.top < 56 ? rect.bottom + 4 : rect.top - 6,
                          below: rect.top < 56,
                        });
                      }}
                      onMouseLeave={() => onPayeeTooltip(null)}
                      onFocus={() => onPayeeTooltip(null)}
                      className="w-full rounded border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-xs text-white focus:border-blue-500 focus:outline-none"
                    />
                  </td>
                  <td className="p-2 font-mono text-[11px] text-gray-400">
                    <div className="truncate leading-relaxed" title={row.narration}>
                      {row.narration}
                    </div>
                    {row._status === 'overlap' ? (
                      <span
                        className="mt-1 inline-block rounded border border-slate-600 bg-slate-800/70 px-1.5 py-0.5 text-[10px] font-normal font-mono text-slate-300"
                        title="Already present in this account's ledger — import_statement skips it on commit"
                      >
                        Already imported
                      </span>
                    ) : null}
                    {row._status === 'deleted' ? (
                      <span
                        className="mt-1 inline-block rounded border border-rose-700/60 bg-rose-950/50 px-1.5 py-0.5 text-[10px] font-normal font-mono text-rose-200"
                        title="This record was previously deleted (voided) or dismissed with × — excluded unless you click Restore"
                      >
                        Previously deleted
                      </span>
                    ) : null}
                    {row.is_card_payment ? (
                      <span
                        className="mt-1 inline-block rounded border border-amber-700/60 bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-normal font-mono text-amber-300"
                        title="Card payment — remove with × if already imported from Bank CSV to avoid duplicate"
                      >
                        Card payment — remove with × if already imported from Bank CSV to avoid duplicate
                      </span>
                    ) : null}
                  </td>
                  <td className="p-2">
                    <select
                      value={rowKind}
                      onChange={e =>
                        onUpdateRowKind(
                          row._uid,
                          e.target.value as 'expense' | 'income' | 'transfer',
                        )
                      }
                      className="w-full min-w-[104px] rounded border border-gray-700 bg-gray-950 px-2 py-1.5 text-xs text-white"
                    >
                      <option value="expense">Expense</option>
                      <option value="income">Income</option>
                      <option value="transfer">Transfer</option>
                    </select>
                  </td>
                  <td className="p-2">
                    {rowKind === 'transfer' ? (
                      <>
                        <select
                          ref={el => {
                            if (el) transferSelRefs.current.set(row._uid, el);
                            else transferSelRefs.current.delete(row._uid);
                          }}
                          value={row._transferMixed ? '' : row.transfer_account_id ?? ''}
                          onChange={e =>
                            onUpdateRowTransferAcc(
                              row._uid,
                              e.target.value ? Number(e.target.value) : null,
                            )
                          }
                          className={`w-full rounded border bg-gray-950 px-2 py-1.5 text-xs ${
                            needTransferAcc
                              ? 'border-amber-500/70 text-amber-200'
                              : 'border-purple-700/70 text-purple-200'
                          }`}
                        >
                          {row._transferMixed || row.transfer_account_id == null ? (
                            <option value="">
                              {row._transferMixed
                                ? 'Mixed — choose account…'
                                : needTransferAcc
                                  ? 'Choose account…'
                                  : 'Select account…'}
                            </option>
                          ) : null}
                          {accounts
                            .filter(
                              a =>
                                String(a.id) !== accountId &&
                                (a.type === 'asset' || a.type === 'liability') &&
                                a.subtype !== 'system',
                            )
                            .map(a => (
                              <option key={a.id} value={a.id}>
                                To: {a.name}
                              </option>
                            ))}
                        </select>
                        {needTransferAcc ? (
                          <p className="mt-1 text-[10px] font-medium text-amber-300">
                            ⚠ Needs counterpart account
                          </p>
                        ) : null}
                      </>
                    ) : (
                      <CategoryCombobox
                        categories={categories}
                        kind={rowKind}
                        value={row.category_id ?? null}
                        onChange={id => onUpdateRowCategory(row._uid, id)}
                        triggerClassName="rounded border border-gray-700 bg-gray-950 px-2 text-xs text-white"
                      />
                    )}
                    {row._touchedReview ? (
                      <span
                        className="ml-1.5 inline-block text-[11px] font-semibold text-emerald-400"
                        title="You just assigned this — kept in Needs Review so it stays visible"
                      >
                        ✓
                      </span>
                    ) : null}
                  </td>
                  <td
                    className={`tabular whitespace-nowrap border-l border-gray-800/60 p-2 text-right font-mono font-semibold ${
                      displayAmount < 0 ? 'text-red-400' : 'text-emerald-400'
                    }`}
                  >
                    {formatINRSigned(displayAmount)}
                  </td>
                  {viewMode === 'all' && (
                    <td className="tabular whitespace-nowrap p-2 text-right font-mono text-gray-300">
                      {row.balance_minor != null ? (
                        formatINR(row.balance_minor)
                      ) : (
                        <span className="text-gray-600">—</span>
                      )}
                    </td>
                  )}
                  <td className="p-2 text-right">
                    {row._status === 'deleted' ? (
                      <button
                        type="button"
                        onClick={() => onRestoreDeletedRow(row._uid)}
                        title={
                          restoredDeleted[row._uid]
                            ? 'Undo the restore — exclude this previously deleted row'
                            : 'Restore this previously deleted row into the import'
                        }
                        className={`min-h-8 rounded px-2 text-xs transition ${
                          restoredDeleted[row._uid]
                            ? 'bg-rose-900/50 text-rose-100 hover:bg-rose-900/70'
                            : 'text-rose-300 hover:bg-rose-950/60'
                        }`}
                      >
                        {restoredDeleted[row._uid] ? 'Restored' : 'Restore'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => onToggleNoteEditor(row._uid)}
                      title={hasNote ? 'Edit note' : 'Add note'}
                      className={`relative min-h-8 rounded px-2 hover:bg-gray-800 ${
                        hasNote ? 'text-amber-300' : 'text-gray-500 hover:text-amber-300'
                      }`}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        className="mx-auto h-3.5 w-3.5"
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M15.2 4.8a2.1 2.1 0 1 1 3 3L7.5 18.5 3.5 20l1.5-4L15.2 4.8Z"
                        />
                      </svg>
                      {hasNote ? (
                        <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-400" />
                      ) : null}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        viewMode === 'grouped'
                          ? onSkipMerchantGroup(row._uid)
                          : onSkipRow(row._uid)
                      }
                      title={
                        viewMode === 'grouped'
                          ? `Skip all ${row._groupCount} row(s) for this merchant`
                          : 'Skip this row'
                      }
                      className="min-h-8 rounded px-2 text-gray-500 hover:bg-gray-800 hover:text-red-400"
                    >
                      ✕
                    </button>
                  </td>
                </tr>
                {viewMode === 'grouped' && row._groupRows.length > 0 ? (
                  <tr className="bg-blue-950/15">
                    <td colSpan={colSpan} className="p-2 pt-1">
                      <div className="mb-1 flex items-center justify-between text-[11px] text-blue-300">
                        <span className="flex flex-wrap items-center gap-2">
                          <span>
                            {row._groupRows.length} transactions in this group · net
                            total
                          </span>
                          {selectedInGroup > 0 ? (
                            <button
                              type="button"
                              onClick={() =>
                                onSkipRows(
                                  row._groupRows
                                    .filter(r => skippedSel[r._uid])
                                    .map(r => r._uid),
                                )
                              }
                              className="cursor-pointer rounded border border-red-800/70 bg-red-950/60 px-2 py-0.5 font-semibold text-red-300 hover:bg-red-900/60"
                            >
                              Skip selected ({selectedInGroup})
                            </button>
                          ) : null}
                        </span>
                        <span className="tabular font-mono font-semibold">
                          {formatINRSigned(row._groupTotal)}
                        </span>
                      </div>
                      <table className="w-full">
                        <tbody className="divide-y divide-gray-800/60">
                          {row._groupRows.map(r => (
                            <Fragment key={r._uid}>
                              <tr key={r._uid}>
                                <td className="w-8 py-1 pr-2 align-top">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(skippedSel[r._uid])}
                                    onChange={() => onToggleRowSelection(r._uid)}
                                    aria-label={`Skip ${r.txn_date} transaction`}
                                    className="cursor-pointer rounded border-gray-600 bg-gray-950 text-blue-500"
                                  />
                                </td>
                                <td className="whitespace-nowrap py-1 pr-3 align-top font-mono text-[11px] text-gray-300">
                                  {r.txn_date}
                                </td>
                                <td
                                  className={`whitespace-nowrap py-1 pr-3 text-right align-top font-mono text-[11px] ${
                                    r.amount_minor < 0
                                      ? 'text-red-400'
                                      : 'text-emerald-400'
                                  }`}
                                >
                                  {formatINRSigned(r.amount_minor)}
                                </td>
                                <td className="whitespace-nowrap py-1 pl-3 align-top text-[11px] text-gray-400">
                                  {r.kind === 'transfer'
                                    ? accounts.find(
                                        a => String(a.id) === String(r.transfer_account_id),
                                      )?.name ??
                                      '—'
                                    : ''}
                                </td>
                                <td className="break-all py-1 align-top font-mono text-[11px] leading-relaxed text-gray-400">
                                  {r.narration}
                                </td>
                                <td className="w-16 whitespace-nowrap py-1 pl-3 text-right align-top">
                                  <button
                                    type="button"
                                    onClick={() => onSkipRow(r._uid)}
                                    title="Skip this row only"
                                    className="cursor-pointer rounded px-1.5 py-0.5 text-gray-500 hover:bg-gray-800 hover:text-red-400"
                                  >
                                    ✕
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onToggleNoteEditor(r._uid)}
                                    title="Note for this row only"
                                    className={`cursor-pointer rounded px-1.5 py-0.5 hover:bg-gray-800 ${
                                      (r.notes ?? '').trim()
                                        ? 'text-amber-300'
                                        : 'text-gray-500 hover:text-amber-300'
                                    }`}
                                  >
                                    <svg
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.8"
                                      className="mx-auto h-3 w-3"
                                      aria-hidden="true"
                                    >
                                      <path
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        d="M15.2 4.8a2.1 2.1 0 1 1 3 3L7.5 18.5 3.5 20l1.5-4L15.2 4.8Z"
                                      />
                                    </svg>
                                  </button>
                                </td>
                              </tr>
                              {openNotes[r._uid] ? (
                                <tr className="bg-amber-950/20">
                                  <td colSpan={7} className="p-1">
                                    <input
                                      type="text"
                                      value={r.notes ?? ''}
                                      onChange={e => onUpdateRowNoteOnly(r._uid, e.target.value)}
                                      placeholder="Note for this row only"
                                      maxLength={200}
                                      autoFocus
                                      className="w-full rounded border border-amber-700/50 bg-gray-950 px-2 py-1 text-[11px] text-amber-100 placeholder-gray-500 focus:border-amber-500 focus:outline-none"
                                    />
                                  </td>
                                </tr>
                              ) : null}
                            </Fragment>
                          ))}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                ) : null}
                {noteOpen ? (
                  <tr className="bg-amber-950/15">
                    <td colSpan={colSpan} className="p-2 pt-0">
                      <input
                        type="text"
                        value={row.notes ?? ''}
                        onChange={e => onUpdateRowNote(row._uid, e.target.value)}
                        placeholder={
                          viewMode === 'grouped'
                            ? 'Note applied to all rows in this merchant group'
                            : 'Optional note / memo (saved with this transaction)'
                        }
                        maxLength={200}
                        autoFocus
                        className="w-full rounded border border-amber-700/50 bg-gray-950 px-2.5 py-1.5 text-xs text-amber-100 placeholder-gray-500 focus:border-amber-500 focus:outline-none"
                      />
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}