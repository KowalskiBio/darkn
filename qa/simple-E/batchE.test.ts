// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { loadPlotly } from "../../src/components/PlotlyPlot";
import { dataUrlToBytes, exportSVG } from "../../src/lib/export";
import {
  buildPlotModel,
  computeBracketLayout,
  countPlottedPoints,
  createDefaultGraphStyle,
  parsePairwiseComparisons,
  tracePointCount,
  WEBGL_POINT_THRESHOLD,
  withYError,
  type PlotModel,
} from "../../src/lib/graphs";
import { buildLayoutFigure } from "../../src/lib/layout";
import {
  createEmptyGraphSpec,
  type GraphSpec,
  type Project,
  type SheetData,
  type SheetGraph,
  type SheetLayout,
  type SheetResults,
} from "../../src/lib/model";
import { applyTemplate, type GraphTemplate } from "../../src/lib/templates";

// plotly.js (via mapbox-gl) creates a worker blob at import time.
Object.defineProperty(URL, "createObjectURL", {
  configurable: true,
  writable: true,
  value: () => "blob:vitest-mock",
});
Object.defineProperty(URL, "revokeObjectURL", {
  configurable: true,
  writable: true,
  value: () => undefined,
});

// Plotly's violin renderer measures SVG paths. jsdom has no geometry engine;
// this deterministic stub lets the real Plotly renderer exercise the trace.
Object.defineProperty(SVGElement.prototype, "getTotalLength", {
  configurable: true,
  writable: true,
  value: () => 100,
});

/* ------------------------------- fixtures ------------------------------ */

function projectWith(...sheets: Project["sheets"]): Project {
  return {
    version: 1,
    id: "project-e",
    name: "Batch E",
    created_at: "2026-01-01T00:00:00.000Z",
    sheets,
  };
}

function column(
  id: string,
  title: string,
  kind: "x" | "y" | "label",
  values: (number | string | null)[],
): SheetData["columns"][number] {
  return { id, title, kind, values } as SheetData["columns"][number];
}

function xyTable(
  xValues: (number | string | null)[],
  yValues: (number | null)[],
  yTitle = "Response",
): SheetData {
  return {
    type: "Data",
    id: "xy-table",
    title: "XY table",
    tableKind: "xy",
    columns: [
      column("x", "Dose", "x", xValues),
      column("y", yTitle, "y", yValues),
    ],
  };
}

function graph(
  id: string,
  tableId: string,
  title: string,
  spec: GraphSpec,
): SheetGraph {
  return { type: "Graph", id, title, tableId, spec };
}

function scatterSpec(style = createDefaultGraphStyle()): GraphSpec {
  return {
    ...createEmptyGraphSpec("scatter"),
    xColumnId: "x",
    yColumnIds: ["y"],
    style,
  };
}

function okModel(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
  title = "Graph",
): PlotModel {
  const result = buildPlotModel(spec, table, project, title);
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.model;
}

function errorFor(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
): string {
  const result = buildPlotModel(spec, table, project, "Graph");
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error("expected the graph build to fail");
  }
  return result.error;
}

async function render(model: PlotModel): Promise<HTMLElement> {
  const plotly = await loadPlotly();
  const div = document.createElement("div");
  document.body.appendChild(div);
  await plotly.react(div, model.data, model.layout, model.config);
  return div;
}

interface FullLayoutSnapshot {
  xaxis: { range: number[] };
  yaxis?: { range: number[]; side?: string; title?: { text?: string } };
  yaxis2?: { range: number[]; side?: string; title?: { text?: string } };
}

function fullLayout(div: HTMLElement): FullLayoutSnapshot {
  return (
    div as unknown as { _fullLayout: FullLayoutSnapshot }
  )._fullLayout;
}

// Captured from `Rscript r/darkn.R` with the project's actual anovaOne contract.
const R_ANOVA_3 = {
  f: 62.9999999999999,
  df1: 2,
  df2: 6,
  p: 9.39143501126976e-05,
  pAdj: "tukey",
  table: [
    { source: "Between groups", df: 2, ss: 126, ms: 63, f: 62.9999999999999, p: 9.39143501126976e-05 },
    { source: "Within groups", df: 6, ss: 6.00000000000001, ms: 1, f: null, p: null },
    { source: "Total", df: 8, ss: 132, ms: null, f: null, p: null },
  ],
  tukey: [
    { group1: "Drug", group2: "Control", diff: 9, ciLow: 6.4947644179575, ciHigh: 11.5052355820425, pAdj: 8.18159809179431e-05 },
    { group1: "Vehicle", group2: "Control", diff: 3, ciLow: 0.494764417957497, ciHigh: 5.5052355820425, pAdj: 0.0242290534126028 },
    { group1: "Vehicle", group2: "Drug", diff: -6, ciLow: -8.5052355820425, ciHigh: -3.4947644179575, pAdj: 0.000794217905730421 },
  ],
  groupStats: [
    { name: "Control", n: 3, mean: 2, sd: 1 },
    { name: "Drug", n: 3, mean: 11, sd: 1 },
    { name: "Vehicle", n: 3, mean: 5, sd: 1 },
  ],
};

