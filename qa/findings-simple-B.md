# Batch B findings — S021–S035 (editing & table ops)

## Method

`qa/simple-B/batchB.test.ts` drives the **real** state machinery, not a mock:
`projectReducer`, `changedDataSheetIds` + `markDependentsStale`,
`createRecomputeQueue`, `createHistoryManager`, `buildAnalysisRequest` /
`buildRefreshRequest` / `parseClipboard`, and
`serializeProject` / `parseProject`. The harness mirrors `App.tsx`
(`dispatchTracked`, `handleDataTransition`, `restoreSnapshot`, queue hooks,
and the `runtimeForLoadedProject` stale-recovery copy). Only the R process is
faked: `fakeOutput(request)` computes deterministic output from the real
request params. Result sheets are created through the same enrichment path as
`App.onAnalysisCreated` (`analysisSourceFor` then `inferAnalysisSource`).

Final run: **49/49 tests pass** (`npx vitest run qa/simple-B/batchB.test.ts`).

## Verdict summary

| ID | Verdict | One-line result |
|---|---|---|
| S021 | **FIXED** | Typing into a live-linked derived cell no longer silently reverts; the edited column is unlinked and keeps the value. |
| S022 | PASS | Source edit recomputes derived values synchronously, marks results stale, refreshes; superseded revisions are discarded. |
| S023 | PASS | `log10(0)` / `log10(negative)` become `null`, never `NaN`/`±Infinity`; stable across persistence. |
| S024 | PASS | Constant/single-value z-score yields all `null`; recovers as soon as variance exists. |
| S025 | PASS | Chained `ln(log10(x))` links and values propagate and round-trip. |
| S026 | PASS | "Remove live link" freezes values; unlink persists as absent `derived_from`. |
| S027 | PASS | Deleting a source keeps the materialized derived values; dangling link is surfaced as "missing source column"; results on a deleted derived column fail informatively. |
| S028 | PASS | Added rows (blank or filled) refresh results; derived columns grow with the source. |
| S029 | PASS | Zero-row refresh errors informatively while the last good output stays visible; recovery and undo work. |
| S030 | PASS | References are id-based; rename triggers exactly one harmless identical-params refresh; same-title rename is a true no-op. |
| S031 | PASS | Paste expands rows/columns with correct titles/kinds; one documented caveat for pasting onto a live-linked column. |
| S032 | PASS | One paste = one undo step; two pastes = two undo steps. |
| S033 | PASS | Superseded in-flight runs are discarded; `applyOutput` never enters history; redo survives a recompute landing. |
| S034 | PASS | Duplicated Results sheet is an independent live view bound to the same table; both refresh. |
| S035 | PASS | Moves stay inside a type group; no stale/recompute; order and bindings survive persistence. |

## S021 — text typed into a numeric Y column — FIXED

**Bug.** `data/setCell` wrote the typed value and then called
`recomputeDerivedColumns`. If the target column was live-linked, the recompute
re-derived the whole column from the untouched source, so the typed value was
silently discarded (the grid showed the old derived number again). The grid
renders every cell, including derived ones, as an editable `CellInput`, so this
was user-facing data loss with no error.

**Fix** (`src/state/projectReducer.ts`, `data/setCell`, lines ~520–542): when
the edited column has `derivedFrom` and the committed value actually differs
from the current derived cell, delete `derivedFrom` on that column only, then
run the normal recompute. This mirrors the existing "Remove live link" action:
the entered value is an explicit override. Downstream derived columns still
recompute from the edited column, and committing the unchanged value leaves the
link intact (no surprise unlink on a no-op edit).

**Evidence.**
- Regression test `FIXED: editing a live-linked derived cell keeps the typed
  value instead of silently reverting`: before the fix it failed with
  `expected [ +0, 1, 2 ] to deeply equal [ 5, 1, 2 ]`; after the fix the
  column is `[5, 1, 2]` with `derivedFrom === undefined`, and later source
  edits move only the source.
- `unlinks only the edited column: a downstream derived chain still
  recomputes`: `x=[1,10,100] -> log10 B -> ln C`, edit `B[0]=5` gives
  `B=[5,1,2]` (unlinked) and `C=[ln5,0,ln2]` (still linked to B).
