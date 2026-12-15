/** darkn document model (mirrors src-tauri/src/document.rs). */

export type TableKind = "xy" | "column" | "multiVariable";
export type ColumnKind = "x" | "y" | "label";
export type Cell = number | string | null;

export interface Column {
  id: string;
  title: string;
  kind: ColumnKind;
  values: Cell[];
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
  | "twoPhaseDecay";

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
}

export interface SheetGraph {
  type: "Graph";
  id: string;
  title: string;
  tableId: string;
  spec: GraphSpec;
}

export type Sheet = SheetData | SheetResults | SheetGraph;

export interface Project {
  version: number;
  id: string;
  name: string;
  created_at: string;
  sheets: Sheet[];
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