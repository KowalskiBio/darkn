import { describe, expect, it } from "vitest";
import { createColumn, createDataTable, type SheetData } from "../lib/model";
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
