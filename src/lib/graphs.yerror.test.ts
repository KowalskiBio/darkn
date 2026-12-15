import { describe, expect, it } from "vitest";
import {
  buildPlotModel,
  createDefaultGraphStyle,
  groupYByX,
  replicateErrorAmount,
  resolveYError,
  withYError,
  type YErrorMode,
} from "./graphs";
import type { GraphSpec, Project, SheetData } from "./model";
import { parseGraphSpec } from "./persistence";

function fixture(options: {
  graphType?: GraphSpec["graphType"];
  x: (number | string | null)[];
  yColumns: { id: string; title: string; values: (number | null)[] }[];
  yError?: YErrorMode;
}): { spec: GraphSpec; table: SheetData; project: Project } {
  const table: SheetData = {
    type: "Data",
    id: "table-1",
    title: "XY table",
    tableKind: "xy",
    columns: [
      { id: "x", title: "Dose", kind: "x", values: options.x },
      ...options.yColumns.map((column) => ({
        id: column.id,
        title: column.title,
        kind: "y" as const,
        values: column.values,
      })),
    ],
  };
  const spec: GraphSpec = {
    graphType: options.graphType ?? "scatter",
    xColumnId: "x",
    yColumnIds: options.yColumns.map((column) => column.id),
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: null,
    linkedResultId: null,
    survival: null,
    style: createDefaultGraphStyle(),
    ...(options.yError === undefined ? {} : { yError: options.yError }),
  };
  const project: Project = {
    version: 1,
    id: "project-1",
    name: "Test",
    created_at: new Date(0).toISOString(),
    sheets: [table],
  };
  return { spec, table, project };
}

interface TestTrace {
  x: number[];
  y: number[];
  error_y?: {
    visible?: boolean;
    type?: string;
    array?: number[];
    arrayminus?: number[];
  };
}

function successfulTrace(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
): TestTrace {
  const result = buildPlotModel(spec, table, project);
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error("expected a plot model");
  }
  return result.model.data[0] as unknown as TestTrace;
}

describe("groupYByX", () => {
  it("groups finite replicate values by identical numeric X", () => {
    const groups = groupYByX(
      [1, 1, 2, 3, 2, 4, 1],
      [10, 14, 20, 30, 22, null, 12],
    );
    expect(Array.from(groups.entries())).toEqual([
      [1, [10, 14, 12]],
      [2, [20, 22]],
      [3, [30]],
    ]);
  });

  it("ignores non-finite values and unpaired cells", () => {
    const groups = groupYByX(
      [1, 1, 2, Number.NaN, 3],
      [4, Number.POSITIVE_INFINITY, 6],
    );
    expect(Array.from(groups.entries())).toEqual([
      [1, [4]],
      [2, [6]],
    ]);
  });
});

describe("replicateErrorAmount", () => {
  it("computes the sample SD with an n - 1 denominator", () => {
    expect(replicateErrorAmount([1, 2, 3], "sd")).toEqual({
      upper: 1,
      lower: 1,
    });
    const amount = replicateErrorAmount([1, 2, 3, 4], "sd");
    expect(amount?.upper).toBeCloseTo(Math.sqrt(5 / 3), 12);
    expect(amount?.lower).toBeCloseTo(Math.sqrt(5 / 3), 12);
  });

  it("computes SEM as SD / sqrt(n) and CI95 as 1.96 * SEM", () => {
    const sem = replicateErrorAmount([1, 2, 3], "sem");
    const ci = replicateErrorAmount([1, 2, 3], "ci95");
    expect(sem?.upper).toBeCloseTo(1 / Math.sqrt(3), 12);
    expect(ci?.upper).toBeCloseTo(1.96 / Math.sqrt(3), 12);
    expect(ci?.lower).toBeCloseTo(1.96 / Math.sqrt(3), 12);
  });

  it("returns no bar for fewer than two finite replicates", () => {
    expect(replicateErrorAmount([5], "sd")).toBeNull();
    expect(replicateErrorAmount([5, Number.NaN], "sem")).toBeNull();
    expect(replicateErrorAmount([], "ci95")).toBeNull();
  });
});

