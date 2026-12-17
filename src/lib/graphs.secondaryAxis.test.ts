import { describe, expect, it } from "vitest";
import {
  buildPlotModel,
  createDefaultGraphStyle,
  resolveGraphStyle,
  withSeriesAxis,
} from "./graphs";
import type {
  GraphSpec,
  GraphStyle,
  Project,
  SheetData,
} from "./model";

function fixture(options: {
  graphType?: GraphSpec["graphType"];
  style?: GraphStyle;
}): { spec: GraphSpec; table: SheetData; project: Project } {
  const table: SheetData = {
    type: "Data",
    id: "table-1",
    title: "XY table",
    tableKind: "xy",
    columns: [
      { id: "x", title: "Dose", kind: "x", values: [1, 2, 3] },
      { id: "y1", title: "Left", kind: "y", values: [1, 2, 3] },
      { id: "y2", title: "Right", kind: "y", values: [10, 20, 30] },
    ],
  };
  const spec: GraphSpec = {
    graphType: options.graphType ?? "scatter",
    xColumnId: "x",
    yColumnIds: ["y1", "y2"],
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: null,
    linkedResultId: null,
    survival: null,
    style: options.style ?? createDefaultGraphStyle(),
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

function yaxisOf(trace: unknown): string | undefined {
  return (trace as { yaxis?: string }).yaxis;
}

describe("secondary axis style resolution", () => {
  it("leaves new fields undefined for legacy styles", () => {
    const { spec } = fixture({});
    const style = resolveGraphStyle({
      ...spec,
      style: createDefaultGraphStyle(),
    });
    expect(style.renderMode).toBeUndefined();
    expect(style.secondaryAxis).toBeUndefined();
  });

  it("parses render mode and secondary axis fields", () => {
    const { spec } = fixture({});
    const style = resolveGraphStyle({
      ...spec,
      style: {
        ...createDefaultGraphStyle(),
        renderMode: "webgl",
        secondaryAxis: {
          seriesIds: ["y2", "y2"],
          title: "Right",
          log: true,
          range: { min: 1, max: 100 },
        },
      },
    });
    expect(style.renderMode).toBe("webgl");
    expect(style.secondaryAxis).toEqual({
      seriesIds: ["y2"],
      title: "Right",
      log: true,
      range: { min: 1, max: 100 },
    });
  });

  it("ignores malformed secondary-axis data", () => {
    const { spec } = fixture({});
    const style = resolveGraphStyle({
      ...spec,
      style: {
        ...createDefaultGraphStyle(),
        secondaryAxis: {
          seriesIds: ["y2", 42],
          range: { min: "low" },
        },
      } as unknown as GraphStyle,
    });
    expect(style.secondaryAxis?.seriesIds).toEqual(["y2"]);
    expect(style.secondaryAxis?.range).toBeUndefined();
  });
});

describe("secondary axis trace/layout building", () => {
  it("assigns yaxis y2 and builds the right axis layout", () => {
    const style: GraphStyle = {
      ...createDefaultGraphStyle(),
      secondaryAxis: {
        seriesIds: ["y2"],
        title: "Right response",
        range: { min: 0, max: 100 },
      },
    };
    const { spec, table, project } = fixture({ style });
    const { data, layout } = successfulModel(spec, table, project);

    expect(yaxisOf(data[0])).toBeUndefined();
    expect(yaxisOf(data[1])).toBe("y2");
    expect(layout.yaxis2).toMatchObject({
      overlaying: "y",
      side: "right",
      type: "linear",
      showgrid: false,
      range: [0, 100],
    });
    expect(
      (layout.yaxis2?.title as { text?: string } | undefined)?.text,
    ).toBe("Right response");
  });

  it("uses a log right axis when requested", () => {
    const style: GraphStyle = {
      ...createDefaultGraphStyle(),
      secondaryAxis: { seriesIds: ["y2"], log: true },
    };
    const { spec, table, project } = fixture({ style });
    const { layout } = successfulModel(spec, table, project);
    expect(layout.yaxis2?.type).toBe("log");
  });

  it("ignores series ids that do not exist", () => {
    const style: GraphStyle = {
      ...createDefaultGraphStyle(),
      secondaryAxis: { seriesIds: ["missing"], title: "Ghost" },
    };
    const { spec, table, project } = fixture({ style });
    const { data, layout } = successfulModel(spec, table, project);
    expect(data.map(yaxisOf)).toEqual([undefined, undefined]);
    expect(layout.yaxis2).toBeUndefined();
  });

  it("ignores unknown ids while keeping valid assignments", () => {
    const style: GraphStyle = {
      ...createDefaultGraphStyle(),
      secondaryAxis: { seriesIds: ["missing", "y1"] },
    };
    const { spec, table, project } = fixture({ style });
    const { data, layout } = successfulModel(spec, table, project);
    expect(yaxisOf(data[0])).toBe("y2");
    expect(yaxisOf(data[1])).toBeUndefined();
    expect(layout.yaxis2).toBeDefined();
  });

  it("omits yaxis2 until at least one series is assigned", () => {
    const style: GraphStyle = {
      ...createDefaultGraphStyle(),
      secondaryAxis: { seriesIds: [] },
    };
    const { spec, table, project } = fixture({ style });
    const { data, layout } = successfulModel(spec, table, project);
    expect(data.map(yaxisOf)).toEqual([undefined, undefined]);
    expect(layout.yaxis2).toBeUndefined();
  });

  it("supports secondary axes on column-based bar traces", () => {
    const style: GraphStyle = {
      ...createDefaultGraphStyle(),
      secondaryAxis: { seriesIds: ["y2"] },
    };
    const { spec, table, project } = fixture({ graphType: "bar", style });
    const { data, layout } = successfulModel(spec, table, project);
    expect(data.map(yaxisOf)).toEqual([undefined, "y2"]);
    expect(layout.yaxis2).toMatchObject({
      overlaying: "y",
      side: "right",
      showgrid: false,
    });
  });
});

describe("withSeriesAxis", () => {
  it("toggles series between left and right", () => {
    let style = createDefaultGraphStyle();
    style = withSeriesAxis(style, "y1", "right");
    expect(style.secondaryAxis?.seriesIds).toEqual(["y1"]);

    style = withSeriesAxis(style, "y2", "right");
    expect(new Set(style.secondaryAxis?.seriesIds)).toEqual(
      new Set(["y1", "y2"]),
    );

    style = withSeriesAxis(style, "y1", "left");
    expect(style.secondaryAxis?.seriesIds).toEqual(["y2"]);

    style = withSeriesAxis(style, "y2", "left");
    expect(style.secondaryAxis?.seriesIds).toEqual([]);
  });

  it("preserves right-axis title/log/range while toggling", () => {
    const initial: GraphStyle = {
      ...createDefaultGraphStyle(),
      secondaryAxis: {
        seriesIds: ["y2"],
        title: "Right",
        log: true,
        range: { min: 1, max: 50 },
      },
    };
    const next = withSeriesAxis(initial, "y1", "right");
    expect(next.secondaryAxis).toMatchObject({
      seriesIds: ["y2", "y1"],
      title: "Right",
      log: true,
      range: { min: 1, max: 50 },
    });
  });
});