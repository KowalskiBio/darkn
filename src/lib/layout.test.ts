import { describe, expect, it } from "vitest";
import {
  createColumn,
  createEmptyGraphSpec,
  createId,
  createProject,
  type Project,
  type SheetData,
  type SheetGraph,
  type SheetLayout,
} from "./model";
import {
  buildLayoutFigure,
  domainsFor,
  LAYOUT_HORIZONTAL_GAP,
  LAYOUT_VERTICAL_GAP,
} from "./layout";

function table(): SheetData {
  return {
    type: "Data",
    id: createId(),
    title: "XY",
    tableKind: "xy",
    columns: [
      createColumn("x", "Dose", [0, 1, 2]),
      createColumn("y", "Response", [1, 3, 2]),
    ],
  };
}

function graphFor(table: SheetData): SheetGraph {
  const spec = {
    ...createEmptyGraphSpec("scatter"),
    xColumnId: table.columns[0].id,
    yColumnIds: [table.columns[1].id],
  };
  return {
    type: "Graph",
    id: createId(),
    title: "Dose response",
    tableId: table.id,
    spec,
  };
}

function projectWithGraph(): { project: Project; graph: SheetGraph } {
  const base = createProject("Layout test");
  const data = table();
  const graph = graphFor(data);
  return {
    project: { ...base, sheets: [data, graph] },
    graph,
  };
}

function layout(
  rows: number,
  cols: number,
  graphIds: (string | null)[],
): SheetLayout {
  return {
    type: "Layout",
    id: createId(),
    title: "Figure 1",
    rows,
    cols,
    cells: graphIds.map((graphId) => ({ graphId })),
  };
}

describe("domainsFor", () => {
  it("uses row-major top-left indexing with normalized gaps", () => {
    expect(domainsFor(2, 2, 0, 0.1, 0.2)).toEqual({
      x: [0, 0.45],
      y: [0.6, 1],
    });
    expect(domainsFor(2, 2, 1, 0.1, 0.2)).toEqual({
      x: [0.55, 1],
      y: [0.6, 1],
    });
    expect(domainsFor(2, 2, 2, 0.1, 0.2)).toEqual({
      x: [0, 0.45],
      y: [0, 0.4],
    });
    expect(domainsFor(2, 2, 3, 0.1, 0.2)).toEqual({
      x: [0.55, 1],
      y: [0, 0.4],
    });
  });

  it("spreads a single row across the figure width", () => {
    expect(domainsFor(1, 3, 0, 0.05, 0)).toEqual({
      x: [0, 0.3],
      y: [0, 1],
    });
    expect(domainsFor(1, 3, 1, 0.05, 0)).toEqual({
      x: [0.35, 0.65],
      y: [0, 1],
    });
    expect(domainsFor(1, 3, 2, 0.05, 0)).toEqual({
      x: [0.7, 1],
      y: [0, 1],
    });
  });

  it("uses the documented default gaps", () => {
    const top = domainsFor(2, 2, 0);
    const bottom = domainsFor(2, 2, 2);
    expect(top.x[1]).toBeCloseTo((1 - LAYOUT_HORIZONTAL_GAP) / 2, 5);
    expect(top.y[0]).toBeCloseTo(
      (1 - LAYOUT_VERTICAL_GAP) / 2 +
        LAYOUT_VERTICAL_GAP,
      5,
    );
    expect(bottom.y[1]).toBeCloseTo((1 - LAYOUT_VERTICAL_GAP) / 2, 5);
  });

  it("clamps invalid indexes to the last cell", () => {
    expect(domainsFor(1, 1, 8)).toEqual({ x: [0, 1], y: [0, 1] });
    expect(domainsFor(1, 1, -2)).toEqual({ x: [0, 1], y: [0, 1] });
  });
});

describe("buildLayoutFigure", () => {
  it("remaps traces and axes onto each cell domain", () => {
    const { project, graph } = projectWithGraph();
    const sheet = layout(1, 2, [graph.id, null]);
    const result = buildLayoutFigure(project, sheet, {
      showLetters: true,
      horizontalGap: 0.1,
      verticalGap: 0,
    });

    expect(result.errors).toEqual([]);
    expect(result.model.data).toHaveLength(1);
    expect(result.model.data[0]).toMatchObject({ xaxis: "x", yaxis: "y" });
    expect(result.model.layout.showlegend).toBe(false);
    expect(result.model.layout.xaxis).toMatchObject({
      domain: [0, 0.45],
      anchor: "y",
      title: { text: "Dose" },
    });
    expect(result.model.layout.yaxis).toMatchObject({
      domain: [0, 1],
      anchor: "x",
      title: { text: "Response" },
    });
    expect(result.model.layout.xaxis2).toMatchObject({
      domain: [0.55, 1],
      visible: false,
    });
    expect(
      result.model.layout.annotations?.some(
        (annotation) => annotation.text === "<b>A</b>",
      ),
    ).toBe(true);
  });

  it("reports missing graph references per cell without dropping others", () => {
    const { project, graph } = projectWithGraph();
    const sheet = layout(1, 2, [graph.id, "missing-graph"]);
    const result = buildLayoutFigure(project, sheet);

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].index).toBe(1);
    expect(result.model.data).toHaveLength(1);
    expect(
      result.model.layout.annotations?.some(
        (annotation) =>
          annotation.text ===
          "The graph assigned to this cell no longer exists.",
      ),
    ).toBe(true);
  });

  it("can suppress panel letters", () => {
    const { project, graph } = projectWithGraph();
    const sheet = layout(1, 1, [graph.id]);
    const result = buildLayoutFigure(project, sheet, { showLetters: false });
    expect(
      result.model.layout.annotations?.some(
        (annotation) => annotation.text === "<b>A</b>",
      ),
    ).toBe(false);
  });
});