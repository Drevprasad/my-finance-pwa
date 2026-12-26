# Task Plan

## Shipped phase: Ledger Calendar Pass 3 — Wire Ledger Calendar View & Daily Subtotals
Status: [x] VERIFIED — owner browser check on `/` PASSED (Ledger Calendar
View + day detail panel + EditTxnModal); `npm run build` exit 0. Committed as
`feat(ledger): add calendar view and daily subtotals`. Touched ONLY: NEW
`components/LedgerCalendar.tsx` + `app/page.tsx` edit. Engine
`lib/ledgerCalendar.ts` (Pass 2) UNTOUCHED. Zero new npm packages; zero
SQL/schema changes; /dad, /lite untouched.
- [x] NEW `components/LedgerCalendar.tsx` ('use client', pure presentation —
  NO fetching inside): props `{ txns, today, loading, truncated }`.
  - All grouping via the engine: `groupTxnsByDay` → `buildMonthGrid`
    (weekStartsOn=1) → `summarizeMonthBuckets`; `monthYearLabel(`${y}-${MM}-01`)
    from lib/dates.ts (takes an ISO string, not y/m).
  - Month grid: Mon–Sun header, 35/42 cells, out-of-month days dimmed; each
    in-month day cell is a min-h-10+ button: day number, In `+₹` emerald /
    Out `−₹` red `formatINRCompact` lines, blue transfer pill `⇄ N` when
    transferCount > 0, today ringed with `ring-2 ring-blue-500`.
  - Month summary strip: In / Out / Net (formatINRSigned) / transfers / active
    days / txns; amber `truncated` badge ("first 1,000") when the page fetch
    hit the cap.
  - Day-detail panel (selected day): date header, In/Out/Net mini-stats,
    transaction list with per-txn In/Out/transfer lines mirroring the
    `PostingAmounts` colour convention (system legs slate-400, negative
    red-400, positive emerald-400, `formatINRSigned`).
  - `onNavigate(dir)` / `onToday` / `onSelectDay` callbacks — month state
    lives in app/page.tsx; empty month shows a "no transactions" message.
- [x] `app/page.tsx` wiring:
  - `ledgerView: 'list' | 'calendar'` state; List/Calendar toggle buttons
    (aria-pressed) in the Transactions header; switching view clears
    `selectedIds`.
  - `calAnchor: { year; month } | null` (null ⇒ derive from anchor/today via
    `parseYearMonth`); `calYearMonth` memo; `stepCalMonth(dir)` via
    `shiftAnchor('monthly', firstIso, dir)` with future-month clamp (never
    beyond `today`'s month, same rule as `stepPeriod`); Today button resets
    `calAnchor` to null.
  - `loadCalMonth`: own month-scoped fetch (`LEDGER_SELECT`, voided +
    `kind != 'opening'` excluded, txn_date between first-of-month and
    `endOfMonthISO(from)`, txn_date desc, `.range(0, CAL_MONTH_CAP - 1)` with
    `CAL_MONTH_CAP = 1000` ⇒ truncated flag); staleness guard via `calReqSeq`
    ref (mirrors `txnReqSeq`/`summaryReqSeq`).
  - Auto-load `useEffect` deferred by `setTimeout(…, 0)` so the loader's
    setState is not synchronous in the effect body (avoids a NEW
    `react-hooks/set-state-in-effect` hit; same pattern as the existing
    debounce effect).
  - Period summary (In/Out/Net), search input and sort controls gated to
    `ledgerView === 'list'` — they don't apply to the month view.
Gates (exact): `npx tsc --noEmit` → exit 0, no output ✓; `npm run lint` → 19
problems (13 errors, 6 warnings) = baseline ✓; 0 hits on LedgerCalendar.tsx,
page.tsx down to only its 4 pre-existing `react-hooks/set-state-in-effect`
hits (119/124/138/276 — unchanged lines), no new hits on any line I touched ✓.
Owner browser verification PASSED. Pass 2 (`lib/ledgerCalendar.ts`)
[x] VERIFIED — exercised via the owner browser check of Pass 3; committed
together with Pass 3 in `feat(ledger): add calendar view and daily subtotals`.

## Shipped phase: Item 3 Fix — Clubbed Stock XIRR & Exited Stocks in Tab XIRR
Status: [x] VERIFIED — owner browser check PASSED (MF 8/8 1D change, Stocks
76/76 incl. MCX/FCL clubbed XIRR, tab XIRR 14.7%, clean console).
Committed in `feat(investments): add 1D change rollup, mfapi prev-NAV fallback, clubbed stock XIRR and refresh timestamps`.
- [~] `components/investments/HoldingsDetailTable.tsx`: removed the
  `isStockGroup ? null` gate (and the now-unused `isStockGroup` const) on the
  grouped parent row — it now renders `xirr={group.xirr}` /
  `showXirr={group.xirr !== null}`, so clubbed STOCK groups (MCX, FCL) show
  the merged XIRR instead of a hard-coded em dash. Stale comment updated.
- [~] `components/investments/HoldingsBrowser.tsx`: the Stock-tab (per asset
  tab) aggregate XIRR no longer filters transactions by `classKeys`
  (current-holdings instrument_key membership) — it now filters by
  `t.asset_class === activeAsset` + owner (mirroring AssetClassCards), so
  fully-exited positions' buys/sells/dividends are included; the inline
  flow-building loop was replaced with `aggregateXirrMinor(classTxns,
  classRows, today)`. `TxnLite` gained `asset_class`; the PostgREST select
  list includes it. `today` remains hydration-safe (null until mounted ⇒ XIRR
  null).
- Untouched: vrExcelParser.ts, xirr.ts, /dad, /lite, WealthTrajectory,
  FutureSimulator, CSV import. Zero new npm packages; zero SQL/schema changes.
Gates (exact): `npx tsc --noEmit` exit 0 ✓; `npm run lint` 19 problems
(13 errors, 6 warnings) = baseline with 0 hits on HoldingsBrowser /
HoldingsDetailTable ✓; `npm run build` exit 0, `/investments/holdings`
prerendered static (○) ✓.
Owner browser verification PASSED: MCX/FCL parent + child XIRR rendered;
Stocks & ETFs tab XIRR shows the merged rate.

## Shipped phase: Refresh Timestamp pass ("Last Refreshed" captions)
Status: [x] VERIFIED — owner browser check PASSED on /investments,
/investments/holdings, /investments/benchmark (timestamps + clean console).
Committed in `feat(investments): add 1D change rollup, mfapi prev-NAV fallback, clubbed stock XIRR and refresh timestamps`.
- [~] NEW `lib/investments/formatRefreshTime.ts` ('use client'): `formatRefreshDateTime`
  (en-IN + pinned Asia/Kolkata, formatToParts → `22 Dec, 09:38 AM`, null on
  invalid), `latestUpdatedAt` (max updated_at among priced rows),
  `readLastRefreshAt`/`writeLastRefreshAt` (localStorage
  `my_finance_prices_refreshed_at_v1`, try/catch guarded) and
  `useLastManualRefreshAt` (useSyncExternalStore, server snapshot null →
  hydration-safe, same pattern as the persisted holdings sort).
- [~] `app/api/holdings/refresh/route.ts`: `RefreshResult` += `refreshedAt: string`
  (reuses the existing `stampedAt` server clock; additive response field only —
  no SQL/schema change).
- [~] `LivePricesButton.tsx`: on success prefers server `refreshedAt` (falls back
  to local clock), writes the localStorage stamp, and shows a muted
  `Refreshed 22 Dec, 09:38 AM` caption beside the button (post-mount only).
- [~] `HoldingsBrowser.tsx`: Current Value subline now
  `Prices as of 22 Dec · Refreshed 22 Dec, 09:38 AM` — newer of
  `latestUpdatedAt(scopedRows)` and the localStorage stamp; hidden until
  hydration since rows are null during SSR.
- [~] `BenchmarkBrowser.tsx`: now captures `fetchedAt` from
  /api/investments/benchmark (was discarded) and shows an
  `Index data: 22 Dec, 09:38 AM` muted pill (min-h-10, slate-700 border) in the
  controls strip after the PME pill.
Gates (exact): `npx tsc --noEmit` exit 0 ✓; `npm run lint` 19 problems
(13 errors, 6 warnings) = baseline, grep of touched files → 0 hits ✓
(one transient exhaustive-deps warning on the new HoldingsBrowser useMemo
was removed by computing inline — back to baseline); `npm run build` exit 0,
all routes as before (/investments/* static, both APIs dynamic) ✓.
Zero new npm packages; zero SQL/schema changes; /dad, /lite, WealthTrajectory,
FutureSimulator, CSV import untouched.
Owner browser verification PASSED (refresh timestamps visible on all three pages).

## Shipped phase: Holdings Desktop Polish Pass 2 (sort bar, 4-card strip, 1D change + freshness columns)
Status: [x] VERIFIED — owner browser check PASSED on /investments/holdings
(sorted persistence across reload, stale-price captions, 1D change values;
MF 8/8 + Stocks 76/76 rows priced).
Committed in `feat(investments): add 1D change rollup, mfapi prev-NAV fallback, clubbed stock XIRR and refresh timestamps`.
- [~] `components/investments/HoldingsDetailTable.tsx`:
  - New helpers: `STALE_PRICE_DAYS = 7`, `isStalePrice` (UTC date diff),
    `rowDayChangeOf` (wraps `computeRowDayChange`; pct base =
    `Math.round(prev_close_minor * units)`), `daysBetweenISO`.
  - `NumericCells`: new always-visible **1D change** cell (signed ₹ + one-decimal
    % subline, slate/emerald/red tone) and reworked **LTP** cell (₹ + `shortDate`
    caption, amber when stale >7 days); freshness suppressed when `today` is null.
  - New sort columns: `dayChange` and `name` (Instrument header now sortable,
    `left`-aligned); `SORT_METRICS` may return strings for the name column.
  - Sort persists across reloads in localStorage `my_finance_holdings_sort_v1`
    via `useSyncExternalStore` (no setState-in-effect; cross-tab `storage`
    listener); default `{ col: 'value', desc: true }`. Removed the incoming-order
    fallback sort — the table always applies its own ordering now.
  - New optional `today?: string | null` prop, threaded through GroupRow/FlatRow/
    ChildRow. All pre-existing exported props/types kept.
- [~] `components/investments/HoldingsBrowser.tsx`:
  - Removed legacy `SortKey`/`SORT_OPTIONS`/sort `<select>` (column headers own
    sorting now); table receives `perfFiltered` rows directly.
  - Scoped 4-card strip (owner + asset class, ignoring search/chips):
    Current Value (+ "Prices as of" caption) | Unrealised P&L (% pill + XIRR
    subline via `formatXirr`) | 1D Change (`computeDayChange` from
    overviewMetrics: signed ₹ + % pill + "N of M holdings priced") | Invested.
  - Passes `today` (from `useToday`) to the detail table.
Gates: `npx tsc --noEmit` exit 0 ✓; `npm run lint` 19 problems (13e/6w) =
baseline, 0 hits on HoldingsBrowser/HoldingsDetailTable ✓; `npm run build`
OK, `/investments/holdings` prerendered static ✓.
Owner browser verification PASSED (sorted persistence across reload,
stale-price captions, 1D change values vs portfolio page).

## Shipped phase: Holdings Desktop Polish Pass 1 (1D Change & Freshness Rollup, pure TS)
Status: [x] VERIFIED — exercised by the owner browser check of Pass 2;
committed in `feat(investments): add 1D change rollup, mfapi prev-NAV fallback, clubbed stock XIRR and refresh timestamps`.
- [~] `lib/investments/groupHoldings.ts` (ONLY file edited):
  - `GroupableHoldingInput`: added optional `prev_close_minor?: number | null`
    (back-compat — InvestmentHoldingRow already has it, types.ts line 121).
  - NEW export `computeRowDayChange(row): number | null` —
    `Math.round(units * (price_minor - prev_close_minor))`, null when either
    price is missing (shared math for parent groups AND expanded children).
  - `GroupedHolding` gained: `dayChangeMinor` (sum over children with BOTH
    price+prev; null when no child has prev_close), `dayChangePct` (ratio
    dayChangeMinor/prevMarketMinor when base > 0, else null — ratio not %),
    `latestPriceMinor` + `latestPriceAsOf` (newest non-null price_as_of and
    its matching price_minor; null when no dated price).
  - All pre-existing exports/fields untouched (ltpMinor/priceAsOf kept as-is).
- Read-only notes for Pass 2: HoldingsBrowser (no props — internal state only,
  passes rows/xirrBy/computeGroupXirr to HoldingsDetailTable); detail table
  columns Instrument/Qty/Avg. cost/LTP/Invested/Cur. value/% of port./P&L/
  XIRR/⋮; SortCol union 'value'|'share'|'invested'|'pnl'|'xirr' (a 1D-change
  sort column would extend this in Pass 2).
Gates: `npx tsc --noEmit` exit 0 ✓; `npm run lint` 19 problems
(13e/6w) = baseline, 0 hits on groupHoldings.ts ✓.
HARD STOP: no UI edits, no commit. Pass 2 (HoldingsDetailTable/Browser wiring) pending.

## Shipped phase: Benchmark & Health Signals Pass 3 (UI: BenchmarkBrowser + HealthSignalsPanel + 4th nav tab)
Status: [x] VERIFIED — owner browser check PASSED on /investments/benchmark
(benchmark loading, Recharts, Health Signals; clean console).
Committed in `feat(investments): add PME benchmark comparison and portfolio health signals (/investments/benchmark)`.
- [~] `InvestmentsSubNav.tsx`: added `'benchmark'` to `InvestmentsSection` + Benchmark
  segment (preserves `?owner=`/`?asset=`, min-h-10 single bar).
- [~] NEW `app/investments/benchmark/page.tsx`: AppShell wide + Suspense wrapping
  `<BenchmarkBrowser />` (mirrors tax page).
- [~] NEW `components/investments/HealthSignalsPanel.tsx` ('use client', pure
  presentation): score badge (emerald ≥80 / amber 60–79 / red <60), severity
  filter pills All/Action/Watch/OK with counts, signal cards (severity pill,
  category, title, metricLabel .tabular, detail, collapsible affected items),
  muted benchmarkLoading note for Alpha Laggards, AMC concentration horizontal
  bars with formatINR + % of MF (amber >35%).
- [~] NEW `components/investments/BenchmarkBrowser.tsx` ('use client'):
  fetchAll holdings+txns, ?owner= URL sync (TaxHarvesterBrowser pattern),
  post-mount `today` via toISODate; ONE bearer-JWT fetch of
  `/api/investments/benchmark?from=<earliest txn_date>` (seriesMap/fetchedAt/
  loading/error state, Retry on error, per-symbol amber warning chips); scope
  pills Equity Only (Fair) default | All Assets + PME info pill; memoized
  computeBenchmarkComparison (only once today set + ≥1 series with points) +
  computeHealthSignals (runs while benchmark loading, comparison null); two-tab
  switcher (Benchmark & Alpha default | Health Signals + score pill). Tab 1:
  hero strip (Portfolio XIRR formatXirr/xirrTone, Net Invested, Current Value,
  skippedTxnCount note), 3 benchmark cards (TRI proxy pill, Benchmark XIRR,
  Alpha ±X.X% p.a., Wealth Diff with ahead/behind), price-return footnote,
  Recharts ComposedChart h-280 (dashed slate Net Invested vs solid blue PME,
  emerald/amber ReferenceDot for actual value, dark-slate formatINR tooltip),
  per-holding alpha >1Y table (desktop) / cards (mobile) with Laggards/
  Outperformers sort toggle and Owner column in Family view; keys include
  owner|instrumentKey|name; empty state for <365-day holdings.
Gates: tsc exit 0 ✓; lint 19 (13e/6w) = baseline, 0 hits on touched files ✓;
build OK, /investments/benchmark static ✓. Owner browser verification PASSED
(benchmark loading, Recharts chart, Health Signals; clean console).

## Shipped phase: Benchmark & Health Signals Pass 2 (engine + API, pure TS)
Status: [x] VERIFIED — exercised by the owner browser check of Pass 3;
committed in `feat(investments): add PME benchmark comparison and portfolio health signals (/investments/benchmark)`.
- [~] NEW `app/api/investments/benchmark/route.ts` (GET): bearer-JWT auth mirroring
  holdings/refresh; `from` (YYYY-MM-DD, default 10y ago) + `symbols` whitelist ONLY
  `^NSEI`,`^BSESN`,`NIFTYBEES.NS` (400 on unknown); yahooGetJson v8 chart with
  period1/period2/interval=1d (7-day buffer before `from`); adjclose → quote fallback;
  UTC+5:30 date keys, deduped ascending; 6h in-memory cache keyed `${symbol}|${from}` +
  `Cache-Control: private, max-age=3600`; per-symbol `error`, never a 500 for one failure.
- [~] NEW `lib/investments/benchmarkEngine.ts` (pure TS): BenchmarkSymbol/BenchmarkScope/
  BenchmarkPoint/BenchmarkSeries types; lookupCloseOnOrBefore (binary search + 7-day
  after-fallback); computeBenchmarkComparison (scope filter, Portfolio XIRR via
  aggregateXirrMinor, per-symbol PME simulation, alpha, wealth diff, month-end timeline,
  per-holding alphas for holdings held >365 days).
- [~] NEW `lib/investments/healthSignals.ts` (pure TS): computeHealthSignals → 8 Indian-
  portfolio checks (stock/fund/AMC concentration, regular-plan drag, allocation balance,
  stale prices, clutter, 1Y alpha laggards), 0–100 score, amcBreakdown, regularPlanHoldings,
  staleHoldings.
- `livePrices.ts` UNCHANGED (yahooGetJson was already exported at line 200).
Gates: tsc exit 0 ✓; lint 19 (13e/6w) = baseline with 0 hits on the 3 new files ✓.
Owner browser verification PASSED via Pass 3.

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
- SGB update flow (Sync API + Manual price API + SGBs-tab UI): [~] BUILT
  (unverified); gates green; owner browser check pending; uncommitted; see the
  parked section below for detail.
- fix/mf-prev-close — MF true prev-session NAV (mfapi.in data[1]) + 4-decimal
  NAV rounding (nearest paisa, not truncated): [~] BUILT (unverified) on branch
  `fix/mf-prev-close` (tsc clean, lint 19 = baseline / 0 touched-file hits, build OK);
  pending owner Refresh Prices check; uncommitted. NOTE: supersedes the old
  "no mfapi.in source exists" note in Completed phases below — mfapi.in is now a
  real source in `lib/investments/livePrices.ts` (`fetchMfApiLatestAndPrev`) with
  NAVAll.txt roll-forward as the graceful fallback.
- Phase 7B-1 Part B — .csv UI wiring (HoldingsUpload only): [~] BUILT
  (unverified); browser upload NOT run.
- Phase 5 — Symmetric Family Aggregation & Cash Isolation (5A+5B): [~] BUILT
  (unverified); pending owner browser check; uncommitted.

## Completed phases (collapsed)
- MF 1D change fallback ("mfapi prev-NAV fallback"): [x] VERIFIED — owner
  browser check passed (MF 8/8 rows carry 1D change). NOTE: no `mfapi.in`
  source exists in the codebase (repo-wide grep: 0 hits); the actual mechanism
  is the refresh-route roll-forward — the stored `price_minor` becomes
  `prev_close_minor` when the AMFI feed date strictly advances
  (`app/api/holdings/refresh/route.ts` AMFI + NPS sections) — committed in
  `feat(investments): add 1D change rollup, mfapi prev-NAV fallback, clubbed stock XIRR and refresh timestamps`.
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
## Quick links: Tax & Benchmark on /investments Overview header
Status: [x] VERIFIED — covered by the owner browser check of /investments.
Committed in `feat(investments): add PME benchmark comparison and portfolio health signals (/investments/benchmark)`.
- [~] `PortfolioSection.tsx`: two quick links (Tax, Benchmark) added to the
  Overview CardTitle right-slot next to LivePricesButton; dark slate pill style
  (min-h-10, focus:ring-2 focus:ring-blue-400/60), `?owner=` preserved
  (encodeURIComponent; dropped for 'all' = Family), matching SubNav pattern.
Gates: tsc exit 0; lint 19 (13e/6w) = baseline, 0 hits on PortfolioSection.
Owner browser verification PASSED.

## Shipped fix: duplicate key in HealthSignalsPanel + multi-owner affectedItems
Status: [x] VERIFIED — owner browser check of /investments/benchmark PASSED
(zero console errors after reload). Committed in `feat(investments): add PME benchmark comparison and portfolio health signals (/investments/benchmark)`.
- [~] `HealthSignalsPanel.tsx`: affected-item <li> key is now
  `${signal.id}-${idx}-${item}` (was `item` — React duplicate-key when the
  same string appears twice in one list).
- [~] `lib/investments/healthSignals.ts`: added `isMultiOwner` / `labeledName`
  / `dedupe`. In the Family view (holdings span >1 portfolio_owner),
  holding-level affected lists (single-stock, regular plans, stale, tiny,
  alpha laggards) render `${name} (${ownerLabel})`; fund-level lists stay
  bare names but every affectedItems list is order-preserving deduped.
Gates: tsc exit 0; lint 19 (13e/6w) = baseline, 0 hits on touched files;
build OK. Owner browser verification PASSED (zero console errors).

## Parked phase: SGB update flow (Sync API + Manual price API + SGBs-tab UI)
**Status:** [~] BUILT (unverified) — tsc/lint/build clean
Goal: dedicated SGB update flow — dev-only NSE sync route, manual price PATCH route,
and SGBs-tab controls (Sync SGB (NSE) + Edit Price in dev; Update Price modal in prod).
- [x] Phase 1: `app/api/holdings/sync-sgb/route.ts` (POST, nodejs runtime, dev-only 403
  guard, execFile python 45s timeout, CDP-9222 hint on failure).
- [x] Phase 2: `app/api/holdings/sgb-price/route.ts` (PATCH, bearer-JWT auth, validate
  id/price/prev/date, INR→paise, update investment_holdings with price_source 'manual').
  ⚠ KNOWN: deployed price_source CHECK likely rejects 'manual' (findings.md) — route
  surfaces the DB error; schema widening requires owner approval (NOT done).
- [x] Phase 3: NEW `components/investments/SgbUpdateControls.tsx` + wire into
  HoldingsBrowser when activeAsset === 'sgb' (modal: row select if >1 row, LTP/prev/
  date pre-filled; Escape/backdrop close; cursor-pointer + focus rings; SVG icons).
- [x] Phase 4: gates — `npx tsc --noEmit`, `npm run lint` (baseline 24 problems per
  AGENTS.md), `npm run build`. Mark [~] BUILT (unverified); owner browser check +
  only-then [x] DONE.
Next Step: owner browser check on /investments/holdings → SGBs tab; then owner may mark [x] DONE + commit.

## Active phase: Monthly Investing Discipline & Investment Rate card (/investments)
**Status:** [~] BUILT (unverified) — tsc/lint/build clean
Redesigns the old stacked-area WealthTrajectory card into a dual-axis monthly
discipline chart. Zero new SQL (reuses the shared `dashboard_summary` RPC),
zero new packages; /reports, /dad, /lite untouched.
- [x] NEW `components/investments/WealthTrajectory.tsx`: header hero Investment
  Rate % (period `sum(invested)/sum(income)`) + Total Invested / Total Income /
  Avg-per-month KPIs; 3M/6M/1Y/All selector kept (aria-pressed, cursor-pointer,
  focus rings); dual-axis combo chart — slate income bars + emerald/rose
  net-invested bars on the ₹ axis (formatINRCompact ticks), blue investment-rate
  % line with dots + dashed period-average ReferenceLine on the right axis;
  tooltip shows Month / Income / Net invested / Rate (— when income is 0);
  month axis spans first-data → current month with honest zero gaps.
- [x] ~~5-bucket live allocation footer~~ REMOVED per owner request: the top
  Current Value card on /investments already renders the asset allocation bar,
  so the footer was redundant. Removed with it: the `alloc` state, `AllocBucket`
  /`AllocData` /`BucketKey` types, `BUCKET_META`, the `investment_holdings`
  fetch, the `net_worth_trajectory` RPC call, and the `InvestmentHoldingRow` /
  `NetWorthTrajectory` imports. Component now fetches ONLY monthly income
  (`dashboard_summary`) + investment transactions (`investment_transactions`).
- [x] `app/investments/page.tsx`: import repointed to the new file (line 9);
  old `components/reports/WealthTrajectory.tsx` deleted — grep confirms no
  stale imports remain.
Gates (exact): `npx tsc --noEmit` exit 0 ✓; `npm run lint` 19 problems
(13 errors, 6 warnings) = the 19-problem baseline recorded in recent phases
(AGENTS.md still documents 24 — stale), 0 hits on the new file ✓;
`npm run build` exit 0, /investments prerendered static (○) ✓.
Next Step: owner browser check on /investments (hero rate, dual-axis chart,
tooltip, timeframe pills); then owner may mark [x] DONE + commit.
