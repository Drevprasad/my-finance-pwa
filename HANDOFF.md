# Project Handoff

## Goal
Personal finance PWA (`~/projects/my-finance-pwa`: Next.js 16, React 19, Tailwind 4, Supabase with RLS, Recharts). Now: improve Reports (charts next), keep balances correct, then add investment tracking.

## Key Decisions
- Money is signed integer paise (`lib/money.ts`: `formatINR`, `formatINRSigned`, `parseMoneyToMinor`); dates are ISO strings; use `useToday()` in render, never `new Date()`/`todayISO()`.
- Match accounts by id, never name: inactive duplicate "ICICI Bank" is id 10, the live one is id 18. Never void/edit the ICICI opening entries (txn ids 1938, 2378).
- Voided rows (3,400+) stay in the DB and are ignored by lists; `account_balances` sums all non-voided postings incl. opening entries. Do not delete voided rows. Do not re-import the same file until duplicate detection is investigated.
- Ask before changing schema, SQL functions, RLS, `lite_shares`, `supabase/migrations`, `database/`. New migrations go in `supabase/migrations/`.
- Home search runs in SQL: `search_transaction_ids` (payee, narration, notes, category, amount, expense/income/transfer words). Account filter uses an aliased postings embed in `app/ledger-query.ts` so all legs stay visible.
- CSV import: brokerage rows auto-route only if an investment account name matches the broker; Transfer rows need an explicit counterpart before Commit (card payments exempt); a group pick updates the whole group; skipped rows are excluded from commit/download and disable Calibrate Opening Bal.
- Mediclaim: claimable bills stay in expense categories Medicine / Tests & Reports; reimbursements go to income "Mediclaim reimbursement". Ordinary categories, no name special-casing. Future tracker note format: `CLAIM <insurer> <ref>`.
- `/lite` is Dad's live editable app (elderly UI: 48px targets, 16px+ text, confirm before delete; `.lite-light` palette is inverted: slate-400/500 render dark). `/dad` is the owner's read-only view; keep every edit control behind `!readOnly`.
- Planned, not built: tables `instruments` and `investment_txns` with owner-only RLS (units numeric, amounts in paise); Claude drafts the SQL for review first. Today "Investments (cost)" = sum of investment-subtype accounts.
- Reports chart plan (proposed, confirm with user): category donut with Expenses/Income switch, Top 8 + Other, visible Uncategorised warning that filters to it; cash flow with Daily/Weekly/Monthly, paired bars, legend. Later: spending pace vs last month, rule-based insights, medical net view, net worth over time.
- Workflow: one task per Pi session; read-only plan first, wait for "go"; `npx tsc --noEmit` after each step; lint baseline 24 (18 errors, 6 warnings); label claims VERIFIED/HYPOTHESIS; show `git diff --stat`; commit each piece separately.

## Current State & Files Changed
- `app/reports/page.tsx` — presets row, compact summary bar, collapsible Period/Filters done. Previous-period comparison, Savings rate, Avg spend/day applied by Pi: UNCOMMITTED, not yet browser-verified ("This month": previous expenses should equal Nov 1-8 = ₹13,753.26 when today is 8 Dec; "Oct only" should say "new").
- `components/ReportFilters.tsx` — searchable Accounts/Categories dropdowns; exports `Chip`, `FilterChips`.
- `app/page.tsx`, `app/ledger-query.ts` — server-side filters, totals from `dashboard_summary`, search via the RPC; run `git status` to confirm committed.
- `supabase/migrations/20261206_search_transaction_ids.sql` — committed; the function exists in the live DB.
- `components/CsvImport.tsx` — breakdown panel, date range, transfer guard, group-wide counterpart, per-row skip/notes; confirm all committed via `git log`.
- `components/lite/LiteDashboardLive.tsx`, `components/lite/LiteControls.tsx` — bigger text, Edit/Delete buttons with confirm dialog, sticky bars, larger entry form. Manage panel (`NameList`) Delete buttons still old style, no confirm.
- `app/settings/page.tsx` — category type tabs and rename done. `AGENTS.md` refreshed with these rules.
- Balances (verified vs bank statement): ICICI Bank ₹1,56,677.00, Cash ₹50,000, Zerodha ₹25,965.86, Bhishi ₹2,500. Credit card shows a ₹1,636.20 credit: needs opening balance owed ₹1,636.20 dated ~2026-09-30 via Edit Initial ₹ on the card account (confirm on the card statement first; skip its payment-received rows when importing).
- Known issue: one earlier Reports total (₹36,981) was never explained; retest Sep-Dec with categories 33, 34, 46 (expect expenses ₹44,861, income ₹34,864).
- Known issue: home list column sort only sorts loaded rows; Save may sit behind the keyboard in the lite entry form (unverified); `components/LiteDashboard.tsx` is dead code.

## Next Step
1. Verify and commit the Reports KPI comparison, then build the Reports charts (donut + cash flow above): read-only plan first; weekly buckets may need client-side aggregation because `dashboard_summary.by_period` is daily up to 62 days, else monthly.
2. Then: read-only investigation of duplicate detection in `import_statement`; card opening balance; large buttons + confirm for the lite Manage panel; draft the investment tables migration for review.