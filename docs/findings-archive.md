
================================================================================
ARCHIVED 2026-12-21T03:43Z — full findings.md log (prior sessions)
================================================================================
# Findings — Reports Redesign Phase 1a (read-only investigation)

All claims VERIFIED by reading files/lines unless marked HYPOTHESIS.

## F1. How `/reports` loads accounts; `account_balances` not queried there
- VERIFIED: `app/reports/page.tsx:275-289` (`loadReference`) queries only `accounts` (line 278: `.eq('is_active', true)`, selects id/name/type/subtype/currency/is_active/credit_limit_minor/statement_day/due_day) and `categories`. It stores only display accounts: line 284 `setAccounts(allAcc.filter(a => a.type !== 'income' && a.type !== 'expense' && a.type !== 'equity'))` — liabilities included in this state.
- VERIFIED: `grep -n "account_balances" app/reports/page.tsx` → **no matches**. The page never reads balances. `AccountRow` there carries no `balance_minor`.
- VERIFIED: `/` does query balances: `app/page.tsx:140` `db.from('account_balances').select('id,name,type,subtype,balance_minor,is_active')`, then line 156 filters `type !== income/expense/equity && is_active`. `BalanceRow` (lib/types.ts:29-32) has its own `type`, `subtype`, `is_active`, `balance_minor`.
- CONSEQUENCE: SnapshotStrip must fetch `account_balances` itself (new query) — the page's `accounts` state is insufficient (no balances). This does not change any existing query.

## F2. Type / subtype / sign conventions
- VERIFIED: `lib/types.ts:1` `AccountType = 'asset' | 'liability' | 'income' | 'expense' | 'equity'`; `lib/types.ts:2-4` `AccountSubtype = 'bank' | 'cash' | 'wallet' | 'investment' | 'fd' | 'system' | 'credit_card' | 'loan' | 'other'`. Liquid cash subtypes are exactly `'bank' | 'cash' | 'wallet'` (`components/AccountCards.tsx:149`).
- VERIFIED: home-page aggregation pattern, `components/AccountCards.tsx:145`:
  `const activeAssets = balances.filter(b => b.is_active && b.type === 'asset' && b.subtype !== 'system');`
  then `sumBy(b => b.subtype === 'bank' || 'cash' || 'wallet')` (line 149), `investment` (line 151), `fd` (line 150).
- VERIFIED sign convention — liabilities are stored **negative** in `balance_minor`:
  - `components/AccountCards.tsx:152`: `owed = balances.filter(b => b.is_active && b.type === 'liability').reduce((s, b) => s - b.balance_minor, 0);` (negates to get positive owed).
  - `components/AccountCards.tsx:158`: `Net worth = assets - owed` → equal to summing asset balances + liability balances directly (liabilities already negative). **Do NOT double-negate.**
  - `components/AccountCards.tsx:175`: display uses `b.type === 'liability' ? -b.balance_minor : b.balance_minor`.
- Therefore: Net worth = `Σ balance_minor` over `is_active && type in ('asset','liability') && subtype !== 'system'` (plain sum, no sign flips). Card-owed pill: credit_card rows with `balance_minor < 0` → show `formatINR(-balance_minor)`.
- VERIFIED: `lib/money.ts:32` `export function formatINR(minor: number): string`.

## F3. `p_ranges` payload shape for `dashboard_summary`
- VERIFIED: `lib/reportFilters.ts:10` `export interface RangePayload { from: string; to: string }` (ISO dates); `rangesToPayload(ranges: DateRange[])` line 13.
- VERIFIED call shape, `app/reports/page.tsx:330-334`:
  `db.rpc('dashboard_summary', { p_ranges: payload, p_account_ids: idsOrNull(accIds), p_category_ids: idsOrNull(catIds) })` — `idsOrNull` returns `number[] | null` (lib/reportFilters.ts:36). `app/page.tsx:301-302` same shape ("Same p_ranges payload shape as Reports", comment at app/page.tsx:295).
- VERIFIED SQL: `dashboard_summary(p_ranges jsonb, p_account_ids bigint[], p_category_ids bigint[])` (database/database_schema.sql:419). Null p_account_ids/p_category_ids → "All" (schema: `(not exists (select 1 from r) or ...)`).
- VERIFIED result: `DashboardSummary` (lib/types.ts:34-38): `{ income_minor, expense_minor, by_category: SummaryCategory[], by_period: SummaryPeriod[] }`; `SummaryPeriod = { period, income_minor, expense_minor }` (line 33).
- VERIFIED granularity: schema `gran` CTE — `(max(txn_date) - min(txn_date)) <= 62 → 'day' else 'month'`; period strings are `'YYYY-MM-DD'` (day) or `'YYYY-MM'` (month), ordered by period. `expense_minor` is `sum(p.amount_minor)` on expense accounts → **positive**. Confirmed in TS: `components/CashflowCharts.tsx:64-65` comment; `app/page.tsx:314-317` uses `income - expense` for net.
- VERIFIED: `by_period` only contains periods with postings (`group by 1` over posts, no zero-fill); a month with no rows simply won't appear → "N months" count = distinct `period.slice(0,7)` keys with `expense_minor > 0`.
- DATA CHECK NEEDED: deployed `dashboard_summary` must match `database/database_schema.sql`; schema files may differ from deployed DB. Read-only SQL for user:
  `select pg_get_functiondef('public.dashboard_summary(jsonb, bigint[], bigint[])'::regprocedure);`

## F4. Insertion points, snippets, risks
### Lines to change
1. NEW FILE `components/reports/SnapshotStrip.tsx` (<150 lines):
   - `'use client'`; props: `{ today: string }` (page already has `useToday()` at app/reports/page.tsx:23/108 — pass it as prop; component itself never calls `new Date()`/`todayISO()` in render).
   - Own fetch: `getSupabase().from('account_balances').select('type,subtype,balance_minor,is_active')` + one `rpc('dashboard_summary', { p_ranges: runwayRanges, p_account_ids: null, p_category_ids: null })`.
   - Runway months: from `today`, complete months are those < current month. With `lib/dates.ts` helpers: `startOfMonthISO(today)` = first of current month (line 43); end of last month = `addDaysISO(startOfMonthISO(today), -1)` (line 37); from = `startOfMonthISO(addDaysISO(startOfMonthISO(today), -92))`-ish, i.e. walk back 3 months via `addDaysISO(start, -1)` then `startOfMonthISO`. All UTC-safe per lib/dates.ts:37-52.
   - Runway = liquidCashMinor / avg(monthly expense_minor over months with expense data); show `(avg/MINOR_PER_RUPEE).toFixed(1) months` + `based on N months`; hide card when N === 0 or avg <= 0.
   - Layout: `grid grid-cols-2 gap-3 lg:grid-cols-4`, values `tabular-nums`, labels include an "As of today" heading.
2. `app/reports/page.tsx`:
   - import + render `<SnapshotStrip today={today} />` inside the `flex flex-col gap-4 sm:gap-6` container at line 540, immediately after the error-banner block (line 538) and before the "Compact summary bar" div (lines 541-542). Snippet sketch:
     ```tsx
     {/* As-of-today snapshot: balances + runway, independent of period/filters. */}
     <SnapshotStrip today={today} />
     ```
   - Label the existing KPI row "Selected period": the KPI grid at line 565 (`grid grid-cols-2 ... sm:grid-cols-3`) has no heading today (grep "Selected period" → no matches); add a small label above it.
### What could break
- INACTIVE / stray accounts — VERIFIED relevance: `account_balances` rows carry their own `is_active`; must filter `is_active && subtype !== 'system'`. Never match by name (inactive old "ICICI Bank" id 10 with stray opening entry — AGENTS.md gotcha; id unverified from code, treat as user-reported).
- LIABILITY SIGN — VERIFIED liabilities are negative; a plain sum gives net worth. HYPOTHESIS-risk: if any deployed data stores a card as positive credit, the "Card owed" pill logic (`balance_minor < 0`) would silently hide it — data check needed:
  `select id, name, subtype, balance_minor from account_balances where type = 'liability' order by balance_minor;`
- ≤62-DAY DAILY BUCKETS — VERIFIED: 3 complete months ≈ 89-92 days > 62 so `gran` would pick 'month' anyway, but if any range were short, `period` is `'YYYY-MM-DD'`; `slice(0,7)` is safe for both granularities. Edge: `period` for month granularity is already 7 chars — slice is a no-op, safe.
- NO COMPLETE MONTH — VERIFIED: `by_period` has no zero-filled rows; months without expense data are absent. Guard N === 0 / avg <= 0 → hide Runway card. Also hide while `today === null` (useToday pre-mount) to avoid SSR/CSR mismatch (hydration).
- HYDRATION — VERIFIED pattern: `useToday()` returns `null` until mounted (lib/use-today.ts:12, doc comment); the page gates `load()` on `today` (line 292 `if (!today) return;`). SnapshotStrip should render a skeleton/placeholder until `today` prop is non-null; its effect-driven fetch mirrors the existing `load` pattern.
- 360px — VERIFIED existing grids: reports KPI grid is `grid-cols-2 sm:grid-cols-3` (line 565); AccountCards summary is `grid-cols-3` (line 157). Strip spec 2x2 on 360px + 4-col on lg fits Tailwind defaults: `grid-cols-2 lg:grid-cols-4`. Card text must stay ≥16px-ish per existing report typography (text-xs labels used elsewhere on this page; strip is dashboard-style so keep values `text-base`/`text-lg tabular-nums`).
- VERIFIED: `app/reports/page.tsx` uses legacy `supabase()` shim (line 276 `const db = supabase();`); SnapshotStrip should use `getSupabase()` per new-code convention (AGENTS.md).
- VERIFIED baseline: no `test` script; type-check `npx tsc --noEmit`; lint baseline 24 problems (AGENTS.md).

---

# Findings — Reports Redesign Phase 1b (read-only investigation)

All claims VERIFIED by reading files/lines unless marked HYPOTHESIS.

## F5. Current KPI grid and computation lines (`app/reports/page.tsx`, 925 lines)
- VERIFIED: "Selected period" label + grid: label lines 570-572, grid line 565 `<div className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-6">`.
- VERIFIED cards inside the grid:
  - Income — lines 574-575: `<Kpi label="Income" value={formatINR(incomeNow)} tone="text-emerald-400" sub={pctCmp(incomeNow, prevSummary?.income_minor ?? null, true)} />`.
  - Expenses — lines 576-577: same shape, `expenseNow`, `text-red-400`, `upGood=false`.
  - Net — lines 578-583: `label="Net"` (not "Net Cash Flow"), `value={formatINRSigned(netNow)}`, `className="col-span-2 sm:col-span-1"`, `tone={netNow >= 0 ? 'text-blue-400' : 'text-amber-400'}`, `sub={netCmp}`.
  - Savings rate — lines 585-588: rendered only `{incomeNow > 0 ? ... : null}`; value `${Math.round((netNow / incomeNow) * 100)}%`; tone red when netNow < 0.
  - Avg spend/day — lines 590-594: rendered only `{spendDays > 0 ? ... : null}`; value `formatINR(Math.round(expenseNow / spendDays))` — a 5th card today, no day-count basis text.
- VERIFIED base figures, lines 501-503: `incomeNow = summary?.income_minor ?? 0`, `expenseNow = summary?.expense_minor ?? 0`, `netNow = incomeNow - expenseNow`. These are the values that must not change (Done-when 1). `formatINR` renders `₹34,864.00`-style output (`lib/money.ts:32-35`, Intl en-IN, 2 decimals).
- VERIFIED comparison machinery:
  - `prevInfo` useMemo, lines 171-214: null when `mode === 'days' || payload.length === 0` (line 172 — **All time has no comparison at all**), non-contiguous months, half-set custom range, or previous window not reached. Fair-cut trimming at today's day-of-month for months/years/custom.
  - Prev fetch: lines 336-346 (`prevInfo ? db.rpc('dashboard_summary', { p_ranges: prevInfo, ... }) : Promise.resolve({ data: null, error: null })`); stored line 354; reset to null while loading (line 299).
  - `prevLabel` lines 505-507 (`'previous period'` fallback).
  - `pctCmp(cur, prev, upGood)` lines 508-520: `prev === null || (cur === 0 && prev === 0)` → hidden; **`prev === 0` → renders the literal `'new'` badge (lines 511-512)**; else `▲/▼ N% vs {prevLabel}` with `title=formatINRSigned(diff)`.
  - `netCmp` lines 522-529: `prevNet = prevSummary.income_minor - prevSummary.expense_minor`; delta line hidden only when `prevNet === null || (netNow === 0 && prevNet === 0)`; otherwise always shows `▲/▼ formatINRSigned(netDiff) vs {prevLabel}` — **a zero-data previous period (income 0 + expense 0, so prevNet === 0) still renders pctCmp's 'new' and netCmp's ±delta** → this is the misleading-delta bug (Done-when 3).
- VERIFIED Avg spend/day day count, lines 530-533: `spendDays = isoDayNum(min(span.to, today ?? span.to)) - isoDayNum(span.from) + 1` — the **raw preset span**, clamped at today; empty leading days (e.g. "This month" selected on the 1st, or a month whose first matching txn is later) are counted. This is what Done-when 2 wants changed.
- VERIFIED `Kpi` component, lines 894-904: local function in page.tsx (`label`, `value`, `tone`, `sub?: ReactNode`, `className`); `tabular text-lg sm:text-xl font-bold` value. Phase 1b must extract or share it (component is <150 lines total, so duplicating or moving `Kpi` is feasible).

## F6. Where the earliest transaction date in the selected period is available
- VERIFIED: `dashboard_summary` returns **no earliest-date field** — `database/database_schema.sql:479-493`: output keys are exactly `income_minor`, `expense_minor`, `by_category`, `by_period`. TS mirror: `lib/types.ts:36-38` (`DashboardSummary`).
- VERIFIED: granularity CTE `database/database_schema.sql:452-453`: `days = max(txn_date) - min(txn_date)`; `days <= 62 → 'day'` (period `'YYYY-MM-DD'`), else `'month'` (`'YYYY-MM'`) (schema:470-473). `by_period` rows are `order by period` (schema:490) and only include periods that have postings → `by_period[0]` is the earliest period with data.
- CONCLUSION (Done-when case = All time over a >62-day span): `by_period[0].period` gives only the earliest **month** (`YYYY-MM`), not the exact first-transaction date. **`by_period` alone cannot satisfy requirement 2 for >62-day periods.**
- VERIFIED: transaction-set equivalence — `matched` CTE excludes `voided_at` and `kind = 'opening'` (schema:429-431), exactly matching the page's txn query (page.tsx:315-317 `.is('voided_at', null).neq('kind', 'opening')`), and both apply the same account/category filters (schema:433-439; page.tsx:322-327 aliased `fa`/`fc` inner joins). So a min-date read over `transactions` with the same `or(...)` date filter + `fa`/`fc` inner-join filters would be consistent with `summary`.
- VERIFIED: `txns` state is NOT reliable for the earliest date — ordered `txn_date` **descending** with `.limit(LIST_LIMIT)` = 500 (page.tsx:30, 316-320); the UI itself warns "first 500 only" (lines 743-748). For All time the oldest transactions are truncated, so the last `txns` element is not the true first transaction.
- HYPOTHESIS (implementation option, within "SQL: None" — a plain table read, no migration): add one minimal read-only query, e.g. `getSupabase().from('transactions').select('txn_date', { head: false }).eq('voided_at', ...)...order('txn_date', { ascending: true }).limit(1)` with the same date/account/category filters as `load()`; this yields the exact first txn date for any span length. Alternative without a new query: use `by_period[0].period` when `period.length === 10` (day granularity) and show a month-granular basis ("since Sep 2026") otherwise — weaker than the requirement for All time.
- DATA CHECK NEEDED: deployed `dashboard_summary` must match `database/database_schema.sql` (two schema files exist; which is current is unconfirmed — AGENTS.md). Read-only SQL for the user:
  `select pg_get_functiondef('public.dashboard_summary(jsonb, bigint[], bigint[])'::regprocedure);`
