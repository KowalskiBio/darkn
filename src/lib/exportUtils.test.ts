import { afterEach, describe, expect, it, vi } from "vitest";
import {
  copyToClipboard,
  flattenResult,
  resultsToCSV,
  resultsToTSV,
} from "./exportUtils";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("flattenResult", () => {
  it("keeps scalar key/value fields and primitive vectors", () => {
    expect(
      flattenResult({
        method: "Welch",
        p: 0.04,
        groupNames: ["Control", "Treated"],
      }),
    ).toEqual([
      {
        title: null,
        rows: [
          ["method", "Welch"],
          ["p", "0.04"],
          ["groupNames", "Control", "Treated"],
        ],
      },
    ]);
  });

  it("turns arrays of objects into tables with a section heading", () => {
    expect(
      flattenResult({
        tukey: [
          { group1: "A", group2: "B", pAdj: 0.02 },
          { group1: "A", group2: "C", pAdj: null },
        ],
      }),
    ).toEqual([
      {
        title: "tukey",
        rows: [
          ["group1", "group2", "pAdj"],
          ["A", "B", "0.02"],
          ["A", "C", ""],
        ],
      },
    ]);
  });

  it("recognizes columnar records and row-oriented matrices", () => {
    expect(
      flattenResult({
        groupStats: {
          name: ["A", "B"],
          n: [3, 4],
          mean: [1.5, 2.5],
        },
        matrix: [
          [1, 2],
          [3, 4],
        ],
      }),
    ).toEqual([
      {
        title: "groupStats",
        rows: [
          ["name", "n", "mean"],
          ["A", "3", "1.5"],
          ["B", "4", "2.5"],
        ],
      },
      {
        title: "matrix",
        rows: [
          ["1", "2"],
          ["3", "4"],
        ],
      },
    ]);
  });

  it("uses dotted headings for nested records", () => {
    expect(
      flattenResult({
        model: {
          fixedEffects: [{ term: "group", f: 4.2 }],
        },
      }),
    ).toEqual([
      {
        title: "model.fixedEffects",
        rows: [
          ["term", "f"],
          ["group", "4.2"],
        ],
      },
    ]);
  });
});

describe("delimited result export", () => {
  it("renders CSV sections with blank lines and escaped fields", () => {
    const csv = resultsToCSV({
      method: "Example, two-sided",
      note: 'He said "hello"',
      table: [{ name: "A", value: 1 }],
    });
    expect(csv).toBe(
      'method,"Example, two-sided"\nnote,"He said ""hello"""\n\n' +
        "table\nname,value\nA,1",
    );
  });

  it("uses tabs for the spreadsheet clipboard format", () => {
    const tsv = resultsToTSV({
      table: [{ name: "A\tcontrol", value: 1 }],
    });
    expect(tsv).toBe('table\nname\tvalue\n"A\tcontrol"\t1');
  });

  it("handles a top-level array of row objects", () => {
    expect(resultsToCSV([{ a: 1, b: 2 }, { a: 3, b: 4 }])).toBe(
      "a,b\n1,2\n3,4",
    );
  });
});

describe("copyToClipboard", () => {
  it("uses the async Clipboard API when available", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(() =>
      Promise.resolve(),
    );
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await copyToClipboard("a\tb");
    expect(writeText).toHaveBeenCalledWith("a\tb");
  });
});