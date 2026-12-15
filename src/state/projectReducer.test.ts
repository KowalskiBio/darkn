import { describe, expect, it } from "vitest";
import {
  createColumn,
  createDataTable,
  createProject,
  type Project,
  type SheetResults,
} from "../lib/model";
import { createHistoryManager } from "./history";
import {
  changedDataSheetIds,
  markDependentsStale,
  type ResultRunMap,
} from "./lineage";
import { projectReducer } from "./projectReducer";

function projectWithResult(): {
  project: Project;
  tableId: string;
  columnId: string;
  result: SheetResults;
} {
  const table = createDataTable("column", 1);
  const column = table.columns[0] as ReturnType<typeof createColumn>;
  const withValues = {
    ...table,
    columns: [{ ...column, values: [1, 2, 3] }],
  };
  const result: SheetResults = {
    type: "Results",
    id: "result-1",
    title: "Descriptive statistics",
    analysis: {
      method: "describe",
      tableId: withValues.id,
      params: { values: [1, 2, 3], x: [1, 2, 3], ciWidth: 95 },
    },
    output: { mean: 2 },
  };
  return {
    project: {
      version: 1,
      id: "project-1",
      name: "Test",
      created_at: new Date(0).toISOString(),
      sheets: [withValues, result],
    },
    tableId: withValues.id,
    columnId: column.id,
    result,
  };
}

describe("data lineage", () => {
  it("marks Results sheets that depend on a mutated Data sheet stale", () => {
    const { project, tableId, columnId, result } = projectWithResult();
    const next = projectReducer(project, {
      type: "data/setCell",
      sheetId: tableId,
      columnId,
      rowIndex: 0,
      value: 10,
    });

    const changed = changedDataSheetIds(project, next);
    expect(changed).toEqual([tableId]);

    const marked = markDependentsStale(next, changed, {});
    expect(marked.staleIds).toEqual([result.id]);
    expect(marked.runtime[result.id]).toMatchObject({
      revision: 1,
      stale: true,
      running: false,
      error: null,
    });
  });

  it("does not mark Results sheets from an unrelated table", () => {
    const { project, result } = projectWithResult();
    const other = createDataTable("xy", 2);
    const withOther = {
      ...project,
      sheets: [...project.sheets, other],
    };
    const next = projectReducer(withOther, {
      type: "data/addRow",
      sheetId: other.id,
    });
    const changed = changedDataSheetIds(withOther, next);
    const marked = markDependentsStale(next, changed, {});
    expect(marked.staleIds).not.toContain(result.id);
  });
});

describe("history", () => {
  it("round-trips a data mutation through undo and redo", () => {
    const manager = createHistoryManager({
      scheduleTimer: () => null,
      cancelTimer: () => undefined,
    });
    const { project, tableId, columnId } = projectWithResult();
    const action = {
      type: "data/setCell",
      sheetId: tableId,
      columnId,
      rowIndex: 1,
      value: 42,
    } as const;

    const edited = projectReducer(project, action);
    expect(manager.commit(project, action)).toBe(true);
    expect(manager.canUndo()).toBe(true);

    const undone = manager.undo(edited);
    expect(undone).toEqual(project);
    expect(manager.canRedo()).toBe(true);

    const redone = manager.redo(undone as Project);
    expect(redone).toEqual(edited);
  });

  it("can undo Results and Graph creation", () => {
    const manager = createHistoryManager({
      scheduleTimer: () => null,
      cancelTimer: () => undefined,
    });
    const base = createProject("History");
    const results: SheetResults = {
      type: "Results",
      id: "r1",
      title: "Result",
      analysis: { method: "describe", tableId: "t", params: {} },
      output: null,
    };
    const graph = {
      type: "Graph" as const,
      id: "g1",
      title: "Graph",
      tableId: "t",
      spec: {
        graphType: "scatter" as const,
        xColumnId: null,
        yColumnIds: [],
        timeColumnId: null,
        statusColumnId: null,
        groupColumnId: null,
        linkedResultId: null,
        survival: null,
      },
    };
    const resultAction = { type: "results/add", sheet: results } as const;
    const withResult = projectReducer(base, resultAction);
    manager.commit(base, resultAction);
    const graphAction = { type: "graph/add", sheet: graph } as const;
    const withGraph = projectReducer(withResult, graphAction);
    manager.commit(withResult, graphAction);

    expect(manager.undo(withGraph)).toEqual(withResult);
    expect(manager.undo(withResult)).toEqual(base);
  });

  it("caps snapshots at 100 entries", () => {
    const manager = createHistoryManager({
      limit: 100,
      scheduleTimer: () => null,
      cancelTimer: () => undefined,
    });
    const base = createProject("Cap");
    let current = base;
    for (let index = 0; index < 105; index += 1) {
      const action = {
        type: "project/rename",
        name: `Name ${index}`,
      } as const;
      const next = projectReducer(current, action);
      manager.commit(current, action);
      current = next;
    }
    let count = 0;
    let cursor: Project | null = current;
    while ((cursor = manager.undo(cursor)) !== null) {
      count += 1;
    }
    expect(count).toBe(100);
  });
});

