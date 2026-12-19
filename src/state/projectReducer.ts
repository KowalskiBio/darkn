import {
  createColumn,
  createId,
  createLayoutSheet,
  isValidLayoutGrid,
  layoutSheets,
  resizeLayoutCells,
  rowCount,
  type Cell,
  type Column,
  type ColumnKind,
  type DerivedFrom,
  type DerivedTransform,
  type EquationDef,
  type GraphSpec,
  type Project,
  type Sheet,
  type SheetData,
  type SheetGraph,
  type SheetLayout,
  type SheetResults,
} from "../lib/model";
import {
  applyTransform,
  TRANSFORM_LABELS,
  type ColumnTransform,
} from "../lib/transforms";
import { markRenameStaleResults } from "./refresh";

export type ProjectAction =
  | { type: "project/replace"; project: Project }
  | { type: "project/rename"; name: string }
  | { type: "sheet/add"; table: SheetData }
  | { type: "sheet/rename"; sheetId: string; title: string }
  | { type: "sheet/delete"; sheetId: string }
  | {
      type: "sheet/move";
      sheetId: string;
      /** Accepts named directions for the UI and numeric steps for callers. */
      dir: "up" | "down" | -1 | 1;
    }
  | { type: "sheet/duplicate"; sheetId: string }
  | {
      type: "data/setCell";
      sheetId: string;
      columnId: string;
      rowIndex: number;
      value: Cell;
    }
  | {
      type: "data/setColumnTitle";
      sheetId: string;
      columnId: string;
      title: string;
    }
  | { type: "data/addColumn"; sheetId: string; kind: ColumnKind }
  | { type: "data/removeColumn"; sheetId: string; columnId: string }
  | { type: "data/addRow"; sheetId: string }
  | { type: "data/removeRow"; sheetId: string; rowIndex: number }
  | {
      type: "data/paste";
      sheetId: string;
      startRow: number;
      startColumn: number;
      values: Cell[][];
    }
  | {
      /** Append a live-linked transformed copy of an existing column. */
      type: "column/addDerived";
      sheetId: string;
      columnId: string;
      transform: ColumnTransform;
    }
  | {
      /** Keep the stored values but stop updating them from the source. */
      type: "column/removeDerivedLink";
      sheetId: string;
      columnId: string;
    }
  | { type: "results/add"; sheet: SheetResults }
  | {
      type: "results/applyOutput";
      sheetId: string;
      output: unknown;
      params: unknown;
      source?: SheetResults["analysis"]["source"];
    }
  | { type: "graph/add"; sheet: SheetGraph }
  | { type: "graph/updateSpec"; sheetId: string; spec: GraphSpec }
  | { type: "layout/create"; rows: number; cols: number }
  | {
      type: "layout/setCell";
      sheetId: string;
      index: number;
      graphId: string | null;
    }
  | {
      type: "layout/setGrid";
      sheetId: string;
      rows: number;
      cols: number;
    }
  | { type: "layout/removeCell"; sheetId: string; index: number }
  | { type: "equation/save"; def: EquationDef }
  | { type: "equation/delete"; id: string };

function mapSheet(
  project: Project,
  sheetId: string,
  update: (sheet: Sheet) => Sheet,
): Project {
  let changed = false;
  const sheets = project.sheets.map((sheet) => {
    if (sheet.id !== sheetId) {
      return sheet;
    }
    const next = update(sheet);
    if (next !== sheet) {
      changed = true;
    }
    return next;
  });
  return changed ? { ...project, sheets } : project;
}

function mapDataSheet(
  project: Project,
  sheetId: string,
  update: (sheet: SheetData) => SheetData,
): Project {
  return mapSheet(project, sheetId, (sheet) =>
    sheet.type === "Data" ? update(sheet) : sheet,
  );
}

function mapLayoutSheet(
  project: Project,
  sheetId: string,
  update: (sheet: SheetLayout) => SheetLayout,
): Project {
  return mapSheet(project, sheetId, (sheet) =>
    sheet.type === "Layout" ? update(sheet) : sheet,
  );
}

function validCellIndex(sheet: SheetLayout, index: number): boolean {
  return (
    Number.isInteger(index) && index >= 0 && index < sheet.cells.length
  );
}

