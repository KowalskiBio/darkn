/**
 * Conversion between the UI document model and the JSON shape expected by
 * the Rust `document.rs` serde model.
 *
 * Rust uses `kind` for the table kind and snake_case (`table_id`) for
 * references. Keeping that mapping here means the rest of the frontend can
 * use the cleaner camelCase model.
 */

import { invoke } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import { normalizeAnalysisSource } from "../state/refresh";
import {
  createColumn,
  createEmptyGraphSpec,
  createId,
  normalizeLayoutGrid,
  rowCount,
  type AnalysisSourceSnapshot,
  type Cell,
  type Column,
  type ColumnKind,
  type GraphSpec,
  type GraphType,
  type LayoutCell,
  type Project,
  type Sheet,
  type SheetData,
  type SheetGraph,
  type SheetLayout,
  type SheetResults,
  type TableKind,
} from "./model";
import { resolveGraphStyle } from "./graphs";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  if (value === null || value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseCell(value: unknown): Cell {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? "TRUE" : "FALSE";
  }
  return null;
}

function parseTableKind(value: unknown): TableKind {
  switch (value) {
    case "xy":
    case "column":
    case "multiVariable":
      return value;
    default:
      return "column";
  }
}

function parseColumnKind(value: unknown): ColumnKind {
  switch (value) {
    case "x":
    case "y":
    case "label":
      return value;
    default:
      return "y";
  }
}

function parseColumn(value: unknown): Column {
  const record = isRecord(value) ? value : {};
  const values = asArray(record.values).map(parseCell);
  return {
    id: asString(record.id) ?? createId(),
    title: asString(record.title) ?? "Column",
    kind: parseColumnKind(record.kind),
    values,
  };
}

function deriveRows(columns: Column[]): Cell[][] {
  const rows: Cell[][] = [];
  const count = columns.reduce(
    (max, column) => Math.max(max, column.values.length),
    0,
  );
  for (let rowIndex = 0; rowIndex < count; rowIndex += 1) {
    rows.push(columns.map((column) => column.values[rowIndex] ?? null));
  }
  return rows;
}

function parseDataSheet(record: Record<string, unknown>): SheetData {
  const id = asString(record.id) ?? createId();
  const title = asString(record.title) ?? "Table";
  const tableKind = parseTableKind(record.tableKind ?? record.kind);

  const rawColumns = asArray(record.columns);
  const rowValues = asArray(record.rows).map((row) => asArray(row).map(parseCell));

  // Older/other writers may store only the row matrix, or omit `values` for
  // individual columns. Columns that carry an explicit (possibly empty)
  // values array are authoritative: re-filling them from `rows` would make
  // the persisted table differ from the one that was saved, which the
  // refresh data-hash logic would read as "stale".
  let columns = rawColumns.map((raw, columnIndex) => {
    const column = parseColumn(raw);
    const hasExplicitValues = isRecord(raw) && Array.isArray(raw.values);
    if (rowValues.length > 0 && !hasExplicitValues) {
      return {
        ...column,
        values: rowValues.map((row) => row[columnIndex] ?? null),
      };
    }
    return column;
  });

  if (columns.length === 0 && rowValues.length > 0) {
    const width = rowValues.reduce((max, row) => Math.max(max, row.length), 0);
    columns = Array.from({ length: width }, (_, index) =>
      createColumn(tableKind === "xy" && index === 0 ? "x" : "y", `Column ${index + 1}`),
    ).map((column, index) => ({
      ...column,
      values: rowValues.map((row) => row[index] ?? null),
    }));
  }

  return { type: "Data", id, title, tableKind, columns };
}

function parseResultsSheet(record: Record<string, unknown>): SheetResults {
  const analysisRecord = isRecord(record.analysis) ? record.analysis : {};
  return {
    type: "Results",
    id: asString(record.id) ?? createId(),
    title: asString(record.title) ?? "Results",
    analysis: {
      method: asString(analysisRecord.method) ?? "unknown",
      tableId:
        asString(analysisRecord.tableId) ??
        asString(analysisRecord.table_id) ??
        "",
      params: analysisRecord.params ?? null,
      source: normalizeAnalysisSource(analysisRecord.source),
    },
    output: record.output ?? null,
  };
}

