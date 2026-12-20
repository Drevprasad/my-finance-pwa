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

### Phase 1 — Schema + VR Holdings parser + `/investments` upload & Portfolio Switcher
**Status:** `[x] DONE` (<hash> — see commit `Investments: Phase 1 …`). Owner
browser-verified: all 35 holdings (2 MF + 33 Stocks & ETFs) load, `/investments/holdings`
tabs work, dedup detection and Cancel behave correctly. Gates: tsc clean,
lint 19 (13 err / 6 warn) = baseline, build OK (13 static routes).

- [x] Single SQL migration `supabase/migrations/20261220_investment_holdings.sql`:
  `investment_holdings` (portfolio_owner NOT NULL; unique
  `(user_id, portfolio_owner, instrument_key)` without as-of date; `symbol`,
  `category`, `price_source` default `'vr_snapshot'`) and
  `investment_transactions` (portfolio_owner NOT NULL; txn_type includes
  `demerger_in`/`demerger_out`; `dedup_hash` + unique
  `(user_id, portfolio_owner, dedup_hash)`); owner-all RLS mirroring
  `accounts_owner_all`.
- [x] `lib/investments/vrExcelParser.ts` — Section-aware parser (MF / Stocks &
  ETFs / SGB) mapping columns BY HEADER NAME (handles SGB's shifted
  `Maturity Date`/`Quantity` columns); skips Total/footnote rows; captures
  `Name:` owner + `As of` date; SheetJS array-buffer read (lib/csv.ts pattern).
- [x] `components/investments/HoldingsUpload.tsx` — upload, preview summary
  (owner, as-of, per-class counts, Total Invested, Market Value, Unrealised
  P&L), then Save Holdings: upsert per `(user_id, portfolio_owner,
  instrument_key)` + delete stale rows for that owner.
- [x] `components/investments/PortfolioSwitcher.tsx` + `HoldingsTable.tsx` +
  `PortfolioSection.tsx` — All + dynamically discovered owner tabs
  (aria-pressed, ring-blue-400/60, min-h-10); grouped holdings table filtered
  by owner.
- [x] `app/investments/page.tsx` — mounts `<PortfolioSection />` above
  WealthTrajectory / InvestmentsPanel / FutureSimulator (untouched).
- [x] **Sub-task (frontend-only, zero SQL):** uploader auto-detects VR
  Transaction History `.xls` (`parseVrFile`), TxnPreview branch with per-type
  counts + Invested/Realised totals, `Save Transactions` → idempotent upsert
  into existing `investment_transactions` (dedup_hash per-occurrence); owner
  discovery in PortfolioSection unions both tables.
- [x] Polish: "N transactions stored" pill next to PortfolioSwitcher;
  HoldingsTable empty state mentions stored transactions when holdings are
  empty; styled `Upload VR Statement (.xls)` button (sr-only file input).
