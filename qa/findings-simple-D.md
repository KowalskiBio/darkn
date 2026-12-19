# QA batch D — S061–S070 (results, chaining & recompute)

## Verdicts

| ID | Verdict | Evidence |
|----|---------|----------|
| S061 | **FIXED** | Chained results now carry a chain binding (parent Results sheet id + role paths) and re-derive from the parent's *fresh* output after a source edit. `batchD.test.ts` asserts one run per result, parent before child, chained params equal to the parent's new residuals, clean runtime, and binding survival across `serializeProject`/`parseProject`. |
| S062 | **FIXED** | Re-delivering the fit with degree-2 output re-snapshots the chained fitted-vs-residuals correlation exactly once; its params become the new fitted/residuals arrays. (The app has no post-creation degree editor; the test drives the `results/applyOutput` path a refresh uses.) |
| S063 | **FIXED** | Deleting a chain's source Results sheet now advances the child's revision, marks it stale, and the refresh reports `The results sheet this analysis was chained from no longer exists.` while the last good output stays visible. Undo of the deletion re-chains and re-derives. A replacement fit can be chained normally; the old chain stays visibly dangling. |
| S064 | **PASS** | All-null/empty result arrays are already excluded by `numericArrayFields`; `buildChainedAnalysisRequest` throws `Choose a numeric result array.` for all-null and unknown paths, and partially-null arrays chain with an explicit `N missing values excluded.` warning. No binding is inferred from an all-null parent. |
| S065 | **PASS** | 10 rapid edits with the debounce produce exactly one run per result (version 10, final values); with an in-flight run, the superseded run executes but its output is discarded by the queue's `shouldRun` guard and exactly one final run lands per result. Run counts/versions are asserted, not just final state. |
| S066 | **PASS** | Undo across a recompute boundary discards the superseded in-flight result (including a simulated `R process exited` failure), recomputes the reverted data once, and redo re-lands the edit. `results/applyOutput` never enters history; deleting the Results sheet cancels the in-flight run. |
| S067 | **PASS** | Against a real `darkn-server` + real `r/darkn.R`: an autosave written while the refresh R call is in flight contains the edited data with the old output and old source hash (never a half-applied refresh); reloading it marks the result stale, and a fresh recompute reproduces the in-flight output byte-for-byte. The post-landing autosave is consistent and not stale. |
| S068 | **PASS** | A v1-minus-fields autosave (row-matrix data, `table_id`, no `source`, no style fields, malformed equation entries) parses without error, defaults optional structures, drops bad equations, and `withInferredSources` recovers the lineage via the real request builder. The recovered result refreshes from current data after an edit. |
| S069 | **FIXED** | Three-deep chain A→B→C runs A, B, C exactly once each in dependency order after an edit, even when the sheets are stored in reverse order. A manual parent refresh cascades B then C exactly once each. Cycle handling keeps original order and refuses to auto-refresh cyclic children. |
| S070 | **PASS** | Real server, `kill -9` of the Rscript child mid-computation: the in-flight call fails with the user-visible `R error: R process exited`, the server stays up (`/api/ping` → `pong`), and a retry respawns R and succeeds with no frontend reload. The recompute queue surfaces the error and a retry re-derives the chain over real R. |

## Root causes fixed

1. **Chained results had no refresh lineage (S061/S062/S069).** `AnalysisDialog` creates chained results with `source: null`; `markDependentsStale` marked them stale but `buildRefreshRequest` could only rebuild from Data columns, so every chained refresh failed with `Could not determine which columns this analysis used…`.
   - `src/state/refresh.ts`: added an opaque, versioned chain binding in the existing unused `group` selection slot (`darkn-chain-v1:` + parent sheet id + role paths), preserving the v1 snapshot schema. Added `inferChainSource` (replays `buildChainedAnalysisRequest` against sibling outputs to recover bindings at creation/load), chain-aware `buildRefreshRequest`, and chain-aware `withInferredSources`.
   - `src/App.tsx`: `onAnalysisCreated` now recovers the chain binding after column inference; refresh requests receive sibling Results sheets.
