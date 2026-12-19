# Overnight QA batch 3 — C025–C034 (enzyme kinetics)

## Scope and verdict

Batch 3 exercised the real pipeline for all ten workflows in `qa/approaches_complex.txt`:

```
CSV fixture -> parseDelimitedText/buildDataSheet -> projectReducer derived columns
-> buildAnalysisRequest/buildCustomFitParams -> r/darkn.R over stdio JSON-lines
-> buildPlotModel (graphs.ts) overlays, SEM bars, residual diagnostics
```

- **38/38 Vitest assertions pass** (`qa/complex-3/batch3.test.ts`).
- **79/79 independent base-R checks pass** (`qa/complex-3/batch3.R`), comparing production dispatch against direct `nls`, `lm`, `t.test`, and ANCOVA fits.
- **`r/darkn.R` was not modified.** No R-side numerical defect was reproduced, so there are no `R-fix-needed` entries.
- Fixtures are deterministic and regenerable with `node qa/complex-3/make-fixtures.mjs` (14 CSVs under `qa/complex-3/fixtures/`). The C033 early-window file is literally the first six rows of the full-curve file; C027/C028 have separate precomputed reciprocal/ratio CSVs because the derived-column engine cannot make them.

### Headline findings

| Workflow | Result | Main gap |
|---|---|---|
| C025 Michaelis–Menten | **Pass** — Vmax 48.0708 (95% CI 47.7420–48.4013), Km 2.49638 (2.42304–2.57186), R² 0.99944 | Reciprocals for the LB side quest need a spreadsheet |
| C026 substrate inhibition | **Pass** — custom fit Vmax 55.2734, Km 2.18085, Ki 17.6865 (16.5947–18.8242), R² 0.99761 | Custom equation is required; no substrate-inhibition model preset |
| C027 Lineweaver–Burk | **Pass with documented bias** — LB Vmax 33.3685 (**+3.04%**), Km 1.94424 (**+5.86%**) vs direct 32.3837/1.83655; LB Vmax is outside the direct 95% CI (31.7442–33.0320) | No reciprocal transform; linearized fit is not equivalent to the nonlinear fit |
| C028 Eadie–Hofstee | **Pass** — EH Vmax 32.3450 (**−0.12%**), Km 1.83978 (**+0.18%**) vs direct | No ratio transform; errors-in-variables caveat remains |
| C029 competitive inhibition | **Pass after correcting the workflow formula** — proper Ki per curve 0.8854, 0.9847, 0.9804, 1.0119; mean 0.96561 (t-test 95% CI 0.87770–1.05352, p=5.15×10⁻⁵) | Workflow text's `Ki = Km_app − Km` is dimensionally a ΔKm, not Ki |
| C030 allosteric sigmoid | **Pass** — Vmax 59.9146, Khalf 2.95148, h 2.39319 (2.33281–2.45572), R² 0.99978 | Near-baseline negative rates are realistic but may surprise users |
| C031 thermal stability | **Pass** — Tm A mean 47.9757 °C vs B 56.0467 °C; Welch difference −8.07097 °C (95% CI −8.60378 to −7.53817), p=2.03×10⁻⁶ | Three melt curves/group is a minimal design |
| C032 pH optimum | **Pass** — pHopt 7.60198 (7.59294–7.61103), width 0.794527, amplitude 100.478, R² 0.99900 | Gaussian is an empirical bell, not a mechanistic pH model |
| C033 progress curves | **Pass with workflow workaround** — early-vs-full slopes differ most for S1 (11.1354 vs 6.63062, full/early 0.595); early MAE 0.2987 vs full 1.9452 | **No “fit first N points”/row-range option in linreg**; a separate early sheet is required |
| C034 single-turnover kcat/KM | **Pass** — kobs vs [E] WT slope 1.180625 (1.176068–1.185182), mutant 0.441990 (0.440594–0.443386), slope ratio 2.671; ANCOVA interaction p=4.69×10⁻¹⁵ | `lrc` must be exponentiated manually to report kobs |

## Findings by severity

### F-C3-01 — High: derived columns cannot express reciprocals, ratios, or binary formulas

**Affects:** C025 (LB side quest), C027, C028, C029 (Km_app/Ki table), C034 (kobs table).

`DerivedTransform`/`ColumnTransform` only support `log10`, `ln`, z-score, and percent-of-max. A `column/addDerived` action with `reciprocal` or `ratio` returns the identical project (asserted in the tests). Consequently the central axes of C027 (`1/v`, `1/[S]`) and C028 (`v/[S]`) cannot be built in darkn. The QA fixtures materialize those quantities as precomputed CSV columns, exactly the spreadsheet workaround a user must perform.

**Recommendation:** add a safe expression/formula derived-column mode (at minimum reciprocal, divide, multiply, subtract, power, and `exp`). This one gap blocks or degrades five of the ten workflows.

### F-C3-02 — Medium: linear regression has no row-range / first-N option

**Affects:** C033.

The request builder emits only `x`, `y`, and `ciWidth` for `linreg`; there is no start/end row, mask, or “first N points” parameter. The only in-app workaround is to copy the early points into another sheet. The fixture demonstrates this by shipping `c033_progress_full.csv` and `c033_progress_early6.csv` with exactly the same first six observations.

