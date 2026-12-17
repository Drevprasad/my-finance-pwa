// components/CsvImport.tsx
'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Banner, btn, inputCls } from '@/components/ui';
import {
  buildCleanedTemplateCsv,
  parseBankCsv,
  type CanonicalRow,
  type ParseReport,
} from '@/lib/csv';
import { fmtDate } from '@/lib/creditCard';
import { formatINR, formatINRSigned } from '@/lib/money';
import { supabase } from '@/lib/supabase';
import type { CategoryRow, ImportResult, RuleRow } from '@/lib/types';
import type { GpayEntry } from '@/lib/gpayPdf';

interface Acc {
  id: number;
  name: string;
  type: string;
  subtype: string;
  balance_minor: number;
}

interface StagedRow extends CanonicalRow {
  _uid: string;
  /** True when the transfer counterpart is real: auto-routed to the investment
   *  account, kept for an ICICI card-payment row, or explicitly chosen/persisted. */
  _transferChosen: boolean;
}

/** A Transfer row still needs a counterpart the user has explicitly confirmed. */
const transferNeedsCounterpart = (r: StagedRow): boolean =>
  r.kind === 'transfer' && !r.is_card_payment && !r._transferChosen;

/** Group key shared by the Unique Merchants memo and group-wide edits. */
const groupKeyOf = (r: StagedRow): string => {
  const rKind = r.kind ?? (r.amount_minor < 0 ? 'expense' : 'income');
  return `${(r.rule_key || r.payee || r.narration).trim().toUpperCase()}|${rKind}`;
};

/** True when a group's transfer rows disagree on the counterpart account.
 *  Card-payment rows are excluded: they keep their default by design. */
const groupTransferMixed = (rows: StagedRow[]): boolean => {
  const t = rows.filter(r => r.kind === 'transfer' && !r.is_card_payment);
  if (t.length < 2) return false;
  return (
    new Set(t.map(r => (r.transfer_account_id != null ? String(r.transfer_account_id) : null)))
      .size > 1
  );
};

/** Opening/closing cross-check tolerance: ₹0.01 = 1 paise. */
const BALANCE_TOLERANCE_MINOR = 1;

/** Read-only ledger facts for the target account, fetched when a file is loaded. */
interface LedgerCtx {
  /** Existing non-opening transactions on this account. */
  txCount: number;
  earliestDate: string | null;
  latestDate: string | null;
  /** Existing opening-balance posting amount (signed) + its date, when present. */
  openingMinor: number | null;
  openingDate: string | null;
  /** Every non-opening posting on this account (its own leg only). */
  txns: { date: string; minor: number }[];
  /** Fingerprints of active non-opening postings (1 entry per posting). */
  activeFps: string[];
  /** Fingerprints of soft-deleted (voided_at IS NOT NULL) postings. */
  deletedFps: string[];
  /** Deleted postings' own-leg dates/amounts/fingerprints, for the balance
   *  cross-check note. The same record can be voided more than once, so callers
   *  must dedupe by fingerprint before summing the net. */
  deletedTxns: { date: string; minor: number; fp: string }[];
}

/** Classification of the uploaded statement against the ledger context.
 *  A = fresh account · B = newer/overlapping · C = older backfill · D = unverifiable. */
interface CrossCheck {
  case: 'A' | 'B' | 'C' | 'D';
  stmtStart: string;
  stmtEnd: string;
  overlapCount: number;
  /** true = opening/closing verified within ₹0.01, false = mismatch/gap, null = cannot verify. */
  verified: boolean | null;
  /** compareLedger − compareStmt, when a comparison was possible. */
  diffMinor: number | null;
  /** The two values compared, for the amber messages. */
  compareLedgerMinor: number | null;
  compareStmtMinor: number | null;
  ledgerOpeningMinor: number;
  ledgerStart: string | null;
}

