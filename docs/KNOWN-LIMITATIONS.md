# Known limitations and gap register

This is the consolidated, honest roadmap anchor for darkn. It is assembled
from the per-batch QA findings (`qa/findings-simple-*.md` and
`qa/findings-complex-*.md`) and covers both missing workflow capabilities and
places where a numerically correct result can still be misread. The live
per-workflow verdicts remain in [qa/QA-PROGRESS.md](../qa/QA-PROGRESS.md); the
campaign structure and rerun instructions are in
[qa/README.md](../qa/README.md).

**Severity.** **Blocker** means the requested scientific result cannot be
produced correctly through the UI without external computation or a private
protocol call. **High/Major** means a substantial manual workaround or a real
risk of a wrong conclusion. **Medium** means a contained manual step or a
reporting weakness. **Low/Minor** means a small, low-risk gap. **Intentional
contract** means the current refusal is deliberate and safer than fabricating
inference.

## Priority summary

| # | Limitation | Severity | Principal workflows | Minimal remedy |
| --- | --- | --- | --- | --- |
| A | [Formula-derived columns and transform coverage](#a-formula-derived-columns-and-transform-coverage) | **Blocker** | C001–C002, C008–C012, C016–C017, C021–C023, C025, C027–C029, C034–C035, C039, C043–C047, C049–C050, C053, C056, C060, C063, C065, C071–C072, C074–C076, C078–C082, C084, C086–C087 | Validated formula-derived columns, the missing transforms, row-wise aggregates, and explicit exclusion/validation feedback |
| B | [Calibration back-calculation for unknowns](#b-calibration-back-calculation-for-unknowns) | **Blocker** | C015, C018, C019, C084 | An “Interpolate unknowns” action on a saved fit, with dilution, range policy, flags, and provenance |
| C | [Windowed and first-N row-range operations](#c-windowed-and-first-n-row-range-operations) | High / Major | C033, C043–C047 | Fit-range/window controls that keep the full curve visible and store the window with the result |
| D | [Parameter back-transformation and derived reporting](#d-parameter-back-transformation-and-derived-reporting) | High / Major | C014, C018–C020, C025, C034–C037, C039–C040, C042, C046, C049–C050, C053, C056, C059, C062, C064–C065, C070, C080 | Model-aware aliases, transformed CIs, and derived quantities such as EC50/IC50, k, t½, Emax, and ratio effects |
| E | [ICC and design-effect surfacing](#e-icc-and-design-effect-surfacing-for-mixed-models) | High / Major | C058–C059, C061, C063, C068 | Report ICC, design effect, random-effect levels, and denominator df beside variance components |
| F | [Nested and repeated random effects](#f-nested-and-repeated-random-effects) | High / Major | C063, C066, C068 | Nested random intercepts and repeated/mixed ANCOVA routes; label one-level fits as approximations |
| G | [Heatmap graph type](#g-heatmap-graph-type) | Medium | C078 | A matrix heatmap with labels, color scale, and optional clustering |
| H | [Responsive layout](#h-responsive-layout) | Medium | S098 | A minimum-usable-width strategy and a small set of pane/sidebar breakpoints |
| I | [Rule-based QC flags and acceptance gates](#i-rule-based-qc-flags-and-acceptance-gates) | High / Major | C003, C006, C019, C021, C023–C024, C041, C079–C088 | Versioned QC rules, row-wise replicate/outlier sweeps, and separate flagged/excluded states |
| J | [Analysis-chaining generalization](#j-analysis-chaining-generalization) | High / Major | C004, C008, C018, C022, C024, C036, C046, C059, C062, C064, C067, C071, C073–C074, C077, C082, C086–C088 | Materialize result tables into Data sheets, collect fit parameters, and let graphs/chains consume saved results directly |

Additional gaps are grouped in sections K–S below.

---

## A. Formula-derived columns and transform coverage

**Severity:** Blocker — the largest single source of non-native workflows.

**Affected workflows:** C001, C002, C008, C009, C010 (GAP-1); C011, C012,
C016, C017, C021, C022, C023 (GAP-01); C025, C027, C028, C029, C034
(F-C3-01); C035, C039 (F-C4-01); C043, C044, C045, C047 (F-C5-01); C049
(F-C5-07); C050 (F-C5-04); C053, C056, C060 (F-C6-01/02); C063, C065
(F-C7-02); C071, C074, C075, C078 (F-C8-01); C072, C076 (F-C8-02); C079,
C080, C081, C082, C084, C086, C087 (F-C9-03).

**What is missing.** The native derived-column set is limited to `log10`,
`ln`, `zScore`, and `percentOfMax`. It cannot express the quantities on which
these workflows depend:

- ratios, differences, products, reciprocals, powers, and constants — for
  example ΔCt/ΔΔCt, `2^-ΔΔCt`, percent input, phospho/total, specific
  activity, recovery, internal-standard ratios, BA pair axes, blank-corrected
  viability, and `(A + B)/2` / `A − B`;
- `log2`, `-log10`, `exp`, `sqrt`, `arcsinSqrt`, and boundary-aware `logit`,
  plus control-row or per-row baseline references such as
  `(Fpeak − F0)/F0`;
- row-wise mean/SD/CV, row totals, relative-abundance proportions, and
  label-masked series;
- validation feedback. Unsupported transform names can return the project
  unchanged, and a finite input such as 0% can become `null` through a log
  transform with no visible explanation, changing the analysis n.

`percentOfMax` is a whole-column operation; it is not percent-of-control,
percent-of-vehicle, percent-of-baseline, or a detection-limit rule.

**Minimal remedy.** Add a validated formula-derived column with column
references, constants, parentheses, `+ - * / ^`, comparisons, conditional
expressions, `exp`/`log`/`log2`/`log10`, `sqrt`, `arcsinSqrt`, and a
documented logit boundary policy. Add row-wise aggregate helpers and explicit
control-row/baseline references. Reject unknown transforms visibly, report
finite-to-null exclusions with counts and reasons, and preserve formula
provenance. For detection-limit data, support a censoring/`<LOD` state and an
explicit floor or censored-data policy rather than silently dropping the
observation (C050, C060, C084).

## B. Calibration back-calculation for unknowns

**Severity:** Blocker for quantitative immunoassay and calibration workflows.

**Affected workflows:** C015, C018, C019 (GAP-02), with the same conversion
needed in C084.

**What is missing.** `linreg` and `nlreg` return a fitted model but no inverse
estimate for unknowns. Linear calibration requires `(y − intercept)/slope`;
log-dose 4PL requires inversion of the logistic response followed by
`10^xlog`. C015 U5/U6, C018 IL6 P7 and VEGF P8, and C019's unknowns must be
back-calculated externally, and an unqualified point estimate invites
extrapolation beyond the validated standard range.

**Minimal remedy.** Add **Interpolate unknowns** on a fit Result: select
response columns, an optional dilution factor, and a range policy; create a
Data sheet containing sample, concentration, `InRange`, flag, and source
Result ID. Exclude out-of-range standards/unknowns from ordinary numeric
reporting, and hide the log-dose parameterization for 4PL while exposing
EC50 and back-calculated concentration on the dose scale.

## C. Windowed and first-N row-range operations

**Severity:** High when a full-curve fit is mistaken for an exponential-phase
rate; otherwise Major.

**Affected workflows:** C033 (F-C3-02); C043, C044, C045, C046, C047
(F-C5-01/02).

**What is missing.** Analysis requests carry the selected vectors but no
row range, x-window, mask, or “first N points” control. C033 needs a separate
early-points sheet; C043–C047 require manually copied windows and transcribed
slopes. In C043 the full-curve log2 slope is only 0.63–0.67 of the correct
exponential-window slope, so the missing control is also a scientific hazard.

**Minimal remedy.** Add `firstN`, `rowStart`/`rowEnd`, or an x-interval
control to regression and a first-class **windowed linear fit**. Preserve the
full curve for plotting, store the window, source curve, slope, CI, R², and
derived doubling time in the result, and warn when systematic residual phases
suggest that the selected window is not the exponential phase.

## D. Parameter back-transformation and derived reporting

**Severity:** High / Major. Fits are generally correct; the report surface is
not yet the scientific quantity the user asked for.

**Affected workflows:** C014 (GAP-05); C018, C019 (GAP-07); C020 (GAP-06);
C025, C034 (F-C3-04); C035, C036, C037, C039, C040, C042 (F-C4-03/04/07);
C046, C049, C050 (F-C5-06/07/09); C053, C056, C059, C062 (F-C6-06/08);
C064, C065, C070 (F-C7-05/06/09); C080 (F-C9-08).

**What is missing.**

- Log-dose 4PL results expose `xmid`/`scal`; IC50/EC50 (`10^xmid`), Hill
  (`1/(ln10·scal)`), direction-aware Top/Bottom, and Emax are not first-class
  labels with transformed CIs.
- Exponential decay reports `lrc`; users need `k = exp(lrc)`, half-life,
  doubling time, t90, and mobile fraction with correctly ordered transformed
  intervals.
- Relative potency, therapeutic index, and other ratios of fitted parameters
  have no native result, uncertainty propagation, or covariance/df route.
- Log-scale group results lack geometric means, ratio CIs, and original-scale
  labels; Mann–Whitney and signed-rank location intervals are easy to copy on
  the wrong scale.
- A `null` profile limit is not distinguished from an uncomputed value.

**Minimal remedy.** Add model-aware display aliases and transformed CIs for
4PL, decay, growth, and recovery models. Add derived-parameter results for
`k`, t½, t90, doubling time, EC50/IC50, Emax, relative potency, and
therapeutic index, with a documented delta-method/log-scale interval and an
explicit independence assumption. Offer back-transformed geometric-mean and
ratio summaries for log-derived analyses. Preserve an explicit
`unbounded`/`unavailable` CI state instead of an ambiguous blank.

## E. ICC and design-effect surfacing for mixed models

**Severity:** High when subsamples are mistaken for biological replicates.

**Affected workflows:** C058, C061 (F-C6-03); C059 (F-C6-07); C063
(F-C7-01); C068 (F-C7-03).

**What is missing.** `mixedModel` returns variance components but the result
does not surface the intraclass correlation or the design effect. In the QA
fixtures, naive field/cell analyses are strongly anti-conservative:

- C058: naive field ANOVA p = 0.002144 versus well-level p = 0.14302, ICC
  0.89889;
- C061: naive p = 0.005123 versus well-level p = 0.11398, ICC 0.84458;
- C068: naive cell p = 1.94×10⁻¹⁰ versus image-level p = 0.05795; ICC
  0.42425 and a 20-cell design effect of 9.06078;
- C059's batch ICC 0.362 is estimated from only three batches.

**Minimal remedy.** Report ICC (with a short interpretation), design effect,
number of random-effect levels, and denominator df next to the variance
components. Warn when an ungrouped analysis ignores an available nesting
column, and when roughly fewer than 5–6 random-effect levels make the
variance/ICC exploratory. Offer a “subsamples nested in experimental units”
path that averages to the unit or fits the mixed model with the correct
subject.

## F. Nested and repeated random effects

**Severity:** High / Major.

**Affected workflows:** C063 (F-C7-01); C066 (F-C7-04); C068 (F-C7-03).

**What is missing.** The mixed-model request accepts one `subject` column.
C063 has cells within coverslips within animals, so
`Condition + (1|Animal/Coverslip)` cannot be expressed and the app cannot say
which one-level approximation is defensible. C066's point-level ANCOVA treats
nine repeated sweeps per cell as independent; its interaction p is about 48
orders of magnitude smaller than the appropriate cell-level slope test. The
ANCOVA coefficient table also lacks confidence intervals.

**Minimal remedy.** Support nested random intercepts (or an explicit
“animal/coverslip” subject builder), show levels at each tier, and add a
repeated-measures/mixed ANCOVA route with a cell random intercept and random
slope where identifiable. Label one-level fits as approximations, warn that
point-level ANCOVA ignores within-cell repetition, and add coefficient CIs to
the ANCOVA output contract.

## G. Heatmap graph type

**Severity:** Medium.

**Affected workflow:** C078 (F-C8-08).

**What is missing.** `buildPlotModel` rejects `heatmap` as an unsupported
graph type. The eight-marker panel can only be summarized as a multi-series
grouped bar, which has no matrix color scale, clustering, dendrogram, or
marker/sample annotation.

**Minimal remedy.** Add a heatmap graph type accepting a numeric matrix or
selected value columns, row/column labels, a color-scale legend, and optional
row/column clustering. Until then, document grouped bars as a summary
workaround rather than a heatmap equivalent.

## H. Responsive layout

**Severity:** Medium.

**Affected workflow:** S098.

**What is missing.** The stylesheet has a single `@media` rule. At half-screen
width the grid and graph panes compress rather than adapt; the app is
effectively fixed-desktop.

**Minimal remedy.** Define a minimum usable width and two or three
breakpoints: collapse the sidebar, auto-collapse the style panel, and stack
or prioritize the graph/grid panes. Keep export dimensions independent of the
window layout.

## I. Rule-based QC flags and acceptance gates

**Severity:** High / Major.

**Affected workflows:** C003, C006 (GAP-6); C019 (GAP-03); C021, C023,
C024 (GAP-10); C041 (F-C4-08); C079–C088, especially C084 and C085
(F-C9-01/03/04).

**What is missing.** Thresholds and acceptance limits are annotations, not
reusable rules that re-evaluate when data change. Duplicate-well mean/CV,
blank + 3SD/+10SD, recovery windows, slope-versus-1, and threshold crossings
are computed as ordinary columns. Grubbs accepts one vector per dispatch, so
a 20-row triplicate plate needs 20 requests and has no family-level error
control or review queue. A flag is not an exclusion: C084 needs
detection-rate context and C085 needs effect size, assignable cause, and
multiplicity context.

**Minimal remedy.** Add versioned QC rules with explicit inputs, limits,
missing-data policy, and `pass`/`fail`/`review` outcomes. Support mean/CI
versus limit, recovery windows, threshold crossing, and interaction-aware
rules. Add row-wise replicate mean/SD/CV and a triplicate outlier sweep with
plate IDs, raw and multiplicity-adjusted p-values, effect sizes, and a
configurable tail mode. Keep `flagged` and `excluded` as separate states with
a reversible reason/audit trail.

## J. Analysis-chaining generalization

**Severity:** High / Major.

**Affected workflows:** C004, C008 (GAP-5); C018, C022, C024 (GAP-08);
C036 (F-C4-05); C046 (F-C5-06); C059, C062 (F-C6-06); C064 (F-C7-05);
C067 (F-C7-07); C071, C074 (F-C8-05); C073 (F-C8-03); C077 (F-C8-07);
C082, C086, C087, C088 (F-C9-02/07).

**What is missing.** Results chaining currently handles selected numeric
arrays; it does not generalize to tabular result objects or fit parameters.
Consequences include:

- PCA scores/loadings, Bland–Altman pairs, Deming/PB fits, ROUT outlier
  indices, and ranked result tables cannot be materialized as ordinary Data
  sheets with provenance;
- a graph spec cannot reference a Result field directly, so PCA score plots,
  method-comparison lines, BA plots, and reference-limit plots are assembled
  by hand;
- per-replicate nonlinear fits must be transcribed into a parameter table
  before a grouped or mixed comparison;
- ROUT cleanup is a manual index-to-row copy that can go stale, and there is
  no native central-95% reference-interval result.

**Minimal remedy.** Add **Send table to new Data sheet** for tabular Result
fields, with source IDs and sample/group labels preserved. Add a
parameter-collection step across saved fits (parameter, fit, experiment) and
a chainable “exclude flagged rows into new table” action. Let graph presets
consume PCA scores, Deming/PB, BA pairs/bias/LoA, and reference-limit fields
directly, including identity/LoA reference lines. Longer term, allow graph
specs and analysis chains to reference chainable result tables without a
manual copy.

---

## Additional documented gaps

### K. Repeated-measures post-hoc and explicit null hypotheses

| Limitation | Affected workflows | Severity | Minimal remedy |
| --- | --- | --- | --- |
| `anovaRepeated` returns the omnibus test and group statistics but no Tukey/Dunnett/Holm comparison rows for brackets; sphericity corrections are not applied. | C004, C013 (GAP-4/GAP-04), C079 (F-C9-05) | Major | Add `posthoc` (`none`, `holm`, `tukey`, `dunnett`) returning `group1`, `group2`, `diff`, CI, and `pAdj` rows consumable by the bracket path; name the adjustment and preserve the omnibus result. |
| Regression reports the zero-slope null only; slope-versus-1 acceptance is a manual CI rule. | C081 (F-C9-05) | Major | Add an explicit null-slope/equivalence option so the estimate, CI, and p-value state which hypothesis was tested. |

### L. Per-series graph styling and reference lines

| Limitation | Affected workflows | Severity | Minimal remedy |
| --- | --- | --- | --- |
| Every Y series in a graph shares one marker/line mode, so observations and fitted curves cannot be a conventional markers-plus-line overlay without extra columns. | C025–C028, C030–C034 (F-C3-03); C035–C039, C041, C042 (F-C4-06) | Medium | Add per-series `mode: markers \| lines \| lines+markers` and let a saved fit be added directly as a line series on its own dose grid. |
| Method-comparison, DoE, and reference-limit figures need manually masked series and finite annotation segments; there is no automatic horizontal reference line. | C082, C086, C087, C088 (F-C9-07) | Medium | Add label-series splitting, native horizontal reference lines, and the result/graph presets described in section J. |

### M. Reshaping and summary-table input helpers

| Limitation | Affected workflows | Severity | Minimal remedy |
| --- | --- | --- | --- |
| Analysis layouts and graph layouts require external transpose/join work: subject-wide repeated input versus time-by-subject graphs, long ANCOVA versus wide parallel-line graphs, and separate wide/long mixed-model tables. | C013, C020, C021, C023 (GAP-11); C075 (F-C8-06) | Major | Add long/wide reshape helpers that understand subject/time/site identifiers and preserve IDs and provenance. |
| Fisher's exact test requires event-level rows; a natural 2×2 or R×C summary-count matrix must be expanded into thousands of events. | C055 (F-C6-04) | Major | Accept a labelled count matrix directly, with explicit orientation, while retaining the event-level path; offer category-collapsing for common panels. |
| Levene cannot consume the same wide group columns as ANOVA, forcing a manual wide-to-long reshape. | C048 (F-C5-03) | Major | Accept wide group columns for the spread test or provide a previewed reshape action. |

### N. Assumption diagnostics and model-scope guidance

| Limitation | Affected workflows | Severity | Minimal remedy |
| --- | --- | --- | --- |
| Homogeneity, classic ANOVA, and Welch ANOVA are disconnected; the ANOVA result gives no Levene/Welch recommendation even when the decision changes. | C048 (F-C5-03) | Major | Add an assumption panel showing the spread test and classic/Welch results side by side, with a justified recommendation. |
| Count outcomes get no normality/overdispersion gate or count-model alternative; raw ANOVA can look decisive while groups fail Shapiro and are strongly overdispersed. | C057, C059, C061 (F-C6-05) | Major | Attach non-blocking Shapiro/variance-to-mean/residual diagnostics and add Poisson and negative-binomial GLMs, with random intercepts where feasible. |
| `gofChisq` evidence scales with count depth; the same composition at ×10 counts changes p from 0.0512 to 1.60×10⁻¹⁹. A supplied weights column is ignored rather than applied or rejected. | C076 (F-C8-04) | Major | Teach count-depth semantics, show the normalized expected total, and either implement/document weights or reject the unused selection; offer a sample-level compositional method or explicit rarefaction. |
| Logistic separation can produce unbounded OR limits that serialize as null and look like missing output. | C049 (F-C5-07) | Medium | Show a dedicated separation warning and label unbounded/unavailable intervals explicitly. |

### O. Effect sizes and scale-aware nonparametric reporting

| Limitation | Affected workflows | Severity | Minimal remedy |
| --- | --- | --- | --- |
| Mann–Whitney returns U and p but no effect size or CI; `ciWidth` is accepted but unused. | C069 (F-C7-08) | Medium | Add rank-biserial correlation with CI and a Hodges–Lehmann location shift with CI, using the existing `ciWidth`. |
| The signed-rank Hodges–Lehmann estimate and CI are on the raw CFU scale and can be misreported as a log-reduction interval; censoring changes the paired n. | C050 (F-C5-09) | Medium | Label estimate and scale explicitly and provide a separate, clearly defined log-reduction effect with its censoring/floor policy. |

### P. t-test group statistics for plotting

| Limitation | Affected workflows | Severity | Minimal remedy |
| --- | --- | --- | --- |
| Unpaired t-test results carry no `groupStats`, so an SEM bar chart needs a redundant ANOVA result. | C011 (GAP-09) | Minor | Return the same per-group n/mean/SD/SEM block used by other comparison methods so graphs can link it directly. |

### Q. Ranked exports and report completeness

| Limitation | Affected workflows | Severity | Minimal remedy |
| --- | --- | --- | --- |
| ANOVA returns group statistics but no ranked table; ranked fold-change and volcano tables are assembled externally from result rows. | C044 (F-C5-08); C071, C074 (F-C8-05) | Medium | Add a result-to-table operation that joins annotations, computes effect/significance columns, ranks rows, and exports a first-class CSV/volcano table. |
| The HTML report counts all sheets but renders no section for Layout sheets: a 30-sheet project says “30 sheets” with 28 sections. | S095 | Minor | Render Layout sheets (or a layout summary), or make the header count only rendered sections. |

### R. Domain-specific workflow templates

These are not numerical defects. They are places where a correct fit or test is
only the first step of the scientific workflow.

| Limitation | Affected workflows | Severity | Minimal remedy |
| --- | --- | --- | --- |
| Chou–Talalay combination index has no native home; Fa/Fu, Dx, CI, classification, and uncertainty are an eight-column manual chain. | C040 (F-C4-02) | Major | Select two saved single-drug 4PL results and a combination table; compute per-well/mean CI, classify synergy/additivity/antagonism, draw CI–Fa, and propagate fit uncertainty. |
| Quorum-sensing normalization and peak picking require 16 ratios and 16 argmax operations before ANOVA. | C051 (F-C5-05) | Major | Add a ratio transform and a peak-picking operation with configurable window, smoothing/interpolation, tie rule, and provenance; export picked times as an analysis-ready table. |
| Growth, recovery, and FRAP workflows need per-unit fits, manual parameter transcription, and manual half-time/mobile-fraction derivation. | C059, C062 (F-C6-06); C065 (F-C7-06) | Major | Offer per-unit model templates that return a parameter table, name k/t½/mobile fraction with transformed CIs, and feed a selected parameter into grouped or mixed comparison. |
| Operational MIC and model-based EC50 are different quantities and both are manual; log2 is absent for two-fold dilutions. | C049 (F-C5-07) | Medium | Add log2, an operational-MIC scan, and model-aware EC50/MIC output with transformed CIs and separation handling. |
| Variance components and precision summaries are not native results; total CV can hide a reversal in the dominant day/operator component. | C083 (F-C9-06) | Major | Add a replicated-factorial variance-components result with expected-MS formulas, optional random declarations, nonnegative truncation, percent contribution, and CV% against configurable limits. |
| Reference-range establishment has no native central-95% result; ROUT indices must be applied manually before describing the retained sample. | C088 (F-C9-02) | Major | Add a chainable exclusion action and a reference-interval method reporting n, exclusions, parametric and nonparametric central intervals, and the normality diagnostics used to choose. |
| Grouped/repeated custom fits require one fit per cell and manual table assembly; the accepted start/convergence evidence is not surfaced. | C067 (F-C7-07) | Medium | Add a grouped custom-fit workflow returning per-subject parameters joined to pairing/group columns, plus a compact convergence/start-sensitivity note. |

### S. Documented constraints and errata

| Item | Affected workflows | Severity | Current behavior and minimal remedy |
| --- | --- | --- | --- |
| Multi-column comma-delimited files with decimal commas remain ambiguous without a decimal-separator control; silently guessing could corrupt data. | S002 | Major data-risk, documented | Semicolon/tab decimal-comma input is fixed. Add an explicit decimal-separator choice for the ambiguous comma-delimited shape rather than guessing. |
| Re-importing the same file creates a second sheet with the same title. IDs keep the data distinct, but sidebar/title listings are ambiguous. | S019 | Minor | Add a reducer/dialog title-deduplication policy (for example `name`, `name (2)`) while preserving id-based identity. |
| `linreg` refuses n = 2 because an exact two-point line has zero residual df and no SE/t/p/CI. | S047 | Intentional contract | Keep the refusal. If needed, add a separate descriptive-only saturated-fit contract that cannot be mistaken for inference. |
| `linreg` requires strictly positive finite weights; a zero-weight row is rejected rather than silently dropped. | S051 | Intentional contract | Keep the explicit contract, or add a visible “exclude this row” action that records the policy before fitting. |
| The C029 approach text writes `Ki = Km(app) − Km`, which is dimensionally ΔKm, not Ki. The R code is not at fault. | C029 (F-C3-05) | Documentation erratum | Correct the approach text to `Ki = [I]·Km/(Km_app − Km)` (or `Ki = Km0/slope(Km_app vs [I])`) and retain the dimensional caveat. |

---

## Closed during the campaign

The following gap-register items were fixed and regression-tested after their
findings were written. They are kept here so the register remains a complete
audit trail.

| Original gap | Fix |
| --- | --- |
| `ttestMatrix` silently tested every pair because the UI never sent the R `pairs` design (GAP-3; C001, C007). | Pairing modes (`all`, `consecutive`, `suffix`) with a live family-size preview; non-default designs persist for recompute. Verified again in C071, C074, and C078. |
| Row-label bar charts used the average matched SD for every row (GAP-7; C001, C010). | Row-specific error amounts are used; the regression changed `[0.3, 0.3]` to `[0.1, 0.5]`. |
| Error-column discovery was naming-sensitive and could silently omit brackets (GAP-8; C001, C010). | Added a per-series error-column picker with a visible unmatched state. |
| One-sided Grubbs used a two-sided p-value tail, so p and `isOutlier` could disagree (C003). | One-sided and two-sided tails now use their respective formulas, with critical-tail identity tests. |
| One failed or constant column aborted an entire `ttestMatrix` (C007). | Failed comparisons return NA statistics plus an `error` field; valid comparisons and p-value adjustment are unaffected. |
| `wilcoxonSigned` accepted but ignored its advertised CI width and location options (C050). | The signed-rank result now honors `ciWidth` and `mu`, with regression coverage against `wilcox.test`. |

## Source coverage

The complex-batch findings contain **74 numbered gap/finding entries** (8 + 11
+ 5 + 8 + 9 + 8 + 9 + 8 + 8 across batches 1–9), of which GAP-3, GAP-7, and
GAP-8 were closed during the campaign. The simple suite contributes six
additional documented items (S002 residual ambiguity, S019, S047, S051, S095,
S098). They are consolidated here into the ten primary groups A–J and the
additional groups K–S; repeated manifestations of the same missing capability
share one remedy rather than being counted as unrelated features.