function newColumnFor(sheet: SheetData, kind: ColumnKind): ColumnKind {
  if (kind === "x" && sheet.tableKind === "xy") {
    return "x";
  }
  if (kind === "label") {
    return "label";
  }
  return "y";
}

function defaultColumnTitle(sheet: SheetData, kind: ColumnKind): string {
  if (kind === "x") {
    return "X";
  }
  if (kind === "label") {
    return "Label";
  }
  const count = sheet.columns.filter((column) => column.kind === "y").length + 1;
  switch (sheet.tableKind) {
    case "xy":
      return `Y${count}`;
    case "multiVariable":
      return `Variable ${count}`;
    case "column":
      return `Group ${count}`;
  }
}

function padValues(values: Cell[], length: number): Cell[] {
  const next = values.slice();
  while (next.length < length) {
    next.push(null);
  }
  return next;
}

function addColumn(sheet: SheetData, kind: ColumnKind): SheetData {
  const resolvedKind = newColumnFor(sheet, kind);
  const isRowLabels = sheet.tableKind === "column" && resolvedKind === "label";
  const column = createColumn(
    resolvedKind,
    isRowLabels ? "Row labels" : defaultColumnTitle(sheet, resolvedKind),
    Array.from({ length: rowCount(sheet) }, () => null),
  );
  // Row titles read best next to the row numbers, so keep the special column
  // at the left edge of a column table. Other columns append as before.
  return {
    ...sheet,
    columns: isRowLabels
      ? [column, ...sheet.columns]
      : [...sheet.columns, column],
  };
}

/** Deep copy that preserves the JSON-shaped document model. */
function cloneSheet<T extends Sheet>(sheet: T): T {
  if (typeof structuredClone === "function") {
    return structuredClone(sheet);
  }
  return JSON.parse(JSON.stringify(sheet)) as T;
}

/**
 * Move a sheet within its own Sidebar group (Data/Results/Graphs). The sheet
 * keeps its identity; only the order in project.sheets changes.
 */
function moveSheet(
  project: Project,
  sheetId: string,
  dir: "up" | "down" | -1 | 1,
): Project {
  const index = project.sheets.findIndex((sheet) => sheet.id === sheetId);
  if (index < 0) {
    return project;
  }
  const step = dir === "up" || dir === -1 ? -1 : 1;
  const type = project.sheets[index].type;
  let target = index + step;
  while (
    target >= 0 &&
    target < project.sheets.length &&
    project.sheets[target].type !== type
  ) {
    target += step;
  }
  if (target < 0 || target >= project.sheets.length) {
    return project;
  }
  const sheets = project.sheets.slice();
  [sheets[index], sheets[target]] = [sheets[target], sheets[index]];
  return { ...project, sheets };
}

/**
 * Duplicate only the selected sheet, inserting the copy directly after it.
 *
 * Dependent sheets are intentionally NOT re-pointed: Results/Graphs that
 * reference a duplicated Data table keep analysis.tableId/tableId aimed at the
 * original table. That is correct — a duplicate is a new independent dataset,
 * not a reason to silently move existing analyses onto it.
 */
function duplicateSheet(project: Project, sheetId: string): Project {
  const index = project.sheets.findIndex((sheet) => sheet.id === sheetId);
  if (index < 0) {
    return project;
  }
  const source = project.sheets[index];
  const copy = cloneSheet(source);
  copy.id = createId();
  copy.title = `${source.title} (copy)`;
  const sheets = project.sheets.slice();
  sheets.splice(index + 1, 0, copy);
  return { ...project, sheets };
}

/** Accept both the UI spelling (`zScore`) and persisted spelling (`zscore`). */
function normalizeColumnTransform(
  transform: ColumnTransform | string,
): ColumnTransform | null {
  switch (transform) {
    case "log10":
      return "log10";
    case "ln":
      return "ln";
    case "zScore":
    case "zscore":
      return "zScore";
    case "percentOfMax":
      return "percentOfMax";
    default:
      return null;
  }
}

/** Map the UI transform name to the persisted `derivedFrom.transform`. */
export function derivedTransformFromColumnTransform(
  transform: ColumnTransform,
): DerivedTransform {
  switch (transform) {
    case "log10":
      return "log10";
    case "ln":
      return "ln";
    case "zScore":
      return "zscore";
    case "percentOfMax":
      return "percentOfMax";
  }
}

