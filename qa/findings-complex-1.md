# QA findings — complex batch 1 (C001–C010)

Date: 2026-12-19  
Environment: macOS, R 4.6.0, Node/vitest 5.1.2  
Scope: qPCR/gene-expression workflows C001–C010 from `qa/approaches_complex.txt`.

## Executive summary

The real import/reducer/R-stdio/graph/report paths were exercised for every
workflow. No numerical mismatch remains against independent base-R references.
Two genuine `r/darkn.R` bugs were fixed (one-sided Grubbs tail and whole-matrix
failure in `ttestMatrix`). All 16 deterministic fixtures, 32 R requests, 105 R
reference checks, and 29 vitest workflow tests are runnable from the repository
root.

**Important qualification:** most workflows are not yet native end-to-end in the
UI. Binary/formula arithmetic, row-wise statistics, result-to-sheet assembly,
paired matrix design, and repeated-measures posthoc are missing. Those steps are
provided as clearly named **precomputed (GAP)** fixture columns or exercised
through the private `pairs` R parameter. No missing feature was implemented in
application code.

### Artifacts

- `qa/complex-1/make-fixtures.mjs` — deterministic generator for 16 CSV fixtures.
- `qa/complex-1/fixtures/` — raw, wide-analysis, and precomputed-GAP sheets.
- `qa/complex-1/batch1.R` — 32 requests through the real stdio runner, checked
  against `t.test`, `lm`/`confint`, `aov(Error(...))`, `friedman.test`,
  `wilcox.test`, `p.adjust`, and the Grubbs formula: **105 passed, 0 failed**.
- `qa/complex-1/batch1.test.ts` — real `parseDelimitedText`/`buildDataSheet`,
  reducer `column/addDerived`, `buildAnalysisRequest`, stdio R dispatch,
  `buildPlotModel`, `buildProjectReport`, and `resultsToCSV`: **29 passed**.
- `qa/complex-1/out/` — generated C001/C005/C006/C010 HTML reports, C002
  efficiency/gate table, and C007 full-matrix and hit-list CSVs.

### Verdicts

| Workflow | What the real app path verified | Verdict |
|---|---|---|
| C001 ΔΔCt | Import, log10 derived column, six Welch tests, matrix BH, bar+SD, HTML report | Engine/graphs PASS; native pipeline blocked by GAP-1/3 |
| C002 efficiency | log10 dilution derived column, regression slope/CI, scatter, gate table | PASS with GAP-1 |
| C003 triplicate QC | Import flags/CV, real Grubbs on each replicate column, box plot | Engine PASS; native row scan blocked by GAP-2 |
| C004 time course | Repeated-measures ANOVA, paired workaround, SD line graph | Engine PASS; Dunnett/transpose blocked by GAP-4/5 |
| C005 reference gene | Friedman on all candidates, box graph, justified report | **Native PASS** |
| C006 NTC QC | Mann–Whitney, threshold finding, annotated report, box graph | PASS with minor GAP-6 |
| C007 24-gene screen | 1,128-pair UI request, 24-pair private design, BH, CSV hit list | Engine/fix PASS; correct UI design blocked by GAP-3 |
| C008 volcano | Imported manual summary, real log10 check, scatter | Graph PASS; derivation/results transfer blocked by GAP-1/5 |
| C009 ddPCR | Partition import, real ln columns, log-concentration Welch test, box graph | PASS with GAP-1 |
| C010 ChIP-qPCR | Real log10 columns, paired test, bar+SD, HTML report | PASS with GAP-1 |

## Workflow findings

### C001 — ΔΔCt full pipeline

Fixtures:

- `c001_ct_matrix.csv`: 6 samples × 6 genes plus GAPDH and condition.
- `c001_dct_gene_condition.csv`: condition-specific ΔCt analysis columns,
  **precomputed (GAP)** because the app cannot subtract the housekeeper Ct.
- `c001_expression_precomputed.csv`: `2^-ΔΔCt`, **precomputed (GAP)**.
- `c001_summary_precomputed.csv`: one-row, column-oriented mean/SD summary for
  exact per-bar error brackets.

Real paths exercised:

- Imported raw Ct and analysis sheets via the production parser.
- Added `log10(IL6_FC)` through `projectReducer`/`column/addDerived`; values
  match `Math.log10` and a Welch test on that derived column is significant.
- Ran six per-gene Welch tests through `buildAnalysisRequest` and R.
- Ran the real UI matrix request (66 all-pairwise comparisons) and a private
  six-pair `pairs` request. The correct six-pair BH family matches
  `p.adjust` on the six per-gene p-values.
- Built six bar traces with SD error brackets and a report containing the
  matrix result and graph.

