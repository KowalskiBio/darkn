import { describe, expect, it } from "vitest";
import {
  buildDataSheet,
  inferColumnKinds,
  isMissingText,
  isNumericText,
  parseDelimitedText,
  sniffDelimiter,
} from "./import";
import { createProject, type SheetData } from "./model";
import { projectReducer } from "../state/projectReducer";

describe("delimiter sniffing", () => {
  it("detects commas, semicolons, and tabs", () => {
    expect(sniffDelimiter("a,b,c\n1,2,3\n4,5,6")).toBe(",");
    expect(sniffDelimiter("a;b;c\n1;2;3\n4;5;6")).toBe(";");
    expect(sniffDelimiter("a\tb\tc\n1\t2\t3\n4\t5\t6")).toBe("\t");
  });

  it("does not let quoted commas fool the tab detector", () => {
    const tsv = 'name\tnotes\nx\t"a,b,c"\ny\t"d,e"';
    expect(sniffDelimiter(tsv)).toBe("\t");
  });

  it("prefers a delimiter present on every line", () => {
    // Commas appear only in the first line, semicolons on every line.
    expect(sniffDelimiter('a,"x,y"\n1;2\n3;4')).toBe(";");
  });

  it("falls back to comma for delimiter-free text", () => {
    expect(sniffDelimiter("just one column\nanother value")).toBe(",");
  });

  it("handles CRLF input", () => {
    expect(sniffDelimiter("a,b\r\n1,2\r\n3,4")).toBe(",");
  });

  it("handles BOM-prefixed text", () => {
    expect(sniffDelimiter("\uFEFFa;b\r\n1;2")).toBe(";");
  });

  it("does not count decimal commas as comma field separators", () => {
    expect(sniffDelimiter("dose;response\n0,1;4,9\n1;8,7")).toBe(";");
    expect(sniffDelimiter("dose\tresponse\n0,1\t4,9")).toBe("\t");
  });
});

describe("quoted-field parsing", () => {
  it("keeps delimiters inside quoted fields", () => {
    const parsed = parseDelimitedText('"a,b",2\n"c",3', ",");
    expect(parsed.rows).toEqual([["a,b", "2"], ["c", "3"]]);
  });

  it("unescapes doubled quotes", () => {
    const parsed = parseDelimitedText('"say ""hi""",7', ",");
    expect(parsed.rows).toEqual([['say "hi"', "7"]]);
  });

  it("keeps newlines inside quoted fields on one row", () => {
    const parsed = parseDelimitedText('"line1\nline2",1\nplain,2', ",");
    expect(parsed.rows).toEqual([["line1\nline2", "1"], ["plain", "2"]]);
  });

  it("normalizes CRLF and drops the trailing empty row", () => {
    const parsed = parseDelimitedText("a,b\r\n1,2\r\n3,4\r\n", ",");
    expect(parsed.rows).toEqual([["1", "2"], ["3", "4"]]);
  });

  it("drops interior blank lines but keeps ragged rows", () => {
    const parsed = parseDelimitedText("a,b\n1,2\n\n3", ",");
    expect(parsed.rows).toEqual([["1", "2"], ["3"]]);
  });

  it("allows an explicit delimiter override", () => {
    const parsed = parseDelimitedText("1;2,3\n4;5,6", ",");
    expect(parsed.delimiter).toBe(",");
    expect(parsed.rows).toEqual([["1;2", "3"], ["4;5", "6"]]);
  });

  it("strips a leading BOM from the first header", () => {
    const parsed = parseDelimitedText("\uFEFFdose,response\r\n0,4.9\r\n");
    expect(parsed.headers).toEqual(["dose", "response"]);
    expect(parsed.rows).toEqual([["0", "4.9"]]);
  });

  it("does not let an explicit comma override reinterpret decimal commas", () => {
    // A comma-delimited file with decimal commas is ambiguous; an explicit
    // comma override must keep the user's chosen field split rather than
    // silently reinterpreting it.
    const parsed = parseDelimitedText("1,5;2,5\n3,5;4,5", ",");
    expect(parsed.delimiter).toBe(",");
    expect(parsed.decimalComma).toBe(false);
    expect(parsed.rows).toEqual([
      ["1", "5;2", "5"],
      ["3", "5;4", "5"],
    ]);
    const sheet = buildDataSheet(parsed, {
      title: "Explicit",
      tableKind: "column",
    });
    expect(sheet.columns[1]?.values).toEqual(["5;2", "5;4"]);
  });
});

