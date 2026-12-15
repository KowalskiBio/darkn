import {
  TABLE_KIND_LABELS,
  type ColumnKind,
  type SheetData,
} from "../lib/model";
import type { ProjectAction } from "../state/projectReducer";
import { DataGrid } from "./DataGrid";

interface DataSheetViewProps {
  sheet: SheetData;
  dispatch: (action: ProjectAction) => void;
  onAddAnalysis: () => void;
  onAddGraph: () => void;
}

export function DataSheetView({
  sheet,
  dispatch,
  onAddAnalysis,
  onAddGraph,
}: DataSheetViewProps) {
  const hasX = sheet.columns.some((column) => column.kind === "x");
  const hasRowLabels = sheet.columns.some(
    (column) => column.kind === "label",
  );
  const canAnalyze = sheet.columns.length > 0;

  const addColumn = (kind: ColumnKind) => {
    dispatch({ type: "data/addColumn", sheetId: sheet.id, kind });
  };

  return (
    <div className="data-sheet">
      <header className="sheet-header">
        <div className="sheet-heading">
          <h2>{sheet.title}</h2>
          <span className="badge">{TABLE_KIND_LABELS[sheet.tableKind]}</span>
        </div>
        <div className="sheet-actions">
          <button
            type="button"
            onClick={onAddAnalysis}
            disabled={!canAnalyze}
            title={
              canAnalyze
                ? "Run a statistical analysis on this table"
                : "Add a column first"
            }
          >
            + Analysis
          </button>
          <button
            type="button"
            onClick={onAddGraph}
            disabled={!canAnalyze}
            title={
              canAnalyze ? "Create a graph from this table" : "Add a column first"
            }
          >
            + Graph
          </button>
        </div>
      </header>

      <div className="data-toolbar">
        {sheet.tableKind === "xy" && (
          <>
            <button type="button" onClick={() => addColumn("y")}>
              + Y column
            </button>
            <button
              type="button"
              onClick={() => addColumn("x")}
              disabled={hasX}
              title={hasX ? "This table already has an X column" : undefined}
            >
              + X column
            </button>
          </>
        )}
        {sheet.tableKind === "column" && (
          <>
            <button type="button" onClick={() => addColumn("y")}>
              + Group column
            </button>
            <button
              type="button"
              onClick={() => addColumn("label")}
              disabled={hasRowLabels}
              title={
                hasRowLabels
                  ? "This table already has a row-labels column"
                  : "Add a row-titles column used as the categorical X axis"
              }
            >
              + Row labels
            </button>
          </>
        )}
        {sheet.tableKind === "multiVariable" && (
          <>
            <button type="button" onClick={() => addColumn("y")}>
              + Variable column
            </button>
            <button type="button" onClick={() => addColumn("label")}>
              + Label column
            </button>
          </>
        )}
        <span className="toolbar-hint">
          Paste tab/newline-separated values directly into the grid.
        </span>
      </div>

      <DataGrid sheet={sheet} dispatch={dispatch} />
    </div>
  );
}