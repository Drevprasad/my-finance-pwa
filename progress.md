# Progress Log (fresh — history in docs/progress-archive.md)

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
