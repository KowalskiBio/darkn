import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPTIONS,
  buildAnalysisRequest,
  methodById,
} from "../lib/analysis";
import {
  createColumn,
  createDataTable,
  type Project,
  type SheetData,
} from "../lib/model";
import { projectReducer } from "./projectReducer";

describe("column/addDerived", () => {
  function numericTable(): { table: SheetData; columnId: string } {
    const table = createDataTable("xy", 1);
    const column = table.columns[0] as ReturnType<typeof createColumn>;
    const withValues: SheetData = {
      ...table,
      columns: table.columns.map((entry) =>
        entry.id === column.id
          ? { ...entry, values: [1, 10, 100, null] }
          : entry,
      ),
    };
    return { table: withValues, columnId: column.id };
  }

  it("appends a log10 copy titled '<orig> (log10)' and keeps the source", () => {
    const { table, columnId } = numericTable();
    const next = projectReducer(
      { version: 1, id: "p", name: "P", created_at: "", sheets: [table] },
      {
        type: "column/addDerived",
        sheetId: table.id,
        columnId,
        transform: "log10",
      },
    );
    const sheet = next.sheets[0] as SheetData;
    expect(sheet.columns).toHaveLength(3);
    const source = sheet.columns.find((column) => column.id === columnId);
    expect(source?.values).toEqual([1, 10, 100, null]);
    const derived = sheet.columns[2];
    expect(derived?.title).toBe("X (log10)");
    expect(derived?.kind).toBe("x");
    expect(derived?.values).toEqual([0, 1, 2, null]);
  });

  it("computes z-scores with the sample standard deviation", () => {
    const { table, columnId } = numericTable();
    const next = projectReducer(
      { version: 1, id: "p", name: "P", created_at: "", sheets: [table] },
      {
        type: "column/addDerived",
        sheetId: table.id,
        columnId,
        transform: "zScore",
      },
    );
    const sheet = next.sheets[0] as SheetData;
    const derived = sheet.columns[2];
    expect(derived?.title).toBe("X (z-score)");
    const values = derived?.values as Array<number | null>;
    expect(values[3]).toBeNull();
    // mean of [1,10,100] is 37; sample SD over the same values
    const mean = 37;
    const sd = Math.sqrt(
      ([1, 10, 100] as number[]).reduce(
        (sum, value) => sum + (value - mean) ** 2,
        0,
      ) / 2,
    );
    expect(values[0]).toBeCloseTo((1 - mean) / sd, 12);
    expect(values[1]).toBeCloseTo((10 - mean) / sd, 12);
    expect(values[2]).toBeCloseTo((100 - mean) / sd, 12);
  });

  it("computes percent-of-column-max", () => {
    const { table, columnId } = numericTable();
    const next = projectReducer(
      { version: 1, id: "p", name: "P", created_at: "", sheets: [table] },
      {
        type: "column/addDerived",
        sheetId: table.id,
        columnId,
        transform: "percentOfMax",
      },
    );
    const sheet = next.sheets[0] as SheetData;
    const derived = sheet.columns[2];
    expect(derived?.title).toBe("X (% of max)");
    expect(derived?.values).toEqual([1, 10, 100, null]);
  });

  it("maps undefined results (log of zero) to null", () => {
    const table = createDataTable("column", 1);
    const withValues: SheetData = {
      ...table,
      columns: table.columns.map((column, index) =>
        index === 0 ? { ...column, values: [0, 1, -2] } : column,
      ),
    };
    const next = projectReducer(
      { version: 1, id: "p", name: "P", created_at: "", sheets: [withValues] },
      {
        type: "column/addDerived",
        sheetId: withValues.id,
        columnId: withValues.columns[0]?.id ?? "",
        transform: "ln",
      },
    );
    const sheet = next.sheets[0] as SheetData;
    expect(sheet.columns[1]?.values).toEqual([null, 0, null]);
  });

  it("is a no-op for unknown columns", () => {
    const { table } = numericTable();
    const before = projectReducer(
      { version: 1, id: "p", name: "P", created_at: "", sheets: [table] },
      {
        type: "column/addDerived",
        sheetId: table.id,
        columnId: "missing",
        transform: "ln",
      },
    );
    expect(before.sheets[0]).toBe(table);
  });
});

