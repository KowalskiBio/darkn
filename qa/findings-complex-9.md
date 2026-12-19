# Overnight QA batch 9 — C079–C088 (stability, validation & QC)

## Scope and verdict

Batch 9 exercised the real import → reducer → request-builder → R dispatch →
graph/result/report path for workflows 79–88 in `qa/approaches_complex.txt`
(tracked here as C079–C088):

```
CSV fixture -> parseDelimitedText/buildDataSheet (real import)
-> projectReducer native percent-of-max probes plus explicit computed columns
   for baseline ratios, recovery, QC thresholds/flags, BA axes, matrix/group
   series, and ROUT-cleaned values
-> buildAnalysisRequest (real repeated-measures ANOVA, nonlinear regression,
   linear regression, ANCOVA, two-way ANOVA, describe, Shapiro-Wilk, Grubbs,
   ROUT, Deming, Passing-Bablok, Bland-Altman, and correlation-matrix
   contracts)
-> r/darkn.R over the stdio JSON-lines protocol
-> buildPlotModel (bar, grouped bar, scatter, box), ResultsView, and
   buildProjectReport
```

- **33/33 Vitest assertions pass** (`qa/complex-9/batch9.test.ts`).
- **593/593 independent base-R checks pass** (`qa/complex-9/batch9.R`) across
  **97 real stdio requests**: 95 initial dispatches plus the two
  data-dependent C088 cleaned-data dispatches.
- **This batch treated `r/darkn.R` as read-only and did not modify it.** No
  R-side numerical defect was reproduced in the version exercised, so there
  are **no `R-fix-needed` entries**. All production estimates, intervals, test
  statistics, p-values, outlier indices, and agreement statistics checked
  against independent references passed.
- Fixtures are deterministic and regenerable with
  `node qa/complex-9/make-fixtures.mjs` (10 CSVs under
  `qa/complex-9/fixtures/`). Regenerating all ten left every SHA-256 hash
  unchanged.
- The fixtures contain the requested designs: 10 aliquots × 4 freeze-thaw
  cycles; 24 bench-hold aliquots; 6 samples × 5 dilutions; 48 buffer/serum
  spikes; 3 days × 3 operators × 2 levels × 2 replicates; 12 blanks + 36 low
  calibrators; 20 plates × triplicates with one planted outlier; 40 reader
  pairs; a 2 × 2 robustness grid with five replicates per cell; and 120
  donors with three planted outliers.
- Unsupported spreadsheet operations are materialized as ordinary computed
  columns and disclosed below. They are manual workarounds, not native darkn
  formula/QC support.

### Headline results

| Workflow | Works | Fails / manual work | Severity |
|---|---|---|---|
| C079 freeze-thaw | Real repeated-measures ANOVA: F = **191.5532**, df = **3/27**, p = **2.64×10⁻¹⁸**; six paired follow-ups and real 4-series bar graph; ResultsView renders | Native percent-of-max is not percent-of-baseline; per-row ratios and mean-CI acceptance are manual; no native RM Tukey, so paired t + manual Bonferroni is used | **Major** |
| C080 bench stability | Real exponential decay fit (R² = **0.9733195**) and percent-remaining CIs; 8 h OOS is detected; scatter and nonlinear results render | Baseline denominator, k, half-life, and 80% gate are manual; no derived-parameter CI propagation | **Medium** |
| C081 dilution linearity | Real regression (R² = **0.9989116**) and 11 recovery t-tests; identity/fitted lines and 30-point graph work | Recovery ratios and slope-vs-1 decision are manual; native slope p-value tests slope = 0, not 1; slope CI excludes 1 and 16× recovery fails | **Major** |
| C082 matrix effect | Real ANCOVA interaction (p = **5.89×10⁻²⁶**) and matrix-specific regressions; buffer passes, serum fails; two-series scatter works | Matrix-masked Y columns, recovery ratios, and fit annotations are manual; additive ANCOVA is not valid under non-parallel slopes | **Major** |
| C083 inter-day precision | Real two-way ANOVA at both levels; day, operator, and interaction are all estimable; SS/MS/df/F/p and R² match base R | Random-effect variance components and CV% are manual expected-MS calculations; level-specific tables and grouped/box views are manual | **Major** |
| C084 LOD/LOQ | Real blank describe/Shapiro and calibration regression; signal/concentration thresholds and all detection rates verified; 3-series calibration graph | mean+3SD, mean+10SD, 0/1 flags, concentration conversion, and detection-rate audit are manual computed columns/rules | **Major** |
| C085 outlier policy | All 40 Grubbs dispatches (20 two-sided + 20 one-sided) match independent closed forms; triplicate graph, 20 Results sheets, and report render | No row-wise plate sweep or sweep-level multiplicity control; tail mode is not exposed by the builder; only planted P07 is excluded, with scientific justification | **Major** |
| C086 instrument comparison | Deming, Passing-Bablok, Bland-Altman, and correlation all match independent references; four Results sheets and two graphs render into the report | BA axes, identity/Deming/PB fits, and bias/LoA reference segments are materialized manually; interchangeability decision is external | **Medium** |
| C087 robustness mini-DoE | Real two-way ANOVA detects pH × temperature interaction (p = **0.000493**); robustness claim correctly fails; grouped graph/result render | Temperature-specific Y series and simple-effect contrast are manual; native posthoc has two main-effect families, not the requested interaction slice | **Medium** |
| C088 reference range | Real describe/Shapiro/ROUT, then a real second dispatch after cleaning; n = 120 → 117; raw Shapiro rejects, clean Shapiro passes; box/report render | ROUT-to-clean-table and central-95% interval construction are manual; describe's CI is a CI for the mean, not a reference interval | **High** |

