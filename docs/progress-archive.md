
================================================================================
ARCHIVED 2026-12-21T03:40Z — full progress.md log (prior sessions)
================================================================================
# Progress Log

## Session: 2026-12-13

### Current Status
- **Phase:** Phase 1a — read-only investigation COMPLETE, awaiting user review
- **Started:** 2026-12-13

### Actions Taken
- Initialized legacy root planning files (`task_plan.md`, `findings.md`, `progress.md`) via skill initializer; confirmed git tree clean, no `.planning/`.
- Read HANDOFF.md (project rule) — no edits made to it (trial constraint).
- Investigated (read-only, no app-code edits):
  - `app/reports/page.tsx` account loading (lines 275-289); no `account_balances` query in Reports (grep).
  - `app/page.tsx:135-156`, `components/AccountCards.tsx:145-175`, `lib/types.ts:1-38` for type/subtype/sign conventions.
  - `lib/reportFilters.ts:10-36` for `RangePayload` / RPC arg shape; `database/database_schema.sql:380-412` for `by_period`/granularity/expense sign.
  - `lib/dates.ts:37-52` (month-bound helpers), `lib/use-today.ts`, `lib/money.ts` for runway date math + hydration + formatting.
- Wrote VERIFIED findings F1-F4 into `findings.md`, incl. insertion lines and breakage risks.

### Test Results
| Test | Expected | Actual | Status |
|------|----------|--------|--------|
| n/a (no code changes this session) | — | — | — |

### Errors
| Error | Resolution |
|-------|------------|
| Inline `PWF_SKILL_DIR=... sh "$PWF_SKILL_DIR/..."` expanded to empty path | Re-ran initializer with absolute path; root files created |

### Next
- User reviews `findings.md` / `task_plan.md`; then run `/plan-execute` for Phase 1a implementation.

## 2026-07-29 Phase 1a implementation (trial-planning-files branch)
- Created components/reports/SnapshotStrip.tsx (116 lines): useToday()-gated fetch of account_balances + one unfiltered dashboard_summary over last 3 COMPLETE calendar months; net worth = plain sum (asset+liability, is_active, non-system, no double negation); liquid = bank/cash/wallet assets; investments = investment assets; card-owed pill only when a credit_card balance < 0; Runway = liquid / avg of months with expense_minor > 0, grouped by period.slice(0,7), hidden when N===0 or avg<=0 (grid drops to lg:grid-cols-3).
- app/reports/page.tsx: import + <SnapshotStrip /> above the summary bar; "Selected period" label added above existing KPI grid (wrapper div, matching closing tag).
- Checks: npx tsc --noEmit clean; npm run lint = 24 problems (18 err / 6 warn) = exact baseline, none in SnapshotStrip.tsx, reports/page errors are pre-existing set-state-in-effect line-shifted.
- task_plan.md: Phase 1a marked `[~] BUILT (unverified)`. HANDOFF.md untouched (trial rule). UNCOMMITTED.
- HARD STOP in effect: no Phase 0 / 1b; awaiting user browser verification + commit instruction.

## 2026-07-29 Phase 1a verified & committed
- User browser check PASSED: strip matches Home (Net worth, Cash & Bank, Investments cost), Runway "based on N months", 360px 2x2.
- task_plan.md: Phase 1a `[x] DONE` (user authorized marking). HANDOFF.md still untouched (trial rule).
- Committed SnapshotStrip.tsx + app/reports/page.tsx as `Reports: Phase 1a` on branch trial-planning-files.

## Session: Phase 1b investigation (trial-planning-files)

### Actions Taken
- Housekeeping: ROADMAP.md Phase 1a → `[x] DONE (2b7b7fc)`; task_plan.md reset to single active Phase 1b (`in_progress`), Process rules kept.
- Read-only investigation of `app/reports/page.tsx` KPI row (grid line 565; Kpi lines 574-594; pctCmp/netCmp lines 508-529; spendDays lines 530-533; prevInfo lines 171-214) + `dashboard_summary` SQL (`database/database_schema.sql:419-493`) + `lib/types.ts`, `lib/reportFilters.ts`, `lib/money.ts`.
- Appended VERIFIED findings F5-F7 to `findings.md`. Key result: earliest txn date is NOT in `dashboard_summary`; `by_period[0]` only gives `YYYY-MM` for >62-day spans (incl. All time), and `txns` is truncated at 500 → a separate min-date table read (HYPOTHESIS) is the candidate fix. HANDOFF.md untouched (trial rule).

### Next
- User reviews F5-F7 (esp. the F6 first-transaction-date decision); then run `/plan-execute` for Phase 1b.

## Session: Phase 1b implementation (trial-planning-files)

### Actions Taken
- Created `components/reports/PeriodKpiRow.tsx` (102 lines, `'use client'`, props-driven: summary, prevSummary, prevLabel, span, today, firstTxnDate).
- 4 balanced cards (`grid-cols-2 lg:grid-cols-4`): Income / Expenses / Net Cash Flow / Savings rate; dropped `col-span` Net hack; Savings always rendered (`—` when income <= 0); Avg spend/day demoted to secondary text `Avg ₹X/day · N days` inside Savings rate.
- Day basis fixed: `effectiveEnd = min(span.to, today)`, days counted from first matching txn through effectiveEnd (inclusive, `Math.max(1, days)`); hidden until `today`/`firstTxnDate` known.
- Comparison suppressed when prev period had no income AND no expenses (`hasPrevData`); per-card deltas omitted when that card's prev value is 0 (removed misleading "new" badge).
- `app/reports/page.tsx`: hoisted `or` filter string; added 4th parallel query — earliest `txn_date`, ascending `limit(1)`, mirroring list filters (`voided_at is null`, `kind <> 'opening'`, or-ranges, inner-join account/category filters); reset to null in `load()`; removed dead pctCmp/netCmp/spendDays/old Kpi fn + ReactNode import.
- Checks: `npx tsc --noEmit` clean; `npm run lint` = 24 problems (identical to baseline; none in PeriodKpiRow.tsx, 4 pre-existing in page.tsx).
- HANDOFF.md untouched (trial rule). UNCOMMITTED.

