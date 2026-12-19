# Overnight QA batch 5 — C043–C052 (microbiology & growth)

## Scope and verdict

Batch 5 exercised exactly workflows 43–52 in `qa/approaches_complex.txt`
(tracked here as C043–C052), using the same real path as the earlier batches:

```
CSV fixture -> parseDelimitedText/buildDataSheet (real import)
-> projectReducer derived columns (native ln/log10 plus explicit no-op probes)
-> buildAnalysisRequest/buildCustomFitParams (real request builders)
-> r/darkn.R over stdio JSON-lines (real R dispatch)
-> buildPlotModel (graphs.ts) and ResultsView rendering
-> independent base-R reconstruction of every numerical result
```

- **31/31 Vitest assertions pass** (`qa/complex-5/batch5.test.ts`).
- **426/426 independent base-R checks pass** (`qa/complex-5/batch5.R`), against
  direct `lm`, `aov`, `TukeyHSD`, `oneway.test`, `nls`, `glm`, `lme4`,
  `emmeans`, and `wilcox.test` calculations on the same fixtures.
- **74/74 R regression tests pass** (`r/test_methods.R`).
- **101/101 protocol smoke checks pass** (`scripts/e2e.sh`).
- **609/609 repository-wide Vitest assertions pass** across 41 files
  (`npx vitest run`), including other agents' completed QA suites.
- Eleven deterministic CSVs are regenerable with
  `node qa/complex-5/make-fixtures.mjs`. C049 deliberately has both a realistic
  and a perfectly separated MIC panel; C050 includes one zero post-treatment
  count.
- One genuine R contract defect was found and fixed: `wilcoxonSigned` accepted
  `ciWidth` and `mu` from the request builder but silently ignored them
  (R-FIX-01 below). This batch did not modify `src/lib/graphs.ts`,
  `src/lib/analysis.ts`, or `AnalysisDialog.tsx`. The working tree also
  contains parallel-agent edits to those files and to other QA directories;
  they are not part of this batch and were not reverted.
- All unsupported spreadsheet operations were materialized as explicitly
  labelled QA computed columns/tables. They are **manual workarounds**, not
  native darkn formula support. Numerical evidence is in
  `qa/complex-5/out/summary.json`; the manual FIC table is
  `qa/complex-5/out/fic-table.csv`.

### Headline results

| Workflow | Result | Main gap |
|---|---|---|
| C043 bacterial growth | **Pass numerically** — window log2 slopes 0.0134647, 0.0135098, 0.0141132; doubling times **74.268, 74.021, 70.856 min** | log2, 90–270 min windows, and doubling-time formulas are manual; full-curve slopes underestimate the exponential rate |
| C044 media comparison | **Pass numerically** — ranked mean mu: **LB 0.0113119 > BHI 0.00912648 > TSB 0.00782019 > M9 0.00537351**; ANOVA F(3,8) = **107.756**, p = **8.29×10⁻⁷** | 12 manual window tables, 12 slope transcriptions, and manual ranking |
| C045 strain competition | **Pass numerically** — selection coefficients **0.205263 (0.200695–0.209831), 0.221331 (0.213535–0.229127), 0.181965 (0.175883–0.188047)** | A/B ratios are manual; native ln and regression then work |
| C046 mammalian proliferation | **Pass numerically** — doubling times HeLa **0.986903 d**, MCF7 **1.22301 d**, NIH3T3 **0.831308 d**; batch variance **7.82977×10⁻⁴**, line effect F(2,4) = **1100.15**, p = **3.29×10⁻⁶** | Nine per-batch fits and a second-stage rate table are manual; mixed model is random-intercept only with generic labels |
| C047 wound closure | **Pass numerically** — mean migration rates WT **3.07094**, KO **1.86879**, Rescue **2.89093 %/h**; ANOVA F(2,9) = **63.3414**, p = **4.99×10⁻⁶** | 12 manual 0–24 h windows and slope transcriptions; representative curves chosen manually |
| C048 biofilm assay | **Pass numerically; disconnected UX** — classic p = **0.0263760**, Welch p = **0.0548280**; Levene/Brown–Forsythe p = **0.0001576** | No Levene-to-Welch suggestion or chaining; wide-to-long reshape and three separate analyses are manual |
| C049 MIC determination | **Pass numerically** — ln-concentration slope **−5.01496**, OR **0.00663791/e-fold**, model EC50 **0.707107 mg/L**; operational MIC **2 mg/L**; separation note appears on strict panel | Operational MIC and model EC50 are manual; log2 is absent; separated-fit OR limits can be unbounded |
| C050 bactericidal validation | **Pass numerically, R CI defect fixed** — signed-rank V = **77**, p = **0.0009765625**, n = 12; mean reduction **2.60909 log10** over 11 finite pairs or **2.89790** with a 1-CFU floor | Zero count becomes null and drops from the paired graph; log reduction/floor is manual; raw-count pseudomedian CI is not a log-reduction CI |
| C051 quorum sensing | **Pass numerically, manual derived chain** — peak means 0, 0.1, 1, 10 µM are **9, 8, 6.75, 5 h**; ANOVA F(3,12) = **190.333**, p = **2.21×10⁻¹⁰** | 16 Lum/OD ratios, 16 argmax peak picks, peak table and mean curves are manual |
| C052 checkerboard | **Pass numerically, manual derived chain** — MIC A = **1**, MIC B = **0.5 mg/L**; one synergy row FICI = **0.5**, four additive rows | MIC lookup, inhibitory-well lookup, FIC arithmetic, classification and isobole references are all manual |

