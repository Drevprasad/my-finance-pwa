/**
 * FD duplicate-key helper — single source of truth shared by
 * FdPdfImportPanel (batch preview) and FixedDepositModal (manual / PDF
 * auto-fill guard). Locked rule (feat/investments-fd-batch-dedup, verified
 * from real user data): a user legitimately opens multiple FDs on the SAME
 * day with identical bank, principal, rate and dates that differ only by
 * FD number (e.g. FD #10144440273 / #10144440422 / #10144440557), so the
 * key MUST be:
 *
 *  - when `label` (FD #) is non-empty:
 *      (portfolio_owner, norm(bank_name), norm(label))
 *  - ONLY when `label` is empty, fall back to:
 *      (portfolio_owner, norm(bank_name), principal_minor,
 *       start_date, maturity_date, rate_bps)
 *
 * `norm` trims, lowercases and collapses internal whitespace runs to single
 * spaces. Rate is stored as percent (numeric(5,2)) but compared as integer
 * basis points so float/string comparison can never produce a false match.
 *
 * Pure functions — no Supabase, no clock. Callers fetch their own rows and
 * build the keys; a null key means "cannot judge" and must be treated as
 * not-a-duplicate (best effort), never guessed.
 */

/** Trim + lowercase + collapse whitespace runs — the norm for key parts. */
export function normFdText(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Percent p.a. → integer basis points (6.75 → 675). Rounds to kill float
 *  noise so 6.75 and 6.7500000001 compare equal. */
export function ratePctToBps(pct: number): number {
  return Math.round(pct * 100);
}

/** Everything needed to build one FD duplicate key (table row or form). */
export interface FdDupKeyInput {
  portfolioOwner: string;
  bankName: string;
  /** FD-number label; empty/null falls through to the fallback key. */
  label: string | null;
  /** Paise; null = missing / unparseable. */
  principalMinor: number | null;
  /** YYYY-MM-DD; '' = missing. */
  startDate: string;
  /** YYYY-MM-DD; '' = missing. */
  maturityDate: string;
  /** Percent p.a.; null = missing / unparseable. */
  ratePct: number | null;
}

/**
 * Build the locked duplicate key, or null when it cannot be built reliably
 * (missing owner/bank, or a label-less fallback missing any of its five
 * components). Callers MUST treat null as "not a duplicate — best effort".
 */
export function buildFdDupKey(input: FdDupKeyInput): string | null {
  const owner = normFdText(input.portfolioOwner);
  const bank = normFdText(input.bankName);
  if (owner === '' || bank === '') return null;

  const label = normFdText(input.label ?? '');
  if (label !== '') return `L|${owner}|${bank}|${label}`;

  if (
    input.principalMinor === null ||
    !Number.isFinite(input.principalMinor) ||
    input.startDate === '' ||
    input.maturityDate === '' ||
    input.ratePct === null ||
    !Number.isFinite(input.ratePct)
  ) {
    return null;
  }
  return `F|${owner}|${bank}|${input.principalMinor}|${input.startDate}|${input.maturityDate}|${ratePctToBps(input.ratePct)}`;
}