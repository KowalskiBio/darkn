# Overnight QA batch 10 — C089–C100 (assay development & reporting)

Date: 2026-12-19  
Environment: macOS, R 4.6.0, Node 26.13.1 / Vitest 5.1.2, TypeScript 6.0.3  
Scope: workflows 89–100 in `qa/approaches_complex.txt` (tracked here as
C089–C100).

## Scope and verdict

Batch 10 exercised the real import → reducer → request-builder → R dispatch →
graph/layout/template/report path:

```
23 deterministic CSVs
-> parseDelimitedText/buildDataSheet (real import)
-> projectReducer computed columns and column-title renames
-> buildAnalysisRequest (real nlreg, customFit, weighted linreg, ANCOVA,
   ANOVA/Tukey, mixedModel, paired t, and survival contracts)
-> r/darkn.R over the stdio JSON-lines protocol
-> buildPlotModel, buildLayoutFigure, save/apply/export/importTemplates,
   ResultsView rendering, and buildProjectReport
```

- **24/24 Vitest tests pass** (`qa/complex-10/batch10.test.ts`).
- **705/705 independent base-R checks pass** (`qa/complex-10/batch10.R`)
  across **43 real stdio requests**.
- `node qa/complex-10/make-fixtures.mjs` regenerated all 23 CSVs with
  unchanged SHA-256 hashes. The fixtures are deterministic.
- `r/darkn.R` was treated as **read-only** and was not modified. No R-side
  numerical defect was reproduced: production estimates, intervals,
  statistics, p-values, fitted vectors, residuals, survival curves, and
  mixed-model variance components matched independent references.
- The independent checks use `nls`/`SSfpl`/`SSasymp`, `optim` followed by
  bounded `nls`, `lm`, `aov`/`TukeyHSD`, `t.test`, `lme4`/`lmerTest`, and
  `survival::survfit`/`survdiff`. Vitest expectations are not reused as the
  R reference.
- Unsupported application operations are materialized as computed columns or
  QA-assembled tables and are disclosed below. They are **manual
  workarounds**, not native derived-column, acceptance-rule,
  results-to-table, or graph-assembly support.

### Headline results

