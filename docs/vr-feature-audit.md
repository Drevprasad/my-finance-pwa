# VR Feature Audit — Gap Checklist

Source: `/tmp/vr_audit.json` (headless capture of Value Research "Portfolio Manager" at
`advisor.valueresearchonline.com/my-investments/`, 7 tabs). Compared against the
investments code already in this repo.

**Legend:** `[x]` Built · `[~]` Partial · `[ ]` Missing
Missing tags: **Zero-API / Supabase-only** (data we already have, no external call) ·
**Free API** (Yahoo / AMFI / npsnav) · **External / VR-proprietary** (paid or VR-only data).

## What already exists (verified by file listing)

```
app/investments/            page.tsx, holdings/page.tsx, transactions/page.tsx
components/investments/     AssetClassCards, FamilyAccountCards, HoldingsBrowser,
                            HoldingsDetailTable, HoldingsTable, HoldingsUpload,
                            InvestmentsSubNav, LivePricesButton, PendingSyncBridge,
                            PortfolioSection, PortfolioSwitcher,
                            TransactionsBrowser, TransactionsTable
lib/investments/            broker, fetchAll, livePrices, npsCsvParser, npsImport,
                            nseSymbols, owners, types, vrExcelParser, xirr
```

Built capabilities (VERIFIED): owner-scoped portfolios (`PortfolioSwitcher`,
`lib/investments/owners.ts`), asset-class cards for `mf`/`stock`/`sgb` + NPS
(`AssetClassCards.tsx:20`), per-owner and combined family XIRR
(`xirr.ts:46,140`), live prices via AMFI NAV + Yahoo equity CSV + npsnav
(`livePrices.ts:26,31,383`), holdings browser with asset-class filter, gainer/loser
filter, name/ISIN search and 5 sort keys (`HoldingsBrowser.tsx:38-58`), read-only
transaction browser with asset-class / type / search filters (`TransactionsTable.tsx:48-110`),
VR .xls holdings + transactions import (`vrExcelParser.ts`, `HoldingsUpload.tsx`),
NPS CRA CSV import (`npsCsvParser.ts`, `npsImport.ts`), pending-sync bridge.

---

## 1. Dashboard tab (`/my-investments/`)

| Feature | Status | Note |
|---|---|---|
| "Every rupee your family owns, one place" family roll-up | [x] Built | `FamilyAccountCards.tsx` — combined XIRR over the scope's own cash flows. |
| Portfolio value / invested / gain-loss summary | [~] Partial | Cards show market value, unrealised P&L and XIRR; no invested-vs-value headline strip. |
| Asset Allocation block (by investment type) | [x] Built | `AssetClassCards.tsx` allocation bars + per-class XIRR. |
| Returns by Investment Type | [x] Built | Per-class XIRR rows on the same cards. |
| Performance summary | [~] Partial | XIRR only; no p.a. aggregate panel, no period selector. |
| Allocation donut / chart | [ ] Missing | **Zero-API / Supabase-only** — pure maths over stored holdings rows; no charts library used in `components/investments/` yet. |
| Top Gainers & Losers | [~] Partial | HoldingsBrowser has Gainers/Losers performance filter; not presented as two ranked panels. |
| Transactions summary / recent activity | [x] Built | `TransactionsTable.tsx` (date-desc, filters). |
| Estimated Tax tile | [ ] Missing | **Zero-API / Supabase-only** for STCG/LTCG totals — but no tax lots stored today, so partially blocked by data model. |
| VR's Analysis / Portfolio Profile teaser | [ ] Missing | **External / VR-proprietary** (quality score, growth-orientation narrative). |
| Date Range + currency (INR) + Lakh–Crore formatting toggles | [ ] Missing | **Zero-API / Supabase-only** — client-only formatting; `formatINRCompact` already exists in `lib/money.ts`. |
| Multi-investor ("Choose Investor") scoping | [x] Built | Owner filter + `?owner=` URL param throughout. |
| Add Investments / Edit / Add Investor flows | [~] Partial | Upload (VR .xls, NPS CSV) exists; no manual "add investment" form. |
| Notifications / Alerts panel on dashboard | [ ] Missing | See Alerts tab. |

## 2. Overview tab (`/my-investments/overview/`)

| Feature | Status | Note |
|---|---|---|
| Per-asset-class holdings tables (MF/SIF, Stocks, NPS, SGB) | [x] Built | `HoldingsBrowser` + `HoldingsDetailTable`, filterable by asset class. |
| Fund name / folio, demat account columns | [x] Built | `folio` and `demat` in `lib/investments/types.ts:24,73`. |
| Last price + day change % | [~] Partial | Last price stored (`price_minor`, `price_as_of`); **day change %** needs one more Yahoo call — **Free API (Yahoo)**. |
| Total cost, cost per unit/share | [x] Built | `purchase_cost_minor` / `avg_cost_minor` (types.ts:28-29). |
| Current value, units | [x] Built | `market_value_minor`, `units`. |
| % of Portfolio | [x] Built | Weight column in `HoldingsBrowser` (sort key `weight`). |
| Total return + return % | [x] Built | Unrealised P&L with % pill. |
| XIRR column | [x] Built | `HoldingsDetailTable.tsx:202`. |
| VR scheme rating / company rating badges | [ ] Missing | **External / VR-proprietary**. |
| Investor-level grouping (per-investor overview) | [x] Built | Owner switcher + per-owner sections. |
| Auto Import / "Select your investment" onboarding | [~] Partial | Upload flow exists; no auto/scheduled import. |

## 3. Performance tab (`/my-investments/performance/`)

