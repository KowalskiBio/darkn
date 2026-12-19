/**
 * CSV/TSV, Excel workbook, and structured XML table import dialog. Works
 * identically in the Tauri desktop webview and the browser: file picking uses
 * <input type="file"> plus a drag-drop zone (the Tauri dialog plugin is not
 * bundled, and the webview picker behaves the same in both runtimes), with a
 * paste fallback for delimited text.
 *
 * XML table import (.xml) is structural: <Table> elements contain <Column>
 * elements, optionally with <Subcolumn> replicates. Subcolumns are flattened
 * into separate columns titled "<parent title> — <subcolumn title or index>",
 * or collapsed to per-row mean/sample-SD columns when the user opts in.
 */

import { useEffect, useMemo, useState } from "react";
import {
  buildDataSheet,
  inferColumnKinds,
  isNumericImportText,
  parseDelimitedText,
  type Delimiter,
  type DelimiterChoice,
  type ParsedTable,
} from "../lib/import";
import { parseWorkbook, parseXmlTables, type ParsedXmlTable } from "../lib/importers";
import type { ColumnKind, SheetData, TableKind } from "../lib/model";
import { Modal } from "./Modal";

interface ImportDialogProps {
  onClose: () => void;
  onCreated: (sheet: SheetData) => void;
}

type ImportSource = "text" | "workbook" | "xml";

const KIND_OPTIONS: Array<{ value: ColumnKind; label: string }> = [
  { value: "x", label: "X" },
  { value: "y", label: "Y" },
  { value: "label", label: "Label" },
];

const PREVIEW_ROW_LIMIT = 8;

const FILE_ACCEPT = [
  ".csv",
  ".tsv",
  ".txt",
  ".xlsx",
  ".xls",
  ".xml",
  "text/csv",
  "text/tab-separated-values",
  "text/plain",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/xml",
  "application/xml",
].join(",");

function detectedDelimiterLabel(delimiter: Delimiter): string {
  switch (delimiter) {
    case ",":
      return "comma";
    case ";":
      return "semicolon";
    case "\t":
      return "tab";
  }
}

function fileExtension(name: string): string {
  const match = /\.([^.]+)$/.exec(name.toLowerCase());
  return match?.[1] ?? "";
}

function fileBaseName(name: string): string {
  return name.replace(/\.[^.]+$/, "") || "Imported data";
}

