/**
 * Self-contained HTML project report.
 *
 * The report is plain HTML + inline CSS so it can be opened in any browser,
 * saved, or printed to PDF without darkn (or any network asset) available.
 * Result tables are rendered from `flattenResult` so they stay identical to
 * the CSV/TSV export instead of growing a second flattening implementation.
 */

import { methodById } from "./analysis";
import { flattenResult, type ResultSection } from "./exportUtils";
import { formatCell, formatCompact } from "./format";
import {
  GRAPH_TYPE_LABELS,
  rowCount,
  TABLE_KIND_LABELS,
  type Project,
  type SheetData,
  type SheetGraph,
  type SheetLayout,
  type SheetResults,
} from "./model";

const DATA_ROW_LIMIT = 25;
const PARAM_ARRAY_LIMIT = 8;

const COLUMN_KIND_LABELS = {
  x: "X",
  y: "Y",
  label: "Label",
} as const;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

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

function isNumericLike(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "") {
    return false;
  }
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed);
}

/* ------------------------------ parameters ------------------------------ */

function summarizeParamValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "—";
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "—";
    }
    if (value.every(isRecord)) {
      const names = value.map((entry) =>
        typeof entry.name === "string" ? entry.name : null,
      );
      if (names.every((name): name is string => name !== null)) {
        return names.join(", ");
      }
      return `${value.length} entries`;
    }
    if (value.every(isPrimitive)) {
      if (value.length <= PARAM_ARRAY_LIMIT) {
        return value.map((entry) => formatCompact(entry)).join(", ");
      }
      return `${value.length} values`;
    }
    return `${value.length} entries`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value);
    return keys.length === 0 ? "{}" : `{${keys.join(", ")}}`;
  }
  return formatCompact(value);
}

/** Compact, human-readable parameter rows for a Results sheet. */
export function summarizeParams(params: unknown): [string, string][] {
  if (!isRecord(params)) {
    return [];
  }
  return Object.entries(params).map(([key, value]) => [
    key,
    summarizeParamValue(value),
  ]);
}

/* -------------------------- result table rendering ---------------------- */