const R_ANOVA_2_SIGNIFICANT = {
  f: 121.5,
  df1: 1,
  df2: 4,
  p: 0.00038506771136654,
  pAdj: "tukey",
  table: [],
  tukey: [
    {
      group1: "Drug",
      group2: "Control",
      diff: 9,
      ciLow: 6.73303223396574,
      ciHigh: 11.2669677660343,
      pAdj: 0.000387991094089934,
    },
  ],
  groupStats: [
    { name: "Control", n: 3, mean: 2, sd: 1 },
    { name: "Drug", n: 3, mean: 11, sd: 1 },
  ],
};

const R_ANOVA_2_NON_SIGNIFICANT = {
  f: 1.5,
  df1: 1,
  df2: 4,
  p: 0.287864134726691,
  pAdj: "tukey",
  table: [],
  tukey: [
    {
      group1: "Drug",
      group2: "Control",
      diff: 1,
      ciLow: -1.26696776603426,
      ciHigh: 3.26696776603426,
      pAdj: 0.2878644043615,
    },
  ],
  groupStats: [
    { name: "Control", n: 3, mean: 2, sd: 1 },
    { name: "Drug", n: 3, mean: 3, sd: 1 },
  ],
};

// Captured from the real survival method with every observation censored.
const R_SURVIVAL_ALL_CENSORED = {
  curves: [
    {
      name: "All",
      times: [1, 2, 3, 4],
      surv: [1, 1, 1, 1],
      nCensor: [1, 1, 1, 1],
    },
  ],
  medians: [{ name: "All", median: null }],
  atRisk: [
    { name: "All", timePoints: [1, 2, 3, 4], atRisk: [4, 3, 2, 1] },
  ],
};

function anovaTable(): SheetData {
  return {
    type: "Data",
    id: "anova-table",
    title: "One-way data",
    tableKind: "column",
    columns: [
      column("control", "Control", "y", [1, 2, 3]),
      column("drug", "Drug", "y", [10, 11, 12]),
      column("vehicle", "Vehicle", "y", [4, 5, 6]),
    ],
  };
}

function anovaResult(output: unknown): SheetResults {
  return {
    type: "Results",
    id: "anova-result",
    title: "One-way ANOVA",
    analysis: {
      method: "anovaOne",
      tableId: "anova-table",
      params: {},
    },
    output,
  };
}

function anovaGraphSpec(outputStyle: "results" | "none" = "results"): GraphSpec {
  const style = createDefaultGraphStyle();
  style.errorBars = { source: outputStyle, mode: "sem" };
  style.significance = { show: true, showNs: false };
  return {
    ...createEmptyGraphSpec("bar"),
    yColumnIds: ["control", "drug", "vehicle"],
    linkedResultId: "anova-result",
    style,
  };
}

/* ------------------------------- S071–S085 ----------------------------- */

describe("S071 — graph on an empty table", () => {
  it("returns informative errors instead of a successful empty plot", () => {
    const table = xyTable([], []);
    const project = projectWith(table);
    for (const graphType of ["scatter", "line", "bar", "box", "violin"] as const) {
      const spec: GraphSpec = {
        ...createEmptyGraphSpec(graphType),
        xColumnId: "x",
        yColumnIds: ["y"],
      };
      const error = errorFor(spec, table, project);
      expect(error.length).toBeGreaterThan(0);
      expect(error).not.toMatch(/undefined|NaN/i);
    }
    expect(
      errorFor(
        { ...createEmptyGraphSpec("scatter"), xColumnId: "x", yColumnIds: ["y"] },
        table,
        project,
      ),
    ).toBe("No rows have numeric X and Y values for this graph.");
    expect(
      errorFor(
        { ...createEmptyGraphSpec("bar"), yColumnIds: ["y"] },
        table,
        project,
      ),
    ).toBe("The selected columns contain no numeric values to plot.");
    expect(
      errorFor(
        { ...createEmptyGraphSpec("survival"), survival: null },
        table,
        project,
      ),
    ).toContain("No survival output is stored");
  });

  it("also rejects a table whose columns have zero rows", () => {
    const table: SheetData = {
      type: "Data",
      id: "empty",
      title: "Empty",
      tableKind: "xy",
      columns: [
        column("x", "X", "x", []),
        column("y", "Y", "y", []),
      ],
    };
    expect(errorFor(scatterSpec(), table, projectWith(table))).toContain(
      "No rows have numeric X and Y values",
    );
  });
});

