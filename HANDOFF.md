# Project Handoff

## Goal
Improve Reports (charts next), keep balances accurate, then add investment tracking.

## Active Decisions
- Planned, not built: `instruments` and `investment_txns` tables with owner-only RLS (units numeric, amounts in paise); Claude drafts SQL for review first. Today "Investments (cost)" = sum of investment-subtype accounts.
- Reports charts: client-side v1 done (Top 8 + Other, display-only Uncategorised warning, paired bars with legend, Daily/Weekly/Monthly toggle — weekly/monthly rolled up client-side from daily buckets; >62-day spans are monthly-only). Still planned: Expenses/Income donut switch and clickable Uncategorised filter — both need a `dashboard_summary` SQL change (income-by-category legs; null-category filter); ask user + verify deployed function first.
- CSV import: group pick updates whole group; skipped rows excluded from commit/download and disable Calibrate Opening Bal. Do not re-import the same file until duplicate detection is investigated.

## Current State & Files Changed
- `app/reports/page.tsx` — presets, compact summary bar, collapsible Period/Filters done. Previous-period comparison, Savings rate, Avg spend/day committed (`28a71f3`); browser check pending ("This month" prev expenses = Nov 1 to same day; "Oct only" = "new").
- `components/ReportFilters.tsx` — searchable Accounts/Categories dropdowns; exports `Chip`, `FilterChips`.
- `app/page.tsx`, `app/ledger-query.ts` — server-side filters, `dashboard_summary` totals, SQL search (`20261206_search_transaction_ids.sql` live). Committed (verified 98e81bb tree clean).
- `components/CsvImport.tsx` — breakdown panel, date range, transfer guard, group counterpart, per-row skip/notes. Committed (verified).
- `components/CashflowCharts.tsx` — charts v1 (donut Top 8 + Other, Uncategorised banner, cash-flow toggle + legend). UNCOMMITTED; browser check pending (weekly labels, disabled Daily/Weekly on monthly spans, tsc clean, lint at baseline).
- `components/lite/LiteDashboardLive.tsx`, `LiteControls.tsx` — elderly UI updates done; Manage panel (`NameList`) Delete buttons still old style, no confirm.
- `app/settings/page.tsx` — category type tabs and rename done.
- Balances verified vs bank statements. Credit card shows a small credit: needs opening balance owed dated ~2026-09-30 via Edit Initial ₹ (confirm on statement first; skip payment-received rows on import).
- Known issues: unexplained earlier Reports total (retest Sep–Dec categories 33, 34, 46 manually); home list sort only sorts loaded rows; Save may sit behind keyboard in lite entry form (unverified); `components/LiteDashboard.tsx` is dead code.

## Next Step
1. Browser-verify Reports KPI comparison (`28a71f3`) and the new charts v1; then SQL pass for donut Expenses/Income switch + clickable Uncategorised (needs user approval on schema/function change; check deployed `dashboard_summary` matches `database/database_schema.sql`).
2. Read-only investigation of duplicate detection in `import_statement`; credit card opening balance; large buttons + confirm for lite Manage panel; draft investment tables migration for review.