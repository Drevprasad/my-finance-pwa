# Value Research (VR) Replacement Blueprint — condensed capture
_Sources: /tmp/vr_deep/api_schemas.json + controls.json (deduplicated)._
Global endpoints excluded (present on ≥4 tabs): /api/new-notification, /api/user-data, /logging-settings, /mtc/event, /pixels/a2_i42x04qn0ir1/config, /visitor/v3/channels/website, /xirr

## Dashboard
### Unique API endpoints (tab-specific, deduplicated)
- `/api/my-investments/dashboard-allocation` → current_currency_symbol, data, status
- `/api/my-investments/dashboard-overview` → (list response)
- `/api/my-investments/dashboard-performance` → (list response)
- `/api/my-investments/dashboard-period-returns` → is_add_investor, unverified_labels, tab_list, assets_allocation {debt, equity, others}, user_investment_types {all, fund, nps, stock}, active_tab_id, period_return_data {as_of_date, as_of_date_ddmmyy, as_of_date_yyyymmdd, fd_perc_gains_inflation_adjusted, fund_perc_gains_inflation_adjusted, gains, gains_formatted, gains_inflation_adjusted}, all_return {as_of_date, as_of_date_ddmmyy, as_of_date_yyyymmdd, fd_perc_gains_inflation_adjusted, fund_perc_gains_inflation_adjusted, gains, gains_formatted, gains_inflation_adjusted}, xirr_url_all, current_currency_symbol, selected-label-ids, current_amount {total_magnitude_symbol, total_ports_value, total_ports_value_formatted, total_ports_value_magnituded, total_ports_value_magnituded_formatted}, alerts_cnt, labels-list, verified_labels, xirr_url_ud, watchlist_alert_count, return_by_inv_type, status, invested_amount {invested_amount_formatted, invested_amount_magnituded, invested_amount_magnituded_formatted, invested_amount_magnituded_magnitude_symbol}
- `/api/my-investments/dashboard-tax` → series, frmt_category_data, categories, frmt_series, current_currency_symbol, taxation, implication_year
- `/api/my-investments/dashboard-top-gainers-and-losers` → current_currency_symbol, top_gainers, top_losers
- `/api/my-investments/dashboard-transaction` → (list response)

### Table columns (deduplicated)
- (no data tables captured on this tab)

### Interactive controls (deduplicated, globals excluded)
- Dropdowns/filters: All Investment; Return Value
- Time-range pills: (pill groups embedded in selects — see dropdowns)
- Role/nav tabs excluded (global navbar): Dashboard, Overview, Performance, Analysis, Tax Report, Transactions, Alerts

## Overview
### Unique API endpoints (tab-specific, deduplicated)
- (none beyond global endpoints)

### Table columns (deduplicated)
- Fund name | Rating Folio no.
- Last Price
- 1 Day Change%Change
- Total CostCost per unit
- Current ValueUnits
- % of Portfolio
- Total ReturnReturn % pa
- Company Name | Rating Demat A/c
- Total CostCost per share
- Current ValueShares
- Scheme name
- Security's Name

### Interactive controls (deduplicated, globals excluded)
- Dropdowns/filters: (none tab-specific)
- Time-range pills: (pill groups embedded in selects — see dropdowns)
- Role/nav tabs excluded (global navbar): Dashboard, Overview, Performance, Analysis, Tax Report, Transactions, Alerts

## Performance
### Unique API endpoints (tab-specific, deduplicated)
- `//xirr` → xirr_inflation, index_xirr, index-id, xirr, xirr_comparison
- `/api/my-investments/investment-history-chart` → (list response)

### Table columns (deduplicated)
- Label/Investor's name
- Current Value As of
- Invested Amount
- Gain/Loss in All Time
- vs BSE Sensex
- Actual
- inflation adjusted
- % Absolute
- % P.A.
- Amount
- Fund name | Rating Folio no.
- Company Name | Rating Demat A/c
- Scheme name
- Security's Name

### Interactive controls (deduplicated, globals excluded)
- Dropdowns/filters: BSE Sensex; None
- Time-range pills: (pill groups embedded in selects — see dropdowns)
- Role/nav tabs excluded (global navbar): Dashboard, Overview, Performance, Analysis, Tax Report, Transactions, Alerts

## Analysis
### Unique API endpoints (tab-specific, deduplicated)
- `/api/my-investments/fund-exit-load-breakup-chart` → (list response)
- `/api/my-investments/fund-lock-in-breakup-chart` → (list response)
- `/my-investments/diversification-datatable` → data, recordsTotal, draw, recordsFiltered, all_mf_verified

