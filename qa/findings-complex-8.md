# Overnight QA batch 8 — C071–C078 (omics & multi-factor designs)

## Scope and verdict

Batch 8 exercised the real import → reducer → request-builder → R dispatch →
graph/result pipeline for workflows 71–78 in `qa/approaches_complex.txt`
(tracked here as C071–C078):

```
CSV fixture -> parseDelimitedText/buildDataSheet (real import)
-> projectReducer native derived columns (log10 positive control) plus
   explicit computed columns for log2, internal-standard ratios,
   proportions, pooled counts, and wide/long reshapes
-> buildAnalysisRequest (real request builders, including t-test pairing modes)
-> r/darkn.R over the stdio JSON-lines protocol
-> buildPlotModel (scatter, grouped bar, line) and ResultsView rendering
```

- **20/20 Vitest assertions pass** (`qa/complex-8/batch8.test.ts`).
- **249/249 independent base-R checks pass** (`qa/complex-8/batch8.R`), covering
  37 real stdio requests. Production results are compared with direct
  `t.test`, `p.adjust`, `aov`, `prcomp`, `chisq.test`, `lme4::lmer`,
  `emmeans::joint_tests`, and independent Deming/Passing–Bablok/Bland–Altman
  reconstructions on the same fixtures.
- **`r/darkn.R` was not modified. No R-side numerical defect was reproduced.**
  There are therefore **no `R-fix-needed` entries**. The gaps below are
  transform, result-transfer, graph, and workflow gaps.
- Fixtures are deterministic and regenerable with
  `node qa/complex-8/make-fixtures.mjs` (10 CSVs under
  `qa/complex-8/fixtures/`). They include mean–variance-structured RNA-seq
  counts, internal-standard peak areas, 12×40 lipidomics plus a 240×120
  stress matrix, wide-dynamic-range proteomics, phospho time courses, 16S
  counts, paired platform fold changes, and an 8-marker flow panel.
- Unsupported derived operations are exercised as explicit manual
  computed-column workarounds, as in batches 5–7. They are not native darkn
  formula support.

### Headline results

| Workflow | Works | Fails / manual work | Severity |
|---|---|---|---|
| C071 RNA-seq subset | Real import; native log10 positive control; suffix/consecutive/all pairing transports correctly; 20 gene-wise BH tests; 18/20 agreement with published list; results/report render | log2 is not native and `log2` dispatch is a silent no-op; annotation table is QA-built, not a results-sheet join | **High** |
| C072 targeted metabolomics | Manual IS ratios remove M01 batch structure: raw p = **0.01097**, normalized p = **0.52193**; two-way batch/group/interaction and unit-scaled PCA match base R; grouped batch graph works | Eight ratio columns are manual; no native column division or IS-normalization helper | **Major** |
| C073 lipidomics PCA | Real 12×40 and 240×120 parses are fast; unit-scaled PCA loadings, scores, and variance match `prcomp`; first 3 PCs explain **93.07%**; scores render in ResultsView | `pca` is not chainable and graphs cannot reference result fields; direct score graph fails; manual materialization is required | **High** |
| C074 label-free proteomics | Suffix pairing gives the intended **24** protein-wise BH tests instead of **1,128**; all six true changes are recovered; ranked CSV and volcano-style graph are produced | log2 is manual; ranked export and volcano table are QA-assembled from R results, not a native results export | **Major** |
| C075 phosphoproteomics time course | All 8 sites run through repeated-measures ANOVA and a subject random-intercept mixed model; F/p agree with `aov(...+Error(...))`, `lme4`, and `emmeans`; mean time-course graph with per-time SEM works | log2, wide repeated tables, and long mixed tables are manual reshapes; no per-site contrast or multi-site summary | **Medium** |
| C076 16S relative abundance | Manual proportions and pooled integer counts; count-based GOF matches independent χ²; dominant-phylum contingency matches `chisq.test`; 5-series composition graph works | Raw proportions are rejected; χ² scales exactly with count depth (×10 counts → ×10 χ², p 0.0512 → 1.60×10⁻¹⁹); weights are not forwarded | **Major** |
| C077 cross-platform validation | Paired t, Deming, Passing–Bablok, and Bland–Altman all match independent references; fitted-value method-comparison and BA graphs work | Fit/bias/LoA columns must be materialized manually before graphing; there is no result-to-table action | **Medium** |
| C078 flow panel screening | Suffix-paired 8-marker matrix with Holm matches base R; CD8/PD1/Ki67 are hits, CD3/CD56 are not; 8-series grouped-bar summary works | log2 is manual; no heatmap graph type exists (`Unsupported graph type.`) | **Medium** |

