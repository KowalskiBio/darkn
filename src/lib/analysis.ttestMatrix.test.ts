import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPTIONS,
  EMPTY_SELECTION,
  analysisSourceFor,
  buildAnalysisRequest,
  methodById,
  ttestMatrixFamilySize,
  ttestMatrixPairKey,
  ttestMatrixPairsFor,
  type AnalysisOptions,
  type AnalysisSelection,
} from "./analysis";
import type { SheetData, SheetResults } from "./model";
import { buildRefreshRequest } from "../state/refresh";

const table: SheetData = {
  type: "Data",
  id: "screen",
  title: "Screen",
  tableKind: "multiVariable",
  columns: [
    { id: "il6-c", title: "IL6_Control", kind: "y", values: [1, 2, 3] },
    { id: "il6-t", title: "IL6_Treated", kind: "y", values: [2, 3, 4] },
    { id: "tnf-c", title: "TNF_Control", kind: "y", values: [1, 3, 2] },
    { id: "tnf-t", title: "TNF_Treated", kind: "y", values: [2, 4, 3] },
  ],
};

function selection(many: string[]): AnalysisSelection {
  return { ...EMPTY_SELECTION, many };
}

function request(
  selected: AnalysisSelection,
  options: Partial<AnalysisOptions> = {},
  pairOverride?: readonly (readonly [string, string])[],
) {
  const def = methodById("ttestMatrix");
  if (def === undefined) {
    throw new Error("ttestMatrix method missing");
  }
  return buildAnalysisRequest(
    def,
    table,
    selected,
    { ...DEFAULT_OPTIONS, ...options },
    undefined,
    pairOverride,
  );
}

const allFour = selection(["il6-c", "il6-t", "tnf-c", "tnf-t"]);