/** Map a persisted `derivedFrom.transform` back to the engine's transform. */
export function columnTransformFromDerivedTransform(
  transform: DerivedTransform,
): ColumnTransform {
  switch (transform) {
    case "log10":
      return "log10";
    case "ln":
      return "ln";
    case "zscore":
      return "zScore";
    case "percentOfMax":
      return "percentOfMax";
  }
}

function sameCells(a: Cell[], b: Cell[]): boolean {
  return (
    a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  );
}

/**
 * Resolve a column's values, following live links recursively so a derived
 * column can itself be the source of another derived column. Cycles fall back
 * to the stored snapshot rather than recursing forever.
 */
function resolveDerivedValues(
  column: Column,
  columnsById: Map<string, Column>,
  cache: Map<string, Cell[]>,
  visiting: Set<string>,
): Cell[] {
  const link = column.derivedFrom;
  if (link === undefined) {
    return column.values;
  }
  const cached = cache.get(column.id);
  if (cached !== undefined) {
    return cached;
  }
  if (link.columnId === column.id || visiting.has(column.id)) {
    return column.values;
  }
  const source = columnsById.get(link.columnId);
  if (source === undefined) {
    return column.values;
  }
  visiting.add(column.id);
  const sourceValues = resolveDerivedValues(
    source,
    columnsById,
    cache,
    visiting,
  );
  visiting.delete(column.id);
  const values = applyTransform(
    sourceValues,
    columnTransformFromDerivedTransform(link.transform),
  );
  cache.set(column.id, values);
  return values;
}

/**
 * Recompute every live-linked column after a source-data mutation. The
 * derived values stay materialized in `values` (for older readers and static
 * exports), while `derivedFrom` records the link for subsequent edits.
 */
export function recomputeDerivedColumns(sheet: SheetData): SheetData {
  const columnsById = new Map(
    sheet.columns.map((column) => [column.id, column]),
  );
  const cache = new Map<string, Cell[]>();
  let changed = false;
  const columns = sheet.columns.map((column) => {
    if (column.derivedFrom === undefined) {
      return column;
    }
    const values = resolveDerivedValues(
      column,
      columnsById,
      cache,
      new Set(),
    );
    if (sameCells(values, column.values)) {
      return column;
    }
    changed = true;
    return { ...column, values };
  });
  return changed ? { ...sheet, columns } : sheet;
}

function addDerivedColumn(
  sheet: SheetData,
  action: { columnId: string; transform: ColumnTransform },
): SheetData {
  const source = sheet.columns.find(
    (column) => column.id === action.columnId,
  );
  const transform = normalizeColumnTransform(action.transform);
  if (source === undefined || transform === null) {
    return sheet;
  }
  const kind: ColumnKind = source.kind === "label" ? "y" : source.kind;
  const derivedFrom: DerivedFrom = {
    columnId: source.id,
    transform: derivedTransformFromColumnTransform(transform),
  };
  const column: Column = {
    ...createColumn(
      kind,
      `${source.title} (${TRANSFORM_LABELS[transform]})`,
      applyTransform(source.values, transform),
    ),
    derivedFrom,
  };
  return recomputeDerivedColumns({
    ...sheet,
    columns: [...sheet.columns, column],
  });
}

function addRow(sheet: SheetData): SheetData {
  if (sheet.columns.length === 0) {
    return sheet;
  }
  const nextLength = rowCount(sheet) + 1;
  return recomputeDerivedColumns({
    ...sheet,
    columns: sheet.columns.map((column) => ({
      ...column,
      values: padValues(column.values, nextLength),
    })),
  });
}

function removeRow(sheet: SheetData, rowIndex: number): SheetData {
  return recomputeDerivedColumns({
    ...sheet,
    columns: sheet.columns.map((column) => {
      if (rowIndex < 0 || rowIndex >= column.values.length) {
        return column;
      }
      const values = column.values.slice();
      values.splice(rowIndex, 1);
      return { ...column, values };
    }),
  });
}

