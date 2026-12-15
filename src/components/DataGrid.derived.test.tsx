// @vitest-environment jsdom
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SheetData } from "../lib/model";
import type { ProjectAction } from "../state/projectReducer";
import { DataGrid } from "./DataGrid";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (root !== null) {
    await act(async () => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
});

function renderGrid(
  sheet: SheetData,
  dispatch: (action: ProjectAction) => void,
): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(<DataGrid sheet={sheet} dispatch={dispatch} />);
  });
}

function fixture(): SheetData {
  return {
    type: "Data",
    id: "table-1",
    title: "Table",
    tableKind: "xy",
    columns: [
      { id: "x", title: "Dose", kind: "x", values: [1, 10, 100] },
      {
        id: "derived",
        title: "Dose (log10)",
        kind: "x",
        values: [0, 1, 2],
        derivedFrom: { columnId: "x", transform: "log10" },
      },
    ],
  };
}

describe("DataGrid live-linked columns", () => {
  it("shows a ƒ badge/tooltip and removes the live link from the menu", () => {
    const sheet = fixture();
    const dispatch = vi.fn();
    renderGrid(sheet, dispatch);

    const badge = host?.querySelector<HTMLButtonElement>(
      "button.column-derived-badge",
    );
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("ƒ");
    expect(badge?.getAttribute("title")).toContain("Live-linked log10 of Dose");

    act(() => {
      badge?.click();
    });
    const remove = Array.from(
      host?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    ).find((item) => item.textContent === "Remove live link");
    expect(remove).toBeDefined();

    act(() => {
      remove?.click();
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "column/removeDerivedLink",
      sheetId: sheet.id,
      columnId: "derived",
    });
  });
});