## Findings by severity

### F-C5-01 — Major: exponential-window analysis has no native home

**Affects:** C043, C044, C045, C047; also the derived-table parts of C046.

`DerivedTransform` supports `log10`, `ln`, z-score and percent-of-max. The
reducer probes confirm that `log2`, `ratio`, `divide`, `subtract`, `multiply`,
`exp`, and `peak` are no-ops: the project is returned unchanged. There is also
no “fit slope over this x interval” action. Consequently:

- C043 needs three manual log2 columns (`ln/ln2`), seven window columns
  (three ln-window, three log2-window, one time-window), and three doubling
  formulas. The doubling time is computed both as `1/log2 slope` and
  `ln2/ln slope`.
- C044 needs 12 ln columns (native), then 12 manual 80–240 min window tables
  and 12 slope transcriptions into a new medium-by-replicate table.
- C047 repeats that pattern with 12 manual 0–24 h tables and 12 slope
  transcriptions.
- C045 needs three manual A/B ratio columns before native ln can be used.

The numerical methods are sound once the tables exist; the friction is entirely
in constructing and auditing those tables. This is the largest manual burden in
the batch.

**Recommendation:** add safe formula columns (at minimum divide, subtract,
multiply, power and constant), and a first-class “windowed linear fit” action
that stores the window, source curve, slope, CI, R² and derived doubling time.
For growth workflows, offer log2 and `ln2/mu` as named outputs rather than
requiring users to know the equivalent formulas.

### F-C5-02 — High: a full-curve slope materially underestimates the exponential rate

**Affects:** C043 (special focus), and any growth-rate report that skips an
explicit exponential window.

The fixture has lag, exponential and decelerating/stationary phases. Fitting
all 41 time points instead of the 90–270 min exponential window gives:

| Replicate | Window log2 slope | Full-curve log2 slope | Full/window | Window R² | Full R² |
|---|---:|---:|---:|---:|---:|
| 1 | 0.0134647 | 0.00896052 | 0.6655 | 0.999115 | 0.923727 |
| 2 | 0.0135098 | 0.00897102 | 0.6639 | 0.998660 | 0.920204 |
| 3 | 0.0141132 | 0.00888149 | 0.6293 | 0.998850 | 0.913851 |

The full-curve slope is less than 80% of the window slope in every replicate,
with visibly worse fit. This is not an R regression defect: `linreg` correctly
fits whichever x values it is given. It is a workflow-design hazard. A user who
selects the whole curve and reports `1/slope` gets a substantially inflated
doubling time.

**Recommendation:** make the fitting window visible in Results/export, warn
when a growth curve has systematic residual phases, and offer an exponential
window selector rather than silently treating a full-curve fit as the growth
rate.

### F-C5-03 — Major: C048's homogeneity result does not lead to Welch

**Affects:** C048 (special focus).

The three numerical methods are separate and correct:

| Analysis | Statistic | p |
|---|---:|---:|
| Classic one-way ANOVA | F(3,20) = 3.79829 | **0.0263760** |
| Welch one-way ANOVA | F(3,10.5614) = 3.50411 | **0.0548280** |
| Levene/Brown–Forsythe, median center | W = 11.1967 | **0.000157603** |
| Levene, mean center | W = 11.2030 | **0.000157061** |

On this teaching fixture the classical 0.05 decision reverses under Welch
while both spread tests are decisive. However:

1. Levene is in “Assumption checks”, not part of the ANOVA result.
2. `anovaOne` has `supportsWelch: false`; its result has no Levene,
   homogeneity, or Welch-recommendation field.