## Explicit acceptance decisions

These decisions are QA-authored rules recorded in `out/summary.json`; they are
not reusable darkn acceptance gates.

### C079 — freeze-thaw

The acceptance rule is **lower 95% confidence bound for mean percent of
Cycle0 ≥ 90%**. Ratios are computed per aliquot, not from the column maximum.

| Cycle | Mean % of Cycle0 | 95% CI | Decision |
|---|---:|---:|---|
| Cycle1 | 98.8235 | 97.4839–100.1630 | **Pass** |
| Cycle2 | 94.3448 | 93.2596–95.4301 | **Pass** |
| Cycle3 | 85.9798 | 84.4809–87.4786 | **Fail** |

The repeated-measures test is strongly significant, and only Cycle0–Cycle1 is
non-significant among the six paired follow-ups (p = 0.08292839). The other
five raw paired p-values are below 0.001 and remain below 0.001 after manual
Bonferroni multiplication by six. These are paired-t follow-ups, **not
RM-Tukey**.

### C080 — bench stability

The acceptance rule is **lower 95% confidence bound for mean percent remaining
≥ 80%**. Each aliquot at a timepoint is divided by the mean 0 h concentration,
which is appropriate for these independent bench-hold aliquots.

| Time | Mean % remaining | 95% CI | Decision |
|---|---:|---:|---|
| 0 h | 100.0000 | 98.2894–101.7106 | **Pass** |
| 2 h | 90.8427 | 88.2565–93.4288 | **Pass** |
| 4 h | 83.7555 | 81.5134–85.9976 | **Pass** |
| 8 h | 70.6811 | 69.3730–71.9893 | **Fail / OOS** |

The native exponential fit gives Asym = 26.24968, R0 = 100.3232, and
lrc = −2.766605. The manually derived rate and half-life are
**k = exp(lrc) = 0.0629 h⁻¹** and **t½ = ln(2)/k = 11.0242 h**. No native
CI propagation to k or t½ exists. Both the Asym and lrc lower profile limits
are `NA` in base R's `confint()` and serialize as `null`; the upper limits are
53.48284 and −2.083006 respectively. This is an unbounded/unavailable profile
limit, not an R arithmetic failure.

### C081 — dilution linearity

The native slope is **1.014902**, with 95% CI **1.001934–1.027870** and
R² = **0.9989116**. The slope-vs-1 rule is CI containment, so the slope gate
**fails**: the interval is wholly above 1. The native regression p-value
(4.89×10⁻⁴³) tests slope = 0 and must not be repurposed as a slope-vs-1 test.

For the dilution recovery decision, the QA rule is mean recovery in 90–110%
and a non-significant one-sample t-test versus 100%:

| Dilution | Mean recovery % | 95% CI | p vs 100% | Decision |
|---|---:|---:|---:|---|
| 1× | 100.0974 | 97.8635–102.3312 | 0.9152 | **Pass** |
| 2× | 99.2551 | 98.1827–100.3275 | 0.1342 | **Pass** |
| 4× | 98.6179 | 95.5021–101.7338 | 0.3059 | **Pass** |
| 8× | 98.9363 | 97.6256–100.2471 | 0.0914 | **Pass** |
| 16× | 88.9958 | 87.4392–90.5525 | 9.27×10⁻⁶ | **Fail** |

