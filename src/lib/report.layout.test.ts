import { describe, expect, it } from "vitest";
import {
  createEmptyGraphSpec,
  createLayoutSheet,
  type Project,
  type Sheet,
} from "./model";
import { buildProjectReport } from "./report";

const GENERATED_AT = new Date("2026-12-19T00:00:00.000Z");

function projectWith(sheets: Sheet[]): Project {
  return {
    version: 1,
    id: "project-layout",
    name: "Layout report",
    created_at: "2026-12-19T00:00:00.000Z",
    sheets,
  };
}

describe("buildProjectReport Layout sections", () => {
  it("renders the layout title, grid size, and per-cell graph assignments", () => {
    const layout = {
      ...createLayoutSheet(2, 2, 1),
      id: "layout-1",
      title: "Study <figure>",
      cells: [
        { graphId: "graph-1" },
        { graphId: null },
        { graphId: "graph-missing" },
        { graphId: "graph-2" },
      ],
    };
    const project = projectWith([
      {
        type: "Data",
        id: "data-1",
        title: "Data",
        tableKind: "xy",
        columns: [],
      },
      {
        type: "Graph",
        id: "graph-1",
        title: "Dose & response",
        tableId: "data-1",
        spec: createEmptyGraphSpec("scatter"),
      },
      {
        type: "Graph",
        id: "graph-2",
        title: "Residuals",
        tableId: "data-1",
        spec: createEmptyGraphSpec("scatter"),
      },
      layout,
    ]);

    const html = buildProjectReport(project, GENERATED_AT);
    const sectionCount = (html.match(/class="report-sheet"/g) ?? []).length;

    expect(sectionCount).toBe(project.sheets.length);
    expect(html).toContain("Study &lt;figure&gt;");
    expect(html).toContain("Layout · 2 × 2 grid · 4 cells");
    expect(html).toContain(
      '<th scope="row">Cell 1 (row 1, column 1)</th><td>Dose &amp; response</td>',
    );
    expect(html).toContain(
      '<th scope="row">Cell 2 (row 1, column 2)</th><td>Empty</td>',
    );
    expect(html).toContain(
      '<th scope="row">Cell 3 (row 2, column 1)</th><td>Missing graph (graph-missing)</td>',
    );
    expect(html).toContain(
      '<th scope="row">Cell 4 (row 2, column 2)</th><td>Residuals</td>',
    );
  });

  it("renders a 1x1 layout with a single cell", () => {
    const layout = {
      ...createLayoutSheet(1, 1, 1),
      id: "layout-1",
      title: "Single panel",
    };
    const html = buildProjectReport(
      projectWith([layout]),
      GENERATED_AT,
    );
    expect(html).toContain("Layout · 1 × 1 grid · 1 cell");
    expect(html).toContain("Cell 1 (row 1, column 1)");
  });
});