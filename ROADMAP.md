# Reports Redesign & Project Roadmap

Status legend: `[ ] TODO` | `[~] BUILT` (unverified) | `[x] DONE (hash)` | `[-] DEFERRED`

## Architecture & Guardrails
- **3-Act Page Structure:** Act 1 = *As of today* (current status, ignores period/filters) → Act 2 = *Selected period* (cash flow, spending breakdown, pace) → Act 3 = *Path to future* (wealth trajectory & projection).
- **Modular components:** Keep `app/reports/page.tsx` slim. Build each phase in its own file under `components/reports/` and swap it into the page so the existing page works at every commit.
- **SQL safety:** Do NOT modify `dashboard_summary` (shared by Home and Reports). Any new aggregation goes into a new read-only SQL function in `supabase/migrations/`, drafted for review first.
- **Account filtering:** Always filter `is_active = true` and `subtype <> 'system'`, matched by id—never name (inactive "ICICI Bank" id 10 holds a stray opening entry).
- **Layout:** Full-width desktop PC layout on all owner pages (`1280px+`, using the full screen width) — mobile/360px checks no longer apply; owner phone lite view is parked for later, and Dad's `/lite` / `/dad` apps must never be modified unless explicitly requested.
- **Visual standards:** Consistent 12-col grid, `tabular-nums`, compact `₹` axis ticks (`₹2.41L`), full precision in tooltips, semantic colors, and `(i)` popovers instead of multi-line subtitle disclaimers.
- **Data honesty:** Show the sample basis (e.g., `"based on 2 months"`) whenever trailing averages have fewer than 3 complete months; hide metrics with no supporting data.

---

## Active Track: Reports Redesign

### Phase 1a — "As of today" Snapshot Strip
- **Status:** `[x] DONE (2b7b7fc)`
- **Files:** `components/reports/SnapshotStrip.tsx` (<150 lines), `app/reports/page.tsx`
- **SQL:** None
- **Scope:**
  - Strip labeled **"As of today"** above the existing KPI bar (labeled **"Selected period"**); ignores period and filters.
  - 4 cards (`2x2` on 360px, 4-col on `lg`):
    1. **Net worth:** algebraic sum of active non-system asset + liability `balance_minor` (do not double-negate negative liabilities). Sub-pill `"Card owed ₹X"` only when a credit card has `balance_minor < 0`.
    2. **Liquid cash:** active assets with subtype `bank`, `cash`, or `wallet`.
    3. **Investments (cost):** active assets with subtype `investment`.
    4. **Runway:** `liquid cash / avg monthly expense` of up to 3 complete calendar months with expense data via `dashboard_summary`, grouping `by_period` by `YYYY-MM` (handles `<= 62`-day daily rows). Show `"based on N months"`; hide card when `N === 0` or avg `<= 0`.
  - Uses `formatINR`, `tabular-nums`, `useToday()`.

### Phase 1b — "Selected period" KPI Row
- **Status:** `[x] DONE` (browser-verified by user; see `progress.md`)
- **Files:** `components/reports/PeriodKpiRow.tsx`, `app/reports/page.tsx`
- **SQL:** None
- **Scope:**
  - Balanced 4-card row: **Income**, **Expenses**, **Net Cash Flow**, **Savings Rate** (with Avg spend/day tucked cleanly as secondary text, computed on actual active span/days and showing basis).
  - Prior-period delta shown only when previous period has non-zero data; otherwise show a quiet `—` or `"Baseline period"` (no misleading `new` / `+₹30k` flags).

### Phase 1c — Cash Flow Combo Chart
- **Status:** `[x] DONE`
- **Files:** `components/reports/CashflowCombo.tsx`, `app/reports/page.tsx`
- **SQL:** None for v1 (uses `dashboard_summary.by_period`; >62-day weekly support arrives in Phase 2 RPC)
- **Scope:**
  - Smart default granularity: **Monthly** (`>31` days), **Weekly** (`15–31` days), **Daily** (`<=14` days), with manual override.
  - Paired rounded Income/Expense bars + **Net Cash Flow line** overlay + faint average-expense reference line + custom legend.
  - Tooltip displays Income, Expense, Net, and Savings Rate `%`; compact `₹` y-axis ticks.

