import { useEffect, useRef, useState } from "react";
import { formatCell, parseCellInput } from "../lib/format";
import { rowCount, type Cell, type SheetData } from "../lib/model";
import type { ProjectAction } from "../state/projectReducer";

export function parseClipboard(text: string): Cell[][] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  while (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.map((line) => line.split("\t").map(parseCellInput));
}

interface CellInputProps {
  value: Cell | undefined;
  onCommit: (value: Cell) => void;
  onPaste: (text: string) => void;
}

function CellInput({ value, onCommit, onPaste }: CellInputProps) {
  const formatted = formatCell(value);
  const [text, setText] = useState(formatted);
  const [focused, setFocused] = useState(false);
  const skipCommit = useRef(false);

  useEffect(() => {
    if (!focused) {
      setText(formatted);
    }
  }, [formatted, focused]);

  const commit = () => {
    const parsed = parseCellInput(text);
    const current = value ?? null;
    if (parsed !== current) {
      onCommit(parsed);
    }
  };

  return (
    <input
      className={
        typeof value === "string" ? "cell-input text-cell" : "cell-input"
      }
      value={text}
      spellCheck={false}
      onChange={(event) => setText(event.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        if (skipCommit.current) {
          skipCommit.current = false;
          setText(formatted);
          return;
        }
        commit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          skipCommit.current = true;
          event.currentTarget.blur();
        }
      }}
      onPaste={(event) => {
        event.preventDefault();
        const clipboard = event.clipboardData.getData("text");
        onPaste(clipboard);
        const first = parseClipboard(clipboard)[0]?.[0];
        setText(formatCell(first));
      }}
    />
  );
}

interface DataGridProps {
  sheet: SheetData;
  dispatch: (action: ProjectAction) => void;
}

export function DataGrid({ sheet, dispatch }: DataGridProps) {
  const rows = rowCount(sheet);
  const columnCount = sheet.columns.length;

  if (columnCount === 0) {
    return (
      <div className="empty-state">
        <p>This table has no columns.</p>
        <p className="muted">
          Use “Add column” above to create one, or paste data into a table with
          columns.
        </p>
      </div>
    );
  }

  return (
    <div className="data-grid-wrap">
      <table className="data-grid">
        <thead>
          <tr>
            <th className="row-number" aria-label="Row number">
              #
            </th>
            {sheet.columns.map((column, columnIndex) => (
              <th key={column.id}>
                <div className="column-header">
                  <input
                    className="column-title"
                    value={column.title}
                    aria-label={`Title of column ${columnIndex + 1}`}
                    spellCheck={false}
                    onChange={(event) =>
                      dispatch({
                        type: "data/setColumnTitle",
                        sheetId: sheet.id,
                        columnId: column.id,
                        title: event.target.value,
                      })
                    }
                  />
                  <button
                    type="button"
                    className="icon-button column-remove"
                    title={`Remove ${column.title}`}
                    aria-label={`Remove column ${column.title}`}
                    onClick={() =>
                      dispatch({
                        type: "data/removeColumn",
                        sheetId: sheet.id,
                        columnId: column.id,
                      })
                    }
                  >
                    ×
                  </button>
                </div>
                <span className={`column-kind kind-${column.kind}`}>
                  {column.kind}
                </span>
              </th>
            ))}
            <th className="row-actions-head" aria-hidden="true" />
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, rowIndex) => (
            <tr key={rowIndex}>
              <td className="row-number">{rowIndex + 1}</td>
              {sheet.columns.map((column, columnIndex) => (
                <td key={column.id} className="data-cell">
                  <CellInput
                    value={column.values[rowIndex]}
                    onCommit={(value) =>
                      dispatch({
                        type: "data/setCell",
                        sheetId: sheet.id,
                        columnId: column.id,
                        rowIndex,
                        value,
                      })
                    }
                    onPaste={(text) =>
                      dispatch({
                        type: "data/paste",
                        sheetId: sheet.id,
                        startRow: rowIndex,
                        startColumn: columnIndex,
                        values: parseClipboard(text),
                      })
                    }
                  />
                </td>
              ))}
              <td className="row-actions">
                <button
                  type="button"
                  className="icon-button row-remove"
                  title={`Delete row ${rowIndex + 1}`}
                  aria-label={`Delete row ${rowIndex + 1}`}
                  onClick={() =>
                    dispatch({
                      type: "data/removeRow",
                      sheetId: sheet.id,
                      rowIndex,
                    })
                  }
                >
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows === 0 && (
        <p className="grid-hint">
          No rows yet. Add a row, or paste tab/newline-separated data into any
          cell.
        </p>
      )}
      <div className="grid-footer">
        <button
          type="button"
          onClick={() => dispatch({ type: "data/addRow", sheetId: sheet.id })}
        >
          + Add row
        </button>
      </div>
    </div>
  );
}