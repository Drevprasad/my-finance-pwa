# Task Plan

## Shipped phase: Tax UI Pass 3C (90-Day Radar & Losses tab, Schedule CG Q1–Q5, CSV export, print view)
Status: [x] VERIFIED — owner browser check PASSED on /investments/tax
(clean console, CSV export OK, print preview OK). Committed as
`feat(investments): add FY 2026-27 tax harvester, radar, schedule CG and exports (/investments/tax)`.
Touched: components/investments/TaxHarvesterBrowser.tsx + NEW
components/investments/TaxRadarPanels.tsx + NEW lib/investments/taxExport.ts.
Engine (taxEngine.ts) untouched; zero new packages; zero SQL changes.
1. [x] New 3rd tab '90-Day Radar & Losses' (scoped to Family/selected owner):
   TurningLtcgRadar from report.turningLtcgLots (Security, Owner badge, buyDate
   → ltcgEligibleDate, daysToLtcg pill, unrealized gain, STCG tax if sold now,
   est. tax saved by waiting + withinUnusedHeadroom badge '20% → 0% inside
   ₹1.25L headroom' vs '20% → 12.5% rate gap', empty state); LossHarvestPanel
   from report.lossCandidates (STCL/LTCL kind badge, buyDate, unrealized loss,
   est. tax value, highlighted ₹1.25L Trap badge when isWastedLtcl, ITR-2/ITR-3
   8-year carry-forward reminder line). Desktop tables + mobile cards.
2. [x] ScheduleCgTable on Realized Gains tab above the bucket pills:
   summarizeScheduleBuckets sums scheduleCgBuckets across visible owners in
   canonical Q1–Q5 order (AdvanceTaxBucket union strings); bucket filter pills
   and advanceTaxBucket column kept.
3. [x] lib/investments/taxExport.ts: buildTaxReportCsv (Per-Owner Summary +
   Family Total, Harvest Plan lots, Realized Gains with advanceTaxBucket;
   rupee values, RFC-4180 quoting) + downloadTextFile (Blob + temp <a download>,
   UTF-8 BOM). Export CSV + Print / PDF buttons (min-h-10) in the controls row.
4. [x] Print view: print:hidden on SubNav wrapper, Export/Print buttons, tab
   group, bucket-filter pills, brought-forward <details>; print:bg-white +
   dark-text print overrides on the content wrapper for CA printing.
Gates: tsc exit 0; lint 19 (13e/6w) = baseline, 0 hits on touched files;
build OK, /investments/tax static. HARD STOP: no commit.

## Shipped phase: Tax UI Pass 3B (combined summary table, grouped Harvest Plan, refDate/localStorage fixes)
Status: [x] VERIFIED — owner browser check PASSED (together with Pass 3C).
Touched: components/investments/TaxHarvesterBrowser.tsx (rewrite) + NEW
components/investments/TaxSummaryTable.tsx. Engine read-only.
1. [x] Hydration-safe refDate (post-mount state via toISODate) passed as 4th
   arg to computeTaxReport; per-owner brought-forward STCL/LTCL losses in
   localStorage 'my_finance_tax_bf_losses_v1' (try/catch guarded), collapsed
   "Brought-forward losses" panel with ₹ inputs + Clear; 'nps' owners filtered
   from the dropdown.
2. [x] Controls: FY select + NPS pill + FY countdown pill (getFyDaysRemaining,
   amber ≤30d, title "Aim ~Mar 25 for settlement").
3. [x] TaxSummaryTable hero: Account (PAN) | LTCG Used/₹1.25L bar | Headroom |
   Est. Max Tax-Free Sell | Current Tax (incl 4% cess) | Net Tax Saved (+
   gross−friction subtext); bold Family Total footer from familyTotals; row
   click drills ?owner=, active-row highlight + "Show all PANs" reset.
4. [x] KPI strip captions (s.198/s.196, base+cess, non-equity caption).
5. [x] Harvest Plan tab: groupHarvestCandidatesByFund rows collapsed by
   default, chevron expands strict-FIFO lots (buyDate/daysHeld/units/cost vs
   price/LTCG/exitLoadWarning), Exit load + Pre-2018 FMV pills, keys
   `${owner}|${group_key}` parent / `${group_key}|${buyDate}|${buyTxnId}`
   child; locked ELSS notice; empty/exhausted states kept.
6. [x] Realized Gains: bucket pills + advanceTaxBucket badge column; keys
   `${group_key}|${sellTxnId}|${buyTxnId}`.
7. [x] Footer disclaimer (FISO estimate, surcharge/DP/brokerage excluded,
   broker Tax P&L / CAMS / KFintech, T+1 buyback).
Gates: tsc exit 0; lint 19 (13e/6w) = baseline, 0 hits on touched files;
build OK, /investments/tax static. HARD STOP: no commit.

## Shipped phase: Tax Engine Pass 3A (lib/investments/taxEngine.ts upgrade)
Status: [x] VERIFIED — exercised by the owner browser check of
/investments/tax (Pass 3B + 3C); engine outputs clean in console.
HARD STOP reached: no UI edits, no commit. Pass 3B binds to new exports
(groupHarvestCandidatesByFund, FamilyTotals, TurningLtcgLot, LossHarvestCandidate,
LockedElssLot, addMonthsISO, isLongTermEquity, getAdvanceTaxBucket,
getFyDaysRemaining, EXIT_LOAD_RULES, TaxReportOptions) — see progress.md.
Breaking: RealizedGainRow.buyTxnId + HarvestCandidate.buyTxnId changed
number → string (UI uses them only in template literals — still compiles).
computeTaxReport 4th arg changed `today?: string` → `options?: TaxReportOptions`.

## Shipped phase: Tax Harvester UI — Pass 2
Status: [x] VERIFIED — covered by the owner browser check of /investments/tax.

1. [x] `app/investments/tax/page.tsx` (Suspense + AppShell wide, mirrors holdings page).
2. [x] `components/investments/TaxHarvesterBrowser.tsx` ('use client'): fetchAll
   holdings+txns, ?owner= scoping+URL sync, FY selector (default current FY),
   NPS-excluded pill, per-owner ₹1.25L exemption meters, KPI strip (LTCG/STCG/
   Est. Tax/Non-Equity), Harvest Candidates (default) + Realized Gains tabs with
   bucket pills, desktop tables + mobile cards, empty states, disclaimer footer.
3. [x] `InvestmentsSubNav.tsx`: added 'tax' section + Tax segment (preserves ?owner=/ ?asset=).

Zero new packages; no schema/SQL changes; /dad, /lite untouched.

Gates: tsc exit 0; lint 19 problems (13e/6w) = baseline, 0 hits on touched files;
build succeeded (/investments/tax prerendered static). HARD STOP: no commit until
owner browser verification.

## Parked phase: Daily Pulse & Overview Upgrades — Parts 1 + 2 of 2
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