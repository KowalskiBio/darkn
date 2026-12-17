import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import type * as Plotly from "plotly.js";
import { exportGraph, graphDimensions, type ExportFormat } from "../lib/export";
import { buildPlotModel, withAnnotations } from "../lib/graphs";
import {
  GRAPH_TYPE_LABELS,
  type GraphAnnotation,
  type GraphAnnotationKind,
  type GraphSpec,
  type Project,
  type SheetGraph,
} from "../lib/model";
import {
  applyTemplate,
  listTemplates,
  saveTemplate,
  type GraphTemplate,
} from "../lib/templates";
import { AnnotationForm, StylePanel } from "./StylePanel";

const ANNOTATION_PLACEMENT_OPTIONS: {
  kind: GraphAnnotationKind;
  label: string;
}[] = [
  { kind: "text", label: "Text" },
  { kind: "line", label: "Line" },
  { kind: "arrow", label: "Arrow" },
  { kind: "rect", label: "Rectangle" },
];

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
          <p>Chart failed to render: {error.message}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface GraphViewProps {
  sheet: SheetGraph;
  project: Project;
  /**
   * Persist style/spec edits. App should dispatch a graph-spec update here
   * (or mount StylePanel itself and pass showStylePanel={false}).
   */
  onSpecChange?: (spec: GraphSpec) => void;
  /** Set false when App mounts StylePanel in its own right-hand dock. */
  showStylePanel?: boolean;
}

