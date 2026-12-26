# Progress Log (fresh — history in docs/progress-archive.md)

## 2026-12-26 — WealthTrajectory: LIVE ALLOCATION footer removed — [~] BUILT (unverified), gates green, NOT committed
Owner follow-up on the discipline card: the top Current Value card on
/investments already renders the asset allocation bar, so the card's 5-bucket
footer was redundant. Touched ONLY components/investments/WealthTrajectory.tsx
(372 lines, down from ~460).
- Removed: the entire "Live allocation" footer JSX (bar, bucket list, unpriced/
  FD/liquid-cash footnotes); the `alloc` state + `setAlloc` reset; `AllocBucket`,
  `AllocData`, `BucketKey` types; `BUCKET_META`; the `investment_holdings`
  fetch; the `net_worth_trajectory` RPC call; `InvestmentHoldingRow` and
  `NetWorthTrajectory` imports. Error check simplified to `summaryRes.error`
  only (trajRes gone).
- Component now fetches exactly two sources: `dashboard_summary` (monthly
  income) and `investment_transactions` (buys − redemptions). Doc comments
  updated to point at the Current Value card for allocation.
- Gates: `npx tsc --noEmit` clean ✓; `npm run lint` 19 problems (13e/6w) =
  baseline, 0 hits on WealthTrajectory.tsx ✓; `npm run build` exit 0, 17 routes,
  /investments static ✓.
HARD STOP: still uncommitted; owner browser check pending.

## 2026-12-26 — Monthly Investing Discipline & Investment Rate card — [~] BUILT (unverified), gates green, NOT committed
Redesigned the /investments WealthTrajectory card (was a flat stacked-area net-worth
chart) into a dual-axis "Monthly Investing Discipline & Investment Rate" card.
Touched ONLY: NEW components/investments/WealthTrajectory.tsx, one import line in
app/investments/page.tsx, deleted components/reports/WealthTrajectory.tsx.
Zero new packages; zero SQL/schema changes (no new RPC — reuses `dashboard_summary`
and `net_worth_trajectory`); /reports, /dad, /lite untouched.
- Data wiring (all client-side, zero SQL): monthly income from the shared
  `dashboard_summary` RPC (`by_period`, same source /reports uses); net invested
  per month from `investment_transactions` (buys − redemptions, `amount_minor` is
  negative paise so invested = `−amount_minor` for buys, owner-filtered;
  dividends/switches excluded); allocation from `investment_holdings` (priced
  market value by asset_class: mf/stock/nps/sgb) + liquid cash from the latest
  `net_worth_trajectory` month; FD kept as a separate footnote, unpriced holdings
  counted ₹0 with a caption.
- UI: hero Investment Rate % + Total Invested / Total Income / Avg-per-month KPIs;
  3M/6M/1Y/All pills kept (aria-pressed, cursor-pointer, focus-visible rings);
  dual-axis ComposedChart — slate income bars + emerald/rose net-invested bars
  (₹ axis, formatINRCompact ticks) + blue rate-% line with dots and a dashed
  period-average ReferenceLine (right axis); tooltip Month/Income/Net invested/
  Rate (— when income is 0); month axis spans first-data → current month so gaps
  render as honest zero months; 5-bucket allocation footer (MF emerald, Stocks
  blue, NPS indigo, SGBs amber, Liquid cyan — AssetClassCards ramps) with ₹ + %
  per bucket and aria-label on the bar.