describe("recompute-aware reducer", () => {
  it("updates result output in place without touching the source table", () => {
    const { project, tableId, result } = projectWithResult();
    const sourceBefore = project.sheets.find((sheet) => sheet.id === tableId);
    const next = projectReducer(project, {
      type: "results/applyOutput",
      sheetId: result.id,
      output: { mean: 20 },
      params: { values: [10, 20, 30] },
    });
    const sourceAfter = next.sheets.find((sheet) => sheet.id === tableId);
    const resultAfter = next.sheets.find(
      (sheet): sheet is SheetResults => sheet.type === "Results",
    );
    expect(sourceAfter).toBe(sourceBefore);
    expect(resultAfter?.output).toEqual({ mean: 20 });
    expect(resultAfter?.analysis.params).toEqual({ values: [10, 20, 30] });
  });
});

// Ensure the runtime shape stays explicit in tests.
const _emptyRuntime: ResultRunMap = {};
void _emptyRuntime;
describe("sheet organization", () => {
  it("moves a sheet only within its own Sidebar group", () => {
    const first = createDataTable("column", 1);
    const second = createDataTable("column", 2);
    const third = createDataTable("xy", 3);
    const result: SheetResults = {
      type: "Results",
      id: "result-move",
      title: "Result",
      analysis: { method: "describe", tableId: first.id, params: {} },
      output: null,
    };
    const project: Project = {
      version: 1,
      id: "project-move",
      name: "Move",
      created_at: new Date(0).toISOString(),
      sheets: [first, result, second, third],
    };

    const movedDown = projectReducer(project, {
      type: "sheet/move",
      sheetId: first.id,
      dir: "down",
    });
    expect(
      movedDown.sheets
        .filter((sheet) => sheet.type === "Data")
        .map((sheet) => sheet.id),
    ).toEqual([second.id, first.id, third.id]);
    // Results keeps its slot because movement is scoped to the Data group.
    expect(movedDown.sheets[1]).toBe(result);

    const movedUp = projectReducer(movedDown, {
      type: "sheet/move",
      sheetId: first.id,
      dir: "up",
    });
    expect(movedUp).toEqual(project);

    expect(
      projectReducer(project, {
        type: "sheet/move",
        sheetId: first.id,
        dir: "up",
      }),
    ).toBe(project);
    expect(
      projectReducer(project, {
        type: "sheet/move",
        sheetId: "missing",
        dir: "down",
      }),
    ).toBe(project);
  });

  it("duplicates a sheet with a fresh id and independent contents", () => {
    const { project, tableId, result } = projectWithResult();
    const next = projectReducer(project, {
      type: "sheet/duplicate",
      sheetId: tableId,
    });

    expect(next.sheets).toHaveLength(project.sheets.length + 1);
    const original = next.sheets.find((sheet) => sheet.id === tableId);
    const copy = next.sheets[1];
    expect(copy.type).toBe("Data");
    expect(copy.id).not.toBe(tableId);
    expect(copy.title).toBe(`${original?.title} (copy)`);
    expect(copy).not.toBe(original);
    if (copy.type === "Data" && original?.type === "Data") {
      expect(copy.columns).toEqual(original.columns);
      expect(copy.columns).not.toBe(original.columns);
      expect(copy.columns[0]).not.toBe(original.columns[0]);
    }

    // Duplicated Results intentionally keep pointing at the original Data
    // table, so existing analyses do not silently move to the new dataset.
    const resultCopyProject = projectReducer(project, {
      type: "sheet/duplicate",
      sheetId: result.id,
    });
    const resultCopy = resultCopyProject.sheets.find(
      (sheet): sheet is SheetResults =>
        sheet.type === "Results" && sheet.id !== result.id,
    );
    expect(resultCopy).toBeDefined();
    expect(resultCopy?.analysis.tableId).toBe(tableId);
    expect(resultCopy?.analysis).not.toBe(result.analysis);
  });
});

describe("row labels", () => {
  it("adds a label column at the left edge of a column table", () => {
    const table = createDataTable("column", 1);
    const project: Project = {
      version: 1,
      id: "project-row-labels",
      name: "Row labels",
      created_at: new Date(0).toISOString(),
      sheets: [table],
    };
    const next = projectReducer(project, {
      type: "data/addColumn",
      sheetId: table.id,
      kind: "label",
    });
    const nextTable = next.sheets[0];
    expect(nextTable.type).toBe("Data");
    if (nextTable.type !== "Data") {
      throw new Error("expected a data table");
    }
    expect(nextTable.columns[0]).toMatchObject({
      kind: "label",
      title: "Row labels",
    });
    expect(nextTable.columns.slice(1).map((column) => column.id)).toEqual(
      table.columns.map((column) => column.id),
    );
    expect(nextTable.columns[0].values).toHaveLength(
      table.columns[0]?.values.length ?? 0,
    );
  });
});
