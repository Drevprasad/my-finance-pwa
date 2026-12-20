'use client';

// Idle-state reference panel for the CSV import workspace — READ ONLY.
// Renders only while no file is staged (the caller gates it inside the
// `!showStaging` branch), so the staging table keeps 100% viewport width.
// Never touches staged rows, parsing, dedup, overlap math or commit logic.

import { useEffect, useMemo, useState } from 'react';
import { btn } from '@/components/ui';
import { getSupabase } from '@/lib/supabase';
import { useToday } from '@/lib/use-today';
import { formatINR, formatINRSigned } from '@/lib/money';
import type { Acc } from '@/lib/csvImportTypes';
import type { CategoryRow } from '@/lib/types';

/** Latest non-voided, non-opening txn_date per account id. null = still loading. */
type FreshMap = Record<string, string | null>;

interface RecRow {
  id: number;
  txn_date: string;
  payee: string | null;
  kind: string;
  /** Aliased inner join — filters parents, keeps every posting of the txn. */
  ledger_postings: { account_id: number; amount_minor: number }[];
  /** Full postings list — carries the category_id leg (double-entry). */
  postings: { account_id: number; category_id: number | null }[];
}

interface RecordsState {
  accountId: string;
  rows: RecRow[];
}

const DAY_MS = 86_400_000;
const STALE_DAYS = 14;