describe("S072 — graph with exactly one point", () => {
  it("keeps the point and lets Plotly choose a finite non-degenerate range", async () => {
    const table = xyTable([2.5], [7]);
    const model = okModel(scatterSpec(), table, projectWith(table));
    expect(model.data).toHaveLength(1);
    const trace = model.data[0] as unknown as {
      type: string;
      mode: string;
      x: number[];
      y: number[];
      marker: { size: number };
    };
    expect(trace).toMatchObject({
      type: "scatter",
      mode: "markers",
      x: [2.5],
      y: [7],
    });
    expect(trace.marker.size).toBeGreaterThan(0);
    expect(tracePointCount(model.data)).toBe(1);

    const div = await render(model);
    const ranges = fullLayout(div);
    expect(ranges.xaxis.range[0]).toBeLessThan(2.5);
    expect(ranges.xaxis.range[1]).toBeGreaterThan(2.5);
    expect(ranges.yaxis?.range[0]).toBeLessThan(7);
    expect(ranges.yaxis?.range[1]).toBeGreaterThan(7);
    expect(div.querySelectorAll("path.point")).toHaveLength(1);
    expect(div.querySelector("svg.main-svg")?.outerHTML).not.toContain("NaN");
  });
});

describe("S073 — 10k-point scatter switches to WebGL", () => {
  it("builds one scattergl trace and counts all 10,000 points", () => {
    const x = Array.from({ length: 10_000 }, (_, index) => index);
    const y = x.map((value) => Math.sin(value / 100) * 100);
    const table = xyTable(x, y);
    const model = okModel(scatterSpec(), table, projectWith(table));
    expect(tracePointCount(model.data)).toBe(10_000);
    expect(countPlottedPoints(scatterSpec(), table)).toBe(10_000);
    expect(model.data.map((trace) => trace.type)).toEqual(["scattergl"]);
    const trace = model.data[0] as unknown as { x: number[]; y: number[] };
    expect(trace.x).toHaveLength(10_000);
    expect(trace.y).toHaveLength(10_000);
    expect(trace.y.every(Number.isFinite)).toBe(true);
  });

  it("stays SVG at the threshold and honors explicit SVG/WebGL overrides", () => {
    const atThreshold = xyTable(
      Array.from({ length: WEBGL_POINT_THRESHOLD }, (_, index) => index),
      Array.from({ length: WEBGL_POINT_THRESHOLD }, (_, index) => index),
    );
    expect(
      okModel(scatterSpec(), atThreshold, projectWith(atThreshold)).data[0].type,
    ).toBe("scatter");

    const svgStyle = createDefaultGraphStyle();
    svgStyle.renderMode = "svg";
    const svgTable = xyTable(
      Array.from({ length: WEBGL_POINT_THRESHOLD + 1 }, (_, index) => index),
      Array.from({ length: WEBGL_POINT_THRESHOLD + 1 }, (_, index) => index),
    );
    expect(
      okModel(scatterSpec(svgStyle), svgTable, projectWith(svgTable)).data[0].type,
    ).toBe("scatter");

    const webglStyle = createDefaultGraphStyle();
    webglStyle.renderMode = "webgl";
    const small = xyTable([1, 2], [3, 4]);
    expect(
      okModel(scatterSpec(webglStyle), small, projectWith(small)).data[0].type,
    ).toBe("scattergl");
  });
});

describe("S074 — bar chart with row labels and missing values", () => {
  it("keeps gaps as null and uses stable labels without inventing zeros", () => {
    const table: SheetData = {
      type: "Data",
      id: "column-table",
      title: "Column table",
      tableKind: "column",
      columns: [
        column("labels", "Treatment", "label", [
          "Control",
          "",
          "Vehicle",
          "Empty",
        ]),
        column("a", "Mouse A", "y", [1, null, 4, null]),
        column("b", "Mouse B", "y", [2, 20, null, null]),
      ],
    };
    const spec: GraphSpec = {
      ...createEmptyGraphSpec("bar"),
      yColumnIds: ["a", "b"],
      groupColumnId: "labels",
    };
    const model = okModel(spec, table, projectWith(table));
    const traces = model.data as unknown as {
      type: string;
      x: number[];
      y: (number | null)[];
    }[];
    expect(traces).toHaveLength(2);
    expect(traces.map((trace) => trace.type)).toEqual(["bar", "bar"]);
    expect(traces[0].y).toEqual([1, null, 4, null]);
    expect(traces[1].y).toEqual([2, 20, null, null]);
    for (const trace of traces) {
      expect(trace.x).toHaveLength(4);
      expect(trace.x.every(Number.isFinite)).toBe(true);
      expect(trace.y.some((value) => Number.isNaN(value))).toBe(false);
    }
    expect(model.layout.xaxis).toMatchObject({
      tickvals: [0, 1, 2, 3],
      ticktext: ["Control", "Row 2", "Vehicle", "Empty"],
    });
    expect(model.groupExtents?.[1]).toMatchObject({
      names: ["Row 2"],
      top: 20,
    });
    expect(model.groupExtents?.[3]).toMatchObject({
      names: ["Empty"],
      top: 0,
      bottom: 0,
      includeZero: true,
    });
  });
});