| Workflow | Numerical result and verdict | Manual work / severity |
|---|---|---|
| C089 4PL vs 5PL | Native 4PL R² = **0.9992172348**, SSE = **30.526524**; custom 5PL R² = **0.9992348444**, SSE = **29.839780**. ΔR² = **0.0000176096**. `asym` = **0.8657842**, 95% CI **0.6137229–1.288129**, crosses 1. **Keep 4PL.** | Residual RMS and identifiability decision are QA diagnostics, not a stored model-selection result. **Minor** |
| C090 weighting | Unweighted slope **1.8049006**; 1/y²-weighted slope **1.7934971**. Low-end residual RMS falls **0.03490457 → 0.01416022**; high-end RMS changes **0.9538096 → 0.9672762**. Weighted R² = **0.99805965**. | `customFit` has no weights field; weighted native `linreg` is the linear workaround. **Major** |
| C091 cross-species parallelism | Human-vs-Rat interaction p = **0.004645432**: **not parallel**. Human-vs-Mouse p = **0.7483379**, additive group p = **0.8232016**: compatible. Human-vs-Cynomolgus p = **0.9502245**, additive group p = **0.8774473**: compatible. | Per-species percent-of-top normalization and direct-use decisions are manual. **Medium** |
| C092 relative potency | Common-slope relative potency = **1.12583955**, external 95% CI **1.08291886–1.17046136** = **108.29–117.05%**. Interaction p = **0.5790112**. **Passes 80–125%.** | RP, covariance, and delta-method interval are external. Existing **R-C2-02**. **Major** |
| C093 Kd panel | Six real one-site fits converge; Kd = **0.512974, 1.047860, 1.989328, 5.311186, 9.935539, 18.951659**. Forest-style graph renders all six estimates and intervals. | Results are manually copied into a table with CI half-widths; there is no native forest plot type. **Medium** |
| C094 mutant turnover | ANOVA F = **242.390176**, df = **4/35**, p = **5.485607×10⁻²⁵**. Ranking: **MutD 19.784444 > MutB 14.153879 > MutA 11.715405 > WT 10.508835 > MutC 9.085600**. All 10 Tukey comparisons match base R; graph has 10 brackets. | Ranked export is manually assembled. **Minor** |
| C095 stability budget | t90 at 2–8C/25C/30C/40C = **1144.459, 232.318, 56.4182, 18.5292 months**. **40C fails** the 24-month gate; the other three pass. All native exponential R² > **0.999**. | `k = exp(lrc)`, `t90 = ln(10)/k`, gate labels, and table are manual. Existing **R-C2-03**. **Medium** |
| C096 cross-run study | Run factors **1, 1.1307560, 0.9104500**. Drug effect **19.306406**, SE **0.9267295**; F = **434.007**, df = **1/32**, p = **3.536724×10⁻²⁰**. Run variance **3.677212**, residual **7.729448**, ICC **0.3223741**. | Reference-ratio normalization is manual; Run is supplied as the random-intercept subject. **Medium** |
| C097 drift audit | Slope **0.01977614**, intercept **100.066826**, p = **1.314152×10⁻²¹**, R² = **0.91151649**. Extrapolated 400-run drift = **7.905173%**, exceeding the 5% rule. | Drift percentage and acceptance rule are manual. **Minor** |
| C098 full study | Twelve real analyses: nine paired tests plus three one-site fits. Project has 12 Data + 12 Results + 4 Graph + 1 Layout = **29 sheets**. The 2×2 layout builds four panels and seven traces. Report contains **28 sections**, not 29: **Layout is omitted**. | Native report integration lacks Layout rendering. **Major** |
| C099 teaching templates | Five templates save/export/import and apply to bar, dose-response, survival, scatter, and residual targets. Bindings, linked result IDs, titles, annotations, and cached survival payload are preserved; all five target graphs render. Duplicate import gets ` (2)` names. Survival log-rank χ² = **11.5**, df = **1**, p ≈ **0.0007**. | **PASS; no manual workaround or new finding.** |
| C100 blinded analysis | ANOVA p = **5.28374685×10⁻¹³** is invariant under rename. Values, tick labels, column IDs, and graph bindings follow the reducer rename. Stored result labels remain `Blinded_A/B/C`; significance brackets fall **3 → 0**; reanalysis restores **3**. | Stored result snapshots are stale and old Tukey names no longer match. **High** |

## Findings by severity

### F-C10-01 — High: column rename silently strands result labels and significance brackets (C100)

`projectReducer` correctly renames the columns and all ID-based graph bindings
continue to resolve. The numerical content is unchanged. The problem is the
provenance snapshot in the existing Results sheet:

- `groupStats[].name` and the stored Tukey comparison names remain the blinded
  labels;
- the graph now obtains revealed tick labels from the renamed columns;
- result-driven brackets are drawn by matching those old comparison names to
  the new group names, so all three brackets disappear without an error;
- re-running ANOVA under the revealed names restores the same p-value and the
  three brackets.

This is not an R defect. It is a stale-result/annotation invalidation problem.
For blinded or relabeled studies, users can reasonably believe the old result
and graph still describe the displayed groups. The application should either
propagate a column-title rename into dependent result labels and comparison
names transactionally, or mark dependent Results/Graph sheets stale and offer
an explicit reanalysis. It must not silently rewrite historical results without
preserving provenance.

### F-C10-02 — Major: report counts a Layout sheet but renders nothing for it (C098)

`buildProjectReport` switches only on `Data`, `Results`, and `Graph`, while its
header counts every `project.sheets` entry. The C098 project therefore says
**“29 sheets”** but contains 28 `report-sheet` sections: 12 Data + 12 Results +
4 Graph. The Layout title and `Layout ·` marker are absent.