All six per-sample recovery tests were also dispatched and independently
matched base R. The native `Observed (% of max)` column divides by the largest
observed response; it is not observed/expected recovery.

### C082 — matrix effect

The parallel-slope ANCOVA interaction `x:grpSerum` is **−0.1333097** with
p = **5.89×10⁻²⁶**. A common-slope additive model is therefore not an
acceptable substitute, even though its Serum coefficient is significant
(p = 1.286×10⁻⁷).

| Matrix | Slope (95% CI) | Mean recovery % (95% CI) | p vs 100% | Decision |
|---|---|---|---|---|
| Buffer | 0.9942865 (0.9860613–1.002512) | 100.0241 (99.1190–100.9291) | 0.9566 | **Pass** |
| Serum | 0.8609767 (0.8520251–0.8699284) | 85.9415 (84.9149–86.9681) | 2.18×10⁻¹⁹ | **Fail** |

Buffer is compatible with slope 1 and 90–110% recovery; serum has both a
non-unit slope and an approximately 14% low recovery bias. Matrix-specific
Y columns are needed because the XY scatter builder does not split one Y
series by a label column.

### C083 — inter-day precision

There is no preset precision limit in the workflow, so no pass/fail label is
invented. The decision support is the estimable two-way decomposition plus
CV%. Both levels have day, operator, and interaction p-values below 0.05:

| Level | Day p | Operator p | Interaction p | R² | CV% |
|---|---:|---:|---:|---:|---:|
| Low | 0.01574494 | 2.060×10⁻⁵ | 0.01506342 | 0.933385 | 2.2307 |
| High | 5.212×10⁻⁸ | 0.0005909381 | 0.0213708 | 0.9791543 | 3.2839 |

Manual expected-mean-square components (with two replicates per cell) are:

| Level | Day | Operator | Day × operator | Residual |
|---|---:|---:|---:|---:|
| Low | 0.0013 | 0.0416 | 0.0146 | 0.0063 |
| High | 12.6319 | 0.9960 | 0.8514 | 0.4272 |

The formulas are `max(0, (MS_day − MS_AB) / 6)`,
`max(0, (MS_operator − MS_AB) / 6)`,
`max(0, (MS_AB − MS_residual) / 2)`, and `MS_residual`. Native output stops at
SS/MS/df/F/p and does not return variance components, ICCs, or CV%.

### C084 — LOD/LOQ

The 12 blanks give mean **0.05551425**, SD **0.01007742**, and Shapiro
p = **0.5077294**. The low calibration fit gives intercept **0.0506338**,
slope **0.1989684**, and R² = **0.9984111**.

| Quantity | Signal | Concentration |
|---|---:|---:|
| LOD = blank mean + 3 SD | 0.0857465 | 0.1764738 |
| LOQ = blank mean + 10 SD | 0.1562884 | 0.5310120 |

Detection-rate audit (six calibrators per level, strict `signal > threshold`):

| Concentration | Above LOD | Above LOQ |
|---|---:|---:|
| 0.1 | 0% | 0% |
| 0.2 | 83.3% | 0% |
| 0.5 | 100% | 50% |
| 1.0 | 100% | 100% |
| 2.0 | 100% | 100% |
| 5.0 | 100% | 100% |

No blank crosses the LOD. The formula thresholds are valid descriptive
estimates, but a high-hit-rate empirical claim is only supported at higher
levels: 0.2 has only 5/6 (83.3%) LOD detection in this fixture, and 0.5
reaches only 3/6 (50%) above LOQ. The defensible observed-level choices are
approximately **0.5 for LOD** and **1.0 for LOQ**, rather than treating the
interpolated concentrations as automatic validated limits.

### C085 — outlier policy

The per-plate two-sided sweep flags **P02, P07, P08**; one-sided probing adds
**P16**. P07 is the planted P07/Rep2 = **1.8** well (G = **1.154423**,
two-sided critical = **1.154305**, p = **0.04186637**). The one-sided
critical/p are 1.153118 and 0.02093319, exactly half the two-sided p.

The other flags are tiny absolute effects in n = 3 triplicates:

| Plate | Flagged value | Absolute departure from plate mean | Two-sided p | Disposition |
|---|---:|---:|---:|---|
| P02 | 1.007539 | 0.011139 | 0.04859396 | Investigate; do not auto-exclude |
| P07 | 1.800000 | 0.526667 | 0.04186637 | **Exclude: planted, assignable large error** |
| P08 | 1.006693 | 0.007788 | 0.005663352 | Investigate; do not auto-exclude |
| P16 | 0.980366 (one-sided only) | 0.004177 | 0.06544743 two-sided | No exclusion |

There is no sweep-level multiplicity adjustment. A 20-test Bonferroni review
would make even P07's adjusted p 0.8373, so the exclusion is not justified by
an unadjusted p alone. It is justified here by the known, large, assignable
well error plus the sensitivity analysis. The n = 3 false-positive behavior
is a QC/multiplicity finding, not an R defect.

### C086 — instrument comparison

The readers are **not interchangeable**, despite r = **0.9990988**
(p = 9.27×10⁻⁵⁴, n = 40):

| Method | Result |
|---|---|
| Deming | slope **1.04806**, 95% CI **1.033438–1.062682**; intercept −0.13044 |
| Passing-Bablok | slope **1.050547**, 95% CI **1.033532–1.064904**; intercept −0.6037586; 780 pairwise slopes |
| Bland-Altman (A−B) | bias **−4.785855**, SD **3.708207**, LoA **−12.05394 to 2.482231** |
| BA bias CI / bias % | **−5.971797 to −3.599913** / **−4.571548%** |

Both slope CIs exclude 1 and the BA bias CI excludes 0. High correlation
establishes association, not agreement. The graph contains identity, Deming,
and Passing-Bablok lines; the BA graph contains bias and both LoA lines.

### C087 — robustness mini-DoE

**The robustness claim fails.** pH is significant (p = **1.612×10⁻⁵**),
temperature is not (p = **0.08054772**), but the pH × temperature interaction
is significant (p = **0.0004930093**, F = 18.94963, df = 1/16, R² =
**0.7875724**). The manual interaction contrast is **6.1371 activity units**.
A non-significant temperature main effect cannot override that interaction.

### C088 — reference range

Raw n = 120 has mean **5.043946**, SD **0.7385511**, mean-CI
**4.910447–5.177445**, and Shapiro p = **4.063×10⁻⁶**. ROUT at Q = 1%
identifies one-based indices **17, 63, 101** with values **2.4, 7.9, 8.3**.
Independent 1.5×IQR fences select the same three values on this fixture; this
agreement is not claimed as a general ROUT/fence equivalence.

A second real dispatch after removing those rows gives n = **117**, mean
**5.014304**, SD **0.5802591**, and Shapiro p = **0.214594**. The documented
central-95% intervals are:

| Construction | Lower | Upper |
|---|---:|---:|
| Parametric, clean mean ± 1.96 SD | 3.8770 | 6.1516 |
| Empirical, clean type-7 2.5th/97.5th percentiles | 3.989455 | 6.300489 |

These are manual reference-interval calculations. Native `describe` returns a
CI for the mean and has no central-95% reference-limit field.

## Findings by severity

### F-C9-01 — High: acceptance limits and rule-based QC flags are not reusable gates (GAP-6 / GAP-10)

**Affects:** C079–C084 and C086–C088.

Every workflow has a defensible numerical decision above, but the application
does not persist the rule that produced it. The harness computes thresholds,
0/1 flags, recovery ratios, and confidence-bound comparisons as ordinary
columns, then records `pass`/`fail` in evidence JSON. Graph annotations and
Results sheets can display the limit, but they do not create a reusable
acceptance object that re-evaluates when data or limits change.

This matters most for C084 and C085, where a flag is not synonymous with an
exclusion. C084 needs threshold crossing plus detection-rate context; C085
needs effect size, assignable cause, and multiplicity context. C079–C082 and
C086–C087 similarly require manually coded confidence/recovery/interaction
rules.

**Recommendation:** add versioned QC rules with explicit inputs, limits,
missing-data policy, and outcomes (`pass`, `fail`, `review`). Support
mean/CI-versus-limit, recovery windows, slope-versus-1, threshold crossing,
and interaction-aware rules. Permit a rule to create a flag without
automatically deleting a well or sample.

### F-C9-02 — High: ROUT cleanup is not a chainable result-to-sheet operation (GAP-5)