## Findings by severity

### F-C8-01 — High: `log2` is missing for the omics workflows, and unsupported transforms fail silently

**Affects:** C071, C074, C075, C078.

`ColumnTransform` supports `log10`, `ln`, z-score, and percent-of-max, but not
`log2`. Dispatching `column/addDerived` with `"log2"` returns the identical
project state: the column count is unchanged and no derived column is created
(asserted for C071). This is a silent no-op, not a user-visible error.

The four workflows therefore require manual computed columns:

- C071: 40 gene/condition log2 columns (20 genes × 2 conditions).
- C074: 48 protein/condition log2 columns (24 proteins × 2 conditions).
- C075: log2 intensity before both repeated-measures and mixed-model tables.
- C078: 16 marker/group log2 MFI columns (8 markers × 2 groups).

Native `log10` was exercised as a positive control in C071, so the import and
reducer path itself is healthy. The missing base-2 transform is the issue,
compounded by the lack of feedback for an unsupported transform name.

**Recommendation:** add native `log2` (and the other transforms already
identified in the campaign's formula/transform register). Reject an unknown
`ColumnTransform` with a visible error instead of returning the same project.
When a transform maps finite input to null (for example log of zero), report
the affected rows explicitly.

### F-C8-02 — Major: internal-standard ratios, row totals, and proportions are not native derived operations

**Affects:** C072 and C076.

C072's normalization is `metabolite_Area / IS_Area` (the ×100000 scale
constant is only for readable values and cancels in comparisons). C076 needs
per-sample row totals and `count / rowTotal` for five phyla. Neither column
division nor row-wise totals exists in the transform engine, so the harness
materializes 8 IS-ratio columns for C072 and 5 proportion columns for C076.

The numerical consequence is nevertheless clear once the ratios exist:

| C072 M01 analysis | F | p |
|---|---:|---:|
| Raw area, one-way batch | 5.6377 | **0.0109686** |
| IS-normalized ratio, one-way batch | 0.6708 | **0.521933** |
| IS-normalized two-way, batch | — | 0.1477 |
| IS-normalized two-way, group | — | **1.911×10⁻⁶** |
| IS-normalized two-way, interaction | — | 0.5577 |

The internal standard removes the batch structure while preserving the
biological group effect. Unit-scaled PCA across the eight normalized
metabolites also matches `prcomp`, and the grouped batch graph uses the
normalized values correctly.

**Recommendation:** add audited formula-derived columns with column references,
constants, `+ - * /`, and row-wise aggregate functions. A targeted
“normalize to internal standard” helper (choose IS column, optional scale
factor) and a “row total / relative abundance” helper would remove the most
error-prone manual steps in these workflows.

### F-C8-03 — High: C073 PCA scores cannot reach a graph without manual materialization

**Affects:** C073 (special focus). **Verdict: the scores-to-graph gap is real.**

The PCA computation itself is complete and correct. The 12×40 fixture gives
12 score rows and 40 loading rows; independent `prcomp` checks match sdev,
proportion/cumulative variance, loadings, and scores. PC1–PC3 explain
0.4466 + 0.2861 + 0.1980 = **0.9307** of variance. ResultsView renders the
scores table (`Obs Index`, `Pc1`, …).

The break is between results and graphs:

- `isChainableMethod("pca")` is false and `chainableRoles("pca")` is empty.
- A graph spec can only reference `SheetData` column IDs, not result fields.
- Building a scatter spec with `obsIndex`/`pc1` directly against the source
  lipid table fails with **“The X column for this graph no longer exists.”**
- There is no results-to-table conversion or “graph scores” action.

The tested workaround copies the 12 score rows into ordinary columns: one
`Sample` label column, one `PC1` x column, and two group-masked PC2 y columns
(`Control PC2`, `Treatment PC2`). That is **12 score rows, 3 materialized
value columns, and 12 manual sample-ID mappings** (plus group masks), after
which the real scatter builder works. Harness-side construction took about
0.42 ms; the actual cost is the manual transcription and the loss of
provenance when scores are copied out of the result.

Real import scaling was also measured through the production parser:

| Fixture | Rows | Columns | Parse ms | Build ms |
|---|---:|---:|---:|---:|
| 12×40 lipidomics | 12 | 42 | 0.2545 | 0.2483 |
| 240×120 stress lipidomics | 240 | 122 | 4.4733 | 9.5274 |

