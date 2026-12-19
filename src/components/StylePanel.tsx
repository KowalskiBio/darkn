import { useEffect, useState, type ReactNode } from "react";
import {
  countPlottedPoints,
  createDefaultGraphStyle,
  DEFAULT_ANNOTATION_COLOR,
  findErrorColumn,
  FONT_FAMILIES,
  PALETTES,
  pickTraceType,
  resolveGraphStyle,
  resolvePairedMode,
  resolveYError,
  WEBGL_POINT_THRESHOLD,
  withAnnotations,
  withGraphStyle,
  withSeriesAxis,
  withYError,
  type RenderMode,
  type SecondaryAxisStyle,
  type YErrorMode,
} from "../lib/graphs";
import {
  GRAPH_TYPE_LABELS,
  resultsSheets,
  type AxisScale,
  type AxisStyle,
  type Column,
  type ErrorBarMode,
  type ErrorBarSource,
  type GraphAnnotation,
  type GraphAnnotationAxis,
  type GraphAnnotationKind,
  type GraphBackground,
  type GraphSpec,
  type GraphStyle,
  type GraphType,
  type LegendPosition,
  type PairedMode,
  type PaletteId,
  type Project,
  type SheetData,
} from "../lib/model";
import { saveTemplate } from "../lib/templates";

export interface StylePanelProps {
  spec: GraphSpec;
  table: SheetData;
  project: Project;
  /** Persist the next spec. App should update the graph sheet's spec. */
  onSpecChange: (spec: GraphSpec) => void;
  className?: string;
}

const GRAPH_TYPE_OPTIONS: GraphType[] = [
  "scatter",
  "line",
  "bar",
  "groupedBar",
  "paired",
  "box",
  "violin",
];

const SURVIVAL_GRAPH_TYPE_OPTION: GraphType[] = ["survival"];

const ERROR_COLUMN_AUTO = "__auto__";
const ERROR_COLUMN_NONE = "__none__";

function formatNumber(value: number | null): string {
  return value === null ? "" : String(value);
}

interface NumberFieldProps {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  placeholder?: string;
  title?: string;
}

