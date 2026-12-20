# Task Plan

## Active phase: CSV Import — Searchable Combobox (CategoryCombobox)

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
