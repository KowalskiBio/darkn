// @vitest-environment jsdom
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyGraphSpec } from "../lib/model";
import {
  listTemplates,
  saveTemplate,
  type GraphTemplate,
} from "../lib/templates";
import { TemplateManager } from "./TemplateManager";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  if (root !== null) {
    act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

function mount(element: React.ReactElement): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(element);
  });
}

function button(label: string): HTMLButtonElement {
  const match = Array.from(
    host?.querySelectorAll<HTMLButtonElement>("button") ?? [],
  ).find((candidate) => candidate.textContent === label);
  if (match === undefined) {
    throw new Error(`Missing button: ${label}`);
  }
  return match;
}

describe("TemplateManager", () => {
  it("lists saved templates, applies to the current graph, and deletes", () => {
    const template = saveTemplate("House style", {
      ...createEmptyGraphSpec("scatter"),
      xColumnId: "x",
      yColumnIds: ["y"],
    });
    const onApply = vi.fn<(template: GraphTemplate) => void>();
    const onClose = vi.fn();

    mount(
      <TemplateManager
        onClose={onClose}
        canApplyToCurrentGraph
        onApplyToCurrentGraph={onApply}
      />,
    );

    expect(host?.textContent).toContain("House style");
    expect(host?.textContent).toContain("Scatter");

    act(() => {
      button("Apply to current graph").click();
    });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0].id).toBe(template.id);

    vi.spyOn(window, "confirm").mockReturnValue(true);
    act(() => {
      button("Delete").click();
    });

    expect(listTemplates()).toEqual([]);
    expect(host?.textContent).toContain("No templates yet");
  });

  it("disables apply when there is no current graph", () => {
    saveTemplate("House style", createEmptyGraphSpec("bar"));

    mount(
      <TemplateManager
        onClose={() => undefined}
        canApplyToCurrentGraph={false}
        onApplyToCurrentGraph={() => undefined}
      />,
    );

    expect(button("Apply to current graph").disabled).toBe(true);
  });
});