# Tessera — design notes

A lab-internal scientific graphing & statistics application.
Stack: **Tauri 2 (Rust) + React/TypeScript frontend + R 4.6 computation backend**.

## Provenance statement

Tessera is an original application. Its design is informed by *ideas* — the
publicly documented feature set of scientific graphing/statistics tools,
published statistical methodology, and general product concepts. No code,
artwork, strings, or other copyrighted expression from any commercial product
is used or transcribed. All numerical computation is performed by R
(`stats`, `survival` — published implementations of published methods).
The project name is a placeholder.

## Architecture

```
┌─────────────────────────────────────────────┐
│ Frontend (React 18 + TS, Vite)              │
│  navigator · data grid · analysis dialogs   │
│  results tables · Plotly charts             │
└──────────────┬──────────────────────────────┘
               │ Tauri IPC (typed commands)
┌──────────────┴──────────────────────────────┐
│ Rust core (src-tauri)                       │
│  document.rs  — project model + persistence │
│  rbridge.rs   — R process, JSON over stdio  │
│  commands.rs  — ping / r_invoke / project   │
└──────────────┬──────────────────────────────┘
               │ newline-delimited JSON, stdio
┌──────────────┴──────────────────────────────┐
│ R runner (r/tessera.R)                      │
│  method registry → stats / survival         │
└─────────────────────────────────────────────┘
```

## Document model (our own format, version 1)

Project = JSON file with sheets of three kinds:

- **Data** — typed tables: `xy` (X column + N Y columns), `column` (N group
  columns), `multiVariable` (N named columns). Cells: number | string | null.
- **Results** — `{method, tableId, params}` spec + the R output payload.
  Results reference their source table, enabling recompute.
- **Graph** — `{tableId, spec}`; spec names chart type and column/role mapping.

File: `~/Documents/<name>.json` by default (zip bundle later if size ever
warrants it).

## R bridge contract

One long-lived `Rscript r/tessera.R` child; JSON lines over stdio:

```
→ {"id":7,"method":"ttestUnpaired","params":{"a":[...],"b":[...],"welch":true,"tails":2,"ciWidth":95}}
← {"id":7,"ok":true,"result":{"t":[2.31],"df":[17.2],"p":[0.033],"...":[...]}}
← {"id":7,"ok":false,"error":"a and b must contain numbers"}
```

- `auto_unbox = FALSE` ⇒ every R vector serializes as an array (predictable).
- 30 s per-call timeout; process auto-restarts on death.
- Full Phase-1 method list and shapes: see the agent contract in the session
  log / `r/test_methods.R` for canonical examples.

## Phase-1 feature list

Tables: XY, Column, MultiVariable (editable grid, paste from clipboard).
Analyses: descriptives (+geo mean/CI), Shapiro-Wilk, one/paired/unpaired
t-tests (+Welch), Mann-Whitney U, Wilcoxon signed, one-way ANOVA (+Tukey),
two-way ANOVA (with/without interaction), linear regression, nonlinear
regression (4PL, exponential decay, one-site binding), Pearson/Spearman,
chi-square (+residuals; Fisher for 2×2), Kaplan-Meier + logrank + at-risk
table.
Graphs: scatter/line, bar ± error bars, box, violin, survival step curves.
Export: SVG/PDF via the web renderer.

## Phase 2+ (roadmap)

Multiple comparisons beyond Tukey (emmeans: Dunnett, Sidak, Holm),
mixed models via lme4 (REML), repeated-measures ANOVA, ROUT-style outlier
detection per the published Motulsky & Brown (2006) method, .pzfx import
(the XML schema ships publicly inside the Prism bundle — reading it for
interoperability is clean), partial correlation, ANCOVA, multiple t-test
matrix, layouts/multi-graph pages, automation CLI, equation manager.