/** Classify the upload and run the opening/closing cross-check (pure). */
function classifyCrossCheck(
  ledger: LedgerCtx,
  stmtStart: string,
  stmtEnd: string,
  stmtOpeningMinor: number | null,
  stmtClosingMinor: number | null,
  hasBalCol: boolean,
): CrossCheck {
  const ledgerOpeningMinor = ledger.openingMinor ?? 0;
  const overlapCount = ledger.txns.filter(
    t => t.date >= stmtStart && t.date <= stmtEnd,
  ).length;
  const base = {
    stmtStart,
    stmtEnd,
    overlapCount,
    verified: null as boolean | null,
    diffMinor: null as number | null,
    compareLedgerMinor: null as number | null,
    compareStmtMinor: null as number | null,
    ledgerOpeningMinor,
    ledgerStart: ledger.earliestDate,
  };

  // Case A — fresh account: nothing in the ledger yet.
  if (ledger.txCount === 0 && ledgerOpeningMinor === 0) {
    return { ...base, case: 'A', verified: hasBalCol };
  }

  // Case D — non-empty account but no running-balance column: cannot verify.
  if (!hasBalCol || stmtOpeningMinor == null) {
    return { ...base, case: 'D' };
  }

  // Case B — statement starts on/after the earliest ledger transaction.
  if (stmtStart >= (ledger.earliestDate ?? '')) {
    const ledgerBeforeStart =
      ledgerOpeningMinor +
      ledger.txns.filter(t => t.date < stmtStart).reduce((a, t) => a + t.minor, 0);
    const diffMinor = ledgerBeforeStart - stmtOpeningMinor;
    return {
      ...base,
      case: 'B',
      diffMinor,
      compareLedgerMinor: ledgerBeforeStart,
      compareStmtMinor: stmtOpeningMinor,
      verified: Math.abs(diffMinor) <= BALANCE_TOLERANCE_MINOR,
    };
  }

  // Case C — older backfill: statement starts before the earliest ledger txn.
  let expectedClosing: number;
  if (stmtEnd < ledger.earliestDate!) {
    // Statement ends before the ledger starts → the ledger opening balance
    // should already equal the statement's closing balance.
    expectedClosing = ledgerOpeningMinor;
  } else {
    // Overlapping backfill → ledger opening + postings through stmtEnd
    // should equal the statement's closing balance.
    expectedClosing =
      ledgerOpeningMinor +
      ledger.txns
        .filter(t => t.date <= stmtEnd)
        .reduce((a, t) => a + t.minor, 0);
  }
  const diffMinor =
    expectedClosing - (stmtClosingMinor ?? expectedClosing);
  return {
    ...base,
    case: 'C',
    diffMinor,
    compareLedgerMinor: expectedClosing,
    compareStmtMinor: stmtClosingMinor,
    verified: Math.abs(diffMinor) <= BALANCE_TOLERANCE_MINOR,
  };
}

/** Default state of the Calibrate Opening Bal checkbox per case. */
function defaultCalibrateFor(c: CrossCheck): boolean {
  if (c.case === 'A' || c.case === 'C') return c.verified === true;
  return false; // B (always) and D
}

/** Deterministic date label with year (client-only modal text). */
const fmtDateY = (iso: string): string => `${fmtDate(iso)} ${iso.slice(0, 4)}`;

interface CardSetting {
  id: number;
  statement_day: number | null;
  due_day: number | null;
  credit_limit_minor: number | null;
}

type RowOverride = Partial<
  Pick<StagedRow, 'payee' | 'category_id' | 'kind' | 'transfer_account_id' | 'notes'>
>;

/** Brokerage keywords that identify a transfer row on their own (no account match needed). */
const isBrokerageKeyword = (upperNarr: string, upperPayee: string, upperKey: string): boolean =>
  upperKey === 'ZERODHA' ||
  upperKey.startsWith('ZERODHA') ||
  upperPayee.startsWith('ZERODHA') ||
  upperNarr.includes('ZERODHA BROKING') ||
  upperNarr.includes('UPI/ZERODHA');

/** Picks the investment account whose name matches the brokerage row.
 *  A name word of 4+ letters must appear as a whole word (case-insensitive, word
 *  boundaries) in the narration/payee/rule key — plain substring matches are not
 *  enough. Longest matching word wins; a tie leaves the row unrouted. */
