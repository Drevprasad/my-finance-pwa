# Task Plan

## Active phase: Per-Row `⋮` Menu — Part 1 of 3 (portal menu + note + remove)
Status: [~] BUILT (unverified — `npx tsc --noEmit` clean; browser check pending).
Zero new npm packages. `investment_holdings.notes text` assumed present in
Supabase. `/dad`, `/lite`, `WealthTrajectory.tsx`, `FutureSimulator.tsx`, bank
CSV import untouched.

1. [~] `lib/investments/types.ts`: `InvestmentHoldingRow` gains
   `notes?: string | null`. `HoldingsBrowser.tsx` selects `'*'`, so notes are
   fetched automatically (no column-list change needed).
2. [~] New `components/investments/HoldingRowMenu.tsx`: `⋮` trigger
   (`aria-label="Holding actions"`, min-h-10/min-w-10) opening a
   `createPortal(..., document.body)` fixed dropdown positioned via
   `getBoundingClientRect()` (flips upward near the viewport bottom),
   dismissed by outside-click / Escape. Items: Edit/view transactions +
   Add a transaction (hidden while callbacks unwired), Add/edit a note
   (built-in NoteModal: Save/Clear Note/Cancel → updates
   `investment_holdings.notes` by id), Remove (red; built-in RemoveModal:
   counts matching `investment_transactions` rows, unchecked-by-default
   "Also delete N linked transactions", deletes holding by id + optionally
   the linked rows). All modals: dark slate, backdrop + Escape close,
   `focus:ring-2 focus:ring-blue-400/60`. Then `onMutated()`.
   NOTE (VERIFIED deviation): `investment_transactions` has NO symbol column
   (migration 20261220_investment_holdings.sql), so the linked-txn match is
   `portfolio_owner` + (`instrument_key` OR `name`) only.
3. [~] `HoldingsDetailTable.tsx`: narrow right-most action column (`""`
   header, `aria-label="Row actions"`, hidden entirely when `onMutated`
   omitted) rendering `<HoldingRowMenu />` on every flat row and every
   expanded child row; NOT on collapsed grouped parent rows. Subtle `✎` note
   icon (`title={notes}`) beside the holding name / child account label when
   `notes` is non-empty. `HoldingsBrowser.tsx` passes `onMutated={load}`
   (refetches holdings AND transactions).

Gate & stop: `npx tsc --noEmit` ONLY (clean). Part 2 (`HoldingTxnModal`) and
Part 3 (`HoldingTxnsDrawer`) NOT built. HARD STOP until user browser check.

### Per-Row `⋮` menu — Part 2 of 3 (add-a-transaction modal)
Status: [~] BUILT (unverified — `npx tsc --noEmit` clean; lint not run per
tsc-only instruction; no browser check yet).
- [~] `components/investments/HoldingTxnModal.tsx` created (scoped modal, 1
  insert into `investment_transactions` + 1 update of the clicked holding by id,
  `onSaved()` → `load()` in HoldingsBrowser). Zero SQL changes; 'sip'→'buy' and
  'interest'→'dividend' to satisfy the existing txn_type CHECK; no `symbol` write
  (column does not exist); Notes → `external_ref` (no notes column).
- [~] `HoldingsDetailTable.tsx`: optional `onAddTxn` threaded through
  FlatRow / ChildRow / GroupRow into `HoldingRowMenu`.
- [~] `HoldingsBrowser.tsx`: `txnTarget` state, `onAddTxn={setTxnTarget}`,
  modal mount + `load()` refetch of both tables.
- [x] Part 3 of 3: edit/view existing transactions (`HoldingTxnsDrawer`) — STOP.

### Per-Row `⋮` menu — Part 3 of 3 (scoped transaction drawer)
Status: [~] BUILT (unverified — gates pass; no browser check yet).
- [~] `components/investments/HoldingTxnDrawer.tsx` created: right-edge slide-over
  portal (backdrop + Escape close, no `window.confirm`); header = clicked holding
  name, capitalised `portfolio_owner` badge, asset class + folio/symbol subtitle,
  transaction count, `+ Add` (opens `HoldingTxnModal` scoped to that holding), `✕`.
