import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPTIONS,
  METHODS,
  buildAnalysisRequest,
  methodById,
  type AnalysisOptions,
  type AnalysisSelection,
} from "../lib/analysis";
import type { Column, SheetData, SheetResults } from "../lib/model";
import { buildRefreshRequest, inferAnalysisSource } from "./refresh";

function column(
  id: string,
  title: string,
  kind: Column["kind"],
  values: Column["values"],
): Column {
  return { id, title, kind, values };
}

const table: SheetData = {
  type: "Data",
  id: "table",
  title: "Table",
  tableKind: "multiVariable",
  columns: [
    column("x", "X", "x", [1, 2, 3, 4, 5, 6]),
    column("y1", "Y1", "y", [2, 4, 6, 8, 10, 12]),
    column("y2", "Y2", "y", [1, 3, 2, 5, 4, 6]),
    column("y3", "Y3", "y", [3, 1, 4, 1, 5, 9]),
    column("binary", "Binary", "y", [0, 1, 0, 1, 0, 1]),
    column("labelA", "Label A", "label", ["A", "A", "B", "B", "A", "B"]),
    column("labelB", "Label B", "label", ["U", "V", "U", "V", "U", "V"]),
  ],
};

function selectionFor(methodId: string): AnalysisSelection {
  const base: AnalysisSelection = {
    primary: null,
    secondary: null,
    tertiary: null,
    many: [],
    time: null,
    status: null,
    group: null,
    subject: null,
  };
  const def = methodById(methodId);
  if (def === undefined) {
    throw new Error(`Unknown method ${methodId}`);
  }
  switch (def.mode) {
    case "one":
      return { ...base, primary: "y1" };
    case "two":
      if (
        methodId === "contingency" ||
        methodId === "fisherRxC" ||
        methodId === "mcnemar"
      ) {
        return { ...base, primary: "labelA", secondary: "labelB" };
      }
      if (methodId === "logistic") {
        return { ...base, primary: "binary", secondary: "x" };
      }
      if (methodId === "roc") {
        return { ...base, primary: "y1", secondary: "binary" };
      }
      if (methodId === "routOutlier") {
        return { ...base, primary: "y1", secondary: null };
      }
      if (
        methodId === "linreg" ||
        methodId === "correlate" ||
        methodId === "nlreg"
      ) {
        return { ...base, primary: "x", secondary: "y1" };
      }
      return { ...base, primary: "y1", secondary: "y2" };
    case "three":
      if (methodId === "ancova") {
        return {
          ...base,
          primary: "y1",
          secondary: "x",
          tertiary: "labelA",
        };
      }
      if (methodId === "mixedModel") {
        return {
          ...base,
          primary: "y1",
          secondary: "labelA",
          subject: "labelB",
        };
      }
      if (methodId === "partialCorr") {
        return {
          ...base,
          primary: "y1",
          secondary: "y2",
          tertiary: "y3",
        };
      }
      return {
        ...base,
        primary: "y1",
        secondary: "labelA",
        tertiary: "labelB",
      };    case "many":
      return { ...base, many: ["y1", "y2", "y3"] };
    case "repeated":
      return { ...base, many: ["y1", "y2", "y3"], subject: "labelB" };
    case "survival":
      return {
        ...base,
        time: "x",
        status: "binary",
        group: "labelA",
        many: methodId === "cox" ? ["y2", "y3"] : [],
      };
  }
}

const options: AnalysisOptions = {
  ...DEFAULT_OPTIONS,
  ciWidth: 90,
  welch: false,
  tails: 1,
  mu: 1.5,
  correlationMethod: "spearman",
  nlregModel: "fourPL",
  nlregModelExtended: "gaussian",
  pAdj: "holm",
  exact: true,
  q: 0.05,
  interaction: true,
};

describe("analysis source inference", () => {
  for (const def of METHODS) {
    it(`rebuilds ${def.id} requests`, () => {
      const selection = selectionFor(def.id);
      const request = buildAnalysisRequest(def, table, selection, options);
      const sheet: SheetResults = {
        type: "Results",
        id: `result-${def.id}`,
        title: def.label,
        analysis: {
          method: request.method,
          tableId: table.id,
          params: request.params,
        },
        output: null,
      };

      const source = inferAnalysisSource(sheet, table);
      expect(source).not.toBeNull();
      if (source === null) {
        return;
      }
      if (def.id === "mixedModel") {
        expect(source.selection.subject).toBe("labelB");
        expect(source.selection.tertiary).toBeNull();
      }
      if (def.id === "anovaRepeated" || def.id === "friedman") {
        expect(source.selection.subject).toBe("labelB");
        expect(source.selection.many).toEqual(["y1", "y2", "y3"]);
      }
      if (def.id === "cox") {
        expect(source.selection.many).toEqual(["y2", "y3"]);
      }
      const refresh = buildRefreshRequest(
        { ...sheet, analysis: { ...sheet.analysis, source } },
        table,
      );
      expect(refresh.params).toEqual(request.params);
    });
  }

  it("supports optional ANCOVA groups and ROUT predictors", () => {
    const variants: [string, AnalysisSelection][] = [
      [
        "ancova",
        {
          ...selectionFor("ancova"),
          tertiary: null,
        },
      ],
      [
        "routOutlier",
        {
          ...selectionFor("routOutlier"),
          secondary: "x",
        },
      ],
      [
        "survival",
        {
          ...selectionFor("survival"),
          group: null,
        },
      ],
    ];
    for (const [methodId, selection] of variants) {
      const def = methodById(methodId);
      if (def === undefined) {
        throw new Error(`Unknown method ${methodId}`);
      }
      const request = buildAnalysisRequest(def, table, selection, options);
      const sheet: SheetResults = {
        type: "Results",
        id: `variant-${methodId}`,
        title: def.label,
        analysis: {
          method: request.method,
          tableId: table.id,
          params: request.params,
        },
        output: null,
      };
      const source = inferAnalysisSource(sheet, table);
      expect(source).not.toBeNull();
      if (source === null) {
        continue;
      }
      const refresh = buildRefreshRequest(
        { ...sheet, analysis: { ...sheet.analysis, source } },
        table,
      );
      expect(refresh.params).toEqual(request.params);
    }
  });

  it("prefers the titled column when several columns share values", () => {
    const def = methodById("anovaOne");
    if (def === undefined) {
      throw new Error("anovaOne method missing");
    }
    const duplicated: SheetData = {
      ...table,
      columns: [
        ...table.columns,
        {
          id: "y1-copy",
          title: "Y1 copy",
          kind: "y",
          values: [2, 4, 6, 8, 10, 12],
        },
      ],
    };
    const selection: AnalysisSelection = {
      primary: null,
      secondary: null,
      tertiary: null,
      many: ["y1-copy", "y2"],
      time: null,
      status: null,
      group: null,
      subject: null,
    };
    const request = buildAnalysisRequest(def, duplicated, selection, options);
    const sheet: SheetResults = {
      type: "Results",
      id: "duplicated-anova",
      title: def.label,
      analysis: {
        method: request.method,
        tableId: duplicated.id,
        params: request.params,
      },
      output: null,
    };

    const source = inferAnalysisSource(sheet, duplicated);
    expect(source).not.toBeNull();
    // "Y1" and "Y1 copy" hold identical values; the embedded group title
    // must recover the column that was actually selected.
    expect(source?.selection.many).toEqual(["y1-copy", "y2"]);
    const refresh = buildRefreshRequest(
      { ...sheet, analysis: { ...sheet.analysis, source } },
      duplicated,
    );
    expect(refresh.params).toEqual(request.params);
  });
});