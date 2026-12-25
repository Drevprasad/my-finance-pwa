# UI Design Audit — Module Inventory

**Workflow (per module):**
1. Branch off `main` as `polish/<module>`.
2. Run read-only Deft audit for the module's assigned skill(s) — no edits yet.
3. Apply only approved P1/P2 fixes; run `npx tsc --noEmit` + `npm run lint` (baseline: 19 problems (13 errors, 6 warnings), pre-existing).
4. Browser-verify by owner → merge to `main`. One module per branch; nothing committed until verified.

| # | Module | Key Files | Suggested Deft Skill(s) | Status | Notes |
|---|--------|-----------|------------------------|--------|-------|
| 1 | Shell & Auth (nav, layout, login gate) | `app/layout.tsx`, `app/login/page.tsx`, `components/AppShell.tsx`, `components/AuthGate.tsx` | `swiss-design`, `audit-ai-design-slop` | [x] DONE | `ui.tsx`: btn `cursor-pointer`, inputCls focus ring, hint/footer gray-400 contrast; `AppShell.tsx`: monochrome SVG nav icons + semibold titles; `/login` semibold title. Owner browser-verified |
| 2 | Core Ledger (home) | `app/page.tsx`, `app/ledger-query.ts`, `components/AccountCards.tsx`, `components/EditTxnModal.tsx`, `components/DeleteAccountDialog.tsx`, `components/CategoryCombobox.tsx` | `table-behaviors`, `accessibility-audit` | [x] DONE | Monochrome row/import SVGs (✏️🗑️📥 gone), rose expense tokens, `EditTxnModal`/`DeleteAccountDialog` dialog semantics + Escape/focus, `cursor-pointer` + focus rings, `aria-pressed` on toggles, `CategoryCombobox` `aria-selected`/`aria-activedescendant`. `AccountCards.tsx` audited-clean (untouched). Owner browser-verified |
| 2b | Ledger Calendar | `components/LedgerCalendar.tsx` | `audit-ai-design-slop`, `swiss-design`, `visual-design-foundations` | [x] DONE | `LedgerCalendar.tsx` audited (skills run: `audit-ai-design-slop`, `swiss-design`, `visual-design-foundations`) |
| 3 | Reports | `app/reports/page.tsx`, `components/ReportFilters.tsx`, `components/reports/SnapshotStrip.tsx`, `PeriodKpiRow.tsx`, `CashflowCombo.tsx`, `SpendingBreakdown.tsx`, `SpendingDonutBackup.tsx`, `SpendingPace.tsx` | `swiss-design`, `visual-design-foundations` | [ ] PENDING | KPI strips, charts, filter bar; dashboard composition |
| 4 | Investments — Overview & Nav | `app/investments/page.tsx`, `components/InvestmentsPanel.tsx`, `components/investments/InvestmentsSubNav.tsx`, `PortfolioSwitcher.tsx`, `PortfolioSection.tsx` | `audit-ai-design-slop`, `ui-casing` | [ ] PENDING | Landing/switcher/sub-nav consistency and casing |
| 5 | Investments — Holdings | `app/investments/holdings/page.tsx`, `components/investments/HoldingsBrowser.tsx`, `HoldingsTable.tsx`, `HoldingsDetailTable.tsx`, `HoldingsUpload.tsx`, `HoldingRowMenu.tsx`, `HoldingTxnDrawer.tsx`, `HoldingTxnModal.tsx`, `AssetClassCards.tsx`, `DailyPulseStrip.tsx`, `FamilyAccountCards.tsx`, `HealthSignalsPanel.tsx`, `LivePricesButton.tsx`, `MemberFilterBanner.tsx`, `PendingSyncBridge.tsx` | `table-behaviors` | [~] PARTIAL | Only `HoldingsDetailTable.tsx` done (`table-behaviors`); remaining cards/drawers/modals (incl. `HoldingsBrowser`, `AssetClassCards`, `HoldingTxnDrawer`, `HoldingTxnModal`, etc.) still pending |
| 6 | Investments — Transactions | `app/investments/transactions/page.tsx`, `components/investments/TransactionsBrowser.tsx`, `TransactionsTable.tsx`, `TxnUndoToast.tsx` | `table-behaviors`, `accessibility-audit` | [ ] PENDING | Txn table + undo toast (focus/announce on undo) |
| 7 | Investments — Tax | `app/investments/tax/page.tsx`, `components/investments/TaxHarvesterBrowser.tsx`, `TaxRadarPanels.tsx`, `TaxSummaryTable.tsx` | `table-behaviors`, `visual-design-foundations` | [ ] PENDING | Harvest candidates & realized-gain tables |
| 8 | Investments — Benchmarks | `app/investments/benchmark/page.tsx`, `components/investments/BenchmarkBrowser.tsx` | `visual-design-foundations` | [ ] PENDING | Chart-heavy page vs. NIFTY benchmarks |
| 9 | Settings | `app/settings/page.tsx` | `accessibility-audit`, `ui-casing` | [ ] PENDING | Form-heavy owner page; labels, focus states, casing |
| 10 | Reports — Wealth/Future widgets | `components/reports/WealthTrajectory.tsx`, `components/reports/FutureSimulator.tsx` | — | [-] SKIP (off-limits) | Excluded from this audit pass per owner instruction |
| 11 | CSV Import | `app/import/page.tsx`, `components/CsvImport.tsx`, `components/csv-import/*` (HealthPill, ImportReferencePanel, StagingBanners, StagingRowTable, StagingSummaryBar, StagingToolbar) | — | [-] SKIP (off-limits) | Deferred until the `/import` workspace phase |
| 12 | Dad view & Lite app | `app/dad/page.tsx`, `app/lite/page.tsx`, `components/LiteDashboard.tsx`, `components/lite/*` (LiteDashboardLive, LiteControls, LiteCharts) | — | [-] SKIP (off-limits) | Never modify Dad's `/lite` or `/dad` app |

**Scope notes:** `components/ui.tsx` (shared primitives: Card, Banner, btn) is exercised implicitly via every module above — audit findings on it fold into the first module run. API route handlers (`app/api/*`) are non-UI and excluded.
