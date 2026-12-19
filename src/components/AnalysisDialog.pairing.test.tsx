// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { SheetData } from "../lib/model";
import { AnalysisDialog } from "./AnalysisDialog";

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
  id: "screen",
  title: "Screen",
  tableKind: "multiVariable",
  columns: [
    { id: "il6-c", title: "IL6_Control", kind: "y", values: [1, 2, 3] },
    { id: "il6-t", title: "IL6_Treated", kind: "y", values: [2, 3, 4] },
    { id: "tnf-c", title: "TNF_Control", kind: "y", values: [1, 3, 2] },
    { id: "tnf-t", title: "TNF_Treated", kind: "y", values: [2, 4, 3] },
  ],
};

function selectForLabel(labelText: string): HTMLSelectElement {
  if (host === null) {
    throw new Error("dialog is not mounted");
  }
  const label = Array.from(host.querySelectorAll("label.field")).find(
    (candidate) =>
      candidate.querySelector(".field-label")?.textContent === labelText,
  );
  const select = label?.querySelector("select");
  if (!(select instanceof HTMLSelectElement)) {
    throw new Error(`select not found for ${labelText}`);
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

function mountDialog(): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(
      <AnalysisDialog
        table={table}
        onClose={() => undefined}
        onCreated={() => undefined}
      />,
    );
  });
  changeSelect(selectForLabel("Method"), "ttestMatrix");
}

describe("AnalysisDialog t-test matrix pairing (GAP-3)", () => {
  it("offers all-pairs, consecutive, and suffix modes", () => {
    mountDialog();
    const pairing = selectForLabel("Pairing");
    expect(Array.from(pairing.options).map((option) => option.value)).toEqual([
      "all",
      "consecutive",
      "suffix",
    ]);
    expect(pairing.value).toBe("all");
  });

  it("shows the all-pairs family before running", () => {
    mountDialog();
    expect(host?.textContent).toContain("Family size: 6 comparisons");
  });

  it("updates the family size for consecutive and suffix designs", () => {
    mountDialog();
    const pairing = selectForLabel("Pairing");

    changeSelect(pairing, "consecutive");
    expect(host?.textContent).toContain("Family size: 2 comparisons");

    changeSelect(pairing, "suffix");
    expect(host?.textContent).toContain("Family size: 2 comparisons");
  });

  it("warns when consecutive pairing leaves an odd column out", () => {
    mountDialog();
    const tnfTreated = Array.from(
      host?.querySelectorAll('input[type="checkbox"]') ?? [],
    ).find((input) =>
      input.parentElement?.textContent?.includes("TNF_Treated"),
    );
    if (!(tnfTreated instanceof HTMLInputElement)) {
      throw new Error("TNF_Treated checkbox missing");
    }
    act(() => tnfTreated.click());
    changeSelect(selectForLabel("Pairing"), "consecutive");
    expect(host?.textContent).toContain("the last selected column is unpaired");
  });
});