- `committing the unchanged derived value keeps the live link`.
- Text entry into a plain numeric Y column is unchanged: stored verbatim,
  `parseCellInput("wait") === "wait"`, the request builder excludes it with a
  "non-numeric" warning, and the refresh recomputes around it (`[5,6]`).

## S022 — source edit → derived recompute → stale results → refresh — PASS

- `recomputes the derived column synchronously...`: `x=[1,10,100]`,
  `log10` derived `[0,1,2]`; editing `x[1]=1000` immediately yields `[0,3,2]`,
  runtime `r1` becomes `{stale:true, revision:1, running:true}` while the old
  output `{n:3,mean:1}` stays visible; after `settle()` the request is
  `values:[0,3,2]`, output `{n:3,mean:5/3}`, and `source.dataHash` equals
  `dataSheetHash(currentTable)`.
- `a refresh started for an older revision is discarded...`: two rapid edits
  produce runs `[1,2]`; only revision 2 is applied
  (`values:[log10(5),1,4]`, runtime `revision:2, stale:false`).
- `undo restores the pre-edit snapshot...`: undo returns the exact prior
  project and the refresh re-lands the old params/output.

## S023 — derived log10 with 0s and negatives — PASS

`[0,-4,8,1]` → `[null,null,log10(8),0]`; every value is `null` or a finite
number (no `NaN`/`±Infinity`), so JSON persistence cannot silently turn a
non-finite number into `null`. The `derivedFrom` link and `dataSheetHash` are
identical after `serializeProject`/`parseProject`, and changing the `0` to
`100` recomputes the first cell to `2`.

## S024 — derived z-score on a constant column — PASS

`[5,5,5]` → `[null,null,null]`; a single value `[5]` → `[null]`. Editing one
value to `7` immediately yields finite z-scores matching the sample-SD formula
(`mean=17/3`), and the all-null constant case round-trips with an unchanged
hash.

## S025 — chained derivation — PASS

`x=[10,100] -> log10 B=[1,2] -> ln C=[0,ln2]`; editing `x[0]=1000` propagates
to `B=[3,2]` and `C=[ln3,ln2]`. Both `derivedFrom` links and values survive a
persistence round-trip.

## S026 — remove live link freezes the snapshot — PASS

After `column/removeDerivedLink`, values stay `[0,1,2]`, later source edits do
not move them, the serialized JSON contains no `derived_from`, and the
reloaded column has `derivedFrom === undefined` with values intact.

## S027 — deleting a derived column's source — PASS (documented behavior)

- Source deletion leaves the derived column's materialized values `[0,1,2]`
  and its `derivedFrom` metadata. `DataGrid.derivedLinkDescription` resolves
  the missing source title to the literal **"missing source column"**, so the
  dangling state is visible rather than silent.
- Results built on the surviving derived column still refresh from the
  snapshot (`values:[0,1,2]`, output `{n:3,mean:1}`, no error).
- Deleting the *derived* column itself makes its results fail informatively:
  `errors["r1"]` contains **"Choose a column for values"**; the last good
  output remains visible but the runtime carries the error (tab + pane show
  it), so it is not presented as fresh.
- Undo restores the source and the live link resumes; in a 3-level chain,
  deleting the grandsource leaves the middle snapshot and the tail recomputes
  from it.

## S028 — add rows to a table feeding results — PASS

Appending an empty row leaves values `[1,2,3,null]`, marks `r1` stale, and
refreshes to the same `{n:3,mean:2}` (blank excluded). Filling it with `10`
refreshes to `values:[1,2,3,10]`, `{n:4,mean:4}`. A z-score derived column
grows to length 4 and its linked result refreshes to the recomputed values.

## S029 — delete all rows from a table feeding results — PASS

