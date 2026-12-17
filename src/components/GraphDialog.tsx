import { useMemo, useState } from "react";
import {
  DEFAULT_OPTIONS,
  buildAnalysisRequest,
  methodById,
  type AnalysisRequest,
} from "../lib/analysis";
import {
  GRAPH_TYPE_LABELS,
  createEmptyGraphSpec,
  createId,
  type GraphSpec,
  type GraphType,
  type SheetData,
  type SheetGraph,
  type SheetResults,
} from "../lib/model";
import { errorMessage, rInvoke } from "../lib/tauri";
import {
  applyTemplate,
  listTemplates,
  type GraphTemplate,
} from "../lib/templates";
import { ColumnChecklist, ColumnSelect } from "./ColumnPicker";
import { Modal } from "./Modal";

interface GraphDialogProps {
  table: SheetData;
  results: SheetResults[];
  onClose: () => void;
  onCreated: (sheet: SheetGraph) => void;
}

const GRAPH_TYPES: GraphType[] = [
  "scatter",
  "line",
  "bar",
  "box",
  "violin",
  "survival",
];

function defaultGraphType(table: SheetData): GraphType {
  switch (table.tableKind) {
    case "xy":
      return "scatter";
    case "column":
      return "bar";
    case "multiVariable":
      return "box";
  }
}

