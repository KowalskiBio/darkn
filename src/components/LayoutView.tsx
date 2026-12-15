import {
  Component,
  lazy,
  Suspense,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { exportGraph, graphDimensions, type ExportFormat } from "../lib/export";
import { buildLayoutFigure, type LayoutFigureError } from "../lib/layout";
import type { Project, SheetLayout } from "../lib/model";

const Plot = lazy(() => import("./PlotlyPlot"));

interface PlotErrorBoundaryProps {
  children: ReactNode;
}

interface PlotErrorBoundaryState {
  error: Error | null;
}

/** Keeps a Plotly load/render failure from unmounting the whole app. */
class PlotErrorBoundary extends Component<
  PlotErrorBoundaryProps,
  PlotErrorBoundaryState
> {
  state: PlotErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): PlotErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error !== null) {
      return (
        <div className="empty-state">
          <p>Figure failed to render: {error.message}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface LayoutFigureProps {
  project: Project;
  sheet: SheetLayout;
  showLetters?: boolean;
  /** Receives the Plotly graph div for export, or null on unmount. */
  onPlotDiv?: (graphDiv: HTMLElement | null) => void;
}

/**
 * Render a SheetLayout as one Plotly figure with a subplot per populated
 * cell. Shared by LayoutView and the live LayoutEditor preview.
 */
export function LayoutFigure({
  project,
  sheet,
  showLetters = true,
  onPlotDiv,
}: LayoutFigureProps) {
  const result = useMemo(
    () => buildLayoutFigure(project, sheet, { showLetters }),
    [project, sheet, showLetters],
  );
  const hasAssignedGraph = sheet.cells.some((cell) => cell.graphId !== null);
  const plotKey = `${sheet.id}-${sheet.rows}x${sheet.cols}`;

  return (
    <div className="layout-plot-wrap">
      <div className="plot-container">
        <PlotErrorBoundary key={plotKey}>
          <Suspense
            fallback={<p className="placeholder">Loading plotting engine…</p>}
          >
            <Plot
              data={result.model.data}
              layout={result.model.layout}
              config={result.model.config}
              style={{ width: "100%", height: "100%" }}
              useResizeHandler
              onInitialized={(_figure, graphDiv) => {
                onPlotDiv?.(graphDiv);
              }}
              onUpdate={(_figure, graphDiv) => {
                onPlotDiv?.(graphDiv);
              }}
              onPurge={() => {
                onPlotDiv?.(null);
              }}
            />
          </Suspense>
        </PlotErrorBoundary>
      </div>
      {!hasAssignedGraph && (
        <div className="layout-empty-hint">
          <p>No graphs in this layout yet.</p>
          <p className="muted">
            Choose “Edit layout” to assign Graph sheets to cells.
          </p>
        </div>
      )}
    </div>
  );
}

export interface LayoutViewProps {
  sheet: SheetLayout;
  project: Project;
  onEdit?: () => void;
}

function fileStem(title: string): string {
  const stem = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return stem === "" ? "layout" : stem;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorSummary(errors: LayoutFigureError[]): string {
  return errors
    .map((error) => `Cell ${error.index + 1}: ${error.message}`)
    .join(" ");
}

export function LayoutView({ sheet, project, onEdit }: LayoutViewProps) {
  const [showLetters, setShowLetters] = useState(true);
  const [pngScale, setPngScale] = useState(4);
  const [exportStatus, setExportStatus] = useState("");
  const graphDivRef = useRef<HTMLElement | null>(null);
  const exportMenuRef = useRef<HTMLDetailsElement | null>(null);
  const errors = useMemo(
    () => buildLayoutFigure(project, sheet, { showLetters }).errors,
    [project, sheet, showLetters],
  );
  const populated = sheet.cells.filter(
    (cell) => cell.graphId !== null,
  ).length;

  const runExport = async (format: ExportFormat) => {
    const graphDiv = graphDivRef.current;
    if (graphDiv === null) {
      setExportStatus("The figure is not ready to export yet.");
      return;
    }
    setExportStatus(`Exporting ${format.toUpperCase()}…`);
    try {
      const { width, height } = graphDimensions(graphDiv);
      const path = await exportGraph(format, graphDiv, {
        width,
        height,
        dpiScale: pngScale,
        defaultName: `${fileStem(sheet.title)}.${format}`,
      });
      setExportStatus(
        path === null
          ? "Export cancelled."
          : `Saved ${format.toUpperCase()} to ${path}`,
      );
    } catch (error: unknown) {
      setExportStatus(`Export failed: ${messageOf(error)}`);
    } finally {
      if (exportMenuRef.current !== null) {
        exportMenuRef.current.open = false;
      }
    }
  };

  return (
    <div className="graph-view layout-view">
      <header className="graph-header graph-header-row">
        <div>
          <h2>{sheet.title}</h2>
          <p className="muted">
            {sheet.rows} × {sheet.cols} layout · {populated} of {sheet.cells.length}{" "}
            panel{sheet.cells.length === 1 ? "" : "s"} assigned
          </p>
        </div>
        <div className="graph-actions">
          <label className="checkbox-row layout-letter-toggle">
            <input
              type="checkbox"
              checked={showLetters}
              onChange={(event) => setShowLetters(event.target.checked)}
            />
            Panel letters
          </label>
          {onEdit !== undefined && (
            <button type="button" onClick={onEdit}>
              Edit layout
            </button>
          )}
          <details className="export-menu" ref={exportMenuRef}>
            <summary>Export ▾</summary>
            <div className="export-menu-items">
              <button type="button" onClick={() => void runExport("svg")}>
                SVG (vector)
              </button>
              <div className="export-png-row">
                <button type="button" onClick={() => void runExport("png")}>
                  PNG
                </button>
                <select
                  aria-label="PNG export scale"
                  value={pngScale}
                  onChange={(event) =>
                    setPngScale(Number(event.target.value))
                  }
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((scale) => (
                    <option key={scale} value={scale}>
                      {scale}× · {150 * scale} DPI
                    </option>
                  ))}
                </select>
              </div>
              <button type="button" onClick={() => void runExport("pdf")}>
                PDF (vector)
              </button>
            </div>
          </details>
        </div>
      </header>

      {exportStatus !== "" && (
        <p className="export-status" role="status">
          {exportStatus}
        </p>
      )}
      {errors.length > 0 && (
        <p className="export-status layout-errors" role="status">
          {errorSummary(errors)}
        </p>
      )}

      <div className="graph-main">
        <LayoutFigure
          project={project}
          sheet={sheet}
          showLetters={showLetters}
          onPlotDiv={(graphDiv) => {
            graphDivRef.current = graphDiv;
          }}
        />
      </div>
    </div>
  );
}