Each row deletion refreshes the shrinking request (`[2,3]`, then `[3]`). At
zero rows the request builder throws **"no numeric values"**: the runtime ends
`{stale:false, running:false}` with the error set, and the last good output
`{n:1,mean:3}` remains visible but flagged. A zero-row table round-trips as
`rows: []` (no phantom rows). Adding a row and typing `7` recovers to
`{n:1,mean:7}` with `error:null`. Undo is per-row (deletions are not a typing
stream); three undos restore the exact pre-deletion project, derived values,
and refreshed results.

## S030 — rename a table referenced by results/graphs — PASS

`analysis.tableId` and `graph.tableId` stay `t1`; editing after the rename
refreshes normally. The rename itself changes the Data-sheet JSON, so exactly
one extra refresh runs with identical params and unchanged output. Renaming to
the same title returns the same project object and adds no history entry.
The new title and id-based bindings survive persistence.

## S031 — paste a block larger than the grid — PASS (with documented caveat)

A 3×3 paste into a 2×2 XY table creates `Y2` (`kind:"y"`) and lands values
column-major (`[1,4,7]`, `[2,5,8]`, `[3,6,9]`). Pasting beyond the
bottom-right corner pads with `null` correctly. A paste that grows a source
column moves its derived column (`[100,1000,10000] -> [2,3,4]`), and real
clipboard text with a trailing newline/interior blank row parses to
`[1,null,3]`.

**Documented caveat (not fixed):** pasting *onto* a live-linked derived column
is still overwritten by the recompute (pasted `[5],[6]` into the derived
column leaves `[0,1]`). Live-link semantics win for block operations: a paste
can span several columns and rows, so silently unlinking every derived target
would be a surprising, hard-to-undo side effect. Single-cell typing is the
unambiguous override and is fixed under S021; users who want to overwrite a
derived column can use "Remove live link" first.

## S032 — undo a multi-cell paste — PASS

`coalesceKeyFor(paste)` is `null`; one paste is exactly one history entry.
One undo removes the whole block and the columns it created; redo restores
them. Two pastes produce two independent undo steps.

## S033 — redo immediately after a recompute lands — PASS

With a refresh in flight, undo marks the result stale at revision 2 and keeps
`canRedo() === true`. The pre-undo run is discarded; runs are `[1,2]` and only
revision 2's output lands (`values:[1,2,3]`, `{n:3,mean:2}`,
`revision:2, stale:false`). Redo then refreshes to `values:[10,2,3]`,
`{n:3,mean:5}`, `revision:3`. `results/applyOutput` is dispatched by queue
hooks with `recordHistory:false`, so two user actions produce exactly two undo
steps and nothing else.

## S034 — duplicate a Results sheet, then edit the original's source — PASS

`sheet/duplicate` deep-clones with a fresh id, title `Describe (copy)`, the
same `analysis.tableId`, and a distinct `analysis` object. The copy starts
with no runtime entry; a source edit marks both results stale and both refresh
to `{n:3,mean:5}` with `values:[10,2,3]`. After persistence both sheets keep
distinct ids, `tableId:"t1"`, and `source.selection.primary:"g1"`.

## S035 — reorder sheets after building dependencies — PASS

`sheet/move` swaps only within the same type group (`t1,t2,r1,g1` →
`t2,t1,r1,g1`); moving Results with no Results neighbor is a same-object
no-op, and numeric `dir:-1` matches `"up"`. Reordering leaves the runtime map
identical and starts no runs. Dependencies still refresh after reordering,
and sheet order plus id-based bindings survive persistence.

## Files changed

- `src/state/projectReducer.ts` — S021 fix in `data/setCell` (unlink the
  edited derived column; downstream derived columns still recompute).
- `qa/simple-B/batchB.test.ts` — new 49-test suite covering S021–S035.
- `qa/findings-simple-B.md` — this file.

No changes to `history.ts` (the suspected redo duplicate-entry issue was
traced and disproven), `refresh.ts`, `model.ts`, `persistence.ts`,
`DataGrid.tsx`, or `DataSheetView.tsx` were needed.

## Verification

- `npx vitest run qa/simple-B/batchB.test.ts` → 49/49 pass.
- `npx vitest run` → 29 files / 279 tests pass (baseline 28 / 230 + 49 new).
- `npx tsc --noEmit` → clean.