**Recommendation:** add a fit-range control to the analysis dialog and request (e.g. `firstN`, or `rowStart`/`rowEnd`), preserving the full curve for plotting. This should be a native control rather than a duplicate-sheet workaround.

### F-C3-03 — Medium: all series in one graph share marker/line mode

**Affects:** C025, C026, C027, C028, C030, C031, C032, C033, C034 overlays.

`buildPlotModel` renders every Y series in a graph with the same scatter/line mode. Observed data plus a fitted curve therefore becomes either all-markers or all-lines; a scatter-of-observations plus smooth-line-fit requires a workaround. The tests materialize R `fitted` values (or a dense fitted grid) as extra Y columns and call the real graph builder, but the shared-mode limitation is visible in every overlay.

**Recommendation:** allow a per-series `mode: markers | lines | lines+markers` override.

### F-C3-04 — Low: internal nonlinear parameter names leak into scientific reporting

**Affects:** C025, C034.

- `oneSiteBinding` returns `Bmax`/`Kd`; enzyme users must know these mean Vmax/Km.
- `exponentialDecay` returns `lrc`; the workflow needs `kobs = exp(lrc)`. The conversion is documented and tested, but the app does not present kobs or its exponentiated CI directly.

**Recommendation:** add model-specific display aliases (Vmax/Km for one-site in an enzyme context) and a derived-rate output for exponential decay.

### F-C3-05 — Documentation: C029's Ki formula is dimensionally wrong

The C029 text says `Ki = Km(app) - Km`. That quantity is ΔKm and grows with `[I]` (1.12302, 2.01949, 4.05682, 9.82667 here). For competitive inhibition:

```
Km_app = Km * (1 + [I]/Ki)
Ki = [I] * Km / (Km_app - Km)
```

Using the correct formula gives Ki = 0.8854, 0.9847, 0.9804, 1.0119 and `Ki = Km0 / slope(Km_app vs [I])` = 1.01739. The proper-Ki one-sample t-test is significant (p=5.15×10⁻⁵) and its CI contains 1; the ΔKm t-test is not significant (p=0.1177) because ΔKm is not a constant Ki estimate. **The approach text should be corrected, not the R code.**

### Informational observations

- **C026 starts:** the custom fit converged to the same optimum from the supplied start, no start, bad starts (`1,1,1`; `1000,100,0.1`), and a pathological negative/zero start. Ki stayed 17.6864906 in every case. This is good robustness on a well-identified curve, not a license to omit starts for poorly identified models.
- **C027 vs C028:** the double-reciprocal LB fit inflated Vmax and Km here, with LB Vmax outside the direct-fit 95% CI. EH was nearly identical to the direct fit. No EH attenuation was measurable in this low-noise, wide-`[S]` design; that does **not** remove the errors-in-variables risk in noisier data, where `v/[S]` puts a measured quantity on the X axis.
- **C030:** a few low-substrate rates are slightly negative after baseline noise. The sigmoid fit handles them and recovers h; a positivity constraint would be a data-preprocessing decision, not an R bug.
- **C031:** the Tm t-test is significant with three independent melts per enzyme, but n=3/group has low power and large uncertainty. The fixture deliberately includes preparation-to-preparation Tm variation.
- **C034:** kobs was obtained as `exp(lrc)` from each exponential fit, then regressed on `[E]`. WT/mutant kcat/KM slopes differ by a factor of 2.671, and the ANCOVA interaction (difference 0.7386351) is significant at p=4.69×10⁻¹⁵.

## R-fix-needed

**None confirmed.** The production R methods agreed with independent base-R calculations across all 79 checks: one-site, substrate-inhibition custom fit (including bad starts), Hill, Gaussian, exponential decay, linear regression, one-sample t-tests, Welch t-test, and ANCOVA. No numerical defect in `r/darkn.R` was found or patched.

The gaps above are request/UI/graph/documentation gaps, not R numerical defects. In particular, C033's missing row-range control belongs to the analysis request/UI layer; the R `linreg` implementation correctly fits the vectors it receives.

## Reproduction

From `/Users/kowalski/Work/darkn`:

```bash
node qa/complex-3/make-fixtures.mjs
npx vitest run qa/complex-3/batch3.test.ts
Rscript qa/complex-3/batch3.R
```

- Vitest writes the numeric audit trail to `qa/complex-3/out/summary.json`.
- `batch3.R` prints `79 checks, 0 failures` and exits non-zero on any disagreement.
- `qa/complex-3/out/batch3-r.log` captures the base-R cross-check output.

## Artifacts

- `qa/complex-3/make-fixtures.mjs` — deterministic fixture generator.
- `qa/complex-3/fixtures/` — 14 CSVs: C025–C034 raw data, C027/C028 precomputed linearization axes, C033 full and early-window sheets.
- `qa/complex-3/batch3.test.ts` — 38 real-pipeline tests.
- `qa/complex-3/batch3.R` — independent base-R cross-check.
- `qa/complex-3/out/summary.json`, `qa/complex-3/out/batch3-r.log` — generated numeric evidence.