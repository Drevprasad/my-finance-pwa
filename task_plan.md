# Task Plan

## Active phase: FutureSimulator 2-mode wealth projection overhaul (frontend-only)

Replace the single compounding line in `components/reports/FutureSimulator.tsx`
with a 2-mode chart (Wealth Anatomy stacked area + Scenario Cone fan), live
Milestone ETAs, and 10Y/15Y horizons (default 10Y).

**Guardrails:**
- Zero SQL/schema/API-route changes; zero new npm packages.
- Preserve baseline toggle, Nominal/Real toggle, sliders, seeds.
- NEVER touch `/dad`, `/lite`, `WealthTrajectory.tsx`, CSV import logic.
- DESIGN_MASTER: `min-h-10`, `focus:ring-2 ring-blue-400/60`, `.tabular`,
  `formatINR`/`formatINRCompact`, slate-400 captions, never colour-alone.
- Gates: `npx tsc --noEmit` clean; `npm run lint` ≤ 19 baseline (13 err / 6 warn),
  0 new; `npm run build` OK. HARD STOP before commit for owner browser check.

**Status:** `[x] DONE (browser-verified by owner)`

- [x] Horizons 1Y/3Y/5Y/10Y/15Y, default 10Y.
- [x] 2-mode segmented switcher (aria-pressed, min-h-10, focus ring) in chart header.
- [x] Mode A Wealth Anatomy: stacked areas — Starting corpus (#64748b) /
  Your SIPs (#3b82f6) / Compounding gains (#10b981, clamped ≥ 0), respects
  Nominal/Real; hover tooltip with date + total + 3-part breakdown + gains %;
  4-part summary strip; emerald inflection callout when gains overtake SIPs.
- [x] Mode B Scenario Cone: Bear max(2, r−4)% dashed slate / Base r% bold blue /
  Bull (r+3)% dashed emerald; translucent cone band via recharts range Area
  (dataKey tuple — VERIFIED supported, Area.d.ts:101-105); hover tooltip with
  all 3 values; end-of-horizon 3-column range strip.
- [x] Milestone ETAs (both modes): next 3 milestones strictly above starting
  corpus from [₹15L…₹10Cr]; exact crossing month/year under base case
  (live-updating); `> {horizon}Y` beyond horizon; pill strip + dashed
  ReferenceLines for milestones inside the visible Y range.
- [x] Polish: compact controls, no horizontal overflow; formula caption updated.

**Done-when:** gates pass above + owner browser check on /investments, then
mark `[x] DONE` and commit (owner authorizes).