This is not a layout-engine failure: `buildLayoutFigure` independently returns
no errors, four populated panels, seven traces, four axis domains, and panel
annotations. The gap is specifically report integration. Until Layout
rendering exists, the report should either render a static layout figure with
panel provenance or report an explicit exclusion/count that does not claim the
Layout was included.

### F-C10-03 — Major: custom-equation weighting is not representable (C090)

`CustomFitParams` accepts only `x`, `y`, `equation`, `starts`, and `ciWidth`.
The request-builder probe confirms that selecting a weights column while using
the custom model produces a `customFit` request with **no `weights` member**.
Native `linreg`, by contrast, transmits the aligned vector and returns
`weighted` plus `weightSummary`.

For this linear standard-curve equation, native weighted `linreg` is a valid
workaround and demonstrates the intended effect: low-end RMS improves by about
**59.4%**, while the high end is not forced to improve. It does not solve the
general nonlinear weighted custom-fit use case. `customFit` should either
accept and validate aligned weights (including the R-side weighted objective)
or reject a weights selection explicitly; silently dropping it is the unsafe
part.

### F-C10-04 — Major: parallel-line potency uncertainty remains outside the native result (C092 / R-C2-02)

The additive ANCOVA estimates are correct, and the current `coefTable` now
includes coefficient `ciLow`/`ciHigh` (the older batch-2 statement that those
fields were absent is stale). The result still does not provide the residual
degrees of freedom, residual scale, coefficient covariance, or a
relative-potency block needed for a self-contained assignment.

The QA calculation uses the additive model's own coefficients and an
independently reconstructed OLS covariance:

```
slope = 25.0268181869
Test - Reference shift = 1.288293
RP = 10^(shift / slope) = 1.1258395466
log(RP) delta-method variance from vcov(lm), t(33)
95% CI = 1.0829188582 .. 1.1704613647
```

The parallelism premise is checked first (interaction p = **0.5790112**), and
the whole interval lies inside 0.80–1.25. This is a valid external
calculation, not a native darkn potency result or reusable acceptance object.

### F-C10-05 — Medium: scientific derived values and result-to-deliverable assembly remain manual (C089, C091, C093–C098)

The real fits and tests are sound, but several requested deliverables are
constructed around them rather than produced by them:

- **C091:** each response is manually divided by its species' top-dilution mean
  and multiplied by 100 before the real ANCOVAs.
- **C093:** six `Kd` estimates and native CI limits are manually converted to
  center/half-width columns. A scatter with column error bars and six text
  annotations emulates the requested forest-style display; darkn has no forest
  plot type or automatic result-row extraction.
- **C094:** group statistics are manually sorted into the ranked export table.
- **C095:** `lrc` is transformed to `k`, then to `t90`, and the 24-month gate is
  a manually created label column. There is no native derived-parameter CI.
- **C096:** Run2/Run3 reference ratios are manually computed against Run1 and
  applied to every test value before the real random-intercept fit.
- **C097:** the 400-run drift percentage and the 5% decision rule are external
  arithmetic.
- **C098:** analysis tables, graph sheets, and the layout are assembled by the
  QA harness. The report omission is separately reported as F-C10-02.

These workarounds are deterministic and independently checked, but they are
not reusable native formula, acceptance, forest, ranking, shelf-life, or
study-assembly features.

### F-C10-06 — Minor: no native model-discrimination object (C089)

The application can fit both models and return residuals and parameter
intervals. The actual selection rule (ΔR², SSE, residual pattern, and whether
the extra `asym` interval includes 1) is QA-authored evidence rather than a
persisted comparison. This is adequate for the workflow but should not be
described as automatic model selection.

## Explicit scientific decisions

### C089 — retain the 4PL

The custom 5PL reduces SSE by **0.6867447** and low-dose residual RMS by
**0.004237747**, but its R² gain is only **1.76×10⁻⁵**. Its asymmetry
estimate is **0.8657842** with a 95% interval spanning 1, so the extra
parameter is not practically identifiable here. The defensible choice is the
simpler native 4PL.

