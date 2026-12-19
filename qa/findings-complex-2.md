# QA findings — complex batch 2 (C011–C024)

Date: 2026-12-19  
Environment: macOS, R 4.6.0, Node/vitest 5.1.2, TypeScript 6.0.3  
Scope: Western-blot/protein-quantification workflows C011–C017 and
ELISA/immunoassay workflows C018–C024 from `qa/approaches_complex.txt`.

## Executive summary

All 14 workflows were exercised through the real CSV parser, `buildDataSheet`,
reducer actions, analysis request builders, the production `r/darkn.R` stdio
runner, `buildPlotModel`, and, where the workflow calls for a deliverable,
`buildProjectReport`. Deterministic fixtures contain noisy band measurements,
low-end-flattened 4PL curves, a CV-failed standard and sample, and lot-bridging
sets.

- **28 CSV fixtures**, **50 real R requests**, **266 independent base-R
  checks**, and **31 vitest tests** are runnable from the repository root.
- **No R numerical mismatch was found.** Deming, Passing–Bablok (PB), and
  Bland–Altman (BA) agree with independent calculations; the PB implementation
  also reproduces the published `mcr` reference case used by
  `r/test_methods.R`.
- The numerical engine is generally sound, but several workflows are **not
  native end-to-end**. Spreadsheet arithmetic, row-wise replicate QC,
  calibration inversion, and result-to-sheet assembly still require external
  workarounds. These are labelled `_precomputed` in fixtures or explicitly as
  manual/QA calculations; they are not presented as app-derived values.
- **C022 is genuinely supported end-to-end at the analysis level** by the
  paired t-test + Deming + PB + BA quartet. The remaining work there is plot
  annotation/result-transfer polish, not missing numerical methods.
- **C020 is not sufficient for relative-potency reporting from the current
  `ancova` result.** Coefficients, SEs, p-values, and adjusted means are
  correct, but coefficient CIs, residual df, and covariance/relative potency
  are absent. External delta-method and Fieller calculations are required.

### Artifacts

- `qa/complex-2/make-fixtures.mjs` — deterministic generator for all 28 CSVs.
- `qa/complex-2/fixtures/` — raw, analysis-layout, duplicate-well, and
  explicitly precomputed-GAP sheets.
- `qa/complex-2/batch2.test.ts` — 31 real-pipeline tests.
- `qa/complex-2/batch2.R` — 50 stdio requests and 266 independent checks.
- `qa/complex-2/batch2-r.log` — latest `batch2.R` output (266 checks, 0
  failures).
- `qa/complex-2/typecheck.log` — `npx tsc --noEmit` output (clean).

## Stage verdicts

“PASS” means the named real app path was exercised successfully. “GAP” means
the stage needed a fixture or external arithmetic workaround; it is not an
R numerical failure. Gap IDs refer to the severity sections below.