describe("S075 — replicate error bars when some X have n=1", () => {
  it("plots the singleton mean with a zero-height error entry", () => {
    const table = xyTable(
      [1, 1, 2, 3, 3, 3],
      [1, 3, 10, 2, 4, 9],
    );
    const spec = withYError(
      { ...createEmptyGraphSpec("scatter"), xColumnId: "x", yColumnIds: ["y"] },
      "sem",
    );
    const trace = okModel(spec, table, projectWith(table)).data[0] as unknown as {
      x: number[];
      y: number[];
      error_y?: {
        visible: boolean;
        symmetric: boolean;
        array: number[];
        arrayminus: number[];
      };
    };
    expect(trace.x).toEqual([1, 2, 3]);
    expect(trace.y).toEqual([2, 10, 5]);
    expect(trace.error_y?.visible).toBe(true);
    expect(trace.error_y?.symmetric).toBe(false);
    expect(trace.error_y?.array).toHaveLength(3);
    expect(trace.error_y?.arrayminus).toHaveLength(3);
    expect(trace.error_y?.array[0]).toBeCloseTo(1, 12);
    expect(trace.error_y?.array[1]).toBe(0);
    expect(trace.error_y?.array[2]).toBeCloseTo(Math.sqrt(13 / 3), 12);
    expect(trace.error_y?.arrayminus).toEqual(trace.error_y?.array);
  });

  it("omits error_y entirely when every X is a singleton", () => {
    const table = xyTable([1, 2, 3], [4, 5, 6]);
    const spec = withYError(
      { ...createEmptyGraphSpec("scatter"), xColumnId: "x", yColumnIds: ["y"] },
      "sd",
    );
    const trace = okModel(spec, table, projectWith(table)).data[0] as unknown as {
      x: number[];
      y: number[];
      error_y?: unknown;
    };
    expect(trace.x).toEqual([1, 2, 3]);
    expect(trace.y).toEqual([4, 5, 6]);
    expect(trace.error_y).toBeUndefined();
  });
});

describe("S076 — significance brackets from linked ANOVA Tukey", () => {
  it("uses the real Tukey rows and keeps brackets inside the rendered range", async () => {
    const table = anovaTable();
    const result = anovaResult(R_ANOVA_3);
    const project = projectWith(table, result);
    const spec = anovaGraphSpec("results");
    const model = okModel(spec, table, project, "ANOVA bars");

    const comparisons = parsePairwiseComparisons(
      result.output,
      result.analysis.method,
    );
    expect(comparisons).toHaveLength(3);
    const expected = computeBracketLayout(
      model.groupExtents ?? [],
      comparisons,
      { showNs: false, logScale: false, fontSize: 12 },
    );
    expect(expected.brackets).toHaveLength(3);
    expect(
      expected.brackets.map((bracket) => bracket.label).sort(),
    ).toEqual(["*", "***", "***"]);
    expect(model.groupExtents?.map((group) => group.names[0])).toEqual([
      "Control",
      "Drug",
      "Vehicle",
    ]);

    const traces = model.data as unknown as {
      error_y?: { array: number[]; arrayminus: number[] };
    }[];
    expect(traces).toHaveLength(3);
    for (const trace of traces) {
      expect(trace.error_y?.array[0]).toBeCloseTo(1 / Math.sqrt(3), 12);
      expect(trace.error_y?.arrayminus[0]).toBeCloseTo(1 / Math.sqrt(3), 12);
    }

    expect(model.layout.shapes).toHaveLength(3);
    expect(model.layout.annotations).toHaveLength(3);
    expect(model.layout.yaxis?.autorange).toBe(false);
    const configuredRange = model.layout.yaxis?.range as number[];
    expect(configuredRange[0]).toBe(0);
    expect(configuredRange[1]).toBeCloseTo(expected.yMax, 10);
    for (const bracket of expected.brackets) {
      expect(bracket.y).toBeLessThanOrEqual(configuredRange[1]);
    }

    const div = await render(model);
    const renderedRange = fullLayout(div).yaxis?.range;
    expect(renderedRange?.[0]).toBeCloseTo(configuredRange[0], 8);
    expect(renderedRange?.[1]).toBeCloseTo(configuredRange[1], 8);
    expect(div.querySelector("svg.main-svg")?.outerHTML).not.toContain("NaN");
  });
});

