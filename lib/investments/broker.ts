/**
 * Broker-account discovery for the Pending Zerodha Sync bridge (Phase 2).
 *
 * Owner decision 4: match ACTIVE `accounts` rows with `subtype = 'investment'`
 * whose name matches /zerodha/i, and ignore anything matching /bhishi/i.
 * Matching is done across ALL matching ids (never `LIMIT 1`) because the schema
 * can hold duplicate investment accounts — every leg of every matching account
 * counts.
 */
export interface BrokerAccount {
  id: number;
  name: string;
}

const BROKER_NAME_RE = /zerodha/i;
const IGNORE_NAME_RE = /bhishi/i;

export function isBrokerAccount(a: {
  id: number;
  name: string;
  subtype?: string | null;
}): boolean {
  return (
    a.subtype === 'investment' &&
    BROKER_NAME_RE.test(String(a.name ?? '')) &&
    !IGNORE_NAME_RE.test(String(a.name ?? ''))
  );
}

export function brokerAccounts(
  accounts: { id: number; name: string; subtype?: string | null; is_active?: boolean | null }[],
): BrokerAccount[] {
  return accounts
    .filter((a) => a.is_active !== false && isBrokerAccount(a))
    .map((a) => ({ id: a.id, name: a.name }));
}