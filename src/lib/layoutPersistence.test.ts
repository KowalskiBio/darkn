import { describe, expect, it } from "vitest";
import {
  createEmptyGraphSpec,
  createId,
  createProject,
  layoutSheets,
  type Project,
  type SheetGraph,
  type SheetLayout,
} from "./model";
import { parseProject, serializeProject } from "./persistence";

function graph(): SheetGraph {
  return {
    type: "Graph",
    id: createId(),
    title: "Graph 1",
    tableId: "table-1",
    spec: createEmptyGraphSpec("scatter"),
  };
}

describe("layout persistence", () => {
  it("round-trips layout rows, columns and graph references", () => {
    const graphSheet = graph();
    const layout: SheetLayout = {
      type: "Layout",
      id: createId(),
      title: "Figure 1",
      rows: 2,
      cols: 2,
      cells: [
        { graphId: graphSheet.id },
        { graphId: null },
        { graphId: null },
        { graphId: graphSheet.id },
      ],
    };
    const project: Project = {
      ...createProject("Layouts"),
      sheets: [graphSheet, layout],
    };

    const serialized = JSON.parse(
      JSON.stringify(serializeProject(project)),
    ) as {
      sheets: { type: string; cells?: { graph_id: string | null }[] }[];
    };
    const wireLayout = serialized.sheets.find(
      (sheet) => sheet.type === "Layout",
    );
    expect(wireLayout?.cells).toEqual([
      { graph_id: graphSheet.id },
      { graph_id: null },
      { graph_id: null },
      { graph_id: graphSheet.id },
    ]);

    const parsed = layoutSheets(parseProject(serialized))[0];
    expect(parsed).toBeDefined();
    expect(parsed.id).toBe(layout.id);
    expect(parsed.rows).toBe(2);
    expect(parsed.cols).toBe(2);
    expect(parsed.cells).toEqual(layout.cells);
  });

  it("normalizes malformed layout grids and fills missing cells", () => {
    const parsed = layoutSheets(
      parseProject({
        version: 1,
        id: "p",
        name: "P",
        created_at: new Date(0).toISOString(),
        sheets: [
          {
            type: "Layout",
            id: "layout",
            title: "Bad grid",
            rows: 9,
            cols: 9,
            cells: [{ graph_id: "g" }],
          },
        ],
      }),
    )[0];

    expect(parsed.rows * parsed.cols).toBeLessThanOrEqual(6);
    expect(parsed.cells).toHaveLength(parsed.rows * parsed.cols);
    expect(parsed.cells[0].graphId).toBe("g");
    expect(
      parsed.cells.slice(1).every((cell) => cell.graphId === null),
    ).toBe(true);
  });
});