describe("decimal-comma imports", () => {
  it("treats commas as decimal separators when the field delimiter is not comma", () => {
    const parsed = parseDelimitedText("dose;response\n0,1;4,9\n1;8,7");
    expect(parsed.delimiter).toBe(";");
    expect(parsed.decimalComma).toBe(true);
    expect(parsed.headers).toEqual(["dose", "response"]);
    expect(parsed.rows).toEqual([
      ["0,1", "4,9"],
      ["1", "8,7"],
    ]);

    const sheet = buildDataSheet(parsed, {
      title: "European",
      tableKind: "column",
    });
    expect(sheet.columns.map((column) => column.kind)).toEqual(["y", "y"]);
    expect(sheet.columns[0]?.values).toEqual([0.1, 1]);
    expect(sheet.columns[1]?.values).toEqual([4.9, 8.7]);
  });

  it("keeps a single-column decimal-comma file in one column", () => {
    const parsed = parseDelimitedText("value\n12,3\n4,5\n0,75");
    expect(parsed.headers).toEqual(["value"]);
    expect(parsed.rows).toEqual([["12,3"], ["4,5"], ["0,75"]]);

    const sheet = buildDataSheet(parsed, {
      title: "Single",
      tableKind: "column",
    });
    expect(sheet.columns).toHaveLength(1);
    expect(sheet.columns[0]?.kind).toBe("y");
    expect(sheet.columns[0]?.values).toEqual([12.3, 4.5, 0.75]);
  });

  it("never treats a decimal comma as numeric for a comma-delimited file", () => {
    expect(isNumericText("12,3")).toBe(false);
    expect(inferColumnKinds([["12,3"]], false)).toEqual(["label"]);
    expect(inferColumnKinds([["12,3"]], false, true)).toEqual(["y"]);
  });
});

describe("header detection", () => {
  it("treats an all-text first row as headers", () => {
    const parsed = parseDelimitedText("dose,response\n1,2");
    expect(parsed.hasHeader).toBe(true);
    expect(parsed.headers).toEqual(["dose", "response"]);
    expect(parsed.rows).toEqual([["1", "2"]]);
  });

  it("treats a numeric first row as data", () => {
    const parsed = parseDelimitedText("1,2\n3,4");
    expect(parsed.hasHeader).toBe(false);
    expect(parsed.headers).toBeNull();
    expect(parsed.rows).toEqual([["1", "2"], ["3", "4"]]);
  });

  it("treats a mixed first row as data (safe default)", () => {
    const parsed = parseDelimitedText("dose,2\n1,3");
    expect(parsed.hasHeader).toBe(false);
    expect(parsed.rows).toEqual([["dose", "2"], ["1", "3"]]);
  });

  it("handles header-only files", () => {
    const parsed = parseDelimitedText("a,b,c");
    expect(parsed.hasHeader).toBe(true);
    expect(parsed.rows).toEqual([]);
  });

  it("returns an empty table for empty text", () => {
    const parsed = parseDelimitedText("   \n  ");
    expect(parsed.hasHeader).toBe(false);
    expect(parsed.rows).toEqual([]);
  });
});

describe("column kind inference", () => {
  it("marks fully numeric columns as y", () => {
    expect(inferColumnKinds([["1", "x"], ["2", "y"]], false)).toEqual([
      "y",
      "label",
    ]);
  });

  it("assigns x to the first column when requested", () => {
    expect(inferColumnKinds([["1", "2"], ["3", "4"]], true)).toEqual([
      "x",
      "y",
    ]);
  });

  it("keeps a non-numeric first column a label even with hasX", () => {
    expect(inferColumnKinds([["wt", "1"], ["ko", "2"]], true)).toEqual([
      "label",
      "y",
    ]);
  });

  it("treats empty columns as labels", () => {
    expect(inferColumnKinds([["1", ""], ["2", ""]], false)).toEqual([
      "y",
      "label",
    ]);
  });

  it("accepts scientific notation and decimals", () => {
    expect(isNumericText("1e-3")).toBe(true);
    expect(isNumericText(".5")).toBe(true);
    expect(isNumericText("-2.5E+2")).toBe(true);
    expect(isNumericText("1,2")).toBe(false);
    expect(isNumericText("")).toBe(false);
  });
});

