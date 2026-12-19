# QA batch C — statistical edge cases (S036–S060)

Backend: `/Users/kowalski/Work/darkn`, R 4.6.0, jsonlite 2.0.0, survival 3.8.11.
Scope: owned files only (`r/darkn.R`, `r/test_methods.R`, `scripts/e2e.sh`,
`qa/simple-C/**`). Nothing committed.

## Method

`qa/simple-C/batchC.R` builds one pathological-but-realistic dataset per
workflow and sends **38 real stdio protocol requests** (`{"id":1,"method":...}`)
through `Rscript r/darkn.R`, then parses the JSON responses. Every returned
number is checked against an independently computed base R / survival
reference (`t.test`, `var.test`, `wilcox.test`, `aov`, `TukeyHSD`,
`friedman.test`, `lm`, `nls`/`SSfpl`, `coxph`, `survdiff`, `survfit`,
`chisq.test`, `fisher.test`, Mann–Whitney/Hanley–McNeil formulas). A response
is only accepted if `ok:true` and the values match; graceful method errors are
accepted only when the documented error contract is returned. The harness also
fails if the runner writes `NaNs produced` to stderr.

Verdicts: **PASS** = correct as found (verified), **FIXED** = defect corrected
by this batch, **GAP-DOCUMENTED** = deliberate graceful refusal; the gap is
described below rather than silently returning wrong numbers.

Result: **25/25 verified, 0 failed — PASS 14, FIXED 9, GAP-DOCUMENTED 2.**

## Per-workflow verdicts

