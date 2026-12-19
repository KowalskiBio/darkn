# Overnight QA batch 7 — C063–C070 (signaling, imaging & physiology)

## Scope and verdict

Batch 7 exercised the real import → reducer → request-builder → R dispatch →
graph/result pipeline for workflows 63–70 in `qa/approaches_complex.txt`
(tracked here as C063–C070):

```
CSV fixture -> parseDelimitedText/buildDataSheet (real import)
-> projectReducer native derived columns (ln/log10/percentOfMax) plus explicit
   computed columns for dF/F0, per-cell EC50, t1/2, slopes and geometric means
-> buildAnalysisRequest/buildCustomFitParams (real request builders)
-> r/darkn.R over the stdio JSON-lines protocol
-> buildPlotModel (bar, box, line) and ResultsView rendering
```

- **26/26 Vitest assertions pass** (`qa/complex-7/batch7.test.ts`).
- **120/120 independent base-R checks pass** (`qa/complex-7/batch7.R`),
  comparing production dispatch against direct `t.test`, `wilcox.test`,
  `shapiro.test`, `nls`, `lm`, `lme4::lmer`, and
  `emmeans::joint_tests` on the same fixtures.
- **`r/darkn.R` was not modified. No R-side numerical defect was reproduced.**
  There are therefore **no `R-fix-needed` entries**. The gaps below are
  workflow, input-shape, and reporting gaps; the R estimates agree with the
  independent references.
- Fixtures are deterministic and regenerable with
  `node qa/complex-7/make-fixtures.mjs` (8 CSVs under
  `qa/complex-7/fixtures/`). The generator keeps doses such as `1e-9` in
  scientific notation so they do not round to zero.
- The QA harness materializes quantities the app cannot derive as ordinary
  computed columns. These are explicit workarounds, not native darkn formula
  or model support.

### Headline results

| Workflow | Works | Fails / manual work | Severity |
|---|---|---|---|
| C063 calcium imaging, cells in coverslips in animals | Native import; correct one-level mixed models for coverslip and animal; animal-means t-test; SEM bar graph | dF/F0 must be a manual ratio; a true animal/coverslip nested model cannot be represented; ICC not shown | **High** |
| C064 calcium dose–response | All 8 per-culture 4PL fits converge on log10 dose; pooled curves and xmid CIs match independent `nls` | EC50 = 10^xmid and its CI are not reported; replicate EC50 table and genotype comparison are manual; pooled curve is not a replicate-level test | **Major** |
| C065 FRAP | Per-cell `B-A*exp(-k*t)` fits match `nls` (R² > 0.99); mean recovery curves graph correctly | Normalization, prebleach exclusion, mobile-fraction table, `t1/2=ln2/k`, and CI propagation are manual | **Major** |
| C066 I/V relations | Per-cell `linreg` slopes and CIs match `lm`; interaction ANCOVA matches base R; fitted I/V graphs work | ANCOVA treats 9 repeated points/cell as independent: interaction p = **2.35×10⁻⁵⁵** vs per-cell slope p = **6.06×10⁻⁷**; ANCOVA coefficients have no CIs | **High** |
| C067 activation curves | Custom Boltzmann fits converge from default, sensible, and adversarial starts; paired V50/k tests match base R | Per-cell parameter extraction and pairing remain manual; start-sensitivity evidence is not surfaced in the result | **Medium** |
| C068 immunofluorescence | Image random-intercept model and image-means t-test match `lme4`/`emmeans`; SEM graph works | Naive cell test is anti-conservative by ~9 orders of magnitude; ICC/design effect must be computed manually | **High** |
| C069 motility | Mann–Whitney, Welch, and Shapiro methods match base R; box graph works | No rank-biserial effect size or CI; `ciWidth` is accepted but unused by `wilcoxonRankSum` | **Medium** |
| C070 synaptic IEIs | Native `ln` and `log10` derived columns work and give identical p-values; raw/log box plots and geometric-mean bars work | Geometric means, ratio and back-transformed CI are manual; the result does not explain log-scale mean differences | **Medium** |

## Findings by severity

### F-C7-01 — High: C063 has two clustering levels, but only one random intercept is available

**Affects:** C063 (and C068 where one level is sufficient).

The fixture has 288 cells from 24 coverslips in 8 animals. The three analyses
answer different questions and are not interchangeable:

| Analysis | n / clusters | p | ICC (computed manually) |
|---|---:|---:|---:|
| Naive cell Welch t-test | 288 cells | **4.27×10⁻⁴³** | — |
| `dF/F0 ~ Condition + (1|Coverslip)` | 288 cells / 24 coverslips | **8.28×10⁻¹⁰** | 0.14288 |
| `dF/F0 ~ Condition + (1|Animal)` | 288 cells / 8 animals | **1.31×10⁻⁴** | 0.07295 |
| Animal-means Welch t-test | 8 animals | **2.49×10⁻⁴** | — |

