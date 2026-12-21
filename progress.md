# Progress Log (fresh — history in docs/progress-archive.md)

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