- [~] Scoped list: `investment_transactions` selected by `portfolio_owner`, ordered
  `txn_date` desc, filtered by `matchesHolding` (owner match + `holding_id === h.id`,
  else `instrument_key`, else case-insensitive `name`; there is no `symbol` column).
  Each row shows date ("18 Dec 2024"), type badge, units, price/NAV and amount
  (`formatINR`) with compact inline Edit / Delete.
- [~] Inline edit expands the row (Date, Type, Units, Price/NAV, Amount + Save/Cancel);
  inline delete swaps to Confirm/Cancel. Sign is re-derived from the type
  (`signedMinor`); writes update `investment_transactions` by `id`, then patch the
  clicked `investment_holdings` row by `id` with the DELTA (old contribution removed,
  new one applied) clamped ≥ 0 via `unitContribution` / `costContribution` /
  `patchHolding`; `avg_cost_minor` re-derived only when units move. Both call
  `load()` + `onMutated()` so table, KPIs and XIRR update immediately.
- [~] `HoldingsDetailTable.tsx`: optional `onViewTxns` threaded through
  FlatRow / ChildRow / GroupRow / default export into `HoldingRowMenu`.
- [~] `HoldingsBrowser.tsx`: `drawerTarget` state, `onViewTxns={setDrawerTarget}`,
  drawer mount with `onMutated={load}`.
- [~] `TxnUndoToast.tsx` (NEW): typed `TxnUndoPayload` + fixed bottom-right dark card
  (z-50). Line 1 = Added/Updated/Deleted badge + holdingName + muted owner pill.
  Line 2 = `date · TYPE · units @ ₹price` (units segment dropped when units is 0) +
  bold `Total` via `formatINR`; edits with a changed amount show `prev → new`.
  Undo (`Undoing…` → dismiss) + `✕`; auto-dismiss 10000ms, paused while hovered/undoing.
- [~] Snapshot wiring, zero SQL / zero new packages:
  - `HoldingTxnModal.tsx`: optional `onUndo`; holding `units`/`purchase_cost_minor`/
    `avg_cost_minor` captured pre-write; insert `.select('id').single()`; undo deletes
    that id, restores the snapshot, refetches via `onSaved`.
  - `HoldingTxnDrawer.tsx`: optional `onUndo` + `HoldingSnapshot` + `restoreHolding()`.
    Edit undo restores the row's original fields + holding snapshot.
    Delete undo fetches the full row (`select('*')`) BEFORE deleting and re-inserts it
    (id stripped), then restores the snapshot; both refetch via `onMutated()`.
  - Inline delete-confirm bar now shows `Date · TYPE · Total Value` instead of generic text.
  - `HoldingsBrowser.tsx` lifts `undoToast` state, passes `onUndo={setUndoToast}` to both
    children and mounts the toast (its undo already refetches through `load`).
- Gates: `npx tsc --noEmit` clean; `npm run lint` 19 problems (13 err / 6 warn) =
  baseline, 0 on touched files; `npm run build` OK (14 routes).
- [x] DONE — whole phase incl. the Undo toast. Owner browser check PASSED on
  `/investments/holdings`: per-row `⋮` menu (Edit/view transactions, Add a
  transaction, Add/edit a note, Remove) and the transaction summary + Undo toast
  all behave correctly.

---

## Active phase: Phase 7, Part 7B-2 — NPS Card, Allocation Bar & Holdings Tab
Status: [x] VERIFIED (owner browser check passed on /investments/transactions after hard
refresh — hang cleared; pagination + NPS expense labels clean; temp test user + /tmp/hangtest
deleted). See follow-up section below.

Backend + parser only. **Zero new npm packages** (hand-rolled RFC4180 splitter,
no papaparse). **Additive SQL only** (no table/data/RLS changes; re-run = no-op).
UI components (`AssetClassCards`, `HoldingsBrowser`, `HoldingsDetailTable`,
`HoldingsUpload`) are Part 7B — untouched except minimal `Record<VrAssetClass,
string>` additions needed to keep `tsc` green. Never touch `/dad`, `/lite`,
`WealthTrajectory.tsx`, `FutureSimulator.tsx`, or bank CSV import.