The mixed-model numbers match independent `lme4`/`emmeans` fits, but the
production method accepts only one `subject` column. A model such as
`dF/F0 ~ Condition + (1|Animal/Coverslip)` cannot be expressed, and the app
does not tell the user which of the one-level approximations is defensible.
The naive cell test is the easiest to reach and is wildly anti-conservative.

**Recommendation:** support nested random intercepts (or an explicit
“animal/coverslip” subject builder), show the number of levels at each tier,
and report ICC alongside the variance components. When only one level can be
fitted, label the result as an approximation and require the user to choose
the biological replicate level.

### F-C7-02 — High: per-cell baseline ratios are not native transforms

**Affects:** C063, with related normalization needs in C065.

`ColumnTransform` supports only `log10`, `ln`, z-score, and percent-of-max.
Dispatching `ratio`, `subtractBaseline`, or `dfOverF0` is a no-op (asserted).
`percentOfMax` divides every row by the maximum of the source column; it is
not `(Fpeak-F0)/F0`. On the first C063 row, `percentOfMax` gives 36.6005%,
whereas the physiological dF/F0 is 0.494118. The fixture therefore needs an
explicit per-cell computed column before any analysis.

C065 starts from already-normalized `NormalizedF`. Nothing in the app derives
that column from a raw prebleach/postbleach trace, and the QA harness must
exclude the negative prebleach times before fitting.

**Recommendation:** add row-wise baseline/ratio operations (for example
`ratio`, `deltaRatio`, or a safe formula column with column references and
row indexing), plus a normalization helper that lets the user choose the
prebleach frames and the per-cell baseline. Keep `percentOfMax` clearly
labelled as a whole-column operation.

### F-C7-03 — High: C068 pseudoreplication changes the conclusion; ICC is invisible

**Affects:** C068 (special focus).

The fixture has 240 cells in 12 images (20 cells/image):

| Analysis | n / clusters | p |
|---|---:|---:|
| Naive cell Welch t-test | 240 cells | **1.94×10⁻¹⁰** |
| `MeanIntensity ~ Condition + (1|Image)` | 240 cells / 12 images | **0.0579519** |
| Image-means Welch t-test | 12 images | **0.0734066** |

The image variance is 216.194 and residual variance 293.395, giving
ICC = **0.424252** and a 20-cell design effect of **9.06078**. The mixed
model's treatment standard error is 8.77238, versus 2.81451 for the naive
cell test, a 3.12-fold inflation. A result that looks overwhelming at the
cell level is not significant at the image level.

The mixed model itself is numerically correct. The problem is that the naive
test is just as easy to select, and the result displays variance components
without ICC or a clustering warning.

**Recommendation:** when an image identifier is present, offer “cells nested
in images” as the default grouped workflow, show ICC and design effect next
to the mixed result, and warn when an ungrouped analysis ignores an available
nesting column.

### F-C7-04 — High: C066 ANCOVA on repeated sweeps is severely anti-conservative, and slope CIs are absent

**Affects:** C066 (special focus).

The per-cell analysis is the appropriate simple approach: fit 10 independent
sweeps, then compare the 5 control and 5 drug slopes. Control conductance is
1.237662 pA/mV (95% CI 1.212530–1.262793), drug is 0.552863
(0.526349–0.579378), and the slope t-test gives p = **6.06×10⁻⁷**.

The ANCOVA interaction model on all 90 sweep points matches
`lm(Current ~ Voltage * Condition)` exactly, but the points are not
independent: each cell contributes nine voltages. Its interaction estimate
is −0.684798 pA/mV with p = **2.35×10⁻⁵⁵**, about 48 orders of magnitude
smaller than the cell-level slope test. `model` correctly reports
`y ~ x * group` when `interaction=true`, and the parallel model correctly
reports `y ~ x + group`; neither models the repeated cell.

Also, `coefTable` supplies estimate/SE/t/p but no coefficient `ciLow` or
`ciHigh`. Slope and interaction CIs therefore cannot be read or graphed,
even though `linreg` does return slope CIs and ANCOVA's `groupAdjMeans`
contains CIs.

**Recommendation:** add a repeated-measures/mixed ANCOVA route with a cell
random intercept (and random slope where identifiable), and route I/V data
with a sweep identifier there by default. Until then, warn that a point-level
ANCOVA ignores within-cell repetition. Add coefficient confidence intervals
to the ANCOVA output contract for all coefficients, including interaction.

