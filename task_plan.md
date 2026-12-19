# Task Plan — Dashboard (`/`) dark-mode polish

**Status:** `[x] DONE` — owner browser-verified on `/` (desktop 1280/1440 + mobile 375px);
committed as `Dashboard: Dark-mode contrast, tile alignment, and toolbar parity`.

Guardrails: styling/layout only — no Supabase queries, RPC args (`void_transactions`,
`search_transaction_ids`, `p_ranges`), sort/debounce, CSV import, or SQL/schema/RLS.
Never touch `/dad` or `/lite` (shared `inputCls` untouched). `lib/money.ts` untouched.
Baseline: `npx tsc --noEmit` clean; `npm run lint` = 19 problems (13 errors / 6 warnings).

## Items

### 1. Contrast floor — `[x]`
- `app/page.tsx:38` `qaFieldCls` `placeholder:text-gray-500` → `placeholder:text-gray-400`
  (dashboard-only token; shared `inputCls` untouched).
- `app/page.tsx` "for the selected period and account" caption → `text-slate-400`.
- `app/page.tsx` system-account posting amount tone in `PostingAmounts` → `text-slate-400`
  (still weight-distinct from emerald-400 / red-400).
- `components/AccountCards.tsx` column note ("cost basis, not market value") → `text-slate-400`;
  tile subtitle and card "owed" label → `text-slate-400`; `CardInfo` muted body + usage-bar
  track `bg-gray-700` → `bg-slate-600`.
- Measured: `text-gray-500` = 3.48:1 on `#151d2e` (fails 4.5 floor); `text-slate-400` = 6.57:1.

### 2. Tap targets + toolbar parity with `/reports` — `[x]`
- Kind toggle / search input / sort select / sort-dir button `min-h-8` → `min-h-10`
  (identical to `app/reports/page.tsx:841-878`).
- Quick Entry type toggle `min-h-9` → `min-h-10`.
- Header range pills + prev/next period arrows + "Today" `min-h-9 min-w-9` → `min-h-10 min-w-10`.
- Pill wrappers normalised to `border-gray-700 bg-gray-900 p-0.5` (Reports' raised surface).

### 3. Account tile height alignment (per owner's tweak) — `[x]`
- Per-column container `flex flex-col gap-3` → `grid grid-cols-1 gap-3` so tiles in one row
  share a single height (no tall global `min-height`).
- Tile itself → `flex h-full min-w-0 flex-col justify-between …`: shorter bank/cash tiles spread
  their content instead of leaving a blank gap; `p-4`, `tabular`, `text-xl font-bold` unchanged.

### 4. Empty/loading state copy & colour — `[x]`
- The three `p-8 text-center text-sm text-gray-500` states → `text-slate-400`, matching the
  `app/reports/page.tsx:888, 890` convention.
- "No transactions in <period>" branch keeps its `View previous period →` button unchanged.
- Search `placeholder-gray-500` → `placeholder:text-gray-400`.

## Verification
| Check | Result |
|-------|--------|
| `npx tsc --noEmit` | clean |
| `npm run lint` | 19 problems (13 errors, 6 warnings) — exact baseline, 0 new |
| `npm run build` | succeeded; all 8 routes static |
| `git diff --stat` | 2 files, +27/−24 (`app/page.tsx`, `components/AccountCards.tsx`) |

## Done-when — satisfied
- Owner browser check on `/` PASSED (desktop 1280/1440 + mobile 375px): tile row alignment,
  40px toolbar/header parity with `/reports`, contrast, and `tabular` ₹ amounts all confirmed.
- Marked `[x] DONE` and committed `Dashboard: Dark-mode contrast, tile alignment, and toolbar parity`.
  Commit hash recorded in `progress.md`.

## Process rules
- One small change at a time; after each, `npx tsc --noEmit`; UI changes also `npm run lint`.
- Never touch `/dad` or `/lite`; no schema/SQL/RLS changes.
- HARD STOP before commit: only the owner authorizes `[x] DONE` and the commit.
