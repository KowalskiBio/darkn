/**
 * CSV/TSV import dialog. Works identically in the Tauri desktop webview and
 * the browser: file picking uses <input type="file"> plus a drag-drop zone
 * (the Tauri dialog plugin is not bundled, and the webview picker behaves
 * the same in both runtimes), with a paste fallback for text.
 */

import { useEffect, useMemo, useState } from "react";
import {
  buildDataSheet,
  inferColumnKinds,
  isNumericText,
  parseDelimitedText,
  type Delimiter,
  type DelimiterChoice,
  type ParsedTable,
} from "../lib/import";
import type { ColumnKind, SheetData, TableKind } from "../lib/model";
import { Modal } from "./Modal";

interface ImportDialogProps {
  onClose: () => void;
  onCreated: (sheet: SheetData) => void;
}

const KIND_OPTIONS: Array<{ value: ColumnKind; label: string }> = [
  { value: "x", label: "X" },
  { value: "y", label: "Y" },
  { value: "label", label: "Label" },
];

const PREVIEW_ROW_LIMIT = 8;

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

export function ImportDialog({ onClose, onCreated }: ImportDialogProps) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [delimiterChoice, setDelimiterChoice] =
    useState<DelimiterChoice>("auto");
  const [tableKind, setTableKind] = useState<TableKind>("column");
  const [hasX, setHasX] = useState(true);
  const [title, setTitle] = useState("Imported data");
  const [overrides, setOverrides] = useState<Record<number, ColumnKind>>({});
  const [dragging, setDragging] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

  const parsed: ParsedTable | null = useMemo(
    () => (text.trim() === "" ? null : parseDelimitedText(text, delimiterChoice)),
    [text, delimiterChoice],
  );

  // New text or delimiter choice: reset any manual kind assignments.
  useEffect(() => {
    setOverrides({});
  }, [parsed]);

  const baseKinds = useMemo(
    () =>
      parsed
        ? inferColumnKinds(parsed.rows, tableKind === "xy" && hasX)
        : [],
    [parsed, tableKind, hasX],
  );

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

  const loadFile = async (file: File) => {
    try {
      const content = await file.text();
      setReadError(null);
      setText(content);
      setFileName(file.name);
      setTitle(file.name.replace(/\.[^.]+$/, "") || "Imported data");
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

  return (
    <Modal title="Import CSV/TSV data" onClose={onClose} width={760}>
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
              accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file !== undefined) {
                  void loadFile(file);
                }
                event.target.value = "";
              }}
            />
            <strong>{fileName ?? "Drop a .csv/.tsv file here"}</strong>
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
              onChange={(event) => {
                setText(event.target.value);
                setFileName(null);
              }}
            />
          </label>
        </div>

        {readError !== null && (
          <div className="error-banner">
            <p>Could not read the file: {readError}</p>
          </div>
        )}

        {parsed !== null && (
          <>
            <div className="import-options">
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
              <label className="field">
                <span className="field-label">Delimiter</span>
                <select
                  value={delimiterChoice}
                  onChange={(event) =>
                    setDelimiterChoice(event.target.value as DelimiterChoice)
                  }
                >
                  <option value="auto">
                    Auto (
                    {detectedDelimiterLabel(parsed.delimiter)})
                  </option>
                  <option value=",">Comma</option>
                  <option value=";">Semicolon</option>
                  <option value={"\t"}>Tab</option>
                </select>
              </label>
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
              <span className="import-stats">
                {parsed.rows.length} data row
                {parsed.rows.length === 1 ? "" : "s"} · {columnCount} column
                {columnCount === 1 ? "" : "s"}
                {parsed.hasHeader ? "" : " · no header row detected"}
              </span>
            </div>

            {parsed.rows.length === 0 ? (
              <p className="muted">No data rows were detected in this text.</p>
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
                                [index]: event.target
                                  .value as ColumnKind,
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
                                isNumericText(cell) ? "" : "text-cell"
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
            Load or paste comma-, semicolon-, or tab-separated text. The first
            row becomes column titles when it contains no numbers.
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
