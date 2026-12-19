# Overnight QA batch 4 — C035–C042 (dose-response & pharmacology)

## Scope and verdict

Batch 4 exercised the real pipeline for workflows 35–42 in
`qa/approaches_complex.txt` (tracked here as C035–C042):

```
CSV fixture -> parseDelimitedText/buildDataSheet (real import)
-> projectReducer derived columns (native log10 plus explicit no-op probes)
-> buildAnalysisRequest/buildCustomFitParams -> r/darkn.R over stdio JSON-lines
-> buildPlotModel (graphs.ts: SEM, overlays, log-dose axes, annotations,
   significance brackets) and ResultsView rendering
```

- **26/26 Vitest assertions pass** (`qa/complex-4/batch4.test.ts`).
- **119/119 independent base-R checks pass** (`qa/complex-4/batch4.R`), comparing
  production dispatch against direct `nls` (`SSfpl` on log10 dose and Gaussian),
  custom `nls`, `lm` kill slopes, Welch `t.test`, and `aov`/`TukeyHSD`.
- **`r/darkn.R` was not modified.** No R-side numerical defect was reproduced,
  so there are no `R-fix-needed` entries.
- Fixtures are deterministic and regenerable with
  `node qa/complex-4/make-fixtures.mjs` (13 CSVs under
  `qa/complex-4/fixtures/`). They include 10-dose series, replicate wells,
  separate blank wells, vehicle controls, a partial-agonist plateau, and a
  hormetic bell.
- Unsupported spreadsheet steps were materialized as explicit **manual
  computed columns** and the reducer was probed to prove that `subtract`,
  `divide`, `multiply`, `exp`, `ratio`, and `percentOfVehicle` are no-ops.
  Those columns are QA workarounds, not native darkn formula support.

### Headline results

| Workflow | Result | Main gap |
|---|---|---|
| C035 cytotoxicity IC50 | **Pass numerically** — top 100.0213, bottom 4.89962, IC50 **0.277900 µM (95% CI 0.269251–0.286856)**, Hill **1.18130 (1.14184–1.22244)**, R² 0.998958 | Blank/vehicle normalization is manual; ResultsView shows `xmid`/`scal`, not IC50/Hill or their CIs |
| C036 two-compound comparison | **Pass numerically** — replicated logIC50 Welch t = −5.66697, df 7.798, **p = 5.18×10⁻⁴**; geometric-mean IC50 ratio A/B = 0.90551 | 15/25 individual IC50 CI pairs overlap despite the significant replicated test; xmid values must be transcribed into a new table by hand |
| C037 full vs partial agonist | **Pass numerically** — full top **99.3678 (98.3683–100.3964)**, partial top **56.9204 (55.3770–58.6660)**; CIs do not overlap | `B` is top only because these curves increase; decreasing curves put top in `A`. No `Top`/`Emax` alias or cross-fit comparison |
| C038 hormetic bell | **Pass** — peak **6.99985 mg/kg (6.94699–7.05325)**, amplitude 149.058, sigma 4.03082, R² 0.998052 | Gaussian is empirical, not a mechanistic hormesis model; peak-dose band is a manual annotation |
| C039 MTT pipeline | **Pass with major awkwardness** — IC50 **0.459258 µM (0.434034–0.486243)**, Hill 1.04769, top 101.2298, bottom 6.73360; raw/normalized/fit/residual graphs assembled in a 2×2 layout | Blank subtraction and vehicle division are unavailable as derived transforms; every normalization step is a manual computed column |
| C040 Chou–Talalay CI | **Pass by manual chain** — mean CI = 0.533, 0.706, 0.853, 1.010, 1.253, 1.614 across the six combination levels | Eight manual derived columns are required; no native Fa inversion, CI calculation, CI–Fa plot, or uncertainty propagation |
| C041 time-kill | **Pass** — slopes Control 0.084185, DrugA 0.011195, DrugB −0.307995, DrugC −0.462817 log10 CFU/h; ANOVA F(3,12) = **1394.09**, p = 1.61×10⁻¹⁵; 12 h reductions +1.010, +0.134, −3.696, −5.554 | Native log10 works; bactericidal/bacteriostatic labels and the −3 log threshold are manual |
| C042 therapeutic index | **Pass numerically, manual ratio** — ED50 **1.18330 (1.13352–1.23518)**, TD50 **24.2657 (23.4154–25.1713)**, TI **20.5069**, independent-log-scale Wald 95% CI **19.4269–21.6469** | No native ratio result or error-propagation output; covariance/df/Fieller/bootstrap support is absent |

