## Project
- My Finance: a personal-finance / portfolio-tracker PWA — installable (`public/manifest.json`), single user, Supabase-backed. Full-width desktop PC layout across all owner pages (`/`, `/reports`, `/settings`, `/login`, and any future owner pages); a separate owner phone lite view is parked for later; never modify Dad's `/lite` or `/dad` app unless explicitly requested.
- Owner uses `/`, `/reports`, `/settings`, `/login`.
- `/lite` (`LitePage`): the signed-in user's own lite dashboard — `getSupabase().auth.getUser()` → `data.user.id`, rendered by `LiteDashboardLive`; with no session it shows "Please sign in to view your expenses."
- `/dad` (`DadPage`): shared read-only dashboard — resolves `ownerId` from a `LiteShareRow` (`@/lib/lite/types`) and renders `LiteDashboardLive` inside `AppShell`. Dad logs in with his own account; he sees the owner's data only through a row in the `lite_shares` table, enforced by RLS (viewer policies are `for select` only).

## Stack
- Next.js 16.4.6 (App Router, Turbopack), React 19.3.0, React DOM 19.3.0, TypeScript ^5.
- Tailwind CSS 4.3.3 + `@tailwindcss/turbopack` 4.3.3, Recharts ^3.10.1, Papaparse ^5.7.0.
- Supabase: `@supabase/supabase-js` ^2.119.0, `supabase` CLI ^3.1.0. ESLint ^9 + `eslint-config-next` 16.4.6, `@types/*` for node/papaparse/react.

## Commands
- `npm run dev` → `next dev`
- `npm run build` → `next build`
- `npm run start` → `next start`
- `npm run lint` → `eslint`
- No `test` script exists; type-check with `npx tsc --noEmit`.

## Structure
- `app/` — App Router pages: `page.tsx`, `reports/`, `settings/`, `login/`, `lite/`, `dad/`, `layout.tsx`, `globals.css`; no API route handlers.
- Large files, always read by range: `components/CsvImport.tsx`, `app/page.tsx`, `lib/csv.ts`, `app/reports/page.tsx`, `app/settings/page.tsx`.
- `components/` — widgets: `AccountCards`, `EditTxnModal`, `DeleteAccountDialog`, `CategoryTrend`, `InvestmentsPanel`, `ReportFilters`, `AppShell`, `AuthGate`; `components/lite/` — `LiteDashboardLive`, `LiteControls`, `LiteCharts`; `components/reports/` — `SnapshotStrip`, `PeriodKpiRow`, `CashflowCombo`, `SpendingBreakdown`.
- `components/ui.tsx` — shared UI primitives (`Card`, `Banner`, `btn`), imported as `@/components/ui`.
- `lib/supabase.ts` — canonical `getSupabase()` accessor plus a temporary `supabase` compat Proxy shim.
- `lib/` — helpers: `money.ts`, `dates.ts`, `use-today.ts`, `csv.ts`, `accounts.ts`, `creditCard.ts`, `reportFilters.ts`, `types.ts`; `lib/lite/` — `balance.ts`, `types.ts`.
- `database/database_schema.sql` + `database/migrations/` **and** `database-schema.sql` + `supabase/migrations/` — see Gotchas on which is current.
- `supabase/config.toml` — linked local Supabase project config.
- `.env.local` (and `.env.local.save`) — local env; never read or edit.

## Conventions
- Client vs server: `app/dad/page.tsx` opens with `'use client'` and uses `useEffect`/`useState`; `app/layout.tsx` has no directive (server component) and wraps every page in `<AuthGate>`.
- Supabase is called straight from client code: `getSupabase()` in new code (`app/dad/page.tsx`), legacy `supabase()` call style in `AppShell` / `/login`, served by the compat shim in `lib/supabase.ts`.
- Styling: Tailwind 4 (`tailwindcss` + `@tailwindcss/turbopack`) with `app/globals.css`; UI composed from `@/components/ui` primitives; Geist fonts exposed as CSS variables (`--font-geist-sans`, `--font-geist-mono`) in `app/layout.tsx`.
- Imports use the `@/` alias (e.g. `@/components/ui`, `@/lib/supabase`).
- Auth gate is global: `RootLayout` renders `<AuthGate>{children}</AuthGate>`, so pages assume an authenticated session.
- Money is integer paise with `MINOR_PER_RUPEE = 100` (`lib/money.ts`): parse with `parseMoneyToMinor` (string-based — the file says NEVER use `parseFloat`; handles `₹`, commas, nbsp, `(1,234.00)`, `Dr`/`Cr`), format with `formatINR`, `formatINRSigned`, `formatINRCompact` (`₹1.2Cr` / `₹4.5L` / `₹12k`).
- Dates are `YYYY-MM-DD` strings (`lib/dates.ts`): `toISODate(Date)` is local; `todayISO()` is called only from effects/handlers/server, never during render (Next 16 `cacheComponents` blocks it); `addDaysISO` and month/year bounds do UTC arithmetic so DST/timezone cannot shift them; labels are locale-independent so SSR and CSR agree.
- `useToday()` (`lib/use-today.ts`, `'use client'`) returns `null` until mounted, then refreshes every 60s and on tab re-focus.
- Reuse helpers in `lib/` and primitives in `@/components/ui` before writing new ones.