### C090 — weighting improves the low end, not every region

| Concentration region | Unweighted residual RMS | Weighted residual RMS |
|---|---:|---:|
| Low (`x <= 0.5`) | 0.03490457 | **0.01416022** |
| High (`x >= 10`) | 0.95380955 | 0.96727624 |

The low-end improvement supports the 1/y² weighting choice. A small high-end
worsening is retained in the evidence rather than hidden.

### C091 — direct human-assay use

Top-dilution means used for normalization are Human **97.833864**,
Cynomolgus **98.177981**, Mouse **77.460112**, and Rat **77.845456**.
Overall interaction R² is **0.96415324**, versus additive R² **0.95878529**.

| Human comparison | Interaction p | Additive group p | Decision |
|---|---:|---:|---|
| Cynomolgus | 0.9502245 | 0.8774473 | Parallel; compatible with direct use |
| Mouse | 0.7483379 | 0.8232016 | Parallel; compatible with direct use |
| Rat | **0.004645432** | 0.6424331 | **Non-parallel; do not use directly** |

### C092 — potency acceptance

The common-slope model gives **112.583955%** relative potency with 95% CI
**108.291886–117.046136%**. The interval is wholly within 80–125%, so the
assignment **passes**. This conclusion depends on the external covariance
calculation described in F-C10-04.

### C093 — Kd comparison

| Ligand | Kd | Forest interval used |
|---|---:|---:|
| A | 0.5129737 | 0.4737266–0.5553522 |
| B | 1.0478604 | 0.9581100–1.1454550 |
| C | 1.9893283 | 1.8495542–2.1390876 |
| D | 5.3111859 | 4.6731204–6.0333659 |
| E | 9.9355386 | 9.2683778–10.6499912 |
| F | 18.9516593 | 15.5073438–23.1867747 |

The intervals are transported from each native one-site fit; the forest layout
is the manual part.

### C094 — mutant ranking

MutD is the clear high-turnover mutant (mean **19.784444**, versus WT
**10.508835**; Tukey difference **9.275609**, 95% CI
**8.179003–10.372214**). MutC is lowest at **9.085600**. The ranking is a
manual sort of native group statistics; the ANOVA, Tukey values, and bracket
geometry are real.

### C095 — shelf-life gate

| Condition | k per month | t90 months | 24-month gate |
|---|---:|---:|---|
| 2–8C | 0.002011942 | 1144.459 | Pass |
| 25C | 0.009911343 | 232.318 | Pass |
| 30C | 0.040812804 | 56.4182 | Pass |
| 40C | 0.124267838 | **18.5292** | **Fail** |

The gate is deliberately applied to t90 itself; no uncertainty interval for t90
is claimed.

### C096 — cross-run treatment effect

After manual normalization, all three reference means equal **98.3037855**.
The real random-intercept model (`Treatment` fixed, `Run` random) estimates a
Drug increase of **19.306406** (SE **0.9267295**), with Satterthwaite
F(1, 32) = **434.007**, p = **3.536724×10⁻²⁰**. ICC is **0.3223741** and
the fit is nonsingular.

### C097 — drift decision

The fitted run-order slope is significantly positive. The QA-authored
extrapolation is:

```
100 * slope * 400 / intercept = 7.905173%
```

Because **7.905173% > 5%**, the audit fails the drift rule. The native result
is the regression; the 400-run horizon and threshold are not persisted.

### C098 — report completeness

All nine paired tests have df = 5 and finite p-values. Kinetics R² values are
**0.9972710, 0.9993277, 0.9998139** with Kd **1.818, 2.653, 3.545**. The
layout itself renders correctly. The failed deliverable is the report's
silent omission of that Layout sheet (F-C10-02).

### C099 — template round-trip

