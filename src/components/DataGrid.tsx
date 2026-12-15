import { useEffect, useRef, useState } from "react";
import { formatCell, parseCellInput } from "../lib/format";
import {
  rowCount,
  type Cell,
  type Column,
  type DerivedTransform,
  type SheetData,
} from "../lib/model";
import {
  TRANSFORMS,
  TRANSFORM_LABELS,
  type ColumnTransform,
} from "../lib/transforms";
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

const STATIC_COPY_NOTE =
  "Creates a live-linked column that recomputes from the source column whenever its values change. Use “Remove live link” to keep a static snapshot.";

const DERIVED_TRANSFORM_LABELS: Record<DerivedTransform, string> = {
  log10: "log10",
  ln: "ln",
  zscore: "z-score",
  percentOfMax: "% of max",
};

function derivedLinkDescription(
  column: Column,
  sheet: SheetData,
): string {
  const link = column.derivedFrom;
  if (link === undefined) {
    return "";
  }
  const source = sheet.columns.find(
    (candidate) => candidate.id === link.columnId,
  );
  const sourceTitle = source?.title ?? "missing source column";
  return `Live-linked ${DERIVED_TRANSFORM_LABELS[link.transform]} of ${sourceTitle}; updates when the source changes.`;
}

/**
 * Small per-column dropdown offering log10 / ln / z-score / % of max.
 * Enabled only for columns containing finite numeric values.
 */
function ColumnTransformMenu({
  sheet,
  column,
  dispatch,
}: {
  sheet: SheetData;
  column: Column;
  dispatch: (action: ProjectAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: MouseEvent) => {
      if (
        rootRef.current !== null &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const hasNumbers = column.values.some(
    (value) => typeof value === "number" && Number.isFinite(value),
  );
  const canOpenMenu = hasNumbers || column.derivedFrom !== undefined;
  const menuTitle =
    column.derivedFrom !== undefined
      ? derivedLinkDescription(column, sheet)
      : hasNumbers
        ? `Transform ${column.title}… ${STATIC_COPY_NOTE}`
        : "Transforms need a column with numeric values";

  return (
    <div className="column-menu" ref={rootRef}>
      <button
        type="button"
        className={
          column.derivedFrom !== undefined
            ? "icon-button column-derive column-derived-badge"
            : "icon-button column-derive"
        }
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={
          column.derivedFrom !== undefined
            ? `Live-linked column ${column.title}; open transform menu`
            : `Transform column ${column.title}`
        }
        title={menuTitle}
        disabled={!canOpenMenu}
        onClick={() => setOpen((current) => !current)}
      >
        ƒ
      </button>
      {open && (
        <div className="column-menu-popover" role="menu">
          {column.derivedFrom !== undefined && (
            <button
              type="button"
              role="menuitem"
              title="Keep the current values but stop updating this column when the source changes."
              onClick={() => {
                dispatch({
                  type: "column/removeDerivedLink",
                  sheetId: sheet.id,
                  columnId: column.id,
                });
                setOpen(false);
              }}
            >
              Remove live link
            </button>
          )}
          {TRANSFORMS.map((transform: ColumnTransform) => (
            <button
              key={transform}
              type="button"
              role="menuitem"
              title={
                hasNumbers
                  ? STATIC_COPY_NOTE
                  : "Transforms need a column with numeric values"
              }
              disabled={!hasNumbers}
              onClick={() => {
                dispatch({
                  type: "column/addDerived",
                  sheetId: sheet.id,
                  columnId: column.id,
                  transform,
                });
                setOpen(false);
              }}
            >
              {TRANSFORM_LABELS[transform]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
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
                  <ColumnTransformMenu
                    sheet={sheet}
                    column={column}
                    dispatch={dispatch}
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
                  {sheet.tableKind === "column" && column.kind === "label"
                    ? "row labels"
                    : column.kind}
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
                <td
                  key={column.id}
                  className={`data-cell ${
                    sheet.tableKind === "column" &&
                    column.kind === "label"
                      ? "row-label-cell"
                      : ""
                  }`.trim()}
                >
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