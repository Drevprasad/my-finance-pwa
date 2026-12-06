// Query-building helpers for the home dashboard ledger (app/page.tsx).
// Kept separate so app/page.tsx stays readable; no other module uses these.

/** Ledger select shape: the displayed postings embed + a second postings embed used
 *  only as a server-side account filter (aliased so PostgREST keeps both). */
export const LEDGER_SELECT =
  'id,txn_date,payee,narration,notes,kind,voided_at,' +
  'postings(id,txn_id,account_id,amount_minor,category_id,accounts(name,type)),' +
  'ledger_postings:postings!inner(id,account_id)';

/** Escape PostgREST `or=` / `like` wildcards (`*`, `%`, `_`) in user input. */
export function escapeIlikeTerm(term: string): string {
  return term.replace(/[*%_]/g, '\\$&');
}

/** `or()` string matching payee / narration / notes (case-insensitive contains).
 *  Category-name and amount matching are NOT done server-side any more. */
export function buildSearchOr(escaped: string): string {
  return `payee.ilike.*${escaped}*,narration.ilike.*${escaped}*,notes.ilike.*${escaped}*`;
}