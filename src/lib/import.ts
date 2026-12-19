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
   * True when comma-separated numbers in this table are European decimal
   * commas (12,3 = 12.3) rather than field separators. Set for text parsed
   * with a non-comma delimiter, or for the unambiguous single-column
   * decimal-comma shape (a header line followed by `12,3`-style numbers).
   */
  decimalComma?: boolean;
  /**
   * Optional source title for formats that carry one (workbook sheet name,
   * XML table title). CSV/TSV parses leave this undefined.
   */
  title?: string;
}

export function isNumericText(text: string): boolean {
  return NUMERIC_TEXT.test(text.trim());
}

/**
 * European decimal-comma numbers (12,3). Never treated as numeric on its
 * own — only through isNumericImportText, which knows whether the comma is
 * also the field delimiter.
 */
const DECIMAL_COMMA_TEXT = /^[+-]?\d+,\d+(?:[eE][+-]?\d+)?$/;

/**
 * Tokens that universally mean "missing value" in imported data (R NA, NaN,
 * spreadsheet dash placeholders). Applied per cell at import time so a
 * stray marker does not silently turn a numeric column into labels.
 */
const MISSING_TOKENS = new Set(["na", "nan", "n/a", "-"]);

/** True for empty cells and conventional missing-value markers. */
export function isMissingText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === "" || MISSING_TOKENS.has(trimmed.toLowerCase());
}

/**
 * Numeric check for imported cell text. With `decimalComma`, the European
 * decimal-comma grammar (12,3) also counts as numeric. Plain isNumericText
 * never accepts decimal commas, so callers that do not know the delimiter
 * stay conservative.
 */
export function isNumericImportText(
  text: string,
  decimalComma: boolean,
): boolean {
  const trimmed = text.trim();
  if (NUMERIC_TEXT.test(trimmed)) {
    return true;
  }
  return decimalComma && DECIMAL_COMMA_TEXT.test(trimmed);
}

/**
 * Parse one imported cell. Blank cells and missing-value markers become
 * null; numeric text becomes a number (decimal commas honored when the
 * comma is not the field delimiter); everything else stays verbatim text.
 */
