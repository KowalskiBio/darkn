# QA batch E — S071–S085 (graphs & layouts)

## Verdicts

| ID | Verdict | Evidence |
|----|---------|----------|
| S071 | **PASS** | Empty/zero-row tables never return a successful empty figure. Scatter/line, bar, column-stat, and missing-survival paths return explicit messages; no `undefined` or `NaN` leaks into an error or a trace. |
| S072 | **PASS** | A one-row XY table produces one `scatter`/`markers` trace with `x:[2.5]`, `y:[7]` and a visible marker. Real Plotly renders exactly one point with finite, non-degenerate X and Y ranges and no NaN geometry. |
| S073 | **PASS** | A real 10,000-row input builds one `scattergl` trace with all 10,000 X/Y values finite and `tracePointCount`/`countPlottedPoints` both 10,000. The threshold itself remains SVG, while explicit SVG/WebGL overrides are honored. |
| S074 | **PASS** | Row-labelled bars keep gaps as `null` (`[1,null,4,null]`, `[2,20,null,null]`), not fabricated zeroes. Stable tick labels are `Control`, `Row 2`, `Vehicle`, `Empty`; the all-empty row has finite group extents with `includeZero`. |
| S075 | **PASS** | Replicate means remain visible at singleton X. A mixed n=2/n=1/n=3 case has symmetric `error_y.array`/`arrayminus` entries `[1, 0, sqrt(13/3)]`; an all-singleton series omits `error_y` entirely rather than emitting NaN. |
| S076 | **FIXED** | Real captured `anovaOne` Tukey rows produce three comparisons, three bracket shapes and three labels (`***`, `***`, `*`) plus SEM error bars from `groupStats`. The computed Y bounds are now actually applied by Plotly, and every bracket is inside the rendered range. |
| S077 | **FIXED** | A one-row Tukey payload draws exactly one bracket. A non-significant comparison is omitted when `showNs:false` (no shapes/annotations/range override) and becomes one `ns` bracket when enabled. Range enforcement now also applies to the single-bracket case. |
| S078 | **FIXED** | Mixed data keeps raw trace values `[-5,0,1,100]`; Plotly draws exactly the two positive points on the log axis, with finite log-space bounds and no NaN SVG. Newly guarded all-nonpositive X/Y/secondary-axis cases return an actionable error instead of a successful blank plot. |
| S079 | **PASS** | A lone series assigned to the secondary axis is `yaxis:"y2"` with `overlaying:"y"`, right side, title `Right axis`, and finite bounds. The rendered figure has no phantom primary Y axis. A two-series case keeps independent finite left/right ranges. |
| S080 | **PASS** | Text and line annotations retain `xref:"x"`/`yref:"y"` and their stored data coordinates after the source grows from `[1,2,3]` to `[100,200,300]` / `[1000,2000,3000]`. Re-rendering remains finite with no NaN geometry. |
| S081 | **PASS** | `applyTemplate` changes scatter to bar, adopts palette/marker style and template annotations, while preserving X/Y bindings, linked result, survival payload, target title/subtitle. The rebuilt trace is a real `bar` with the template color. |
| S082 | **PASS** | After the source edit, the applied template stays bound to the same Y column and rebuilds a bar from the new mean (`25.25`) with the grayscale template color; template annotations remain. |
| S083 | **PASS** | Two groups of n=2 produce one real `violin` trace (`x:[0,0,1,1]`, `y:[1,2,10,12]`) with box/meanline, grouped mode and A/B ticks. Plotly renders two violin paths with no `NaN` in SVG. |
| S084 | **FIXED** | The all-censored real R survival payload builds a flat `scatter`/`lines` trace with `line.shape:"hv"`, `y:[1,1,1,1]`. Its Y axis is now `autorange:false, range:[0,1.05]`; real Plotly previously rendered `[0,2]` and now renders `[0,1.05]`. |
| S085 | **PASS** | A 2×2 layout with a deleted graph reports `The graph assigned to this cell no longer exists.`, preserves the other three traces on `x/x2/x4` and `y/y2/y4`, and marks the empty panel. It survives the real Plotly resize entry point and exports a non-empty SVG containing paths and no NaN. |

## Root causes fixed