Both are far below the 10 s guardrail. The bottleneck is result transfer, not
parsing or PCA.

**Recommendation:** add a “materialize scores/loadings to data sheet” action
for PCA that preserves sample IDs and group labels and creates a normal
PC1…PCk table. Graphs could then consume that table with the existing
builders. Longer term, allow graph specs to reference chainable result tables
directly.

### F-C8-04 — Major: C076 GOF is a count test, so proportions and library scale change the answer

**Affects:** C076 (special focus).

The production method correctly requires non-negative integer observed counts:

- Sending the control mean proportions as `observed` is rejected by both
  `buildAnalysisRequest` and `r/darkn.R` with an “integer counts” error.
- Expected probabilities that sum to 1 are normalized to the observed total
  (`expectedType` becomes `probabilities`), so expected counts sum to the
  pooled library size.
- Pooled integer counts are therefore the only valid input. The harness
  builds them from the 15 samples per treatment.

The scale probe shows why this matters:

| Control GOF input | χ² | p |
|---|---:|---:|
| Pooled counts (total 101,040) | 9.4302 | 0.0512 |
| Same composition, counts ×10 | 94.3017 | **1.6042×10⁻¹⁹** |

The ×10 counts are still integers with exactly the same proportions, yet χ²
scales exactly tenfold and a borderline non-significant result becomes
overwhelmingly significant. This is expected Pearson χ² behavior, not an R
arithmetic defect. It does mean that GOF p-values cannot be interpreted as a
scale-free measure of compositional difference.

The control result is also borderline (p = 0.0512) even though it is tested
against its own mean composition: pooled counts from overdispersed 16S
samples are not a single multinomial draw. Antibiotic and Probiotic pooled
compositions are decisively different (χ² = 154,521.5765 and 9,612.2106,
respectively; p underflows to 0). The dominant-phylum contingency table is a
separate, valid count-based view and matches `chisq.test`.

A `weights` selection was also probed: `buildAnalysisRequest` does not emit a
`weights` parameter for `gofChisq`, so weights cannot silently alter the
result, but a user-provided weights column is ignored rather than rejected or
applied.

**Recommendation:** teach that `gofChisq` tests counts and that evidence
scales with sequencing depth. For relative-abundance workflows, offer a
sample-level compositional method (or an explicit resampling/rarefaction
step) rather than encouraging pooled-count GOF. Either implement and document
weights or reject an unused weights selection. Display the normalized
expected-count total prominently.

### F-C8-05 — Major: C071 agreement annotation and C074 ranked export are assembled outside the results model

**Affects:** C071 and C074.

C071's suffix-paired result contains the 20 gene-wise tests, but the app has
no native “join this result to the published DE list and annotate agreement”
operation. The harness builds an ordinary annotation table with
`Published`, `Observed`, and `Agreement` columns, adds it to the project, and
verifies that `buildProjectReport` includes it. The outcome is scientifically
useful: 7 observed BH hits, 9 published calls, **18/20 agreements**, and G03
correctly flagged `published-only`. It is not a reusable results-sheet
annotation feature.

C074 has the same transfer gap in a different form. The ranked
fold-change CSV (24 rows, sorted by log2 fold change) and the volcano summary
table (log2FC and −log10 BH p) are constructed by the harness from the R
result and computed log2 columns, then written to
`qa/complex-8/out/c074_ranked_fold_change.csv`. The top positive entry is P14
(log2FC 2.5249, BH p 0.0006) and the top negative entry is P06
(log2FC −1.9128, BH p 0.0005). This is a valid export path for QA, but not a
built-in “rank and export” command in the application.

**Recommendation:** add a result-to-table operation that can join result rows
to source annotations and compute sortable effect/significance columns. A
volcano preset and a ranked CSV export would then operate on a first-class
table rather than requiring manual transcription.

### F-C8-06 — Medium: C075 repeated and mixed models agree, but both table shapes are manual

**Affects:** C075.

For the balanced 4-subject × 6-time design, the two production routes agree
with each other and with independent references for every site:

| Site | Profile | Repeated p | Mixed p |
|---|---|---:|---:|
| S01–S05 | transient/sustained | 1.69×10⁻¹² to 2.62×10⁻⁹ | same to shown precision |
| S06 | null | 0.8651 | 0.8651 |
| S07 | null | 0.2215 | 0.2215 |
| S08 | null | 0.6618 | 0.6618 |