### F-C7-05 — Major: C064 log-dose 4PL is correct, but EC50 extraction and replicate comparison are manual

**Affects:** C064.

The production fitter falls back to the log10-dose 4PL and says so in `note`:
`xmid` and `scal` are log10-dose quantities and EC50 = 10^xmid. All eight
replicate fits converge (R² 0.992–0.999) and match independent `nls`.

The inferential workflow is not automated:

- WT replicate log10 EC50 values: −6.899267, −6.897591, −7.016860, −6.895352.
- KO replicate log10 EC50 values: −6.280816, −6.225038, −6.100753, −6.211832.
- Geometric-mean EC50: WT **1.182×10⁻⁷ M**, KO **6.243×10⁻⁷ M**.
- Replicate logEC50 Welch test: p = **8.40×10⁻⁶**, mean difference
  −0.722658 log10 units, KO/WT EC50 ratio **5.28029**.

The result table displays `xmid`, not EC50, and the xmid CI is not
back-transformed. The QA harness must fit each culture separately, extract
xmid, build a genotype table, and run the t-test. Pooled fits are useful for
graphing (WT EC50 1.182×10⁻⁷ M, KO 6.267×10⁻⁷ M) but their narrow CIs are
not a genotype test with four biological replicates per group.

**Recommendation:** for dose–response models, show EC50 (or the requested
effect level) with a back-transformed CI and an explicit scale label. Add a
“fit per replicate and compare parameter” workflow that produces the
replicate parameter table directly, and distinguish pooled-curve CIs from
replicate-level inference.

### F-C7-06 — Major: C065 mobile fraction and half-time require manual derivation

**Affects:** C065.

Per-cell custom fits are accurate: mobile fraction B and rate k match
independent `nls`, with R² > 0.99 for every cell. The biological results are
also clear: WT mean mobile fraction 0.883917 versus mutant 0.564727
(p = **3.73×10⁻⁹**), and WT mean t½ 7.928 s versus mutant 22.062 s
(p = **1.04×10⁻⁵**).

However, `customFit` returns only B/A/k (plus CIs). It does not label B as
mobile fraction or return `t1/2=ln2/k`. The QA harness must extract 12 sets
of parameters, derive t½, arrange the per-cell table, and run the group
tests. The CI for t½ can only be obtained by manually reversing
`ln2/ciHigh(k)` and `ln2/ciLow(k)`; there is no result-level propagation.

**Recommendation:** provide a FRAP template that defines prebleach
normalization, fits each cell, names mobile fraction and t½, transforms the
rate CI to a half-time CI, and sends the per-cell parameters to a grouped or
mixed comparison.

### F-C7-07 — Medium: C067 default starts are robust here, but the evidence and pairing are not surfaced

**Affects:** C067.

The production custom fitter converged for all 20 cell/condition Boltzmann
fits. A start-sensitivity probe on control cell 1 used the default `{}`,
a sensible `V50=-35,k=7`, `V50=30,k=10`, `V50=0,k=100`, `V50=-35,k=-5`, and
the extreme `V50=1e6,k=1e-6`. Every route returned the same optimum
(V50 = −37.112866, k = 6.504972, R² = 0.997290). This is a positive result
for the generic multi-start/Nelder–Mead fallback, not an R defect.

Paired per-cell inference also works once the table is built: drug shifts
V50 by +13.464 mV relative to control (Control−Drug = −13.464,
p = **7.04×10⁻¹¹**) and increases k by 1.00724 (Control−Drug = −1.00724,
p = **1.72×10⁻⁴**). Mean-curve fits are V50 −35.018/k 7.472 for control and
−21.563/k 8.421 for drug.

The friction is that 20 fits must be transcribed into a paired table, and the
result does not report which start or candidate produced the accepted fit.

**Recommendation:** add a grouped/repeated custom-fit workflow that returns a
per-subject parameter table and joins it to pairing/group columns. Include a
compact convergence/start-sensitivity note so users can tell a robust optimum
from a start-dependent one.

### F-C7-08 — Medium: C069 reports U and p, but no effect size or CI

**Affects:** C069.

WT speeds are right-skewed (Shapiro p = 0.03508) and MUT speeds are more
skewed (p = 1.34×10⁻⁴). Mann–Whitney gives U = 439, p = **0.013571**; the
Welch sensitivity analysis gives p = 0.022218, so the choice does not change
the direction here. Medians are 13.3608 and 8.39036 µm/min.

The manually computed rank-biserial correlation is **0.4048**, a useful
medium-to-large effect. `wilcoxonRankSum` returns only U/W/p/nA/nB: it has no
`effectSize` or CI field, and `ciWidth` is accepted but ignored. The box plot
itself is correct.