describe("S077 — brackets when only one comparison exists", () => {
  function twoGroupTable(second: number[]): SheetData {
    return {
      type: "Data",
      id: "anova-table",
      title: "Two groups",
      tableKind: "column",
      columns: [
        column("control", "Control", "y", [1, 2, 3]),
        column("drug", "Drug", "y", second),
      ],
    };
  }

  function twoGroupSpec(showNs: boolean): GraphSpec {
    const style = createDefaultGraphStyle();
    style.errorBars = { source: "results", mode: "sem" };
    style.significance = { show: true, showNs };
    return {
      ...createEmptyGraphSpec("bar"),
      yColumnIds: ["control", "drug"],
      linkedResultId: "anova-result",
      style,
    };
  }

  it("draws exactly one bracket for a one-row Tukey payload", () => {
    const table = twoGroupTable([10, 11, 12]);
    const result = anovaResult(R_ANOVA_2_SIGNIFICANT);
    const model = okModel(
      twoGroupSpec(false),
      table,
      projectWith(table, result),
    );
    expect(
      parsePairwiseComparisons(result.output, result.analysis.method),
    ).toHaveLength(1);
    expect(model.layout.shapes).toHaveLength(1);
    expect(model.layout.annotations).toHaveLength(1);
    expect(model.layout.annotations?.[0]).toMatchObject({ text: "***" });
    expect(model.layout.yaxis?.autorange).toBe(false);
  });

  it("omits a non-significant single comparison unless showNs is enabled", () => {
    const table = twoGroupTable([2, 3, 4]);
    const result = anovaResult(R_ANOVA_2_NON_SIGNIFICANT);
    const hidden = okModel(
      twoGroupSpec(false),
      table,
      projectWith(table, result),
    );
    expect(hidden.layout.shapes).toBeUndefined();
    expect(hidden.layout.annotations).toBeUndefined();
    expect(hidden.layout.yaxis?.autorange).toBe(true);
    expect(hidden.layout.yaxis?.range).toBeUndefined();

    const shown = okModel(
      twoGroupSpec(true),
      table,
      projectWith(table, result),
    );
    expect(shown.layout.shapes).toHaveLength(1);
    expect(shown.layout.annotations).toHaveLength(1);
    expect(shown.layout.annotations?.[0]).toMatchObject({ text: "ns" });
  });
});

describe("S078 — log axis with negative values present", () => {
  it("plots only positive points on a log axis without NaN geometry", async () => {
    const table = xyTable([1, 2, 3, 4], [-5, 0, 1, 100]);
    const style = createDefaultGraphStyle();
    style.yAxis = { ...style.yAxis, scale: "log10" };
    const model = okModel(scatterSpec(style), table, projectWith(table));
    const trace = model.data[0] as unknown as { x: number[]; y: number[] };
    expect(trace.x).toEqual([1, 2, 3, 4]);
    expect(trace.y).toEqual([-5, 0, 1, 100]);
    expect(model.layout.yaxis?.type).toBe("log");

    const div = await render(model);
    const renderedPoints = div.querySelectorAll("path.point");
    expect(renderedPoints).toHaveLength(2);
    expect(div.querySelector("svg.main-svg")?.outerHTML).not.toContain("NaN");
    const range = fullLayout(div).yaxis?.range;
    expect(range?.every(Number.isFinite)).toBe(true);
  });

  it("fails informatively instead of succeeding with a blank all-negative log plot", () => {
    const table = xyTable([1, 2, 3], [-5, -2, -1]);
    const style = createDefaultGraphStyle();
    style.yAxis = { ...style.yAxis, scale: "log10" };
    expect(errorFor(scatterSpec(style), table, projectWith(table))).toBe(
      "No positive values are available for the logarithmic Y axis.",
    );

    const xStyle = createDefaultGraphStyle();
    xStyle.xAxis = { ...xStyle.xAxis, scale: "log10" };
    const xTable: SheetData = {
      ...xyTable([1, 2, 3], [1, 2, 3]),
      columns: [
        column("x", "Dose", "x", [-3, -2, -1]),
        column("y", "Response", "y", [1, 2, 3]),
      ],
    };
    expect(errorFor(scatterSpec(xStyle), xTable, projectWith(xTable))).toBe(
      "No positive values are available for the logarithmic X axis.",
    );
  });
});