Repeated F statistics match `aov(value ~ measure + Error(subject/measure))`;
mixed F/p, AIC/BIC, and variance components match `lme4`/`emmeans`. The
null sites are genuinely flat apart from subject effects and noise, so both
methods correctly fail to find a time effect. (An early fixture draft gave
the nominal null sites real time structure; both methods detected it. That
was a fixture error, not an analysis defect.)

The friction is data shaping. `anovaRepeated` needs a wide table with one
subject row and six time columns; `mixedModel` needs a long `y`/`group`/
`subject` table. The harness constructs both for each of 8 sites, plus log2
intensity and SEM summaries for graphing. There is no pivot/long-to-wide
helper and no per-site contrast extraction.

**Recommendation:** add long/wide reshape helpers that understand
subject/time/site identifiers, and a time-course workflow that fits both
models from one specification. For multi-site panels, return a compact
site-level summary and adjusted time contrasts.

### F-C8-07 — Medium: C077 agreement methods are correct, but their graphs need materialized fits

**Affects:** C077 (special focus).

All four requested analyses are present and independently verified on the 12
paired log2 fold changes:

| Method | Result |
|---|---|
| Paired t | p = 0.0815 |
| Deming (error ratio 1) | slope 1.0475, intercept 0.0933, with slope/intercept CIs and 12 fitted values |
| Passing–Bablok | slope 1.0213, intercept 0.1143, 66 pairwise slopes, with rank CIs |
| Bland–Altman | bias −0.1056, SD 0.1907, LoA −0.4793 to 0.2682, 12 mean/difference pairs |

Deming and Passing–Bablok slopes, intercepts, CIs, and fitted values match
independent implementations; Bland–Altman bias/LoA/CI and pair rows match
base R. The non-significant paired t does not establish agreement by itself;
the Deming/PB slopes near 1 and BA limits provide the requested method
comparison.

The graph workaround is the same result-transfer issue as C073. The harness
materializes qPCR/identity/Deming/PB series for the method-comparison line
graph and mean/difference/bias/LoA series for the Bland–Altman graph. Both
real graph builders then work, but the fitted arrays and reference lines are
copied out of the R result by hand.

**Recommendation:** add a method-comparison graph preset that consumes a
Deming/PB result directly, and a Bland–Altman preset that consumes the
`pairs` table and bias/LoA fields. Include identity and LoA reference lines
automatically.

### F-C8-08 — Medium: C078 has no heatmap graph type; grouped bars are the workaround

**Affects:** C078.

The 8-marker suffix-paired matrix with Holm adjustment is correct: CD8, PD1,
and Ki67 are significant, CD3 and CD56 are not, and the family size is 8.
CD8's Holm-adjusted p is 7.77×10⁻⁶ (Control−Treated mean difference
−1.3944 log2 MFI).

The requested heatmap-style summary cannot be built as a heatmap. Passing
`"heatmap"` to `buildPlotModel` returns **“Unsupported graph type.”** The
workaround is a multi-series grouped bar with 8 marker series and 2 group
categories, which correctly displays group means but provides no matrix color
scale, row/column clustering, dendrogram, or marker/sample annotation.

**Recommendation:** add a heatmap graph type that accepts a numeric matrix
(or selected value columns) with optional row/column labels, color-scale
legend, and clustering. Until then, document grouped bars as a summary
workaround rather than a heatmap equivalent.

## GAP-3 verdict — pairing modes and family-size status are fixed

The C007/C001 blocker where `ttestMatrix` silently ran every pair is closed
for the request/transport path and the dialog:

| Workflow | Pairing mode | Family sent to R | Verified result |
|---|---|---:|---|
| C071 | suffix | 20 | 20 gene-wise comparisons |
| C071 | consecutive | 20 | 20 comparisons |
| C071 | all | 780 | 40 columns choose 2 = 780 |
| C074 | suffix | 24 | 24 protein-wise comparisons |
| C074 | all | 1,128 | 48 columns choose 2 = 1,128 |
| C078 | suffix + Holm | 8 | 8 marker-wise comparisons |

`ttestMatrixPairsFor` and `ttestMatrixFamilySize` produce the expected family
sizes, `buildAnalysisRequest` sends `pairs` for non-default designs, R reports
the matching `nComparisons`, and `AnalysisDialog` exposes a Pairing selector
with a live “Family size: N comparisons” hint (source inspected; the batch-8
harness drives the real request builder and R dispatch). Non-default designs
also persist `pairMode`/`pairs` for recompute.

