# My Finance — Design Master (Dark-mode owner pages)

Generated with the `ui-ux-pro-max` skill (Dark Mode / OLED style, Enterprise Gateway
pattern) and validated against the actual `app/globals.css` + reports components.
Scope: owner pages only (`/`, `/reports`, `/settings`, `/login`). Never applies inside
`.lite-light` (`/lite`, `/dad`) — the slate palette remap inverts there.

## 1. Palette (tokens already live in `app/globals.css` — reuse, don't invent)

| Role | Value | Source / token |
|---|---|---|
| Canvas (page bg) | `#111827` | body background |
| Panel (card) | `#151d2e` | `.surface-panel` (border `rgba(148,163,184,.22)`, radius 1rem) |
| Panel hover | elevated shadow | `.surface-panel-interactive` |
| Muted text | slate-400/gray-400 | secondary labels, axis ticks |
| Primary text | gray-100/white | values, headings |
| Income / positive | emerald-400 | semantic |
| Expense / negative | rose-400 | semantic |
| Warning / projected | amber-400 | semantic |
| Info / active focus | blue-400 (ring-2) | selection, active KPI |
| Chart line — liquid/net | existing `COLORS` constants per chart | keep |
| Chart axis tick | `#94a3b8` (up from `#9ca3af` only where contrast fails) | chart legibility |
| Chart cursor | `#475569` | hover crosshair |

Rules: no new hex values without checking them here first; ₹ prefix comes from
`formatINR`/`formatINRCompact` (`lib/money.ts`) — never hand-format currency.
All numeric output uses the `.tabular` utility (tabular-nums).

## 2. Typography

- Family: Geist Sans (exposed as `--font-geist-sans`); Geist Mono (`--font-mono`) for
  raw IDs/codes only.
- Hierarchy: page title `text-xl/2xl semibold`; section heading `text-sm sm:text-base
  font-semibold text-gray-100`; KPI label `text-xs text-gray-400`; KPI value
  `text-lg sm:text-xl font-bold tabular`; meta/caption `text-xs` `text-gray-500` →
  upgrade to `text-slate-400` where contrast < 4.5:1.
- Contrast floor: 4.5:1 for all text on `#151d2e` (WCAG AA). gray-500 on the dark
  panel is ~3.7:1 — reserve gray-500 for de-emphasized captions only.

## 3. Semantic status (never color alone)

- Trend deltas keep the existing `▲ / ▼` glyphs (PeriodKpiRow) — already correct.
- Charts that encode meaning by color must pair it with a text label or dash
  pattern (SpendingPace already does: solid = actual, dashed = pace/projected).
- Badges use `rounded-full` chips + uppercase micro-labels (existing pattern in
  FutureSimulator).

## 4. Layout & density (desktop full-width; owner has no phone lite view)

- Shell: `AppShell wide contentWidth="max-w-[1440px] 2xl:max-w-[1920px]"` — keep.
- KPI grid: `grid-cols-2 lg:grid-cols-4` — keep. Cards: `rounded-xl border
  border-slate-700/80 border-l-2 accent bg-slate-900/80 px-4 py-3`.
- Chart panels: `surface-panel p-5`, chart height ≥ 240px, axis labels ≥ 11px.
- Filter bar: compact chip rows, `min-h-10` touch targets ≥ 44px on mobile rows,
  single-line truncate + title tooltips on overflow.
- Tables/lists: `text-xs` density rows OK on desktop; hover row highlight only.

## 5. Interactive & motion

- `cursor-pointer` on all clickables (existing `btn` primitive).
- Transitions 150–300ms, neutralized under `prefers-reduced-motion` (already
  global in globals.css).
- Focus: `focus:outline-none focus:ring-2 ring-blue-400/60` (existing active-KPI
  pattern) — visible focus everywhere, keyboard-operable segmented controls
  (role="group" + aria-pressed, already the house pattern).
- Loading: `animate-pulse` skeletons sized to final layout (already present in
  SpendingPace/WealthTrajectory/FutureSimulator) — do not add spinners.
- Empty states: short one-line gray-400 sentence + no dead controls.

## 6. Anti-patterns (from the skill + this codebase)

- No gradients on owner surfaces; no glow text-shadow.
- Don't recolor via new hex — reuse slate/emerald/red/amber/blue ramps.
- Never edit `.lite-light` rules in `app/globals.css`.
- Inputs stay ≥ 16px (iOS zoom guard, enforced globally).

## 7. Pre-delivery checklist

- [ ] Text ≥ 4.5:1 on `#151d2e`
- [ ] Status meaning paired with glyph/text, not color alone
- [ ] `tabular` on every number
- [ ] Keyboard focus rings visible
- [ ] `npx tsc --noEmit` clean, `npm run lint` ≤ 19 baseline problems
- [ ] `npm run build` succeeds
- [ ] Browser review on desktop widths before commit