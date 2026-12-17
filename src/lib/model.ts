/** darkn document model (mirrors src-tauri/src/document.rs). */

export type TableKind = "xy" | "column" | "multiVariable";
export type ColumnKind = "x" | "y" | "label";
export type Cell = number | string | null;

/** Live transform stored on a derived column (see `Column.derivedFrom`). */
export type DerivedTransform = "log10" | "ln" | "zscore" | "percentOfMax";

/**
 * Live link from a derived column to its source column. The derived values
 * remain stored in `values` for compatibility, but are recomputed whenever
 * the source column changes.
 */
export interface DerivedFrom {
  columnId: string;
  transform: DerivedTransform;
}

export interface Column {
  id: string;
  title: string;
  kind: ColumnKind;
  values: Cell[];
  /** Present when this column is a live-linked transform of another column. */
  derivedFrom?: DerivedFrom;
}

export interface SheetData {
  type: "Data";
  id: string;
  title: string;
  tableKind: TableKind;
  columns: Column[];
}

export interface AnalysisSelectionSnapshot {
  primary: string | null;
  secondary: string | null;
  tertiary: string | null;
  many: string[];
  time: string | null;
  status: string | null;
  group: string | null;
  /** Subject/block column for repeated-measures and mixed models. */
  subject?: string | null;
}

export type NlregModelSnapshot =
  | "fourPL"
  | "exponentialDecay"
  | "oneSiteBinding"
  | "quadratic"
  | "gaussian"
  | "twoPhaseDecay"
  | "twoSiteBinding"
  | "allostericSigmoid"
  | "custom";

export type PAdjSnapshot =
  | "default"
  | "tukey"
  | "bh"
  | "holm"
  | "bonferroni"
  | "none";

export interface AnalysisOptionsSnapshot {
  ciWidth: number;
  welch: boolean;
  tails: number;
  mu: number;
  correlationMethod: "pearson" | "spearman";
  nlregModel: "fourPL" | "exponentialDecay" | "oneSiteBinding";
  /** Additive options; absent in documents written by older versions. */
  nlregModelExtended?: NlregModelSnapshot;
  pAdj?: PAdjSnapshot;
  exact?: boolean;
  q?: number;
  interaction?: boolean;
  /** Custom nonlinear-fit equation (nlregModelExtended === "custom"). */
  customEquationId?: string;
  customEquation?: string;
  customStarts?: Record<string, number>;
}

/**
 * How an analysis was bound to its source table. Keeping the selected column
 * ids (rather than only the R parameter values) lets results be recomputed
 * after the underlying data changes.
 */
export interface AnalysisSourceSnapshot {
  selection: AnalysisSelectionSnapshot;
  options: AnalysisOptionsSnapshot;
  /** Hash of the source Data sheet when the visible output was produced. */
  dataHash?: string;
}

export interface AnalysisSpec {
  method: string;
  tableId: string;
  params: unknown;
  /** Present for results created by the live document model. */
  source?: AnalysisSourceSnapshot | null;
}

export interface SheetResults {
  type: "Results";
  id: string;
  title: string;
  analysis: AnalysisSpec;
  output: unknown;
}

export type GraphType =
  | "scatter"
  | "line"
  | "bar"
  | "box"
  | "violin"
  | "survival"
  | "groupedBar"
  | "paired";

export type AxisScale = "linear" | "log10" | "log2";
export type ErrorBarSource = "none" | "results" | "column";
export type ErrorBarMode = "sd" | "sem" | "ci95";
export type LegendPosition = "top" | "right" | "bottom" | "inside";
export type GraphBackground = "white" | "transparent" | "lightGray";
export type PaletteId = "colorblind" | "grayscale" | "classic";
export type FontFamilyId = "helvetica" | "arial" | "times" | "georgia";
export type PairedMode = "columns" | "label";

export interface AxisStyle {
  /** Empty string falls back to the column-derived title. */
  title: string;
  autoRange: boolean;
  min: number | null;
  max: number | null;
  scale: AxisScale;
  /** Linear: data units. Log10: exponent step. Log2: powers of two. */
  tickInterval: number | null;
  tickFontSize: number;
  minorTicks: boolean;
  showLine: boolean;
  showGrid: boolean;
}

export interface FontStyle {
  family: FontFamilyId;
  baseSize: number;
  titleSize: number;
}

export interface SeriesStyle {
  palette: PaletteId;
  markerSize: number;
  markerOpacity: number;
  lineWidth: number;
  barGap: number;
}

export interface ErrorBarStyle {
  source: ErrorBarSource;
  /** Which statistic to draw when source is a linked Results sheet. */
  mode: ErrorBarMode;
}