- Gates (exact): `npx tsc --noEmit` exit 0, no output ✓; `npm run lint` → 19
  problems (13 errors, 6 warnings) = the baseline recorded in recent phases
  (AGENTS.md's 24-problem figure is stale); grep → 0 hits on the new file ✓;
  `npm run build` exit 0, /investments prerendered static (○) ✓.
HARD STOP: no commit. Owner browser check pending on /investments (hero rate,
dual-axis chart + tooltip, timeframe pills, allocation footer, console clean).

## Ledger Calendar Visual Craft Audit — [x] VERIFIED, committed
Applied Deft audit fixes #1–#6 + screenshot polish to components/LedgerCalendar.tsx
ONLY (+ docs/DESIGN_MASTER.md §1 expense token red-400 → rose-400).
- #1 contrast: summary-strip meta text-slate-500 → text-slate-400.
- #2 canonical expense token: PostingLines text-red-400 → text-rose-400;
  DESIGN_MASTER §1 aligned to rose-400.
- #3 badges: KIND_BADGE_CLS transfer purple → blue ramp, refund teal →
  emerald ramp (approved ramps only).
- #4 type floor: ⇄ pill text-[10px] → text-[11px]; cell subtotals
  text-[11px] → text-xs.
- #5 ghost tier: out-of-month day number text-slate-600 → text-slate-300
  (cell opacity-40 is the single dimming mechanism).
- #6 weekday headers: text-[11px] uppercase tracking-wide text-slate-400.
- Screenshot polish: today = tight circular badge (w-6 h-6 rounded-full
  bg-blue-500 text-white); cell re-anchored (day + ⇄ pill top row via
  flex justify-between, income/expense subtotals mt-auto bottom-right);
  day-detail formatINR + PostingLines system-leg hiding were already in
  place — verified, no change needed.
- lib/ledgerCalendar.ts, app/page.tsx, /dad, /lite, WealthTrajectory,
  FutureSimulator, CSV import untouched; zero new packages.
- Gates: `npx tsc --noEmit` clean; `npm run lint` 19 problems (≤ 19 baseline,
  0 hits on LedgerCalendar.tsx); `npm run build` exit 0, all 15 routes.
- Owner browser verification PASSED on `/` (LedgerCalendar.tsx looks clean).
- Committed as `polish(ledger): refine calendar typography, color tokens
  and cell layout` — staged ONLY components/LedgerCalendar.tsx,
  docs/DESIGN_MASTER.md, progress.md, AGENTS.md. AGENTS.md gained the
  rose-400 canonical-token gotcha (cursor/aria-pressed/glyph rule already
  present).

## Ledger Calendar Pass 2 + 3 — [x] VERIFIED, committed
Owner browser verification PASSED on `/` (Ledger Calendar View: month nav,
day cells with In/Out + transfer pills, today ring; day-detail panel; and the
EditTxnModal opened from a calendar day). `npm run build` exit 0 (previously
omitted from Pass 3 output; re-run clean, all routes as before).
Committed as `feat(ledger): add calendar view and daily subtotals` —
staged ONLY lib/ledgerCalendar.ts, components/LedgerCalendar.tsx,
app/page.tsx + task_plan.md / progress.md / ROADMAP.md / AGENTS.md.
`/dad`, `/lite`, WealthTrajectory.tsx, FutureSimulator.tsx and CSV import
untouched.

## Ledger Calendar Pass 3 — [~] BUILT (unverified), gates green, NOT committed
Wires the Pass-2 engine into the ledger. Touched ONLY NEW
components/LedgerCalendar.tsx + app/page.tsx. Engine untouched; zero new
packages; zero SQL/schema changes; /dad, /lite untouched.
- LedgerCalendar.tsx ('use client', pure presentation): props
  `{ txns, today, loading, truncated }`; groupTxnsByDay → buildMonthGrid
  (weekStartsOn=1) → summarizeMonthBuckets; month label via
  `monthYearLabel(`${y}-${MM}-01`)` (lib/dates.ts takes an ISO string, NOT
  (year, month) — first tsc run caught the parseYearMonth `{year;month}`
  return shape too, fixed before gates).
  - Day cells: min-h-10 buttons, out-of-month dimmed, In/Out formatINRCompact
    lines, blue `⇄ N` transfer pill, today ring-blue-500 ring, selection
    ring-blue-400 + bg-slate-800/60.
  - Month summary strip (In/Out/Net formatINRSigned, transfers, active days,
    txns) + amber truncated badge; day-detail panel lists the day's txns with
    per-txn posting lines mirroring the PostingAmounts colour convention
    (system slate-400 / negative red-400 / positive emerald-400).
  - Callbacks onNavigate/onToday/onSelectDay — all month state lives in the
    page; component fetches nothing.
- app/page.tsx: `ledgerView` list|calendar toggle (aria-pressed, clears
  selectedIds on switch); `calAnchor` + `calYearMonth` memo (anchor → today
  via parseYearMonth); `stepCalMonth` clamps to the future via shiftAnchor +
  today's month (same rule as stepPeriod); Today button resets calAnchor.
  - `loadCalMonth` — separate month-scoped fetch (LEDGER_SELECT, voided +
    opening excluded, firstIso…endOfMonthISO, `.range(0, 999)` with
    CAL_MONTH_CAP=1000 ⇒ truncated), calReqSeq staleness guard mirroring
    txnReqSeq/summaryReqSeq.
  - Auto-load effect wraps `void loadCalMonth()` in setTimeout(…,0): the
    direct call added a NEW react-hooks/set-state-in-effect error (20 problems
    on first lint run); the timeout form matches the existing debounce effect
    and drops back to baseline 19.
  - Period summary / search / sort controls gated to `ledgerView === 'list'`.
Gates (exact): `npx tsc --noEmit` exit 0, no output ✓; `npm run lint` → 19
problems (13 errors, 6 warnings) = baseline ✓; eslint on the two touched files:
0 hits in LedgerCalendar.tsx, page.tsx has only its 4 pre-existing
set-state-in-effect hits (119/124/138/276, unchanged lines) ✓.
HARD STOP: no commit. Owner browser check pending: month prev/next/Today
(future clamp), day selection + detail panel, today ring, transfer pills,
truncated badge, empty-month message.

## Ledger Calendar Pass 2 — [~] BUILT (unverified), gates green, NOT committed
NEW lib/ledgerCalendar.ts ONLY (pure TS engine, no UI yet).
- Step 1 read-only checks (VERIFIED): lib/types.ts TxnRow/PostingRow/TxnKind;
  lib/dates.ts addDaysISO/startOfMonthISO/endOfMonthISO/monthRange all pure UTC;
  app/page.tsx lines 271–275 `getTxnAmount` = first posting with
  `accounts?.type !== 'expense' && !== 'income'`, fallback `postings[0]`,
  `Math.abs(... ?? 0)` — txnMagnitudeMinor mirrors it exactly (PostingAmounts
  line ~973 uses the same isSystem predicate).
- Exports: DayBucket / CalendarCell / MonthBucketSummary; txnMagnitudeMinor;
  groupTxnsByDay (voided + opening skipped; transfer never touches
  income/expense/net; netMinor recomputed after grouping); sortedDayBuckets;
  buildMonthGrid (UTC getUTCDay on `${firstIso}T00:00:00Z`, weekStartsOn default
  Monday, padded to 35/42 cells, bucket ?? null per cell); summarizeMonthBuckets
  (strict `YYYY-MM` prefix); parseYearMonth (null-safe).
- Hygiene: no argument-less `new Date()`, no local-tz reads; integer paise only;
  local `pad` helper (lib/dates.ts does not export one). No new packages, no SQL.
Gates (exact): `npx tsc --noEmit` exit 0 ✓; `npm run lint` → 19 problems
(13 errors, 6 warnings) = baseline, grep → 0 hits on ledgerCalendar.ts ✓.
HARD STOP: no app/page.tsx or UI edits, no commit. Next: Pass 3 UI wiring awaits
owner "go".

## Refresh Timestamp pass — [~] BUILT (unverified), gates green, NOT committed
Adds "Last Refreshed" captions wherever live data shows. Touched ONLY:
NEW lib/investments/formatRefreshTime.ts, app/api/holdings/refresh/route.ts
(additive `refreshedAt` response field reusing the existing `stampedAt` clock —
no SQL/schema change), LivePricesButton.tsx, HoldingsBrowser.tsx,
BenchmarkBrowser.tsx. Zero new packages.
- formatRefreshDateTime: en-IN + PINNED Asia/Kolkata via formatToParts →
  "22 Dec, 09:38 AM"; null on empty/invalid. latestUpdatedAt: max updated_at
  among rows with finite non-null price_minor. localStorage key
  `my_finance_prices_refreshed_at_v1` with try/catch read/write +
  useSyncExternalStore hook (server snapshot null = hydration-safe; same
  pattern as the persisted holdings sort in HoldingsDetailTable).
- LivePricesButton: on success prefers server `refreshedAt`, falls back to
  local clock; writes stamp + shows `Refreshed …` caption beside the button.
- HoldingsBrowser: Current Value subline →
  `Prices as of … · Refreshed …` (newer of latestUpdatedAt(scopedRows) and the
  localStorage stamp).
- BenchmarkBrowser: was DISCARDING the API's `fetchedAt` (only payload.series
  read); now stores it and shows `Index data: …` muted pill in the controls
  strip (client-only state → null during SSR, no mismatch).