### Table columns (deduplicated)
- Period
- Amount (Rs)
- Investment Type
- No. of investments
- Value
- Portfolio %
- Rating
- Fund Holding %
- Company Name
- Quality Score
- Current Value (₹)
- % of direct stock holdings
- % of stock holdings
- Reason
- Valuation score
- Investments
- Locked-in value Units
- Value redeemable free of exit load
- Value redeemable with exit load
- Company
- Day/s to sell
- Liquidity
- Capitalisation
- % of equity
- Security type
- % of debt
- Sector
- Current Valueindirect holding
- % of indirect holding
- Current Valuedirect holding
- % of direct holding
- Current Valuetotal portfolio
- Current Value
- % of equity investments
- % of debt investments
- Company Sector Capitalisation
- % of total equity
- Instrument name
- Instrument type
- % of fixed income

### Interactive controls (deduplicated, globals excluded)
- Dropdowns/filters: (none tab-specific)
- Time-range pills: (pill groups embedded in selects — see dropdowns)
- Role/nav tabs excluded (global navbar): Dashboard, Overview, Performance, Analysis, Tax Report, Transactions, Alerts

## Tax Report
### Unique API endpoints (tab-specific, deduplicated)
- (none beyond global endpoints)

### Table columns (deduplicated)
- Fund Name | Rating
- Value
- Invested
- Total Gains
- Taxable
- Estd Tax
- In-Hand Gains
- Company Name & Demat Ac. | Rating
- Scheme name
- Security's Name

### Interactive controls (deduplicated, globals excluded)
- Dropdowns/filters: (none tab-specific)
- Time-range pills: (pill groups embedded in selects — see dropdowns)
- Role/nav tabs excluded (global navbar): Dashboard, Overview, Performance, Analysis, Tax Report, Transactions, Alerts

## Transactions
### Unique API endpoints (tab-specific, deduplicated)
- (none beyond global endpoints)

### Table columns (deduplicated)
- Transaction Date
- Scheme nameFolio no.
- Transaction Type
- Price
- UnitsCredit/Debit
- Balance Units
- AmountCredit/Debit
- Market Value
- Company NameDemat A/c
- SharesCredit/Debit
- Cash Payout
- BrokeragePer Share
- Scheme name
- Security's Name
- Interest

### Interactive controls (deduplicated, globals excluded)
- Dropdowns/filters: (none tab-specific)
- Time-range pills: (pill groups embedded in selects — see dropdowns)
- Role/nav tabs excluded (global navbar): Dashboard, Overview, Performance, Analysis, Tax Report, Transactions, Alerts

## Alerts
### Unique API endpoints (tab-specific, deduplicated)
- (none beyond global endpoints)

### Table columns (deduplicated)
- (no data tables captured on this tab)

### Interactive controls (deduplicated, globals excluded)
- Dropdowns/filters: All Investment; All Alerts
- Time-range pills: (pill groups embedded in selects — see dropdowns)
- Role/nav tabs excluded (global navbar): Dashboard, Overview, Performance, Analysis, Tax Report, Transactions, Alerts

## Data feasibility tags (my-finance-pwa)
_Tags: LOCAL_DB (existing investment_holdings + investment_transactions) · FREE_API (Yahoo Finance / AMFI / npsnav.in) · EXTERNAL_OR_SCRAPE (MF underlying/AMC) · VR_PROPRIETARY (Star Ratings / Quality Score / VR alerts).

### Dashboard
- `Portfolio Planner` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `Top Rated Stocks` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `4 Portfolio out of 8 ashokrao dattprasad mandakini PRAN 1101` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `<₹> Lakh <₹> Lakh Invested` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Performance` → **LOCAL_DB** (XIRR/returns recomputed from investment_transactions (signed paise) + investment_holdings)
- `Allocation` → **LOCAL_DB** (Holdings categories in investment_holdings (need per-holding assetClass mapping))
- `Transactions` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Estimated Tax` → **LOCAL_DB** (Gain/holding-period math from investment_transactions (FIFO); FY buckets already derivable)
- `Returns by Investment Type` → **LOCAL_DB** (XIRR/returns recomputed from investment_transactions (signed paise) + investment_holdings)
- `Top Gainers & Losers` → **LOCAL_DB** (XIRR/returns recomputed from investment_transactions (signed paise) + investment_holdings)
- `Top Gainers` → **LOCAL_DB** (XIRR/returns recomputed from investment_transactions (signed paise) + investment_holdings)
- `VR’s Analysis` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)