function fileStem(title: string): string {
  const stem = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return stem === "" ? "graph" : stem;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function GraphView({
  sheet,
  project,
  onSpecChange,
  showStylePanel = true,
}: GraphViewProps) {
  const [draftSpec, setDraftSpec] = useState(sheet.spec);
  const [panelOpen, setPanelOpen] = useState(true);
  const [pngScale, setPngScale] = useState(4);
  const [exportStatus, setExportStatus] = useState("");
  const [placementKind, setPlacementKind] =
    useState<GraphAnnotationKind | null>(null);
  const [placementStatus, setPlacementStatus] = useState("");
  const [annotationDraft, setAnnotationDraft] =
    useState<GraphAnnotation | null>(null);
  const [plotDiv, setPlotDiv] = useState<Plotly.PlotlyHTMLElement | null>(
    null,
  );
  const [templates, setTemplates] = useState<GraphTemplate[]>([]);
  const [templateFormOpen, setTemplateFormOpen] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateStatus, setTemplateStatus] = useState("");
  const graphDivRef = useRef<HTMLElement | null>(null);
  const exportMenuRef = useRef<HTMLDetailsElement | null>(null);
  const annotationMenuRef = useRef<HTMLDetailsElement | null>(null);
  const templateMenuRef = useRef<HTMLDetailsElement | null>(null);

  const handleSpecChange = (next: GraphSpec) => {
    setDraftSpec(next);
    onSpecChange?.(next);
  };

  const saveCurrentTemplate = () => {
    const template = saveTemplate(templateName, draftSpec);
    setTemplates(listTemplates());
    setTemplateName("");
    setTemplateFormOpen(false);
    setTemplateStatus(`Saved template “${template.name}”.`);
  };

  const applySelectedTemplate = (id: string) => {
    const template = templates.find((candidate) => candidate.id === id);
    if (template === undefined) {
      return;
    }
    handleSpecChange(applyTemplate(draftSpec, template));
    setTemplateStatus(`Applied template “${template.name}”.`);
    if (templateMenuRef.current !== null) {
      templateMenuRef.current.open = false;
    }
  };

  useEffect(() => {
    setDraftSpec(sheet.spec);
    setPlacementKind(null);
    setPlacementStatus("");
    setAnnotationDraft(null);
  }, [sheet.id, sheet.spec]);

  useEffect(() => {
    if (plotDiv === null || placementKind === null) {
      return;
    }
    const handler = (event: Plotly.PlotMouseEvent) => {
      const point = event.points[0];
      const rawX = point?.x;
      const rawY = point?.y;
      const x =
        typeof rawX === "number"
          ? rawX
          : typeof rawX === "string"
            ? Number(rawX)
            : Number.NaN;
      const y =
        typeof rawY === "number"
          ? rawY
          : typeof rawY === "string"
            ? Number(rawY)
            : Number.NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        setPlacementStatus(
          "Annotations need a point with finite numeric X/Y coordinates.",
        );
        return;
      }
      const annotation: GraphAnnotation = {
        kind: placementKind,
        x,
        y,
        axis: "xy",
      };
      if (placementKind === "text") {
        annotation.text = "Note";
        annotation.size = 14;
      } else if (placementKind === "line" || placementKind === "arrow") {
        annotation.x2 = x + 1;
        annotation.y2 = y;
        annotation.size = 2;
      } else {
        annotation.x2 = x + 1;
        annotation.y2 = y + 1;
      }
      setAnnotationDraft(annotation);
      setPlacementKind(null);
      setPlacementStatus("");
    };
    plotDiv.on("plotly_click", handler);
    const eventDiv = plotDiv as Plotly.PlotlyHTMLElement & {
      removeListener?: (
        event: "plotly_click",
        callback: (event: Plotly.PlotMouseEvent) => void,
      ) => void;
    };
    return () => {
      eventDiv.removeListener?.("plotly_click", handler);
    };
  }, [plotDiv, placementKind, draftSpec, onSpecChange]);

  useEffect(() => {
    if (placementKind === null) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPlacementKind(null);
        setPlacementStatus("");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [placementKind]);

  const table = project.sheets.find(
    (candidate) =>
      candidate.id === sheet.tableId && candidate.type === "Data",
  );

  if (table === undefined || table.type !== "Data") {
    return (
      <div className="empty-state">
        <p>The data table for this graph is no longer available.</p>
      </div>
    );
  }

  const result = buildPlotModel(draftSpec, table, project, sheet.title);

  const runExport = async (format: ExportFormat) => {
    const graphDiv = graphDivRef.current;
    if (graphDiv === null) {
      setExportStatus("The plot is not ready to export yet.");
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

  const panelVisible = showStylePanel && panelOpen;

  return (
    <div className="graph-view">
      <header className="graph-header graph-header-row">
        <div>
          <h2>{sheet.title}</h2>
          <p className="muted">
            {GRAPH_TYPE_LABELS[draftSpec.graphType]} · {table.title}
          </p>
        </div>
        <div className="graph-actions" data-tour="graph-actions">
          {showStylePanel && (
            <button
              type="button"
              aria-pressed={panelOpen}
              onClick={() => setPanelOpen((current) => !current)}
            >
              {panelOpen ? "Hide style" : "Show style"}
            </button>
          )}
          <details className="export-menu" ref={annotationMenuRef}>
            <summary>Annotate ▾</summary>
            <div className="export-menu-items">
              {ANNOTATION_PLACEMENT_OPTIONS.map((option) => (
                <button
                  key={option.kind}
                  type="button"
                  onClick={() => {
                    setPlacementKind(option.kind);
                    setPlacementStatus(
                      `Click the plot to place a ${option.label.toLowerCase()} annotation.`,
                    );
                    if (annotationMenuRef.current !== null) {
                      annotationMenuRef.current.open = false;
                    }
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </details>
          <details
            className="export-menu"
            ref={templateMenuRef}
            onToggle={(event) => {
              if (event.currentTarget.open) {
                setTemplates(listTemplates());
                setTemplateStatus("");
              }
            }}
          >
            <summary>Templates ▾</summary>
            <div className="export-menu-items template-menu-items">
              {templateFormOpen ? (
                <form
                  className="template-save-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    saveCurrentTemplate();
                  }}
                >
                  <input
                    autoFocus
                    type="text"
                    aria-label="Template name"
                    placeholder="Template name"
                    value={templateName}
                    onChange={(event) => setTemplateName(event.target.value)}
                  />
                  <div className="template-save-actions">
                    <button type="submit" className="primary">
                      Save
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => {
                        setTemplateFormOpen(false);
                        setTemplateName("");
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setTemplateFormOpen(true);
                    setTemplateStatus("");
                  }}
                >
                  Save as template…
                </button>
              )}
              <label className="template-apply-field">
                <span className="field-label">Apply template</span>
                <select
                  aria-label="Apply template"
                  value=""
                  disabled={
                    templates.length === 0 || onSpecChange === undefined
                  }
                  onChange={(event) =>
                    applySelectedTemplate(event.target.value)
                  }
                >
                  <option value="">
                    {templates.length === 0
                      ? "No saved templates"
                      : "Choose a template…"}
                  </option>
                  {templates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name} · {GRAPH_TYPE_LABELS[template.graphType]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </details>
          {placementKind !== null && (
            <button
              type="button"
              onClick={() => {
                setPlacementKind(null);
                setPlacementStatus("");
              }}
            >
              Cancel placement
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
      {placementStatus !== "" && (
        <p className="export-status" role="status">
          {placementStatus}
        </p>
      )}
      {templateStatus !== "" && (
        <p className="export-status" role="status">
          {templateStatus}
        </p>
      )}
      {annotationDraft !== null && (
        <div className="annotation-placement-editor">
          <AnnotationForm
            key={`${annotationDraft.kind}-${annotationDraft.x}-${annotationDraft.y}-${annotationDraft.x2 ?? ""}-${annotationDraft.y2 ?? ""}`}
            initial={annotationDraft}
            submitLabel="Add annotation"
            onSubmit={(annotation) => {
              handleSpecChange(
                withAnnotations(draftSpec, [
                  ...(draftSpec.annotations ?? []),
                  annotation,
                ]),
              );
              setAnnotationDraft(null);
            }}
            onCancel={() => setAnnotationDraft(null)}
          />
        </div>
      )}

      <div
        className={`graph-layout ${panelVisible ? "" : "graph-layout-full"}`.trim()}
      >
        <div className="graph-main">
          {result.ok ? (
            <div className="plot-container">
              <PlotErrorBoundary key={sheet.id}>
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
                      graphDivRef.current = graphDiv;
                      setPlotDiv(graphDiv as Plotly.PlotlyHTMLElement);
                    }}
                    onUpdate={(_figure, graphDiv) => {
                      graphDivRef.current = graphDiv;
                      setPlotDiv(graphDiv as Plotly.PlotlyHTMLElement);
                    }}
                    onPurge={() => {
                      graphDivRef.current = null;
                      setPlotDiv(null);
                    }}
                  />
                </Suspense>
              </PlotErrorBoundary>
            </div>
          ) : (
            <div className="empty-state">
              <p>Cannot draw this graph.</p>
              <p className="muted">{result.error}</p>
            </div>
          )}
        </div>
        {panelVisible && (
          <StylePanel
            spec={draftSpec}
            table={table}
            project={project}
            onSpecChange={handleSpecChange}
          />
        )}
      </div>
    </div>
  );
}