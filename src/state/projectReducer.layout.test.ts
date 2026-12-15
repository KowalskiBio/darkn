import { describe, expect, it } from "vitest";
import {
  createProject,
  layoutSheets,
  type Project,
  type SheetLayout,
} from "../lib/model";
import { createHistoryManager } from "./history";
import { projectReducer } from "./projectReducer";

function onlyLayout(project: Project): SheetLayout {
  const layouts = layoutSheets(project);
  expect(layouts).toHaveLength(1);
  return layouts[0];
}

function createLayout(
  project: Project,
  rows: number,
  cols: number,
): Project {
  return projectReducer(project, { type: "layout/create", rows, cols });
}

function assign(
  project: Project,
  sheetId: string,
  index: number,
  graphId: string | null,
): Project {
  return projectReducer(project, {
    type: "layout/setCell",
    sheetId,
    index,
    graphId,
  });
}

describe("layout sheets", () => {
  it("creates a layout with a minted id and empty row-major cells", () => {
    const project = createProject("Layouts");
    const next = createLayout(project, 2, 3);
    const layout = onlyLayout(next);

    expect(layout.id).not.toBe("");
    expect(layout.rows).toBe(2);
    expect(layout.cols).toBe(3);
    expect(layout.title).toBe("Layout 1");
    expect(layout.cells).toHaveLength(6);
    expect(layout.cells.every((cell) => cell.graphId === null)).toBe(true);
  });

  it("rejects grids larger than six cells", () => {
    const project = createProject("Layouts");
    expect(createLayout(project, 3, 3)).toBe(project);
    expect(createLayout(project, 0, 2)).toBe(project);
  });

  it("assigns and clears graph ids by cell index", () => {
    const project = createLayout(createProject("Layouts"), 1, 2);
    const layout = onlyLayout(project);
    const assigned = assign(project, layout.id, 1, "graph-1");
    const nextLayout = onlyLayout(assigned);

    expect(nextLayout.cells[0].graphId).toBeNull();
    expect(nextLayout.cells[1].graphId).toBe("graph-1");

    const cleared = projectReducer(assigned, {
      type: "layout/removeCell",
      sheetId: layout.id,
      index: 1,
    });
    expect(onlyLayout(cleared).cells[1].graphId).toBeNull();
  });

  it("ignores out-of-range cell indices", () => {
    const project = createLayout(createProject("Layouts"), 1, 1);
    const layout = onlyLayout(project);
    expect(assign(project, layout.id, 4, "graph-1")).toBe(project);
    expect(
      projectReducer(project, {
        type: "layout/removeCell",
        sheetId: layout.id,
        index: -1,
      }),
    ).toBe(project);
  });

  it("preserves assignments at the same row/column when resizing", () => {
    let project = createLayout(createProject("Layouts"), 2, 2);
    const layout = onlyLayout(project);
    project = assign(project, layout.id, 0, "a");
    project = assign(project, layout.id, 1, "b");
    project = assign(project, layout.id, 2, "c");
    project = assign(project, layout.id, 3, "d");

    const widened = projectReducer(project, {
      type: "layout/setGrid",
      sheetId: layout.id,
      rows: 2,
      cols: 3,
    });
    expect(onlyLayout(widened).cells.map((cell) => cell.graphId)).toEqual([
      "a",
      "b",
      null,
      "c",
      "d",
      null,
    ]);

    const taller = projectReducer(project, {
      type: "layout/setGrid",
      sheetId: layout.id,
      rows: 3,
      cols: 2,
    });
    expect(onlyLayout(taller).cells.map((cell) => cell.graphId)).toEqual([
      "a",
      "b",
      "c",
      "d",
      null,
      null,
    ]);
  });

  it("round-trips layout creation through history", () => {
    const manager = createHistoryManager({
      scheduleTimer: () => null,
      cancelTimer: () => undefined,
    });
    const project = createProject("Layouts");
    const action = { type: "layout/create", rows: 1, cols: 2 } as const;
    const created = projectReducer(project, action);

    expect(manager.commit(project, action)).toBe(true);
    const undone = manager.undo(created);
    expect(undone).not.toBeNull();
    expect(layoutSheets(undone as Project)).toHaveLength(0);

    const redone = manager.redo(undone as Project);
    expect(redone).toEqual(created);
  });
});