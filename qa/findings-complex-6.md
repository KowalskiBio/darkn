# Overnight QA batch 6 — C053–C062 (cell biology & flow cytometry)

## Scope and verdict

Batch 6 exercised the real pipeline for workflows 53–62 in
`qa/approaches_complex.txt` (tracked here as C053–C062):

```
CSV fixture -> parseDelimitedText/buildDataSheet (real import)
-> projectReducer derived columns (native log10/ln; explicit no-op probes for
   arcsin/sqrt/logit) plus manual computed columns for the quantities the
   transform engine cannot express
-> buildAnalysisRequest/buildCustomFitParams -> r/darkn.R over stdio JSON-lines
-> buildPlotModel (bar, row-label bar, grouped bar, line) and ResultsView
```

- **32/32 Vitest assertions pass** (`qa/complex-6/batch6.test.ts`).
- **95/95 independent base-R checks pass** (`qa/complex-6/batch6.R`), comparing
  production dispatch against direct `t.test`, `aov`/`TukeyHSD`, `chisq.test`,
  `fisher.test`, `glm`, `shapiro.test`, `wilcox.test`, `nls`, and
  `lme4`/`emmeans` on the same fixtures.
- **`r/darkn.R` was not modified.** No R-side numerical defect was reproduced,
  so there are **no `R-fix-needed` entries**.
- Fixtures are deterministic and regenerable with
  `node qa/complex-6/make-fixtures.mjs` (11 CSVs under
  `qa/complex-6/fixtures/`).
- Manual spreadsheet work is made explicit rather than hidden: arcsin/logit/
  sqrt transforms, phase fractions, viable/dead collapsing, plating efficiency,
  surviving fraction, event-level Fisher tables, per-organoid growth rates, and
  recovery half-times are ordinary computed columns or QA-built tables. They
  are workarounds, not native darkn formula/model support.

### Headline results

| Workflow | Result | Main gap |
|---|---|---|
| C053 flow percent-positive | **Choice flips the conclusion** — Welch p: raw **0.04487**, sqrt 0.04804, **arcsin 0.03444**, **log10/ln 0.05163**, **logit 0.05664** | arcsin/logit/sqrt are not column transforms; asin is not even legal in custom equations; no bounded-percentage teaching |
| C054 cell-cycle distribution | **Pass** — control-profile GOF rejects DrugA (χ² 171.220, p = 6.61×10⁻³⁸) and DrugB (χ² 853.309, p = 5.08×10⁻¹⁸⁶); all nine phase t-tests match base R | Fractions, control profile, expected counts, and per-phase tables are manual |
| C055 apoptosis collapse + Fisher | **Pass numerically** — Control vs DrugX OR **3.04752**, p = 1.50×10⁻⁸⁶; vs DrugY OR **5.64977**, p = 2.03×10⁻²³³; logistic ORs agree | Fisher needs event-level row/column factors; four summary counts per condition must be expanded to 4,000 rows per comparison |
| C056 transfection optimization | **Transform flips the top-two Tukey call** — Reagent5−Reagent4 adjusted p: raw **0.06490**, log10 0.62269, sqrt 0.27263, **arcsin 0.001499**, **logit 1.15×10⁻⁵** | No native arcsin/logit; no guidance that a near-ceiling proportion comparison needs a variance-stabilizing scale |
| C057 colony formation / overdispersion | **Pass with warnings the app does not give** — DrugB−DrugA Tukey p **0.18167 raw** vs **4.93×10⁻¹⁰ log10**; Shapiro raw Control **0.01745**, DrugB **0.00500**; log10 0.16844 / 0.06296; variance/mean 14.65 / 8.04 | No automatic normality or overdispersion gate and no Poisson/NB alternative; plating efficiency/SF are manual ratios |
| C058 wound assay pseudoreplication | **Quantified** — naive field ANOVA **p = 0.002144**, F = 10.5808; well-means ANOVA and mixed model **p = 0.14302**; ICC **0.89889** (well variance 125.180, residual 14.0814); 48 fields / 12 wells | Field is the observation, so literal field-as-random-intercept is rejected; ICC must be computed by hand; naive field ANOVA is easy to reach |
| C059 organoid growth + count probe | **Pass by manual chain** — line rates k = 0.17360, 0.24333, 0.12966; rate mixed line p = 3.06×10⁻¹⁷, batch ICC **0.36224**; day-14 mixed line p = 2.46×10⁻¹⁵; count LineC Shapiro raw **0.01383**, log10 **0.36032**, variance/mean **19.4** | Per-organoid rate extraction, rate table, and half-time/ICC derivation are manual; only 3 batches, with no small-random-effect warning |
| C060 EdU boundary values | **Same conclusion, different n** — raw/arcsin/logit/sqrt p = 5.81×10⁻⁶, 2.74×10⁻⁵, 2.90×10⁻⁴, 2.78×10⁻⁸; log10 p = 1.52×10⁻¹¹ but **control n = 9, not 10** | Native log10/ln turn 0% into null and the t-test silently drops it: `warnings` is empty |
| C061 transwell pseudoreplication | **Quantified** — naive field ANOVA **p = 0.005123**, F = 8.95517; well-means/mixed **p = 0.11398**; ICC **0.84458** (well variance 301.596, residual 55.500); 36 fields / 12 wells | Same missing aggregation/ICC guidance as C058; count outcome has no count-model alternative |
| C062 washout recovery | **Pass by manual chain** — k = 0.752683, 0.330888, 0.131172 h⁻¹; t½ = **0.920902, 2.09481, 5.28425 h**; per-well t½ ANOVA p = **1.91×10⁻⁷**; R² 0.988–0.998 | No recovery model template, half-life output, or per-well t½ table; all are manual custom-fit follow-up |

