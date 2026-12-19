# Task Plan

## Active phase: `/investments` visual polish (WealthTrajectory + FutureSimulator)

**Scope:** Styling/layout only in `components/reports/WealthTrajectory.tsx` and
`components/reports/FutureSimulator.tsx`. Zero changes to Supabase queries, RPCs,
projection math, or SQL. `/dad` and `/lite` untouched. `/reports` charts skipped (D1).

**Decisions locked by user:**
- D1: Skip `/reports` — strictly `/investments` only.
- D2: Tooltip slate-ramp swap (`border-gray-700 bg-gray-800` → `border-slate-600 bg-slate-800`).

**Checklist:**
- [x] Contrast pass: `text-gray-500` → `text-slate-400` (WT :138/:169/:188/:245/:251/:259;
  FS :81/:231/:278/:305/:355); `text-gray-600` → `text-slate-400` + `text-[10px]`→`text-[11px]`
  (FS slider min/max labels, :103/:275).
- [x] Recharts unification: axis `stroke` `#9ca3af` → `#94a3b8` (WT X/Y axes; FS X/Y axes).
  Cursors already `#475569` — untouched.
- [x] Tooltip swap: `border-slate-600 bg-slate-800` in both components (TrajTooltip, SimTooltip).
- [x] Controls: `min-h-10` on Range/Horizon/Nominal-Real segmented buttons + `focus:ring-2
  ring-blue-400/60` focus rings; `min-h-10` on both sliders (SeedRow + monthly savings) and
  the monthly-savings number input. 16px font already enforced globally (globals.css `input`
  rule) — no font change needed.
- [x] Empty/loading: WT empty-state copy → `text-slate-400`; skeletons (`animate-pulse`) and
  `text-red-400` error states kept as-is.

**Verification gate:**
- `npx tsc --noEmit` → clean (TSC_OK).
- `npm run lint` → 19 problems (13 errors, 6 warnings) = exact baseline, 0 new issues.
- `npm run build` → succeeded, all routes prerendered.

**Status:** `[x] DONE` — owner browser-verified on desktop + mobile (375px): contrast, slider
labels, slate tooltips, axis ticks, and 40px controls confirmed good, no overflow.
Committing as `Investments: visual polish — contrast, chart parity, touch targets`.

---

## Prior phase: Dashboard (`/`) dark-mode polish — DONE (committed)
`Dashboard: Dark-mode contrast, tile alignment, and toolbar parity` — user browser-verified.