function paste(sheet: SheetData, action: {
  startRow: number;
  startColumn: number;
  values: Cell[][];
}): SheetData {
  const { startRow, startColumn, values } = action;
  if (values.length === 0 || startRow < 0 || startColumn < 0) {
    return sheet;
  }
  const width = values.reduce((max, row) => Math.max(max, row.length), 0);
  if (width === 0) {
    return sheet;
  }

  const columns = sheet.columns.slice();
  const requiredColumns = startColumn + width;
  while (columns.length < requiredColumns) {
    const kind: ColumnKind =
      sheet.tableKind === "xy" && columns.length === 0 ? "x" : "y";
    const draft: SheetData = { ...sheet, columns };
    columns.push(
      createColumn(kind, defaultColumnTitle(draft, kind), []),
    );
  }

  const totalRows = Math.max(rowCount(sheet), startRow + values.length);
  const nextColumns = columns.map((column) => ({
    ...column,
    values: padValues(column.values, totalRows),
  }));

  values.forEach((row, rowOffset) => {
    row.forEach((cell, columnOffset) => {
      const target = nextColumns[startColumn + columnOffset];
      if (target !== undefined) {
        target.values[startRow + rowOffset] = cell;
      }
    });
  });

  return recomputeDerivedColumns({ ...sheet, columns: nextColumns });
}