**Affects:** C088 (special focus).

The ROUT calculation itself is correct, but its outlier indices cannot be
applied directly to the source table to produce a cleaned dataset. The
harness must read the real response, translate one-based indices to row
positions, filter donor IDs and values in TypeScript, create a new table, and
launch a second R batch for `describe` and `normality`. The same missing glue
prevents a native “central 95%” result.

This is a provenance and reproducibility gap, not just extra clicks. A manual
copy can silently use stale outlier indices after the source data changes.
The test therefore verifies the complete two-batch chain rather than treating
the raw ROUT result as a finished reference-range analysis.

**Recommendation:** add a chainable “exclude flagged rows into new table”
action that preserves donor IDs and records the source result/rule. Add a
reference-interval method that returns n, exclusions, parametric and
nonparametric central intervals, and the normality diagnostics used to choose
between them.

### F-C9-03 — Major: ratio, threshold, row-wise, and masked-series formulas are still missing (GAP-1 / GAP-2)

**Affects:** C079, C080, C081, C082, C084, C086, and C087.

The native derived-column layer cannot express the central quantities in these
workflows:

- C079 needs `100 * CycleN / Cycle0` per aliquot. Native `percentOfMax`
  instead computes `100 * CycleN / max(CycleN)`. The two columns are
  numerically different and answer different questions.
- C080 needs concentration divided by the 0 h baseline mean.
- C081 needs `100 * Observed / Expected`; C082 needs
  `100 * Measured / Spike`.
- C084 needs blank mean + 3 SD, blank mean + 10 SD, concentration conversion
  through `(signal − intercept) / slope`, and row-wise threshold flags.
- C086 needs `(A + B) / 2` and `A − B` axes. Native BA also returns pair rows,
  but a graph spec cannot reference those result rows directly.
- C082 and C087 need label-masked series for matrix/temperature overlays.

The harness therefore appends ordinary computed columns through the real
reducer. That makes the calculations auditable but loses formula provenance
and requires manual regeneration when inputs change.

**Recommendation:** implement a safe formula-derived column with column
references, constants, arithmetic, comparisons, conditional expressions, and
aggregate references. Add row-wise helpers for ratio, mean/SD, threshold
flag, and label-masked series. This is the common fix for GAP-1/GAP-2 rather
than separate one-off transforms.

### F-C9-04 — Major: C085 has no native triplicate sweep or multiplicity-aware exclusion workflow (GAP-2 / GAP-6)

**Affects:** C085 (special focus).

Grubbs accepts one value vector per dispatch. A 20-row plate table cannot say
“test Rep1–Rep3 within each row.” The harness builds 20 one-column tables and
sends 20 real requests; one-sided probes require a second 20-request batch.
The builder also exposes no `twoSided` option (`supportsTails: false`), so the
one-sided requests use raw protocol parameters.

The resulting sweep has no family-level error control or exception queue. As
the P02/P08/P16 examples show, a per-test flag at n = 3 can be driven by a
very small absolute effect. Conversely, applying a blanket 20-test Bonferroni
rule would hide the planted P07 error. The application needs to preserve both
the statistical flag and the scientific disposition rather than treating one
as the other.

**Recommendation:** add a row-wise Grubbs sweep over selected triplicate
columns with plate IDs, raw and multiplicity-adjusted p-values, absolute
effect sizes, and configurable tail mode. Add an exclusion review table with
reason, operator, and audit trail. Keep “flagged” and “excluded” as separate
states.

### F-C9-05 — Major: requested inferential contrasts need manual construction

**Affects:** C079 and C081.

C079's repeated-measures result contains the omnibus F test, df, p, group
statistics, and a sphericity note, but no Tukey/posthoc family. The six paired
t-tests used here are a reasonable complete follow-up family and are
independently verified, but they are not RM-Tukey and must not be labeled as
such. Sphericity corrections are also not applied.

C081's `linreg` returns the slope, CI, and a p-value for the usual zero-slope
null. The workflow asks for slope versus 1. CI containment answers that
question correctly, but it is a manual rule. This distinction is easy to miss
because the zero-slope p-value is overwhelmingly significant while the
requested slope-vs-1 gate fails.

**Recommendation:** add repeated-measures posthoc output with an explicitly
named adjustment and preserve the omnibus result. For regression, offer an
explicit null-slope option (or a slope-equivalence test) so the result and
p-value state which hypothesis was tested.