## Workflow rules
- Read only the needed lines with offset/limit; never read a file over 300 lines whole.
- One small change at a time, then run `npx tsc --noEmit`.
- Never touch `.env*`, never run destructive git commands, never change RLS policies or schema without asking.
- If an edit does not match, re-read the exact lines before retrying.
- Do not read node_modules docs unless the task needs a Next.js API you are unsure about.
- Add no dependencies without asking.
- Do not reformat or edit unrelated code.
- For UI changes also run `npm run lint`.
- When asked to review or explain, do not edit files.
- After finishing, summarize what changed in 2 lines.
- Investigations and bug analysis: label every claim VERIFIED (quote the file and exact line) or HYPOTHESIS. Never present a hypothesis as the cause.
- Cross-check any theory against the facts the user already gave (screenshots, numbers, query results). If the theory contradicts a fact, say so and drop the theory.
- The schema files may differ from the deployed Supabase database. When an answer depends on what is in the tables or on the deployed function text, say it needs a data check and give the user a read-only SQL query to run in the Supabase editor; do not guess from code.
- Never recode, void or delete transactions, and never change schema or SQL functions, as a fix without asking first. For a "read-only" task, do not edit any file.

## Planning & Session Workflow
- **Master roadmap (`ROADMAP.md`, committed):** Tracks multi-phase scope, guardrails, and verified `[x] DONE (<hash>)` status. Read only the active phase section rather than the whole file. Never put keys, tokens, account numbers, or money balances in `ROADMAP.md` or other committed docs.
- **Active-phase files (`task_plan.md`, `findings.md`, `progress.md`, gitignored):** Managed via `planning-with-files` (`cache-safe` mode). At session start read only the Active sections of `ROADMAP.md` and `task_plan.md` (`head -n 80`); never read `docs/archive/` (pre-compact history, 2026-12-26). Keep only the single active phase in `task_plan.md`.
- **Passive mode by default:** Do not require `/plan-execute` unless the user explicitly runs it; always wait for the user's `"go"` after a read-only investigation before editing app code.
- **Verification gate:** Record only `VERIFIED` facts (with file and line) in `findings.md`. After coding and running `npx tsc --noEmit` + `npm run lint`, mark the active phase `[~] BUILT (unverified)` in `task_plan.md` and log the result in `progress.md`. Never state something was browser-tested unless the user confirmed it; only the user authorizes marking `[x] DONE` (in `task_plan.md` and `ROADMAP.md`) and committing.
- **One commit per phase:** Commit message format `Reports: <phase>` (or `<area>: <phase>`), staging only intended app/doc files.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Experimental Mode Rules (Dad Sharing)
- Dad's lite app (/lite) is the live editable app; /dad is the owner's read-only view of Dad's data and must stay read-only (every edit control sits behind !readOnly).
- Never change lite_shares, RLS policies, or anything in supabase/migrations or database/ without asking.
- Lite pages remap the Tailwind palette in app/globals.css (.lite-light): slate-400/500 render dark, slate-600/700 render light, slate-950 renders near white. Check the hex there before choosing colours.
- Lite UI is for an elderly user: tap targets at least 48px, text at least 16px, dark readable colours, confirm before deleting.

## Gotchas
- `components/CsvImport.tsx` is very large (~1290 lines): grep first, then read by line range — never whole.
  - `amount_minor` is signed paise: negative = expense (kind falls back to `amount_minor < 0`).
  - `groupedMerchants` useMemo keys groups by `(rule_key || payee || narration).toUpperCase() + '|' + kind`, so editing a payee (`updateRowPayee`) can re-key a group.
  - Commit (`commitImport` → `db.rpc('import_statement')`) and Download Cleaned CSV (`downloadCleanedCsv` → `buildCleanedTemplateCsv`) each use their own code path over `stagedRows` as-is, not the grouped view.
  - CSV import: brokerage transfers route to an investment account only when the account name matches the broker; transfers need an explicitly chosen counterpart before Commit (card payments are exempt).
