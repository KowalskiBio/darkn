/**
 * Batch A fixtures (workflows S001–S020, import & table creation).
 *
 * Every file the batch suite exercises is generated here so the scenarios
 * are real, deterministic file contents. Run standalone with
 *
 *   node qa/simple-A/make-fixtures.mjs
 *
 * or import { ensureFixtures } from a test to (re)build them on demand.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";

const here = dirname(fileURLToPath(import.meta.url));

/** Serial number for 2024-01-15 in the Excel 1900 system. */
const DAY_2024_01_15 = 45306;

/** Seconds-of-day fraction for 13:45:30 as an Excel serial fraction. */
const TIME_13_45_30 = (13 * 3600 + 45 * 60 + 30) / 86400;

function writeText(dir, name, content) {
  writeFileSync(join(dir, name), content, "utf8");
}

function writeWorkbook(dir, name, builder) {
  const workbook = XLSX.utils.book_new();
  builder(workbook);
  const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
  writeFileSync(join(dir, name), buffer);
}

/* --------------------------------- CSV/TSV -------------------------------- */

function semicolonEuropeanCsv() {
  return ["dose;response", "0;4.9", "0.1;5.2", "1;8.7", "10;19.6"].join("\n") + "\n";
}

function decimalCommaCsv() {
  // Semicolon-delimited European file: the comma is a decimal separator.
  return [
    "dose;response",
    "0,1;4,9",
    "0,3;6,1",
    "1;8,7",
    "10;19,6",
  ].join("\n") + "\n";
}

function decimalCommaSingleColumnCsv() {
  // Comma-delimited file where the only commas are decimal commas.
  return ["value", "12,3", "4,5", "0,75"].join("\n") + "\n";
}

function quotedFieldsCsv() {
  return [
    "title,note,value",
    '"Run 1, batch A","line one\nline two",5',
    'plain,"say ""hi""",7',
  ].join("\n") + "\n";
}

function bomCrlfCsv() {
  const lines = ["dose,response", "0,4.9", "0.1,5.2", "1,8.7"].join("\r\n");
  return `\uFEFF${lines}\r\n`;
}

function largeCsv() {
  const lines = ["index,value,group"];
  for (let index = 0; index < 10000; index += 1) {
    lines.push(`${index},${index + 0.5},${index % 2 === 0 ? "A" : "B"}`);
  }
  return lines.join("\n") + "\n";
}

function singleColumnCsv() {
  return ["value", "1", "2", "3"].join("\n") + "\n";
}

function headerOnlyCsv() {
  return "dose,response\n";
}

function mixedColumnCsv() {
  return ["sample,score", "s1,12", "s2,NA", "s3,14"].join("\n") + "\n";
}

function missingZooCsv() {
  return [
    "group,value",
    "A,1",
    "B,",
    "C,NA",
    "D,NaN",
    "E,-",
    "F,3",
  ].join("\n") + "\n";
}

function reimportCsv() {
  return ["dose,response", "0,4.9", "0.1,5.2"].join("\n") + "\n";
}

function duplicateColumnsCsv() {
  return ["dose,dose,response", "1,2,3", "4,5,6"].join("\n") + "\n";
}

function pasteBlockTsv() {
  return ["Group\tValue", "A\t1", "B\t2"].join("\n") + "\n";
}

function pasteBlankRowsText() {
  // Trailing newline plus interior blank lines, as pasted from a spreadsheet
  // selection that includes empty rows.
  return ["a\tb", "1\t2", "", "", "3\t4"].join("\n") + "\n";
}

/* ---------------------------------- XML ----------------------------------- */

function replicatesXml() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:example:table">
  <Table>
    <Title>Dose response</Title>
    <Column>
      <Title>X</Title>
      <d>0</d>
      <d>1</d>
      <d>2</d>
      <d>3</d>
    </Column>
    <Column>
      <Title>Response</Title>
      <Subcolumn>
        <Title>Rep A</Title>
        <d>1</d>
        <d>3</d>
        <d>5</d>
        <d>7</d>
      </Subcolumn>
      <Subcolumn>
        <Title>Rep B</Title>
        <d>2</d>
        <d>4</d>
        <d>6</d>
        <d>8</d>
      </Subcolumn>
      <Subcolumn>
        <Title>Rep C</Title>
        <d>1.5</d>
        <d>2.5</d>
        <d>3.5</d>
        <d>4.5</d>
      </Subcolumn>
    </Column>
  </Table>
</Document>`;
}

function threeTablesXml() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:example:table">
  <Table>
    <Title>Baseline</Title>
    <Column>
      <Title>Control</Title>
      <d>1</d>
      <d>2</d>
    </Column>
    <Column>
      <Title>Notes</Title>
      <d>first</d>
      <d>second</d>
    </Column>
  </Table>
  <Table>
    <Title>Dose response</Title>
    <Column>
      <Title>X</Title>
      <d>0</d>
      <d>0.5</d>
      <d>1</d>
    </Column>
    <Column>
      <Title>Response</Title>
      <d>4.9</d>
      <d>6.2</d>
      <d>8.7</d>
    </Column>
  </Table>
  <Table>
    <Title>Summary</Title>
    <Column>
      <Title>Count</Title>
      <d>12</d>
      <d>15</d>
    </Column>
  </Table>
</Document>`;
}

/* ---------------------------------- XLSX ---------------------------------- */

function multiSheetWorkbook(workbook) {
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ["dose", "response"],
      [0, 4.9],
      [0.1, 5.2],
      [1, 8.7],
      [10, 19.6],
    ]),
    "Dose response",
  );
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ["group", "count"],
      ["control", 12],
      ["treated", 15],
      ["vehicle", 9],
    ]),
    "Groups",
  );
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([["note"], ["Created by fixture generator"]]),
    "Notes",
  );
}