One statistical caution remains. BH adjustment is rank-dependent, so a larger
family does not mechanically increase every adjusted p. In C071, G02's
adjusted p is **0.00241565** in the 20-test suffix family but **0.000768028**
in the 780-test all-pairs family; in C074, P02 is **0.0005** suffix versus
**0.0001** all-pairs. The correct response is to choose the family from the
experimental design, not to shop for the smallest adjusted p.

## R-fix-needed

**None.** `r/darkn.R` was treated as read-only. All 249 independent checks
passed, including t-test matrices and BH/Holm adjustment, one-/two-way and
repeated ANOVA, mixed-model F tests and variance components, PCA, GOF and
contingency, paired t, Deming, Passing–Bablok, and Bland–Altman. No numerical
R defect was reproduced, so no `R-fix-needed` item is filed.

The C076 scale behavior and C073/C077 graph gaps are input-contract and
result-transfer issues, not incorrect R arithmetic. The C075 agreement
between repeated and mixed models is a property of this balanced design, not
evidence that the two models are universally interchangeable.

## Manual workarounds disclosed

- **C071:** 40 manual log2 gene/condition columns; native log10 positive
  control; explicit `log2` no-op probe; suffix/consecutive/all-pairs requests;
  QA-built published-list agreement table and project report.
- **C072:** 8 manual `area / IS_Area × 100000` columns; raw and normalized
  one-way batch ANOVA; two-way batch/group ANOVA; unit-scaled PCA; grouped
  M01/M03/M06 batch graph.
- **C073:** real timed parses of 12×40 and 240×120; unit-scaled PCA;
  deliberately failing direct-score graph; manual 12-row score table with
  sample mapping and group-masked PC2 series.
- **C074:** 48 manual log2 columns; 24-test suffix family versus 1,128-test
  all-pairs; QA-built ranked fold-change CSV and volcano summary table.
- **C075:** manual log2 intensity; 8 wide subject×time tables and 8 long
  `y`/`group`/`subject` tables; repeated and mixed requests; mean time-course
  lines with per-time SEM.
- **C076:** manual row totals and five proportion columns; pooled integer
  counts; control-composition expected probabilities; raw-proportion rejection
  probe; ×10 count-scale probe; weights-forwarding probe; manual
  dominant-phylum argmax and contingency table; 5-series composition graph.
- **C077:** native paired t/Deming/PB/BA requests; manually materialized
  identity/Deming/PB fitted series and BA mean/difference/bias/LoA columns.
- **C078:** 16 manual log2 MFI columns; 8-test suffix-paired Holm matrix;
  8-series grouped-bar heatmap workaround; explicit unsupported-heatmap probe.

## Reproduction

```bash
node qa/complex-8/make-fixtures.mjs
npx vitest run qa/complex-8/batch8.test.ts
Rscript qa/complex-8/batch8.R
```

`batch8.test.ts` writes `qa/complex-8/out/summary.json` and
`vitest-summary.json`. `batch8.R` writes `qa/complex-8/out/r-checks.json`,
`batch8-r-checks.log`, and merges its `rIndependent` evidence into
`summary.json`. The Vitest writer preserves that merge on subsequent full-suite
runs.

## Final repository checks

Run from the repository root after the batch-specific checks:

| Command | Result |
|---|---|
| `npx vitest run qa/complex-8/batch8.test.ts` | **20 passed, 0 failed** |
| `Rscript qa/complex-8/batch8.R` | **249 checks, 0 failures** (37 real stdio requests) |
| `Rscript r/test_methods.R` | **74 passed, 0 failed** |
| `bash scripts/e2e.sh` | **101 passed, 0 failed**, including the 12 batch-C protocol checks |
| `npx vitest run` | **46 files / 668 tests: 667 passed, 1 failed.** The failure is `qa/complex-9/batch9.test.ts` (`c089Project is not defined`), an unrelated parallel-agent file. It was not modified. Batch 8's 20 tests pass within the run. |
| `git status --short` | Batch-8 paths only within our ownership: modified `qa/complex-8/fixtures/c075_phospho_timecourse.csv` and `qa/complex-8/make-fixtures.mjs`; new `qa/complex-8/batch8.R`, `batch8.test.ts`, `out/`, and this report. Other agents' `qa/complex-9/` and `qa/simple-D/tmp/` changes were left untouched. |

The full-suite run also prints the expected jsdom canvas/`localStorage` and
intentional Plotly error-boundary messages; they do not fail tests.

No server was started (stdio only), no server was left running, and no commits
were made.