describe("buildDataSheet", () => {
  it("creates a typed sheet from headered CSV text", () => {
    const sheet = buildDataSheet(parseDelimitedText("dose,response\n0,4.9\n0.3,6.1"), {
      title: "Dose response",
      tableKind: "xy",
      hasX: true,
    });
    expect(sheet.type).toBe("Data");
    expect(sheet.title).toBe("Dose response");
    expect(sheet.tableKind).toBe("xy");
    expect(sheet.columns.map((column) => column.title)).toEqual([
      "dose",
      "response",
    ]);
    expect(sheet.columns.map((column) => column.kind)).toEqual(["x", "y"]);
    expect(sheet.columns[0]?.values).toEqual([0, 0.3]);
    expect(sheet.columns[1]?.values).toEqual([4.9, 6.1]);
  });

  it("names untitled columns and pads ragged rows with nulls", () => {
    const sheet = buildDataSheet(parseDelimitedText("1,2\n3"), {
      title: "T",
      tableKind: "column",
    });
    expect(sheet.columns.map((column) => column.title)).toEqual([
      "Column 1",
      "Column 2",
    ]);
    expect(sheet.columns[1]?.values).toEqual([2, null]);
  });

  it("degrades an X assignment to y in column tables", () => {
    const sheet = buildDataSheet(parseDelimitedText("1,2\n3,4"), {
      title: "T",
      tableKind: "column",
      kinds: ["x", "y"],
    });
    expect(sheet.columns.map((column) => column.kind)).toEqual(["y", "y"]);
  });

  it("keeps explicit label kinds (survival-style data)", () => {
    const sheet = buildDataSheet(
      parseDelimitedText("6,1,DrugA\n9,0,DrugA"),
      {
        title: "Survival",
        tableKind: "multiVariable",
        kinds: ["x", "y", "label"],
      },
    );
    expect(sheet.columns.map((column) => column.kind)).toEqual([
      "x",
      "y",
      "label",
    ]);
    expect(sheet.columns[2]?.values).toEqual(["DrugA", "DrugA"]);
  });

  it("imports missing-value markers as nulls and keeps numeric kinds", () => {
    expect(isMissingText("NA")).toBe(true);
    expect(isMissingText(" nan ")).toBe(true);
    expect(isMissingText("N/A")).toBe(true);
    expect(isMissingText("-")).toBe(true);
    expect(isMissingText("0")).toBe(false);

    const sheet = buildDataSheet(
      parseDelimitedText("group,value\nA,1\nB,\nC,NA\nD,NaN\nE,-\nF,3"),
      { title: "Missing", tableKind: "column" },
    );
    expect(sheet.columns.map((column) => column.kind)).toEqual(["label", "y"]);
    expect(sheet.columns[1]?.values).toEqual([1, null, null, null, null, 3]);
  });

  it("makes duplicate column titles unique, keeping the first unchanged", () => {
    const sheet = buildDataSheet(
      parseDelimitedText("dose,dose,dose,response\n1,2,3,4"),
      { title: "Duplicates", tableKind: "column" },
    );
    expect(sheet.columns.map((column) => column.title)).toEqual([
      "dose",
      "dose (2)",
      "dose (3)",
      "response",
    ]);
    expect(sheet.columns.map((column) => column.values)).toEqual([
      [1],
      [2],
      [3],
      [4],
    ]);
  });

  it("dedupes generated Column N titles against explicit headers", () => {
    const sheet = buildDataSheet(
      parseDelimitedText(",Column 1\n1,2"),
      { title: "Fallback collision", tableKind: "column" },
    );
    expect(sheet.columns.map((column) => column.title)).toEqual([
      "Column 1",
      "Column 1 (2)",
    ]);
  });
});

describe("import → reducer round-trip", () => {
  it("adds an imported CSV as a Data sheet with the right kinds", () => {
    const csv = [
      "dose,response",
      "0,4.9",
      "0.1,5.2",
      "1,8.7",
      "10,19.6",
    ].join("\n");
    const sheet: SheetData = buildDataSheet(parseDelimitedText(csv), {
      title: "Imported dose response",
      tableKind: "xy",
      hasX: true,
    });

    let project = projectReducer(createProject("Round trip"), {
      type: "sheet/add",
      table: sheet,
    });
    project = projectReducer(project, {
      type: "sheet/rename",
      sheetId: sheet.id,
      title: "Dose response (imported)",
    });

    const stored = project.sheets.find(
      (candidate): candidate is SheetData =>
        candidate.type === "Data" && candidate.id === sheet.id,
    );
    expect(stored).toBeDefined();
    expect(stored?.title).toBe("Dose response (imported)");
    expect(stored?.tableKind).toBe("xy");
    expect(stored?.columns.map((column) => column.kind)).toEqual(["x", "y"]);
    expect(stored?.columns.map((column) => column.title)).toEqual([
      "dose",
      "response",
    ]);
    expect(stored?.columns[1]?.values).toEqual([4.9, 5.2, 8.7, 19.6]);
  });
});
