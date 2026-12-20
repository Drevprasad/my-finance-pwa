// components/csv-import/StagingBanners.tsx
// Banner stacks inside the staging modal. Presentational — all state stays
// lifted in CsvImport.tsx. Split around the toolbar to preserve render order:
// StagingTopBanners (error, cross-check, deletion mismatch, confirm gate),
// then the toolbar, then StagingNoticeBanners (skipped rows, card meta,
// card-payment note).

'use client';

import { Banner, btn } from '@/components/ui';
import { fmtDate } from '@/lib/creditCard';
import { formatINR, formatINRSigned } from '@/lib/money';
import type { CardMeta } from '@/lib/csv';
import type { CrossCheck } from '@/lib/csvImportTypes';
import type { DeletionCheck } from './types';

const fmtDateY = (iso: string): string => `${fmtDate(iso)} ${iso.slice(0, 4)}`;

export interface StagingTopBannersProps {
  error: string | null;
  crossCheck: CrossCheck | null;
  deletionCheck: DeletionCheck | null;
  confirmOpen: boolean;
  confirmMessage: string | null;
  restoredDeletedCount: number;
  overlapRowCount: number;
  onCancelConfirm: () => void;
  onConfirmCommit: () => void;
}

export function StagingTopBanners({
  error,
  crossCheck,
  deletionCheck,
  confirmOpen,
  confirmMessage,
  restoredDeletedCount,
  overlapRowCount,
  onCancelConfirm,
  onConfirmCommit,
}: StagingTopBannersProps) {
  return (
    <>
      {error ? (
        <div className="px-4 pt-3">
          <Banner kind="error">{error}</Banner>
        </div>
      ) : null}

      {/* Reconciliation strip: opening/closing cross-check + previously deleted
          records, combined into one compact line to avoid stacked strips above
          the toolbar. Conditions and copy are unchanged. */}
      {(crossCheck && crossCheck.case !== 'A') ||
      (deletionCheck && deletionCheck.deletedCount > 0) ? (
        <div className="border-b border-gray-800 bg-gray-950/40 px-4 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {crossCheck && crossCheck.case !== 'A' ? (
              <>
                {crossCheck.case === 'C' ? (
                  <div className="text-sky-300">
                    Older data: the uploaded file covers{' '}
                    <span className="font-mono">
                      {fmtDateY(crossCheck.stmtStart)} – {fmtDateY(crossCheck.stmtEnd)}
                    </span>
                    , but this account&apos;s current ledger starts{' '}
                    <span className="font-mono">
                      {crossCheck.ledgerStart ? fmtDateY(crossCheck.ledgerStart) : '—'}
                    </span>
                    .
                  </div>
                ) : null}
                {crossCheck.case === 'B' && crossCheck.verified === true ? (
                  <span className="text-emerald-400">✓ Opening matches ledger</span>
                ) : null}
                {crossCheck.case === 'B' && crossCheck.verified === false ? (
                  <span className="text-amber-300">
                    ⚠ Opening diff: ±{formatINR(Math.abs(crossCheck.diffMinor ?? 0))} (Ledger{' '}
                    <span className="font-mono">
                      {formatINR(crossCheck.compareLedgerMinor ?? 0)}
                    </span>{' '}
                    vs Statement{' '}
                    <span className="font-mono">
                      {formatINR(crossCheck.compareStmtMinor ?? 0)}
                    </span>
                    ) — please check the uploaded file
                  </span>
                ) : null}
                {crossCheck.case === 'C' && crossCheck.verified === true ? (
                  <span className="text-emerald-400">✓ Backfill stitches cleanly</span>
                ) : null}
                {crossCheck.case === 'C' && crossCheck.verified === false ? (
                  <span className="text-amber-300">
                    ⚠ Backfill gap/mismatch (±
                    {formatINR(Math.abs(crossCheck.diffMinor ?? 0))}) — please check the
                    uploaded file or import missing months first
                  </span>
                ) : null}
                {crossCheck.case === 'D' ? (
                  <span className="text-amber-300">
                    ⚠ No running balance column — please check the uploaded file (account
                    & dates) before committing
                  </span>
                ) : null}
              </>
            ) : null}
            {deletionCheck && deletionCheck.deletedCount > 0 ? (
              <span className="text-rose-200">
                <span className="font-semibold">
                  {deletionCheck.deletedCount} unique deleted record(s) on this account{' '}
                  {deletionCheck.deletedBeforeStmt > 0 && deletionCheck.deletedWithinStmt === 0
                    ? 'before this statement'
                    : deletionCheck.deletedBeforeStmt > 0
                      ? `— ${deletionCheck.deletedBeforeStmt} before it, ${deletionCheck.deletedWithinStmt} inside the statement range`
                      : 'within the statement range'}
                </span>
                <span className="ml-2">
                  — net {formatINRSigned(deletionCheck.deletedNetMinor)}
                  {deletionCheck.explained
                    ? `; explains the ±${formatINR(Math.abs(deletionCheck.diffMinor))} opening diff`
                    : `; does not explain the ±${formatINR(Math.abs(deletionCheck.diffMinor))} opening diff`}
                </span>
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Pre-commit confirmation gate (case C mismatch, verified mismatch, or case D) */}
      {confirmOpen && crossCheck && confirmMessage ? (
        <div className="border-b border-amber-800/50 bg-amber-950/30 px-4 py-2.5 text-[11px] text-amber-200">
          <div className="font-semibold">Confirm before committing</div>
          <p className="mt-1">{confirmMessage}</p>
          {restoredDeletedCount > 0 ? (
            <p className="mt-1 text-rose-200">
              {restoredDeletedCount} previously deleted row(s) will be restored and
              committed along with this file.
            </p>
          ) : null}
          {overlapRowCount > 0 ? (
            <p className="mt-1 text-slate-300">
              {overlapRowCount} overlapping row(s) match existing ledger transactions and
              are skipped on commit.
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onCancelConfirm}
              className={btn('neutral', 'text-xs')}
            >
              Cancel / Review File
            </button>
            <button
              type="button"
              onClick={onConfirmCommit}
              className={btn('primary', 'text-xs')}
            >
              Yes, Commit Rows
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}

export interface StagingNoticeBannersProps {
  skippedRowCount: number;
  skippedNetMinor: number;
  previewClosingMinor: number | null;
  statementClosingMinor: number | null;
  onRestoreAllSkipped: () => void;
  cardMeta: CardMeta | null;
  isCreditCard: boolean;
  hasExistingCardDay: boolean;
  saveCardMeta: boolean;
  onSaveCardMetaChange: (value: boolean) => void;
  cardPaymentCount: number;
}

export function StagingNoticeBanners({
  skippedRowCount,
  skippedNetMinor,
  previewClosingMinor,
  statementClosingMinor,
  onRestoreAllSkipped,
  cardMeta,
  isCreditCard,
  hasExistingCardDay,
  saveCardMeta,
  onSaveCardMetaChange,
  cardPaymentCount,
}: StagingNoticeBannersProps) {
  return (
    <>
      {/* Skipped rows: never deleted, never committed, never persisted */}
      {skippedRowCount > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-gray-800 bg-orange-950/25 px-4 py-1.5 text-[11px] text-orange-200">
          <span>
            {skippedRowCount} row(s) skipped (net{' '}
            <span className="font-mono">{formatINRSigned(skippedNetMinor)}</span>) –{' '}
            <button
              type="button"
              onClick={onRestoreAllSkipped}
              className="cursor-pointer font-semibold text-orange-300 underline hover:text-orange-100"
            >
              Restore all
            </button>
          </span>
          {previewClosingMinor != null && statementClosingMinor != null ? (
            <span className="font-medium">
              Skipped rows change the closing balance: preview{' '}
              <span className="font-mono">{formatINR(previewClosingMinor)}</span> vs
              statement{' '}
              <span className="font-mono">{formatINR(statementClosingMinor)}</span> (net{' '}
              <span className="font-mono">
                {formatINRSigned(previewClosingMinor - statementClosingMinor)}
              </span>
              ). Opening-balance calibration stays off.
            </span>
          ) : null}
        </div>
      ) : null}

      {cardMeta && isCreditCard ? (
        <div className="border-b border-gray-800 bg-sky-950/25 px-4 py-2 text-[11px] text-sky-200">
          <label className="flex flex-wrap cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={saveCardMeta}
              onChange={e => onSaveCardMetaChange(e.target.checked)}
              className="rounded border-gray-600 bg-gray-950 text-sky-500"
            />
            <span className="font-medium text-sky-100">
              {hasExistingCardDay
                ? 'Update card details from statement'
                : 'Save card details to this card'}
            </span>
            <span className="font-mono text-sky-300">
              Statement day: {cardMeta.statement_day ?? '—'} · Due day:{' '}
              {cardMeta.due_day ?? '—'}
              {cardMeta.due_date ? ` (Due ${fmtDate(cardMeta.due_date)})` : ''}
              {cardMeta.credit_limit_minor != null
                ? ` · Limit: ${formatINR(cardMeta.credit_limit_minor)}`
                : ''}
              {cardMeta.total_due_minor != null
                ? ` · Total due: ${formatINR(cardMeta.total_due_minor)}`
                : ''}
            </span>
          </label>
        </div>
      ) : null}

      {cardPaymentCount > 0 ? (
        <div className="border-b border-gray-800 bg-amber-950/20 px-4 py-1.5 text-[11px] text-amber-300">
          {cardPaymentCount} card bill payment row(s) detected — remove already-imported ones with ✕ (they usually appear as “ATD/Auto Debit CC” in the Bank CSV) to avoid duplicates.
        </div>
      ) : null}
    </>
  );
}