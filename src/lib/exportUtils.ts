/** Flatten generic R result payloads into spreadsheet-friendly text. */

export interface ResultSection {
  /** Section heading, or null for a bare block. */
  title: string | null;
  rows: string[][];
}

type Delimiter = "," | "\t";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPrimitive(
  value: unknown,
): value is string | number | boolean | null | undefined {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (Array.isArray(value)) {
    if (value.every(isPrimitive)) {
      return value.map(cellText).join("; ");
    }
    return jsonText(value);
  }
  return jsonText(value);
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

function objectArrayRows(rows: Record<string, unknown>[]): string[][] {
  const keys: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!keys.includes(key)) {
        keys.push(key);
      }
    }
  }
  if (keys.length === 0) {
    return [];
  }
  return [
    keys,
    ...rows.map((row) => keys.map((key) => cellText(row[key]))),
  ];
}

/**
 * A record whose values are equal-length primitive arrays is a columnar table
 * (the shape R's `columnarRows` helper also accepts).
 */
function columnarTable(
  value: Record<string, unknown>,
): { headers: string[]; rows: string[][] } | null {
  const keys = Object.keys(value);
  if (keys.length === 0) {
    return null;
  }
  const rawColumns = keys.map((key) => value[key]);
  if (!rawColumns.every((column) => Array.isArray(column))) {
    return null;
  }
  const columns = rawColumns as unknown[][];
  const length = columns[0].length;
  if (length === 0) {
    return null;
  }
  for (const column of columns) {
    if (column.length !== length || !column.every(isPrimitive)) {
      return null;
    }
  }
  const rows: string[][] = [];
  for (let index = 0; index < length; index += 1) {
    rows.push(columns.map((column) => cellText(column[index])));
  }
  return { headers: keys, rows };
}

function isMatrix(value: unknown[]): value is unknown[][] {
  return (
    value.length > 0 &&
    value.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length > 0 &&
        entry.every(isPrimitive),
    )
  );
}

function mixedRows(values: unknown[]): string[][] {
  return values.map((entry, index) => {
    if (Array.isArray(entry) && entry.every(isPrimitive)) {
      return [String(index + 1), ...entry.map(cellText)];
    }
    return [String(index + 1), cellText(entry)];
  });
}

function blocksForRecord(
  record: Record<string, unknown>,
  path: string[],
): ResultSection[] {
  const blocks: ResultSection[] = [];
  let summary: string[][] = [];

  const flushSummary = () => {
    if (summary.length === 0) {
      return;
    }
    blocks.push({
      title: path.length > 0 ? path.join(".") : null,
      rows: summary,
    });
    summary = [];
  };

  for (const [key, value] of Object.entries(record)) {
    const title = [...path, key].join(".");
    if (isPrimitive(value)) {
      summary.push([key, cellText(value)]);
      continue;
    }
    if (Array.isArray(value)) {
      if (value.length === 0) {
        summary.push([key, ""]);
        continue;
      }
      if (value.every(isPrimitive)) {
        // Parameter vectors read naturally as one row: name, v1, v2, …
        summary.push([key, ...value.map(cellText)]);
        continue;
      }
      flushSummary();
      if (value.every(isRecord)) {
        blocks.push({ title, rows: objectArrayRows(value) });
      } else if (isMatrix(value)) {
        blocks.push({
          title,
          rows: value.map((row) => row.map(cellText)),
        });
      } else {
        blocks.push({ title, rows: mixedRows(value) });
      }
      continue;
    }
    if (isRecord(value)) {
      const table = columnarTable(value);
      flushSummary();
      if (table !== null) {
        blocks.push({
          title,
          rows: [table.headers, ...table.rows],
        });
      } else {
        blocks.push(...blocksForRecord(value, [...path, key]));
      }
      continue;
    }
    summary.push([key, cellText(value)]);
  }
  flushSummary();
  return blocks;
}

/**
 * Flatten a generic result payload into ordered sections. Primitive entries
 * become key/value rows, arrays of objects become tables, arrays of arrays
 * become matrix rows, and nested records become titled sections.
 */
export function flattenResult(result: unknown): ResultSection[] {
  if (isRecord(result)) {
    return blocksForRecord(result, []);
  }
  if (Array.isArray(result)) {
    if (result.length === 0) {
      return [];
    }
    if (result.every(isRecord)) {
      return [{ title: null, rows: objectArrayRows(result) }];
    }
    if (isMatrix(result)) {
      return [
        { title: null, rows: result.map((row) => row.map(cellText)) },
      ];
    }
    if (result.every(isPrimitive)) {
      return [
        { title: null, rows: result.map((entry) => [cellText(entry)]) },
      ];
    }
    return [{ title: null, rows: mixedRows(result) }];
  }
  return [{ title: null, rows: [[cellText(result)]] }];
}

function escapeField(text: string, delimiter: Delimiter): string {
  if (
    text.includes('"') ||
    text.includes("\n") ||
    text.includes("\r") ||
    text.includes(delimiter)
  ) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function renderDelimited(
  sections: ResultSection[],
  delimiter: Delimiter,
): string {
  const rendered: string[] = [];
  for (const section of sections) {
    if (section.rows.length === 0) {
      continue;
    }
    const lines = section.rows.map((row) =>
      row.map((cell) => escapeField(cell, delimiter)).join(delimiter),
    );
    if (section.title !== null && section.title !== "") {
      lines.unshift(escapeField(section.title, delimiter));
    }
    rendered.push(lines.join("\n"));
  }
  return rendered.join("\n\n");
}

/** Flatten a result into CSV with blank-line-separated section headings. */
export function resultsToCSV(result: unknown): string {
  return renderDelimited(flattenResult(result), ",");
}

/** Same flattening as {@link resultsToCSV}, tab-separated for spreadsheets. */
export function resultsToTSV(result: unknown): string {
  return renderDelimited(flattenResult(result), "\t");
}

/**
 * Copy text with the async Clipboard API, falling back to a hidden textarea
 * and execCommand for webviews that do not expose navigator.clipboard.
 */
export async function copyToClipboard(text: string): Promise<void> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard !== undefined &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to the legacy path.
    }
  }
  if (typeof document === "undefined") {
    throw new Error("Clipboard is not available in this environment.");
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } finally {
    document.body.removeChild(textarea);
  }
  if (!copied) {
    throw new Error("The clipboard copy command was rejected.");
  }
}

/** Trigger a browser/webview download for a text payload. */
export function downloadTextFile(
  filename: string,
  text: string,
  mime = "text/plain;charset=utf-8",
): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}