// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { buildDataSheet } from "./import";
import { parseWorkbook, parseXmlTables } from "./importers";
import type { SheetData } from "./model";

interface SheetSpec {
  name: string;
  rows: unknown[][];
}

function writeWorkbook(sheets: SheetSpec[]): ArrayBuffer {
  const workbook = XLSX.utils.book_new();
  for (const sheet of sheets) {
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet(sheet.rows),
      sheet.name,
    );
  }
  return XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

function columnValues(sheet: SheetData, index: number): unknown[] {
  return sheet.columns[index]?.values ?? [];
}

describe("workbook import", () => {
  it("parses worksheets into the normalized table shape", () => {
    const sheets = parseWorkbook(
      writeWorkbook([
        {
          name: "Dose response",
          rows: [
            ["dose", "response"],
            [0, 4.9],
            [0.3, 6.1],
          ],
        },
        {
          name: "Notes",
          rows: [
            ["sample", "comment"],
            ["a", "first"],
          ],
        },
      ]),
    );

    expect(sheets.map((sheet) => sheet.title)).toEqual([
      "Dose response",
      "Notes",
    ]);
    expect(sheets[0]?.delimiter).toBe(",");
    expect(sheets[0]?.hasHeader).toBe(true);
    expect(sheets[0]?.headers).toEqual(["dose", "response"]);
    expect(sheets[0]?.rows).toEqual([
      ["0", "4.9"],
      ["0.3", "6.1"],
    ]);
    expect(sheets[1]?.rows).toEqual([["a", "first"]]);
  });

  it("lists every sheet, including empty worksheets", () => {
    const sheets = parseWorkbook(
      writeWorkbook([
        { name: "Data", rows: [["a"], [1]] },
        { name: "Empty", rows: [] },
      ]),
    );

    expect(sheets).toHaveLength(2);
    expect(sheets[1]?.title).toBe("Empty");
    expect(sheets[1]?.hasHeader).toBe(false);
    expect(sheets[1]?.headers).toBeNull();
    expect(sheets[1]?.rows).toEqual([]);
  });

  it("coerces date cells to ISO date strings and keeps numbers numeric", () => {
    const sheets = parseWorkbook(
      writeWorkbook([
        {
          name: "Dates",
          rows: [
            ["day", "measured at", "value"],
            [new Date(2024, 0, 15), new Date(2024, 0, 15, 13, 45, 30), 3],
          ],
        },
      ]),
    );

    expect(sheets[0]?.rows).toEqual([
      ["2024-01-15", "2024-01-15T13:45:30", "3"],
    ]);
  });

  it("converts date serials exactly, with no time-of-day on date-only cells", () => {
    const workbook = XLSX.utils.book_new();
    const sheet: XLSX.WorkSheet = {
      A1: { t: "s", v: "day" },
      B1: { t: "s", v: "recorded" },
      A2: { t: "n", v: 45306, z: "yyyy-mm-dd" },
      A3: { t: "n", v: 45307, z: "yyyy-mm-dd" },
      B2: { t: "n", v: 45306 + 49530 / 86400, z: "yyyy-mm-dd hh:mm:ss" },
      B3: { t: "n", v: 45307 + 1800 / 86400, z: "yyyy-mm-dd hh:mm:ss" },
      "!ref": "A1:B3",
    } as XLSX.WorkSheet;
    XLSX.utils.book_append_sheet(workbook, sheet, "Serials");
    const buffer = XLSX.write(workbook, {
      type: "array",
      bookType: "xlsx",
    }) as ArrayBuffer;

    const parsed = parseWorkbook(buffer)[0];
    expect(parsed?.rows).toEqual([
      ["2024-01-15", "2024-01-15T13:45:30"],
      ["2024-01-16", "2024-01-16T00:30:00"],
    ]);
  });

  it("honors the workbook's 1904 date system", () => {
    const workbook = XLSX.utils.book_new();
    workbook.Workbook = { WBProps: { date1904: true } };
    const sheet: XLSX.WorkSheet = {
      A1: { t: "s", v: "day" },
      // 1904 system: serial 43844 = 2024-01-15 (1900 serial 45306 - 1462).
      A2: { t: "n", v: 43844, z: "yyyy-mm-dd" },
      "!ref": "A1:A2",
    } as XLSX.WorkSheet;
    XLSX.utils.book_append_sheet(workbook, sheet, "1904 dates");
    const buffer = XLSX.write(workbook, {
      type: "array",
      bookType: "xlsx",
    }) as ArrayBuffer;

    const parsed = parseWorkbook(buffer)[0];
    expect(parsed?.rows).toEqual([["2024-01-15"]]);
  });

  it("imports cached formula results instead of formula text", () => {
    const workbook = XLSX.utils.book_new();
    const sheet: XLSX.WorkSheet = {
      A1: { t: "s", v: "value" },
      B1: { t: "s", v: "doubled" },
      A2: { t: "n", v: 21 },
      B2: { t: "n", v: 42, f: "A2*2" },
      "!ref": "A1:B2",
    } as XLSX.WorkSheet;
    XLSX.utils.book_append_sheet(workbook, sheet, "Formulas");
    const buffer = XLSX.write(workbook, {
      type: "array",
      bookType: "xlsx",
    }) as ArrayBuffer;

    const parsed = parseWorkbook(buffer)[0];
    expect(parsed?.rows).toEqual([["21", "42"]]);
    expect(JSON.stringify(parsed?.rows)).not.toContain("A2*2");
  });

  it("keeps the top-left value of merged cells", () => {
    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet([
      ["group", "value"],
      ["A", 1],
      ["", 2],
    ]);
    worksheet["!merges"] = [XLSX.utils.decode_range("A2:A3")];
    XLSX.utils.book_append_sheet(workbook, worksheet, "Merged");
    const buffer = XLSX.write(workbook, {
      type: "array",
      bookType: "xlsx",
    }) as ArrayBuffer;

    const sheets = parseWorkbook(buffer);
    expect(sheets[0]?.headers).toEqual(["group", "value"]);
    expect(sheets[0]?.rows).toEqual([
      ["A", "1"],
      ["", "2"],
    ]);
  });

  it("accepts a binary string workbook", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([
        ["a", "b"],
        [1, 2],
      ]),
      "Sheet1",
    );
    const binary = XLSX.write(workbook, {
      type: "binary",
      bookType: "xlsx",
    }) as string;

    const sheets = parseWorkbook(binary);
    expect(sheets[0]?.headers).toEqual(["a", "b"]);
    expect(sheets[0]?.rows).toEqual([["1", "2"]]);
  });

  it("builds a typed Data sheet from a parsed worksheet", () => {
    const sheets = parseWorkbook(
      writeWorkbook([
        {
          name: "Dose response",
          rows: [
            ["dose", "response"],
            [0, 4.9],
            [0.3, 6.1],
          ],
        },
      ]),
    );
    const parsed = sheets[0];
    expect(parsed).toBeDefined();
    if (parsed === undefined) {
      return;
    }
    const sheet = buildDataSheet(parsed, {
      title: parsed.title ?? "Imported",
      tableKind: "xy",
      hasX: true,
    });
    expect(sheet.columns.map((column) => column.kind)).toEqual(["x", "y"]);
    expect(columnValues(sheet, 0)).toEqual([0, 0.3]);
    expect(columnValues(sheet, 1)).toEqual([4.9, 6.1]);
  });
});