Per-gene raw p-values: IL6 2.44e-6, TNF 9.99e-5, CXCL8 2.87e-5, MMP9 2.89e-4,
VEGFA 0.02518, IFNG 2.00e-6. BH-adjusted values are respectively 7.32e-6,
1.50e-4, 5.74e-5, 3.47e-4, 0.02518, 7.32e-6.

**Finding:** the UI matrix family is not the requested per-gene family (66 vs
6). This is GAP-3, not an R numerical failure. The bar-summary naming and
row-label SD issue are GAP-7/8.

### C002 — primer efficiency

`Dilution` was imported as numeric X and transformed with the real `log10`
derived column (0, −1, −2, −3, −4). Each `linreg` slope and slope CI matches
`lm`/`confint`. Efficiency and CI gating were computed in the QA harness from
real R outputs; no efficiency feature exists in the app (GAP-1).

| Pair | Slope (95% CI) | Efficiency | Gate |
|---|---:|---:|---|
| EF1A | −3.3500 (−3.3500, −3.3500) | 98.84% | PASS |
| BAD_HIGH | −2.8500 (−2.8500, −2.8500) | 124.32% | FAIL |
| BAD_LOW | −4.0500 (−4.0500, −4.0500) | 76.57% | FAIL |
| BORDERLINE | −3.1310 (−3.2824, −2.9796) | 108.63% | REVIEW |

For BORDERLINE, the efficiency CI is approximately 101.68–116.58%: the point
estimate is inside 90–110%, but the CI is not, so REVIEW is correct.
`out/c002_efficiency_gate.csv` contains the exportable flag table.

**QA caveat:** EF1A/BAD_HIGH/BAD_LOW are exact straight lines, so base R reports
essentially zero residual variance and a zero-width slope CI. BORDERLINE has
realistic noise and exercises the CI-crossing branch. The zero-width CIs are a
fixture property, not an app defect.

### C003 — technical-triplicate QC

`c003_triplicates.csv` has 12 samples in triplicate plus **precomputed (GAP)**
mean, SD, CV%, and exclusion flag. The imported row statistics were checked
against an independent JS mean/SD calculation.

The real `grubbs` method was run on each replicate column:

- Rep1: not an outlier.
- Rep2: S07, Ct 29.84, G = 3.170424, critical = 2.411560,
  two-sided p = 9.145e-13, index 7.
- Rep3: not an outlier.
- S07 CV = 12.258%, and the imported flag is
  `EXCLUDE: Ct_Rep2 Grubbs outlier`.

A three-replicate box plot was built. GAP-2 is the important limitation: the
app has no per-row CV or per-row triplicate outlier scan; the flag cannot be
created natively from the three Ct columns.

### C004 — induction time course

`c004_repeated.csv` is the subject × time sheet used by `anovaRepeated`;
`c004_time_by_subject.csv` is the manually transposed XY sheet needed by the
line graph (GAP-5).

Real repeated-measures ANOVA matches the independent
`aov(y ~ measure + Error(subject/measure))`: F(5,15) = 4550.6246,
p = 2.687e-23. The result reports its sphericity limitation explicitly
(`no Greenhouse-Geisser`).

Five paired t-tests versus T0 were used as a transparent workaround, then
Holm-adjusted as one family:

| Contrast | Raw p | Holm p |
|---|---:|---:|
| T1 − T0 | 4.8421e-4 | 4.8421e-4 |
| T3 − T0 | 3.8574e-5 | 7.7147e-5 |
| T6 − T0 | 1.2739e-5 | 3.8218e-5 |
| T12 − T0 | 8.1562e-6 | 3.2625e-5 |
| T24 − T0 | 5.7683e-6 | 2.8842e-5 |

This is a workaround, **not** a claim that paired t + Holm is equivalent to
Dunnett. The real line graph combines four subjects into one `Mean` trace at
0/1/3/6/12/24 h and computes each timepoint's SD error bar from the four
replicates.

### C005 — reference-gene validation

All data are raw Ct values; no precomputed math is needed.

| Candidate | Friedman χ² (df=4) | p |
|---|---:|---:|
| ACTB | 17.5088 | 0.0015389 |
| GAPDH | 24.0000 | 7.9875e-5 |
| RPL13A | 24.0000 | 7.9875e-5 |

ACTB has the smallest χ² and is selected as the most stable **relative to the
other candidates**. Its p is still <0.05, so “smallest χ²” is not proof of
no drift or equivalence. A condition-stability box plot and report justification
were generated. A future stability workflow should add an effect-size or
preregistered stability threshold rather than relying only on significance.

This is the one workflow in the batch that runs natively end-to-end without a
precomputed GAP column.

### C006 — no-template-control QC