### Overview
- `Portfolio Planner` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `Top Rated Stocks` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `4 Portfolio out of 8 ashokrao dattprasad mandakini PRAN 1101` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `<₹> Lakh <₹> Lakh Invested` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Mutual Fund / SIF (6)` → **FREE_API** (AMFI daily NAV feeds; npsnav.in for PPF/NPS NAVs)
- `Stocks (44)` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `National Pension System (NPS) (3)` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `SGB investments (1)` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Fund name | Rating Folio no.` → **VR_PROPRIETARY** (VR Star Ratings / Quality Score — no free equivalent; replace with AMFI category ranks or drop)
- `Last Price` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `1 Day Change%Change` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Total CostCost per unit` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Current ValueUnits` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `% of Portfolio` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Total ReturnReturn % pa` → **LOCAL_DB** (XIRR/returns recomputed from investment_transactions (signed paise) + investment_holdings)
- `Company Name | Rating Demat A/c` → **VR_PROPRIETARY** (VR Star Ratings / Quality Score — no free equivalent; replace with AMFI category ranks or drop)
- `Total CostCost per share` → **LOCAL_DB** (Per-unit brokerage derivable from transaction amounts/units)
- `Current ValueShares` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `Scheme name` → **FREE_API** (AMFI daily NAV feeds; npsnav.in for PPF/NPS NAVs)
- `Security's Name` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)

### Performance
- `Portfolio Planner` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `Top Rated Stocks` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `4 Portfolio out of 8 ashokrao dattprasad mandakini PRAN 1101` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `<₹> Lakh <₹> Lakh Invested` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Aggregate Performance` → **LOCAL_DB** (XIRR/returns recomputed from investment_transactions (signed paise) + investment_holdings)
- `Performance Graph` → **LOCAL_DB** (XIRR/returns recomputed from investment_transactions (signed paise) + investment_holdings)
- `Mutual Funds / SIFs` → **FREE_API** (AMFI daily NAV feeds; npsnav.in for PPF/NPS NAVs)
- `Stocks` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `National Pension System (NPS)` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `SGB investments` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Label/Investor's name` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Current Value As of` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `Invested Amount` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Gain/Loss in All Time` → **LOCAL_DB** (XIRR/returns recomputed from investment_transactions (signed paise) + investment_holdings)
- `vs BSE Sensex` → **FREE_API** (Index benchmarks via Yahoo Finance ^BSESN/^NSEI)
- `Actual` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `inflation adjusted` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `% Absolute` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `% P.A.` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Amount` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Fund name | Rating Folio no.` → **VR_PROPRIETARY** (VR Star Ratings / Quality Score — no free equivalent; replace with AMFI category ranks or drop)
- `Company Name | Rating Demat A/c` → **VR_PROPRIETARY** (VR Star Ratings / Quality Score — no free equivalent; replace with AMFI category ranks or drop)
- `Scheme name` → **FREE_API** (AMFI daily NAV feeds; npsnav.in for PPF/NPS NAVs)
- `Security's Name` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)

### Analysis
- `Portfolio Planner` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `Top Rated Stocks` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `4 Portfolio out of 8 ashokrao dattprasad mandakini PRAN 1101` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `<₹> Lakh <₹> Lakh Invested` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Go to` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Value Research Insights` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `You have received <₹> in dividends in the last twelve months` → **LOCAL_DB** (Present in investment_transactions as signed paise)
- `Portfolio Profile` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Your portfolio is geared to deliver growth in the long run.` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Quality Score` → **VR_PROPRIETARY** (VR Star Ratings / Quality Score — no free equivalent; replace with AMFI category ranks or drop)
- `Valuation score` → **VR_PROPRIETARY** (VR Star Ratings / Quality Score — no free equivalent; replace with AMFI category ranks or drop)
- `Liquidity` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Asset Allocation` → **LOCAL_DB** (Holdings categories in investment_holdings (need per-holding assetClass mapping))
- `Geographic Diversity` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Equity Sector Diversity` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Debt Credit Rating` → **VR_PROPRIETARY** (VR Star Ratings / Quality Score — no free equivalent; replace with AMFI category ranks or drop)
- `Diversity in Direct Stock Investments` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Period` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Amount (Rs)` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Investment Type` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `No. of investments` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Value` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Portfolio %` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Rating` → **VR_PROPRIETARY** (VR Star Ratings / Quality Score — no free equivalent; replace with AMFI category ranks or drop)
- `Fund Holding %` → **EXTERNAL_OR_SCRAPE** (MF underlying-holdings data (AMC factsheets / scrape) needed for look-through tables)
- `Company Name` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Current Value (₹)` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `% of direct stock holdings` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `% of stock holdings` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Reason` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Investments` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Locked-in value Units` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Value redeemable free of exit load` → **VR_PROPRIETARY** (Lock-in/exit-load flags are VR-annotated; approximate from transaction dates + scheme rules)
- `Value redeemable with exit load` → **VR_PROPRIETARY** (Lock-in/exit-load flags are VR-annotated; approximate from transaction dates + scheme rules)
- `Company` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Day/s to sell` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Capitalisation` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `% of equity` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Security type` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `% of debt` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Sector` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Current Valueindirect holding` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `% of indirect holding` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Current Valuedirect holding` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `% of direct holding` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Current Valuetotal portfolio` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `Current Value` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `% of equity investments` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `% of debt investments` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Company Sector Capitalisation` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `% of total equity` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Instrument name` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Instrument type` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `% of fixed income` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)

