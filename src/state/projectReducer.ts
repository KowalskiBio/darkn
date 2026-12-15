import {
  createColumn,
  rowCount,
  type Cell,
  type ColumnKind,
  type GraphSpec,
  type Project,
  type Sheet,
  type SheetData,
  type SheetGraph,
  type SheetResults,
} from "../lib/model";
import {
  applyTransform,
  TRANSFORM_LABELS,
  type ColumnTransform,
} from "../lib/transforms";

export type ProjectAction =
  | { type: "project/replace"; project: Project }
  | { type: "project/rename"; name: string }
  | { type: "sheet/add"; table: SheetData }
  | { type: "sheet/rename"; sheetId: string; title: string }
  | { type: "sheet/delete"; sheetId: string }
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
      /** Append a static transformed copy of an existing column. */
      type: "column/addDerived";
      sheetId: string;
      columnId: string;
      transform: ColumnTransform;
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
  | { type: "graph/updateSpec"; sheetId: string; spec: GraphSpec };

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
  const column = createColumn(
    resolvedKind,
    defaultColumnTitle(sheet, resolvedKind),
    Array.from({ length: rowCount(sheet) }, () => null),
  );
  return { ...sheet, columns: [...sheet.columns, column] };
}

/**
 * Derived columns are a snapshot: values are computed once from the source
 * column and never re-linked, so later edits to the source do not propagate.
 */
function addDerivedColumn(
  sheet: SheetData,
  action: { columnId: string; transform: ColumnTransform },
): SheetData {
  const source = sheet.columns.find(
    (column) => column.id === action.columnId,
  );
  if (source === undefined) {
    return sheet;
  }
  const kind: ColumnKind = source.kind === "label" ? "y" : source.kind;
  const column = createColumn(
    kind,
    `${source.title} (${TRANSFORM_LABELS[action.transform]})`,
    applyTransform(source.values, action.transform),
  );
  return { ...sheet, columns: [...sheet.columns, column] };
}

function addRow(sheet: SheetData): SheetData {
  if (sheet.columns.length === 0) {
    return sheet;
  }
  const nextLength = rowCount(sheet) + 1;
  return {
    ...sheet,
    columns: sheet.columns.map((column) => ({
      ...column,
      values: padValues(column.values, nextLength),
    })),
  };
}

function removeRow(sheet: SheetData, rowIndex: number): SheetData {
  return {
    ...sheet,
    columns: sheet.columns.map((column) => {
      if (rowIndex < 0 || rowIndex >= column.values.length) {
        return column;
      }
      const values = column.values.slice();
      values.splice(rowIndex, 1);
      return { ...column, values };
    }),
  };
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

  return { ...sheet, columns: nextColumns };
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
    case "sheet/rename":
      return mapSheet(project, action.sheetId, (sheet) =>
        sheet.title === action.title ? sheet : { ...sheet, title: action.title },
      );
    case "sheet/delete":
      return {
        ...project,
        sheets: project.sheets.filter((sheet) => sheet.id !== action.sheetId),
      };
    case "data/setCell":
      return mapDataSheet(project, action.sheetId, (sheet) => ({
        ...sheet,
        columns: sheet.columns.map((column) => {
          if (column.id !== action.columnId) {
            return column;
          }
          const values = padValues(column.values, action.rowIndex + 1);
          values[action.rowIndex] = action.value;
          return { ...column, values };
        }),
      }));
    case "data/setColumnTitle":
      return mapDataSheet(project, action.sheetId, (sheet) => ({
        ...sheet,
        columns: sheet.columns.map((column) =>
          column.id === action.columnId
            ? { ...column, title: action.title }
            : column,
        ),
      }));
    case "data/addColumn":
      return mapDataSheet(project, action.sheetId, (sheet) =>
        addColumn(sheet, action.kind),
      );
    case "data/removeColumn":
      return mapDataSheet(project, action.sheetId, (sheet) => ({
        ...sheet,
        columns: sheet.columns.filter(
          (column) => column.id !== action.columnId,
        ),
      }));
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
    default:
      return project;
  }
}