describe("live-linked derived columns", () => {
  function tableWithDerived(transform: "log10" | "zScore" = "log10"): {
    project: Project;
    sourceId: string;
    derivedId: string;
  } {
    const table = createDataTable("xy", 1);
    const sourceId = table.columns[0]?.id ?? "";
    const withValues: SheetData = {
      ...table,
      columns: table.columns.map((column, index) =>
        index === 0 ? { ...column, values: [1, 10, 100, null] } : column,
      ),
    };
    const project = {
      version: 1,
      id: "p",
      name: "P",
      created_at: "",
      sheets: [withValues],
    };
    const next = projectReducer(project, {
      type: "column/addDerived",
      sheetId: withValues.id,
      columnId: sourceId,
      transform,
    });
    const sheet = next.sheets[0] as SheetData;
    return {
      project: next,
      sourceId,
      derivedId: sheet.columns[2]?.id ?? "",
    };
  }

  it("stores derivedFrom with the normalized persisted transform name", () => {
    const { project, sourceId, derivedId } = tableWithDerived("zScore");
    const sheet = project.sheets[0] as SheetData;
    const derived = sheet.columns.find((column) => column.id === derivedId);
    expect(derived?.derivedFrom).toEqual({
      columnId: sourceId,
      transform: "zscore",
    });
  });

  it("recomputes a log10 link when the source cell is edited", () => {
    const { project, sourceId, derivedId } = tableWithDerived();
    const next = projectReducer(project, {
      type: "data/setCell",
      sheetId: project.sheets[0]?.id ?? "",
      columnId: sourceId,
      rowIndex: 1,
      value: 1000,
    });
    const sheet = next.sheets[0] as SheetData;
    expect(
      sheet.columns.find((column) => column.id === derivedId)?.values,
    ).toEqual([0, 3, 2, null]);
  });

  it("recomputes after paste, add-row, and remove-row mutations", () => {
    const { project, sourceId, derivedId } = tableWithDerived();
    const sheetId = project.sheets[0]?.id ?? "";

    const pasted = projectReducer(project, {
      type: "data/paste",
      sheetId,
      startRow: 0,
      startColumn: 0,
      values: [[100], [1000]],
    });
    expect(
      (pasted.sheets[0] as SheetData).columns.find(
        (column) => column.id === derivedId,
      )?.values,
    ).toEqual([2, 3, 2, null]);

    const added = projectReducer(pasted, { type: "data/addRow", sheetId });
    expect(
      (added.sheets[0] as SheetData).columns.find(
        (column) => column.id === derivedId,
      )?.values,
    ).toEqual([2, 3, 2, null, null]);

    const removed = projectReducer(added, {
      type: "data/removeRow",
      sheetId,
      rowIndex: 0,
    });
    expect(
      (removed.sheets[0] as SheetData).columns.find(
        (column) => column.id === derivedId,
      )?.values,
    ).toEqual([3, 2, null, null]);
    expect(
      (removed.sheets[0] as SheetData).columns.find(
        (column) => column.id === sourceId,
      )?.values,
    ).toEqual([1000, 100, null, null]);
  });

  it("remove live link keeps the stored values and stops propagation", () => {
    const { project, sourceId, derivedId } = tableWithDerived();
    const sheetId = project.sheets[0]?.id ?? "";
    const unlinked = projectReducer(project, {
      type: "column/removeDerivedLink",
      sheetId,
      columnId: derivedId,
    });
    const unlinkedDerived = (unlinked.sheets[0] as SheetData).columns.find(
      (column) => column.id === derivedId,
    );
    expect(unlinkedDerived?.derivedFrom).toBeUndefined();
    expect(unlinkedDerived?.values).toEqual([0, 1, 2, null]);

    const edited = projectReducer(unlinked, {
      type: "data/setCell",
      sheetId,
      columnId: sourceId,
      rowIndex: 0,
      value: 10000,
    });
    expect(
      (edited.sheets[0] as SheetData).columns.find(
        (column) => column.id === derivedId,
      )?.values,
    ).toEqual([0, 1, 2, null]);
  });

  it("supports chained live links", () => {
    const { project, sourceId, derivedId } = tableWithDerived();
    const sheetId = project.sheets[0]?.id ?? "";
    const chained = projectReducer(project, {
      type: "column/addDerived",
      sheetId,
      columnId: derivedId,
      transform: "ln",
    });
    const chainedSheet = chained.sheets[0] as SheetData;
    const second = chainedSheet.columns[3];
    expect(second?.derivedFrom).toEqual({
      columnId: derivedId,
      transform: "ln",
    });
    expect(second?.values).toEqual([null, 0, Math.log(2), null]);

    const edited = projectReducer(chained, {
      type: "data/setCell",
      sheetId,
      columnId: sourceId,
      rowIndex: 0,
      value: 10,
    });
    const editedSheet = edited.sheets[0] as SheetData;
    expect(
      editedSheet.columns.find((column) => column.id === derivedId)?.values,
    ).toEqual([1, 1, 2, null]);
    expect(editedSheet.columns[3]?.values).toEqual([0, 0, Math.log(2), null]);
  });
});

describe("derived-column exclusions in analysis requests", () => {
  it("warns when log10(0) removes an observation from a one-sample t-test", () => {
    const table = createDataTable("column", 1);
    const sourceId = table.columns[0]?.id ?? "";
    const sourceValues = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const withValues: SheetData = {
      ...table,
      columns: table.columns.map((column, index) =>
        index === 0 ? { ...column, values: sourceValues } : column,
      ),
    };
    const project: Project = {
      version: 1,
      id: "p",
      name: "P",
      created_at: "",
      sheets: [withValues],
    };
    const next = projectReducer(project, {
      type: "column/addDerived",
      sheetId: withValues.id,
      columnId: sourceId,
      transform: "log10",
    });
    const sheet = next.sheets[0] as SheetData;
    const derived = sheet.columns.find(
      (column) => column.derivedFrom?.columnId === sourceId,
    );
    expect(derived).toBeDefined();
    // The derived column keeps the null: only request compaction drops it.
    expect(derived?.values).toHaveLength(10);
    expect(derived?.values[0]).toBeNull();
    expect(sheet.columns.find((column) => column.id === sourceId)?.values).toEqual(
      sourceValues,
    );

    const def = methodById("ttestOne");
    if (def === undefined) throw new Error("missing ttestOne");
    const request = buildAnalysisRequest(
      def,
      sheet,
      {
        primary: derived?.id ?? null,
        secondary: null,
        tertiary: null,
        many: [],
        time: null,
        status: null,
        group: null,
        subject: null,
        weights: null,
      },
      DEFAULT_OPTIONS,
    );
    expect(request.params.values).toHaveLength(9);
    expect(request.dropped).toEqual([
      {
        columnTitle: derived?.title,
        droppedCount: 1,
        reason: "null/non-finite",
      },
    ]);
    expect(request.warnings).toEqual([
      `${derived?.title}: 1 of 10 values excluded (non-finite after transform).`,
    ]);
  });
});
