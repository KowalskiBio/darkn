/**
 * CSV/TSV import: delimiter sniffing, quoted-field parsing, header
 * detection, column typing, and Data-sheet construction.
 *
 * Delimiter rules: candidates are comma, semicolon, and tab. Each candidate
 * is counted outside quoted fields across the first non-empty lines; a
 * delimiter that appears on every sampled line wins, otherwise the one with
 * the highest total count. Plain single-column text falls back to comma.
 *
 * Header rule: the first row is a header only when every non-empty cell in
 * it is non-numeric. A mixed row is treated as data (safe default).
 */

import { parseCellInput } from "./format";
import {
  createColumn,
  createId,
  type Cell,
  type ColumnKind,
  type SheetData,
  type TableKind,
} from "./model";

export type Delimiter = "," | ";" | "\t";
export type DelimiterChoice = Delimiter | "auto";

/** Mirrors the numeric grammar in format.ts (parseCellInput). */
const NUMERIC_TEXT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export interface ParsedTable {
  delimiter: Delimiter;
  /** True when the first row was recognized as a header row. */
  hasHeader: boolean;
  /** Header titles (trimmed), or null when the first row is data. */
  headers: string[] | null;
  /** Data rows (header row excluded), padded rows may be ragged. */
  rows: string[][];
  /**
   * Optional source title for formats that carry one (workbook sheet name,
   * XML table title). CSV/TSV parses leave this undefined.
   */
  title?: string;
}

export function isNumericText(text: string): boolean {
  return NUMERIC_TEXT.test(text.trim());
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Count occurrences of `delimiter` that are not inside double quotes. */
function countOutsideQuotes(line: string, delimiter: Delimiter): number {
  let count = 0;
  let inQuotes = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (inQuotes && line[index + 1] === '"') {
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === delimiter && !inQuotes) {
      count += 1;
    }
  }
  return count;
}

/**
 * Pick the most plausible delimiter. A candidate present on every sampled
 * line beats one that is not; ties (and the fallback) go to the candidate
 * with the highest total occurrence count.
 */
export function sniffDelimiter(text: string): Delimiter {
  const candidates: Delimiter[] = [",", ";", "\t"];
  const sample = normalizeNewlines(text)
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(0, 25);
  if (sample.length === 0) {
    return ",";
  }
  let best: { delimiter: Delimiter; total: number; onEveryLine: boolean } = {
    delimiter: ",",
    total: 0,
    onEveryLine: false,
  };
  for (const delimiter of candidates) {
    const counts = sample.map((line) => countOutsideQuotes(line, delimiter));
    const total = counts.reduce((sum, count) => sum + count, 0);
    if (total === 0) {
      continue;
    }
    const onEveryLine = counts.every((count) => count > 0);
    const better =
      onEveryLine && !best.onEveryLine
        ? true
        : onEveryLine === best.onEveryLine && total > best.total;
    if (better) {
      best = { delimiter, total, onEveryLine };
    }
  }
  return best.total > 0 ? best.delimiter : ",";
}

/** RFC-4180-style parser (quoted fields, "" escapes, newlines in quotes). */
function splitRows(text: string, delimiter: Delimiter): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const source = normalizeNewlines(text);
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (inQuotes) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  row.push(field);
  rows.push(row);
  // Drop blank lines (trailing newline, stray empty rows). Quoted newlines
  // never produce a blank row here because they land inside a field.
  return rows.filter((candidate) =>
    candidate.some((cell) => cell.trim() !== ""),
  );
}

export function parseDelimitedText(
  text: string,
  choice: DelimiterChoice = "auto",
): ParsedTable {
  const delimiter = choice === "auto" ? sniffDelimiter(text) : choice;
  const rows = splitRows(text, delimiter);
  if (rows.length === 0) {
    return { delimiter, hasHeader: false, headers: null, rows: [] };
  }
  const hasHeader = detectHeader(rows);
  if (hasHeader) {
    const [headerRow, ...dataRows] = rows;
    return {
      delimiter,
      hasHeader,
      headers: headerRow.map((title) => title.trim()),
      rows: dataRows,
    };
  }
  return { delimiter, hasHeader, headers: null, rows };
}

/**
 * Header rule shared by CSV/TSV and workbook imports: the first row is a
 * header only when every non-empty cell in it is non-numeric. A mixed row is
 * treated as data (safe default).
 */
export function detectHeader(rows: string[][]): boolean {
  const first = rows[0];
  if (first === undefined) {
    return false;
  }
  const nonEmpty = first.filter((cell) => cell.trim() !== "");
  if (nonEmpty.length === 0) {
    return false;
  }
  return nonEmpty.every((cell) => !isNumericText(cell));
}

/**
 * Column typing: a column whose non-empty values are all numeric becomes a
 * value column ("y"); anything else is a label. With `hasX`, the first
 * numeric column becomes the X column instead.
 */
export function inferColumnKinds(
  rows: string[][],
  hasX: boolean,
): ColumnKind[] {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const kinds: ColumnKind[] = [];
  for (let index = 0; index < width; index += 1) {
    const values = rows
      .map((row) => row[index] ?? "")
      .filter((cell) => cell.trim() !== "");
    const numeric =
      values.length > 0 && values.every((cell) => isNumericText(cell));
    if (index === 0 && hasX && numeric) {
      kinds.push("x");
    } else {
      kinds.push(numeric ? "y" : "label");
    }
  }
  return kinds;
}

export interface BuildSheetOptions {
  title: string;
  tableKind: TableKind;
  /** Explicit per-column kinds; defaults to inferred typing. */
  kinds?: ColumnKind[];
  /** Treat the first numeric column as X (applies to xy tables). */
  hasX?: boolean;
}

/**
 * Column tables carry only value columns; an X assignment there degrades
 * to "y". Other table kinds keep the assigned kinds.
 */
function normalizeKinds(kinds: ColumnKind[], tableKind: TableKind): ColumnKind[] {
  if (tableKind !== "column") {
    return kinds;
  }
  return kinds.map((kind) => (kind === "x" ? "y" : kind));
}

/** Build a Data sheet from parsed CSV/TSV text. */
export function buildDataSheet(
  parsed: ParsedTable,
  options: BuildSheetOptions,
): SheetData {
  const width = Math.max(
    parsed.headers?.length ?? 0,
    parsed.rows.reduce((max, row) => Math.max(max, row.length), 0),
  );
  const inferred = inferColumnKinds(parsed.rows, options.hasX ?? false);
  const requested =
    options.kinds ??
    Array.from({ length: width }, (_, index) => inferred[index] ?? "y");
  const kinds = normalizeKinds(
    Array.from({ length: width }, (_, index) => requested[index] ?? "y"),
    options.tableKind,
  );

  const columns = Array.from({ length: width }, (_, index) => {
    const header = parsed.headers?.[index]?.trim() ?? "";
    const title = header !== "" ? header : `Column ${index + 1}`;
    const values: Cell[] = parsed.rows.map((row) => {
      const raw = row[index];
      if (raw === undefined || raw.trim() === "") {
        return null;
      }
      return parseCellInput(raw);
    });
    return createColumn(kinds[index] as ColumnKind, title, values);
  });

  return {
    type: "Data",
    id: createId(),
    title: options.title,
    tableKind: options.tableKind,
    columns,
  };
}