3. The rendered ANOVA result contains neither “Levene” nor “Welch”.
4. Levene requires a manual wide-to-long reshape (24 OD values plus 24 strain
   labels); the four strain columns already accepted by `anovaOne` and
   `anovaWelch` cannot be passed directly.
5. The user must run classic ANOVA, Welch ANOVA, and Levene separately and
   decide which inferential result to report.

This is not an R numerical defect. It is a missing cross-method decision path
in the analysis/UI layer.

**Recommendation:** add an ANOVA assumption panel that runs the spread test,
shows classic and Welch results side by side, and recommends Welch when the
spread check and group sizes/design justify it. Accept wide group columns for
Levene, or provide an explicit reshape action with a preview.

### F-C5-04 — High: zero-count censoring silently removes a pair from C050's graph

**Affects:** C050 (special focus), and other log transforms at a detection
limit.

Native log10 correctly refuses to invent `log10(0)`: the zero post-treatment
count becomes `null`. The paired log-count graph then has only 11 complete
pairs; the twelfth pair drops out. This is preferable to plotting `-Infinity`,
but it creates two reporting hazards:

- the mean over finite raw log reductions is **2.609086623** over 11 pairs,
  silently excluding the strongest responder;
- an explicit 1-CFU detection-limit floor gives a mean of **2.897903503**
  over all 12 pairs, with **6.074889183** for the censored pair.

The floor assumption changes the answer and must be visible. The test
materializes it as a manual computed column; there is no native “below
detection limit” value, floor rule, or censored-data annotation.

**Recommendation:** preserve a censoring flag on import/transform, display
`<LOD` rather than a bare null, require an explicit floor or censored-data
method for log reductions, and state the number of included/censored pairs in
the result and graph caption. A floor at 1 CFU is an assumption, not a
substitute for a validated detection limit.

### F-C5-05 — Major: C051's normalization and peak-picking chain is entirely manual

**Affects:** C051.

For every one of 16 curves the QA harness must compute `Lum/OD` and then take
the hourly argmax. That is **16 ratio columns + 16 peak picks**, followed by a
manual four-column peak-time table and four mean-curve columns. The native
`anovaOne` result is correct, but it receives data only after all biologically
important decisions have been made outside the app.

The discrete picks are:

| Inducer | Peak times by replicate (h) | Mean (h) |
|---|---|---:|
| 0 µM | 9, 9, 9, 9 | 9 |
| 0.1 µM | 8, 8, 8, 8 | 8 |
| 1 µM | 6, 7, 7, 7 | 6.75 |
| 10 µM | 5, 5, 5, 5 | 5 |

There is no native ratio transform, smoothing/interpolation choice, sub-grid
peak estimate, peak uncertainty, or handling of ties. ANOVA on rounded hourly
argmax values is exact for this fixture but can be coarse for real data.

**Recommendation:** add a ratio transform and a peak-picking operation with a
configurable time window, smoothing/interpolation method, tie rule, and
provenance back to the source curve. Export the picked times directly as an
ANOVA-ready table.

### F-C5-06 — Medium: C046 needs a two-stage manual model and returns generic labels

**Affects:** C046.

`customFit` correctly fits all three exponential curves and `mixedModel`
correctly fits `y ~ group + (1|subject)` with REML. But the requested biological
model—line fixed, batch random, with batch-specific growth—is not directly
expressible:

- there are three per-line subsets for doubling times;
- nine more line-by-batch subsets are needed to estimate the nine growth rates;
- those nine rates must be transcribed into a second table;
- the mixed model sees `mu` as the response, line as the generic `group`, and
  batch as the generic `subject`;
- random slopes, a day covariate, and crossed/nested effects are not supported.

The returned fixed-effect names are `(Intercept)`, `groupMCF7`, `groupNIH3T3`,
and the variance fields are `varSubject`/`sdSubject`, not `line...` and
`varBatch`. The notes are explicit about the limitation, but the user must do
the translation when reporting. Only three batches are present, so the random
effect and denominator df are necessarily limited; the non-singular fit on
this fixture should not be read as a general variance-component validation.

The per-line doubling times and second-stage line effect are:

- HeLa 0.986903 d, MCF7 1.22301 d, NIH3T3 0.831308 d;
- batch variance 0.000782977, residual variance 0.0000486356;
- joint line effect F(2,4) = 1100.15, p = 3.29290×10⁻⁶.

**Recommendation:** allow a saved-fit parameter (here per-batch `mu`) to be
collected into a table automatically, preserve the selected variable names in
result labels, and state the supported random-effects formula prominently.
Report variance-component uncertainty where available.