| Workflow | Import / layout | Derived columns | R analysis | Graph / report | Overall |
|---|---|---|---|---|---|
| C011 densitometry | PASS, long + wide sheets | **GAP-01**: ratio/fold precomputed; real log10 checked | PASS: Welch t, ANOVA/Tukey match base R | PASS: SEM bars + bracket + HTML report; SEM uses ANOVA `groupStats` workaround | Engine PASS; native blocked by GAP-01 |
| C012 phospho/total | PASS, 8 paired samples | **GAP-01**: phospho/total and percent-of-control precomputed | PASS: paired t matches base R | PASS: paired graph + bracket | Engine PASS; native blocked by GAP-01 |
| C013 time course | PASS, subject-wide and time-by-subject sheets | Layout transpose is external | PASS: repeated ANOVA; **GAP-04/R-C2-01** for Tukey | PASS: mean ± SEM line and 15 manually supplied brackets | Omnibus PASS; native all-comparisons blocked |
| C014 pulse-chase | PASS, 21 observations | **GAP-05/R-C2-03**: `k` and t1/2 external | PASS: exponential decay matches `nls` | PASS: chase line with error bars | PASS with reporting workaround |
| C015 protein quantitation | PASS, standards + unknowns | **GAP-02/R-C2-03**: inversion external | PASS: linear fit and slope CI match `lm` | PASS: standards graph; manual concentration/range table in report | Fit PASS; native back-calculation blocked |
| C016 purification | PASS, 6 labelled steps | **GAP-01**: all three ratios precomputed | No R method required; base-R arithmetic checks pass | PASS: six-step specific-activity bar graph | Native blocked by GAP-01 |
| C017 co-IP | PASS, long + wide sheets | **GAP-01**: pulldown/input precomputed | PASS: ANOVA + 3 Tukey rows match base R | PASS: box + points, brackets, report | Engine PASS; native ratio blocked |
| C018 multiplex panel | PASS, six standard sheets + sample sheet | **GAP-02/R-C2-03**: six inversions external | PASS: six 4PL fits match independent `nls` | PASS: assembled EC50 summary/report; **GAP-08** for native result transfer | Engine PASS; summary/inversion manual |
| C019 sandwich ELISA | PASS, duplicate wells | **GAP-03**: mean/CV precomputed; real reducer removes failed row | PASS: clean 4PL matches independent `nls` | PASS: SD graph and CV-qualified report; U8 excluded | Engine PASS; native QC/inversion blocked |
| C020 parallel-line potency | PASS, long + wide sheets | PASS: real log10 dose column | Coefficients PASS; **GAP-06/R-C2-02** for CI/covariance/RP | PASS: graph with manual fitted lines; report contains additive/interaction results | Parallelism PASS; native RP CI blocked |
| C021 spike recovery | PASS, long + wide sheets | **GAP-01**: recovery % precomputed | PASS: all six one-sample tests match `t.test` | PASS: six groups with 80/100/120% references | Engine PASS; native recovery/gate incomplete |
| C022 lot bridging | PASS, 30 paired patients | **GAP-01/08**: BA plot axes precomputed | **PASS:** paired t, Deming, PB, BA all match independent references | PASS: identity/Deming/PB lines, BA plot, HTML report | **Native analysis PASS** |
| C023 dilution linearity | PASS, long + wide sheets | **GAP-01**: recovery % precomputed | PASS: regression + all six per-dilution tests match base R | PASS: identity and 100% recovery graphs | PASS with interpretation workaround |
| C024 calibration bridge | PASS, 6 levels × 2 replicates | No derived column needed for Deming | PASS: Deming and CI match independent moments formula | PASS: identity/Deming graph and report; bias table is QA-assembled | **Native analysis PASS**; gate manual |

## Findings by severity

### BLOCKER

#### GAP-01 — Derived columns cannot express ratios, percentages, or binary formulas

**Affects:** C011, C012, C016, C017, C021, C022 (BA axes), C023.

The production transform set is exactly `log10`, `ln`, `zScore`, and
`percentOfMax`. Consequently the central quantities of these workflows cannot
be created in darkn:

- target/loading and fold-of-control (C011);
- phospho/total and percent-of-control (C012);
- specific activity, enrichment, and yield (C016);
- pulldown/input (C017);
- measured/expected recovery (C021/C023);
- `(old + new)/2` and `old - new` BA axes (C022).

The fixture generator computes these from the raw columns in the same row, and
tests recompute them independently. This is a spreadsheet workaround, not a
native derived-column result.

**Minimum feature:** a safe formula/expression derived-column mode with
column references, `+ - * / ^`, parentheses, and `exp`/`log`/`log10`. A
smaller first step would add `divide`, `subtract`, `percentOfColumn`, and
`percentOfControlMean`, but those special cases would not cover C022's pair
mean/difference or C020's potency equation as cleanly as a formula mode.

#### GAP-02 — There is no calibration “Interpolate unknowns” action

**Affects:** C015, C018 (six curves), C019.

`linreg` and `nlreg` return a fitted model but no inverse/back-calculated
concentrations. The QA harness must invert manually:

- linear: `(y - intercept) / slope`;
- 4PL: `r = (y - A)/(B - A)`, then
  `xlog = xmid + scal*log(r/(1-r))`, `x = 10^xlog` for the log10-dose fits.

The action must also enforce the calibration range. C015 U5/U6 back-calculate
above the 800 µg/mL top standard; C018 IL6 P7 and VEGF P8 are outside their
standard response ranges. A point estimate without those flags invites
extrapolation to be mistaken for a qualified result.

