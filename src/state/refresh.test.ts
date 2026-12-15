import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPTIONS,
  buildAnalysisRequest,
  methodById,
} from "../lib/analysis";
import { parseProject, serializeProject } from "../lib/persistence";
import {
  createDataTable,
  type Project,
  type SheetData,
  type SheetResults,
} from "../lib/model";
import {
  buildRefreshRequest,
  dataSheetHash,
  inferAnalysisSource,
} from "./refresh";

function tableWithValues(): SheetData {
  const table = createDataTable("column", 1);
  return {
    ...table,
    columns: [
      { ...table.columns[0], values: [1, 2, 3, 4] },
      {
        id: "second-column",
        title: "Group 2",
        kind: "y",
        values: [2, 4, 6, 8],
      },
    ],
  };
}

describe("analysis refresh bindings", () => {
  it("recovers the source columns from the original R params", () => {
    const table = tableWithValues();
    const def = methodById("describe");
    expect(def).toBeDefined();
    if (def === undefined) {
      return;
    }
    const selection = {
      primary: table.columns[0].id,
      secondary: null,
      tertiary: null,
      many: [],
      time: null,
      status: null,
      group: null,
    };
    const request = buildAnalysisRequest(
      def,
      table,
      selection,
      DEFAULT_OPTIONS,
    );
    const sheet: SheetResults = {
      type: "Results",
      id: "result",
      title: "Result",
      analysis: {
        method: request.method,
        tableId: table.id,
        params: request.params,
      },
      output: null,
    };

    const source = inferAnalysisSource(sheet, table);
    expect(source?.selection.primary).toBe(table.columns[0].id);
    expect(source?.dataHash).toBe(dataSheetHash(table));

    const editedTable: SheetData = {
      ...table,
      columns: table.columns.map((column, index) =>
        index === 0 ? { ...column, values: [10, 20, 30, 40] } : column,
      ),
    };
    const refresh = buildRefreshRequest(
      { ...sheet, analysis: { ...sheet.analysis, source } },
      editedTable,
    );
    expect(refresh.params).toMatchObject({ values: [10, 20, 30, 40] });
    expect(refresh.source.dataHash).toBe(dataSheetHash(editedTable));
  });

  it("rebuilds paired selections after data changes", () => {
    const table = tableWithValues();
    const def = methodById("ttestPaired");
    if (def === undefined) {
      throw new Error("ttestPaired method missing");
    }
    const selection = {
      primary: table.columns[0].id,
      secondary: table.columns[1].id,
      tertiary: null,
      many: [],
      time: null,
      status: null,
      group: null,
    };
    const request = buildAnalysisRequest(
      def,
      table,
      selection,
      DEFAULT_OPTIONS,
    );
    const sheet: SheetResults = {
      type: "Results",
      id: "paired",
      title: "Paired",
      analysis: {
        method: request.method,
        tableId: table.id,
        params: request.params,
      },
      output: null,
    };
    const source = inferAnalysisSource(sheet, table);
    expect(source?.selection).toMatchObject({
      primary: table.columns[0].id,
      secondary: table.columns[1].id,
    });
  });

  it("keeps the data hash stable across a persistence round-trip", () => {
    const table = tableWithValues();
    // A column that is explicitly empty must not be re-filled from the row
    // matrix on load; otherwise the recomputed hash would flag every result
    // as stale after a restart.
    const tableWithEmptyColumn: SheetData = {
      ...table,
      columns: [
        ...table.columns,
        { id: "empty", title: "Empty", kind: "y", values: [] },
      ],
    };
    const project: Project = {
      version: 1,
      id: "project",
      name: "Roundtrip",
      created_at: new Date(0).toISOString(),
      sheets: [tableWithEmptyColumn],
    };
    const before = dataSheetHash(tableWithEmptyColumn);

    const round: Project = parseProject(
      JSON.parse(JSON.stringify(serializeProject(project))),
    );
    const parsed = round.sheets.find(
      (sheet): sheet is SheetData => sheet.type === "Data",
    );
    expect(parsed).toBeDefined();
    expect(parsed?.columns[parsed.columns.length - 1]?.values).toEqual([]);
    expect(dataSheetHash(parsed as SheetData)).toBe(before);
  });
});
describe("dataSheetHash with derived columns", () => {
  it("includes the live link and the materialized derived values", () => {
    const base = tableWithValues();
    const source = base.columns[0];
    const derived = {
      id: "derived",
      title: "Group 1 (log10)",
      kind: "y" as const,
      values: [0, 1, 2, 3],
      derivedFrom: { columnId: source.id, transform: "log10" as const },
    };
    const withLink: SheetData = {
      ...base,
      columns: [source, base.columns[1], derived],
    };
    const withoutLink: SheetData = {
      ...base,
      columns: [
        source,
        base.columns[1],
        { ...derived, derivedFrom: undefined },
      ],
    };

    expect(dataSheetHash(withLink)).not.toBe(dataSheetHash(withoutLink));
    expect(dataSheetHash(withLink)).not.toBe(
      dataSheetHash({
        ...withLink,
        columns: [source, base.columns[1], { ...derived, values: [0, 1, 2, 4] }],
      }),
    );
  });

  it("stays stable across a persistence round-trip", () => {
    const table = tableWithValues();
    const withDerived: SheetData = {
      ...table,
      columns: [
        table.columns[0],
        table.columns[1],
        {
          id: "derived",
          title: "Group 1 (z-score)",
          kind: "y",
          values: [-1.16, -0.39, 0.39, 1.16],
          derivedFrom: { columnId: table.columns[0].id, transform: "zscore" },
        },
      ],
    };
    const project: Project = {
      version: 1,
      id: "project",
      name: "Roundtrip",
      created_at: new Date(0).toISOString(),
      sheets: [withDerived],
    };
    const parsed = parseProject(
      JSON.parse(JSON.stringify(serializeProject(project))),
    );
    const parsedTable = parsed.sheets.find(
      (sheet): sheet is SheetData => sheet.type === "Data",
    );
    expect(dataSheetHash(parsedTable as SheetData)).toBe(
      dataSheetHash(withDerived),
    );
  });
});