## Findings by severity

### F-C4-01 — Major: blank subtraction and vehicle normalization cannot be expressed

**Affects:** C035, C039 (and every other assay that reports percent of vehicle).

`DerivedTransform`/`ColumnTransform` only support `log10`, `ln`, z-score, and
percent-of-max. A `column/addDerived` action with `subtract`, `divide`,
`multiply`, `exp`, `ratio`, or `percentOfVehicle` returns the identical project
(asserted in the tests). Percent-of-max is not vehicle normalization: the
vehicle is the zero-dose row, not the column maximum.

For C035 the QA harness therefore had to create eight columns:

```
blank-corrected well = raw well − row-matched blank mean
viability % = 100 × blank-corrected well / blank-corrected vehicle well
```

C039 repeats the same chain for six replicates. These are real spreadsheet
steps for a scientist, and they are the largest source of friction in the MTT
pipeline. The R fit is not at fault: once the normalized columns exist, the
production 4PL reproduces the independent base-R fit to numerical precision.

**Recommendation:** add safe formula derived columns (at minimum subtract,
divide, multiply, power, and references to a designated control row), or a
dedicated “blank-correct and normalize to control” transform with the control
row, blank columns, and scale (1 or 100) made explicit and auditable.

### F-C4-02 — Major: C040's Chou–Talalay chain has no native home

**Affects:** C040.

The production fits recover the two single-drug curves correctly:

- Drug A: IC50 0.250805 µM, Hill 1.09914.
- Drug B: IC50 0.803395 µM, Hill 1.36375.

Everything after those fits is manual. The QA test materializes eight ordinary
columns per combination row:

1. mean viability across the four wells;
2. `Fa = (top − viability)/(top − bottom)`;
3. `Fu = 1 − Fa`;
4. `DxA = 10^(xmidA + scalA × ln(Fa/Fu))`;
5. `DxB = 10^(xmidB + scalB × ln(Fa/Fu))`;
6. `D1/DxA`;
7. `D2/DxB`;
8. `CI = D1/DxA + D2/DxB`.

It then repeats the Fa/Dx/CI arithmetic per replicate well to draw the CI–Fa
scatter. The resulting mean CIs are 0.533, 0.706, 0.853, 1.010, 1.253, 1.614;
the first three are synergistic by the usual `<0.9` convention, level 4 is
additive, and levels 5–6 are antagonistic (`>1.1`). These are close to, but not
exactly, the fixture's nominal targets because the observed replicate means
contain noise.

**Ideal UX:** a Chou–Talalay analysis should let the user select two saved
single-drug 4PL results and a combination table, choose the combination-dose
columns, and automatically:

- take top/bottom and `xmid`/`scal` from the selected fits;
- compute Fa/Fu and Dx for every well and for the mean;
- return a CI table with replicate CIs, mean CI, and classification;
- draw CI vs Fa with a CI = 1 reference line and optional synergy/antagonism
  bands;
- propagate uncertainty (at minimum the single-fit parameter covariance, or a
  bootstrap over wells) instead of presenting CI as an error-free transform.

The current workaround demonstrates that the arithmetic is possible, but it is
exactly the kind of deep derived-column chain that will be abandoned or done
incorrectly in a spreadsheet.

### F-C4-03 — High: ResultsView hides IC50/EC50/Hill behind `xmid`/`scal`

**Affects:** C035, C036, C039, C040, C042; special focus C035/C036.

For a log-dose fourPL fit:

```
IC50/EC50 = 10^xmid
Hill      = 1 / (ln(10) × scal)
```

The production fit and its profile CIs are correct, but `ResultsView` renders
generic `A`, `B`, `xmid`, `scal` rows. The tests render the actual component
and assert that `IC50`, `EC50`, and `Hill` do not appear as parameter labels.
A user must know the log-dose parameterization, exponentiate `xmid`, transform
both CI endpoints, and transform `scal` with the reciprocal (reversing the CI
order) before reporting. That is not an acceptable final-report surface for a
standard IC50 workflow.

The manual `customFit` equation
`Bottom + (Top-Bottom)/(1+10^((x-logIC50)*Hill))` does return named `logIC50`
and `Hill` rows and reproduces the fourPL fit (logIC50 −0.5561121, Hill
1.181296, with matching profile CIs). This is a useful workaround and an
independent numerical check, but it requires the user to author a model that
the app already fits internally.

**Recommendation:** show model-aware aliases and transformed estimates in
ResultsView/exports:

- decreasing fourPL: `Top=A`, `Bottom=B`, `IC50=10^xmid`, `Hill=1/(ln10·scal)`;
- increasing fourPL: `Bottom=A`, `Top=B`, `EC50=10^xmid`, same Hill transform;
- include transformed CIs and, where identifiable, the inflection-point
  response. Keep the internal names available as a technical detail.

### F-C4-04 — Major: C037's `top` is not labeled and changes parameter with direction

**Affects:** C037, and any full/partial-agonist or Emax comparison.

The two increasing curves encode top in `B`:

- full agonist `B = 99.36777`, 95% CI 98.36834–100.39640;
- partial agonist `B = 56.92039`, 95% CI 55.37699–58.66597.

For the decreasing C035/C039 curves, top is `A`. The generic ResultsView does
not explain this. A pharmacologist comparing Emax must know the SSfpl
convention, inspect the curve direction, and manually select `A` or `B` before
comparing CIs. The tests confirm that `Emax`, `Top`, and `EC50` are absent from
the rendered result.

The QA harness computes a top difference of 42.4474 percentage points with a
naive independent-SE of 0.94422, but there is no native two-fit top comparison
or CI for that difference. The top CIs themselves are clear once the correct
parameter is identified; the scientific content is sound, the presentation is
not.

**Recommendation:** label `Top`/`Bottom` by curve direction, expose `Emax` as an
alias for agonist fits, and provide a “compare parameter across saved fits”
view that returns the difference and a CI (with an explicit independence
assumption).

### F-C4-05 — Medium: replicated logIC50 comparison is a manual transcription workflow

**Affects:** C036 (special focus), and any potency comparison across repeated
experiments.

The app can fit each experiment and can run a Welch t-test, but it has no
“collect this parameter from several saved fits” action. The QA harness must
read `xmid` from ten fits, create two five-value columns, and then run the
t-test on those logIC50 values:

- mean log10 IC50 difference A − B = −0.0431049 (95% CI −0.0607245 to
  −0.0254854), p = 0.00051765;
- geometric-mean IC50 ratio A/B = 10^(difference) = 0.905514.

This also demonstrates why CI-overlap reading is not a substitute for the
replicated test: **15 of 25 cross-compound per-experiment IC50 CI pairs
overlap**, even though the five-vs-five logIC50 t-test is significant. The
pooled fits happen to have non-overlapping CIs (A 0.326654–0.341650, B
0.357706–0.379966), but pooling wells is not the same as analyzing independent
experiments.

**Recommendation:** add a parameter-collection step from Results sheets
(parameter, fit, experiment) into a table, and a guided “compare independent
logIC50 replicates” action. Results text should explicitly say that CI overlap
is not a hypothesis test and that log-scale analysis is preferred for potency.

### F-C4-06 — Medium: all graph series share one marker/line mode

**Affects:** C035, C036, C037, C038, C039, C041, C042 overlays.

`buildPlotModel` gives every Y series in a graph the same scatter mode. The
tests build observed-plus-fit overlays and confirm that observed points and the
dense fit grid share `lines+markers`. A conventional paper figure (markers for
observations, a line for the fit) therefore needs a workaround or external
editing. C039's four-panel figure is buildable, but the fitted-curve panel is
not publication-clean without this extra work.

**Recommendation:** add per-series `mode: markers | lines | lines+markers`, and
let a saved fit be added directly as a line series with its own dose grid.

### F-C4-07 — Medium: therapeutic index is a point ratio with manual error propagation

**Affects:** C042.

The two increasing fourPL fits correctly give:

- ED50 = 10^0.0730944 = 1.18330 mg/kg (95% CI 1.13352–1.23518);
- TD50 = 10^1.384993 = 24.2657 mg/kg (95% CI 23.4154–25.1713);
- TI = TD50/ED50 = 20.5069.

The app returns no ratio result. The QA harness computes the log-ratio
`xmid_TD − xmid_ED = 1.311899`, combines the two independent xmid standard
errors in quadrature (`SE = 0.0119879`), and obtains a normal/Wald interval on
the log scale: **19.4269–21.6469**, with delta-method `SE(TI) = 0.56605`.

This is a useful first-order interval, but it is not a native app result and it
is not the only defensible interval. The result payload does not expose a
covariance matrix, residual df, or a route to Fieller/bootstrap ratio inference.
Independence across the two fits is reasonable here; it should be stated, not
assumed silently.

**Recommendation:** add a derived-ratio result for two saved fit parameters
(with log-scale delta-method CI as the default), expose fit covariance/df in the
result payload, and document when a bootstrap or Fieller interval is preferable.

