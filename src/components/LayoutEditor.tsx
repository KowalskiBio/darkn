import { useState, type DragEvent } from "react";
import {
  GRAPH_TYPE_LABELS,
  MAX_LAYOUT_CELLS,
  graphSheets,
  type Project,
  type SheetLayout,
} from "../lib/model";
import { LayoutFigure } from "./LayoutView";
import { Modal } from "./Modal";

const GRAPH_DRAG_TYPE = "application/x-darkn-graph-id";

export interface LayoutEditorProps {
  project: Project;
  sheet: SheetLayout;
  onGridChange: (rows: number, cols: number) => void;
  onCellChange: (index: number, graphId: string | null) => void;
  onRemoveCell: (index: number) => void;
  onClose: () => void;
}

function panelLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function draggedGraphId(event: DragEvent<HTMLElement>): string | null {
  const id =
    event.dataTransfer.getData(GRAPH_DRAG_TYPE) ||
    event.dataTransfer.getData("text/plain");
  return id.trim() === "" ? null : id;
}

/**
 * Sidebar-in-dialog editor: grid size and cell assignment controls on the
 * left, a live Plotly preview on the right. Every change is dispatched
 * immediately so the preview (and the document) stay in sync.
 */
export function LayoutEditor({
  project,
  sheet,
  onGridChange,
  onCellChange,
  onRemoveCell,
  onClose,
}: LayoutEditorProps) {
  const graphs = graphSheets(project);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const dimensions = [1, 2, 3, 4, 5, 6];

  const handleDrop = (event: DragEvent<HTMLElement>, index: number) => {
    event.preventDefault();
    const graphId = draggedGraphId(event);
    if (graphId !== null) {
      onCellChange(index, graphId);
    }
    setDragOver(null);
  };

  return (
    <Modal title={`Edit layout — ${sheet.title}`} onClose={onClose} width={1120}>
      <div className="layout-editor">
        <aside className="layout-editor-sidebar">
          <section className="layout-editor-section">
            <h3>Grid size</h3>
            <div className="layout-grid-controls">
              <label className="field">
                <span className="field-label">Rows</span>
                <select
                  aria-label="Layout rows"
                  value={sheet.rows}
                  onChange={(event) =>
                    onGridChange(Number(event.target.value), sheet.cols)
                  }
                >
                  {dimensions.map((rows) => (
                    <option
                      key={rows}
                      value={rows}
                      disabled={rows * sheet.cols > MAX_LAYOUT_CELLS}
                    >
                      {rows}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Columns</span>
                <select
                  aria-label="Layout columns"
                  value={sheet.cols}
                  onChange={(event) =>
                    onGridChange(sheet.rows, Number(event.target.value))
                  }
                >
                  {dimensions.map((cols) => (
                    <option
                      key={cols}
                      value={cols}
                      disabled={sheet.rows * cols > MAX_LAYOUT_CELLS}
                    >
                      {cols}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="field-hint">
              Up to {MAX_LAYOUT_CELLS} panels per figure. Existing assignments
              stay in their row/column when the grid changes.
            </p>
          </section>

          <section className="layout-editor-section">
            <h3>Graphs</h3>
            {graphs.length === 0 ? (
              <p className="field-hint">
                No Graph sheets yet. Create a graph from a data table first.
              </p>
            ) : (
              <>
                <p className="field-hint">
                  Drag a graph into a cell, or pick one from the cell menu.
                </p>
                <div className="layout-graph-list">
                  {graphs.map((graph) => (
                    <div
                      key={graph.id}
                      className="layout-graph-chip"
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer.setData(GRAPH_DRAG_TYPE, graph.id);
                        event.dataTransfer.setData("text/plain", graph.id);
                        event.dataTransfer.effectAllowed = "copy";
                      }}
                      title={`${graph.title} — drag into a cell`}
                    >
                      <span className="layout-graph-chip-title">
                        {graph.title}
                      </span>
                      <span className="muted">
                        {GRAPH_TYPE_LABELS[graph.spec.graphType]}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>

          <section className="layout-editor-section">
            <h3>Cells</h3>
            <div className="layout-cell-list">
              {sheet.cells.map((cell, index) => (
                <div
                  key={index}
                  className={`layout-cell-row ${
                    dragOver === index ? "drag-over" : ""
                  }`.trim()}
                  onDragOver={(event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                    setDragOver(index);
                  }}
                  onDragLeave={() =>
                    setDragOver((current) =>
                      current === index ? null : current,
                    )
                  }
                  onDrop={(event) => handleDrop(event, index)}
                >
                  <span className="layout-cell-letter" aria-hidden="true">
                    {panelLetter(index)}
                  </span>
                  <select
                    aria-label={`Cell ${panelLetter(index)} graph`}
                    value={cell.graphId ?? ""}
                    onChange={(event) =>
                      onCellChange(
                        index,
                        event.target.value === ""
                          ? null
                          : event.target.value,
                      )
                    }
                  >
                    <option value="">— empty —</option>
                    {graphs.map((graph) => (
                      <option key={graph.id} value={graph.id}>
                        {graph.title}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="small-button"
                    disabled={cell.graphId === null}
                    onClick={() => onRemoveCell(index)}
                    title={`Clear cell ${panelLetter(index)}`}
                  >
                    Clear
                  </button>
                </div>
              ))}
            </div>
          </section>
        </aside>

        <div className="layout-editor-preview">
          <LayoutFigure project={project} sheet={sheet} showLetters />
        </div>
      </div>
      <div className="modal-footer">
        <button type="button" className="primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}