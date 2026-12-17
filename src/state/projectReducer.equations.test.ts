import { describe, expect, it } from "vitest";
import { createProject, type EquationDef } from "../lib/model";
import { createHistoryManager } from "./history";
import { projectReducer } from "./projectReducer";

function equation(id: string, name: string): EquationDef {
  return {
    id,
    name,
    equation: "Vmax * x / (Km + x)",
    createdAt: new Date(0).toISOString(),
  };
}

describe("project equations", () => {
  it("adds and updates saved equations", () => {
    const base = createProject("Equations");
    const first = equation("eq-1", "Michaelis–Menten");
    const withFirst = projectReducer(base, {
      type: "equation/save",
      def: first,
    });
    expect(withFirst.equations).toEqual([first]);

    const renamed: EquationDef = {
      ...first,
      name: "MM updated",
      equation: "Vmax * x / (Km + x) + offset",
    };
    const withUpdate = projectReducer(withFirst, {
      type: "equation/save",
      def: renamed,
    });
    expect(withUpdate.equations).toEqual([renamed]);

    // Saving the identical object is a no-op and preserves the project ref.
    expect(
      projectReducer(withUpdate, { type: "equation/save", def: renamed }),
    ).toBe(withUpdate);
  });

  it("deletes equations and ignores unknown ids", () => {
    const first = equation("eq-1", "First");
    const second = equation("eq-2", "Second");
    const base = {
      ...createProject("Equations"),
      equations: [first, second],
    };
    expect(projectReducer(base, { type: "equation/delete", id: "eq-1" }).equations)
      .toEqual([second]);
    expect(projectReducer(base, { type: "equation/delete", id: "missing" })).toBe(
      base,
    );
  });

  it("is undoable and redoable through the history manager", () => {
    const manager = createHistoryManager({
      scheduleTimer: () => null,
      cancelTimer: () => undefined,
    });
    const base = createProject("Equations");
    const def = equation("eq-1", "Michaelis–Menten");

    const saveAction = { type: "equation/save", def } as const;
    const saved = projectReducer(base, saveAction);
    expect(manager.commit(base, saveAction)).toBe(true);
    expect(manager.undo(saved)).toEqual(base);
    expect(manager.redo(base)).toEqual(saved);

    const deleteAction = { type: "equation/delete", id: def.id } as const;
    const deleted = projectReducer(saved, deleteAction);
    expect(manager.commit(saved, deleteAction)).toBe(true);
    expect(manager.undo(deleted)).toEqual(saved);
    expect(manager.redo(saved)).toEqual(deleted);
  });
});
