# darkn

**darkn** is an open-source, lab-oriented scientific graphing and statistics
application — available as a cross-platform desktop app and as a
self-hosted web app — with all statistics computed by R.

- **Frontend:** React 18 + TypeScript + Vite (`src/`)
- **Backend:** Tauri 2 / Rust (`src-tauri/`), shared GUI-free core crate
  (`src-tauri/crates/darkn-core`)
- **Statistics:** computed by a long-lived R process (`r/darkn.R`), driven
  over newline-delimited JSON-RPC on stdio

## Features

Editable data tables (XY, column/grouped, multi-variable; clipboard paste,
CSV/TSV import, derived columns, row labels), 40 built-in statistical
analyses, analysis chaining from Results sheets, live recompute with
stale-result tracking, publication-style graphs, and HTML/SVG/PDF export.

**Analyses** (computed in R — `stats`, `survival`, `MASS`, `lme4`; 40 total):

- **Description:** descriptive statistics (N, mean, median, SD, SEM,
  geometric mean, CI, percentiles) and Shapiro–Wilk normality
- **t-tests:** one-sample, paired, unpaired (with Welch correction), and a
  pairwise t-test matrix with p-value adjustment
- **Nonparametric:** Mann–Whitney U, Wilcoxon signed-rank (paired and
  one-sample), sign test, Friedman, Kruskal–Wallis with Dunn comparisons
- **ANOVA:** one-way (with Tukey), two-way (with optional interaction),
  repeated-measures one-way
- **Comparison of means:** Welch one-way ANOVA
- **Assumption checks:** Levene/Brown–Forsythe spread test and the
  Wald–Wolfowitz runs test
- **Regression:** linear, LOWESS/spline smoothing, nonlinear (4PL,
  exponential decay, one-site binding, two-site binding, allosteric sigmoid,
  quadratic, Gaussian, two-phase decay), ANCOVA (with optional interaction),
  random-intercept mixed models (lme4), logistic
- **Correlation:** Pearson/Spearman, correlation matrix, partial correlation
- **Contingency:** chi-square with expected counts and residuals (Fisher
  exact for 2×2), chi-square goodness-of-fit, Fisher exact (R×C), McNemar
- **Survival:** Kaplan–Meier curves, log-rank test, at-risk table, Cox
  proportional-hazards regression
- **Outliers:** Grubbs test and ROUT-style outlier detection
- **Agreement:** Bland–Altman bias and limits of agreement, Deming
  regression, Passing–Bablok regression
- **Diagnostic:** ROC curve with AUC and Youden cutoff
- **Multivariate:** principal component analysis (PCA)

**Graphs:** scatter/line, bar ± error bars (including XY replicate error
bars), box, violin, survival step curves, grouped bar, and before/after
paired plots — with colorblind-safe/grayscale palettes, log scales,
row-label categorical axes, legend titles, points-over-bars rendering, and
SVG/PDF export.

**Workflow:** CSV/TSV import with derived columns, a samples gallery,
analysis chaining from Results arrays, regression diagnostics (residual and
Q–Q plots, flagged observations), undo/redo, sheet reorder/duplicate,
results export (copy TSV / download CSV), in-app help with R references,
and autosave recovery.

- **Multi-panel figure layouts:** compose existing graphs into publication
  grids (1×1–2×3) as subplot figures with panel lettering (A, B, …) and
  whole-figure SVG/PDF export.
- **Report export:** build a self-contained HTML project report (data
  previews, analysis parameters and result tables, graph notes) from the
  Report dialog, then print it to PDF from any browser.

## Quality assurance

darkn is exercised by a **200-workflow QA campaign**: 100 simple protocol and
logic stress tests plus 100 complex end-to-end scientific workflows across ten
domains. The suites drive the real import → table state → analysis request →
R runner → graph/report path, with deterministic fixture generators,
independent R references, a master progress ledger, and per-batch findings.
Re-run instructions are in [qa/README.md](qa/README.md); the prioritized,
workflow-linked gap register is in
[docs/KNOWN-LIMITATIONS.md](docs/KNOWN-LIMITATIONS.md).

## Architecture