### F-C5-07 — Medium: C049 has two different “MIC” answers and both need manual interpretation

**Affects:** C049 (special focus).

Native ln works, and logistic regression reproduces base R:

- slope −5.014958, SE 1.962833, p = 0.0106200;
- odds ratio 0.00663791 per e-fold concentration increase;
- model median effective concentration `exp(-intercept/slope)` = 0.707107 mg/L;
- AIC 14.9746, concordance 0.989583.

The operational dilution-series MIC is separately scanned as **2 mg/L**.
Neither the model-based EC50 nor the operational MIC is a native result row.
The two quantities answer different questions and should not be conflated.

On the perfectly separated panel the slope becomes −66.0825 with OR about
2.0×10⁻²⁹, and the result correctly displays a separation warning. Some
profile-likelihood OR limits are unbounded and serialize as null, which is
appropriate numerically but needs a clear “unbounded/unavailable” label in the
the UI rather than a blank-looking cell. log2 is also absent even though it is
the natural scale for a two-fold dilution series.

**Recommendation:** provide model-aware EC50/MIC output with transformed CIs,
an explicit operational-MIC scan, and a dedicated separation warning that
suppresses ordinary-looking OR CIs. Add log2 as a first-class transform.

### F-C5-08 — Medium: C044's ranked export is a manual sort, not an analysis output

**Affects:** C044.

`anovaOne` returns `groupStats` and the CSV export contains it, but the app does
not rank the media or produce the requested ranked table. The QA harness sorts
the four means in JavaScript and builds a separate slope graph. All six Tukey
comparisons happen to be significant here (largest adjusted p = 0.02009), but
the final ranked table still has to be assembled by hand.

**Recommendation:** add a ranked group-summary export with mean, SD/SEM, n,
rank, and optional compact-letter/Tukey group labels, linked to the saved
ANOVA result.

### F-C5-09 — Low: C050's new location CI is on the raw CFU scale

**Affects:** C050, after R-FIX-01.

The repaired signed-rank result now honors the advertised CI width and
location shift:

- Hodges–Lehmann pseudomedian paired difference: **2,573,159.75 CFU**;
- 95% distribution-free CI: **1,560,685.5 to 3,622,623.5 CFU**.

This is a valid paired-difference summary on the input scale. It is **not** a
CI for the mean/median log10 reduction, and it does not solve the zero-count
censoring issue. The Results surface must not let a user copy this interval as
a bactericidal log-reduction interval.

**Recommendation:** label the estimate and scale explicitly, and provide a
separate log-reduction effect with an appropriate method (for example a
clearly defined floor-based paired summary or a censored-data model).

## R-side defect found and fixed

### R-FIX-01 — `wilcoxonSigned` ignored its advertised CI/location options

**Files changed:** `r/darkn.R`, `r/test_methods.R`, `scripts/e2e.sh`.

`src/lib/analysis.ts` defines `wilcoxonSigned` with `supportsCiWidth: true`
and `supportsMu: true`, and both request-builder paths send `ciWidth` and
`mu`. The R implementation previously read only `tails` and `exact`, returning
just `v`, `p`, and `nPairs`. Thus the UI could offer controls that had no
effect, and C050 had no location estimate or interval.

The R method now:

1. validates `ciWidth` with `ci_param()` and `mu` with
   `scalar_numeric_param()`;
2. calls `stats::wilcox.test(..., mu = mu, conf.int = TRUE,
   conf.level = level)`;
3. returns `estimate` (the Hodges–Lehmann pseudomedian paired difference),
   `ciLow`, and `ciHigh` in addition to the existing fields.

`r/test_methods.R` now independently checks the estimate and interval against
`wilcox.test(conf.int = TRUE)`. The e2e smoke request also supplies `ciWidth`
and `mu`. C050's independent `batch5.R` check compares all three new fields to
base R; all 426 checks pass.

**No other R-side numerical defect was reproduced.** In particular, C046's
small `customFit` reference differences are optimizer-path differences, not a
production defect. For HeLa, production reaches N0 = 96654.91396286 and
mu = 0.702345966230182 with SSE 7,825,024,837,480.771, while the exploratory
default-`nls` reference reaches N0 = 96654.809293 and
mu = 0.702346134257 with SSE 7,825,024,837,485.664. Production is at the
same or slightly better optimum; the tests use the tighter independent fit
rather than forcing production to a worse stopping point.

## Per-workflow stage and manual-step audit

The table lists QA workarounds explicitly; it does not count native R analyses
as manual steps.