const XML_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:example:table">
  <Table>
    <Title>Dose response</Title>
    <Column>
      <Title>X</Title>
      <d>0</d>
      <d>1</d>
      <d>2</d>
    </Column>
    <Column>
      <Title>Response</Title>
      <Subcolumn>
        <Title>Rep A</Title>
        <d>1.5</d>
        <d>2.5</d>
      </Subcolumn>
      <Subcolumn>
        <d>1.7</d>
        <d>2.7</d>
        <d>3.7</d>
      </Subcolumn>
    </Column>
  </Table>
  <Table>
    <Title>Groups</Title>
    <Column>
      <Title>Control</Title>
      <d>1</d>
      <d>2</d>
    </Column>
    <Column>
      <Title>Treatment</Title>
      <d>3</d>
      <d>4</d>
    </Column>
    <Column>
      <Title>Notes</Title>
      <d>low</d>
      <d>high</d>
    </Column>
  </Table>
</Document>`;

describe("XML table import", () => {
  it("parses multiple tables with namespace-agnostic structure", () => {
    const tables = parseXmlTables(XML_FIXTURE);

    expect(tables).toHaveLength(2);
    expect(tables.map((table) => table.title)).toEqual([
      "Dose response",
      "Groups",
    ]);

    const xy = tables[0];
    expect(xy?.tableKind).toBe("xy");
    expect(xy?.headers).toEqual([
      "X",
      "Response — Rep A",
      "Response — 2",
    ]);
    expect(xy?.rows).toEqual([
      ["0", "1.5", "1.7"],
      ["1", "2.5", "2.7"],
      ["2", "", "3.7"],
    ]);
    expect(xy?.kinds).toEqual(["x", "y", "y"]);

    const column = tables[1];
    expect(column?.tableKind).toBe("column");
    expect(column?.headers).toEqual(["Control", "Treatment", "Notes"]);
    expect(column?.kinds).toEqual(["y", "y", "label"]);
    expect(column?.rows).toEqual([
      ["1", "3", "low"],
      ["2", "4", "high"],
    ]);
  });

  it("reports whether tables contain replicate subcolumns", () => {
    const tables = parseXmlTables(XML_FIXTURE);
    expect(tables[0]?.hasSubcolumns).toBe(true);
    expect(tables[1]?.hasSubcolumns).toBe(false);
  });

  it("aggregates replicates to row-wise mean and sample SD on request", () => {
    const table = parseXmlTables(XML_FIXTURE, {
      aggregateReplicates: true,
    })[0];
    expect(table).toBeDefined();
    if (table === undefined) {
      return;
    }
    expect(table.headers).toEqual([
      "X",
      "Response (mean)",
      "Response (SD)",
    ]);
    expect(table.kinds).toEqual(["x", "y", "y"]);
    expect(table.rows.map((row) => row.slice(0, 2))).toEqual([
      ["0", "1.6"],
      ["1", "2.6"],
      ["2", "3.7"],
    ]);
    expect(Number(table.rows[0]?.[2])).toBeCloseTo(Math.sqrt(0.02), 12);
    expect(Number(table.rows[1]?.[2])).toBeCloseTo(Math.sqrt(0.02), 12);
    expect(table.rows[2]?.[2]).toBe("");

    const sheet = buildDataSheet(table, {
      title: table.title,
      tableKind: table.tableKind,
      kinds: table.kinds,
    });
    expect(sheet.columns.map((column) => column.title)).toEqual([
      "X",
      "Response (mean)",
      "Response (SD)",
    ]);
    expect(columnValues(sheet, 1)).toEqual([1.6, 2.6, 3.7]);
    const sds = columnValues(sheet, 2);
    expect(sds[0]).toBeCloseTo(Math.sqrt(0.02), 12);
    expect(sds[1]).toBeCloseTo(Math.sqrt(0.02), 12);
    expect(sds[2]).toBeNull();
  });

  it("turns empty replicate groups into null mean and SD cells", () => {
    const xml = `<Table>
      <Title>Replicates</Title>
      <Column>
        <Title>Response</Title>
        <Subcolumn><d></d><d>5</d><d>3</d></Subcolumn>
        <Subcolumn><d> </d><d>7</d><d></d></Subcolumn>
      </Column>
    </Table>`;
    const table = parseXmlTables(xml, { aggregateReplicates: true })[0];
    expect(table).toBeDefined();
    if (table === undefined) {
      return;
    }
    expect(table.rows[0]).toEqual(["", ""]);
    expect(table.rows[1]?.[0]).toBe("6");
    expect(Number(table.rows[1]?.[1])).toBeCloseTo(Math.sqrt(2), 12);
    expect(table.rows[2]).toEqual(["3", ""]);
    const sheet = buildDataSheet(table, {
      title: table.title,
      tableKind: table.tableKind,
      kinds: table.kinds,
    });
    expect(columnValues(sheet, 0)).toEqual([null, 6, 3]);
    const sds = columnValues(sheet, 1);
    expect(sds[0]).toBeNull();
    expect(sds[1]).toBeCloseTo(Math.sqrt(2), 12);
    expect(sds[2]).toBeNull();
  });

  it("keeps an X parent aggregate as x and its SD as y", () => {
    const xml = `<Table>
      <Title>XY replicates</Title>
      <Column>
        <Title>X</Title>
        <Subcolumn><d>1</d></Subcolumn>
        <Subcolumn><d>3</d></Subcolumn>
      </Column>
      <Column>
        <Title>Y</Title>
        <Subcolumn><d>2</d></Subcolumn>
        <Subcolumn><d>4</d></Subcolumn>
      </Column>
    </Table>`;
    const table = parseXmlTables(xml, { aggregateReplicates: true })[0];
    expect(table).toBeDefined();
    expect(table?.headers).toEqual([
      "X (mean)",
      "X (SD)",
      "Y (mean)",
      "Y (SD)",
    ]);
    expect(table?.kinds).toEqual(["x", "y", "y", "y"]);
    expect(table?.tableKind).toBe("xy");
    expect(table?.rows[0]?.[0]).toBe("2");
    expect(Number(table?.rows[0]?.[1])).toBeCloseTo(Math.sqrt(2), 12);
    expect(table?.rows[0]?.[2]).toBe("3");
    expect(Number(table?.rows[0]?.[3])).toBeCloseTo(Math.sqrt(2), 12);
  });

  it("turns missing subcolumn entries into null cells", () => {
    const table = parseXmlTables(XML_FIXTURE)[0];
    expect(table).toBeDefined();
    if (table === undefined) {
      return;
    }
    const sheet = buildDataSheet(table, {
      title: table.title,
      tableKind: table.tableKind,
      kinds: table.kinds,
    });
    expect(sheet.columns.map((column) => column.title)).toEqual([
      "X",
      "Response — Rep A",
      "Response — 2",
    ]);
    expect(sheet.columns.map((column) => column.kind)).toEqual([
      "x",
      "y",
      "y",
    ]);
    expect(columnValues(sheet, 0)).toEqual([0, 1, 2]);
    expect(columnValues(sheet, 1)).toEqual([1.5, 2.5, null]);
    expect(columnValues(sheet, 2)).toEqual([1.7, 2.7, 3.7]);
  });

  it("handles tables without an X column and text columns", () => {
    const table = parseXmlTables(XML_FIXTURE)[1];
    expect(table).toBeDefined();
    if (table === undefined) {
      return;
    }
    const sheet = buildDataSheet(table, {
      title: table.title,
      tableKind: table.tableKind,
      kinds: table.kinds,
    });
    expect(sheet.tableKind).toBe("column");
    expect(sheet.columns.map((column) => column.kind)).toEqual([
      "y",
      "y",
      "label",
    ]);
    expect(columnValues(sheet, 2)).toEqual(["low", "high"]);
  });

  it("throws on malformed XML", () => {
    expect(() => parseXmlTables("<Table><Title>broken</Table>")).toThrow();
  });
});