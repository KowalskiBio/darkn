// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  clearBrowserAutosave,
  loadBrowserAutosave,
  parseProject,
  saveBrowserAutosave,
  serializeProject,
} from "./persistence";
import type { Project } from "./model";

const demo: Project = parseProject({
  version: 1,
  id: "proj-autosave-test",
  name: "Autosave round-trip",
  created_at: "2026-12-19T09:00:00.000Z",
  sheets: [
    {
      type: "Data",
      id: "sh-a",
      title: "Table",
      kind: "column",
      columns: [
        { id: "c1", title: "A", kind: "y", values: [1, 2, 3] },
        { id: "c2", title: "B", kind: "y", values: [4, null, 6] },
      ],
      rows: [],
    },
    {
      type: "Graph",
      id: "sh-g",
      title: "Graph of Table",
      table_id: "sh-a",
      spec: { graphType: "bar" },
    },
  ],
});

describe("browser autosave (localStorage)", () => {
  afterEach(() => {
    clearBrowserAutosave();
  });

  it("round-trips a project through save/load", () => {
    saveBrowserAutosave(demo);
    const restored = loadBrowserAutosave();
    expect(restored).not.toBeNull();
    expect(restored?.project).toEqual(demo);
    expect(restored?.savedAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("returns null when nothing was saved", () => {
    expect(loadBrowserAutosave()).toBeNull();
  });

  it("clear removes the entry", () => {
    saveBrowserAutosave(demo);
    clearBrowserAutosave();
    expect(loadBrowserAutosave()).toBeNull();
  });

  it("serialized form is the wire shape", () => {
    saveBrowserAutosave(demo);
    const raw = localStorage.getItem("darkn.autosave.v1");
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw as string) as {
      project: unknown;
      savedAt: string;
    };
    expect(parsed.project).toEqual(serializeProject(demo));
    expect(typeof parsed.savedAt).toBe("string");
  });
});