/** Number input that keeps a local draft while focused so decimals/signs type cleanly. */
function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  disabled,
  placeholder,
  title,
}: NumberFieldProps) {
  const [text, setText] = useState(() => formatNumber(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setText(formatNumber(value));
    }
  }, [value, focused]);

  const commit = (raw: string) => {
    if (raw.trim() === "") {
      onChange(null);
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      onChange(parsed);
    }
  };

  return (
    <label className="style-field" title={title}>
      <span className="style-field-label">{label}</span>
      <input
        type="number"
        value={text}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        placeholder={placeholder}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          commit(text);
        }}
        onChange={(event) => {
          const raw = event.target.value;
          setText(raw);
          commit(raw);
        }}
      />
    </label>
  );
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="style-field">
      <span className="style-field-label">{label}</span>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function CheckField({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="checkbox-row style-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <label className="style-field">
      <span className="style-field-label">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Section({
  title,
  children,
  defaultOpen = false,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="style-section">
      <button
        type="button"
        className="style-section-toggle"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span aria-hidden="true">{open ? "▾" : "▸"}</span> {title}
      </button>
      {open && <div className="style-section-body">{children}</div>}
    </section>
  );
}

const AXIS_SCALE_OPTIONS: { value: AxisScale; label: string }[] = [
  { value: "linear", label: "Linear" },
  { value: "log10", label: "Log10" },
  { value: "log2", label: "Log2" },
];

const PALETTE_OPTIONS: { value: PaletteId; label: string }[] = [
  { value: "colorblind", label: "Colorblind-safe" },
  { value: "grayscale", label: "Grayscale" },
  { value: "classic", label: "Classic journal" },
];

type ErrorSourceChoice = ErrorBarSource | "replicates";

const ERROR_SOURCE_OPTIONS: { value: ErrorSourceChoice; label: string }[] = [
  { value: "none", label: "None" },
  { value: "results", label: "Linked Results group stats" },
  { value: "column", label: "Dedicated SD column(s)" },
  { value: "replicates", label: "Replicates at each X" },
];

const ERROR_MODE_OPTIONS: { value: ErrorBarMode; label: string }[] = [
  { value: "sd", label: "SD" },
  { value: "sem", label: "SEM" },
  { value: "ci95", label: "95% CI" },
];

const LEGEND_POSITION_OPTIONS: { value: LegendPosition; label: string }[] = [
  { value: "top", label: "Top" },
  { value: "right", label: "Right" },
  { value: "bottom", label: "Bottom" },
  { value: "inside", label: "Inside" },
];

const BACKGROUND_OPTIONS: { value: GraphBackground; label: string }[] = [
  { value: "white", label: "White" },
  { value: "transparent", label: "Transparent" },
  { value: "lightGray", label: "Light gray" },
];

const RENDER_MODE_OPTIONS: { value: RenderMode; label: string }[] = [
  { value: "auto", label: "Auto (WebGL above 4,000 points)" },
  { value: "svg", label: "SVG (always)" },
  { value: "webgl", label: "WebGL (always)" },
];

const AXIS_SIDE_OPTIONS: { value: "left" | "right"; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
];

const WEBGL_EXPORT_TOOLTIP =
  "WebGL renders huge datasets fast. Exports keep raster-sized fonts identical; " +
  "SVG export still works via Plotly.toImage.";

const ANNOTATION_KIND_OPTIONS: {
  value: GraphAnnotationKind;
  label: string;
}[] = [
  { value: "text", label: "Text" },
  { value: "line", label: "Line" },
  { value: "arrow", label: "Arrow" },
  { value: "rect", label: "Rectangle" },
];

const ANNOTATION_AXIS_OPTIONS: {
  value: GraphAnnotationAxis;
  label: string;
}[] = [
  { value: "xy", label: "Data coordinates (X/Y)" },
  { value: "paper", label: "Plot fractions (0–1)" },
];

function annotationSummary(
  annotation: GraphAnnotation,
  index: number,
): string {
  const kind =
    ANNOTATION_KIND_OPTIONS.find((option) => option.value === annotation.kind)
      ?.label ?? "Annotation";
  const text =
    typeof annotation.text === "string" ? annotation.text.trim() : "";
  return text === "" ? `${kind} ${index + 1}` : `${kind}: ${text}`;
}

interface AnnotationDraftState {
  kind: GraphAnnotationKind;
  x: string;
  y: string;
  x2: string;
  y2: string;
  text: string;
  color: string;
  size: string;
  axis: GraphAnnotationAxis;
}

function draftNumber(value: number | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : "";
}

function draftFromAnnotation(
  annotation: GraphAnnotation,
): AnnotationDraftState {
  const needsEnd =
    annotation.kind === "line" || annotation.kind === "arrow";
  return {
    kind: annotation.kind,
    x: draftNumber(annotation.x),
    y: draftNumber(annotation.y),
    x2: draftNumber(
      annotation.x2 ?? (needsEnd ? annotation.x + 1 : undefined),
    ),
    y2: draftNumber(
      annotation.y2 ?? (needsEnd ? annotation.y + 1 : undefined),
    ),
    text: annotation.text ?? (annotation.kind === "text" ? "Note" : ""),
    color: annotation.color ?? "",
    size: draftNumber(annotation.size),
    axis: annotation.axis === "paper" ? "paper" : "xy",
  };
}

function parseDraftNumber(raw: string): number | null {
  if (raw.trim() === "") {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

type AnnotationDraftResult =
  | { ok: true; annotation: GraphAnnotation }
  | { ok: false; error: string };

/** Validate the inline add/edit form into a persistable annotation. */
export function annotationFromDraft(
  draft: AnnotationDraftState,
): AnnotationDraftResult {
  const x = parseDraftNumber(draft.x);
  const y = parseDraftNumber(draft.y);
  if (x === null || y === null) {
    return { ok: false, error: "Enter finite numeric X and Y coordinates." };
  }
  const annotation: GraphAnnotation = {
    kind: draft.kind,
    x,
    y,
    axis: draft.axis,
  };
  if (draft.kind === "text") {
    annotation.text = draft.text;
  } else if (draft.text.trim() !== "") {
    annotation.text = draft.text;
  }
  if (draft.color.trim() !== "") {
    annotation.color = draft.color.trim();
  }
  if (draft.size.trim() !== "") {
    const size = parseDraftNumber(draft.size);
    if (size === null || size <= 0) {
      return { ok: false, error: "Size must be a positive number." };
    }
    annotation.size = size;
  }

  if (draft.kind === "line" || draft.kind === "arrow") {
    const x2 = parseDraftNumber(draft.x2);
    const y2 = parseDraftNumber(draft.y2);
    if (x2 === null || y2 === null) {
      return {
        ok: false,
        error: "Line and arrow annotations need finite X2 and Y2 end points.",
      };
    }
    annotation.x2 = x2;
    annotation.y2 = y2;
  } else if (draft.kind === "rect") {
    const x2 = parseDraftNumber(draft.x2);
    const y2 = parseDraftNumber(draft.y2);
    if (x2 !== null) {
      annotation.x2 = x2;
    }
    if (y2 !== null) {
      annotation.y2 = y2;
    }
  }
  return { ok: true, annotation };
}

function DraftNumberField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="style-field">
      <span className="style-field-label">{label}</span>
      <input
        type="number"
        step="any"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export interface AnnotationFormProps {
  initial: GraphAnnotation;
  submitLabel?: string;
  onSubmit: (annotation: GraphAnnotation) => void;
  onCancel: () => void;
}

/** Small inline editor shared by StylePanel and GraphView click placement. */
export function AnnotationForm({
  initial,
  submitLabel = "Add annotation",
  onSubmit,
  onCancel,
}: AnnotationFormProps) {
  const [draft, setDraft] = useState<AnnotationDraftState>(() =>
    draftFromAnnotation(initial),
  );
  const [error, setError] = useState("");

  const patch = (next: Partial<AnnotationDraftState>) => {
    setDraft((current) => ({ ...current, ...next }));
    setError("");
  };

  const submit = () => {
    const result = annotationFromDraft(draft);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onSubmit(result.annotation);
  };

  return (
    <div className="annotation-form">
      <SelectField
        label="Kind"
        value={draft.kind}
        options={ANNOTATION_KIND_OPTIONS}
        onChange={(kind) => patch({ kind })}
      />
      {draft.kind === "text" && (
        <TextField
          label="Text"
          value={draft.text}
          placeholder="Note"
          onChange={(text) => patch({ text })}
        />
      )}
      <div className="style-row-2">
        <DraftNumberField
          label="X"
          value={draft.x}
          onChange={(x) => patch({ x })}
        />
        <DraftNumberField
          label="Y"
          value={draft.y}
          onChange={(y) => patch({ y })}
        />
      </div>
      {draft.kind !== "text" && (
        <div className="style-row-2">
          <DraftNumberField
            label={draft.kind === "rect" ? "X2 (optional)" : "X2"}
            value={draft.x2}
            onChange={(x2) => patch({ x2 })}
          />
          <DraftNumberField
            label={draft.kind === "rect" ? "Y2 (optional)" : "Y2"}
            value={draft.y2}
            onChange={(y2) => patch({ y2 })}
          />
        </div>
      )}
      <div className="style-row-2">
        <TextField
          label="Color"
          value={draft.color}
          placeholder={DEFAULT_ANNOTATION_COLOR}
          onChange={(color) => patch({ color })}
        />
        <DraftNumberField
          label="Size"
          value={draft.size}
          placeholder="Auto"
          onChange={(size) => patch({ size })}
        />
      </div>
      <SelectField
        label="Coordinates"
        value={draft.axis}
        options={ANNOTATION_AXIS_OPTIONS}
        onChange={(axis) => patch({ axis })}
      />
      {error !== "" && <p className="style-hint">{error}</p>}
      <div className="style-row-2">
        <button type="button" onClick={submit}>
          {submitLabel}
        </button>
        <button type="button" className="link-button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function StylePanel({
  spec,
  table,
  project,
  onSpecChange,
  className,
}: StylePanelProps) {
  const [annotationEditor, setAnnotationEditor] = useState<
    { mode: "new" } | { mode: "edit"; index: number } | null
  >(null);
  const [templateFormOpen, setTemplateFormOpen] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateStatus, setTemplateStatus] = useState("");
  const style = resolveGraphStyle(spec);
  const pairedMode = resolvePairedMode(spec);
  const graphTypeOptions =
    spec.graphType === "survival"
      ? [...GRAPH_TYPE_OPTIONS, ...SURVIVAL_GRAPH_TYPE_OPTION]
      : GRAPH_TYPE_OPTIONS;
  const results = resultsSheets(project).filter(
    (sheet) => sheet.analysis.tableId === table.id,
  );
  const labelColumns = table.columns.filter(
    (column) => column.kind === "label" || column.kind === "x",
  );
  const yColumns = table.columns.filter((column) => column.kind === "y");
  const yError = resolveYError(spec);
  const replicateCapable =
    (spec.graphType === "scatter" || spec.graphType === "line") &&
    table.columns.some((column) => column.kind === "x");
  const replicateActive = replicateCapable && yError !== "none";
  const errorSource: ErrorSourceChoice = replicateActive
    ? "replicates"
    : style.errorBars.source;
  const errorSourceOptions = replicateCapable
    ? ERROR_SOURCE_OPTIONS
    : ERROR_SOURCE_OPTIONS.filter((option) => option.value !== "replicates");

  const renderMode: RenderMode = style.renderMode ?? "auto";
  const pointCount = countPlottedPoints(spec, table);
  const webglActive =
    (spec.graphType === "scatter" || spec.graphType === "line") &&
    pickTraceType("scatter", pointCount, renderMode) === "scattergl";
  const pointCountLabel = `${pointCount.toLocaleString("en-US")} points — ${
    webglActive ? "WebGL" : "SVG"
  }`;

  // Only column-backed graph types have per-series axis assignment.
  const axisCapable =
    spec.graphType === "scatter" ||
    spec.graphType === "line" ||
    spec.graphType === "bar" ||
    spec.graphType === "groupedBar" ||
    spec.graphType === "box" ||
    spec.graphType === "violin";
  const selectedAxisColumns = spec.yColumnIds
    .map((id) => table.columns.find((column) => column.id === id))
    .filter(
      (column): column is Column =>
        column !== undefined && column.kind !== "label",
    );
  const axisSeries = axisCapable
    ? selectedAxisColumns.length > 0
      ? selectedAxisColumns
      : spec.graphType === "groupedBar"
        ? table.columns.filter((column) => column.kind === "y")
        : []
    : [];
  const secondaryIds = new Set(style.secondaryAxis?.seriesIds ?? []);
  const hasRightAxis = axisSeries.some((column) => secondaryIds.has(column.id));

  const updateStyle = (next: GraphStyle) => {
    onSpecChange(withGraphStyle(spec, next));
  };

  const saveCurrentTemplate = () => {
    const trimmed = templateName.trim();
    if (trimmed === "") {
      setTemplateStatus("Enter a template name.");
      return;
    }
    const template = saveTemplate(trimmed, spec);
    setTemplateName("");
    setTemplateFormOpen(false);
    setTemplateStatus(`Saved “${template.name}”.`);
  };

  const patchStyle = (patch: Partial<GraphStyle>) => {
    updateStyle({ ...style, ...patch });
  };

  const patchAxis = (key: "xAxis" | "yAxis", patch: Partial<AxisStyle>) => {
    updateStyle({ ...style, [key]: { ...style[key], ...patch } });
  };

  const setSeriesAxis = (seriesId: string, axis: "left" | "right") => {
    updateStyle(withSeriesAxis(style, seriesId, axis));
  };

  const patchSecondaryAxis = (patch: Partial<SecondaryAxisStyle>) => {
    const current = style.secondaryAxis ?? { seriesIds: [] };
    updateStyle({
      ...style,
      secondaryAxis: { ...current, ...patch },
    });
  };

  const changeErrorSource = (value: ErrorSourceChoice) => {
    if (value === "replicates") {
      const mode: Exclude<YErrorMode, "none"> = style.errorBars.mode;
      const nextStyle: GraphStyle = {
        ...style,
        errorBars: { ...style.errorBars, source: "none" },
      };
      onSpecChange(withYError({ ...spec, style: nextStyle }, mode));
      return;
    }
    const nextStyle: GraphStyle = {
      ...style,
      errorBars: { ...style.errorBars, source: value },
    };
    onSpecChange(withYError({ ...spec, style: nextStyle }, "none"));
  };

  const changeGraphType = (graphType: GraphType) => {
    const next: GraphSpec = { ...spec, graphType };
    if (
      (graphType === "scatter" || graphType === "line") &&
      next.xColumnId === null
    ) {
      next.xColumnId =
        table.columns.find((column) => column.kind === "x")?.id ??
        table.columns[0]?.id ??
        null;
    }
    if (
      (graphType === "bar" ||
        graphType === "groupedBar" ||
        graphType === "box" ||
        graphType === "violin") &&
      next.yColumnIds.length === 0
    ) {
      next.yColumnIds = yColumns.map((column) => column.id);
    }
    if (graphType === "groupedBar") {
      next.groupColumnId =
        next.groupColumnId ??
        table.columns.find((column) => column.kind === "label")?.id ??
        table.columns.find((column) => column.kind === "x")?.id ??
        null;
    }
    if (graphType === "paired") {
      const mode = resolvePairedMode(next);
      next.pairedMode = mode;
      if (mode === "columns") {
        const ids = next.yColumnIds.filter((id) =>
          table.columns.some((column) => column.id === id),
        );
        if (ids.length < 2) {
          next.yColumnIds = yColumns.slice(0, 2).map((column) => column.id);
        }
      } else {
        next.yColumnIds = next.yColumnIds.slice(0, 1);
        if (next.yColumnIds.length === 0 && yColumns[0] !== undefined) {
          next.yColumnIds = [yColumns[0].id];
        }
        next.groupColumnId =
          next.groupColumnId ??
          table.columns.find((column) => column.kind === "label")?.id ??
          null;
      }
    }
    onSpecChange(next);
  };

  const setPairedMode = (mode: PairedMode) => {
    const next: GraphSpec = { ...spec, pairedMode: mode };
    if (mode === "columns") {
      if (next.yColumnIds.length < 2) {
        next.yColumnIds = yColumns.slice(0, 2).map((column) => column.id);
      }
    } else {
      next.yColumnIds = next.yColumnIds.slice(0, 1);
      if (next.yColumnIds.length === 0 && yColumns[0] !== undefined) {
        next.yColumnIds = [yColumns[0].id];
      }
      next.groupColumnId =
        next.groupColumnId ??
        table.columns.find((column) => column.kind === "label")?.id ??
        null;
    }
    onSpecChange(next);
  };

  const setYColumnAt = (index: number, columnId: string | null) => {
    const ids = spec.yColumnIds.slice();
    if (columnId === null) {
      ids.splice(index, 1);
    } else {
      ids[index] = columnId;
    }
    onSpecChange({ ...spec, yColumnIds: ids });
  };

  const axisControls = (key: "xAxis" | "yAxis", label: string) => {
    const axis = style[key];
    return (
      <Section title={`${label} axis`}>
        <TextField
          label="Title"
          value={axis.title}
          placeholder="Auto"
          onChange={(value) => patchAxis(key, { title: value })}
        />
        <CheckField
          label="Automatic range"
          checked={axis.autoRange}
          onChange={(checked) => patchAxis(key, { autoRange: checked })}
        />
        <div className="style-row-2">
          <NumberField
            label="Min"
            value={axis.min}
            disabled={axis.autoRange}
            onChange={(value) => patchAxis(key, { min: value })}
          />
          <NumberField
            label="Max"
            value={axis.max}
            disabled={axis.autoRange}
            onChange={(value) => patchAxis(key, { max: value })}
          />
        </div>
        <SelectField
          label="Scale"
          value={axis.scale}
          options={AXIS_SCALE_OPTIONS}
          onChange={(value) => patchAxis(key, { scale: value })}
        />
        <NumberField
          label="Tick interval"
          value={axis.tickInterval}
          min={0}
          step={0.1}
          placeholder="Auto"
          title="Linear: data units. Log10: exponent step. Log2: powers of two."
          onChange={(value) => patchAxis(key, { tickInterval: value })}
        />
        <NumberField
          label="Tick font size"
          value={axis.tickFontSize}
          min={6}
          max={48}
          onChange={(value) =>
            patchAxis(key, { tickFontSize: value ?? axis.tickFontSize })
          }
        />
        <CheckField
          label="Minor ticks (log scales)"
          checked={axis.minorTicks}
          disabled={axis.scale === "linear"}
          onChange={(checked) => patchAxis(key, { minorTicks: checked })}
        />
        <CheckField
          label="Axis line"
          checked={axis.showLine}
          onChange={(checked) => patchAxis(key, { showLine: checked })}
        />
        <CheckField
          label="Gridlines"
          checked={axis.showGrid}
          onChange={(checked) => patchAxis(key, { showGrid: checked })}
        />
      </Section>
    );
  };

  const errorColumnSeries = ((): Column[] => {
    if (spec.graphType === "paired") {
      const ids =
        resolvePairedMode(spec) === "columns"
          ? spec.yColumnIds.slice(0, 2)
          : spec.yColumnIds.slice(0, 1);
      return ids
        .map((id) => table.columns.find((column) => column.id === id))
        .filter((column): column is Column => column !== undefined);
    }
    const selected = spec.yColumnIds
      .map((id) => table.columns.find((column) => column.id === id))
      .filter(
        (column): column is Column =>
          column !== undefined && column.kind !== "label",
      );
    if (selected.length > 0) {
      return selected;
    }
    return spec.graphType === "groupedBar" ? yColumns : [];
  })();

  const setErrorColumn = (seriesId: string, value: string) => {
    const next = { ...(style.errorBars.columnIds ?? {}) };
    if (value === ERROR_COLUMN_AUTO) {
      delete next[seriesId];
    } else if (value === ERROR_COLUMN_NONE) {
      next[seriesId] = "";
    } else {
      next[seriesId] = value;
    }
    const errorBars = { ...style.errorBars };
    if (Object.keys(next).length > 0) {
      errorBars.columnIds = next;
    } else {
      delete errorBars.columnIds;
    }
    patchStyle({ errorBars });
  };

  const errorColumnControls = errorColumnSeries.map((column) => {
    const overrides = style.errorBars.columnIds;
    const hasOverride =
      overrides !== undefined &&
      Object.prototype.hasOwnProperty.call(overrides, column.id);
    const override = hasOverride ? overrides[column.id] : undefined;
    const autoMatch = findErrorColumn(table, column.title);
    const selectValue = !hasOverride
      ? ERROR_COLUMN_AUTO
      : override === ""
        ? ERROR_COLUMN_NONE
        : override;
    const selectedColumn =
      hasOverride && override !== ""
        ? table.columns.find((candidate) => candidate.id === override)
        : undefined;
    const numericColumns = table.columns.filter(
      (candidate) =>
        candidate.id !== column.id &&
        candidate.kind !== "label" &&
        candidate.values.some(
          (value) => typeof value === "number" && Number.isFinite(value),
        ),
    );
    const selectedIsListed =
      hasOverride &&
      override !== "" &&
      numericColumns.some((candidate) => candidate.id === override);
    return (
      <label className="style-field" key={column.id}>
        <span className="style-field-label">{column.title}</span>
        <select
          aria-label={`Error column for ${column.title}`}
          value={selectValue}
          onChange={(event) => setErrorColumn(column.id, event.target.value)}
        >
          <option value={ERROR_COLUMN_AUTO}>
            Auto: {autoMatch?.title ?? "no match"}
          </option>
          <option value={ERROR_COLUMN_NONE}>None</option>
          {hasOverride && override !== "" && !selectedIsListed && (
            <option value={override}>
              {selectedColumn?.title ?? "Missing column"}
            </option>
          )}
          {numericColumns.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.title}
            </option>
          ))}
        </select>
        {!hasOverride && autoMatch === undefined && (
          <span className="field-hint">no error column matched</span>
        )}
        {hasOverride && override === "" && (
          <span className="field-hint">
            Error bars disabled for this series
          </span>
        )}
        {hasOverride && override !== "" && selectedColumn === undefined && (
          <span className="field-hint">Selected error column is missing</span>
        )}
      </label>
    );
  });

  const annotations = Array.isArray(spec.annotations) ? spec.annotations : [];

  const saveAnnotation = (annotation: GraphAnnotation) => {
    if (annotationEditor?.mode === "edit") {
      const next = annotations.slice();
      if (annotationEditor.index >= 0 && annotationEditor.index < next.length) {
        next[annotationEditor.index] = annotation;
      } else {
        next.push(annotation);
      }
      onSpecChange(withAnnotations(spec, next));
    } else {
      onSpecChange(withAnnotations(spec, [...annotations, annotation]));
    }
    setAnnotationEditor(null);
  };

  const removeAnnotation = (index: number) => {
    onSpecChange(
      withAnnotations(
        spec,
        annotations.filter((_, candidate) => candidate !== index),
      ),
    );
    setAnnotationEditor((current) =>
      current?.mode === "edit" && current.index === index ? null : current,
    );
  };

  return (
    <aside
      className={`style-panel ${className ?? ""}`.trim()}
      data-tour="style-panel"
    >
      <div className="style-panel-header">
        <h3>Graph style</h3>
        <button
          type="button"
          className="link-button"
          onClick={() => updateStyle(createDefaultGraphStyle())}
        >
          Reset
        </button>
      </div>

      <div className="style-template-actions">
        <button
          type="button"
          aria-expanded={templateFormOpen}
          onClick={() => {
            setTemplateFormOpen((current) => !current);
            setTemplateStatus("");
          }}
          title="Save this graph's style and annotations as a reusable template"
        >
          Save as template…
        </button>
      </div>
      {templateFormOpen && (
        <form
          className="style-template-form"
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
                setTemplateStatus("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {templateStatus !== "" && (
        <p className="style-hint" role="status">
          {templateStatus}
        </p>
      )}

      <Section title="Data" defaultOpen>
        <SelectField
          label="Graph type"
          value={spec.graphType}
          options={graphTypeOptions.map((type) => ({
            value: type,
            label: GRAPH_TYPE_LABELS[type],
          }))}
          onChange={changeGraphType}
        />
        <label className="style-field">
          <span className="style-field-label">Linked Results sheet</span>
          <select
            value={spec.linkedResultId ?? ""}
            onChange={(event) =>
              onSpecChange({
                ...spec,
                linkedResultId:
                  event.target.value === "" ? null : event.target.value,
              })
            }
          >
            <option value="">— none —</option>
            {results.map((sheet) => (
              <option key={sheet.id} value={sheet.id}>
                {sheet.title}
              </option>
            ))}
          </select>
        </label>
        {results.length === 0 && (
          <p className="style-hint">
            Run an analysis on this table to link error bars and significance
            brackets.
          </p>
        )}

        {spec.graphType === "groupedBar" && (
          <>
            <label className="style-field">
              <span className="style-field-label">Group (label) column</span>
              <select
                value={spec.groupColumnId ?? ""}
                onChange={(event) =>
                  onSpecChange({
                    ...spec,
                    groupColumnId:
                      event.target.value === "" ? null : event.target.value,
                  })
                }
              >
                <option value="">— choose —</option>
                {labelColumns.map((column) => (
                  <option key={column.id} value={column.id}>
                    {column.title}
                  </option>
                ))}
              </select>
            </label>
            <fieldset className="style-fieldset">
              <legend>Value columns (series)</legend>
              {yColumns.map((column) => (
                <CheckField
                  key={column.id}
                  label={column.title}
                  checked={spec.yColumnIds.includes(column.id)}
                  onChange={(checked) => {
                    const ids = checked
                      ? [...spec.yColumnIds, column.id]
                      : spec.yColumnIds.filter((id) => id !== column.id);
                    onSpecChange({ ...spec, yColumnIds: ids });
                  }}
                />
              ))}
            </fieldset>
          </>
        )}

        {spec.graphType === "paired" && (
          <>
            <SelectField
              label="Pairing"
              value={pairedMode}
              options={[
                { value: "columns", label: "Two Y columns" },
                { value: "label", label: "Two-level label column" },
              ]}
              onChange={setPairedMode}
            />
            {pairedMode === "columns" ? (
              <>
                <label className="style-field">
                  <span className="style-field-label">Before column</span>
                  <select
                    value={spec.yColumnIds[0] ?? ""}
                    onChange={(event) =>
                      setYColumnAt(
                        0,
                        event.target.value === "" ? null : event.target.value,
                      )
                    }
                  >
                    <option value="">— choose —</option>
                    {yColumns.map((column) => (
                      <option key={column.id} value={column.id}>
                        {column.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="style-field">
                  <span className="style-field-label">After column</span>
                  <select
                    value={spec.yColumnIds[1] ?? ""}
                    onChange={(event) =>
                      setYColumnAt(
                        1,
                        event.target.value === "" ? null : event.target.value,
                      )
                    }
                  >
                    <option value="">— choose —</option>
                    {yColumns.map((column) => (
                      <option key={column.id} value={column.id}>
                        {column.title}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <>
                <label className="style-field">
                  <span className="style-field-label">Value column</span>
                  <select
                    value={spec.yColumnIds[0] ?? ""}
                    onChange={(event) =>
                      setYColumnAt(
                        0,
                        event.target.value === "" ? null : event.target.value,
                      )
                    }
                  >
                    <option value="">— choose —</option>
                    {yColumns.map((column) => (
                      <option key={column.id} value={column.id}>
                        {column.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="style-field">
                  <span className="style-field-label">
                    Label column (two levels)
                  </span>
                  <select
                    value={spec.groupColumnId ?? ""}
                    onChange={(event) =>
                      onSpecChange({
                        ...spec,
                        groupColumnId:
                          event.target.value === "" ? null : event.target.value,
                      })
                    }
                  >
                    <option value="">— choose —</option>
                    {labelColumns.map((column) => (
                      <option key={column.id} value={column.id}>
                        {column.title}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </>
        )}
      </Section>

      {axisControls("xAxis", "X")}
      {axisControls("yAxis", "Y")}

      <Section title="Performance">
        <SelectField
          label="Render mode"
          value={renderMode}
          options={RENDER_MODE_OPTIONS}
          onChange={(value) => patchStyle({ renderMode: value })}
        />
        <p className="style-hint" title={WEBGL_EXPORT_TOOLTIP}>
          {pointCountLabel}
        </p>
        <p className="style-hint">
          Auto switches scatter and line graphs to WebGL above{" "}
          {WEBGL_POINT_THRESHOLD.toLocaleString("en-US")} points. WebGL export
          keeps the same font sizing; SVG export still works via Plotly.toImage.
        </p>
      </Section>

      <Section title="Fonts">
        <SelectField
          label="Font family"
          value={style.font.family}
          options={FONT_FAMILIES.map((family) => ({
            value: family.id,
            label: family.label,
          }))}
          onChange={(value) =>
            patchStyle({ font: { ...style.font, family: value } })
          }
        />
        <NumberField
          label="Base size"
          value={style.font.baseSize}
          min={6}
          max={48}
          onChange={(value) =>
            patchStyle({
              font: { ...style.font, baseSize: value ?? style.font.baseSize },
            })
          }
        />
        <NumberField
          label="Title size"
          value={style.font.titleSize}
          min={8}
          max={72}
          onChange={(value) =>
            patchStyle({
              font: { ...style.font, titleSize: value ?? style.font.titleSize },
            })
          }
        />
      </Section>

      <Section title="Series">
        <SelectField
          label="Color palette"
          value={style.series.palette}
          options={PALETTE_OPTIONS}
          onChange={(value) =>
            patchStyle({ series: { ...style.series, palette: value } })
          }
        />
        <div
          className="palette-preview"
          aria-hidden="true"
          title={PALETTE_OPTIONS.find(
            (option) => option.value === style.series.palette,
          )?.label}
        >
          {PALETTES[style.series.palette].map((color) => (
            <span key={color} style={{ background: color }} />
          ))}
        </div>
        <NumberField
          label="Marker size"
          value={style.series.markerSize}
          min={1}
          max={40}
          onChange={(value) =>
            patchStyle({
              series: {
                ...style.series,
                markerSize: value ?? style.series.markerSize,
              },
            })
          }
        />
        <NumberField
          label="Marker opacity"
          value={style.series.markerOpacity}
          min={0}
          max={1}
          step={0.05}
          onChange={(value) =>
            patchStyle({
              series: {
                ...style.series,
                markerOpacity: value ?? style.series.markerOpacity,
              },
            })
          }
        />
        <NumberField
          label="Line width"
          value={style.series.lineWidth}
          min={0.5}
          max={12}
          step={0.5}
          onChange={(value) =>
            patchStyle({
              series: {
                ...style.series,
                lineWidth: value ?? style.series.lineWidth,
              },
            })
          }
        />
        <NumberField
          label="Bar gap"
          value={style.series.barGap}
          min={0}
          max={0.95}
          step={0.05}
          onChange={(value) =>
            patchStyle({
              series: {
                ...style.series,
                barGap: value ?? style.series.barGap,
              },
            })
          }
        />
        {(spec.graphType === "bar" ||
          spec.graphType === "box" ||
          spec.graphType === "violin") && (
          <CheckField
            label={
              spec.graphType === "bar"
                ? "Show points over bars"
                : "Show data points (jittered)"
            }
            checked={style.showPoints === true}
            onChange={(checked) => patchStyle({ showPoints: checked })}
          />
        )}
        {axisSeries.length > 0 && (
          <fieldset className="style-fieldset">
            <legend>Y axis</legend>
            {axisSeries.map((column) => (
              <SelectField
                key={column.id}
                label={column.title}
                value={secondaryIds.has(column.id) ? "right" : "left"}
                options={AXIS_SIDE_OPTIONS}
                onChange={(axis) => setSeriesAxis(column.id, axis)}
              />
            ))}
          </fieldset>
        )}
        {hasRightAxis && (
          <>
            <TextField
              label="Right axis title"
              value={style.secondaryAxis?.title ?? ""}
              placeholder="Auto"
              onChange={(title) => patchSecondaryAxis({ title })}
            />
            <CheckField
              label="Right axis log scale"
              checked={style.secondaryAxis?.log === true}
              onChange={(log) => patchSecondaryAxis({ log })}
            />
            <div className="style-row-2">
              <NumberField
                label="Right min"
                value={style.secondaryAxis?.range?.min ?? null}
                onChange={(min) =>
                  patchSecondaryAxis({
                    range: {
                      ...style.secondaryAxis?.range,
                      min: min ?? undefined,
                    },
                  })
                }
              />
              <NumberField
                label="Right max"
                value={style.secondaryAxis?.range?.max ?? null}
                onChange={(max) =>
                  patchSecondaryAxis({
                    range: {
                      ...style.secondaryAxis?.range,
                      max: max ?? undefined,
                    },
                  })
                }
              />
            </div>
          </>
        )}
      </Section>

      <Section title="Error bars">
        <SelectField
          label="Source"
          value={errorSource}
          options={errorSourceOptions}
          onChange={changeErrorSource}
        />
        {errorSource === "replicates" && (
          <>
            <SelectField
              label="Statistic"
              value={yError === "none" ? "sem" : yError}
              options={ERROR_MODE_OPTIONS}
              onChange={(value) => onSpecChange(withYError(spec, value))}
            />
            <p className="style-hint">
              Groups replicate Y values at each identical X. Side-by-side Y
              columns are treated as replicates when each has one value per X.
              Points with fewer than two replicates get no bar.
            </p>
          </>
        )}
        {errorSource === "results" && (
          <>
            <SelectField
              label="Statistic"
              value={style.errorBars.mode}
              options={ERROR_MODE_OPTIONS}
              onChange={(value) =>
                patchStyle({ errorBars: { ...style.errorBars, mode: value } })
              }
            />
            <p className="style-hint">
              Uses the linked Results sheet's groupStats (mean, SD, SEM or CI).
            </p>
          </>
        )}
        {errorSource === "column" && (
          <>
            <p className="style-hint">
              Auto matches "&lt;series&gt; SD", "SD &lt;series&gt;" or a single
              SD column by title. Choose a column per series to override the
              match, or None to suppress the bracket.
            </p>
            {errorColumnControls.length > 0 ? (
              errorColumnControls
            ) : (
              <p className="style-hint">No value series selected.</p>
            )}
          </>
        )}
      </Section>

      <Section title="Legend">
        <CheckField
          label="Show legend"
          checked={style.legend.show}
          onChange={(checked) =>
            patchStyle({ legend: { ...style.legend, show: checked } })
          }
        />
        <TextField
          label="Legend title"
          value={style.legend.title ?? ""}
          placeholder="None"
          onChange={(value) =>
            patchStyle({ legend: { ...style.legend, title: value } })
          }
        />
        <SelectField
          label="Position"
          value={style.legend.position}
          options={LEGEND_POSITION_OPTIONS}
          onChange={(value) =>
            patchStyle({ legend: { ...style.legend, position: value } })
          }
        />
        <NumberField
          label="Font size"
          value={style.legend.fontSize}
          min={6}
          max={48}
          onChange={(value) =>
            patchStyle({
              legend: {
                ...style.legend,
                fontSize: value ?? style.legend.fontSize,
              },
            })
          }
        />
      </Section>

      <Section title="Title">
        <CheckField
          label="Show title"
          checked={style.title.show}
          onChange={(checked) =>
            patchStyle({ title: { ...style.title, show: checked } })
          }
        />
        <TextField
          label="Title override"
          value={style.title.text}
          placeholder="Sheet title"
          onChange={(value) =>
            patchStyle({ title: { ...style.title, text: value } })
          }
        />
        <TextField
          label="Subtitle"
          value={style.title.subtitle}
          placeholder="Optional"
          onChange={(value) =>
            patchStyle({ title: { ...style.title, subtitle: value } })
          }
        />
      </Section>

      <Section title="Background">
        <SelectField
          label="Background"
          value={style.background}
          options={BACKGROUND_OPTIONS}
          onChange={(value) => patchStyle({ background: value })}
        />
      </Section>

      <Section title="Significance brackets">
        <CheckField
          label="Show brackets"
          checked={style.significance.show}
          onChange={(checked) =>
            patchStyle({
              significance: { ...style.significance, show: checked },
            })
          }
        />
        <CheckField
          label={'Label non-significant as "ns"'}
          checked={style.significance.showNs}
          onChange={(checked) =>
            patchStyle({
              significance: { ...style.significance, showNs: checked },
            })
          }
        />
        <p className="style-hint">
          Uses pairwise comparisons from the linked Results sheet (Tukey rows,
          t-test pairs, or a t-test matrix). * p&lt;0.05, ** p&lt;0.01, ***
          p&lt;0.001.
        </p>
      </Section>

      <Section title="Annotations">
        {annotations.length === 0 ? (
          <p className="style-hint">
            Add text labels, lines, arrows, or rectangles. You can also place
            one by clicking on the graph.
          </p>
        ) : (
          <ul className="style-match-list">
            {annotations.map((annotation, index) => (
              <li key={`${annotation.kind}-${index}`}>
                <span title={annotationSummary(annotation, index)}>
                  {annotationSummary(annotation, index)}
                </span>{" "}
                <button
                  type="button"
                  className="link-button"
                  onClick={() =>
                    setAnnotationEditor({ mode: "edit", index })
                  }
                >
                  Edit
                </button>{" "}
                <button
                  type="button"
                  className="link-button"
                  onClick={() => removeAnnotation(index)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        {annotationEditor === null ? (
          <button
            type="button"
            onClick={() => setAnnotationEditor({ mode: "new" })}
          >
            Add annotation
          </button>
        ) : (
          <AnnotationForm
            key={
              annotationEditor.mode === "edit"
                ? `edit-${annotationEditor.index}`
                : "new"
            }
            initial={
              annotationEditor.mode === "edit"
                ? (annotations[annotationEditor.index] ?? {
                    kind: "text",
                    x: 0,
                    y: 0,
                    text: "Note",
                    axis: "xy",
                  })
                : {
                    kind: "text",
                    x: 0,
                    y: 0,
                    text: "Note",
                    axis: "xy",
                  }
            }
            submitLabel={
              annotationEditor.mode === "edit" ? "Save annotation" : "Add"
            }
            onSubmit={saveAnnotation}
            onCancel={() => setAnnotationEditor(null)}
          />
        )}
      </Section>
    </aside>
  );
}