# Quality assurance

darkn's QA campaign is an evidence-led, re-runnable suite of **200 workflows**:
100 simple protocol and logic stress tests (`S001`–`S100`) and 100 complex
end-to-end scientific workflows (`C001`–`C100`) spanning ten domains. The
suites exercise the real application path — import, table state, analysis
request construction, the R runner, graphs, persistence, and reports — rather
than mocked reimplementations. Numerical results are checked against
independently computed base-R references (or independent implementations where
base R has no direct equivalent), and every documented limitation names the
workflow it affects and the smallest remedy.

The campaign is designed to be rerun from a clean checkout. Deterministic
fixture generators, per-batch test suites, machine-readable evidence, and a
single progress ledger make a verdict auditable without relying on the original
test session.

## Campaign structure

### Simple suite — protocol and logic stress tests

| Batch | Workflows | Area |
| --- | --- | --- |
| `simple-A` | S001–S020 | Import and table creation: delimited text, spreadsheets, XML, clipboard |
| `simple-B` | S021–S035 | Editing, derived columns, undo/redo, sheet operations |
| `simple-C` | S036–S060 | Statistical edge cases and graceful-refusal contracts |
| `simple-D` | S061–S070 | Results chaining, dependency-ordered recompute, recovery |
| `simple-E` | S071–S085 | Graphs, error bars, brackets, log axes, layouts |
| `simple-F` | S086–S095 | Persistence, cross-surface round-trips, autosave |
| `simple-G` | S096–S100 | Live-server concurrency, restart, save-during-flight |

### Complex suite — end-to-end scientific workflows

| Batch | Workflows | Domain |
| --- | --- | --- |
| `complex-1` | C001–C010 | qPCR and gene expression |
| `complex-2` | C011–C024 | Western blots, protein quantification, ELISA/immunoassay |
| `complex-3` | C025–C034 | Enzyme kinetics |
| `complex-4` | C035–C042 | Dose–response and pharmacology |
| `complex-5` | C043–C052 | Microbiology and growth |
| `complex-6` | C053–C062 | Cell biology and flow cytometry |
| `complex-7` | C063–C070 | Signaling, imaging, and physiology |
| `complex-8` | C071–C078 | Omics and multi-factor designs |
| `complex-9` | C079–C088 | Stability, validation, and QC |
| `complex-10` | C089–C100 | Assay development and reporting |

Complex workflows deliberately include multi-step scientific decisions, not
just isolated method calls. Where the application cannot yet express a step
natively, the harness materializes a clearly named computed or precomputed
column and records the limitation; a workaround is never presented as a native
capability.

## Files and evidence

| Path | Purpose |
| --- | --- |
| `approaches_simple.txt`, `approaches_complex.txt` | Workflow definitions, inputs, expected scientific outcomes |
| `QA-PROGRESS.md` | Master ledger: ID, suite, area, workflow, verdict, evidence link |
| `QA-FINDINGS.md` | Index of the per-batch findings files |
| `findings-simple-*.md`, `findings-complex-*.md` | Verdicts, root causes, fixes, gap registers, reproduction commands |
| `simple-*/`, `complex-*/` | Runnable suites, deterministic fixtures, and captured evidence |
| `*/make-fixtures.mjs` | Idempotent fixture generators; safe to rerun before a suite |
| `*/batch*.test.ts` | Vitest suites driving the real TypeScript state/analysis/graph code |
| `*/batch*.R` | Independent R references; exits non-zero on any numerical disagreement |
| `*/out/` | Machine-readable summaries and R-check logs used as audit evidence |
| `../docs/KNOWN-LIMITATIONS.md` | Consolidated, prioritized limitation register |

Verdicts are **PASS** (verified correct), **FIXED** (a defect was corrected and
covered by a regression test), and **GAP-DOCUMENTED** (a deliberate limitation
or graceful refusal, with its workaround and minimal remedy recorded). A
transient **FAIL** stays in the ledger until it becomes FIXED or
GAP-DOCUMENTED. `QA-PROGRESS.md` is the single source of truth for current
status; the findings files carry the technical detail.

## Re-running the campaign

Prerequisites are the same as the development quickstart: Node.js ≥ 20, R ≥
4.2 with `jsonlite`, and the R packages used by the methods under test
(`survival`, `MASS`, `lme4`, `emmeans`). Run all commands from the repository
root.

```bash
# 1. Regenerate every deterministic fixture set.
for d in qa/simple-* qa/complex-*; do
  if [ -f "$d/make-fixtures.mjs" ]; then
    node "$d/make-fixtures.mjs" || exit 1
  fi
done

# 2. Run the complete TypeScript/Vitest suite (all batches plus unit tests).
npx vitest run

# 3. Run the independent R references after Vitest so they can merge their
#    evidence into each batch's out/summary.json.
Rscript r/test_methods.R
for t in qa/simple-*/batch*.R qa/complex-*/batch*.R; do
  Rscript "$t" || exit 1
done

# 4. Protocol smoke test and typecheck.
bash scripts/e2e.sh
npx tsc --noEmit
```

To focus on one batch, regenerate its fixtures and run its pair of suites, for
example:

```bash
node qa/complex-4/make-fixtures.mjs
npx vitest run qa/complex-4/batch4.test.ts
Rscript qa/complex-4/batch4.R
```

The simple batch A, B, D, E, and F suites are run the same way with their
`batch*.test.ts` files; `simple-C/batchC.R` is an R-only protocol suite.
`simple-D` (S067/S070) and `simple-G` (S096–S100) additionally need a built
`darkn-server` and a real R process, because they exercise live HTTP,
autosave, and process-failure behavior. Their captured responses and logs are
kept in the batch directory.

Release verification should always include `npx tsc --noEmit`, `npx vitest
run`, `Rscript r/test_methods.R`, and `bash scripts/e2e.sh`. The ledger and
findings files record the expected check counts and any environment-specific
notes.

## Relationship to the roadmap

The campaign separates numerical correctness from workflow completeness. A
method can agree with its independent reference while the surrounding
workflow still requires manual arithmetic or an external table. Those cases
are not hidden as passes: they are consolidated in
[docs/KNOWN-LIMITATIONS.md](../docs/KNOWN-LIMITATIONS.md), which is the
roadmap anchor for formula-derived columns, calibration back-calculation,
row-range fitting, parameter reporting, mixed-model diagnostics, and the
remaining workflow gaps.