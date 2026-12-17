import { describe, expect, it } from "vitest";
import {
  buildPlotModel,
  countPlottedPoints,
  createDefaultGraphStyle,
  pickTraceType,
  resolveGraphStyle,
  tracePointCount,
  WEBGL_POINT_THRESHOLD,
  type YErrorMode,
} from "./graphs";
import type { GraphSpec, Project, SheetData } from "./model";

function fixture(options: {
  pointCount: number;
  yColumns?: { id: string; title: string; values: (number | null)[] }[];
  style?: GraphSpec["style"];
  yError?: YErrorMode;
  xValues?: (number | string | null)[];
}): { spec: GraphSpec; table: SheetData; project: Project } {
  const xValues =
    options.xValues ??
    Array.from({ length: options.pointCount }, (_, index) => index);
  const yColumns = options.yColumns ?? [
    {
      id: "y1",
      title: "Response",
      values: Array.from(
        { length: options.pointCount },
        (_, index) => index * 1.5,
      ),
    },
  ];
  const table: SheetData = {
    type: "Data",
    id: "table-1",
    title: "XY table",
    tableKind: "xy",
    columns: [
      { id: "x", title: "Dose", kind: "x", values: xValues },
      ...yColumns.map((column) => ({
        id: column.id,
        title: column.title,
        kind: "y" as const,
        values: column.values,
      })),
    ],
  };
  const spec: GraphSpec = {
    graphType: "scatter",
    xColumnId: "x",
    yColumnIds: yColumns.map((column) => column.id),
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: null,
    linkedResultId: null,
    survival: null,
    style: options.style ?? createDefaultGraphStyle(),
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

function successfulModel(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
) {
  const result = buildPlotModel(spec, table, project);
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error("expected a plot model");
  }
  return result.model;
}

describe("pickTraceType", () => {
  it("uses SVG at or below the auto threshold", () => {
    expect(pickTraceType("scatter", 0, "auto")).toBe("scatter");
    expect(
      pickTraceType("scatter", WEBGL_POINT_THRESHOLD, "auto"),
    ).toBe("scatter");
  });

  it("uses WebGL above the auto threshold", () => {
    expect(
      pickTraceType("scatter", WEBGL_POINT_THRESHOLD + 1, "auto"),
    ).toBe("scattergl");
    expect(pickTraceType("scatter", 10000, "auto")).toBe("scattergl");
  });

  it("defaults a missing mode to auto", () => {
    expect(pickTraceType("scatter", WEBGL_POINT_THRESHOLD + 1)).toBe(
      "scattergl",
    );
    expect(pickTraceType("scatter", 10)).toBe("scatter");
  });

  it("never switches in svg mode", () => {
    expect(pickTraceType("scatter", 100000, "svg")).toBe("scatter");
    expect(pickTraceType("scattergl", 100000, "svg")).toBe("scatter");
  });

  it("always switches scatter/line traces in webgl mode", () => {
    expect(pickTraceType("scatter", 0, "webgl")).toBe("scattergl");
    expect(pickTraceType("scatter", 10, "webgl")).toBe("scattergl");
    expect(pickTraceType("scattergl", 10, "webgl")).toBe("scattergl");
  });
});

describe("scatter/line render mode", () => {
  it("keeps small data on SVG", () => {
    const { spec, table, project } = fixture({ pointCount: 100 });
    const model = successfulModel(spec, table, project);
    expect(model.data).toHaveLength(1);
    expect(model.data[0].type).toBe("scatter");
  });

  it("renders a 10k-point synthetic dataset with scattergl", () => {
    const { spec, table, project } = fixture({ pointCount: 10000 });
    const model = successfulModel(spec, table, project);
    expect(tracePointCount(model.data)).toBe(10000);
    expect(countPlottedPoints(spec, table)).toBe(10000);
    expect(model.data.map((trace) => trace.type)).toEqual(["scattergl"]);
  });

  it("switches the whole trace set when the total exceeds 4,000", () => {
    const yColumns = [
      {
        id: "y1",
        title: "A",
        values: Array.from({ length: 2500 }, (_, index) => index),
      },
      {
        id: "y2",
        title: "B",
        values: Array.from({ length: 2500 }, (_, index) => index * 2),
      },
    ];
    const { spec, table, project } = fixture({
      pointCount: 2500,
      yColumns,
    });
    const model = successfulModel(spec, table, project);
    expect(tracePointCount(model.data)).toBe(5000);
    expect(model.data.map((trace) => trace.type)).toEqual([
      "scattergl",
      "scattergl",
    ]);
  });

  it("honors the svg and webgl overrides", () => {
    const svg = fixture({
      pointCount: 10000,
      style: { ...createDefaultGraphStyle(), renderMode: "svg" },
    });
    expect(
      successfulModel(svg.spec, svg.table, svg.project).data[0].type,
    ).toBe("scatter");

    const webgl = fixture({
      pointCount: 10,
      style: { ...createDefaultGraphStyle(), renderMode: "webgl" },
    });
    expect(
      successfulModel(webgl.spec, webgl.table, webgl.project).data[0].type,
    ).toBe("scattergl");
  });

  it("keeps error_y arrays intact on scattergl traces", () => {
    const pointCount = WEBGL_POINT_THRESHOLD + 1;
    const xValues = Array.from({ length: pointCount * 2 }, (_, index) =>
      Math.floor(index / 2),
    );
    const values = Array.from({ length: pointCount * 2 }, (_, index) =>
      index % 2 === 0 ? 10 : 14,
    );
    const { spec, table, project } = fixture({
      pointCount,
      xValues,
      yColumns: [{ id: "y1", title: "Response", values }],
      yError: "sd",
    });
    const model = successfulModel(spec, table, project);
    const trace = model.data[0] as unknown as {
      type: string;
      error_y?: { array?: number[]; arrayminus?: number[] };
    };
    expect(trace.type).toBe("scattergl");
    expect(trace.error_y?.array).toHaveLength(pointCount);
    expect(trace.error_y?.arrayminus).toHaveLength(pointCount);
  });

  it("treats missing renderMode as auto for backward compatibility", () => {
    const style = resolveGraphStyle({
      ...fixture({ pointCount: 1 }).spec,
      style: createDefaultGraphStyle(),
    });
    expect(style.renderMode).toBeUndefined();
    expect(style.secondaryAxis).toBeUndefined();
  });
});