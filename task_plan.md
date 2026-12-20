# Task Plan

## Active phase: Import Reference Panel + account-first idle flow — `/import`

**Scope:** UI/layout only. `components/csv-import/ImportReferencePanel.tsx` (new),
`components/CsvImport.tsx` idle branch, delete `ImportSummaryCard.tsx`.
Zero changes to parsing, dedup, overlap math, commit logic, Supabase query shapes,
SQL/RPCs. `/dad`, `/lite` untouched; staging branch byte-identical.

**User decisions (2026-12-16):**
1. DROP the Recent Imports (`import_batches`) block — never populated (F52).
2. Clicking a freshness card sets BOTH preview selection and target `accountId`.
3. Exclude `kind='opening'` from freshness dates and the records list.
4. (this session) Remove the standalone centered upload card; account-first
   master-detail: panel grid at the top, click reveals inline `Import CSV / Excel`
   action on the active card + compact dropzone strip atop the right panel;
   single hidden file input owned by CsvImport.tsx; delete ImportSummaryCard.tsx.

**Checklist:**
- [x] `components/csv-import/ImportReferencePanel.tsx`: freshness cards (balance
  `formatINR` + `tabular`, last non-voided non-opening txn date + age, amber >14d,
  `aria-pressed` + blue ring); active card shows inline `Import CSV / Excel` button
  (`btn('primary')`) + drop-on-card drag-and-drop (emerald drag highlight, non-nested
  buttons in a wrapper div); right panel = compact dashed dropzone strip
  (`Import statement into <name>` + Choose File + drag-over highlight + 1-line
  auto-extract/GPay-PDF tip) above the read-only 7-row records table
  (`txn_date desc, created_at desc`, aliased inner filter + full postings embed,
  `Transfer` fallback, Category `hidden sm:table-cell`); skeletons; `useToday()`.
- [x] `components/CsvImport.tsx`: idle branch = result banner + error Banner +
  failed-rows panel + panel grid at top (no centered card); single hidden
  `<input ref={fileInputRef}>` (`sr-only`, same accept list) → `onFile`;
  `onChooseFile`/`onFileSelect` passed to the panel; staging branch untouched.
- [x] Delete `components/csv-import/ImportSummaryCard.tsx` (zero remaining refs).

**Verification gate:**
- `npx tsc --noEmit` → clean.
- `npm run lint` → 19 problems (13 errors, 6 warnings) — identical baseline, 0 new.
- `npm run build` → succeeded (9 static routes).

**Status:** `[x] DONE` — owner browser verification PASSED (desktop + mobile: idle
`/import` account-first flow, drag-and-drop, staging mode, nav order). Committed
with `Import: Reorder nav, polish workspace, and add account-first reference flow`.

---

## Prior phase: Nav reorder + /import visual uplift

**Scope:** UI / layout / styling + nav order only. Zero changes to CSV
parsing, deduplication, overlap math, reconciliation logic, Supabase queries,
or SQL/RPCs. `app/dad/`, `app/lite/`, `lib/*` untouched.

**User decisions:**
- Nav order (desktop sidebar + mobile bottom nav): Home → Import → Reports →
  Investments → Dad → Settings; keep all 6 items in the bottom nav with
  compact padding (no wrap at 375px); do not hide Dad.
- Preserve: Payee hover tooltip, CategoryCombobox, touchedInReview green ✓,
  HealthPill drawer toggle — identical behaviour.

**Checklist:**
- [x] `components/AppShell.tsx`: `WIDE_TABS` reordered to Home → Import →
  Reports → Investments → Dad → Settings (`BASE_TABS`/`TABS` untouched);
  bottom-nav labels `text-[10px] sm:text-[11px] whitespace-nowrap` +
  `min-w-0 flex-1` for 6-item fit.
- [x] `components/csv-import/ImportSummaryCard.tsx`: dropzone `p-8`,
  clearer idle/dragging states (drag → "Release to stage the statement"),
  `min-h-10` Choose File button, tips consolidated into one caption.
- [x] `components/csv-import/StagingToolbar.tsx`: all controls `min-h-10` +
  `focus:ring-2 focus:ring-blue-400/60` (matches /reports); long info pills
  `inline-block max-w-[22rem] truncate` with existing title tooltips.