### Phase 2 — Spending Breakdown, Top Payees & New Reports SQL RPC
- **Status:** `[x] DONE` — Phase 2a (SQL RPC) `[x] DONE` (Supabase-editor verified; see `progress.md`); Phase 2b (UI) `[x] DONE` (browser-verified by user 2026-12-19: SpendingBreakdown, Expenses/Income toggle, click-to-filter, Top Payees; see `progress.md`)
- **Files:** `supabase/migrations/<date>_reports_analytics.sql`, `components/reports/SpendingBreakdown.tsx`
- **SQL:** New read-only RPC (do not edit `dashboard_summary`) returning: expenses & income by category, `-1` sentinel support for `category_id IS NULL`, optional `p_granularity` (`day` / `week` / `month`) for >62-day weekly bars, and Top Payees aggregate. Draft & review SQL before UI coding.
- **Scope:**
  - Donut with active center readout (Total by default, hovered category on hover) and **Expenses / Income** toggle.
  - Non-scrolling **Top 6 + Other** list with inline share bars.
  - Clickable amber **Uncategorised** callout that filters both transactions and summary consistently.
  - Optional compact **Top Payees** panel fed by the same RPC.

### Phase 3 — Spending Pace & Like-for-Like Category Movers
- **Status:** `[x] DONE` — user browser-verified (composed `dashboard_summary` + `reports_analytics`; no new SQL)
- **Files:** `components/reports/SpendingPace.tsx` (replaces `CategoryTrend`)
- **Scope:**
  - **Monthly Spending Pace:** Cumulative Day 1–31 current-month spend vs trailing complete-month average (with basis count and projected end-of-month marker).
  - **Top Category Movers:** Like-for-like comparison only (e.g., MTD Days 1–13 vs prior month Days 1–13, or last complete month vs prior average) — eliminates partial-month `▼ 100%` noise. Option to exclude one-off spikes.

### Phase 4 — Path to Future (Wealth Trajectory & Projection Simulator)
- **Status:** `[x] DONE` — user browser-verified (4a/4b committed in f3bbbb9; 4c committed as `Reports: Phase 4c (FutureSimulator)`)
- **Files:** `components/reports/WealthTrajectory.tsx`, `components/reports/FutureSimulator.tsx`
- **SQL:** Read-only net-worth-over-time function (draft for review first).
- **Scope:**
  - **Wealth Trajectory:** Stacked Area chart (Liquid Cash + Investments) replacing the Investments bar chart, with clean rounded ticks and `%` allocation list. Investigate/explain the Oct '26 negative investment bar.
  - **Projection Simulator:** Client-side 1/3/5-year curve clearly labeled **"Illustration, not a forecast"**. Defaults to conservative assumptions, lets user set their own monthly savings, savings-rate goal, expected return, and **inflation rate** (showing real vs nominal value).

---

## Desktop UI Overhaul (Owner Routes Only)

Guardrails: owner routes only (`/`, `/reports`, `/settings`); **do NOT touch `/lite` or `/dad`** — `/dad` stays on the existing compact top-bar AppShell layout (`wide` defaults to `false`). One commit per phase.

### UI-1 — Sidebar Navigation Shell
- **Status:** `[x] DONE` (browser-verified by user 2026-12-19; commit `UI: Phase UI-1 (desktop sidebar shell)`; see `progress.md`)
- **Files:** `components/AppShell.tsx`
- **Scope:**
  - Left sidebar navigation shell on owner pages: fixed rail **`220px–240px`** wide (nav items, active state, branding), replacing the top-bar nav for `wide` shells.
  - Bounded desktop canvas: content area capped at **`max-w-[1440px]`** (centered within the remaining width) instead of edge-to-edge fluid.
  - `/dad` must render exactly as today (compact top bar, `max-w-6xl`) — verify byte-identical layout.

