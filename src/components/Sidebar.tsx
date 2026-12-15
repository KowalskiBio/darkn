import { useState } from "react";
import { methodById } from "../lib/analysis";
import {
  GRAPH_TYPE_LABELS,
  TABLE_KIND_LABELS,
  dataSheets,
  graphSheets,
  layoutSheets,
  resultsSheets,
  type Project,
  type Sheet,
} from "../lib/model";

interface SidebarProps {
  project: Project;
  selectedSheetId: string | null;
  onSelect: (sheet: Sheet) => void;
  onRename: (sheetId: string, title: string) => void;
  onDelete: (sheet: Sheet) => void;
  onMove: (sheetId: string, dir: "up" | "down") => void;
  onDuplicate: (sheet: Sheet) => void;
}

function sheetBadge(sheet: Sheet): string {
  switch (sheet.type) {
    case "Data":
      return TABLE_KIND_LABELS[sheet.tableKind];
    case "Results":
      return methodById(sheet.analysis.method)?.label ?? sheet.analysis.method;
    case "Graph":
      return GRAPH_TYPE_LABELS[sheet.spec.graphType];
    case "Layout":
      return `${sheet.rows}×${sheet.cols} layout`;
  }
}

function sheetIcon(sheet: Sheet): string {
  switch (sheet.type) {
    case "Data":
      return "▦";
    case "Results":
      return "∑";
    case "Graph":
      return "◫";
    case "Layout":
      return "▥";
  }
}

interface SheetGroupProps {
  label: string;
  sheets: Sheet[];
  selectedSheetId: string | null;
  onSelect: (sheet: Sheet) => void;
  onRename: (sheetId: string, title: string) => void;
  onDelete: (sheet: Sheet) => void;
  onMove: (sheetId: string, dir: "up" | "down") => void;
  onDuplicate: (sheet: Sheet) => void;
}

function SheetGroup({
  label,
  sheets,
  selectedSheetId,
  onSelect,
  onRename,
  onDelete,
  onMove,
  onDuplicate,
}: SheetGroupProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  if (sheets.length === 0) {
    return null;
  }

  const commit = (sheet: Sheet) => {
    const title = draft.trim();
    if (title !== "" && title !== sheet.title) {
      onRename(sheet.id, title);
    }
    setEditingId(null);
  };

  return (
    <section className="sheet-group">
      <h2>{label}</h2>
      <ul className="sheet-list">
        {sheets.map((sheet, index) => (
          <li key={sheet.id}>
            {editingId === sheet.id ? (
              <input
                className="sheet-rename"
                autoFocus
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => commit(sheet)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    commit(sheet);
                  } else if (event.key === "Escape") {
                    setEditingId(null);
                  }
                }}
              />
            ) : (
              <div
                className={`sheet-item ${
                  sheet.id === selectedSheetId ? "selected" : ""
                }`}
              >
                <button
                  type="button"
                  className="sheet-open"
                  onClick={() => onSelect(sheet)}
                  onDoubleClick={() => {
                    setDraft(sheet.title);
                    setEditingId(sheet.id);
                  }}
                  title={`${sheet.title} — double-click to rename`}
                >
                  <span className="sheet-icon" aria-hidden="true">
                    {sheetIcon(sheet)}
                  </span>
                  <span className="sheet-title">{sheet.title}</span>
                  <span className="sheet-kind">{sheetBadge(sheet)}</span>
                </button>
                <span className="sheet-item-actions">
                  <button
                    type="button"
                    className="sheet-move"
                    aria-label={`Move ${sheet.title} up`}
                    title="Move up"
                    disabled={index === 0}
                    onClick={() => onMove(sheet.id, "up")}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="sheet-move"
                    aria-label={`Move ${sheet.title} down`}
                    title="Move down"
                    disabled={index === sheets.length - 1}
                    onClick={() => onMove(sheet.id, "down")}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="sheet-duplicate"
                    aria-label={`Duplicate sheet ${sheet.title}`}
                    title="Duplicate sheet"
                    onClick={() => onDuplicate(sheet)}
                  >
                    ⧉
                  </button>
                  <button
                    type="button"
                    className="sheet-delete"
                    aria-label={`Delete ${sheet.title}`}
                    title="Delete sheet"
                    onClick={() => onDelete(sheet)}
                  >
                    ×
                  </button>
                </span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Sidebar({
  project,
  selectedSheetId,
  onSelect,
  onRename,
  onDelete,
  onMove,
  onDuplicate,
}: SidebarProps) {
  return (
    <aside className="sidebar">
      <SheetGroup
        label="Data tables"
        sheets={dataSheets(project)}
        selectedSheetId={selectedSheetId}
        onSelect={onSelect}
        onRename={onRename}
        onDelete={onDelete}
        onMove={onMove}
        onDuplicate={onDuplicate}
      />
      <SheetGroup
        label="Results"
        sheets={resultsSheets(project)}
        selectedSheetId={selectedSheetId}
        onSelect={onSelect}
        onRename={onRename}
        onDelete={onDelete}
        onMove={onMove}
        onDuplicate={onDuplicate}
      />
      <SheetGroup
        label="Graphs"
        sheets={graphSheets(project)}
        selectedSheetId={selectedSheetId}
        onSelect={onSelect}
        onRename={onRename}
        onDelete={onDelete}
        onMove={onMove}
        onDuplicate={onDuplicate}
      />
      <SheetGroup
        label="Layouts"
        sheets={layoutSheets(project)}
        selectedSheetId={selectedSheetId}
        onSelect={onSelect}
        onRename={onRename}
        onDelete={onDelete}
        onMove={onMove}
        onDuplicate={onDuplicate}
      />
    </aside>
  );
}