- DATA CHECK NEEDED (Done-when 1 totals): totals come from the deployed RPC; to re-verify Income ₹34,864.00 / Expenses ₹44,861.00 for Medicine + Tests & Reports + Mediclaim, All time:
  ```sql
  select id, name from public.categories where name in ('Medicine','Tests & Reports','Mediclaim');
  select public.dashboard_summary('[]'::jsonb, null, array[<id1>,<id2>,<id3>]);
  ```
  (`'[]'::jsonb` = no range rows → the SQL's all-time branch, schema:435-436.)

## F7. What could break
- ALL TIME / >62-DAY SPANS — VERIFIED: `payload = []` → `span = null` (page.tsx:167, `spanOf` returns null for empty payload, `lib/reportFilters.ts:24-26`) → `spendDays = 0` (line 531 guard) → Avg spend/day card is **hidden entirely for All time today** (line 590). The new design must (a) not crash on `span === null` and (b) source the first-transaction day from somewhere other than `span` — see F6. Also `prevInfo` is null for All time (line 172), so no comparison lines are rendered at all there.
- EMPTY LEADING DAYS — VERIFIED: preset ranges start at month/period boundaries (`monthFromFirst` line 51; PRESETS lines 74-83) regardless of where the first matching txn falls; current `spendDays` counts from `span.from` (line 532). Fix must switch the basis to first-txn date and show the basis (e.g. "₹X/day · N days since 2026-09-14").
- ZERO INCOME → SAVINGS RATE — VERIFIED: division is guarded by `incomeNow > 0` (line 585) and the card is omitted otherwise. A "balanced 4-card row" must render the card with a `—` fallback instead of omitting it; keep the divide-by-zero guard.
- ZERO-DATA PREVIOUS PERIOD vs NEGATIVE/ ZERO NET — VERIFIED: `prevSummary` is a non-null object whenever the prev RPC ran, even when it matched zero transactions (income 0, expense 0). Then `pctCmp` shows `'new'` (lines 511-512) and `netCmp` shows a ±delta (lines 524-528) — both must be suppressed. Done-when 3 fix: treat `prevSummary && prevSummary.income_minor === 0 && prevSummary.expense_minor === 0` as "no data" → render nothing (or a quiet baseline note). Negative `prevNet` renders fine today (netCmp uses only the diff, line 527); `pctCmp` is never applied to net, and its inputs (income/expense minors) are always ≥ 0 by construction (schema:454-457 signs).
- 360px 2x2 LAYOUT — VERIFIED current: `grid-cols-2 sm:grid-cols-3` (line 565) with Net as `col-span-2 sm:col-span-1` (line 579). New 4-card row: `grid-cols-2 lg:grid-cols-4` (or `sm:grid-cols-4`) gives 2x2 at 360px; the `col-span-2` hack becomes unnecessary. Keep `tabular`, `formatINR`, and sub-text at `text-xs` (Kpi's existing sub styling, lines 516/525).
- HYDRATION / `useToday()` — VERIFIED: `today = useToday()` (page.tsx:109), null until mounted (`lib/use-today.ts`); `load()` early-returns while null (line 294), `setPrevSummary(null)` at start of every load (line 299). `spendDays` uses `today ?? span.to` (line 532) so the day count shifts after mount. `PeriodKpiRow` should be a pure props component (`summary`, `prevSummary`, `prevLabel`, span/first-txn info) with no own `useToday()`/fetch — the page already owns the data; SnapshotStrip's pattern (`components/reports/SnapshotStrip.tsx:1-32`: `'use client'`, `today`-gated effect, `getSupabase()`) only applies if the component fetches the first-txn date itself (F6 option).
- VERIFIED: no `test` script; checks are `npx tsc --noEmit` + `npm run lint` against the 24-problem baseline (AGENTS.md). No SQL/schema changes in Phase 1b per ROADMAP ("SQL: None") — the F6 min-date query is a plain table read, not a migration.

---

# Findings — Reports Redesign Phase 1c (read-only investigation)

All claims VERIFIED by reading files/lines unless marked HYPOTHESIS.

## F8. Current state of `components/CashflowCharts.tsx` (192 lines)
- VERIFIED: `wc -l components/CashflowCharts.tsx` → **192 lines**. Contains BOTH the donut (lines ~95-139) and the Cash flow panel (lines ~141-186).
- VERIFIED recharts imports, lines 4-6: `Bar, BarChart, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis` — **no `ComposedChart`, no `Line`, no `ReferenceLine`**. All three exist in this recharts version (`node_modules/recharts/types/index.d.ts:106` ComposedChart, `:68` Line, `:58` ReferenceLine).
- VERIFIED chart block, lines 171-181: `<div className="h-56 min-w-0">` → `<ResponsiveContainer>` → `<BarChart data={periods} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>` (line 173) with `XAxis` (174), `YAxis` (176), `Tooltip` (177-178), and two `Bar`s (179-180).
- **Already DONE vs needs adjusting (goal item 4):**
  - Compact ₹ y-axis ticks — **already there**, line 176: `<YAxis width={56} stroke="#9ca3af" fontSize={11} tickFormatter={v => formatINRCompact(Number(v) * 100)} />` (comment above at 175: "₹12,34,567 labels ate the chart"). No change needed.
  - Rounded bar top corners — **already there**, lines 179-180: `radius={[4, 4, 0, 0]}` on both Income and Expense bars. No change needed.
- VERIFIED data units: `periods` rows store **rupees**, not paise — lines 85-86 `out[i].Income += p.income_minor / 100; out[i].Expense += p.expense_minor / 100;`. Both tooltip and tick formatters multiply back `* 100` (lines 176, 178). Any new Net value / ReferenceLine `y` must be in the same rupee units.
- VERIFIED granularity machinery: `Gran` type line 19; `const [gran, setGran] = useState<Gran>('daily')` line 47 (**never reset when the period changes**); `isDaily` line 66 (`raw.every(p => p.period.length === 10)`); `eff` line 67 (`isDaily ? gran : 'monthly'`); bucketing memo lines 68-89 (daily key = `p.period`, weekly key = `weekStartISO(p.period)` (helper line 27), monthly key = `p.period.slice(0, 7)`); Daily/Weekly buttons disabled via line 151 `disabled={!isDaily && g !== 'monthly'}` with title "Daily/weekly unavailable for spans over 62 days" (line 156).
- VERIFIED custom legend, lines 162-168: a `flex items-center gap-3 text-[11px]` div with exactly two swatches — Income `#10b981` (163-164), Expense `#ef4444` (166-167). No `<Legend>` (comment at 112 explains custom legends are used "never clips"). Net must be added here as a third swatch (line style, not `rounded-sm` square).
- VERIFIED tooltip, lines 177-178: default `Tooltip` with `contentStyle={tooltipStyle}` and a simple `formatter={(v) => formatINR(Number(v ?? 0) * 100)}`. It shows per-bar Income/Expense only — no Net row, no savings rate, no `tabular-nums`.

## F9. Where the period length lives (for smart default granularity)
- VERIFIED: `app/reports/page.tsx:706` — `<CashflowCharts summary={summary} filtered={isFiltered} />`. **The component receives NO span/period info**, so it cannot currently compute the day count for the smart default.
- VERIFIED: the period exists on the page — `payload` line 168 (`rangesToPayload(ranges)`), `span` line 169 (`spanOf(payload)`); `spanOf` returns `{ from, to }` or **`null` for All time** (`lib/reportFilters.ts:24-33`, comment line 23 "empty -> null" is about ids; spanOf line 25-26 `if (!payload.length) return null`).
- VERIFIED preset shapes (`app/reports/page.tsx:75-84`): This month ≈ 28-31 days, Last month 28-31, Last 3 months ≈ 89-92, This/Last FY ≈ 365, Last 12 ≈ 365, All time = `[]`; plus Days mode (`days` state line 142) and Custom range (`rangeFrom`/`rangeTo` lines 153-154 area, `ranges` memo 161-166) of arbitrary length.
- IMPLEMENTATION SHAPE (HYPOTHESIS): pass a `span: { from: string; to: string } | null` prop (page already has it at line 169) to the cash-flow panel and derive `spanDays = dayNum(to) - dayNum(from) + 1` with the page's existing deterministic day-number helper (`isoDayNum`, used at line 531 per F5-F7 findings). Thresholds: `>31 → 'monthly'`, `15–31 → 'weekly'`, `<=14 → 'daily'`. For All time (`span === null`) the RPC's `gran` decides anyway: schema gives monthly for >62-day data (F3), and monthly-only `by_period` already forces `eff = 'monthly'` via line 67 — so `null` can safely default to Monthly.
- SYNC RISK (HYPOTHESIS): `gran` (line 47) must re-derive when `span` changes but must NOT fight a manual click within the same period. Clean pattern: keep `manual: Gran | null` state reset to `null` whenever the derived default's inputs change (useEffect keyed on the span key / period label), and render `gran = manual ?? derived`; or compare a stored `manualFor: string` (the period key) and only honor the manual click when `manualFor` equals the current period key. Any `setState` inside an effect keyed on a prop must respect the page's existing `react-hooks/set-state-in-effect` lint reality (baseline already has 4 such pre-existing errors in page.tsx).

## F10. Extend in place vs extract to `components/reports/CashflowCombo.tsx`
- VERIFIED facts: the Cash flow panel is lines 141-186 (~46 lines of JSX) + supporting helpers `Gran`/`MONTH_SHORT`/`parseISODate`/`weekStartISO`/`weekLabel` (lines 19-42) + the `periods`/`raw`/`isDaily`/`eff` memos (lines 64-89) + `tooltipStyle` (line 17) + button/legend markup. The donut is lines 95-139 + `cats`/`catsAll`/`uncategorised`/`totalExpense` memos (lines 50-63). Outer wrapper is a single `grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6` (line 94) with two `<Card>`s.
- VERIFIED precedent: Phase 1a/1b extracted into `components/reports/SnapshotStrip.tsx` and `components/reports/PeriodKpiRow.tsx` (`ls components/reports/`), and ROADMAP Phase 1c **names the file `components/reports/CashflowCombo.tsx`**.
- RECOMMENDATION (HYPOTHESIS — user's call): **extract** the Cash flow panel + its gran helpers into `components/reports/CashflowCombo.tsx` (`'use client'`, props `{ summary, filtered, span }`), then render `<CashflowCombo ... />` in place of the second Card at `app/reports/page.tsx:706`-area; `CashflowCharts.tsx` keeps only the donut (renamed/kept as-is). This matches ROADMAP's file list and the components/reports convention, keeps the Donut untouched for Phase 2b, and gives the combo its own home for the new Net line/tooltip work. In-place extension is also viable (diff stays in one file, no new file) but contradicts the ROADMAP file list.
- Page wiring either way: pass `span` (line 169) and keep `summary`/`filtered`; `Empty` helper (line 189) must be duplicated or moved if the panel is extracted (it's ~3 lines, line 188-190).

## F11. What could break
- NEGATIVE NET / ZERO CROSSING — HYPOTHESIS on Recharts behavior, VERIFIED on data: `Net = Income - Expense` can be negative (e.g. F5: All time Medicine set net is 34,864 − 44,861 < 0). `ComposedChart` + `Bar` + `Line` share the y-axis; negative values extend the axis below 0 automatically. Risk: a `ReferenceLine y={0}` or the avg-expense line rendering oddly if `allowDataOverflow` defaults change; also the rounded `radius={[4,4,0,0]}` tops look wrong on **negative bars** (bar renders downward) — cosmetic; acceptable.
- AVG-EXPENSE REFERENCE LINE UNITS — VERIFIED: `periods` stores rupees (F8), so the line must be `y={avgExpenseRupees}` where `avgExpense = sum(Expense)/periods.length` — but note `by_period` **omits empty periods** (F3), so the average is over buckets-with-data, not calendar days. Decide and label accordingly (HYPOTHESIS: fine for "faint reference").
- `income <= 0` IN TOOLTIP — VERIFIED: with the current `formatter`-based Tooltip (line 177-178) a conditional multi-row custom body is awkward; the existing codebase pattern is a custom `content` component (as used by the Kpi/legend blocks). Plan: custom tooltip body listing Income, Expense (formatINR, `tabular-nums`), Net (formatINRSigned-style or formatINR of negative — note `formatINR` exists at `lib/money.ts:32`, `formatINRSigned` per AGENTS.md), and Savings Rate `${income > 0 ? Math.round(net/income*100) + '%' : '—'}` (guard `income <= 0` → `—`; mirrors PeriodKpiRow's existing guard per progress.md Phase 1b).
- GRANULARITY SYNC — VERIFIED root cause: `gran` is `useState('daily')` (line 47) with no reset path; `eff` (line 67) silently forces monthly when data is month-only. Adding a derived default means the state must react to `span` changes without stomping manual clicks within the same period (F9 sync risk). Also keep the `disabled={!isDaily && g !== 'monthly'}` gate (line 151) — with Weekly as a smart default for 15–31-day spans, `isDaily` is true there (span ≤ 62 days → RPC daily granularity, F3/F6), so Weekly will be enabled exactly when the default picks it.
- 360px LAYOUT — VERIFIED: chart container `h-56 min-w-0` (line 171) and `YAxis width={56}` fixed (line 176) keep x-space deterministic; legend row is `flex flex-wrap` (line 147 `flex flex-wrap items-center justify-between gap-2`) so a third legend entry wraps cleanly at 360px. The added `Line`/`ReferenceLine` don't change the layout box.
- VERIFIED baseline checks: no test script; `npx tsc --noEmit` + `npm run lint` vs the 24-problem baseline (AGENTS.md). No SQL changes (ROADMAP Phase 1c: "SQL: None for v1").

---

# Findings — Reports Redesign Phase 2a (read-only investigation)

All claims VERIFIED by reading files/lines unless marked HYPOTHESIS.

## F12. Active migration folder & conventions
- VERIFIED: `supabase/migrations/` contains `20261119_dad_sharing.sql` + `20261206_search_transaction_ids.sql`; `database/migrations/` contains only `2026_import_statement_notes.sql`. ROADMAP Phase 2 names `supabase/migrations/<date>_reports_analytics.sql` → **`supabase/migrations/` is the active folder**, naming convention `<YYYYMMDD>_<name>.sql`.
- VERIFIED function conventions (`supabase/migrations/20261206_search_transaction_ids.sql`): `create or replace function public.<name>(...) returns ...` (lines 1-9), `language sql stable` (line 10), and explicit ACLs at the end — line 58 `revoke all on function ... from public, anon;`, line 59 `grant execute ... to authenticated;`. No `security definer`, no `set search_path` in the file.
- VERIFIED: `language sql` (non-definer) functions run with **invoker rights**, so table RLS applies automatically — no `security_invoker` clause needed on the function (only the `account_balances` VIEW carries `WITH (security_invoker='true')`, `database/database_schema.sql:1037`). `auth.uid()` appears as table defaults/policies in `supabase/migrations/20261119_dad_sharing.sql` (e.g. lines 8, 16-17, 24, 35-36) — NOT inside the search function.
- VERIFIED: `dashboard_summary` exists ONLY in `database/database_schema.sql` (lines 350, 419); `database-schema.sql` contains **no** `dashboard_summary`/`by_category`/`by_period` at all (grep empty) → that file is stale for this purpose (HYPOTHESIS that it is the older dump; AGENTS.md: ask before touching either schema file — Phase 2a touches neither).
- DATA CHECK NEEDED: deployed `dashboard_summary(jsonb, bigint[], bigint[])` must match `database/database_schema.sql:419-497`. Read-only SQL for the user: `select pg_get_functiondef('public.dashboard_summary(jsonb, bigint[], bigint[])'::regprocedure);`

## F13. `dashboard_summary` (3-arg) — exact semantics to mirror
- VERIFIED signature: `public.dashboard_summary(p_ranges jsonb, p_account_ids bigint[], p_category_ids bigint[]) RETURNS jsonb, LANGUAGE sql STABLE` (`database/database_schema.sql:419-420`).
- VERIFIED tables/columns: `public.transactions` (schema:1016) — `id`, `txn_date date`, `payee text` (NULL-able, :1019), `kind text` (:1026), `voided_at timestamptz` (:1027); `public.postings` (:997) — `txn_id`, `account_id`, `category_id bigint` NULL-able (:1001), `amount_minor bigint NOT NULL` (:1002); `public.categories` (:1083) — `name`, `kind`; `public.accounts` (:975) — `type`.
- VERIFIED matched-CTE exclusions (schema:430-431): `t.voided_at is null` AND `t.kind <> 'opening'`. **Transfers are NOT excluded by kind** — they drop out of the money totals only because their postings sit on asset/liability accounts (totals filter `acc_type = 'income'/'expense'`, schema:454-457). A `kind='transfer'` txn CAN be "matched" if a leg's `category_id` is in `p_category_ids` (exists-filter, schema:437-439) yet still contributes 0 to income/expense sums. Full kind domain: `expense, income, transfer, reversal, opening, trade, dividend, fee, refund` (check constraint, schema:1350); categories kind domain `income, expense, transfer` (schema:1091).
- VERIFIED filters (schema:434-439): null/empty `p_account_ids`/`p_category_ids` → "All" via `coalesce(cardinality(...),0)=0`; account filter = `exists` posting on listed accounts; category filter = `exists` posting with listed category. Leg-level category restriction (schema:448-449): with a category filter, only legs whose `category_id = any(p_category_ids)` OR account type not income/expense are counted (split-bill comment at 446-447).
- VERIFIED totals signs (schema:454-457): `income_minor = sum(-amount_minor)` over `acc_type='income'`; `expense_minor = sum(amount_minor)` over `acc_type='expense'` → both non-negative.
- VERIFIED `by_category` is **expense-only** (schema:462-467): `where p.acc_type = 'expense'`, `group by p.category_id, coalesce(c.name,'Uncategorised')` (left join, :464), `having sum(p.amount_minor) <> 0`; output rows `{category_id, name, amount_minor}` ordered desc (:483-485).
- VERIFIED granularity (schema:452-453, 470-476): `days = max(txn_date)-min(txn_date)` over `post` (ALL postings incl. asset legs of matched txns); `<= 62 → 'day'` (`'YYYY-MM-DD'`), else `'month'` (`'YYYY-MM'`); `by_period` groups by period only — no zero-fill, ordered by period (:488-490).
- DATA CHECK NEEDED: deployed function text (F12 query) — the new RPC must be diffed against it, not just the schema file.

## F14. `Uncategorised` today: NULL legs vs a real category row — two different things
- VERIFIED SQL label: NULL `category_id` renders as name `'Uncategorised'` via `coalesce(c.name, 'Uncategorised')` (schema:461 in 3-arg fn; also :87, :151, :379), but grouping is `group by 1,2` = (category_id, name) (schema:466) → a **real category named "Uncategorised/…" appears as its own row** with its real id, separate from the NULL row (`category_id: null`).
- VERIFIED UI: the donut's uncategorised bucket is found by `catsAll.find(c => c.category_id === null)` (`components/CashflowCharts.tsx:33`), i.e. **only NULL legs**, ignoring any real uncategorised-named category; TS type allows `category_id: number | null` (`lib/types.ts:34`).
- VERIFIED seed: `ensure_defaults()` inserts a REAL category row named **'Uncategorized'** (US spelling, kind 'expense') per user (`database/database_schema.sql:530-534`) — so a real category with a different spelling than the SQL fallback label likely exists; the user-reported **id 13 is unverified from code** (ids are per-user sequence values). Whether id-13-style rows carry postings is a DATA CHECK (query below).
- CONSEQUENCE for the new RPC: JSON output should emit `category_id: -1` for NULL-category legs so the UI can distinguish them from a real id-13 'Uncategorized' category; `p_category_ids` accepting `-1` would need explicit sentinel handling since `-1` never matches a real FK. Exact treatment is **pending the user's query results** (HYPOTHESIS).

## F15. `payee` storage (for Top Payees grouping)
- VERIFIED: `payee text` on `transactions`, NULL-able with no default/NOT NULL (`database/database_schema.sql:1019`); search treats it as `coalesce(t.payee, '') ilike ...` (migration:38). No trim/canonicalisation in schema — HYPOTHESIS: blank strings and case variants exist; null/blank RATE is a DATA CHECK (query below). CSV-import grouping precedent keys on `(rule_key || payee || narration).toUpperCase()` (AGENTS.md gotcha) — the RPC should stay simpler: group expense payees on `btrim(payee)`, excluding null/blank (or fall back to `narration` — user's call, pending rates).

## F16. Proposed RPC (DRAFT — not written to any file yet)
- VERIFIED constraints driving the design: must not modify `dashboard_summary`; totals must equal it for the same `p_ranges`/`p_account_ids`/`p_category_ids` (Done-when); ROADMAP requires `-1` sentinel + `p_granularity` + Top Payees.
- PROPOSED signature (conventions per F12):
  ```sql
  create or replace function public.reports_analytics(
    p_ranges       jsonb    default null,
    p_account_ids  bigint[] default null,
    p_category_ids bigint[] default null,
    p_granularity  text     default 'auto',   -- 'auto' | 'day' | 'week' | 'month'
    p_top_n        integer  default 6
  ) returns jsonb
  language sql stable
  ...
  revoke all on function public.reports_analytics(jsonb, bigint[], bigint[], text, integer) from public, anon;
  grant execute on function public.reports_analytics(jsonb, bigint[], bigint[], text, integer) to authenticated;
  ```
- PROPOSED return shape:
  ```json
  {
    "granularity": "day|week|month",
    "income_minor": 0, "expense_minor": 0,
    "expenses_by_category": [ { "category_id": 13 | -1, "name": "...", "amount_minor": 0 } ],
    "income_by_category":   [ { "category_id": 21 | -1, "name": "...", "amount_minor": 0 } ],
    "by_period": [ { "period": "YYYY-MM-DD | <week-start YYYY-MM-DD> | YYYY-MM", "income_minor": 0, "expense_minor": 0 } ],
    "top_payees": [ { "payee": "...", "amount_minor": 0, "txn_count": 0 } ]
  }
  ```
- Matching rules (HYPOTHESIS→must implement identically): copy the `r`/`matched`/`post`/`tot` CTEs verbatim from `database/database_schema.sql:423-457` (incl. leg-level category filter :448-449) so `income_minor`/`expense_minor` equal `dashboard_summary` by construction; `expenses_by_category` = existing cats logic (:462-467) with `category_id` mapped NULL→-1; `income_by_category` = mirror on `acc_type='income'` summing `-amount_minor`; `by_period` with `'auto'` = identical to schema:470-476; `'week'` = `to_char(date_trunc('week', txn_date), 'YYYY-MM-DD')` (Monday-start, matches `weekStartISO` in `components/reports/CashflowCombo.tsx`); `top_payees` = expense legs, group `btrim(t.payee)`, `sum(p.amount_minor)`, `count(distinct t.id)`, order desc, limit `p_top_n` ("Top 6 + Other" residual computed client-side from `expense_minor`).

## F17. Data-check results (Phase 2a) — VERIFIED (user ran the queries in the Supabase SQL editor)
- VERIFIED (data): real categories matching `%uncategori%`: **id 13** (`Uncategorised`, expense, active) and **id 17** (`Uncategorized`, expense, active).
- VERIFIED (data): postings on **id 13**: 27 expense legs totalling **3882089 minor (₹38,820.89)** — matches the Reports donut. **id 17: 0 postings.**
- VERIFIED (data): `category_id IS NULL` on non-voided, non-opening income/expense legs: **0 rows today** (the `-1` sentinel is future-proofing only; real `Uncategorised` data lives on id 13).
- VERIFIED (data): expense transactions: **114 total, 0 null payees, 0 blank payees** → Top Payees grouping on `lower(btrim(payee))` with no narration fallback is safe for current data.
- Outcome: migration `supabase/migrations/20261213_reports_analytics.sql` drafted per the user's requirements (id 13 stays 13; `-1` emitted only for NULL category legs; `p_category_ids` accepts `-1` for NULL legs; `p_granularity` whitelist w/ auto fallback; positive `income_by_category` via `sum(-amount_minor)`; `top_payees` limited to `greatest(1, least(coalesce(p_top_n,6),50))`). `dashboard_summary` untouched.

---

# Findings — Phase 2b (read-only investigation: Spending Breakdown UI + full-width layout)

All claims VERIFIED by reading files/lines unless marked HYPOTHESIS.

## F18. Where the outer page width cap lives; how to go full-width without touching /dad
- VERIFIED: the cap is entirely in `components/AppShell.tsx` — header wrapper line 52 `mx-auto flex w-full max-w-6xl ...` and the content wrapper line 84 `<main className="mx-auto w-full max-w-6xl px-4 py-4 ... sm:px-6 ...">`. `max-w-6xl` = 1152px, below the 1280px guardrail floor. The mobile bottom nav (line 88-92, `sm:hidden` + inner `max-w-md`) is hidden ≥640px, irrelevant on desktop.
- VERIFIED: every owner page renders through AppShell and adds NO width wrapper of its own — `app/page.tsx:479`, `app/reports/page.tsx:480` (loading) and `:529` (main), `app/settings/page.tsx:324`. Grep for `max-w` in the four owner pages finds only `max-w-xs` truncation on note text (`app/page.tsx:797`, `app/reports/page.tsx:808`) — no layout caps.
- VERIFIED: `/dad` ALSO renders inside AppShell (`app/dad/page.tsx:95-128`, wrapping `LiteDashboardLive` with `readOnly={true}`) and passes no width-related props today. So AppShell is a SHARED component; changing its cap unconditionally would change /dad's layout too.
- VERIFIED: `/login` does NOT use AppShell — own centered wrapper `app/login/page.tsx:26-27` (`flex min-h-dvh items-center justify-center` + `w-full max-w-sm`). Full-width for /login means either keeping the centered card (a form does not benefit from width) or widening — user's call; nothing else caps it.
- VERIFIED: `usePathname` is already imported in AppShell (line 3, used line 19 for the Dad tab).
- OPTIONS (HYPOTHESIS — user picks):
  (a) **Opt-in prop**: add `wide?: boolean` to AppShell (default `false`); owner pages pass `wide`; header+main switch from `max-w-6xl` to `max-w-none` (or `2xl`/fluid + `px-6`) when true. `/dad` keeps default → its rendered markup and layout are byte-identical; no `/dad` or `/lite` file is modified. Cleanest, explicit.
  (b) **Pathname-based**: AppShell auto-widens unless `pathname === '/dad'` (or widens only for `/`, `/reports`, `/settings`). No page-file changes, but hides routing policy in the shell and risks /dad regressions.
  Recommendation: (a). Editing `components/AppShell.tsx` is unavoidable for any approach; it is not a `/dad`-app file, and /dad's output does not change under (a).
- Full-width plan (1280–1920px, HYPOTHESIS): when `wide`, main becomes `mx-auto w-full px-6` (no max-w) with existing responsive grids doing the rest; `/reports` Act-2 grid at `app/reports/page.tsx:708` (`grid-cols-1 lg:grid-cols-2`) and the CashflowCharts row (`components/CashflowCharts.tsx:37`) then use the extra width naturally; SpendingBreakdown can add an `xl:grid-cols-[2fr,1fr]`-style split for donut + Top Payees. Keep `gap-4 sm:gap-6` rhythm.

## F19. Exact Phase 2b scope per ROADMAP + the CashflowCombo week question
- VERIFIED (`ROADMAP.md:48-56`): Phase 2 files = `supabase/migrations/<date>_reports_analytics.sql` (DONE in 2a) + `components/reports/SpendingBreakdown.tsx`. Scope, verbatim bullets: (1) "Donut with active center readout (Total by default, hovered category on hover) and **Expenses / Income** toggle."; (2) "Non-scrolling **Top 6 + Other** list with inline share bars."; (3) "Clickable amber **Uncategorised** callout that filters both transactions and summary consistently."; (4) "Optional compact **Top Payees** panel fed by the same RPC."
- VERIFIED (`ROADMAP.md:52`): `p_granularity` (`day`/`week`/`month`) is described as "optional ... for >62-day weekly bars" — the weekly-for->62-days support is a Phase 2 SQL capability, NOT an explicit Phase 2b UI requirement. ROADMAP does not name `CashflowCombo.tsx` in the Phase 2 file list.
- VERIFIED current CashflowCombo state (`components/reports/CashflowCombo.tsx`): data = `dashboard_summary.by_period` (line ~110 `raw`); `isDaily` = every period length 10 (daily buckets only exist for ≤62-day data spans, F3/F13); Daily/Weekly buttons `disabled={!isDaily && g !== 'monthly'}` with title "Daily/weekly unavailable for spans over 62 days" → **weekly on >62-day spans is disabled today**.
- VERIFIED RPC capability: `reports_analytics` accepts `p_granularity` whitelist `'day'|'week'|'month'` with `'auto'` fallback (migration `supabase/migrations/20261213_reports_analytics.sql:53-60`), week = Monday `date_trunc('week', ...)` (line ~87-89), and echoes resolved `granularity`. Verified deployed: explicit `'week'` → 10 Monday-aligned weeks (progress.md, Phase 2a verification).
- DECISION NEEDED (HYPOTHESIS): three options — (i) leave CashflowCombo on `dashboard_summary` in 2b (weekly >62d stays disabled; do it in a later phase); (ii) page fetches `reports_analytics` with `p_granularity: 'day'` ALWAYS (all-time daily rows ≈ a few thousand — fine) and CashflowCombo re-buckets client-side as today (one RPC feeds donut, Top Payees AND combo, weekly enabled everywhere); (iii) combo keeps dashboard_summary and re-fetches analytics only when Weekly is clicked on a >62d span (more moving parts). Option (ii) is simplest and matches "fed by the same RPC"; user's call.

## F20. How `dashboard_summary` is fetched/typed today; how click-to-filter would integrate
- VERIFIED fetch: `app/reports/page.tsx` `load()` (lines ~348-362) — `Promise.all` of 4 queries: `db.rpc('dashboard_summary', { p_ranges: payload, p_account_ids: idsOrNull(accIds), p_category_ids: idsOrNull(catIds) })` (line 350-354), prev-period same RPC (357-361), txn list `q` (line ~317-329), first-txn `fq` (332-345). Uses legacy `supabase()` shim (line ~305 `const db = supabase();`). Results cast to `DashboardSummary` (line ~366).
- VERIFIED types: `lib/types.ts:33-38` — `SummaryCategory { category_id: number | null; name; amount_minor }`, `SummaryPeriod { period; income_minor; expense_minor }`, `DashboardSummary { income_minor; expense_minor; by_category; by_period }`. No type exists for `reports_analytics` yet (grep `reports_analytics` in `lib/types.ts`/`app/reports/page.tsx` → no matches; the RPC name appears only in the migration).
- VERIFIED current donut: `components/CashflowCharts.tsx` — TOP_N = **8** (line 14, ROADMAP wants 6), scrollable legend `<ul className="max-h-52 ... overflow-y-auto">` (line ~71, ROADMAP wants non-scrolling), uncategorised found via `catsAll.find(c => c.category_id === null)` (line 33) and shown as amber callout (lines 59-63). `CashflowCombo` is rendered as the second grid child (line 84). No click-to-filter anywhere in the donut; `CategoryTrend` has only a show-all toggle (grep `onClick` in `components/CategoryTrend.tsx` → line 127 only).
- VERIFIED click-to-filter plumbing already exists end-to-end: page state `filters` (line 127 `useState<ReportFilterState>(EMPTY_FILTERS)`), `setFilters` passed to `ReportFilters` (line ~699-704) and `FilterChips` (line ~556); `toggleId` helper (`lib/reportFilters.ts:39-41`); `idsOrNull` feeds both `dashboard_summary` and the txn list's `fc:postings!inner(category_id)` + `.in('fc.category_id', catIds)` (page lines 313, 329) → summary and list already stay consistent under a category filter (split-bill-safe leg filter, migration/fn semantics F13). A category click in SpendingBreakdown only needs `onChange({ ...value, categoryIds: toggleId(value.categoryIds, id) })` — exactly what ReportFilters' own checkboxes do (`components/ReportFilters.tsx:88-94`).
- MISMATCH to resolve (VERIFIED): `reports_analytics` emits `category_id: -1` for NULL legs (migration lines 66-68 `coalesce(p.category_id, -1)` in `ecats`/`incats`), while `SummaryCategory` allows `null` and the old donut keyed on `=== null`. New UI keys on `number` id with `-1` sentinel. PostgREST caveat (HYPOTHESIS→needs care): `.in('fc.category_id', [-1])` on the txn list would match NOTHING (no FK id -1) — but per F17 there are 0 NULL-category legs today and uncategorised data lives on REAL id 13, so clicking id 13 works via the existing path; the -1 click would need `.is('category_id', null)`-style special handling in `load()` if/when NULL legs appear (or simply disable the -1 chip today).
- VERIFIED `FilterChips` renders one removable chip per id (`components/ReportFilters.tsx:283-286`) — a clicked category will appear there automatically, giving the visible active-filter toggle/clear for free; `isFiltered = activeFilterCount(filters) > 0` (page line 490) drives the "filtered" suffixes.

## F21. Proposed implementation (for user review — NOT started)
### TS types (append to `lib/types.ts`)
```ts
export type ReportsGranularity = 'day' | 'week' | 'month';
export interface AnalyticsCategory { category_id: number; name: string; amount_minor: number } // -1 = NULL-leg sentinel
export interface TopPayee { payee: string; amount_minor: number; txn_count: number }
export interface ReportsAnalytics {
  granularity: ReportsGranularity;
  income_minor: number; expense_minor: number;
  expenses_by_category: AnalyticsCategory[];
  income_by_category: AnalyticsCategory[];
  by_period: SummaryPeriod[];
  top_payees: TopPayee[];
}
```
(matches migration jsonb keys exactly: `granularity`, `income_minor`, `expense_minor`, `expenses_by_category`, `income_by_category`, `by_period`, `top_payees`.)
### Files
1. NEW `components/reports/SpendingBreakdown.tsx` (`'use client'`, props-driven, no own fetch — mirrors PeriodKpiRow/CashflowCombo pattern): props ≈ `{ analytics: ReportsAnalytics | null; filtered: boolean; categoryFilterIds: number[]; onCategoryClick: (id: number) => void }`. Expenses/Income toggle switches the dataset between `expenses_by_category` / `income_by_category` (+ total readout); donut center readout via recharts `<Pie onMouseEnter/Leave>` state (Total by default); Top 6 + Other list non-scrolling with inline share bars (`% width` divs); amber Uncategorised callout clickable (id 13 today; -1 handled per F20 caveat); optional Top Payees compact panel from `top_payees`.
2. `app/reports/page.tsx`: add `analytics` state + one 5th parallel `db.rpc('reports_analytics', { p_ranges: payload, p_account_ids: idsOrNull(accIds), p_category_ids: idsOrNull(catIds), p_granularity: <F19 decision>, p_top_n: 6 })` inside `load()`'s `Promise.all` (reset to null at top with the other resets, lines ~300-302); replace the donut Card in `CashflowCharts` with `<SpendingBreakdown ... onCategoryClick={id => setFilters(f => ({ ...f, categoryIds: toggleId(f.categoryIds, id) }))} />`.
3. `components/CashflowCharts.tsx`: donut card extracted → file becomes a thin wrapper around `CashflowCombo` (or page imports CashflowCombo directly and the file is retired — user's call; the ROADMAP file list only guarantees `SpendingBreakdown.tsx` is new).
4. `components/AppShell.tsx`: `wide?: boolean` prop per F18 option (a); owner pages pass `wide`.
5. `components/reports/CashflowCombo.tsx`: only if F19 option (ii)/(iii) chosen — accept `by_period` from analytics instead of `summary`; enable Weekly when analytics is the source (granularity echo `week` → use `period` directly as label key via existing `weekLabel`).
### Edge cases
- EMPTY categories: `expenses_by_category: []` → Empty state (reuse `Empty` pattern, CashflowCharts lines 87-89/96-98); RPC returns `[]` (coalesce, migration final select).
- ZERO income on Income toggle: `income_by_category: []` → Empty "No income in this period"; totals from `income_minor` are ≥ 0 by construction (migration `tot` CTE).
- Uncategorised: id 13 (real, F17) click = normal `toggleId(13)`; `-1` sentinel click cannot go through `.in('fc.category_id')` — either disable or special-case (F20). Also `ecats` `having sum <> 0` means zero-sum categories never appear.
- Active-filter toggle/clear: clicking an already-selected category removes it (`toggleId`); chips in `FilterChips` show/removable; `FilterChips` `onRemove` uses plain filter (`ReportFilters.tsx:285`) so ids stay consistent.
- Loading/stale: analytics must be reset to `null` at the start of every `load()` (pattern at page lines ~300-302) and the newest-request-wins guard (`mainReq`, line ~144/347) covers it.
- Parity guard: `analytics.income_minor/expense_minor` must equal `summary` for the same inputs (verified equal in 2a); if both are fetched, KPI row stays on `summary` (no behavior change) and the breakdown uses `analytics`.
### Verification plan (post-implementation)
`npx tsc --noEmit`; `npm run lint` vs 24-problem baseline (only changed lines); browser checks at 1280px/1440px/1920px for `/`, `/reports`, `/settings`, `/login` and a `/dad` unchanged check.

---

# Findings — Desktop UI Overhaul UI-1 (read-only investigation: sidebar shell)

All claims VERIFIED by reading files/lines unless marked HYPOTHESIS. No app code edited.

## F22. AppShell current structure (read whole — 118 lines)
- VERIFIED: the header-actions prop is named **`actions`, not `right`** — `components/AppShell.tsx:17-18`: `{ title, subtitle, actions, children, wide = false }`. There is no `right` prop anywhere (grep `right` in AppShell → only classNames). UI-1 keeps the `actions` name.
- VERIFIED structure, in order:
  - Outer wrapper `components/AppShell.tsx:50`: `min-h-dvh bg-gray-900 text-gray-100` + safe-area top padding.
  - Sticky header line 51; inner wrapper lines 52-54: `flex w-full flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between` + conditional width: **wide → `px-6` (fluid)**, non-wide → `mx-auto max-w-6xl px-4 sm:px-6` (Phase 2b change; line 53).
  - Title block lines 55-59 (`min-w-0`, `truncate` h1 + subtitle).
  - Top-bar nav lines 60-80: `hidden sm:block`, pill `<ul>` of `TABS` (Home/Reports/Settings + conditional Dad), active = `pathname === t.href` → `bg-blue-600 text-white` (line 69-71).
  - Actions slot line 82: `flex flex-wrap items-center gap-2`, rendered only when `actions` truthy.
  - Main lines 86-89: `w-full py-4 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:py-6 sm:pb-8` + same conditional width as the header (lines 86-88). **The bottom padding exists for the mobile bottom nav.**
  - Mobile bottom nav lines 92-115: `fixed inset-x-0 bottom-0 ... sm:hidden` (hidden ≥640px).
- VERIFIED data flow available for a sidebar footer: the existing effect lines 22-36 already calls `db.auth.getSession()` (line 26) and has `data.session` in hand (user id used line 29) — the signed-in email (`data.session.user.email`) is reachable there with no new query if the footer wants session info. `usePathname` already imported (line 4, used line 20).
- VERIFIED `TABS` (lines 8-14, 38): `BASE_TABS` = Home `/`, Reports `/reports`, Settings `/settings` with emoji icons; `DAD_TAB` (`/dad`, 👨) appended only when the user has a `lite_shares` viewer row (lines 22-38). The sidebar must reuse the same `TABS` list + active-state logic.

## F23. How each owner page passes props into AppShell
- VERIFIED Home `app/page.tsx:479-484`: `<AppShell wide title="Dashboard" subtitle={range?.label ?? 'Loading…'} actions={<>{rangePills}{stepperControl}</>}>`.
- VERIFIED Reports `app/reports/page.tsx:493` (loading state) and `:542` (main): `<AppShell wide title="Reports & Trends" subtitle={...}>` — **no `actions` prop at all**.
- VERIFIED Settings `app/settings/page.tsx:324-327`: `<AppShell wide title="Settings" subtitle="Accounts, opening balances, categories and session" actions={<button ... className={btn('neutral','text-xs')}>Sign out</button>}>`.
- VERIFIED Dad `app/dad/page.tsx:95-106`: `<AppShell title="Dad's Expenses (Read-Only)" subtitle="Shared account" actions={<Sign out button with busy state>}>` — **no `wide`** → default `false` → compact top-bar branch. Any UI-1 change to the non-wide branch would alter /dad; the plan therefore branches on `wide` and leaves the non-wide JSX untouched.

## F24. Home's `actions` markup — what must survive the move to a sidebar
- VERIFIED `rangePills` `app/page.tsx:426-442`: `hide-scrollbar flex max-w-full overflow-x-auto rounded-lg border border-gray-800 bg-gray-950/60 p-1` with 5 buttons from `RANGE_KEYS = ['daily','weekly','monthly','yearly','all']` (line 24), each `min-h-9 shrink-0 whitespace-nowrap px-3 text-xs` (line 432-434).
- VERIFIED `stepperControl` `app/page.tsx:444-475`: rendered only when `timeRange !== 'all' && today` (line 444); `‹` / label / `›` (disabled at current period) / conditional `Today` reset button; all `min-h-9` tap targets in a `rounded-lg border` pill.
- VERIFIED width budget: 5 pills ≈ 5×(text+24px padding) ≈ 320–380px; stepper ≈ 180–220px (label like "Dec '26" + 3 buttons); total ≈ 500–600px. Against a `max-w-[1440px]` canvas minus title block (~200px) inside a 1280px viewport (1280 − 240 sidebar − 48 px-6 − 200 ≈ 790px of header row), everything fits; the existing `flex-wrap` (AppShell:82) and pills' `overflow-x-auto` are the fallbacks. **No clipping risk expected, but 1280px must be browser-checked (HYPOTHESIS → verification item).**

## F25. Reports' header controls live in the page body, not in `actions`
- VERIFIED: Reports' period/filter UI is inside `<main>`, not passed to AppShell — summary bar `app/reports/page.tsx:549-560` (selection text + Change/Done button line 560), collapsible filter panel from line ~570, `ReportFilters`/`FilterChips` lines 570/710. Nothing in Reports needs to move into the sidebar or top bar; UI-1 only re-homes the title/subtitle row.
- VERIFIED: Settings' only action is the Sign out button (F23); Home's is pills+stepper (F24). After UI-1, the slim top bar renders: Home → pills+stepper right; Reports → nothing right; Settings → Sign out right.

## F26. Proposed UI-1 design for `components/AppShell.tsx` (PROPOSAL — not built)
- VERIFIED anchor: only lines 51-90 (header + main) change; lines 1-50 (props, effects, `TABS`) and 92-115 (mobile bottom nav) stay, plus one additive state for the sidebar footer.
- PROPOSED `wide` branch markup:
  ```tsx
  {wide ? (
    <div className="min-h-dvh bg-gray-900 text-gray-100" style={{...}}>
      {/* Fixed sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col border-r border-gray-800 bg-gray-950 sm:flex">
        <div className="px-5 py-5 text-lg font-bold text-white">My Finance</div>   {/* brand */}
        <nav aria-label="Primary" className="flex-1 px-3">
          <ul className="flex flex-col gap-1">
            {TABS.map(t => /* vertical link, same active styling: bg-blue-600 text-white when active, min-h-11, icon + label */)}
          </ul>
        </nav>
        <div className="border-t border-gray-800 px-5 py-4 text-xs text-gray-400">
          {/* footer: session email (from the existing getSession effect, line 26) or nothing — see decision below */}
        </div>
      </aside>
      {/* Main pane offset by the rail */}
      <div className="flex min-h-dvh flex-col sm:pl-60">
        <header className="sticky top-0 z-30 border-b border-gray-800 bg-gray-900/95 backdrop-blur">
          <div className="mx-auto flex w-full max-w-[1440px] items-center justify-between gap-3 px-6 py-3">
            <div className="min-w-0">{title h1 + subtitle}</div>
            {actions ? <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div> : null}
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1440px] px-6 py-6">{children}</main>
      </div>
      {/* mobile bottom nav unchanged (sm:hidden) */}
    </div>
  ) : ( /* EXACT existing non-wide JSX, untouched */ )}
  ```
- PROPOSED decisions (user picks):
  1. **Sidebar width:** `w-60` (240px, top of ROADMAP's 220–240px band) — matches the band ceiling and leaves comfortable nav-label space. (`w-56`/224px also valid.)
  2. **Brand text:** static `My Finance` at sidebar top (page titles move to the slim header). No new dependency.
  3. **Sidebar footer:** minimal — signed-in email in muted `text-xs` (reuse `data.session.user.email` from the existing effect at line 26; zero new queries). **Recommend NOT** adding a sidebar Sign out button: Settings' Sign out is a page `actions` item (F25) and moving it would require editing `app/settings/page.tsx` (and Dad's), breaking the "AppShell.tsx-only" scope and the byte-identical `/dad` guarantee (its Sign out has a busy state, `app/dad/page.tsx:98-106`).
  4. **Small screens:** sidebar `hidden sm:flex`; below 640px a `wide` page falls back to the existing top-bar+bottom-nav layout — but the top-bar `<nav>` pill list (AppShell:60-80) must stay for the non-wide branch and may render on wide below `sm` too, OR wide pages simply show title/actions + bottom nav on phones. ROADMAP guardrail says mobile checks don't apply to owner routes, so either is fine; proposal: keep the existing top-bar nav visible on wide below `sm` (one-line condition `wide ? 'hidden sm:hidden-never' ...` — cleanest: wrap top nav in `className={!wide ? 'hidden sm:block' : 'sm:hidden'}` … simplest is `hidden` only when wide and ≥sm — i.e. `wide ? 'hidden' : 'hidden sm:block'` hides it everywhere on wide, relying on the fixed sidebar being `hidden sm:flex` → phones get bottom nav only. RECOMMEND `wide ? 'hidden' : 'hidden sm:block'`.)
  5. **Bottom-nav padding:** wide main drops the `pb-[calc(5rem+...)]` (sidebar replaces nav; bottom nav only exists <sm where the sidebar is hidden) — keep `sm:pb-8`-equivalent via `py-6`; on <sm keep the existing bottom padding so the mobile bottom nav never covers content (proposal: keep main's mobile padding classes, apply `max-w-[1440px] mx-auto px-6 py-6` at `sm:`+ only — or accept a small extra gap on phones; user's call, HYPOTHESIS: negligible).
- VERIFIED no page-file changes are required: `wide`, `title`, `subtitle`, `actions` props already exist and all four callers already pass what they need (F23); UI-1 touches only `components/AppShell.tsx`.
- Verification plan (post-build): `npx tsc --noEmit`; `npm run lint` vs 24-problem baseline; browser check `/`, `/reports`, `/settings` at 1280/1440/1920px (sidebar, header alignment, no clipping of pills/stepper/Sign out) and `/dad` visually identical to today.

### UI-2 — Shared surface polish targets (2026-07-16)

**F27. No icon library; surface vocabulary + safe edit points VERIFIED.**
- **VERIFIED** — `package.json:10-17` (deps): no icon package (no lucide-react / react-icons / heroicons). Icons in this codebase are inline SVG paths already: `components/AccountCards.tsx:22-33` (`ICON_PATHS`), rendered by `GroupIcon` at `:43-53` in a `grid h-9 w-9 rounded-lg` tile.
- **VERIFIED** — `app/globals.css` (79 lines): body bg `#111827` + text `#f3f4f6` (`:22-24`); `.hide-scrollbar` (`:35-39`); `.tabular` = `font-variant-numeric: tabular-nums` already exists (`:41-43`); global input min 16px (`:28-31`, iOS-zoom guard — form density work must keep this); `prefers-reduced-motion` (`:48-50`); `.lite-light` palette remap (`:52-77`) — shared CSS additions must not leak into `.lite-light` scope.
- **VERIFIED** — current surface recipe everywhere: `Card` = `min-w-0 rounded-xl border border-gray-800 bg-gray-800/60 p-4 shadow-sm sm:p-6` (`components/ui.tsx:14`); `inputCls` = `border-gray-700 bg-gray-900 …` (`components/ui.tsx:66-67`); sidebar/panel bg `bg-gray-950` (progress.md UI-1 record).
- **VERIFIED** — `components/ui.tsx` `Card`/`CardTitle`/`Banner` are imported by `/lite` + `/dad` consumers (`components/lite/LiteCharts.tsx:3`, `components/lite/LiteControls.tsx:5`, `components/lite/LiteDashboardLive.tsx:5`, `app/lite/page.tsx`, `app/dad/page.tsx`). → Restyling `Card` in `ui.tsx` would change `/lite` and `/dad`. Surface polish must be a NEW surface (globals.css class or new `components/ui/Panel.tsx`), not a `Card` edit.

### UI-2 — Home (`/`) layout map (2026-07-16)

**F28. Home desktop layout: 1/3+2/3 grid with stacked net-worth strip above VERIFIED.**
- **VERIFIED** — outer stack `app/page.tsx:487` `flex flex-col gap-4 sm:gap-6`; `<AccountCards …>` at `:488-492`.
- **VERIFIED** — workspace grid `app/page.tsx:494` `grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-3`: LEFT column (`:495-597`) = Quick Entry Card (`:496-595`: kind pill group `:497-513`, form `:514-593`, hint `:594`) + `<CsvImport>` (`:596`); RIGHT = `<div className="min-w-0 lg:col-span-2">` (`:598`) wrapping the Transactions Card (`:600-845`, `Card className="p-0 sm:p-0"` at `:601`). So today Quick Entry is the narrow LEFT rail and Transactions the wide RIGHT — user wants this swapped.
- **VERIFIED** — net-worth strip: `components/AccountCards.tsx:156-163` = `grid grid-cols-3 gap-3 … p-4` with six `Stat`s (`:160-162`): Net worth (strong), Assets, Owed, FD / RD, Investments (cost), Cash & Bank → renders as 2 stacked rows of 3 on desktop (the "stacked hero").
- **VERIFIED** — account groups: `ORDER = ['bank','fd','invest','card','loan']` (`components/AccountCards.tsx:17`); each group is its own full-width `<section>` stacked vertically (`:165-220`) with inner grid `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3` (`:173`). With ≤2 accounts per group on desktop the row is mostly empty → the dead right-side space. `activeAssets` requires `is_active && type === 'asset' && subtype !== 'system'` (`:145`); empty state renders `null` (`:128`).
- **VERIFIED** — Transactions card internals: header title + `Transactions (n)` + Void-selected button (`app/page.tsx:603-617`); period totals row (`:618-635`); kind filter toggles (`:638-656`); search input (`:658-663`); sort select + dir button (`:666-687`); mobile list `<ul … sm:hidden>` (`:709`); desktop `<table className="w-full min-w-[640px] …">` inside `hidden overflow-x-auto sm:block` (`:753-755`); Load more (`:834-838`). Handlers `voidIds`/`toggleAll`/`toggleOne` at `:392/:417/:422`, `loadMore` at `:407`.
- **HYPOTHESIS** — swapping the workspace to `lg:grid-cols-[minmax(0,1fr)_360px]` (+`xl` cap 400px) and adding `lg:sticky` with a top offset below the sticky AppShell header should not require touching any txn state/logic. Needs confirmation of the AppShell header height offset value when implemented.

### UI-2 — Settings (`/settings`) layout map (2026-07-16)

**F29. Settings is already a 2-col grid (form-above-list per column); no sub-tabs VERIFIED.**
- **VERIFIED** — `app/settings/page.tsx:331` `grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-2`; COLUMNS column (`:333-429`): New category Card (`:334-350`, Name + Type + full-width submit `:349`) + Categories Card (`:352-428`: type filter pills `:355-367`, scrollable `max-h-96` list `:369`, inline edit rows). ACCOUNTS column (`:431-673`): New account Card (`:433-489`: Name, Kind `:440-445`, nested `grid grid-cols-2` opening balance/date `:446-456`, credit-card-only 3-col fields `:459-465` + payment-due preview `:466-476`) + Accounts Card (`:491-672`, per-account edit grids at `:574` `sm:grid-cols-2`, `:585` `sm:grid-cols-3`, `:637`).
- **VERIFIED** — no Session section in Settings body; Sign out is an `AppShell` action button (`app/settings/page.tsx:327`). No CsvImport in Settings (it lives on Home at `app/page.tsx:596`). ROADMAP UI-2's example tab set (Accounts · Categories · Import · Session) reduces to just `Accounts` | `Categories` for this page — matching the user's spec.
- **VERIFIED** — forms use `Field` + `inputCls` + `btn('primary','w-full')`; submit handlers `addCategory` / `addAccount` unchanged if only JSX is rearranged.
- **HYPOTHESIS** — adding one `useState<'accounts'|'categories'>` + a pill tab bar reusing the existing filter-pill styling (`app/settings/page.tsx:356-366`) is purely presentational; all fetches/handlers stay. Default tab choice (Accounts vs Categories) is a user decision.

### UI-2 — Proposed implementation plan (2026-07-16, awaiting user go)

**F30. Proposed plan VERIFIED as file-scoped; open decisions listed VERIFIED.**
- Files expected to change: `app/globals.css` (add owner-surface classes OR none), optional new `components/ui/Panel.tsx`, `components/AccountCards.tsx` (hero strip + 3-col accounts row), `app/page.tsx` (workspace column swap + sticky rail), `app/settings/page.tsx` (sub-tabs + per-tab 2-col split). No RPC/schema/dependency changes; `components/ui.tsx` untouched (F27).
- **Open decisions for the user:** (1) globals.css classes vs `Panel.tsx` for surface polish; (2) where FD/RD and Loans groups go in the 3-col accounts row (proposal: FD/RD joins Cash & Bank column, Loans joins Credit Cards column — keeps `ORDER` semantics and all sums unchanged, pure JSX regrouping); (3) default Settings tab; (4) CsvImport placement in the new right rail (below Quick Entry vs collapsed `<details>`); (5) net-worth hero: single-row 6-stat strip vs 3-stat hero + 3-stat secondary row.

---

## UI-3 — Reports Desktop Visual Polish (read-only investigation, this session)

### F31. Summary/filter bar wraps to two rows and pushes Change to the far right VERIFIED
- **VERIFIED** — `app/reports/page.tsx:550` container `rounded-lg border border-gray-800 bg-gray-900/60 px-3 py-2`; inner row `:551` `flex flex-wrap items-center gap-2`; summary span `:552` has `flex-1 truncate` and Change button `:554-561` has `ml-auto min-h-10` → on 1280–1920px the button is flung to the right edge with a large gap.
- **VERIFIED** — chips render on a SECOND row (`:564-571`, `mt-2`) whenever the period isn't All time or filters are active, duplicating the `Chips` fallback "All time" (`:893`, rendered only when `items.length === 0`). Comment `:549` already declares the intent: "compact summary bar — one-line readout + active period/filter chips, Change/controls collapsed".
- **VERIFIED** — collapsible panel `:584-717`: `<div className="flex flex-col gap-4 sm:gap-6">` holding the Period `<Card>` (`:586`, 12-col preset grid `:639`) + `<ReportFilters>` (`:710-715`, itself a full Card `components/ReportFilters.tsx:61`). No state/handler in the toolbar besides `panelOpen` toggle and chip remove/clear.

### F32. KPI + snapshot labels are hand-rolled uppercase, not `.surface-label`; cards not on `.surface-panel` VERIFIED
- **VERIFIED** — `components/reports/PeriodKpiRow.tsx:76` `grid grid-cols-2 gap-4 lg:grid-cols-4 lg:gap-6`; KPI card `:96` `min-w-0 rounded-xl border border-gray-800 bg-gray-800/60 p-4`; label `:73` `mb-1 text-[11px] font-semibold tracking-wide text-gray-500 uppercase`. `components/reports/SnapshotStrip.tsx:89` uses the identical label recipe; its local Card `:108` is `rounded-lg border border-gray-800 bg-gray-900/60 px-3 py-2` (a different surface than `Card` in `components/ui.tsx:14` `rounded-xl … bg-gray-800/60`).
- **VERIFIED** — `.surface-panel` (`app/globals.css:50`), `.surface-panel-interactive` (`:62`) and `.surface-label` (`:73`, 11px/500/uppercase/#94a3b8) exist from UI-2; grep shows ZERO usage anywhere in `app/reports/**`, `components/reports/**`, `ReportFilters.tsx`, `CategoryTrend.tsx`, `InvestmentsPanel.tsx`.
- **VERIFIED** — no `border-l-*` accent classes on any Reports page/component (grep empty) → the UI-2 lesson (`.surface-panel` shorthand overriding `border-l-*`) has no conflict here.
- **VERIFIED** — shared `Card` (`components/ui.tsx:12-14`): `p-4 shadow-sm sm:p-6`, `min-w-0 rounded-xl border border-gray-800 bg-gray-800/60`; accepts a `className` prop. Transactions Card on Reports `app/reports/page.tsx:734` is `<Card className="p-0 sm:p-0">`.

### F33. Cash Flow bars have no width cap; chart rows are plain 50/50 VERIFIED
- **VERIFIED** — `components/reports/CashflowCombo.tsx:196-197`: `<Bar dataKey="Income" …>` and `<Bar dataKey="Expense" …>` — neither carries `maxBarSize` or `barSize` (grep for maxBarSize repo-wide empty). Chart height `:187` `h-56`; empty state `:153` `h-40`; granularity toggle `:158-163`; legend `:172-177`.
- **VERIFIED** — Act-2 grid `app/reports/page.tsx:719` `grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6` → SpendingBreakdown (`:721`) then CashflowCombo (`:723`). CategoryTrend + InvestmentsPanel row `:729-732` uses the same 50/50 classes; both are Cards in root `components/` (`CategoryTrend.tsx:68`, `InvestmentsPanel.tsx:34`).
- **VERIFIED** — `SpendingBreakdown.tsx`: donut `h-56` (`:100`) + a Top Payees section (`:182-208`, `mt-4 border-t`) with `grid sm:grid-cols-2 xl:grid-cols-3` (`:186`) — viewport-based, so 3 columns persist even inside a narrower grid column.
- **HYPOTHESIS** — SpendingBreakdown is the taller panel (donut + Top Payees vs chart + legend), so for a `lg:grid-cols-12` bento it should take the wider span (7) and Cash Flow the narrower (5); if so, `xl:grid-cols-3` Top Payees stays comfortable at 7/12 and needs no change. Alternatively Cash Flow gets 7 (bar charts benefit from width) and Top Payees drops to `xl:grid-cols-2`. Which reads better must be judged in the browser at 1280/1440/1920 — heights are not measurable from code.

### UI-3 — Proposed implementation plan (awaiting user go)
1. **`app/reports/page.tsx`** — (a) compact single-row toolbar at `:550-571`: one `flex lg:flex-nowrap items-center gap-2` row = summary (min-w-0, truncate, no flex-1) + inline chips + Change directly after (no `ml-auto`); delete the second chip row; handlers/`panelOpen` untouched. (b) `:719` → `lg:grid-cols-12` with 7/5 spans per F33 decision; `:729` row untouched. (c) surface pass: summary bar `:550` + Transactions Card `:734` gain `.surface-panel`.
2. **`components/reports/CashflowCombo.tsx`** — add `maxBarSize={44}` to both `<Bar>`s (`:196-197`); Card gains `.surface-panel` via className.
3. **`components/reports/PeriodKpiRow.tsx`** — KPI card `:96` → `.surface-panel` + tighter padding (`p-3`); label `:73` → `.surface-label`.
4. **`components/reports/SnapshotStrip.tsx`** — local Card `:108` → `.surface-panel px-3 py-2`; label `:89` → `.surface-label`.
5. **`components/reports/SpendingBreakdown.tsx`** — only if the 5-col split is chosen: Top Payees `:186` `xl:grid-cols-3` → `xl:grid-cols-2`; Card gains `.surface-panel`.
- Out of scope: `components/ui.tsx`, `/lite`, `/dad`, ReportFilters logic, RPC/SQL, CategoryTrend/InvestmentsPanel (root `components/`, outside ROADMAP's file list — flag if user wants surface classes there too). Zero behavior change: no props, state, handlers, or fetch logic touched.
- **Open decisions for the user:** (1) bento split direction — SpendingBreakdown 7 / Cash Flow 5 (F33 default) or the reverse; (2) should CategoryTrend + Investments row also get a surface/bento pass; (3) KPI padding target (`p-3` vs `px-3 py-2.5`).

## UI-4 — Investments Page & Wide Split Reports (read-only investigation, this session)

### F34. InvestmentsPanel is a pure presentational component — trivially movable VERIFIED
- **VERIFIED** — `components/InvestmentsPanel.tsx:14-16`: props `{ trend: InvestmentTrend | null; categoryFilterActive?: boolean }`; the component owns no fetching and no state — it derives `list/months/total/asOf` from props (`:17-20`) and splits accounts into "Investments"/"Fixed deposits" by `subtype === 'investment' | 'fd'` (`:29-30`). Only data shape: `InvestmentTrend` (`lib/types.ts:65-72`: `months`, `as_of`, `accounts[]` with `subtype`).
- **VERIFIED** — the only call site is `app/reports/page.tsx:845` `<InvestmentsPanel trend={invTrend} categoryFilterActive={filters.categoryIds.length > 0} />`; data comes from `invTrend` state (`:123`) set at `:465` inside `loadSide` (`:439-466`), which fires `category_trend` and `investment_trend` together (`:446-458`): `db.rpc('investment_trend', { p_from: span?.from ?? null, p_to: span?.to ?? null, p_account_ids: accParam })` (`:453-458`).
- **VERIFIED** — the RPC has all-NULL defaults: `CREATE FUNCTION public.investment_trend(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_account_ids bigint[] DEFAULT NULL::bigint[])` (`database/database_schema.sql:728`) → a new `/investments` page can call it with `{ p_from: null, p_to: null, p_account_ids: null }` (all-time, all accounts). No new SQL needed. (Deployed DB may differ from the file, but the function demonstrably exists — `/reports` calls it live at `:453`.
- **VERIFIED** — the `/reports` transactions table is inline page markup (`app/reports/page.tsx:848-978`, `Card` + `<table className="w-full min-w-[640px]…">` at `:918`), not a reusable component; there is no standalone "investment accounts summary" or "investment account transactions" component in the repo. v1 of `/investments` can only reuse `InvestmentsPanel`; anything more needs new UI or extraction of the inline table.

### F35. AppShell nav plumbing — where an Investments entry must NOT leak VERIFIED
- **VERIFIED** — `components/AppShell.tsx:8-12` `BASE_TABS` = Home/Reports/Settings; `:14` `DAD_TAB`; `:40` `const TABS = showDad ? [...BASE_TABS, DAD_TAB] : BASE_TABS`. `TABS` renders in THREE places: wide-sidebar nav (`:61`), wide-shell mobile bottom nav (`:109`, `md:hidden`, used by all owner pages below `md`), compact shell top-bar nav (`:145`). `/dad` uses the compact shell (`app/dad/page.tsx:95` `<AppShell` — no `wide`), so adding Investments to `BASE_TABS` would put it in Dad's top bar — forbidden.
- **VERIFIED** — wide-shell containers: sidebar `aside … w-56 … md:flex` (`:55`), content column `md:pl-56` (`:87`), header inner `mx-auto … max-w-[1440px]` (`:89`), main `mx-auto w-full max-w-[1440px] px-6` (`:98`). No `2xl`/`xl` width variants anywhere in AppShell (grep: only these two `max-w-[1440px]`).
- **VERIFIED** — owner pages pass `wide`: `/reports` (`app/reports/page.tsx:586` + loading early-return `:535`), `/settings` (`app/settings/page.tsx:329`); `/` and `/dad` do not (`app/page.tsx:479`, `app/dad/page.tsx:95`). `app/investments/page.tsx` does not exist (`ls app/`).

### F36. `/reports` layout map for the 2xl split VERIFIED
- **VERIFIED** — page content order inside `<div className="flex flex-col gap-4 sm:gap-6">` (`:590`): SnapshotStrip (`:592`) → compact summary bar (`:595-618`) → PeriodKpiRow (`:622-629`) → **fixed compact overlay** (`:634-690`) → collapsible Period+ReportFilters panel (`:692-717`) → Act-2 grid `lg:grid-cols-12` 7/5 SpendingBreakdown/CashflowCombo (`:719-731`) → CategoryTrend+InvestmentsPanel `lg:grid-cols-2` (`:843-846`) → Matching transactions Card (`:848-978`) → EditTxnModal (`:980`).
- **VERIFIED** — compact overlay: `fixed left-56 right-0 top-[77px] z-20 … backdrop-blur` (`:635`), inner `mx-auto w-full max-w-[1440px] px-6 py-2` (`:639`) — this 1440px cap must track whatever the AppShell content width becomes at 2xl. Overlay shows past scrollY > 220, hides below 180 (comment `:631-633`, state `:268`).
- **VERIFIED** — the transactions table has `min-w-[640px]` inside an `overflow-x-auto` div (`:917-918`); rows use `p-3` cells and a `max-w-xs truncate` narration line (`:936-947`). HYPOTHESIS (density, arithmetic only): at a 1536px viewport the 40% pane ≈ 505px wide (1536 − 224 sidebar − 48 padding = 1264; ×0.4 ≈ 505) < 640px min → horizontal scroll inside the pane; at 1920px ≈ 663px it just fits. Mitigations: pane-level horizontal scroll, denser `2xl` row styles (`p-2`/`text-xs`), or lower min-w — user decision.
- **VERIFIED** — CategoryTrend is a list card with a fixed-width sparkline (`components/CategoryTrend.tsx:68` Card, `:139` `h-9 w-28` spark) — no ResponsiveContainer, safe at any width; after InvestmentsPanel leaves, the `:843` row becomes a single full-width card.
- **VERIFIED** — click-to-filter flows that must keep working in a split view: SpendingBreakdown `onCategoryClick` toggles `filters.categoryIds` (`:727`) → `load()`/`loadSide()` re-run → `visibleTxns` (`:468-510`) updates in place; the txns pane is derived state, so category/payee clicks refresh beside the charts with zero page scroll.
- **VERIFIED** — loading early-return at `:534-543` renders its own `<AppShell wide>` — any new AppShell prop must be passed there too.

### UI-4 — Proposed implementation plan (awaiting user go)
1. **`components/AppShell.tsx`** — (a) add `INVESTMENTS_TAB = { href: '/investments', label: 'Investments', icon: '📈' }` and `WIDE_TABS = [...BASE_TABS, INVESTMENTS_TAB, ...(showDad ? [DAD_TAB] : [])]`; use `WIDE_TABS` only in the wide branch (`:61` aside + `:109` wide mobile nav); compact shell (`:145`) keeps `TABS` → `/dad` untouched. (b) optional prop e.g. `contentWidth?: string` (default `'max-w-[1440px]'`) applied at `:89` + `:98`; `/reports` passes `'2xl:max-w-[1920px]'`; `/settings`, `/`, `/investments` keep the default.
2. **`app/investments/page.tsx`** (new, `'use client'`) — `AppShell wide title="Investments"`; one `useEffect` calling `supabase().rpc('investment_trend', { p_from: null, p_to: null, p_account_ids: null })` with a req-guard mirroring `loadSide`; loading card + error Banner (patterns from reports `:536-541`, `:588`); renders `<InvestmentsPanel trend={invTrend} />`. No filters/period picker in v1 (open decision below).
3. **`app/reports/page.tsx`** — remove InvestmentsPanel import (`:6`), `InvestmentTrend` type import (`:24`), `invTrend` state (`:123`), the `investment_trend` rpc from `loadSide` (`:446-465` → single `category_trend` call, keep the counter guard); delete the `lg:grid-cols-2` row (`:843-846`), CategoryTrend full-width; pass `contentWidth="2xl:max-w-[1920px]"` to both AppShell calls (`:535`, `:586`); overlay inner (`:639`) gains the same class (keeps `mx-auto w-full`).
4. **Split workspace (reports only, `2xl`-prefixed classes so <1536px rendering is unchanged):** body wrapped in `2xl:grid 2xl:grid-cols-[3fr_2fr] 2xl:gap-6 2xl:items-start` — left (~60%): compact bar, PeriodKpiRow, filter panel, Act-2 grid, CategoryTrend; right (~40%): transactions Card with `2xl:sticky 2xl:top-24 2xl:max-h-[calc(100dvh-…)] 2xl:overflow-y-auto`. SnapshotStrip stays full-width above the split. Exact sticky-top must clear the 77px header + overlay; browser-verify.
- **Edge cases flagged:** overlay `left-56` still correct (sidebar fixed w-56 at all widths, `AppShell.tsx:55`); overlay z-20 equals header z-20 but sits below it (`top-[77px]`) — no conflict; 640px table min-w vs ~505px pane at 1536px (F36); CategoryTrend full-width after the move; `<md` owner phones get the Investments tab only in the wide shell's own bottom nav.
- **Open decisions for the user:** (1) `/investments` scope — InvestmentsPanel-only v1, or also extract the reports txn table for investment-account transactions (big refactor)? (2) container prop shape — `contentWidth?: string` vs boolean `ultraWide`; (3) 2xl row density in the 40% pane; (4) exact sticky-top/height constants for the right pane.

## UI polish session (post UI-4)
- VERIFIED: `.surface-kpi` declared as plain top-level CSS at app/globals.css:76 (after `@import "tailwindcss"` line 1, no @layer) → unlayered CSS outranks Tailwind layered utilities; applied at SnapshotStrip.tsx:126 and PeriodKpiRow.tsx:96. Not a cascade/override issue.
- HYPOTHESIS: invisibility is contrast (1px slate-500@0.9 border + gray-800@0.9 fill vs bg-gray-900 page) at tile size — needs user's eyes to confirm.
- VERIFIED: reports kind filter state `kindFilter`/`setKindFilter` at app/reports/page.tsx:134; KindFilter = 'all'|'expense'|'income'|'transfer' (line 29).
- VERIFIED: 2xl table at app/reports/page.tsx ~870-935: wrapper `overflow-y-auto`, table `w-full min-w-[640px] 2xl:min-w-0`, Actions th `w-24 2xl:w-16` (64px) but two `min-w-9` buttons + gap-1 + p-2 ≈ 92px → clipped.
- VERIFIED: app/page.tsx:479 AppShell has no contentWidth prop; grid line 494 `xl:grid-cols-[minmax(0,1fr)_400px]`; search input + sort controls are in separate flex rows (~646-690).
- VERIFIED: AccountCards Stat (~line 71): non-strong stats are bare text (no border/fill); strong Net worth has border-blue-700/60 bg-blue-500/10.

## M3 elevation session
- VERIFIED: .surface-panel applied to Quick entry (app/page.tsx:497) and Transactions (:607) before the change — flatness was contrast, not missing class (fill rgba(31,41,55,0.55) over #111827 ≈ #1b2433).
- VERIFIED: .surface-panel also used at AccountCards.tsx:167, CategoryTrend.tsx:68, InvestmentsPanel.tsx:34 → upgrade lifts all owner surfaces consistently; none inside .lite-light (LiteDashboard.tsx:128 uses its own classes).
- VERIFIED: surface-panel-interactive is defined in globals.css but used in NO tsx file → hover rule left untouched, no conflict.
- VERIFIED: inputCls (components/ui.tsx:67) is shared with /lite (LiteControls.tsx), login, settings, reports, CsvImport, EditTxnModal → NOT changed globally; dashboard Quick entry uses local qaFieldCls instead.

---

# Phase 3 — Spending Pace & Category Movers (read-only investigation, this session)

All claims VERIFIED by reading files/lines unless marked HYPOTHESIS.

## F37. Exact Phase 3 scope from ROADMAP.md — VERIFIED
- ROADMAP.md:70-76 — `### Phase 3 — Spending Pace & Like-for-Like Category Movers`, `[ ] TODO`:
  - **Files:** `components/reports/SpendingPace.tsx` (replaces `CategoryTrend`), new read-only SQL helper (draft for review first).
  - **Monthly Spending Pace:** "Cumulative Day 1–31 current-month spend vs trailing complete-month average (with basis count and projected end-of-month marker)."
  - **Top Category Movers:** "Like-for-like comparison only (e.g., MTD Days 1–13 vs prior month Days 1–13, or last complete month vs prior average) — eliminates partial-month `▼ 100%` noise. Option to exclude one-off spikes."
- Placement: `/reports` ONLY — the ROADMAP names no Dashboard file; "replaces `CategoryTrend`" pins it to the Act-3 slot on `/reports` (`app/reports/page.tsx:837`). Note the Architecture line (ROADMAP.md:5) lists "pace" inside Act 2 ("Selected period") while the Phase-3 file replaces the Act-3 component — minor ambiguity; the file slot is the concrete instruction.
- Guardrails that apply (ROADMAP.md:8-14): do NOT modify `dashboard_summary`; new aggregation → new read-only SQL function in `supabase/migrations/` drafted for review first; data honesty — show `"based on N months"` when trailing averages have < 3 complete months; hide metrics with no supporting data; `(i)` popovers instead of multi-line disclaimers; compact `₹` axis ticks, `tabular-nums`, full precision in tooltips.

## F38. Exclusion semantics — how existing expense figures exclude voided/opening/transfers/investments — VERIFIED
- `dashboard_summary(p_ranges, p_account_ids, p_category_ids)` (`database/database_schema.sql:419`):
  - `voided_at is null` — schema:430; `kind <> 'opening'` — schema:431.
  - Expense = `sum(p.amount_minor)` only over postings whose account `a.type = 'expense'` (schema `tot` CTE, :455-459). Transfers and brokerage trades post between asset accounts, never to `expense`-type accounts, so they are structurally excluded — investments excluded the same way. (That trades never create `expense`-type legs is a data property, not asserted in code — HYPOTHESIS/data check below.)
- `reports_analytics` (`supabase/migrations/20261213_reports_analytics.sql:6`): identical filters — `voided_at is null` (:23), `kind <> 'opening'` (:24), expense via `acc_type = 'expense'` (:65, :74, :95, :105). Category filter adds `-1` sentinel for NULL legs (:28-35, :44-48).
- `category_trend` (5-arg) (`database/database_schema.sql:122`): same — `voided_at is null` (:159), `kind <> 'opening'` (:160), `a.type = 'expense'` join (:156). The UI subtitle "investments excluded" (`components/CategoryTrend.tsx:78`) reflects that join.
- `PeriodKpiRow` gets its numbers from `dashboard_summary` with the page's account/category filters (`app/reports/page.tsx:382-386`, `PeriodKpiRow` props at :610-618); `SpendingBreakdown` from `reports_analytics` with the same filters (:398-404) plus an unfiltered-category copy (:409-415). So "identical" means: same `voided_at`/`kind` exclusions + expense-account-only sum + same `p_account_ids`/`p_category_ids`.
- DATA CHECK NEEDED (deployed DB may differ from schema files):
  `select pg_get_functiondef('public.dashboard_summary(jsonb, bigint[], bigint[])'::regprocedure);` and to test the trades assumption:
  `select t.kind, a.type, count(*) from transactions t join postings p on p.txn_id = t.id join accounts a on a.id = p.account_id where t.voided_at is null and a.type = 'expense' and t.kind <> 'expense' group by 1, 2;`

## F39. Spending Pace is computable from existing RPCs — VERIFIED
- **Current-month MTD:** `dashboard_summary` with `p_ranges = [{from: startOfMonthISO(today), to: today}]` → span ≤ 62 days → `gran = 'day'` (schema:450-451), so `by_period` gives daily rows → a cumulative pace curve is derivable client-side; `expense_minor` total is the MTD figure. `reports_analytics` with `p_granularity: 'day'` does the same plus per-category rows.
- **Trailing complete months:** ~3-month range (~90 days) > 62 → `gran = 'month'`, `by_period` rows are `YYYY-MM` with `expense_minor > 0` only for months with postings. SnapshotStrip already implements exactly this pattern: `runwayRange` (`components/reports/SnapshotStrip.tsx:14-21`), effect fetch with `p_account_ids: null, p_category_ids: null` (:34-54), month aggregation with `period.slice(0,7)` and a `v > 0` basis count (:93-99).
- **Like-for-like movers:** two `reports_analytics` calls — MTD window `[startOfMonth, today]` and prior-month window `[startOfMonth(prior), startOfMonth(prior) + (dayOfMonth(today)-1) days]` (via `addDaysISO`, `lib/dates.ts:35`) — each returns `expenses_by_category` over equal day counts. No new SQL strictly required.
- **Projection:** `projected = mtd / dayOfMonth(today) * dayOfMonth(endOfMonthISO(today))` — `endOfMonthISO` handles 28/29/30/31 (`lib/dates.ts:49`). Pure client math.
- **New-RPC option:** a single read-only `spending_pace` RPC (or extended helper) would collapse 3–4 client calls into one and could server-side enforce the day-window logic, but per ROADMAP/AGENTS it must be drafted for review first and a migration file written only after approval.

## F40. UI placement & component plan — VERIFIED
- Replacement slot: `app/reports/page.tsx:837` — `<CategoryTrend trend={trend} filtered={isFiltered} categories={categories} />`, last child of the left column (`min-w-0 flex flex-col gap-6`, :821) of the 2xl split (`grid 2xl:grid-cols-[3fr_2fr]`, :820). Drop-in swap; the split, Act-2 `lg:col-span-7/5` bento (:822-834), sticky txns pane (:841-845) and the fixed compact overlay (:626-633) are untouched.
- Data plumbing to remove/replace: `trend` state (:121), `loadSide`'s `category_trend` call (:437-454), `trendRanges` memo (:227-243), `TREND_LOOKBACK = 4` (:34), `CategoryTrend` import (:5), refresh sites (:520, :996), type import (:23).
- Self-contained pattern to copy: SnapshotStrip (own `useToday` + effect fetch, `components/reports/SnapshotStrip.tsx:29-56`) — a prop-driven variant (`today`, optional filter ids) matches Phase-1 conventions; reports page already has `today` from `useToday()` gating `load()` (:292-ish, `if (!today) return`).
- Reuse confirmed: `formatINR` (`lib/money.ts:32`), `formatINRCompact` (`:42`), `useToday()` null-until-mounted (`lib/use-today.ts:11-12`), `.surface-panel` M3 elevation (`app/globals.css:50-60`, applied at CategoryTrend.tsx:68 today), Recharts idiom from CashflowCombo: `YAxis tickFormatter={v => formatINRCompact(...)}` (:192), dashed `ReferenceLine` for the average (:194), `Card className="surface-panel h-full flex flex-col"` (:150).
- Width safety: left 2xl column ≈ 60% of max-w-[1920px] minus sidebar — a chart there is fine; below 2xl it is full width as today.

## F41. Edge cases & open decisions
- VERIFIED: `by_period` never zero-fills (group by over postings, schema:462-471) → sparse/missing prior months are absent, not zero; basis count must count months with `expense_minor > 0` (SnapshotStrip.tsx:96-99 pattern). With < 3 months show `"based on N months"`; with 0 months hide the pace metric (data-honesty guardrail, ROADMAP.md:14).
- VERIFIED: month lengths handled by `endOfMonthISO` (lib/dates.ts:49) and UTC arithmetic in `addDaysISO` (:35) — 28/29/30/31-day months safe.
- HYPOTHESIS: early-month projection is noisy (a big Day-2 spend projects a huge month-end) — suggest hiding the projection until Day ≥ 4–5 or labelling it "(early estimate)". Needs product decision.
- Open decisions for the user:
  - **D1 — SQL:** (a) no new SQL — compose from `dashboard_summary` + 2× `reports_analytics` (fastest, zero migration risk); (b) one new read-only `spending_pace` RPC in `supabase/migrations/` (one call, server-side day-window logic; must be drafted for review first). Recommend deciding before coding.
  - **D2 — filters:** pace/movers are inherently "current month" — ignore the period filter entirely (like SnapshotStrip), but should account/category filters apply? CategoryTrend today respects both filters (page.tsx:443-449). Simplest honest default: respect account+category filters, ignore period.
  - **D3 — early-month projection:** hide projection for first N days vs show with a caveat; pick N (suggest 4).
  - **D4 — movers comparison basis:** MTD-vs-same-days-prior-month (needs current month to have started), or last-complete-month-vs-prior-average (stable but lags)? ROADMAP allows either; suggest MTD when Day ≥ 5, else fall back to complete-month comparison.
  - **D5 — one-off spike exclusion:** v1 ships without it (no data basis today — open item in ROADMAP wording is "Option"); confirm deferral.
- VERIFIED caveat: `category_trend` computes "today" server-side in `Asia/Kolkata` (`database/database_schema.sql:73-75, 124-126`) while the client uses local-time `useToday()` — for an IST user they agree; if a new RPC is written, pass client `today` in as a parameter (or keep Asia/Kolkata) to avoid a month-boundary mismatch. HYPOTHESIS: user is IST; unverified from code.
- VERIFIED: no browser testing until user confirms (AGENTS.md verification gate); `/dad`, `/lite`, `components/ui.tsx`, RLS/schema untouched in this phase's plan.

## F42. `/investments` page — VERIFIED (Phase 4 placement)
- `app/investments/page.tsx` ('use client'): `AppShell wide title="Investments" subtitle="Cost-basis balance history & accounts"` (:28) renders exactly one child, `<InvestmentsPanel trend={trend} />` (:30); data from `db.rpc('investment_trend', {})` (:20) — all-time, all accounts (every arg defaults NULL in `database/database_schema.sql:728`).
- HYPOTHESIS: `/reports` Act-3 slot is already occupied by `SpendingPace` (`app/reports/page.tsx:789-796`) with Act-2 bento + sticky txns around it → placing WealthTrajectory/FutureSimulator on `/investments` keeps `/reports` slim (ROADMAP guardrail) and gives Act 3 a full-width home. Consistent with Session-4 UI-4 having moved InvestmentsPanel out of `/reports` in the first place.

## F43. InvestmentsPanel bar chart (the replacement target) — VERIFIED
- `components/InvestmentsPanel.tsx`: `series` maps months to `{ total: sum of all accounts' by_month }` (:23-25) — raw, no clamping; groups "Investments" (subtype `investment`) and "Fixed deposits" (subtype `fd`) (:29-30).
- Chart to replace: `<BarChart data={series}>` with `<Bar>` per group (:55-62) inside `<Card className="surface-panel">` (:34); caption states cost basis = running sum of postings, not market value; transfers into these accounts never counted as expenses.
- The accounts table (:~40-97) stays; only the BarChart block is swapped for WealthTrajectory.

## F44. `investment_trend` semantics vs the Oct '26 negative bar — VERIFIED (code) / HYPOTHESIS (cause)
- VERIFIED `database/database_schema.sql:728-783` (`LANGUAGE sql STABLE`, security-invoker by default): accounts = `a.type='asset' AND a.subtype in ('investment','fd') AND a.is_active` (:756-757); balance = `sum(p.amount_minor)` over postings joined to non-voided transactions (`t.voided_at IS NULL`) with `t.txn_date <= m.as_of` (:766-767); **no `kind` filter → `kind='opening'` rows ARE included**; `as_of = least(month-end, p_to, today)` with `today` in Asia/Kolkata (:~740s); NO floor/clamp — a negative cumulative sum is returned and charted as-is.
- Therefore the Oct '26 negative bar is the raw month-end cumulative balance of active investment/FD accounts being negative (VERIFIED mechanism; the panel plots it unchanged).
- HYPOTHESIS (needs the data check below), ranked:
  (a) an opening entry has `txn_date` after 2026-10-31 (or after the withdrawals), so Oct's running sum excludes it;
  (b) genuine negative postings (redemptions/withdrawals) on an investment/FD account exceed cumulative deposits through Oct '26;
  (c) import_statement wrote transfer-out legs as standalone negative postings without matching inflow legs on that account.
- Data check (read-only, run in Supabase SQL Editor — shows the running sum through 31 Oct '26 per posting; the month-end row where `running_minor` goes ≤ 0 is the cause):
```sql
with inv as (
  select a.id, a.name, a.subtype
  from public.accounts a
  where a.type = 'asset' and a.subtype in ('investment', 'fd') and a.is_active
)
select i.name, i.subtype, t.txn_date, t.kind, t.status, t.payee, t.notes,
       p.amount_minor,
       sum(p.amount_minor) over (partition by i.id order by t.txn_date, p.id) as running_minor
from inv i
join public.postings p on p.account_id = i.id
join public.transactions t on t.id = p.txn_id and t.voided_at is null
where t.txn_date <= date '2026-10-31'
order by i.name, t.txn_date, p.id;
```

## F45. Parity basis for the new RPC — VERIFIED
- `account_balances` view (`database/database_schema.sql:1045-1057`, `security_invoker='true'`): per-account `sum(p.amount_minor)` over ALL non-voided postings — **no date filter at all**, so future-dated postings count toward "current" balances.
- `components/reports/SnapshotStrip.tsx`: net worth = plain sum of `balance_minor` over rows where `is_active && subtype !== 'system' && type in ('asset','liability')` (:63-66); liabilities already stored negative (comment :62); liquid = bank/cash/wallet (:11, :83-85); "Investments (cost)" tile counts **only subtype='investment'** — 'fd' is in neither tile (:86-88) but is inside net worth.
- ⇒ latest point of a monthly trajectory (as_of = today) will equal SnapshotStrip's net worth to the paise IF every balance is a plain non-voided sum with opening rows included and no date-skew (see F46).

## F46. Enum facts + parity risks — VERIFIED / HYPOTHESIS
- VERIFIED: `accounts_type_check` = asset/liability/income/expense/equity (`database/database_schema.sql:987`); subtype check (:1294) allows asset ∈ {bank,cash,wallet,investment,fd,system}, liability ∈ {credit_card,loan} (plus `subtype='other'` for any type). There is NO `loan`/`fd_rd` mismatch — the real columns are `type` + `subtype` (the brief's `acc_type` values map to subtype; no RD subtype exists).
- VERIFIED: `transactions_kind_check` includes `opening` (:1350); `postings_amount_chk` = amount <> 0 (:1326).
- HYPOTHESIS (parity risk): if any posting has `txn_date > today`, SnapshotStrip (no date filter) counts it but the trajectory's latest as_of = today would not → cents-level divergence. Cheap read-only check before trusting parity:
```sql
select count(*) from public.postings p
join public.transactions t on t.id = p.txn_id and t.voided_at is null
where t.txn_date > (now() at time zone 'Asia/Kolkata')::date;
```
- HYPOTHESIS: 'fd' placement — user brief says liquid = cash + bank + FD/RD; SnapshotStrip excludes 'fd' from both its liquid and investments tiles. Proposal: RPC puts 'fd' in liquid_minor (net-worth parity is unaffected either way since net_worth sums all asset+liability rows); flag for user decision.

## F47. Net-worth RPC draft — `net_worth_trajectory(p_months int default 24)` — DRAFT ONLY, NOT created/run
- Design: `LANGUAGE sql STABLE` (security-invoker, same as `investment_trend`/`reports_analytics` — the SECURITY DEFINER functions in the schema are all plpgsql import-path ones, :502/:559/:793/:873/:942); caller's RLS on accounts/postings/transactions applies; returns jsonb `{ months: [ { period, as_of, liquid_minor, investments_minor, liabilities_minor, net_worth_minor } ] }`.
- Buckets (by id-level rows, matched off `accounts`, never name): liquid = asset ∧ subtype ∈ {bank,cash,wallet,fd}; investments = asset ∧ subtype = investment; liabilities = type = liability, returned as POSITIVE owed (sign flipped) so `net_worth = liquid + investments − liabilities`; excludes inactive and subtype 'system' (mirrors SnapshotStrip :63-64). Opening rows included (no kind filter), voided excluded.
```sql
-- DRAFT for review — do NOT create/apply yet.
create or replace function public.net_worth_trajectory(p_months integer default 24)
returns jsonb
language sql
stable
as $$
with today as (
  select (now() at time zone 'Asia/Kolkata')::date as d
),
bounds as (
  select t.d as today,
         date_trunc('month', t.d)::date as first_month,
         least(greatest(coalesce(p_months, 24), 1), 60)::int as n_months
  from today t
),
months as (
  select to_char(g, 'YYYY-MM') as period,
         least((g + interval '1 month' - interval '1 day')::date, b.today) as as_of
  from bounds b,
       lateral generate_series(b.first_month - (b.n_months - 1) * interval '1 month',
                               b.first_month, interval '1 month') g
),
accts as (
  select a.id, a.type, a.subtype
  from public.accounts a
  where a.is_active
    and a.subtype <> 'system'
    and a.type in ('asset', 'liability')
),
bal as (
  select m.period, m.as_of,
         coalesce(sum(p.amount_minor) filter (
           where a.type = 'asset' and a.subtype in ('bank', 'cash', 'wallet', 'fd')), 0)::bigint as liquid_minor,
         coalesce(sum(p.amount_minor) filter (
           where a.type = 'asset' and a.subtype = 'investment'), 0)::bigint as investments_minor,
         (-coalesce(sum(p.amount_minor) filter (where a.type = 'liability'), 0))::bigint as liabilities_minor
  from months m
  join accts a on true
  join public.postings p on p.account_id = a.id
  join public.transactions t on t.id = p.txn_id and t.voided_at is null
    and t.txn_date <= m.as_of
  group by m.period, m.as_of
)
select jsonb_build_object('months', coalesce(jsonb_agg(jsonb_build_object(
    'period',          m.period,
    'as_of',           m.as_of,
    'liquid_minor',    coalesce(b.liquid_minor, 0),
    'investments_minor', coalesce(b.investments_minor, 0),
    'liabilities_minor', coalesce(b.liabilities_minor, 0),
    'net_worth_minor', coalesce(b.liquid_minor, 0) + coalesce(b.investments_minor, 0)
                       - coalesce(b.liabilities_minor, 0)
  ) order by m.period), '[]'::jsonb))
from months m
left join bal b on b.period = m.period;
$$;
```
- Notes: latest row has `as_of = today` and equals SnapshotStrip's net worth iff F46 future-dated-posting check returns 0 rows; `dashboard_summary` untouched; no revoke/grant block needed (same as `investment_trend`, which has none; `reports_analytics` adds one — user can pick).

## F48. Open decisions for the user (Phase 4a)
- **D1 — liabilities sign:** draft returns `liabilities_minor` as positive owed (net = liquid + inv − liab). Alternative: keep DB-negative and net = liquid + inv + liab. Pick one before coding 4b.
- **D2 — FD bucket:** 'fd' in liquid (draft) vs its own investments line vs SnapshotStrip-style split (fd in neither tile)? Net worth is identical either way.
- **D3 — range default:** fixed trailing `p_months` (24, as drafted) vs `p_from`/`p_to` params like `investment_trend`? `/investments` currently shows all-time; 24 months is the trajectory's cap in `investment_trend` too (:~745).
- **D4 — FutureSimulator savings default:** trailing-3-month net cash flow (same basis as SnapshotStrip runway, `components/reports/SnapshotStrip.tsx:88-104`) pre-filled vs manual-only? Needs data honesty label ("based on N months").
- **D5 — migration file:** `supabase/migrations/20261215_net_worth_trajectory.sql` (the folder in use per AGENTS.md; the `database/` copy stays untouched unless told otherwise).

## F49. Phase 4a decisions locked (user, 2026-12-15) — VERIFIED (user instruction)
- D1/D2: buckets `liquid` = bank/cash/wallet, `fd_minor` its own field, `investments` = investment, `liabilities_minor` positive owed; `net_worth = liquid + fd + investments − liabilities` → liquid & investments match SnapshotStrip tiles to the paise.
- D3: `p_months integer default 24`; leading all-zero months trimmed, latest month always kept.
- D4: Phase 4c FutureSimulator auto-seeds monthly savings from trailing-3-month avg net cash flow, clamped >= 0, editable.
- D5: migration written to `supabase/migrations/20261215_net_worth_trajectory.sql` (revoke public/anon + grant authenticated, matching 20261213_reports_analytics.sql:144-145). File created but NOT applied; owner runs it in the SQL Editor after review.

## F50 — net_worth_trajectory applied & verified (VERIFIED, owner-run data, Session 10)
- Owner applied `supabase/migrations/20261215_net_worth_trajectory.sql`; returns 16 months.
- 2026-12 row matches SnapshotStrip to the exact paise: net_worth 22,630,606 / liquid 19,784,020 /
  investments 2,846,586 / liabilities 0 → the RPC's date filter changes nothing today (no
  future-dated postings), parity holds.
- 2025-08..2026-09 flat at 3,952,700 (Cash opening entry dominates early months).
- 2026-10: investments_minor −303,414, liabilities_minor 5,838,925 → HYPOTHESIS (unverified):
  transfer legs landed before matching inflows; owner accepted clamped stack + raw tooltip value.

## GPay PDF enrichment (this session)
- VERIFIED: pdfjs-dist@6.5.438 worker is created with `type: "module"` (node_modules/pdfjs-dist/build/pdf.mjs), so an .mjs worker URL is required.
- VERIFIED: pdfjs-dist has no package.json "exports" map → `pdfjs-dist/build/pdf.worker.min.mjs` subpath resolves.
- VERIFIED: `npm run build` bundles the worker via `new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url)` → emitted at .next/static/media/pdf.worker.min.0gr_tv91ogbln.mjs.
- HYPOTHESIS: exact GPay PDF layout (block lines "Paid to X", timestamp "12 Nov 2024, 10:30 am", "UPI Transaction ID: <12 digits>") — parser is deliberately tolerant; needs the owner's real PDF to confirm field placement.
- VERIFIED: commit payload (import_statement) sends `payee` from staged rows; `narration`/`ref` untouched by enrichment, dedup unaffected.

## GPay payee extraction fix (this session)
- VERIFIED (node smoke test on synthetic GPay-shaped lines): anchor-based two-pass parser
  now yields payee from the line ABOVE "UPI Transaction ID:", accountLabel from lines BELOW,
  "Paid by ..." never becomes a payee, "Received from ..." → direction 'in', amount suffix
  stripped from the payee line, "01 Sep, 2026" + standalone "08:36 AM" parsed (date 2026-09-01,
  time 08:36; "10:02 PM" → 22:02).
- BUG FOUND & FIXED: first streaming implementation had an off-by-one (block N's pre lines
  landed in block N-1's post) → replaced with two-pass over anchor indices.
- BUG FOUND & FIXED: TIME_LINE lacked the `i` flag → "08:36 AM" failed; now matches.
- Checks: tsc clean, lint 23 (baseline), build OK, worker still bundled.

## Same-Y-line 3-column layout fix (this session)
- VERIFIED (node smoke test with real GPay layout): payee regex unanchored (date prefix on
  the line), amount read from anywhere on the pre-anchor line, time read from anywhere on
  the anchor line ("08:36 AM UPI Transaction ID: ..."), accountLabel strictly post-anchor.
  All fields parse: out/in/self directions, ₹ amounts, dates, times, accounts.
- Known limitation: collapsed "2026Paidto" (no space after year) fails the year \b — only
  affects synthetic collapse tests, not the real spaced PDF.
- Checks: tsc clean, lint 23 (baseline), build OK.

## Transfer counterpart select fix (this session)
- VERIFIED (components/CsvImport.tsx ~1593): placeholder <option value=""> was rendered only
  when needTransferAcc; when transfer_account_id was null but the row was NOT flagged
  (e.g. card-payment or post-enrichment edge), value='' matched no option → browser showed
  the first account ("To: Bhishi") while state stayed empty, and re-picking it fired no
  onChange. Fixed: placeholder now renders whenever transfer_account_id == null or mixed.
- VERIFIED (updateRowTransferAcc, ~781): grouped-mode fan-out already updates every transfer
  row sharing groupKeyOf or rule_key regardless of date, setting _transferChosen, so
  unconfirmedTransferCount recomputes to 0 immediately. No change needed there.
- Checks: tsc clean, lint 23 (baseline), build OK.

## Calibration "last import" investigation (VERIFIED)
- VERIFIED components/CsvImport.tsx `commitImport` step 1: calibration runs only when `syncOpeningBalance && skippedRows.length === 0 && csvOpeningMinor != null`.
- VERIFIED `skipRows` sets `setSyncOpeningBalance(false)`; `onFile` sets it false when `alreadyAtClosing` (account balance within <₹0.05 of statement closing).
- VERIFIED `set_account_opening_balance` (database_schema.sql:789-866) updates txn_date then DELETEs/INSERTs postings — RPC side correct.
- Conclusion (VERIFIED): failure to apply is client gating, not RPC. Owner informed; not fixed unilaterally.

## Refactor audit (read-only, this session)
- VERIFIED lib/csv.ts:599 — SheetJS already lazy (`const XLSX = await import('xlsx')`).
- VERIFIED lib/gpayPdf.ts:319 — pdfjs-dist already lazy (`await import('pdfjs-dist')`).
- VERIFIED build chunks: xlsx 1ideu8qzf8zrs.js (480KB) and pdfjs 1ia0yd0_j5bsg.js (447KB) are NOT in
  .next/server/app/index.html initial chunks. lib/csv.ts static chunk (3_cly0pd-f35h.js, 90KB) IS
  initial on `/` because app/page.tsx:5 statically imports CsvImport.
- VERIFIED papaparse is a dependency but unused in app/, components/, lib/ (grep: no matches).
- VERIFIED app/reports/page.tsx:362 load() and :291 loadReference() already Promise.all-parallel;
  SpendingPace.tsx:149, SnapshotStrip.tsx:41, FutureSimulator.tsx:137 all Promise.all. No await
  waterfalls. Reports page helpers are module-level (no inline components).
- VERIFIED lint baseline: 23 problems (17 errors, 6 warnings).
- VERIFIED components/CsvImport.tsx:491-493 `useEffect(() => { void loadMeta(); }, [loadMeta])`
  fires set-state-in-effect at 492:10. Precedent that silences the rule without behavior change:
  AppShell.tsx:28 `.then(...)` (not flagged); FutureSimulator.tsx async-IIFE (not flagged).
- VERIFIED CsvImport.tsx pure helpers at lines 35-384 (20 functions) have no React deps.
- VERIFIED CsvImport.tsx render spans: import card 1643-1720, staging modal 1721+, toolbar
  1949-2098, banners 1891/1911/2131/2159/2188, row table 2194+ (~1000 JSX lines).

## Reports dark-mode polish audit (Phase D) — VERIFIED
- VERIFIED charts use Recharts with tick stroke `#9ca3af`, cursor `#374151`/`#475569`
  (SpendingPace.tsx ~L405-407, WealthTrajectory.tsx ~L197-201, FutureSimulator.tsx ~L333-336).
- VERIFIED `PeriodKpiRow.tsx` already pairs ▲/▼ glyphs with color; card pattern
  `rounded-xl border-slate-700/80 border-l-2 accent bg-slate-900/80` (Kpi fn, L100-131).
- VERIFIED skeleton loaders (`animate-pulse`) exist in SpendingPace, WealthTrajectory,
  FutureSimulator — no spinner work needed.
- VERIFIED `FutureSimulator` + `WealthTrajectory` are imported only by `app/investments/page.tsx`
  → OUT OF SCOPE for /reports polish.
- VERIFIED global `color-scheme: dark`, canvas `#111827`, `.surface-panel` bg `#151d2e`,
  `.tabular` utility, 16px input guard, prefers-reduced-motion block all exist in globals.css.
- HYPOTHESIS: gray-500 captions on `#151d2e` are ~3.7:1 (below 4.5:1); needs a contrast
  check before swapping any ramp — will verify with actual hex math during implementation.

## /import workspace audit (Phase 1 read-only) — VERIFIED
- VERIFIED app/page.tsx:20 mounts CsvImport via `dynamic(() => import('@/components/CsvImport'), { ssr: false })`;
  mounted lazily inside `<details>` "Import bank CSV" at app/page.tsx:609-618 with
  `onImported={refreshAll}`; lazy flag `importOpened` (state line 92, set line 612).
- VERIFIED CsvImport.tsx:62 signature `CsvImport({ onImported }: { onImported?: () => void })`
  — the ONLY prop. It self-loads its own metadata in `loadMeta` (CsvImport.tsx:118-160):
  account_balances (id,name,type,subtype,balance_minor), categories (active), rules, and
  accounts card settings (statement_day,due_day,credit_limit_minor). Accounts/categories
  are NOT passed as props from the parent.
- VERIFIED CsvImport.tsx render (line 1315+): ImportSummaryCard (upload surface) inline, then
  staging modal via `createPortal` at 1328-1536 (`fixed inset-0 z-[60]`, aria-modal dialog,
  Escape closes staging — lines 167-177: `setShowStaging(false)`).
- VERIFIED staging internals: `viewMode` is only `'all' | 'grouped'` (line 79; toggle in
  StagingToolbar.tsx:61-75 "Unique Merchants"/"All Rows"). RowStatus ∈ new|overlap|deleted
  (classifyRowStatuses, lib/csvImportRowStatus.ts). No "Needs Review"/"New" tab concept exists yet.
- VERIFIED reconciliation data already computed in CsvImport.tsx: `crossCheck` (520),
  `deletionCheck` (547), `stagingMetrics` (471: csvOpeningMinor, csvClosingMinor,
  projectedLedgerMinor, alreadyReconciled), `needsConfirm` (602), `confirmMessage` (605),
  `commitRowCount` (454), `unconfirmedTransferCount` (669), `syncOpeningBalance` (77) +
  "Calibrate Opening Bal" checkbox in StagingSummaryBar.tsx:74-91.
- VERIFIED commitImport (CsvImport.tsx:1230-1310): `set_account_opening_balance` RPC,
  `import_statement` RPC, saveDeletedMemory, card-meta patch to accounts, `onImported?.()` at 1307.
- VERIFIED AppShell.tsx: BASE_TABS lines 8-12; WIDE_TABS line 46 = BASE_TABS + INVESTMENTS_TAB
  (+DAD_TAB). Wide shell = fixed sidebar + bottom nav on <md (both WIDE_TABS). Compact shell
  (used by /dad only) uses BASE_TABS; /lite renders LiteDashboardLive with NO AppShell
  (app/lite/page.tsx:1-8).
- VERIFIED app/reports/page.tsx:294-308 loadReference pattern (accounts + categories,
  `supabase()`, Promise.all) — the bootstrap model for a new /import page.
- VERIFIED app/page.tsx:490-495 already uses `AppShell wide contentWidth="max-w-[1440px] 2xl:max-w-[1680px]"`.
- VERIFIED lint baselines differ across docs: AGENTS.md says 24 (18 err / 6 warn);
  task_plan.md (last phase) says 19 (13 err / 6 warn). Needs a fresh baseline run.

## F51 — Schema audit for the Import Reference Panel (VERIFIED, read-only)
- VERIFIED `database/database_schema.sql:1120-1131` — `import_batches(id, user_id, file_name, source_type DEFAULT 'csv', account_id FK→accounts ON DELETE RESTRICT, rows_total, rows_committed, rows_duplicate, rows_failed, status DEFAULT 'running', created_at DEFAULT now())`. RLS owner-all policy at :1571-1574.
- VERIFIED `database/database_schema.sql:975-986` — `accounts(id, name, type, subtype, currency, is_active, created_at, credit_limit_minor, statement_day, due_day, …)`.
- VERIFIED `database/database_schema.sql:997-1008` — `postings(id, txn_id, account_id, category_id, amount_minor, created_at, memo, …)`.
- VERIFIED `database/database_schema.sql:1016-1035` — `transactions(id, txn_date, payee, narration, notes, status, kind, voided_at, import_batch_id, external_ref, …)`; voided = `voided_at IS NOT NULL`.
- VERIFIED `database/database_schema.sql:1045-1055` — `account_balances` view: `balance_minor` = plain sum of all non-voided postings incl. opening rows.
- VERIFIED reusable queries already in CsvImport.tsx: `loadMeta` (:130-176) loads `account_balances` (id,name,type,subtype,balance_minor, is_active filter) + active `categories` (id,name); `loadLedgerCtx` (:202-260) uses the `transactions` + `postings!inner(account_id,amount_minor)` embed pattern.

## F52 — `import_batches` is likely never written (VERIFIED code / HYPOTHESIS deployment)
- VERIFIED: grep across all schema/migration files finds NO `INSERT INTO public.import_batches` anywhere; `import_statement` returns `'batch_id', NULL` in both `database/database_schema.sql:715` and `database/migrations/2026_import_statement_notes.sql:158`; `transactions.import_batch_id` (:1031) is never set. Frontend has zero references to `import_batches` (grep rc=1).
- HYPOTHESIS: the deployed DB may match the repo functions → the table stays empty, so a "Recent Imports" panel would show a permanent empty state. NEEDS DATA CHECK: run read-only `select count(*) from public.import_batches;` in the Supabase editor before committing to that block.

## F53 — Wiring point for the idle-state panel (VERIFIED)
- VERIFIED CsvImport.tsx:1462-1503 — idle branch `{!showStaging ? (<div className="mx-auto … max-w-xl …">` containing the result banner + the `.rounded-2xl … p-6` wrapper around `<ImportSummaryCard>` (:1489). Staging branch is the `:1505+` `showStaging` tree — untouched. Panel renders only inside the `!showStaging` branch.

## F54 — Live Investment Tracking audit: xlsx capability (VERIFIED)
- VERIFIED package.json:18 `"xlsx": "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz"`
  (SheetJS 0.20.3, tarball-pinned).
- VERIFIED lib/csv.ts:598-600 `readExcelRows`: dynamic `import('xlsx')` +
  `XLSX.read(await file.arrayBuffer(), { type: 'array' })`; :619-630
  `readStatementRows` routes by extension AND magic bytes (PK zip / D0 CF 11 E0 OLE2).
- VERIFIED SheetJS parses OLE2/BIFF `.xls` natively — the Python `xlrd` OLE2
  corruption quirk does NOT apply. No special read options needed.
- CAVEAT: existing helper takes the FIRST non-empty worksheet via `sheet_to_json`;
  VR Holdings Statement may carry preamble/header rows or multiple sheets, so the
  new parser must locate the header row and sheet explicitly, not reuse blind
  sheet_to_json on row 0.

## F55 — Route-handler + server-side auth posture (VERIFIED)
- VERIFIED next.config.ts: no `output: 'export'` (only `experimental.agentFeedback`
  + a turbopack CSS rule) → App Router route handlers are supported.
- VERIFIED `app/api/` does not exist yet (no route handlers anywhere in repo).
- VERIFIED no server-side Supabase auth: grep over app/ lib/ components/ finds no
  `@supabase/ssr`, `createServerClient`, `cookies()`, or service-role key.
  lib/supabase.ts uses the ANON key client-side with `persistSession: true`;
  all security is RLS `auth.uid()` (database/database_schema.sql:1548 etc.).
- CONSEQUENCE: `/api/holdings/refresh` must receive the user's access token from
  the client (Authorization header → `auth.getUser(jwt)`) to keep RLS in effect.

## F56 — /investments net worth + Zerodha inclusion (VERIFIED)
- VERIFIED app/investments/page.tsx (39 lines): renders WealthTrajectory,
  InvestmentsPanel (`rpc('investment_trend', {})`, line 22), FutureSimulator.
  The page itself does NOT compute Net Worth.
- VERIFIED net worth sources: SnapshotStrip.tsx:63-66 sums active non-system
  asset+liability `balance_minor`; net_worth_trajectory
  (supabase/migrations/20261215_net_worth_trajectory.sql) splits
  liquid/fd/investment by `subtype` and `net = liquid+fd+inv − liabilities`.
- VERIFIED `account_balances` view (database/database_schema.sql:1045-1055) sums
  all non-voided postings incl. opening entries → Zerodha counts toward net worth
  iff a Zerodha account exists with postings.
- VERIFIED Zerodha-aware routing exists in CSV import: CsvImport.tsx:293-297
  matches `/zerodha|groww|upstox|kuvera|mf|demat/i` against investment/fd accounts;
  lib/csv.ts:199-201 payee/rule_key `Zerodha Broking` / `ZERODHA`.
- NEEDS DATA CHECK (deployed DB): `select id,name,subtype,balance_minor from
  public.account_balances where subtype in ('investment','fd') order by name;`

## F57 — Portfolio owner model (VERIFIED / HYPOTHESIS)
- VERIFIED `user_profiles(user_id, display_name, ui_mode)` exists
  (supabase/migrations/20261119_dad_sharing.sql:7-14); `lite_shares.owner_id` is uuid.
- VERIFIED strings `dattprasad` / `ashokrao` appear NOWHERE in app/, components/,
  lib/, or schema files (grep rc=1).
- HYPOTHESIS: the Portfolio Switcher maps to display names or owner ids of two
  portfolios inside the owner's single auth account. OPEN DECISION — needs user input.

## F58 — Backlog overlap (VERIFIED)
- VERIFIED ROADMAP.md backlog: `[-] DEFERRED` "Investment tracking tables
  (`instruments`, `investment_txns`) with owner-only RLS" — superseded by this
  feature's `investment_holdings` + `investment_transactions`.

## F59 — Phase 1 committed
- VERIFIED commit `16fce0b` "Investments: Phase 1 — schema, VR holdings/transactions
  upload, dedup & holdings browser"; 17 files, +3340/-197; tree clean afterwards.
- task_plan.md Phase 1 items → `[x]`, status → `[x] DONE`; ROADMAP backlog investment
  tables line → `[x] DONE` (superseded by investment_holdings/investment_transactions).

## F60 — Phase 2 audit: transfer posting signs (VERIFIED)
- VERIFIED database/database_schema.sql:~682-704 (`import_statement`): a transfer
  inserts TWO postings — `(p_account_id, v_minor)` and `(v_counter_acc, -v_minor)`.
  A brokerage row is staged as `kind='transfer'` with `transfer_account_id = brokerAcc`
  (components/CsvImport.tsx:322-326, 354-366), so the BANK leg is negative and the
  Zerodha leg carries the opposite sign. Purchases are NOT posted inside the broker
  account — only the cash injection is.

## F61 — Phase 2 audit: investments bucket & double-count risk (VERIFIED)
- VERIFIED supabase/migrations/20261215_net_worth_trajectory.sql:43-45 —
  `investments_minor` = sum of postings where `type='asset' and subtype='investment'`
  (opening rows included, voided excluded).
- VERIFIED components/reports/SnapshotStrip.tsx:83-85 — "Investments" tile =
  `account_balances` rows with `subtype==='investment'`, summed into netWorth (:63-66).
- VERIFIED database/database_schema.sql:752-758 — `investment_trend` sums accounts
  with `subtype in ('investment','fd')`; app/investments/page.tsx:23 calls it with
  all NULL args, feeding components/InvestmentsPanel.tsx.
- => the Zerodha broker account IS inside Net Worth / WealthTrajectory today, and its
  balance equals cumulative net funds injected (not the securities' cost or value).
  HYPOTHESIS: adding live holdings market value on top of it double-counts, unless the
  broker account is excluded or the residual broker cash is netted (needs the data
  checks below before choosing).

## F62 — Phase 2 audit: symbol resolution inputs (VERIFIED)
- VERIFIED lib/investments/vrExcelParser.ts:113 + 301-327 — `symbol` is captured only
  when the sheet has a Symbol/Ticker column; the verified holdings file has none
  (Stock/ETF Name | Demat A/c | Sub-Industry | …), so all 33 stock rows have
  `symbol = NULL` and `instrument_key = ISIN`. Phase 2 must resolve NSE symbols
  from ISIN/name, then cache into `investment_holdings.symbol`.
- VERIFIED the `price_source` check constraint already allows 'amfi' and 'yahoo'
  (supabase/migrations/20261220_investment_holdings.sql:36-38) → no schema change.

## F63 — Phase 2 audit: query + route conventions (VERIFIED)
- VERIFIED app/ledger-query.ts:6-8 + app/page.tsx:225-238 — account filters use an
  aliased embed (`ledger_postings:postings!inner(id,account_id)`) so all legs stay
  visible; `.eq('ledger_postings.account_id', id)` + `.is('voided_at', null)`.
  postings has `user_id` (database/database_schema.sql:997-1007) → RLS-scoped.
- VERIFIED next docs (03-file-conventions/route.md): `export async function POST(request: NextRequest)`,
  `params` is a Promise, `RouteContext<'/...'>` helper exists; next.config.ts has no
  cacheComponents/dynamic config, so a request-scoped route handler needs no flags.
- VERIFIED lib/supabase.ts — client uses NEXT_PUBLIC_SUPABASE_URL/ANON_KEY only; a
  per-request `createClient(url, key, { global: { headers: { Authorization: … } } })`
  keeps RLS enforced with the caller's JWT.
- VERIFIED `database/database_schema.sql` transactions columns (payee, narration,
  kind, voided_at) and `supabase/migrations/20261220_investment_holdings.sql:20-43`
  holdings columns (symbol, price_minor, price_as_of, price_source,
  updated_at) — the Phase 2 reads/writes use only existing columns.
- VERIFIED eslint.config.mjs / tsconfig.json: no `noUnusedLocals`; lint stays at
  the 19-problem baseline after the Phase 2 additions.
- VERIFIED `npm run build` — new route appears as `ƒ /api/holdings/refresh`
  (dynamic), all 13 pages still static.

## F64 — Symbol resolution + Yahoo hardening: smoke tests (VERIFIED)
- VERIFIED NSE equity master `https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv`
  → HTTP 200, 187,755 bytes / 2,659 lines. Header `SYMBOL,NAME OF COMPANY, SERIES,
  DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE`.
  `parseEquityCsv` over the real file → 2,658 ISIN→symbol entries (no duplicates).
- VERIFIED the two tricky ISINs resolve from the master:
  row 2108 `SHILCTECH,Shilchar Technologies Limited,EQ,24-NOV-2025,10,1,INE024F01011,10`
  → `SHILCTECH.NS`; row 2409 `TMPV,Tata Motors Passenger Vehicles Limited,EQ,22-JUL-1998,2,1,
  INE155A01022,2` → `TMPV.NS` (post-demerger ticker; `TATAMOTORS` is NOT in the NSE master).
  Both are now pinned in `ISIN_SYMBOL_OVERRIDES`.
- VERIFIED Yahoo 429 root cause (node fetch probes on query1/query2): plain requests and
  UA-only requests get 429 in bursts; requests carrying `Origin: https://finance.yahoo.com`
  + `Referer: https://finance.yahoo.com/` return 200; a UA-less request also returns 200
  when Yahoo is throttling by UA. Cookie warm-up on finance.yahoo.com did NOT help, and it
  crashed undici with `HeadersOverflowError` from Yahoo's HTML response, so warm-up was dropped.
- VERIFIED `mapLimit(4)` + the 3-plan retry ladder (query1 full → query2 full → query1
  UA-less) resolved 8/8 real symbols with correct paise prices: INFY.NS 109890,
  TMPV.NS 25710, SHILCTECH.NS 316000, RELIANCE.NS 124600, HDFCBANK 87645, ICICIBANK 163630,
  TCS 254000; `IT.PE` correctly failed with `Yahoo 404 (query1 no-UA)`.
- VERIFIED BUG FOUND + FIXED: `fetchYahooQuote` computed `asOf` via `normaliseDate()`, which
  only accepts day-first/named dates, so every quote returned `asOf: null` and the trading
  date would have been lost. Fixed by shifting `meta.regularMarketTime` (+5.5h) and taking
  UTC Y-M-D → all four re-tested symbols return `asOf: '2026-12-18'`.
- VERIFIED AMFI feed parse on the live file: 17,020 ISIN→NAV entries, feed date 2026-12-20
  (e.g. `INF846K01WO1` → 3179 paise dated 2026-12-18).
- VERIFIED `searchNseSymbol('Shilchar Technologies')` → `SHILCTECH.NS`; a bare ISIN query
  falls back to Yahoo search → `SHILCTECH.BO` (BSE), which is acceptable because the NSE
  master lookup runs first.
- VERIFIED gates after the fix round: `npx tsc --noEmit` clean, `npm run lint` 19 problems
  (13 errors / 6 warnings) = baseline with 0 new, `npm run build` OK (14 pages,
  `ƒ /api/holdings/refresh`).

## Phase 3 read-only audit (VERIFIED)

- F65 Transaction upload path is ALREADY SHIPPED (Phase 1): `HoldingsUpload.tsx:127-142`
  fetches every saved `dedup_hash` for the owner (paginated) and keeps only
  `st.rows.filter(r => !existing.has(r.dedup_hash))`; `HoldingsUpload.tsx:359-360`
  upserts into `investment_transactions` with
  `onConflict: 'user_id,portfolio_owner,dedup_hash', ignoreDuplicates: true`
  → re-uploading the same file is a no-op. Phase 3 therefore has NO upload work.
- F66 XIRR inputs exist client-side today: `PortfolioSection.tsx` already loads ALL
  `investment_holdings` (`select('*')`) and ALL `investment_transactions`
  (`select('*')`), so the XIRR engine can be pure client math with no new fetch.
  `HoldingsBrowser.tsx:88-89` selects only `portfolio_owner` from
  `investment_transactions` → a per-holding XIRR column needs that select widened.
- F67 No XIRR code exists anywhere yet (grep of app/components/lib found only the two
  doc comments in `PendingSyncBridge.tsx:48,246`).
- F68 `FutureSimulator.tsx:132-140` seeds `startMinor` from
  `net_worth_trajectory(1)` → `months[last].net_worth_minor`; `WealthTrajectory.tsx:79`
  fetches `net_worth_trajectory(24)` and its investments band is cost basis
  (`WealthTrajectory.tsx:262` caption). Both stay working if untouched.
- F69 HYPOTHESIS: ledger `investments_minor` already counts the balance held inside
  the broker account (transfers post bank→broker), so adding live holdings market
  value on top of it can double-count those funds. Needs the read-only
  `account_balances`/postings query in task_plan.md §3.3 before choosing the
  FutureSimulator baseline.

## FutureSimulator overhaul — VERIFIED
- recharts range Area via tuple dataKey: VERIFIED (Area.d.ts:101-105, typedDataKey).
- Lint baseline re-confirmed: 19 problems (13 errors, 6 warnings) — VERIFIED.
- FutureSimulator.tsx post-edit: tsc clean, lint 0 problems on file — VERIFIED.

## Phase 5 read-only investigation (VERIFIED)
- F70 `PortfolioSection.tsx` holds owner in local state (`useState('all')`,
  line ~46) — NOT URL-driven; loads all holdings+txns and filters client-side
  by `portfolio_owner === owner`. Switcher rendered only when `owners.length > 1`.
- F71 `PortfolioSwitcher.tsx` labels 'all' as "All" (not "Family"); no URL write.
- F72 `InvestmentsSubNav.tsx` already preserves `?owner=` on holdings/transactions
  links (`ownerQuery`), 'all' carries no param.
- F73 HoldingsBrowser.tsx:99 and TransactionsBrowser.tsx:41 initialise owner from
  `params.get('owner') ?? 'all'` — read-only init, no router sync back on switch.
- F74 `broker.ts` matches ALL active `subtype='investment'` /zerodha/i accounts
  (never per-owner). No owner→broker linkage exists anywhere.
- F75 PendingSyncBridge takes `owner` prop but uses it only for a caption suffix;
  queries ALL broker accounts regardless of owner; no hide-when-unmapped logic.
- F76 FutureSimulator baseline (Phase 3): `liveStart = ledgerStart − brokerCash +
  liveMarket + pending` using brokerAccounts() (global), investment_holdings
  (global select), dashboard_summary RPC (no owner param).
- F77 WealthTrajectory baseline: same helpers, all global; `net_worth_trajectory`
  RPC is ledger-wide (no owner dimension).
- F78 No Phase 5 text exists in ROADMAP.md/task_plan.md/progress.md; the owner's
  Phase 5 brief was truncated (items 3-4 + Cash Isolation Option A missing).
- O2 (HYPOTHESIS): per-owner ledger-cash scoping needs either hard-coded account
  ids in owners.ts or a name convention; requires a read-only data check of
  active investment/broker accounts before choosing.

### Clubbed Holdings Part 1 — VERIFIED
- lib/investments/types.ts: `InvestmentHoldingRow` fields = id, user_id, portfolio_owner,
  instrument_key, asset_class, name, folio, symbol, category, units, avg_cost_minor,
  purchase_cost_minor, holdings_as_of_date, price_minor, price_as_of, price_source, source,
  created_at, updated_at. No `isin`, no `currentValueMinor`, no `xirr`.
- components/investments/HoldingsDetailTable.tsx:6,152 rows are `InvestmentHoldingRow[]`;
  :159 `xirrBy?: Map<string, number|null>`; :355 `investedOf`, :362 `pricedMarketOf` (no cost
  fallback for market value) — mirrored in the helper.
- lib/investments/vrExcelParser.ts:362 — ISIN is stored in `instrument_key`.