export function GraphDialog({
  table,
  results,
  onClose,
  onCreated,
}: GraphDialogProps) {
  const xColumn = table.columns.find((column) => column.kind === "x");
  const labelColumn = table.columns.find((column) => column.kind === "label");
  const yColumns = table.columns.filter((column) => column.kind === "y");
  const first = yColumns[0] ?? table.columns[0];
  const second = yColumns[1] ?? table.columns[1];

  const [graphType, setGraphType] = useState<GraphType>(() =>
    defaultGraphType(table),
  );
  const [xColumnId, setXColumnId] = useState<string | null>(
    (xColumn ?? first)?.id ?? null,
  );
  const [yColumnIds, setYColumnIds] = useState<string[]>(
    yColumns.map((column) => column.id),
  );
  const [timeColumnId, setTimeColumnId] = useState<string | null>(
    (xColumn ?? first)?.id ?? null,
  );
  const [statusColumnId, setStatusColumnId] = useState<string | null>(
    (yColumns[0] ?? second)?.id ?? null,
  );
  const [groupColumnId, setGroupColumnId] = useState<string | null>(
    labelColumn?.id ?? null,
  );
  const [linkedResultId, setLinkedResultId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [templates] = useState<GraphTemplate[]>(() => listTemplates());
  const [startTemplateId, setStartTemplateId] = useState("");
  const startTemplate =
    templates.find((template) => template.id === startTemplateId) ?? null;
  const graphTypeOptions = GRAPH_TYPES.includes(graphType)
    ? GRAPH_TYPES
    : [...GRAPH_TYPES, graphType];

  const anovaResults = useMemo(
    () =>
      results.filter(
        (sheet) =>
          sheet.analysis.tableId === table.id &&
          sheet.analysis.method === "anovaOne",
      ),
    [results, table.id],
  );

  const create = async () => {
    setError(null);
    let spec: GraphSpec = {
      ...createEmptyGraphSpec(graphType),
      xColumnId,
      yColumnIds,
      timeColumnId,
      statusColumnId,
      groupColumnId,
      linkedResultId,
    };

    if (graphType === "scatter" || graphType === "line") {
      if (xColumnId === null) {
        setError("Choose an X column.");
        return;
      }
      if (yColumnIds.length === 0) {
        setError("Choose at least one Y column.");
        return;
      }
    } else if (
      graphType === "bar" ||
      graphType === "box" ||
      graphType === "violin"
    ) {
      if (yColumnIds.length === 0) {
        setError("Choose at least one value column.");
        return;
      }
    } else if (graphType === "survival") {
      const survivalDef = methodById("survival");
      if (survivalDef === undefined) {
        setError("Survival analysis is unavailable.");
        return;
      }
      let request: AnalysisRequest;
      try {
        request = buildAnalysisRequest(
          survivalDef,
          table,
          {
            primary: null,
            secondary: null,
            many: [],
            time: timeColumnId,
            status: statusColumnId,
            group: groupColumnId,
          },
          DEFAULT_OPTIONS,
        );
      } catch (caught) {
        setError(errorMessage(caught));
        return;
      }
      setRunning(true);
      try {
        spec.survival = await rInvoke<unknown>(
          request.method,
          request.params,
        );
      } catch (caught) {
        setError(errorMessage(caught));
        setRunning(false);
        return;
      }
      setRunning(false);
    }

    if (startTemplate !== null) {
      // Copy the template's presentation and annotations, then keep the
      // graph type the user settled on (they may have changed it after
      // choosing "Start from").
      spec = { ...applyTemplate(spec, startTemplate), graphType };
    }

    onCreated({
      type: "Graph",
      id: createId(),
      title: `${GRAPH_TYPE_LABELS[graphType]} of ${table.title}`,
      tableId: table.id,
      spec,
    });
  };

  return (
    <Modal title={`New graph — ${table.title}`} onClose={onClose} width={560}>
      <div className="form-grid">
        <label className="field" data-tour="start-from">
          <span className="field-label">Start from</span>
          <select
            value={startTemplateId}
            onChange={(event) => {
              const id = event.target.value;
              setStartTemplateId(id);
              const template = templates.find(
                (candidate) => candidate.id === id,
              );
              if (template !== undefined) {
                setGraphType(template.graphType);
              }
            }}
          >
            <option value="">Blank</option>
            {templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name} · {GRAPH_TYPE_LABELS[template.graphType]}
              </option>
            ))}
          </select>
          <span className="field-hint">
            {startTemplate === null
              ? "Optionally reuse a saved graph's style and annotations."
              : `Copies “${startTemplate.name}” presentation; columns still come from this table.`}
          </span>
        </label>

        <label className="field">
          <span className="field-label">Graph type</span>
          <select
            value={graphType}
            onChange={(event) => setGraphType(event.target.value as GraphType)}
          >
            {graphTypeOptions.map((type) => (
              <option key={type} value={type}>
                {GRAPH_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>

        {(graphType === "scatter" || graphType === "line") && (
          <>
            <ColumnSelect
              label="X axis"
              columns={table.columns}
              value={xColumnId}
              onChange={setXColumnId}
            />
            <ColumnChecklist
              label="Y columns"
              columns={table.columns}
              selected={yColumnIds}
              onChange={setYColumnIds}
            />
          </>
        )}

        {(graphType === "bar" ||
          graphType === "box" ||
          graphType === "violin") && (
          <ColumnChecklist
            label="Value columns (one series per column)"
            columns={table.columns}
            selected={yColumnIds}
            onChange={setYColumnIds}
          />
        )}

        {graphType === "bar" && (
          <label className="field">
            <span className="field-label">Error bars from ANOVA result</span>
            <select
              value={linkedResultId ?? ""}
              onChange={(event) =>
                setLinkedResultId(
                  event.target.value === "" ? null : event.target.value,
                )
              }
            >
              <option value="">— none —</option>
              {anovaResults.map((sheet) => (
                <option key={sheet.id} value={sheet.id}>
                  {sheet.title}
                </option>
              ))}
            </select>
            <span className="field-hint">
              {anovaResults.length === 0
                ? "Run a one-way ANOVA on this table first to add error bars."
                : "Uses group means and SEM/SD from the selected result."}
            </span>
          </label>
        )}

        {graphType === "survival" && (
          <>
            <ColumnSelect
              label="Time"
              columns={table.columns}
              value={timeColumnId}
              onChange={setTimeColumnId}
            />
            <ColumnSelect
              label="Status (1 = event, 0 = censored)"
              columns={table.columns}
              value={statusColumnId}
              onChange={setStatusColumnId}
            />
            <ColumnSelect
              label="Group (optional)"
              columns={table.columns}
              value={groupColumnId}
              onChange={setGroupColumnId}
              allowNone
            />
          </>
        )}

        {error !== null && (
          <div className="error-banner" role="alert">
            <strong>Could not create graph</strong>
            <p>{error}</p>
          </div>
        )}

        <footer className="modal-footer">
          <button type="button" onClick={onClose} disabled={running}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              void create();
            }}
            disabled={running}
          >
            {running ? "Computing…" : "Create graph"}
          </button>
        </footer>
      </div>
    </Modal>
  );
}