# Project Handoff

## Goal
Improve Reports (charts next), keep balances accurate, then add investment tracking.

## Active Decisions
- Planned, not built: `instruments` and `investment_txns` tables with owner-only RLS (units numeric, amounts in paise); Claude drafts SQL for review first. Today "Investments (cost)" = sum of investment-subtype accounts.
- Reports chart plan (proposed, confirm with user): category donut (Expenses/Income switch, Top 8 + Other, visible Uncategorised warning that filters to it); cash flow (Daily/Weekly/Monthly, paired bars, legend). Later: spending pace vs last month, rule-based insights, medical net view, net worth over time.
- CSV import: group pick updates whole group; skipped rows excluded from commit/download and disable Calibrate Opening Bal. Do not re-import the same file until duplicate detection is investigated.

## Current State & Files Changed
- `app/reports/page.tsx` — presets, compact summary bar, collapsible Period/Filters done. Previous-period comparison, Savings rate, Avg spend/day committed (`28a71f3`); browser check pending ("This month" prev expenses = Nov 1 to same day; "Oct only" = "new").
- `components/ReportFilters.tsx` — searchable Accounts/Categories dropdowns; exports `Chip`, `FilterChips`.
- `app/page.tsx`, `app/ledger-query.ts` — server-side filters, `dashboard_summary` totals, SQL search (`20261206_search_transaction_ids.sql` live). Confirm committed via `git status`.
- `components/CsvImport.tsx` — breakdown panel, date range, transfer guard, group counterpart, per-row skip/notes. Confirm committed via `git log`.
- `components/lite/LiteDashboardLive.tsx`, `LiteControls.tsx` — elderly UI updates done; Manage panel (`NameList`) Delete buttons still old style, no confirm.
- `app/settings/page.tsx` — category type tabs and rename done.
- Balances verified vs bank statements. Credit card shows a small credit: needs opening balance owed dated ~2026-09-30 via Edit Initial ₹ (confirm on statement first; skip payment-received rows on import).
- Known issues: unexplained earlier Reports total (retest Sep–Dec categories 33, 34, 46 manually); home list sort only sorts loaded rows; Save may sit behind keyboard in lite entry form (unverified); `components/LiteDashboard.tsx` is dead code.

## Next Step
1. Browser-verify Reports KPI comparison (`28a71f3`), then build Reports charts (donut + cash flow): read-only plan first; weekly buckets likely need client-side aggregation (`dashboard_summary.by_period` is daily up to 62 days, else monthly).
2. Read-only investigation of duplicate detection in `import_statement`; credit card opening balance; large buttons + confirm for lite Manage panel; draft investment tables migration for review.