function parseGraphType(value: unknown): GraphType {
  switch (value) {
    case "scatter":
    case "line":
    case "bar":
    case "box":
    case "violin":
    case "survival":
    case "groupedBar":
    case "paired":
      return value;
    default:
      return "scatter";
  }
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function parseGraphSpec(value: unknown): GraphSpec {
  const fallback = createEmptyGraphSpec("scatter");
  if (!isRecord(value)) {
    return fallback;
  }
  const yColumnIds = asArray(value.yColumnIds).filter(
    (entry): entry is string => typeof entry === "string",
  );
  const pairedMode =
    value.pairedMode === "columns" || value.pairedMode === "label"
      ? value.pairedMode
      : undefined;
  const linkedResultId = optionalString(value.linkedResultId);
  const style =
    value.style === undefined
      ? undefined
      : resolveGraphStyle({
          ...fallback,
          linkedResultId,
          style: value.style as GraphSpec["style"],
        });
  return {
    graphType: parseGraphType(value.graphType),
    xColumnId: optionalString(value.xColumnId),
    yColumnIds,
    timeColumnId: optionalString(value.timeColumnId),
    statusColumnId: optionalString(value.statusColumnId),
    groupColumnId: optionalString(value.groupColumnId),
    linkedResultId,
    survival: value.survival ?? null,
    ...(style !== undefined ? { style } : {}),
    ...(pairedMode !== undefined ? { pairedMode } : {}),
  };
}

function parseGraphSheet(record: Record<string, unknown>): SheetGraph {
  return {
    type: "Graph",
    id: asString(record.id) ?? createId(),
    title: asString(record.title) ?? "Graph",
    tableId:
      asString(record.tableId) ?? asString(record.table_id) ?? "",
    spec: parseGraphSpec(record.spec),
  };
}

function parseLayoutCell(value: unknown): LayoutCell {
  if (!isRecord(value)) {
    return { graphId: null };
  }
  return {
    graphId:
      asString(value.graphId) ?? asString(value.graph_id) ?? null,
  };
}

function parseLayoutSheet(record: Record<string, unknown>): SheetLayout {
  const grid = normalizeLayoutGrid(
    asNumber(record.rows) ?? 1,
    asNumber(record.cols) ?? 1,
  );
  const storedCells = asArray(record.cells);
  const cells = Array.from({ length: grid.rows * grid.cols }, (_, index) =>
    parseLayoutCell(storedCells[index]),
  );
  return {
    type: "Layout",
    id: asString(record.id) ?? createId(),
    title: asString(record.title) ?? "Layout",
    rows: grid.rows,
    cols: grid.cols,
    cells,
  };
}

function parseSheet(value: unknown): Sheet | null {
  if (!isRecord(value)) {
    return null;
  }
  switch (value.type) {
    case "Data":
      return parseDataSheet(value);
    case "Results":
      return parseResultsSheet(value);
    case "Graph":
      return parseGraphSheet(value);
    case "Layout":
      return parseLayoutSheet(value);
    default:
      return null;
  }
}

export function parseProject(value: unknown): Project {
  if (!isRecord(value)) {
    throw new Error("Project file is not a JSON object.");
  }
  const sheets = asArray(value.sheets)
    .map(parseSheet)
    .filter((sheet): sheet is Sheet => sheet !== null);
  return {
    version: asNumber(value.version) ?? 1,
    id: asString(value.id) ?? createId(),
    name: asString(value.name) ?? "Untitled Project",
    created_at: asString(value.created_at) ?? new Date().toISOString(),
    sheets,
  };
}

/* ----------------------------- serialization ---------------------------- */

interface WireColumn {
  id: string;
  title: string;
  kind: ColumnKind;
  values: Cell[];
}

interface WireDataSheet {
  type: "Data";
  id: string;
  title: string;
  kind: TableKind;
  columns: WireColumn[];
  rows: Cell[][];
}

interface WireResultsSheet {
  type: "Results";
  id: string;
  title: string;
  analysis: {
    method: string;
    table_id: string;
    params: unknown;
    source?: AnalysisSourceSnapshot | null;
  };
  output: unknown;
}

interface WireGraphSheet {
  type: "Graph";
  id: string;
  title: string;
  table_id: string;
  spec: GraphSpec;
}

interface WireLayoutSheet {
  type: "Layout";
  id: string;
  title: string;
  rows: number;
  cols: number;
  cells: { graph_id: string | null }[];
}

type WireSheet =
  | WireDataSheet
  | WireResultsSheet
  | WireGraphSheet
  | WireLayoutSheet;

export interface WireProject {
  version: number;
  id: string;
  name: string;
  created_at: string;
  sheets: WireSheet[];
}

function serializeSheet(sheet: Sheet): WireSheet {
  switch (sheet.type) {
    case "Data":
      return {
        type: "Data",
        id: sheet.id,
        title: sheet.title,
        kind: sheet.tableKind,
        columns: sheet.columns.map((column) => ({
          id: column.id,
          title: column.title,
          kind: column.kind,
          values: column.values,
        })),
        rows: deriveRows(sheet.columns),
      };
    case "Results":
      return {
        type: "Results",
        id: sheet.id,
        title: sheet.title,
        analysis: {
          method: sheet.analysis.method,
          table_id: sheet.analysis.tableId,
          params: sheet.analysis.params,
          source: sheet.analysis.source ?? null,
        },
        output: sheet.output,
      };
    case "Graph":
      return {
        type: "Graph",
        id: sheet.id,
        title: sheet.title,
        table_id: sheet.tableId,
        spec: sheet.spec,
      };
    case "Layout":
      return {
        type: "Layout",
        id: sheet.id,
        title: sheet.title,
        rows: sheet.rows,
        cols: sheet.cols,
        cells: sheet.cells.map((cell) => ({ graph_id: cell.graphId })),
      };
  }
}

export function serializeProject(project: Project): WireProject {
  return {
    version: project.version,
    id: project.id,
    name: project.name,
    created_at: project.created_at,
    sheets: project.sheets.map(serializeSheet),
  };
}

/* ------------------------------ autosave ------------------------------- */

export const AUTOSAVE_DIRECTORY = "darkn";
export const AUTOSAVE_FILE_NAME = "autosave.json";

/** `<appDataDir>/darkn/autosave.json`. */
export async function autosaveFilePath(): Promise<string> {
  const base = await appDataDir();
  return join(base, AUTOSAVE_DIRECTORY, AUTOSAVE_FILE_NAME);
}

/** Last-modified time of the autosave file, in epoch milliseconds. */
export async function autosaveModifiedMs(path: string): Promise<number> {
  return invoke<number>("file_modified_ms", { path });
}

/** Delete a file inside the app-data darkn directory. */
export async function deleteFile(path: string): Promise<void> {
  await invoke<void>("delete_file", { path });
}

/** Exposed for tests/debugging: number of rows a data sheet will persist. */
export function persistedRowCount(sheet: SheetData): number {
  return rowCount(sheet);
}