| Feature | Status | Note |
|---|---|---|
| Aggregate performance table (current value, invested, gain/loss all-time) | [~] Partial | Values exist per card; no consolidated aggregate table. |
| % Absolute and % p.a. columns | [~] Partial | XIRR p.a. computed (`xirr.ts`); absolute % per holding exists in browser. |
| Performance Graph (value over time) | [ ] Missing | **Zero-API / Supabase-only** — needs a stored daily valuation history table (schema change), then render a line chart. |
| Benchmark comparison (vs BSE Sensex / None) | [ ] Missing | **Free API (Yahoo)** — `^BSESN` index series; needs history storage too. |
| Inflation-adjusted return | [ ] Missing | **Zero-API / Supabase-only** — needs an inflation-rate input; pure maths. |
| Per-class performance (MF / Stocks / NPS / SGB) | [~] Partial | Per-class XIRR exists; no per-class performance table. |
| Date Range filter (month/year bounds) | [ ] Missing | **Zero-API / Supabase-only** — client-side filter over transactions. |
| Label/investor column with per-investor rows | [x] Built | Owner-scoped grouping. |

## 4. Analysis tab (`/my-investments/analysis/`)

| Feature | Status | Note |
|---|---|---|
| Dividends received in the last 12 months | [ ] Missing | **Zero-API / Supabase-only** — sum `txn_type = dividend` rows (type exists in `types.ts:64`); no UI for it today. |
| Portfolio Profile narrative ("geared to deliver growth") | [ ] Missing | **External / VR-proprietary**. |
| Quality Score (fund quality, low-quality % of stocks) | [ ] Missing | **External / VR-proprietary**. |
| Valuation Score ("pricey as per Valuation Score") | [ ] Missing | **External / VR-proprietary** — no free equivalent for stocks. |
| Concentration tables (fund holding %, company %, % of stock holdings) | [~] Partial | Per-holding weight exists; no fund-company roll-up or scheme-level holding %. |
| Period breakdown (Period / Amount / Investment Type / No. of investments / Value / Portfolio %) | [ ] Missing | **Zero-API / Supabase-only** — group stored transactions by month. |
| Locked-in value / redeemable free of exit load / with exit load | [ ] Missing | **External / VR-proprietary** — exit-load rules come from the scheme. |
| Reason column (alerts on holdings) | [ ] Missing | **External / VR-proprietary**. |

## 5. Tax Report tab (`/my-investments/tax/`)

| Feature | Status | Note |
|---|---|---|
| Per-investor tax sections ("X's Taxes", PRAN taxes) | [ ] Missing | **Zero-API / Supabase-only** at the presentation level, but requires per-investor realised-gain data we do not store. |
| Portfolio-wise overview + FY selector | [ ] Missing | **Zero-API / Supabase-only** — needs an FY concept over transactions. |
| Fund-level rows: Value, Invested, Total Gains, Taxable, Estd Tax, In-Hand Gains | [ ] Missing | **Zero-API / Supabase-only** *given* FIFO/S FIFO lot tracking — needs a `tax_lots` table (schema change) to compute STCG/LTCG. |
| Stock-level rows (company + demat account) | [ ] Missing | Same lot-tracking dependency. |
| NPS and SGB tax sections | [ ] Missing | **Zero-API / Supabase-only**; NPS rows already imported. |
| "Redemption below threshold" message | [ ] Missing | **Zero-API / Supabase-only** — threshold rule on annual redemptions. |

## 6. Transactions tab (`/my-investments/transactions/`)

| Feature | Status | Note |
|---|---|---|
| Transaction history table (date, scheme, folio, type, price, units, debit/credit, amount) | [x] Built | `TransactionsTable.tsx`. |
| Asset-class split (MF, Stocks, NPS, SGB) | [x] Built | Asset-class filter. |
| Owner / investor filter | [x] Built | Owner filter + `?owner=`. |
| Search (name / ISIN) | [x] Built | `TransactionsTable.tsx:49`. |
| Transaction-type filter (buy/sell/dividend/other) | [x] Built | `typeGroup` filter. |
| Balance units column (running balance per folio) | [ ] Missing | **Zero-API / Supabase-only** — derive cumulative units per instrument. |
| Market Value column | [ ] Missing | **Zero-API / Supabase-only** — units × stored price. |
| Cash payout / brokerage per share columns | [~] Partial | `brokerage_minor` is stored (`types.ts:72`); not surfaced per-share in the table. |
| Date range filter (month bounds) | [ ] Missing | **Zero-API / Supabase-only**. |
| Interest column (NPS) | [~] Partial | NPS interest rows are parsed and stored as expense/billing rows (`npsCsvParser.ts:28`); not shown as a distinct column. |

## 7. Alerts tab (`/my-investments/alerts/`)

| Feature | Status | Note |
|---|---|---|
| Alerts list with filters (All Investment / All Alerts) | [ ] Missing | **Zero-API / Supabase-only** for rule-based alerts (big drop, price move, concentration, missing price) — needs an alerts UI; VR's proprietary alert set is External. |
| Notifications panel ("See All") | [ ] Missing | **Zero-API / Supabase-only** — in-app notification list. |
| VR's own alerts (fund changes, scheme mergers, NAV warnings) | [ ] Missing | **External / VR-proprietary**. |

---

## Summary of feasibility

- **Doable now with existing data (Zero-API):** date-range filters, month-wise
  period breakdown, 12-month dividend total, balance-units and market-value columns
  in transactions, allocation donut, alerts rule engine UI.
- **Doable with free APIs:** day-change % (Yahoo), Sensex benchmark (Yahoo), NAV/NPS
  refresh already wired.
- **Blocked by schema (ask before editing SQL):** daily valuation history table for the
  Performance graph; tax-lot table for the Tax Report.
- **VR-proprietary, skip:** quality score, valuation score, fund/company ratings,
  portfolio-profile narrative, exit-load/locked-in values, VR alert feed.