- [x] `components/csv-import/StagingSummaryBar.tsx`: KPI layout (label over
  `tabular` value) for Opening / Effective Opening / New Net / Net / Closing
  Bal; calibrate label `min-h-10`. Logic/props unchanged.
- [x] `components/csv-import/StagingBanners.tsx`: cross-check + deleted-record
  banners merged into one compact Reconciliation strip (conditions and copy
  unchanged); error + confirm-gate banners untouched.
- [x] `components/csv-import/StagingRowTable.tsx`: Payee `w-56`→`w-64`;
  remarks `max-w-md` cap removed (keeps truncate + title tooltip);
  `border-l` hairline before Amount th/td; Restore/note/✕ buttons `min-h-8`.
- [x] `components/csv-import/HealthPill.tsx`: `min-h-8` + focus ring; tones
  and aria-expanded unchanged.
- [x] `components/CsvImport.tsx`: sticky top bar tightened (py-2.5, shadow-sm,
  truncating meta); sticky bottom bar split — prominent "N transaction(s) to
  import" line + muted tabular balance caption. All handlers unchanged.

**Verification gate:**
- `npx tsc --noEmit` → clean.
- `npm run lint` → 19 problems (13 errors, 6 warnings) — ≤ 19, 0 new issues on
  changed lines (CsvImport warnings at line 1408 are pre-existing).
- `npm run build` → succeeded (9 routes prerendered).

**Status:** `[x] DONE` — owner browser verification PASSED (desktop + mobile:
idle `/import` account-first flow, drag-and-drop, staging mode, nav order).
Committed together with the ImportReferencePanel phase.

---

## Prior phase: CSV Import — Searchable Combobox (CategoryCombobox)

**Scope:** Frontend UI only. New `components/CategoryCombobox.tsx` + wiring in
`components/csv-import/StagingRowTable.tsx`. Zero changes to Supabase queries,
RPCs, CSV matching/import logic, or SQL. `CsvImport.tsx`, `app/page.tsx`
(Quick Entry), `EditTxnModal.tsx`, `lib/csv.ts`, `/dad`, `/lite` untouched.
Zero new npm dependencies (pure React + Tailwind + createPortal).

**Decisions locked by user:**
- Scope: CSV Import only this pass.
- `allowClear` default false; no synthetic "Uncategorised — none" on CSV (DB has
  a real Uncategorised category — avoid duplicates). `value === null` → muted
  "Select category…" placeholder.
- Hard-close popover on window/table-container scroll; scrolling inside the
  popover's own option list does NOT close it.
- `highlightedIndex = 0` on every query change → typing + Enter selects top match.
- Popover `z-[70]` (above the z-[60] CSV modal); width
  `Math.max(triggerRect.width, 220)` so long names never wrap.

**DESIGN_MASTER compliance:** bg-slate-800 popover / border-slate-600 /
text-slate-100 + slate-400 muted; focus:ring-2 ring-blue-400/60 on trigger and
search input; min-h-10 trigger + option rows; "No matching category" slate-400
empty state; auto-flip upward near viewport bottom; keyboard nav
(ArrowDown/Up + scroll-into-view, Enter, Esc/Tab restore focus); prefix-first
ranking then substring.

**Checklist:**
- [x] `components/CategoryCombobox.tsx` created (trigger, portal popover,
  search + ranking, keyboard nav, scroll/outside close, empty state).
- [x] `components/csv-import/StagingRowTable.tsx`: category `<select>`
  replaced by `<CategoryCombobox>` (same `onUpdateRowCategory(uid, id)`
  contract; transfer select + refs untouched; grouped-mode propagation via
  `updateRowCategory` rule_key logic unchanged).

**Verification gate:**
- `npx tsc --noEmit` → clean.
- `npm run lint` → 19 problems (13 errors, 6 warnings) — 0 in changed files,
  0 new issues.
- `npm run build` → succeeded, all routes prerendered.

**Status:** `[x] DONE` — owner browser verification PASSED on CSV Import
(live filtering, type + Enter, bottom-row upward flip, scroll behavior, bulk
propagation, mobile fit); committed `Components: searchable category combobox
for CSV Import`.

