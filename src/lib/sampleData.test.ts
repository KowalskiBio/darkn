import { describe, expect, it } from "vitest";
import { rowCount, type SheetData } from "./model";
import {
  createDemoProject,
  SAMPLE_DATASETS,
} from "./sampleData";

function expectShape(sheet: SheetData): void {
  expect(sheet.type).toBe("Data");
  // Task spec: ~3-4 columns; the bundled two_groups.csv reuse has 2, which
  // is the intended layout for a two-group comparison.
  expect(sheet.columns.length).toBeGreaterThanOrEqual(2);
  expect(sheet.columns.length).toBeLessThanOrEqual(4);
  const rows = rowCount(sheet);
  expect(rows).toBeGreaterThanOrEqual(8);
  expect(rows).toBeLessThanOrEqual(20);
  // Column values must be rectangular per column: no undefined holes beyond
  // the row count, and every value is a valid cell.
  for (const column of sheet.columns) {
    expect(column.values.length).toBe(rows);
    for (const value of column.values) {
      expect(
        value === null ||
          typeof value === "number" ||
          typeof value === "string",
      ).toBe(true);
    }
  }
}

function expectKindLayout(sheet: SheetData): void {
  const kinds = sheet.columns.map((column) => column.kind);
  switch (sheet.tableKind) {
    case "xy":
      expect(kinds[0]).toBe("x");
      expect(kinds.slice(1)).toEqual(kinds.slice(1).map(() => "y"));
      break;
    case "column":
      expect(kinds.every((kind) => kind === "y")).toBe(true);
      break;
    case "multiVariable":
      expect(kinds.filter((kind) => kind === "y").length).toBeGreaterThanOrEqual(
        1,
      );
      break;
  }
}

describe("sample datasets", () => {
  it("exposes five datasets with plausible shapes", () => {
    expect(SAMPLE_DATASETS.map((dataset) => dataset.id)).toEqual([
      "dose-response",
      "two-groups",
      "survival",
      "two-way-anova",
      "growth-curves",
    ]);
    for (const dataset of SAMPLE_DATASETS) {
      const sheet = dataset.build();
      expect(sheet.title.length).toBeGreaterThan(0);
      expectShape(sheet);
      expectKindLayout(sheet);
    }
  });

  it("dose response is 4PL-shaped (rises to a plateau)", () => {
    const sheet = SAMPLE_DATASETS[0]?.build() as SheetData;
    const response = sheet.columns[1]?.values as number[];
    expect(response[0]).toBeLessThan(response[response.length - 1]);
    // Plateau: the last two values are nearly equal.
    expect(
      Math.abs(
        response[response.length - 1] - response[response.length - 2],
      ),
    ).toBeLessThan(0.5);
  });

  it("survival data has a label group column and 0/1 status", () => {
    const sheet = SAMPLE_DATASETS[2]?.build() as SheetData;
    expect(sheet.tableKind).toBe("multiVariable");
    expect(sheet.columns.map((column) => column.kind)).toEqual([
      "x",
      "y",
      "label",
    ]);
    const status = sheet.columns[1]?.values as number[];
    expect(status.every((value) => value === 0 || value === 1)).toBe(true);
    const groups = new Set(sheet.columns[2]?.values as string[]);
    expect(groups.size).toBe(2);
  });

  it("growth curves carry one X and three Y series", () => {
    const sheet = SAMPLE_DATASETS[4]?.build() as SheetData;
    expect(sheet.tableKind).toBe("xy");
    expect(sheet.columns).toHaveLength(4);
    expect(sheet.columns[0]?.kind).toBe("x");
    expect(sheet.columns.slice(1).map((column) => column.kind)).toEqual([
      "y",
      "y",
      "y",
    ]);
  });

  it("builds fresh ids on every call", () => {
    const first = SAMPLE_DATASETS[0]?.build() as SheetData;
    const second = SAMPLE_DATASETS[0]?.build() as SheetData;
    expect(first.id).not.toBe(second.id);
    expect(first.columns[0]?.id).not.toBe(second.columns[0]?.id);
  });
});

describe("demo project", () => {
  it("bundles all sample datasets as Data sheets", () => {
    const project = createDemoProject();
    expect(project.version).toBe(1);
    expect(project.name.length).toBeGreaterThan(0);
    expect(project.created_at.length).toBeGreaterThan(0);
    expect(project.sheets).toHaveLength(SAMPLE_DATASETS.length);
    expect(project.sheets.every((sheet) => sheet.type === "Data")).toBe(true);
    const titles = project.sheets.map((sheet) => sheet.title);
    expect(new Set(titles).size).toBe(titles.length);
    for (const sheet of project.sheets) {
      expectShape(sheet as SheetData);
    }
  });
});
