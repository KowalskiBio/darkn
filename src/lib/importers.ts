/**
 * Spreadsheet and structured XML table importers.
 *
 * Both formats normalize into the same ParsedTable shape used by the CSV/TSV
 * path so the import dialog can share one preview/column-kind flow.
 *
 * Workbook notes:
 * - SheetJS reads the file in the browser; no worker is needed.
 * - Dates are read as raw Date values (cellDates) and formatted explicitly as
 *   ISO date/date-time strings, while numeric cells stay numeric.
 * - Merged cells keep the top-left value; the remaining cells in the merged
 *   range stay empty (SheetJS stores the value only in the anchor cell).
 *
 * XML table notes:
 * - Generic structure only: <Table> elements containing <Column> elements,
 *   optionally with <Subcolumn> children. Matching is namespace-agnostic and
 *   based on element local names.
 * - <Table><Title> becomes the sheet title. A Column whose title is "X"
 *   makes the table XY; otherwise it is a column table.
 * - Subcolumns are replicates. They are flattened into separate columns named
 *   "<parent title> — <subcolumn title or 1-based index>".
 * - Non-numeric columns are label columns.
 */

import * as XLSX from "xlsx";
import {
  detectHeader,
  isNumericText,
  type ParsedTable,
} from "./import";
import type { ColumnKind, TableKind } from "./model";

export interface ParsedXmlTable extends ParsedTable {
  /** Table title from the document (always populated, with a fallback). */
  title: string;
  /** Inferred from the presence of a column titled "X". */
  tableKind: TableKind;
  /** Per-column kinds inferred from the XML structure and cell contents. */
  kinds: ColumnKind[];
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Format a Date read from a spreadsheet without going through UTC, which
 * could shift the calendar day in local time zones. Date-only cells become
 * YYYY-MM-DD; cells with a time component become local ISO date-time text.
 */
function formatWorkbookDate(value: Date): string {
  const date = `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(
    value.getDate(),
  )}`;
  const milliseconds = value.getMilliseconds();
  const hasTime =
    value.getHours() !== 0 ||
    value.getMinutes() !== 0 ||
    value.getSeconds() !== 0 ||
    milliseconds !== 0;
  if (!hasTime) {
    return date;
  }
  const time = `${date}T${pad2(value.getHours())}:${pad2(
    value.getMinutes(),
  )}:${pad2(value.getSeconds())}`;
  return milliseconds === 0
    ? time
    : `${time}.${String(milliseconds).padStart(3, "0")}`;
}

function workbookCellText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return formatWorkbookDate(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "boolean") {
    return value ? "TRUE" : "FALSE";
  }
  return String(value);
}

function parseWorksheet(sheet: XLSX.WorkSheet | undefined, title: string): ParsedTable {
  if (sheet === undefined || sheet["!ref"] === undefined) {
    return { delimiter: ",", hasHeader: false, headers: null, rows: [], title };
  }

  // raw:true keeps numbers numeric and Date objects as Dates; defval:null
  // leaves merged-range non-anchor cells empty; blankrows:false matches the
  // CSV path's treatment of blank lines.
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: null,
    blankrows: false,
  });
  const rows = matrix.map((row) => row.map(workbookCellText));
  const hasHeader = detectHeader(rows);
  if (hasHeader) {
    const [headerRow = [], ...dataRows] = rows;
    return {
      delimiter: ",",
      hasHeader,
      headers: headerRow.map((cell) => cell.trim()),
      rows: dataRows,
      title,
    };
  }
  return { delimiter: ",", hasHeader, headers: null, rows, title };
}

/**
 * Parse every worksheet in an .xlsx/.xls file. Sheet order matches the
 * workbook; each sheet carries its name in `title` for the dialog chooser.
 */
export function parseWorkbook(text: ArrayBuffer | string): ParsedTable[] {
  const workbook = XLSX.read(text, {
    type: typeof text === "string" ? "binary" : "array",
    cellDates: true,
  });
  return workbook.SheetNames.map((sheetName, index) =>
    parseWorksheet(
      workbook.Sheets[sheetName],
      sheetName.trim() !== "" ? sheetName : `Sheet ${index + 1}`,
    ),
  );
}

/* ------------------------------ XML tables ------------------------------ */

function localName(element: Element): string {
  return (element.localName || element.tagName).toLowerCase();
}

function isNamed(element: Element, name: string): boolean {
  return localName(element) === name.toLowerCase();
}

function childElements(element: Element, name?: string): Element[] {
  const children = Array.from(element.children);
  return name === undefined
    ? children
    : children.filter((child) => isNamed(child, name));
}

function directChild(element: Element, name: string): Element | undefined {
  return childElements(element, name)[0];
}

function directChildText(element: Element, name: string): string {
  return (directChild(element, name)?.textContent ?? "").trim();
}

