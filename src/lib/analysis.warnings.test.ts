import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPTIONS,
  attachRequestWarnings,
  buildAnalysisRequest,
  methodById,
  type AnalysisSelection,
} from "./analysis";
import { createDataTable, type Cell, type SheetData } from "./model";

const EMPTY_SELECTION: AnalysisSelection = {
  primary: null,
  secondary: null,
  tertiary: null,
  many: [],
  time: null,
  status: null,
  group: null,
  subject: null,
  weights: null,
};

function twoColumnTable(a: Cell[], b: Cell[]): SheetData {
  const table = createDataTable("multiVariable", 1);
  return {
    ...table,
    columns: table.columns.map((column, index) => ({
      ...column,
      values: index === 0 ? a : b,
    })),
  };
}

function requestFor(
  methodId: string,
  table: SheetData,
  selection: Partial<AnalysisSelection>,
) {
  const def = methodById(methodId);
  if (def === undefined) throw new Error(`missing method ${methodId}`);
  return buildAnalysisRequest(
    def,
    table,
    { ...EMPTY_SELECTION, ...selection },
    DEFAULT_OPTIONS,
  );
}

describe("null/non-finite exclusion warnings", () => {
  it("reports nulls compacted out of an unpaired t-test", () => {
    const table = twoColumnTable([1, null, 3], [4, 5, 6]);
    const request = requestFor("ttestUnpaired", table, {
      primary: table.columns[0]?.id ?? null,
      secondary: table.columns[1]?.id ?? null,
    });
    expect(request.params.a).toEqual([1, 3]);
    expect(request.params.b).toEqual([4, 5, 6]);
    expect(request.dropped).toEqual([
      {
        columnTitle: "Variable 1",
        droppedCount: 1,
        reason: "null/non-finite",
      },
    ]);
    expect(request.warnings).toEqual([
      "Variable 1: 1 of 3 values excluded (non-finite after transform).",
    ]);
  });

  it("does not double-report NaN/Infinity already covered as non-numeric", () => {
    const table = twoColumnTable(
      [1, 2, 3],
      [4, Number.NaN, Number.POSITIVE_INFINITY],
    );
    const request = requestFor("ttestUnpaired", table, {
      primary: table.columns[0]?.id ?? null,
      secondary: table.columns[1]?.id ?? null,
    });
    expect(request.params.b).toEqual([4]);
    expect(request.dropped).toEqual([
      {
        columnTitle: "Variable 2",
        droppedCount: 2,
        reason: "null/non-finite",
      },
    ]);
    expect(request.warnings).toEqual([
      "“Variable 2”: 2 non-numeric values excluded.",
    ]);
  });
});

describe("attachRequestWarnings", () => {
  it("returns the original output when there are no warnings", () => {
    const output = { p: 0.01 };
    expect(attachRequestWarnings(output, [])).toBe(output);
  });

  it("adds warnings to an R result record without mutating it", () => {
    const output = { p: 0.01 };
    const next = attachRequestWarnings(output, ["1 value excluded."]);
    expect(next).toEqual({ p: 0.01, warnings: ["1 value excluded."] });
    expect(output).toEqual({ p: 0.01 });
  });

  it("appends to warnings already present and ignores non-record output", () => {
    expect(
      attachRequestWarnings({ warnings: ["existing"] }, ["new"]),
    ).toEqual({ warnings: ["existing", "new"] });
    expect(attachRequestWarnings([1, 2], ["new"])).toEqual([1, 2]);
  });
});