## Findings by severity

### F-C6-01 — High: proportion transforms are missing exactly where they change the answer

**Affects:** C053, C056, C060 (special focus C053/C056).

`ColumnTransform` only supports `log10`, `ln`, z-score, and percent-of-max.
Dispatching `column/addDerived` with `arcsin`, `sqrt`, `logit`, or `arcsinSqrt`
returns the identical project (asserted). The custom-equation grammar used by
`customFit` permits `sqrt` and `log`, but only as terms of a nonlinear
regression model, not as a column transform; `asin` is not whitelisted at all,
so even the model-equation route cannot express the classic arcsin-square-root
transform.

This is not cosmetic. In C053, raw and arcsin Welch tests are below 0.05 while
log10/ln and logit are above it (0.04487 / 0.03444 vs 0.05163 / 0.05664). In
C056's five-group Tukey family, raw gives Reagent5−Reagent4 p = 0.06490 and
log10 gives 0.62269, while arcsin and logit give 0.001499 and 1.15×10⁻⁵. The
fixture's scientific recommendation (which reagent wins) therefore depends on
a transform the app cannot perform, with no prompt that the choice matters.

**Recommendation:** add audited `arcsinSqrt` and `logit` (with explicit
boundary policy) derived transforms for proportion/percentage columns, plus
`sqrt`; expose them in the analysis dialog's transform suggestions for bounded
endpoints. Until then, a teaching callout should state that log is not the
default variance-stabilizing transform for percentages and that the scale must
be chosen before looking at the p-value.

### F-C6-02 — High: a 0% observation disappears through native log without any warning

**Affects:** C060 (and any zero-containing percentage/count series).

A derived `log10` of 0 becomes null. `buildAnalysisRequest` then sends 9
control values instead of 10. The null is classified as missing, not as a
non-numeric exclusion, so the request's `warnings` array is empty (asserted).
The result is a valid-looking t-test with silently changed n, from 10 to 9,
and p = 1.52×10⁻¹¹; the raw, arcsin, clamped-logit, and sqrt tests all retain
10/10 observations.

**Recommendation:** when a transform maps a finite input to null/non-finite,
mark the derived cell as an excluded-with-reason value and surface a warning
such as “log10 undefined at 0; 1 control observation excluded.” Apply the same
policy to logit at 0/100 and to division by zero in future formula columns.