### UI-2 — Home & Settings Desktop Layouts
- **Status:** `[x] DONE` (browser-verified by user 2026-07-16; shared desktop surface classes added in `app/globals.css`; commit `UI: Phase UI-2 (Home & Settings desktop layouts)`; see `progress.md`)
- **Files:** `app/page.tsx`, `app/settings/page.tsx`, `components/AccountCards.tsx`, `app/globals.css`
- **Scope:**
  - **Shared surface polish:** `.surface-panel` / `.surface-panel-interactive` / `.surface-label` classes in `app/globals.css` (owner pages only; `components/ui.tsx` and `.lite-light` untouched).
  - **Home (`/`):** single-row Net Worth hero strip; accounts regrouped into a balanced 3-column row (Cash & bank + FD/RD | Investments | Credit cards + Loans); 2-column workspace — Transactions left, sticky Quick Entry + collapsed CSV import right (360–400px rail).
  - **Settings (`/settings`):** `Accounts` | `Categories` pill sub-tabs; each tab a 2-column split with the create form capped at `max-w-md` (~448px) and a dense list beside it.

### UI-3 — Reports Desktop Polish
- **Status:** `[x] DONE` (browser-verified by user 2026-07-16; compact single-row toolbar + 7/5 bento + `.surface-panel` parity + `maxBarSize={44}` + fixed compact header overlay past scrollY>220; commit `UI: Phase UI-3 (Reports desktop polish & smooth compact header)`; see `progress.md`)
- **Files:** `app/reports/page.tsx`, `components/reports/*`
- **Scope:**
  - Compact **single-row filter toolbar** (period, filters, Change) instead of the stacked summary bar + panel.
  - **`maxBarSize={44}`** on Cash Flow bars.
  - Tighter KPI rhythm (consistent card padding/gaps) and a balanced **7/5 bento grid** for the Act-2 rows (e.g., breakdown 7 / cash flow 5).

### UI-4 — Investments Page & Wide Split Reports
- **Status:** `[x] DONE` (browser-verified by user; dedicated `/investments` route + wide-sidebar nav, 2xl 3fr/2fr split Reports with sticky scrollable txns pane at `max-w-[1920px]`; commit `UI: Phase UI-4 (Investments page & 2xl split Reports workspace)`; see `progress.md`)
- **Files:** `components/AppShell.tsx` (sidebar nav only), `app/reports/page.tsx`, `components/InvestmentsPanel.tsx`, new `app/investments/page.tsx`
- **Scope:**
  - **Dedicated `/investments` route:** move `InvestmentsPanel` off `/reports` onto its own owner page; add an **Investments** item to the desktop sidebar in `components/AppShell.tsx` (`/dad` and `/lite` untouched — no nav entries there).
  - **Wide split Reports (`2xl`):** on `2xl` screens split `/reports` into a workspace — Charts & KPIs left (~60%) and a **live, independently scrollable Matching Transactions pane** right (~40%); narrower screens keep the current stacked layout.
  - **`/settings` stays bounded** (no full-width unbounded stretch) — verify after the split work.
  - Owner pages only; `/lite`, `/dad`, `components/ui.tsx`, RLS/schema untouched.

---

## Import: Excel Statements & Transfer Validation UX
- **Status:** `[x] DONE (a36b195)` — browser-verified by user; commit `Import: Add .xls/.xlsx statement support and transfer validation UX` (see `progress.md`)
- **Scope:** SheetJS `xlsx@0.20.3` (tarball-pinned) for `.xls`/`.xlsx`; `lib/csv.ts` refactored into format-agnostic `parseStatementRows` with extension + magic-byte routing and an Excel serial-date fallback; `CsvImport` review modal portaled to `document.body` at `z-[60]` with clipped-header fix; clickable unresolved-transfer warning + filter, row amber tint, inline ⚠ callout, and auto-focus on Type→Transfer. Frontend-only; no SQL; `/dad` and `/lite` untouched.

---

## Import: GPay PDF Payee Enrichment + Transfer Select Fix
- **Status:** `[x] DONE` — browser-verified by user; commit `Import: Add client-side GPay PDF payee enrichment and transfer select fix` (see `progress.md`)
- **Scope:** Optional client-side overlay in the statement-import review modal: `pdfjs-dist` loaded dynamically at PDF selection (worker bundled by Turbopack); `lib/gpayPdf.ts` parses Google Pay Transaction Statement PDFs (anchor-based two-pass on "UPI Transaction ID:", payee strictly above / account strictly below the anchor, 3-column same-Y-line layouts); rrn-primary + date/amount/direction-fallback matching; payee-only mutation with uncategorised payee-rule re-match; status pill. Transfer counterpart `<select>` placeholder always rendered when no account is chosen. Frontend-only; no SQL; `/dad` and `/lite` untouched.