const matchBrokerAccount = (
  investmentAccs: Acc[],
  upperNarr: string,
  upperPayee: string,
  upperKey: string,
): number | null => {
  let bestId: number | null = null;
  let bestLen = 0;
  for (const a of investmentAccs) {
    const words = a.name
      .trim()
      .split(/\s+/)
      .filter(w => w.replace(/[^A-Za-z]/g, '').length >= 4);
    const hitLen = words.reduce(
      (max, w) =>
        new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(
          `${upperNarr} ${upperPayee} ${upperKey}`,
        )
          ? Math.max(max, w.length)
          : max,
      0,
    );
    if (hitLen === 0) continue;
    if (hitLen > bestLen) {
      bestLen = hitLen;
      bestId = a.id;
    } else if (hitLen === bestLen) {
      // Two accounts match on words of equal length — do not guess.
      bestId = null;
      bestLen = hitLen;
    }
  }
  return bestId;
};

/** One staged row's relationship to the target account's ledger. */
type RowStatus = 'new' | 'overlap' | 'deleted';

/** Same shape as import_statement's v_seq_key: txn_date | amount_minor | ref,
 *  falling back to the first 48 characters of the narration (upper-cased).
 *  Frontend-only mirror — the SQL hash itself is never recomputed. */
const fingerprintTail = (ref: string | null | undefined, narration: string): string => {
  const trimmedRef = (ref ?? '').trim();
  const narr = (narration ?? '').trim().replace(/\s+/g, ' ');
  return trimmedRef || narr.toUpperCase().slice(0, 48);
};

const stagedFingerprint = (r: Pick<CanonicalRow, 'txn_date' | 'amount_minor' | 'ref' | 'narration'>): string =>
  `${r.txn_date}|${r.amount_minor}|${fingerprintTail(r.ref, r.narration ?? '')}`;

const bumpCount = (map: Map<string, number>, key: string): void => {
  map.set(key, (map.get(key) ?? 0) + 1);
};

/** Classify every staged row against the ledger (1-to-1 on fingerprints).
 *  overlap = matches an active row · deleted = matches a voided row or a
 *  previously ×-dismissed fingerprint · new = neither. */
function classifyRowStatuses(
  rows: StagedRow[],
  activeFps: string[],
  deletedFps: string[],
  memoryFps: Set<string>,
): Record<string, RowStatus> {
  const active = new Map<string, number>();
  const deleted = new Map<string, number>();
  for (const k of activeFps) bumpCount(active, k);
  for (const k of deletedFps) bumpCount(deleted, k);

  const out: Record<string, RowStatus> = {};
  for (const r of rows) {
    const fp = stagedFingerprint(r);
    const activeHits = active.get(fp) ?? 0;
    if (activeHits > 0) {
      active.set(fp, activeHits - 1);
      out[r._uid] = 'overlap';
      continue;
    }
    const deletedHits = deleted.get(fp) ?? 0;
    if (deletedHits > 0) {
      deleted.set(fp, deletedHits - 1);
      out[r._uid] = 'deleted';
      continue;
    }
    out[r._uid] = memoryFps.has(fp) ? 'deleted' : 'new';
  }
  return out;
}

/** localStorage memory of rows the user deliberately dismissed with ×. */
const deletedMemoryKey = (accId: string): string => `csv_deleted:${accId}`;

function loadDeletedMemory(accId: string): Set<string> {
  if (typeof window === 'undefined' || !accId) return new Set<string>();
  try {
    const raw = window.localStorage.getItem(deletedMemoryKey(accId));
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(parsed) ? new Set(parsed as string[]) : new Set<string>();
  } catch {
    return new Set<string>();
  }
}

function saveDeletedMemory(accId: string, fingerprints: string[]): void {
  if (typeof window === 'undefined' || !accId || !fingerprints.length) return;
  try {
    const known = loadDeletedMemory(accId);
    for (const fp of fingerprints) known.add(fp);
    window.localStorage.setItem(deletedMemoryKey(accId), JSON.stringify([...known]));
  } catch {
    // Ignore quota / private-mode errors — memory stays empty for this session.
  }
}

const getRowKey = (r: CanonicalRow, idx: number): string =>
  r.row_no != null
    ? `r:${r.row_no}|${r.txn_date}|${r.amount_minor}`
    : `i:${idx}|${r.txn_date}|${r.amount_minor}|${r.narration.slice(0, 24)}`;