export function projectReducer(
  project: Project,
  action: ProjectAction,
): Project {
  switch (action.type) {
    case "project/replace":
      return action.project;
    case "project/rename":
      return { ...project, name: action.name };
    case "sheet/add":
      return { ...project, sheets: [...project.sheets, action.table] };
    case "sheet/rename": {
      const renamed = mapSheet(project, action.sheetId, (sheet) =>
        sheet.title === action.title ? sheet : { ...sheet, title: action.title },
      );
      if (renamed === project) {
        return project;
      }
      // A Data-table title is part of the refresh lineage fingerprint. Keep
      // dependent results stale across a save/reload even when their source
      // snapshot predates persisted data hashes.
      const target = project.sheets.find(
        (sheet) => sheet.id === action.sheetId,
      );
      return target?.type === "Data"
        ? markRenameStaleResults(renamed, action.sheetId)
        : renamed;
    }
    case "sheet/delete":
      return {
        ...project,
        sheets: project.sheets.filter((sheet) => sheet.id !== action.sheetId),
      };
    case "sheet/move":
      return moveSheet(project, action.sheetId, action.dir);
    case "sheet/duplicate":
      return duplicateSheet(project, action.sheetId);
    case "data/setCell":
      return mapDataSheet(project, action.sheetId, (sheet) =>
        recomputeDerivedColumns({
          ...sheet,
          columns: sheet.columns.map((column) => {
            if (column.id !== action.columnId) {
              return column;
            }
            const values = padValues(column.values, action.rowIndex + 1);
            const unchanged = Object.is(values[action.rowIndex], action.value);
            values[action.rowIndex] = action.value;
            if (column.derivedFrom === undefined || unchanged) {
              return { ...column, values };
            }
            // Typing into a live-linked cell is an explicit override: keep the
            // entered value and drop the link (same as "Remove live link")
            // instead of letting the recompute silently restore the derived
            // value. Columns derived from this one still recompute below.
            const next = { ...column, values };
            delete next.derivedFrom;
            return next;
          }),
        }),
      );
    case "data/setColumnTitle": {
      let titleChanged = false;
      const renamed = mapDataSheet(project, action.sheetId, (sheet) => {
        const columns = sheet.columns.map((column) => {
          if (
            column.id !== action.columnId ||
            column.title === action.title
          ) {
            return column;
          }
          titleChanged = true;
          return { ...column, title: action.title };
        });
        return titleChanged ? { ...sheet, columns } : sheet;
      });
      if (!titleChanged) {
        return project;
      }
      // Column titles are embedded in stored result labels (group stats,
      // Tukey comparisons). Treat the rename as a lineage change so the
      // dependent results are recomputed instead of presenting stale labels.
      return markRenameStaleResults(renamed, action.sheetId);
    }
    case "data/addColumn":
      return mapDataSheet(project, action.sheetId, (sheet) =>
        addColumn(sheet, action.kind),
      );
    case "data/removeColumn":
      return mapDataSheet(project, action.sheetId, (sheet) =>
        recomputeDerivedColumns({
          ...sheet,
          columns: sheet.columns.filter(
            (column) => column.id !== action.columnId,
          ),
        }),
      );
    case "data/addRow":
      return mapDataSheet(project, action.sheetId, addRow);
    case "data/removeRow":
      return mapDataSheet(project, action.sheetId, (sheet) =>
        removeRow(sheet, action.rowIndex),
      );
    case "data/paste":
      return mapDataSheet(project, action.sheetId, (sheet) =>
        paste(sheet, action),
      );
    case "column/addDerived":
      return mapDataSheet(project, action.sheetId, (sheet) =>
        addDerivedColumn(sheet, action),
      );
    case "column/removeDerivedLink":
      return mapDataSheet(project, action.sheetId, (sheet) => {
        let changed = false;
        const columns = sheet.columns.map((column) => {
          if (
            column.id !== action.columnId ||
            column.derivedFrom === undefined
          ) {
            return column;
          }
          changed = true;
          const next = { ...column };
          delete next.derivedFrom;
          return next;
        });
        return changed ? { ...sheet, columns } : sheet;
      });
    case "results/add":
      return { ...project, sheets: [...project.sheets, action.sheet] };
    case "results/applyOutput":
      return mapSheet(project, action.sheetId, (sheet) => {
        if (sheet.type !== "Results") {
          return sheet;
        }
        const analysis =
          action.source === undefined
            ? { ...sheet.analysis, params: action.params }
            : {
                ...sheet.analysis,
                params: action.params,
                source: action.source,
              };
        return { ...sheet, analysis, output: action.output };
      });
    case "graph/add":
      return { ...project, sheets: [...project.sheets, action.sheet] };
    case "graph/updateSpec":
      // Style edits are pure graph metadata: the source Data sheets keep
      // their identity, so lineage/recompute logic sees no data change.
      return mapSheet(project, action.sheetId, (sheet) =>
        sheet.type === "Graph" && sheet.spec !== action.spec
          ? { ...sheet, spec: action.spec }
          : sheet,
      );
    case "layout/create": {
      if (!isValidLayoutGrid(action.rows, action.cols)) {
        return project;
      }
      const sheet = createLayoutSheet(
        action.rows,
        action.cols,
        layoutSheets(project).length + 1,
      );
      return { ...project, sheets: [...project.sheets, sheet] };
    }
    case "layout/setCell":
      return mapLayoutSheet(project, action.sheetId, (sheet) => {
        if (
          !validCellIndex(sheet, action.index) ||
          sheet.cells[action.index].graphId === action.graphId
        ) {
          return sheet;
        }
        const cells = sheet.cells.slice();
        cells[action.index] = { graphId: action.graphId };
        return { ...sheet, cells };
      });
    case "layout/setGrid":
      if (!isValidLayoutGrid(action.rows, action.cols)) {
        return project;
      }
      return mapLayoutSheet(project, action.sheetId, (sheet) => {
        if (sheet.rows === action.rows && sheet.cols === action.cols) {
          return sheet;
        }
        return {
          ...sheet,
          rows: action.rows,
          cols: action.cols,
          cells: resizeLayoutCells(
            sheet.cells,
            sheet.rows,
            sheet.cols,
            action.rows,
            action.cols,
          ),
        };
      });
    case "layout/removeCell":
      return mapLayoutSheet(project, action.sheetId, (sheet) => {
        if (
          !validCellIndex(sheet, action.index) ||
          sheet.cells[action.index].graphId === null
        ) {
          return sheet;
        }
        const cells = sheet.cells.slice();
        cells[action.index] = { graphId: null };
        return { ...sheet, cells };
      });
    case "equation/save": {
      const equations = project.equations ?? [];
      const index = equations.findIndex((def) => def.id === action.def.id);
      if (index < 0) {
        return { ...project, equations: [...equations, action.def] };
      }
      if (equations[index] === action.def) {
        return project;
      }
      const next = equations.slice();
      next[index] = action.def;
      return { ...project, equations: next };
    }
    case "equation/delete": {
      const equations = project.equations ?? [];
      if (!equations.some((def) => def.id === action.id)) {
        return project;
      }
      return {
        ...project,
        equations: equations.filter((def) => def.id !== action.id),
      };
    }
    default:
      return project;
  }
}