export function parseImportCell(text: string, decimalComma: boolean): Cell {
  const trimmed = text.trim();
  if (decimalComma && DECIMAL_COMMA_TEXT.test(trimmed)) {
    const parsed = Number(trimmed.replace(",", "."));
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return parseCellInput(text);
}

function normalizeNewlines(text: string): string {
  // A leading BOM is byte-order metadata, not column data; strip it so the
  // first header title does not start with an invisible character.
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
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
      // A comma wedged between two digits is almost always a decimal
      // separator (12,3) in European files, not a field separator. Ignoring
      // those keeps semicolon/tab files with decimal commas from being
      // mistaken for comma-delimited ones. Integer-only comma files still
      // sniff as comma through the header row or the final fallback.
      if (
        delimiter === "," &&
        isDigit(line[index - 1]) &&
        isDigit(line[index + 1])
      ) {
        continue;
      }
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

/**
 * Recognize the one comma-delimited shape where decimal commas are
 * unambiguous: a single text header line followed by lines that are each
 * exactly one decimal-comma number (for example `value\n12,3\n4,5`). Such a
 * file would otherwise split into phantom integer columns. Multi-column
 * comma-delimited decimal files stay untouched — they are genuinely
 * ambiguous and need a user-facing decimal separator choice.
 */
function isSingleColumnDecimalComma(source: string): boolean {
  const lines = source.split("\n").filter((line) => line.trim() !== "");
  if (lines.length < 2) {
    return false;
  }
  const [first, ...rest] = lines;
  if (first.includes(",") || NUMERIC_TEXT.test(first.trim())) {
    return false;
  }
  if (
    rest.some(
      (line) =>
        countOutsideQuotes(line, ";") > 0 || countOutsideQuotes(line, "\t") > 0,
    )
  ) {
    return false;
  }
  return rest.every((line) => DECIMAL_COMMA_TEXT.test(line.trim()));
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
  const source = normalizeNewlines(text);
  const delimiter = choice === "auto" ? sniffDelimiter(source) : choice;
  const singleColumnDecimalComma =
    choice === "auto" && delimiter === "," && isSingleColumnDecimalComma(source);
  const decimalComma = delimiter !== "," || singleColumnDecimalComma;
  let rows = splitRows(source, delimiter);
  if (singleColumnDecimalComma) {
    // Re-merge the fields the comma split: every data line is exactly one
    // decimal-comma number, so joining restores the original cell.
    rows = rows.map((row) => [row.join(",")]);
  }
  if (rows.length === 0) {
    return { delimiter, hasHeader: false, headers: null, rows: [], decimalComma };
  }
  const hasHeader = detectHeader(rows, decimalComma);
  if (hasHeader) {
    const [headerRow, ...dataRows] = rows;
    return {
      delimiter,
      hasHeader,
      headers: headerRow.map((title) => title.trim()),
      rows: dataRows,
      decimalComma,
    };
  }
  return { delimiter, hasHeader, headers: null, rows, decimalComma };
}

/**
 * Header rule shared by CSV/TSV and workbook imports: the first row is a
 * header only when every non-empty cell in it is non-numeric. A mixed row is
 * treated as data (safe default). `decimalComma` widens the numeric grammar
 * to European decimal-comma numbers.
 */
export function detectHeader(
  rows: string[][],
  decimalComma = false,
): boolean {
  const first = rows[0];
  if (first === undefined) {
    return false;
  }
  const nonEmpty = first.filter((cell) => cell.trim() !== "");
  if (nonEmpty.length === 0) {
    return false;
  }
  return nonEmpty.every((cell) => !isNumericImportText(cell, decimalComma));
}

/**
 * Column typing: a column whose non-empty values are all numeric becomes a
 * value column ("y"); anything else is a label. Missing-value markers
 * (empty, NA, NaN, N/A, -) are ignored for the check so a single marker does
 * not demote an otherwise numeric column to labels. With `hasX`, the first
 * numeric column becomes the X column instead.
 */
export function inferColumnKinds(
  rows: string[][],
  hasX: boolean,
  decimalComma = false,
): ColumnKind[] {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const kinds: ColumnKind[] = [];
  for (let index = 0; index < width; index += 1) {
    const values = rows
      .map((row) => row[index] ?? "")
      .filter((cell) => !isMissingText(cell));
    const numeric =
      values.length > 0 && values.every((cell) => isNumericImportText(cell, decimalComma));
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

/**
 * Make column titles unique so downstream role pickers (analysis, graphs)
 * stay readable when a file repeats a header (or a header matches a
 * generated "Column N" fallback): "Response", "Response" -> "Response",
 * "Response (2)". The first occurrence keeps its original title.
 */
function dedupeColumnTitles(titles: string[]): string[] {
  const used = new Set<string>();
  const suffixes = new Map<string, number>();
  return titles.map((title) => {
    if (!used.has(title)) {
      used.add(title);
      suffixes.set(title, 1);
      return title;
    }
    let suffix = (suffixes.get(title) ?? 1) + 1;
    let candidate = `${title} (${suffix})`;
    while (used.has(candidate)) {
      suffix += 1;
      candidate = `${title} (${suffix})`;
    }
    used.add(candidate);
    suffixes.set(title, suffix);
    return candidate;
  });
}

/** Build a Data sheet from parsed CSV/TSV text. */
export function buildDataSheet(
  parsed: ParsedTable,
  options: BuildSheetOptions,
): SheetData {
  const decimalComma = parsed.decimalComma === true;
  const width = Math.max(
    parsed.headers?.length ?? 0,
    parsed.rows.reduce((max, row) => Math.max(max, row.length), 0),
  );
  const inferred = inferColumnKinds(parsed.rows, options.hasX ?? false, decimalComma);
  const requested =
    options.kinds ??
    Array.from({ length: width }, (_, index) => inferred[index] ?? "y");
  const kinds = normalizeKinds(
    Array.from({ length: width }, (_, index) => requested[index] ?? "y"),
    options.tableKind,
  );

  const titles = dedupeColumnTitles(
    Array.from({ length: width }, (_, index) => {
      const header = parsed.headers?.[index]?.trim() ?? "";
      return header !== "" ? header : `Column ${index + 1}`;
    }),
  );

  const columns = Array.from({ length: width }, (_, index) => {
    const values: Cell[] = parsed.rows.map((row) => {
      const raw = row[index];
      if (raw === undefined || isMissingText(raw)) {
        return null;
      }
      return parseImportCell(raw, decimalComma);
    });
    return createColumn(kinds[index] as ColumnKind, titles[index] as string, values);
  });

  return {
    type: "Data",
    id: createId(),
    title: options.title,
    tableKind: options.tableKind,
    columns,
  };
}