### Scope (Part 7A)
1. [x] Additive migration `supabase/migrations/20261227_add_nps_asset_class.sql`
      — resolves constraint names from `pg_catalog` and re-adds them so
      `asset_class in ('mf','stock','sgb','nps')` on `investment_holdings` and
      `investment_transactions`, and `price_source in ('vr_snapshot','amfi',
      'yahoo','npsnav')`. `txn_type` deliberately NOT widened (billing rows map
      to `'expense'`). Idempotent / no-op on re-run.
2. [x] `lib/investments/types.ts`: `VrAssetClass` gains `'nps'`; optional
      `price_as_of` on `VrHoldingsRow`; optional `pran` on `VrHoldingsStatement`;
      new `NpsSchemeLetter`, `NpsCraTxnType`, `NpsCraRowKind`, `NpsCraSchemeSummary`,
      `NpsCraTxnRow`, `NpsCraStatement`, `NpsHoldingLike`, `NpsSchemePlan`.
3. [x] NPS section parsing in `lib/investments/vrExcelParser.ts`: NPS section
      titles recognised, exported `pranOf()`, `ColMap` gains `schemeId`/`pran`;
      `asset_class: 'nps'`, `instrument_key` = PFRDA Scheme ID uppercase (else
      `nps:<NAME>`), `symbol` = Scheme ID, PRAN stored in `folio` (digits only),
      `price_as_of` = the statement's as-on date for NPS rows only; `fnv1a`
      exported for reuse by the CRA parser. `HoldingsUpload.tsx:312` (the only
      `parseVrFile` consumer) still compiles untouched.
4. [x] New `lib/investments/npsCsvParser.ts` — Protean/NSDL CRA
      "NPS Transaction Statement" `.csv`: `isNpsCraCsv`, `splitCsvLine`
      (RFC4180, quoted commas), `pranOf` (strips the CRA leading apostrophe,
      digits only), `schemeLetterOf`/`schemeIdOf`, `dateMinorOf`; owner/PRAN/as-on
      detection; scheme-wise summary (`scheme_letter`, units, NAV, market value);
      transactions (`By Contribution …` → `'buy'`, `Billing for Q…` → `'expense'`,
      opening/closing balance rows skipped); sign convention = outflow negative;
      `matchNpsHolding` (3-tier: PFRDA scheme code → scheme letter → normalized
      name, PRAN surfaced as `pran_matched`), `planNpsUpdates` (dedup by
      `dedup_hash`: only NEW contributions feed `new_purchase_cost_minor`;
      duplicates reported separately), `pranMatches`, `schemeMatchesTransaction`.
      `detectedOwner` kept RAW (the slug decision belongs to the caller).
5. [x] Live NPS NAV refresh: `fetchNpsLatestNav` + `parseNpsNavJson` +
      `normalizeSchemeName` in `lib/investments/livePrices.ts`
      (`https://npsnav.in/api/latest`, ONE request per refresh), wired into
      `app/api/holdings/refresh/route.ts` — matched on `symbol` (PFRDA Scheme
      Code) then normalized scheme name, writes `price_minor` (NAV decimal →
      paise) + `price_as_of` + `price_source: 'npsnav'`, never downgrades a newer
      snapshot, graceful degradation on upstream failure; SGBs stay `unchanged`
      and in `skipped`; buckets remain disjoint.
6. [x] Smoke-verified the parsers end-to-end with a synthetic CRA statement +
      NAV feed (temporary `tmp/` harness, deleted): PRAN `987654321012`,
      as-on `2026-12-18`, contributions `buy −1000000`/`−2500000` minor,
      billing `expense −12000`, 3-tier matching hit `SM008001`/`SM008002`,
      dedup split 1 duplicate vs 1 new, NAV parse `56.6487` → `5664` minor.

**Status:** `[x] DONE (owner-verified)` — gates passed (`npx tsc --noEmit` exit 0 ·
`npm run lint` 19 problems = baseline 13 err/6 warn, 0 new · `npm run build` OK,
14 routes) and the DB migration `20261227_add_nps_asset_class.sql` has been applied:
remote CHECK constraints now contain `'nps'` and `'npsnav'` (verified read-only).