### F-C6-03 — High: technical replicates make naive field ANOVA anti-conservative; ICC is invisible

**Affects:** C058, C061 (special focus).

Both fixtures have fields nested in wells and substantial well clustering:

- C058: naive field ANOVA p = **0.002144**; well-means ANOVA and
  `ClosurePct ~ Condition + (1|Well)` both give **0.14302**. ICC = **0.89889**.
- C061: naive field ANOVA p = **0.005123**; well-means/mixed give **0.11398**.
  ICC = **0.84458**.

The naive analysis treats 48 (C058) or 36 (C061) fields as independent when
there are only 12 biological replicates. The mixed model is numerically
correct and matches `lme4`/`emmeans`; the problem is workflow and reporting.
`ResultsView` renders “Subject variance” and “Residual variance” but no ICC,
so the user must calculate `varSubject/(varSubject+varResidual)` manually.
Literal “field as the random intercept” is also wrong: each field is one
observation, and production rejects it with a clear subject-count error
(asserted). The correct random intercept is well, with field remaining the
observation.

**Recommendation:** teach and, where possible, enforce the unit of
replication. When a table has both field and well identifiers, offer a
“fields nested in wells” path that either averages fields per well or builds
the mixed model with well as subject. Show ICC (with a short interpretation)
next to the variance components. Warn when a naive analysis ignores a
available nesting column.

### F-C6-04 — Major: Fisher's exact test has no summary-table entry point

**Affects:** C055.

The apoptosis workflow starts with four quadrant counts per sample. After
collapsing to viable/dead, the natural input is a 2×2 summary matrix. The
`fisherRxC` builder instead requires a row-factor column and a column-factor
column, so the QA harness had to expand the aggregate counts into 4,000
event-level rows per drug comparison (asserted by construction).

The production Fisher p-values and odds ratios then match `fisher.test`
exactly, and the logistic binary-outcome cross-check matches `glm`. This is an
input-shape problem, not an R problem.

**Recommendation:** accept a 2×2 (or R×C) count matrix directly, with explicit
row/column labels and orientation, while retaining the event-level path. Also
offer a “collapse categories” helper for the Live/Early vs Late/Dead pattern.

### F-C6-05 — Major: no normality/overdispersion gate or count-model alternative

**Affects:** C057, C059 count probe, C061.

`normality` exists as a separate method, but t-test/ANOVA do not use it. C057
returns a highly significant raw ANOVA (p = 6.02×10⁻¹¹) even though raw
Control and DrugB counts fail Shapiro (0.01745 and 0.00500) and are strongly
overdispersed (variance/mean 14.65 and 8.04). The log10 analysis is more
appropriate here and changes DrugB−DrugA Tukey from 0.18167 to 4.93×10⁻¹⁰,
but the app does not prompt for that check.

C059's count probe shows the same issue from the other side: LineC raw
Shapiro p = 0.01383, log10 p = 0.36032, variance/mean = 19.4, while raw and
log ANOVAs are both significant (0.00250 and 0.00213). C061 is also a count
outcome, but the only offered routes are naive ANOVA or a Gaussian
random-intercept model.

**Recommendation:** attach non-blocking diagnostics to t-test/ANOVA results
(Shapiro per group, variance/mean for counts, residual Q–Q), and add
count-aware models (at least Poisson and negative-binomial GLMs, with a
random-intercept option where feasible). Keep the raw result available, but
make the assumption check part of the default workflow rather than a separate
hunt.

### F-C6-06 — Medium: growth-rate and half-time analyses are multi-table manual chains

**Affects:** C059, C062.

The production custom fitter is accurate: per-line `y0*exp(k*x)` and per-well
`B-A*exp(-k*x)` fits match independent `nls`, with C062 R² 0.988–0.998. But the
workflow stops there. The QA harness must:

1. fit each organoid/well separately (27 + 12 fits);
2. transcribe the `k` estimates into new tables with line/batch or
   concentration labels;