2. **No dependency ordering for chained refreshes (S069).** `enqueueStaleResults` now topologically orders stale results (`orderResultsByChainDependencies`) so a parent always runs before the results chained from it; the serial queue then applies the parent's fresh output before the child re-derives.
3. **Chained results did not follow parent output changes (S062/S069).** The queue `onSuccess` now marks non-stale chained children stale and schedules a re-snapshot. Children already stale from the same edit keep their single queued run, so there is no double run/revision churn.
4. **A failed parent left chained children looking fresh (S070 support).** `onError` propagates `Upstream result “…” failed to refresh: …` to chained children and clears their queued stale flag, so stale output cannot be presented as current.
5. **Deleting/undoing a chain parent was silent (S063).** `handleDataTransition` flags surviving chained children stale when their parent is deleted, and re-chains them (clearing the dangling error) when the parent is restored.
6. **Cycle safety.** `chainedChildrenOf` excludes results on a chain-parent cycle, and the cycle detector marks the whole cycle segment (not just the re-entry node), preventing auto-refresh loops on hand-crafted documents.

No changes were needed in `recomputeQueue.ts` or `history.ts`; their existing supersession/cancel semantics satisfied S065/S066. No commits were made.

## Harness notes

- `qa/simple-D/batchD.test.ts` (29 tests) drives the real reducer, lineage, queue, history, request builders (`buildAnalysisRequest`, `buildChainedAnalysisRequest`, `buildRefreshRequest`) and persistence. Only R is faked in S061–S066/S068/S069, with deterministic method-shaped output and instrumented run counts; the App queue hooks (including the new chain cascade/dangling logic) are mirrored.
- S067/S070 spawn the real `src-tauri/target/debug/darkn-server` on private ports (`18000/19000 + pid % 2000`) with `DARKN_DATA_DIR=qa/simple-D/tmp/...`. S067 uses `DARKN_R_SCRIPT=r/darkn.R`. S070 uses a **copy** of `r/darkn.R` under `qa/simple-D/tmp` with one test-only slow method (`qaSlow`) so the Rscript child can be killed deterministically; `r/**` is owned by a parallel batch and was not modified. Servers are stopped and the slow-script process is killed in `afterAll`; `qa/simple-D/tmp` was removed after verification.
- Run with `npx vitest run qa/simple-D/batchD.test.ts`. S067/S070 require the prebuilt server binary and R 4.6+.

## Verification

- `npx vitest run qa/simple-D/batchD.test.ts`: **29/29 passed** (S061–S070).
- `npx vitest run`: **308/308 passed across 30 files** (includes batch B/C and all existing suites; the Plotly canvas messages are expected test-environment noise).
- `npx tsc --noEmit`: **clean**.
- Rscript/darkn-server processes: none left running.

## Known limitations / documented behavior

- There is no post-creation UI to change an existing fit's polynomial degree (or edit an analysis). S062 therefore re-delivers degree-2 output through the same `results/applyOutput` path a refresh uses; the chain then re-snapshots. Recreating the fit instead leaves the old chain dangling, which S063 covers.
- Chain bindings are stored as an opaque marker in the v1 source snapshot's unused `group` slot. Legacy chained documents (pre-binding) are recovered by replaying chain requests against sibling outputs, capped at 20,000 candidate path combinations per result; ambiguous matches are left unbound rather than guessed.
- The queue executes a run that is already in flight when superseded (R cannot be cancelled), but its output/error is discarded by `shouldRun`; the final state is always the newest revision's output.

## Working tree

Owned changes:
- `src/state/refresh.ts`
- `src/App.tsx`
- `qa/simple-D/batchD.test.ts`
- `qa/findings-simple-D.md`

`git status --short` also shows parallel-batch work not touched by this batch: `r/darkn.R`, `r/test_methods.R`, `scripts/e2e.sh`, and `qa/simple-C/`.