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

Editable data tables (XY, column/grouped, multi-variable; clipboard paste),
28 built-in statistical analyses, publication-style graphs, and SVG/PDF
export.

**Analyses** (computed in R — `stats`, `survival`, `MASS`, `lme4`):

- Descriptives (mean, median, SD, SEM, geometric mean, CI, percentiles)
- Normality: Shapiro–Wilk
- One-sample, paired, and unpaired t-tests (with Welch correction)
- Mann–Whitney U, Wilcoxon signed-rank, Friedman test
- One-way and two-way ANOVA (with/without interaction, Tukey HSD),
  repeated-measures ANOVA, ANCOVA, Kruskal–Wallis (with post-hoc tests)
- Linear regression, logistic regression, ANCOVA, mixed-effects models
  (lme4/REML), nonlinear regression (4-parameter logistic, one-site
  binding, exponential decay, two-phase decay, quadratic)
- Correlation: Pearson, Spearman, correlation matrix, partial correlation
- Contingency tables: chi-square (with residuals), Fisher exact,
  McNemar test
- Outliers: Grubbs test, ROUT-style outlier detection (Motulsky & Brown,
  2006)
- Survival: Kaplan–Meier curves, logrank test, at-risk table, Cox
  proportional-hazards regression
- Multiple t-test matrix with FDR/Bonferroni/Holm correction

**Graphs:** scatter/line, bar ± error bars, box plots, violin plots,
survival step curves — with colorblind-safe/grayscale palettes, log
scales, and export to SVG/PDF.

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
- Import/export: CSV, Excel, XML-based project formats
- Multi-panel figure layouts and publication-ready export presets
- Automation CLI for scripted analyses
- Equation manager and custom model definitions

## License

darkn is released under the [MIT License](LICENSE).