const getStorageKey = (accId: string, name: string): string =>
  `csv_overrides:${accId}:${name}`;

function loadRowOverrides(accId: string, name: string): Record<string, RowOverride> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getStorageKey(accId, name));
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, RowOverride>;
  } catch {
    return {};
  }
}

function saveRowOverride(
  accId: string,
  name: string,
  key: string,
  override: RowOverride,
): void {
  if (typeof window === 'undefined') return;
  try {
    const all = loadRowOverrides(accId, name);
    all[key] = { ...all[key], ...override };
    window.localStorage.setItem(getStorageKey(accId, name), JSON.stringify(all));
  } catch {
    // Ignore quota / private-mode errors — edits stay in memory for this session.
  }
}

const pickDefaultCat = (cats: CategoryRow[], kind: 'expense' | 'income'): number | null =>
  cats.find(
    c => c.kind === kind && /^(uncategori[sz]ed|general income|other income)$/i.test(c.name.trim()),
  )?.id ??
  cats.find(c => c.kind === kind)?.id ??
  null;

/**
 * Matches a pipe-delimited category hint (e.g. "groceries|supermarket|food")
 * against the user's actual active categories in Supabase.
 */
function matchCategoryFromHint(
  cats: CategoryRow[],
  kind: 'expense' | 'income',
  hint: string | null | undefined,
): number | null {
  if (!hint) return null;
  const keywords = hint
    .toLowerCase()
    .split('|')
    .map(k => k.trim())
    .filter(Boolean);

  const kindCats = cats.filter(c => c.kind === kind);
  for (const kw of keywords) {
    const exactOrPartial = kindCats.find(c => c.name.toLowerCase().includes(kw));
    if (exactOrPartial) return exactOrPartial.id;
  }
  return null;
}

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
    void loadMeta();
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

  const visibleRows = useMemo(() => {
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
              g.rows.some(r => (rowStatuses[r._uid] ?? 'new') === 'deleted')
                ? 'deleted'
                : g.rows.some(r => (rowStatuses[r._uid] ?? 'new') === 'overlap')
                  ? 'overlap'
                  : 'new',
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
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;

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
      <h2 className="text-base font-bold text-white sm:text-lg">Bulk import bank CSV</h2>

      <div>
        <label htmlFor="csv-account" className="mb-1 block text-xs font-medium text-gray-400">
          Target Account
        </label>
        <select
          id="csv-account"
          value={accountId}
          onChange={e => setAccountId(e.target.value)}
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
          onChange={onFile}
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

            {error ? (
              <div className="px-4 pt-3">
                <Banner kind="error">{error}</Banner>
              </div>
            ) : null}

            {/* Opening/Closing Balance Cross-Check (ledger context vs statement) */}
            {crossCheck && crossCheck.case !== 'A' ? (
              <div className="border-b border-gray-800 px-4 py-2 text-[11px]">
                {crossCheck.case === 'C' ? (
                  <div className="mb-1 text-sky-300">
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
              </div>
            ) : null}

            {/* Previously deleted records — own banner, shown even on case A. */}
            {deletionCheck && deletionCheck.deletedCount > 0 ? (
              <div className="border-b border-rose-800/40 bg-rose-950/20 px-4 py-2 text-[11px] text-rose-200">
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
                    onClick={() => setConfirmOpen(false)}
                    className={btn('neutral', 'text-xs')}
                  >
                    Cancel / Review File
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmOpen(false);
                      void commitImport();
                    }}
                    className={btn('primary', 'text-xs')}
                  >
                    Yes, Commit Rows
                  </button>
                </div>
              </div>
            ) : null}

            {/* Toolbar: View Mode Toggle + Search + Statement Balance Summary */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 bg-gray-950/60 px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-gray-700 bg-gray-900 p-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSkippedSel({});
                      setViewMode('grouped');
                    }}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                      viewMode === 'grouped'
                        ? 'bg-blue-600 text-white'
                        : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    Unique Merchants ({groupedMerchants.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSkippedSel({});
                      setViewMode('all');
                    }}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                      viewMode === 'all'
                        ? 'bg-blue-600 text-white'
                        : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    All Rows ({activeRows.length})
                  </button>
                </div>

                {overlapRowCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => setHideOverlaps(v => !v)}
                    title={
                      hideOverlaps
                        ? 'Show the overlapping rows (they are skipped on commit)'
                        : 'Hide the overlapping rows from the review'
                    }
                    className="rounded-md border border-slate-600/60 bg-slate-800/60 px-2.5 py-1 text-xs text-slate-300 transition hover:bg-slate-800"
                  >
                    {hideOverlaps ? 'Show' : 'Hide'} overlapping ({overlapRowCount})
                  </button>
                ) : null}

                <input
                  type="search"
                  value={searchFilter}
                  onChange={e => setSearchFilter(e.target.value)}
                  placeholder="Filter payee, remarks, or notes…"
                  className="w-48 rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
                />
                {crossCheck && crossCheck.overlapCount > 0 ? (
                  <span
                    title="Existing ledger transactions inside the uploaded file's date range — import_statement skips duplicates on commit"
                    className="rounded-full border border-sky-700/60 bg-sky-950/40 px-2.5 py-1 text-[11px] text-sky-300"
                  >
                    Overlaps {crossCheck.overlapCount} existing txn(s) — duplicates skipped on
                    commit
                  </span>
                ) : null}
                {deletedRowCount > 0 ? (
                  <span
                    title={
                      'Rows this account previously deleted (voided) or that you dismissed with × before — excluded from this import unless restored'
                    }
                    className="rounded-full border border-rose-700/60 bg-rose-950/40 px-2.5 py-1 text-[11px] text-rose-200"
                  >
                    {deletedRowCount} previously deleted record(s) detected — excluded by default
                  </span>
                ) : null}
                {deletedRowCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => setHideDeleted(v => !v)}
                    className="cursor-pointer rounded-full border border-rose-600/60 bg-rose-950/40 px-2.5 py-1 text-xs text-rose-300 transition hover:bg-rose-950/60"
                  >
                    {hideDeleted ? 'Show deleted' : 'Hide deleted'}
                  </button>
                ) : null}
                {restoredDeletedCount > 0 ? (
                  <span className="rounded-full border border-rose-500 bg-rose-900/50 px-2.5 py-1 text-[11px] text-rose-100">
                    {restoredDeletedCount} restored row(s) will be committed
                  </span>
                ) : null}
                {onlyUnresolvedTransfers ? (
                  <button
                    type="button"
                    onClick={() => setOnlyUnresolvedTransfers(false)}
                    title="Show all rows again"
                    className="cursor-pointer rounded-full border border-amber-600/60 bg-amber-950/40 px-2.5 py-1 text-xs text-amber-300 transition hover:bg-amber-950/60"
                  >
                    Showing unresolved transfers · Show all
                  </button>
                ) : null}
              </div>

              {/* Compact Statement Balance Bar */}
              <div className="flex flex-wrap items-center gap-4">
                {stagingMetrics.csvOpeningMinor != null && (
                  <div>
                    <span className="text-gray-400">Opening: </span>
                    <strong className="font-mono text-gray-200">
                      {formatINR(stagingMetrics.csvOpeningMinor)}
                    </strong>
                  </div>
                )}
                {crossCheck && crossCheck.overlapCount > 0 && deletionCheck ? (
                  <>
                    <div>
                      <span className="text-gray-400">Effective Opening: </span>
                      <strong
                        className="font-mono text-slate-300"
                        title="Statement closing balance minus the net of the new (non-overlapping) rows — matches the rows that will actually be committed"
                      >
                        {formatINR(deletionCheck.effectiveOpeningMinor)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-gray-400">New Net: </span>
                      <strong
                        className={`font-mono ${
                          deletionCheck.newOnlyNetMinor < 0 ? 'text-red-400' : 'text-emerald-400'
                        }`}
                        title="Net of the rows that will be committed (overlaps and un-restored deleted rows excluded)"
                      >
                        {formatINRSigned(deletionCheck.newOnlyNetMinor)}
                      </strong>
                    </div>
                  </>
                ) : null}
                <div>
                  <span className="text-gray-400">Net: </span>
                  <strong
                    className={`font-mono ${
                      stagingMetrics.netChangeMinor < 0 ? 'text-red-400' : 'text-emerald-400'
                    }`}
                  >
                    {formatINRSigned(stagingMetrics.netChangeMinor)}
                  </strong>
                </div>
                {stagingMetrics.csvClosingMinor != null && (
                  <div>
                    <span className="text-gray-400">Closing Bal: </span>
                    <strong className="font-mono text-emerald-400">
                      {formatINR(stagingMetrics.csvClosingMinor)}
                    </strong>
                  </div>
                )}
                {stagingMetrics.csvOpeningMinor != null && (
                  <label
                    className={`flex items-center gap-1.5 rounded border border-gray-700 bg-gray-900 px-2.5 py-1 text-[11px] text-gray-300 ${
                      skippedRows.length > 0 ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
                    }`}
                    title={
                      skippedRows.length > 0
                        ? 'Disabled while rows are skipped — calibrating would hide the balance difference the skipped rows create'
                        : crossCheck
                          ? crossCheck.verified === true
                            ? 'Auto-checked against the ledger — the opening balance matches'
                            : 'Could not be verified against the ledger automatically — review before committing'
                          : undefined
                    }
                  >
                    <input
                      type="checkbox"
                      disabled={skippedRows.length > 0}
                      checked={syncOpeningBalance}
                      onChange={e => setSyncOpeningBalance(e.target.checked)}
                      className="rounded border-gray-600 bg-gray-950 text-blue-500"
                    />
                    <span>Calibrate Opening Bal</span>
                  </label>
                )}
              </div>
            </div>

            {/* Skipped rows: never deleted, never committed, never persisted */}
            {skippedRows.length > 0 ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-gray-800 bg-orange-950/25 px-4 py-1.5 text-[11px] text-orange-200">
                <span>
                  {skippedRows.length} row(s) skipped (net{' '}
                  <span className="font-mono">{formatINRSigned(skippedNetMinor)}</span>) –{' '}
                  <button
                    type="button"
                    onClick={restoreAllSkipped}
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

            {report?.card_meta && selectedAccount?.subtype === 'credit_card' ? (
              <div className="border-b border-gray-800 bg-sky-950/25 px-4 py-2 text-[11px] text-sky-200">
                <label className="flex flex-wrap cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={saveCardMeta}
                    onChange={e => setSaveCardMeta(e.target.checked)}
                    className="rounded border-gray-600 bg-gray-950 text-sky-500"
                  />
                  <span className="font-medium text-sky-100">
                    {cardSettings[Number(accountId)]?.statement_day
                      ? 'Update card details from statement'
                      : 'Save card details to this card'}
                  </span>
                  <span className="font-mono text-sky-300">
                    Statement day: {report.card_meta.statement_day ?? '—'} · Due day:{' '}
                    {report.card_meta.due_day ?? '—'}
                    {report.card_meta.due_date ? ` (Due ${fmtDate(report.card_meta.due_date)})` : ''}
                    {report.card_meta.credit_limit_minor != null
                      ? ` · Limit: ${formatINR(report.card_meta.credit_limit_minor)}`
                      : ''}
                    {report.card_meta.total_due_minor != null
                      ? ` · Total due: ${formatINR(report.card_meta.total_due_minor)}`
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

            {/* Staging Table */}
            <div
              className="flex-1 overflow-auto p-3 sm:p-4"
              onScroll={() => setPayeeTooltip(null)}
            >
              <table className="w-full min-w-[1020px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-gray-800 bg-gray-950/70 text-gray-400">
                    <th className="w-28 p-2.5">
                      {viewMode === 'grouped' ? 'Count / Date' : 'Date'}
                    </th>
                    <th className="w-56 p-2.5">Payee (Auto-Extracted)</th>
                    <th className="p-2.5">Sample Transaction Remarks</th>
                    <th className="w-28 p-2.5">Type</th>
                    <th className="w-52 p-2.5">Category / Transfer To</th>
                    <th className="w-32 p-2.5 text-right">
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
                                  ? 'bg-amber-500/[0.06]'
                                  : ''
                          }`}
                        >
                        <td className="tabular whitespace-nowrap p-2 font-mono text-gray-300">
                          {viewMode === 'grouped' ? (
                            row._groupCount > 1 ? (
                              <div className="flex flex-col gap-1">
                                <button
                                  type="button"
                                  onClick={() => toggleGroup(groupKey)}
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
                            onChange={e => updateRowPayee(row._uid, e.target.value)}
                            placeholder="Enter Payee"
                            title={row.payee ?? ''}
                            onMouseEnter={e => {
                              const text = row.payee ?? '';
                              if (!text) return;
                              const rect = e.currentTarget.getBoundingClientRect();
                              setPayeeTooltip({
                                text,
                                left: rect.left,
                                top: rect.top < 56 ? rect.bottom + 4 : rect.top - 6,
                                below: rect.top < 56,
                              });
                            }}
                            onMouseLeave={() => setPayeeTooltip(null)}
                            onFocus={() => setPayeeTooltip(null)}
                            className="w-full rounded border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-xs text-white focus:border-blue-500 focus:outline-none"
                          />
                        </td>
                        <td className="p-2 font-mono text-[11px] text-gray-400">
                          <div className="max-w-md break-all leading-relaxed">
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
                              updateRowKind(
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
                                updateRowTransferAcc(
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
                            <select
                              value={row.category_id ?? ''}
                              onChange={e =>
                                updateRowCategory(
                                  row._uid,
                                  e.target.value ? Number(e.target.value) : null,
                                )
                              }
                              className="w-full rounded border border-gray-700 bg-gray-950 px-2 py-1.5 text-xs text-white"
                            >
                              {categories
                                .filter(c => c.kind === rowKind)
                                .map(c => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                            </select>
                          )}
                        </td>
                        <td
                          className={`tabular whitespace-nowrap p-2 text-right font-mono font-semibold ${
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
                              onClick={() => restoreDeletedRow(row._uid)}
                              title={
                                restoredDeleted[row._uid]
                                  ? 'Undo the restore — exclude this previously deleted row'
                                  : 'Restore this previously deleted row into the import'
                              }
                              className={`rounded px-2 py-1 text-xs transition ${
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
                            onClick={() => toggleNoteEditor(row._uid)}
                            title={hasNote ? 'Edit note' : 'Add note'}
                            className={`relative rounded px-2 py-1 hover:bg-gray-800 ${
                              hasNote ? 'text-amber-300' : 'text-gray-500 hover:text-amber-300'
                            }`}
                          >
                            📝
                            {hasNote ? (
                              <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-400" />
                            ) : null}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              viewMode === 'grouped'
                                ? skipMerchantGroup(row._uid)
                                : skipRow(row._uid)
                            }
                            title={
                              viewMode === 'grouped'
                                ? `Skip all ${row._groupCount} row(s) for this merchant`
                                : 'Skip this row'
                            }
                            className="rounded px-2 py-1 text-gray-500 hover:bg-gray-800 hover:text-red-400"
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
                                      skipRows(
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
                                        onChange={() => toggleRowSelection(r._uid)}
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
                                        onClick={() => skipRow(r._uid)}
                                        title="Skip this row only"
                                        className="cursor-pointer rounded px-1.5 py-0.5 text-gray-500 hover:bg-gray-800 hover:text-red-400"
                                      >
                                        ✕
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => toggleNoteEditor(r._uid)}
                                        title="Note for this row only"
                                        className={`cursor-pointer rounded px-1.5 py-0.5 hover:bg-gray-800 ${
                                          (r.notes ?? '').trim()
                                            ? 'text-amber-300'
                                            : 'text-gray-500 hover:text-amber-300'
                                        }`}
                                      >
                                        📝
                                      </button>
                                    </td>
                                  </tr>
                                  {openNotes[r._uid] ? (
                                    <tr className="bg-amber-950/20">
                                      <td colSpan={7} className="p-1">
                                        <input
                                          type="text"
                                          value={r.notes ?? ''}
                                          onChange={e => updateRowNoteOnly(r._uid, e.target.value)}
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
                              onChange={e => updateRowNote(row._uid, e.target.value)}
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