---

## Prior phase: `/investments` visual polish — DONE (committed)
Contrast/recharts/tooltip/controls polish across WealthTrajectory +
FutureSimulator; owner browser-verified.

## Prior phases: Reports Phase 1a–2b, Phase 3–4, UI-1…UI-4 — DONE (committed)
See ROADMAP.md and git log.
---

## Phase: `/import` workspace restructure — DONE (committed)

Promote the CSV import into a dedicated `/import` exception-first workspace
per docs/DESIGN_MASTER.md. UI + routing only; no changes to RPCs, SQL/RLS,
lib/csv.ts, lib/gpayPdf.ts, lib/csvImportMatch.ts, lib/csvImportRowStatus.ts,
lib/csvImportMemory.ts. `/dad` nav byte-identical; `/lite` untouched.

**Checklist:**
- [x] `components/AppShell.tsx`: IMPORT_TAB added to `WIDE_TABS` only
  (`BASE_TABS`/`TABS` untouched → `/dad` unchanged).
- [x] `components/csv-import/types.ts`: `TriageTab` type + `ViewRow._needsReview`
  and `ViewRow._uncategorised` flags.
- [x] `components/csv-import/HealthPill.tsx` (new): clickable status pill
  (good/warn/bad tones, aria-expanded, truncating label, chevron).
- [x] `components/csv-import/ImportSummaryCard.tsx`: drag-and-drop dropzone
  (local `dragging` state), GPay-PDF tip.
- [x] `components/csv-import/StagingToolbar.tsx` rewritten: triage tabs
  (Needs Review / New / Merchants / All) with counts, overlap + deleted +
  unresolved-transfer toggle chips, search input, file-level actions
  (Enrich with GPay PDF, Download Cleaned CSV).
- [x] `components/csv-import/StagingRowTable.tsx`: row accents (overlap dim,
  deleted rose, transfer/needs-review blue, uncategorised amber); narration
  1-line truncate + title tooltip.
- [x] `components/CsvImport.tsx`: createPortal modal removed → inline
  workspace; derived `viewMode` from `tab`; triage predicates
  (uncategorised / needs-review incl. transfer counterpart); auto-tab on file
  load; health memos + HealthPill + expandable health drawer (auto/open/closed);
  sticky top bar (target account + Change file + health pill) and sticky bottom
  bar (commit count, net change, opening→closing, Reset, Import N Transactions);
  post-import success banner (View on Dashboard → / Import another file);
  beforeunload unsaved-work guard replaces global Escape handler.
- [x] `app/import/page.tsx` (new): 'use client', AppShell wide, dynamic
  `<CsvImport />` (no bootstrap queries; CsvImport self-loads metadata).
- [x] `app/page.tsx`: `<details>` "Import bank CSV" replaced by a
  `<Link href="/import">` button; `importOpened` state and dynamic import removed.

**Verification gate:**
- `npx tsc --noEmit` → clean.
- `npm run lint` → 19 problems (13 errors, 6 warnings), identical to baseline,
  0 new issues on changed lines.
- `npm run build` → succeeded; `/import` prerendered statically (10 routes).

**Status:** `[x] DONE` — owner browser verification PASSED (desktop + mobile,
full width, New default tab, green ✓, SVG pencil, ✓ Balanced pill, Effective
Opening → Closing + New Net bottom bar).

### Browser round 1 fixes (all frontend-only) — DONE
- [x] `/import` full-width: `contentWidth="w-full"` (staging table uses full
  viewport; AppShell `wide` + px-6 padding kept).
- [x] Rows don't vanish on categorise: file load defaults to New tab; Needs
  Review stays a clickable amber tab; `touchedInReview` keeps just-resolved
  rows visible with a green ✓ until tab switch / reset.
- [x] Actions column broken icon: 📝 emoji → inline SVG pencil (both note
  buttons in StagingRowTable.tsx).
- [x] Health pill: `verified === true` → good, label `✓ Balanced · Closing …`;
  bottom bar shows Effective Opening → Closing + New Net when overlaps exist.
- [x] Gates re-run: tsc clean, lint 19 (baseline, 0 new), build succeeded.
