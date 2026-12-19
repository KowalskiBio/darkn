import { describe, expect, it } from "vitest";
import {
  buildPlotModel,
  createDefaultGraphStyle,
  errorColumnForSeries,
  resolveGraphStyle,
  type ErrorAmount,
} from "./graphs";
import type {
  ErrorBarMode,
  GraphSpec,
  GraphStyle,
  Project,
  SheetData,
  SheetResults,
} from "./model";
import { parseGraphSpec } from "./persistence";

function projectWith(sheets: Project["sheets"]): Project {
  return {
    version: 1,
    id: "project-error-bars",
    name: "Error bars",
    created_at: new Date(0).toISOString(),
    sheets,
  };
}

function specWith(partial: Partial<GraphSpec>): GraphSpec {
  return {
    graphType: "bar",
    xColumnId: null,
    yColumnIds: [],
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: null,
    linkedResultId: null,
    survival: null,
    style: createDefaultGraphStyle(),
    ...partial,
  };
}

function columnErrorStyle(
  mode: ErrorBarMode,
  columnIds?: Record<string, string>,
): GraphStyle {
  return {
    ...createDefaultGraphStyle(),
    errorBars: {
      source: "column",
      mode,
      ...(columnIds !== undefined ? { columnIds } : {}),
    },
  };
}

interface ErrorTrace {
  y: (number | null)[];
  error_y?: {
    array?: number[];
    arrayminus?: number[];
  };
}

function firstTrace(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
): ErrorTrace {
  const result = buildPlotModel(spec, table, project);
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error("expected a plot model");
  }
  return result.model.data[0] as unknown as ErrorTrace;
}

const rowLabelTable: SheetData = {
  type: "Data",
  id: "summary",
  title: "Summary",
  tableKind: "column",
  columns: [
    {
      id: "labels",
      title: "Gene",
      kind: "label",
      values: ["IL6", "TNF"],
    },
    {
      id: "il6-mean",
      title: "IL6_Mean",
      kind: "y",
      values: [1, 2],
    },
    {
      id: "il6-sd",
      title: "IL6_SD",
      kind: "y",
      values: [0.1, 0.5],
    },
  ],
};

describe("row-label bar error columns (GAP-7)", () => {
  it("uses the matched error column value at each row, not its average", () => {
    const spec = specWith({
      yColumnIds: ["il6-mean"],
      groupColumnId: "labels",
      style: columnErrorStyle("sd"),
    });
    const project = projectWith([rowLabelTable]);
    const trace = firstTrace(spec, rowLabelTable, project);

    // Before the fix this was [0.3, 0.3] (mean of 0.1 and 0.5).
    expect(trace.error_y?.array).toEqual([0.1, 0.5]);
    expect(trace.error_y?.arrayminus).toEqual([0.1, 0.5]);
  });

  it.each(["sem", "ci95"] as const)(
    "uses the same row-specific column values in %s mode",
    (mode) => {
      const spec = specWith({
        yColumnIds: ["il6-mean"],
        groupColumnId: "labels",
        style: columnErrorStyle(mode),
      });
      const trace = firstTrace(spec, rowLabelTable, projectWith([rowLabelTable]));
      expect(trace.error_y?.array).toEqual([0.1, 0.5]);
      expect(trace.error_y?.arrayminus).toEqual([0.1, 0.5]);
    },
  );

  it("uses an explicit per-series error column override", () => {
    const table: SheetData = {
      ...rowLabelTable,
      columns: [
        ...rowLabelTable.columns,
        {
          id: "other-sd",
          title: "Other_SD",
          kind: "y",
          values: [0.2, 0.4],
        },
      ],
    };
    const style = columnErrorStyle("sd", { "il6-mean": "other-sd" });
    const spec = specWith({
      yColumnIds: ["il6-mean"],
      groupColumnId: "labels",
      style,
    });
    const project = projectWith([table]);

    expect(
      errorColumnForSeries(table, table.columns[1], style)?.id,
    ).toBe("other-sd");
    const trace = firstTrace(spec, table, project);
    expect(trace.error_y?.array).toEqual([0.2, 0.4]);
  });

  it("suppresses the bracket when the override is explicitly none", () => {
    const style = columnErrorStyle("sd", { "il6-mean": "" });
    const spec = specWith({
      yColumnIds: ["il6-mean"],
      groupColumnId: "labels",
      style,
    });
    const project = projectWith([rowLabelTable]);

    expect(
      errorColumnForSeries(rowLabelTable, rowLabelTable.columns[1], style),
    ).toBeUndefined();
    const trace = firstTrace(spec, rowLabelTable, project);
    expect(trace.error_y).toBeUndefined();
  });

  it("reports no bracket when auto-match is ambiguous", () => {
    const table: SheetData = {
      ...rowLabelTable,
      columns: [
        ...rowLabelTable.columns,
        {
          id: "tnf-sd",
          title: "TNF_SD",
          kind: "y",
          values: [0.3, 0.6],
        },
      ],
    };
    const spec = specWith({
      yColumnIds: ["il6-mean"],
      groupColumnId: "labels",
      style: columnErrorStyle("sd"),
    });
    const trace = firstTrace(spec, table, projectWith([table]));
    expect(trace.error_y).toBeUndefined();
  });

  it("keeps the override through style normalization and save/load", () => {
    const style = columnErrorStyle("sd", { "il6-mean": "il6-sd" });
    const spec = specWith({ style: style as GraphSpec["style"] });
    const resolved = resolveGraphStyle(spec);
    expect(resolved.errorBars.columnIds).toEqual({ "il6-mean": "il6-sd" });

    const reloaded = parseGraphSpec(JSON.parse(JSON.stringify(spec)));
    expect(reloaded.style?.errorBars.columnIds).toEqual({
      "il6-mean": "il6-sd",
    });
  });
});