- Voided transactions stay in the database (voided_at is not null) and are ignored by balances and lists; repeated imports of the same file leave thousands of voided rows. Do not delete them.
- `account_balances` sums every non-voided posting of an account, including opening entries. There can be duplicate accounts with the same name (an inactive old "ICICI Bank" exists); always match accounts by id, not by name.
- Home page search runs in the database via the SQL function `search_transaction_ids` (migration `supabase/migrations/20261206_search_transaction_ids.sql`). The account filter uses an aliased postings embed in `app/ledger-query.ts` so all legs of a transaction stay visible.
- Ledger calendar (`lib/ledgerCalendar.ts`): transfers are excluded from daily/monthly Income/Expense/Net subtotals — they are tracked separately (`transferCount`, shown as `⇄ N` pills); `loadCalMonth` (`app/page.tsx`) paginates a month fetch up to `CAL_MONTH_CAP = 1000` rows and surfaces a truncated badge when hit.
- Benchmark API `app/api/investments/benchmark/route.ts`: bearer-JWT auth (`Authorization: Bearer`, per-request verify), strict symbol whitelist ONLY `^NSEI` / `^BSESN` / `NIFTYBEES.NS` (TRI proxy for MFs), `adjclose` preference over raw close (split-safe), 6h module-level cache keyed `${symbol}|${from}`; one failing symbol never 500s the response.
- MF `prev_close_minor` is guaranteed even when AMFI's single-day feed doesn't roll over: `app/api/holdings/refresh/route.ts` rolls the stored `price_minor` forward as `prev_close_minor` when the feed date strictly advances (same rule for NPS); Yahoo stocks use the second-to-last valid close of the 5d series (`chartPreviousClose` is NOT the prior session). `mfapi.in` DOES exist (`lib/investments/livePrices.ts`: `MFAPI_BASE_URL`, `fetchMfApiLatestAndPrev`); the refresh route merges its dated sessions with NAVAll.txt date-aware to pick the true `prev_close_minor` (`app/api/holdings/refresh/route.ts`).
- Tab aggregate XIRR on `/investments/holdings` (`HoldingsBrowser.tsx`) filters transactions by `asset_class` (NOT `classKeys` instrument-key membership) and reuses `aggregateXirrMinor`, so fully-exited positions are included — matching `AssetClassCards`. Never reintroduce `classKeys` scoping: it silently drops exited stocks.
- Refresh timestamps (`lib/investments/formatRefreshTime.ts`): `en-IN` + pinned `Asia/Kolkata` via `useSyncExternalStore` + localStorage `my_finance_prices_refreshed_at_v1` (server snapshot null → hydration-safe; captions only post-mount).
- Mediclaim categories are ordinary categories; do not special-case them by name.
- Tailwind v4 buttons do NOT get a pointer cursor by default: always add `cursor-pointer` to clickable buttons (house pattern, `LedgerCalendar.tsx`). Toggle/selected states use `aria-pressed` (day-cell buttons); icon buttons use monochrome text glyphs (e.g. `✎`, `‹`, `×`), never emoji, so `hover:text-*` recoloring works.
- `rose-400` is the canonical expense/negative semantic token on owner dark surfaces (`docs/DESIGN_MASTER.md` §1) — do not mix `red-400` and `rose-400` for the same meaning.
- Tax harvester (`lib/investments/taxEngine.ts`): `'nps'` is excluded as both `asset_class` and `portfolio_owner` — NPS never gets a ₹1.25L PAN exemption bar.
- `HarvestCandidate.buyTxnId` and `RealizedGainRow.buyTxnId` are `string` (paise-free ids); React/table keys MUST include `buyTxnId`/`sellTxnId` to prevent same-day FIFO lot collisions.
- Tax `refDate` is set post-mount in client state for hydration safety (never during render); brought-forward STCL/LTCL losses live in `localStorage` under `my_finance_tax_bf_losses_v1` (zero SQL).
- FY 2026-27 uses the leap-safe `+12M` equity holding check (Income-tax Act 2025: s.198 LTCG 12.5% above ₹1.25L/PAN, s.196 STCG 20%); `addMonthsISO` does UTC month arithmetic, never float-day maths.
- There are two schema files (`database/database_schema.sql` and `database-schema.sql`) and two migration folders (`database/migrations` and `supabase/migrations`). Ask the user which is current before editing any of them.
- Only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are used, so security depends on RLS policies. Never weaken or remove RLS policies without asking.
- Baseline `npx tsc --noEmit` is clean; any error after an edit was introduced by the edit.
- Baseline `npm run lint` reports 19 problems (13 errors, 6 warnings), all pre-existing, mostly `react-hooks/set-state-in-effect` plus issues in `components/lite/*` and `lib/csv.ts`. Do not fix them unless asked. After an edit, compare against this baseline and only report problems on lines you changed.