1. **Plotly discarded explicit ranges while `autorange` remained true (S076/S077/S084).**
   - `buildSurvival` set `range:[0,1.05]` but left `autorange:true`. Plotly therefore auto-ranged an all-censored curve to `[0,2]`, contrary to the survival-probability contract.
   - `applySignificance` set the bracket-aware linear/log Y range but also left `autorange:true`, so the carefully computed bracket containment bounds were not authoritative.
   - `src/lib/graphs.ts`: both paths now set `autorange:false` with their explicit range. User-specified manual ranges remain untouched.

2. **An entirely non-positive log-axis selection looked like a successful graph (S078).**
   - Plotly correctly drops points it cannot place on a log axis, which is desirable for mixed-sign data. If *every* value was non-positive, however, the builder returned `ok:true` and the user saw a blank plot.
   - `src/lib/graphs.ts`: added post-build log-axis validation that returns `No positive values are available for the logarithmic X/Y/secondary Y axis.` only when the effective axis is logarithmic and no trace assigned to it has a positive finite coordinate. Mixed data retains its original trace values. Bar/box/violin category axes are not falsely rejected because their builders force `type:"linear"`.

No changes were needed in `PlotlyPlot.tsx`, `GraphView.tsx`, `LayoutView.tsx`, `layout.ts`, or `templates.ts`.

## Harness notes

- `qa/simple-E/batchE.test.ts` has **21 tests** covering all 15 workflows. It calls the real `buildPlotModel`, `computeBracketLayout`, `parsePairwiseComparisons`, `withYError`, `applyTemplate`, `buildLayoutFigure`, and `exportSVG` code.
- ANOVA and Kaplan–Meier payloads were captured from the project's real `r/darkn.R` (`anovaOne` with three groups and two-group significant/non-significant variants; `survival` with all observations censored). They are embedded as R-shaped outputs rather than mocked graph models.
- Where visual behavior matters, the suite mounts the actual builders' traces/layouts with the real Plotly bundle in jsdom and inspects `_fullLayout`, rendered points/violins, SVG, and exported bytes. `HTMLCanvasElement.getContext()` messages are expected jsdom noise from Plotly's canvas paths.
- Plotly's violin code calls `SVGElement.getTotalLength()`, which jsdom does not implement. A deterministic test-local `getTotalLength` stub allows the real violin renderer to execute; trace data, number of violins, and NaN geometry are still asserted.
- WebGL selection is verified at the trace/layout level (`scattergl`, 10k points, threshold/overrides), as jsdom has no GPU WebGL context. Resize is exercised through the real `Plotly.Plots.resize` entry point used by `PlotFigure`; existing component tests also verify the window listener/purge wiring.
- Temporary R probe JSONL files and the exploratory test were removed. Nothing was committed.

## Verification

- `npx vitest run qa/simple-E/batchE.test.ts`: **21/21 passed**.
- `npx vitest run --exclude 'qa/simple-F/**'`: **368/368 passed across 32 files** (every non-F suite, including batch E).
- `npx tsc --noEmit`: **clean**. The batch-E file also passes a standalone strict TypeScript check.
- The final unfiltered `npx vitest run` had **384 passed / 21 failed across 33 files**. Every failure is in the parallel-owned, still-in-progress `qa/simple-F/batchF.test.ts` (its Rust fixture files are absent and its persistence expectations are being developed); all 32 other files, including batch E, pass. Batch F was not modified.
- `git status --short` at completion shows only batch-E owned files plus unrelated parallel-batch work (see below).

## Known limitations / documented behavior

- S080 annotations are data-space objects, not bindings to a row id. They keep their stored coordinates when data changes; an annotation can therefore move outside the new visible range. Automatic re-anchoring would require a product decision about which edited row it should follow.
- S078 mixed-sign data intentionally remains unchanged in the trace. Plotly renders the positive subset; nonpositive points are skipped, not converted to `NaN` or silently replaced. The new error applies only when no point on that effective log axis can be drawn.
- S073 verifies renderer selection and data integrity, not GPU rasterization. S085 verifies SVG export composition; image export remains covered by the existing export suites.

## Working tree

Owned changes:
- `src/lib/graphs.ts`
- `qa/simple-E/batchE.test.ts`
- `qa/findings-simple-E.md`

`git status --short` also contains parallel-batch work not touched by this batch: `r/darkn.R`, `qa/simple-D/tmp/`, `qa/simple-A/`, `qa/simple-C/`, `qa/simple-F/`, and `qa/complex-1/`.