The real Mann–Whitney path has nA=8, nB=12, U=96, rank-sum W=132,
p = 1.58768e-5. NTC03 = 33.42 is below 35 and is called out as
`CONTAMINATION RISK: NTC03 amplifies at Ct 33.42 (<35)` in the project report.
NTC08 = 39.1 is below 40 but does not trigger the Ct<35 rule. A two-trace box
plot was built.

The threshold finding is a manual annotation, not a reusable QC rule (GAP-6).

### C007 — 24-gene expression screen

This workflow deliberately exercises both the current UI request and the
supported private `pairs` design.

**Current UI request (`buildAnalysisRequest`):**

- 24 genes × 2 conditions = 48 columns.
- All-pairwise design: 1,128 comparisons, not 24.
- `FAILED` has one valid value per condition. Before the R fix this aborted the
  whole matrix. It now returns `nFailed = 93`, `nComparisons = 1128`, 93 rows
  with NA statistics and an explanatory `error`, and 1,035 finite p-values.
- Valid comparisons still receive BH adjustment; failed rows do not poison the
  adjusted family.

**Correct gene-wise design (private R `pairs` extension):**

- 24 comparisons, one failed, 23 finite p-values.
- BH matches `p.adjust` with the failed gene represented by NA.
- The failed row is explicit (`FAILED`, NA p, `error`), rather than a silent
  omission or a failed request.
- Sorting and `resultsToCSV` produce `out/c007_hit_list.csv` with columns
  `gene,meanDiff,p,pAdj`; FAILED is excluded from the hit list.
  `out/c007_full_matrix.csv` retains the full result.
- Top genes include BAX, CXCL8, IL6, IFNG, and HMOX1.

**Finding:** the R engine can now express the required design and survives a
failed assay, but `buildAnalysisRequest` never sends `pairs` (GAP-3). A user
who accepts the default all-pairwise BH family gets a different multiplicity
question from the one in the protocol.

### C008 — volcano summary

`c008_volcano_precomputed.csv` is the required manual multi-sheet assembly:
23 genes with `log2FC`, raw `p`, and `negLog10P`, all **precomputed (GAP)**.
The app has no operation that takes p-values out of a completed t-test-matrix
result into a new data sheet (GAP-5), nor a `-log10` derived transform.

The raw p column was independently transformed with the real `log10` derived
column; every value equals `-negLog10P` (to fixture precision). `describe` on
log2FC matches base R, and a real scatter uses log2FC on X and supplied
−log10(p) on Y. The volcano has both up/down fold changes and significant
points (maximum supplied −log10(p) ≈ 7.683).

### C009 — droplet digital PCR

`c009_partition_counts.csv` contains positive/total partitions and droplet
volume. Concentration is **precomputed (GAP)** using the Poisson relation

`lambda = -ln(1 - positive/total) / dropletVolume`.

All eight reconstructed concentrations match that formula. The app has no
dedicated ddPCR method or Poisson guidance; users must know/import this formula.
The closest native path was exercised: real `ln` derived columns on control and
treatment concentration, then `ttestUnpaired` (Welch).

- Mean concentration: control 10.4856, treatment 43.1022 copies/µL.
- Welch t = −46.1967, p = 1.567e-8, mean log difference = −1.41390.
- Concentration box traces were built.

### C010 — ChIP-qPCR

`c010_chip.csv` contains input/IP Ct, dilution factor, and **precomputed (GAP)**
percent input. All values satisfy

`percentInput = 2^(Ct_input - Ct_IP) * dilutionFactor`.

`2^x`, subtraction, and multiplication are unavailable as derived columns
(GAP-1). Real `log10` derived columns were then applied to H3K4me3 and IgG
percent input and used in `ttestPaired`:

- Mean percent input: H3K4me3 51.7133, IgG 12.2704.
- Paired t = 138.3334, p = 8.329e-7.
- Mean paired log10 difference = 0.62464.

A two-series bar graph with SD brackets was built from the one-row summary
sheet, and the report contains the paired result and graph.

## GAP register

Severity definitions: **blocker** = the specified statistical result cannot be
produced correctly through the existing UI without external computation or a
private protocol call; **major** = substantial manual/multi-sheet workaround or
risk of a wrong result; **minor** = small manual step with low numerical risk.