### F-C9-06 — Major: C083 variance components and precision summaries are not native results

**Affects:** C083.

The two-way ANOVA is complete and correct, but the workflow's actual precision
question requires expected-mean-square algebra. The harness derives day,
operator, interaction, and residual components separately at each level, and
computes CV% from `describe`-equivalent mean/SD values. None of those derived
quantities is present in the native `anovaTwo` result.

The fixture also demonstrates why total CV alone is insufficient: at the Low
level operator variance dominates day variance, while at High the day
component dominates. A single pass/fail CV would conceal that reversal.

**Recommendation:** add a variance-components result for replicated factorial
designs with expected-MS formulas, optional random-effect declarations,
nonnegative truncation, and per-component percent contribution. Include CV%
and configurable precision limits in the same result.

### F-C9-07 — Medium: method-comparison and DoE graphs need result/graph glue (GAP-5)

**Affects:** C082, C086, C087, and C088.

The real graph builders work after manual preparation, but they cannot consume
the most relevant result fields directly:

- C082 needs two matrix-masked Y columns for two regression series.
- C086 needs BA mean/difference columns, then manually drawn identity, Deming,
  PB, bias, and LoA segments.
- C087 needs temperature-masked activity columns for the grouped 2 × 2 view.
- C088 needs manually computed central-limit coordinates.

Line annotations also require finite `x`, `y`, `x2`, and `y2` coordinates.
Horizontal references were therefore drawn as finite segments across the data
extent, not as automatic infinite horizontal lines. The 20 C085 Grubbs Results
sheets, four C086 Results sheets, five C088 Results sheets, and associated
graphs do render into the real project report once assembled.

**Recommendation:** add result-to-table and graph-preset actions for
method-comparison/BA/reference-limit outputs, plus native horizontal reference
lines and label-series splitting for XY scatter and grouped bars.

### F-C9-08 — Medium: nonlinear derived parameters and unavailable profile limits need clearer semantics

**Affects:** C080.

The native exponential model reports Asym, R0, and lrc. Stability decisions
usually need k and t½, both of which are manual transformations here. Their
uncertainty is not propagated, so reporting a half-life with an unjustified
CI would be misleading.

The Asym and lrc lower profile limits are `NA` from base R's `confint()` for
this fit and serialize as `null`. The independent suite explicitly checks that
behavior. This is not an `R-fix-needed` item, but a UI should distinguish an
unbounded/unavailable profile limit from a missing computation and should not
silently substitute a Wald interval without labeling it.

**Recommendation:** add model-specific derived parameters (`k`, `t½`, and
where relevant t90) with documented transformations and optional
profile/bootstrap intervals. Preserve an explicit `unbounded`/`unavailable`
CI state rather than an ambiguous blank.

## R-fix-needed

**None.** `r/darkn.R` was treated as read-only by this batch. All 593
independent checks passed against direct base-R implementations:

- `aov(value ~ cycle + Error(subject/cycle))`, paired/one-sample `t.test`, and
  manual Bonferroni arithmetic for C079–C082 recovery/acceptance tests;
- `nls(..., SSasymp)`, `confint()`, `lm`, and ANCOVA interaction/additive
  models for C080–C082;
- two-way `aov` SS/MS/df/F/p decompositions for C083 and C087;
- blank `shapiro.test`, calibration `lm`, and manual threshold/detection
  references for C084;
- closed-form two-/one-sided Grubbs critical values and p-values for all 40
  C085 dispatches;
- independent Deming/Passing-Bablok slope/intercept/CI implementations,
  Bland-Altman mean/difference/LoA/CI calculations, and `cor.test` for C086;
- direct `describe` quantities, Shapiro-Wilk, and robust fence confirmation
  of the planted C088 outliers.

The C080 `null` profile bounds match base R's `NA` limits. C085's extra flags
are expected small-n, unadjusted-sweep behavior. C083/C088 missing convenience
results and the graph/acceptance gaps are application workflow gaps, not
incorrect R arithmetic.

## Manual workarounds disclosed

- **C079:** three per-aliquot percent-of-Cycle0 columns; native percent-of-max
  contrast probe; six paired t requests with manual Bonferroni; mean-CI
  acceptance rule; four-series bar graph and ResultsView render.
- **C080:** manual percent-remaining column and per-time tables; native
  exponential fit; manual k/half-life; per-time mean-CI decisions; raw decay
  scatter and nonlinear ResultsView render.