| Workflow | Import and derived stages exercised | Manual burden | What works / what fails |
|---|---|---|---|
| C043 | 41-point import; native ln; manual log2; manual 90–270 min windows; window/full regressions; graph with window markers | **3 log2 columns + 7 window columns + 3 doubling formulas** | R slopes/CIs/R² and graph pass; native log2, window selection and doubling output absent; full-curve rate is scientifically misleading |
| C044 | 25-point × 12-curve import; 12 native ln columns; 12 manual window tables; 12 regressions; ANOVA; mean curves and slope bars | **12 window tables + 12 slope transcriptions + 1 slope table + 1 ranking step** | Per-curve rates and ANOVA/Tukey pass; ranked result/export fails as a native workflow |
| C045 | 11-passage import; 3 manual ratios; 3 native ln ratios; three regressions plus pooled regression; graph | **3 ratio columns + 1 pooled table + 1 graph table** | Selection slopes/CIs pass; ratio and pooling are manual |
| C046 | Long-format import; 3 line subsets and 9 line/batch subsets; 12 custom fits; 3 doubling formulas; second-stage rate table; mixed model; observed/fitted graph | **12 subset tables + 9 rate transcriptions + 3 doubling formulas + 1 mixed table** | Fits and random-intercept model pass; direct biological formula, names, random slopes/day covariate absent |
| C047 | 0–48 h import; 12 manual 0–24 h tables; 12 regressions; ANOVA/Tukey; representative curves; linked SEM bars and significance bracket | **12 window tables + 12 slope transcriptions + 1 slope table + 3 representative selections** | Rates, ANOVA and graph pass; window extraction and representative selection are manual |
| C048 | Wide import; classic ANOVA, Welch ANOVA; manual 24-row long table; median- and mean-centered Levene; SD graph with error columns; ResultsView probe | **1 reshape + 1 separate Welch run + 2 Levene runs + 4 SD columns** | All three numerical methods pass; automatic fallback guidance and wide-input Levene fail |
| C049 | Realistic and strict panels; native ln; logistic; operational MIC scan; model EC50; separation rendering; unsupported log2 probe | **1 operational MIC scan + 1 EC50 formula per reported panel** | Logistic estimates, ORs and separation warning pass; native MIC/EC50 reporting and log2 absent |
| C050 | Paired-count import; 2 native log10 columns; signed-rank with CI/mu; manual log reductions and 1-CFU floor; paired graph; manual reduction table | **2 derived-report calculations (raw reduction and floor) + 1 scale-interpretation caveat** | Test, new CI, and null handling pass; censored pair drops from graph and log-reduction reporting remains manual |
| C051 | 16 Lum/OD ratios; 16 argmax picks; four-column peak table; four mean curves; ANOVA/Tukey; graph with peak markers | **16 ratio columns + 16 peak picks + 4 peak-table columns + 4 mean-curve columns** | ANOVA and graph pass; normalization and peak detection are manual, hourly/discrete |
| C052 | Checkerboard import; monotherapy MIC lookups; per-row first-inhibitory-B lookup; FIC table; isobole graph with additive and 0.5 references | **8 listed manual steps: 2 MICs, row lookup, FIC A, FIC B, FICI, classification, isobole reference** | FIC arithmetic and graph pass; no native checkerboard/FIC operation |

## Reproduction

Run from `/Users/kowalski/Work/darkn`:

```bash
# Regenerate deterministic fixtures
node qa/complex-5/make-fixtures.mjs

# Real import -> reducer -> R stdio -> graph -> ResultsView suite
npx vitest run qa/complex-5/batch5.test.ts

# Independent base-R checks; run after Vitest so summary.json is present
Rscript qa/complex-5/batch5.R

# Existing R regression suite and protocol smoke suite
Rscript r/test_methods.R
bash scripts/e2e.sh

# Whole repository suite (may include other agents' in-progress work)
npx vitest run
```

Evidence files:

- `qa/complex-5/out/summary.json` — Vitest numerical summary plus `baseR`
  evidence, check count and failure count;
- `qa/complex-5/out/vitest.log` — 31 passing workflow tests;
- `qa/complex-5/out/batch5-r.log` and `.stdout` — 426 passing independent
  checks;
- `qa/complex-5/out/r-test-methods.log` — 74 passing R regressions;
- `qa/complex-5/out/e2e.log` — 101 passing protocol smoke checks;
- `qa/complex-5/out/full-vitest.log` — 609 passing repository-wide tests;
- `qa/complex-5/out/fic-table.csv` — five manual C052 FIC rows.