---

## Import: Bidirectional Balance Cross-Check + Backfill Confirmation Guard
- **Status:** `[x] DONE` — browser-verified by user (caught the missing ₹93,602.00 row, opening balance protected, clean commit); commit `Import: Add bidirectional balance cross-check and backfill confirmation guard` (see `progress.md`)
- **Scope:** Frontend-only in `components/CsvImport.tsx`: on file load, fetch the target account's ledger context (opening balance from the newest non-voided `kind='opening'` entry, earliest/latest txn dates, overlap count) and classify the upload as A fresh / B newer-overlapping / C older backfill / D no-running-balance-column with a ₹0.01 tolerance; Calibrate Opening Bal default per case; green `✓ Opening matches ledger` / `✓ Backfill stitches cleanly`, amber diff/gap/no-column messages, Older Data Notice banner, overlap pill; explicit pre-commit confirmation gate (Cancel / Review File vs Yes, Commit Rows) for unverified cases; Case C calibration shifts the opening to `stmtStart − 1`. No SQL/RPC/schema changes; `/dad` and `/lite` untouched.

---

## Import: Overlap Hiding, Deleted-Record Memory & Effective Opening Balance
- **Status:** `[x] DONE` — browser-verified by user; commit `Import: Add overlap hiding, deleted-record memory, and effective opening balance` (see `progress.md`)
- **Scope:** Frontend-only in `components/CsvImport.tsx`: classify staged rows as `new` / `overlap` (matches an active ledger row) / `deleted` (matches a previously voided row) by a client-side fingerprint mirroring the RPC's `v_seq_key` (`txn_date|amount_minor|ref-or-narration`); overlaps hidden behind a `Hide/Show overlapping (N)` toggle with slate row tint + `Already imported` pill; previously-deleted rows highlighted rose with a `Previously deleted` badge, excluded by default, restored only by an explicit per-row `Restore` click, and per-account `csv_deleted:<accountId>` localStorage memory persists `×`-dismissed fingerprints across sessions; deletion-aware balance cross-check dedupes deleted records by fingerprint and explains the opening diff ("before this statement" vs "within the statement range"); summary strip shows `Effective Opening` and `New Net` for new rows only when overlaps exist; Commit button counts only rows actually inserted (`Commit N New Row(s)`, or `All rows already imported` when 0). Frontend-only; no SQL/RPC/schema/RLS changes; `/dad` and `/lite` untouched.

---

## Investments Phase 7 — NPS Support (7A backend + 7B UI) — DONE
- **Status:** `[x] DONE` (owner browser-verified after hard refresh; hang on
  Transactions cleared, pagination + `expense` labels clean). Includes the
  pagination follow-up: `TransactionsTable.tsx` page-based paging (50/100/250,
  page reset on filter changes), `'expense'`/`'nps'` type-label coverage, and a
  `MAX_PAGES` guard in `lib/investments/fetchAll.ts`. Additive migration
  `supabase/migrations/20261227_add_nps_asset_class.sql` (widens `asset_class` to
  include `'nps'` on both investments tables and `price_source` to include
  `'npsnav'`, resolved from `pg_catalog`, idempotent) APPLIED and verified on the
  deployed DB; `VrAssetClass` += `'nps'`; NPS section parsing added to
  `lib/investments/vrExcelParser.ts` (PFRDA Scheme ID as `instrument_key`/`symbol`,
  PRAN into `folio`, statement date as `price_as_of`); new
  `lib/investments/npsCsvParser.ts` for Protean/NSDL CRA statements (owner, PRAN,
  as-on date, scheme-wise summary, `By Contribution`→`buy` / `Billing`→`expense`,
  3-tier holding match, `dedup_hash`-based no-double-count planning); live NPS NAV
  via `fetchNpsLatestNav` (`https://npsnav.in/api/latest`) wired into
  `app/api/holdings/refresh/route.ts`. Zero new npm packages, zero UI refactor
  (only `Record<VrAssetClass,string>` label/colour additions); `/dad` and `/lite`
  untouched. Parser smoke-verified on synthetic fixtures; gates pass
  (tsc 0, lint 19 = baseline, build OK). Part 7B (UI: `CLASSES`/`TAB_ORDER`/`CLASS_ORDER`
  += `'nps'`, CRA wiring in `HoldingsUpload`) still ahead — see `task_plan.md`.