Gate note: first lint run after the edit showed 20 problems — the new
HoldingsBrowser useMemo deps on per-render `scopedRows` (exhaustive-deps
warning); fixed by computing the max inline (no memo) → back to 19 baseline.
Gates (exact): `npx tsc --noEmit` exit 0; `npm run lint` → 19 problems
(13 errors, 6 warnings) = baseline, 0 hits on all 5 touched files; `npm run
build` exit 0, 16/16 pages generated, /investments/* static, APIs dynamic.
HARD STOP: no commit — owner to verify the three captions in the browser
(/investments refresh button, /investments/holdings Current Value card,
/investments/benchmark Index data pill).

## Holdings Desktop Polish Pass 1 (groupHoldings rollup)
Status: [~] BUILT (unverified) — pure-TS only, no UI wired yet.
- VERIFIED: `InvestmentHoldingRow.prev_close_minor?: number | null` exists
  (lib/investments/types.ts line 121) — optional field on
  `GroupableHoldingInput` accepts it unchanged (back-compat).
- VERIFIED: `computeDayChange` convention (lib/investments/overviewMetrics.ts
  lines 24–40): per row `(price - prev) * units` summed only over rows with
  BOTH price>0 and prev>0; pct = dayChange/base (×100 there; the new group
  field is a raw RATIO per spec, e.g. -0.0084).
- EDITED `lib/investments/groupHoldings.ts` ONLY:
  - `GroupableHoldingInput` += `prev_close_minor?: number | null`.
  - NEW export `computeRowDayChange(row): number | null` —
    `Math.round(units * (price_minor - prev_close_minor))`, null if either
    missing (finite-checked); shared by group rollup and (in Pass 2) child rows.
  - `GroupedHolding` += `dayChangeMinor: number | null` (sum over children
    with BOTH prices; null iff no child has prev_close),
    `dayChangePct: number | null` (dayChangeMinor/prevMarketMinor when
    prevMarketMinor>0, else null — ratio),
    `latestPriceMinor: number | null` + `latestPriceAsOf: string | null`
    (newest non-null price_as_of and its matching price_minor; null when no
    dated price — reuses existing freshestPricedAmong).
  - Pre-existing exports/fields (ltpMinor, priceAsOf, xirr, etc.) untouched.
Gates: `npx tsc --noEmit` exit 0 ✓; `npm run lint` = 19 problems
(13 errors / 6 warnings) = baseline ✓, 0 lint hits on groupHoldings.ts ✓.
HARD STOP honored: no UI files edited, no commit.

## Benchmark & Health Signals Pass 2 (engine + API)
Status: [~] BUILT (unverified) — 2026-12-28.
- VERIFIED: `yahooGetJson` was ALREADY exported in lib/investments/livePrices.ts
  (line 200) — no edit needed there; livePrices untouched.
- NEW `app/api/investments/benchmark/route.ts`: GET; bearer-JWT per-request
  Supabase client (mirrors holdings/refresh lines 66–95), auth-only, reads
  nothing from Supabase; `from` param (YYYY-MM-DD, default 10y ago), 7-day
  Yahoo buffer before `from`; `symbols` whitelist ONLY ^NSEI/^BSESN/
  NIFTYBEES.NS → 400 on unknown; v8 chart period1/period2/interval=1d via
  yahooGetJson (retry/Origin/Referer plans reused); prefers
  indicators.adjclose[0].adjclose (split-adjusted, matters for NIFTYBEES),
  falls back to indicators.quote[0].close; nulls skipped; epoch→IST UTC+5:30
  date keys, deduped ascending; 6h module cache keyed `${symbol}|${from}` +
  `Cache-Control: private, max-age=3600`; mapLimit(…,3); returns
  `{ series, fetchedAt }` with per-symbol `error`; one failed symbol never 500s.
- NEW `lib/investments/benchmarkEngine.ts` (pure TS, no React/Supabase/network):
  types BenchmarkSymbol/BenchmarkScope/BenchmarkPoint/BenchmarkSeries/
  BenchmarkSeriesMap/BenchmarkComparison + BENCHMARK_SYMBOLS +
  isBenchmarkSymbol; lookupCloseOnOrBefore (binary search, 7-day after-fallback);
  computeBenchmarkComparison → portfolio XIRR (aggregateXirrMinor), net invested,
  priced market value, per-symbol PME simulation (outflows buy virtual units at
  close-on-or-before; inflows redeem capped at units with excess banked into
  virtualCashMinor; terminal = round(units×latestClose)+cash), Benchmark XIRR
  via xirrOf, Alpha, Wealth Diff, skipped counts, month-end timeline for the
  primary symbol (+ final point at `today`), holdingAlphas (holdingsXirrBy vs.
  exact-date PME XIRR, held >365 days, sorted by alpha ascending).
- NEW `lib/investments/healthSignals.ts` (pure TS): computeHealthSignals →
  score 0–100 (−12 action / −5 watch), counts, signals[] (8 checks: stock
  concentration >10/>15%, single-fund >25/>35%, AMC concentration >35% of MF
  value via 21-prefix AMC inference, Regular-plan drag, allocation balance via
  computeAssetMix Equity>90/Gold>20, stale/unpriced holdings, clutter long tail,
  1Y alpha laggards >3% p.a. below primary PME), amcBreakdown,
  regularPlanHoldings, staleHoldings; also exports inferAmc/isRegularPlan.
Gates: `npx tsc --noEmit` exit 0 ✓; `npm run lint` 19 problems (13 err/6 warn)
= baseline, 0 hits on the 3 new files ✓ (one transient unused-var warning in
benchmarkEngine.ts caught and fixed before finishing). Zero new packages; zero
SQL/schema changes; /dad, /lite, WealthTrajectory, FutureSimulator, CSV import
untouched. HARD STOP honoured: NO UI, NO InvestmentsSubNav.tsx change, NO commit.
Browser check NOT run (engine only — no page exists yet).
Next: Pass 3 UI (BenchmarkPanel + /investments/benchmark + 4th nav tab) awaits
owner "go" + exact signatures listed in the session summary.

## Action-First Tax & ₹1.25L LTCG Harvester (Part 1 of 2)
Status: [~] BUILT (unverified). Created `lib/investments/taxEngine.ts` ONLY —
pure FIFO tax engine: getIndianFY / getAvailableFYs, equity-vs-non_equity-vs-nps
classification reusing classifyAsset, FIFO RealizedGainRows filtered by FY,
per-owner OwnerTaxSummary (₹1.25L exemption, 12.5%/20% estimates), and
HarvestCandidate[] with suggestedSellUnits filling owner LTCG headroom.
Gate: `npx tsc --noEmit` clean (exit 0). No UI, no SQL, no new packages.
Part 2 (`/investments/tax` UI) NOT started. Awaiting owner "go" + browser check.

## Active phase: Daily Pulse & Overview Upgrades (Parts 1 + 2 of 2)
Status: [x] DONE — owner browser check PASSED on `/investments` (1-Day Change
"76 of 88 holdings priced", True Asset Mix, 12M Passive Income all clean).
tsc clean; lint = baseline 13 err/6 warn, 0 on touched files; build OK.

- DIAGNOSIS of "prev_close never populated" (2026-12-21, VERIFIED):
  1. The DB had NO writes between 2026-12-20T16:31:46Z (last bulk refresh,
     BEFORE the prev_close code existed) and this session — the owner's earlier
     clicks ran against the pre-fix route. Ran the REAL POST handler offline
     (tmp/refresh-run.mjs + tmp/alias-loader.mjs, Node 24 type-stripping,
     stubbed auth.getUser, anon JWT bearer): ok=true, updated=76, errors=[],
     yahoo asOf=2026-12-21; 76/88 rows now carry prev_close_minor.
  2. REAL bug found + fixed in fetchYahooQuote (lib/investments/livePrices.ts):
     on range=5d, Yahoo `chartPreviousClose` is the close BEFORE the window
     (~4 sessions back), NOT yesterday's close (VERIFIED TCS.NS: closes
     [2614.5,2630,2562.1,2495,2540,2527], cpc=2614.5, true prior close=2540).
     Fix: prevClose = second-to-last VALID daily close from
     indicators.quote[0].close; cpc/rmpc demoted to fallback only when <2
     valid closes. Re-ran the harness: all 76 stocks now store the prior
     session close (price_as_of 2026-12-21), 0 rows with prev==price.
  - MF rows keep prev_close NULL legitimately: AMFI latest NAV is still
    2026-12-20 (today's NAV publishes in the evening) → roll-forward fires
    only when the feed date advances. 1 SGB skipped by design.

- Part 1: `prev_close_minor` on `InvestmentHoldingRow`; Yahoo prev close captured
  in livePrices + refresh route; AMFI/NPS roll-forward only on date advance;
  `lib/investments/overviewMetrics.ts` created (3 pure functions).
- Part 2: `FamilyAccountCards` multi-select (`selectedOwners` Set +
  `onToggleOwner`/`onSelectFamily`); NEW `MemberFilterBanner`; NEW
  `DailyPulseStrip` (1-Day change, True Asset Mix bar, Passive Income 12M);
  `PortfolioSection` selection-scoped summaries; `?owner=` sync for single
  selection only.
- VERIFIED: unchanged-price branch of `app/api/holdings/refresh/route.ts`
  (lines 252-260) already backfilled `prev_close_minor` via `touch` + flush
  (lines 130-137, 347-361); holdings SELECT includes `prev_close_minor`
  (route.ts:112-114); `PortfolioSection` uses `select('*')` (lines 126/138).
- HYPOTHESIS (needs data check) for 1-Day change not lighting up: Yahoo returns
  null prevClose, OR `prev_close_minor == price_minor` (0% -> muted).
  Read-only SQL: `select id, name, portfolio_owner, price_minor, price_as_of,
  prev_close_minor, symbol from investment_holdings where asset_class='stock';`
- HARD STOP: awaiting owner browser verification before [x] DONE + commit.
- Session 2026-12-21 (prev_close diagnosis): root cause = owner's clicks ran
  before the fix existed (no DB writes since 2026-12-20T16:31:46Z) PLUS the
  chartPreviousClose semantic bug (4-sessions-back close). Both addressed:
  harness run of the real route handler verified 76/76 stocks priced with the
  correct prior-session close. Gates: tsc exit 0; lint baseline 13e/6w, 0 hits
  on lib/investments/livePrices.ts and app/api/holdings/refresh/route.ts.
  HARD STOP: owner to click Refresh Live Prices in the browser to confirm the
  1-Day Change tile lights up before [x] DONE + commit.

- 2026-12-21: Owner browser check PASSED on /investments — 1-Day Change tile
  ("76 of 88 holdings priced"), True Asset Mix, 12M Passive Income all clean.
  Removed scratch tmp/ harness dir. Phase marked [x] DONE and committed.

- 2026 Pass 2 (Tax Harvester UI): created app/investments/tax/page.tsx +
  components/investments/TaxHarvesterBrowser.tsx; added Tax tab to
  InvestmentsSubNav (union 'tax', segment preserves ?owner=/?asset=).
  Engine consumed read-only: computeTaxReport/getAvailableFYs/getIndianFY from
  lib/investments/taxEngine.ts. Gates: tsc 0; lint 19 (13e/6w) = baseline with
  0 hits on the three touched files; build OK, /investments/tax static.
  HARD STOP: no commit; owner to verify /investments/tax in browser.

- 2026 Fix (duplicate React key, /investments/tax): taxEngine now stamps
  buyTxnId on OpenLot/HarvestCandidate and sellTxnId+buyTxnId on
  RealizedGainRow (fields added; math unchanged). TaxHarvesterBrowser keys:
  harvest `${group_key}|${buyTxnId}` (desktop+mobile), realized
  `${group_key}|${sellTxnId}|${buyTxnId}` (index param dropped).
  Gates: tsc 0; lint 19 (13e/6w) baseline, 0 hits on touched files; build OK.
  HARD STOP: no commit; owner to reload /investments/tax + inspect the two
  2020-12-09 rows for INF879O01027.

## Tax Engine Pass 3A (lib/investments/taxEngine.ts only)
Status: [~] BUILT (unverified). Gate: `npx tsc --noEmit` exit 0;
`npx eslint lib/investments/taxEngine.ts` exit 0 (0 problems). HARD STOP:
no UI edits, no commit. Awaiting owner "go" for Pass 3B (UI wiring).
New exports: addMonthsISO, isLongTermEquity, getAdvanceTaxBucket,
getFyDaysRemaining, isElssLocked, ELSS_LOCK_MONTHS, EXIT_LOAD_RULES,
exitLoadWarningFor, isPreGrandfathering, GRANDFATHERING_CUTOFF,
estimateFrictionMinor, groupHarvestCandidatesByFund; types TaxReportOptions,
AdvanceTaxBucket, CgBucketRow, TurningLtcgLot, LossHarvestCandidate,
LockedElssLot, FundHarvestGroup, FamilyTotals, ExitLoadRule; new fields on
RealizedGainRow (advanceTaxBucket; buyTxnId now string), OwnerTaxSummary
(set-off + scheduleCgBuckets + harvest roll-ups; estimatedTaxMinor kept as
alias of estimatedTaxBaseMinor), HarvestCandidate (rupee + friction fields,
buyTxnId string), TaxReport (refDate, turningLtcgLots, lossCandidates,
lockedElssLots, familyTotals). NPS skipped by asset_class OR owner label.

## Tax UI Pass 3B (components/investments/TaxHarvesterBrowser.tsx + NEW TaxSummaryTable.tsx)
Status: [~] BUILT (unverified). Engine read-only. Rewrote the browser:
hydration-safe refDate (set post-mount), per-owner brought-forward STCL/LTCL
losses persisted in localStorage 'my_finance_tax_bf_losses_v1' (try/catch)
with collapsed panel + Clear, passed as computeTaxReport 4th arg
{refDate, broughtForwardLosses}; 'nps' owners normalized away; FY select +
NPS pill + FY countdown pill (amber ≤30d, "Aim ~Mar 25"); combined
TaxSummaryTable (LTCG-used/₹1.25L bar, headroom, max tax-free sell, tax incl
cess, net saved, bold Family Total footer, row-click ?owner= drill-down);
Harvest Plan tab uses groupHarvestCandidatesByFund with collapsed groups +
FIFO lot expansion (exit-load/pre-2018 pills) and Locked-ELSS notice;
Realized Gains tab has bucket pills + advanceTaxBucket badges; footer
disclaimer added.
Gates (exact): `npx tsc --noEmit` → exit 0 (clean); `npm run lint` →
"✖ 19 problems (13 errors, 6 warnings)" = baseline, grep confirms 0 hits on
TaxHarvesterBrowser.tsx / TaxSummaryTable.tsx; `npm run build` → exit 0,
15/15 pages generated, /investments/tax static.
HARD STOP: no commit. Owner to verify /investments/tax in browser
(Pass 3A + 3B) before [x] DONE.

## Pass 3C — 90-Day Radar & Losses, Schedule CG Q1–Q5, CSV Export & Print
Status: [~] BUILT (unverified). Pass 3B remains [~] (owner browser check
pending). Touched ONLY: components/investments/TaxHarvesterBrowser.tsx,
NEW components/investments/TaxRadarPanels.tsx, NEW lib/investments/taxExport.ts.
taxEngine.ts / bank CSV import / /dad / /lite untouched; zero new npm packages;
zero SQL changes.
- Tab 3 '90-Day Radar & Losses': TurningLtcgRadar (buyDate → ltcgEligibleDate,
  daysToLtcg pill, unrealized gain, STCG tax if sold now, est. tax saved with
  withinUnusedHeadroom badge: '20% → 0% inside ₹1.25L headroom' vs
  '20% → 12.5% rate gap', empty state) + LossHarvestPanel (STCL/LTCL badge,
  est. tax value, amber ₹1.25L Trap badge when isWastedLtcl, ITR-2/ITR-3
  8-year carry-forward reminder). Family/owner-scoped; desktop tables + mobile
  cards per DESIGN_MASTER (min-h-10, focus ring, tabular, formatINR).
- ScheduleCgTable above realized rows: summarizeScheduleBuckets sums
  OwnerTaxSummary.scheduleCgBuckets across visible owners into canonical
  Q1–Q5 order (AdvanceTaxBucket union); Total row + owner-level exemption
  caveat footnote; bucket pills + advanceTaxBucket column kept.
- taxExport.ts: buildTaxReportCsv → Per-Owner Summary (+Family Total),
  Harvest Plan lots, Realized Gains incl advanceTaxBucket; rupee decimals,
  RFC-4180 quoting, UTF-8 BOM; downloadTextFile via Blob + temp <a download>.
  Export CSV + Print / PDF buttons (window.print) in controls row, print:hidden.
Gates (exact): `npx tsc --noEmit` exit 0; `npm run lint` → 19 problems
(13 errors, 6 warnings) = baseline, 0 hits on the 3 touched files;
`npm run build` exit 0, /investments/tax prerendered static (15/15 pages).
HARD STOP: no commit — awaiting owner browser verification of the new tab,
Schedule CG table, CSV download and print preview.

## Pass 3B + 3C — browser verification PASSED (owner)
Owner verified /investments/tax in the browser: clean console, CSV export OK,
print preview OK. Passes 3A, 3B and 3C (incl. Pass 2 UI) marked [x] VERIFIED
in task_plan.md; Tax Harvester moved to shipped/verified in ROADMAP.md.
Committed: `feat(investments): add FY 2026-27 tax harvester, radar, schedule
CG and exports (/investments/tax)`.
Next queued milestone: Benchmark — XIRR vs. Nifty 50 / Sensex & Health Signals.

## Benchmark Pass 3 — BUILT (unverified), gates green, NOT committed
Pass 3 UI built on top of the Pass 2 engine/API:
1. [~] InvestmentsSubNav.tsx: 'benchmark' added to InvestmentsSection + 4th
   Benchmark segment (preserves ?owner=/ ?asset=).
2. [~] NEW app/investments/benchmark/page.tsx: AppShell wide + Suspense
   wrapping <BenchmarkBrowser /> (mirrors tax page).
3. [~] NEW components/investments/HealthSignalsPanel.tsx: score badge,
   severity filter pills, signal cards with collapsible affected items,
   benchmarkLoading note, AMC concentration bars (amber >35%).
4. [~] NEW components/investments/BenchmarkBrowser.tsx: fetchAll + ?owner= URL
   sync; single bearer-JWT fetch of /api/investments/benchmark?from=<earliest
   txn_date> with Retry; scope pills (equity_only default | all_assets); PME
   info pill + per-symbol error chips; memoized computeBenchmarkComparison /
   computeHealthSignals; two-tab switcher; hero strip; 3 benchmark cards with
   TRI proxy pill + Alpha + Wealth Diff ahead/behind; price-return footnote;
   Recharts ComposedChart (280px, dashed slate net-invested vs blue PME,
   emerald/amber ReferenceDot for actual value, dark-slate formatINR tooltip);
   per-holding alpha >1Y desktop table + mobile cards with sort toggle.
Gate results (exact):
- `npx tsc --noEmit` → exit 0, no output.
- `npm run lint` → 19 problems (13 errors, 6 warnings) = baseline; grep over
  full lint output shows 0 hits on BenchmarkBrowser / HealthSignalsPanel /
  InvestmentsSubNav / investments/benchmark.
- `npm run build` → compiled successfully; `/investments/benchmark` prerendered
  as static (○); /api/investments/benchmark dynamic (ƒ) as before.
HARD STOP: no commit. Awaiting owner browser verification of
/investments/benchmark (Yahoo benchmark loading, Recharts rendering, Health
Signals tab).

## Quick links on /investments Overview — BUILT (unverified), gates green
PortfolioSection CardTitle header now links to /investments/tax and
/investments/benchmark, preserving ?owner= (encoded, dropped for 'all').
- `npx tsc --noEmit` → exit 0, clean.
- `npm run lint` → 19 problems (13 errors, 6 warnings) = baseline; 0 hits on
  PortfolioSection.
HARD STOP: not committed; awaiting owner browser verification.

## Health signals duplicate-key fix — BUILT (unverified), gates green
- HealthSignalsPanel: <li> key includes signal.id + index + item.
- healthSignals.ts: owner context (ownerLabel) on holding-level affected
  items in the Family view; dedupe on every affectedItems list.
- `npx tsc --noEmit` → exit 0 (after fixing two call sites: signal-1 reduce
  seed {label}, signal-2 topItems name→label map).
- `npm run lint` → 19 problems (13 errors, 6 warnings) = baseline; 0 hits on
  HealthSignalsPanel/healthSignals.
- `npm run build` → compiled successfully; all routes as before.
HARD STOP: not committed; owner to reload /investments/benchmark and confirm
zero console errors.

## Holdings Desktop Polish Pass 2 — BUILT (unverified), gates green
Scoped 4-card strip + column-owned sorting + 1D change / price-freshness cells
on /investments/holdings. Zero new packages, zero SQL changes; only
HoldingsBrowser.tsx + HoldingsDetailTable.tsx touched.
- HoldingsDetailTable: `rowDayChangeOf` / `isStalePrice` (7-day staleness, UTC
  day diff) helpers; NumericCells gains an always-visible 1D change cell
  (signed ₹ + % subline) and an LTP cell with `shortDate` caption (amber when
  stale); sort extended with `dayChange` + `name` columns; sort state persisted
  in localStorage `my_finance_holdings_sort_v1` via `useSyncExternalStore`
  (SSR-safe, cross-tab sync, no setState-in-effect); default sort Cur. value
  desc; new optional `today` prop threaded to Flat/Group/Child rows.
- HoldingsBrowser: legacy sort dropdown (SortKey/SORT_OPTIONS) removed — column
  headers own sorting; strip rebuilt as Current Value (+ prices-as-of caption) |
  Unrealised P&L (% pill + XIRR subline) | 1D Change (overviewMetrics.
  computeDayChange: signed ₹ + % pill + "N of M holdings priced") | Invested;
  `today` passed to the table.
Gate results (exact):
- `npx tsc --noEmit` → exit 0, no output.
- `npm run lint` → 19 problems (13 errors, 6 warnings) = baseline; grep of full
  output → 0 hits on HoldingsBrowser/HoldingsDetailTable.
- `npm run build` → compiled successfully; `/investments/holdings` prerendered
  static (○).
HARD STOP: not committed. Awaiting owner browser verification (sort persists
across reload, stale-price amber captions, 1D change matches portfolio page).

## Item 3 Fix — Clubbed Stock XIRR & Exited Stocks in Tab XIRR — BUILT (unverified), gates green
Only HoldingsDetailTable.tsx + HoldingsBrowser.tsx touched (+ planning files).
- HoldingsDetailTable: dropped `isStockGroup ? null` gate on GroupRow XIRR —
  stock groups (MCX, FCL) now display the merged XIRR from computeGroupXirr
  instead of a hard-coded em dash; unused `isStockGroup` const removed.
- HoldingsBrowser: tab aggregate XIRR scope changed from
  current-holdings `instrument_key` membership (which silently dropped
  fully-exited stocks deleted on re-upload) to `asset_class === activeAsset`
  + owner filter, and the inline flow loop replaced with
  `aggregateXirrMinor(classTxns, classRows, today)` (same math as the
  portfolio cards); TxnLite + PostgREST select gained `asset_class`.
Gate results (exact):
- `npx tsc --noEmit` → exit 0, no output.
- `npm run lint` → 19 problems (13 errors, 6 warnings) = baseline; grep of
  full output → 0 hits on HoldingsBrowser/HoldingsDetailTable.
- `npm run build` → exit 0; `/investments/holdings` prerendered static (○).
HARD STOP: not committed. Awaiting owner browser verification: MCX/FCL parent
+ expanded child XIRR on /investments/holdings?asset=stock, and Stock tab XIRR
vs Value Research 16.3%.

## Browser verification PASSED — Benchmark, Health Signals, Holdings Polish, Timestamps, XIRR Fix
Owner reloaded and verified across /investments, /investments/holdings and
/investments/benchmark (clean console on all three).
- Holdings: MF 8/8 rows carry 1D change; Stocks 76/76 rows priced incl. clubbed
  MCX/FCL group XIRR on parent AND expanded child rows; Stocks & ETFs tab
  aggregate XIRR now 14.7% (asset_class-scoped flows incl. exited positions,
  via aggregateXirrMinor).
- Refresh timestamps ("Last Refreshed" / "Prices as of … · Refreshed …" /
  "Index data …") render on /investments, /investments/holdings and
  /investments/benchmark.
- Benchmark: page loads, benchmark series fetch + Recharts chart clean,
  Health Signals panel with zero console errors (duplicate-key fix confirmed).
Governance: task_plan.md phases marked [x] VERIFIED; ROADMAP.md moved Benchmark
& Health Signals + Holdings Desktop Polish to [x] DONE; AGENTS.md gotchas
added. NOTE (VERIFIED): no `mfapi.in` source exists anywhere in the codebase
(repo-wide grep: 0 hits) — MF prev_close is guaranteed by the refresh-route
roll-forward of the stored NAV when the AMFI feed date advances; the commit
message keeps the owner's wording per instruction.

HoldingsDetailTable polish (VERIFIED in browser on /investments/holdings, owner-confirmed): sticky opaque
thead/tfoot inside a max-h scroll wrapper, border-separate with td-level hairlines, rotating sort chevron
with hover affordance, and blue first-child accent on clubbed child rows; tsc clean, lint 19/0-on-file.

LedgerCalendar anti-slop audit fixes ([x] VERIFIED, owner-confirmed): P1 cursor-pointer on
nav/Today/day-cell/close/edit buttons; P1 aria-pressed={isSelected} on day cells; P2 edit ✏️ → ✎ glyph with
title="Edit transaction"; P2 title tooltip on truncated posting account names; P2 kind badge rounded→rounded-full,
text-[10px]→text-xs. Final polish: today pill hugs content (inline-flex w-fit); day-detail subheader uses exact
formatINR (compact kept in grid cells); PostingLines hides the balancing system leg (fallback to all postings).
Gates: tsc clean; lint 19 problems, 0 on LedgerCalendar.tsx; build succeeded.

## Module #1 Shell & Auth + ui.tsx Design Audit — [x] VERIFIED, committed
Branch polish/shell-auth. Applied approved Deft findings P1-1…P2-5:
P1-1 cursor-pointer added to shared btn primitive (components/ui.tsx);
P1-2 focus:ring-2 ring-blue-400/60 added to inputCls (components/ui.tsx);
P2-3 emoji nav icons 🏠📊⚙️👨📥📈 → inline monochrome stroke SVGs (w-4 h-4,
currentColor, aria-hidden) in components/AppShell.tsx (all 4 render sites);
P2-4 text-gray-500 → text-gray-400 on Field hint (ui.tsx) + /login footer;
P2-5 shell/page titles font-bold → font-semibold (AppShell.tsx ×2, /login h1);
brand mark weight kept bold. Card bg, /dad, /lite untouched.
Gates: npx tsc --noEmit clean; npm run lint 19 problems (13 errors, 6 warnings)
= baseline, 0 hits on touched files; npm run build succeeded.
Browser check by owner on polish/shell-auth PASSED (nav bar, buttons, /login).
Committed `polish(shell): add monochrome nav icons, btn cursor and input focus ring`
and merged to main; branch deleted.

## Module #2 Core Ledger Design Audit — [x] VERIFIED
Branch polish/core-ledger. Applied approved Deft findings P1-1…P2-8 across app/page.tsx,
components/EditTxnModal.tsx, components/DeleteAccountDialog.tsx, components/CategoryCombobox.tsx
(AccountCards.tsx audited-clean, untouched):
P1-1 emoji ✏️🗑️📥 → inline monochrome stroke SVGs (AppShell ICON pattern, w-4 h-4,
currentColor, aria-hidden) on mobile + desktop edit/void buttons and Import link;
P1-2 expense/negative amounts text-red-300/400 → text-rose-300/400 (PostingAmounts,
period Out/Net); Void-button hover:text-red-400 kept (danger semantics);
P1-3 EditTxnModal: role=dialog aria-modal aria-labelledby + initial focus + Escape close
(defaultPrevented guard so an open CategoryCombobox handles Esc first);
P2-4 cursor-pointer on ~12 buttons in app/page.tsx (range pills, steppers, Today, QA tabs,
Add note, view toggle, account chip, kind toggle, sort dir/select, edit/void);
P2-5 focus:ring-2 ring-blue-400/60 on qaFieldCls, search input, sort select;
P2-6 aria-pressed on range pills, QA type tabs, kind filter pills, EditTxnModal kind tabs;
P2-7 DeleteAccountDialog: Escape close + initial panel focus (tabIndex -1, never the
destructive button); cursor-pointer + focus ring on 5 action buttons;
P2-8 CategoryCombobox: option aria-selected=isCurrent, stable useId option ids +
aria-activedescendant on the search input, Escape/Tab stopPropagation so parent dialogs
don't close simultaneously. Zero logic/data changes, zero new deps.
Gates: npx tsc --noEmit clean; npm run lint 19 problems (13 errors, 6 warnings) = baseline,
diff vs stashed baseline shows only line-number shifts on pre-existing page.tsx errors, 0 new hits;
npm run build 16/16 static pages.
Browser check by owner on polish/core-ledger PASSED. Committed `polish(ledger): monochrome
row icons, rose tokens and modal/combobox a11y`; merged to main; branch deleted.

## Module #3 Reports Design Audit — [x] VERIFIED
Branch polish/reports. Applied approved Deft findings #1–#7 across app/reports/page.tsx,
components/ReportFilters.tsx, components/reports/PeriodKpiRow.tsx, CashflowCombo.tsx,
SpendingBreakdown.tsx, SpendingPace.tsx (SnapshotStrip audited-clean, untouched;
WealthTrajectory/FutureSimulator out of scope):
#1 emoji ✏️🗑️ row icons → inline monochrome stroke SVGs (app/page.tsx ICON pattern,
as const, w-4 h-4, currentColor, aria-hidden) in min-h-9/min-w-9 buttons;
#2 expense/negative tokens red-300/400 → rose-300/400 (compact bar, list totals, negative
postings, Kpi deltas/Expenses accent/Savings rate, over-pace badges bg-rose-900/50);
error banners (SpendingPace:286) + destructive hovers (void, clear-all, chip ×) kept red;
#3 cursor-pointer + focus:ring-2 ring-blue-400/60 on raw buttons (mode tabs, year picker,
presets, month grid w/ disabled:cursor-not-allowed, year buttons, Change, Clear all, kind
toggle, sort dir, row actions, chips; SpendingPace ‹ › movers, Show all, pace badge nav);
#4 aria-pressed on the all/expense/income/transfer kind toggle (app/reports/page.tsx);
#5 text-gray-500 → text-slate-400 on readable text (narration, system-account postings,
SpendingBreakdown pct rows + payee rows, ReportFilters hint, CashflowCombo empty state);
ReportFilters placeholder + CashflowCombo dashed Avg legend line left as-is;
#6 text-[10px] → text-[11px] on category badge (page) + txn-count/active badges (breakdown);
#7 chart expense #ef4444 → #fb7185 (CashflowCombo legend swatch + Expense bar fill,
SpendingPace ACTUAL_OVER_COLOR). Zero logic/data changes, zero new deps.
Gates: npx tsc --noEmit clean; npm run lint 19 problems (13 errors, 6 warnings) = baseline,
0 hits on the 6 touched files; npm run build exit 0, 16/16 static pages.
Browser check by owner on polish/reports PASSED. Committed
`polish(reports): monochrome row icons, rose tokens and contrast/a11y fixes`; merged to
`main`; branch `polish/reports` deleted; `git status --short` clean.

## Module #4 Investments overview Design Audit — [x] VERIFIED
Branch polish/investments-overview. Applied approved Deft findings P1-1, P1-2, P1-3, P2-5,
P2-6 (WealthTrajectory/FutureSimulator untouched):
P1-1+P1-2 (components/InvestmentsPanel.tsx): delta red-400 → rose-400 and gray-500 →
slate-400 (L61); cost-basis caption, "Loading…", empty state gray-500 → slate-400
(L30/37/39); P1-3: deleted dead components/investments/PortfolioSwitcher.tsx (zero
imports confirmed by grep; only the removal note in the PortfolioSection doc comment
remains) and rewrote the stale Portfolio-Switcher comment block to describe the
FamilyAccountCards multi-select (the audit cited :87–89; the actual stale lines were
:41–42/:48–49); P2-5: "Live Investments" → "Live investments" (PortfolioSection L292);
P2-6: removed role="group" from the InvestmentsSubNav <nav> (landmark restored, inner
segments role="group" intact). P2-4 DEFERRED (CSS hide → hideTrigger prop needs
HoldingsUpload.tsx, module #5): noted in docs/DESIGN_AUDIT.md Row 5.
Gates: npx tsc --noEmit clean (exit 0); npm run lint 19 problems (13 errors, 6 warnings)
= baseline, 0 hits on all touched files; npm run build exit 0, 16/16 static pages.
Owner browser check on /investments PASSED. Committed
`polish(investments): unify overview tokens, remove dead switcher and fix nav landmark`;
merged to `main`; branch `polish/investments-overview` deleted; `git status --short` clean.

## fix/mf-prev-close — MF prev_close truth + NAV rounding — [~] BUILT (unverified)
Branch `fix/mf-prev-close` off `main` @ 30d177d (polish/investments-overview confirmed
merged; working tree was clean). Two files touched, zero new deps, zero SQL/schema changes.
1) lib/investments/livePrices.ts — `navStringToMinor()` added: NAV string → paise via
   `Math.round(Number(navRaw)*100)` (96.4192 → 9642, was truncated to 9641); returns null
   for non-numeric/non-finite/≤0. `parseAmfiNav` now rounds instead of `parseMoneyToMinor`
   and captures `schemeCode` (feed column 1) on `AmfiNav`. NPS parser left untouched.
2) livePrices.ts — `fetchMfApiLatestAndPrev(schemeCode)` added: GET mfapi.in/mf/{code},
   5s `AbortSignal.timeout`, data[0]=latest + data[1]=TRUE prior session NAV, both rounded;
   returns null on any failure (never throws) so callers fall back.
3) app/api/holdings/refresh/route.ts — MF block: ISIN→schemeCode map deduped (clubbed folios
   hit mfapi.in once), bounded concurrency 5 via mapLimit; preferred path writes true
   `prev_close_minor` + latest `price_minor` (time guard: never downgrade a newer snapshot;
   skip-write only when price AND prev are current, so a stale/missing prev still backfills;
   no data[1] → roll-forward rule as before). Graceful fallback to the existing NAVAll.txt
   path unchanged (rounding now applied inside it). price_source stays 'amfi' (mirror).
Gates: npx tsc --noEmit exit 0; npm run lint 19 problems (13 errors, 6 warnings) = baseline,
0 hits on the 2 touched files; npm run build exit 0. External read-only check of mfapi
scheme 122639 (PPFC Direct Growth): 23-12-2026 96.3245 / 22-12-2026 96.2368 → prev rounds
to 9624 (truncate would give 9623), 1D +8p = +0.1%. NOTE: owner expects prev=9632 /
price=9564 (−0.7%) from Refresh Prices; live mfapi today shows latest 9632 — owner's
expected pair likely reflects a different feed date; re-check after real refresh.
NOT committed / NOT merged — owner verifies locally first.

## fix/mf-prev-close — AMFI+mfapi date-aware merge (mfapi 1-day lag) — [~] BUILT (unverified)
Same branch, same 2 files. `MfApiNav` now exposes `entries: {date, navMinor}[]`
(newest first, top 3, ISO dates, unparseable NAVs skipped) alongside data[0]/data[1].
Route merge: latest = newer of NAVAll.txt vs mfapi[0] by date; prev_close = newest
mfapi entry strictly < latestDate (AMFI 24th 9564 + mfapi 23rd 9632 → prev 9632
immediately; when mfapi catches up its data[1] is picked by the same rule).
Never-downgrade guard, roll-forward fallback, skip-write backfill logic and the
api===null → NAVAll.txt fallback all preserved. Live-fed simulation (scheme 122639,
AMFI 2026-12-24=9564 vs mfapi 23rd=9632/22nd=9624/21st=9642): latest 9564, prev 9632,
−68p, −0.71% → toFixed(1) "-0.7%" — matches owner expectation.
Gates: tsc clean; lint 19 (13e/6w) = baseline, 0 touched-file hits; build exit 0.
NOT committed — owner verifies via local Refresh Prices.

## 2026-12-27 — SGB update flow BUILT (unverified)
- NEW app/api/holdings/sync-sgb/route.ts (POST, nodejs runtime): dev-only 403 guard;
  execFile venv python scripts/sync_sgb.py --apply, 45s timeout; CDP-9222 hint; clear
  errors for missing python/script. NOTE: sync_sgb.py does not exist yet in
  ~/projects/portfolio-rebalancer (VERIFIED find 0 hits) — route fails with a clear
  "Sync script not found" message until it is created there.
- NEW app/api/holdings/sgb-price/route.ts (PATCH): bearer-JWT RLS-scoped client; validates
  id/price_inr/prev_close_inr/price_as_of (ISO calendar-date round-trip check);
  Math.round(val*100) → price_minor/prev_close_minor, price_source 'manual', updated_at.
  ⚠ price_source CHECK ('vr_snapshot','amfi','yahoo','npsnav') in repo migrations does NOT
  include 'manual' — deployed DB must be widened or Postgres will reject the update
  (error surfaced to UI). Schema change deliberately NOT made (rules: ask first).
- NEW components/investments/SgbUpdateControls.tsx: dev → "Sync SGB (NSE)" (spinner +
  status banner, refetch on success) + "Edit Price"; prod → "Update Price". Modal:
  portal, Escape (guarded by !busy), backdrop close, row select when >1 SGB row,
  LTP/prev/date pre-filled, ui.tsx btn/Banner/Field/inputCls, cursor-pointer + focus rings.
- EDIT components/investments/HoldingsBrowser.tsx: import + render SgbUpdateControls above
  HoldingsDetailTable when activeAsset === 'sgb' (rows = classRows, onMutated = load).
- Gates: `npx tsc --noEmit` clean; `npm run lint` 19 problems = baseline (0 on changed
  files); `npm run build` exit 0 (both routes present as ƒ dynamic). NOT browser-tested;
  no commit yet — awaiting owner verification.