describe("t-test matrix pairing design (GAP-3)", () => {
  it("keeps the historical all-pairs request when the mode is default", () => {
    const result = request(allFour);
    expect(result.params).not.toHaveProperty("pairs");
    expect(result.params).not.toHaveProperty("pairMode");
    expect(ttestMatrixFamilySize(
      table.columns.map((column) => ({ name: column.title })),
      "all",
    )).toBe(6);
  });

  it("pairs consecutive columns in selection order", () => {
    const result = request(allFour, { ttestMatrixPairMode: "consecutive" });
    expect(result.params).toMatchObject({
      pairMode: "consecutive",
      pairs: [
        ["IL6_Control", "IL6_Treated"],
        ["TNF_Control", "TNF_Treated"],
      ],
    });
  });

  it("pairs by gene/block name with condition words as prefix or suffix", () => {
    expect(ttestMatrixPairKey("IL6_Control")).toBe("il6");
    expect(ttestMatrixPairKey("Treated_IL6")).toBe("il6");
    expect(ttestMatrixPairKey("IL6_Control_dCt")).toBe("il6_dct");

    const prefixTable: SheetData = {
      ...table,
      columns: [
        { id: "c-il6", title: "Control_IL6", kind: "y", values: [1, 2] },
        { id: "t-il6", title: "Treated_IL6", kind: "y", values: [2, 3] },
        { id: "c-tnf", title: "Control_TNF", kind: "y", values: [1, 3] },
        { id: "t-tnf", title: "Treated_TNF", kind: "y", values: [2, 4] },
      ],
    };
    const def = methodById("ttestMatrix");
    if (def === undefined) {
      throw new Error("ttestMatrix method missing");
    }
    const result = buildAnalysisRequest(
      def,
      prefixTable,
      selection(["c-il6", "t-il6", "c-tnf", "t-tnf"]),
      { ...DEFAULT_OPTIONS, ttestMatrixPairMode: "suffix" },
    );
    expect(result.params).toMatchObject({
      pairMode: "suffix",
      pairs: [
        ["Control_IL6", "Treated_IL6"],
        ["Control_TNF", "Treated_TNF"],
      ],
    });
  });

  it("computes family sizes for the dialog", () => {
    const columns = table.columns.map((column) => ({ name: column.title }));
    expect(ttestMatrixFamilySize(columns, "all")).toBe(6);
    expect(ttestMatrixFamilySize(columns, "consecutive")).toBe(2);
    expect(ttestMatrixFamilySize(columns, "suffix")).toBe(2);
    expect(ttestMatrixPairsFor(columns, "suffix")).toEqual([
      ["IL6_Control", "IL6_Treated"],
      ["TNF_Control", "TNF_Treated"],
    ]);
  });

  it("accepts an explicit pairs array and passes it to R", () => {
    const pairs: [string, string][] = [
      ["IL6_Control", "TNF_Control"],
      ["IL6_Treated", "TNF_Treated"],
    ];
    const viaOptions = request(allFour, { pairs });
    expect(viaOptions.params).toMatchObject({ pairs });
    expect(viaOptions.params).not.toHaveProperty("pairMode");

    const viaAlias = request(allFour, { ttestMatrixPairs: pairs });
    expect(viaAlias.params).toMatchObject({ pairs });

    const viaOverride = request(allFour, {}, pairs);
    expect(viaOverride.params).toMatchObject({ pairs });
  });

  it("persists a non-default mode in params and source state for recompute", () => {
    const def = methodById("ttestMatrix");
    if (def === undefined) {
      throw new Error("ttestMatrix method missing");
    }
    const options: AnalysisOptions = {
      ...DEFAULT_OPTIONS,
      ttestMatrixPairMode: "consecutive",
      pAdj: "bh",
    };
    const selected = allFour;
    const original = buildAnalysisRequest(def, table, selected, options);
    expect(original.params).toMatchObject({ pairMode: "consecutive" });

    const source = analysisSourceFor(def, selected, options);
    expect(source).not.toBeNull();
    if (source === null) {
      return;
    }
    const rebuilt = buildAnalysisRequest(
      def,
      table,
      source.selection,
      source.options,
    );
    expect(rebuilt.params).toEqual(original.params);
  });

  it("recomputes the same design through refresh after data changes", () => {
    const def = methodById("ttestMatrix");
    if (def === undefined) {
      throw new Error("ttestMatrix method missing");
    }
    const options: AnalysisOptions = {
      ...DEFAULT_OPTIONS,
      ttestMatrixPairMode: "suffix",
    };
    const original = buildAnalysisRequest(def, table, allFour, options);
    const source = analysisSourceFor(def, allFour, options);
    expect(source).not.toBeNull();
    const sheet: SheetResults = {
      type: "Results",
      id: "matrix",
      title: "Matrix",
      analysis: {
        method: "ttestMatrix",
        tableId: table.id,
        params: original.params,
        source,
      },
      output: null,
    };
    const edited: SheetData = {
      ...table,
      columns: table.columns.map((column) =>
        column.id === "il6-c"
          ? { ...column, values: [10, 20, 30] }
          : column,
      ),
    };

    const refreshed = buildRefreshRequest(sheet, edited);
    expect(refreshed.params).toMatchObject({
      pairMode: "suffix",
      pairs: [
        ["IL6_Control", "IL6_Treated"],
        ["TNF_Control", "TNF_Treated"],
      ],
    });
    expect(refreshed.source.selection.many).toEqual(allFour.many);
    expect(
      (refreshed.params as { columns: { values: number[] }[] }).columns[0]
        .values,
    ).toEqual([10, 20, 30]);
  });

  it("restores explicit pairs from source state", () => {
    const def = methodById("ttestMatrix");
    if (def === undefined) {
      throw new Error("ttestMatrix method missing");
    }
    const options: AnalysisOptions = {
      ...DEFAULT_OPTIONS,
      ttestMatrixPairs: [
        ["IL6_Control", "IL6_Treated"],
        ["TNF_Control", "TNF_Treated"],
      ],
    };
    const original = buildAnalysisRequest(def, table, allFour, options);
    const source = analysisSourceFor(def, allFour, options);
    expect(source).not.toBeNull();
    if (source === null) {
      return;
    }
    const rebuilt = buildAnalysisRequest(
      def,
      table,
      source.selection,
      source.options,
    );
    expect(rebuilt.params).toEqual(original.params);
  });

  it("warns when a consecutive design leaves the last column unpaired", () => {
    const result = request(selection(["il6-c", "il6-t", "tnf-c"]), {
      ttestMatrixPairMode: "consecutive",
    });
    expect(result.warnings.join(" ")).toContain("last selected column");
    expect(result.params).toMatchObject({
      pairs: [["IL6_Control", "IL6_Treated"]],
    });
  });

  it("fails clearly when a pairing mode produces no pairs", () => {
    const oddNames: SheetData = {
      ...table,
      columns: [
        { id: "a", title: "Alpha", kind: "y", values: [1, 2] },
        { id: "b", title: "Beta", kind: "y", values: [2, 3] },
      ],
    };
    const def = methodById("ttestMatrix");
    if (def === undefined) {
      throw new Error("ttestMatrix method missing");
    }
    expect(() =>
      buildAnalysisRequest(
        def,
        oddNames,
        selection(["a", "b"]),
        { ...DEFAULT_OPTIONS, ttestMatrixPairMode: "suffix" },
      ),
    ).toThrow(/No column pairs/);
  });
});