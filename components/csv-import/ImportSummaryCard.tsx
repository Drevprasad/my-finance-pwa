// components/csv-import/ImportSummaryCard.tsx
// The collapsed import card on the home page: target-account select, file
// picker, error / failed-rows / result panels. Presentational — all state and
// handlers stay lifted in CsvImport.tsx.

'use client';

import { Banner, btn, inputCls } from '@/components/ui';
import type { Acc } from '@/lib/csvImportTypes';
import type { ParseReport } from '@/lib/csv';
import type { ImportResult } from '@/lib/types';

export interface ImportSummaryCardProps {
  accounts: Acc[];
  accountId: string;
  busy: boolean;
  error: string | null;
  report: ParseReport | null;
  result: ImportResult | null;
  onAccountIdChange: (id: string) => void;
  onFileChange: (file: File) => void;
}

export function ImportSummaryCard({
  accounts,
  accountId,
  busy,
  error,
  report,
  result,
  onAccountIdChange,
  onFileChange,
}: ImportSummaryCardProps) {
  return (
    <>
      <h2 className="text-base font-bold text-white sm:text-lg">Bulk import bank CSV</h2>

      <div>
        <label htmlFor="csv-account" className="mb-1 block text-xs font-medium text-gray-400">
          Target Account
        </label>
        <select
          id="csv-account"
          value={accountId}
          onChange={e => onAccountIdChange(e.target.value)}
          className={inputCls}
        >
          {accounts.map(a => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
          {accounts.length === 0 && (
            <option value="">No accounts — create one in Settings</option>
          )}
        </select>
      </div>

      <label className={btn('primary', 'w-full cursor-pointer')}>
        {busy ? 'Importing…' : 'Choose Bank or Card Statement (.csv, .xls, .xlsx)'}
        <input
          type="file"
          accept=".csv,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="sr-only"
          onChange={e => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) onFileChange(f);
          }}
          disabled={busy}
        />
      </label>

      <p className="text-xs leading-relaxed text-gray-400">
        Auto-extracts <strong className="text-gray-200">Payees, Dividends, Salary & Categories</strong>, groups recurring merchants for 1-click editing, and syncs your statement balance automatically.
      </p>

      {error ? <Banner kind="error">{error}</Banner> : null}

      {report && report.failed.length > 0 ? (
        <div className="rounded border border-amber-800/60 bg-amber-950/30 p-2.5 text-xs text-amber-300">
          <div className="font-semibold">
            Skipped {report.failed.length} non-transaction row(s):
          </div>
          <ul className="mt-1 max-h-24 space-y-0.5 overflow-y-auto">
            {report.failed.slice(0, 8).map(f => (
              <li key={f.row}>
                Row {f.row}: {f.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {result ? (
        <div className="space-y-1 rounded-lg border border-gray-700 bg-gray-900 p-3 text-xs">
          <p className="font-semibold text-emerald-400">
            Inserted {result.inserted} transaction(s)
          </p>
          <p className="text-gray-400">Skipped active duplicates: {result.skipped}</p>
          {result.failed.length > 0 ? (
            <>
              <p className="text-red-400">Rejected: {result.failed.length}</p>
              <ul className="max-h-24 space-y-0.5 overflow-y-auto text-red-300">
                {result.failed.slice(0, 10).map(f => (
                  <li key={f.row}>
                    Row {f.row}: {f.reason}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}