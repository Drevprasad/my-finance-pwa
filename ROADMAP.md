# ROADMAP — Reports Redesign & Project Roadmap

Status legend: `[ ] TODO` | `[~] BUILT` (unverified) | `[x] DONE (hash)` | `[-] DEFERRED`

Full pre-compact text: `docs/archive/ROADMAP-2026-12.md` (archived 2026-12-26). Dates/hashes from `git log` (commit wins over doc claims).

## Architecture & Guardrails

- **3-Act Page Structure (Reports):** 1. Snapshot Strip (As of Today), 2. Cash Flow Combo (monthly/daily toggle), 3. Spending Analysis (Top Payees, Category Trends). Components: `SnapshotStrip.tsx`, `PeriodKpiRow.tsx`, `CashflowCombo.tsx`, `SpendingBreakdown.tsx`.
- **SQL safety:** NEVER modify the existing `dashboard_summary` RPC (shared by Home and Reports); new aggregations (e.g. `reports_analytics`) must be NEW read-only SQL functions under `supabase/migrations/`.
- **Account filtering:** account multi-select filters apply to ALL sections (Snapshot, Cash Flow, Spending).
- **Layout:** full-width desktop layout on all owner pages; never re-narrow the owner shell or cap `main`; `/dad` stays on the compact top-bar `AppShell`.
- **Visual standards (owner dark surfaces):** `rose-400` expense/negative, `emerald-400` income/positive, `amber-400` warning/neutral.
- **Data honesty:** never show fake or seeded balances; surface a visible warning and a read-only diagnostic query instead.

## Done — Reports Redesign

- [x] Phase 1a Snapshot Strip — `2b7b7fc` (2026-12-13)
- [x] Phase 1b Period KPI Row — `2149983` (2026-12-13)
- [x] Phase 1c Cash Flow Combo — `0d35cbb` (2026-12-13)
- [x] Phase 2a `reports_analytics` RPC — `ce756d7` (2026-12-13, editor-applied)
- [x] Phase 2b Spending breakdown + Top payees — `1847c09` (2026-12-13, browser-verified)
- [x] Phase 3 Spending Pace & Category Movers — `6af9598` (2026-12-15)
- [x] Phase 4a/4b Wealth Trajectory — `f3bbbb9` (2026-12-15)
- [x] Phase 4c FutureSimulator — `b7a4c0c` (2026-12-15)

## Done — Desktop UI Overhaul (owner routes only; `/lite` + `/dad` untouched)

- [x] UI-1 Sidebar nav shell, desktop layout primitives, Settings redesign — `e928a1d` (2026-12-14)
- [x] UI-2 Home & Settings desktop layouts, `wide` prop — `0f3f342` (2026-12-14; old "2026-07-16" date was wrong)
- [x] UI-3 Reports desktop polish + compact header, full-width shell — `a756105` (2026-12-14; same date correction)
- [x] UI-4 Investments page + 2xl split Reports workspace, mobile bottom-nav — `6b64ab0` (2026-12-15)
- [x] Settings a11y polish: segmented tabs, WCAG contrast, focus rings, sentence case, tabular numerals — `465dff7` (2026-12-28)

## Done — Import & data hygiene

- [x] Excel (.xls/.xlsx) statements + transfer validation UX — `a36b195` (2026-12-16)
- [x] GPay PDF payee enrichment + transfer select fix — `34019f2` (2026-12-16)
- [x] Bidirectional balance cross-check + backfill guard — `33b88d6` (2026-12-16)
- [x] Overlap hiding (≥90%), deleted-record memory, effective opening balance — `2b582ad` (2026-12-17)
- [x] Dedicated `/import` workspace + triage fixes — `e93f05f` (2026-12-20)

## Done — Investments & tax