/** Whole days between two YYYY-MM-DD strings — UTC arithmetic so DST/TZ cannot shift it. */
function daysBetween(iso: string, today: string): number {
  return Math.round(
    (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso}T00:00:00Z`)) / DAY_MS,
  );
}

export function ImportReferencePanel({
  accounts,
  categories,
  accountId,
  onAccountIdChange,
  onChooseFile,
  onFileSelect,
}: {
  accounts: Acc[];
  categories: CategoryRow[];
  accountId: string;
  onAccountIdChange: (id: string) => void;
  /** Opens the single hidden file input owned by CsvImport.tsx. */
  onChooseFile: () => void;
  /** Feeds a dropped file straight into the existing upload handler. */
  onFileSelect: (file: File) => void;
}) {
  const today = useToday(); // null until mounted — never produced during render
  const [dragging, setDragging] = useState(false);
  const [freshness, setFreshness] = useState<FreshMap | null>(null);
  const [records, setRecords] = useState<RecordsState | null>(null);
  const [recordsFailed, setRecordsFailed] = useState(false);

  const catNameById = useMemo(() => {
    const m: Record<number, string> = {};
    categories.forEach(c => {
      m[c.id] = c.name;
    });
    return m;
  }, [categories]);

  // Freshness: one latest-date query per account (non-voided, opening excluded).
  useEffect(() => {
    if (accounts.length === 0) return;
    let alive = true;
    Promise.all(
      accounts.map(async a => {
        const { data } = await getSupabase()
          .from('transactions')
          .select('txn_date,lp:postings!inner(account_id)')
          .eq('lp.account_id', a.id)
          .is('voided_at', null)
          .neq('kind', 'opening')
          .order('txn_date', { ascending: false })
          .limit(1);
        const row = (data as { txn_date: string }[] | null)?.[0];
        return [String(a.id), row?.txn_date ?? null] as const;
      }),
    ).then(entries => {
      if (alive) setFreshness(Object.fromEntries(entries));
    });
    return () => {
      alive = false;
    };
  }, [accounts]);

  // Last imported records for the selected account — read-only preview.
  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    getSupabase()
      .from('transactions')
      .select(
        'id,txn_date,payee,kind,ledger_postings:postings!inner(account_id,amount_minor),postings(account_id,category_id)',
      )
      .eq('ledger_postings.account_id', Number(accountId))
      .is('voided_at', null)
      .neq('kind', 'opening')
      .order('txn_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(7)
      .then(res => {
        if (!alive) return;
        if (res.error) {
          setRecordsFailed(true);
          setRecords({ accountId, rows: [] });
        } else {
          setRecordsFailed(false);
          setRecords({ accountId, rows: (res.data as RecRow[] | null) ?? [] });
        }
      });
    return () => {
      alive = false;
    };
  }, [accountId]);

  const selectedAccount = accounts.find(a => String(a.id) === accountId) ?? null;

  const ageLabel = (lastDate: string | null): string | null => {
    if (!lastDate) return null;
    if (!today) return lastDate; // not mounted yet — show the raw date only
    const d = daysBetween(lastDate, today);
    if (d <= 0) return 'Today';
    return `${d}d ago`;
  };

  const freshnessLoading = freshness === null && accounts.length > 0;
  const recordsLoading =
    !records || records.accountId !== accountId || !accountId;

  return (
    <div className="grid gap-4 lg:grid-cols-12" aria-label="Import reference">
      {/* ── Account Freshness ── */}
      <section className="surface-panel p-4 lg:col-span-5">
        <h3 className="text-sm sm:text-base font-semibold text-gray-100">
          Account freshness
        </h3>
        <p className="mt-0.5 text-xs text-gray-400">
          Balance and last imported statement date — click an account to preview its
          records, set it as the import target, then choose or drop its statement.
        </p>
        {accounts.length === 0 ? (
          <p className="mt-3 text-xs text-slate-400">No active bank or card accounts yet.</p>
        ) : freshnessLoading ? (
          <div className="mt-3 flex flex-col gap-2" aria-hidden="true">
            {accounts.map(a => (
              <div
                key={a.id}
                className="h-11 animate-pulse rounded-lg bg-gray-800/70"
              />
            ))}
          </div>
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            {accounts.map(a => {
              const id = String(a.id);
              const active = id === accountId;
              const lastDate = freshness?.[id] ?? null;
              const age = lastDate && today ? daysBetween(lastDate, today) : null;
              const stale = age != null && age > STALE_DAYS;
              return (
                <div
                  key={a.id}
                  onDragOver={
                    active
                      ? e => {
                          e.preventDefault();
                          setDragging(true);
                        }
                      : undefined
                  }
                  onDragLeave={active ? () => setDragging(false) : undefined}
                  onDrop={
                    active
                      ? e => {
                          e.preventDefault();
                          setDragging(false);
                          const f = e.dataTransfer.files?.[0];
                          if (f) onFileSelect(f);
                        }
                      : undefined
                  }
                  className={`rounded-lg border transition-colors ${
                    active
                      ? 'border-blue-400/70 bg-blue-950/40'
                      : 'border-gray-700 bg-gray-900/50 hover:border-gray-600'
                  } ${dragging && active ? 'border-emerald-400 bg-emerald-950/20' : ''}`}
                >
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => onAccountIdChange(id)}
                    className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/70"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-gray-100">
                        {a.name}
                      </span>
                      {stale ? (
                        <span className="block text-xs text-amber-400">
                          Stale — over {STALE_DAYS} days without a statement
                        </span>
                      ) : null}
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-0.5">
                      <span className="tabular text-sm font-semibold text-gray-100">
                        {formatINR(a.balance_minor)}
                      </span>
                      <span
                        className={`text-xs ${stale ? 'text-amber-400' : 'text-gray-400'}`}
                      >
                        {lastDate ? `${ageLabel(lastDate)} · ${lastDate}` : 'No imports yet'}
                      </span>
                    </span>
                  </button>
                  {active ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-blue-400/30 px-3 py-2">
                      <button
                        type="button"
                        onClick={onChooseFile}
                        className={btn('primary', 'text-xs')}
                      >
                        Import CSV / Excel
                      </button>
                      <span className="text-xs text-gray-400">
                        {dragging
                          ? 'Release to stage the statement'
                          : '…or drop the file on this card'}
                      </span>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ── Last Imported Records (read-only, selected account) ── */}
      <section className="surface-panel p-4 lg:col-span-7">
        {/* Compact dropzone for the selected account — pick or drop feeds onFileSelect. */}
        <div
          onDragOver={e => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={e => {
            e.preventDefault();
            setDragging(false);
            const f = e.dataTransfer.files?.[0];
            if (f) onFileSelect(f);
          }}
          className={`rounded-xl border-2 border-dashed p-3 transition-colors ${
            dragging ? 'border-emerald-400 bg-emerald-950/20' : 'border-slate-600/60'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-gray-200">
              {dragging
                ? 'Release to stage the statement'
                : `Import statement into ${selectedAccount?.name ?? 'the selected account'}`}
            </p>
            <button
              type="button"
              onClick={onChooseFile}
              className={btn('primary', 'text-xs')}
            >
              Choose File (.csv, .xls, .xlsx)
            </button>
          </div>
        </div>
        <p className="mt-1.5 text-xs text-gray-400">
          Auto-extracts payees, dividends, salary & categories and syncs your statement
          balance; attach a Google Pay statement PDF after staging to enrich UPI payees.
        </p>
        <h3 className="mt-3 text-sm sm:text-base font-semibold text-gray-100">
          Last imported records
        </h3>
        <p className="mt-0.5 text-xs text-gray-400">
          {selectedAccount?.name ?? 'Selected account'} · latest 7 non-voided imports —
          check the cutoff row before uploading
        </p>
        {!accountId ? (
          <p className="mt-3 text-xs text-slate-400">Select an account above to preview.</p>
        ) : recordsLoading ? (
          <div className="mt-3 flex flex-col gap-2" aria-hidden="true">
            {Array.from({ length: 7 }, (_, i) => (
              <div key={i} className="h-4 animate-pulse rounded bg-gray-800/70" />
            ))}
          </div>
        ) : recordsFailed ? (
          <p className="mt-3 text-xs text-amber-400">
            Couldn&apos;t load records — try again later.
          </p>
        ) : records.rows.length === 0 ? (
          <p className="mt-3 text-xs text-slate-400">
            No imported transactions yet for this account.
          </p>
        ) : (
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="border-b border-gray-800 text-left text-xs text-gray-400">
                <th className="py-1.5 pr-2 font-medium">Date</th>
                <th className="py-1.5 pr-2 font-medium">Payee</th>
                <th className="hidden py-1.5 pr-2 font-medium sm:table-cell">Category</th>
                <th className="py-1.5 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800/60">
              {records.rows.map(r => {
                const leg =
                  r.ledger_postings.find(p => p.account_id === Number(accountId)) ??
                  r.ledger_postings[0];
                const minor = leg?.amount_minor ?? 0;
                const catLeg = r.postings.find(p => p.category_id != null);
                const catLabel =
                  catLeg?.category_id && catNameById[catLeg.category_id]
                    ? catNameById[catLeg.category_id]
                    : r.kind === 'transfer'
                      ? 'Transfer'
                      : 'Uncategorised';
                return (
                  <tr key={r.id} className="text-gray-200">
                    <td className="tabular py-1.5 pr-2 text-gray-300">{r.txn_date}</td>
                    <td className="py-1.5 pr-2">
                      <span className="block max-w-[16ch] truncate sm:max-w-[24ch]">
                        {r.payee ?? '—'}
                      </span>
                    </td>
                    <td className="hidden py-1.5 pr-2 text-gray-400 sm:table-cell">
                      {catLabel}
                    </td>
                    <td className="tabular py-1.5 text-right text-gray-100">
                      {formatINRSigned(minor)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}