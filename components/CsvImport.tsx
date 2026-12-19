// components/CsvImport.tsx
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { btn } from '@/components/ui';
import {
  buildCleanedTemplateCsv,
  parseBankCsv,
  type CanonicalRow,
  type ParseReport,
} from '@/lib/csv';
import { fmtDate } from '@/lib/creditCard';
import { formatINR } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { CategoryRow, ImportResult, RuleRow } from '@/lib/types';
import type { GpayEntry } from '@/lib/gpayPdf';

import {
  classifyCrossCheck,
  defaultCalibrateFor,
  groupKeyOf,
  groupTransferMixed,
  isBrokerageKeyword,
  matchBrokerAccount,
  matchCategoryFromHint,
  pickDefaultCat,
  transferNeedsCounterpart,
} from '@/lib/csvImportMatch';
import {
  classifyRowStatuses,
  getRowKey,
  stagedFingerprint,
} from '@/lib/csvImportRowStatus';
import {
  loadDeletedMemory,
  loadRowOverrides,
  saveDeletedMemory,
  saveRowOverride,
} from '@/lib/csvImportMemory';
import { ImportSummaryCard } from '@/components/csv-import/ImportSummaryCard';
import {
  StagingNoticeBanners,
  StagingTopBanners,
} from '@/components/csv-import/StagingBanners';
import { StagingRowTable } from '@/components/csv-import/StagingRowTable';
import { StagingToolbar } from '@/components/csv-import/StagingToolbar';
import type { ViewRow } from '@/components/csv-import/types';
import {
  BALANCE_TOLERANCE_MINOR,
  type Acc,
  type CardSetting,
  type LedgerCtx,
  type RowOverride,
  type RowStatus,
  type StagedRow,
} from '@/lib/csvImportTypes';

/** Deterministic date label with year (client-only modal text). */
const fmtDateY = (iso: string): string => `${fmtDate(iso)} ${iso.slice(0, 4)}`;

