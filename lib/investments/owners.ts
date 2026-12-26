/**
 * Phase 5 — owner registry & per-owner ledger conventions (frontend-only,
 * zero SQL). Symmetric family aggregation: `all` is the Family scope; every
 * individual `portfolio_owner` slug gets first-class treatment (holdings,
 * KPIs, sync pills, charts). Per-owner linkage to the shared bank ledger is
 * a CONVENTION flag, not hard-coded UUIDs, so a newly uploaded owner works
 * out of the box with safe defaults:
 *
 *   dattprasad -> { hasMainLedger: true,  brokerPattern: /zerodha/i }
 *   any other  -> { hasMainLedger: false, brokerPattern: null }   (standalone)
 *
 * - `hasMainLedger`: the owner's investments sit inside the shared main bank
 *   ledger; Live-Portfolio baselines may combine the ledger net worth with
 *   their live holdings (minus their mapped broker sinks). Standalone owners
 *   never mix in the global ledger.
 * - `brokerPattern`: matches transfer-sink accounts for the Pending Sync
 *   bridge and broker-cash exclusion (owner decision 4: `subtype = 'investment'`
 *   matching the pattern, ignoring /bhishi/i, never LIMIT 1).
 */

export type ScopeOwner = 'all' | (string & {});

export interface OwnerConvention {
  hasMainLedger: boolean;
  brokerPattern: RegExp | null;
}

/** Extensible convention table — add an owner here to link it to the ledger. */
const CONVENTIONS: Record<string, OwnerConvention> = {
  dattprasad: { hasMainLedger: true, brokerPattern: /zerodha/i },
};

const DEFAULT_CONVENTION: OwnerConvention = { hasMainLedger: false, brokerPattern: null };

/** Shared broker-name convention (lib/investments/broker.ts, owner decision 4). */
const IGNORE_NAME_RE = /bhishi/i;

export function ownerConvention(owner: string): OwnerConvention {
  return CONVENTIONS[String(owner).trim().toLowerCase()] ?? DEFAULT_CONVENTION;
}

/** Family ('all') is ledger-linked: the main ledger is shared across owners. */
export function hasMainLedger(owner: ScopeOwner): boolean {
  return owner === 'all' || ownerConvention(owner).hasMainLedger;
}

/** True when the selected scope has ANY mapped broker (Family: union of all
 *  conventions; individual: its own pattern). `null` pattern => hide the
 *  Pending Sync bridge and broker-cash logic entirely. */
export function hasMappedBroker(owner: ScopeOwner): boolean {
  if (owner === 'all') {
    return Object.values(CONVENTIONS).some((c) => c.brokerPattern !== null);
  }
  return ownerConvention(owner).brokerPattern !== null;
}

/** Does account `a` match the mapped broker of the selected scope?
 *  Owner decision 4: active `subtype = 'investment'` names matching the scope's
 *  pattern, ignoring /bhishi/i. All matching ids count (never LIMIT 1). */
export function matchesOwnerBroker(
  a: { id: number; name: string; subtype?: string | null },
  owner: ScopeOwner,
): boolean {
  if (a.subtype !== 'investment') return false;
  const name = String(a.name ?? '');
  if (IGNORE_NAME_RE.test(name)) return false;
  if (owner === 'all') {
    return Object.values(CONVENTIONS).some(
      (c) => c.brokerPattern !== null && c.brokerPattern.test(name),
    );
  }
  const pattern = ownerConvention(owner).brokerPattern;
  return pattern !== null && pattern.test(name);
}

/** Owner slugs whose broker convention matches account `a`, in registry order.
 *  Used to label the Family breakdown of the Pending Sync bridge per owner;
 *  returns [] when the account is not a broker account at all. */
export function brokerOwnersForAccount(a: { name: string; subtype?: string | null }): string[] {
  if (a.subtype !== 'investment') return [];
  const name = String(a.name ?? '');
  if (IGNORE_NAME_RE.test(name)) return [];
  return Object.entries(CONVENTIONS)
    .filter(([, c]) => c.brokerPattern !== null && c.brokerPattern.test(name))
    .map(([o]) => o);
}

/** Human label for the switcher and captions: 'all' -> 'Family', slugs
 *  capitalised. Owners are stored lowercased; labels are display-only. */
export function ownerLabel(owner: ScopeOwner): string {
  if (owner === 'all') return 'Family';
  const s = String(owner).trim();
  // Acronym owners: generic capitalisation would render 'Nps'.
  if (s.toLowerCase() === 'nps') return 'NPS';
  return s.charAt(0).toUpperCase() + s.slice(1);
}