```
                        ┌──────────────────────────────┐
                        │  Frontend (React 18 + TS)    │
                        │  grid · analyses · Plotly    │
                        └──────┬───────────────┬───────┘
             Tauri IPC (typed) │               │ fetch /api/* (browser)
                               │               │
┌──────────────────────────────▼──┐   ┌────────▼──────────────────┐
│ Tauri shell (src-tauri)         │   │ darkn-server (axum, Rust) │
│ lib.rs · commands.rs            │   │ static files + JSON API   │
└──────────────┬──────────────────┘   └────────┬──────────────────┘
               │        ┌──────────────────────┘
               │        │ darkn-core (workspace crate)
┌──────────────▼────────▼─────────────────────┐
│ darkn-core                                  │
│  document.rs — project model + persistence  │
│  rbridge.rs   — R process, JSON over stdio  │
└──────────────┬──────────────────────────────┘
               │ newline-delimited JSON, stdio
┌──────────────▼──────────────────────────────┐
│ R runner (r/darkn.R)                      │
│  method registry → stats / survival / ...   │
└─────────────────────────────────────────────┘
```

The desktop app and the web server share the same Rust core and the same
R process contract, so results are identical in both modes. See
[ARCHITECTURE.md](ARCHITECTURE.md) for details.

## Development quickstart

Prerequisites: Node.js ≥ 20, Rust ≥ 1.85, R ≥ 4.2 with the `jsonlite`
package (`install.packages("jsonlite")`).

```bash
npm install
npm run tauri dev     # desktop app (opens a native window)
npm run build         # tsc + vite production build → dist/
cd src-tauri && cargo check
./r/smoke_test.sh     # exercise the R runner directly
```

## Server mode (browser deployment)

The same backend ships as a standalone HTTP server. It serves the built
frontend and a JSON API that mirrors the desktop command surface:

```bash
npm run build                                   # produce dist/
cd src-tauri
cargo run -p darkn-server                       # or: cargo run --bin darkn-server
# → darkn server listening on http://127.0.0.1:8420
```

Environment variables:

| Variable         | Default      | Purpose                          |
| ---------------- | ------------ | -------------------------------- |
| `DARKN_PORT`     | `8420`       | TCP port (binds 127.0.0.1)       |
| `DARKN_DATA_DIR` | `./darkn-data` | saved projects + autosaves     |
| `DARKN_DIST_DIR` | `../dist`    | static frontend directory        |
| `DARKN_R_SCRIPT` | auto         | explicit path to the R runner    |

HTTP API (same JSON shapes as the Tauri commands):

| Route                    | Method | Body                  | Response                      |
| ------------------------ | ------ | --------------------- | ----------------------------- |
| `/api/ping`              | GET    | —                     | `pong`                        |
| `/api/r_invoke`          | POST   | `{method, params}`    | `{ok, result}` / `{ok,error}` |
| `/api/save_project`      | POST   | `{project}`           | `{ok, path}` (server name)    |
| `/api/load_project`      | POST   | `{name}`              | `{ok, result: project}`       |
| `/api/create_project`    | POST   | `{name}`              | `{ok, result: project}`       |
| `/api/projects`          | GET    | —                     | `{ok, result: [projects]}`    |

Static files are served from `DARKN_DIST_DIR` with an `index.html`
fallback for SPA routes. The server binds `127.0.0.1` only — put nginx or
another reverse proxy in front for TLS and remote access.

## Project format

A darkn project is a single JSON document (format version 1) containing
sheets of three kinds:

- **Data** — typed tables: `xy` (X column + N Y columns), `column` (N
  group columns), `multiVariable` (N named columns). Cells are a number,
  a string, or empty (`null`).
- **Results** — an analysis spec (`method`, source table, parameters)
  plus the R output payload, so results can be recomputed when the data
  changes.
- **Graph** — a chart spec bound to a data table (chart type and
  column/role mapping).

On the desktop, projects are saved as `<name>.json` (autosave lives in
the platform app-data directory). In server mode, projects are stored in
`<DARKN_DATA_DIR>/projects/<hash>.json` and listed via `/api/projects`.

## Server deployment

darkn runs both as a desktop app (Tauri) and as a self-hosted web app: a
headless Rust API server (`crates/darkn-server`, axum — builds without any GUI
libraries) serving the same frontend plus a long-lived R process. See
[`deploy/README.md`](deploy/README.md) for a complete rootless deployment
guide (systemd user unit + nginx + certbot), as used in production.

## Roadmap

- More post-hoc comparisons (Dunnett, Šidák, Holm–Šídák via emmeans)
- Dose–response curve fitting workflow with shared parameters
- Import/export: Excel and XML-based project formats
- Publication-ready export presets
- Automation CLI for scripted analyses
- Equation manager and custom model definitions

## License

darkn is released under the [MIT License](LICENSE).
