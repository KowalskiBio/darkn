import { describe, expect, it } from "vitest";
import { parseGraphSpec, parseProject, serializeProject } from "./persistence";
import type {
  GraphSpec,
  Project,
  SheetData,
  SheetGraph,
} from "./model";

function projectWithDerivedAndAnnotations(): Project {
  const table: SheetData = {
    type: "Data",
    id: "table-1",
    title: "XY",
    tableKind: "xy",
    columns: [
      { id: "x", title: "Dose", kind: "x", values: [1, 10, 100] },
      {
        id: "y-log",
        title: "Dose (log10)",
        kind: "x",
        values: [0, 1, 2],
        derivedFrom: { columnId: "x", transform: "log10" },
      },
    ],
  };
  const spec: GraphSpec = {
    graphType: "scatter",
    xColumnId: "x",
    yColumnIds: ["y-log"],
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: null,
    linkedResultId: null,
    survival: null,
    annotations: [
      { kind: "text", x: 1, y: 2, text: "peak", color: "#b42318", size: 16 },
      { kind: "line", x: 0, y: 0, x2: 2, y2: 2, size: 2 },
      { kind: "arrow", x: 0, y: 0, x2: 1, y2: 1, axis: "paper" },
      {
        kind: "rect",
        x: 0.1,
        y: 0.2,
        x2: 0.4,
        y2: 0.5,
        axis: "paper",
        color: "#0088ff",
      },
    ],
  };
  const graph: SheetGraph = {
    type: "Graph",
    id: "graph-1",
    title: "Graph",
    tableId: table.id,
    spec,
  };
  return {
    version: 1,
    id: "project",
    name: "P",
    created_at: new Date(0).toISOString(),
    sheets: [table, graph],
  };
}

describe("derived column persistence", () => {
  it("writes snake_case derived_from and reads it back as derivedFrom", () => {
    const wire = JSON.parse(
      JSON.stringify(serializeProject(projectWithDerivedAndAnnotations())),
    ) as {
      sheets: {
        type: string;
        columns?: { derived_from?: unknown }[];
        spec?: GraphSpec;
      }[];
    };
    const data = wire.sheets.find((sheet) => sheet.type === "Data");
    expect(data?.columns?.[1]?.derived_from).toEqual({
      column_id: "x",
      transform: "log10",
    });

    const parsed = parseProject(wire);
    const table = parsed.sheets.find(
      (sheet): sheet is SheetData => sheet.type === "Data",
    );
    expect(table?.columns[1]?.derivedFrom).toEqual({
      columnId: "x",
      transform: "log10",
    });
    expect(table?.columns[1]?.values).toEqual([0, 1, 2]);
  });
});

describe("graph annotation persistence", () => {
  it("round-trips annotations through the graph spec", () => {
    const project = projectWithDerivedAndAnnotations();
    const parsed = parseProject(
      JSON.parse(JSON.stringify(serializeProject(project))),
    );
    const graph = parsed.sheets.find(
      (sheet): sheet is SheetGraph => sheet.type === "Graph",
    );
    const original = (
      project.sheets.find((sheet) => sheet.type === "Graph") as SheetGraph
    ).spec;

    expect(graph?.spec.annotations).toEqual(original.annotations);
  });

  it("drops malformed entries and unknown kinds while parsing", () => {
    const spec = parseGraphSpec({
      graphType: "scatter",
      annotations: [
        { kind: "text", x: 1, y: 2, text: "kept" },
        { kind: "text", x: "nope", y: 2, text: "bad x" },
        { kind: "line", x: 0, y: 0, text: "missing end" },
        { kind: "arrow", x: 0, y: 0, x2: Number.NaN, y2: 1 },
        { kind: "rect", x: 0, y: 0, x2: 2, y2: 2 },
        { kind: "circle", x: 1, y: 2 },
        "not an object",
      ],
    });

    expect(spec.annotations).toEqual([
      { kind: "text", x: 1, y: 2, text: "kept" },
      { kind: "rect", x: 0, y: 0, x2: 2, y2: 2 },
    ]);
  });

  it("leaves annotations undefined for older graph specs", () => {
    expect(parseGraphSpec({ graphType: "scatter" }).annotations).toBeUndefined();
  });
});