describe("XY replicate error bars", () => {
  it("defaults to none for old specs and validates the spec option", () => {
    const { spec, table, project } = fixture({
      x: [1, 2],
      yColumns: [{ id: "y", title: "Response", values: [3, 4] }],
    });
    expect(resolveYError(spec)).toBe("none");
    expect(
      resolveYError({ ...spec, yError: "not-a-mode" } as unknown as GraphSpec),
    ).toBe("none");
    const trace = successfulTrace(spec, table, project);
    expect(trace.error_y).toBeUndefined();
  });

  it("keeps the mode available after the document spec is normalized", () => {
    const { spec } = fixture({
      x: [1, 1],
      yColumns: [{ id: "y", title: "Response", values: [2, 4] }],
      yError: "sem",
    });
    const withMode = withYError(spec, "ci95");
    const reloaded = parseGraphSpec(JSON.parse(JSON.stringify(withMode)));
    expect(resolveYError(withMode)).toBe("ci95");
    expect(resolveYError(reloaded)).toBe("ci95");
  });

  it("draws mean points and SEM bars from long-layout replicates", () => {
    const { spec, table, project } = fixture({
      x: [1, 1, 2, 2, 3],
      yColumns: [
        { id: "y", title: "Response", values: [1, 3, 2, 4, 10] },
      ],
      yError: "sem",
    });
    const trace = successfulTrace(spec, table, project);
    expect(trace.x).toEqual([1, 2, 3]);
    expect(trace.y).toEqual([2, 3, 10]);
    expect(trace.error_y?.visible).toBe(true);
    expect(trace.error_y?.array).toEqual([1, 1, 0]);
    expect(trace.error_y?.arrayminus).toEqual([1, 1, 0]);

    // The export path serializes the live Plotly model, so error arrays must
    // be plain JSON data (no typed arrays, Maps, or class instances).
    const serialized = JSON.parse(JSON.stringify(trace)) as TestTrace;
    expect(serialized.error_y?.type).toBe("data");
    expect(serialized.error_y?.array).toEqual([1, 1, 0]);
    expect(serialized.error_y?.arrayminus).toEqual([1, 1, 0]);
  });

  it("treats side-by-side Y columns as replicates when X is unique per row", () => {
    const { spec, table, project } = fixture({
      x: [1, 2],
      yColumns: [
        { id: "a", title: "Rep A", values: [1, 3] },
        { id: "b", title: "Rep B", values: [3, 5] },
      ],
      yError: "sd",
    });
    const trace = successfulTrace(spec, table, project);
    expect(trace.x).toEqual([1, 2]);
    expect(trace.y).toEqual([2, 4]);
    expect(trace.error_y?.array?.[0]).toBeCloseTo(Math.sqrt(2), 12);
    expect(trace.error_y?.array?.[1]).toBeCloseTo(Math.sqrt(2), 12);
  });

  it("keeps error arrays aligned after sorting a line graph by X", () => {
    const { spec, table, project } = fixture({
      graphType: "line",
      x: [2, 1, 2, 1],
      yColumns: [
        { id: "y", title: "Response", values: [1, 10, 3, 20] },
      ],
      yError: "sem",
    });
    const trace = successfulTrace(spec, table, project);
    expect(trace.x).toEqual([1, 2]);
    expect(trace.y).toEqual([15, 2]);
    expect(trace.error_y?.array).toEqual([5, 1]);
    expect(trace.error_y?.arrayminus).toEqual([5, 1]);
  });

  it("omits error_y when no point has a replicate", () => {
    const { spec, table, project } = fixture({
      x: [1, 2, 3],
      yColumns: [{ id: "y", title: "Response", values: [4, 5, 6] }],
      yError: "sd",
    });
    const trace = successfulTrace(spec, table, project);
    expect(trace.error_y).toBeUndefined();
  });
});