import type * as Plotly from "plotly.js";
import {
  buildPlotModel,
  createDefaultGraphStyle,
  FONT_FAMILIES,
  PLOT_CONFIG,
  resolveGraphStyle,
  type PlotModel,
} from "./graphs";
import {
  normalizeLayoutGrid,
  type Project,
  type SheetData,
  type SheetGraph,
  type SheetLayout,
} from "./model";

/** Normalized gap between subplot columns, as a fraction of figure width. */
export const LAYOUT_HORIZONTAL_GAP = 0.08;
/** Normalized gap between subplot rows, as a fraction of figure height. */
export const LAYOUT_VERTICAL_GAP = 0.12;

export interface CellDomain {
  x: [number, number];
  y: [number, number];
}

export interface LayoutFigureError {
  /** Row-major cell index. */
  index: number;
  message: string;
}

export interface LayoutFigureOptions {
  /** Draw A, B, C… in the top-left corner of each populated cell. */
  showLetters?: boolean;
  horizontalGap?: number;
  verticalGap?: number;
}

export interface LayoutFigureResult {
  model: PlotModel;
  errors: LayoutFigureError[];
}

function roundDomain(value: number): number {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Domain rectangle for cell `i` of a rows × cols grid. Cells are indexed
 * row-major from the top-left, matching SheetLayout.cells. The returned
 * rectangles leave a normalized gap between neighbouring panels.
 */
export function domainsFor(
  rows: number,
  cols: number,
  i: number,
  horizontalGap: number = LAYOUT_HORIZONTAL_GAP,
  verticalGap: number = LAYOUT_VERTICAL_GAP,
): CellDomain {
  const safeRows = Number.isFinite(rows) ? Math.max(1, Math.trunc(rows)) : 1;
  const safeCols = Number.isFinite(cols) ? Math.max(1, Math.trunc(cols)) : 1;
  const safeHorizontalGap = Number.isFinite(horizontalGap)
    ? horizontalGap
    : LAYOUT_HORIZONTAL_GAP;
  const safeVerticalGap = Number.isFinite(verticalGap)
    ? verticalGap
    : LAYOUT_VERTICAL_GAP;
  const cellWidth =
    (1 - safeHorizontalGap * (safeCols - 1)) / safeCols;
  const cellHeight = (1 - safeVerticalGap * (safeRows - 1)) / safeRows;
  const rawIndex = Number.isFinite(i) ? Math.trunc(i) : 0;
  const index = Math.min(
    Math.max(0, rawIndex),
    safeRows * safeCols - 1,
  );
  const row = Math.floor(index / safeCols);
  const col = index % safeCols;
  const x0 = col * (cellWidth + safeHorizontalGap);
  const yTop = 1 - row * (cellHeight + safeVerticalGap);
  return {
    x: [roundDomain(x0), roundDomain(x0 + cellWidth)],
    y: [roundDomain(yTop - cellHeight), roundDomain(yTop)],
  };
}

function axisRef(index: number, axis: "x" | "y"): Plotly.AxisName {
  return (index === 0 ? axis : `${axis}${index + 1}`) as Plotly.AxisName;
}

function axisKey(index: number, axis: "x" | "y"): string {
  return `${axis}axis${index === 0 ? "" : index + 1}`;
}

function findGraph(project: Project, graphId: string): SheetGraph | undefined {
  return project.sheets.find(
    (sheet): sheet is SheetGraph =>
      sheet.id === graphId && sheet.type === "Graph",
  );
}

function findTable(project: Project, tableId: string): SheetData | undefined {
  return project.sheets.find(
    (sheet): sheet is SheetData =>
      sheet.id === tableId && sheet.type === "Data",
  );
}

function remapAxisRef(
  ref: unknown,
  cellIndex: number,
  axis: "x" | "y",
): unknown {
  if (ref === axis) {
    return axisRef(cellIndex, axis);
  }
  if (ref === "paper") {
    return `${axisRef(cellIndex, axis)} domain`;
  }
  return ref;
}

function remapReferenceObject(
  value: Record<string, unknown>,
  cellIndex: number,
): Record<string, unknown> {
  return {
    ...value,
    xref: remapAxisRef(value.xref, cellIndex, "x"),
    yref: remapAxisRef(value.yref, cellIndex, "y"),
  };
}

function blankAxis(
  domain: [number, number],
  anchor: Plotly.LayoutAxis["anchor"],
): Partial<Plotly.LayoutAxis> {
  return {
    domain,
    anchor,
    visible: false,
    showline: false,
    showgrid: false,
    zeroline: false,
    ticks: "",
    showticklabels: false,
  };
}

function cellAxis(
  axis: Partial<Plotly.LayoutAxis> | undefined,
  domain: [number, number],
  anchor: Plotly.LayoutAxis["anchor"],
): Partial<Plotly.LayoutAxis> {
  return { ...(axis ?? {}), domain, anchor };
}

function panelLetter(
  cellIndex: number,
  fontFamily: string | undefined,
): Record<string, unknown> {
  const letter = String.fromCharCode(65 + cellIndex);
  return {
    x: 0.02,
    y: 0.98,
    xref: `${axisRef(cellIndex, "x")} domain`,
    yref: `${axisRef(cellIndex, "y")} domain`,
    text: `<b>${letter}</b>`,
    showarrow: false,
    xanchor: "left",
    yanchor: "top",
    font: {
      family: fontFamily,
      size: 16,
      color: "#1f2430",
    },
    captureevents: false,
  };
}

function cellMessage(
  cellIndex: number,
  text: string,
  color: string,
): Record<string, unknown> {
  return {
    x: 0.5,
    y: 0.5,
    xref: `${axisRef(cellIndex, "x")} domain`,
    yref: `${axisRef(cellIndex, "y")} domain`,
    text,
    showarrow: false,
    xanchor: "center",
    yanchor: "middle",
    font: { size: 11, color },
    captureevents: false,
  };
}

/**
 * Compose every populated cell of a layout sheet into one Plotly figure.
 * Each Graph sheet is built with the same graphs.ts pipeline used by
 * GraphView, then its traces and axes are remapped onto the cell's domain.
 */
export function buildLayoutFigure(
  project: Project,
  sheet: SheetLayout,
  options: LayoutFigureOptions = {},
): LayoutFigureResult {
  const { rows, cols } = normalizeLayoutGrid(sheet.rows, sheet.cols);
  const showLetters = options.showLetters ?? true;
  const horizontalGap = options.horizontalGap ?? LAYOUT_HORIZONTAL_GAP;
  const verticalGap = options.verticalGap ?? LAYOUT_VERTICAL_GAP;
  const cellCount = rows * cols;
  const errors: LayoutFigureError[] = [];
  const models: (PlotModel | null)[] = [];
  const occupied: boolean[] = [];

  for (let index = 0; index < cellCount; index += 1) {
    const graphId = sheet.cells[index]?.graphId ?? null;
    if (graphId === null) {
      models.push(null);
      occupied.push(false);
      continue;
    }
    occupied.push(true);
    const graph = findGraph(project, graphId);
    if (graph === undefined) {
      errors.push({
        index,
        message: "The graph assigned to this cell no longer exists.",
      });
      models.push(null);
      continue;
    }
    const table = findTable(project, graph.tableId);
    if (table === undefined) {
      errors.push({
        index,
        message: `The data table for “${graph.title}” is no longer available.`,
      });
      models.push(null);
      continue;
    }
    const result = buildPlotModel(
      graph.spec,
      table,
      project,
      graph.title,
    );
    if (!result.ok) {
      errors.push({ index, message: result.error });
      models.push(null);
      continue;
    }
    models.push(result.model);
  }

  const firstModel = models.find((model): model is PlotModel => model !== null);
  const baseLayout = firstModel?.layout ?? {};
  const fallbackStyle = createDefaultGraphStyle();
  const firstGraph = sheet.cells
    .map((cell) => (cell.graphId === null ? undefined : findGraph(project, cell.graphId)))
    .find((graph): graph is SheetGraph => graph !== undefined);
  const resolvedStyle = firstGraph
    ? resolveGraphStyle(firstGraph.spec)
    : fallbackStyle;
  const baseFont = (baseLayout.font ?? {}) as Partial<Plotly.Font>;
  const fontFamily =
    typeof baseFont.family === "string"
      ? baseFont.family
      : (FONT_FAMILIES.find((family) => family.id === resolvedStyle.font.family)
          ?.css ?? FONT_FAMILIES[1].css);

  const data: Plotly.Data[] = [];
  const annotations: Record<string, unknown>[] = [];
  const shapes: Record<string, unknown>[] = [];
  const layout: Partial<Plotly.Layout> = {
    autosize: true,
    paper_bgcolor: baseLayout.paper_bgcolor ?? "#ffffff",
    plot_bgcolor: baseLayout.plot_bgcolor ?? "#ffffff",
    font: baseLayout.font ?? {
      family: fontFamily,
      size: resolvedStyle.font.baseSize,
      color: "#1f2430",
    },
    margin: { l: 64, r: 24, t: 36, b: 60 },
    showlegend: false,
  };

  for (let index = 0; index < cellCount; index += 1) {
    const domain = domainsFor(
      rows,
      cols,
      index,
      horizontalGap,
      verticalGap,
    );
    const xRef = axisRef(index, "x");
    const yRef = axisRef(index, "y");
    const model = models[index];

    if (model === null) {
      Object.assign(layout, {
        [axisKey(index, "x")]: blankAxis(domain.x, yRef),
        [axisKey(index, "y")]: blankAxis(domain.y, xRef),
      });
      const error = errors.find((entry) => entry.index === index);
      if (error !== undefined) {
        annotations.push(cellMessage(index, error.message, "#b42318"));
        if (showLetters && occupied[index]) {
          annotations.push(panelLetter(index, fontFamily));
        }
      }
      continue;
    }

    Object.assign(layout, {
      [axisKey(index, "x")]: cellAxis(model.layout.xaxis, domain.x, yRef),
      [axisKey(index, "y")]: cellAxis(model.layout.yaxis, domain.y, xRef),
    });

    for (const trace of model.data) {
      data.push({
        ...trace,
        xaxis: xRef,
        yaxis: yRef,
        showlegend: false,
      });
    }
    for (const shape of model.layout.shapes ?? []) {
      shapes.push(
        remapReferenceObject(
          shape as unknown as Record<string, unknown>,
          index,
        ),
      );
    }
    for (const annotation of model.layout.annotations ?? []) {
      annotations.push(
        remapReferenceObject(
          annotation as unknown as Record<string, unknown>,
          index,
        ),
      );
    }
    if (showLetters) {
      annotations.push(panelLetter(index, fontFamily));
    }
  }

  layout.annotations = annotations as Plotly.Layout["annotations"];
  layout.shapes = shapes as Plotly.Layout["shapes"];

  // Preserve graph-wide trace layout modes (bars/boxes/violins) from the
  // first panel; per-cell axis domains are already explicit above.
  const source = baseLayout as unknown as Record<string, unknown>;
  const target = layout as unknown as Record<string, unknown>;
  for (const key of [
    "barmode",
    "bargap",
    "boxmode",
    "violinmode",
    "hovermode",
  ]) {
    if (source[key] !== undefined) {
      target[key] = source[key];
    }
  }

  return {
    model: {
      data,
      layout,
      config: { ...PLOT_CONFIG },
    },
    errors,
  };
}