describe("S079 — secondary axis with a single series", () => {
  it("renders a lone series assigned to y2 on the right without a phantom left axis", async () => {
    const table = xyTable([1, 2, 3], [10, 20, 30], "Right series");
    const style = createDefaultGraphStyle();
    style.secondaryAxis = { seriesIds: ["y"], title: "Right axis" };
    const model = okModel(scatterSpec(style), table, projectWith(table));
    expect(model.data[0]).toMatchObject({ yaxis: "y2" });
    expect(model.layout.yaxis2).toMatchObject({
      overlaying: "y",
      side: "right",
      type: "linear",
    });
    expect(model.layout.yaxis2?.title).toMatchObject({ text: "Right axis" });

    const div = await render(model);
    const layout = fullLayout(div);
    expect(layout.yaxis).toBeUndefined();
    expect(layout.yaxis2?.side).toBe("right");
    expect(layout.yaxis2?.title?.text).toBe("Right axis");
    expect(layout.yaxis2?.range.every(Number.isFinite)).toBe(true);
    expect(div.querySelectorAll(".y2").length).toBeGreaterThan(0);
    expect(div.querySelector("svg.main-svg")?.outerHTML).not.toContain("NaN");
  });

  it("keeps independent left and right axes when one of two series is assigned", async () => {
    const table: SheetData = {
      type: "Data",
      id: "two-axis",
      title: "Two axis",
      tableKind: "xy",
      columns: [
        column("x", "X", "x", [1, 2, 3]),
        column("left", "Left", "y", [1, 2, 3]),
        column("right", "Right", "y", [100, 200, 300]),
      ],
    };
    const style = createDefaultGraphStyle();
    style.secondaryAxis = { seriesIds: ["right"], title: "Right axis" };
    const spec: GraphSpec = {
      ...createEmptyGraphSpec("scatter"),
      xColumnId: "x",
      yColumnIds: ["left", "right"],
      style,
    };
    const model = okModel(spec, table, projectWith(table));
    expect(
      model.data.map((trace) => (trace as { yaxis?: string }).yaxis),
    ).toEqual([undefined, "y2"]);

    const div = await render(model);
    const layout = fullLayout(div);
    expect(layout.yaxis?.range.every(Number.isFinite)).toBe(true);
    expect(layout.yaxis2?.range.every(Number.isFinite)).toBe(true);
    expect(layout.yaxis2?.side).toBe("right");
    expect(layout.yaxis?.range).not.toEqual(layout.yaxis2?.range);
  });
});

describe("S080 — annotations placed, then data is rescaled", () => {
  it("keeps data-coordinate annotations at their stored coordinates", async () => {
    const original = xyTable([1, 2, 3], [1, 2, 3]);
    const spec: GraphSpec = {
      ...createEmptyGraphSpec("scatter"),
      xColumnId: "x",
      yColumnIds: ["y"],
      annotations: [
        { kind: "text", x: 2, y: 2, text: "peak", axis: "xy" },
        { kind: "line", x: 2, y: 2, x2: 3, y2: 3, axis: "xy" },
      ],
    };
    const before = okModel(spec, original, projectWith(original));
    expect(before.layout.annotations?.[0]).toMatchObject({
      x: 2,
      y: 2,
      xref: "x",
      yref: "y",
      text: "peak",
    });
    await render(before);

    const rescaled: SheetData = {
      ...original,
      columns: [
        column("x", "Dose", "x", [100, 200, 300]),
        column("y", "Response", "y", [1000, 2000, 3000]),
      ],
    };
    const after = okModel(spec, rescaled, projectWith(rescaled));
    expect(after.data[0]).toMatchObject({
      x: [100, 200, 300],
      y: [1000, 2000, 3000],
    });
    expect(after.layout.annotations?.[0]).toMatchObject({
      x: 2,
      y: 2,
      xref: "x",
      yref: "y",
      text: "peak",
    });
    expect(after.layout.shapes?.[0]).toMatchObject({
      x0: 2,
      y0: 2,
      x1: 3,
      y1: 3,
      xref: "x",
      yref: "y",
    });
    const div = await render(after);
    const ranges = fullLayout(div);
    expect(ranges.xaxis.range.every(Number.isFinite)).toBe(true);
    expect(ranges.yaxis?.range.every(Number.isFinite)).toBe(true);
    expect(div.querySelector("svg.main-svg")?.outerHTML).not.toContain("NaN");
  });
});