export interface LegendStyle {
  show: boolean;
  position: LegendPosition;
  fontSize: number;
}

export interface TitleStyle {
  show: boolean;
  /** Empty string falls back to the sheet title. */
  text: string;
  subtitle: string;
}

export interface SignificanceStyle {
  show: boolean;
  showNs: boolean;
}

/**
 * Publication-style settings stored on a graph spec. Optional on disk so
 * graphs saved before style support keep loading; resolveGraphStyle() in
 * graphs.ts merges this with defaults.
 */
export interface GraphStyle {
  xAxis: AxisStyle;
  yAxis: AxisStyle;
  font: FontStyle;
  series: SeriesStyle;
  errorBars: ErrorBarStyle;
  legend: LegendStyle;
  title: TitleStyle;
  background: GraphBackground;
  significance: SignificanceStyle;
}

export type GraphAnnotationKind = "text" | "line" | "arrow" | "rect";
export type GraphAnnotationAxis = "xy" | "paper";

/**
 * A user-placed text label or shape stored on a graph spec. `x`/`y` are the
 * anchor (or first corner for shapes); line/arrow use `x2`/`y2` as the end
 * point. `axis: "paper"` interprets coordinates as 0..1 plot fractions.
 */
export interface GraphAnnotation {
  kind: GraphAnnotationKind;
  x: number;
  y: number;
  /** End point for line/arrow; optional second corner for rect. */
  x2?: number;
  y2?: number;
  text?: string;
  color?: string;
  /** Text size in px, line width, or rectangle side length. */
  size?: number;
  axis?: GraphAnnotationAxis;
}

export interface GraphSpec {
  graphType: GraphType;
  /** X axis column for scatter/line. */
  xColumnId: string | null;
  /** Value columns (Y for xy, groups for column tables). */
  yColumnIds: string[];
  /** Survival mapping. */
  timeColumnId: string | null;
  statusColumnId: string | null;
  groupColumnId: string | null;
  /** Results sheet supplying error bars / significance brackets. */
  linkedResultId: string | null;
  /** Cached survival output so the graph is self-contained. */
  survival: unknown;
  /** Optional publication styling; absent in graphs saved by older versions. */
  style?: GraphStyle;
  /** Paired plot mapping: two Y columns, or one Y split by a 2-level label. */
  pairedMode?: PairedMode;
  /** User-placed text labels and shapes; absent in older documents. */
  annotations?: GraphAnnotation[];
}

export interface SheetGraph {
  type: "Graph";
  id: string;
  title: string;
  tableId: string;
  spec: GraphSpec;
}

/** One position in a multi-panel figure layout. Null leaves the cell empty. */
export interface LayoutCell {
  graphId: string | null;
}

/**
 * A publication-figure sheet: a rows × cols grid of Graph sheet references.
 * Cells are stored row-major (left-to-right, top-to-bottom) and may be empty.
 */
export interface SheetLayout {
  type: "Layout";
  id: string;
  title: string;
  cells: LayoutCell[];
  rows: number;
  cols: number;
}

export type Sheet = SheetData | SheetResults | SheetGraph | SheetLayout;

/** Layout grids are intentionally small: at most six panels per figure. */
export const MAX_LAYOUT_CELLS = 6;

/**
 * A reusable custom nonlinear-fit equation. `equation` is a formula in `x`
 * (for example `Vmax * x / (Km + x)`); every identifier other than `x` is a
 * fitted parameter. Equations live at project level so they can be reused
 * across tables and analyses.
 */
export interface EquationDef {
  id: string;
  name: string;
  equation: string;
  /** ISO timestamp of the most recent save. */
  createdAt: string;
}

export interface Project {
  version: number;
  id: string;
  name: string;
  created_at: string;
  sheets: Sheet[];
  /** Custom nonlinear-fit equations; absent in documents from older versions. */
  equations?: EquationDef[];
}

export const TABLE_KIND_LABELS: Record<TableKind, string> = {
  xy: "XY",
  column: "Column",
  multiVariable: "Multi-variable",
};

export const GRAPH_TYPE_LABELS: Record<GraphType, string> = {
  scatter: "Scatter",
  line: "Line",
  bar: "Bar",
  box: "Box",
  violin: "Violin",
  survival: "Survival",
  groupedBar: "Grouped bar",
  paired: "Before/after paired",
};

export function createId(): string {
  return crypto.randomUUID();
}

export function createColumn(
  kind: ColumnKind,
  title: string,
  values: Cell[] = [],
): Column {
  return { id: createId(), title, kind, values };
}

