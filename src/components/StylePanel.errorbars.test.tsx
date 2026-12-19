// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultGraphStyle } from "../lib/graphs";
import type { GraphSpec, Project, SheetData } from "../lib/model";
import { StylePanel } from "./StylePanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  if (root !== null) {
    act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
});

const table: SheetData = {
  type: "Data",
  id: "summary",
  title: "Summary",
  tableKind: "column",
  columns: [
    { id: "labels", title: "Gene", kind: "label", values: ["IL6", "TNF"] },
    { id: "il6-mean", title: "IL6_Mean", kind: "y", values: [1, 2] },
    { id: "il6-sd", title: "IL6_SD", kind: "y", values: [0.1, 0.5] },
    { id: "tnf-sd", title: "TNF_SD", kind: "y", values: [0.2, 0.6] },
  ],
};

function makeSpec(): GraphSpec {
  return {
    graphType: "bar",
    xColumnId: null,
    yColumnIds: ["il6-mean"],
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: "labels",
    linkedResultId: null,
    survival: null,
    style: {
      ...createDefaultGraphStyle(),
      errorBars: { source: "column", mode: "sd" },
    },
  };
}

const project: Project = {
  version: 1,
  id: "project",
  name: "Project",
  created_at: new Date(0).toISOString(),
  sheets: [table],
};

function renderPanel(
  spec: GraphSpec,
  onSpecChange: (next: GraphSpec) => void,
): HTMLSelectElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(
      <StylePanel
        spec={spec}
        table={table}
        project={project}
        onSpecChange={onSpecChange}
      />,
    );
  });
  const toggle = Array.from(
    host.querySelectorAll("button.style-section-toggle"),
  ).find((button) => button.textContent?.includes("Error bars"));
  if (!(toggle instanceof HTMLButtonElement)) {
    throw new Error("Error bars section toggle did not render");
  }
  act(() => toggle.click());
  const select = host.querySelector(
    'select[aria-label="Error column for IL6_Mean"]',
  );
  if (!(select instanceof HTMLSelectElement)) {
    throw new Error("error-column picker did not render");
  }
  return select;
}

function changeSelect(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    "value",
  )?.set;
  act(() => {
    setter?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("StylePanel error-column picker (GAP-8)", () => {
  it("defaults to auto-match and visibly reports an ambiguous series", () => {
    const select = renderPanel(makeSpec(), () => undefined);
    expect(select.value).toBe("__auto__");
    expect(select.options[select.selectedIndex]?.textContent).toContain(
      "Auto: no match",
    );
    expect(host?.textContent).toContain("no error column matched");
  });

  it("persists a chosen error column per series", () => {
    const onSpecChange = vi.fn();
    const select = renderPanel(makeSpec(), onSpecChange);
    changeSelect(select, "il6-sd");

    expect(onSpecChange).toHaveBeenCalledTimes(1);
    const next = onSpecChange.mock.calls[0][0] as GraphSpec;
    expect(next.style?.errorBars.columnIds).toEqual({
      "il6-mean": "il6-sd",
    });
  });

  it("can explicitly suppress a series error bracket", () => {
    const onSpecChange = vi.fn();
    const select = renderPanel(makeSpec(), onSpecChange);
    changeSelect(select, "__none__");

    const next = onSpecChange.mock.calls[0][0] as GraphSpec;
    expect(next.style?.errorBars.columnIds).toEqual({ "il6-mean": "" });
  });

  it("returns to auto-match by removing the override", () => {
    const onSpecChange = vi.fn();
    const spec = makeSpec();
    spec.style = {
      ...createDefaultGraphStyle(),
      errorBars: {
        source: "column",
        mode: "sd",
        columnIds: { "il6-mean": "il6-sd" },
      },
    };
    const select = renderPanel(spec, onSpecChange);
    expect(select.value).toBe("il6-sd");
    changeSelect(select, "__auto__");

    const next = onSpecChange.mock.calls[0][0] as GraphSpec;
    expect(next.style?.errorBars.columnIds).toBeUndefined();
  });
});