describe("S081 — apply a bar-chart template to a scatter graph", () => {
  it("changes graph type and presentation while preserving bindings and title", () => {
    const table = xyTable([1, 2, 3, 4], [1, 2, 3, 4]);
    const targetStyle = createDefaultGraphStyle();
    targetStyle.title = {
      show: true,
      text: "Original title",
      subtitle: "Keep me",
    };
    targetStyle.series.markerSize = 3;
    const target: GraphSpec = {
      ...createEmptyGraphSpec("scatter"),
      xColumnId: "x",
      yColumnIds: ["y"],
      linkedResultId: "linked-result",
      survival: { cached: true },
      style: targetStyle,
      annotations: [{ kind: "text", x: 1, y: 1, text: "old" }],
    };
    const templateStyle = createDefaultGraphStyle();
    templateStyle.series = {
      ...templateStyle.series,
      palette: "classic",
      markerSize: 14,
    };
    templateStyle.title = {
      show: true,
      text: "Template title must not win",
      subtitle: "",
    };
    const template: GraphTemplate = {
      id: "template-bar",
      name: "Publication bars",
      createdAt: "2026-01-01T00:00:00.000Z",
      graphType: "bar",
      style: templateStyle,
      annotations: [
        { kind: "text", x: 0.5, y: 0.9, text: "Template note", axis: "paper" },
      ],
    };

    const applied = applyTemplate(target, template);
    expect(applied.graphType).toBe("bar");
    expect(applied.xColumnId).toBe("x");
    expect(applied.yColumnIds).toEqual(["y"]);
    expect(applied.linkedResultId).toBe("linked-result");
    expect(applied.survival).toEqual({ cached: true });
    expect(applied.style?.series.palette).toBe("classic");
    expect(applied.style?.series.markerSize).toBe(14);
    expect(applied.style?.title).toEqual(targetStyle.title);
    expect(applied.annotations).toEqual(template.annotations);

    const model = okModel(applied, table, projectWith(table), "Original title");
    expect(model.data[0]).toMatchObject({
      type: "bar",
      y: [2.5],
      marker: { color: "#1f77b4" },
    });
    expect(model.layout.title).toMatchObject({ text: "Original title" });
    expect(model.layout.annotations?.[0]).toMatchObject({
      text: "Template note",
      xref: "paper",
      yref: "paper",
    });
  });
});

describe("S082 — template applied, then the source table is edited", () => {
  it("keeps the template style and bindings while the rebuilt trace uses new values", () => {
    const table = xyTable([1, 2, 3], [2, 4, 6]);
    const target: GraphSpec = {
      ...createEmptyGraphSpec("scatter"),
      xColumnId: "x",
      yColumnIds: ["y"],
    };
    const templateStyle = createDefaultGraphStyle();
    templateStyle.series = {
      ...templateStyle.series,
      palette: "grayscale",
    };
    const template: GraphTemplate = {
      id: "template-gray-bars",
      name: "Gray bars",
      createdAt: "2026-01-01T00:00:00.000Z",
      graphType: "bar",
      style: templateStyle,
      annotations: [
        { kind: "text", x: 0.5, y: 0.5, text: "note", axis: "paper" },
      ],
    };
    const applied = applyTemplate(target, template);
    const before = okModel(applied, table, projectWith(table));
    expect(before.data[0]).toMatchObject({ type: "bar", y: [4] });

    const edited: SheetData = {
      ...table,
      columns: [
        column("x", "Dose", "x", [1, 2, 3, 4]),
        column("y", "Response", "y", [10, 20, 30, 41]),
      ],
    };
    const after = okModel(applied, edited, projectWith(edited));
    expect(after.data[0]).toMatchObject({
      type: "bar",
      y: [25.25],
      marker: { color: "#111111" },
    });
    expect(after.layout.annotations?.[0]).toMatchObject({ text: "note" });
    expect(applied.yColumnIds).toEqual(["y"]);
    expect(applied.graphType).toBe("bar");
  });
});

describe("S083 — violin with n=2 per group", () => {
  it("builds and renders both two-point violins without non-finite paths", async () => {
    const table: SheetData = {
      type: "Data",
      id: "violin-table",
      title: "Tiny groups",
      tableKind: "column",
      columns: [
        column("labels", "Group", "label", ["A", "A", "B", "B"]),
        column("y", "Value", "y", [1, 2, 10, 12]),
      ],
    };
    const spec: GraphSpec = {
      ...createEmptyGraphSpec("violin"),
      yColumnIds: ["y"],
      groupColumnId: "labels",
    };
    const model = okModel(spec, table, projectWith(table));
    expect(model.data).toHaveLength(1);
    expect(model.data[0]).toMatchObject({
      type: "violin",
      x: [0, 0, 1, 1],
      y: [1, 2, 10, 12],
      box: { visible: true },
      meanline: { visible: true },
    });
    expect(model.layout).toMatchObject({
      violinmode: "group",
      xaxis: { tickvals: [0, 1], ticktext: ["A", "B"] },
    });

    const div = await render(model);
    expect(div.querySelectorAll(".violin")).toHaveLength(2);
    const svg = div.querySelector("svg.main-svg")?.outerHTML ?? "";
    expect(svg).not.toContain("NaN");
    expect(svg.length).toBeGreaterThan(1_000);
  });
});

