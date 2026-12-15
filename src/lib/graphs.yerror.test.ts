import { describe, expect, it } from "vitest";
import {
  buildPlotModel,
  createDefaultGraphStyle,
  groupYByX,
  replicateErrorAmount,
  resolveGraphStyle,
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
interface RowLabelTrace {
  type?: string;
  name?: string;
  x?: number[];
  y?: (number | null)[];
  showlegend?: boolean;
  boxpoints?: string;
  points?: string;
  jitter?: number;
}

interface RowLabelLayout {
  boxmode?: string;
  xaxis?: {
    type?: string;
    tickvals?: number[];
    ticktext?: string[];
  };
  legend?: {
    title?: { text?: string };
  };
  margin?: { t?: number };
}

function rowLabelFixture(graphType: "bar" | "box" | "violin"): {
  spec: GraphSpec;
  table: SheetData;
  project: Project;
} {
  const table: SheetData = {
    type: "Data",
    id: "column-table",
    title: "Column table",
    tableKind: "column",
    columns: [
      {
        id: "labels",
        title: "Treatment",
        kind: "label",
        values: ["Control", "Drug", "Vehicle"],
      },
      {
        id: "a",
        title: "Mouse A",
        kind: "y",
        values: [1, 10, 4],
      },
      {
        id: "b",
        title: "Mouse B",
        kind: "y",
        values: [2, 20, 8],
      },
    ],
  };
  const spec: GraphSpec = {
    graphType,
    xColumnId: null,
    yColumnIds: ["a", "b"],
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: "labels",
    linkedResultId: null,
    survival: null,
    style: createDefaultGraphStyle(),
  };
  const project: Project = {
    version: 1,
    id: "project-row-labels",
    name: "Row labels",
    created_at: new Date(0).toISOString(),
    sheets: [table],
  };
  return { spec, table, project };
}

function successfulModel(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
): { data: RowLabelTrace[]; layout: RowLabelLayout } {
  const result = buildPlotModel(spec, table, project);
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error("expected a plot model");
  }
  return {
    data: result.model.data as unknown as RowLabelTrace[],
    layout: result.model.layout as RowLabelLayout,
  };
}

describe("column table row labels", () => {
  it("uses each row label as the bar category with one series per value column", () => {
    const { spec, table, project } = rowLabelFixture("bar");
    const { data, layout } = successfulModel(spec, table, project);

    expect(data).toHaveLength(2);
    expect(data.map((trace) => trace.name)).toEqual(["Mouse A", "Mouse B"]);
    expect(data.map((trace) => trace.y)).toEqual([
      [1, 10, 4],
      [2, 20, 8],
    ]);
    expect(data[0].x).toHaveLength(3);
    expect(data[1].x).toHaveLength(3);
    // Series sit side-by-side inside each row's category slot.
    expect(data[0].x?.[0]).toBeLessThan(0);
    expect(data[1].x?.[0]).toBeGreaterThan(0);
    expect(data[0].x?.[1]).toBeCloseTo((data[0].x?.[0] ?? 0) + 1, 12);

    expect(layout.xaxis?.type).toBe("linear");
    expect(layout.xaxis?.tickvals).toEqual([0, 1, 2]);
    expect(layout.xaxis?.ticktext).toEqual([
      "Control",
      "Drug",
      "Vehicle",
    ]);
  });

  it("falls back to the first label column for older specs without groupColumnId", () => {
    const { spec, table, project } = rowLabelFixture("bar");
    const { layout } = successfulModel(
      { ...spec, groupColumnId: null },
      table,
      project,
    );
    expect(layout.xaxis?.ticktext).toEqual([
      "Control",
      "Drug",
      "Vehicle",
    ]);
  });

  it("aggregates repeated row labels into box categories", () => {
    const { spec, table, project } = rowLabelFixture("box");
    const repeated: SheetData = {
      ...table,
      columns: table.columns.map((column) =>
        column.id === "labels"
          ? { ...column, values: ["Control", "Control", "Drug"] }
          : column,
      ),
    };
    const { data, layout } = successfulModel(spec, repeated, project);

    expect(data).toHaveLength(2);
    expect(data[0].x).toEqual([0, 0, 1]);
    expect(data[0].y).toEqual([1, 10, 4]);
    expect(layout.boxmode).toBe("group");
    expect(layout.xaxis?.ticktext).toEqual(["Control", "Drug"]);
  });

  it("adds raw points over bars and all box/violin points when enabled", () => {
    const barFixture = rowLabelFixture("bar");
    const barSpec: GraphSpec = {
      ...barFixture.spec,
      style: {
        ...createDefaultGraphStyle(),
        showPoints: true,
      },
    };
    const bar = successfulModel(
      barSpec,
      barFixture.table,
      barFixture.project,
    );
    const barOverlay = bar.data[bar.data.length - 1];
    expect(barOverlay.type).toBe("scatter");
    expect(barOverlay.showlegend).toBe(false);
    expect(barOverlay.y).toEqual([1, 10, 4, 2, 20, 8]);

    const boxFixture = rowLabelFixture("box");
    const box = successfulModel(
      {
        ...boxFixture.spec,
        style: {
          ...createDefaultGraphStyle(),
          showPoints: true,
        },
      },
      boxFixture.table,
      boxFixture.project,
    );
    expect(box.data[0].boxpoints).toBe("all");
    expect(box.data[0].jitter).toBeGreaterThan(0);

    const violinFixture = rowLabelFixture("violin");
    const violin = successfulModel(
      {
        ...violinFixture.spec,
        style: {
          ...createDefaultGraphStyle(),
          showPoints: true,
        },
      },
      violinFixture.table,
      violinFixture.project,
    );
    expect(violin.data[0].points).toBe("all");
  });

  it("renders a legend title and reserves top space to avoid title overlap", () => {
    const { spec, table, project } = rowLabelFixture("bar");
    const style = {
      ...createDefaultGraphStyle(),
      title: { show: true, text: "Figure 1", subtitle: "Mean response" },
      legend: {
        show: true,
        position: "top" as const,
        fontSize: 11,
        title: "Series",
      },
    };
    const withStyle: GraphSpec = { ...spec, style };
    const { layout } = successfulModel(withStyle, table, project);
    expect(layout.legend?.title?.text).toBe("Series");
    // title + subtitle + legend heading all need clearance.
    expect(layout.margin?.t).toBeGreaterThanOrEqual(112);

    const reloaded = parseGraphSpec(JSON.parse(JSON.stringify(withStyle)));
    expect(resolveGraphStyle(reloaded).legend.title).toBe("Series");
    expect(resolveGraphStyle(reloaded).showPoints).toBe(false);
  });
});