**Deferred to Part 7B (do NOT start):** add `'nps'` to `CLASSES`
(`AssetClassCards.tsx:19`), `TAB_ORDER` (`HoldingsBrowser.tsx:29`), `CLASS_ORDER`
(`HoldingsTable.tsx:12`), `TAB_ORDER` (`TransactionsBrowser.tsx:17`); wire the
CRA parser into `HoldingsUpload.tsx`; NPS UI in the browsers/detail table.

**Done-when:** migration applied + verified by the user, and Part 7B ships and is
browser-verified. Then `[x] DONE` + commit `Investments: Phase 7A` (owner authorizes).

---

## Previous phase: Phase 6 — Parts 6A + 6B of 2: Heading-Detected Upload Confirmation & Family Portfolio Cards

- **Status:** `[x] DONE (91576d9)` — Parts 6A + 6B browser-verified by the owner,
  plus the zero-cash Bonus/Split parser fix; see `progress.md`. Frontend-only,
  zero SQL changes, zero new packages.

---

## Previous phases
- Phase 5 — Symmetric Family Aggregation & Home Page Cash Isolation:
  `[~] BUILT (unverified)` (Parts 5A + 5B; gates passed; HARD STOP pending owner
  browser check; uncommitted with Phase 6A's changes).
- Import: Excel Statements & Transfer Validation UX — `[x] DONE (a36b195)`.
## Active phase: Phase 7B-1 Part B — .csv UI wiring (HoldingsUpload ONLY)

Scope: `components/investments/HoldingsUpload.tsx` only. 5 focused edit calls.
No SQL, no schema, no new packages, `/dad` and `/lite` untouched.

1. [~] BUILT (unverified) `accept=".xls,.xlsx,.csv"` + helper text naming the
   Protean CRA NPS Transaction Statement (.csv); button label
   `Upload Statements (.xls, .csv)`.
2. [~] BUILT (unverified) `onPick` parses `*.csv` via `isNpsCraCsv` +
   `parseNpsCraCsvText` into `npsList` (`NpsEntry[]`); non-CRA .csv fails clearly.
3. [~] BUILT (unverified) `seedOwnerConfirmation(names)` + `matchOwnerKey` auto-match
   (`DATTPRASAD ASHOKRAO SALUNKE` → `dattprasad`, no duplicate card); mismatch guard
   resolves NPS `detectedOwner` through the same helper; `switchTargetToDetected`
   reuses it; NPS-only uploads are labelled "CRA statement Subscriber Name".
4. [~] BUILT (unverified) `save()` calls `importNpsStatement(db, parsed, owner)` per NPS
   file and appends an "NPS: …" summary part; `hasFiles`/`fileCount` gate the review
   panel, save labels and `needsExplicitConfirm`; cancel clears `npsList`;
   `removeNpsAt` for multi-file removal.
5. [~] BUILT (unverified) concise `NpsPreview` (Subscriber, PRAN, Schemes,
   Transactions, reused `Warnings`); NPS files listed in the review list.

Verification gate: `npx tsc --noEmit` clean; `npm run lint` = 19 problems, none in
`HoldingsUpload.tsx` or `npsImport.ts` (baseline). Browser upload NOT run.

## Phase 7, Part 7B-2 — NPS Card, Allocation Bar & Holdings Tab

1. [x] VERIFIED `AssetClassCards.tsx`: NPS alloc slice + legend as
   `bg-indigo-500`; NPS summary card only when NPS holdings exist (Invested,
   Market Value, Unrealised P&L + %, XIRR or `—`).
2. [x] VERIFIED `HoldingsBrowser.tsx` + `TransactionsBrowser.tsx`:
   `'nps'` appended to `TAB_ORDER`; `?asset=nps` accepted.
3. [x] VERIFIED `HoldingsDetailTable.tsx`: NPS units 2-decimal;
   line 2 shows muted `PRAN <folio_or_account>`; tooltip `PRAN` for NPS.

Verification gate: `npx tsc --noEmit` clean; `npm run lint` = 19 problems, none in
the four touched files; `npm run build` passes. Owner browser check PASSED.
Phase 7 status: `[x] DONE` — committed `Investments: Phase 7` (owner authorized).

## Phase 7 follow-up — Transactions pagination & 'expense' type fix
1. [x] VERIFIED `TransactionsTable.tsx`: page-based pagination
   (50/100/250 per page, Prev/Next, "Showing X–Y of N", page reset on owner/asset/
   type/query change); `TYPE_LABEL` +`expense`, `CLASS_BADGE` +`nps`.
2. [x] VERIFIED `types.ts` +`'expense'`; `vrExcelParser.ts` counts +`expense: 0`;
   `HoldingsUpload.tsx` `TXN_LABEL` +`expense` (9 real NPS billing rows have txn_type='expense').
3. [x] VERIFIED `fetchAll.ts`: `MAX_PAGES = 20` hard loop guard.

Verification gates passed: tsc exit 0; lint 19 problems = baseline, 0 on touched files;
`npm run build` OK. Playwright run against REAL Supabase (seeded temp user, 88 holds /
1,505 txns): no hang reproduced — click path settles ~2.3s, pagination behaviours
(Next, size switch, filter reset, Nps owner single page) all verified; no page errors.
Owner browser check PASSED after hard refresh (hang cleared; pagination + expense labels
look clean). Temp test user `repro-temp@myfinance.com` + seeded rows deleted;
`/tmp/hangtest/` removed.
Status: `[x] DONE` — committed together with Phase 7 (owner authorized).

## Previous phase: Clubbed Holdings — Parts 1 + 2 of 2
Status: [x] DONE (owner browser-verified on /investments/holdings AND /investments/transactions)

Create ONLY `lib/investments/groupHoldings.ts`. Zero SQL/API changes, zero new npm packages.
1. [~] Export `groupHoldings(rows, totalTabMarketValue, options?)`: groups repeated holdings by
      `isin.trim().toUpperCase()` → `symbol.trim().toUpperCase()` → `name.trim().toLowerCase()`.
      `isin` slot also accepts `instrument_key` because `InvestmentHoldingRow` has no `isin`
      column (VERIFIED: types.ts; vrExcelParser.ts:362).
2. [~] Per group returns `GroupedHolding` with `groupKey`, `isGrouped`, `children` sorted by
      current value desc, and rolled-up totals (`units`, `investedMinor`, `avgCostMinor`,
      `currentValueMinor`, `pnlMinor`, `pnlPct`, `portfolioPct`, `ltpMinor`/`priceAsOf` from the
      freshest priced child, `ownerCount`, `xirr`).
3. [~] XIRR: single child passes through its own `xirr`; grouped uses optional
      `computeGroupXirr` callback, else `null` (never averaged).
4. [x] Part 2: wire `components/investments/HoldingsDetailTable.tsx` — grouping wired,
      all groups collapsed by default, chevron/row toggle, indented child rows with
      account labels, family-view owner pills, combined group XIRR (`computeGroupXirr`
      wired in `HoldingsBrowser.tsx`), sortable "% of portfolio" column, top-level-only
      sorting and totals.
5. [x] Simplified Card-Scoped Header Part 2 of 2 — `TransactionsBrowser.tsx`: removed the
      owner button row; InvestmentsSubNav gets owners/onOwnerChange/activeAsset (header:
      `← Overview | Owner ▾` + `[ Holdings (N) | Transactions (N) ]`); owner-scoped
      txnCount; `setAsset` URL sync (`?asset=` rewritten, `?owner=` kept, `scroll: false`);
      asset tab row auto-hidden when the owner has a single class; pagination reset via
      the `${owner}:${activeAsset}` table key. 50/100/250 pagination + NPS expense
      badges untouched.

Verification gates (both parts): `npx tsc --noEmit` clean; `npm run lint` = 19 problems
(13 err / 6 warn) = baseline, 0 on touched files; `npm run build` OK (14 routes).
Owner browser check PASSED on both pages. COMMITTED (hash logged in progress.md).
