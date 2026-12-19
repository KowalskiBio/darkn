import { describe, expect, it } from "vitest";
import {
  buildAnalysisRequest,
  methodById,
  type AnalysisOptions,
} from "../lib/analysis";
import {
  createDataTable,
  type Project,
  type SheetData,
  type SheetResults,
} from "../lib/model";
import { projectReducer } from "./projectReducer";
import {
  buildRefreshRequest,
  dataSheetHash,
  inferAnalysisSource,
  STALE_SOURCE_HASH,
  withInferredSources,
} from "./refresh";

const OPTIONS: AnalysisOptions = {
  ciWidth: 95,
  welch: true,
  tails: 2,
  mu: 0,
  correlationMethod: "pearson",
  nlregModel: "fourPL",
  pAdj: "tukey",
};

function anovaFixture(): {
  table: SheetData;
  result: SheetResults;
  ids: string[];
} {
  const base = createDataTable("column", 3);
  const titles = ["Blinded_A", "Blinded_B", "Blinded_C"];
  const values = [
    [1, 2, 3, 4],
    [2, 3, 4, 5],
    [10, 11, 12, 13],
  ];
  const table: SheetData = {
    ...base,
    columns: titles.map((title, index) => ({
      id: `column-${index}`,
      title,
      kind: "y",
      values: values[index],
    })),
  };
  const ids = table.columns.map((column) => column.id);
  const def = methodById("anovaOne");
  if (def === undefined) {
    throw new Error("anovaOne method missing");
  }
  const request = buildAnalysisRequest(
    def,
    table,
    {
      primary: null,
      secondary: null,
      tertiary: null,
      many: ids,
      time: null,
      status: null,
      group: null,
      subject: null,
      weights: null,
    },
    OPTIONS,
  );
  const result: SheetResults = {
    type: "Results",
    id: "result-1",
    title: "Blinded ANOVA",
    analysis: {
      method: request.method,
      tableId: table.id,
      params: request.params,
    },
    output: {
      groupStats: [
        { name: "Blinded_A", mean: 2.5 },
        { name: "Blinded_B", mean: 3.5 },
        { name: "Blinded_C", mean: 11.5 },
      ],
    },
  };
  return { table, result, ids };
}

function renameAll(project: Project, table: SheetData): Project {
  const titles = ["Control", "Low dose", "High dose"];
  let next = project;
  table.columns.forEach((column, index) => {
    next = projectReducer(next, {
      type: "data/setColumnTitle",
      sheetId: table.id,
      columnId: column.id,
      title: titles[index],
    });
  });
  return next;
}

describe("refresh lineage across a column rename", () => {
  it("re-binds a legacy source-less result by id and marks it stale", () => {
    const { table, result, ids } = anovaFixture();
    const project: Project = {
      version: 1,
      id: "project-1",
      name: "Rename",
      created_at: new Date(0).toISOString(),
      sheets: [table, result],
    };
    const renamed = renameAll(project, table);
    const renamedTable = renamed.sheets[0] as SheetData;

    const inferred = inferAnalysisSource(result, renamedTable);
    expect(inferred).not.toBeNull();
    expect(inferred?.selection.many).toEqual(ids);
    expect(inferred?.dataHash).toBe(STALE_SOURCE_HASH);

    const prepared = withInferredSources(renamed);
    const preparedResult = prepared.sheets.find(
      (sheet): sheet is SheetResults => sheet.id === result.id,
    );
    expect(preparedResult?.analysis.source?.selection.many).toEqual(ids);
    expect(preparedResult?.analysis.source?.dataHash).toBe(
      STALE_SOURCE_HASH,
    );
  });

  it("rebuilds the refresh request with the revealed titles", () => {
    const { table, result } = anovaFixture();
    const project: Project = {
      version: 1,
      id: "project-1",
      name: "Rename",
      created_at: new Date(0).toISOString(),
      sheets: [table, result],
    };
    const renamed = renameAll(project, table);
    const renamedTable = renamed.sheets[0] as SheetData;

    const refresh = buildRefreshRequest(result, renamedTable);
    const groups = (
      refresh.params as {
        groups: { name: string; values: number[] }[];
      }
    ).groups;
    expect(groups.map((group) => group.name)).toEqual([
      "Control",
      "Low dose",
      "High dose",
    ]);
    expect(groups.map((group) => group.values)).toEqual(
      table.columns.map((column) => column.values),
    );
    expect(refresh.source.dataHash).toBe(dataSheetHash(renamedTable));
  });

  it("keeps exact inference fresh when no rename occurred", () => {
    const { table, result } = anovaFixture();
    const inferred = inferAnalysisSource(result, table);
    expect(inferred?.dataHash).toBe(dataSheetHash(table));
  });

  it("does not treat a values edit as a title-only match", () => {
    const { table, result } = anovaFixture();
    const editedTable: SheetData = {
      ...table,
      columns: table.columns.map((column, index) =>
        index === 0
          ? { ...column, values: [99, 98, 97, 96] }
          : column,
      ),
    };
    // The stored params still hold the old values, so no candidate matches.
    expect(inferAnalysisSource(result, editedTable)).toBeNull();
  });
});