- [x] **Asset-class breakdown cards + Transactions browse (frontend-only,
  zero SQL):** new `AssetClassCards.tsx` (headline KPI strip: combined
  Invested / Market Value / Unrealised P&L / Dividends; per-class cards for
  MF / Stocks & ETFs / SGB — holdings kind shows Invested, Market Value,
  Unrealised P&L (+₹/+%), count, dividends; txn-only kind shows Net Invested
  + Bought/Sold caption + Market Value "—" with slate-400 "Upload Holdings
  Statement for live value" caption; SGB only when SGB rows exist).
  New `TransactionsTable.tsx` (read-only, owner-filtered, min-h-10 asset/type
  filters + name/ISIN search, Date | Instrument (class badge + owner tag when
  All) | Type pill | Units/Price hidden on mobile | Amount, "Show 50 more"
  paging). Holdings/Transactions segmented switcher (aria-pressed,
  counts, default Holdings; auto-Transactions when holdings=0 & txns>0;
  resets on owner change) replaces the static pill. HoldingsTable refactored
  to prop-driven rows (single fetch in PortfolioSection feeds cards + tables).
  `InvestmentTransactionRow` added to lib/investments/types.ts.
  Gates re-passed: tsc clean, lint 19 baseline (0 on investments files),
  build OK. Awaiting owner browser check.
- [x] **UI/routing refactor (frontend-only, zero SQL/parser changes):**
  - `AssetClassCards.tsx`: headline Invested now sums per-class totals
    (holdings purchase cost where holdings exist, else net-invested from
    buy/sell txns) so a transactions-only owner shows a real combined
    Net Invested (label "Net Invested" when no holdings); Market Value &
    Unrealised P&L render muted `text-slate-400` "—" when the owner has no
    holdings; grid `grid-cols-1 md:grid-cols-2`, `lg:grid-cols-3` only when
    3 cards (SGB) exist; per-card `View {Class} transactions →` link to
    `/investments/transactions?asset=<class>` preserving `?owner=`.
  - `PortfolioSection.tsx`: inline TransactionsTable + Holdings/Transactions
    toggle REMOVED (page stays compact above WealthTrajectory/FutureSimulator);
    secondary `Transactions (N) →` link button added beside PortfolioSwitcher
    (`/investments/transactions`, `?owner=<selected>` when owner ≠ all);
    owner passed to AssetClassCards.
  - `TransactionsTable.tsx`: new `asset?: VrAssetClass` prop — when supplied,
    asset filter is externally controlled and the redundant "All assets"
    dropdown is hidden; type filter + name/ISIN search + 50-row paging kept.
  - NEW `app/investments/transactions/page.tsx` — AppShell `wide`,
    "← Back to Investments" `btn('neutral')` link, `<Suspense>`-wrapped
    `TransactionsBrowser` (clean Next 16 prerendering).
  - NEW `components/investments/TransactionsBrowser.tsx` — PortfolioSwitcher
    (owner union of both tables, `?owner=` init via useState initializer) +
    top-level asset tabs Mutual Funds (N) / Stocks & ETFs (N) / SGBs (N only
    when SGB rows exist), `?asset=` init, derived fallback (no setState in
    effect); table remounted per owner/asset via `key`.
  Gates re-passed: tsc clean, lint 19 baseline (0 on investments files),
  build OK — `/investments/transactions` prerendered static (Suspense OK).
  HARD STOP for owner browser check before commit.

- [x] **VR upload UX (frontend-only, zero SQL):** `HoldingsUpload.tsx` supports
  `multiple` file selection — auto-detects Holdings Statement vs Transaction
  History per file (`parseVrFile`), stacked preview per detected file, single
  `Save` / `Save All (N files)` commit + `PortfolioSection` refresh; button
  `Upload VR Statements (.xls)` with helper hint "Supports Holdings Statement
  & Transaction History — select 1 or both"; `registerOpen` hook lets an
  external button trigger the hidden picker.
- [x] **Per-owner sync status strip (`PortfolioSection.tsx`):** two compact
  pills beside PortfolioSwitcher — Holdings (emerald dot + latest
  `holdings_as_of_date` formatted "18 Dec 2026", or amber
  "Missing (click to upload)" button) and History (emerald + `N txns (last
  <latest txn_date>)`, or amber missing button); amber pills call
  `openPickerRef` → HoldingsUpload file picker; when `All` is selected the
  pills aggregate across all owners (latest date / summed counts).
  No SQL/schema changes; `/dad`, `/lite`, bank CSV import untouched.
- [x] **Pre-commit cleanup fixes (frontend/parser only, zero SQL):**
  Unrealised P&L / Return % strictly from holdings (never mixed with txn-only
  net-invested) + slate-400 "Excl. … — upload full Holdings Statement" note
  under Market Value; folio matcher `\bfolio\b` excluding portfolio/weight/%;
  HoldingsTable redundant totals bar removed.
- [x] **Duplication tracking & prevention (frontend-only, zero SQL):**
  parse-time diff vs saved rows — txns partitioned by `dedup_hash` (paginated
  fetch per owner) into `X new` / `Y duplicates skipped` badges; holdings
  diffed by `instrument_key` (units/cost/price/as-of/folio/name/category) →
  `X new · Y updated · Z unchanged · W removed`. Save inserts ONLY new rows
  (+ ignoreDuplicates safety net); holdings upsert new+updated, delete only
  removed keys. Up-to-date files disable Save with "Already up to date" banner.
  Parser: intra-file holdings duplicates consolidated into one count warning;
  txn per-occurrence `#idx` dedup verified pre-existing (unchanged).
- [x] **All-sections VR parser + holdings page (frontend/parser only, zero SQL):**
  `lib/investments/vrExcelParser.ts` — section titles matched only on col 0 and
  anchored (`sectionTitleOf`), so an instrument name containing "ETF" never
  re-keys the section; a `... Total` row CLOSES the section and scanning
  CONTINUES (no break), so Mutual Funds + Stocks & ETFs + Sovereign Gold Bonds
  are all parsed from one sheet. Header columns matched by normalised header key
  (Scheme Name / Stock-ETF Name / SGB Name; Units held / Quantity; NAV / Market
  Price; Invested Amount; Scheme Category / Sub-Industry; ISIN). Folio matcher
  = standalone `\bfolio\b` excluding portfolio/weight/% and 'Not Applicable' /
  'Not Available' → null. Section `... Total` rows are summed across sections
  (grand-total row ignored) instead of keeping only the last section's total;
  money keeps paise precision via `parseMoneyToMinor` string math.
  `components/investments/PortfolioSection.tsx` — full holdings table removed;
  toolbar gains `Holdings (N) →` → `/investments/holdings`; PortfolioSwitcher
  HIDDEN (not removed) while `owners.length <= 1` so it returns automatically
  with a second owner. `components/investments/AssetClassCards.tsx` — Unrealised
  P&L / % computed ONLY from holdings with both cost and a priced market value
  (never from txn-only net-invested; 0 holdings → muted "—"); each holdings-kind
  card gains `View holdings (N) →` → `/investments/holdings?asset=<class>` next to
  `Transactions →`.
  NEW `/investments/holdings` page (`app/investments/holdings/page.tsx`, AppShell
  wide, `← Back to Investments`, `<Suspense>` around `useSearchParams`) +
  `components/investments/HoldingsBrowser.tsx` (asset tabs `Mutual Funds (N)` /
  `Stocks & ETFs (N)` / `SGBs (N)` only when SGB holdings exist, name/symbol/
  folio/ISIN search, sort by Market Value / Unrealised P&L / Invested / Name,
  owner switcher hidden at 1 owner, `?owner=` + `?asset=` honoured) +
  `components/investments/HoldingsDetailTable.tsx` (`.tabular` numeric table:
  Instrument, Units, Invested, Market Value, Unrealised P&L & %, strict P&L
  math + summary strip).
- Gates: `npx tsc --noEmit` clean; `npm run lint` 19 problems (13 err / 6 warn)
  = baseline, 0 new; `npm run build` OK (12 routes incl. `/investments/holdings`).

**Done when:** DONE — owner re-uploaded `Holdings Statement_dattprasad_18-Dec-2026 (2).xls`
and confirmed all 35 holdings (2 MF + 33 Stocks & ETFs) load, browsed
`/investments/holdings`, dedup + Cancel verified. Already-passed checks:
`npx tsc --noEmit` clean · `npm run lint` 19 problems = baseline · `npm run build`
13 static routes, `/investments/holdings` prerendered.

### Phase 2 — Live price refresh + Pending Zerodha sync bridge
**Status:** `[x] DONE` (<hash> — commit `Investments: Phase 2 — live AMFI/NSE price refresh & pending Zerodha sync`). Owner
browser-verified: 0 unresolved, all 33 NSE tickers resolved & cached, AMFI matched
both mutual funds, Pending Zerodha Sync wired up.

- [x] `app/api/holdings/refresh/route.ts` — POST route handler; client sends the
  Supabase access token (repo has NO server-side auth — see findings F55); handler
  re-validates via `auth.getUser(jwt)` so RLS still applies.
- [x] AMFI official ISIN NAV feed for mutual funds (`lib/investments/livePrices.ts`,
  both ISIN columns, alphanumeric ISINs) + Yahoo `.NS` quotes for stocks
  (`v8/finance/chart`, no crumb) with snapshot fallback when a quote fails;
  `lib/investments/nseSymbols.ts` = `ISIN_SYMBOL_OVERRIDES` + `isNseSymbol` +
  `cleanStockName` (ISIN → curated override → Yahoo search on ISIN → Yahoo search
  on cleaned name; resolved ticker persisted to `investment_holdings.symbol`).
- [x] Write NAV/price snapshots ONLY into `investment_holdings` (price + as-of +
  `price_source` 'amfi'|'yahoo' + `updated_at`); never into transactions / postings.
  Time guard: a newer snapshot is never downgraded; a miss leaves the row untouched
  and reports it in `unresolved[]`; SGBs untouched and counted in `skipped`.
- [x] Pending Zerodha Sync bridge: `components/investments/PendingSyncBridge.tsx` —
  cutoff = scoped owner's latest `holdings_as_of_date`; broker account resolved by ID
  via `lib/investments/broker.ts` (`subtype='investment'` + /zerodha/i, minus
  /bhishi/i, ALL matching ids, never LIMIT 1); signed broker-leg postings summed
  with a clickable Show/Hide breakdown (date, transfer label, signed amount).
- [x] Delta INCLUDED in Total Investment Value (Live Holdings + Pending Sync);
  EXCLUDED from Unrealised P&L and XIRR — stated in the caption.
- [x] Scoped to the selected portfolio owner only (`LivePricesButton` sends
  `{ owner }` except for 'all'; bridge cutoff derived from scoped holdings).
- [x] `LivePricesButton` in PortfolioSection's toolbar + result banner
  (updated / unchanged / unresolved / new tickers / SGBs skipped, `.tabular`).
- [x] Inline NSE ticker editor for unresolved stocks on `/investments/holdings`
  (`SymbolEditor` in `HoldingsDetailTable`, wired to `saveSymbol` in
  `HoldingsBrowser` → updates only `investment_holdings.symbol`).
- [x] Ledger tiles untouched: PortfolioSection caption labels the summary cards as
  ledger cost-basis and Net Worth / Wealth Trajectory as unchanged (owner option (a)).
- [x] Deterministic symbol resolution: cached ticker → curated `ISIN_SYMBOL_OVERRIDES`
  (Shilchar `INE024F01011 → SHILCTECH.NS`, Tata Motors `INE155A01022 → TMPV.NS`)
  → NSE equity master CSV (one request, 24h cache, O(1) ISIN lookup) → Yahoo search
  on ISIN → cleaned name → legal-suffix-stripped name; every result persisted.
- [x] Yahoo hardening: `yahooGetJson()` with `Origin`/`Referer` + a 3-plan retry ladder
  (query1 full → query2 full → query1 without UA); `fetchYahooQuote` returns
  `{ quote, error }`; `asOf` derived from `meta.regularMarketTime` + 5.5h (fixes the
  `normaliseDate` null bug found in the fix round).
- [x] Disjoint result buckets: `updated + unchanged + unresolved === totalHoldings` —
  a row is `updated` only when `price_minor` OR `symbol` changed and the UPDATE
  succeeded (fixes the double-count that reported `Updated 33 · unchanged 35` on 35).
- Gates: `npx tsc --noEmit` clean; `npm run lint` 19 problems (13 err / 6 warn)
  = baseline, 0 new; `npm run build` OK (13 static + `ƒ /api/holdings/refresh`).

**Done when:** owner browser check passes; commit `Investments: Phase 2 (…)`.

### Phase 3 (WealthTrajectory coupling) — Live Portfolio toggle on the wealth chart
**Status:** `[x] DONE` — owner browser check PASSED (Live Investments XIRR, per-holding
XIRR, coupled WealthTrajectory, and FutureSimulator Live/Ledger toggles all good);
commit `Investments: Phase 3 — live XIRR & coupled Live Portfolio trajectory/simulator`.
Frontend-only, zero SQL/migration changes; `/dad`, `/lite`, bank CSV import untouched.

- [x] `components/reports/WealthTrajectory.tsx`:
  - `Live Portfolio | Ledger Only` segmented toggle in the header (mirrors
    FutureSimulator: `aria-pressed`, `min-h-10`, `focus:ring-2 ring-blue-400/60`;
    Live disabled + Ledger fallback when 0 priced holdings). Defaults to Live when
    priced rows exist.
  - Coupled trajectory (zero double-counting, no fake cliff): strip the Zerodha
    ledger sink (`nonBroker = investments_minor − zerodhaCumulative_m` via
    `brokerAccounts` + broker-leg postings `voided_at is null`); latest month =
    `nonBroker + liveHoldingsMarketMinor + pendingZerodhaSyncMinor`; prior months
    back-anchored from buy/sell cash flows after month-end
    (`estimatedPortfolio = max(0, holdings − netInvestedAfter)`); net worth
    recomputed `(net_worth − investments) + liveInvestments`. Headline, period
    delta, chart series, and Asset-allocation bar all follow the toggle.
  - Footer caption: Live mode = "Current month uses live holdings + pending sync
    (excl. Zerodha ledger sink); prior months back-anchored from investment cash
    flows."; Ledger mode keeps the cost-basis caption.
- Gates (already passed): `npx tsc --noEmit` clean · `npm run lint` 19 problems
  (13 err / 6 warn) = baseline, 0 in WealthTrajectory.tsx · `npm run build` OK
  (14 routes).

**Done when:** DONE — owner browser check passed; committed with Phase 3.

### Phase 3 — Transaction History parser + live XIRR + chart wiring
**Status:** `[x] DONE` — owner browser check passed (overall/per-class XIRR,
per-holding XIRR on /investments/holdings, FutureSimulator Live Portfolio vs
Ledger Only toggle all accurate); commit `Investments: Phase 3 — live XIRR & coupled Live Portfolio trajectory/simulator` (consolidated Phase 3 commit).

- [~] Transaction-History parsing already lives in
  `lib/investments/vrExcelParser.ts` (`parseTxnHistory`, auto-routed by
  `parseVrFile`) — `vrHistoryParser.ts` NOT needed; remaining: live XIRR.
- [x] (already shipped in Phase 1) Upload path into `investment_transactions` with
  re-upload no-op: `components/investments/HoldingsUpload.tsx` partitions parsed
  rows against saved `dedup_hash` values (paginated fetch) and upserts only NEW
  rows on `(user_id, portfolio_owner, dedup_hash)` with `ignoreDuplicates: true`.
  → Phase 3 needs NO upload work; only the XIRR engine + display wiring.
- [~] `lib/investments/xirr.ts` — pure TS, no network/SQL. `xirrOf(flows: {date, minor}[])`
  with Newton-Raphson + bisection fallback, plus `holdingsXirrBy` per holding and
  `aggregateXirrMinor` overall/per-class (see 3.1).
- [~] Portfolio summary XIRR tile in `components/investments/AssetClassCards.tsx`
  (XIRR p.a. KPI, `lg:grid-cols-5`) + per-asset-class XIRR lines on the
  holdings/txns cards.
- [~] Optional per-holding XIRR column on `/investments/holdings`
  (`HoldingsDetailTable` optional `xirrBy?: Map<string, number|null>`;
  `HoldingsBrowser` widens its `investment_transactions` select).
- [~] `components/reports/FutureSimulator.tsx` baseline toggle: `Live Portfolio |
  Ledger Only` segmented control, option (b) formula, defaults to Live Portfolio
  when a live baseline is computable — `components/reports/WealthTrajectory.tsx`
  stays UNTOUCHED (cost basis).

**3.1 XIRR cash-flow construction (VERIFIED inputs)**
- Cash flows come ONLY from `investment_transactions` for the same
  `portfolio_owner` + `instrument_key` (`InvestmentTransactionRow.amount_minor` is
  already signed: buy negative, sell/dividend positive — decision 3).
- Terminal flow = `+pricedMarketOf(row)` dated `todayISO()`; included ONLY when the
  holding has a priced market value (price_minor + units > 0) AND at least one
  transaction row exists for that instrument_key (otherwise render `—`).
- `purchase_cost_minor` / `avg_cost_minor` are NEVER used as flows — that would
  double-count against the buy rows.
- Pending Zerodha Sync cash is strictly EXCLUDED (it has no `investment_transactions`
  row and no cost basis) — caption must say so.
- `sgb` rows are excluded until SGB transactions exist (currently 0 rows).

**3.2 Solver contract**
- NPV(r) = Σ minor_i / (1+r)^(days_i/365); Newton-Raphson from r=0.1 (max 100 iters,
  clamp to [−0.9999, 20]); on NaN/divergence/no-sign-change fall back to bisection on
  [−0.9999, 20] to 1e-9 or 200 iters; return `null` when flows are single-signed or
  empty. Short horizons (<30 days) and huge returns are allowed, never `NaN`.
- Pure numbers: paise in, annual rate out; formatted at the call site with `.tabular`.

**3.3 FutureSimulator baseline toggle (two options — owner picks)**
- (a) Minimal, no extra query: Live = `latest.net_worth_minor − latest.investments_minor`
      + live holdings market value + pending sync. Risk: the ledger still counts the
      broker account balance as investments, so the funds inside the broker account
      may be counted twice (HYPOTHESIS — needs a data check, see query below).
- (b) Exact: subtract the ledger balance of the broker account id(s) from
      `investments_minor` before adding live holdings + pending sync. Needs a read-only
      `account_balances` check (no schema change).

**Zero SQL / migration changes for Phase 3** — `investment_transactions`,
`investment_holdings` and `accounts` already hold everything.

Data check (read-only, Supabase editor) needed before choosing 3.3 (a) vs (b):
```sql
select a.id, a.name, a.subtype, a.is_active,
       coalesce(sum(p.amount_minor), 0) as balance_minor
from public.accounts a
left join public.postings p on p.account_id = a.id and p.voided_at is null
where lower(a.subtype) = 'investment'
group by a.id, a.name, a.subtype, a.is_active
order by a.name;
```

**Done when:** owner browser check passes; commit `Investments: Phase 3 (…)`.

---

## Decisions (RESOLVED by owner, 2026-12-20)
1. **Migration folder:** `supabase/migrations/` (matches latest live migrations).
2. **Portfolio identity:** `portfolio_owner text NOT NULL`, normalized-lowercase
   from the VR `Name:` header (e.g. `'dattprasad'`, `'ashokrao'`).
3. **Sign convention:** `investment_transactions.amount_minor` — outflow/buy
   negative, inflow/sell/dividend positive (matches ledger + XIRR math).
4. **Price history:** latest price only on `investment_holdings` for now
   (`price_minor`/`price_as_of` initialized from VR NAV / Market Price +
   section `As of` date on upload); history table deferred to Phase 2.

---

## Prior phases — DONE (committed)
- `/import` workspace restructure + triage fixes; Import Reference Panel + account-first
  idle flow; CategoryCombobox; nav reorder + /import visual uplift; Excel statements +
  GPay PDF enrichment + transfer UX; balance cross-check; deleted-record memory;
  Reports Phases 1a–4 (SnapshotStrip, KPI row, CashflowCombo, SpendingBreakdown,
  SpendingPace, WealthTrajectory, FutureSimulator); UI-1…UI-4 desktop overhaul;
  /reports + / dashboard + /investments dark-mode polish. See ROADMAP.md + git log.

## Backlog note
ROADMAP.md `[-] DEFERRED` "Investment tracking tables (`instruments`, `investment_txns`)"
is SUPERSEDED by this feature (`investment_holdings` + `investment_transactions`) —
update ROADMAP when Phase 1 ships.