export function createDataTable(tableKind: TableKind, index: number): SheetData {
  const title = `Table ${index}`;
  switch (tableKind) {
    case "xy":
      return {
        type: "Data",
        id: createId(),
        title,
        tableKind,
        columns: [
          createColumn("x", "X"),
          createColumn("y", "Y1"),
        ],
      };
    case "column":
      return {
        type: "Data",
        id: createId(),
        title,
        tableKind,
        columns: [createColumn("y", "Group 1")],
      };
    case "multiVariable":
      return {
        type: "Data",
        id: createId(),
        title,
        tableKind,
        columns: [
          createColumn("y", "Variable 1"),
          createColumn("y", "Variable 2"),
        ],
      };
  }
}

export function createProject(name: string): Project {
  return {
    version: 1,
    id: createId(),
    name,
    created_at: new Date().toISOString(),
    sheets: [createDataTable("column", 1)],
  };
}

export function createEmptyGraphSpec(graphType: GraphType): GraphSpec {
  return {
    graphType,
    xColumnId: null,
    yColumnIds: [],
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: null,
    linkedResultId: null,
    survival: null,
  };
}

export function isValidLayoutGrid(rows: number, cols: number): boolean {
  return (
    Number.isInteger(rows) &&
    Number.isInteger(cols) &&
    rows >= 1 &&
    cols >= 1 &&
    rows * cols <= MAX_LAYOUT_CELLS
  );
}

export function createLayoutCells(rows: number, cols: number): LayoutCell[] {
  return Array.from({ length: rows * cols }, () => ({ graphId: null }));
}

/**
 * Resize a layout while keeping assignments at the same row/column. New
 * positions are empty; positions outside the new grid are dropped.
 */
export function resizeLayoutCells(
  cells: readonly LayoutCell[],
  oldRows: number,
  oldCols: number,
  rows: number,
  cols: number,
): LayoutCell[] {
  const next = createLayoutCells(rows, cols);
  const copyRows = Math.min(oldRows, rows);
  const copyCols = Math.min(oldCols, cols);
  for (let row = 0; row < copyRows; row += 1) {
    for (let col = 0; col < copyCols; col += 1) {
      const source = cells[row * oldCols + col];
      if (source !== undefined) {
        next[row * cols + col] = { graphId: source.graphId };
      }
    }
  }
  return next;
}

export function createLayoutSheet(
  rows: number,
  cols: number,
  index: number,
): SheetLayout {
  return {
    type: "Layout",
    id: createId(),
    title: `Layout ${index}`,
    cells: createLayoutCells(rows, cols),
    rows,
    cols,
  };
}

/** Coerce arbitrary persisted/user input into a valid ≤6-cell grid. */
export function normalizeLayoutGrid(
  rows: number,
  cols: number,
): { rows: number; cols: number } {
  let nextRows = Number.isFinite(rows) ? Math.trunc(rows) : 1;
  let nextCols = Number.isFinite(cols) ? Math.trunc(cols) : 1;
  nextRows = Math.min(MAX_LAYOUT_CELLS, Math.max(1, nextRows));
  nextCols = Math.min(MAX_LAYOUT_CELLS, Math.max(1, nextCols));
  while (nextRows * nextCols > MAX_LAYOUT_CELLS) {
    if (nextCols >= nextRows && nextCols > 1) {
      nextCols -= 1;
    } else if (nextRows > 1) {
      nextRows -= 1;
    } else {
      break;
    }
  }
  return { rows: nextRows, cols: nextCols };
}

export function rowCount(sheet: SheetData): number {
  return sheet.columns.reduce(
    (max, column) => Math.max(max, column.values.length),
    0,
  );
}

/** Finite numeric values in a column, skipping blanks and labels. */
export function numericValues(column: Column): number[] {
  const result: number[] = [];
  for (const cell of column.values) {
    if (typeof cell === "number" && Number.isFinite(cell)) {
      result.push(cell);
    }
  }
  return result;
}

export function findColumn(
  sheet: SheetData,
  columnId: string | null,
): Column | undefined {
  if (columnId === null) {
    return undefined;
  }
  return sheet.columns.find((column) => column.id === columnId);
}

export function dataSheets(project: Project): SheetData[] {
  return project.sheets.filter(
    (sheet): sheet is SheetData => sheet.type === "Data",
  );
}

export function resultsSheets(project: Project): SheetResults[] {
  return project.sheets.filter(
    (sheet): sheet is SheetResults => sheet.type === "Results",
  );
}

export function graphSheets(project: Project): SheetGraph[] {
  return project.sheets.filter(
    (sheet): sheet is SheetGraph => sheet.type === "Graph",
  );
}

export function layoutSheets(project: Project): SheetLayout[] {
  return project.sheets.filter(
    (sheet): sheet is SheetLayout => sheet.type === "Layout",
  );
}