export function ImportDialog({ onClose, onCreated }: ImportDialogProps) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [source, setSource] = useState<ImportSource>("text");
  const [workbookSheets, setWorkbookSheets] = useState<ParsedTable[]>([]);
  const [xmlTables, setXmlTables] = useState<ParsedXmlTable[]>([]);
  const [xmlSource, setXmlSource] = useState<string | null>(null);
  const [aggregateReplicates, setAggregateReplicates] = useState(false);
  const [selection, setSelection] = useState(0);
  const [delimiterChoice, setDelimiterChoice] =
    useState<DelimiterChoice>("auto");
  const [tableKind, setTableKind] = useState<TableKind>("column");
  const [hasX, setHasX] = useState(true);
  const [title, setTitle] = useState("Imported data");
  const [overrides, setOverrides] = useState<Record<number, ColumnKind>>({});
  const [dragging, setDragging] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

  const textParsed: ParsedTable | null = useMemo(
    () => (text.trim() === "" ? null : parseDelimitedText(text, delimiterChoice)),
    [text, delimiterChoice],
  );

  const parsed: ParsedTable | null = useMemo(() => {
    if (source === "workbook") {
      return workbookSheets[selection] ?? null;
    }
    if (source === "xml") {
      return xmlTables[selection] ?? null;
    }
    return textParsed;
  }, [source, workbookSheets, xmlTables, selection, textParsed]);

  const activeXmlTable: ParsedXmlTable | null =
    source === "xml" ? xmlTables[selection] ?? null : null;

  // New source or table: reset any manual kind assignments.
  useEffect(() => {
    setOverrides({});
  }, [parsed]);

  const baseKinds = useMemo(() => {
    if (parsed === null) {
      return [];
    }
    if (source === "xml") {
      return activeXmlTable?.kinds ?? [];
    }
    return inferColumnKinds(
      parsed.rows,
      tableKind === "xy" && hasX,
      parsed.decimalComma === true,
    );
  }, [parsed, source, activeXmlTable, tableKind, hasX]);

  const columnCount = parsed
    ? Math.max(
        parsed.headers?.length ?? 0,
        parsed.rows.reduce((max, row) => Math.max(max, row.length), 0),
      )
    : 0;
  const kinds: ColumnKind[] = Array.from(
    { length: columnCount },
    (_, index) => {
      const raw = overrides[index] ?? baseKinds[index] ?? "y";
      // Column tables have no X role; keep the preview honest with the
      // normalization buildDataSheet applies.
      return tableKind === "column" && raw === "x" ? "y" : raw;
    },
  );

  const applyWorkbookSelection = (index: number) => {
    setSelection(index);
    const sheet = workbookSheets[index];
    if (sheet?.title !== undefined && sheet.title.trim() !== "") {
      setTitle(sheet.title);
    }
  };

  const applyXmlSelection = (index: number) => {
    setSelection(index);
    const table = xmlTables[index];
    if (table !== undefined) {
      setTitle(table.title);
      setTableKind(table.tableKind);
      setHasX(table.tableKind === "xy");
    }
  };

  const loadFile = async (file: File) => {
    try {
      const extension = fileExtension(file.name);
      const base = fileBaseName(file.name);
      if (extension === "xlsx" || extension === "xls") {
        const sheets = parseWorkbook(await file.arrayBuffer());
        setReadError(null);
        setText("");
        setWorkbookSheets(sheets);
        setXmlTables([]);
        setXmlSource(null);
        setSource("workbook");
        setSelection(0);
        setFileName(file.name);
        const first = sheets[0];
        setTitle(
          first?.title !== undefined && first.title.trim() !== ""
            ? first.title
            : base,
        );
        setTableKind("column");
        setHasX(true);
        return;
      }
      if (extension === "xml") {
        const content = await file.text();
        const tables = parseXmlTables(content, { aggregateReplicates });
        setReadError(null);
        setText("");
        setWorkbookSheets([]);
        setXmlTables(tables);
        setXmlSource(content);
        setSource("xml");
        setSelection(0);
        setFileName(file.name);
        const first = tables[0];
        setTitle(first?.title ?? base);
        setTableKind(first?.tableKind ?? "column");
        setHasX(first?.tableKind === "xy");
        return;
      }
      const content = await file.text();
      setReadError(null);
      setText(content);
      setWorkbookSheets([]);
      setXmlTables([]);
      setXmlSource(null);
      setSource("text");
      setSelection(0);
      setFileName(file.name);
      setTitle(base);
    } catch (error: unknown) {
      setReadError(error instanceof Error ? error.message : String(error));
    }
  };

  const changeAggregateReplicates = (checked: boolean) => {
    setAggregateReplicates(checked);
    if (xmlSource === null) {
      return;
    }
    try {
      const tables = parseXmlTables(xmlSource, {
        aggregateReplicates: checked,
      });
      setXmlTables(tables);
      setReadError(null);
    } catch (error: unknown) {
      setReadError(error instanceof Error ? error.message : String(error));
    }
  };

  const canImport = parsed !== null && parsed.rows.length > 0;

  const importSheet = () => {
    if (parsed === null || !canImport) {
      return;
    }
    onCreated(
      buildDataSheet(parsed, {
        title: title.trim() === "" ? "Imported data" : title.trim(),
        tableKind,
        kinds,
      }),
    );
  };

  const previewRows = parsed ? parsed.rows.slice(0, PREVIEW_ROW_LIMIT) : [];
  const sourceNoun =
    source === "workbook" ? "worksheet" : source === "xml" ? "table" : "text";

  return (
    <Modal title="Import data" onClose={onClose} width={760}>
      <div className="import-columns">
        <div className="import-sources">
          <label
            className={`import-drop ${dragging ? "dragging" : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              const file = event.dataTransfer.files[0];
              if (file !== undefined) {
                void loadFile(file);
              }
            }}
          >
            <input
              type="file"
              accept={FILE_ACCEPT}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file !== undefined) {
                  void loadFile(file);
                }
                event.target.value = "";
              }}
            />
            <strong>
              {fileName ?? "Drop a .csv/.tsv, .xlsx/.xls, or .xml file here"}
            </strong>
            <span className="field-hint">
              or click to choose a file · works in the desktop app and browser
            </span>
          </label>
          <label className="field import-paste">
            <span className="field-label">…or paste CSV/TSV text</span>
            <textarea
              className="import-textarea"
              rows={4}
              spellCheck={false}
              placeholder={"dose,response\n0,4.9\n0.1,5.2"}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setWorkbookSheets([]);
                setXmlTables([]);
                setSource("text");
                setSelection(0);
                setFileName(null);
              }}
            />
          </label>
        </div>

        <p className="field-hint">
          XML table import (.xml) reads generic &lt;Table&gt; documents.
          Columns with replicated &lt;Subcolumn&gt; values are flattened into
          separate columns titled “Parent — Subcolumn”.
        </p>

        {readError !== null && (
          <div className="error-banner">
            <p>Could not read the file: {readError}</p>
          </div>
        )}

        {parsed !== null && (
          <>
            <div className="import-options">
              {source === "workbook" && workbookSheets.length > 1 && (
                <label className="field">
                  <span className="field-label">Worksheet</span>
                  <select
                    value={selection}
                    onChange={(event) =>
                      applyWorkbookSelection(Number(event.target.value))
                    }
                  >
                    {workbookSheets.map((sheet, index) => (
                      <option key={index} value={index}>
                        {sheet.title?.trim() || `Sheet ${index + 1}`} (
                        {sheet.rows.length} row
                        {sheet.rows.length === 1 ? "" : "s"})
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {source === "xml" && xmlTables.length > 1 && (
                <label className="field">
                  <span className="field-label">Table</span>
                  <select
                    value={selection}
                    onChange={(event) =>
                      applyXmlSelection(Number(event.target.value))
                    }
                  >
                    {xmlTables.map((table, index) => (
                      <option key={index} value={index}>
                        {table.title} ({table.rows.length} row
                        {table.rows.length === 1 ? "" : "s"})
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="field">
                <span className="field-label">Sheet title</span>
                <input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>
              <label className="field">
                <span className="field-label">Target table</span>
                <select
                  value={tableKind}
                  onChange={(event) =>
                    setTableKind(event.target.value as TableKind)
                  }
                >
                  <option value="column">Column</option>
                  <option value="xy">XY</option>
                  <option value="multiVariable">Multi-variable</option>
                </select>
              </label>
              {source === "xml" && activeXmlTable?.hasSubcolumns === true && (
                <label
                  className="checkbox-row import-hasx"
                  title="Collapse each Subcolumn group to row-wise mean and sample SD"
                >
                  <input
                    type="checkbox"
                    checked={aggregateReplicates}
                    onChange={(event) =>
                      changeAggregateReplicates(event.target.checked)
                    }
                  />
                  <span>Aggregate replicates (mean and SD)</span>
                </label>
              )}
              {source === "text" && (
                <label className="field">
                  <span className="field-label">Delimiter</span>
                  <select
                    value={delimiterChoice}
                    onChange={(event) =>
                      setDelimiterChoice(event.target.value as DelimiterChoice)
                    }
                  >
                    <option value="auto">
                      Auto ({detectedDelimiterLabel(parsed.delimiter)})
                    </option>
                    <option value=",">Comma</option>
                    <option value=";">Semicolon</option>
                    <option value={"\t"}>Tab</option>
                  </select>
                </label>
              )}
              {source !== "xml" && (
                <label
                  className="checkbox-row import-hasx"
                  title="Assign the first numeric column as X (XY tables only)"
                >
                  <input
                    type="checkbox"
                    checked={hasX}
                    disabled={tableKind !== "xy"}
                    onChange={(event) => setHasX(event.target.checked)}
                  />
                  <span>First column is X</span>
                </label>
              )}
              <span className="import-stats">
                {parsed.rows.length} data row
                {parsed.rows.length === 1 ? "" : "s"} · {columnCount} column
                {columnCount === 1 ? "" : "s"}
                {parsed.hasHeader ? "" : " · no header row detected"}
              </span>
            </div>

            {parsed.rows.length === 0 ? (
              <p className="muted">
                No data rows were detected in this {sourceNoun}.
              </p>
            ) : (
              <div className="import-preview">
                <table>
                  <thead>
                    <tr>
                      <th className="row-number">#</th>
                      {Array.from({ length: columnCount }, (_, index) => (
                        <th key={index}>
                          <div className="import-preview-title">
                            {parsed.headers?.[index]?.trim() ||
                              `Column ${index + 1}`}
                          </div>
                          <select
                            className="kind-select"
                            aria-label={`Kind of column ${index + 1}`}
                            value={kinds[index]}
                            onChange={(event) =>
                              setOverrides((current) => ({
                                ...current,
                                [index]: event.target.value as ColumnKind,
                              }))
                            }
                          >
                            {KIND_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {previewRows.map((row, rowIndex) => (
                      <tr key={rowIndex}>
                        <td className="row-number">{rowIndex + 1}</td>
                        {Array.from({ length: columnCount }, (_, index) => {
                          const cell = row[index] ?? "";
                          return (
                            <td
                              key={index}
                              className={
                                isNumericImportText(
                                  cell,
                                  parsed.decimalComma === true,
                                )
                                  ? ""
                                  : "text-cell"
                              }
                            >
                              {cell.trim() === "" ? "—" : cell}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {parsed.rows.length > PREVIEW_ROW_LIMIT && (
              <p className="field-hint">
                Showing the first {PREVIEW_ROW_LIMIT} of {parsed.rows.length}{" "}
                rows.
              </p>
            )}
          </>
        )}

        {parsed === null && (
          <p className="muted">
            {source === "workbook"
              ? "No worksheets were found in this workbook."
              : source === "xml"
                ? "No tables were found in this XML document."
                : "Load or paste comma-, semicolon-, or tab-separated text. The first row becomes column titles when it contains no numbers."}
          </p>
        )}

        <div className="modal-footer">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={!canImport}
            onClick={importSheet}
          >
            Import
          </button>
        </div>
      </div>
    </Modal>
  );
}