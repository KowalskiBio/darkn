import type * as Plotly from "plotly.js";
import {
  findColumn,
  numericValues,
  type AxisScale,
  type AxisStyle,
  type Column,
  type ErrorBarMode,
  type ErrorBarSource,
  type FontFamilyId,
  type GraphAnnotation,
  type GraphAnnotationAxis,
  type GraphBackground,
  type GraphSpec,
  type GraphStyle,
  type LegendPosition,
  type PairedMode,
  type PaletteId,
  type Project,
  type SheetData,
  type SheetResults,
} from "./model";
import {
  columnarRows,
  finitePairs,
  isRecord,
  parseAnova,
  parseSurvival,
  type GroupStat,
} from "./rresults";

/** XY replicate error-bar statistic. Stored on the graph spec as `yError`. */
export type YErrorMode = "none" | "sd" | "sem" | "ci95";

/**
 * Scatter/line rendering backend. "auto" keeps the historical SVG renderer up
 * to {@link WEBGL_POINT_THRESHOLD} points and switches to WebGL above it.
 */
export type RenderMode = "auto" | "svg" | "webgl";

/** Optional data-unit range for the secondary Y axis. */
export interface SecondaryAxisRange {
  min?: number;
  max?: number;
}

/** Right-hand Y axis assignment for one or more series (by column id). */
export interface SecondaryAxisStyle {
  seriesIds: string[];
  title?: string;
  log?: boolean;
  range?: SecondaryAxisRange;
}

/** Point count above which "auto" render mode switches to WebGL. */
export const WEBGL_POINT_THRESHOLD = 4000;

// The graph spec is persisted as JSON, so additive optional fields do not need
// a migration. Augment the shared interface here rather than widening the
// document model owned by the core model module.
declare module "./model" {
  interface GraphSpec {
    /**
     * Replicate error bars for XY scatter/line graphs. Y values are grouped by
     * identical X; a point needs at least two replicates to receive a bar.
     */
    yError?: YErrorMode;
  }

  interface GraphStyle {
    /**
     * Persistence mirror for GraphSpec.yError. The document loader normalizes
     * graph specs but preserves resolved styles, so keeping a copy here makes
     * the additive option survive save/load without a migration.
     */
    yError?: YErrorMode;
    /** Overlay raw observations on bar/box/violin graphs. */
    showPoints?: boolean;
    /** Scatter/line rendering backend. Missing means "auto". */
    renderMode?: RenderMode;
    /** Optional right-hand Y axis; absent keeps every series on the left. */
    secondaryAxis?: SecondaryAxisStyle;
  }

  interface LegendStyle {
    /** Optional legend heading (Plotly legend.title). Empty hides it. */
    title?: string;
  }

  interface ErrorBarStyle {
    /**
     * Per-series error-column overrides, keyed by value-column id.
     * Missing key = auto-match by title; empty string = explicitly no error
     * column. Optional so graphs saved before the picker keep loading.
     */
    columnIds?: Record<string, string>;
  }
}

export interface PlotGroupExtent {
  /** Names this x position can be matched by (column title / group label). */
  names: string[];
  center: number;
  top: number;
  bottom: number;
  mean?: number;
  includeZero?: boolean;
}

export interface PlotModel {
  data: Plotly.Data[];
  layout: Partial<Plotly.Layout>;
  config: Partial<Plotly.Config>;
  /** Categorical group geometry used to place significance brackets. */
  groupExtents?: PlotGroupExtent[];
}

export type PlotModelResult =
  | { ok: true; model: PlotModel }
  | { ok: false; error: string };

export const PLOT_CONFIG: Partial<Plotly.Config> = {
  responsive: true,
  displaylogo: false,
  modeBarButtonsToRemove: ["lasso2d", "select2d"],
  toImageButtonOptions: { format: "svg" },
};

export const FONT_FAMILIES: { id: FontFamilyId; label: string; css: string }[] = [
  {
    id: "helvetica",
    label: "Helvetica",
    css: 'Helvetica, "Helvetica Neue", Arial, sans-serif',
  },
  {
    id: "arial",
    label: "Arial",
    css: 'Arial, "Helvetica Neue", Helvetica, sans-serif',
  },
  {
    id: "times",
    label: "Times",
    css: '"Times New Roman", Times, serif',
  },
  {
    id: "georgia",
    label: "Georgia",
    css: 'Georgia, "Times New Roman", serif',
  },
];

const CLASSIC_COLORS = [
  "#1f77b4",
  "#d62728",
  "#2ca02c",
  "#9467bd",
  "#ff7f0e",
  "#17becf",
  "#8c564b",
  "#e377c2",
];

export const PALETTES: Record<PaletteId, string[]> = {
  // Okabe–Ito colorblind-safe palette.
  colorblind: [
    "#0072B2",
    "#E69F00",
    "#009E73",
    "#D55E00",
    "#CC79A7",
    "#56B4E9",
    "#F0E442",
    "#000000",
  ],
  grayscale: [
    "#111111",
    "#555555",
    "#888888",
    "#BBBBBB",
    "#333333",
    "#777777",
    "#AAAAAA",
    "#000000",
  ],
  classic: CLASSIC_COLORS,
};

const DEFAULT_AXIS: AxisStyle = {
  title: "",
  autoRange: true,
  min: null,
  max: null,
  scale: "linear",
  tickInterval: null,
  tickFontSize: 12,
  minorTicks: false,
  showLine: true,
  showGrid: false,
};

export function createDefaultGraphStyle(): GraphStyle {
  return {
    xAxis: { ...DEFAULT_AXIS },
    yAxis: { ...DEFAULT_AXIS },
    font: { family: "arial", baseSize: 12, titleSize: 16 },
    series: {
      palette: "colorblind",
      markerSize: 9,
      markerOpacity: 1,
      lineWidth: 2,
      barGap: 0.45,
    },
    errorBars: { source: "none", mode: "sem" },
    legend: { show: true, position: "top", fontSize: 11, title: "" },
    title: { show: true, text: "", subtitle: "" },
    background: "white",
    significance: { show: false, showNs: false },
    showPoints: false,
  };
}

export const DEFAULT_GRAPH_STYLE: GraphStyle = createDefaultGraphStyle();

/* ----------------------------- spec helpers ----------------------------- */

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asOneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function asOptionalYError(value: unknown): YErrorMode | undefined {
  return value === "none" ||
    value === "sd" ||
    value === "sem" ||
    value === "ci95"
    ? value
    : undefined;
}

function asOptionalRenderMode(value: unknown): RenderMode | undefined {
  return value === "auto" || value === "svg" || value === "webgl"
    ? value
    : undefined;
}

/**
 * Parse per-series error-column overrides. Keys are value-column ids; values
 * are the chosen error-column id, or an empty string for "no error column".
 * Malformed entries are dropped so old or hand-edited files stay safe.
 */
