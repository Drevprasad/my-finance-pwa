# Task Plan

## Active phase: Daily Pulse & Overview Upgrades — Parts 1 + 2 of 2
Status: [x] DONE — owner browser check PASSED on `/investments` (1-Day Change
"76 of 88 holdings priced", True Asset Mix, 12M Passive Income all clean).

1. [x] Part 1: `prev_close_minor` on `InvestmentHoldingRow` (types.ts); Yahoo
   prev close in livePrices + refresh route; AMFI/NPS roll-forward on date
   advance; `lib/investments/overviewMetrics.ts` (3 pure functions).
2. [x] Part 2 item 1: `prev_close_minor` already in Overview query
   (`select('*')` in PortfolioSection) — comment records it.
3. [x] Part 2: multi-select `FamilyAccountCards` (`selectedOwners` Set +
   `onToggleOwner`/`onSelectFamily`); NEW `MemberFilterBanner`; NEW
   `DailyPulseStrip` (1-Day change, True Asset Mix, Passive Income 12M);
   `PortfolioSection` scoped summaries + `?owner=` sync only for single selection.

Gate: owner browser verification PASSED — marked DONE and committed.

## In-progress (unverified, parked)
- Phase 7B-1 Part B — .csv UI wiring (HoldingsUpload only): [~] BUILT
  (unverified); browser upload NOT run.
- Phase 5 — Symmetric Family Aggregation & Cash Isolation (5A+5B): [~] BUILT
  (unverified); pending owner browser check; uncommitted.

## Completed phases (collapsed)
- Per-Row `⋮` menu Parts 1–3 (portal menu, HoldingTxnModal, HoldingTxnDrawer,
  Undo toast): [x] DONE — owner browser check PASSED.
- Phase 7A — NPS asset class migration + parsers + live NPS NAV: [x] DONE
  (owner-verified; migration applied).
- Phase 7B-2 — NPS card, allocation bar, holdings tab: [x] DONE
  (committed `Investments: Phase 7`).
- Phase 7 follow-up — transactions pagination + 'expense' type fix: [x] DONE
  (committed with Phase 7).
- Phase 6 — Parts 6A+6B (upload confirmation + family cards + bonus/split fix):
  [x] DONE (91576d9).
- Clubbed Holdings Parts 1+2 (groupHoldings + detail-table wiring): [x] DONE
  (owner browser-verified, committed).
- Import: Excel Statements & Transfer Validation UX: [x] DONE (a36b195).

Zero new npm packages; zero SQL/schema changes in the active phase.