function datesWorkbook(workbook) {
  const sheet = {};
  sheet["A1"] = { t: "s", v: "day" };
  sheet["B1"] = { t: "s", v: "recorded" };
  sheet["C1"] = { t: "s", v: "value" };
  // Date-only cells: 2024-01-15, 2024-01-16, 2024-02-01.
  sheet["A2"] = { t: "n", v: DAY_2024_01_15, z: "yyyy-mm-dd" };
  sheet["A3"] = { t: "n", v: DAY_2024_01_15 + 1, z: "yyyy-mm-dd" };
  sheet["A4"] = { t: "n", v: DAY_2024_01_15 + 17, z: "yyyy-mm-dd" };
  // Date-time cells: 2024-01-15 13:45:30 and 2024-01-16 00:30:00.
  sheet["B2"] = {
    t: "n",
    v: DAY_2024_01_15 + TIME_13_45_30,
    z: "yyyy-mm-dd hh:mm:ss",
  };
  sheet["B3"] = {
    t: "n",
    v: DAY_2024_01_15 + 1 + 1800 / 86400,
    z: "yyyy-mm-dd hh:mm:ss",
  };
  // Plain numbers must stay numbers even in the same sheet.
  sheet["C2"] = { t: "n", v: 3.5 };
  sheet["C3"] = { t: "n", v: -12.25 };
  sheet["C4"] = { t: "n", v: 19.6 };
  sheet["!ref"] = "A1:C4";
  XLSX.utils.book_append_sheet(workbook, sheet, "Dates");
}

function date1904Workbook(workbook) {
  workbook.Workbook = { WBProps: { date1904: true } };
  const sheet = {};
  sheet["A1"] = { t: "s", v: "day" };
  sheet["B1"] = { t: "s", v: "value" };
  // 1904 system: 2024-01-15 is serial 43844 (1900 serial 45306 - 1462).
  sheet["A2"] = { t: "n", v: 43844, z: "yyyy-mm-dd" };
  sheet["B2"] = { t: "n", v: 2.5 };
  sheet["!ref"] = "A1:B2";
  XLSX.utils.book_append_sheet(workbook, sheet, "1904 dates");
}

function mergedCellsWorkbook(workbook) {
  const sheet = XLSX.utils.aoa_to_sheet([
    ["group", "value"],
    ["A", 1],
    ["", 2],
    ["", 3],
  ]);
  sheet["!merges"] = [XLSX.utils.decode_range("A2:A4")];
  XLSX.utils.book_append_sheet(workbook, sheet, "Merged");
}

function formulasWorkbook(workbook) {
  const sheet = {};
  sheet["A1"] = { t: "s", v: "label" };
  sheet["B1"] = { t: "s", v: "value" };
  sheet["C1"] = { t: "s", v: "computed" };
  sheet["A2"] = { t: "s", v: "base" };
  sheet["B2"] = { t: "n", v: 12 };
  sheet["A3"] = { t: "s", v: "extra" };
  sheet["B3"] = { t: "n", v: 30 };
  // Formula cells carry cached values (as real Excel files do).
  sheet["C2"] = { t: "n", v: 42, f: "B2+B3" };
  sheet["C3"] = { t: "n", v: 720, f: "B2*B3" };
  // A text-valued formula: the cached result, never the formula text.
  sheet["A4"] = { t: "s", v: "base+x", f: 'CONCATENATE(A2,"+x")' };
  sheet["!ref"] = "A1:C4";
  XLSX.utils.book_append_sheet(workbook, sheet, "Formulas");
}

/* --------------------------------- driver --------------------------------- */

export const FIXTURE_DIR = join(here, "fixtures");

/**
 * (Re)write every fixture file. Idempotent and deterministic; tests call it
 * at module load so the suite is self-contained.
 */
export function ensureFixtures(dir = FIXTURE_DIR) {
  mkdirSync(dir, { recursive: true });

  writeText(dir, "semicolon-european.csv", semicolonEuropeanCsv());
  writeText(dir, "decimal-comma.csv", decimalCommaCsv());
  writeText(dir, "decimal-comma-single-column.csv", decimalCommaSingleColumnCsv());
  writeText(dir, "quoted-fields.csv", quotedFieldsCsv());
  writeText(dir, "bom-crlf.csv", bomCrlfCsv());
  writeText(dir, "large-10k.csv", largeCsv());
  writeText(dir, "single-column.csv", singleColumnCsv());
  writeText(dir, "header-only.csv", headerOnlyCsv());
  writeText(dir, "mixed-column.csv", mixedColumnCsv());
  writeText(dir, "missing-zoo.csv", missingZooCsv());
  writeText(dir, "reimport.csv", reimportCsv());
  writeText(dir, "duplicate-columns.csv", duplicateColumnsCsv());
  writeText(dir, "paste-block.tsv", pasteBlockTsv());
  writeText(dir, "paste-blank-rows.txt", pasteBlankRowsText());
  writeText(dir, "replicates.xml", replicatesXml());
  writeText(dir, "three-tables.xml", threeTablesXml());

  writeWorkbook(dir, "multi-sheet.xlsx", multiSheetWorkbook);
  writeWorkbook(dir, "dates.xlsx", datesWorkbook);
  writeWorkbook(dir, "dates-1904.xlsx", date1904Workbook);
  writeWorkbook(dir, "merged-cells.xlsx", mergedCellsWorkbook);
  writeWorkbook(dir, "formulas.xlsx", formulasWorkbook);

  return dir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  ensureFixtures();
  console.log(`fixtures written to ${FIXTURE_DIR}`);
}
