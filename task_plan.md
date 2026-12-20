# Task Plan

## Active phase: Phase 6 — Parts 6A + 6B of 2: Heading-Detected Upload Confirmation & Family Portfolio Cards

Frontend-only. Zero SQL/schema changes, zero new npm packages.
Files: `components/investments/HoldingsUpload.tsx` (Part 6A, done) and
`components/investments/FamilyAccountCards.tsx` + `PortfolioSection.tsx`
(Part 6B, done).

### Scope (Part 6A)
1. [x] Backward-compatible controlled props on `HoldingsUpload`: keep the
      uncontrolled trigger button working as-is; add optional
      `existingOwners`, `externalOpen`, `externalTargetOwner`,
      `onExternalClose`, `onImportSuccess`.
2. [x] Parse-heading-first confirmation UI: show `Detected "<DetectedOwner>"
      from file heading`; let the user confirm the target portfolio —
      existing portfolio pick from `existingOwners` (case-insensitive
      auto-match) OR "Create new portfolio" with an editable input pre-filled
      from `detectedOwner` (normalized like the parser).
3. [x] Mismatch Guard: amber banner
      `File heading says '<DetectedOwner>', but you clicked Upload on
      '<TargetOwner>'.` + 1-click `Switch target to <DetectedOwner>`
      (manual override still allowed); amber warning when a Holdings and a
      Transactions file are selected together with disagreeing headings, and
      import is blocked until an explicit portfolio is confirmed.
4. [x] Write with the confirmed owner: statements re-keyed to
      `confirmedOwner`, re-diffed against that owner so `dedup_hash` /
      conflict keys land correctly; `onImportSuccess?.(confirmedOwner)` on
      completion; `onExternalClose` on save/cancel.

**Guardrails:** edit ONLY `HoldingsUpload.tsx` (+ planning files); never touch
`/dad`, `/lite`, `WealthTrajectory.tsx`, `FutureSimulator.tsx`, bank CSV import;
DESIGN_MASTER (`min-h-10`, `focus:ring-2 focus:ring-blue-400/60`, `.tabular`,
slate-400 captions, never colour-alone).

### Scope (Part 6B)
5. [x] New `components/investments/FamilyAccountCards.tsx`: responsive card grid
      — combined `Family` card (when `owners.length > 1`), one card per
      `portfolio_owner` (name via `ownerLabel`, active highlight
      `border-blue-500/70 bg-blue-500/5`, Market Value `.tabular`, Unrealised
      P&L % pill, XIRR p.a., compact `Holdings · 20 Dec · History · 612 txns`
      sync line, per-card `Upload .xls` with `e.stopPropagation()`), plus a
      dashed `+ Add Portfolio` card (`border-dashed border-slate-700
      hover:border-slate-500`).
6. [x] Wired into `components/investments/PortfolioSection.tsx`: cards render
      below `InvestmentsSubNav`; the plain `PortfolioSwitcher` row is removed
      from Overview (it stays on /holdings and /transactions); the single
      `HoldingsUpload` instance is driven by `existingOwners`, `externalOpen`,
      `externalTargetOwner`, `onExternalClose`, `onImportSuccess`; a
      "+ Add Portfolio" import auto-selects the newly confirmed owner.

**Status:** `[x] DONE` — Parts 6A + 6B browser-verified by the owner (Family
Portfolio Cards, heading-detected upload confirmation, mismatch guard) plus the
zero-cash Bonus/Split parser fix; see `progress.md`.

- Gates: `npx tsc --noEmit` exit 0 · `npm run lint` 19 problems (13 err /
  6 warn = baseline, 0 new; no FamilyAccountCards/PortfolioSection entries) ·
  `npm run build` OK, 14 routes.
- Owner browser check PASSED: Family Portfolio Cards render and switch scope,
  heading-detected upload confirmation works, the mismatch guard (amber +
  Switch, blocked import) works, and the zero-cash Bonus/Split parser fix is
  confirmed. → `[x] DONE`.

**Done-when:** gates pass, owner browser-verifies the confirmation flow and the
portfolio card grid, then mark `[x] DONE` and commit (owner authorizes).

---

## Previous phase: Phase 5 — Symmetric Family Aggregation & Home Page Cash Isolation
- **Status:** `[~] BUILT (unverified)` — Parts 5A + 5B complete; gates passed
  (tsc 0, lint 19 = baseline, build OK); HARD STOP pending owner browser check.
  Uncommitted in the working tree along with Phase 6A's changes.

## Import: Excel Statements & Transfer Validation UX
- **Status:** `[x] DONE (a36b195)` (see `ROADMAP.md` / `progress.md`).