describe("S084 — survival graph with zero events", () => {
  it("renders a flat survival curve on an explicit [0, 1.05] axis", async () => {
    const spec: GraphSpec = {
      ...createEmptyGraphSpec("survival"),
      survival: R_SURVIVAL_ALL_CENSORED,
    };
    const table: SheetData = {
      type: "Data",
      id: "surv-table",
      title: "Survival data",
      tableKind: "xy",
      columns: [],
    };
    const model = okModel(spec, table, projectWith(table));
    expect(model.data).toHaveLength(1);
    expect(model.data[0]).toMatchObject({
      type: "scatter",
      mode: "lines",
      name: "All",
      x: [1, 2, 3, 4],
      y: [1, 1, 1, 1],
      line: { shape: "hv" },
    });
    expect(model.layout.yaxis?.range).toEqual([0, 1.05]);
    expect(model.layout.yaxis?.autorange).toBe(false);

    const div = await render(model);
    const rendered = fullLayout(div).yaxis?.range;
    expect(rendered?.[0]).toBeCloseTo(0, 10);
    expect(rendered?.[1]).toBeCloseTo(1.05, 10);
    expect(div.querySelector("svg.main-svg")?.outerHTML).not.toContain("NaN");
  });
});

describe("S085 — 2x2 layout with one missing graph -> export", () => {
  it("reports the missing cell, preserves the other panels, and exports SVG", async () => {
    const table = xyTable([1, 2, 3], [1, 4, 9]);
    const spec = scatterSpec();
    const graphs = [
      graph("g1", table.id, "Panel A", spec),
      graph("g2", table.id, "Panel B", spec),
      graph("g3", table.id, "Panel D", spec),
    ];
    const layout: SheetLayout = {
      type: "Layout",
      id: "layout-1",
      title: "Figure 1",
      rows: 2,
      cols: 2,
      cells: [
        { graphId: "g1" },
        { graphId: "g2" },
        { graphId: "deleted-graph" },
        { graphId: "g3" },
      ],
    };
    const project = projectWith(table, ...graphs, layout);
    const result = buildLayoutFigure(project, layout);
    expect(result.errors).toEqual([
      {
        index: 2,
        message: "The graph assigned to this cell no longer exists.",
      },
    ]);
    expect(result.model.data).toHaveLength(3);
    expect(
      result.model.data.map((trace) => [
        (trace as { xaxis?: string }).xaxis,
        (trace as { yaxis?: string }).yaxis,
      ]),
    ).toEqual([
      ["x", "y"],
      ["x2", "y2"],
      ["x4", "y4"],
    ]);
    expect(result.model.layout.xaxis3).toMatchObject({ visible: false });
    expect(result.model.layout.yaxis3).toMatchObject({ visible: false });
    expect(result.model.layout.annotations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: "The graph assigned to this cell no longer exists.",
          xref: "x3 domain",
          yref: "y3 domain",
        }),
        expect.objectContaining({ text: "<b>C</b>" }),
        expect.objectContaining({ text: "<b>D</b>" }),
      ]),
    );

    const div = await render(result.model);
    expect(div.textContent).toContain(
      "The graph assigned to this cell no longer exists.",
    );
    // Exercise the same Plotly resize entry point used by PlotFigure's window
    // resize handler; jsdom has no layout engine, so correctness is asserted
    // on the surviving traces and exported geometry.
    const plotly = await loadPlotly();
    plotly.Plots.resize(div);
    expect(
      (div as unknown as { data: unknown[] }).data,
    ).toHaveLength(3);
    const bytes = await exportSVG(div, 640, 480);
    expect(bytes.length).toBeGreaterThan(1_000);
    const svg = new TextDecoder().decode(bytes);
    expect(svg).toContain("<svg");
    expect(svg).toContain("<path");
    expect(svg).not.toContain("NaN");
    expect(dataUrlToBytes(`data:image/svg+xml,${encodeURIComponent("<svg/>")}`)).toEqual(
      new TextEncoder().encode("<svg/>"),
    );
  });
});