function valueAtPath(root: unknown, path: string[]): unknown {
  let current: unknown = root;
  for (const key of path) {
    if (!isRecord(current)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

/**
 * Return the column keys when a flattened section came from an array of
 * records or a columnar record (the two shapes `flattenResult` renders with a
 * header row). This is presentation-only; all cell values still come from
 * `flattenResult`.
 */
function headerKeysFor(value: unknown): string[] | null {
  if (Array.isArray(value)) {
    if (value.length === 0 || !value.every(isRecord)) {
      return null;
    }
    const keys: string[] = [];
    for (const row of value) {
      for (const key of Object.keys(row)) {
        if (!keys.includes(key)) {
          keys.push(key);
        }
      }
    }
    return keys.length > 0 ? keys : null;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) {
      return null;
    }
    const columns = keys.map((key) => value[key]);
    if (!columns.every((column) => Array.isArray(column))) {
      return null;
    }
    const length = (columns[0] as unknown[]).length;
    if (length === 0) {
      return null;
    }
    const isColumnar = columns.every(
      (column) =>
        Array.isArray(column) &&
        column.length === length &&
        column.every(isPrimitive),
    );
    return isColumnar ? keys : null;
  }
  return null;
}

function sectionHeaderKeys(
  output: unknown,
  section: ResultSection,
): string[] | null {
  const value =
    section.title === null
      ? output
      : valueAtPath(output, section.title.split("."));
  const keys = headerKeysFor(value);
  const firstRow = section.rows[0];
  if (keys === null || firstRow === undefined) {
    return null;
  }
  if (firstRow.length !== keys.length) {
    return null;
  }
  return firstRow.every((cell, index) => cell === keys[index]) ? keys : null;
}

function isKeyValueRows(rows: string[][]): boolean {
  return rows.every(
    (row) =>
      row.length >= 2 && row[0].trim() !== "" && !isNumericLike(row[0]),
  );
}

function renderRows(rows: string[][], keyValue: boolean): string {
  return rows
    .map((row) => {
      if (keyValue && row.length >= 2) {
        const [label, ...rest] = row;
        return `<tr><th scope="row">${escapeHtml(label)}</th>${rest
          .map((cell) => `<td>${escapeHtml(cell)}</td>`)
          .join("")}</tr>`;
      }
      return `<tr>${row
        .map((cell) => `<td>${escapeHtml(cell)}</td>`)
        .join("")}</tr>`;
    })
    .join("");
}

function renderResultSection(
  output: unknown,
  section: ResultSection,
): string {
  if (section.rows.length === 0) {
    return "";
  }
  const headerKeys = sectionHeaderKeys(output, section);
  const bodyRows =
    headerKeys === null ? section.rows : section.rows.slice(1);
  const keyValue = headerKeys === null && isKeyValueRows(section.rows);
  const heading =
    section.title !== null && section.title !== ""
      ? `<h3>${escapeHtml(section.title)}</h3>`
      : "";
  const head =
    headerKeys === null
      ? ""
      : `<thead><tr>${headerKeys
          .map((key) => `<th scope="col">${escapeHtml(key)}</th>`)
          .join("")}</tr></thead>`;
  return `<section class="report-result-section">${heading}<table class="report-table">${head}<tbody>${renderRows(
    bodyRows,
    keyValue,
  )}</tbody></table></section>`;
}

/** Render a Results payload as HTML tables using the export flattener. */
export function renderResultOutput(output: unknown): string {
  if (output === null || output === undefined) {
    return '<p class="report-empty">R returned no output for this analysis.</p>';
  }
  const rendered = flattenResult(output)
    .map((section) => renderResultSection(output, section))
    .filter((section) => section !== "")
    .join("");
  return rendered === ""
    ? '<p class="report-empty">No output.</p>'
    : rendered;
}

/* ------------------------------ sheet blocks ---------------------------- */

function renderDataPreview(sheet: SheetData): string {
  const rows = rowCount(sheet);
  if (rows === 0) {
    return '<p class="report-empty">No data rows.</p>';
  }
  const shown = Math.min(rows, DATA_ROW_LIMIT);
  const head = `<thead><tr>${sheet.columns
    .map((column) => `<th scope="col">${escapeHtml(column.title)}</th>`)
    .join("")}</tr></thead>`;
  const body = Array.from({ length: shown }, (_, rowIndex) => {
    const cells = sheet.columns
      .map(
        (column) =>
          `<td>${escapeHtml(formatCell(column.values[rowIndex]))}</td>`,
      )
      .join("");
    return `<tr>${cells}</tr>`;
  }).join("");
  const remaining = rows - shown;
  const more =
    remaining > 0
      ? `<p class="report-more">… ${remaining} more row${
          remaining === 1 ? "" : "s"
        }</p>`
      : "";
  return `<div class="report-table-wrap"><table class="report-table">${head}<tbody>${body}</tbody></table></div>${more}`;
}

function renderDataSheet(sheet: SheetData): string {
  const rows = rowCount(sheet);
  const columns = sheet.columns
    .map(
      (column) =>
        `<tr><th scope="row">${escapeHtml(
          column.title,
        )}</th><td>${escapeHtml(COLUMN_KIND_LABELS[column.kind])}</td></tr>`,
    )
    .join("");
  return `<section class="report-sheet">
<h2>${escapeHtml(sheet.title)}</h2>
<p class="report-meta">Data · ${escapeHtml(
    TABLE_KIND_LABELS[sheet.tableKind],
  )} · ${rows} row${rows === 1 ? "" : "s"} × ${sheet.columns.length} column${
    sheet.columns.length === 1 ? "" : "s"
  }</p>
<h3>Columns</h3>
<table class="report-table report-columns"><thead><tr><th scope="col">Name</th><th scope="col">Kind</th></tr></thead><tbody>${columns}</tbody></table>
<h3>Data preview</h3>
${renderDataPreview(sheet)}
</section>`;
}

function renderResultsSheet(sheet: SheetResults): string {
  const method = methodById(sheet.analysis.method);
  const params = summarizeParams(sheet.analysis.params);
  const paramsHtml =
    params.length === 0
      ? '<p class="report-empty">No parameters recorded.</p>'
      : `<table class="report-table report-params"><tbody>${params
          .map(
            ([key, value]) =>
              `<tr><th scope="row">${escapeHtml(key)}</th><td>${escapeHtml(
                value,
              )}</td></tr>`,
          )
          .join("")}</tbody></table>`;
  return `<section class="report-sheet">
<h2>${escapeHtml(sheet.title)}</h2>
<p class="report-meta">Results · ${escapeHtml(
    method?.label ?? sheet.analysis.method,
  )}</p>
<h3>Parameters</h3>
${paramsHtml}
<h3>Output</h3>
${renderResultOutput(sheet.output)}
</section>`;
}

function renderGraphSheet(sheet: SheetGraph): string {
  const graphLabel =
    GRAPH_TYPE_LABELS[sheet.spec.graphType] ?? sheet.spec.graphType;
  return `<section class="report-sheet">
<h2>${escapeHtml(sheet.title)}</h2>
<p class="report-meta">Graph · ${escapeHtml(graphLabel)}</p>
<p class="report-note">See the interactive graph in darkn.</p>
</section>`;
}

/**
 * Text rendering of a Layout sheet. The report is static HTML, so it lists
 * the graph assigned to each grid cell instead of rendering the composed
 * figure; the interactive layout remains available in darkn.
 */
function renderLayoutSheet(project: Project, sheet: SheetLayout): string {
  const graphTitles = new Map<string, string>();
  for (const candidate of project.sheets) {
    if (candidate.type === "Graph") {
      graphTitles.set(candidate.id, candidate.title);
    }
  }
  const cells = sheet.cells
    .map((cell, index) => {
      const row = Math.floor(index / sheet.cols) + 1;
      const col = (index % sheet.cols) + 1;
      let assignment: string;
      if (cell.graphId === null) {
        assignment = "Empty";
      } else {
        assignment =
          graphTitles.get(cell.graphId) ??
          `Missing graph (${cell.graphId})`;
      }
      return `<tr><th scope="row">Cell ${index + 1} (row ${row}, column ${col})</th><td>${escapeHtml(
        assignment,
      )}</td></tr>`;
    })
    .join("");
  return `<section class="report-sheet">
<h2>${escapeHtml(sheet.title)}</h2>
<p class="report-meta">Layout · ${sheet.rows} × ${sheet.cols} grid · ${
    sheet.cells.length
  } cell${sheet.cells.length === 1 ? "" : "s"}</p>
<h3>Cells</h3>
<table class="report-table report-layout-cells"><tbody>${cells}</tbody></table>
<p class="report-note">See the interactive layout in darkn.</p>
</section>`;
}

/* --------------------------------- css ---------------------------------- */

const REPORT_CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 32px;
  background: #ffffff;
  color: #1f2328;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
  line-height: 1.45;
}
.report { max-width: 960px; margin: 0 auto; }
.report-header { margin-bottom: 24px; padding-bottom: 12px; border-bottom: 2px solid #1f2328; }
.report-header h1 { margin: 0 0 4px; font-size: 26px; }
.report-meta { margin: 0 0 12px; color: #57606a; font-size: 13px; }
.report-sheet { margin: 0 0 32px; }
.report-sheet h2 { margin: 0 0 4px; padding-bottom: 4px; border-bottom: 1px solid #d0d7de; font-size: 20px; }
.report-sheet h3 { margin: 18px 0 6px; color: #57606a; font-size: 13px; letter-spacing: 0.04em; text-transform: uppercase; }
.report-result-section { margin: 0 0 12px; }
.report-result-section h3 { margin: 12px 0 4px; color: #1f2328; font-size: 14px; letter-spacing: normal; text-transform: none; }
.report-table { width: 100%; margin: 4px 0 8px; border-collapse: collapse; font-size: 13px; }
.report-table th, .report-table td { padding: 4px 8px; border: 1px solid #d0d7de; text-align: left; vertical-align: top; overflow-wrap: anywhere; white-space: pre-wrap; }
.report-table thead th, .report-table tbody th { background: #f6f8fa; font-weight: 600; }
.report-table-wrap { overflow-x: auto; }
.report-more, .report-note, .report-empty { color: #57606a; font-size: 13px; font-style: italic; }
@media print {
  body { padding: 0; font-size: 11pt; }
  .report { max-width: none; }
  .report-sheet { margin-bottom: 20px; }
  .report-table { font-size: 9pt; }
  .report-table-wrap { overflow: visible; }
  thead { display: table-header-group; }
  h2, h3 { break-after: avoid; }
  table, tr { break-inside: avoid; }
}
`;

/* -------------------------------- document ------------------------------ */

export function buildProjectReport(
  project: Project,
  generatedAt: Date = new Date(),
): string {
  const sheets = project.sheets
    .map((sheet) => {
      switch (sheet.type) {
        case "Data":
          return renderDataSheet(sheet);
        case "Results":
          return renderResultsSheet(sheet);
        case "Graph":
          return renderGraphSheet(sheet);
        case "Layout":
          return renderLayoutSheet(project, sheet);
      }
    })
    .join("\n");
  const count = project.sheets.length;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(project.name)} — darkn report</title>
<style>${REPORT_CSS}</style>
</head>
<body>
<main class="report">
<header class="report-header">
<h1>${escapeHtml(project.name)}</h1>
<p class="report-meta">Generated ${escapeHtml(
    generatedAt.toISOString(),
  )} · ${count} sheet${count === 1 ? "" : "s"}</p>
</header>
${sheets}
</main>
</body>
</html>`;
}