### Tax Report
- `Portfolio Planner` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `Top Rated Stocks` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `4 Portfolio out of 8 ashokrao dattprasad mandakini PRAN 1101` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `<₹> Lakh <₹> Lakh Invested` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Portfolio-wise Overview` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `ashokrao’s Taxes` → **LOCAL_DB** (Gain/holding-period math from investment_transactions (FIFO); FY buckets already derivable)
- `dattprasad’s Taxes` → **LOCAL_DB** (Gain/holding-period math from investment_transactions (FIFO); FY buckets already derivable)
- `mandakini’s Taxes` → **LOCAL_DB** (Gain/holding-period math from investment_transactions (FIFO); FY buckets already derivable)
- `PRAN 110155103012’s Taxes` → **LOCAL_DB** (Gain/holding-period math from investment_transactions (FIFO); FY buckets already derivable)
- `Mutual Funds / SIFs` → **FREE_API** (AMFI daily NAV feeds; npsnav.in for PPF/NPS NAVs)
- `Stocks` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `NPS` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `SGB investments` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Fund Name | Rating` → **VR_PROPRIETARY** (VR Star Ratings / Quality Score — no free equivalent; replace with AMFI category ranks or drop)
- `Value` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Invested` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Total Gains` → **LOCAL_DB** (XIRR/returns recomputed from investment_transactions (signed paise) + investment_holdings)
- `Taxable` → **LOCAL_DB** (Gain/holding-period math from investment_transactions (FIFO); FY buckets already derivable)
- `Estd Tax` → **LOCAL_DB** (Gain/holding-period math from investment_transactions (FIFO); FY buckets already derivable)
- `In-Hand Gains` → **LOCAL_DB** (XIRR/returns recomputed from investment_transactions (signed paise) + investment_holdings)
- `Company Name & Demat Ac. | Rating` → **VR_PROPRIETARY** (VR Star Ratings / Quality Score — no free equivalent; replace with AMFI category ranks or drop)
- `Scheme name` → **FREE_API** (AMFI daily NAV feeds; npsnav.in for PPF/NPS NAVs)
- `Security's Name` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)

### Transactions
- `Portfolio Planner` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `Top Rated Stocks` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `4 Portfolio out of 8 ashokrao dattprasad mandakini PRAN 1101` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `<₹> Lakh <₹> Lakh Invested` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
- `Mutual Fund / SIF` → **FREE_API** (AMFI daily NAV feeds; npsnav.in for PPF/NPS NAVs)
- `Stocks` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `NPS` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `SGB investments` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Transaction Date` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Scheme nameFolio no.` → **FREE_API** (AMFI daily NAV feeds; npsnav.in for PPF/NPS NAVs)
- `Transaction Type` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Price` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `UnitsCredit/Debit` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Balance Units` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `AmountCredit/Debit` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Market Value` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `Company NameDemat A/c` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `SharesCredit/Debit` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Cash Payout` → **LOCAL_DB** (Present in investment_transactions as signed paise)
- `BrokeragePer Share` → **LOCAL_DB** (Per-unit brokerage derivable from transaction amounts/units)
- `Scheme name` → **FREE_API** (AMFI daily NAV feeds; npsnav.in for PPF/NPS NAVs)
- `Security's Name` → **LOCAL_DB** (Default: derivable from existing holdings/transactions)
- `Interest` → **LOCAL_DB** (Present in investment_transactions as signed paise)

### Alerts
- `Portfolio Planner` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `Top Rated Stocks` → **FREE_API** (Yahoo Finance quotes for listed stocks/equity NAVs)
- `4 Portfolio out of 8 ashokrao dattprasad mandakini PRAN 1101` → **VR_PROPRIETARY** (VR Planner feature — proprietary workflow)
- `<₹> Lakh <₹> Lakh Invested` → **LOCAL_DB** (Sum of non-voided postings per holding/account)