- **C081:** manual observed/expected recovery and native percent-of-max
  contrast probe; five dilution-level and six per-sample recovery tests;
  manual slope-vs-1 CI rule; identity and fitted-line annotations.
- **C082:** interaction and additive ANCOVA requests; matrix-specific tables
  and regressions; manual recovery ratios; two matrix-masked Y series and
  fitted-line annotations.
- **C083:** level-specific 3 × 3 × 2 tables; real two-way ANOVA and describe;
  manual expected-MS variance components and CV%; High-level box graph.
- **C084:** manual blank thresholds, concentration conversion, and 0/1 flags;
  real blank describe/Shapiro and calibration regression; manual detection
  audit; signal/LOD/LOQ three-series calibration graph.
- **C085:** 20 one-column triplicate tables and 40 real Grubbs dispatches;
  raw `twoSided:false` one-sided probes; manual flag tally, multiplicity
  discussion, and exclusion register; triplicate graph; 20 Results sheets and
  report assembly.
- **C086:** real Deming/PB/BA/correlation requests; manual BA axes and
  identity/fit/LoA graph segments; four Results sheets and two graph sheets
  in the real report.
- **C087:** real two-way ANOVA with Tukey transport probe; two
  temperature-masked Y columns for the 2 × 2 graph; manual simple-effect
  interaction contrast and robustness decision.
- **C088:** real describe/Shapiro/ROUT; manual index-to-row filtering and a
  second real clean describe/Shapiro batch; manual parametric/empirical
  central-95% intervals; box graph with finite limit segments; five Results
  sheets and graph in the report.

## Reproduction

```bash
node qa/complex-9/make-fixtures.mjs
npx vitest run qa/complex-9/batch9.test.ts
Rscript qa/complex-9/batch9.R
npx tsc --noEmit
```

`batch9.test.ts` writes `qa/complex-9/out/summary.json` and
`vitest-summary.json`. `batch9.R` writes `qa/complex-9/out/batch9-r.log` and
merges its `baseR` evidence into `summary.json`. The Vitest writer preserves
that merge on subsequent full-suite runs.

## Final repository checks

Run from `/Users/kowalski/Work/darkn`:

| Command | Result |
|---|---|
| `npx vitest run qa/complex-9/batch9.test.ts` | **33 passed, 0 failed** |
| `Rscript qa/complex-9/batch9.R` | **593 checks, 0 failures**, 97 real stdio requests |
| `npx tsc --noEmit` | **exit 0** |
| `Rscript r/test_methods.R` | **74 passed, 0 failed** |
| `bash scripts/e2e.sh` | **101 passed, 0 failed**, including batch-C protocol/numeric checks |
| `npx vitest run` | **48 files / 710 tests: 705 passed, 5 failed.** Batch 9's 33 tests pass. The five failures are parallel-agent files C020, C058, C060, C063, and C066, described below; they were not modified. |
| `git status --short` | Batch-9 additions are `qa/complex-9/` and this report. Other modified/untracked paths are parallel-agent work, including `r/darkn.R`, `r/test_methods.R`, `src/lib/analysis.ts`, `AnalysisDialog.tsx`, `ResultsView.tsx`, and several QA output/temp paths; none was edited by this batch |

The full suite prints expected jsdom canvas/`localStorage` warnings and
intentional Plotly error-boundary messages; they do not fail tests. The final
workspace-wide run did contain **five failures in three parallel-agent test
files**. They are stale assertions about behavior changed by parallel work,
not batch-9 failures, and were deliberately left untouched:

- `qa/complex-2/batch2.test.ts` C020 expected ANCOVA coefficient `ciLow` to be
  absent; it is now present.
- `qa/complex-6/batch6.test.ts` C058 expected no `ICC` label; ResultsView now
  renders it. C060 expected a silent log-boundary exclusion; an explicit
  non-finite-after-transform warning is now returned.
- `qa/complex-7/batch7.test.ts` C063 expected no `icc` field and C066 expected
  no ANCOVA coefficient `ciLow`; both are now present.

The corresponding parallel changes include `src/lib/analysis.ts` and
`r/darkn.R`, which were outside this batch's write scope. Batch 9's targeted
Vitest and independent R suites still pass against the final workspace. No
darkn server was started (stdio only), no server was left running, and no
commits were made.