export default function CsvImport({ onImported }: { onImported?: () => void }) {
  const [accounts, setAccounts] = useState<Acc[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [accountId, setAccountId] = useState('');
  const [fileName, setFileName] = useState('statement.csv');

  const [report, setReport] = useState<ParseReport | null>(null);
  const [cardSettings, setCardSettings] = useState<Record<number, CardSetting>>({});
  const [saveCardMeta, setSaveCardMeta] = useState(false);
  const [stagedRows, setStagedRows] = useState<StagedRow[]>([]);
  const [showStaging, setShowStaging] = useState(false);
  const [syncOpeningBalance, setSyncOpeningBalance] = useState(true);
  /** Ledger facts for the target account, fetched when a file is loaded.
   *  null = no file yet, or the read failed (cross-check UI stays hidden). */
  const [ledgerCtx, setLedgerCtx] = useState<LedgerCtx | null>(null);
  /** Pre-commit confirmation gate is showing (case C, mismatch, or case D). */
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'all' | 'grouped'>('grouped');
  /** Floating hover tooltip for the Payee input (viewport-fixed coords; `below`
   *  flips the anchor when the first row is too close to the top edge). */
  const [payeeTooltip, setPayeeTooltip] = useState<{
    text: string;
    left: number;
    top: number;
    below: boolean;
  } | null>(null);
  const [searchFilter, setSearchFilter] = useState('');
  const [onlyUnresolvedTransfers, setOnlyUnresolvedTransfers] = useState(false);
  const tableWrapRef = useRef<HTMLDivElement>(null);
  /** Per-row Category / Transfer To select refs, for auto-focus after switching to Transfer. */
  const transferSelRefs = useRef(new Map<string, HTMLSelectElement>());
  const [openNotes, setOpenNotes] = useState<Record<string, boolean>>({});
  /** Merchant group panels, keyed by groupKeyOf() so a skipped first row cannot
   *  change the panel's identity (the representative may change). */
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  /** Rows the user chose not to import. Never persisted — reset per import. */
  const [skippedUids, setSkippedUids] = useState<Record<string, boolean>>({});
  /** Per-row ledger classification, computed once when a file is loaded. */
  const [rowStatuses, setRowStatuses] = useState<Record<string, RowStatus>>({});
  /** Overlapping rows are hidden by default so the review stays readable. */
  const [hideOverlaps, setHideOverlaps] = useState(false);
  /** Previously-deleted rows are visible by default (they carry Restore). */
  const [hideDeleted, setHideDeleted] = useState(false);
  /** Rows the user explicitly clicked Restore on (previously deleted → committed). */
  const [restoredDeleted, setRestoredDeleted] = useState<Record<string, boolean>>({});
  /** Checkbox selection inside an open group panel (keyed by row _uid). */
  const [skippedSel, setSkippedSel] = useState<Record<string, boolean>>({});
  /** Status pill text after a GPay PDF enrichment run (per import, not persisted). */
  const [gpayStatus, setGpayStatus] = useState<string | null>(null);
  const [gpayBusy, setGpayBusy] = useState(false);

  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMeta = useCallback(async () => {
    const db = supabase();
    const [accRes, catRes, ruleRes, cardSetRes] = await Promise.all([
      db
        .from('account_balances')
        .select('id,name,type,subtype,balance_minor')
        .eq('is_active', true)
        .order('name'),
      db
        .from('categories')
        .select('id,name,kind,parent_id,is_active')
        .eq('is_active', true)
        .order('name'),
      db
        .from('rules')
        .select('id,name,search_term,payee_name,category_id,priority,is_active')
        .eq('is_active', true)
        .order('priority'),
      db
        .from('accounts')
        .select('id,statement_day,due_day,credit_limit_minor')
        .eq('is_active', true),
    ]);

    if (accRes.error) {
      setError(accRes.error.message);
      return;
    }

    // Transfer/import targets: active asset & liability accounts (credit cards, loans),
    // excluding internal system accounts.
    const rows = ((accRes.data ?? []) as Acc[]).filter(
      a =>
        (a.type === 'asset' || a.type === 'liability') && a.subtype !== 'system',
    );
    setAccounts(rows);
    if (rows.length > 0) {
      setAccountId(prev => prev || String(rows[0].id));
    }
    setCategories((catRes.data ?? []) as CategoryRow[]);
    setRules((ruleRes.data ?? []) as RuleRow[]);

    const cMap: Record<number, CardSetting> = {};
    ((cardSetRes.data ?? []) as CardSetting[]).forEach(a => {
      cMap[a.id] = a;
    });
    setCardSettings(cMap);
  }, []);

  useEffect(() => {
    void (async () => { await loadMeta(); })();
  }, [loadMeta]);

  useEffect(() => {
    if (!showStaging) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) setShowStaging(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showStaging, busy]);

  const selectedAccount = useMemo(
    () => accounts.find(a => String(a.id) === accountId) ?? null,
    [accounts, accountId],
  );

  /** Read-only ledger context for the target account: existing transaction
   *  dates/amounts plus its opening-balance entry. Read failure yields null
   *  and the cross-check UI simply stays hidden. */
  const loadLedgerCtx = useCallback(async (accId: string): Promise<LedgerCtx | null> => {
    // Reads voided rows too (read-only): they drive the deleted-row detection.
    const { data, error } = await supabase()
      .from('transactions')
      .select(
        'id,txn_date,kind,voided_at,external_ref,narration,ledger_postings:postings!inner(account_id,amount_minor)',
      )
      .eq('ledger_postings.account_id', Number(accId));
    if (error) return null;

    interface TxRow {
      id: number;
      txn_date: string;
      kind: string;
      voided_at: string | null;
      external_ref: string | null;
      narration: string | null;
      ledger_postings: { amount_minor: number }[];
    }
    let openingMinor: number | null = null;
    let openingDate: string | null = null;
    let openingId = -1;
    const txns: { date: string; minor: number }[] = [];
    const activeFps: string[] = [];
    const deletedFps: string[] = [];
    const deletedTxns: { date: string; minor: number; fp: string }[] = [];
    for (const t of (data ?? []) as unknown as TxRow[]) {
      const amount = t.ledger_postings?.[0]?.amount_minor ?? 0;
      if (t.voided_at != null) {
        if (t.kind === 'opening') continue;
        const fp = stagedFingerprint({
          txn_date: t.txn_date,
          amount_minor: amount,
          ref: t.external_ref,
          narration: t.narration ?? '',
        });
        deletedFps.push(fp);
        deletedTxns.push({ date: t.txn_date, minor: amount, fp });
        continue;
      }
      if (t.kind === 'opening') {
        // Mirrors set_account_opening_balance: the newest opening entry wins.
        if (t.id > openingId) {
          openingId = t.id;
          openingMinor = amount;
          openingDate = t.txn_date;
        }
      } else {
        txns.push({ date: t.txn_date, minor: amount });
        activeFps.push(stagedFingerprint({
          txn_date: t.txn_date,
          amount_minor: amount,
          ref: t.external_ref,
          narration: t.narration ?? '',
        }));
      }
    }
    txns.sort((a, b) => a.date.localeCompare(b.date));
    deletedTxns.sort((a, b) => a.date.localeCompare(b.date));
    return {
      txCount: txns.length,
      earliestDate: txns[0]?.date ?? null,
      latestDate: txns[txns.length - 1]?.date ?? null,
      openingMinor,
      openingDate,
      txns,
      activeFps,
      deletedFps,
      deletedTxns,
    };
  }, []);

  const catNameById = useMemo(() => {
    const map: Record<number, string> = {};
    categories.forEach(c => {
      map[c.id] = c.name;
    });
    return map;
  }, [categories]);

  // Apply saved DB rules + smart narration heuristics + brokerage auto-transfer routing
  const applyRulesToRows = useCallback(
    (
      rawRows: CanonicalRow[],
      activeRules: RuleRow[],
      activeCats: CategoryRow[],
      overrides: Record<string, RowOverride> = {},
    ): StagedRow[] => {
      const defExpCat = pickDefaultCat(activeCats, 'expense');
      const defIncCat = pickDefaultCat(activeCats, 'income');

      // Candidate investment accounts (e.g. Zerodha) that brokerage rows may route to
      const investmentAccs: Acc[] = accounts.filter(
        a =>
          String(a.id) !== accountId &&
          (a.subtype === 'investment' || /zerodha|groww|upstox|kuvera|mf|demat/i.test(a.name)),
      );

      // Transfer destination candidates: active asset accounts first, then liabilities
      // (credit cards / loans). System accounts and the source account are excluded.
      const transferCandidates = accounts.filter(
        a =>
          String(a.id) !== accountId &&
          (a.type === 'asset' || a.type === 'liability') &&
          a.subtype !== 'system',
      );

      const defaultTransferAcc =
        transferCandidates.find(
          a => a.type === 'asset' && a.subtype === 'bank',
        )?.id ??
        transferCandidates.find(a => a.type === 'asset')?.id ??
        transferCandidates.find(a => a.type === 'liability')?.id ??
        null;

      return rawRows.map((r, idx) => {
        const upperNarr = r.narration.toUpperCase();
        const upperKey = (r.rule_key ?? '').toUpperCase();
        const upperPayee = (r.payee ?? '').toUpperCase();

        const rowKey = getRowKey(r, idx);
        const override = overrides[rowKey] ?? {};
        const overrideTransferAcc = override.transfer_account_id ?? null;

        // Brokerage keywords alone identify the row; the investment account comes from a
        // name match, and a row is only auto-routed when both are present.
        const isBrokerage = isBrokerageKeyword(upperNarr, upperPayee, upperKey);
        const brokerAcc = matchBrokerAccount(investmentAccs, upperNarr, upperPayee, upperKey);
        const isBrokerageTransfer = isBrokerage && brokerAcc != null;

        // A stored override pointing at some other investment-subtype account is stale
        // for a brokerage row; overrides to non-investment accounts still stand.
        const isStaleBrokerOverride =
          isBrokerage &&
          overrideTransferAcc != null &&
          String(overrideTransferAcc) !== String(brokerAcc) &&
          accounts.some(
            a => String(a.id) === String(overrideTransferAcc) && a.subtype === 'investment',
          );

        const matchedRule = activeRules.find(rule => {
          const term = rule.search_term.trim().toUpperCase();
          if (!term) return false;
          return upperNarr.includes(term) || (Boolean(upperKey) && upperKey.includes(term));
        });

        const kind: 'expense' | 'income' | 'transfer' = isBrokerageTransfer
          ? 'transfer'
          : r.kind === 'transfer' && defaultTransferAcc
            ? 'transfer'
            : r.amount_minor < 0
              ? 'expense'
              : 'income';

        const targetTransferAcc = isBrokerage
          ? brokerAcc
          : (r.transfer_account_id ??
            // ICICI card-payment rows are transfers by design — keep their default.
            (r.is_card_payment ? defaultTransferAcc : null));

        const hintedCatId =
          kind === 'transfer'
            ? null
            : matchCategoryFromHint(activeCats, kind, r.category_hint);

        const defaultCat =
          kind === 'expense' ? defExpCat : kind === 'income' ? defIncCat : null;

        // Brokerage rows always route to the matched account; stored overrides pointing
        // at a different investment account are treated as stale.
        const effOverride =
          isBrokerage &&
          overrideTransferAcc != null &&
          isStaleBrokerOverride
            ? { ...override, transfer_account_id: brokerAcc }
            : override;

        return {
          ...r,
          _uid: rowKey,
          kind,
          payee: matchedRule?.payee_name || r.payee || 'Bank Import',
          category_id:
            kind === 'transfer'
              ? null
              : (matchedRule?.category_id ?? r.category_id ?? hintedCatId ?? defaultCat),
          transfer_account_id: kind === 'transfer' ? targetTransferAcc : null,
          // A counterpart restored from a saved override counts as a real choice.
          _transferChosen:
            isBrokerageTransfer ||
            (overrideTransferAcc != null && !isStaleBrokerOverride),
          // Re-apply the user's persisted per-row edits on top of auto-matching.
          ...effOverride,
        };
      });
    },
    [accounts, accountId],
  );

  // Persist user edits keyed by the stable row key (S No. when available)
  const persistOverrides = useCallback(
    (baseRows: StagedRow[], changes: { idx: number; override: RowOverride }[]) => {
      if (!accountId) return;
      for (const { idx, override } of changes) {
        const r = baseRows[idx];
        if (!r) continue;
        saveRowOverride(accountId, fileName, getRowKey(r, idx), override);
      }
    },
    [accountId, fileName],
  );

  /** Rows that will actually be committed: user-skipped rows are out, and so
   *  are previously-deleted rows unless the user clicked Restore on them.
   *  Overlapping rows stay in the payload — import_statement skips them. */
  const activeRows = useMemo(
    () =>
      stagedRows.filter(
        r =>
          !skippedUids[r._uid] &&
          !(rowStatuses[r._uid] === 'deleted' && !restoredDeleted[r._uid]),
      ),
    [stagedRows, skippedUids, rowStatuses, restoredDeleted],
  );

  /** Rows rendered in the table: overlaps/deleted hidden only by their toggles,
   *  skipped rows never appear. */
  const listedRows = useMemo(
    () =>
      stagedRows.filter(r => {
        const s = rowStatuses[r._uid] ?? 'new';
        if (s === 'overlap' && hideOverlaps) return false;
        if (s === 'deleted' && hideDeleted) return false;
        return !skippedUids[r._uid];
      }),
    [stagedRows, rowStatuses, hideOverlaps, hideDeleted, skippedUids],
  );

  const overlapRowCount = useMemo(
    () => stagedRows.filter(r => (rowStatuses[r._uid] ?? 'new') === 'overlap').length,
    [stagedRows, rowStatuses],
  );

  const deletedRowCount = useMemo(
    () => stagedRows.filter(r => (rowStatuses[r._uid] ?? 'new') === 'deleted').length,
    [stagedRows, rowStatuses],
  );

  const restoredDeletedCount = useMemo(
    () =>
      stagedRows.filter(
        r => (rowStatuses[r._uid] ?? 'new') === 'deleted' && restoredDeleted[r._uid],
      ).length,
    [stagedRows, rowStatuses, restoredDeleted],
  );

  /** Transfer rows needing a counterpart: overlaps and un-restored deleted rows
   *  are excluded (they are not part of this import's decision). */
  const transferValidationRows = useMemo(
    () => activeRows.filter(r => (rowStatuses[r._uid] ?? 'new') !== 'overlap'),
    [activeRows, rowStatuses],
  );

  /** Rows that will actually be inserted: new rows plus explicitly restored
   *  previously-deleted rows. Overlaps are skipped by import_statement and
   *  skipped rows are out of the payload. */
  const commitRowCount = useMemo(
    () => transferValidationRows.length,
    [transferValidationRows],
  );

  // Skipped rows are kept in state (not deleted) so Restore all can put them back.
  const skippedRows = useMemo(
    () => stagedRows.filter(r => skippedUids[r._uid]),
    [stagedRows, skippedUids],
  );

  const skippedNetMinor = useMemo(
    () => skippedRows.reduce((acc, r) => acc + r.amount_minor, 0),
    [skippedRows],
  );

  // Statement reconciliation metrics
  const stagingMetrics = useMemo(() => {
    // Net reflects only the rows that will be committed; the opening and closing
    // balances stay on the statement's own values so skips cannot rewrite them.
    const netChangeMinor = activeRows.reduce((acc, r) => acc + r.amount_minor, 0);
    const firstWithBal = stagedRows.find(r => r.balance_minor != null);
    const lastWithBal = [...stagedRows].reverse().find(r => r.balance_minor != null);

    const csvOpeningMinor =
      firstWithBal && firstWithBal.balance_minor != null
        ? firstWithBal.balance_minor - firstWithBal.amount_minor
        : (report?.opening_balance_minor ?? null);

    const csvClosingMinor =
      lastWithBal?.balance_minor ?? report?.closing_balance_minor ?? null;

    const currentLedgerMinor = selectedAccount?.balance_minor ?? 0;

    const alreadyReconciled =
      csvClosingMinor != null && Math.abs(currentLedgerMinor - csvClosingMinor) < 5;

    const projectedLedgerMinor =
      syncOpeningBalance && csvOpeningMinor != null
        ? csvOpeningMinor + netChangeMinor
        : alreadyReconciled
          ? currentLedgerMinor
          : currentLedgerMinor + netChangeMinor;

    return {
      netChangeMinor,
      csvOpeningMinor,
      csvClosingMinor,
      projectedLedgerMinor,
      alreadyReconciled,
    };
  }, [stagedRows, activeRows, report, selectedAccount, syncOpeningBalance]);

  // What the statement itself says the closing balance is, skips or no skips.
  const statementClosingMinor = useMemo(() => {
    const lastWithBal = [...stagedRows].reverse().find(r => r.balance_minor != null);
    return lastWithBal?.balance_minor ?? report?.closing_balance_minor ?? null;
  }, [stagedRows, report]);

  // Preview closing balance if the skipped rows are left out.
  const previewClosingMinor =
    stagingMetrics.csvOpeningMinor != null
      ? stagingMetrics.csvOpeningMinor + stagingMetrics.netChangeMinor
      : null;

  // Opening/Closing Balance Cross-Check against the fetched ledger context.
  const crossCheck = useMemo(() => {
    if (!ledgerCtx || !activeRows.length) return null;
    const stmtStart = activeRows.reduce(
      (min, r) => (r.txn_date < min ? r.txn_date : min),
      activeRows[0].txn_date,
    );
    const stmtEnd = activeRows.reduce(
      (max, r) => (r.txn_date > max ? r.txn_date : max),
      activeRows[0].txn_date,
    );
    const hasBalCol = stagedRows.some(r => r.balance_minor != null);
    return classifyCrossCheck(
      ledgerCtx,
      stmtStart,
      stmtEnd,
      stagingMetrics.csvOpeningMinor,
      stagingMetrics.csvClosingMinor,
      hasBalCol,
    );
  }, [ledgerCtx, activeRows, stagedRows, stagingMetrics]);

  /** Deletion-aware balance cross-check (read-only math over ledger context).
   *  newOnlyNet counts only non-overlapping, non-skipped rows; the ledger is
   *  then compared against the statement's closing balance, and any deleted
   *  postings on this account up to stmtEndDate are offered as an explanation.
   *  The same record can be voided more than once, so deleted postings are
   *  deduped by fingerprint before their net is summed. */
  const deletionCheck = useMemo(() => {
    if (!selectedAccount || !ledgerCtx || !stagedRows.length) return null;
    const stmtStart = stagedRows.reduce(
      (min, r) => (r.txn_date < min ? r.txn_date : min),
      stagedRows[0].txn_date,
    );
    const stmtEnd = stagedRows.reduce(
      (max, r) => (r.txn_date > max ? r.txn_date : max),
      stagedRows[0].txn_date,
    );
    const newOnlyNetMinor = stagedRows
      .filter(r => (rowStatuses[r._uid] ?? 'new') === 'new' && !skippedUids[r._uid])
      .reduce((acc, r) => acc + r.amount_minor, 0);
    const closingMinor = stagingMetrics.csvClosingMinor;
    if (closingMinor == null) return null;

    // Dedupe by fingerprint: repeated voids of one record must count once.
    const seen = new Set<string>();
    const deletedUnique: { date: string; minor: number; fp: string }[] = [];
    for (const t of ledgerCtx.deletedTxns) {
      if (t.fp && seen.has(t.fp)) continue;
      if (t.fp) seen.add(t.fp);
      deletedUnique.push(t);
    }
    const deletedInWindow = deletedUnique.filter(t => t.date <= stmtEnd);
    const deletedNetMinor = deletedInWindow.reduce((acc, t) => acc + t.minor, 0);
    // Wording depends on whether the deleted records fall inside the statement
    // or precede it (they explain the opening difference either way).
    const deletedBeforeStmt = deletedInWindow.filter(t => t.date < stmtStart).length;
    const deletedWithinStmt = deletedInWindow.length - deletedBeforeStmt;

    const effectiveOpeningMinor = closingMinor - newOnlyNetMinor;
    const diffMinor = (selectedAccount.balance_minor ?? 0) + newOnlyNetMinor - closingMinor;

    // The difference is explained when it matches, or differs by exactly, the
    // net of the previously deleted postings (tolerance = 1 paise).
    const explained =
      deletedInWindow.length > 0 &&
      (Math.abs(diffMinor) <= BALANCE_TOLERANCE_MINOR ||
        Math.abs(Math.abs(diffMinor) - Math.abs(deletedNetMinor)) <= BALANCE_TOLERANCE_MINOR);

    return {
      newOnlyNetMinor,
      effectiveOpeningMinor,
      diffMinor,
      deletedCount: deletedInWindow.length,
      deletedNetMinor,
      deletedBeforeStmt,
      deletedWithinStmt,
      explained,
    };
  }, [selectedAccount, ledgerCtx, stagedRows, rowStatuses, skippedUids, stagingMetrics.csvClosingMinor]);

  // Explicit confirmation is required only for a verified mismatch (case B/C)
  // or an unverifiable upload (case D). Case A and verified B stay one-click.
  const needsConfirm = crossCheck != null && crossCheck.verified === false;

  // Confirmation-prompt wording for the gate.
  const confirmMessage = useMemo(() => {
    if (!crossCheck || crossCheck.verified !== false) return null;
    const range = `${fmtDateY(crossCheck.stmtStart)} – ${fmtDateY(crossCheck.stmtEnd)}`;
    if (crossCheck.case === 'C') {
      const shift = stagingMetrics.csvOpeningMinor != null
        ? ` and shifting Opening Balance to ${formatINR(stagingMetrics.csvOpeningMinor)}`
        : '';
      return `You are importing older records (${range})${shift}. The backfill could not be stitched to the ledger automatically — please check the uploaded file or import the missing months first.`;
    }
    if (crossCheck.case === 'D') {
      return `Balance could not be verified automatically — have you checked the uploaded file (account & dates) before committing?`;
    }
    return `Opening balance differs by ${formatINR(Math.abs(crossCheck.diffMinor ?? 0))} from the ledger — have you checked the uploaded file?`;
  }, [crossCheck, stagingMetrics.csvOpeningMinor]);

  // Unique merchant groups for fast bulk editing
  const groupedMerchants = useMemo(() => {
    const map = new Map<
      string,
      {
        groupKey: string;
        representative: StagedRow;
        count: number;
        totalMinor: number;
        rows: StagedRow[];
        firstDate: string;
        lastDate: string;
      }
    >();

    listedRows.forEach(row => {
      const key = groupKeyOf(row);
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        existing.totalMinor += row.amount_minor;
        existing.rows.push(row);
        if (row.txn_date < existing.firstDate) existing.firstDate = row.txn_date;
        if (row.txn_date > existing.lastDate) existing.lastDate = row.txn_date;
      } else {
        map.set(key, {
          groupKey: key,
          representative: row,
          count: 1,
          totalMinor: row.amount_minor,
          rows: [row],
          firstDate: row.txn_date,
          lastDate: row.txn_date,
        });
      }
    });

    // Display order only: commit and Download Cleaned CSV use activeRows as-is.
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || b.lastDate.localeCompare(a.lastDate),
    );
  }, [listedRows]);

  // ICICI CC statements: Cr. rows that are card bill payments (likely already
  // present in the Bank CSV as ATD/Auto Debit CC debit rows).
  const cardPaymentCount = useMemo(
    () => activeRows.filter(r => r.is_card_payment).length,
    [activeRows],
  );

  // Transfer rows whose counterpart account has not been confirmed yet.
  // Overlaps and un-restored previously-deleted rows are excluded.
  const unconfirmedTransferCount = useMemo(() => {
    // A row needs a counterpart if it needs one on its own, or if its
    // merchant group has mixed transfer counterparts.
    const byKey = new Map<string, StagedRow[]>();
    for (const r of transferValidationRows) {
      const k = groupKeyOf(r);
      const g = byKey.get(k);
      if (g) g.push(r);
      else byKey.set(k, [r]);
    }
    return transferValidationRows.filter(r => {
      const g = byKey.get(groupKeyOf(r)) ?? [r];
      return transferNeedsCounterpart(r) || g.length > 1 && groupTransferMixed(g);
    }).length;
  }, [transferValidationRows]);

  // Auto-clear the unresolved-transfers filter once no unresolved rows remain
  // (setState-during-render pattern; React re-renders immediately).
  if (onlyUnresolvedTransfers && unconfirmedTransferCount === 0) {
    setOnlyUnresolvedTransfers(false);
  }

  const visibleRows = useMemo<ViewRow[]>(() => {
    const q = searchFilter.trim().toLowerCase();
    const base =
      viewMode === 'grouped'
        ? groupedMerchants.map(g => ({
            ...g.representative,
            _groupCount: g.count,
            _groupTotal: g.totalMinor,
            // Flagged if any row in the group still needs a counterpart.
            _transferFlagged:
              g.rows.some(transferNeedsCounterpart) || groupTransferMixed(g.rows),
            _transferMixed: groupTransferMixed(g.rows),
            _groupFirst: g.firstDate,
            _groupLast: g.lastDate,
            // Worst-case status across the group drives the row styling.
            _status:
              (g.rows.some(r => (rowStatuses[r._uid] ?? 'new') === 'deleted')
                ? 'deleted'
                : g.rows.some(r => (rowStatuses[r._uid] ?? 'new') === 'overlap')
                  ? 'overlap'
                  : 'new') as RowStatus,
            // Editing the payee changes the group key, so the panel closes — intended.
            _groupRows:
              openGroups[g.groupKey] && g.count > 1
                ? [...g.rows].sort(
                    (a, b) =>
                      b.txn_date.localeCompare(a.txn_date) ||
                      (b.row_no ?? 0) - (a.row_no ?? 0),
                  )
                : []
          }))
        : listedRows.map(r => ({
            ...r,
            _groupCount: 1,
            _groupTotal: r.amount_minor,
            _transferFlagged: transferNeedsCounterpart(r),
            _transferMixed: false,
            _groupRows: [],
            _groupFirst: r.txn_date,
            _groupLast: r.txn_date,
            _status: rowStatuses[r._uid] ?? 'new',
          }));

    const filtered = onlyUnresolvedTransfers
      ? base.filter(r => r._transferFlagged)
      : base;
    if (!q) return filtered;
    return filtered.filter(
      r =>
        (r.payee ?? '').toLowerCase().includes(q) ||
        r.narration.toLowerCase().includes(q) ||
        (r.notes ?? '').toLowerCase().includes(q) ||
        r.txn_date.includes(q),
    );
  }, [viewMode, groupedMerchants, listedRows, searchFilter, openGroups, onlyUnresolvedTransfers, rowStatuses]);

  const onFile = useCallback(
    async (file: File) => {

      setResult(null);
      setReport(null);
      setError(null);
      setGpayStatus(null);
      setFileName(file.name);
      setLedgerCtx(null);
      setConfirmOpen(false);
      setRowStatuses({});
      setRestoredDeleted({});

      try {
        if (!accountId) throw new Error('Choose the target account first.');
        const parsed = await parseBankCsv(file);
        setReport(parsed);

        // CC statements carry statement/due day + limit in the preamble — offer to save.
        setSaveCardMeta(
          Boolean(
            parsed.card_meta &&
            selectedAccount?.subtype === 'credit_card' &&
            !cardSettings[Number(accountId)]?.statement_day,
          ),
        );

        if (!parsed.rows.length) {
          setError('No importable rows found in the statement file. Check the parse errors below.');
          return;
        }

        const overrides = loadRowOverrides(accountId, file.name);
        const enriched = applyRulesToRows(parsed.rows, rules, categories, overrides);
        setStagedRows(enriched);

        // Cross-check defaults: read the ledger context, then classify the upload.
        // If the ledger read fails, keep the old heuristic (calibrate when the
        // statement has an opening balance and the account is not already at closing).
        const ledger = await loadLedgerCtx(accountId);
        setLedgerCtx(ledger);

        // Classify every staged row against the ledger + this account's
        // previously-dismissed fingerprint memory (localStorage).
        const statuses = classifyRowStatuses(
          enriched,
          ledger?.activeFps ?? [],
          ledger?.deletedFps ?? [],
          loadDeletedMemory(accountId),
        );
        setRowStatuses(statuses);
        const overlapHits = Object.values(statuses).filter(s => s === 'overlap').length;
        setHideOverlaps(overlapHits > 0);
        setHideDeleted(false);

        const hasBalCol = enriched.some(r => r.balance_minor != null);
        const stmtStart = enriched.reduce(
          (min, r) => (r.txn_date < min ? r.txn_date : min),
          enriched[0].txn_date,
        );
        const stmtEnd = enriched.reduce(
          (max, r) => (r.txn_date > max ? r.txn_date : max),
          enriched[0].txn_date,
        );
        const c = ledger
          ? classifyCrossCheck(
              ledger,
              stmtStart,
              stmtEnd,
              parsed.opening_balance_minor,
              parsed.closing_balance_minor,
              hasBalCol,
            )
          : null;
        if (c) {
          setSyncOpeningBalance(defaultCalibrateFor(c));
        } else {
          const currentBal = selectedAccount?.balance_minor ?? 0;
          const alreadyAtClosing =
            parsed.closing_balance_minor != null &&
            Math.abs(currentBal - parsed.closing_balance_minor) < 5;
          setSyncOpeningBalance(
            parsed.opening_balance_minor != null && !alreadyAtClosing,
          );
        }

        setViewMode(enriched.length > 25 ? 'grouped' : 'all');
        setSearchFilter('');
        // Skips never carry over between imports.
        setSkippedUids({});
        setSkippedSel({});
        setShowStaging(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [accountId, applyRulesToRows, rules, categories, selectedAccount, cardSettings, loadLedgerCtx],
  );

  const updateRowPayee = useCallback(
    (uid: string, newPayee: string) => {
      setStagedRows(prev => {
        const targetRow = prev.find(r => r._uid === uid);
        const targetKey = (targetRow?.rule_key ?? '').trim().toUpperCase();
        const changes: { idx: number; override: RowOverride }[] = [];

        const next = prev.map((row, idx) => {
          if (row._uid === uid) {
            changes.push({ idx, override: { payee: newPayee } });
            return { ...row, payee: newPayee };
          }
          if (
            targetKey.length >= 3 &&
            (row.rule_key ?? '').trim().toUpperCase() === targetKey
          ) {
            changes.push({ idx, override: { payee: newPayee } });
            return { ...row, payee: newPayee };
          }
          return row;
        });

        persistOverrides(prev, changes);
        return next;
      });
    },
    [persistOverrides],
  );

  const updateRowCategory = useCallback(
    (uid: string, newCatId: number | null) => {
      setStagedRows(prev => {
        const targetRow = prev.find(r => r._uid === uid);
        const targetKey = (targetRow?.rule_key ?? '').trim().toUpperCase();
        const changes: { idx: number; override: RowOverride }[] = [];

        const next = prev.map((row, idx) => {
          if (row._uid === uid) {
            changes.push({ idx, override: { category_id: newCatId } });
            return { ...row, category_id: newCatId };
          }
          if (
            targetKey.length >= 3 &&
            (row.rule_key ?? '').trim().toUpperCase() === targetKey &&
            row.kind === targetRow?.kind
          ) {
            changes.push({ idx, override: { category_id: newCatId } });
            return { ...row, category_id: newCatId };
          }
          return row;
        });

        persistOverrides(prev, changes);
        return next;
      });
    },
    [persistOverrides],
  );

  const updateRowKind = useCallback(
    (uid: string, newKind: 'expense' | 'income' | 'transfer') => {
      const defCat = newKind === 'transfer' ? null : pickDefaultCat(categories, newKind);
      // Prefer an asset counter-account, then a liability (credit card / loan); never the source account.
      const otherAcc =
        accounts.find(
          a => String(a.id) !== accountId && a.type === 'asset' && a.subtype !== 'system',
        )?.id ??
        accounts.find(
          a => String(a.id) !== accountId && a.type === 'liability' && a.subtype !== 'system',
        )?.id ??
        null;

      setStagedRows(prev => {
        const targetRow = prev.find(r => r._uid === uid);
        const targetKey = (targetRow?.rule_key ?? '').trim().toUpperCase();
        const changes: { idx: number; override: RowOverride }[] = [];

        const next = prev.map((row, idx) => {
          const isMatch =
            row._uid === uid ||
            (targetKey.length >= 3 &&
              (row.rule_key ?? '').trim().toUpperCase() === targetKey &&
              row.kind === targetRow?.kind);

          if (!isMatch) return row;
          const updated = {
            ...row,
            kind: newKind,
            category_id: newKind === 'transfer' ? null : defCat,
            transfer_account_id:
              newKind === 'transfer'
                ? (row.transfer_account_id ?? otherAcc)
                : row.transfer_account_id,
            // Flipping a row to Transfer does not confirm its counterpart.
            _transferChosen: newKind === 'transfer' ? false : row._transferChosen,
          };
          changes.push({
            idx,
            override: {
              kind: updated.kind,
              category_id: updated.category_id,
              transfer_account_id: updated.transfer_account_id,
            },
          });
          if (newKind === 'transfer') {
            // The counterpart stays unconfirmed on this flip; focus that row's
            // picker on the next tick so the account can be chosen immediately.
            setTimeout(() => transferSelRefs.current.get(uid)?.focus(), 0);
          }
          return updated;
        });

        persistOverrides(prev, changes);
        return next;
      });
    },
    [categories, accounts, accountId, persistOverrides],
  );

  const updateRowTransferAcc = useCallback(
    (uid: string, targetAccId: number | null) => {
      setStagedRows(prev => {
        const targetRow = prev.find(r => r._uid === uid);
        const targetKey = (targetRow?.rule_key ?? '').trim().toUpperCase();
        const targetGroupKey = targetRow ? groupKeyOf(targetRow) : '';
        const changes: { idx: number; override: RowOverride }[] = [];

        // Only a concrete account clears the "needs counterpart" flag.
        const chosen = targetAccId != null;
        const next = prev.map((row, idx) => {
          if (row._uid === uid) {
            changes.push({ idx, override: { transfer_account_id: targetAccId } });
            return { ...row, transfer_account_id: targetAccId, _transferChosen: chosen };
          }
          // Grouped view: every transfer row in the clicked row's group.
          const groupHit =
            viewMode === 'grouped' &&
            row.kind === 'transfer' &&
            groupKeyOf(row) === targetGroupKey;
          if (
            groupHit ||
            (
              targetKey.length >= 3 &&
              (row.rule_key ?? '').trim().toUpperCase() === targetKey &&
              row.kind === 'transfer'
            )
          ) {
            changes.push({ idx, override: { transfer_account_id: targetAccId } });
            return { ...row, transfer_account_id: targetAccId, _transferChosen: chosen };
          }
          return row;
        });

        persistOverrides(prev, changes);
        return next;
      });
    },
    [persistOverrides, viewMode],
  );

  const toggleNoteEditor = useCallback((uid: string) => {
    setOpenNotes(prev => {
      const open = !prev[uid];
      const next = { ...prev };
      if (open) next[uid] = true; else delete next[uid];
      return next;
    });
  }, []);

  const toggleGroup = useCallback((groupKey: string) => {
    // Closing a panel drops any pending row selection inside it.
    setSkippedSel({});
    setOpenGroups(prev => {
      const next = { ...prev };
      if (next[groupKey]) delete next[groupKey];
      else next[groupKey] = true;
      return next;
    });
  }, []);

  /** Note for one row only — unlike updateRowNote it never fans out to the group. */
  const updateRowNoteOnly = useCallback(
    (uid: string, newNote: string) => {
      setStagedRows(prev => {
        const idx = prev.findIndex(r => r._uid === uid);
        if (idx < 0) return prev;
        persistOverrides(prev, [{ idx, override: { notes: newNote } }]);
        return prev.map(r => (r._uid === uid ? { ...r, notes: newNote } : r));
      });
    },
    [persistOverrides],
  );

  /** Rows the user opted out of this import. Kept in state, never deleted,
   *  never persisted: Restore all puts them straight back. */
  const skipRows = useCallback(
    (uids: string[]) => {
      if (!uids.length) return;
      setSkippedUids(prev => {
        const next = { ...prev };
        for (const uid of uids) next[uid] = true;
        return next;
      });
      setSkippedSel({});
      setOpenNotes(prev => {
        const next = { ...prev };
        for (const uid of uids) delete next[uid];
        return next;
      });
      // Skipped rows would make the calibrated opening balance silently absorb
      // the difference, so calibration is forced off while anything is skipped.
      setSyncOpeningBalance(false);
    },
    [],
  );

  const skipRow = useCallback(
    (uid: string) => skipRows([uid]),
    [skipRows],
  );

  /** Skip every active row sharing the clicked row's merchant group. */
  const skipMerchantGroup = useCallback(
    (uid: string) => {
      const target = activeRows.find(r => r._uid === uid);
      if (!target) return;
      const key = groupKeyOf(target);
      skipRows(activeRows.filter(r => groupKeyOf(r) === key).map(r => r._uid));
    },
    [activeRows, skipRows],
  );

  const restoreAllSkipped = useCallback(() => {
    setSkippedUids({});
    setSkippedSel({});
  }, []);

  /** Put a previously-deleted row back into the commit payload. */
  const restoreDeletedRow = useCallback((uid: string) => {
    setRestoredDeleted(prev => {
      const next = { ...prev };
      if (next[uid]) delete next[uid];
      else next[uid] = true;
      return next;
    });
  }, []);

  const toggleRowSelection = useCallback((uid: string) => {
    setSkippedSel(prev => {
      const next = { ...prev };
      if (next[uid]) delete next[uid];
      else next[uid] = true;
      return next;
    });
  }, []);

  const updateRowNote = useCallback(
    (uid: string, newNote: string) => {
      setStagedRows(prev => {
        const targetRow = prev.find(r => r._uid === uid);
        const targetKey = (targetRow?.rule_key ?? '').trim().toUpperCase();
        const changes: { idx: number; override: RowOverride }[] = [];

        const next = prev.map((row, idx) => {
          // All Rows mode: only this row. Unique Merchants mode: every row in
          // the merchant group (consistent with Payee/Category bulk edits).
          const isMatch =
            row._uid === uid ||
            (viewMode === 'grouped' &&
              targetKey.length >= 3 &&
              (row.rule_key ?? '').trim().toUpperCase() === targetKey &&
              row.kind === targetRow?.kind);

          if (!isMatch) return row;
          changes.push({ idx, override: { notes: newNote } });
          return { ...row, notes: newNote };
        });

        persistOverrides(prev, changes);
        return next;
      });
    },
    [persistOverrides, viewMode],
  );

  /** Enrich staged payees from a Google Pay Transaction Statement PDF.
   *  Matching: 12-digit UPI ID from ref/narration first; fallback (only when the
   *  bank remark has no 12-digit ID) by unique date + exact abs amount + direction.
   *  Only `payee` / `category_id` change — narration and ref stay untouched, so
   *  import_statement deduplication is unaffected. */
  const enrichWithGPayPdf = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || stagedRows.length === 0) return;
      setGpayBusy(true);
      setError(null);
      try {
        const { parseGpayPdf } = await import('@/lib/gpayPdf');
        const gpay = await parseGpayPdf(file);

        // Unique fallback index: "date|abs amount|direction" → occurrence count.
        const fallbackCounts = new Map<string, number>();
        for (const entry of gpay.entries) {
          const key = `${entry.date}|${Math.abs(entry.amountMinor)}|${entry.direction}`;
          fallbackCounts.set(key, (fallbackCounts.get(key) ?? 0) + 1);
        }

        const isUncategorisedName = /uncategori[sz]ed/i;
        const changes: { idx: number; override: RowOverride }[] = [];
        let matched = 0;
        let upiRows = 0;

        const next = stagedRows.map((row, idx) => {
          const remark = `${row.ref ?? ''} ${row.narration}`;
          const isUpiLike =
            /\b\d{12}\b/.test(remark) ||
            /\bUPI\b/i.test(remark) ||
            /\bUPI\b/i.test(row.rule_key ?? '');
          if (isUpiLike) upiRows += 1;

          const idMatch = remark.match(/\b(\d{12})\b/);
          let entry: GpayEntry | null = null;
          if (idMatch && gpay.byRrn[idMatch[1]]) {
            entry = gpay.byRrn[idMatch[1]];
          } else {
            const dir =
              row.kind === 'transfer' ? 'self' : row.amount_minor < 0 ? 'out' : 'in';
            const key = `${row.txn_date}|${Math.abs(row.amount_minor)}|${dir}`;
            // Fallback applies only when exactly one GPay entry matches.
            if (fallbackCounts.get(key) === 1) {
              entry =
                gpay.entries.find(
                  en => `${en.date}|${Math.abs(en.amountMinor)}|${en.direction}` === key,
                ) ?? null;
            }
          }
          if (!entry || !entry.payee) return row;
          matched += 1;
          if (entry.payee === row.payee) return row;

          const override: RowOverride = { payee: entry.payee };
          const cat = categories.find(c => c.id === row.category_id);
          if (cat && isUncategorisedName.test(cat.name)) {
            // Re-run payee-rule matching against GPay's clean name.
            const rule = rules.find(r => {
              const term = r.search_term.trim().toUpperCase();
              return Boolean(term) && entry!.payee.toUpperCase().includes(term);
            });
            if (rule) override.category_id = rule.category_id;
          }
          changes.push({ idx, override });
          return { ...row, ...override };
        });

        persistOverrides(stagedRows, changes);
        setStagedRows(next);
        setGpayStatus(`GPay enriched: ${matched} / ${upiRows} UPI rows`);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : `Could not read ${file.name} as a PDF.`,
        );
      } finally {
        setGpayBusy(false);
      }
    },
    [stagedRows, categories, rules, persistOverrides],
  );

  const downloadCleanedCsv = useCallback(() => {
    if (!activeRows.length) return;
    const csvText = buildCleanedTemplateCsv(activeRows, catNameById);
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cleaned-${fileName}`;
    a.click();
    URL.revokeObjectURL(url);
  }, [activeRows, catNameById, fileName]);

  const commitImport = async () => {
    if (!accountId || commitRowCount === 0) return;
    setBusy(true);
    setError(null);

    try {
      const db = supabase();
      const targetAccId = Number(accountId);

      // 1. Calibrate account opening balance from CSV's implied opening balance.
      //    Skipped rows disable this: calibrating would silently absorb the gap.
      if (syncOpeningBalance && skippedRows.length === 0 && stagingMetrics.csvOpeningMinor != null) {
        // Prefer the classified statement start (Case C backfills shift the
        // opening back to stmtStart - 1) over the active-row minimum.
        const earliestDate =
          crossCheck?.stmtStart ??
          activeRows.reduce(
            (min, r) => (r.txn_date < min ? r.txn_date : min),
            activeRows[0].txn_date,
          );
        const openingDateObj = new Date(`${earliestDate}T00:00:00Z`);
        openingDateObj.setUTCDate(openingDateObj.getUTCDate() - 1);
        const openingDateStr = openingDateObj.toISOString().slice(0, 10);

        const { error: openErr } = await db.rpc('set_account_opening_balance', {
          p_account_id: targetAccId,
          p_amount_minor: stagingMetrics.csvOpeningMinor,
          p_date: openingDateStr,
        });
        if (openErr) throw new Error(`Opening balance sync failed: ${openErr.message}`);
      }

      // 2. Commit staged transactions
      const payload: CanonicalRow[] = activeRows.map(
        ({ _uid, _transferChosen, category_hint, row_no, is_card_payment, ...rest }) => rest,
      );
      const { data, error: rpcErr } = await db.rpc('import_statement', {
        p_account_id: targetAccId,
        p_rows: payload,
        p_file_name: fileName,
        p_source_type: 'csv',
      });

      if (rpcErr) throw new Error(rpcErr.message);

      // Remember the fingerprints of the rows the user dismissed with ×, keyed
      // by this account, so a future overlapping upload remembers the skip.
      saveDeletedMemory(
        accountId,
        stagedRows.filter(r => skippedUids[r._uid]).map(r => stagedFingerprint(r)),
      );
      // Save card metadata (statement day / due day / credit limit) from the CC preamble.
      const cm = report?.card_meta;
      if (saveCardMeta && cm && selectedAccount?.subtype === 'credit_card') {
        const patch: Record<string, number> = {};
        if (cm.statement_day != null) patch.statement_day = cm.statement_day;
        if (cm.due_day != null) patch.due_day = cm.due_day;
        if (cm.credit_limit_minor != null) patch.credit_limit_minor = cm.credit_limit_minor;
        if (Object.keys(patch).length > 0) {
          const { error: metaErr } = await db
            .from('accounts')
            .update(patch)
            .eq('id', targetAccId);
          if (metaErr) {
            throw new Error(`Statement imported, but card details update failed: ${metaErr.message}`);
          }
        }
      }

      setResult(data as ImportResult);
      setShowStaging(false);
      // Skips, classifications and restores belong to this import only.
      setSkippedUids({});
      setSkippedSel({});
      setRowStatuses({});
      setRestoredDeleted({});
      await loadMeta();
      onImported?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-fit flex-col gap-3 rounded-xl border border-dashed border-gray-700 bg-gray-800/70 p-5 shadow-lg">
      <ImportSummaryCard
        accounts={accounts}
        accountId={accountId}
        busy={busy}
        error={error}
        report={report}
        result={result}
        onAccountIdChange={setAccountId}
        onFileChange={onFile}
      />

      {/* Interactive Staging & Bulk Merchant Editor Modal */}
      {showStaging && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="staging-modal-title"
              className="fixed inset-0 z-[60] flex justify-center overflow-auto bg-black/80 p-4 backdrop-blur-xs"
            >
          <div className="my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-7xl flex-col rounded-xl border border-gray-700 bg-gray-900 shadow-2xl">
            {/* Modal Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 p-4">
              <div>
                <h3 id="staging-modal-title" className="text-base font-bold text-white sm:text-lg">
                  Review & Categorize CSV ({activeRows.length} transactions · {groupedMerchants.length} unique merchants)
                </h3>
                <p className="text-xs text-gray-400">
                  Target account:{' '}
                  <strong className="text-blue-400">
                    {selectedAccount?.name ?? 'Selected Account'}
                  </strong>{' '}
                  · Editing a Payee or Category in <strong className="text-gray-200">Unique Merchants</strong> mode updates all matching rows at once.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={downloadCleanedCsv}
                  className={btn('neutral', 'text-xs')}
                >
                  Download Cleaned CSV
                </button>
                <label
                  className={`${btn('neutral', 'text-xs cursor-pointer')} ${
                    gpayBusy || stagedRows.length === 0 ? 'opacity-60' : ''
                  }`}
                  title="Enrich staged payees from a Google Pay Transaction Statement PDF"
                >
                  <input
                    type="file"
                    accept=".pdf,application/pdf"
                    className="sr-only"
                    disabled={gpayBusy || stagedRows.length === 0}
                    onChange={e => void enrichWithGPayPdf(e)}
                  />
                  {gpayBusy ? 'Reading GPay PDF…' : 'Enrich with GPay PDF'}
                </label>
                {gpayStatus ? (
                  <span className="rounded-full border border-emerald-700 bg-emerald-950/50 px-2 py-0.5 text-xs text-emerald-300">
                    {gpayStatus}
                  </span>
                ) : null}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setSkippedUids({});
                    setSkippedSel({});
                    setShowStaging(false);
                  }}
                  className={btn('ghost', 'text-xs')}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    busy || commitRowCount === 0 || unconfirmedTransferCount > 0
                  }
                  onClick={() => {
                    // Explicit confirmation gate: verified mismatch or
                    // unverifiable upload must be confirmed before committing.
                    if (needsConfirm && !confirmOpen) {
                      setConfirmOpen(true);
                      return;
                    }
                    setConfirmOpen(false);
                    void commitImport();
                  }}
                  className={btn('primary', 'text-xs')}
                >
                  {busy
                    ? 'Importing…'
                    : commitRowCount === 0
                      ? 'All rows already imported'
                      : `Commit ${commitRowCount} New Row(s)`}
                </button>
                {unconfirmedTransferCount > 0 ? (
                  <button
                    type="button"
                    title={
                      onlyUnresolvedTransfers
                        ? 'Click to show all rows'
                        : 'Click to show only unresolved transfers'
                    }
                    onClick={() => {
                      const next = !onlyUnresolvedTransfers;
                      setOnlyUnresolvedTransfers(next);
                      if (next) {
                        setSearchFilter('');
                        tableWrapRef.current?.scrollTo({ top: 0 });
                      }
                    }}
                    className="cursor-pointer rounded px-1 text-xs text-amber-400 underline-offset-2 transition hover:bg-amber-950/40 hover:underline"
                  >
                    {unconfirmedTransferCount} transfer row(s) need a counterpart account
                  </button>
                ) : null}
              </div>
            </div>

            <StagingTopBanners
              error={error}
              crossCheck={crossCheck}
              deletionCheck={deletionCheck}
              confirmOpen={confirmOpen}
              confirmMessage={confirmMessage}
              restoredDeletedCount={restoredDeletedCount}
              overlapRowCount={overlapRowCount}
              onCancelConfirm={() => setConfirmOpen(false)}
              onConfirmCommit={() => {
                setConfirmOpen(false);
                void commitImport();
              }}
            />

            <StagingToolbar
              stagingMetrics={stagingMetrics}
              crossCheck={crossCheck}
              deletionCheck={deletionCheck}
              hasSkippedRows={skippedRows.length > 0}
              syncOpeningBalance={syncOpeningBalance}
              onSyncOpeningBalanceChange={setSyncOpeningBalance}
              viewMode={viewMode}
              groupedCount={groupedMerchants.length}
              activeCount={activeRows.length}
              overlapRowCount={overlapRowCount}
              hideOverlaps={hideOverlaps}
              onToggleHideOverlaps={() => setHideOverlaps(value => !value)}
              searchFilter={searchFilter}
              onSearchChange={setSearchFilter}
              deletedRowCount={deletedRowCount}
              hideDeleted={hideDeleted}
              onToggleHideDeleted={() => setHideDeleted(value => !value)}
              restoredDeletedCount={restoredDeletedCount}
              onlyUnresolvedTransfers={onlyUnresolvedTransfers}
              onShowAllTransfers={() => setOnlyUnresolvedTransfers(false)}
              onViewModeChange={mode => {
                setSkippedSel({});
                setViewMode(mode);
              }}
            />

            <StagingNoticeBanners
              skippedRowCount={skippedRows.length}
              skippedNetMinor={skippedNetMinor}
              previewClosingMinor={previewClosingMinor}
              statementClosingMinor={statementClosingMinor}
              onRestoreAllSkipped={restoreAllSkipped}
              cardMeta={report?.card_meta ?? null}
              isCreditCard={selectedAccount?.subtype === 'credit_card'}
              hasExistingCardDay={Boolean(cardSettings[Number(accountId)]?.statement_day)}
              saveCardMeta={saveCardMeta}
              onSaveCardMetaChange={setSaveCardMeta}
              cardPaymentCount={cardPaymentCount}
            />

            <StagingRowTable
              visibleRows={visibleRows}
              viewMode={viewMode}
              accounts={accounts}
              categories={categories}
              accountId={accountId}
              skippedSel={skippedSel}
              openNotes={openNotes}
              openGroups={openGroups}
              restoredDeleted={restoredDeleted}
              transferSelRefs={transferSelRefs}
              onPayeeTooltip={setPayeeTooltip}
              onUpdateRowPayee={updateRowPayee}
              onUpdateRowKind={updateRowKind}
              onUpdateRowTransferAcc={updateRowTransferAcc}
              onUpdateRowCategory={updateRowCategory}
              onUpdateRowNote={updateRowNote}
              onUpdateRowNoteOnly={updateRowNoteOnly}
              onToggleNoteEditor={toggleNoteEditor}
              onToggleGroup={toggleGroup}
              onSkipRow={skipRow}
              onSkipRows={skipRows}
              onSkipMerchantGroup={skipMerchantGroup}
              onRestoreDeletedRow={restoreDeletedRow}
              onToggleRowSelection={toggleRowSelection}
            />
          </div>
            {payeeTooltip ? (
              <div
                role="tooltip"
                className={`fixed z-[80] pointer-events-none max-w-sm break-words rounded-md border border-slate-600/80 bg-slate-900/95 px-2.5 py-1.5 text-xs text-slate-100 shadow-xl ${
                  payeeTooltip.below ? '' : '-translate-y-full'
                }`}
                style={{ left: payeeTooltip.left, top: payeeTooltip.top }}
              >
                {payeeTooltip.text}
              </div>
            ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}