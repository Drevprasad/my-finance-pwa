## Project
- My Finance: a personal-finance / portfolio-tracker PWA — installable (`public/manifest.json`), phone-first, single user, Supabase-backed.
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
- `components/` — widgets: `AccountCards`, `EditTxnModal`, `DeleteAccountDialog`, `CashflowCharts`, `CategoryTrend`, `InvestmentsPanel`, `ReportFilters`, `AppShell`, `AuthGate`; `components/lite/` — `LiteDashboardLive`, `LiteControls`, `LiteCharts`.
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

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Experimental Mode Rules (Dad Sharing)
- DO NOT modify, rename, or delete ANY existing files in the repository.
- Only create NEW files under `lib/lite/`, `components/lite/`, `app/lite/`, and `app/dad/`.
- Reuse existing UI primitives from `@/components/ui` and the client from `@/lib/supabase` (read-only).
- Money is always stored and passed as integer paise in `*_minor` columns.
- Run `npx tsc --noEmit` after creating files to verify no build errors.

## Gotchas
- `components/CsvImport.tsx` is very large (~1290 lines): grep first, then read by line range — never whole.
  - `amount_minor` is signed paise: negative = expense (kind falls back to `amount_minor < 0`).
  - `groupedMerchants` useMemo keys groups by `(rule_key || payee || narration).toUpperCase() + '|' + kind`, so editing a payee (`updateRowPayee`) can re-key a group.
  - Commit (`commitImport` → `db.rpc('import_statement')`) and Download Cleaned CSV (`downloadCleanedCsv` → `buildCleanedTemplateCsv`) each use their own code path over `stagedRows` as-is, not the grouped view.
- There are two schema files (`database/database_schema.sql` and `database-schema.sql`) and two migration folders (`database/migrations` and `supabase/migrations`). Ask the user which is current before editing any of them.
- Only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are used, so security depends on RLS policies. Never weaken or remove RLS policies without asking.
- Baseline `npx tsc --noEmit` is clean; any error after an edit was introduced by the edit.
- Baseline `npm run lint` reports 23 problems (18 errors, 5 warnings), all pre-existing, mostly `react-hooks/set-state-in-effect` plus issues in `components/lite/*` and `lib/csv.ts`. Do not fix them unless asked. After an edit, compare against this baseline and only report problems on lines you changed.