### Next
- User browser-verifies (Done-when #1: Medicine+Tests+Mediclaim/All time Income 34,864.00 / Expenses 44,861.00; layout at 375px/768px/1280px; no "new" badges) then authorizes commit `Reports: Phase 1b`.

### Status check (no code changes)
- Plan files reconciled: task_plan.md phase Status = `[~] BUILT (unverified)`; progress.md and findings.md current.
- No remaining phases. Hard stop in effect: Phase 1b completion (mark `[x]` + commit `Reports: Phase 1b`) requires user's browser verification.
- Extension re-fired "0/1 phases" — acknowledged; still hard-stopped at the user gate (no code, plan, or git changes this turn).

## Session: Phase 1b verification + commit (trial-planning-files)

### Actions Taken
- User browser check PASSED: Medicine+Tests+Mediclaim/All time totals match (Income 34,864.00 / Expenses 44,861.00); Avg spend/day basis and comparison suppression confirmed.
- Marked Phase 1b `[x] DONE` in task_plan.md and ROADMAP.md (user-authorized). HANDOFF.md left untouched (trial rule).
- Committed `components/reports/PeriodKpiRow.tsx` + `app/reports/page.tsx` + `ROADMAP.md` as `Reports: Phase 1b`.

### Next
- Phase 1c (Cash Flow Combo Chart) when user authorizes.

## Session: Phase 1c investigation (trial-planning-files)

### Actions Taken
- Housekeeping: task_plan.md reset to single active Phase 1c (`in_progress`) with Done-when criteria + Process rules.
- Read-only investigation of `components/CashflowCharts.tsx` (192 lines, read whole — under 300) + `app/reports/page.tsx` usage (line 706) + `lib/reportFilters.ts:24-33` (spanOf) + recharts type exports.
- Appended VERIFIED findings F8-F11 to `findings.md`. Key results:
  - F8: compact ₹ ticks (line 176) and rounded bar tops `radius={[4,4,0,0]}` (lines 179-180) ALREADY exist; only Net line, avg-expense ReferenceLine, legend entry, custom tooltip, and smart granularity are new work. Recharts here exports ComposedChart/Line/ReferenceLine. Chart data is in RUPEES (÷100 at lines 85-86).
  - F9: CashflowCharts gets no span prop today; page already has `span` (page.tsx:169) — pass it as a prop; sync manual-vs-default granularity via a `manual ?? derived` pattern reset on period change.
  - F10: recommendation = extract Cash Flow panel into `components/reports/CashflowCombo.tsx` per ROADMAP file list (donut stays for Phase 2b); user to confirm.
  - F11: risks — negative Net bars vs rounded tops (cosmetic), avg-expense over data-present buckets only, tooltip needs custom content for savings-rate guard, `gran` state (line 47) has no reset path.
- No app-code edits. HANDOFF.md untouched (trial rule).

### Next
- User reviews F8-F11 (esp. extract-vs-in-place in F10) and says go; then implement Phase 1c.

## Session: Phase 1c implementation (trial-planning-files)

### Actions Taken
- Created `components/reports/CashflowCombo.tsx` (~220 lines, `'use client'`): extracted Cash Flow panel + gran helpers (parseISODate/weekStartISO/weekLabel) from CashflowCharts; new props `{ summary, filtered, span }`.
  - Smart default granularity: `defaultGran(span)` — null/>31d → monthly, 15–31d → weekly, ≤14d → daily; clamped to monthly when `by_period` monthly-only (isDaily false); manual override stored as `{ spanKey, gran } | null`, resolved `override?.spanKey === spanKey ? override.gran : defaultGran(span)` — **no useEffect** (avoids set-state-in-effect lint).
  - `ComposedChart` with paired rounded `Bar`s (radius [4,4,0,0]), `Line` for Net (stroke #3b82f6, dot r=2), dashed `ReferenceLine` y={avgExpense} (data-present buckets), plus y=0 `ReferenceLine` only when any bucket Net < 0. `formatINRCompact` ticks kept (YAxis width 56).
  - Custom `ComboTooltip`: Income/Expense via `formatINR`, Net via `formatINRSigned`, Savings rate `—` when `incomeMinor <= 0`, all `tabular-nums`; buckets carry exact paise (`incomeMinor`/`expenseMinor`/`netMinor`) + rupee fields for axes.
  - Legend: Income, Expense swatches + Net line swatch + dashed Avg-expense swatch; `flex-wrap` row keeps 360px clean.
- `components/CashflowCharts.tsx`: donut untouched; removed extracted helpers/memos/panel, recharts imports trimmed (`Cell, Pie, PieChart, ResponsiveContainer, Tooltip`), now takes `span` prop and renders `<CashflowCombo ... />` as the second grid child.
- `app/reports/page.tsx:706`: `<CashflowCharts ... span={span} />` (span from line 169 `spanOf(payload)`).
- Checks: `npx tsc --noEmit` clean; `npm run lint` = 24 problems (exact baseline; one transient unused-`tooltipStyle` warning in CashflowCombo fixed by deletion). No issues in CashflowCombo/CashflowCharts/page changes.
- task_plan.md: Phase 1c → `[~] BUILT (unverified)`. No SQL changes. UNCOMMITTED. HARD STOP: awaiting user browser verification.

### Next
- User browser-verifies (granularity defaults on This month/Last 3 months/Last 12/All time/Days mode; Net line + avg-expense dashed line; tooltip savings rate; 360px wrap) then authorizes commit `Reports: Phase 1c`.

## Session: Phase 1c verification + commit (trial-planning-files)

### Actions Taken
- User browser check PASSED.
- task_plan.md: Phase 1c `[~] BUILT (unverified)` → `[x] DONE`; ROADMAP.md Phase 1c → `[x] DONE` (user-authorized).
- Staged `components/reports/CashflowCombo.tsx`, `components/CashflowCharts.tsx`, `app/reports/page.tsx`, `ROADMAP.md`; committed `Reports: Phase 1c`.

### Next
- Phase 2a when user authorizes (passive mode: do not start).

## Session: Phase 2a investigation (trial-planning-files)

### Actions Taken
- Housekeeping: task_plan.md reset to single active Phase 2a (`in_progress`) — Reports Analytics SQL Draft — with Done-when criteria + Process rules.
- Read-only investigation: confirmed `supabase/migrations/` as active folder + conventions (search_transaction_ids: `language sql stable` + revoke/grant, invoker rights → RLS); `dashboard_summary` exists only in `database/database_schema.sql:419-497` (absent from `database-schema.sql`); verified matched-CTE exclusions (voided/opening; transfers excluded only via acc_type), expense-only `by_category`, NULL→'Uncategorised' label vs real 'Uncategorized' seed category (schema:530-534), donut uses `category_id === null` (CashflowCharts.tsx:33), `payee text` NULL-able (schema:1019).
- Appended VERIFIED findings F12-F16 to `findings.md`, incl. draft `reports_analytics` signature + JSON shape (F16) and the read-only data-check SQL handed to the user.
- No app-code edits, no migration file created. HANDOFF.md untouched (trial rule). UNCOMMITTED.

### Next
- User runs the data-check SQL (uncategorised NULL vs id-13; payee null/blank rates; deployed `dashboard_summary` text) and reviews F12-F16; then draft `supabase/migrations/<date>_reports_analytics.sql`. HARD STOP until then.

## Session: Phase 2a — reports_analytics SQL drafted (trial-planning-files)

### Actions Taken
- User ran data-check SQL; results VERIFIED and logged as F17 in `findings.md` (id 13 = real 'Uncategorised' w/ 27 legs / ₹38,820.89; id 17 unused; 0 NULL-category legs; 114/114 payees present).
- Drafted `supabase/migrations/20261213_reports_analytics.sql`: `public.reports_analytics(p_ranges, p_account_ids, p_category_ids, p_granularity, p_top_n)` — filters copied from `dashboard_summary` (schema:423-457) + `-1` sentinel for NULL categories in both exists/post filters; expense+income category breakdowns (positive minor, untruncated); `p_granularity` whitelist w/ auto 62-day fallback, week = Monday `date_trunc`; resolved `granularity` echoed; `top_payees` on `lower(btrim(payee))` limited `greatest(1, least(coalesce(p_top_n,6),50))`; revoke/grant per 20261206 convention.
- `dashboard_summary` NOT modified; no UI/TS changes; migration NOT applied. task_plan.md → Phase 2a `[~] BUILT (unverified)`. UNCOMMITTED.

### Next
- User applies migration read-only and runs the 3 verification queries; only then mark `[x]`/commit and move to Phase 2b (UI). HARD STOP until confirmed.

## Session: Phase 2a verification + commit (trial-planning-files)

### Actions Taken
- User applied `supabase/migrations/20261213_reports_analytics.sql` in the Supabase editor; verification PASSED:
  - Totals parity vs `dashboard_summary`: match = true (income `24147670`, expense `21071152`).
  - `income_by_category` positive & sums to `income_minor` (`income_cats_sum_ok = true`); `has_id13 = true`; `top_payees_count = 6`.
  - Explicit `'week'` granularity: 10 Monday-aligned weeks summing to `21071152`.
- Post-draft fixes applied to the migration before verification: (1) `payees` CTE `having sum(p.amount_minor) > 0`; (2) `top_payees` `order by amount_minor desc, payee asc` + `limit` moved into `top_p` subquery so `p_top_n` limits rows, not the aggregated result.
- task_plan.md: Phase 2a `[~] BUILT (unverified)` → `[x] DONE` (user-authorized). ROADMAP.md Phase 2 status updated (2a DONE / 2b TODO).
- Staged `supabase/migrations/20261213_reports_analytics.sql` + `ROADMAP.md`; committed `Reports: Phase 2a`. No UI/TS changes (tsc/lint N/A).

### Next
- Phase 2b (Spending Breakdown UI: donut with center readout + Expenses/Income toggle, Top 6 + Other list, Uncategorised callout, optional Top Payees panel) when user authorizes. PASSIVE MODE: do not start.

## Session 2026-12-19 — Phase 2b: reset + read-only investigation
- Reset task_plan.md to Phase 2b only, status in_progress.
- Read-only investigation complete: findings F18-F21 appended to findings.md.
  - F18: width cap lives in AppShell.tsx:52,84 (max-w-6xl); /dad shares AppShell → recommend opt-in `wide` prop.
  - F19: Phase 2b scope confirmed from ROADMAP; CashflowCombo weekly >62d is a decision (3 options).
  - F20: dashboard_summary fetch/typing + click-to-filter plumbing already exists; -1 vs 13 sentinel caveat.
  - F21: proposed files/types/edge cases for user review.
- No app code edited; awaiting user review + go (passive mode).

## Session 2026-12-19 — Phase 2b: BUILT (unverified)
User approved all decisions (wide prop; option (i) — CashflowCombo untouched; Top Payees in; retire CashflowCharts).
Implemented:
- components/AppShell.tsx: `wide?: boolean` prop (default false) → header + main go `w-full px-6` instead of `mx-auto max-w-6xl`.
- app/page.tsx:479, app/reports/page.tsx:481+531, app/settings/page.tsx:324 pass `wide`. /login, /dad, /lite untouched.
- lib/types.ts: `ReportsGranularity`, `AnalyticsCategory`, `TopPayee`, `ReportsAnalytics` (matches reports_analytics jsonb keys; -1 sentinel).
- app/reports/page.tsx: 5th parallel `db.rpc('reports_analytics', {…, p_granularity:'auto', p_top_n:6})` in load(); analytics state reset per load; errors surfaced in banner; grid now `SpendingBreakdown | CashflowCombo`.
- NEW components/reports/SpendingBreakdown.tsx: Expenses/Income toggle, donut + center readout (Total / hovered slice), empty states, non-scrolling Top 6 + Other with share bars, click-to-toggle filter w/ "filtered" badge, amber Uncategorised (id 13) callout, `-1`/Other non-clickable, Top Payees grid (expense mode).
- DELETED components/CashflowCharts.tsx (grep-verified only importer was app/reports/page.tsx).
- AGENTS.md `## Structure` line updated.
Verification: `npx tsc --noEmit` clean; `npm run lint` = 24 problems (18e/6w) — exactly the baseline, all pre-existing set-state-in-effect etc., none on changed lines. No SQL, no /dad, no /lite changes.
Status: `[~] BUILT (unverified)`. Awaiting user browser verification + commit instruction.

## Session 2026-12-19 — Phase 2b VERIFIED & committed
- User browser check PASSED after hard refresh: SpendingBreakdown, Expenses/Income toggle, click-to-filter, Top Payees all working.
- Marked Phase 2b `[x] DONE` in task_plan.md + ROADMAP.md; added ROADMAP "Desktop UI Overhaul" track (UI-1 sidebar shell + max-w-[1440px] canvas; UI-2 Home/Settings desktop layouts; UI-3 Reports polish — all owner routes only, /dad stays on compact top-bar).
- Committed as `Reports: Phase 2b` (see git log).

## Session: Desktop UI Overhaul — UI-1 reset + read-only investigation
- Housekeeping: task_plan.md reset to single active UI-1 ("Desktop Sidebar Shell & Bounded Canvas", `in_progress`) with Done-when criteria + Process rules.
- Read-only investigation complete (no app-code edits): findings F22-F26 appended to findings.md.
  - F22: AppShell structure (118 lines); prop is `actions` (not `right`); session email already reachable in existing effect.
  - F23: prop usage per page — Home `wide` + pills/stepper actions; Reports `wide`, no actions; Settings `wide` + Sign out action; Dad no `wide` + Sign out action.
  - F24: Home actions width budget ≈ 500-600px → no clipping expected at 1280px+ (browser check pending).
  - F25: Reports' period/filter controls live in the page body, not `actions` — nothing to re-home there.
  - F26: full UI-1 design proposal (fixed `w-60` sidebar + `max-w-[1440px]` canvas + slim header; non-wide branch untouched) with 5 open decisions for the user.
- HARD STOP: awaiting user review + "go" (passive mode). /dad, /lite untouched.

## Session: UI-1 implementation (user-approved)
- Implemented UI-1 in `components/AppShell.tsx` ONLY (no page files, no /dad, no /lite):
  - Added `email` state, set from the existing `getSession()` effect (`data.session.user.email ?? null`).
  - New `wide` early-return (after ALL hooks — SW-registration effect moved above the branch to keep hook order unconditional):
    - Fixed sidebar `w-56` `hidden md:flex` `fixed inset-y-0 left-0 z-30 border-r border-slate-800/80 bg-gray-950`: brand "My Finance", vertical TABS nav (`min-h-11` rows, active `bg-blue-600 text-white`, hover `bg-gray-800/60`), footer `mt-auto border-t border-slate-800/80 px-4 py-3` with truncated `text-xs text-slate-400` email (`title={email}`, hidden when null).
    - Main pane `md:pl-56 flex min-h-screen flex-col`: slim sticky header (`z-20`, `border-slate-800/80`, inner `mx-auto max-w-[1440px] items-center justify-between gap-4 px-6 py-3.5`, title/subtitle `min-w-0` left + `actions` `shrink-0 justify-end flex-wrap` right); `<main className="mx-auto w-full max-w-[1440px] flex-1 px-6 py-6 pb-20 md:pb-6">`.
    - Bottom nav duplicated at `md:hidden` for narrow-window fallback.
  - Non-wide branch JSX untouched → `/dad` byte-identical.
- Checks: `npx tsc --noEmit` clean; `npm run lint` = 24 problems (18e/6w) = exact baseline; grep confirms ZERO issues on AppShell.tsx (setEmail in .then callback not flagged).
- task_plan.md: UI-1 → `[~] BUILT (unverified)`. UNCOMMITTED. HARD STOP: awaiting user browser verification + commit instruction.

## Session 2026-12-19 — Phase UI-1 VERIFIED & committed
- User browser check PASSED for UI-1 (sidebar shell on owner pages + /dad unchanged).
- Marked UI-1 `[x] DONE` in task_plan.md + ROADMAP.md (ROADMAP references the commit message; actual hash logged here).
- Staged `components/AppShell.tsx` + `ROADMAP.md`; committed `UI: Phase UI-1 (desktop sidebar shell)` (hash below).
- Commit hash: `e928a1d`.

### 2026-07-16 — UI-2 read-only investigation (passive mode)
- **Action:** Reset `task_plan.md` to UI-2 only (in_progress, Done-when + Process rules). No app code touched.
- **Findings:** Appended F27–F30 to `findings.md` (VERIFIED): no icon library (`package.json:10-17`); `components/ui.tsx` Card shared with /lite+/dad → polish must be new surface, not Card edit (`components/lite/LiteCharts.tsx:3` etc.); Home workspace is Quick-Entry-left 1/3 + Transactions-right 2/3 (`app/page.tsx:494-600`) and net-worth strip is 3×2 stacked (`components/AccountCards.tsx:156-163`) with 5 stacked group sections (`:17`, `:165-220`); Settings already 2-col form-above-list, no sub-tabs (`app/settings/page.tsx:331-673`).
- **Outcome:** UI-2 implementation plan proposed (F30) with 5 open decisions. Awaiting user review and go before any code edits.

### 2026-07-16 — UI-2 implemented (BUILT, unverified)
- **Action:** `app/globals.css` (+34): `.surface-panel` (1px crisp border, inset top-edge highlight, soft elevation), `.surface-panel-interactive` (hover transition; reduced-motion handled by existing global block), `.surface-label` (11px uppercase tracking-wider slate-400). `.lite-light` untouched.
- **Action:** `components/AccountCards.tsx`: net-worth strip → single-row `grid-cols-2 md:grid-cols-3 xl:grid-cols-6` `.surface-panel`, Net worth stat gets blue accent border/tint + larger tabular figure; 5 stacked group sections → one `lg:grid-cols-3` row (Cash and bank + FD/RD | Investments | Credit cards + Loans), cards stacked within columns. All handlers, totals, utilization bars, tile accents unchanged. Account tiles keep original border classes (`.surface-panel` shorthand would override `border-l-*` utilities — verified cascade concern, avoided).
- **Action:** `app/page.tsx`: workspace → `lg:grid-cols-[minmax(0,1fr)_360px] xl:[…_400px] items-start`; Transactions left (`col-start-1`, `.surface-panel overflow-hidden`); right rail `lg:sticky lg:top-20` with Quick Entry `.surface-panel` + CsvImport in collapsed `<details>` ("Import bank CSV"). Mobile keeps original source order. `Card` removed from imports (both usages replaced).
- **Action:** `app/settings/page.tsx`: `useState<'accounts'|'categories'>('accounts')` pill tab bar with counts; each tab `lg:grid-cols-[minmax(0,448px)_minmax(0,1fr)]` — form `.surface-panel max-w-md` left, list `.surface-panel` right. Form JSX/handlers byte-identical, only wrappers changed.
- **Verification:** `npx tsc --noEmit` clean. `npm run lint` = 24 problems (18 errors, 6 warnings) — identical to baseline; no hits inside changed hunks (checked `git diff -U0` hunks vs reported lines).
- **Status:** UI-2 `[~] BUILT (unverified)`. Awaiting user browser check + commit instruction. NOT committed. (e802710)

### 2026-07-16 — UI-2 browser-verified and committed
- **User check:** browser verification passed at 1280/1440/1920px.
- **Action:** UI-2 marked `[x] DONE` in `task_plan.md` and `ROADMAP.md` (shared desktop surface classes in `app/globals.css` noted in both).
- **Commit:** `UI: Phase UI-2 (Home & Settings desktop layouts)` — staged `app/globals.css`, `app/page.tsx`, `app/settings/page.tsx`, `components/AccountCards.tsx`, `ROADMAP.md` (planning files stay gitignored; `.tmp_findings.txt` left unstaged).
- **Next:** UI-3 — Reports Desktop Polish (`app/reports/page.tsx`, `components/reports/*`), pending user go.

### 2026-07-16 — UI-3 implemented (BUILT, unverified)
- **Action:** `app/reports/page.tsx`: summary/filter bar → compact single-row `surface-panel flex flex-wrap items-center gap-2.5 px-3.5 py-2.5` (summary + Change adjacent — `ml-auto`/`flex-1` dropped; chips inline in the same row via `<>`, second chip row removed). Act-2 grid → `grid-cols-1 items-start gap-4 lg:grid-cols-12 lg:gap-6` with `min-w-0 lg:col-span-7` wrapper (SpendingBreakdown) + `lg:col-span-5` wrapper (CashflowCombo). Transactions Card → `surface-panel p-0 sm:p-0`. Handlers/state/props byte-identical.
- **Action:** `components/reports/CashflowCombo.tsx`: `maxBarSize={44}` on both `<Bar>`s; Card → `className="surface-panel"`.
- **Action:** `components/reports/SpendingBreakdown.tsx`: Card → `className="surface-panel"` (Top Payees `xl:grid-cols-3` kept — 7-col span).
- **Action:** `components/reports/PeriodKpiRow.tsx`: KPI card → `min-w-0 surface-panel px-3 py-2.5`; label → `surface-label`. `components/reports/SnapshotStrip.tsx`: local Card → `surface-panel px-3 py-2.5`; label → `surface-label`.
- **Action:** `components/CategoryTrend.tsx` + `components/InvestmentsPanel.tsx`: Card → `className="surface-panel"` (surface parity on bottom row; grid/logic untouched).
- **Verification:** `npx tsc --noEmit` clean. `npm run lint` = 24 problems (18 errors, 6 warnings) — identical to baseline; none on changed lines.
- **Status:** UI-3 `[~] BUILT (unverified)`. Awaiting user browser check + commit instruction. NOT committed. (e802710)

### 2026-07-16 — UI-3 feedback fixes (5 targeted items, BUILT unverified)
- **Fix 1 (duplicate clear buttons):** `components/ReportFilters.tsx` `FilterChips` gains `showClear = true` prop (panel keeps "Clear filters"); page-local `Chips` gains `showClear = true` (its "Clear all" hidden in the toolbar). Toolbar now renders period chips + filter chips + ONE trailing `Clear all` text button (`clearPeriod()` + `setFilters(EMPTY_FILTERS)`).
- **Fix 2 (SpendingBreakdown stability):** `app/reports/page.tsx` adds `analyticsAll` state; when `catIds.length > 0` a 2nd `reports_analytics` call (`p_category_ids: null`, same `p_ranges`/`p_account_ids`) runs in the same Promise.all (no extra RPC when unfiltered; errors fall back). New `breakdown` prop feeds donut + category rows; `analytics` (filtered) still feeds Top payees. `SpendingBreakdown` keeps all categories when selected: selected rows/slices highlighted, unselected dimmed (`opacity-55 hover:opacity-100` rows, `fillOpacity 0.55` slices). Payee %/bar now relative to the filtered expense total.
- **Fix 3 (Act-2/3 balance):** Act-2 grid → `items-stretch`; CashflowCombo Card → `h-full flex flex-col`, chart wrapper → `min-h-[260px] min-w-0 flex-1`. Act-3 grid → `items-start` (no stretched empty CategoryTrend box).
- **Fix 4 (KPI contrast):** VERIFIED both KPI tiles already used `.surface-panel` (identical CSS to big cards) — blend is the 0.55-alpha fill on small tiles. Added `.surface-kpi` (gray-600 border, 0.85-alpha fill) in `app/globals.css`; applied in `PeriodKpiRow.tsx` + `SnapshotStrip.tsx`.
- **Fix 5:** `InvestmentsPanel.tsx` `<Bar>` → `maxBarSize={44}` (parity with CashflowCombo).
- **Verification:** `npx tsc --noEmit` clean (TSC_CLEAN). `npm run lint` = 24 problems (18 errors, 6 warnings) — exact baseline; page.tsx hits are the pre-existing `react-hooks/set-state-in-effect` lines only.
- **Status:** UI-3 still `[~] BUILT (unverified)`. Commit held pending user browser check.

### 2026-07-16 — UI-3 tweak: sticky context block + KPI border (BUILT unverified)
- **Inspect:** AppShell wide header = `sticky top-0 z-20 bg-gray-900/95 backdrop-blur`, inner `px-6 py-3.5` → 77px at sm+ (2×14px pad + 28px title + 20px subtitle + 1px border). No `overflow-hidden` on any ancestor of `<main>` (layout/AuthGate/AppShell grep clean) — sticky safe.
- **Sticky block:** `app/reports/page.tsx` wraps SnapshotStrip + toolbar + PeriodKpiRow in `md:sticky md:top-[77px] md:z-10 md:-mx-6 md:px-6 md:border-b md:border-slate-800/80 md:bg-gray-900/95 md:backdrop-blur md:pb-3 md:pt-1`; inner spacing `md:gap-2.5` (mobile gap-4/6 unchanged); toolbar `py-2.5` → `py-2`.
- **KPI border:** `.surface-kpi` verified plain unlayered CSS (no override possible) — strengthened border to slate-500 rgba(100,116,139,0.9), fill 0.9, stronger shadow in `app/globals.css`.
- **Verification:** tsc clean; lint 24 problems (18e/6w) = baseline. Diff: 9 files +122/−57. Awaiting browser check; UI-3 commit still held.

### 2026-07-16 — UI-3 tweak: auto-compact sticky band on scroll (BUILT unverified)
- **State/effect:** `app/reports/page.tsx` — `compactHeader` state; `useEffect` attaches passive window `scroll` listener + `matchMedia('(min-width: 768px)')` change guard (desktop only; mobile never compacts). Hysteresis: collapse >140px, expand <30px, no-op between. Setters strictly inside listeners — no sync call in effect body; lint stays at 24 baseline.
- **Compact render:** slim 2-line band — line 1 tightened toolbar (`px-3 py-1.5`, compact Change button, chips + Clear all unchanged); line 2 inline KPI bar via new `SnapshotStrip compact` prop (renders Net worth from its own balances + `children`): divider + Income/Expenses/Net/Savings rate with same green/red/blue-amber cues, `formatINR`/`formatINRSigned`. Card boxes, AS OF TODAY / SELECTED PERIOD labels, sub-lines all hidden in compact mode. Full mode unchanged.
- **No duplication:** net-worth calc stays in SnapshotStrip; PeriodKpiRow untouched.
- **Verification:** tsc clean; lint 24 problems (18e/6w) = baseline. Diff: 9 files +222/−59. Awaiting browser check; UI-3 commit still held.

### 2026-07-16 — UI-3 fix: sticky flicker → fixed compact overlay (BUILT unverified)
- **In-flow block:** removed `md:sticky` wrapper + conditional height-swap from the 3-row top block in `app/reports/page.tsx` — SnapshotStrip + toolbar + PeriodKpiRow are plain children of the main column again; page height never changes on scroll.
- **Overlay:** compact 2-line bar now a separate `hidden md:block fixed left-56 right-0 top-[77px] z-20` element with `mx-auto max-w-[1440px] px-6 py-2` inner wrapper, `bg-gray-950/95 backdrop-blur border-b border-slate-800/80`, `transition-all duration-150`; visible `opacity-100 translate-y-0 pointer-events-auto`, hidden `opacity-0 -translate-y-2 pointer-events-none` + `inert`/`aria-hidden` when inactive.
- **Thresholds:** show >220px, hide <180px (hysteresis); setters still strictly inside passive scroll/matchMedia callbacks.
- **Note:** overlay's SnapshotStrip(compact) stays mounted for the transition → one extra account_balances+dashboard_summary query on /reports load (trade-off accepted).
- **Verification:** tsc clean (`inert` boolean OK on React 19 types); lint 24 problems (18e/6w) = baseline. Diff: 9 files +223/−59. Awaiting browser check; UI-3 commit still held.

### 2026-07-16 — UI-3 verified & committed
- User browser-verified `/reports` desktop (1280/1440/1920px) — PASSED. Marked `[x] DONE` in `task_plan.md` and `ROADMAP.md`; added `UI-4 — Investments Page & Wide Split Reports` to ROADMAP Desktop UI Overhaul section.
- Commit: `UI: Phase UI-3 (Reports desktop polish & smooth compact header)` on `trial-planning-files` (9 app files + ROADMAP.md + task_plan.md).

## 2026-07-17 — UI-4 investigation (read-only)
- Reset task_plan.md to UI-4-only (in_progress).
- Inspected InvestmentsPanel (pure prop component, 98 lines), AppShell (TABS in 3 render sites; wide containers at :89/:98 both max-w-[1440px]), reports page layout/queries (investment_trend inside loadSide :446-465; overlay :634-690; txns table :848-978 with min-w 640px), CategoryTrend (list card, width-safe).
- Recorded F34–F36 + proposed implementation plan in findings.md. No app-code edits (passive mode). Awaiting user review/go.
- 2026-07-17 (cont.) UI-4 implemented per approved plan: AppShell WIDE_TABS + contentWidth prop (wide branch only, /dad compact shell untouched); new app/investments/page.tsx (investment_trend all-time, panel-only v1); reports page: removed InvestmentsPanel/invTrend/investment_trend, contentWidth 2xl:max-w-[1920px] on both AppShell calls + overlay inner, 2xl split (3fr/2fr) with sticky scrollable txns pane, 2xl table density (min-w-0, p-2, truncate).
- tsc clean; lint 24 problems = baseline, 0 new (no hits on app/investments or AppShell). task_plan.md marked [~] BUILT (unverified). Awaiting user browser verification + commit authorization.

### 2026-07-17 — UI-4 verified & committed
- User browser-verified UI-4 (Investments page & 2xl split Reports) — PASSED. Marked `[x] DONE` in `task_plan.md` and `ROADMAP.md`.
- Commit: `UI: Phase UI-4 (Investments page & 2xl split Reports workspace)` on `trial-planning-files` — `components/AppShell.tsx`, `app/investments/page.tsx` (new), `app/reports/page.tsx`, `ROADMAP.md`.

## Session: UI polish (Reports KPI cards / 2xl table / Dashboard width)
- Read-only check of globals.css, SnapshotStrip, PeriodKpiRow, reports/page, AccountCards, page.tsx done; findings F appended.
- User gave explicit go for implementation (no passive-mode wait needed).
- task_plan.md replaced with single active phase (UI-4 previously DONE).
- Implemented: SnapshotStrip (card classes + accents + /investments link with → cue), PeriodKpiRow (cards + accents + Income/Expenses kind-filter toggle with active ring, wired to reports kindFilter), reports 2xl table (table-fixed, Date 92px, Actions back to w-24, shrink-0 category chip), app/page.tsx (contentWidth 1440/2xl:1680, xl Quick-entry col 380px, single filter/search/Sort row), AccountCards Stat card borders.
- Fixed one unbalanced </div> in app/page.tsx restructure (caught by tsc TS17008).
- npx tsc --noEmit: clean. npm run lint: 24 problems (18 errors, 6 warnings) = baseline; no reported lines inside edited regions.
- git diff --stat: 5 files, +85/−30 (pre-fix count).
- NOT browser-verified. Waiting on user check before commit.

## Session 2: M3 dark elevation (uncommitted, stacked on session 1 changes)
- .surface-panel upgraded: rgba(21,29,46,0.96) fill, slate-400@0.22 border, 1rem radius, layered M3 drop shadow + inset top highlight.
- Quick entry: p-5; 8 fields switched to local qaFieldCls (bg-slate-950/75 border-slate-700/80); submit btn + shadow-md shadow-blue-600/25; Import bank CSV moved inside card as footer (mt-4 pt-3 border-t border-slate-800/80).
- Transactions table: header tr bg-slate-950/60; rows hover:bg-slate-800/45 transition-colors.
- Removed now-unused inputCls import (briefly pushed lint to 25; back to 24 baseline).
- tsc clean; lint 24 problems = baseline. Awaiting user browser verification before commit.

## UI polish + M3 elevation — VERIFIED & COMMITTED
- User browser check PASSED (all three areas: Reports KPI cards + Income/Expenses kind toggle, 2xl Actions column fully visible, Dashboard width/elevation).
- task_plan.md marked [x] DONE; commit authorized by user.

## Session 3: Phase 3 — Spending Pace (read-only investigation)
- Read ROADMAP.md Phase 3 + Architecture guardrails, progress.md, findings.md tail; reset `task_plan.md` to Phase-3-only (in_progress) with Done-when criteria.
- Inspected: `dashboard_summary` (database_schema.sql:419-471), `reports_analytics` (supabase/migrations/20261213_reports_analytics.sql), `category_trend` (schema:67-190), SnapshotStrip fetch pattern, CategoryTrend (167 lines), reports page Act-2/Act-3 + 2xl split (:818-845) and data loading (:381-454), lib/dates.ts, lib/use-today.ts, lib/types.ts, globals.css `.surface-panel`.
- Recorded F37–F41 in findings.md: Phase 3 scope confirmed (`/reports`-only, replaces CategoryTrend at :837); exclusion semantics (voided/opening/expense-account-only) identical across all three RPCs; pace + like-for-like movers computable from existing RPCs (no migration strictly required); new-RPC option and D1–D5 open decisions listed.
- No app-code or SQL edits (passive mode). Awaiting user review of D1–D5 + "go".

## Session 4: Phase 3 — Spending Pace (BUILT, unverified)
- User approved D1–D5 (no new SQL; current-month tracker ignoring period filter; projection hidden day < 5; strict like-for-like movers with early-month fallback; spike exclusion deferred).
- Created `components/reports/SpendingPace.tsx`: self-fetching via 4 RPC calls (dashboard_summary MTD + trailing 3 complete months, 2× reports_analytics movers), ComposedChart (cumulative actual / dashed trailing pace / dashed projection), KPI badges, click-to-filter movers grid (top 6 + Show all, ≥ ₹500 noise floor, "New" for prior=0), loading skeleton + error + no-prior-months empty states.
- `app/reports/page.tsx`: replaced `<CategoryTrend>` with `<SpendingPace>` in the 2xl left column; removed `category_trend` call (`loadSide`), `trend` state, `trendRanges`, `sideReq`, `TREND_LOOKBACK`, `CategoryTrend`/`TrendData` imports; `voidOne`/`onSaved` now call `load()` only.
- Verified before coding: `dashboard_summary(jsonb, bigint[], bigint[])` accepts `p_account_ids` + `p_category_ids` (database_schema.sql:419,434-437) → category filter passed on all calls (no subtitle note needed).
- `npx tsc --noEmit` clean. `npm run lint`: 23 problems (17 errors, 6 warnings) — baseline was 24/18/6; the removed `loadSide` block eliminated one pre-existing error; 0 new problems on changed lines.
- `components/CategoryTrend.tsx` now has zero importers (grep-verified); left in place per instruction. `lib/types.ts` `CategoryTrend` type still exported (harmless).
- No SQL/migrations written; `/dad`, `/lite` untouched. Awaiting user browser verification + commit authorization.

## Session 5: Phase 3 UX round 2 (browser-review fixes, unverified)
- `components/reports/SpendingPace.tsx` only (no page/SQL changes):
  1. Header month switcher `‹ Dec '26 ›` (monthOffset 0..-11, default current). Past month view: full-month cumulative daily spend vs trailing 3-mo avg of the months *prior to it*; no projection/Today line/dot; movers = full month vs the complete month before (`"Nov '26 vs Oct '26 (full month)"`); KPI relabels (`Month total`, no Projected cell).
  2. Freshness badge (current month): amber note when latest non-zero expense day is >3 days stale or none yet (`"Latest expense: 4 Dec — pace may be incomplete"` / `"No expenses logged yet…"`).
  3. Chart: fixed X ticks `[1,5,10,15,20,25,daysInMonth]` (deduped, no collisions); dashed `ReferenceLine x=dayNum` labelled "Today" (current month); visible dot on final actual point via a single-point `last` series (excluded from tooltip).
  4. Deduped the two pace pills into one badge: `Projected: ±X% vs avg` when projection exists, else `X% over/under pace to date` (past month: `over/under avg`).
- `npx tsc --noEmit` clean; `npm run lint` = 23 problems (17 errors, 6 warnings) — same as post-Session-4 baseline, 0 in SpendingPace.tsx, 0 new.
- Awaiting user browser check before `Reports: Phase 3` commit.

## Session 6: Phase 3 — DONE + committed
- User browser check PASSED, including the 4 UX polish items from Session 5 (header month switcher, amber freshness badge, fixed X ticks + Today ReferenceLine + handoff dot, deduped pace badge).
- Verification record: `npx tsc --noEmit` clean; `npm run lint` = 23 problems (17 errors, 6 warnings) baseline, 0 in `components/reports/SpendingPace.tsx`, 0 new on changed lines (down from the original 24/18/6 baseline — the removed `loadSide` block eliminated one pre-existing error).
- Marked `[x] DONE` in `task_plan.md` and `ROADMAP.md` (Phase 3); committed `components/reports/SpendingPace.tsx`, `app/reports/page.tsx`, `ROADMAP.md` as `Reports: Phase 3 (Spending Pace & like-for-like Category Movers)`.
- Note: `components/CategoryTrend.tsx` remains in the repo with zero importers (candidate for later cleanup). Next phase: Phase 4 (Wealth Trajectory & Projection Simulator), on user request.

## Session 7: Dead-code cleanup — CategoryTrend + .surface-kpi
- Grep-verified zero external references: `CategoryTrend`/`CategoryTrendRow` only in `components/CategoryTrend.tsx` and `lib/types.ts`; `.surface-kpi` only defined in `app/globals.css` (no usages).
- Deleted `components/CategoryTrend.tsx`; removed `CategoryTrendRow` + `CategoryTrend` interfaces from `lib/types.ts`; removed `.surface-kpi` rule + comment from `app/globals.css`.
- Post-edit grep: no references remain. `npx tsc --noEmit` clean. `npm run lint` = 23 problems (17 errors, 6 warnings) — no problems on changed lines.
- No SQL changes; `/dad` and `/lite` untouched.

## Session 8: Phase 4a — read-only investigation & RPC draft (no code/SQL changes)
- Reset `task_plan.md` to Phase 4 only (4a/4b/4c) with done-when criteria and process rules; status in_progress.
- Findings F42–F48 appended: `/investments` placement verified (only `InvestmentsPanel` today; `/reports` Act-3 taken by SpendingPace); InvestmentsPanel BarChart (:55-62) identified as replacement target; `investment_trend` semantics verified (opening rows included, voided filtered, no clamping → Oct '26 negative bar is a raw negative cumulative balance); `account_balances`/SnapshotStrip parity basis verified (no date filter in the view); schema enums confirmed (`type` + `subtype`, no `fd_rd`); future-dated-postings parity risk flagged.
- Provided user: (1) read-only Oct '26 running-balance query for the negative bar, (2) `net_worth_trajectory(p_months)` draft SQL in findings.md F47 — NOT created, NOT run.
- Open decisions D1–D5 logged (liabilities sign, FD bucket, range default, simulator savings default, migration path).
- No files under app/, components/, lib/, database/, supabase/ touched; `/dad` and `/lite` untouched. Awaiting user's query results and RPC review before any migration file is written.

## Session 9: Phase 4a decisions applied — migration drafted (not applied)
- Wrote `supabase/migrations/20261215_net_worth_trajectory.sql` per locked D1–D3 (fd_minor field, SnapshotStrip-matching buckets, positive-owed liabilities, 24-month default with leading-zero trim). Revoke/grant block mirrors reports_analytics.
- No app code touched; `dashboard_summary`, `database/database_schema.sql`, `/dad`, `/lite` untouched. F49 logged.
- Verification for owner: `select public.net_worth_trajectory(24);` after applying; parity checks against SnapshotStrip tiles pending user data run (incl. F46 future-dated postings check). Stopped for user review before Phase 4b.

## Session 10 — Phase 4b built (unverified)
- Owner applied `20261215_net_worth_trajectory.sql`; `net_worth_trajectory(24)` returns 16 months.
  2026-12 parity VERIFIED vs SnapshotStrip: nw 22,630,606 / liquid 19,784,020 / inv 2,846,586 /
  liab 0. 2025-08..2026-09 flat at 3,952,700 (Cash opening). 2026-10: investments −303,414 and
  liabilities 5,838,925 (pre-transfer state; clamped in chart, liabilities note shown).
- Built: `NetWorthPoint`/`NetWorthTrajectory` types; `components/reports/WealthTrajectory.tsx`
  (self-fetch rpc p_months=24, range 3M/6M/1Y/All default 6M or All if ≤6, stacked Areas +
  net-worth Line, FD series only when > 0, inv clamped for stack / raw in tooltip, allocation
  strip, skeleton/empty/error, "based on N months" note < 3); wired above accounts table in
  `/investments`; removed BarChart+series+recharts+formatINRCompact+tooltipStyle from
  InvestmentsPanel (kept table + investment_trend RPC).
- Checks: `npx tsc --noEmit` clean; lint exactly at baseline (23: 17 errors / 6 warnings) —
  one new exhaustive-deps warning fixed via useMemo on `all`.
- Status: awaiting owner browser check of /investments, then commit 4a + 4b (`Reports:` prefix).
- Phase 4b VERIFIED: owner browser-check of /investments passed; committed 4a+4b together as
  `Reports: Phase 4a/4b (net_worth_trajectory RPC & WealthTrajectory chart)`. task_plan.md 4b → [x] DONE.

## Session 11 — Phase 4c built (unverified)
- Built `components/reports/FutureSimulator.tsx` (frontend-only, no SQL/RPC changes; /dad, /lite untouched):
  - Seeds: start balance from `net_worth_trajectory(1)` latest month; monthly savings from
    trailing-3-complete-months avg net cash flow via `dashboard_summary` (SnapshotStrip range
    pattern), clamped ≥ 0, rounded to nearest ₹500, ₹25,000 fallback + "(editable)" helper note.
  - Controls: 1Y/3Y/5Y horizon (default 5Y); monthly savings input+slider (₹0–₹2,00,000, ₹1,000
    step); return 0–20% (default 10%, 0.5% step); inflation 0–12% (default 6%, 0.5% step);
    Nominal | Real toggle; implied annual contribution + total contributions line.
  - Outputs: "Illustration, not a forecast" badge; 3 KPI tiles (projected value / total
    contributed / estimated growth + % gain); ComposedChart emerald Area vs dashed slate
    Line, formatINRCompact Y ticks, dark tooltip with exact formatINR; one-line formula
    caption (balance × (1 + r/12) + monthly; Real deflates month m by (1 + inflation/12)^m).
- Wired below `<InvestmentsPanel>` in `app/investments/page.tsx` using a `space-y-6` wrapper
  (WealthTrajectory → InvestmentsPanel → FutureSimulator).
- Checks: `npx tsc --noEmit` clean; `npm run lint` = 23 problems (17 errors / 6 warnings) —
  exactly baseline, 0 problems in FutureSimulator.tsx or investments/page.tsx.
- Status: awaiting owner browser check of /investments before commit (`Reports: Phase 4c` prefix).

## Session 12 — Phase 4c verified + committed; Phase 4 complete
- Owner browser-check of /investments PASSED for FutureSimulator (Phase 4c).
- Marked `[x] DONE` in `task_plan.md` (4c + overall Phase 4) and `ROADMAP.md` (Phase 4 → [x] DONE).
- Staged `components/reports/FutureSimulator.tsx`, `app/investments/page.tsx`, `ROADMAP.md`;
  committed `Reports: Phase 4c (FutureSimulator)`.

## Session: /reports filter bar redesign (frontend-only)
- app/reports/page.tsx: summary bar tightened (py-2 px-3.5; chips left, Clear all + Change/Done right, Esc closes panel);
  old detached Period Card + ReportFilters block moved to directly under the summary bar (above PeriodKpiRow /
  "Selected period") and consolidated into one `.surface-panel p-4` 2-col card
  (lg:grid-cols-[minmax(0,1.45fr)_minmax(280px,1fr)]): w-fit segmented mode control + blue Year picker inline,
  pill presets (px-2.5 py-1 text-xs; labels 3M/12M/All), month grid grid-cols-4 sm:grid-cols-6 gap-1.5 py-1.5;
  right column (lg:border-l lg:border-slate-800/80 lg:pl-5) holds ReportFilters.
- components/ReportFilters.tsx: Card/CardTitle/"N active" badge/in-panel chips/long footnote removed; stacked
  compact dropdowns with recessed bg-slate-950/75 border-slate-700/80 trigger + panel; one-line muted note.
- Checks: npx tsc --noEmit clean; npm run lint = 23 problems (17 err / 6 warn), ≤ 23 baseline, 0 new issues
  (removed one pre-existing? no — ReportFilters now clean; all remaining page errors pre-existing set-state-in-effect).
- Status: [~] BUILT (unverified) — awaiting user browser check before commit. No SQL/schema touched; /dad, /lite untouched.

### /reports filter bar redesign — verified & committed
- User browser check PASSED (browser-confirmed): compact summary bar, unified two-column panel, blue Year picker, pill presets, recessed dropdowns.
- task status → `[x] DONE (browser-verified)`.
- Committed `UI: Compact /reports filter bar and unified two-column filter panel` staging only
  `app/reports/page.tsx` + `components/ReportFilters.tsx`. No SQL/schema changes; `/dad`, `/lite` untouched.

## Session: Excel (.xls/.xlsx) statement import — BUILT (unverified)
- User approved implementation (frontend-only; no SQL; /dad, /lite untouched).
- Installed `xlsx@0.20.3` via `npm install https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`
  (npm registry resolved only 0.18.5, so the tarball path was used per instructions);
  package.json:18 pins the tarball URL; `require('xlsx')` smoke-tested OK.
- lib/csv.ts: `parseBankCsv` refactored into `parseStatementRows(rows: string[][], fileName)`
  (format-agnostic core; Bank/ICICI-CC/template presets all run on string[][]), plus new
  `readStatementRows` (extension + PK/OLE2 magic-byte routing) and `readExcelRows`
  (dynamic `import('xlsx')`, arrayBuffer, first non-empty worksheet,
  sheet_to_json header:1/raw:false/defval:''/dateNF:'yyyy-mm-dd', String coercion + trim).
  CSV path (`file.text()` → `tokenizeCsv`) unchanged. `normalizeDate` gained an Excel serial
  fallback (5-digit 30000..70000 → 1899-12-30 epoch, UTC math). Header error now names the file.
- components/CsvImport.tsx: input `accept` widened (.csv,.xls,.xlsx + both MIME types);
  label → "Choose Bank or Card Statement (.csv, .xls, .xlsx)"; empty-result copy format-neutral.
  `onFile` routing already goes through `parseBankCsv` → unified.
- Verification: `npx tsc --noEmit` clean. `npm run lint` = 23 problems (17e/6w) — exactly the
  baseline; the lib/csv.ts:876 warning is the pre-existing `_rawIndex` unused-var (line-shifted);
  0 problems on changed lines.
- `git diff --stat`: components/CsvImport.tsx, lib/csv.ts, package.json, package-lock.json —
  4 files, +80/−8. task_plan.md reset to this single active phase.
- HARD STOP: awaiting owner browser verification with a real .xls bank statement and credit
  card statement before committing.

## Session addendum: CsvImport review-modal UI glitches (frontend-only)
1. Modal stacking: review modal now rendered via `createPortal(..., document.body)` guarded by
   `showStaging && typeof document !== 'undefined'`, wrapper raised `z-50` → `z-[60]` so the
   backdrop covers the sticky header (AppShell z-20/z-30) and mobile bottom nav (z-40).
   VERIFIED: AppShell.tsx:92 header z-20, :138 header z-30, :110/:181 bottom nav z-40.
2. Type select clip: added `min-w-[104px]` to the kind `<select>` (CsvImport.tsx ~1405) inside the
   w-28 Type column (th line 1313) so "Expense"/"Income"/"Transfer" never clip.
- Checks: `npx tsc --noEmit` clean; `npm run lint` = 23 problems (17e/6w) — exactly baseline,
  0 new on changed lines. `git diff --stat`: 4 files, +94/−18.
- HARD STOP: awaiting owner browser check (modal covers top bar; Type select unclipped) before commit.

## Session addendum: review-modal UX improvements (frontend-only)
1. Clickable transfer warning: amber <p> → <button> (cursor-pointer, hover underline/bg, tooltip
   "Click to show only unresolved transfers"); toggles `onlyUnresolvedTransfers`, clears
   `searchFilter` on activate, scrolls `tableWrapRef` to top. `visibleRows` filters by
   `_transferFlagged` when active (works in both Unique Merchants and All Rows views).
   Active pill "Showing unresolved transfers · Show all" beside the search input clears the filter.
   Auto-clear via setState-during-render when `unconfirmedTransferCount === 0`.
   Transfer dropdown unresolved highlight softened `border-amber-500` → `border-amber-500/70`.
2. Modal top clipping: overlay changed from `items-center ... p-3 sm:p-6` to
   `justify-center overflow-auto ... p-4`; inner card `max-h-[92dvh]` →
   `max-h-[calc(100vh-2rem)]` + `my-auto`, so the header is always fully reachable.
- Checks: `npx tsc --noEmit` clean; `npm run lint` = 23 problems (17e/6w) — exactly baseline,
  0 new. HARD STOP: awaiting owner browser check before committing.

## Session addendum: inline transfer attention cues (frontend-only)
1. Row tint: rows with `needTransferAcc` (`_transferFlagged`) get `bg-amber-500/[0.06]` on the <tr>
   in both view modes; the `border-amber-500/70` ring on the Transfer-To select is kept.
2. Inline callout: "⚠ Needs counterpart account" amber prompt rendered directly under the
   Category / Transfer To select when unresolved.
3. Auto-focus: `updateRowKind` schedules `setTimeout(() => transferSelRefs.current.get(uid)?.focus(), 0)`
   when the Type flips to Transfer (counterpart stays unconfirmed, `_transferChosen: false`);
   transfer selects register/unregister via a `Map` ref keyed by `_uid`.
4. Top amber warning + unresolved-transfers filter left untouched.
- Checks: `npx tsc --noEmit` clean; `npm run lint` = 23 problems (17e/6w) — exactly baseline, 0 new.
- HARD STOP: awaiting owner browser check before committing.

## Session closeout: Excel import + transfer UX committed
- Browser check PASSED by owner (modal stacking, Type select, unresolved-transfer filter/pill,
  row tint + ⚠ callout, auto-focus, .xls/.xlsx parsing).
- Committed `a36b195` — `Import: Add .xls/.xlsx statement support and transfer validation UX`
  (package.json, package-lock.json, lib/csv.ts, components/CsvImport.tsx; +163/−27).
- task_plan.md active phase marked `[x] DONE (a36b195)`.

## Session: GPay PDF payee enrichment (frontend-only)
1. Installed pdfjs-dist@6.5.438; created lib/gpayPdf.ts (dynamic import, coordinate-based
   line reconstruction, block parser for Paid to/Paid by/Self, Rs amounts, 12-digit rrn).
2. Wired "Enrich with GPay PDF" button + enrichWithGPayPdf into components/CsvImport.tsx
   review modal header; rrn-primary / date+amount+direction-fallback matching; payee-only
   mutation + uncategorised payee-rule re-match; status pill; cleared per new import.
- Checks: tsc clean; lint 23 (baseline); build OK — worker bundled at
  .next/static/media/pdf.worker.min.*.mjs.
- HARD STOP: awaiting owner browser verification (real ICICI .xls + GPay .pdf) before commit.

## GPay enrichment + transfer select fix — browser-verified, committed
- Owner browser check PASSED: GPay PDF payee enrichment works (real ICICI .xls + GPay .pdf),
  transfer counterpart select placeholder fix works; unresolved-transfer count drops on pick.
- Fixes this round: anchor-based two-pass parser on "UPI Transaction ID:" (payee strictly
  above anchor, accountLabel strictly below, unanchored payee match for the 3-column
  same-Y-line layout "01 Sep, 2026 Paid to X ₹…", time from the anchor line "08:36 AM");
  transfer <select> placeholder now renders whenever transfer_account_id is null/mixed.
- Checks: tsc clean, lint 23 (baseline), build OK.
- Commit: Import: Add client-side GPay PDF payee enrichment and transfer select fix.

## Session: Payee hover tooltip in review modal (frontend-only)
- Implemented in `components/CsvImport.tsx` ONLY (no SQL; /dad, /lite untouched):
  - `payeeTooltip` state `{ text; left; top; below } | null` added near `viewMode` state (~line 193).
  - Payee `<input>` (~line 1552 — the single input shared by Unique Merchants and All Rows views, one table over `visibleRows`): added `title={row.payee ?? ''}` native fallback, `onMouseEnter` (getBoundingClientRect; positions above, or below with `rect.bottom + 4` when `rect.top < 56`), `onMouseLeave` and `onFocus` clear it.
  - Table scroll wrapper (~line 1467): `onScroll` clears the tooltip.
  - Floating box rendered inside the existing `createPortal(..., document.body)` dialog overlay (~line 1853): `fixed z-[80] pointer-events-none`, dark surface styling per spec; `-translate-y-full` anchors it fully above the input.
- Checks: `npx tsc --noEmit` clean. `npm run lint` = 23 problems (17 errors / 6 warnings) — exactly baseline; CsvImport.tsx:272 `set-state-in-effect` is pre-existing (loadMeta effect, not a changed line). `npm run build` succeeds.
- `git diff --stat`: components/CsvImport.tsx, +37/−1.
- Status: `[~] BUILT (unverified)`. HARD STOP: awaiting owner browser check before commit.

## 2026-XX — Opening/Closing Balance Cross-Check (frontend-only)
- Implemented bidirectional cross-check in components/CsvImport.tsx: cases A–D classification, ledger-context fetch (loadLedgerCtx, degrades to null), Calibrate defaults from defaultCalibrateFor, pre-commit confirmation gate (Cancel / Review File vs Yes, Commit Rows), Older Data Notice + overlap pill + green/amber banners, Case C opening date = stmtStart − 1.
- tsc clean; lint back to baseline 23 problems (fixed one new no-unescaped-entities); build succeeds.
- Calibration "last import" finding: client-side gating (skippedRows / alreadyAtClosing), RPC itself fine — reported, not fixed.
- Status: [x] DONE — browser-verified by owner (cross-check caught the missing ₹93,602.00 row; opening balance protected; committed cleanly).
- Commit hash: `33b88d6` — `Import: Add bidirectional balance cross-check and backfill confirmation guard` (staged `components/CsvImport.tsx` + `ROADMAP.md`; planning docs gitignored per .gitignore:43-45).

## 2026-XX — Previously Deleted Record Memory (frontend-only)
- Schema check first (read-only): `uq_transactions_active_dedupe` is partial (database/database_schema.sql:1416), the RPC duplicate lookup filters `voided_at IS NULL` (:676), and voiding nulls `dedupe_hash` (:955) ⇒ re-importing a voided row is allowed. Reported to owner.
- Implemented in components/CsvImport.tsx: fingerprint mirror of `v_seq_key`, `classifyRowStatuses` (new/overlap/deleted), `csv_deleted:<accountId>` localStorage memory, `loadLedgerCtx` now reads voided rows, hide-overlaps toggle, rose deleted styling + Restore toggles, separate deleted banner/pill, deletion-aware balance cross-check, transfer validation excludes overlaps.
- Checks: `npx tsc --noEmit` clean. `npm run lint` = 24 problems (17 errors / 7 warnings) — no new issues on changed lines (only pre-existing `set-state-in-effect` at CsvImport.tsx:490). `npm run build` succeeds.
- `git diff --stat`: components/CsvImport.tsx, +380/−15.
- Status: `[~] BUILT (unverified)`. HARD STOP: awaiting owner browser check before commit.

## Browser-test feedback round 2 (frontend-only, all three fixed)
- [VERIFIED] Deleted memory deduped by fingerprint: `deletedTxns` now carries `fp`
  (`txn_date|amount_minor|ref_or_narr`, mirroring SQL `v_seq_key`); `deletionCheck`
  dedupes on `fp` and reports `{N} unique deleted record(s)` instead of raw voided rows.
  Wording fixed to "before this statement" vs "within the statement range" using
  `deletedBeforeStmt` / `deletedWithinStmt` split at `stmtStart`. Removed the duplicate
  inline explained banner inside the crossCheck block.
- [VERIFIED] Summary strip now shows `Effective Opening: ₹X` and `New Net: ₹Y` (new rows
  only) when `crossCheck.overlapCount > 0`; full-statement `Closing Bal` still shown, so
  Opening + New Net reconciles to the visible rows rather than all staged rows.
- [VERIFIED] Commit button counts real inserts: new `commitRowCount` memo (=
  `transferValidationRows.length`, i.e. `activeRows` minus `overlap`); label is
  `Commit N New Row(s)`, or `All rows already imported` at 0; `commitImport` guard and the
  disabled condition now use `commitRowCount === 0` too. Deleted the unused `statusOf`
  callback.
- Gates: `npx tsc --noEmit` clean; `npm run lint` = 23 problems (17 errors, 6 warnings) —
  better than the 24/18/6 baseline (removed the unused `statusOf` warning); only
  CsvImport.tsx issues are pre-existing `set-state-in-effect` at 492 and the pre-existing
  unused-destructuring warnings at 1591. `npm run build` succeeds.
- [x] Owner browser re-check PASSED: Effective Opening, New Net, overlap hiding,
  deleted-record highlighting and `Commit 3 New Row(s)` all verified.
- [x] Marked `[x] DONE` in task_plan.md and ROADMAP.md; committed
  `Import: Add overlap hiding, deleted-record memory, and effective opening balance`
  (components/CsvImport.tsx + ROADMAP.md; task_plan.md/progress.md/findings.md are gitignored).
- Hash: `2b582ad` (marked `[x] DONE (2b582ad)` in task_plan.md).

## Refactor audit (Phase 1, read-only)
- Audit complete: bundle (xlsx/pdfjs already lazy), reports waterfalls (none — all parallel),
  CsvImport structure mapped, lint baseline 23. Findings logged. Plan presented; awaiting approval.

## Session: React perf refactor — Items 5 + 6 (BUILT, unverified)
- Confirmed pre-state: branch `refactor-react-perf`, Items 1–4 present in the working tree
  (`components/csv-import/*`, `lib/csvImport{Match,Memory,RowStatus,Types}.ts`, `components/CsvImport.tsx` −1241 lines,
  `app/reports/page.tsx`). Items 1–4 NOT redone.
- Baseline re-confirmed before edits: `npm run lint` = 19 problems (13 errors, 6 warnings).
- Item 5 (`app/page.tsx`): static `CsvImport` import → `next/dynamic(() => import('@/components/CsvImport'), { ssr: false })`;
  added `importOpened` state and `<details onToggle>` that latches true on first open (never resets) so the chunk is only
  requested when the collapsed "Import bank CSV" section is opened and staged rows survive a close/reopen.
  `<summary>` label, `<details>` classes and the `mt-3` wrapper left byte-identical → no layout shift.
- Item 6 (`package.json`): grep VERIFIED zero `papaparse`/`Papa` usage in `app/`, `components/`, `lib/`
  (only AGENTS.md prose + generated repomix-output.xml); `npm uninstall papaparse @types/papaparse` →
  package.json −2 lines, package-lock.json −18 lines.
- Checks: `npx tsc --noEmit` clean; `npm run lint` = 19 problems (13 errors, 6 warnings) — exactly baseline, 0 new.
- `npm run build` succeeded. Initial chunk impact on `/` (from `.next/build-manifest.json` `pagesChunkGroupBootstrapParams["/page"]`):
  `3y705tc4v-41-.js` 16K, `2rv5jvl35qh22.js` 32K, `39_j1bdzreq0m.js` 224K, `34dnacv0-3khd.js` 160K + polyfill 112K.
  The CSV/xlsx chunk `1ideu8qzf8zrs.js` (472K, contains the `dateNF: 'yyyy-mm-dd'` code) is NOT in that group → deferred.
- No SQL/RPC changes; `/dad` and `/lite` untouched. `git diff --stat`: 5 files (app/page.tsx, app/reports/page.tsx,
  components/CsvImport.tsx, package.json, package-lock.json) + 162 / −1264, plus 6 new untracked files from Items 1–4.
- HARD STOP: awaiting owner browser regression check before marking `[x] DONE` and committing.
- 2026-07-17 (cont.) React perf Pass 1 VERIFIED & committed:
  - Owner browser regression check PASSED on `/` (lazy CsvImport, overlap/deleted banners, payee hover tooltip) and `/reports`.
  - task_plan.md: Pass 1 items 5 + 6 → `[x] DONE` (overall status `[x] DONE`).
  - Staged all tracked changes + new `components/csv-import/` and `lib/csvImport{Match,Memory,RowStatus,Types}.ts`.
  - Commit message: `Refactor: Split CsvImport, lazy-load importer, fix report effect lint, remove papaparse`.
  - No SQL/RPC changes; `/dad` and `/lite` untouched.

## Phase D — Reports dark-mode UI polish (design pass)
- Audited all /reports components + globals.css; charts = Recharts; scope excludes
  WealthTrajectory/FutureSimulator (only /investments imports them).
- Ran ui-ux-pro-max design-system search (Dark Mode OLED + chart/ux guideline checks).
- Saved `docs/DESIGN_MASTER.md`; appended proposal. STOPPED for owner approval — no code edited.

## Phase D — Reports dark-mode UI polish (implementation)
- Implemented all 6 approved items (styling/layout only; no query/RPC/calc/SQL changes):
  - Contrast: gray-500 captions → slate-400 (3.35:1 → 6.33:1 on #151d2e) across reports page,
    SpendingPace, SpendingBreakdown, ReportFilters, SnapshotStrip.
  - Charts: cursors unified #475569; tooltip containers unified slate-600/slate-800;
    SpendingBreakdown tooltipStyle #0f172a bg / #475569 border. All amounts keep tabular-nums.
  - KPI: value spacing tightened (mt-1 → mt-0.5); structure untouched.
  - Filter bar: select-all/Clear min-h-9 → min-h-10; Chip remove button h-7 → h-8.
  - Transaction controls: kind toggle / search / sort select / sort dir min-h-8 → min-h-10;
    search placeholder → placeholder:text-gray-400.
  - Empty/loading states normalized to slate-400 one-liners.
- Scope: FutureSimulator + WealthTrajectory untouched (/investments follow-up later).
- Verified: tsc clean; lint 19 problems (13E/6W) = baseline, 0 new; npm run build OK.
- HARD STOP: awaiting owner desktop + mobile browser review before commit.

## Phase E — SpendingBreakdown segmented strip + ranked bars + drill-down
- Created `components/reports/SpendingDonutBackup.tsx` (old PieChart/donut preserved, exported,
  not imported); added backup note comment in SpendingBreakdown.tsx.
- Rewrote SpendingBreakdown.tsx: Categories|Payees toggle, scoped total + count over segmented
  100% strip (hover→row highlight + tooltip, click=row action), full-width ranked bars, drill-down
  (1-category select → Payees mode; back button clears filter → Categories; payee click toggles
  searchQuery filter), amber uncategorised callout kept, bottom Top-payees strip hidden in Payees mode.
- app/reports/page.tsx: +2 props (`activePayee`, `onPayeeClick`) wiring searchQuery only.
- Verified: tsc clean; lint 19 problems (13E/6W) = baseline, 0 new; npm run build OK.
- HARD STOP: awaiting owner desktop + mobile browser review on /reports before commit.

## Phase E polish — txn count, min bar floor, CashflowCombo single-sided
- SpendingBreakdown: `scopedTxnCount` prop wired from page (`txns.length`); Payees label shows
  exact `N top payees + Other · K txns`, falls back to no-count claim when Other hides txns.
- SpendingBreakdown: min-w-[4px] floor on all non-zero horizontal bar fills.
- CashflowCombo: expenseOnly/incomeOnly detection → positive-only axis, Net/zero-series hidden,
  legend trimmed, `Expense trend`/`Income trend` badge, tooltip adapted; `Avg ₹X` label on the
  avg reference line; direct compact value labels when buckets <= 6 (top margin 24).
- Verified: tsc clean; lint 19 problems (13E/6W) = baseline (fixed transient react/display-name
  via named inner function); npm run build OK.
- HARD STOP: awaiting owner desktop + mobile review on /reports (unfiltered + Medicine filter).

## Phase E polish — CashflowCombo inverted series visibility (browser bug on Medicine)
- VERIFIED bug: Income/Expense conditions were inverted (`side !== 'income'` showed Income in
  expenseOnly, hiding Expense) → zero-only Income bars, collapsed ₹0–₹4 axis, Avg line off-chart.
- Fixed: Income bar/legend/tooltip row now `side !== 'expense'`; Expense bar/legend/tooltip row
  `side !== 'income'`. ReferenceLine `Avg expense` (`side !== 'income'`) was already correct.
- Verified: tsc clean; lint 19 problems (13E/6W) = baseline, 0 new; npm run build OK.
- HARD STOP: awaiting owner browser re-check on /reports (unfiltered + Medicine) before commit.

## Owner approval — all /reports phases DONE
- Browser re-check PASSED: Medicine Expense trend, full-height bars, Avg ₹X label, direct bar
  labels, unfiltered combo chart, SpendingBreakdown segmented bars + payee drill-down.
- task_plan.md: Phase D, Phase E, Phase E polish marked [x] DONE.
- Staged: 7 modified report files + docs/DESIGN_MASTER.md + components/reports/SpendingDonutBackup.tsx.
- Commit: `Reports: Segmented breakdown, payee drill-down, adaptive cashflow, and dark-mode polish`.
- Committed as e802710 (branch ui-reports-segmented-bars); phase headings annotated with the hash.

## Session: Dashboard (`/`) dark-mode polish — BUILT (unverified)
- Implemented items 1–4 in `app/page.tsx` + `components/AccountCards.tsx` only (styling/layout).
- Item 1 contrast: `qaFieldCls` placeholder → `placeholder:text-gray-400`; "for the selected
  period and account" caption → `text-slate-400`; `PostingAmounts` system tone → `text-slate-400`;
  AccountCards column note, tile subtitle, "owed" label, `CardInfo` body → `text-slate-400`;
  usage-bar track `bg-gray-700` → `bg-slate-600`. Shared `inputCls` untouched (no /lite, /dad edits).
- Item 2 tap targets: kind/search/sort/sort-dir `min-h-8` → `min-h-10`; quick-entry type toggle and
  header range pills + prev/next/Today `min-h-9`/`min-w-9` → `min-h-10`/`min-w-10`; pill wrappers →
  `border-gray-700 bg-gray-900 p-0.5` (parity with `app/reports/page.tsx:841-878`).
- Item 3 (owner's tweak): per-column container → `grid grid-cols-1 gap-3` (rows share one height) and
  tile → `flex h-full min-w-0 flex-col justify-between …` instead of a global min-height; `p-4`,
  `tabular`, `text-xl font-bold` amounts unchanged.
- Item 4: three empty/loading states → `text-slate-400` (Reports convention); `View previous period →`
  button kept; search `placeholder-gray-500` → `placeholder:text-gray-400`.
- Checks: `npx tsc --noEmit` clean; `npm run lint` = 19 problems (13 errors, 6 warnings) = exact
  baseline, 0 new, none on changed lines; `npm run build` succeeded (8 static routes).
- `git diff --stat`: 2 files, +27/−24.
- Status `[~] BUILT (unverified)`. HARD STOP: awaiting owner desktop + mobile browser review
  before committing `UI: Dashboard dark-mode polish`. No SQL/schema changes; `/dad`, `/lite` untouched.

## Session: Dashboard (`/`) dark-mode polish — VERIFIED & committed
- Owner browser check PASSED on `/` (desktop 1280/1440 + mobile 375px): account tile alignment,
  40px toolbar/header parity with `/reports`, contrast, and tabular ₹ amounts all confirmed good.
- `task_plan.md`: phase `[~] BUILT (unverified)` → `[x] DONE`; items 1–4 and Done-when updated.
- Staged `app/page.tsx`, `components/AccountCards.tsx` (+ planning docs force-added, they are
  listed in `.gitignore`) and committed `Dashboard: Dark-mode contrast, tile alignment, and toolbar parity`.
- No SQL/schema/RLS changes; `/dad`, `/lite`, `lib/money.ts` untouched.

## Session: `/investments` visual polish (WealthTrajectory + FutureSimulator) — BUILT (unverified)
- Phase 1 audit delivered and approved (D1: skip `/reports`; D2: do tooltip slate swap).
- WealthTrajectory.tsx (9 edits): tooltip → `border-slate-600 bg-slate-800`; `text-gray-500` →
  `text-slate-400` (empty state, zero-delta tone, 3 captions, allocation %); X/Y axis stroke
  `#9ca3af` → `#94a3b8`; Range buttons → `min-h-10` + `focus:ring-2 ring-blue-400/60`.
- FutureSimulator.tsx (11 edits): tooltip slate swap; `text-gray-500` → `text-slate-400` (KpiTile
  sub, Illustration badge, 3 captions); slider min/max labels `text-gray-600 text-[10px]` →
  `text-slate-400 text-[11px]` (both sliders); X/Y axis `#94a3b8`; Horizon + Nominal/Real buttons
  → `min-h-10` + focus ring; SeedRow + monthly sliders → `min-h-10`; number input → `min-h-10`.
- Untouched: all RPCs/queries (`investment_trend`), projection math, `trailing3Range()`, seed
  constants, `tabular`/`tabular-nums` on every ₹/% value, cursors (already `#475569`), `/dad`,
  `/lite`, `lib/*`, `globals.css`, `/reports` charts.
- Checks: `npx tsc --noEmit` clean; `npm run lint` = 19 problems (13 errors, 6 warnings) = exact
  baseline, 0 new issues; `npm run build` succeeded (8 static routes incl. `/investments`).
- Status `[~] BUILT (unverified)`. HARD STOP: awaiting owner desktop + mobile (375px) browser
  check on `/investments` before committing.

## Session: `/investments` visual polish — VERIFIED & committed
- Owner browser check PASSED on `/investments` (desktop + mobile 375px): contrast, slider labels,
  slate tooltips, axis ticks, and 40px controls all good; no mobile overflow.
- `task_plan.md`: phase items and status `[~] BUILT (unverified)` → `[x] DONE`.
- Staged `components/reports/WealthTrajectory.tsx`, `components/reports/FutureSimulator.tsx`
  (+ planning docs force-added) and committed
  `Investments: visual polish — contrast, chart parity, touch targets`.

## Session: CSV Import searchable combobox (CategoryCombobox) — BUILT (unverified)
- Created `components/CategoryCombobox.tsx` — zero new deps (React + Tailwind + createPortal):
  trigger button (aria-haspopup/expanded, opens on click/Enter/Space/ArrowDown, muted
  "Select category…" placeholder when null, focus:ring-2 ring-blue-400/60, min-h-10);
  portal popover to document.body at z-[70] (above the z-[60] CSV modal), positioned from
  getBoundingClientRect, width max(trigger, 220px), auto-flips upward near viewport bottom;
  auto-focused search input; case-insensitive filter with prefix-first then substring ranking;
  highlightedIndex resets to 0 on every query change (typing + Enter selects top match);
  ArrowUp/ArrowDown move highlight with scroll-into-view; Enter selects; Esc/Tab close +
  restore focus; hard-close on window/table-container scroll (scroll inside the popover's own
  option list does NOT close); outside-click close; "No matching category" slate-400 empty
  state; allowClear prop (default false — no synthetic "Uncategorised — none" since DB has a
  real Uncategorised category).
- Wired into `components/csv-import/StagingRowTable.tsx`: category `<select>` replaced by
  `<CategoryCombobox>`; same `onUpdateRowCategory(row._uid, id | null)` contract; kind
  filtering preserved; transfer select + `transferSelRefs` untouched; grouped-mode bulk
  propagation via `updateRowCategory` rule_key logic untouched (CsvImport.tsx not edited).
- Untouched as decided: `CsvImport.tsx`, `app/page.tsx` (Quick Entry), `EditTxnModal.tsx`,
  `lib/csv.ts`, RPCs/SQL, `/dad`, `/lite`.
- VERIFIED: `npx tsc --noEmit` clean; `npm run lint` = 19 problems (13 errors, 6 warnings),
  0 in changed files, 0 new issues; `npm run build` succeeded (all 8 routes prerendered).
- Status `[~] BUILT (unverified)`. HARD STOP: awaiting owner desktop + mobile browser check on
  CSV Import (open a CSV, verify search/Enter/scroll-close behaviour) before committing.

## Session: CSV Import searchable combobox — VERIFIED & committed
- Owner browser check PASSED on CSV Import (desktop + mobile): live filtering,
  type + Enter selection, bottom-row upward flip, scroll behavior, bulk
  propagation, and mobile fit all clean.
- `task_plan.md`: phase items 1–2 and status `[~] BUILT (unverified)` → `[x] DONE`.
- Staged `components/CategoryCombobox.tsx` (new), `components/csv-import/StagingRowTable.tsx`,
  plus planning docs force-added (`task_plan.md`, `progress.md`; they are gitignored)
  and committed `Components: searchable category combobox for CSV Import`.
- No SQL/schema/RLS changes; `CsvImport.tsx`, `app/page.tsx`, `EditTxnModal.tsx`,
  `/dad`, `/lite` untouched.

## Session: /import workspace restructure — BUILT (unverified)
- Completed CsvImport.tsx refactor: inline staging workspace (portal removed),
  triage tabs (review/new/merchants/all), HealthPill + health drawer, sticky
  top/bottom bars, success banner with View-on-Dashboard link, resetWorkspace,
  restoreAllDeleted. Created app/import/page.tsx (dynamic CsvImport, AppShell wide).
- app/page.tsx: details block → Link to /import; importOpened + dynamic import dropped.
- VERIFIED: `npx tsc --noEmit` clean; `npm run lint` = 19 problems (13 err / 6 warn),
  same as baseline, 0 on changed lines; `npm run build` succeeded, `/import` prerenders.
- Status `[~] BUILT (unverified)`. HARD STOP: owner desktop + mobile browser check
  required before committing.

## Session: /import UX fixes (browser round 1) — BUILT (unverified)
Owner browser testing of /import found 4 issues; all fixed (frontend-only):
1. Full desktop width: app/import/page.tsx `contentWidth="max-w-7xl"` → `"w-full"`
   (AppShell `wide` + px-6 kept) so the staging table uses the full viewport.
2. Rows no longer vanish when categorized: file load now defaults to the New tab
   (auto-selecting Needs Review removed; needsReviewCount still feeds the amber
   tab badge). New `touchedInReview` state (CsvImport.tsx:90) keeps rows the
   user just categorised/resolved visible in Needs Review with a green ✓
   (`_touchedReview` on ViewRow, rendered in StagingRowTable's Category cell);
   cleared on tab switch and on file reset / Reset.
3. Broken icon in Actions column: the 📝 emoji (rendered as a broken image in
   the owner's browser) replaced with inline SVG pencil icons in both note
   buttons of components/csv-import/StagingRowTable.tsx.
4. Reconciliation numbers: healthStatus now returns 'good' when
   `crossCheck.verified === true` (opening matches ledger), and healthLabel's
   good branch reads `✓ Balanced · Closing <INR>`. Sticky bottom bar shows
   `Effective Opening → Closing` + `New Net` (from deletionCheck) whenever
   overlaps exist, else the raw Net + Opening → Closing as before.
- VERIFIED: `npx tsc --noEmit` clean; `npm run lint` = 19 problems (13 err /
  6 warn), identical to baseline, 0 new issues on changed lines;
  `npm run build` succeeded (11/11 static pages, /import prerendered).
- Status `[~] BUILT (unverified)`. HARD STOP: owner desktop + mobile browser
  re-check required before committing.

## Session: /import workspace restructure + round-1 fixes — owner verification PASSED
- Owner browser re-check PASSED (desktop + mobile): full width, New default
  tab, amber Needs Review tab, touchedInReview green ✓, inline SVG pencil,
  emerald ✓ Balanced pill, Effective Opening → Closing + New Net bottom bar.
- `task_plan.md`: phase + round-1 fixes marked `[x] DONE`.
- Staged app/page.tsx, components/AppShell.tsx, components/CsvImport.tsx,
  components/csv-import/{ImportSummaryCard,StagingRowTable,StagingToolbar,
  types}.tsx/ts, new app/import/page.tsx + components/csv-import/HealthPill.tsx,
  planning docs force-added. Commit: `Import: Dedicated full-width /import
  workspace and triage fixes`.

## Session: Nav reorder + /import visual uplift — BUILT (unverified)
- components/AppShell.tsx: WIDE_TABS reordered Home → Import → Reports →
  Investments → Dad → Settings (BASE_TABS/TABS untouched); bottom nav keeps
  all 6 items with compact labels (text-[10px] sm:text-[11px], nowrap).
- /import UI uplift (styling only): ImportSummaryCard dropzone p-8 + dragging
  label + min-h-10 button + consolidated tips; StagingToolbar all controls
  min-h-10 + focus:ring-2 ring-blue-400/60 + truncating long pills;
  StagingSummaryBar KPI layout (label over tabular values); StagingBanners
  cross-check + deleted merged into one Reconciliation strip (conditions/copy
  unchanged); StagingRowTable Payee w-64, remarks cap removed, Amount
  hairline, action buttons min-h-8; HealthPill min-h-8 + focus ring; CsvImport
  sticky top/bottom bars tightened, bottom bar split into prominent count +
  muted balance caption.
- VERIFIED: `npx tsc --noEmit` clean; `npm run lint` = 19 problems (13 err /
  6 warn), ≤ 19 baseline, 0 new issues on changed lines; `npm run build`
  succeeded (9 static routes).
- task_plan.md: new active phase `[~] BUILT (unverified)`.
- HARD STOP: owner desktop + mobile browser review before committing.

## Session: Import Reference Panel — Phase 1 read-only audit (no app-code edits)
- Audit of `supabase/migrations/`, `database/database_schema.sql`, `components/CsvImport.tsx`, `components/csv-import/ImportSummaryCard.tsx` complete; findings F51-F53 appended to findings.md.
- Key result: `import_batches` exists with the needed columns (file_name, account_id, rows_committed, status, created_at) but NO function in the repo ever inserts into it → data-check query handed to user.
- Proposal: new `components/csv-import/ImportReferencePanel.tsx` + ~10-line wiring in CsvImport.tsx idle branch only. Staging branch untouched.
- HARD STOP: awaiting user approval + import_batches count result. No files under app/, components/, lib/, database/, supabase/ edited.

## Session: Import Reference Panel — BUILT (unverified), HARD STOP
- NEW `components/csv-import/ImportReferencePanel.tsx` (~200 lines, read-only):
  Account Freshness (per-account latest non-voided non-opening txn date via aliased
  `lp:postings!inner(account_id)` limit-1 queries, `formatINR` + `.tabular` balances,
  amber >14d stale, `aria-pressed` + blue focus ring, `min-h-11` buttons, click sets
  target `accountId`) + Last Imported Records (7 rows, `txn_date desc, created_at desc`,
  full `postings` embed for the category leg per reports/page.tsx:329/424-429 pattern,
  `Transfer` fallback, Category `hidden sm:table-cell`). `useToday()` for relative age.
  `animate-pulse` skeletons; slate-400 empty states. `.then()` in effects → no
  set-state-in-effect. Recent Imports (import_batches) block DROPPED per user decision 1.
- EDIT `components/CsvImport.tsx`: +1 import; idle branch wrapped (centered max-w-xl
  upload card preserved) + `<ImportReferencePanel accounts/categories/accountId/
  onAccountIdChange={setAccountId}/>` below. Staging branch byte-identical.
- Fixed during build: supabase `.order(..., { ascending: false })` (not `descending`);
  `CategoryRow` imported from `@/lib/types` (not csvImportTypes).
- Gates: `npx tsc --noEmit` clean; `npm run lint` 19 problems (13 err / 6 warn) =
  baseline, 0 new; `npm run build` succeeded (9 routes).
- task_plan.md: new active phase `[~] BUILT (unverified)`; nav phase demoted to prior.
- HARD STOP: awaiting owner desktop + mobile browser review before commit.

## Session: account-first idle flow — BUILT (unverified), HARD STOP
- ImportReferencePanel.tsx: added `onChooseFile`/`onFileSelect` props; active card now
  a wrapper div with the select `<button>` + inline "Import CSV / Excel" action row
  (non-nested buttons, drag-and-drop on the active card, emerald drag highlight);
  right panel gained a compact dashed dropzone strip ("Import statement into <name>"
  + Choose File + drag-over + 1-line auto-extract/GPay-PDF tip) above Last imported
  records. No target dropdown anywhere.
- CsvImport.tsx: removed centered max-w-xl upload card + ImportSummaryCard usage;
  idle branch = result banner + error Banner + failed-rows amber panel + panel grid
  at top + ONE hidden `<input ref={fileInputRef}>` feeding `onFile`; `onChooseFile`
  callback added; staging branch byte-identical; added `Banner` to ui import.
- Deleted components/csv-import/ImportSummaryCard.tsx (grep: 0 remaining refs).
- Gates: `npx tsc --noEmit` clean; `npm run lint` 19 problems (13 err / 6 warn) =
  baseline, 0 new; `npm run build` succeeded (9 static routes).
- task_plan.md: active phase rewritten (decision 4 recorded), ImportSummaryCard
  deletion `[x]`, phase `[~] BUILT (unverified)`.
- HARD STOP: owner desktop + mobile review; will commit together with the pending
  nav-reorder + /import polish once verified.

## Session: phases marked DONE + committed
- Owner browser review PASSED: desktop + mobile idle `/import` account-first flow,
  drag-and-drop, staging mode, sidebar nav order — all good.
- task_plan.md: active phase (ImportReferencePanel + account-first idle flow) →
  `[x] DONE`, checklist items flipped `[~]`→`[x]`; prior phase (nav reorder +
  /import visual uplift) → `[x] DONE`.
- Staged all modified files, new ImportReferencePanel.tsx, ImportSummaryCard.tsx
  deletion, and planning docs.
- Commit: `Import: Reorder nav, polish workspace, and add account-first reference flow`.

## Session: Live Investment Tracking — Step 1 read-only audit + plan (no code edits)
- Audited database/database_schema.sql, package.json, app/investments/page.tsx,
  components/reports/{WealthTrajectory,FutureSimulator}.tsx, components/
  {InvestmentsPanel,SnapshotStrip}.tsx, docs/DESIGN_MASTER.md, ROADMAP.md,
  lib/supabase.ts, lib/csv.ts, supabase/migrations/*. Findings F54–F58 appended.
- Key results: xlsx@0.20.3 SheetJS handles OLE2 .xls natively (xlrd quirk is
  Python-only; lib/csv.ts:598-600 read path proven); next.config.ts has no
  output:'export' so route handlers work, but repo has ZERO server-side Supabase
  auth (client anon key + RLS only) → /api route needs client-supplied JWT;
  /investments page does not compute net worth (SnapshotStrip/net_worth_trajectory
  do); Zerodha inclusion in account_balances needs a data check query.
- task_plan.md rewritten with the full 3-phase plan ([ ] TODO); 4 open decisions
  recorded (migration folder, portfolio identity, sign convention, price history).
- HARD STOP: Phase 1 blueprint presented; awaiting owner approval before any
  code or SQL. No files under app/, components/, lib/, database/, supabase/ edited.

## Session: Phase 1 BUILT (unverified) — schema + VR parser + upload/switcher
- Created supabase/migrations/20261220_investment_holdings.sql per owner's
  refinements: portfolio_owner NOT NULL; holdings unique
  (user_id, portfolio_owner, instrument_key) (no as-of date, so monthly
  re-upload upserts cleanly); symbol/category/price_source columns;
  transactions add demerger_in/demerger_out + dedup_hash unique
  (user_id, portfolio_owner, dedup_hash). Owner-all RLS on both tables.
- Created lib/investments/{types.ts, vrExcelParser.ts} — section-aware
  header-name column mapping (SGB shifted cols handled), Total/footnote rows
  skipped, Name:/As of captured, parseMoneyToMinor/parseDateToISO reused.
- Created components/investments/{PortfolioSwitcher, HoldingsUpload,
  HoldingsTable, PortfolioSection}.tsx; mounted <PortfolioSection /> in
  app/investments/page.tsx above the existing panels (untouched).
- Gates: npx tsc --noEmit clean; npm run lint 19 problems (13 err / 6 warn) —
  equal to the ≤19 gate, 0 issues on new files (fixed one set-state-in-effect
  via async-IIFE pattern); npm run build OK (all routes prerender).
- HARD STOP: awaiting owner to run the migration in Supabase SQL Editor and
  browser-test uploading Holdings Statement_ashokrao_18-Dec-2026.xls before
  commit. NOT committed; /dad, /lite, CSV import untouched.

## Session: Phase 1 bug fixes from owner browser test (parser + UI only)
- HoldingsUpload: warning list key now `${idx}-${w}` so duplicate warnings
  never collide (React key error fixed).
- vrExcelParser: (1) rejects Transaction History exports — probes top 15 rows
  of every sheet for "Transaction History" or Transaction Date+Transaction
  Type headers and throws the requested message (0 rows, Save blocked by
  HoldingsUpload's catch); (2) as-of regex now matches both "As of" and
  "as on" dates (HOLDINGS STATEMENT as on 18-Dec-2026 + section headers);
  (3) name-column matcher accepts "SGB Name".
- Gates: tsc clean; lint 19 (13 err / 6 warn) = baseline, 0 on
  components/investments + lib/investments; build OK. HARD STOP for owner
  re-test with Holdings Statement_ashokrao_18-Dec-2026.xls. No SQL changes.

## Session — VR Transaction History auto-detect (frontend-only, no SQL)
- types.ts: added VrTxnType, VrTxnRow, VrTxnStatement, VrParsedUpload union.
- vrExcelParser.ts: added unified parseVrFile auto-detect entry (replaces the
  Transaction-History throw); added isTxnHistory, parseHoldings,
  parseTxnHistory; kept parseVrHoldings/parseVrTransactionHistory wrappers.
  Txn parsing: both sheets, header-name mapping, txn_type map (demerger first),
  sign flip (buy −/sell +), '--'→null, DD-Mon-YY→ISO, FNV-1a dedup_hash with
  per-occurrence #idx for same-day partial fills.
- HoldingsUpload.tsx: rewritten to use parseVrFile; separate HoldingsPreview /
  TxnPreview branches; Save Transactions upserts investment_transactions on
  (user_id,portfolio_owner,dedup_hash), external_ref = folio ?? demat.
- PortfolioSection.tsx: owner discovery now unions investment_holdings +
  investment_transactions.
- Gates: tsc OK; lint 19 (13e/6w) baseline, 0 on investments files; build OK.

## Session — Phase 1 polish (UI-only)
- PortfolioSection.tsx: per-owner investment_transactions counts computed in
  loadOwners; pill next to PortfolioSwitcher "N transactions stored" for the
  selected scope (All = summed); counts passed to HoldingsTable.
- HoldingsTable.tsx: empty state now shows "N transactions stored for X. Upload
  a Value Research Holdings Statement (.xls) to see live holdings & P&L." when
  transactions exist but holdings are empty.
- HoldingsUpload.tsx: raw file input replaced with btn('primary') button
  "Upload VR Statement (.xls)" + sr-only input, focus:ring-2 ring-blue-400/60.
- Gates: tsc OK; lint 19 (13e/6w) baseline, 0 on components/investments; build OK.

## Phase 1 polish — asset-class cards + Transactions browse (frontend-only)
- Added `InvestmentTransactionRow` to `lib/investments/types.ts`
  (note: an earlier edit accidentally truncated `InvestmentHoldingRow`;
  body restored via append — tsc confirms).
- NEW `components/investments/AssetClassCards.tsx`: headline KPI strip
  (Invested / Market Value / Unrealised P&L with % / Dividends when >0) +
  per-class cards `grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3`,
  `.surface-panel`, `.tabular`, slate-400 captions. Holdings-kind cards:
  Invested / Market Value / Unrealised P&L (+₹/+%) / count / dividends.
  Txn-only cards: Net Invested `sum(-amount_minor)` over buy+sell,
  Bought/Sold caption, Dividends, Market Value "—" + upload hint.
  SGB card only when SGB rows exist. Returns null when no data.
- NEW `components/investments/TransactionsTable.tsx`: read-only owner-filtered
  browse; min-h-10 select filters (asset: All/MF/Stocks, type:
  All/Buy/Sell/Dividend/Other) + name/ISIN search; date-desc sort
  (tie → id desc); class badge + owner tag when 'all'; semantic type pills
  (buy red, sell/dividend emerald, other amber); Units/Price
  `hidden sm:table-cell`; "Show 50 more" pagination (PAGE_SIZE 50).
- `HoldingsTable.tsx` refactored to prop-driven (`rows` prop, no self-fetch);
  empty-state text unchanged (txnCounts-based).
- `PortfolioSection.tsx` rewritten: single `Promise.all` fetch of both tables
  feeds cards + tables; Holdings/Transactions segmented switcher
  (aria-pressed, counts, `viewChoice ?? autoView`, auto-Transactions when
  holdings=0 & txns>0, resets on owner change); static pill removed.
- Gates: `npx tsc --noEmit` OK; `npm run lint` 19 problems (13e/6w) baseline,
  0 on components/investments; `npm run build` OK.
- Status: [~] BUILT (unverified) — HARD STOP for owner browser check before commit.

## 2026-12-20 — UI/routing refactor: compact /investments + dedicated transactions page
- VERIFIED: AssetClassCards headline Invested now sums per-class totals
  (holdings purchase cost, else net-invested from buy/sell txns); Market Value
  & Unrealised P&L show muted slate-400 "—" when holdings.length === 0; grid
  is md:grid-cols-2 with lg:grid-cols-3 only for 3 cards; per-card
  "View {Class} transactions →" links (/investments/transactions?asset=…
  + &owner= preserved).
- VERIFIED: PortfolioSection — inline TransactionsTable + Holdings/Transactions
  toggle removed; "Transactions (N) →" secondary link (bg-gray-700, min-h-10,
  focus ring) beside PortfolioSwitcher, carries ?owner= when selected.
- VERIFIED: TransactionsTable gains `asset?: VrAssetClass` prop — hides the
  "All assets" dropdown and filters by the page-level tab when supplied.
- VERIFIED: NEW app/investments/transactions/page.tsx (AppShell wide, back
  link, Suspense-wrapped TransactionsBrowser) + NEW
  components/investments/TransactionsBrowser.tsx (PortfolioSwitcher +
  MF/Stocks/SGB asset tabs with counts, ?owner=/?asset= init, derived
  fallback, per-owner/asset remount key).
- Gates: `npx tsc --noEmit` OK; `npm run lint` 19 problems (13 err / 6 warn)
  baseline, 0 on investments files; `npm run build` OK — route
  `/investments/transactions` prerendered static (Suspense boundary works).
- Status: [~] BUILT (unverified) — HARD STOP for owner browser check.

## Session: VR upload UX — per-owner sync status strip (frontend-only, zero SQL)
- Discovered `HoldingsUpload.tsx` already implements multi-file selection
  (VERIFIED: `multiple` at :229, stacked preview, `Save All (N files)`,
  `registerOpen` hook at :68/:77, helper-hint text) — Item 2 was done.
- Implemented Item 1 in `components/investments/PortfolioSection.tsx`:
  - `openPickerRef` + stable `registerOpen` (useCallback) wired into
    HoldingsUpload; amber status pills trigger the hidden file picker.
  - Per-owner sync stats derived in-render (no state/effect): latest
    `holdings_as_of_date` + txn count/latest `txn_date` per owner; selected
    owner shows its own stats, `All` aggregates across all owners.
  - Two pills in a `role="group"` strip beside PortfolioSwitcher: emerald
    dot + `Holdings · 18 Dec 2026` / `History · N txns (last <date>)` when
    present; amber `Missing (click to upload)` button when absent (min-h-10,
    focus:ring-2 ring-blue-400/60, border-amber-500/50).
  - Locale-independent `fmtAsOf` (YYYY-MM-DD → "18 Dec 2026"); strip hidden
    while loading or on load error.
- Gates: `npx tsc --noEmit` clean; `npm run lint` = 19 problems (13 err /
  6 warn) — exact baseline, 0 on components/investments; `npm run build`
  OK (10 static routes).
- No SQL/schema changes; `/dad`, `/lite`, bank CSV import untouched.
- Status `[~] BUILT (unverified)`. HARD STOP: awaiting owner browser check
  before committing Phase 1.

## Session — VR upload UX cleanup (pre-Phase-1 commit)
- VERIFIED: Fixed 3 issues before Phase 1 commit:
  1. AssetClassCards.tsx — Portfolio summary Unrealised P&L / Return % now strictly from holdings
     (holdingsMarket − holdingsInvested); txn-only net-invested fallback never mixed in.
     Added `text-slate-400` note under Market Value: "Excl. <classes> — upload full Holdings Statement"
     when holdings exist but some classes are txn-only.
  2. lib/investments/vrExcelParser.ts — folio matcher restricted to `/\bfolio\b/i` and excludes
     headers containing portfolio/weight/% (both holdings and transaction header maps).
  3. HoldingsTable.tsx — removed redundant Total Invested/Market Value/Unrealised P&L totals bar
     (Portfolio summary + asset-class cards already show these).
- Gates: tsc TSC_OK; lint 19 problems (13 err / 6 warn) = baseline, 0 in components/investments;
  build OK. Status: [~] BUILT (unverified) — HARD STOP for owner browser check of /investments.

## Session — VR upload duplication tracking & prevention (frontend-only, zero SQL)
- VERIFIED (pre-existing, unchanged): intra-file transaction dedup already in
  lib/investments/vrExcelParser.ts — per-occurrence index (`seenBase` map,
  `dedup_hash = fnv1a(baseKey)#idx`) preserves same-day split fills and keeps
  re-uploads 100% idempotent.
- Changed:
  1. HoldingsUpload.tsx — at parse time each file is diffed vs saved rows:
     `diffTxns` paginates existing dedup_hash per portfolio_owner and partitions
     rows into newRows/duplicateCount; `diffHoldings` diffs by instrument_key
     (units, purchase_cost_minor, price_minor, holdings_as_of_date, folio,
     name, category) → new/updated/unchanged/removed. Preview badges:
     `X new` (emerald) + `Y duplicates skipped` (amber) for txns;
     `X new · Y updated · Z unchanged · W removed` for holdings.
  2. save() inserts ONLY newRows (upsert + ignoreDuplicates safety net) and
     upserts only new+updated holdings; deletes only `removed` keys
     (replaces the old not-in-all-keys delete). Done banner reports exact
     counts (e.g. "Transactions: 0 new, 612 duplicates skipped").
  3. Up-to-date handling: Save button disabled ("Already up to date") when
     every file has no changes; info banner shows per-file
     "Already up to date — all Y transactions already imported (0 new)" /
     "Already up to date — all Z holdings match saved data".
  4. vrExcelParser.ts — holdings intra-file duplicate rows now consolidated
     into ONE warning with a count (first occurrence kept).
- Gates: tsc TSC_OK; lint 19 problems (13 err / 6 warn) = baseline, 0 in
  components/investments; build OK. Status: [~] BUILT (unverified).
- HARD STOP: owner browser test — upload Holdings Statement
  "Holdings Statement_dattprasad_18-Dec-2026 (2).xls" twice and
  Transaction History All-time again; expect all-unchanged/0-new on 2nd upload.

## Session — HoldingsUpload Cancel + per-file dismiss (UI-only, zero SQL/parser)
- Added secondary Cancel button (btn('neutral'), min-h-10, focus:ring-2
  focus:ring-blue-400/60) beside Save/Save All in the review panel; cancels
  clear parsedList, error, done banners and reset the hidden file input so the
  same file can be re-picked. Disabled while busy (save in flight).
- Added per-file remove button (aria-label="Remove <filename>", ✕) on each
  preview list item when >1 file queued; drops just that file.
- Gates: tsc TSC_OK; lint 19 (13 err/6 warn) = baseline, 0 in HoldingsUpload;
  build OK. Status: [~] BUILT (unverified). HARD STOP for owner browser check.

## Session — All-sections VR parser + /investments/holdings (frontend/parser only, zero SQL)
- `lib/investments/vrExcelParser.ts`: replaced loose `sectionOf(joined)` with
  `sectionTitleOf(cells)` (col 0 only, anchored, "As of …" stripped) so Stocks &
  ETFs is no longer skipped/mis-keyed; `... Total` row now closes the section and
  the scan CONTINUES (no break) → MF + Stocks & ETFs + SGBs all parsed.
  `matchHeader` rewritten to normalised header keys (Stock/ETF Name, Quantity,
  Market Price, Invested Amount, Sub-Industry, ISIN). New `folioOf()` helper:
  standalone `\bfolio\b` (portfolio/weight/% excluded) + 'Not Applicable' /
  'Not Available' → null, applied to holdings and txn rows. Per-section total
  rows are summed across sections (grand-total ignored) instead of keeping only
  the last one; row-sum fallback kept.
- `PortfolioSection.tsx`: `<HoldingsTable />` removed (import + usage, plus the
  now-unused `txnCounts` state); toolbar gains `Holdings (N) →` →
  `/investments/holdings` carrying `?owner=`; PortfolioSwitcher rendered only
  when `owners.length > 1` (hidden, not deleted — reappears with 2 owners).
- `AssetClassCards.tsx`: Unrealised P&L/% strictly from holdings with BOTH
  `purchase_cost_minor` and `price_minor` + units (`pricedRows`); txn-only
  net-invested never subtracted; 0/unpriced → muted "—". Holdings-kind cards
  gain `View holdings (N) →` → `/investments/holdings?asset=<class>` beside
  `Transactions →` (owner preserved).
- NEW `app/investments/holdings/page.tsx` (AppShell wide, back link, `<Suspense>`),
  `components/investments/HoldingsBrowser.tsx` (asset tabs w/ counts, search on
  name/symbol/folio/ISIN/category, sort by Market Value / Unrealised P&L /
  Invested / Name, owner switcher hidden at 1 owner, `?owner=`/`?asset=`),
  `components/investments/HoldingsDetailTable.tsx` (`.tabular` table: Instrument,
  Units, Invested, Market Value, Unrealised P&L & %; market value only from
  price×units — no cost fallback; summary strip).
- Gates: `npx tsc --noEmit` clean; `npm run lint` 19 problems (13 err / 6 warn) =
  baseline, 0 new (2 transient unused-var warnings in HoldingsDetailTable fixed
  by rendering the invested/market summary); `npm run build` OK — 13 static routes
  incl. `/investments/holdings` prerendered.
- `git status`: modified `app/investments/page.tsx`, `progress.md`, `task_plan.md`;
  untracked `components/investments/`, `lib/investments/`, `app/investments/holdings/`,
  `app/investments/transactions/`, `supabase/migrations/20261220_investment_holdings.sql`.
- Status: `[~] BUILT (unverified)`. HARD STOP — owner must re-upload
  "Holdings Statement_dattprasad_18-Dec-2026 (2).xls" and confirm 35 holdings
  (2 MF + 33 Stocks & ETFs), then check /investments/holdings.

## Phase 1 verification (owner browser check) — MARKED DONE
- Owner confirmed in browser: all 35 holdings load (2 Mutual Funds + 33 Stocks &
  ETFs), `/investments/holdings` asset tabs + search/sort work, dedup detection
  still correct, Cancel still clears the panel.
- `task_plan.md` Phase 1 all items → `[x]`, status → `[x] DONE`; ROADMAP backlog
  "Investment tracking tables" line superseded by `investment_holdings` /
  `investment_transactions`.
- Committed: `Investments: Phase 1 — schema, VR holdings/transactions upload, dedup & holdings browser`.

## Phase 2 build — LIVE PRICE REFRESH + PENDING ZERODHA SYNC BRIDGE
- NEW `lib/investments/livePrices.ts`: AMFI NAV feed (both ISIN columns,
  alphanumeric ISINs, numeric/day-first date normalisation) + Yahoo quote via
  `v8/finance/chart` (browser UA, no crumb) with UTC+5:30 trading date;
  `mapLimit` concurrency 5, order preserved.
- NEW `lib/investments/nseSymbols.ts`: empty `ISIN_SYMBOL_OVERRIDES`,
  `isNseSymbol`, `symbolOverride`, `cleanStockName`.
- NEW `lib/investments/broker.ts`: `brokerAccounts()` — active accounts with
  `subtype='investment'` + /zerodha/i minus /bhishi/i, ALL ids (never LIMIT 1).
- NEW `app/api/holdings/refresh/route.ts`: bearer-JWT auth → per-request
  `createClient` (RLS on the caller) → AMFI for `mf`, ticker resolution
  (cached symbol → override → Yahoo search on ISIN → Yahoo search on cleaned
  name) + Yahoo quote for `stock`, SGBs skipped, writes ONLY to
  `investment_holdings` with `price_source` 'amfi'/'yahoo', never downgrades a
  newer snapshot, misses left untouched and reported in `unresolved[]`.
- NEW `components/investments/LivePricesButton.tsx`: posts the session JWT,
  reloads via `loadAll()`, summary banner (updated / unchanged / unresolved /
  new tickers / SGBs skipped), emerald/amber + `.tabular`, min-h-10 + focus ring.
- NEW `components/investments/PendingSyncBridge.tsx`: Total Investment Value =
  Live Holdings (priced MV) + Pending Zerodha Sync (signed broker-leg postings
  after the scoped owner's latest `holdings_as_of_date`), Show/Hide breakdown,
  excluded from P&L/XIRR, captions label the ledger tiles as cost-basis.
- PortfolioSection: Refresh Live Prices button in the toolbar; bridge mounted
  above `AssetClassCards`; cost-basis caption added.
- HoldingsBrowser/HoldingsDetailTable: inline `SymbolEditor` for stock rows with
  no resolved symbol → updates `investment_holdings.symbol` only.
- Gates: `npx tsc --noEmit` clean · `npm run lint` 19 problems (13 err / 6 warn)
  = baseline, 0 new · `npm run build` OK, 13 static routes + `ƒ /api/holdings/refresh`.
- Status: `[~] BUILT (unverified)`. HARD STOP — owner must click
  "Refresh Live Prices" on /investments and confirm 2 MF + 33 Stocks refresh
  cleanly (0 unresolved expected), then check the Pending Sync bridge, before
  committing `Investments: Phase 2 (…)`.

## Phase 2 fix round — symbol resolution + Yahoo hardening (VERIFIED)
- `lib/investments/nseSymbols.ts`: seeded `ISIN_SYMBOL_OVERRIDES` with the two verified
  rows (`INE024F01011 → SHILCTECH.NS`, `INE155A01022 → TMPV.NS`); widened `isNseSymbol`
  to accept `.BO`; added `stripLegalSuffix()` (drops Ltd/Limited/India/Corp/Corpn/
  Corporation/Inc) with the regex tightened to word boundaries.
- `lib/investments/livePrices.ts`: added `NSE_EQUITY_CSV_URL` (24h in-memory cache),
  RFC-4180-aware `splitCsvRow` + header-name-matched `parseEquityCsv` (ISIN → `SYMBOL.NS`),
  `fetchNseEquitySymbols()`; Yahoo requests moved behind `yahooGetJson()` (exported for
  tests) with `Origin`/`Referer` and a 3-plan retry ladder (query1 full, query2 full,
  query1 UA-less); `searchNseSymbol` prefers `.NS` and accepts `.BO`; `fetchYahooQuote`
  returns `{ quote, error }` instead of throwing, and its `asOf` is now derived from
  `meta.regularMarketTime` + 5.5h (fixes the `normaliseDate` null bug).
- `app/api/holdings/refresh/route.ts`: resolution order cached symbol → curated override →
  NSE master O(1) ISIN lookup → Yahoo search on ISIN → cleaned name → suffix-stripped name;
  one NSE CSV fetch per request (error reported once, not per holding); concurrency lowered
  to 4 for resolution/quotes (DB writes still 5); `patchById` + `touch()` so a symbol-only
  change persists in the same UPDATE; Yahoo diagnostics collected into `errors[]`.
- `components/investments/LivePricesButton.tsx`: local `Summary` banner with an amber tone
  (error → red, unresolved → amber, clean → emerald); unresolved names collapse to
  "Unresolved: N holdings …" behind a `Show list` / `Hide list` toggle when N > 3.
- Gates: `npx tsc --noEmit` clean · `npm run lint` 19 problems (13 err / 6 warn) = baseline,
  0 new · `npm run build` OK (14 routes, `ƒ /api/holdings/refresh`).
- Status: `[~] BUILT (unverified)`. HARD STOP again — owner must re-test
  "Refresh Live Prices" on /investments and confirm 2 MF + 33 Stocks & ETFs resolve
  (0 unresolved) before Phase 2 is committed.

## Phase 2 verification + counter fix (VERIFIED)
- Owner browser test PASSED: 0 unresolved, all 33 NSE tickers resolved & cached into
  `investment_holdings.symbol`, AMFI matched both mutual funds, Pending Zerodha Sync
  wired up and included in Total Investment Value.
- BUG FOUND (owner-reported): counters double-counted — a row whose ticker was newly
  resolved while the price matched its snapshot incremented BOTH `updated` and
  `unchanged` (`Updated 33 · unchanged 35` on 35 holdings).
  FIX (app/api/holdings/refresh/route.ts): removed the per-branch `unchanged += 1`
  counters; the write loop records successful ids in `writtenIds`, and a single tally
  loop puts every holding in exactly one bucket —
  `unresolved` (by instrument_key) first, then `updated` when its id is in
  `writtenIds` (price OR symbol changed and the UPDATE succeeded), else `unchanged`.
  `RefreshResult` doc comment now states the invariant.
- Gates after the fix: `npx tsc --noEmit` clean · `npm run lint` 19 problems
  (13 err / 6 warn) = baseline, 0 new · `npm run build` OK.
- Docs: task_plan.md Phase 2 → `[x] DONE`; ROADMAP.md backlog entry records Phase 2.
- Status: `[x] DONE` — commit `Investments: Phase 2 — live AMFI/NSE price refresh & pending Zerodha sync`.

## 2026-12-20 — Investments Phase 3 built (unverified)
- NEW `lib/investments/xirr.ts`: `xirrOf` (Newton-Raphson init 0.1, clamp
  [-0.9999, 20], 100 iters + bracketed bisection fallback, never NaN/Infinity),
  `xirrDisplayable`/`formatXirr` ('—' fallback)/`xirrTone` (pos/neg/muted),
  `pricedMarketMinor` (strict, mirrors pricedMarketOf), `aggregateXirrMinor`
  (all txns + one terminal flow of summed priced market value at latest
  price_as_of), `holdingsXirrBy` (per `${owner}|${instrument_key}`, null when
  unpriced / no txns / <7-day period), `holdingXirrKey`. No purchase_cost, no
  pending-sync cash in any flow.
- `components/investments/AssetClassCards.tsx`: Portfolio summary strip widened
  to `lg:grid-cols-5` with an XIRR (p.a.) KPI; per-class cards carry an
  `XirrRow` (holdings and txns variants); `useToday()` gates XIRR until mount.
- `components/investments/HoldingsBrowser.tsx`: transactions select widened to
  `portfolio_owner, instrument_key, txn_date, amount_minor, txn_type`; computes
  `holdingsXirrBy(...)` and passes `xirrBy` to the detail table.
- `components/investments/HoldingsDetailTable.tsx`: optional XIRR column
  (`hidden md:table-cell`, muted '—' fallback, tone colours), doc-comment note.
- `components/reports/FutureSimulator.tsx`: baseline state split into
  ledger/live starts; option-(b) formula `ledger − broker cash + priced live
  market + pending sync` via accounts + investment_holdings + account_balances
  + broker-leg postings after latest holdings_as_of_date (all broker ids, never
  LIMIT 1); segmented `Live Portfolio | Ledger Only` control (aria-pressed,
  min-h-10, focus ring), defaults to Live when computable, Live disabled when
  not; slate-400 caption in live mode. WealthTrajectory untouched.
- Zero SQL/migration changes (task_plan.md:271 honoured).
- Gates: `npx tsc --noEmit` clean · `npm run lint` 19 problems (13 err / 6 warn)
  = baseline, 0 new · `npm run build` OK.
- Status: `[~] BUILT (unverified)` — HARD STOP for owner browser check on
  /investments and /investments/holdings before `[x] DONE` + commit.
- Owner browser check PASSED: overall + per-class XIRR accurate; per-holding
  XIRR on /investments/holdings accurate; FutureSimulator Live Portfolio vs
  Ledger Only toggle accurate.
- Status: `[x] DONE` — commit `Investments: Phase 3 — live XIRR & FutureSimulator live portfolio baseline`.
  task_plan.md Phase 3 → `[x] DONE`; ROADMAP.md records Phase 3 + Investments
  feature complete (Phases 1–3).

## Session — WealthTrajectory coupled to Live Investments (frontend-only, zero SQL)
- EDIT `components/reports/WealthTrajectory.tsx` (+189/−14):
  1. Added `Live Portfolio | Ledger Only` segmented toggle in the header beside the
     3M/6M/1Y/All range group — mirrors FutureSimulator (`aria-pressed`, `min-h-10`,
     `focus:ring-2 ring-blue-400/60`); Live disabled + Ledger fallback when 0 priced
     holdings; defaults to Live when priced rows exist.
  2. Same effect (async-IIFE, `.then`-free) now also fetches `accounts`,
     `investment_holdings` (`pricedMarketMinor` gate), `investment_transactions`
     (buy/sell flows), broker-leg postings (all-time, for cumulative Zerodha balance
     per month-end) and pending sync (postings after latest `holdings_as_of_date`) —
     all FutureSimulator helpers (`brokerAccounts`, `pricedMarketMinor`).
  3. `liveMonths` memo: `nonBroker = investments_minor − zerodhaCumulative_m`;
     latest month `+ liveHoldingsMarketMinor + pendingSyncMinor`; prior months
     `max(0, holdings − netInvestedAfter)` back-anchor; net worth recomputed
     `(net_worth − investments) + liveInvestments`. Headline / delta / chart /
     allocation all derive from `activeMonths` (toggle-aware).
  4. Footer caption swaps: Live = "Current month uses live holdings + pending sync
     (excl. Zerodha ledger sink); prior months back-anchored from investment cash
     flows."; Ledger keeps the cost-basis caption.
- Zero SQL/migration changes; `/dad`, `/lite`, bank CSV import untouched.
- Gates: `npx tsc --noEmit` clean · `npm run lint` 19 problems (13 err / 6 warn)
  = baseline, 0 in WealthTrajectory.tsx · `npm run build` OK (14 routes).
- task_plan.md: new active phase `[~] BUILT (unverified)`.
- HARD STOP: owner browser check on /reports (toggle, headline, chart smoothness,
  allocation) before committing Phase 3.

## Session — Phase 3 final verification & consolidated commit
- Owner browser check PASSED: Live Investments XIRR, per-holding XIRR
  (/investments/holdings), coupled WealthTrajectory, and FutureSimulator
  `Live Portfolio | Ledger Only` toggles all accurate.
- Marked task_plan.md `[x] DONE` (WealthTrajectory coupling phase + Phase 3);
  ROADMAP.md milestone line updated → Investments live-tracking Phases 1–3 COMPLETE.
- Consolidated Phase 3 into ONE commit (amend of `1802366`, branch local-only,
  safe): WealthTrajectory.tsx + task_plan.md + progress.md added; message set to
  `Investments: Phase 3 — live XIRR & coupled Live Portfolio trajectory/simulator`.
- Working tree expected clean after commit.

## Session — Investments UI polish (frontend-only)
- New `components/investments/InvestmentsSubNav.tsx` (segmented Overview /
  Holdings (N) / Transactions (N), aria-current, ?owner= preserved); rendered in
  PortfolioSection, HoldingsBrowser, TransactionsBrowser. NOTE: placed inside
  TransactionsBrowser instead of transactions/page.tsx so real counts render
  (the page has no data); old Holdings/Transactions buttons + both
  "← Back to Investments" links removed.
- PortfolioSection toolbar compacted to a single row; both sync pills kept.
- AssetClassCards: asymmetric hero (Current Value primary + Invested muted;
  Unrealised P&L / XIRR / Dividends secondary) + slim h-2 allocation bar
  (MF emerald, Stocks blue, SGB amber) with .tabular legend.
- HoldingsDetailTable dual-line cells: Instrument+symbol/ISIN+category,
  Last Price+as-of (lg+), Invested+Avg (sm+), Current Value+units, % Weight +
  2px bar (md+), Unrealised P&L +% with XIRR p.a. line 2. HoldingsBrowser:
  `weight` sort option; default stays Market Value desc; totalMarket prop
  passed as the weight denominator.
- Gates: `npx tsc --noEmit` CLEAN · `npm run lint` 19 problems (13 err / 6 warn)
  = ≤19 target, 0 on any changed file · `npm run build` OK, 14 routes static.
- task_plan.md: Phase 4 added, `[~] BUILT (unverified)`.
- HARD STOP: owner browser check on /investments and /investments/holdings
  before committing.

## 2026-12-20 — Phase 4 follow-up: holdings declutter (Kite-style scan)
- HoldingsBrowser.tsx: dropped duplicate in-card `Investment Holdings`
  CardTitle (page header already labels it); added a 4-card KPI strip for the
  active asset tab — Invested, Current Value, Unrealised P&L (colored +
  tinted % pill), XIRR (`+…% p.a.` via formatXirr or `—`); added compact
  All | Gainers | Losers chips (rows lacking strict P&L excluded from
  G/L); single muted `Prices as of <latest price_as_of>` caption right of
  the toolbar; table now receives `ownersCount` instead of `totalMarket`.
- HoldingsDetailTable.tsx rewritten: owner tag only when ownersCount > 1;
  stock rows lead with cleaned ticker (.NS/.BO stripped) + muted 220px
  truncated name, sub-industry kept in title tooltip; MF rows name + muted
  category; `Set NSE ticker` subtle text trigger preserved; single-line
  .tabular numeric columns with progressive visibility (Qty sm · LTP/Invested
  md · Avg. cost lg · XIRR xl); P&L = colored amount + tinted % pill; XIRR in
  its own `XIRR p.a.` column (double-p.a. bug removed); weight-bar column
  dropped; py-3 rows, border-slate-800/70 hairlines, hover:bg-slate-800/40;
  sticky bg-gray-900 tfoot Total row recomputed from the filtered rows;
  mobile = 2 columns with stacked Cur. value + P&L, no horizontal overflow.
- Gates: `npx tsc --noEmit` CLEAN · `npm run lint` 19 problems = baseline,
  0 on HoldingsBrowser/HoldingsDetailTable · `npm run build` OK (14 routes).
- HARD STOP: owner browser check on /investments/holdings before commit.

## 2026-12-20 — Phase 4 VERIFIED + committed
- Owner browser check on `/investments` and `/investments/holdings` PASSED:
  decluttered holdings table, KPI strip, All/Gainers/Losers chips and sticky
  Total row all render clean.
- task_plan.md: Phase 4 marked `[x] DONE` (status line + HARD STOP checkbox).
- Commit: `Investments: Phase 4 — unified sub-nav, hero allocation bar &
  Kite-clean holdings table` staging components/investments/*, app/investments/*,
  progress.md, task_plan.md, and untracked components/investments/InvestmentsSubNav.tsx.

## Session: FutureSimulator 2-mode overhaul (2026-02-xx)
- VERIFIED: recharts Area supports tuple-returning dataKey for range areas
  (node_modules/recharts/types/cartesian/Area.d.ts:101-105) — Scenario Cone band
  needs zero new deps.
- REWROTE components/reports/FutureSimulator.tsx (478 → 759 lines):
  horizons 1Y/3Y/5Y/10Y/15Y default 10Y; chart-mode switcher (Wealth Anatomy
  stacked corpus/SIPs/gains + Scenario Cone bear/base/bull with translucent band);
  milestone ETA pill strip + dashed ReferenceLines (both modes); compounding
  inflection callout; per-mode summary strips; KPI tiles/toggles/sliders/effect
  preserved verbatim.
- Gates: `npx tsc --noEmit` exit 0; `npm run lint` 19 problems (13 err/6 warn,
  baseline match, 0 on FutureSimulator.tsx); `npm run build` OK.
- Status: [~] BUILT (unverified) — HARD STOP pending owner browser check on
  /investments before commit.
- VERIFIED by owner (browser): both Wealth Anatomy and Scenario Cone modes,
  milestone ETAs, and mobile layout pass on /investments. Owner authorized commit.

## Phase 5 — investigation (read-only)
- Reset task_plan.md to Phase 5 (Symmetric Family Aggregation + Home Cash
  Isolation Option A); FutureSimulator overhaul phase marked DONE in git (e94a6a3).
- Read: PortfolioSection, PortfolioSwitcher, InvestmentsSubNav, PendingSyncBridge,
  broker.ts, types.ts, app/investments/* pages; grepped HoldingsBrowser/
  TransactionsBrowser owner plumbing + FutureSimulator/WealthTrajectory baseline
  inputs. Recorded F70–F78 + O1–O4 in findings.md / task_plan.md.
- HARD STOP: awaiting owner re-supply of truncated items 3-4 and answers to
  O1–O4 before any app-code edit.

## Phase 5 Part 5A — owner scoping URL sync + owner-driven broker matching
- Built lib/investments/owners.ts: added `brokerOwnersForAccount(a)` (owner slugs
  matching an account's name, registry order) on top of the pre-existing file.
- components/investments/PortfolioSwitcher.tsx: `'all'` labelled via
  `ownerLabel` (Family); hidden when `owners.length <= 1`; kept min-h-10 +
  focus:ring-2 focus:ring-blue-400/60.
- URL sync `?owner=` (default 'all'): PortfolioSection (initial state from
  searchParams, `router.replace(..., { scroll: false })` preserving other params,
  `?owner=` dropped for 'all') + HoldingsBrowser + TransactionsBrowser.
  app/investments/page.tsx now mounts `<PortfolioSection />` inside `<Suspense>`
  (useSearchParams vs Next 16 static prerendering).
- Family XIRR: VERIFIED unchanged — `aggregateXirrMinor` builds ONE combined flow
  set (all scoped txns + single summed terminal live MV); never averaged per owner.
  Documented in PortfolioSection docblock.
- components/investments/PendingSyncBridge.tsx: matching now driven by owners.ts
  (`hasMappedBroker` / `brokerOwnersForAccount`) instead of broker.ts — hidden when
  the selected owner has `brokerPattern: null`; mapped individuals scope to their own
  broker accounts + own latest `holdings_as_of_date`; Family sums all mapped brokers
  with an added per-row Owner column. Title copy: "Pending Zerodha Sync" →
  "Pending Broker Sync". Zero SQL changes (accounts query unchanged).
- app/api/holdings/refresh/route.ts: SGB rows now counted explicitly as `unchanged`
  (bucket disjoint even if an SGB shares an instrument_key with an unresolved stock),
  never `unresolved` — removes the false amber banner path. Invariant
  updated + unchanged + unresolved.length === total still holds.
- Untouched as required: WealthTrajectory.tsx, FutureSimulator.tsx, app/page.tsx
  (Part 5B), /dad, /lite, CSV import.
- Gates: `npx tsc --noEmit` exit 0; `npm run lint` 19 problems (13 err/6 warn —
  baseline, 0 on any touched file); `npm run build` OK, 14 routes.
- Status: [~] BUILT (unverified) — HARD STOP pending owner browser check on
  /investments, /investments/holdings, /investments/transactions before commit.

## Phase 5 Part 5B — chart owner-scoping + Home cash isolation (Option A)
- components/reports/WealthTrajectory.tsx: now takes `{ owner = 'all' }: {
  owner?: ScopeOwner }`; effect deps `[owner]`. Family ('all'): all owners'
  live holdings + mapped-broker pending sync + main-ledger liquid cash &
  non-broker accounts (minus mapped broker sinks), back-anchored from all
  family investment_transactions (unchanged behaviour). Ledger-linked individual
  (hasMainLedger: true): that owner's holdings + their mapped broker pending
  sync + ledger liquid cash & non-broker accounts minus their broker sink,
  back-anchored from their own investment_transactions. Standalone
  (hasMainLedger: false): synthetic trajectory from the owner's OWN investment
  cash-flow months only (zero main-ledger cash), liveInputs = null, baseline
  'live'; Ledger Only toggle hidden (`BASELINES.filter(hasMainLedger || live)`);
  slate-400 caption "Portfolio trajectory for <Owner> — investment holdings &
  cash flows"; footer caption branches on hasMainLedger. Broker matching via
  owners.ts `matchesOwnerBroker` (never broker.ts brokerAccounts; /bhishi/i
  ignored; all matches, no LIMIT 1). Zero SQL.
- components/reports/FutureSimulator.tsx: same `{ owner }` prop + `[today,
  owner]` deps. ledgerStart from net_worth_trajectory(1) only when ledger-linked;
  family seed (dashboard_summary trailing-3-mo net cash flow, ₹500 rounding,
  ₹25,000 fallback) preserved verbatim for owner === 'all'. Individuals seed the
  monthly SIP from their OWN buy inflows over the trailing-3-complete-months
  window (fallback ₹25,000 ledger-linked / ₹10,000 standalone — new
  STANDALONE_FALLBACK_SEED_MINOR). liveStart = ledger-linked ? ledgerStart −
  brokerCash + liveMarket + pending : 0 + liveMarket + pending (standalone =
  ZERO main-ledger cash); standalone with no holdings rows starts at ₹0.
  Ledger Only toggle hidden for standalone; owner caption + dynamic seed
  fallback caption (`formatINR(seededMonthly)`) added. ALL existing features
  preserved: Wealth Anatomy stacked area, Scenario Cone, 1Y–15Y horizons,
  milestone ETAs, inflection pill, Nominal/Real toggle.
- app/investments/page.tsx: owner (`?owner=`, default 'all') read in
  `InvestmentsBody` (inside the existing Suspense) and threaded into
  `<WealthTrajectory owner>` and `<FutureSimulator owner>`; PortfolioSection
  unchanged (still reads/rewrites the same param); trend fetch unchanged.
- components/AccountCards.tsx (Home Option A): headline strip totals
  (Net worth / Assets / Cash & Bank / Investments (cost)) now EXCLUDE mapped
  broker transfer sinks (`matchesOwnerBroker(b, 'all')` — subtype 'investment'
  matching any owner's brokerPattern, /bhishi/i ignored). Per-account tiles and
  ledger reconciliation untouched. Added a subtle slate-400 caption below the
  strip: "Home shows cash & cashflow only. Live market portfolios … Investments"
  (link to /investments, blue-300, focus:ring-2 focus:ring-blue-400/60).
- Gates: `npx tsc --noEmit` exit 0; `npm run lint` 19 problems (13 err/6 warn —
  identical to baseline, 0 new); `npm run build` OK, 14 routes.
- Status: [~] BUILT (unverified) — HARD STOP pending owner browser check on
  /investments (Family + each individual owner) and Home before commit.

## Phase 6 — Part 6A of 2: Heading-Detected Upload Confirmation & Mismatch Guard
- Status: [~] BUILT (unverified) — HARD STOP; Part 6B NOT started.
- components/investments/HoldingsUpload.tsx (ONLY file changed; zero SQL, zero
  new packages):
  - Backward-compatible props: uncontrolled trigger button unchanged; added
    optional `existingOwners`, `externalOpen` (false→true edge opens the hidden
    picker via a prev-value ref, no setState in effect),
    `externalTargetOwner`, `onExternalClose`, `onImportSuccess(confirmedOwner)`.
  - New helpers: `ownerKey()` mirrors the parser's normalization (lowercase,
    alnum-only) so "Ashokrao" vs "ashokrao" never split; local `AmberBanner`
    (role=alert, amber-600/50 border, amber-950/40 bg, amber-200 text) because
    `components/ui` Banner has no amber kind and ui.tsx was left untouched.
  - `seedOwnerConfirmation()` runs inside `onPick` (NOT in an effect, so no new
    set-state-in-effect lint): prefers the clicked owner key, else the detected
    heading; case-insensitive match against `existingOwners` → "existing" mode,
    otherwise "new" mode with the text pre-filled from the detected owner.
  - Confirmation UI inside the review panel: `Detected "<Owner>" from file
    heading` caption (slate-400, gray-100 bold owner), radio group
    (role=group, aria-label "Target portfolio") — "Add to an existing
    portfolio" + `<select>` of `existingOwners`, or "Create a new portfolio" +
    editable input pre-filled with detectedOwner and a caption showing the
    normalized key (`.tabular`). min-h-10 rows, `inputCls` +
    `focus:ring-2 focus:ring-blue-400/60`, "Importing into <Owner>" caption.
  - Mismatch Guard: amber banner "File heading says '<DetectedOwner>', but you
    clicked Upload on '<TargetOwner>'." + 1-click "Switch target to
    <DetectedOwner>" (`switchTargetToDetected` → existing pick if known, else
    new-mode prefilled), with "Keep the manual choice below if this is
    intentional." Second amber banner when a Holdings + Transactions pair has
    disagreeing headings (lists each file's heading); import blocked until an
    explicit confirm (`needsExplicitConfirm` = disagreeing headings or unknown
    heading; `canSave` gates the Save button, label becomes "Confirm portfolio
    to save" when no owner is chosen).
  - Write path: each parsed statement is re-keyed to the CONFIRMED owner
    (`portfolio_owner: confirmedOwner`) and re-diffed against that owner before
    writing, so `dedup_hash` and the `user_id,portfolio_owner,...` conflict keys
    land in the confirmed portfolio; removed-position deletes also use it.
    Success banner names the target; `onSaved()` + `onImportSuccess?.(owner)` +
    `onExternalClose?.()`; `cancel()` also resets confirmation and closes.
- Gates: `npx tsc --noEmit` exit 0; `npm run lint` 19 problems (13 err / 6 warn
  — identical to baseline, 0 new, no HoldingsUpload entries); `npm run build`
  OK, 14 routes. `git status`: only HoldingsUpload.tsx + task_plan.md +
  progress.md changed this session (Phase 5 edits remain uncommitted from the
  prior HARD STOP).
- Pending: owner browser verification → `[x] DONE` → commit on authorize.

## Session — Phase 6, Part 6B of 2: Family Portfolio Cards on /investments Overview
- Zero SQL/schema changes, zero new npm packages; nothing in `/dad`, `/lite`,
  `WealthTrajectory.tsx`, `FutureSimulator.tsx` or bank CSV import touched.
- NEW `components/investments/FamilyAccountCards.tsx`:
  - Responsive grid (`grid-cols-1 md:grid-cols-2 lg:grid-cols-3`).
  - `Family` card rendered only when `owners.length > 1`: combined Market
    Value, Unrealised P&L % pill, combined XIRR (one `aggregateXirrMinor` over
    all rows), holdings count, compact sync line. Selects scope `'all'`.
  - One card per `portfolio_owner` (slug order from the parent): `ownerLabel`
    name, active highlight `border-blue-500/70 bg-blue-500/5` + a text
    "Selected" chip (never colour-alone), Market Value `.tabular`, Unrealised
    P&L % pill, XIRR p.a., compact sync line
    `Holdings · 20 Dec · History · 612 txns` (amber "Missing" text, not colour
    alone), and a dedicated `Upload .xls` button that calls
    `e.stopPropagation()` + `onUploadForOwner(owner)`.
  - Dashed `+ Add Portfolio` card (`border-dashed border-slate-700
    hover:border-slate-500`) → `onAddPortfolio()` (opens with
    `externalTargetOwner = null`, zero empty DB records).
  - Metric convention mirrors `AssetClassCards`: Market Value = priced when both
    price+units exist else cost; Unrealised P&L % strictly from holdings with
    BOTH cost and a priced value; per-scope XIRR via `aggregateXirrMinor`
    (never an average). `useToday()` null on first render → XIRR shows "—".
  - Cards are keyboard-operable (`role="button"`, `tabIndex={0}`, Enter/Space,
    `aria-pressed`), `min-h-10` touch targets, `focus:ring-2 focus:ring-blue-400/60`;
    card chrome uses the DESIGN_MASTER §4 card pattern (`rounded-2xl border
    border-slate-700/80 bg-slate-900/80`) because `.surface-panel` is an
    UNLAYERED CSS rule whose `border`/`background-color` shorthand outranks
    Tailwind utility border/bg classes, so the required `border-blue-500/70
    bg-blue-500/5` active state would not render on it.
- `components/investments/PortfolioSection.tsx`:
  - Renders `FamilyAccountCards` right below `InvestmentsSubNav`; the plain
    `PortfolioSwitcher` row was removed from Overview and its import dropped
    (PortfolioSwitcher is untouched and still used on /holdings + /transactions).
  - The single existing `HoldingsUpload` instance now receives `existingOwners`,
    `externalOpen`, `externalTargetOwner`, `onExternalClose`, `onImportSuccess`
    (its uncontrolled toolbar trigger keeps working via `registerOpen`).
  - `openUpload(target)`: sets `fromAddRef` (target === null = "+ Add Portfolio"),
    sets `uploadTarget`, then false → true edge via `setTimeout(..., 0)` in the
    click handler (NOT an effect, so no new set-state-in-effect lint) so repeated
    clicks always reopen the picker.
  - `handleImportSuccess(confirmedOwner)`: refreshes via `loadAll()` and, when
    the flow came from "+ Add Portfolio", auto-selects the new owner
    (`setOwner`, which also rewrites `?owner=`); `closeUpload` resets target/open.
- Gates: `npx tsc --noEmit` exit 0; `npm run lint` 19 problems (13 err / 6 warn —
  identical to the 19 baseline, 0 new, no FamilyAccountCards/PortfolioSection
  entries); `npm run build` OK, 14 routes.
- HARD STOP: awaiting the owner's browser verification before committing Phase 6.

## Session — parser fix: non-cash corporate actions with no Amount
- File: `lib/investments/vrExcelParser.ts` (the repo has no `vrParser.ts`; the
  Transaction History parser lives here). Zero SQL changes, zero UI changes.
- In `parseTxnHistory`, rows whose `txnType` is `bonus` or `split` (the two
  non-cash corporate-action types the parser emits) no longer get skipped when
  the Amount cell is blank/`'--'`: `nonCash = txnType === 'bonus' || txnType === 'split'`,
  the `Missing amount for: ...` warning only fires for cash types, and
  `amount_minor = amountRaw === null ? 0 : -amountRaw`.
- Non-empty amounts are preserved unchanged (e.g. `City Union Bank Ltd. 12-Jun-26`
  Bonus at `-64.2` still becomes `-(-64.2)` = `+64.2` under the existing sign rule).
- `txnTypeOf` left untouched: a bare "Merger" text still maps to `null` and is
  skipped as "Unmapped transaction type" — unchanged behaviour, flagged not changed.
- Gates: `npx tsc --noEmit` exit 0 (first attempt failed with TS18047 'amountRaw'
  possibly null at the sign-normalisation line, fixed in the same edit);
  `npm run lint` 19 problems (13 err / 6 warn = baseline, no vrExcelParser hits);
  `npm run build` OK, 14 routes.

## Session — Phase 6 browser verification + commit
- User reported the browser check PASSED for: Family Portfolio Cards (Part 6B),
  heading-detected upload confirmation (Part 6A), the mismatch guard (amber +
  Switch, import blocked), and the zero-cash Bonus/Split parser fix.
- `task_plan.md`: Phase 6 (Parts 6A + 6B + parser fix) → `[x] DONE`.
- Commit: `Investments: Phase 6 — family portfolio cards, heading-verified
  upload & zero-cash corporate actions` — staged `components/investments/*`
  (HoldingsUpload, PortfolioSection, new FamilyAccountCards, PortfolioSwitcher,
  HoldingsBrowser, TransactionsBrowser, PendingSyncBridge), `lib/investments/*`
  (new owners.ts + vrExcelParser.ts parser fix), `task_plan.md`, `progress.md`.
- Left uncommitted on purpose (Phase 5 scope, not in the requested file list):
  `app/investments/page.tsx`, `components/AccountCards.tsx`,
  `app/api/holdings/refresh/route.ts`, `components/reports/WealthTrajectory.tsx`,
  `components/reports/FutureSimulator.tsx` — pending an explicit authorization.

## Session — Phase 7, Part 7A: NPS Backend & Parsers (BUILT, unverified)
- Migration `supabase/migrations/20261227_add_nps_asset_class.sql` (additive,
  idempotent): constraint names resolved from `pg_catalog`
  (`pg_get_constraintdef(oid) ilike '%asset_class%'` / `'%price_source%'`), then
  re-added — `investment_holdings.asset_class in ('mf','stock','sgb','nps')`,
  `investment_transactions.asset_class` likewise, `investment_holdings.price_source
  in ('vr_snapshot','amfi','yahoo','npsnav')`. `txn_type` NOT widened (billing →
  `'expense'`). NOT yet run against the deployed DB.
- `lib/investments/types.ts`: `VrAssetClass` += `'nps'`; `NpsSchemeLetter`;
  optional `price_as_of` on `VrHoldingsRow`; optional `pran` on
  `VrHoldingsStatement`; CRA/plan types added (`NpsCraStatement`, `NpsCraTxnRow`,
  `NpsCraSchemeSummary`, `NpsCraTxnType`, `NpsCraRowKind`, `NpsHoldingLike`,
  `NpsSchemePlan`).
- Kept `tsc` green without refactoring Part 7B UI: added `nps: 'NPS'` to
  `CLASS_LABEL` (AssetClassCards, HoldingsTable, HoldingsUpload), `TAB_LABEL`
  (HoldingsBrowser, TransactionsBrowser), `nps: 'bg-purple-400'` to
  `SEGMENT_COLOR`. The `CLASSES`/`TAB_ORDER`/`CLASS_ORDER` lists still omit
  `'nps'` — intentionally deferred to Part 7B.
- `lib/investments/vrExcelParser.ts`: NPS section detection, exported `pranOf()`
  + private `pranLineOf()`, `ColMap.schemeId`/`pran` (+ `EMPTY_COL = -1`),
  `matchHeader` maps `schemeid|schemecode|pfrdaschemeid`, `pran|permanentretirement*`,
  `totalreturn*` → pnl; NPS rows get `instrument_key` = Scheme ID uppercase else
  `nps:<NAME>`, `symbol` = Scheme ID, `folio` = PRAN (digits only), and
  `price_as_of` only for NPS. `fnv1a` exported. `HoldingsUpload.tsx:312`
  (sole `parseVrFile` consumer) untouched and still compiles.
- New `lib/investments/npsCsvParser.ts` (no new deps — hand-rolled RFC4180
  `splitCsvLine`): detects `NPS Transaction Statement`, extracts raw
  `detectedOwner`, digits-only `pran` (CRA apostrophe stripped), `as_of_date`
  (NAV-as-on, fallback statement generation date), scheme-wise summaries and
  transactions (`By Contribution` → `'buy'`, `Billing` → `'expense'`, balance rows
  skipped, outflow = negative). Plus `matchNpsHolding` (scheme code → scheme letter
  → normalized name), `pranMatches`, `planNpsUpdates` (dedup by `dedup_hash`),
  `schemeMatchesTransaction`, `normScheme`.
- `lib/investments/livePrices.ts`: `NPS_NAV_URL`, `NpsNav`, `NpsNavIndex`,
  `normalizeSchemeName`, `parseNpsNavJson`, `fetchNpsLatestNav`.
- `app/api/holdings/refresh/route.ts`: NPS block added — one `npsnav.in` fetch per
  request, match on `symbol` then normalized name, writes `price_minor`
  (decimal NAV → paise) + `price_as_of` + `price_source: 'npsnav'`, resolves and
  persists the scheme code, keeps the "never downgrade a newer snapshot" guard,
  pushes one concise `NPS: …` error on upstream failure; `priceAsOf` gained `nps`;
  `PendingWrite.price_source` widened to `'npsnav'`. SGBs unchanged/skipped.
- Verification: VERIFIED live feed `https://npsnav.in/api/latest` → HTTP 200,
  303 entries, e.g. `SM008001 … NAV "56.6487" … "18-12-2026"`.
  VERIFIED parser smoke run (temporary `tmp/` harness on synthetic CRA CSV + NAV
  JSON, deleted afterwards): owner `Ramesh Kumar`, PRAN `987654321012`,
  as-on `2026-12-18`, summaries E/`SM008001` (units 1234.5678, NAV 5664 minor,
  MV 6989700) and C/`SM008002`; transactions `2026-01-10 buy −1000000`,
  `2026-02-10 buy −2500000`, `2026-03-31 expense −12000`, 0 warnings; matching
  hit `SM008001`/`SM008002` with `pran_matched: true`; dedup split
  `new 2500000` vs `duplicate 1000000 (1)`; NAV index keyed by
  `SM008001`/`SM008002` with `asOf 2026-12-18` and a bad-NAV row skipped.
  Also VERIFIED: summary scheme names now come from the labelled column instead
  of the whole row text (fixed during the smoke run).
- Gates: `npx tsc --noEmit` exit 0; `npm run lint` 19 problems (13 errors / 6
  warnings = the baseline, 0 new — one transient `prefer-const` on `npsAsOf`
  was fixed by assigning `npsAsOf = index.asOf`); `npm run build` OK, 14 routes.
- NOT browser-tested (no NPS holding exists in the DB yet). `task_plan.md`
  Phase 7A → `[~] BUILT (unverified)`. HARD STOP before Part 7B.
- User action required: run `supabase/migrations/20261227_add_nps_asset_class.sql`
  in the Supabase SQL Editor, then the read-only `pg_constraint` check.

## 2026-12-27 Phase 7A recovery session (fresh session, read-only check)
- git status -s confirms all Phase 7A work from the prior session is intact:
  migration `20261227_add_nps_asset_class.sql` (untracked), `types.ts`,
  `vrExcelParser.ts` (NPS section parsing, asset_class:'nps', symbol=Scheme ID,
  PRAN in folio), `npsCsvParser.ts` (untracked, complete). No edits made.
- Gate: `npx tsc --noEmit` exit 0. DB migration still NOT run by user. STOP.

## 2026-12-27 Phase 7A gate session (fresh session, Part 2 verification)
- VERIFIED: `app/api/holdings/refresh/route.ts` already contains the complete NPS
  block — single `fetchNpsLatestNav()` (one `https://npsnav.in/api/latest` request),
  match on `symbol` PFRDA Scheme ID then `normalizeSchemeName(name)` fallback,
  writes `price_minor`/`price_as_of`/`price_source: 'npsnav'`, persists resolved
  scheme code, never-downgrade time guard, one concise `NPS: …` error on upstream
  failure; SGBs counted `unchanged` + `skipped`. No edits were needed this session.
- Gates: `npx tsc --noEmit` exit 0; `npm run lint` 19 problems (13 err / 6 warn =
  baseline, 0 new, 0 in route.ts); `npm run build` OK, 13+ routes incl.
  `/api/holdings/refresh`.
- `task_plan.md` Phase 7A remains `[~] BUILT (unverified)` — DB migration
  `20261227_add_nps_asset_class.sql` still NOT run by user. HARD STOP before
  Part 7B (UI).

## Session: Phase 7B-1 (Part A of 2) — NPS import logic + asset-class-scoped delete

### Actions
- Created `lib/investments/npsImport.ts` (216 lines): `importNpsStatement(db, parsedNps, confirmedOwner)`
  — dedups by saved `dedup_hash` (paginated), inserts only new NPS txns
  (upsert ignoreDuplicates safety net), then updates matched `nps` holdings
  (units/price_minor/price_as_of/price_source 'vr_snapshot'; purchase_cost +=
  only NEW attributed buy contributions via `planNpsUpdates`) or inserts
  unmatched schemes from `schemeSummaries` with total new contribution
  apportioned by market-value weight. Returns `{ holdingsUpdated,
  txnsInserted, txnsSkipped }`.
- `components/investments/HoldingsUpload.tsx` `saveHoldings` stale delete now
  scoped with `.in('asset_class', uploadedAssetClasses)` (1 small edit), so
  NPS-only uploads never delete mf/stock/sgb rows and vice versa.
- Zero SQL/schema changes, zero new packages. `/dad`, `/lite`,
  WealthTrajectory, FutureSimulator, bank CSV import untouched.
- `.csv` UI wiring NOT done (Part 7B-1b).

### Test Results
| Test | Expected | Actual | Status |
|------|----------|--------|--------|
| npx tsc --noEmit | exit 0 | exit 0 (TSC_CLEAN) | PASS |

### Next
- HARD STOP. Part 7B-1b (wire `.csv` UI into HoldingsUpload) awaits user "go".

## Session: Phase 7B-1 (Part B of 2) — .csv UI wiring in HoldingsUpload

### Actions (components/investments/HoldingsUpload.tsx ONLY, 5 edit calls)
- File input `accept=".xls,.xlsx,.csv"`; button label `Upload Statements (.xls, .csv)`;
  helper text now mentions the Protean CRA NPS Transaction Statement (.csv).
- `onPick`: files named `*.csv` are read as text, gated by `isNpsCraCsv`, parsed with
  `parseNpsCraCsvText(text, f.name)` into a new `NpsEntry[]` (`npsList` state); a .csv
  without a PRAN fails with a clear message. Non-CSV files still go through `parseVrFile`.
- Owner seeding: `seedOwnerConfirmation(names: string[])` now takes raw owner names from
  BOTH parsers and resolves them via a new module-level `matchOwnerKey(known, key)`
  (exact key first, then >=4-char prefix match in either direction), so
  `DATTPRASAD ASHOKRAO SALUNKE` → existing `dattprasad` with no duplicate card.
- Mismatch guard: `parsedOwnerKeys` now includes NPS `detectedOwner` and each key is
  passed through `matchOwnerKey` before comparison; `switchTargetToDetected` reuses it.
- `hasFiles`/`fileCount` replace `parsedList.length` for the review panel gate, "N files
  ready", the Save/Save-All labels and `needsExplicitConfirm`.
- `save()`: loops `npsList` through `importNpsStatement(db, entry.parsed, owner)` and
  adds an "NPS: N holdings updated, N new, N duplicates skipped" summary part; then
  clears `npsList` too (also on `cancel`). `removeNpsAt` added for multi-file removal.
- New concise `NpsPreview` (Subscriber, PRAN, Schemes, Transactions + reused `Warnings`);
  NPS files listed in the review list; Confirm-the-portfolio copy says
  "from the CRA statement Subscriber Name" for NPS-only uploads.
- Zero SQL/schema changes, zero new packages, no edits to `/dad`, `/lite`, bank CSV import.

### Test Results
| Test | Expected | Actual | Status |
|------|----------|--------|--------|
| npx tsc --noEmit | exit 0 | exit 0 | PASS |
| npm run lint | <=19 total, 0 in HoldingsUpload.tsx / npsImport.ts | 19 problems, none in either file | PASS |
| Browser (CSV upload) | preview + auto-match + import | not run | user to verify |

### Next
- HARD STOP. Next session = Phase 7B-2 (NPS Card, Allocation Slice & Holdings Tab).

## Phase 7B-2 — NPS Card, Allocation Bar & Holdings Tab (this session)

### Changes
- `components/investments/AssetClassCards.tsx`: `SEGMENT_COLOR.nps` → `bg-indigo-500`;
  allocation bar/legend now iterate `[...CLASSES, 'nps']` (NPS slice appears when priced
  NPS holdings exist); NPS summary card appended only when NPS HOLDINGS exist — Invested
  (purchase_cost_minor sum), Market Value (price-based, `—` when unpriced), Unrealised P&L
  + %, XIRR or `—` (via `aggregateXirrMinor`), reusing the existing holdings-card render
  path (Invested / Market Value / P&L / XIRR + View-holdings and Transactions links).
- `components/investments/HoldingsBrowser.tsx`: `TAB_ORDER` → `['mf','stock','sgb','nps']`
  (NPS tab "NPS (N)" hidden when 0 by existing count logic); `?asset=` initializer accepts
  `'nps'`.
- `components/investments/TransactionsBrowser.tsx`: same two changes (NPS tab + `?asset=nps`).
- `components/investments/HoldingsDetailTable.tsx`: `unitsLabel` 2-decimal for `nps`;
  instrument line 2 shows muted `PRAN <folio>` for NPS rows; tooltip says `PRAN` for NPS.
- `HoldingsTable.tsx` left untouched (no importers found — dead code).
- Zero SQL/API changes, zero new packages; `/dad`, `/lite`, `WealthTrajectory`,
  `FutureSimulator`, bank CSV import untouched.

### Test Results
| Test | Expected | Actual | Status |
|------|----------|--------|--------|
| npx tsc --noEmit | clean | clean | PASS |
| npm run lint | <=19, 0 new in touched files | 19 problems, none in the 4 files | PASS |
| npm run build | pass | pass | PASS |
| Browser | verify NPS card/tab/table | not run | user to verify |

### Next
- HARD STOP: owner browser verification (import an NPS CRA csv, check the indigo
  allocation slice, NPS card, NPS tab and PRAN line). Then Phase 7 `[x] DONE` + commit
  `Investments: Phase 7` on owner authorization.

## History pill click fix (quick, this session)
- VERIFIED: PortfolioSection History check `historyMissing = sync.txnCount === 0` counts ALL investment_transactions rows (no asset_class filter) — includes mf/stock/sgb/nps. FamilyAccountCards SyncLine `txnCount: txns.length` likewise unfiltered. Point 2 needed no code change.
- EDIT: History pill onClick changed from `openPickerRef.current?.()` (raw file-input click) to `openUpload(owner === 'all' ? null : owner)` — controlled modal state, pre-targets individual scope owner, null in Family view.
- npx tsc --noEmit: clean. npm run lint: 19 problems (13 errors, 6 warnings) — none on changed lines (PortfolioSection absent from output).

## Nps "History · Missing" fix (this turn)
- VERIFIED cause: PostgREST 1000-row default cap. 1241 txns predate 2026-04-04;
  `loadAll` plain `.select('*').order('txn_date')` returned only the oldest
  1000 rows, so the 36 nps_cra rows (positions 1242+) never reached the client.
  Holdings (88 rows) unaffected → asymmetric symptom confirmed.
- User's `source === 'vr_transactions'` hypothesis: DISPROVED (no source filter exists).
- FIX: PortfolioSection.tsx loadAll now pages through both tables in 1000-row
  `.range()` chunks until a short page (~30 lines, no new deps).
- VERIFIED: `npx tsc --noEmit` clean; `npm run lint` 19 problems = baseline,
  none on PortfolioSection. Status: [~] BUILT (unverified) pending user browser check.

## Phase 7 pagination sweep (this turn)
- VERIFIED unpaginated `investment_transactions`/`investment_holdings` reads
  (1000-row PostgREST cap, 1505 txn rows): TransactionsBrowser.tsx load,
  HoldingsBrowser.tsx load, WealthTrajectory.tsx (~138-139), FutureSimulator.tsx
  (~310-311, `.limit(10000)` still capped at 1000). HoldingsUpload.tsx and
  lib/investments/npsImport.ts already paginate — left untouched.
- EDIT: new lib/investments/fetchAll.ts `fetchAllInvestmentRows` (1000-row
  `.range()` paging until a short page); wired into all 4 files above.
- Gates: `npx tsc --noEmit` clean. `npm run lint` 19 problems (13 errors,
  6 warnings) = baseline, none on changed files. `npm run build` succeeded.
- HARD STOP: browser check /investments/transactions + /investments/holdings
  before Phase 7 commit.

## Card Footer & Header Cleanup Part 2 (this turn)
- EDIT components/investments/PortfolioSection.tsx only:
  1. Added isNpsOnlyScope (scopedHoldings.length > 0 && every asset_class==='nps');
     passed holdingCount={scopedHoldings.length} + isNpsOnly={isNpsOnlyScope}
     to FamilyAccountCards (props already added in Part 1).
  2. Removed InvestmentsSubNav import + JSX from the Overview; card footers
     now link straight to Holdings & Transactions.
  3. Header: LivePricesButton moved into CardTitle right (ml-auto wrapper,
     right-aligned desktop / wraps mobile); old blue "Upload Statements"
     trigger hidden via [&>div>div:first-child]:hidden wrapper around the
     still-mounted controlled HoldingsUpload (moved into card body). Sync
     pills unchanged below.
- Gates: npx tsc --noEmit clean. npm run lint 19 problems = baseline,
  0 on PortfolioSection.tsx. npm run build succeeded.
- HARD STOP: browser verification before commit.

## Session: Transactions pagination fix (Phase 7 follow-up) — BUILT (unverified)
- Symptom: clicking "Transactions (1505)" in the Family view hangs on "Rendering …".
- Root-cause investigation (harness in /tmp/hangtest, Playwright + real Supabase):
  - Direct load of /investments/transactions: 200 in ~30ms; 1,505-row fetch in 987ms.
  - Client navigation click path against REAL Supabase + real authenticated session
    (repro-temp@myfinance.com, seeded 88 holdings / 1,505 transactions, ids left to
    identity columns): settles in ~2.3s with 50 rows rendered, loading:false, no page errors.
  - Verdict: no hang reproduced in code — table already paginated; remaining hang must be
    environmental (stale client bundle, network latency, or owner/asset filter combination).
- Data gap found: 9 real rows have txn_type='expense' (NPS billing); TYPE_LABEL and
  VrTxnType lacked 'expense' → rows rendered with a missing label.
- Edits (all verified by tsc/lint/build):
  - lib/investments/types.ts: VrTxnType gains 'expense'.
  - lib/investments/vrExcelParser.ts: counts initializer gains expense: 0.
  - components/investments/HoldingsUpload.tsx: TXN_LABEL gains expense: 'Expense'.
  - components/investments/TransactionsTable.tsx: TYPE_LABEL +expense, CLASS_BADGE +nps,
    and pagination upgraded — PAGE_SIZES [50,100,250], state pageSize/page, pageCount,
    safePage clamp, page reset on owner/asset/type/query change, footer
    "Showing X–Y of N" + rows-per-page select + Prev / Page X of Y / Next.
  - lib/investments/fetchAll.ts: hard MAX_PAGES=20 loop guard (was unbounded for-loop).
- Verification: `npx tsc --noEmit` exit 0; `npm run lint` = 19 problems (13e/6w) = baseline,
  0 on touched files; `npm run build` OK (14 routes).
- Browser-verified pagination against real data (/tmp/hangtest/verify-pagination.mjs):
  page1 50 rows "Showing 1–50 of 466 · Page 1 of 10" Prev disabled; Next → "51–100" page 2;
  size 100 → 100 rows, page resets to 1 of 5; type=buy → resets to page 1 (455); owner=Nps →
  36 rows single page, both buttons disabled. pageerrors: none. Screenshot saved.
- Status: [~] BUILT (unverified). HARD STOP: awaiting owner browser check before commit.
- Temp DB user repro-temp@myfinance.com (55c1b95c-6225-4b09-b880-f707eb7be6d6) kept for
  now — delete after owner confirms.

## Session: Phase 7 + pagination follow-up — VERIFIED & committed
- Owner browser check PASSED on /investments/transactions after a hard refresh:
  hang cleared, pagination works, NPS `expense` labels render correctly.
- Cleanup: temp test user `repro-temp@myfinance.com` (55c1b95c-6225-4b09-b880-f707eb7be6d6)
  + its seeded rows deleted via `supabase db query --remote --yes` (verified 0/0/0 remaining);
  `/tmp/hangtest/` removed.
- task_plan.md: Phase 7 items + pagination follow-up marked [x] VERIFIED/[x] DONE
  (owner authorized). Committed Phase 7 + pagination changes; STOP before push per owner.

## Session: Clubbed Holdings Part 1 (pure grouping helper)
- Created `lib/investments/groupHoldings.ts` only. No UI edits (Part 2 pending).
- VERIFIED: `InvestmentHoldingRow` (lib/investments/types.ts) has NO `isin` column; the VR
  parser writes the ISIN into `instrument_key` (vrExcelParser.ts:362). The helper therefore
  accepts `isin ?? instrument_key` for the ISIN slot so it can take real rows unchanged.
- VERIFIED: `HoldingsDetailTable.tsx` types rows as `InvestmentHoldingRow` (line 6/152) and has
  no `currentValueMinor`/`xirr` field — `xirrBy?: Map<string, number|null>` (line 159) supplies
  XIRR externally via `holdingXirrKey`. Helper input is therefore a structural subset with all
  extra fields optional.
- VERIFIED: `npx tsc --noEmit` exit 0; `npx eslint lib/investments/groupHoldings.ts` clean.
- HARD STOP: Part 2 (`HoldingsDetailTable.tsx`) not touched.

## Session: Clubbed Holdings Part 2 (table wiring)
- VERIFIED gates: `npx tsc --noEmit` exit 0; `npm run lint` = 19 problems (13 errors, 6
  warnings) — identical to the documented baseline, 0 on the touched files;
  `npm run build` succeeded (14 routes).
- `components/investments/HoldingsDetailTable.tsx`: rows are now folded by
  `groupHoldings()` into top-level groups. `expandedKeys` starts empty (all
  collapsed); parent row click / chevron button (or Enter/Space on the focused row)
  toggles; children render indented (`pl-7`), `bg-slate-900/60` +
  `border-l-2 border-l-blue-500/40`, labelled by account/folio instead of repeating
  the holding name (family view: prominent owner pill; single-owner: folio label +
  muted owner name). Flat rows keep the subtle owner pill.
- Added sortable "% of portfolio" column (share of the ACTIVE TAB total market value,
  `tabTotalMarket` = sum of priced market values) and 4 more sortable headers; sorting
  applies to TOP-LEVEL groups only, children stay sorted by current value desc.
- Sticky Total row: sums TOP-LEVEL groups (walks each group once) — strict P&L math
  unchanged, no double-counting of expanded children.
- `components/investments/HoldingsBrowser.tsx`: added `computeGroupXirr` (merged cash
  flows from `investment_transactions` + one terminal inflow of the group's rolled-up
  value via `xirrOf`, dated at the group's freshest `price_as_of`); child XIRRs are
  never averaged — unwired/ungroupable groups render "—".
- HARD STOP: no commit; owner browser verification of the expanded/collapsed UI is
  still required before marking [x] DONE.

## Simplified Card-Scoped Header (Part 1 of 2) — BUILT (unverified)
- InvestmentsSubNav.tsx rewritten: single compact bar — left `← Overview` ghost link +
  optional quiet owner dropdown (Family + owners via ownerLabel, dark slate, min-h-10);
  right 2-option segment switch Holdings (N) | Transactions (N) preserving ?owner= and
  optional ?asset=. New props owners/onOwnerChange/activeAsset are OPTIONAL (Part 2 pending).
- HoldingsBrowser.tsx: removed PortfolioSwitcher pill row (wired owners/onOwnerChange into
  SubNav dropdown); added setAsset URL sync writing ?asset= (owner preserved); asset tab
  row auto-hidden when owner has only 1 non-empty asset class; passes activeAsset to SubNav.
- Gate: npx tsc --noEmit clean (exit 0); eslint on both changed files clean. STOPPED —
  TransactionsBrowser.tsx NOT edited (Part 2). No commit yet.

## Session: Simplified Card-Scoped Header — Part 2 of 2 (TransactionsBrowser)
- Edited ONLY `components/investments/TransactionsBrowser.tsx` (5 targeted edits):
  1. Removed the `PortfolioSwitcher` owner-button row; InvestmentsSubNav now gets
     `owners`, `onOwnerChange={setOwner}`, and `activeAsset` → header shows
     `← Overview | Owner ▾` left, `[ Holdings (N) | Transactions (N) ]` right.
  2. `txnCount` now scoped per owner (was unscoped `rows.length`).
  3. Added `setAsset` URL sync: asset tab click rewrites `?asset=` keeping `?owner=`
     (`router.replace`, `scroll: false`); existing `setOwner` already preserves `?asset=`.
     `?asset=` initial read unchanged (valid non-empty classes only; falls back to
     available[0] when the class has no rows for the owner).
  4. Asset tab row auto-hidden (`available.length > 1`); `available` only contains
     classes with >0 scoped transactions (0-count tabs already excluded).
- Pagination untouched: TransactionsTable `key={`${owner}:${activeAsset}`}` remount
  resets to Page 1 on owner/asset change; type-filter/search resets are in-table.
- Gates: `npx tsc --noEmit` clean. `npm run lint` = 19 problems (13 err / 6 warn) —
  baseline, 0 hits on TransactionsBrowser.tsx. `npm run build` OK (14 routes).
- Status: `[~] BUILT (unverified)` — HARD STOP awaiting owner browser verification
  before commit. No SQL/API changes, no new packages; /dad and /lite untouched.

## Session: Clubbed Holdings Parts 1+2 + Card-Scoped Header Part 2 — VERIFIED & COMMITTED
- Owner browser check PASSED on both /investments/holdings and /investments/transactions:
  header layout, owner dropdown, ?owner/?asset sync, hidden single-asset tabs,
  pagination reset all clean.
- task_plan.md: Clubbed Holdings Part 1 + Part 2 (groupHoldings.ts, HoldingsDetailTable
  wiring, TransactionsBrowser card-scoped header) marked [x] DONE.
- Commit: staged lib/investments/groupHoldings.ts, components/investments/{HoldingsBrowser,
  HoldingsDetailTable, InvestmentsSubNav, TransactionsBrowser}.tsx, task_plan.md, progress.md.
  `tmp/` left untracked (scratch, untouched).

## Session: Per-Row ⋮ Menu — Part 1 of 3
- lib/investments/types.ts: `InvestmentHoldingRow.notes?: string | null` added.
  HoldingsBrowser selects '*' → notes auto-fetched (no column-list edit).
- New components/investments/HoldingRowMenu.tsx: portal ⋮ dropdown
  (rect-positioned, flip-up, outside-click + Escape close); built-in
  NoteModal (Save/Clear/Cancel → investment_holdings.notes by id) and
  RemoveModal (linked-txn count via portfolio_owner + instrument_key OR
  name — transactions have NO symbol column, VERIFIED migration 20261220;
  unchecked "Also delete N linked transactions"; deletes holding by id +
  optionally linked rows). onViewTxns/onAddTxn items hidden until wired.
- HoldingsDetailTable.tsx: onMutated prop; right-most action column (""
  header, hidden when onMutated omitted); menu on FlatRow + ChildRow only
  (not collapsed parents); ✎ note icon with title beside name/account label;
  tfoot spacer td.
- HoldingsBrowser.tsx: passes onMutated={load} (refetches holdings + txns).
- Gate: npx tsc --noEmit exit 0. Lint/build NOT run (user instruction: tsc
  only). Part 2/3 components NOT built. UNCOMMITTED. HARD STOP.

## Per-Row ⋮ menu — Part 2 of 3 (Add-a-transaction modal)
- VERIFIED: investment_transactions has NO `symbol` column (migration
  20261220:60-78); txn_type CHECK = buy/sell/switch/dividend/bonus/split/
  expense/demerger_in/demerger_out, deliberately NOT widened by 20261227.
  So UI 'sip' -> db 'buy', 'interest' -> db 'dividend' (no SQL change).
- New components/investments/HoldingTxnModal.tsx: locked header (name +
  capitalised owner pill + asset-class badge); Date (default today via
  useToday), Type select, Units, Price/NAV (pre-filled from holding.price_minor,
  editable), Amount auto = units × price with manual override, optional Notes
  (stored in external_ref — no notes column on the table). Save = 1 insert
  (source 'manual', signed amount_minor: buy/sip/expense negative, split/bonus 0)
  + 1 update of investment_holdings by id (buy/sip units+= & cost+=; bonus/split
  units+= only; sell units-= & cost pro-rata round; dividend/interest/expense
  unchanged; avg_cost_minor kept consistent), then onSaved().
- HoldingsDetailTable.tsx: added optional `onAddTxn` pass-through to
  FlatRow/ChildRow/GroupRow; each renders HoldingRowMenu with onAddTxn.
- HoldingsBrowser.tsx: new state `txnTarget`, passes onAddTxn={setTxnTarget},
  mounts the modal and refetches BOTH tables via load().
- Gate: npx tsc --noEmit clean. Lint NOT run (tsc-only instruction). UNCOMMITTED.

## Session — Per-Row `⋮` menu, Part 3 of 3 (scoped transaction drawer)
- New `components/investments/HoldingTxnDrawer.tsx` (~700 lines, 'use client'):
  DrawerShell = createPortal to document.body, right-edge slide-over
  (w-full max-w-md, translate-x animation via requestAnimationFrame), backdrop
  onMouseDown close + Escape close (never mid-write). Header: holding name,
  capitalised `portfolio_owner` badge (OWNER_BADGE), asset-class label +
  folio ?? symbol subtitle, transaction count, `+ Add` (mounts HoldingTxnModal
  scoped to the holding), `✕` close.
- Load: `investment_transactions` select TXN_COLS `.eq('portfolio_owner', …)`
  `.order('txn_date', {ascending:false})`, then client filter `matchesHolding`
  (owner equal AND (`holding_id === h.id` | `instrument_key` equal | case-insensitive
  name equal)) — no `symbol` column exists on that table. holdingRef keeps the
  latest holding without making `load` depend on the prop identity.
- Rows: ListRow (read mode: dayLabel "18 Dec 2024", TYPE_BADGE, units, price/NAV,
  amount via formatINR) with inline Edit/Delete ↔ Confirm/Cancel (no window.confirm);
  EditableRow swaps in Date/Type/Units/Price/Amount inputs with Save/Cancel and the
  hint that the sign is re-derived from the type.
- Writes: `signedMinor` re-derives sign from the type; `unitContribution` /
  `costContribution` compute old and new contributions; `patchHolding` writes
  `units` / `purchase_cost_minor` / `updated_at` by holding id, re-deriving
  `avg_cost_minor` only when units moved; both clamped ≥ 0 by clampUnits/clampMinor.
  saveEdit updates the txn by id; removeRow deletes by id. Both then `load()` +
  `onMutated()`.
- Wiring: HoldingsDetailTable.tsx threads optional `onViewTxns` through FlatRow,
  GroupRow, ChildRow and the default export into HoldingRowMenu; HoldingsBrowser.tsx
  adds `drawerTarget` state, `onViewTxns={setDrawerTarget}` and mounts the drawer
  with `onMutated={load}`. Zero SQL changes, zero new packages.
- Gates: `npx tsc --noEmit` clean. `npm run lint` = 19 problems (13 err / 6 warn),
  0 on the three touched files. `npm run build` OK (14 routes). UNCOMMITTED.
- HARD STOP: browser verification still owed by the user before `[x] DONE`.

## 2026-07-29 — Txn Summary + Exact Snapshot Undo Toast (holdings add/edit/delete)

- New `components/investments/TxnUndoToast.tsx` (~150 lines): exports `TxnUndoPayload`
  (`action`, `holdingName`, `owner`, `txnSummary{date,type,units,priceMinor,amountMinor,
  prevAmountMinor?}`, `undo()`); default-exports a fixed bottom-right dark-slate card
  (`z-50`, slate-700 border). Line 1 = action badge (Added emerald / Updated amber /
  Deleted red) + holdingName + muted owner pill. Line 2 = `date · TYPE · units @ ₹price`
  (the `units @ price` segment is omitted when units is 0) + bold `Total` via formatINR;
  for an edit whose amount changed it shows `prev → new` with the old value struck out.
  Undo button shows `Undoing…` while running, then dismisses; `✕` dismisses. Auto-dismiss
  at 10000ms, paused while hovered or undoing (`react-hooks/set-state-in-effect` clean).
- Add path (`HoldingTxnModal.tsx`): new optional `onUndo` prop; snapshot of the holding's
  `units` / `purchase_cost_minor` / `avg_cost_minor` taken BEFORE any write; insert now
  `.select('id').single()`; payload `undo()` deletes that id, restores the exact holding
  snapshot, then refetches via `onSaved`.
- Edit + Delete path (`HoldingTxnDrawer.tsx`): new optional `onUndo` prop plus a
  `HoldingSnapshot` interface and `restoreHolding()` helper. saveEdit captures the
  holding snapshot before writing and passes an edit payload whose `undo()` restores the
  row's original `txn_date/txn_type/units/price_minor/amount_minor` + holding snapshot.
  removeRow captures the snapshot AND fetches the full row (`select('*')`) BEFORE the
  delete so the re-insert restores every column; `undo()` re-inserts (id stripped),
  restores the snapshot, refetches. `prevAmountMinor` is set only when the amount changed.
- Inline delete-confirm bar now names the row: `Delete <dayLabel> · <TYPE> · <formatINR>?`
  (tabular, parent made flex-wrap) instead of the generic "Delete this row?".
- The drawer forwards `onUndo` to its nested add-modal; HoldingsBrowser lifts
  `undoToast: TxnUndoPayload | null`, passes `onUndo={setUndoToast}` to both children and
  mounts `<TxnUndoToast onDismiss={() => setUndoToast(null)} />`. Zero SQL changes,
  zero new packages; `/dad`, `/lite`, WealthTrajectory, FutureSimulator, csv.ts untouched.
- Gates: `npx tsc --noEmit` clean. `npm run lint` = 19 problems (13 err / 6 warn), identical
  to baseline, 0 on the four touched files. `npm run build` OK (14 routes). UNCOMMITTED.
- HARD STOP: browser verification still owed by the user before `[x] DONE` + commit.

- Browser check by the owner: PASSED on `/investments/holdings` — the per-row `⋮` menu
  (Edit/view transactions, Add a transaction, Add/edit a note, Remove) and the
  transaction summary + Undo toast all work cleanly. Phase marked `[x] DONE` in
  task_plan.md and committed as `Investments: Transaction Summary + Exact Snapshot Undo Toast`.

## Session: 2026-12-13 (Daily Pulse & Overview Upgrades, Part 1 of 2)

### Actions Taken
- `lib/investments/types.ts`: added `prev_close_minor?: number | null` to `InvestmentHoldingRow`.
- `lib/investments/livePrices.ts`: `YahooQuote.prevCloseMinor`; `fetchYahooQuote` now reads `chartPreviousClose` / `regularMarketPreviousClose` -> paise.
- `app/api/holdings/refresh/route.ts`: selects `prev_close_minor`; Yahoo path writes prev close (plus same-day backfill); AMFI & NPS paths roll old `price_minor` into `prev_close_minor` only when feed date strictly advanced; write block persists `prev_close_minor`.
- NEW `lib/investments/overviewMetrics.ts`: pure `computeDayChange`, `computeAssetMix` (+ `classifyAsset`), `computePassiveIncome12M` (widened local txn type; `VrTxnType` left untouched).
- No UI edits; no schema changes; zero new packages.

### Test Results
| Test | Expected | Actual | Status |
|---|---|---|---|
| npx tsc --noEmit | clean | clean | PASS |

## Session: 2026-12-13 (Daily Pulse & Overview Upgrades, Part 2 of 2)

### Actions Taken
- NEW `components/investments/DailyPulseStrip.tsx`: renders `computeDayChange`
  (1-Day change badge, `formatINRSigned` + pct, emerald/rose; muted
  "Refresh prices for 1-Day" when `pricedCount === 0`, priced-coverage caption when
  partial), `computeAssetMix` (segmented Equity/Debt/Gold bar + inline legend with
  `formatINR` amounts; `—` when the total is 0) and `computePassiveIncome12M`
  (Passive Income 12M card; muted Dividends/Interest breakdown when BOTH exist,
  else `₹0`).
- NEW `components/investments/MemberFilterBanner.tsx`: `Showing: <Owner + Owner>` +
  "Reset to Family" button, shown only when the selection is non-empty.
- `components/investments/FamilyAccountCards.tsx`: single-select props (`value`,
  `onSelect`) replaced by `selectedOwners: Set<string>`, `onToggleOwner`,
  `onSelectFamily`. Card body click / Enter / Space toggles membership; `aria-pressed`
  = membership; `SelectedMark` now takes a label and shows `✓`. Family card active only
  when the set is empty and calls `onSelectFamily`. Footer pills keep `stopPropagation`.
- `components/investments/PortfolioSection.tsx`: added `selectedOwners` state plus
  `toggleOwner` / `resetToFamily` callbacks; `syncScopeFromSelection` writes `?owner=`
  for an exactly-one selection, 'all' otherwise. Added `selectionActive`,
  `summaryHoldings`, `summaryTxns` (selection-scoped, empty = all) and wired them to
  AssetClassCards, DailyPulseStrip, the MemberFilterBanner, the Family card
  `holdingCount` and `isNpsOnlyScope`. Removed the now-unused `scopedTxns`.
  `scopedHoldings` still drives PendingSyncBridge (URL owner). Comment added recording
  that the holdings query is `select('*')`, which already includes `prev_close_minor`.
- Scope item 1 needed NO query change: VERIFIED `PortfolioSection.tsx` fetches
  `selectAll('*')` for `investment_holdings`, and `app/api/holdings/refresh/route.ts:115`
  already selects `prev_close_minor`, so the column exists in the deployed DB.
- No SQL/API changes, zero new packages; `/dad`, `/lite`, WealthTrajectory.tsx,
  FutureSimulator.tsx and the CSV import untouched.

### Test Results
| Gate | Expected | Actual | Status |
|---|---|---|---|
| npx tsc --noEmit | clean | clean (exit 0) | PASS |
| npm run lint | <= 19 baseline, 0 on touched files | 19 problems (13 err / 6 warn); grep for the 4 touched files: no matches | PASS |
| npm run build | OK | OK, static generation completed, /investments prerendered | PASS |

HARD STOP: browser verification of the Owner's multi-select cards, the filter banner,
the 1-Day change, the True Asset Mix bar and the 12M Passive Income card is still owed
before `[x] DONE` + commit. `git diff --stat`: 7 files changed, 208 insertions(+),
46 deletions(-) (includes the uncommitted Part 1 files).

## Follow-up (same session): Yahoo prev_close backfill on the unchanged-price path
- Edit: `app/api/holdings/refresh/route.ts` unchanged-price branch comment rewritten to
  state the rule explicitly (skip the write only when price_minor, price_as_of AND
  prev_close_minor are all current). Logic is byte-for-byte equivalent to before.
- VERIFIED (route.ts:252-260): that branch already called `touch(row).prev_close_minor`,
  and `touch` registers the row in `patchById` (route.ts:130-137), which the final flush
  (route.ts:347-361) writes with `prev_close_minor` — so the backfill write existed
  BEFORE this edit. The holdings SELECT (route.ts:112-114) already includes
  `prev_close_minor`, and `PortfolioSection.tsx:126/138` uses `select('*')`.
- HYPOTHESIS (needs a data check): if 1-Day Change still does not light up, either
  Yahoo returns `prevCloseMinor === null` for those rows, or `prev_close_minor` is
  stored equal to `price_minor` (day change 0 -> muted). Read-only SQL to confirm:
  select id, name, portfolio_owner, price_minor, price_as_of, prev_close_minor, symbol
  from investment_holdings where asset_class = 'stock' order by portfolio_owner, name;
- Gates: npx tsc --noEmit clean; npm run lint 19 problems (13 err / 6 warn) = baseline,
  0 matches in `app/api/holdings/refresh/route.ts`. HARD STOP: owner clicks
  "Refresh Live Prices" on /investments to verify.

================================================================================
ARCHIVED 2026-12-21T03:43Z — progress.md snapshot 2
================================================================================
# Progress Log (fresh — older logs in docs/progress-archive.md)

## Active phase: Daily Pulse & Overview Upgrades (Parts 1 + 2 of 2)
Status: [~] BUILT (unverified — tsc clean, lint = baseline 13 err/6 warn, build OK.
Owner browser check PENDING; `prev_close_minor` fix pending).

- Part 1: `prev_close_minor` added to `InvestmentHoldingRow`; Yahoo prev close
  captured in livePrices + refresh route; AMFI/NPS roll-forward only on date
  advance; `lib/investments/overviewMetrics.ts` created (3 pure functions).
- Part 2: `FamilyAccountCards.tsx` multi-select (`selectedOwners: Set`,
  `onToggleOwner`, `onSelectFamily`); NEW `MemberFilterBanner.tsx` (shown when
  1+ owners selected); NEW `DailyPulseStrip.tsx` (1-Day change, True Asset Mix
  bar, Passive Income 12M); `PortfolioSection.tsx` selection-scoped summaries.
- Follow-up (same session): unchanged-price branch of
  `app/api/holdings/refresh/route.ts` comment rewritten; VERIFIED that branch
  already backfilled `prev_close_minor` (route.ts:252-260 + flush 347-361).
- HYPOTHESIS (needs data check) for 1-Day change not lighting up: Yahoo
  returns null prevClose, or prev_close_minor == price_minor (0% -> muted).
  Read-only SQL: select id, name, portfolio_owner, price_minor, price_as_of,
  prev_close_minor, symbol from investment_holdings where asset_class='stock'.
- Gates: tsc clean; lint 19 problems = baseline, 0 on touched files; build OK.
- HARD STOP: awaiting owner browser verification before [x] DONE + commit.
- Zero SQL/API changes, zero new packages; /dad, /lite, WealthTrajectory,
  FutureSimulator, bank CSV import untouched.