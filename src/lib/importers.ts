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
 * - By default subcolumns are replicates and are flattened into separate
 *   columns named "<parent title> — <subcolumn title or 1-based index>".
 * - With `aggregateReplicates`, each replicated group is instead collapsed
 *   to "<parent title> (mean)" and "<parent title> (SD)" columns. SD is the
 *   sample standard deviation (n - 1); groups with fewer than two numeric
 *   values produce empty cells, which become nulls in the data sheet.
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
  /** True when at least one Column contains Subcolumn replicates. */
  hasSubcolumns: boolean;
}

export interface XmlParseOptions {
  /**
   * Collapse each replicated Column to `<parent> (mean)` and
   * `<parent> (SD)` instead of flattening every Subcolumn. Defaults to false.
   */
  aggregateReplicates?: boolean;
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
  /** Structural kinds take precedence over content inference. */
  kind?: ColumnKind;
}

function numericReplicateValue(value: string): number | null {
  if (!isNumericText(value)) {
    return null;
  }
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function formatAggregate(value: number): string {
  if (!Number.isFinite(value)) {
    return "";
  }
  return String(Object.is(value, -0) ? 0 : value);
}

/**
 * Collapse one parent's replicate subcolumns row-wise. Missing/non-numeric
 * cells are ignored; rows with no numeric replicate get an empty mean, and
 * rows with fewer than two numeric replicates get an empty sample SD.
 */
function aggregateReplicates(
  parentLabel: string,
  parentIndex: number,
  isX: boolean,
  subcolumns: Element[],
): FlatXmlColumn[] {
  const values = subcolumns.map((subcolumn) => extractValues(subcolumn));
  const rowCount = values.reduce(
    (max, column) => Math.max(max, column.length),
    0,
  );
  const means: string[] = [];
  const sds: string[] = [];
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const replicateValues = values
      .map((column) => numericReplicateValue(column[rowIndex] ?? ""))
      .filter((value): value is number => value !== null);
    if (replicateValues.length === 0) {
      means.push("");
      sds.push("");
      continue;
    }
    const mean =
      replicateValues.reduce((sum, value) => sum + value, 0) /
      replicateValues.length;
    means.push(formatAggregate(mean));
    if (replicateValues.length < 2) {
      sds.push("");
      continue;
    }
    const sumSquares = replicateValues.reduce(
      (sum, value) => sum + (value - mean) ** 2,
      0,
    );
    sds.push(formatAggregate(Math.sqrt(sumSquares / (replicateValues.length - 1))));
  }
  return [
    {
      title: `${parentLabel} (mean)`,
      values: means,
      parentIndex,
      kind: isX ? "x" : "y",
    },
    {
      title: `${parentLabel} (SD)`,
      values: sds,
      parentIndex,
      // SD is a spread, not another predictor coordinate.
      kind: "y",
    },
  ];
}

function flattenColumns(
  columnElements: Element[],
  aggregate = false,
): FlatXmlColumn[] {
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
    if (aggregate) {
      flat.push(
        ...aggregateReplicates(
          parentLabel,
          parentIndex,
          parentTitle.trim().toLowerCase() === "x",
          subcolumns,
        ),
      );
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
    if (column.kind !== undefined) {
      return column.kind;
    }
    if (column.parentIndex === xColumnIndex) {
      return "x";
    }
    const nonEmpty = column.values.filter((value) => value.trim() !== "");
    const numeric =
      nonEmpty.length > 0 && nonEmpty.every((value) => isNumericText(value));
    return numeric ? "y" : "label";
  });
}

function parseXmlTable(
  table: Element,
  index: number,
  options: XmlParseOptions,
): ParsedXmlTable {
  const rawTitle = directChildText(table, "Title");
  const title = rawTitle !== "" ? rawTitle : `Table ${index + 1}`;
  const columnElements = tableColumns(table);
  const xColumnIndex = columnElements.findIndex(
    (column) => directChildText(column, "Title").toLowerCase() === "x",
  );
  const hasSubcolumns = columnElements.some(
    (column) => columnSubcolumns(column).length > 0,
  );
  const columns = flattenColumns(
    columnElements,
    options.aggregateReplicates === true,
  );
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
    hasSubcolumns,
  };
}

/**
 * Parse a structured XML table document. Namespace prefixes are ignored; only
 * the local structure (Table/Column/Subcolumn/Title) matters.
 */
export function parseXmlTables(
  text: string,
  options: XmlParseOptions = {},
): ParsedXmlTable[] {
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
  return tables.map((table, index) => parseXmlTable(table, index, options));
}