3. compute `t½ = ln2/k` manually;
4. run the mixed model or ANOVA on those derived tables.

C059's rate model (line fixed, batch random) and C062's per-well half-time
ANOVA are then straightforward and match base R. The friction is the manual
rate/half-time extraction and the absence of a growth/recovery template.

**Recommendation:** offer model templates (“exponential growth”,
“exponential recovery to plateau”) that fit all subjects, return a per-subject
parameter table, derive requested quantities such as doubling time or t½ with
CI transforms, and feed a selected parameter directly into a grouped or mixed
model.

### F-C6-07 — Medium: small random-effect designs get no stability warning

**Affects:** C059 (3 batches), and to a lesser extent C058/C061 (12 wells).

The mixed model returns variance components even with only three batch levels.
C059's batch ICC of 0.362 is computed from a variance estimated on 2 residual
df; C058/C061 have 10 denominator df for the group effect. The app reports
these without a warning about the small number of random-effect levels.

**Recommendation:** report the number of random-effect levels and denominator
df prominently; warn below roughly 5–6 levels that the variance/ICC is
exploratory and that the design, not more fields per well, is the limiting
factor.

### F-C6-08 — Low: report-ready back-transforms and labels remain manual

**Affects:** C053, C056, C062.

Arcsin-scale means must be back-transformed (`sin(mean)^2 × 100`) before the
bar figure, and half-times must be derived from `k`. Graphs themselves are
correct once the right columns exist (bar, row-label bar, grouped bar, and
line models are asserted), but there is no model-aware “show on the original
percent scale” option.

## Teaching points the app should surface

1. **Bounded percentages are not ordinary continuous measurements.** Near
   0%/100%, choose arcsin-square-root or a boundary-aware logit deliberately;
   show the transformed-scale result alongside the raw-scale result.
2. **A derived log can remove data.** 0% is undefined on a log scale; report
   the exclusion explicitly rather than silently changing n.
3. **Fields are usually subsamples, not biological replicates.** Use well
   means for a simple analysis or a well random intercept for a mixed model;
   never use field as a random intercept when each field is one row.
4. **Report ICC with clustered data.** C058/C061 show how ICC 0.84–0.90 turns
   nominally significant field ANOVAs into non-significant well-level results.
5. **Counts need distribution checks.** Variance/mean > 1 and skewed raw counts
   argue against plain ANOVA; log can help but should be justified, and
   Poisson/NB models are preferable when available.
6. **Fit growth/recovery per experimental unit first.** Model the resulting
   rates/half-times with treatment fixed and batch/well random; do not treat
   repeated time points as independent observations.
7. **Fisher from a summary table is normal.** Users should not need to expand
   thousands of events just to reproduce a 2×2 exact test.

## Manual workarounds disclosed

- C053/C056/C060: arcsin, logit (clamped for C060), and sqrt computed columns;
  native log10/ln through `column/addDerived`.
- C054: phase fractions, control mean profile, expected counts, and a wide
  per-phase table.
- C055: viable/dead columns, aggregate counts, and event-level expansion for
  Fisher/logistic.
- C057: plating efficiency, surviving fraction, log10 surviving fractions,
  count-wide table, and Shapiro/Wilcoxon sensitivity checks.
- C058/C061: well-mean tables, naive field ANOVAs, and manual ICC from
  variance components.
- C059: 27 per-organoid `customFit` rates, a rate table with line/batch
  labels, a day-14 table, and separate overdispersed-count fixture.
- C062: 12 per-well recovery fits, `t½ = ln2/k`, and a concentration-wide
  half-time table.

## R-side issues (`R-fix-needed`)

None reproduced. Production `ttestUnpaired`, `anovaOne` (including Tukey),
`gofChisq`, `fisherRxC`, `logistic`, `mixedModel`, `wilcoxonRankSum`,
`normality`, and `customFit` outputs all matched independent base-R
computations within the stated tolerances. The gaps above are app-side input
shape, transform coverage, diagnostics, and reporting issues.