---

## Backlog / Deferred (Outside Reports Redesign)
- `[-] DEFERRED` Credit card opening balance (~2026-09-30 via Edit Initial ₹; confirm on statement first)
- `[-] DEFERRED` Read-only investigation of duplicate detection in `import_statement`
- `[-] DEFERRED` Lite Manage panel (`NameList`): 48px Delete buttons + confirm dialog
- `[x] DONE` Investment tracking tables — SUPERSEDED by `investment_holdings` + `investment_transactions` (`supabase/migrations/20261220_investment_holdings.sql`, owner-scoped RLS); shipped as Investments Phase 1
- `[x] DONE` Investments Phase 2 — live AMFI NAV + Yahoo `.NS` price refresh (`app/api/holdings/refresh/route.ts`, `lib/investments/{livePrices,nseSymbols,broker}.ts`), deterministic ISIN→NSE-ticker resolution, inline ticker editor, Pending Zerodha Sync bridge; browser-verified by owner (0 unresolved, 33 tickers resolved & cached); commit `Investments: Phase 2 — live AMFI/NSE price refresh & pending Zerodha sync` (see `progress.md`). Frontend + route only; zero SQL/migration changes
- `[x] DONE` Investments Phase 3 — live XIRR (`lib/investments/xirr.ts`: Newton-Raphson + bisection solver, portfolio/per-class/per-holding rates with '—' fallbacks) + FutureSimulator `Live Portfolio | Ledger Only` baseline toggle (option (b): ledger − broker cash + priced live holdings + pending sync) + WealthTrajectory coupled `Live Portfolio | Ledger Only` toggle (Zerodha ledger sink stripped, latest month = live holdings + pending sync, prior months back-anchored from investment cash flows; zero SQL); browser-verified by owner; commit `Investments: Phase 3 — live XIRR & coupled Live Portfolio trajectory/simulator` (see `progress.md`). **Investments live-tracking milestone COMPLETE (Phases 1–3)**
- `[x] DONE (0135cb1)` Investments Phase 4 — UI polish: unified `InvestmentsSubNav` (Overview | Holdings | Transactions, `aria-current`, preserves `?owner=`), AssetClassCards asymmetric hero + allocation bar, Kite-clean holdings page (4-metric KPI strip, All/Gainers/Losers chips, single "Prices as of" caption, single-line numeric columns, sticky filtered Total tfoot, 2-column mobile layout; owner-tag and per-row noise removed); browser-verified by owner; frontend-only, zero SQL changes (see `progress.md`)
- `[x] DONE` Tax Harvester `/investments/tax` — FY 2026-27 FIFO engine (`lib/investments/taxEngine.ts`: per-PAN ₹1.25L s.198 LTCG exemption headroom, s.196 STCG 20%, Income-tax Act 2025; 8-year STCL/LTCL loss carry-forward with brought-forward losses; pre-2018-01-31 grandfathering FMV; exit-load friction; leap-safe `+12M` equity holding check; 'nps' excluded everywhere); UI (`TaxHarvesterBrowser` + `TaxSummaryTable` hero with Family totals, grouped-by-fund Harvest Plan, Realized Gains with bucket pills + advance-tax Schedule CG Q1–Q5, 90-Day Radar & Losses tab — turning-LTCG lots and loss-harvest candidates incl. ₹1.25L Trap badge); CSV export + Print/PDF (`lib/investments/taxExport.ts`, `InvestmentsSubNav` Tax segment); zero new npm packages, zero SQL/RLS changes, `/dad` + `/lite` untouched; owner browser-verified (clean console, CSV OK, print preview OK); committed as `feat(investments): add FY 2026-27 tax harvester, radar, schedule CG and exports (/investments/tax)` (see `progress.md`)
- `[x] DONE` Investments Phase 8 — Benchmark & Health Signals (`/investments/benchmark`): PME XIRR vs `^NSEI` / `^BSESN` + `NIFTYBEES.NS` TRI proxy (bearer-JWT API `app/api/investments/benchmark/route.ts`: strict symbol whitelist, adjclose preference, 6h module cache); `benchmarkEngine.ts` (PME simulation, alpha, wealth diff, per-holding alpha >1Y) + `healthSignals.ts` (8 Indian-portfolio checks, 0–100 score) + `BenchmarkBrowser.tsx` / `HealthSignalsPanel.tsx` / `InvestmentsSubNav.tsx` Benchmark segment + `/investments` Overview quick links (`PortfolioSection.tsx`); duplicate-key fix + multi-owner affectedItems included; owner browser-verified (clean console); committed as `feat(investments): add PME benchmark comparison and portfolio health signals (/investments/benchmark)` (see `progress.md`). Zero SQL changes
- `[x] DONE` Holdings Desktop Polish & XIRR/Timestamp pass: 1D change rollup (`groupHoldings.ts` computeRowDayChange/dayChangeMinor/dayChangePct; always-visible 1D change + stale-price LTP cells + `dayChange`/`name` sort columns persisted in `my_finance_holdings_sort_v1`); MF prev-close guarantee via refresh-route roll-forward of the stored NAV (no `mfapi.in` source in code — VERIFIED grep) plus Yahoo second-to-last-close prev fallback (`livePrices.ts`); clubbed STOCK group XIRR un-gated (`HoldingsDetailTable.tsx`) and tab aggregate XIRR scoped by `asset_class` via `aggregateXirrMinor` so fully-exited positions are included (`HoldingsBrowser.tsx`, matches `AssetClassCards`); refresh timestamps (`formatRefreshTime.ts`, en-IN/Asia-Kolkata, `my_finance_prices_refreshed_at_v1`, useSyncExternalStore hydration-safe; `RefreshResult.refreshedAt`); owner browser-verified (MF 8/8 1D, Stocks 76/76 + MCX/FCL clubbed XIRR, tab XIRR 14.7%); committed as `feat(investments): add 1D change rollup, mfapi prev-NAV fallback, clubbed stock XIRR and refresh timestamps` (see `progress.md`). Zero SQL changes
- `[x] DONE` Ledger Calendar View + Daily Subtotals (`/`): pure-TS engine `lib/ledgerCalendar.ts` (groupTxnsByDay → buildMonthGrid (weekStartsOn=1, 35/42 cells) → summarizeMonthBuckets; transfers tracked separately, never touching Income/Expense/Net) + presentation-only `components/LedgerCalendar.tsx` (month grid with In/Out compact lines, `⇄ N` transfer pills, today ring, month summary strip + truncated badge, day-detail panel mirroring PostingAmounts colours) wired into `app/page.tsx` (List/Calendar toggle, month nav with future clamp, Today reset, `loadCalMonth` month-scoped fetch capped at `CAL_MONTH_CAP = 1000`); owner browser-verified (calendar + day detail + EditTxnModal); `npm run build` exit 0; committed as `feat(ledger): add calendar view and daily subtotals` (see `progress.md`). Zero SQL/schema changes; `/dad` + `/lite` untouched
- `[-] DEFERRED` Investigate earlier unexplained Reports total (Sep–Dec categories 33, 34, 46)
- `[-] DEFERRED` Upcoming credit-card due date, recurring bills, and budgets
- `[-] PARKED` Owner phone lite view (later — do not touch Dad's `/lite` or `/dad` during desktop work)## Import: Dedicated /import Workspace + Triage Fixes
- **Status:** `[x] DONE` — browser-verified by user (desktop + mobile); commit `Import: Dedicated full-width /import workspace and triage fixes` (see `progress.md`)
- **Scope:** UI + routing only. CSV import promoted from a dashboard modal to a dedicated `/import` page (`AppShell wide`, dynamic `CsvImport`, full viewport width); triage tabs (Needs Review amber / New default on file load / Merchants / All) with `touchedInReview` keeping just-resolved rows visible with a green ✓; `HealthPill` with `✓ Balanced · Closing …` when the opening matches the ledger; sticky top/bottom bars showing `Effective Opening → Closing` + `New Net` when overlaps exist; 📝 emoji replaced with inline SVG pencil icons; `Import` tab added to `WIDE_TABS` only — `/dad` nav byte-identical, `/lite` untouched; no changes to RPCs, SQL/RLS, or `lib/` parsing.
