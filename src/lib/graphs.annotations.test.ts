import { describe, expect, it } from "vitest";
import {
  applyAnnotations,
  buildAnnotationPrimitives,
  buildPlotModel,
  withAnnotations,
  type PlotModel,
} from "./graphs";
import {
  createDataTable,
  createEmptyGraphSpec,
  type GraphAnnotation,
  type GraphSpec,
  type Project,
  type SheetData,
} from "./model";

describe("buildAnnotationPrimitives", () => {
  it("renders text annotations with defaults and explicit styling", () => {
    const { annotations, shapes } = buildAnnotationPrimitives([
      { kind: "text", x: 1, y: 2, text: "p < 0.05" },
      {
        kind: "text",
        x: 0.5,
        y: 0.9,
        text: "Note",
        color: "#b42318",
        size: 18,
        axis: "paper",
      },
    ]);

    expect(shapes).toEqual([]);
    expect(annotations).toHaveLength(2);
    expect(annotations[0]).toMatchObject({
      x: 1,
      y: 2,
      xref: "x",
      yref: "y",
      text: "p < 0.05",
      showarrow: false,
      font: { color: "#1f2430" },
    });
    expect(annotations[1]).toMatchObject({
      x: 0.5,
      y: 0.9,
      xref: "paper",
      yref: "paper",
      text: "Note",
      font: { color: "#b42318", size: 18 },
    });
  });

  it("renders line, arrow, and rect shapes", () => {
    const { annotations, shapes } = buildAnnotationPrimitives([
      { kind: "line", x: 0, y: 0, x2: 2, y2: 3, size: 2 },
      {
        kind: "arrow",
        x: 1,
        y: 1,
        x2: 3,
        y2: 4,
        color: "#0088ff",
      },
      { kind: "rect", x: 1, y: 2, x2: 4, y2: 5 },
      { kind: "rect", x: 1, y: 2, size: 2, color: "#333333" },
    ]);

    expect(annotations).toEqual([]);
    expect(shapes).toHaveLength(4);
    expect(shapes[0]).toMatchObject({
      type: "line",
      x0: 0,
      y0: 0,
      x1: 2,
      y1: 3,
      xref: "x",
      yref: "y",
      line: { color: "#1f2430", width: 2 },
    });
    expect(shapes[1]).toMatchObject({
      type: "line",
      x0: 1,
      y0: 1,
      x1: 3,
      y1: 4,
      arrowhead: 2,
      line: { color: "#0088ff" },
    });
    expect(shapes[2]).toMatchObject({
      type: "rect",
      x0: 1,
      y0: 2,
      x1: 4,
      y1: 5,
      fillcolor: "rgba(0,0,0,0)",
    });
    // A rect without an explicit corner uses `size` as its side length.
    expect(shapes[3]).toMatchObject({ type: "rect", x1: 3, y1: 4 });
  });

  it("skips invalid coordinates, missing line endpoints, and unknown kinds", () => {
    const { annotations, shapes } = buildAnnotationPrimitives([
      { kind: "text", x: Number.NaN, y: 1, text: "bad" },
      { kind: "text", x: 1, y: Number.POSITIVE_INFINITY, text: "bad" },
      { kind: "line", x: 0, y: 0 },
      { kind: "arrow", x: 0, y: 0, x2: Number.NaN, y2: 2 },
      { kind: "circle", x: 1, y: 2 } as unknown as GraphAnnotation,
      null as unknown as GraphAnnotation,
      { kind: "text", x: 1, y: 2, text: "kept" },
    ]);

    expect(annotations).toHaveLength(1);
    expect(annotations[0]).toMatchObject({ text: "kept" });
    expect(shapes).toEqual([]);
  });

  it("appends to existing layout annotations and shapes", () => {
    const model: PlotModel = {
      data: [],
      layout: {
        annotations: [{ text: "significance" }],
        shapes: [{ type: "rect", x0: 0, x1: 1, y0: 0, y1: 1 }],
      },
      config: {},
    };
    const spec: GraphSpec = {
      ...createEmptyGraphSpec("scatter"),
      annotations: [
        { kind: "text", x: 1, y: 1, text: "note" },
        { kind: "line", x: 0, y: 0, x2: 1, y2: 1 },
      ],
    };

    applyAnnotations(model, spec);

    expect(model.layout.annotations).toHaveLength(2);
    expect(model.layout.shapes).toHaveLength(2);
    expect(model.layout.annotations?.[0]).toMatchObject({
      text: "significance",
    });
    expect(model.layout.annotations?.[1]).toMatchObject({ text: "note" });
  });

  it("is included by buildPlotModel and withAnnotations updates the spec", () => {
    const table: SheetData = {
      ...createDataTable("xy", 1),
      columns: [
        { id: "x", title: "Dose", kind: "x", values: [0, 1, 2] },
        { id: "y", title: "Response", kind: "y", values: [1, 2, 3] },
      ],
    };
    const project: Project = {
      version: 1,
      id: "p",
      name: "P",
      created_at: "",
      sheets: [table],
    };
    const spec: GraphSpec = {
      ...createEmptyGraphSpec("scatter"),
      xColumnId: "x",
      yColumnIds: ["y"],
      annotations: [{ kind: "text", x: 1, y: 2, text: "peak" }],
    };

    const result = buildPlotModel(spec, table, project, "Graph");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.model.layout.annotations).toContainEqual(
        expect.objectContaining({ text: "peak", x: 1, y: 2 }),
      );
    }

    const next = withAnnotations(spec, [
      ...(spec.annotations ?? []),
      { kind: "arrow", x: 0, y: 1, x2: 1, y2: 2 },
    ]);
    expect(next.annotations).toHaveLength(2);
    expect(next).not.toBe(spec);
  });
});