/** Direct Column children, or Columns/Column when a wrapper is used. */
function tableColumns(table: Element): Element[] {
  const direct = childElements(table, "Column");
  if (direct.length > 0) {
    return direct;
  }
  const wrapper = directChild(table, "Columns");
  return wrapper === undefined ? [] : childElements(wrapper, "Column");
}

/** Direct Subcolumn children, or Subcolumns/Subcolumn when wrapped. */
function columnSubcolumns(column: Element): Element[] {
  const direct = childElements(column, "Subcolumn");
  if (direct.length > 0) {
    return direct;
  }
  const wrapper = directChild(column, "Subcolumns");
  return wrapper === undefined ? [] : childElements(wrapper, "Subcolumn");
}

function collectTables(root: Element, found: Element[] = []): Element[] {
  for (const child of Array.from(root.children)) {
    if (isNamed(child, "Table")) {
      found.push(child);
    }
    collectTables(child, found);
  }
  return found;
}

/**
 * Values are leaf elements inside a Column/Subcolumn, skipping the structural
 * elements (Title, nested Column/Subcolumn/Table). Wrappers such as a Values
 * group are traversed so generic documents stay structural.
 */
function extractValues(container: Element): string[] {
  const values: string[] = [];
  const visit = (element: Element) => {
    for (const child of Array.from(element.children)) {
      const name = localName(child);
      if (
        name === "title" ||
        name === "column" ||
        name === "columns" ||
        name === "subcolumn" ||
        name === "subcolumns" ||
        name === "table"
      ) {
        continue;
      }
      if (child.children.length === 0) {
        // Keep empty leaf elements as empty strings so they occupy a row slot
        // and become null cells after the normal build step.
        values.push((child.textContent ?? "").trim());
      } else {
        visit(child);
      }
    }
  };
  visit(container);
  return values;
}

interface FlatXmlColumn {
  title: string;
  values: string[];
  parentIndex: number;
}

function flattenColumns(columnElements: Element[]): FlatXmlColumn[] {
  const flat: FlatXmlColumn[] = [];
  columnElements.forEach((column, parentIndex) => {
    const parentTitle = directChildText(column, "Title");
    const parentLabel =
      parentTitle !== "" ? parentTitle : `Column ${parentIndex + 1}`;
    const subcolumns = columnSubcolumns(column);
    if (subcolumns.length === 0) {
      flat.push({
        title: parentTitle,
        values: extractValues(column),
        parentIndex,
      });
      return;
    }
    subcolumns.forEach((subcolumn, subIndex) => {
      const subTitle = directChildText(subcolumn, "Title");
      const subLabel = subTitle !== "" ? subTitle : String(subIndex + 1);
      flat.push({
        title: `${parentLabel} — ${subLabel}`,
        values: extractValues(subcolumn),
        parentIndex,
      });
    });
  });
  return flat;
}

function inferXmlKinds(
  columns: FlatXmlColumn[],
  xColumnIndex: number,
): ColumnKind[] {
  return columns.map((column) => {
    if (column.parentIndex === xColumnIndex) {
      return "x";
    }
    const nonEmpty = column.values.filter((value) => value.trim() !== "");
    const numeric =
      nonEmpty.length > 0 && nonEmpty.every((value) => isNumericText(value));
    return numeric ? "y" : "label";
  });
}

function parseXmlTable(table: Element, index: number): ParsedXmlTable {
  const rawTitle = directChildText(table, "Title");
  const title = rawTitle !== "" ? rawTitle : `Table ${index + 1}`;
  const columnElements = tableColumns(table);
  const xColumnIndex = columnElements.findIndex(
    (column) => directChildText(column, "Title").toLowerCase() === "x",
  );
  const columns = flattenColumns(columnElements);
  const rowCount = columns.reduce(
    (max, column) => Math.max(max, column.values.length),
    0,
  );
  const rows = Array.from({ length: rowCount }, (_, rowIndex) =>
    columns.map((column) => column.values[rowIndex] ?? ""),
  );

  return {
    delimiter: ",",
    // XML columns are defined structurally, so titles are always available
    // (possibly as empty strings) rather than inferred from a first row.
    hasHeader: true,
    headers: columns.map((column) => column.title),
    rows,
    title,
    tableKind: xColumnIndex >= 0 ? "xy" : "column",
    kinds: inferXmlKinds(columns, xColumnIndex),
  };
}

/**
 * Parse a structured XML table document. Namespace prefixes are ignored; only
 * the local structure (Table/Column/Subcolumn/Title) matters.
 */
export function parseXmlTables(text: string): ParsedXmlTable[] {
  const document = new DOMParser().parseFromString(text, "application/xml");
  const root = document.documentElement;
  if (
    root === null ||
    localName(root) === "parsererror" ||
    document.getElementsByTagName("parsererror").length > 0
  ) {
    throw new Error("The file is not well-formed XML.");
  }
  const tables =
    root !== null && localName(root) === "table"
      ? [root]
      : collectTables(root);
  return tables.map((table, index) => parseXmlTable(table, index));
}