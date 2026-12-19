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