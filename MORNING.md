# Tessera — morning status

**Date:** 2026-12-15 · **TL;DR:** The app is built, fully verified, and launched. If the window is already on screen, skip to "5-minute demo". If not, see "Launching".

---

## Launching

`tauri dev` was started in the background around 00:40 — the first full Rust build takes a few minutes, then the Tessera window opens.

If no window is visible (e.g. the background process died when the session ended):

```bash
cd /Users/kowalski/Work/tessera && npm run tauri dev
```

(Dev web server alone would run at http://localhost:1420, but the R bridge and Save/Load only work inside the Tauri window.)

---

## 5-minute demo

A sample project ("Morning demo", 3 data tables) is already seeded at `~/Documents/tessera-project.json`.

1. **Load** → picks up the seeded project:
   - *Treatment vs control* (column table, 2 groups × 10)
   - *Dose response* (XY table, 10 doses 0→1000)
   - *Survival* (multi-variable: months / status / group, 15 rows)
2. *Treatment vs control* → **+ Analysis** → Unpaired t-test (Welch on by default) → Run → Results sheet with t, df, p, mean difference + 95% CI, variance-ratio F test.
3. Same table → **one-way ANOVA** → ANOVA table + Tukey comparisons + per-group stats.
4. *Dose response* → **+ Analysis** → Nonlinear regression → **4PL** → fitted parameters (Bottom/Top/EC50/Hill) each with SE + CI, R², converged flag. (The robust 3-stage fitter was built specifically so this dataset converges.)
5. Also available on dialogs: paired t-test, Wilcoxon (rank-sum & signed), Shapiro-Wilk, linear regression, Pearson/Spearman, 2×2+ contingency (chi-square + Fisher for 2×2), two-way ANOVA.
6. *Survival* → **Kaplan-Meier** → per-group curves, logrank test, medians, at-risk table.
7. **+ Graph** on any data sheet: scatter/line (XY), bar with error bars (uses ANOVA group stats when present), box, violin, survival step curves — rendered with Plotly.
8. **Save** → writes back to `~/Documents/tessera-project.json`.

---

## Verified overnight (all green)

| Check | Result |
|---|---|
| `bash scripts/e2e.sh` (all 15 R methods through the real stdio protocol) | **15/15 PASS** |
| `Rscript r/test_methods.R` | **16/16 PASS** |
| `bash r/smoke_test.sh` | PASS |
| `cargo test` (unit + sample-project round-trip integration) | **7/7 PASS** |
| `npm run build` (tsc strict + vite) | 0 errors |

---

## What was built overnight

| Stage | Scope |
|---|---|
| Scaffold | Tauri 2 app: Rust document model (`version-1` JSON project format), R process bridge (newline-JSON over stdio, 30 s timeout, auto-restart), React shell |
| R library | 15 analysis methods in `r/tessera.R` — descriptives (+geometric), Shapiro-Wilk, t-tests (one/paired/unpaired ±Welch), Mann-Whitney U, Wilcoxon signed, one/two-way ANOVA (+Tukey), linear regression, nonlinear regression (4PL / exponential decay / one-site binding, 3-stage robust fitter), Pearson/Spearman, chi-square (+residuals, Fisher 2×2), Kaplan-Meier + logrank + at-risk |
| Frontend | Sheet navigator (grouped, rename/delete), editable data grids for all 3 table kinds with clipboard paste, analysis dialogs with role pickers, results renderer, Plotly graphs, Save/Load |
| Fixture | `samples/sample-project.json` + `src-tauri/tests/sample_project.rs` — the sample parses through the real Rust model (round-trip proven) |
| Integration | 4PL convergence fix (e2e now green), persistence field-mapping verified field-by-field against `document.rs` (no mismatches), 3 additional dialogs wired (two-way ANOVA, nonlinear regression, contingency) |

## Layout

```
/Users/kowalski/Work/tessera/
├── DESIGN.md            architecture + provenance statement
├── src/                 React frontend (components/, lib/, state/)
├── src-tauri/           Rust core (document.rs, rbridge.rs, commands.rs)
├── r/tessera.R          R runner — all statistics live here
├── r/test_methods.R     R method test suite
├── samples/             CSVs + sample-project.json
└── scripts/e2e.sh       full-protocol smoke test
```

The document format: a JSON project of **sheets** — `Data` (typed tables: xy / column / multiVariable), `Results` (analysis spec + output, referencing its source table), `Graph` (chart spec). Analysis specs store their parameters, so recompute-on-data-change can be added without format changes.

## Incident log

- **Graph crash in the macOS webview (found and fixed).** Opening a Graph sheet
  threw `ReferenceError: Can't find variable: global` — WKWebView has no Node
  globals, and Plotly's dependency chain (`has-hover`) referenced `global`
  bare; with no error boundary the whole React tree unmounted. Fix:
  `define: { global: "globalThis" }` in `vite.config.ts` **plus**
  `optimizeDeps.rolldownOptions.transform.define` (required for Vite 8's dev
  pre-bundler), a guarded `window.global` polyfill in `src/polyfills.ts`
  loaded first, and a `PlotErrorBoundary` around the lazy Plotly element so a
  future chart failure renders inline instead of killing the app. Verified in
  both the dev pre-bundled chunk and the production bundle (no bare `global`
  remains).

## Known limitations (intentional MVP cuts)

- No CSV import yet — clipboard paste into grids works; file import is next.
- Results are stored, not auto-recomputed when source data changes (the spec links them, so this is a small feature).
- Graph export via browser print/Plotly snapshot; proper SVG/PDF export next.
- Phase 2 roadmap (multiple comparisons beyond Tukey, mixed models via lme4, repeated measures, .pzfx import): see `DESIGN.md`.

## Provenance

All code is original. Statistics are computed by R's `stats`/`survival` (published implementations of published methods). The design takes *ideas* — feature inventory, interaction concepts — from publicly documented behavior of scientific tools; no code, artwork, or strings from any commercial product. The Prism reverse-engineering workspace (`~/Work/prism/analysis/`) remains a standalone understanding artifact and was not used as a code reference.