function parseErrorColumnIds(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const entries: [string, string][] = [];
  for (const [seriesId, columnId] of Object.entries(value)) {
    if (seriesId !== "" && typeof columnId === "string") {
      entries.push([seriesId, columnId]);
    }
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * Parse the optional secondary-axis blob defensively. Unknown series ids are
 * kept here (they are filtered against the table when traces are built), but
 * malformed ids/ranges are dropped so old or hand-edited files stay safe.
 */
function parseSecondaryAxis(value: unknown): SecondaryAxisStyle | undefined {
  if (!isRecord(value) || !Array.isArray(value.seriesIds)) {
    return undefined;
  }
  const seriesIds = Array.from(
    new Set(
      value.seriesIds.filter(
        (entry): entry is string => typeof entry === "string",
      ),
    ),
  );
  const result: SecondaryAxisStyle = { seriesIds };
  if (typeof value.title === "string") {
    result.title = value.title;
  }
  if (typeof value.log === "boolean") {
    result.log = value.log;
  }
  if (isRecord(value.range)) {
    const range: SecondaryAxisRange = {};
    if (
      typeof value.range.min === "number" &&
      Number.isFinite(value.range.min)
    ) {
      range.min = value.range.min;
    }
    if (
      typeof value.range.max === "number" &&
      Number.isFinite(value.range.max)
    ) {
      range.max = value.range.max;
    }
    if (range.min !== undefined || range.max !== undefined) {
      result.range = range;
    }
  }
  return result;
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function mergeAxis(value: unknown, fallback: AxisStyle): AxisStyle {
  const raw = record(value);
  return {
    title: asString(raw.title, fallback.title),
    autoRange: asBoolean(raw.autoRange, fallback.autoRange),
    min: asNullableNumber(raw.min),
    max: asNullableNumber(raw.max),
    scale: asOneOf<AxisScale>(raw.scale, ["linear", "log10", "log2"], fallback.scale),
    tickInterval: asNullableNumber(raw.tickInterval),
    tickFontSize: asFiniteNumber(raw.tickFontSize, fallback.tickFontSize),
    minorTicks: asBoolean(raw.minorTicks, fallback.minorTicks),
    showLine: asBoolean(raw.showLine, fallback.showLine),
    showGrid: asBoolean(raw.showGrid, fallback.showGrid),
  };
}

/**
 * Merge a possibly-partial / legacy style blob with defaults. Unknown or
 * malformed fields fall back silently, which keeps old project files safe.
 */
export function resolveGraphStyle(spec: GraphSpec): GraphStyle {
  const defaults = createDefaultGraphStyle();
  const rawStyle = (spec as { style?: unknown }).style;
  const hasStyle = isRecord(rawStyle);
  const raw = record(rawStyle);

  const font = record(raw.font);
  const series = record(raw.series);
  const errorBars = record(raw.errorBars);
  const legend = record(raw.legend);
  const title = record(raw.title);
  const significance = record(raw.significance);

  // Graphs saved before the style panel stored only a linked ANOVA result.
  // Preserve their automatic error bars until the user saves an explicit
  // style with a different source.
  const defaultErrorSource: ErrorBarSource =
    spec.linkedResultId !== null &&
    (!hasStyle || !("source" in errorBars))
      ? "results"
      : "none";
  const errorColumnIds = parseErrorColumnIds(errorBars.columnIds);

  const resolved: GraphStyle = {
    xAxis: mergeAxis(raw.xAxis, defaults.xAxis),
    yAxis: mergeAxis(raw.yAxis, defaults.yAxis),
    font: {
      family: asOneOf<FontFamilyId>(
        font.family,
        ["helvetica", "arial", "times", "georgia"],
        defaults.font.family,
      ),
      baseSize: asFiniteNumber(font.baseSize, defaults.font.baseSize),
      titleSize: asFiniteNumber(font.titleSize, defaults.font.titleSize),
    },
    series: {
      palette: asOneOf<PaletteId>(
        series.palette,
        ["colorblind", "grayscale", "classic"],
        defaults.series.palette,
      ),
      markerSize: asFiniteNumber(series.markerSize, defaults.series.markerSize),
      markerOpacity: Math.min(
        1,
        Math.max(0, asFiniteNumber(series.markerOpacity, defaults.series.markerOpacity)),
      ),
      lineWidth: asFiniteNumber(series.lineWidth, defaults.series.lineWidth),
      barGap: Math.min(
        0.95,
        Math.max(0, asFiniteNumber(series.barGap, defaults.series.barGap)),
      ),
    },
    errorBars: {
      source: asOneOf<ErrorBarSource>(
        errorBars.source,
        ["none", "results", "column"],
        defaultErrorSource,
      ),
      mode: asOneOf<ErrorBarMode>(
        errorBars.mode,
        ["sd", "sem", "ci95"],
        defaults.errorBars.mode,
      ),
      ...(errorColumnIds !== undefined ? { columnIds: errorColumnIds } : {}),
    },
    legend: {
      show: asBoolean(legend.show, defaults.legend.show),
      position: asOneOf<LegendPosition>(
        legend.position,
        ["top", "right", "bottom", "inside"],
        defaults.legend.position,
      ),
      fontSize: asFiniteNumber(legend.fontSize, defaults.legend.fontSize),
      title: asString(legend.title, defaults.legend.title ?? ""),
    },
    title: {
      show: asBoolean(title.show, defaults.title.show),
      text: asString(title.text, defaults.title.text),
      subtitle: asString(title.subtitle, defaults.title.subtitle),
    },
    background: asOneOf<GraphBackground>(
      raw.background,
      ["white", "transparent", "lightGray"],
      defaults.background,
    ),
    significance: {
      show: asBoolean(significance.show, defaults.significance.show),
      showNs: asBoolean(significance.showNs, defaults.significance.showNs),
    },
    showPoints: asBoolean(raw.showPoints, defaults.showPoints ?? false),
  };
  const persistedYError = asOptionalYError(raw.yError);
  if (persistedYError !== undefined) {
    resolved.yError = persistedYError;
  }
  const renderMode = asOptionalRenderMode(raw.renderMode);
  if (renderMode !== undefined) {
    resolved.renderMode = renderMode;
  }
  const secondaryAxis = parseSecondaryAxis(raw.secondaryAxis);
  if (secondaryAxis !== undefined) {
    resolved.secondaryAxis = secondaryAxis;
  }
  return resolved;
}

export function withGraphStyle(spec: GraphSpec, style: GraphStyle): GraphSpec {
  return { ...spec, style };
}

/**
 * Choose the Plotly trace type for a scatter/line trace set.
 *
 * - "svg": always the SVG `scatter` renderer.
 * - "webgl": always `scattergl`.
 * - "auto" (default): SVG up to and including the threshold, WebGL above it.
 *
 * The point count is the total across the trace set, so several medium-sized
 * traces switch together instead of mixing renderers.
 */
export function pickTraceType(
  base: "scatter" | "scattergl",
  pointCount: number,
  mode: RenderMode = "auto",
): "scatter" | "scattergl" {
  if (base === "scattergl") {
    return mode === "svg" ? "scatter" : "scattergl";
  }
  if (mode === "svg") {
    return "scatter";
  }
  if (mode === "webgl") {
    return "scattergl";
  }
  return pointCount > WEBGL_POINT_THRESHOLD ? "scattergl" : "scatter";
}

function axisValueLength(value: unknown): number {
  if (Array.isArray(value)) {
    return value.length;
  }
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    return (value as unknown as { length: number }).length;
  }
  return 0;
}

/** Total plotted point count for a trace set (x length, falling back to y). */
export function tracePointCount(traces: readonly Plotly.Data[]): number {
  let total = 0;
  for (const trace of traces) {
    const { x, y } = trace as { x?: unknown; y?: unknown };
    total += x !== undefined ? axisValueLength(x) : axisValueLength(y);
  }
  return total;
}

function traceHasPositiveCoordinate(
  trace: Plotly.Data,
  axis: "x" | "y",
): boolean {
  const value = (trace as unknown as Record<string, unknown>)[axis];
  if (Array.isArray(value)) {
    return value.some(
      (entry) =>
        typeof entry === "number" && Number.isFinite(entry) && entry > 0,
    );
  }
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    const values = value as unknown as ArrayLike<unknown>;
    for (let index = 0; index < values.length; index += 1) {
      const entry = values[index];
      if (
        typeof entry === "number" &&
        Number.isFinite(entry) &&
        entry > 0
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * A logarithmic axis cannot show zero or negative coordinates. Plotly quietly
 * drops those points, which is fine for a mixed data set but produces a blank
 * successful-looking plot when every value is non-positive. Surface that case
 * as an actionable graph error instead.
 */
function validateLogAxes(model: PlotModel): string | null {
  const traces = model.data;
  const assignedTo = (trace: Plotly.Data): string | undefined =>
    (trace as { yaxis?: string }).yaxis;
  const hasPositive = (
    axis: "x" | "y",
    include: (trace: Plotly.Data) => boolean,
  ): boolean =>
    traces.some(
      (trace) => include(trace) && traceHasPositiveCoordinate(trace, axis),
    );

  // Use the effective layout type: bar/box/violin builders deliberately force
  // a linear category axis even when the shared X style requests a log scale.
  if (
    model.layout.xaxis?.type === "log" &&
    !hasPositive("x", () => true)
  ) {
    return "No positive values are available for the logarithmic X axis.";
  }
  if (model.layout.yaxis?.type === "log") {
    const primaryTraces = traces.filter(
      (trace) => assignedTo(trace) !== "y2",
    );
    // If every series moved to the secondary axis, the unused primary axis
    // must not block the graph.
    if (
      primaryTraces.length > 0 &&
      !primaryTraces.some((trace) =>
        traceHasPositiveCoordinate(trace, "y"),
      )
    ) {
      return "No positive values are available for the logarithmic Y axis.";
    }
  }
  if (
    model.layout.yaxis2?.type === "log" &&
    traces.some((trace) => assignedTo(trace) === "y2") &&
    !hasPositive("y", (trace) => assignedTo(trace) === "y2")
  ) {
    return "No positive values are available for the logarithmic secondary Y axis.";
  }
  return null;
}

/**
 * Count the points the current spec will plot. Scatter/line counts mirror the
 * builder (finite X/Y pairs, replicate aggregation included); other graph
 * types report their numeric observations for the Performance readout.
 */
export function countPlottedPoints(
  spec: GraphSpec,
  table: SheetData,
): number {
  const columns = selectedColumns(table, spec.yColumnIds);
  if (spec.graphType === "scatter" || spec.graphType === "line") {
    const xColumn = findColumn(table, spec.xColumnId);
    if (xColumn === undefined) {
      return 0;
    }
    const yError = resolveYError(spec);
    if (yError !== "none") {
      const combineColumns =
        columns.length > 1 &&
        !columns.some((yColumn) => hasRepeatedX(xColumn, yColumn));
      if (combineColumns) {
        const distinct = new Set<number>();
        for (const yColumn of columns) {
          for (const xv of pairedColumnValuesWithRows(xColumn, yColumn).x) {
            distinct.add(xv);
          }
        }
        return distinct.size;
      }
      return columns.reduce(
        (sum, yColumn) =>
          sum + new Set(pairedColumnValuesWithRows(xColumn, yColumn).x).size,
        0,
      );
    }
    return columns.reduce(
      (sum, yColumn) =>
        sum + pairedColumnValuesWithRows(xColumn, yColumn).x.length,
      0,
    );
  }
  if (spec.graphType === "survival") {
    return parseSurvival(spec.survival).curves.reduce(
      (sum, curve) => sum + finitePairs(curve.times, curve.surv).x.length,
      0,
    );
  }
  return columns.reduce(
    (sum, column) => sum + numericValues(column).length,
    0,
  );
}

/** Return a copy of a style with one series assigned to the left/right axis. */
export function withSeriesAxis(
  style: GraphStyle,
  seriesId: string,
  axis: "left" | "right",
): GraphStyle {
  const ids = new Set(style.secondaryAxis?.seriesIds ?? []);
  if (axis === "right") {
    ids.add(seriesId);
  } else {
    ids.delete(seriesId);
  }
  return {
    ...style,
    secondaryAxis: { ...style.secondaryAxis, seriesIds: Array.from(ids) },
  };
}

export function resolvePairedMode(spec: GraphSpec): PairedMode {
  if (spec.pairedMode === "columns" || spec.pairedMode === "label") {
    return spec.pairedMode;
  }
  return spec.yColumnIds.length >= 2 ? "columns" : "label";
}

/* ------------------------------ primitives ------------------------------ */

function colorAt(palette: PaletteId, index: number): string {
  const colors = PALETTES[palette];
  return colors[index % colors.length];
}

function fontFamilyCss(id: FontFamilyId): string {
  return (
    FONT_FAMILIES.find((family) => family.id === id)?.css ??
    FONT_FAMILIES[1].css
  );
}

function mean(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function selectedColumns(table: SheetData, ids: string[]): Column[] {
  return ids
    .map((id) => findColumn(table, id))
    .filter((column): column is Column => column !== undefined);
}

function pairedColumnValuesWithRows(
  xColumn: Column,
  yColumn: Column,
): { x: number[]; y: number[]; rows: number[] } {
  const x: number[] = [];
  const y: number[] = [];
  const rows: number[] = [];
  const length = Math.max(xColumn.values.length, yColumn.values.length);
  for (let index = 0; index < length; index += 1) {
    const xv = xColumn.values[index];
    const yv = yColumn.values[index];
    if (
      typeof xv === "number" &&
      Number.isFinite(xv) &&
      typeof yv === "number" &&
      Number.isFinite(yv)
    ) {
      x.push(xv);
      y.push(yv);
      rows.push(index);
    }
  }
  return { x, y, rows };
}

function labelText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return "";
}

function uniqueLevels(column: Column): string[] {
  const seen = new Set<string>();
  const levels: string[] = [];
  for (const value of column.values) {
    const label = labelText(value);
    if (label !== "" && !seen.has(label)) {
      seen.add(label);
      levels.push(label);
    }
  }
  return levels;
}

/**
 * A column table may carry one special `label` column that acts as Prism-style
 * row titles. GraphDialog records the chosen label column in
 * `spec.groupColumnId`; fall back to the first label column for older specs.
 */
function rowLabelColumn(
  table: SheetData,
  spec: GraphSpec,
): Column | undefined {
  if (table.tableKind !== "column") {
    return undefined;
  }
  const selected = findColumn(table, spec.groupColumnId);
  if (selected !== undefined && selected.kind === "label") {
    return selected;
  }
  return table.columns.find((column) => column.kind === "label");
}

/** Row-title text, falling back to a stable row number for blank cells. */
function rowLabelAt(column: Column, row: number): string {
  const label = labelText(column.values[row]);
  return label === "" ? `Row ${row + 1}` : label;
}

function rowLabelLevels(column: Column, rowCount: number): string[] {
  const seen = new Set<string>();
  const levels: string[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    const label = rowLabelAt(column, row);
    if (!seen.has(label)) {
      seen.add(label);
      levels.push(label);
    }
  }
  return levels;
}

/**
 * Deterministic jitter in [-width/2, width/2]. Using a hash of the point index
 * keeps the overlay stable across re-renders and exports without storing
 * random state in the document.
 */
function jitterOffset(index: number, series: number, width: number): number {
  const raw =
    Math.sin(index * 12.9898 + series * 78.233) * 43758.5453123;
  const fraction = raw - Math.floor(raw);
  return (fraction - 0.5) * width;
}

function pointsOverlayTrace(
  x: number[],
  y: number[],
  colors: string[],
  style: GraphStyle,
): Plotly.Data {
  return {
    type: "scatter",
    mode: "markers",
    name: "Values",
    x,
    y,
    showlegend: false,
    hoverinfo: "x+y",
    marker: {
      color: colors,
      size: Math.max(3, style.series.markerSize * 0.65),
      opacity: Math.min(1, style.series.markerOpacity * 0.85),
      symbol: "circle",
      line: { color: "#333333", width: 0.4 },
    },
  };
}

/* ------------------------------- error bars ------------------------------ */

export interface ErrorAmount {
  upper: number;
  lower: number;
}

function groupStatFor(
  stats: GroupStat[] | null,
  names: string[],
  index: number,
): GroupStat | null {
  if (stats === null || stats.length === 0) {
    return null;
  }
  const wanted = names.map((name) => name.trim().toLowerCase());
  const match = stats.find((stat) =>
    wanted.includes(stat.name.trim().toLowerCase()),
  );
  return match ?? stats[index] ?? null;
}

function errorFromStat(
  stat: GroupStat | null,
  mode: ErrorBarMode,
): ErrorAmount | null {
  if (stat === null) {
    return null;
  }
  const sd = stat.sd !== null && Number.isFinite(stat.sd) ? Math.abs(stat.sd) : null;
  const reportedSem =
    stat.sem !== null && Number.isFinite(stat.sem) ? Math.abs(stat.sem) : null;
  const n = stat.n !== null && Number.isFinite(stat.n) ? stat.n : null;
  // R's ANOVA groupStats currently stores n/mean/sd; derive SEM so all three
  // modes are meaningful without requiring an analysis-schema change.
  const derivedSem =
    reportedSem ??
    (sd !== null && n !== null && n > 1 ? sd / Math.sqrt(n) : null);
  const sem = derivedSem ?? sd;

  if (mode === "sd") {
    return sd !== null ? { upper: sd, lower: sd } : null;
  }
  if (mode === "sem") {
    return sem !== null ? { upper: sem, lower: sem } : null;
  }
  if (
    stat.ciLow !== null &&
    stat.ciHigh !== null &&
    stat.mean !== null &&
    Number.isFinite(stat.ciLow) &&
    Number.isFinite(stat.ciHigh) &&
    Number.isFinite(stat.mean)
  ) {
    return {
      upper: Math.max(0, stat.ciHigh - stat.mean),
      lower: Math.max(0, stat.mean - stat.ciLow),
    };
  }
  if (sem === null) {
    return null;
  }
  // No stored CI: use the normal approximation around the mean.
  const halfWidth = 1.96 * sem;
  return { upper: halfWidth, lower: halfWidth };
}

function normalizeTitle(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * Find a dedicated SD/SEM column for a series by title, e.g. "Control SD"
 * or "SD(Control)". Returns undefined when no reasonable match exists.
 */
export function findErrorColumn(
  table: SheetData,
  seriesTitle: string,
): Column | undefined {
  const target = normalizeTitle(seriesTitle);
  if (target === "") {
    return undefined;
  }
  const candidates = table.columns.filter((column) => {
    const title = normalizeTitle(column.title);
    return (
      title !== target &&
      (title.includes("sd") || title.includes("sem") || title.includes("stderr"))
    );
  });
  const exact = candidates.find((column) => {
    const title = normalizeTitle(column.title);
    return (
      title === `${target}sd` ||
      title === `sd${target}` ||
      title === `${target}sem` ||
      title === `sem${target}` ||
      title === `${target}stderr` ||
      title === `stderr${target}`
    );
  });
  if (exact !== undefined) {
    return exact;
  }
  const contains = candidates.find((column) =>
    normalizeTitle(column.title).includes(target),
  );
  if (contains !== undefined) {
    return contains;
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * Resolve the error column for one series, honoring the per-series override
 * stored in the graph style. A missing override falls back to the title-based
 * auto-match; an empty-string override explicitly disables error bars.
 */
export function errorColumnForSeries(
  table: SheetData,
  series: Pick<Column, "id" | "title">,
  style: GraphStyle,
): Column | undefined {
  const overrides = style.errorBars.columnIds;
  if (
    overrides !== undefined &&
    Object.prototype.hasOwnProperty.call(overrides, series.id)
  ) {
    const columnId = overrides[series.id];
    if (columnId === "") {
      return undefined;
    }
    return table.columns.find((column) => column.id === columnId);
  }
  return findErrorColumn(table, series.title);
}

function columnErrorAmount(column: Column | undefined): ErrorAmount | null {
  if (column === undefined) {
    return null;
  }
  const value = mean(numericValues(column).map((entry) => Math.abs(entry)));
  return value !== null ? { upper: value, lower: value } : null;
}

function rowErrorAmount(
  column: Column | undefined,
  row: number,
): ErrorAmount | null {
  if (column === undefined) {
    return null;
  }
  const raw = column.values[row];
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return null;
  }
  const value = Math.abs(raw);
  return { upper: value, lower: value };
}

function linkedResult(spec: GraphSpec, project: Project): SheetResults | null {
  if (spec.linkedResultId === null) {
    return null;
  }
  const sheet = project.sheets.find(
    (candidate) =>
      candidate.id === spec.linkedResultId && candidate.type === "Results",
  );
  return sheet !== undefined && sheet.type === "Results" ? sheet : null;
}

function linkedGroupStats(
  spec: GraphSpec,
  project: Project,
): GroupStat[] | null {
  const result = linkedResult(spec, project);
  return result === null ? null : parseAnova(result.output).groupStats;
}

function errorBarTrace(
  amounts: (ErrorAmount | null)[],
  color: string,
): Plotly.PlotData["error_y"] | undefined {
  if (!amounts.some((amount) => amount !== null)) {
    return undefined;
  }
  return {
    type: "data",
    symmetric: false,
    array: amounts.map((amount) => amount?.upper ?? 0),
    arrayminus: amounts.map((amount) => amount?.lower ?? 0),
    visible: true,
    thickness: 1.5,
    width: 5,
    color,
  };
}

/** Resolve the optional XY replicate error-bar mode from a graph spec. */
export function resolveYError(spec: GraphSpec): YErrorMode {
  const direct = asOptionalYError((spec as { yError?: unknown }).yError);
  if (direct !== undefined) {
    return direct;
  }
  // Older project files (and the normalized loader) may only carry the
  // persistence mirror stored alongside the graph style.
  return asOptionalYError(spec.style?.yError) ?? "none";
}

/** Set both the public spec option and its persisted style mirror. */
export function withYError(
  spec: GraphSpec,
  mode: YErrorMode,
): GraphSpec {
  const style = resolveGraphStyle(spec);
  style.yError = mode;
  return { ...spec, yError: mode, style };
}

/**
 * Group finite Y values by identical X. Insertion order is the order each X is
 * first seen, which keeps scatter output stable without sorting.
 */
export function groupYByX(
  xValues: readonly unknown[],
  yValues: readonly unknown[],
): Map<number, number[]> {
  const groups = new Map<number, number[]>();
  const length = Math.min(xValues.length, yValues.length);
  for (let index = 0; index < length; index += 1) {
    const xv = xValues[index];
    const yv = yValues[index];
    if (
      typeof xv !== "number" ||
      !Number.isFinite(xv) ||
      typeof yv !== "number" ||
      !Number.isFinite(yv)
    ) {
      continue;
    }
    const existing = groups.get(xv);
    if (existing === undefined) {
      groups.set(xv, [yv]);
    } else {
      existing.push(yv);
    }
  }
  return groups;
}

/**
 * SD/SEM/95% CI half-width for replicate values at one X. Returns null unless
 * there are at least two finite replicates (sample SD, n - 1 denominator).
 */
export function replicateErrorAmount(
  values: readonly number[],
  mode: Exclude<YErrorMode, "none">,
): ErrorAmount | null {
  const finite = values.filter((value) => Number.isFinite(value));
  const n = finite.length;
  if (n < 2) {
    return null;
  }
  const avg = mean(finite) ?? 0;
  const sumSquares = finite.reduce(
    (sum, value) => sum + (value - avg) * (value - avg),
    0,
  );
  const sd = Math.sqrt(sumSquares / (n - 1));
  if (mode === "sd") {
    return { upper: sd, lower: sd };
  }
  const sem = sd / Math.sqrt(n);
  if (mode === "sem") {
    return { upper: sem, lower: sem };
  }
  // Match the normal approximation used for linked Results error bars.
  const halfWidth = 1.96 * sem;
  return { upper: halfWidth, lower: halfWidth };
}

interface ReplicatePoint {
  x: number;
  mean: number;
  amount: ErrorAmount | null;
}

function replicatePoints(
  xValues: readonly unknown[],
  yValues: readonly unknown[],
  mode: Exclude<YErrorMode, "none">,
): ReplicatePoint[] {
  return Array.from(groupYByX(xValues, yValues), ([x, values]) => ({
    x,
    mean: mean(values) ?? 0,
    amount: replicateErrorAmount(values, mode),
  }));
}

/** True when one Y column already carries repeated X values. */
function hasRepeatedX(xColumn: Column, yColumn: Column): boolean {
  const seen = new Set<number>();
  const length = Math.max(xColumn.values.length, yColumn.values.length);
  for (let index = 0; index < length; index += 1) {
    const xv = xColumn.values[index];
    const yv = yColumn.values[index];
    if (
      typeof xv === "number" &&
      Number.isFinite(xv) &&
      typeof yv === "number" &&
      Number.isFinite(yv)
    ) {
      if (seen.has(xv)) {
        return true;
      }
      seen.add(xv);
    }
  }
  return false;
}

/**
 * Side-by-side replicate columns (X, Y1, Y2, …) share one set of X values, so
 * the replicate for a point is the row of Y values at that X.
 */
function combinedReplicatePoints(
  xColumn: Column,
  yColumns: Column[],
  mode: Exclude<YErrorMode, "none">,
): ReplicatePoint[] {
  const groups = new Map<number, number[]>();
  for (const yColumn of yColumns) {
    const { x, y } = pairedColumnValuesWithRows(xColumn, yColumn);
    x.forEach((xv, index) => {
      const existing = groups.get(xv);
      if (existing === undefined) {
        groups.set(xv, [y[index]]);
      } else {
        existing.push(y[index]);
      }
    });
  }
  return Array.from(groups, ([x, values]) => ({
    x,
    mean: mean(values) ?? 0,
    amount: replicateErrorAmount(values, mode),
  }));
}

/* -------------------------------- layout -------------------------------- */

function axisLayout(
  axis: AxisStyle,
  fallbackTitle: string,
  style: GraphStyle,
): Partial<Plotly.LayoutAxis> {
  const family = fontFamilyCss(style.font.family);
  const isLog = axis.scale !== "linear";
  const result: Partial<Plotly.LayoutAxis> = {
    title: {
      text: axis.title.trim() !== "" ? axis.title : fallbackTitle,
      font: { size: style.font.baseSize + 1, family, color: "#1f2430" },
    },
    type: isLog ? "log" : "linear",
    showline: axis.showLine,
    linewidth: 1,
    linecolor: "#333333",
    mirror: axis.showLine,
    ticks: "outside",
    tickcolor: "#333333",
    tickfont: { size: axis.tickFontSize, family, color: "#1f2430" },
    zeroline: false,
    showgrid: axis.showGrid,
    gridcolor: "#dfe2e8",
    autorange: true,
  };

  if (!axis.autoRange && axis.min !== null && axis.max !== null) {
    if (isLog) {
      if (axis.min > 0 && axis.max > 0 && axis.min !== axis.max) {
        result.range = [Math.log10(axis.min), Math.log10(axis.max)];
        result.autorange = false;
      }
    } else if (axis.min !== axis.max) {
      result.range = [axis.min, axis.max];
      result.autorange = false;
    }
  }

  if (axis.scale === "log2") {
    const powers =
      axis.tickInterval !== null && axis.tickInterval > 0
        ? axis.tickInterval
        : 1;
    result.tickmode = "linear";
    result.dtick = Math.log10(2) * powers;
  } else if (axis.tickInterval !== null && axis.tickInterval > 0) {
    result.tickmode = "linear";
    result.dtick = axis.tickInterval;
  }

  if (isLog && axis.minorTicks) {
    result.minor = {
      ticks: "outside",
      tickcolor: "#333333",
      showgrid: axis.showGrid,
      gridcolor: "#e5e7eb",
    };
  }
  return result;
}

/**
 * Configured secondary-axis series ids that actually exist in this table.
 * Unknown ids are ignored so stale mappings never create a phantom axis.
 */
function secondarySeriesIdsFor(
  style: GraphStyle,
  table: SheetData,
): Set<string> {
  const configured = style.secondaryAxis?.seriesIds;
  if (!Array.isArray(configured) || configured.length === 0) {
    return new Set();
  }
  const existing = new Set(table.columns.map((column) => column.id));
  return new Set(configured.filter((id) => existing.has(id)));
}

/** Attach the secondary Y axis to a trace when its series is assigned. */
function withSecondaryAxis(
  trace: Plotly.Data,
  seriesIds: readonly string[],
  secondaryIds: ReadonlySet<string>,
): Plotly.Data {
  return seriesIds.some((id) => secondaryIds.has(id))
    ? { ...trace, yaxis: "y2" }
    : trace;
}

function secondaryAxisLayout(
  style: GraphStyle,
): Partial<Plotly.LayoutAxis> | null {
  const secondary = style.secondaryAxis;
  if (secondary === undefined) {
    return null;
  }
  const result: Partial<Plotly.LayoutAxis> = {
    overlaying: "y",
    side: "right",
    title: {
      text: secondary.title ?? "",
      font: {
        size: style.font.baseSize + 1,
        family: fontFamilyCss(style.font.family),
        color: "#1f2430",
      },
    },
    type: secondary.log === true ? "log" : "linear",
    showgrid: false,
  };
  const range = secondary.range;
  if (
    range !== undefined &&
    typeof range.min === "number" &&
    Number.isFinite(range.min) &&
    typeof range.max === "number" &&
    Number.isFinite(range.max) &&
    range.min !== range.max
  ) {
    if (secondary.log === true) {
      if (range.min > 0 && range.max > 0) {
        result.range = [Math.log10(range.min), Math.log10(range.max)];
        result.autorange = false;
      }
    } else {
      result.range = [range.min, range.max];
      result.autorange = false;
    }
  }
  return result;
}

/** Add yaxis2 only when at least one plotted trace references it. */
function applySecondaryAxisLayout(
  layout: Partial<Plotly.Layout>,
  data: readonly Plotly.Data[],
  style: GraphStyle,
): void {
  const usesSecondary = data.some(
    (trace) => (trace as { yaxis?: string }).yaxis === "y2",
  );
  if (!usesSecondary) {
    return;
  }
  const secondary = secondaryAxisLayout(style);
  if (secondary !== null) {
    layout.yaxis2 = secondary;
  }
}

function backgroundColors(background: GraphBackground): {
  paper: string;
  plot: string;
} {
  switch (background) {
    case "transparent":
      return { paper: "rgba(0,0,0,0)", plot: "rgba(0,0,0,0)" };
    case "lightGray":
      return { paper: "#f3f4f6", plot: "#f3f4f6" };
    case "white":
      return { paper: "#ffffff", plot: "#ffffff" };
  }
}

function legendTitleText(style: GraphStyle): string {
  return style.legend.title?.trim() ?? "";
}

function legendLayout(
  style: GraphStyle,
): Partial<Plotly.Layout["legend"]> {
  const title = legendTitleText(style);
  const base = {
    font: {
      size: style.legend.fontSize,
      family: fontFamilyCss(style.font.family),
      color: "#1f2430",
    },
    ...(title !== ""
      ? {
          title: {
            text: title,
            font: {
              size: style.legend.fontSize,
              family: fontFamilyCss(style.font.family),
              color: "#1f2430",
            },
          },
        }
      : {}),
  };
  switch (style.legend.position) {
    case "top":
      return {
        ...base,
        orientation: "h",
        x: 0,
        y: 1.02,
        xanchor: "left",
        yanchor: "bottom",
      };
    case "bottom":
      return {
        ...base,
        orientation: "h",
        x: 0,
        y: -0.2,
        xanchor: "left",
        yanchor: "top",
      };
    case "right":
      return {
        ...base,
        orientation: "v",
        x: 1.02,
        y: 1,
        xanchor: "left",
        yanchor: "top",
      };
    case "inside":
      return {
        ...base,
        orientation: "v",
        x: 0.98,
        y: 0.98,
        xanchor: "right",
        yanchor: "top",
        bgcolor: "rgba(255,255,255,0.75)",
        bordercolor: "#c9ced8",
        borderwidth: 1,
      };
  }
}

function baseLayout(
  xTitle: string,
  yTitle: string,
  style: GraphStyle,
  graphTitle: string,
): Partial<Plotly.Layout> {
  const family = fontFamilyCss(style.font.family);
  const background = backgroundColors(style.background);
  const titleText = style.title.show
    ? style.title.text.trim() !== ""
      ? style.title.text
      : graphTitle
    : "";
  const hasTitle = titleText.trim() !== "";
  const hasSubtitle =
    style.title.show && style.title.subtitle.trim() !== "";
  const hasLegendTitle =
    style.legend.show && legendTitleText(style) !== "";

  // The title/subtitle stack and a titled legend both live in the top margin.
  // Reserve enough vertical space so a legend heading never collides with the
  // plot title (or with the x-axis label when the legend sits at the bottom).
  const margin = { l: 64, r: 24, t: 28, b: 56 };
  if (hasTitle || hasSubtitle) {
    margin.t = hasTitle ? (hasSubtitle ? 82 : 62) : 52;
  }
  if (style.legend.show && style.legend.position === "top" && hasLegendTitle) {
    margin.t = Math.max(margin.t, hasTitle ? (hasSubtitle ? 112 : 92) : 60);
  }
  if (style.legend.show && style.legend.position === "right") {
    margin.r = hasLegendTitle ? 180 : 150;
  }
  if (style.legend.show && style.legend.position === "bottom") {
    margin.b = hasLegendTitle ? 116 : 92;
  }

  return {
    autosize: true,
    paper_bgcolor: background.paper,
    plot_bgcolor: background.plot,
    font: {
      family,
      size: style.font.baseSize,
      color: "#1f2430",
    },
    margin,
    xaxis: axisLayout(style.xAxis, xTitle, style),
    yaxis: axisLayout(style.yAxis, yTitle, style),
    showlegend: style.legend.show,
    legend: legendLayout(style),
    title: {
      text: titleText,
      font: { family, size: style.font.titleSize, color: "#1f2430" },
      subtitle: hasSubtitle
        ? {
            text: style.title.subtitle,
            font: {
              family,
              size: Math.max(10, style.font.baseSize),
              color: "#6b7280",
            },
          }
        : { text: "" },
      x: 0.5,
      xanchor: "center",
    },
  };
}

/* ------------------------------- builders ------------------------------- */

function buildScatter(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
  mode: "markers" | "lines+markers",
  style: GraphStyle,
  graphTitle: string,
): PlotModelResult {
  const xColumn = findColumn(table, spec.xColumnId);
  if (xColumn === undefined) {
    return { ok: false, error: "The X column for this graph no longer exists." };
  }
  const yColumns = selectedColumns(table, spec.yColumnIds);
  if (yColumns.length === 0) {
    return { ok: false, error: "No Y columns are mapped for this graph." };
  }

  const yError = resolveYError(spec);
  const groupStats =
    style.errorBars.source === "results" ? linkedGroupStats(spec, project) : null;
  const secondaryIds = secondarySeriesIdsFor(style, table);
  const traces: Plotly.Data[] = [];
  const extentByX = new Map<
    number,
    { top: number; bottom: number; names: string[] }
  >();

  const addExtent = (x: number, top: number, bottom: number) => {
    const existing = extentByX.get(x) ?? {
      top,
      bottom,
      names: [String(x)],
    };
    existing.top = Math.max(existing.top, top);
    existing.bottom = Math.min(existing.bottom, bottom);
    extentByX.set(x, existing);
  };

  if (yError !== "none") {
    // A single Y column with repeated X values is the long layout; several
    // side-by-side Y columns with one value per X are the wide layout. In the
    // latter case all selected Y values at an X are replicates of one point.
    const combineColumns =
      yColumns.length > 1 &&
      !yColumns.some((yColumn) => hasRepeatedX(xColumn, yColumn));
    const series: {
      name: string;
      colorIndex: number;
      points: ReplicatePoint[];
      seriesIds: string[];
    }[] = [];

    if (combineColumns) {
      series.push({
        name: "Mean",
        colorIndex: 0,
        points: combinedReplicatePoints(xColumn, yColumns, yError),
        seriesIds: yColumns.map((yColumn) => yColumn.id),
      });
    } else {
      yColumns.forEach((yColumn, index) => {
        series.push({
          name: yColumn.title,
          colorIndex: index,
          points: replicatePoints(
            xColumn.values,
            yColumn.values,
            yError,
          ),
          seriesIds: [yColumn.id],
        });
      });
    }

    for (const entry of series) {
      if (entry.points.length === 0) {
        continue;
      }
      const points =
        mode === "lines+markers"
          ? [...entry.points].sort((a, b) => a.x - b.x)
          : entry.points;
      const color = colorAt(style.series.palette, entry.colorIndex);
      traces.push(
        withSecondaryAxis(
          {
            type: "scatter",
            mode,
            name: entry.name,
            x: points.map((point) => point.x),
            y: points.map((point) => point.mean),
            marker: {
              color,
              size: style.series.markerSize,
              opacity: style.series.markerOpacity,
              symbol: "circle-open",
              line: { width: 1.5, color },
            },
            line: { color, width: style.series.lineWidth },
            error_y: errorBarTrace(
              points.map((point) => point.amount),
              color,
            ),
          },
          entry.seriesIds,
          secondaryIds,
        ),
      );
      points.forEach((point) => {
        addExtent(
          point.x,
          point.mean + (point.amount?.upper ?? 0),
          point.mean - (point.amount?.lower ?? 0),
        );
      });
    }
  } else {
    yColumns.forEach((yColumn, index) => {
      const { x, y, rows } = pairedColumnValuesWithRows(xColumn, yColumn);
      if (x.length === 0) {
        return;
      }
      let points = x.map((xv, pointIndex) => ({
        x: xv,
        y: y[pointIndex],
        row: rows[pointIndex],
      }));
      if (mode === "lines+markers") {
        points = points.sort((a, b) => a.x - b.x);
      }
      const color = colorAt(style.series.palette, index);

      let errorAmounts: (ErrorAmount | null)[] | null = null;
      if (style.errorBars.source === "column") {
        const sdColumn = errorColumnForSeries(table, yColumn, style);
        errorAmounts = points.map((point) => rowErrorAmount(sdColumn, point.row));
      } else if (style.errorBars.source === "results") {
        const stat = groupStatFor(groupStats, [yColumn.title], index);
        const amount = errorFromStat(stat, style.errorBars.mode);
        errorAmounts = points.map(() => amount);
      }

      traces.push(
        withSecondaryAxis(
          {
            type: "scatter",
            mode,
            name: yColumn.title,
            x: points.map((point) => point.x),
            y: points.map((point) => point.y),
            marker: {
              color,
              size: style.series.markerSize,
              opacity: style.series.markerOpacity,
              symbol: "circle-open",
              line: { width: 1.5, color },
            },
            line: { color, width: style.series.lineWidth },
            error_y: errorBarTrace(errorAmounts ?? [], color),
          },
          [yColumn.id],
          secondaryIds,
        ),
      );

      points.forEach((point) => {
        addExtent(point.x, point.y, point.y);
      });
    });
  }

  if (traces.length === 0) {
    return {
      ok: false,
      error: "No rows have numeric X and Y values for this graph.",
    };
  }

  const layout = baseLayout(
    xColumn.title,
    yColumns.length === 1 ? yColumns[0].title : "Value",
    style,
    graphTitle,
  );

  // Scatter/line trace sets share one renderer so a plot never mixes WebGL
  // and SVG series. Error bars and marker styling are valid on scattergl.
  const traceType = pickTraceType(
    "scatter",
    tracePointCount(traces),
    style.renderMode,
  );
  if (traceType === "scattergl") {
    for (let index = 0; index < traces.length; index += 1) {
      const trace = traces[index] as Plotly.PlotData;
      if (trace.type === "scatter") {
        traces[index] = { ...trace, type: "scattergl" };
      }
    }
  }
  applySecondaryAxisLayout(layout, traces, style);

  const groupExtents = Array.from(extentByX.entries()).map(
    ([center, extent]) => ({
      names: extent.names,
      center,
      top: extent.top,
      bottom: extent.bottom,
      includeZero: false,
    }),
  );

  return {
    ok: true,
    model: { data: traces, layout, config: PLOT_CONFIG, groupExtents },
  };
}

function buildBar(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
  style: GraphStyle,
  graphTitle: string,
): PlotModelResult {
  // A row-label column is the category axis, never a value series.
  const columns = selectedColumns(table, spec.yColumnIds).filter(
    (column) => column.kind !== "label",
  );
  if (columns.length === 0) {
    return { ok: false, error: "No value columns are mapped for this graph." };
  }

  const groupStats =
    style.errorBars.source === "results" ? linkedGroupStats(spec, project) : null;
  const labelColumn = rowLabelColumn(table, spec);
  if (labelColumn !== undefined) {
    return buildRowLabelBar(
      table,
      labelColumn,
      columns,
      groupStats,
      style,
      graphTitle,
    );
  }

  const traces: Plotly.Data[] = [];
  const groupExtents: PlotGroupExtent[] = [];
  const showPoints = style.showPoints === true;
  const secondaryIds = secondarySeriesIdsFor(style, table);
  const pointX: number[] = [];
  const pointY: number[] = [];
  const pointColors: string[] = [];

  columns.forEach((column, index) => {
    const values = numericValues(column);
    const computedMean = mean(values);
    if (computedMean === null) {
      return;
    }
    const stat =
      style.errorBars.source === "results"
        ? groupStatFor(groupStats, [column.title], index)
        : null;
    const barMean = stat?.mean ?? computedMean;
    let amount: ErrorAmount | null = null;
    if (style.errorBars.source === "results") {
      amount = errorFromStat(stat, style.errorBars.mode);
    } else if (style.errorBars.source === "column") {
      amount = columnErrorAmount(errorColumnForSeries(table, column, style));
    }
    const color = colorAt(style.series.palette, index);
    const center = traces.length;
    const barWidth = Math.max(0.05, Math.min(1, 1 - style.series.barGap));
    traces.push(
      withSecondaryAxis(
        {
          type: "bar",
          name: column.title,
          // Explicit numeric centers keep the axis linear so significance
          // brackets can be positioned exactly; tick labels are set below.
          x: [center],
          y: [barMean],
          width: barWidth,
          marker: {
            color,
            opacity: style.series.markerOpacity,
            line: { color: "#333333", width: 0.5 },
          },
          error_y: errorBarTrace(amount === null ? [] : [amount], color),
        },
        [column.id],
        secondaryIds,
      ),
    );
    groupExtents.push({
      names: [column.title],
      center,
      top: barMean + (amount?.upper ?? 0),
      bottom: barMean - (amount?.lower ?? 0),
      mean: barMean,
      includeZero: true,
    });
    if (showPoints) {
      values.forEach((value, pointIndex) => {
        pointX.push(
          center + jitterOffset(pointIndex, index, barWidth * 0.6),
        );
        pointY.push(value);
        pointColors.push(color);
      });
    }
  });

  if (traces.length === 0) {
    return {
      ok: false,
      error: "The selected columns contain no numeric values to plot.",
    };
  }
  if (showPoints && pointX.length > 0) {
    traces.push(pointsOverlayTrace(pointX, pointY, pointColors, style));
  }

  const layout = baseLayout("", "Value", style, graphTitle);
  layout.barmode = "overlay";
  layout.bargap = style.series.barGap;
  const centers = groupExtents.map((group) => group.center);
  layout.xaxis = {
    ...layout.xaxis,
    type: "linear",
    tickmode: "array",
    tickvals: centers,
    ticktext: groupExtents.map((group) => group.names[0] ?? ""),
  };
  if (style.xAxis.autoRange) {
    layout.xaxis.range = [-0.5, Math.max(0.5, centers.length - 0.5)];
  }
  applySecondaryAxisLayout(layout, traces, style);
  return {
    ok: true,
    model: { data: traces, layout, config: PLOT_CONFIG, groupExtents },
  };
}

/**
 * Column table with row titles: one bar per row for each value column, grouped
 * by row label. Explicit offsets keep the x axis linear so tick labels and
 * significance geometry stay exact.
 */
function buildRowLabelBar(
  table: SheetData,
  labelColumn: Column,
  columns: Column[],
  groupStats: GroupStat[] | null,
  style: GraphStyle,
  graphTitle: string,
): PlotModelResult {
  const rowCount = Math.max(
    labelColumn.values.length,
    ...columns.map((column) => column.values.length),
  );
  const rowIndices = Array.from({ length: rowCount }, (_, index) => index);
  const rowLabels = rowIndices.map((row) => rowLabelAt(labelColumn, row));
  const groupSpan = Math.max(0.05, Math.min(1, 1 - style.series.barGap));
  const slotWidth = groupSpan / columns.length;
  const barWidth = Math.max(0.01, slotWidth * 0.92);
  const showPoints = style.showPoints === true;
  const secondaryIds = secondarySeriesIdsFor(style, table);
  const traces: Plotly.Data[] = [];
  const tops = rowIndices.map(() => 0);
  const bottoms = rowIndices.map(() => 0);
  const seen = rowIndices.map(() => false);
  const pointX: number[] = [];
  const pointY: number[] = [];
  const pointColors: string[] = [];

  columns.forEach((column, seriesIndex) => {
    const color = colorAt(style.series.palette, seriesIndex);
    const offset =
      (seriesIndex - (columns.length - 1) / 2) * slotWidth;
    const stat =
      style.errorBars.source === "results"
        ? groupStatFor(groupStats, [column.title], seriesIndex)
        : null;
    const resultAmount =
      style.errorBars.source === "results"
        ? errorFromStat(stat, style.errorBars.mode)
        : null;
    // Row-label bars have one bar per row, so a matched SD/SEM column must
    // contribute its value at that row. Averaging the whole error column
    // (the old behavior) gave every row the same bracket.
    const errorColumn =
      style.errorBars.source === "column"
        ? errorColumnForSeries(table, column, style)
        : undefined;

    const values = rowIndices.map((row) => {
      const raw = column.values[row];
      return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
    });
    const amounts = values.map((value, row) => {
      if (value === null) {
        return null;
      }
      if (style.errorBars.source === "results") {
        return resultAmount;
      }
      if (style.errorBars.source === "column") {
        return rowErrorAmount(errorColumn, row);
      }
      return null;
    });
    traces.push(
      withSecondaryAxis(
        {
          type: "bar",
          name: column.title,
          x: rowIndices.map((row) => row + offset),
          y: values,
          width: barWidth,
          marker: {
            color,
            opacity: style.series.markerOpacity,
            line: { color: "#333333", width: 0.5 },
          },
          error_y: errorBarTrace(amounts, color),
        },
        [column.id],
        secondaryIds,
      ),
    );

    values.forEach((value, row) => {
      if (value === null) {
        return;
      }
      const rowAmount = amounts[row];
      seen[row] = true;
      tops[row] = Math.max(tops[row], value + (rowAmount?.upper ?? 0));
      bottoms[row] = Math.min(bottoms[row], value - (rowAmount?.lower ?? 0));
      if (showPoints) {
        pointX.push(
          row + offset + jitterOffset(row, seriesIndex, barWidth * 0.6),
        );
        pointY.push(value);
        pointColors.push(color);
      }
    });
  });

  if (!seen.some(Boolean)) {
    return {
      ok: false,
      error: "The selected columns contain no numeric values to plot.",
    };
  }
  if (showPoints && pointX.length > 0) {
    traces.push(pointsOverlayTrace(pointX, pointY, pointColors, style));
  }

  const groupExtents: PlotGroupExtent[] = rowIndices.map((row) => ({
    names: [rowLabels[row]],
    center: row,
    top: seen[row] ? tops[row] : 0,
    bottom: seen[row] ? bottoms[row] : 0,
    includeZero: true,
  }));

  const layout = baseLayout(
    labelColumn.title,
    "Value",
    style,
    graphTitle,
  );
  layout.barmode = "overlay";
  layout.bargap = style.series.barGap;
  layout.xaxis = {
    ...layout.xaxis,
    type: "linear",
    tickmode: "array",
    tickvals: rowIndices,
    ticktext: rowLabels,
  };
  if (style.xAxis.autoRange) {
    layout.xaxis.range = [-0.5, Math.max(0.5, rowCount - 0.5)];
  }
  applySecondaryAxisLayout(layout, traces, style);
  return {
    ok: true,
    model: { data: traces, layout, config: PLOT_CONFIG, groupExtents },
  };
}

function buildGroupedBar(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
  style: GraphStyle,
  graphTitle: string,
): PlotModelResult {
  const groupColumn =
    findColumn(table, spec.groupColumnId) ??
    table.columns.find((column) => column.kind === "label") ??
    table.columns.find((column) => column.kind === "x");
  if (groupColumn === undefined) {
    return {
      ok: false,
      error:
        "Grouped bars need a label column. Choose one in the Style panel's Data section.",
    };
  }

  const selected = selectedColumns(table, spec.yColumnIds);
  const valueColumns =
    selected.length > 0
      ? selected
      : table.columns.filter((column) => column.kind === "y");
  if (valueColumns.length === 0) {
    return { ok: false, error: "No value columns are mapped for this graph." };
  }

  const levels = uniqueLevels(groupColumn);
  if (levels.length === 0) {
    return {
      ok: false,
      error: "The group column contains no labels to group by.",
    };
  }

  const groupStats =
    style.errorBars.source === "results" ? linkedGroupStats(spec, project) : null;
  const secondaryIds = secondarySeriesIdsFor(style, table);
  const traces: Plotly.Data[] = [];
  const levelTops = levels.map(() => 0);
  const levelBottoms = levels.map(() => 0);
  const levelSeen = levels.map(() => false);

  valueColumns.forEach((column, seriesIndex) => {
    const means: (number | null)[] = [];
    const amounts: (ErrorAmount | null)[] = [];
    levels.forEach((level, levelIndex) => {
      const values: number[] = [];
      const length = Math.max(groupColumn.values.length, column.values.length);
      for (let row = 0; row < length; row += 1) {
        if (labelText(groupColumn.values[row]) !== level) {
          continue;
        }
        const raw = column.values[row];
        if (typeof raw === "number" && Number.isFinite(raw)) {
          values.push(raw);
        }
      }
      const groupMean = mean(values);
      means.push(groupMean);
      let amount: ErrorAmount | null = null;
      if (style.errorBars.source === "results") {
        const stat = groupStatFor(
          groupStats,
          [column.title, level],
          levelIndex,
        );
        amount = errorFromStat(stat, style.errorBars.mode);
      } else if (style.errorBars.source === "column") {
        amount = columnErrorAmount(errorColumnForSeries(table, column, style));
      }
      amounts.push(amount);
      if (groupMean !== null) {
        levelSeen[levelIndex] = true;
        levelTops[levelIndex] = Math.max(
          levelTops[levelIndex],
          groupMean + (amount?.upper ?? 0),
        );
        levelBottoms[levelIndex] = Math.min(
          levelBottoms[levelIndex],
          groupMean - (amount?.lower ?? 0),
        );
      }
    });

    const color = colorAt(style.series.palette, seriesIndex);
    const groupSpan = Math.max(0.05, Math.min(1, 1 - style.series.barGap));
    const slotWidth = groupSpan / valueColumns.length;
    const barWidth = Math.max(0.01, slotWidth * 0.92);
    const offset = (seriesIndex - (valueColumns.length - 1) / 2) * slotWidth;
    traces.push(
      withSecondaryAxis(
        {
          type: "bar",
          name: column.title,
          // Numeric x keeps the axis linear; explicit offsets create the grouped
          // appearance while leaving bracket coordinates centered on levels.
          x: levels.map((_, levelIndex) => levelIndex + offset),
          y: means,
          width: barWidth,
          marker: {
            color,
            opacity: style.series.markerOpacity,
            line: { color: "#333333", width: 0.5 },
          },
          error_y: errorBarTrace(amounts, color),
        },
        [column.id],
        secondaryIds,
      ),
    );
  });

  if (!levelSeen.some(Boolean)) {
    return {
      ok: false,
      error: "The selected columns contain no numeric values to plot.",
    };
  }

  const groupExtents: PlotGroupExtent[] = levels.map((level, index) => ({
    names: [level],
    center: index,
    top: levelTops[index],
    bottom: levelBottoms[index],
    includeZero: true,
  }));

  const layout = baseLayout(
    groupColumn.title,
    "Value",
    style,
    graphTitle,
  );
  layout.barmode = "overlay";
  layout.bargap = style.series.barGap;
  layout.xaxis = {
    ...layout.xaxis,
    type: "linear",
    tickmode: "array",
    tickvals: levels.map((_, index) => index),
    ticktext: levels,
  };
  if (style.xAxis.autoRange) {
    layout.xaxis.range = [-0.5, Math.max(0.5, levels.length - 0.5)];
  }
  applySecondaryAxisLayout(layout, traces, style);
  return {
    ok: true,
    model: { data: traces, layout, config: PLOT_CONFIG, groupExtents },
  };
}

function buildPaired(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
  style: GraphStyle,
  graphTitle: string,
): PlotModelResult {
  const mode = resolvePairedMode(spec);
  const pairs: { a: number; b: number }[] = [];
  let names: [string, string];
  let errorColumns: [Column | undefined, Column | undefined] = [
    undefined,
    undefined,
  ];

  if (mode === "columns") {
    const first = findColumn(table, spec.yColumnIds[0] ?? null);
    const second = findColumn(table, spec.yColumnIds[1] ?? null);
    if (first === undefined || second === undefined) {
      return {
        ok: false,
        error: "Choose two Y columns for the paired plot.",
      };
    }
    names = [first.title, second.title];
    errorColumns = [
      errorColumnForSeries(table, first, style),
      errorColumnForSeries(table, second, style),
    ];
    const length = Math.max(first.values.length, second.values.length);
    for (let row = 0; row < length; row += 1) {
      const a = first.values[row];
      const b = second.values[row];
      if (
        typeof a === "number" &&
        Number.isFinite(a) &&
        typeof b === "number" &&
        Number.isFinite(b)
      ) {
        pairs.push({ a, b });
      }
    }
  } else {
    const valueColumn =
      findColumn(table, spec.yColumnIds[0] ?? null) ??
      table.columns.find((column) => column.kind === "y");
    const groupColumn =
      findColumn(table, spec.groupColumnId) ??
      table.columns.find((column) => column.kind === "label");
    if (valueColumn === undefined || groupColumn === undefined) {
      return {
        ok: false,
        error:
          "Paired plots need a value column and a two-level label column.",
      };
    }
    const levels = uniqueLevels(groupColumn);
    if (levels.length !== 2) {
      return {
        ok: false,
        error: `The label column needs exactly two levels for a paired plot (found ${levels.length}).`,
      };
    }
    names = [levels[0], levels[1]];
    const pairedErrorColumn = errorColumnForSeries(table, valueColumn, style);
    errorColumns = [pairedErrorColumn, pairedErrorColumn];
    const series = levels.map((level) => {
      const values: number[] = [];
      const length = Math.max(groupColumn.values.length, valueColumn.values.length);
      for (let row = 0; row < length; row += 1) {
        if (labelText(groupColumn.values[row]) !== level) {
          continue;
        }
        const raw = valueColumn.values[row];
        if (typeof raw === "number" && Number.isFinite(raw)) {
          values.push(raw);
        }
      }
      return values;
    });
    const pairCount = Math.min(series[0].length, series[1].length);
    for (let index = 0; index < pairCount; index += 1) {
      pairs.push({ a: series[0][index], b: series[1][index] });
    }
  }

  if (pairs.length === 0) {
    return {
      ok: false,
      error: "No complete numeric before/after pairs to plot.",
    };
  }

  const aValues = pairs.map((pair) => pair.a);
  const bValues = pairs.map((pair) => pair.b);
  const meanA = mean(aValues) ?? 0;
  const meanB = mean(bValues) ?? 0;

  let amountA: ErrorAmount | null = null;
  let amountB: ErrorAmount | null = null;
  if (style.errorBars.source === "results") {
    const stats = linkedGroupStats(spec, project);
    amountA = errorFromStat(
      groupStatFor(stats, [names[0]], 0),
      style.errorBars.mode,
    );
    amountB = errorFromStat(
      groupStatFor(stats, [names[1]], 1),
      style.errorBars.mode,
    );
  } else if (style.errorBars.source === "column") {
    amountA = columnErrorAmount(errorColumns[0]);
    amountB = columnErrorAmount(errorColumns[1]);
  }

  const color = colorAt(style.series.palette, 0);
  const subjectX: (number | null)[] = [];
  const subjectY: (number | null)[] = [];
  for (const pair of pairs) {
    subjectX.push(0, 1, null);
    subjectY.push(pair.a, pair.b, null);
  }

  const traces: Plotly.Data[] = [
    {
      type: "scatter",
      mode: "lines+markers",
      name: "Subjects",
      x: subjectX,
      y: subjectY,
      hoverinfo: "skip",
      showlegend: false,
      line: {
        color,
        width: Math.max(0.5, style.series.lineWidth * 0.6),
      },
      marker: {
        color,
        size: Math.max(3, style.series.markerSize * 0.7),
        opacity: Math.min(0.45, style.series.markerOpacity),
        symbol: "circle",
      },
    },
    {
      type: "scatter",
      mode: "lines+markers",
      name: "Mean",
      x: [0, 1],
      y: [meanA, meanB],
      line: { color, width: style.series.lineWidth + 1 },
      marker: {
        color,
        size: style.series.markerSize + 2,
        opacity: style.series.markerOpacity,
        symbol: "circle",
        line: { color: "#333333", width: 0.5 },
      },
      error_y: errorBarTrace(
        [amountA, amountB],
        "#333333",
      ),
    },
  ];

  const top = Math.max(
    ...aValues,
    ...bValues,
    meanA + (amountA?.upper ?? 0),
    meanB + (amountB?.upper ?? 0),
  );
  const bottom = Math.min(
    ...aValues,
    ...bValues,
    meanA - (amountA?.lower ?? 0),
    meanB - (amountB?.lower ?? 0),
  );

  const groupExtents: PlotGroupExtent[] = [
    {
      names: [names[0]],
      center: 0,
      top: Math.max(...aValues, meanA + (amountA?.upper ?? 0)),
      bottom: Math.min(...aValues, meanA - (amountA?.lower ?? 0)),
      mean: meanA,
      includeZero: false,
    },
    {
      names: [names[1]],
      center: 1,
      top: Math.max(...bValues, meanB + (amountB?.upper ?? 0)),
      bottom: Math.min(...bValues, meanB - (amountB?.lower ?? 0)),
      mean: meanB,
      includeZero: false,
    },
  ];

  const layout = baseLayout("", "Value", style, graphTitle);
  const xaxis: Partial<Plotly.LayoutAxis> = {
    ...layout.xaxis,
    type: "linear",
    tickmode: "array",
    tickvals: [0, 1],
    ticktext: names,
  };
  if (style.xAxis.autoRange) {
    xaxis.range = [-0.4, 1.4];
  }
  layout.xaxis = xaxis;
  layout.annotations = [
    {
      x: 0.5,
      y: 1.16,
      xref: "paper",
      yref: "paper",
      text: `n = ${pairs.length} pairs`,
      showarrow: false,
      font: {
        size: Math.max(10, style.font.baseSize - 1),
        color: "#6b7280",
      },
    },
  ];
  // `top`/`bottom` document the full subject cloud for bracket placement.
  groupExtents[0].top = Math.max(groupExtents[0].top, top);
  groupExtents[1].top = Math.max(groupExtents[1].top, top);
  groupExtents[0].bottom = Math.min(groupExtents[0].bottom, bottom);
  groupExtents[1].bottom = Math.min(groupExtents[1].bottom, bottom);

  return {
    ok: true,
    model: { data: traces, layout, config: PLOT_CONFIG, groupExtents },
  };
}

function buildDistribution(
  spec: GraphSpec,
  table: SheetData,
  kind: "box" | "violin",
  style: GraphStyle,
  graphTitle: string,
): PlotModelResult {
  // A row-label column is the category axis, never a value series.
  const columns = selectedColumns(table, spec.yColumnIds).filter(
    (column) => column.kind !== "label",
  );
  if (columns.length === 0) {
    return { ok: false, error: "No value columns are mapped for this graph." };
  }

  const labelColumn = rowLabelColumn(table, spec);
  if (labelColumn !== undefined) {
    return buildRowLabelDistribution(
      table,
      labelColumn,
      columns,
      kind,
      style,
      graphTitle,
    );
  }

  const showPoints = style.showPoints === true;
  const secondaryIds = secondarySeriesIdsFor(style, table);
  const traces: Plotly.Data[] = [];
  const groupExtents: PlotGroupExtent[] = [];
  columns.forEach((column, index) => {
    const values = numericValues(column);
    if (values.length === 0) {
      return;
    }
    const color = colorAt(style.series.palette, index);
    const center = traces.length;
    const x = values.map(() => center);
    if (kind === "box") {
      traces.push(
        withSecondaryAxis(
          {
            type: "box",
            name: column.title,
            x,
            y: values,
            boxpoints: showPoints ? "all" : "outliers",
            jitter: showPoints ? 0.45 : 0,
            pointpos: 0,
            marker: {
              color,
              symbol: "circle-open",
              size: style.series.markerSize,
              opacity: style.series.markerOpacity,
            },
            line: { color, width: style.series.lineWidth * 0.75 },
            fillcolor: `${color}22`,
          },
          [column.id],
          secondaryIds,
        ),
      );
    } else {
      traces.push(
        withSecondaryAxis(
          {
            type: "violin",
            name: column.title,
            x,
            y: values,
            points: showPoints ? "all" : "outliers",
            jitter: showPoints ? 0.45 : 0,
            pointpos: 0,
            box: { visible: true },
            meanline: { visible: true },
            marker: {
              color,
              symbol: "circle-open",
              size: style.series.markerSize,
              opacity: style.series.markerOpacity,
            },
            line: { color, width: style.series.lineWidth * 0.75 },
            fillcolor: `${color}22`,
          },
          [column.id],
          secondaryIds,
        ),
      );
    }
    groupExtents.push({
      names: [column.title],
      center,
      top: Math.max(...values),
      bottom: Math.min(...values),
      mean: mean(values) ?? undefined,
      includeZero: false,
    });
  });

  if (traces.length === 0) {
    return {
      ok: false,
      error: "The selected columns contain no numeric values to plot.",
    };
  }

  const layout = baseLayout("", "Value", style, graphTitle);
  layout.boxmode = "overlay";
  // The Plotly 3 types omit violinmode even though the runtime supports it.
  Object.assign(layout, { violinmode: "overlay" });
  const centers = groupExtents.map((group) => group.center);
  layout.xaxis = {
    ...layout.xaxis,
    type: "linear",
    tickmode: "array",
    tickvals: centers,
    ticktext: groupExtents.map((group) => group.names[0] ?? ""),
  };
  if (style.xAxis.autoRange) {
    layout.xaxis.range = [-0.5, Math.max(0.5, centers.length - 0.5)];
  }
  applySecondaryAxisLayout(layout, traces, style);
  return {
    ok: true,
    model: { data: traces, layout, config: PLOT_CONFIG, groupExtents },
  };
}

/**
 * Column table with row titles: each distinct row label is an x category and
 * each value column is a box/violin series. Repeated labels are aggregated by
 * Plotly into one distribution per category and series.
 */
function buildRowLabelDistribution(
  table: SheetData,
  labelColumn: Column,
  columns: Column[],
  kind: "box" | "violin",
  style: GraphStyle,
  graphTitle: string,
): PlotModelResult {
  const rowCount = Math.max(
    labelColumn.values.length,
    ...columns.map((column) => column.values.length),
  );
  const levels = rowLabelLevels(labelColumn, rowCount);
  const levelIndex = new Map(levels.map((label, index) => [label, index]));
  const showPoints = style.showPoints === true;
  const secondaryIds = secondarySeriesIdsFor(style, table);
  const traces: Plotly.Data[] = [];
  const levelTops = levels.map(() => 0);
  const levelBottoms = levels.map(() => 0);
  const levelSums = levels.map(() => 0);
  const levelCounts = levels.map(() => 0);

  columns.forEach((column, index) => {
    const color = colorAt(style.series.palette, index);
    const x: number[] = [];
    const y: number[] = [];
    for (let row = 0; row < rowCount; row += 1) {
      const raw = column.values[row];
      if (typeof raw !== "number" || !Number.isFinite(raw)) {
        continue;
      }
      const level = levelIndex.get(rowLabelAt(labelColumn, row)) ?? 0;
      x.push(level);
      y.push(raw);
      if (levelCounts[level] === 0) {
        levelTops[level] = raw;
        levelBottoms[level] = raw;
      } else {
        levelTops[level] = Math.max(levelTops[level], raw);
        levelBottoms[level] = Math.min(levelBottoms[level], raw);
      }
      levelSums[level] += raw;
      levelCounts[level] += 1;
    }
    if (y.length === 0) {
      return;
    }
    if (kind === "box") {
      traces.push(
        withSecondaryAxis(
          {
            type: "box",
            name: column.title,
            x,
            y,
            boxpoints: showPoints ? "all" : "outliers",
            jitter: showPoints ? 0.45 : 0,
            pointpos: 0,
            marker: {
              color,
              symbol: "circle-open",
              size: style.series.markerSize,
              opacity: style.series.markerOpacity,
            },
            line: { color, width: style.series.lineWidth * 0.75 },
            fillcolor: `${color}22`,
          },
          [column.id],
          secondaryIds,
        ),
      );
    } else {
      traces.push(
        withSecondaryAxis(
          {
            type: "violin",
            name: column.title,
            x,
            y,
            points: showPoints ? "all" : "outliers",
            jitter: showPoints ? 0.45 : 0,
            pointpos: 0,
            box: { visible: true },
            meanline: { visible: true },
            marker: {
              color,
              symbol: "circle-open",
              size: style.series.markerSize,
              opacity: style.series.markerOpacity,
            },
            line: { color, width: style.series.lineWidth * 0.75 },
            fillcolor: `${color}22`,
          },
          [column.id],
          secondaryIds,
        ),
      );
    }
  });

  if (traces.length === 0) {
    return {
      ok: false,
      error: "The selected columns contain no numeric values to plot.",
    };
  }

  const groupExtents: PlotGroupExtent[] = levels.map((level, index) => ({
    names: [level],
    center: index,
    top: levelCounts[index] > 0 ? levelTops[index] : 0,
    bottom: levelCounts[index] > 0 ? levelBottoms[index] : 0,
    mean:
      levelCounts[index] > 0
        ? levelSums[index] / levelCounts[index]
        : undefined,
    includeZero: false,
  }));

  const layout = baseLayout(
    labelColumn.title,
    "Value",
    style,
    graphTitle,
  );
  layout.boxmode = "group";
  Object.assign(layout, { violinmode: "group" });
  layout.xaxis = {
    ...layout.xaxis,
    type: "linear",
    tickmode: "array",
    tickvals: levels.map((_, index) => index),
    ticktext: levels,
  };
  if (style.xAxis.autoRange) {
    layout.xaxis.range = [-0.5, Math.max(0.5, levels.length - 0.5)];
  }
  applySecondaryAxisLayout(layout, traces, style);
  return {
    ok: true,
    model: { data: traces, layout, config: PLOT_CONFIG, groupExtents },
  };
}

function buildSurvival(
  spec: GraphSpec,
  style: GraphStyle,
  graphTitle: string,
): PlotModelResult {
  const result = parseSurvival(spec.survival);
  if (result.curves.length === 0) {
    return {
      ok: false,
      error:
        "No survival output is stored for this graph. Create the graph again from the data table.",
    };
  }
  const traces: Plotly.Data[] = [];
  result.curves.forEach((curve, index) => {
    const { x, y } = finitePairs(curve.times, curve.surv);
    if (x.length === 0) {
      return;
    }
    traces.push({
      type: "scatter",
      mode: "lines",
      name: curve.name,
      x,
      y,
      line: {
        shape: "hv",
        color: colorAt(style.series.palette, index),
        width: style.series.lineWidth,
      },
    });
  });
  if (traces.length === 0) {
    return {
      ok: false,
      error: "The survival result contains no plottable time/survival pairs.",
    };
  }
  const layout = baseLayout(
    "Time",
    "Survival probability",
    style,
    graphTitle,
  );
  if (style.yAxis.autoRange) {
    // Keep the conventional KM probability bounds. Leaving autorange true
    // makes Plotly discard this range (an all-censored curve would render
    // from 0 to 2 instead of 0 to 1.05).
    layout.yaxis = {
      ...layout.yaxis,
      autorange: false,
      range: [0, 1.05],
    };
  }
  return { ok: true, model: { data: traces, layout, config: PLOT_CONFIG } };
}

/* -------------------------- significance brackets ------------------------ */

export interface PairwiseComparison {
  group1: string;
  group2: string;
  p: number;
}

export interface BracketGeometry {
  x1: number;
  x2: number;
  /** Y coordinate of the horizontal bracket line. */
  y: number;
  /** Y coordinate of the bottom of the vertical ticks. */
  tickBottom: number;
  level: number;
  label: string;
}

export interface BracketLayoutResult {
  brackets: BracketGeometry[];
  shapes: Record<string, unknown>[];
  annotations: Record<string, unknown>[];
  yMin: number;
  yMax: number;
}

export function significanceLabel(p: number): string {
  if (!Number.isFinite(p) || p < 0) {
    return "";
  }
  if (p < 0.001) {
    return "***";
  }
  if (p < 0.01) {
    return "**";
  }
  if (p < 0.05) {
    return "*";
  }
  return "ns";
}

function firstScalar(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.length > 0 ? value[0] : null;
  }
  return value;
}

function comparisonString(value: unknown): string | null {
  const scalar = firstScalar(value);
  if (typeof scalar === "string") {
    return scalar;
  }
  if (typeof scalar === "number" && Number.isFinite(scalar)) {
    return String(scalar);
  }
  return null;
}

function comparisonNumber(value: unknown): number | null {
  const scalar = firstScalar(value);
  return typeof scalar === "number" && Number.isFinite(scalar) ? scalar : null;
}

function comparisonFromRow(value: unknown): PairwiseComparison | null {
  if (!isRecord(value)) {
    return null;
  }
  let group1 = comparisonString(
    value.group1 ?? value.groupA ?? value.group_1 ?? value.a ?? value.x ?? value.i,
  );
  let group2 = comparisonString(
    value.group2 ?? value.groupB ?? value.group_2 ?? value.b ?? value.y ?? value.j,
  );
  const pair =
    value.pair ?? value.groups ?? value.comparison ?? value.names ?? value.between;
  if ((group1 === null || group2 === null) && Array.isArray(pair)) {
    group1 = group1 ?? comparisonString(pair[0]);
    group2 = group2 ?? comparisonString(pair[1]);
  }
  const p = comparisonNumber(
    value.pAdj ??
      value.p ??
      value.pValue ??
      value.p_adj ??
      value.pvalue ??
      value.padj ??
      value["p adj"] ??
      value["p.adj"],
  );
  if (group1 === null || group2 === null || p === null) {
    return null;
  }
  return { group1, group2, p };
}

function comparisonsFromArray(value: unknown[]): PairwiseComparison[] {
  const result: PairwiseComparison[] = [];
  for (const entry of value) {
    if (Array.isArray(entry)) {
      const group1 = comparisonString(entry[0]);
      const group2 = comparisonString(entry[1]);
      const p = comparisonNumber(entry[2]);
      if (group1 !== null && group2 !== null && p !== null) {
        result.push({ group1, group2, p });
      }
      continue;
    }
    const parsed = comparisonFromRow(entry);
    if (parsed !== null) {
      result.push(parsed);
    }
  }
  return result;
}

function comparisonsFromMatrix(value: unknown): PairwiseComparison[] {
  const container = isRecord(value) ? value : {};
  const labelsRaw =
    container.groups ??
    container.names ??
    container.labels ??
    container.groupNames ??
    container.levels;
  const labels = Array.isArray(labelsRaw)
    ? labelsRaw
        .map(comparisonString)
        .filter((label): label is string => label !== null)
    : [];
  const matrix =
    container.p ??
    container.pValues ??
    container.pMatrix ??
    container.matrix ??
    container.values ??
    (Array.isArray(value) ? value : null);
  if (!Array.isArray(matrix)) {
    return [];
  }
  const result: PairwiseComparison[] = [];
  for (let i = 0; i < matrix.length; i += 1) {
    const row = matrix[i];
    if (!Array.isArray(row)) {
      continue;
    }
    for (let j = i + 1; j < row.length; j += 1) {
      const p = comparisonNumber(row[j]);
      if (p === null) {
        continue;
      }
      const group1 = labels[i] ?? `Group ${i + 1}`;
      const group2 = labels[j] ?? `Group ${j + 1}`;
      result.push({ group1, group2, p });
    }
  }
  return result;
}

function isNumericMatrix(value: unknown[]): boolean {
  return (
    value.length > 0 &&
    value.every(
      (row) =>
        Array.isArray(row) &&
        row.every(
          (cell) => typeof cell === "number" && Number.isFinite(cell),
        ),
    )
  );
}

function comparisonsFromKeyedObject(
  value: Record<string, unknown>,
): PairwiseComparison[] {
  const result: PairwiseComparison[] = [];
  for (const [key, rawP] of Object.entries(value)) {
    const p = comparisonNumber(rawP);
    if (p === null) {
      continue;
    }
    const parts = key.split(/\s+vs\.?\s+|\s*-\s*|\s*\/\s*|\s*:\s*/i);
    if (parts.length === 2 && parts[0] !== "" && parts[1] !== "") {
      result.push({ group1: parts[0], group2: parts[1], p });
    }
  }
  return result;
}

/**
 * Defensive extraction of pairwise p-values from a Results payload.
 * Supports Tukey rows, t-test pairs, and t-test matrices.
 */
export function parsePairwiseComparisons(
  output: unknown,
  method: string,
): PairwiseComparison[] {
  if (!isRecord(output)) {
    return [];
  }
  const candidateKeys = [
    "pairwise",
    "comparisons",
    "ttestMatrix",
    "ttests",
    "pairs",
    "tukey",
    "posthoc",
    "matrix",
  ];
  for (const key of candidateKeys) {
    const candidate = output[key];
    if (Array.isArray(candidate)) {
      if (isNumericMatrix(candidate)) {
        const matrix = comparisonsFromMatrix({ ...output, p: candidate });
        if (matrix.length > 0) {
          return matrix;
        }
        continue;
      }
      const parsed = comparisonsFromArray(candidate);
      if (parsed.length > 0) {
        return parsed;
      }
      const matrix = comparisonsFromMatrix(candidate);
      if (matrix.length > 0) {
        return matrix;
      }
    } else if (isRecord(candidate)) {
      const matrix = comparisonsFromMatrix(candidate);
      if (matrix.length > 0) {
        return matrix;
      }
      const rows = columnarRows(candidate);
      if (rows !== null) {
        const parsed = comparisonsFromArray(rows);
        if (parsed.length > 0) {
          return parsed;
        }
      }
      const keyed = comparisonsFromKeyedObject(candidate);
      if (keyed.length > 0) {
        return keyed;
      }
    }
  }

  if (
    method === "ttestUnpaired" ||
    method === "ttestPaired" ||
    method === "wilcoxonRankSum"
  ) {
    const p = comparisonNumber(output.p);
    if (p !== null) {
      return [{ group1: "", group2: "", p }];
    }
  }
  return [];
}

function findGroupIndex(groups: PlotGroupExtent[], name: string): number {
  const wanted = name.trim().toLowerCase();
  if (wanted === "") {
    return -1;
  }
  return groups.findIndex((group) =>
    group.names.some((candidate) => candidate.trim().toLowerCase() === wanted),
  );
}

function closestGroupIndex(
  groups: PlotGroupExtent[],
  targetMean: number,
): number {
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  groups.forEach((group, index) => {
    if (group.mean === undefined || !Number.isFinite(group.mean)) {
      return;
    }
    const distance = Math.abs(group.mean - targetMean);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}

function meanOfUnknown(value: unknown): number | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const numbers = value.filter(
    (entry): entry is number =>
      typeof entry === "number" && Number.isFinite(entry),
  );
  return mean(numbers);
}

/**
 * Resolve t-test results whose payload only carries one p-value. The
 * analysis params hold the two value vectors, so match their means to the
 * plotted groups; with exactly two groups this is unambiguous.
 */
function resolveUnnamedComparisons(
  comparisons: PairwiseComparison[],
  result: SheetResults,
  groups: PlotGroupExtent[],
): PairwiseComparison[] {
  if (!comparisons.some((entry) => entry.group1 === "" && entry.group2 === "")) {
    return comparisons;
  }
  const params = isRecord(result.analysis.params) ? result.analysis.params : {};
  const aMean = meanOfUnknown(params.a);
  const bMean = meanOfUnknown(params.b);
  return comparisons.map((entry) => {
    if (entry.group1 !== "" || entry.group2 !== "") {
      return entry;
    }
    if (aMean !== null && bMean !== null) {
      const i = closestGroupIndex(groups, aMean);
      const j = closestGroupIndex(groups, bMean);
      if (i >= 0 && j >= 0 && i !== j) {
        return {
          ...entry,
          group1: groups[i].names[0] ?? "",
          group2: groups[j].names[0] ?? "",
        };
      }
    }
    if (groups.length === 2) {
      return {
        ...entry,
        group1: groups[0].names[0] ?? "",
        group2: groups[1].names[0] ?? "",
      };
    }
    return entry;
  });
}

/**
 * Place significance brackets above group extents with overlap-aware level
 * stacking. Exported for unit tests.
 */
export function computeBracketLayout(
  groups: PlotGroupExtent[],
  comparisons: PairwiseComparison[],
  options: { showNs: boolean; logScale: boolean; fontSize?: number },
): BracketLayoutResult {
  const empty: BracketLayoutResult = {
    brackets: [],
    shapes: [],
    annotations: [],
    yMin: 0,
    yMax: 1,
  };
  if (groups.length === 0 || comparisons.length === 0) {
    return empty;
  }

  const resolved: {
    x1: number;
    x2: number;
    p: number;
    label: string;
  }[] = [];
  for (const comparison of comparisons) {
    const i = findGroupIndex(groups, comparison.group1);
    const j = findGroupIndex(groups, comparison.group2);
    if (i < 0 || j < 0 || i === j) {
      continue;
    }
    const label = significanceLabel(comparison.p);
    if (label === "" || (label === "ns" && !options.showNs)) {
      continue;
    }
    const first = groups[i].center;
    const second = groups[j].center;
    resolved.push({
      x1: Math.min(first, second),
      x2: Math.max(first, second),
      p: comparison.p,
      label,
    });
  }
  if (resolved.length === 0) {
    return empty;
  }

  resolved.sort(
    (a, b) => a.x2 - a.x1 - (b.x2 - b.x1) || a.x1 - b.x1 || a.p - b.p,
  );

  const levels: { start: number; end: number }[][] = [];
  const placed = resolved.map((entry) => {
    let level = 0;
    for (;;) {
      const occupied = levels[level] ?? [];
      const overlaps = occupied.some(
        (interval) =>
          !(entry.x2 < interval.start - 0.05 || entry.x1 > interval.end + 0.05),
      );
      if (!overlaps) {
        break;
      }
      level += 1;
    }
    if (levels[level] === undefined) {
      levels[level] = [];
    }
    levels[level].push({ start: entry.x1, end: entry.x2 });
    return { ...entry, level };
  });

  const globalTop = Math.max(...groups.map((group) => group.top));
  let globalBottom = Math.min(...groups.map((group) => group.bottom));
  if (groups.some((group) => group.includeZero) && globalBottom > 0) {
    globalBottom = 0;
  }

  const fontSize = options.fontSize ?? 12;
  const brackets: BracketGeometry[] = [];
  const shapes: Record<string, unknown>[] = [];
  const annotations: Record<string, unknown>[] = [];
  let yMin = globalBottom;
  let yMax = globalTop;

  if (options.logScale) {
    const positiveBottoms = groups
      .map((group) => group.bottom)
      .filter((value) => value > 0);
    const positiveTop = Math.max(
      ...groups.map((group) => group.top).filter((value) => value > 0),
      Number.MIN_VALUE,
    );
    yMin =
      positiveBottoms.length > 0
        ? Math.min(...positiveBottoms)
        : positiveTop / 10;
    const base = positiveTop;
    for (const entry of placed) {
      const y = base * Math.pow(1.3, entry.level + 1);
      const tickBottom = y / 1.08;
      brackets.push({
        x1: entry.x1,
        x2: entry.x2,
        y,
        tickBottom,
        level: entry.level,
        label: entry.label,
      });
      yMax = Math.max(yMax, y * 1.15);
    }
  } else {
    const span = globalTop - globalBottom || Math.abs(globalTop) || 1;
    const step = span * 0.09;
    for (const entry of placed) {
      const spanned = groups.filter(
        (group) => group.center >= entry.x1 && group.center <= entry.x2,
      );
      const base =
        spanned.length > 0
          ? Math.max(...spanned.map((group) => group.top))
          : globalTop;
      const y = base + step * (entry.level + 1);
      const tickBottom = y - step * 0.35;
      brackets.push({
        x1: entry.x1,
        x2: entry.x2,
        y,
        tickBottom,
        level: entry.level,
        label: entry.label,
      });
      yMax = Math.max(yMax, y + step * 0.65);
    }
    yMin =
      groups.some((group) => group.includeZero) && globalBottom === 0
        ? 0
        : globalBottom - (globalTop - globalBottom || 1) * 0.03;
  }

  for (const bracket of brackets) {
    shapes.push({
      type: "path",
      path: `M ${bracket.x1},${bracket.tickBottom} L ${bracket.x1},${bracket.y} L ${bracket.x2},${bracket.y} L ${bracket.x2},${bracket.tickBottom}`,
      xref: "x",
      yref: "y",
      line: { color: "#1f2430", width: 1.2 },
      fillcolor: "rgba(0,0,0,0)",
      layer: "above",
    });
    annotations.push({
      x: (bracket.x1 + bracket.x2) / 2,
      y: bracket.y,
      xref: "x",
      yref: "y",
      text: bracket.label,
      showarrow: false,
      xanchor: "center",
      yanchor: "bottom",
      font: { size: Math.max(10, fontSize), color: "#1f2430" },
      captureevents: false,
    });
  }

  return { brackets, shapes, annotations, yMin, yMax };
}

function applySignificance(
  model: PlotModel,
  spec: GraphSpec,
  project: Project,
  style: GraphStyle,
): void {
  if (!style.significance.show) {
    return;
  }
  const groups = model.groupExtents;
  if (groups === undefined || groups.length === 0) {
    return;
  }
  const result = linkedResult(spec, project);
  if (result === null) {
    return;
  }
  const comparisons = resolveUnnamedComparisons(
    parsePairwiseComparisons(result.output, result.analysis.method),
    result,
    groups,
  );
  if (comparisons.length === 0) {
    return;
  }
  const logScale = style.yAxis.scale !== "linear";
  const bracketLayout = computeBracketLayout(groups, comparisons, {
    showNs: style.significance.showNs,
    logScale,
    fontSize: style.font.baseSize,
  });
  if (bracketLayout.brackets.length === 0) {
    return;
  }

  model.layout.shapes = [
    ...((model.layout.shapes as Record<string, unknown>[] | undefined) ?? []),
    ...bracketLayout.shapes,
  ] as Plotly.Layout["shapes"];
  model.layout.annotations = [
    ...((model.layout.annotations as Record<string, unknown>[] | undefined) ??
      []),
    ...bracketLayout.annotations,
  ] as Plotly.Layout["annotations"];

  if (style.yAxis.autoRange) {
    if (logScale) {
      const low = Math.max(bracketLayout.yMin, Number.MIN_VALUE);
      const high = Math.max(bracketLayout.yMax, low * 10);
      model.layout.yaxis = {
        ...model.layout.yaxis,
        autorange: false,
        range: [Math.log10(low), Math.log10(high)],
      };
    } else {
      model.layout.yaxis = {
        ...model.layout.yaxis,
        autorange: false,
        range: [bracketLayout.yMin, bracketLayout.yMax],
      };
    }
  }
}

/* ----------------------------- annotations ------------------------------ */

export const DEFAULT_ANNOTATION_COLOR = "#1f2430";

export interface AnnotationPrimitives {
  /** Text labels for `layout.annotations`. */
  annotations: Record<string, unknown>[];
  /** Lines/arrows/rectangles for `layout.shapes`. */
  shapes: Record<string, unknown>[];
}

function isFiniteCoordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function annotationRefs(axis: GraphAnnotationAxis | undefined): {
  xref: "x" | "paper";
  yref: "y" | "paper";
} {
  return axis === "paper"
    ? { xref: "paper", yref: "paper" }
    : { xref: "x", yref: "y" };
}

function annotationColor(annotation: GraphAnnotation): string {
  return typeof annotation.color === "string" &&
    annotation.color.trim() !== ""
    ? annotation.color
    : DEFAULT_ANNOTATION_COLOR;
}

function annotationSize(annotation: GraphAnnotation): number | undefined {
  return isFiniteCoordinate(annotation.size) && annotation.size > 0
    ? annotation.size
    : undefined;
}

/**
 * Convert persisted graph annotations into Plotly layout primitives.
 *
 * Defensive by design: entries with non-finite anchor coordinates are
 * skipped, line/arrow entries without a finite end point are skipped, and
 * unknown `kind` values are ignored. This keeps a malformed annotation from
 * breaking the whole graph.
 */
export function buildAnnotationPrimitives(
  annotations: readonly GraphAnnotation[] | undefined,
): AnnotationPrimitives {
  const result: AnnotationPrimitives = { annotations: [], shapes: [] };
  if (!Array.isArray(annotations)) {
    return result;
  }

  for (const annotation of annotations) {
    if (annotation === null || typeof annotation !== "object") {
      continue;
    }
    if (
      !isFiniteCoordinate(annotation.x) ||
      !isFiniteCoordinate(annotation.y)
    ) {
      continue;
    }

    const refs = annotationRefs(annotation.axis);
    const color = annotationColor(annotation);
    const size = annotationSize(annotation);

    switch (annotation.kind) {
      case "text": {
        const text =
          typeof annotation.text === "string" ? annotation.text : "";
        result.annotations.push({
          x: annotation.x,
          y: annotation.y,
          ...refs,
          text,
          showarrow: false,
          xanchor: "center",
          yanchor: "middle",
          font: {
            color,
            ...(size !== undefined ? { size } : {}),
          },
          captureevents: false,
        });
        break;
      }
      case "line":
      case "arrow": {
        if (
          !isFiniteCoordinate(annotation.x2) ||
          !isFiniteCoordinate(annotation.y2)
        ) {
          continue;
        }
        const shape: Record<string, unknown> = {
          type: "line",
          x0: annotation.x,
          y0: annotation.y,
          x1: annotation.x2,
          y1: annotation.y2,
          ...refs,
          line: {
            color,
            ...(size !== undefined ? { width: size } : {}),
          },
          layer: "above",
        };
        if (annotation.kind === "arrow") {
          // Plotly's shape schema has no arrowhead attribute; keep the
          // semantic marker on the shape (harmless if ignored). The
          // annotation is still a line from (x, y) to (x2, y2).
          shape.arrowhead = 2;
          shape.arrowsize = 1;
          shape.arrowwidth = size ?? 1;
        }
        result.shapes.push(shape);
        break;
      }
      case "rect": {
        const side = size ?? (annotation.axis === "paper" ? 0.1 : 1);
        const x1 = isFiniteCoordinate(annotation.x2)
          ? annotation.x2
          : annotation.x + side;
        const y1 = isFiniteCoordinate(annotation.y2)
          ? annotation.y2
          : annotation.y + side;
        result.shapes.push({
          type: "rect",
          x0: annotation.x,
          y0: annotation.y,
          x1,
          y1,
          ...refs,
          line: {
            color,
            ...(size !== undefined ? { width: Math.max(1, size) } : {}),
          },
          fillcolor: "rgba(0,0,0,0)",
          layer: "above",
        });
        break;
      }
      default:
        // Unknown/malformed kind: ignore rather than failing the graph.
        break;
    }
  }
  return result;
}

/** Append a graph spec's annotations to an already-built plot model. */
export function applyAnnotations(model: PlotModel, spec: GraphSpec): void {
  const primitives = buildAnnotationPrimitives(spec.annotations);
  if (primitives.annotations.length > 0) {
    model.layout.annotations = [
      ...((model.layout.annotations as
        | Record<string, unknown>[]
        | undefined) ?? []),
      ...primitives.annotations,
    ] as Plotly.Layout["annotations"];
  }
  if (primitives.shapes.length > 0) {
    model.layout.shapes = [
      ...((model.layout.shapes as Record<string, unknown>[] | undefined) ??
        []),
      ...primitives.shapes,
    ] as Plotly.Layout["shapes"];
  }
}

export function withAnnotations(
  spec: GraphSpec,
  annotations: GraphAnnotation[],
): GraphSpec {
  return { ...spec, annotations };
}

/* -------------------------------- entrypoint ----------------------------- */

export function buildPlotModel(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
  graphTitle = "",
): PlotModelResult {
  const style = resolveGraphStyle(spec);
  let result: PlotModelResult;
  switch (spec.graphType) {
    case "scatter":
      result = buildScatter(spec, table, project, "markers", style, graphTitle);
      break;
    case "line":
      result = buildScatter(
        spec,
        table,
        project,
        "lines+markers",
        style,
        graphTitle,
      );
      break;
    case "bar":
      result = buildBar(spec, table, project, style, graphTitle);
      break;
    case "groupedBar":
      result = buildGroupedBar(spec, table, project, style, graphTitle);
      break;
    case "paired":
      result = buildPaired(spec, table, project, style, graphTitle);
      break;
    case "box":
      result = buildDistribution(spec, table, "box", style, graphTitle);
      break;
    case "violin":
      result = buildDistribution(spec, table, "violin", style, graphTitle);
      break;
    case "survival":
      result = buildSurvival(spec, style, graphTitle);
      break;
    default:
      return { ok: false, error: "Unsupported graph type." };
  }
  if (!result.ok) {
    return result;
  }
  const logAxisError = validateLogAxes(result.model);
  if (logAxisError !== null) {
    return { ok: false, error: logAxisError };
  }
  applySignificance(result.model, spec, project, style);
  applyAnnotations(result.model, spec);
  return result;
}