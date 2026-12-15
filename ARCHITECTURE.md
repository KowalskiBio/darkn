# darkn — architecture

darkn is a lab-oriented scientific graphing and statistics application,
available as a Tauri desktop app and as a self-hosted web app backed by the
same Rust core. Stack: **Tauri 2 (Rust) + React/TypeScript frontend + R
computation backend**, with an axum-based HTTP server for browser
deployment.

## Provenance statement

darkn is an original application. Its design is informed by *ideas* — the
publicly documented feature set of scientific graphing/statistics tools,
published statistical methodology, and general product concepts. No code,
artwork, strings, or other copyrighted expression from any commercial
product is used or transcribed. All numerical computation is performed by R
(`stats`, `survival`, and friends — published implementations of published
methods). Original code; R computes all statistics.

## Workspace layout

`src-tauri/` is a Cargo workspace with three members:

| Member                    | Purpose                                                        |
| ------------------------- | -------------------------------------------------------------- |
| `.` (package `darkn`)     | Tauri desktop app: shell, IPC commands, bundling               |
| `crates/darkn-core`       | GUI-free core: document model + R bridge (no tauri, no axum)   |
| `crates/darkn-server`     | Standalone HTTP server (axum) for browser deployment           |

Keeping `darkn-core` free of tauri/axum means the server builds on headless
machines without webkitgtk, and the desktop app stays a thin shell around
the same document model and R bridge used in browser mode.

## Architecture

```
                        ┌──────────────────────────────┐
                        │  Frontend (React 18 + TS)    │
                        │  navigator · data grid       │
                        │  analysis dialogs · results  │
                        │  tables · Plotly charts      │
                        └──────┬───────────────┬───────┘
             Tauri IPC (typed) │               │ fetch /api/* (browser)
                               │               │
┌──────────────────────────────▼──┐   ┌────────▼──────────────────┐
│ Tauri shell (src-tauri)         │   │ darkn-server (axum)       │
│  lib.rs       — app setup,      │   │  /api/ping                │
│                 R script path,  │   │  /api/r_invoke            │
│                 tracing         │   │  /api/save_project        │
│  commands.rs  — command surface │   │  /api/load_project        │
│    ping · r_invoke · save/      │   │  /api/create_project      │
│    load/create project ·        │   │  /api/projects            │
│    delete_file · export ·       │   │  static files + SPA       │
│    svg_to_pdf                   │   │  fallback                 │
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

## Document model (original format, version 1)

A project is a JSON file with sheets of three kinds:

- **Data** — typed tables: `xy` (X column + N Y columns), `column` (N group
  columns), `multiVariable` (N named columns). Cells: number | string | null.
- **Results** — `{method, tableId, params}` spec + the R output payload.
  Results reference their source table, enabling recompute.
- **Graph** — `{tableId, spec}`; spec names chart type and column/role
  mapping.

On the desktop, projects are saved as `<name>.json` (autosave in the
platform app-data directory). In server mode, projects live under
`<DARKN_DATA_DIR>/projects/<hash>.json`.

## R bridge contract

One long-lived `Rscript r/darkn.R` child; JSON lines over stdio:

```
→ {"id":7,"method":"ttestUnpaired","params":{"a":[...],"b":[...],"welch":true,"tails":2,"ciWidth":95}}
← {"id":7,"ok":true,"result":{"t":[2.31],"df":[17.2],"p":[0.033],"...":[...]}}
← {"id":7,"ok":false,"error":"a and b must contain numbers"}
```

- `auto_unbox = FALSE` ⇒ every R vector serializes as an array (predictable).
- 30 s per-call timeout; process auto-restarts on death.
- `r/darkn.R` exposes the method registry; `r/test_methods.R` holds
  canonical request/response examples.

## Frontend ↔ backend surface

Every Tauri command has an HTTP twin with identical JSON shapes, so the
frontend (`src/lib/tauri.ts`) only swaps the transport:

| Tauri command      | HTTP route           | Notes                                        |
| ------------------ | -------------------- | -------------------------------------------- |
| `ping`             | `GET /api/ping`      | text `pong`                                  |
| `r_invoke`         | `POST /api/r_invoke` | `{method, params}` → `{ok, result \| error}` |
| `save_project`     | `POST /api/save_project` | server ignores client paths, stores `<hash>.json` |
| `load_project`     | `POST /api/load_project` | `{name}` (server-side file name)          |
| `create_project`   | `POST /api/create_project` | same default document shape            |
| `delete_file`      | —                    | desktop-only (autosave cleanup)              |
| `export_file`      | —                    | desktop-only (native save dialog)            |
| `svg_to_pdf`       | —                    | desktop-only; browser export uses SVG        |

Server responses use the `{ok, result | error}` envelope; app-level errors
keep HTTP 200 so clients only inspect the body.

## Server mode details

- **Process model:** one shared R process; requests serialize on a tokio
  mutex (single-user lab tool; R sessions are stateful single-threaded).
- **Static files:** serves `DARKN_DIST_DIR` (default `../dist`) with an
  `index.html` fallback for SPA routes.
- **Binding:** `127.0.0.1` only; put a reverse proxy (nginx) in front for
  TLS/remote access.
- **Logging:** tracing to stdout with `RUST_LOG`-style filtering.
- **Build isolation:** `cargo build -p darkn-server` compiles only
  `darkn-core` + `darkn-server` — no tauri/webkitgtk required.

## Feature list

Tables: XY, Column, MultiVariable (editable grid, paste from clipboard).
Analyses: descriptives (+geo mean/CI), Shapiro-Wilk, one/paired/unpaired
t-tests (+Welch), Mann-Whitney U, Wilcoxon signed, one-way ANOVA (+Tukey),
two-way ANOVA (with/without interaction), repeated-measures ANOVA,
Kruskal-Wallis (+post-hoc), Friedman, linear regression, logistic
regression, ANCOVA, mixed models (lme4/REML), nonlinear regression (4PL,
one-site binding, exponential decay, two-phase decay, quadratic),
Pearson/Spearman, correlation matrix, partial correlation, chi-square
(+residuals; Fisher exact; McNemar), Kaplan-Meier + logrank + at-risk
table, Cox regression, multiple t-test matrix, Grubbs and ROUT-style
outlier detection.
Graphs: scatter/line, bar ± error bars, box, violin, survival step curves.
Export: SVG/PDF via the web renderer (desktop), SVG (browser).

## Roadmap

- More post-hoc comparisons (Dunnett, Šidák, Holm–Šídák via emmeans)
- Dose–response curve fitting workflow with shared parameters
- Import/export: CSV, Excel, XML-based project formats
- Multi-panel figure layouts and publication-ready export presets
- Automation CLI for scripted analyses
- Equation manager and custom model definitions