**Minimum feature:** an **Interpolate unknowns** command on a fit Result:
select response column(s), optional dilution factor, and range policy; create a
Data sheet with `Sample`, `Concentration`, `InRange`, `Flag`, and the source
Result ID. Exclude standards outside the validated range from being reported
as ordinary numeric results. For 4PL, hide the log-dose parameterization from
the user and expose EC50 and back-calculated concentration on the dose scale.

This is the highest-value single feature for the ELISA/immunoassay half of the
batch.

### MAJOR

#### GAP-03 — Duplicate wells have no native row-wise mean/CV/QC filter

**Affects:** C019; also useful for C011/C018 replicate summaries.

C019's 1 ng/mL standard has duplicate CV 22.058%, and sample U8 has CV
18.791%. The QA fixtures compute duplicate means/CV externally; the real
reducer then removes the failed standard row and the report excludes U8.
The exclusion mechanics work, but the statistics that motivate exclusion
cannot be created or applied as a rule in the app.

**Minimum feature:** row-wise `mean`, `sd`, and `CV%` over selected replicate
columns, plus a QC filter (`CV <= threshold`) that records why a row was
excluded. The exclusion should remain reversible and appear in the report.

#### GAP-04 — Repeated-measures ANOVA has no post-hoc comparison rows

**Affects:** C013 (and the same pattern as batch 1's repeated time course).

`anovaRepeated` returns the omnibus F and group statistics only. C013 is
highly significant (F(5,25) = 248.0412, p = 1.857e-20), but there is no native
Tukey/Dunnett row set for brackets. The test uses 15 real paired t-tests,
manual Holm adjustment, and a **clearly labelled synthetic Result** to feed
the real bracket layout. This is a transparent workaround, not a claim that
paired t + Holm is a substitute for a repeated-measures Tukey model.

**Minimum feature:** a `posthoc` option (`none`, `holm`, `tukey`, `dunnett`)
that returns `group1`, `group2`, `diff`, CI, and `pAdj` rows consumable by the
existing significance-bracket path. See R-C2-01.

#### GAP-05 — Exponential decay reports `lrc`, not `k` or half-life with CI

**Affects:** C014.

The fit matches independent `nls`: `lrc = -1.706643` (95% CI
−1.818411 to −1.597521). The scientifically requested quantities require
manual transformation:

- `k = exp(lrc) = 0.181474 h⁻¹`;
- `t1/2 = ln2/k = 3.81954 h`;
- transformed 95% interval **3.42468–4.27121 h** (reverse CI endpoint order).

The numerical fit is fine; the output is not a half-life report.

#### GAP-06 — ANCOVA output is insufficient for relative potency and its CI

**Affects:** C020.

The additive fit is correct: common log-dose slope 0.7902017 (SE 0.0270725),
formulation effect 0.2962206 (SE 0.0230507), n = 30. The interaction is not
significant (slope difference 0.0530737, p = 0.33637), supporting parallelism.
The app also returns two adjusted means.

However, `coefTable` has estimate/SE/t/p but **no CI**, and the result has **no
residual df, covariance/vcov, residual scale, or relative-potency field**.
The required quantity is `RP = 10^(delta/slope) = 2.370648`. External
base-R calculations give:

- common-slope 95% CI **0.734654–0.845750**;
- delta-method log10-RP 95% CI **2.03925–2.75591**;
- Fieller 95% CI **2.047–2.769** (concordant sensitivity analysis).

This is not a request to have R “do all statistics.” A minimal R contract of
coefficient CIs + residual df + covariance (or covariance of the two relevant
coefficients) would let the app compute and label RP with an interval. See
R-C2-02.

### MINOR

#### GAP-07 — EC50 is a note, not a first-class 4PL parameter

**Affects:** C018 (and C019 reporting).

For log10-dose fits, `xmid` and `scal` are log-dose quantities and EC50 is
`10^xmid`. The note explains this, and the parameter CIs can be exponentiated,
but `ec50` is absent. The C018 EC50 values (ng/mL) recovered by the QA harness
are:

| Analyte | EC50 | R² |
|---|---:|---:|
| IL6 | 0.319490 | 0.997095 |
| TNFa | 0.764965 | 0.995038 |
| IL1b | 0.128451 | 0.992103 |
| IL10 | 1.069437 | 0.999430 |
| CXCL8 | 0.467722 | 0.991757 |
| VEGF | 2.444643 | 0.998641 |

A model-aware display alias with transformed CI would prevent users from
reporting `10^xmid` as though it were raw-dose `xmid` (or vice versa).

#### GAP-08 — Analysis rows cannot be materialized as ordinary Data sheets

**Affects:** C018 EC50 summary, C022 BA pair axes, C024 calibrator-bias table,
any result-to-report table.

`blandAltman` helpfully returns per-pair `mean`/`diff`, but those rows cannot
be appended directly to a Data sheet. Likewise the six EC50 values and the
per-level calibrator bias audit must be assembled manually. The tests use
real Result sheets and real reports, but the tabular glue is external.

**Minimum feature:** “Send table to new Data sheet” for tabular Result fields
(parameters, Tukey rows, BA pairs, group statistics).

#### GAP-09 — Unpaired t-test results do not carry group statistics for SEM bars

**Affects:** C011.

The Welch result has the test and CI but no `groupStats`. The SEM bar test
therefore runs a second, real `anovaOne` Result and links its `groupStats` to
the graph. The numbers are valid, but a simple two-group densitometry chart
should not need an otherwise redundant ANOVA result.

#### GAP-10 — Acceptance limits are annotations, not reusable QC gates

**Affects:** C021 (80–120%), C023 (affected dilution range), C024 (±10% bias).

The app can draw 80/100/120% reference lines and report p-values, but a
pass/fail rule is not persisted as a reusable analysis/QC object. This matters
because statistical significance and practical acceptance differ:

- C021 serum-low mean is 97.107% with p = 0.00534, but is inside 80–120%;
- C021 urine-high mean is 73.253% with p = 2.12e-5, and fails both;
- C024 slope CI excludes 1, yet every calibrator level passes the pre-set
  ±10% bias rule.

#### GAP-11 — Analysis and graph layouts are separate manual artifacts

**Affects:** C013, C020, C021, C023.

Repeated measures use subject-wide input, while the line graph needs
time-by-subject columns; ANCOVA uses long data, while the parallel-line graph
uses a wide replicate sheet. The real graph builder correctly aggregates
replicates, but the transpose/join is external.

## Workflow evidence

### C011 — Densitometry

Twelve noisy band pairs (six control, six treatment) reproduce the fixture's
background-subtracted ratios and fold-of-control values. The real log10
transform is used on the fold table. Welch t-test and one-way ANOVA agree with
base R. The bar graph has two SEM error brackets and a significance bracket;
the report contains the ANOVA Result. The target/loading ratio itself is
GAP-01, and the SEM link uses GAP-09's extra ANOVA Result.

### C012 — Phospho/total ratio

All eight paired ratios and percent-of-control columns are independently
recomputed. The real paired t-test is significant and matches base R; the real
paired graph has a bracket. Native ratio/percent creation is the only blocker.

### C013 — Phosphorylation time course

Real repeated ANOVA gives F(5,25) = 248.0412, p = 1.857e-20, with the explicit
sphericity-assumed note. The real line graph combines six subjects into one
mean trace with SEM at 0/1/3/6/12/24 h. All 15 pairwise production requests
match paired `t.test`; Holm adjustment is checked against `p.adjust`. The
manual comparison Result produces 15 real graph brackets but is labelled as a
workaround, not app Tukey output.

### C014 — Pulse-chase half-life

The exponential fit and all three parameter estimates match independent
`nls`. The half-life and CI are manually transformed as documented in GAP-05.
No half-life result field exists in the app.

### C015 — Protein quantitation

The standard fit is `A = 0.0129450 + 0.001810292*C`, R² = 0.999145; slope CI
is 0.00178487–0.00183572. Manual inversion gives approximately
69.0, 158.3, 318.3, 542.4, 958.6, and 1182.4 µg/mL. U5/U6 exceed the 800
µg/mL top standard and are explicitly flagged in the report table. This is
the linear case of GAP-02.

### C016 — Purification table

Specific activity, enrichment, and yield are independently verified at all
six steps. Final specific activity is 10.5 U/mg, enrichment 21-fold, and yield
42%. The real six-category bar graph is built from the label column. No R
method is needed; GAP-01 is the entire missing native derivation.

### C017 — Co-immunoprecipitation

The pulldown/input arithmetic is verified, and the three-group ANOVA matches
base R. All three Tukey rows match `TukeyHSD`; Mutant vs IgG is significant.
The real box plot uses `boxpoints = "all"` and real significance annotations.
The report contains the ANOVA Result.

### C018 — Multiplex cytokine panel

All six 4PL fits match independent log-dose `nls` estimates and have R² above
0.99. EC50 is summarized in the table above. IL6 P7 is above its standard
response range and VEGF P8 is below its range; the other 46 analyte/sample
measurements are back-calculated as positive finite concentrations. The
summary and range flags are QA-assembled because of GAP-02/07/08.

### C019 — Sandwich ELISA

Duplicate means and CVs are independently recomputed. The 1 ng/mL standard
(CV 22.058%) is removed through the real reducer, leaving seven standards.
The clean 4PL fit matches independent `nls` (R² = 0.999848, EC50 = 2.09805
ng/mL). U1–U7 pass the 15% CV rule; U8 (CV 18.791%) is excluded. All seven
qualified back-calculated concentrations are within 25% of their fixture
truth. The real SD graph and report contain only qualified samples.

### C020 — Parallel-line potency

The real derived column is log10 dose. Additive and interaction ANCOVA
coefficients match `lm`; the interaction p = 0.33637, so the parallelism gate
passes. Relative potency is 2.37065 with externally computed delta-method
95% CI 2.039–2.756 and Fieller CI about 2.05–2.77. The graph has replicate
means and manually annotated parallel lines; the report has both ANCOVA
Results. The missing uncertainty contract is GAP-06/R-C2-02.

### C021 — Spike recovery

All six matrix × level requests match base R:

| Matrix/level | Mean recovery | p vs 100% | Practical 80–120% gate |
|---|---:|---:|---|
| Serum low | 97.107% | 0.00534 | PASS despite significant small bias |
| Serum mid | 93.268% | 0.09544 | PASS |
| Serum high | 89.423% | 0.00239 | PASS despite significant bias |
| Urine low | 103.409% | 0.23195 | PASS |
| Urine mid | 101.078% | 0.67201 | PASS |
| Urine high | 73.253% | 2.12e-5 | **FAIL: matrix effect** |

The graph carries 80/100/120% reference lines. Recovery derivation and the
acceptance rule are GAP-01/10.

### C022 — Lot-to-lot bridging

Thirty paired patient samples were used for every method:

| Method | Result | Independent verification |
|---|---|---|
| Paired t | mean old−new = −6.83525, p = 4.21e-9 | `t.test(..., paired=TRUE)` |
| Deming | intercept 0.620293, slope **1.052064**, slope 95% CI **1.016006–1.088123** | moments formula + mcr-style SE |
| Passing–Bablok | intercept 1.422537, slope **1.043915**, slope 95% CI **1.006099–1.080444**, 435 pairwise slopes | independent rank-shift algorithm |
| Bland–Altman | bias **−6.83525**, SD 4.53477, LoA **−15.72339 to 2.05289**, bias −5.5667% | direct differences + t CI |

Deming and PB intercept CIs include zero; both slope CIs exclude 1. BA
per-pair mean/difference rows match the fixture columns. The PB `mcr`
reference case also matches slope 1.9773667, intercept 0.1018499, slope CI
1.9333333–2.05, and intercept CI −0.15–0.30. The graph contains identity,
Deming, PB, bias, and LoA lines; the report contains all four Results.

**Verdict:** the numerical trio is sufficient for C022. The only compromises
are GAP-01/08 (BA axes and table glue) and GAP-10 (no persistent acceptance
rule).

### C023 — Dilution linearity

Overall observed-vs-expected regression gives slope **1.005998**, 95% CI
**0.986740–1.025256**, R² = 0.998129, so the usual slope-vs-1 gate passes.
That gate is insufficient: 16× recovery is 83.348% (p = 0.00355) and 32× is
67.055% (p = 0.000143), while 1×/2×/4×/8× are compatible with 100%. The
affected range is therefore 16× and 32×. The real identity and 100% reference
graphs are built; the range call is a QA interpretation, not a stored QC rule.

### C024 — Calibration bridging

Deming gives intercept 0.0785634 and slope **1.060949**, slope 95% CI
**1.051511–1.070387**. Although that slope CI excludes 1, fitted bias at all
six calibrator levels is about +6.1% to +6.9%, within the pre-set ±10% rule;
observed level-mean biases are also within ±10%. **Accept the new lot.** The
graph and report are real; the acceptance table is QA-assembled (GAP-10).

## R-fix-needed

These are output-contract/completeness requests, **not numerical defects**.
All production values that exist matched the independent references.

### R-C2-01 — `anovaRepeated`: expose post-hoc comparison rows

Add a `posthoc` option returning comparison rows compatible with the graph
bracket parser (`group1`, `group2`, `diff`, `ciLow`, `ciHigh`, `pAdj`), with
within-subject multiplicity handling and a reference-group option for
Dunnett-style workflows. Without this, C013 cannot produce native Tukey/all-
comparison brackets. Do not silently relabel independent paired t-tests as
repeated-measures Tukey output.

### R-C2-02 — `ancova`: return uncertainty needed by parallel-line models

At minimum add `ciLow`/`ciHigh` to each `coefTable` row, `dfResidual`, residual
scale, and the coefficient covariance (or a documented covariance subset). A
useful optional addition would be a parallel-line relative-potency block with
log-scale delta-method and/or Fieller intervals. The current additive and
interaction estimates are correct; the missing fields prevent a self-
contained potency report.

### R-C2-03 — `nlreg`: expose scientifically requested derived parameters

- `fourPL`: return `EC50` and its CI on the dose scale, including
  `10^xmid` when the fit used log10 dose. Keep `doseScale` explicit so a
  raw-dose fit is never confused with a log-dose fit.
- `exponentialDecay`: return `k = exp(lrc)` and `halfLife = ln2/k`, with
  appropriately ordered transformed CIs, or a documented derived-parameter
  mechanism.

These aliases can be added without changing the underlying `nls` fit.

### R-C2-04 — `ttestUnpaired`: optionally include group statistics

Add `groupStats` (`name`, `n`, `mean`, `sd`) like `anovaOne`/`anovaRepeated`.
This would let the existing graph error-bar source use a two-group t-test
Result directly instead of requiring a redundant ANOVA solely for SEM bars.

**No R-fix-needed for:** `deming`, `passingBablok`, or `blandAltman` on the
C022/C024 data. Their point estimates, intervals, fitted values, residuals,
and pair rows agreed with independent calculations, and PB matched the `mcr`
reference case.

## Reproduction

From `/Users/kowalski/Work/darkn`:

```bash
node qa/complex-2/make-fixtures.mjs
npx vitest run qa/complex-2/batch2.test.ts   # 31 passed
Rscript qa/complex-2/batch2.R                # 266 checks, 0 failures
npx tsc --noEmit                              # clean
```

`batch2.R` exits non-zero on any disagreement. `batch2.test.ts` regenerates
fixtures deterministically and fails if a real transform, analysis, graph,
or report path regresses. No application or R source file was edited, and no
commit was created.

## Final repository-wide verification

Run after the QA artifacts were complete (2026-12-19):

| Command | Result |
|---|---|
| `Rscript r/test_methods.R` | **74 passed, 0 failed** (`qa/complex-2/final-test-methods.log`) |
| `bash scripts/e2e.sh` | **101 passed, 0 failed** (`qa/complex-2/final-e2e.log`) |
| `npx vitest run` | **37 files, 529 tests passed**, including this batch's 31 tests (`qa/complex-2/final-vitest.log`) |
| `npx tsc --noEmit --pretty false` | Exit 0 (`qa/complex-2/typecheck.log`) |
| `Rscript qa/complex-2/batch2.R` | **266 checks, 0 failures** |

Vitest emitted expected jsdom canvas/`localStorage` warnings and a deliberate
`render exploded` error-path test, but the run exited 0. No node or R process
was left listening after the batch; the only remaining `scripts/e2e.sh`
process belonged to another agent's concurrent `qa/complex-4` run and was not
interfered with.

Final `git status --short` showed only untracked `qa/complex-2/`,
`qa/findings-complex-2.md`, and other agents' paths (`qa/complex-4/`,
`qa/findings-complex-4.md`, and `qa/simple-D/tmp/autosave-*`). Those other
paths were left untouched. Nothing was committed.