The five saved templates preserve source graph type, style, and annotations
while retaining target-specific X/Y, time/status/group bindings, linked result
ID, survival payload, and title. Re-import produces five templates; importing
the same names again creates ` (2)` suffixes. This is a full PASS.

### C100 — reveal requires reanalysis

Renaming is numerically safe but not presentation-safe: values and IDs follow,
while result labels and significance brackets do not. The safe workflow is to
treat the revealed graph as stale and rerun the ANOVA, which restores three
brackets with exactly the same p-value.

## R-fix-needed

These are **output-contract requests, not numerical defects**. All production
values exercised by C089–C100 matched independent R references. There are no
new batch-10 R numerical failures.

### R-C2-02 — `ancova`: expose uncertainty needed by parallel-line models (existing)

Relevant to C092. Coefficient `ciLow`/`ciHigh` are now present and were checked.
Still needed for a self-contained potency result:

- residual degrees of freedom and residual scale;
- the coefficient covariance matrix (or a documented covariance subset);
- optionally, a parallel-line relative-potency block with log-scale
  delta-method and/or Fieller intervals and the parallelism diagnostic.

### R-C2-03 — `nlreg`: expose scientifically requested derived parameters (existing)

Relevant to C095 (and the existing C089-family EC50 request). Add documented
`k = exp(lrc)`, half-life, and `t90 = ln(10)/k` fields with appropriately
ordered uncertainty propagation. For log10-dose 4PL fits, keep the existing
log-scale parameters explicit and expose dose-scale EC50 with its own
interval. The underlying `nls` estimates already agree with base R.

**No R-fix-needed for:** native 4PL/custom 5PL, weighted `linreg`, ANCOVA
point estimates, one-site binding, ANOVA/Tukey, mixed-model estimates and
variance components, paired tests, or survival curves/log-rank on the batch-10
fixtures.

## Reproduction

From `/Users/kowalski/Work/darkn`:

```bash
node qa/complex-10/make-fixtures.mjs
npx vitest run qa/complex-10/batch10.test.ts   # 24 passed
Rscript qa/complex-10/batch10.R              # 705 checks, 0 failures
npx tsc --noEmit                              # exit 0
```

`batch10.test.ts` writes `qa/complex-10/out/summary.json` and
`vitest-summary.json`. `batch10.R` writes `batch10-r.log` and merges its
`baseR` evidence into `summary.json`; a subsequent Vitest run preserves that
merge. The C098 HTML report is written to `out/c098-report.html`.

## Final repository checks

| Command | Final result |
|---|---|
| `git status --short` | Before the run, only `?? qa/complex-10/`. After final cleanup, only `?? qa/complex-10/` and `?? qa/findings-complex-10.md`. No tracked production file changed. |
| `npx vitest run qa/complex-10/batch10.test.ts` | **24 passed, 0 failed** |
| `Rscript qa/complex-10/batch10.R` | **705 checks, 0 failures**, 43 real stdio requests |
| `npx tsc --noEmit` | **exit 0** |
| `Rscript r/test_methods.R` | **74 passed, 0 failed** |
| `bash scripts/e2e.sh` | **101 passed, 0 failed**, including batch-C protocol/numeric checks |
| `npx vitest run` | **49 files / 734 tests: 734 passed, 0 failed** |

The full suite prints expected jsdom canvas/`localStorage` warnings and the
intentional Plotly error-boundary messages. There were **no failures in
concurrent-agent test files** in this final run.

The full suite did rewrite five generated summaries owned by earlier batches
(`qa/complex-7/out/summary.json`, two under `qa/complex-8/out/`, and two under
`qa/complex-9/out/`) and created one temporary autosave directory under
`qa/simple-D/tmp/`. Those paths were clean before the run, so only these
test-generated side effects were restored/removed. No concurrent-agent source
or test file was edited. Final `git status --short` again shows only this
batch's two owned paths.

No darkn server was started (stdio only), no listener was left on ports
3000/5173/8080, and no commits were made.