# Task Plan

## Active feature: Live Investment Tracking on `/investments`

Feature: Value Research Holdings upload + Live AMFI/NSE prices + Pending Zerodha
sync bridge + Transaction History live XIRR, wired into WealthTrajectory /
FutureSimulator.

**Guardrails (all phases):**
- NEVER touch `/dad`, `/lite`, or bank CSV import / ledger reconciliation logic.
- Daily live price ticks go ONLY into `investment_holdings` — never into
  `transactions` or `postings`.
- Money stays integer paise (`lib/money.ts`); dates are `YYYY-MM-DD` (`lib/dates.ts`).
- Follow `docs/DESIGN_MASTER.md` + `ui-ux-pro-max` for all new UI.
- New SQL goes into a NEW migration file; no existing RPC/schema edits.
- Gates every phase: `npx tsc --noEmit` clean, `npm run lint` ≤ 19 baseline
  (13 err / 6 warn), `npm run build` OK. Owner browser check before `[x] DONE` + commit.

---

### Phase 4 — Investments UI polish: unified sub-nav, hero, holdings dual-line table
**Status:** `[x] DONE` — owner browser check passed on `/investments` and
`/investments/holdings`.

- [x] New `components/investments/InvestmentsSubNav.tsx` — segmented nav
  Overview | Holdings (N) | Transactions (N); `aria-current="page"` on active;
  preserves `?owner=`; min-h-10 tap targets, focus ring per DESIGN_MASTER.
- [x] Rendered at top of PortfolioSection, HoldingsBrowser, and
  TransactionsBrowser (transactions count lives inside TransactionsBrowser, so
  the sub-nav was placed there instead of transactions/page.tsx — deviation
  noted). Old `Holdings (N) →` / `Transactions (N) →` buttons removed from
  PortfolioSection; redundant `← Back to Investments` links removed from both
  dedicated pages.
- [x] PortfolioSection toolbar compacted to one row (switcher + Live Prices
  + both sync pills); both sync pills preserved.
- [x] AssetClassCards: asymmetric hero — primary `Current Value`
  (text-2xl sm:text-3xl font-semibold .tabular) with muted `Invested ₹…`;
  secondary KPIs Unrealised P&L (+%), XIRR p.a., Dividends Received (no dupes).
  Slim h-2 stacked allocation bar of live market value by class (MF emerald,
  Stocks/ETFs blue, SGB amber) with .tabular legend, inside Live Investments.
- [x] HoldingsDetailTable dual-line cells: Instrument + muted symbol/ISIN +
  category (SymbolEditor kept inline); Last Price + as-of date (hidden lg);
  Invested + Avg (hidden sm); Current Value + unit count (MF 2dp, stocks
  whole); % Weight + 2px inline bar (hidden md); Unrealised P&L +% with muted
  XIRR p.a. line 2. Mobile: Instrument left, Current Value + P&L right, no
  horizontal overflow.
- [x] HoldingsBrowser: `weight` sort option added (orders as market value);
  default sort remains Market Value desc; `totalMarket` (owner-wide priced
  value) passed to the table as the weight denominator.
- [x] Phase 4 declutter follow-up (owner request):
  - HoldingsBrowser: removed duplicate in-card `Investment Holdings` heading;
    added 4-metric KPI strip (Invested | Current Value | Unrealised P&L with
    tinted % pill | XIRR p.a.) for the active tab; compact All | Gainers |
    Losers filter chips; single muted `Prices as of <date>` right of the
    toolbar (max `price_as_of` across the owner's holdings).
  - HoldingsDetailTable rewritten: owner tag hidden when `owners.length <= 1`;
    stocks lead with cleaned NSE ticker (.NS/.BO stripped) + muted truncated
    company name (sub-industry in `title` tooltip); MF name + muted category;
    subtle `Set NSE ticker` text link triggers the inline editor; single-line
    .tabular right-aligned Qty / Avg. cost / LTP / Invested / Cur. value /
    P&L (colored + % pill) / XIRR (dedicated `XIRR p.a.` column — the old
    double `p.a.` bug is gone); weight-bar column dropped; `py-3` rows with
    `border-slate-800/70` hairlines + hover highlight; sticky tfoot Total row
    (Invested / Cur. value / P&L+%) over the filtered rows; mobile 2-column
    (Ticker+Name left, Cur. value + stacked P&L right) with no overflow.
    Progressive visibility: Qty sm, LTP+Invested md, Avg. cost lg, XIRR xl.
- [x] Gates: `npx tsc --noEmit` clean · `npm run lint` 19 problems (13 err /
  6 warn) = baseline, 0 on changed files · `npm run build` OK, all 14 routes.
- [x] HARD STOP: owner browser check on /investments and /investments/holdings
  — PASSED (KPI strip, Gainers/Losers chips, ticker/name rows, sticky totals,
  mobile width all verified clean in the owner's browser).