**Recommendation:** report rank-biserial (with a confidence interval) and
Hodges–Lehmann location shift with a CI for two-sample rank-sum workflows,
using the existing `ciWidth` option. Keep U and p for compatibility.

### F-C7-09 — Medium: C070 transforms are native, but back-transformed reporting is manual

**Affects:** C070.

The native derived columns work: `ln` and `log10` give identical two-sided
Welch p = **1.532637×10⁻⁴**, while the raw test gives **6.174×10⁻⁵**.
Shapiro on control IEIs is 5.38×10⁻¹² raw and 0.831182 after ln, supporting
the log-scale analysis. Mann–Whitney on the raw values gives 7.99×10⁻⁶ but
answers a rank question rather than estimating a fold change.

The biologically interpretable summary is absent from the result. Manual
back-transformation gives geometric means 0.453721 s (control) and 0.923484 s
(drug), drug/control ratio **2.03536**, and a 95% ratio CI of
**1.41811–2.92127** from exponentiating the reversed log-scale CI. None of
these fields exists in the t-test output, and the log-scale mean difference
(−0.710671 for Control−Drug) is easy to misread as seconds.

**Recommendation:** when a t-test/ANOVA uses a log-derived column, offer a
“back-transform to original scale” summary with geometric means and ratio
CI, and label the transformed mean difference with its units and base.

## R-fix-needed

**None.** `r/darkn.R` was treated as read-only. All 120 independent base-R
checks passed, including the 4PL log-dose fits, custom FRAP/Boltzmann fits,
per-cell regressions, ANCOVA coefficients, mixed-model F tests/variance
components, Mann–Whitney, Shapiro, and raw/log t-tests. No numerical R defect
was reproduced, so no `R-fix-needed` item is filed.

The anti-conservative C066 point-level ANCOVA and the one-random-intercept
limitation in C063 are model-scope/workflow issues, not incorrect R
arithmetic. Missing ICC, EC50, t½, effect-size, and back-transformed fields
are output-contract gaps; they are reported above rather than patched in the
read-only R file.

## Manual workarounds disclosed

- **C063:** `(Fpeak-F0)/F0` computed column; coverslip and animal one-level
  mixed models; animal-mean aggregation; ICC computed from variance parts.
  `percentOfMax` was exercised as a negative control, not as a baseline.
- **C064:** eight per-culture 4PL fits, manual xmid extraction, EC50 = 10^xmid
  and CI transformation, replicate logEC50 table, and pooled-curve fitted
  values for graphing.
- **C065:** prebleach rows excluded by time; normalized fixture used as
  supplied; 12 per-cell custom fits; manual B/mobile and ln2/k tables;
  endpoint-transformed half-time CI; mean-curve fits.
- **C066:** per-cell `linreg` calls and slope table; pooled fits for I/V
  lines; point-level ANCOVA with and without interaction; slope annotation
  text added to the graph spec.
- **C067:** 20 per-cell/condition custom fits, manual paired parameter table,
  and separate start-sensitivity requests (including failures-tolerant
  capture) because a failed fit must not abort the batch.
- **C068:** naive cell table, image random-intercept model, image-mean
  aggregation, and manual ICC/design-effect/SE-inflation calculations.
- **C069:** Mann–Whitney and Shapiro requests plus manual rank-biserial
  `2U/(nA*nB)-1`.
- **C070:** native ln/log10 derived columns, raw and transformed Welch tests,
  Shapiro checks, manual geometric means, and exponentiated ratio/reversed
  CI.

## Reproduction

```bash
node qa/complex-7/make-fixtures.mjs
npx vitest run qa/complex-7/batch7.test.ts
Rscript qa/complex-7/batch7.R
```

`batch7.test.ts` writes `qa/complex-7/out/summary.json`; `batch7.R` merges its
independent `baseR` evidence into that file and writes
`qa/complex-7/out/batch7-r.log`.

## Final repository checks

Run from the repository root after the batch-specific checks:

| Command | Result |
|---|---|
| `Rscript r/test_methods.R` | **74 passed, 0 failed** |
| `bash scripts/e2e.sh` | **101 passed, 0 failed**, including the 12 numeric protocol checks |
| `npx vitest run` | **45 files, 667 tests passed** (the batch-7 file contributes 26) |
| `git status --short` | Only `qa/complex-7/out/summary.json` modified within this batch's owned paths; `qa/findings-complex-7.md` is new. Other agents' `qa/complex-8`, `qa/complex-9`, and `qa/simple-D` changes were left untouched. |

No server was left running. I did not commit anything.
