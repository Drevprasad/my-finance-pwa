// Query-building helpers for the home dashboard ledger (app/page.tsx).
// Kept separate so app/page.tsx stays readable; no other module uses these.

/** Ledger select shape: the displayed postings embed + a second postings embed used
 *  only as a server-side account filter (aliased so PostgREST keeps both). */
export const LEDGER_SELECT =
  'id,txn_date,payee,narration,notes,kind,voided_at,' +
  'postings(id,txn_id,account_id,amount_minor,category_id,accounts(name,type)),' +
  'ledger_postings:postings!inner(id,account_id)';