| ID | Severity | Workflows | Missing capability and impact | Minimal UX |
|---|---|---|---|---|
| GAP-1 | blocker | C001, C002, C008, C009, C010 | Only unary `log10`, `ln`, `zScore`, `percentOfMax` exist. No column subtraction/division, `2^x`, `-log10`, or formula constants, so ΔCt/ΔΔCt, efficiency, volcano columns, Poisson concentration, and percent input require external math. | Add validated formula-derived columns with column references, constants, `+ - * / ^`, `log2`, `log10`, and `exp`; preserve formula provenance. |
| GAP-2 | major | C003 | No row-wise mean/SD/CV and no per-row Grubbs/triplicate scan. Importing precomputed CV does not let users identify excluded wells from raw triplicates. | Row-wise summary transforms plus “outlier scan across selected replicate columns” producing statistic, p, and a flag column per row. |
| GAP-3 | blocker | C001, C007 | `ttestMatrix` supports `pairs` in R, but `buildAnalysisRequest` never sends it. The UI silently tests every pair (66 for C001, 1,128 for C007), so BH answers a different family from the per-gene protocol. | Add a pairing mode: pair columns by gene/block (Control_i vs Treatment_i) and send only those pairs to R; show the family size before running. |
| GAP-4 | major | C004 | `anovaRepeated` has no posthoc/Dunnett option. Five separate tests plus external/manual Holm is laborious and is not equivalent to Dunnett. | Posthoc selector on repeated-measures ANOVA, including Dunnett vs a reference level with adjusted p in the same result. |
| GAP-5 | major | C004, C008 | No transpose/pivot and no “send result columns to a data sheet.” Volcano assembly and the time-course graph layout require manual sheets. | Transpose/pivot action and a result-to-sheet export that materializes selected result fields (gene, log2FC, p) as columns. |
| GAP-6 | minor | C003, C006 | QC flags are text annotations, not reusable threshold/outlier rules. NTC<35 and exclusions cannot automatically follow data changes. | Threshold/rule-based flag column with a report annotation template. |
| GAP-7 | major | C001, C010 | Row-label bar charts use the **average** of the matched SD column for every row. In a direct probe, SD rows 0.1 and 0.5 produced error arrays `[0.3, 0.3]`, not `[0.1, 0.5]`. Publication summaries with per-gene SD need one-row/wide summary sheets. | Use row-specific `rowErrorAmount` for row-label bars, or provide explicit series→error-column mapping in the graph UI. |
| GAP-8 | minor | C001, C010 | Error-column discovery is naming-sensitive. For series `IL6_Mean`, `IL6_SD` is not an exact match; `IL6_Mean_SD` works. Missing brackets can be silent. | Explicit error-column picker with a visible “no error column matched” state instead of title guessing. |

## Fixes made to `r/darkn.R`

No other application source was changed.

### 1. `grubbs`: one-sided p-value tail

- **Bug:** the one-sided critical value used `alpha/n`, but the p-value always
  used the two-sided `2*n` tail. At the one-sided critical point, reported
  p was 2α instead of α, so p and `isOutlier` could disagree.
- **Fix:** use `n * pt(-t, n-2)` for one-sided and
  `2*n * pt(-t, n-2)` for two-sided.
- **Regression coverage:** `r/test_methods.R` checks both formulas, the
  half-two-sided identity, and the critical-tail identities
  `n*pt(-t_crit_one,n-2)=alpha` and
  `2*n*pt(-t_crit_two,n-2)=alpha`. C003's two-sided results match the
  independent formula.

### 2. `ttestMatrix`: failed/constant columns aborted the matrix

- **Bug:** input columns were pre-validated with `min_length=2`, and any
  `t.test` error called `method_error`, so one failed gene aborted the entire
  high-throughput matrix.
- **Fix:** keep columns in the design and represent failed comparisons with NA
  statistics plus an `error` field. Count them in new `nFailed` and append a
  note. `p.adjust` runs on finite p-values; valid comparisons are unaffected.
  Constant-vs-constant pairs are also row-level failures instead of aborts.
- **Regression coverage:** `r/test_methods.R` mixes valid, one-observation, and
  constant columns and checks NA failures plus BH over valid comparisons. C007
  exercises 93 failed UI comparisons and one failed gene-wise pair; all valid
  p-values match base R.

## Regression gates

Final commands and results:

- `Rscript r/test_methods.R`: **74 passed, 0 failed**.
- `Rscript qa/complex-1/batch1.R`: **105 passed, 0 failed**.
- `bash scripts/e2e.sh`: **101 passed, 0 failed**.
- `npx vitest run`: **35 files / 472 tests passed** (includes
  `qa/complex-1/batch1.test.ts`: 29 tests). The environment prints expected
  jsdom canvas/Plotly warnings from existing component tests; they do not fail.
- `npx vitest run qa/complex-1/batch1.test.ts`: **29 passed**.

No server was started by this batch (stdio only), and no commits were made.
## Resolution note (added post-campaign)
- **GAP-3 FIXED**: ttestMatrix pairing modes (all/consecutive/suffix) with family-size
  preview now transport `pairs` to R; non-default designs persist for recompute.
- **GAP-7 FIXED**: row-label bar charts use row-specific error amounts; per-series
  error-column picker added (GAP-8). Regression: [0.3,0.3] → [0.1,0.5].
- GAP-1 (formula-derived columns) and the remaining register items stay open.
