import { describe, expect, it } from "vitest";
import {
  createDataTable,
  type AnalysisOptionsSnapshot,
  type Project,
  type SheetData,
  type SheetResults,
} from "../lib/model";
import { dataSheetHash, STALE_SOURCE_HASH } from "./refresh";
import { projectReducer } from "./projectReducer";

type SourceMode = "absent" | "no-hash" | "with-hash";

function tableWithResult(sourceMode: SourceMode): {
  project: Project;
  table: SheetData;
  result: SheetResults;
} {
  const base = createDataTable("column", 2);
  const table: SheetData = {
    ...base,
    columns: [
      { ...base.columns[0], values: [1, 2, 3] },
      {
        id: "second-column",
        title: "Group 2",
        kind: "y",
        values: [4, 5, 6],
      },
    ],
  };
  const selection = {
    primary: null,
    secondary: null,
    tertiary: null,
    many: [table.columns[0].id, "second-column"],
    time: null,
    status: null,
    group: null,
    subject: null,
  };
  const source =
    sourceMode === "absent"
      ? undefined
      : {
          selection,
          options: {} as AnalysisOptionsSnapshot,
          ...(sourceMode === "with-hash"
            ? { dataHash: dataSheetHash(table) }
            : {}),
        };
  const result: SheetResults = {
    type: "Results",
    id: "result-1",
    title: "One-way ANOVA",
    analysis: {
      method: "anovaOne",
      tableId: table.id,
      params: {
        groups: [
          { name: "Group 1", values: [1, 2, 3] },
          { name: "Group 2", values: [4, 5, 6] },
        ],
      },
      ...(source === undefined ? {} : { source }),
    },
    output: {
      groupStats: [
        { name: "Group 1", mean: 2 },
        { name: "Group 2", mean: 5 },
      ],
    },
  };
  return {
    project: {
      version: 1,
      id: "project-1",
      name: "Rename test",
      created_at: new Date(0).toISOString(),
      sheets: [table, result],
    },
    table,
    result,
  };
}

function resultOf(project: Project): SheetResults {
  const result = project.sheets.find(
    (sheet): sheet is SheetResults => sheet.type === "Results",
  );
  if (result === undefined) {
    throw new Error("missing result");
  }
  return result;
}

describe("column rename lineage", () => {
  it("marks a dependent result with a hash-less source stale", () => {
    const { project, table, result } = tableWithResult("no-hash");
    const next = projectReducer(project, {
      type: "data/setColumnTitle",
      sheetId: table.id,
      columnId: table.columns[0].id,
      title: "Control",
    });
    const renamed = resultOf(next);
    expect(renamed.analysis.source?.dataHash).toBe(STALE_SOURCE_HASH);
    // The stored output is historical evidence; it must not be rewritten.
    expect(renamed.output).toEqual(result.output);
  });

  it("leaves an existing source hash alone so the rename invalidates it", () => {
    const { project, table } = tableWithResult("with-hash");
    const next = projectReducer(project, {
      type: "data/setColumnTitle",
      sheetId: table.id,
      columnId: table.columns[0].id,
      title: "Control",
    });
    const renamedTable = next.sheets[0] as SheetData;
    const renamed = resultOf(next);
    expect(renamed.analysis.source?.dataHash).toBe(dataSheetHash(table));
    expect(renamed.analysis.source?.dataHash).not.toBe(
      dataSheetHash(renamedTable),
    );
  });

  it("does not touch source-less results (runtime lineage handles them)", () => {
    const { project, table } = tableWithResult("absent");
    const next = projectReducer(project, {
      type: "data/setColumnTitle",
      sheetId: table.id,
      columnId: table.columns[0].id,
      title: "Control",
    });
    expect(resultOf(next).analysis.source).toBeUndefined();
  });

  it("treats a same-title column rename as a true no-op", () => {
    const { project, table } = tableWithResult("absent");
    const next = projectReducer(project, {
      type: "data/setColumnTitle",
      sheetId: table.id,
      columnId: table.columns[0].id,
      title: table.columns[0].title,
    });
    expect(next).toBe(project);
  });

  it("marks dependent results when the Data table itself is renamed", () => {
    const { project, table } = tableWithResult("no-hash");
    const next = projectReducer(project, {
      type: "sheet/rename",
      sheetId: table.id,
      title: "Revealed study",
    });
    expect(resultOf(next).analysis.source?.dataHash).toBe(
      STALE_SOURCE_HASH,
    );
  });

  it("does not mark results when a non-Data sheet is renamed", () => {
    const { project, result } = tableWithResult("no-hash");
    const next = projectReducer(project, {
      type: "sheet/rename",
      sheetId: result.id,
      title: "Renamed result",
    });
    const renamed = resultOf(next);
    expect(renamed.title).toBe("Renamed result");
    expect(renamed.analysis.source?.dataHash).toBeUndefined();
  });
});