- [x] Inv Phase 1 schema (`investment_holdings`/`investment_transactions`) + VR upload + dedup — `16fce0b` (2026-12-20)
- [x] Inv Phase 2 live AMFI/NSE refresh + PendingSyncBridge — `8a0737d` (2026-12-20, owner-verified)
- [x] Inv Phase 3 live XIRR + coupled Live Portfolio — `c00670e` (2026-12-20, owner-verified)
- [x] Inv Phase 4 unified sub-nav + Kite-clean holdings table — `0135cb1` (2026-12-20)
- [x] Inv Phase 6 family portfolio cards + heading-verified upload — `91576d9` (2026-12-20)
- [x] FutureSimulator overhaul (Wealth Anatomy, Scenario Cone, milestone ETAs) — `e94a6a3` (2026-12-20)
- [x] Inv Phase 7 NPS (7A schema `20261227_add_nps_asset_class.sql`, 7B UI/import/pagination) — `b89de34` (2026-12-20)
- [x] Clubbed Holdings Parts 1+2 + card-scoped header — `ffc5099`; txn summary + undo toast — `55cdf3c` (2026-12-20)
- [x] Daily Pulse & Overview Upgrades — `cd0cd41` (2026-12-21, owner-verified)
- [x] Tax harvester `/investments/tax` (FY 2026-27 FIFO, passes 3A–3D, CSV export) — `c70de10` (2026-12-21, owner-verified)
- [x] Phase 8 Benchmark & Health Signals + dup-`asset_key` fix — `8011797` (2026-12-22)
- [x] Holdings polish + clubbed-stock XIRR fix + refresh timestamps — `4454468` (2026-12-22)
- [x] Ledger Calendar + subtotals `f4478a1`; today-pill polish `841d79d`; craft audit `1ae5c7e` (2026-12-25)
- [x] Design audit modules #1–#4 (shell, ledger, reports, investments) — `5f1a56e`, `b060fd0`, `2d1a396`, `30d177d` (2026-12-25)
- [x] Yahoo dividend auto-sync (preview/apply modal, VR dedupe) — `687590d` (2026-12-29)
- [x] SGB sync headless Chromium fallback (retry when Chrome CDP unavailable) — `ce9a662`, merge `8f6ce03` (2026-12-29)
- [x] Dividend summaries: family cards, tax FY card, transactions Dividends tab — `bdb90ea` (2026-12-29, owner-verified)
- [x] Monthly Investing Discipline card — replaces the stacked-area chart (LIVE ALLOCATION footer removed, import repointed to `components/investments/WealthTrajectory.tsx`, old `components/reports/WealthTrajectory.tsx` deleted) — `c01ff06` (2026-12-26), follow-ups `716ef16` + `7d936f4` (2026-12-31)
- [x] SGB update flow — `app/api/holdings/sync-sgb` + `app/api/holdings/sgb-price` routes, `SgbUpdateControls.tsx`, HoldingsBrowser wiring, `scripts/sync_sgb.py` — `3729751` (2026-12-25, merged to main; branch deleted). Note: `price_source` CHECK per schema files = `vr_snapshot/amfi/yahoo/npsnav` — `'manual'` NOT allowed; widening needs owner approval + a deployed-DB data check.
- [x] MF true prev-session NAV fix — `livePrices.ts` `fetchMfApiLatestAndPrev` (mfapi.in prev NAV, roll-forward fallback), 4-decimal NAV rounding, NPS CSV date-safe import — `534cb1c` + `3729751` (2026-12-25, merged to main)

## Active / unverified — `[~] BUILT`, awaiting owner browser check

1. **Phase 7B-1b NPS .csv wiring** — merged to main: `HoldingsUpload.tsx` (`accept=".xls,.xlsx,.csv"`, PRAN check, owner auto-match), `lib/investments/npsImport.ts`, `lib/investments/npsCsvParser.ts`. Next: owner uploads a CRA .csv → preview + summary.
2. **Phase 5 Family Aggregation & Cash Isolation (5A+5B)** — merged to main: `lib/investments/owners.ts`, owner-scoped FutureSimulator/WealthTrajectory, `?owner=` URL sync (the former `PendingSyncBridge.tsx` has since been merged into `PortfolioSummaryHero.tsx`). Next: owner check /investments pages.

(2027-01-02 reconciliation: former items 1–3 — Monthly Investing Discipline card, SGB update flow, MF true prev-session NAV fix — verified committed + merged to main and moved to Done above; no item claims uncommitted WIP.)

## Backlog / Deferred

- `[-] DEFERRED` Credit card opening balance (Edit Initial ₹ ~2026-09-30; confirm vs statement).
- `[-] DEFERRED` Read-only duplicate-detection investigation inside `import_statement`.
- `[-] DEFERRED` Lite Manage panel: 48px Delete buttons + confirm dialog.
- `[-] DEFERRED` Earlier unexplained Reports total (Sep–Dec 33/34/46).
- `[-] DEFERRED` Credit-card due dates, recurring bills, budgets.
- `[-] PARKED` Owner phone lite view — later; never touch Dad's `/lite` or `/dad` during desktop work.
- Superseded: investment tracking tables → Inv Phase 1 (`16fce0b`).