### F-C4-08 — Low: C041's clinical classification threshold is manual

**Affects:** C041.

The native log10 derived transform works well here: 16 cultures become 16
log10-CFU columns, each gives a real `linreg` slope, and `anovaOne` plus Tukey
returns six pairwise comparisons. The graph layer also draws the mean/fitted
kill curves and significance brackets.

The bactericidal/bacteriostatic call is not native. The QA harness computes
`12 h log reduction = slope × 12` and applies the `≤ −3` convention:

- Control +1.010 (growth), DrugA +0.134 (bacteriostatic);
- DrugB −3.696 and DrugC −5.554 (bactericidal).

**Recommendation:** allow a threshold annotation on a slope-derived endpoint
(e.g. 12 h log reduction ≤ −3) and a user-defined classification column rather
than hard-coding clinical rules.

### Informational observations

- **Zero-dose handling:** fourPL falls back to log10 dose and replaces a zero
  dose with a value one decade below the smallest positive dose. This is a
  reasonable plotting/fitting convention and is noted by the fit, but it should
  be visible in the analysis dialog so users know vehicle wells are not being
  fit on a linear axis.
- **C038:** the Gaussian peak and its profile CI are recovered exactly; a
  mechanistic hormesis model would need a different scientific justification.
- **C039:** residual diagnostics are usable (60 fitted/residual pairs) and the
  2×2 layout action works. The major problem is upstream normalization, not the
  fit or figure layout.
- **C040:** the combination fixture's nominal CI targets are recovered within
  0.02 on the observed means; the small deviations are expected sampling noise,
  not an R discrepancy. Base R independently reproduces the same CI values.
- **C041:** all six Tukey comparisons are significant (largest adjusted
  p = 4.14×10⁻⁵ for DrugA vs Control). The bracket plumbing works once the
  ANOVA result is linked to the graph.

## R-fix-needed

**None confirmed.** The production R methods agreed with independent base-R
calculations across all 119 checks: log-dose fourPL (including profile CIs and
the custom logIC50/Hill parameterization), Gaussian, log10-CFU linear slopes,
Welch t-test on replicated logIC50 values, one-way ANOVA and Tukey comparisons,
Chou–Talalay arithmetic from independently fitted curves, and independent
log-scale therapeutic-index propagation. No numerical defect in `r/darkn.R`
was found or patched.

The gaps above are request/UI/graph/derived-column gaps, not R numerical
defects. In particular, blank/vehicle formulas, IC50/top aliases, parameter
collection, CI calculation, and ratio propagation all belong to the
TypeScript/request/results layer; the R methods correctly analyze the vectors
they receive.

## Final verification

- `npx vitest run` (full suite): **37 test files, 529/529 tests passed**.
- `Rscript r/test_methods.R`: **74 passed, 0 failed**.
- `bash scripts/e2e.sh`: **101 passed, 0 failed** (exit 0).
- `node qa/complex-4/make-fixtures.mjs` regenerates all 13 CSVs
  byte-identically (SHA-256 comparison before/after).
- No development server was started or left running by this batch.

## Reproduction

From `/Users/kowalski/Work/darkn`:

```bash
node qa/complex-4/make-fixtures.mjs
npx vitest run qa/complex-4/batch4.test.ts
Rscript qa/complex-4/batch4.R
```

- Vitest writes numeric evidence to `qa/complex-4/out/summary.json`.
- `batch4.R` prints `119 checks, 0 failures`, writes
  `qa/complex-4/out/batch4-r.log`, and merges its independent evidence into
  `summary.json` under `baseR`.
- Run the test before `batch4.R` if both are regenerated, because the test
  rewrites `summary.json` and the R script appends to it.

## Artifacts

- `qa/complex-4/make-fixtures.mjs` — deterministic generator for all 13 CSVs.
- `qa/complex-4/fixtures/` — raw assay wells, blank wells, vehicle controls,
  single-drug and combination tables, time-kill CFU, and therapeutic-index data.
- `qa/complex-4/batch4.test.ts` — 26 real-pipeline tests, including ResultsView
  assertions, C040's eight-step manual chain, C039's four-panel figure, C041
  slope ANOVA with graph brackets, and C042's manual ratio/propagation.
- `qa/complex-4/batch4.R` — 119 independent base-R checks.
- `qa/complex-4/out/summary.json`, `qa/complex-4/out/batch4-r.log` — generated
  numeric evidence. `out/explore.*` and `out/anova.*` are exploratory staging
  artifacts from fixture development, not the final cross-check.