| ID | Workflow | Verdict | Actual (protocol) vs expected (independent reference) |
|----|----------|---------|--------------------------------------------------------|
| S036 | unpaired t, 1-value group | PASS | Graceful error `ttestUnpaired: 'a' must contain at least 2 non-missing value(s)`; no fabricated t/df. |
| S037 | unpaired t, 3 vs 20 | PASS | Welch `t=4.51765, df=2.77992, p=0.0238229`, `meanDiff=0.713333`, CI `[0.187555,1.239112]`; `varRatioF=0.828742, p=0.903553`. Identical to `t.test`/`var.test`. |
| S038 | zero-variance t tests | PASS | One-sample and paired: explicit zero-variance errors. Unpaired constants (equal or different): `data are essentially constant`; no `df=0`/NaN t statistic. |
| S039 | paired t, unequal lengths | PASS | `a`/`b` length mismatch rejected (`must have the same length`); with an NA pair dropped listwise, `t=-1.41421, df=3, p=0.252215` matches `t.test(..., paired=TRUE)` on complete pairs. |
| S040 | Wilcoxon all ties | PASS | Rank-sum `u=10, w=20, p=1` (also `p=1` with `exact=true`); signed-rank `v=0, p=1`. Matches `wilcox.test` exactly. |
| S041 | one-way ANOVA, 2 groups | PASS | `F=49, df1=1, df2=6, p=0.000423483`; Tukey `diff=1.05`, CI `[0.68296,1.41704]`, `pAdj=0.000423439`. Matches `aov`/`TukeyHSD`. |
| S042 | ANOVA empty group | PASS | Empty and all-NA groups both rejected with `must contain at least 1 non-missing value(s)`. |
| S043 | two-way ANOVA, unbalanced | PASS | Type-I SS vs `aov(y ~ A*B)`: A `SS=135.804, p=4.03e-06`; B `SS=42.0779, p=0.000518211`; A:B `SS=6.25541, p=0.08144`; residual `SS=16.667, df=10`; `r2=0.917`. All match. |
| S044 | two-way, empty cell | FIXED | `aov(y~A*B)` drops the inestimable A:B row in R 4.6, so the table reports A `SS=40.5, df=1, p=0.000706593`; B `SS=13.5, df=1, p=0.0104017`; residual `SS=6, df=6`, exactly the additive reference. **Before:** silent, no explanation. **Now:** note `3 of 4 A x B cells are empty; ... only the estimable contrasts.` |
| S045 | repeated measures, missing timepoint | FIXED | S6 dropped listwise (complete-case reference): `F=1108.25806, df1=2, df2=8, p=1.6727e-10`, matching `aov(value ~ measure + Error(subject/measure))` on S1–S5. **Before:** same numbers but silent subject loss. **Now:** note `1 subject(s) with incomplete measurements were excluded: S6`. |
| S046 | Friedman, missing values | FIXED | `chi2=10, df=2, p=0.00673795, nSubjects=5`, matching `friedman.test` on the 5 complete blocks; note names S6. **Before:** same numbers, no note. |
| S047 | linreg, n=2 | GAP-DOCUMENTED | Graceful error `at least 3 complete observations are required`. Two points determine a line exactly but leave zero residual df, so no SE/t/p/CI exists; refusing is preferable to fabricated inference. This is the documented `linreg` minimum-n contract. |
| S048 | linreg, constant X | PASS | Graceful error `'x' must contain at least 2 distinct values`. |
| S049 | linreg, leverage-1 outlier | PASS | The x=0 outlier is fit exactly: leverage `1`, residual `0`, Cook's D and standardized residual serialize as JSON null because `lm` gives NaN at h=1 (not a fake 0). `slope=-98, seSlope=0.173205`; remaining Cook's D values match `cooks.distance`. |
| S050 | linreg degree 4 on 5 points | FIXED | Saturated fit: coefficients `[~0, ~0, 1, ~0, ~0]` match `lm(... ~ poly(x,4,raw=TRUE))`; `df=0, r2=1`; every SE/t/p/CI is null, `f`/`p` null, 100-point curve still returned. **Before:** `confint` fallback called `qt(0.975, df=0)`, writing `NaNs produced` to stderr (values were already null). **Now:** zero-df path explicitly uses NA critical values; no warning. |
| S051 | linreg, zero weight | GAP-DOCUMENTED | Graceful error `'weights' must contain only finite positive numbers` (also asserted by the pre-existing test suite). Zero-weight WLS is mathematically meaningful, but silently dropping a user's observation is a policy choice; the backend's documented contract is positive finite weights only, and the caller must remove that row explicitly. |
| S052 | decreasing 4PL | FIXED | Converged (`r2=0.999406`) on the log10-dose fallback: `A=96.53327, B=0.424144, xmid=-0.0797645, scal=0.397213`, matching an independent `nls(y ~ SSfpl(log10(x), ...))`. **Before:** same numbers, but `xmid`/`scal` were silently on the log10 scale while appearing dose-scaled. **Now:** note states the scale and `EC50 = 10^xmid`. |
| S053 | 4PL containing x=0 | FIXED | Converged: `A=4.6814, B=94.96462, xmid=0.55487, scal=0.29156`, `r2=0.99958`; `EC50=10^0.55487=3.588`. Reference places the zero dose one decade below the smallest positive dose (`log10(0.1)-1`) and matches. **Before:** no scale disclosure. **Now:** log10-scale note present. |
| S054 | customFit unidentifiable | PASS | `a*x + b*x` fails gracefully with `the custom equation did not converge` (no false `converged=true`). A 4-parameter/4-point control fits exactly (`r2=1`), estimates match `lm(poly(...,3,raw=TRUE))`, SEs correctly null at df=0. |
| S055 | Cox, all censored | FIXED | **Before:** `ok:true` with `nEvent=0`, `logLik=0`, `logrankP=1`, coefficient/exp(coef)/z/p all null, SE `0`, `concordance` null, plus `NaNs produced` on stderr — a bogus "significant-looking" result. **Now:** error `no events: every observation is censored, so the Cox model is not estimable`. |
| S056 | Cox, simultaneous events | PASS | Efron ties: `coef=-0.709319, HR=0.491979, p=0.363615`, `concordance=0.606061`, `nEvent=7`, `logrankP=0.355797`; all match `coxph`/`survdiff`. Log-rank p now guarded to finite chi-square/df. |
| S057 | KM, 1-subject group | PASS | Solo curve (event at t=10, survival 0, at-risk 1) and the 4-subject curve match `survfit` time/survival/censor/at-risk arrays; medians `10` and `12`; log-rank `chi2=0.569767, p=0.450351` matches `survdiff`. |
| S058 | contingency, zero margin | FIXED | **Before:** chi-square `chi2=null, df=1, p=null`; embedded Fisher returned a vacuous `p=1, OR=0, CI [0,null]`. **Now:** both zero-row and zero-column tables are rejected by `contingency` and `fisherRxC` with `a row or column margin is zero; ... undefined for a degenerate table`. |
| S059 | Fisher, tiny counts | FIXED | Fisher `p=0.242424, OR=0.164767, CI [0.00213,3.50184]` matches `fisher.test`; chi-square `chi2=0.736607, df=1, p=0.39075` matches `chisq.test` (warning suppressed). **Before:** the poor chi-square approximation was silent. **Now:** note `4 of 4 expected count(s) are below 5 (minimum 1.818); ... Consider an exact test such as fisherRxC.` |
| S060 | ROC, all values identical | PASS | Degenerate marker: `AUC=0.5`, `SE=0.191485` (independent Hanley–McNeil formula), `sensitivity=1`, `specificity=0`, `threshold=5`, exactly one operating point. No fake discrimination. |