describe("other error-bar paths (audit)", () => {
  it("keeps XY scatter/line errors aligned to their own rows", () => {
    const table: SheetData = {
      type: "Data",
      id: "xy",
      title: "XY",
      tableKind: "xy",
      columns: [
        { id: "x", title: "Dose", kind: "x", values: [1, 2] },
        { id: "mean", title: "IL6_Mean", kind: "y", values: [1, 2] },
        { id: "sd", title: "IL6_SD", kind: "y", values: [0.1, 0.5] },
      ],
    };
    const spec = specWith({
      graphType: "scatter",
      xColumnId: "x",
      yColumnIds: ["mean"],
      style: columnErrorStyle("sd", { mean: "sd" }),
    });
    const trace = firstTrace(spec, table, projectWith([table]));
    expect(trace.error_y?.array).toEqual([0.1, 0.5]);
    expect(trace.error_y?.arrayminus).toEqual([0.1, 0.5]);
  });

  it("keeps a single column-summary bar on the column-level SD", () => {
    const table: SheetData = {
      type: "Data",
      id: "xy",
      title: "XY",
      tableKind: "xy",
      columns: [
        { id: "x", title: "X", kind: "x", values: [1, 2] },
        { id: "mean", title: "IL6_Mean", kind: "y", values: [1, 2] },
        { id: "sd", title: "IL6_SD", kind: "y", values: [0.1, 0.5] },
      ],
    };
    const spec = specWith({
      yColumnIds: ["mean"],
      style: columnErrorStyle("sd"),
    });
    const trace = firstTrace(spec, table, projectWith([table]));
    // One bar for the whole column: the matched SD column's mean is the
    // appropriate summary, unlike the per-row row-label case.
    expect(trace.error_y?.array).toEqual([0.3]);
  });

  it("uses linked ANOVA groupStats for SD, SEM and CI95 modes", () => {
    const result: SheetResults = {
      type: "Results",
      id: "anova",
      title: "ANOVA",
      analysis: { method: "anovaOne", tableId: "summary", params: {} },
      output: {
        groupStats: [
          {
            name: "IL6_Mean",
            n: 4,
            mean: 1,
            sd: 0.2,
            sem: 0.1,
            ciLow: 0.8,
            ciHigh: 1.2,
          },
        ],
      },
    };
    const project = projectWith([rowLabelTable, result]);
    const base = specWith({
      yColumnIds: ["il6-mean"],
      groupColumnId: "labels",
      linkedResultId: "anova",
    });

    const sd = firstTrace(
      {
        ...base,
        style: {
          ...createDefaultGraphStyle(),
          errorBars: { source: "results", mode: "sd" },
        },
      },
      rowLabelTable,
      project,
    );
    expect(sd.error_y?.array).toEqual([0.2, 0.2]);

    const sem = firstTrace(
      {
        ...base,
        style: {
          ...createDefaultGraphStyle(),
          errorBars: { source: "results", mode: "sem" },
        },
      },
      rowLabelTable,
      project,
    );
    expect(sem.error_y?.array).toEqual([0.1, 0.1]);

    const ci = firstTrace(
      {
        ...base,
        style: {
          ...createDefaultGraphStyle(),
          errorBars: { source: "results", mode: "ci95" },
        },
      },
      rowLabelTable,
      project,
    );
    const ciAmount = (ci.error_y?.array ?? []).map((value) =>
      Number(value.toFixed(12)),
    );
    expect(ciAmount).toEqual([0.2, 0.2]);
  });

  it("derives SEM from SD/n for groupStats without a reported SEM", () => {
    const result: SheetResults = {
      type: "Results",
      id: "anova",
      title: "ANOVA",
      analysis: { method: "anovaOne", tableId: "summary", params: {} },
      output: {
        groupStats: [
          {
            name: "IL6_Mean",
            n: 4,
            mean: 1,
            sd: 0.2,
            sem: null,
            ciLow: null,
            ciHigh: null,
          },
        ],
      },
    };
    const project = projectWith([rowLabelTable, result]);
    const spec = specWith({
      yColumnIds: ["il6-mean"],
      groupColumnId: "labels",
      linkedResultId: "anova",
      style: {
        ...createDefaultGraphStyle(),
        errorBars: { source: "results", mode: "sem" },
      },
    });
    const trace = firstTrace(spec, rowLabelTable, project);
    const expected: ErrorAmount = { upper: 0.1, lower: 0.1 };
    expect(trace.error_y?.array?.[0]).toBeCloseTo(expected.upper, 12);
    expect(trace.error_y?.array?.[1]).toBeCloseTo(expected.lower, 12);
  });
});