## Fixes made in `r/darkn.R`

1. **`anovaTwo` empty-cell disclosure.** When the requested interaction design
   has unoccupied A×B cells, the result now carries a `note` explaining that
   the interaction has fewer estimable df and only estimable contrasts are
   reported. (R's `aov` already drops the inestimable row; the numbers were
   correct but the situation was silent.)
2. **`linreg` zero-residual-df CI path.** `confint()` and the `qt()` fallback
   are only used when `df.residual > 0`; saturated fits get explicit NA
   intervals instead of calling `qt(..., df=0)` and emitting `NaNs produced`.
3. **`nlreg` fourPL log-dose disclosure.** Heuristic candidates using
   `lx = log10(dose)` (with zero doses placed one decade below the smallest
   positive dose) are tagged `log_dose`; when such a candidate wins, the
   response `note` states that `xmid`/`scal` are on the log10(dose) scale and
   `EC50 = 10^xmid`. Raw-scale fits remain note-free.
4. **`contingency` degenerate tables + approximation warning.** Zero row or
   column margins now produce a graceful method error instead of
   `chi2=null, p=null`. When any expected count is below 5, a `note` reports
   how many, the minimum, and suggests `fisherRxC`; the numeric result is
   unchanged.
5. **`fisherRxC` degenerate tables.** Zero margins are rejected instead of
   returning the vacuous `p=1` that `fisher.test` produces for an empty line.
6. **`anovaRepeated` excluded-subject disclosure.** Complete-case analysis is
   unchanged, but a `note` now names subjects dropped for incomplete
   measurements.
7. **`friedman` excluded-subject disclosure.** Same complete-block policy with
   a matching `note` naming dropped subjects.
8. **`cox` all-censored guard.** Zero events is now an explicit error before
   fitting. This removes the bogus NA-coefficient/SE-0 result and the
   `logrankP=1` + `NaNs produced` warning.
9. **`cox` log-rank guard.** `logrankP` is only computed when the log-rank
   chi-square is finite and df > 0 (no more `pchisq` NaN leakage).

## Test/harness changes

- `r/test_methods.R`: added 9 batch-C regression tests (all-ties Wilcoxon,
  missing-cell two-way ANOVA, excluded-subject repeated measures/Friedman,
  saturated and leverage-1 regression, fourPL log-dose note, degenerate and
  small-expected contingency, all-censored/tied Cox, one-subject KM,
  degenerate ROC). Also fixed a pre-existing harness leak: the "optional
  package guards" test installed a mocked `requireNamespace` but its restore
  `on.exit()` never ran because the test expression is forced inside
  `run_test()`, so every later test saw `survival`/`lme4` as missing. The mock
  is now scoped to a real helper function that restores on exit.
  **72 passed, 0 failed** (was 63).
- `scripts/e2e.sh`: added 8 protocol `reject` cases, 11 protocol `run` cases,
  and a 12-response numeric verification block (one runner process) that
  recomputes base R/survival references and fails on any mismatch. The block
  covers S037/S040/S041/S044/S045/S046/S050/S052/S053/S056/S059/S060.
  **101 passed, 0 failed**.
- `qa/simple-C/batchC.R`: runnable end-to-end batch (38 protocol requests,
  independent references, verdict summary). **25 verified, 0 failed.**

## Remaining gaps (documented, not hidden)

- **S047**: `linreg` refuses n=2. A two-point exact line has no residual
  degrees of freedom; returning it would require a separate "descriptive
  saturated fit only" contract. Refusal is the safe current behavior.
- **S051**: `linreg` requires strictly positive finite weights. Callers who
  intend weight 0 as "exclude this row" must filter that row themselves so the
  exclusion is explicit rather than silently changing the analysis set.

No frontend, state, or import files were modified by this batch; the existing
`src/App.tsx` / `src/state/refresh.ts` modifications and `qa/simple-D/` belong
to other concurrent work.