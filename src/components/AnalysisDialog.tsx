import { useMemo, useState } from "react";
import {
  DEFAULT_OPTIONS,
  EMPTY_SELECTION,
  METHODS,
  buildAnalysisRequest,
  methodById,
  type AnalysisOptions,
  type AnalysisRequest,
  type AnalysisSelection,
  type MethodDef,
} from "../lib/analysis";
import { createId, type SheetData, type SheetResults } from "../lib/model";
import { errorMessage, rInvoke } from "../lib/tauri";
import { ColumnChecklist, ColumnSelect } from "./ColumnPicker";
import { Modal } from "./Modal";

interface AnalysisDialogProps {
  table: SheetData;
  onClose: () => void;
  onCreated: (sheet: SheetResults, warnings: string[]) => void;
}

function initialSelection(
  def: MethodDef,
  table: SheetData,
): AnalysisSelection {
  const xColumn = table.columns.find((column) => column.kind === "x");
  const labelColumns = table.columns.filter(
    (column) => column.kind === "label",
  );
  const labelColumn = labelColumns[0];
  const yColumns = table.columns.filter((column) => column.kind === "y");
  const first = yColumns[0] ?? table.columns[0];
  const second = yColumns[1] ?? table.columns[1];

  switch (def.mode) {
    case "one":
      return { ...EMPTY_SELECTION, primary: first?.id ?? null };
    case "two": {
      if (
        def.id === "contingency" ||
        def.id === "fisherRxC" ||
        def.id === "mcnemar"
      ) {
        return {
          ...EMPTY_SELECTION,
          primary: (labelColumns[0] ?? first)?.id ?? null,
          secondary: (labelColumns[1] ?? second)?.id ?? null,
        };
      }
      if (def.id === "logistic") {
        return {
          ...EMPTY_SELECTION,
          primary: (yColumns[0] ?? first)?.id ?? null,
          secondary: (xColumn ?? second)?.id ?? null,
        };
      }
      if (def.id === "routOutlier") {
        return {
          ...EMPTY_SELECTION,
          primary: (yColumns[0] ?? first)?.id ?? null,
          secondary: null,
        };
      }
      const primary =
        def.id === "linreg" || def.id === "correlate" || def.id === "nlreg"
          ? (xColumn ?? first)
          : first;
      return {
        ...EMPTY_SELECTION,
        primary: primary?.id ?? null,
        secondary: second?.id ?? null,
      };
    }
    case "three": {
      if (def.id === "ancova") {
        return {
          ...EMPTY_SELECTION,
          primary: (yColumns[0] ?? first)?.id ?? null,
          secondary: (xColumn ?? second)?.id ?? null,
          tertiary: labelColumn?.id ?? null,
        };
      }
      if (def.id === "mixedModel") {
        return {
          ...EMPTY_SELECTION,
          primary: (yColumns[0] ?? first)?.id ?? null,
          secondary: (labelColumns[0] ?? first)?.id ?? null,
          subject: (labelColumns[1] ?? labelColumns[0] ?? second)?.id ?? null,
        };
      }
      if (def.id === "partialCorr") {
        const values = yColumns.length >= 3 ? yColumns : table.columns;
        return {
          ...EMPTY_SELECTION,
          primary: (values[0] ?? first)?.id ?? null,
          secondary: (values[1] ?? second)?.id ?? null,
          tertiary: (values[2] ?? table.columns[2])?.id ?? null,
        };
      }
      return {
        ...EMPTY_SELECTION,
        primary: (yColumns[0] ?? first)?.id ?? null,
        secondary: (labelColumns[0] ?? first)?.id ?? null,
        tertiary: (labelColumns[1] ?? second)?.id ?? null,
      };
    }
    case "many":
      return {
        ...EMPTY_SELECTION,
        many: yColumns.map((column) => column.id),
      };
    case "survival":
      return {
        ...EMPTY_SELECTION,
        time: (xColumn ?? first)?.id ?? null,
        status: (yColumns[0] ?? second)?.id ?? null,
        group: labelColumn?.id ?? null,
        many: [],
      };
    case "repeated":
      return {
        ...EMPTY_SELECTION,
        many: yColumns.map((column) => column.id),
        subject: labelColumn?.id ?? null,
      };
  }
}

export function AnalysisDialog({
  table,
  onClose,
  onCreated,
}: AnalysisDialogProps) {
  const [methodId, setMethodId] = useState<string>("describe");
  const def = methodById(methodId) ?? METHODS[0];
  const [selection, setSelection] = useState<AnalysisSelection>(() =>
    initialSelection(def, table),
  );
  const [options, setOptions] = useState<AnalysisOptions>(DEFAULT_OPTIONS);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const columns = table.columns;

  const groupedMethods = useMemo(() => {
    const groups = new Map<string, MethodDef[]>();
    for (const method of METHODS) {
      const existing = groups.get(method.category) ?? [];
      existing.push(method);
      groups.set(method.category, existing);
    }
    return Array.from(groups.entries());
  }, []);

  const changeMethod = (nextId: string) => {
    setMethodId(nextId);
    const nextDef = methodById(nextId);
    if (nextDef !== undefined) {
      setSelection(initialSelection(nextDef, table));
    }
    setError(null);
  };

  const run = async () => {
    setError(null);
    let request: AnalysisRequest;
    try {
      request = buildAnalysisRequest(def, table, selection, options);
    } catch (caught) {
      setError(errorMessage(caught));
      return;
    }
    setRunning(true);
    try {
      const output = await rInvoke<unknown>(request.method, request.params);
      const sheet: SheetResults = {
        type: "Results",
        id: createId(),
        title: `${def.label} of ${table.title}`,
        analysis: {
          method: request.method,
          tableId: table.id,
          params: request.params,
        },
        output,
      };
      onCreated(sheet, request.warnings);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal title={`Analysis — ${table.title}`} onClose={onClose} width={560}>
      <div className="form-grid">
        <label className="field">
          <span className="field-label">Method</span>
          <select
            value={methodId}
            onChange={(event) => changeMethod(event.target.value)}
          >
            {groupedMethods.map(([category, methods]) => (
              <optgroup key={category} label={category}>
                {methods.map((method) => (
                  <option key={method.id} value={method.id}>
                    {method.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>

        <p className="method-description">{def.description}</p>

        {def.mode === "one" && (
          <ColumnSelect
            label={def.roleLabels[0]}
            columns={columns}
            value={selection.primary}
            onChange={(primary) => setSelection({ ...selection, primary })}
          />
        )}

        {def.mode === "two" && (
          <>
            <ColumnSelect
              label={def.roleLabels[0]}
              columns={columns}
              value={selection.primary}
              onChange={(primary) => setSelection({ ...selection, primary })}
            />
            <ColumnSelect
              label={def.roleLabels[1]}
              columns={columns}
              value={selection.secondary}
              onChange={(secondary) =>
                setSelection({ ...selection, secondary })
              }
              allowNone={def.id === "routOutlier"}
            />
          </>
        )}

        {def.mode === "three" && (
          <>
            <ColumnSelect
              label={def.roleLabels[0]}
              columns={columns}
              value={selection.primary}
              onChange={(primary) => setSelection({ ...selection, primary })}
            />
            <ColumnSelect
              label={def.roleLabels[1]}
              columns={columns}
              value={selection.secondary}
              onChange={(secondary) =>
                setSelection({ ...selection, secondary })
              }
            />
            {def.id === "mixedModel" ? (
              <ColumnSelect
                label={def.roleLabels[2]}
                columns={columns}
                value={selection.subject ?? null}
                onChange={(subject) =>
                  setSelection({ ...selection, subject })
                }
              />
            ) : (
              <ColumnSelect
                label={def.roleLabels[2]}
                columns={columns}
                value={selection.tertiary ?? null}
                onChange={(tertiary) =>
                  setSelection({ ...selection, tertiary })
                }
                allowNone={def.id === "ancova"}
              />
            )}
          </>
        )}

        {def.mode === "many" && (
          <ColumnChecklist
            label={def.roleLabels[0]}
            columns={columns}
            selected={selection.many}
            onChange={(many) => setSelection({ ...selection, many })}
          />
        )}

        {def.mode === "repeated" && (
          <>
            <ColumnChecklist
              label={def.roleLabels[0]}
              columns={columns}
              selected={selection.many}
              onChange={(many) => setSelection({ ...selection, many })}
            />
            <ColumnSelect
              label={def.roleLabels[1]}
              columns={columns}
              value={selection.subject ?? null}
              onChange={(subject) => setSelection({ ...selection, subject })}
            />
          </>
        )}

        {def.mode === "survival" && (
          <>
            <ColumnSelect
              label={def.roleLabels[0]}
              columns={columns}
              value={selection.time}
              onChange={(time) => setSelection({ ...selection, time })}
            />
            <ColumnSelect
              label={def.roleLabels[1]}
              columns={columns}
              value={selection.status}
              onChange={(status) => setSelection({ ...selection, status })}
            />
            <ColumnSelect
              label={def.roleLabels[2]}
              columns={columns}
              value={selection.group}
              onChange={(group) => setSelection({ ...selection, group })}
              allowNone
            />
            {def.id === "cox" && (
              <ColumnChecklist
                label={def.roleLabels[3]}
                columns={columns.filter((column) => column.kind !== "label")}
                selected={selection.many}
                onChange={(many) => setSelection({ ...selection, many })}
              />
            )}
          </>
        )}

        <div className="parameter-grid">
          {def.supportsNlregModel && (
            <label className="field">
              <span className="field-label">Model</span>
              <select
                value={options.nlregModelExtended ?? options.nlregModel}
                onChange={(event) => {
                  const model = event.target
                    .value as NonNullable<
                    AnalysisOptions["nlregModelExtended"]
                  >;
                  if (
                    model === "quadratic" ||
                    model === "gaussian" ||
                    model === "twoPhaseDecay"
                  ) {
                    setOptions({
                      ...options,
                      nlregModelExtended: model,
                    });
                  } else {
                    setOptions({
                      ...options,
                      nlregModel: model,
                      nlregModelExtended: undefined,
                    });
                  }
                }}
              >
                <option value="fourPL">Four-parameter logistic (4PL)</option>
                <option value="exponentialDecay">Exponential decay</option>
                <option value="oneSiteBinding">One-site binding</option>
                <option value="quadratic">Quadratic</option>
                <option value="gaussian">Gaussian</option>
                <option value="twoPhaseDecay">Two-phase decay</option>
              </select>
            </label>
          )}
          {def.supportsCiWidth && (
            <label className="field">
              <span className="field-label">Confidence level (%)</span>
              <input
                type="number"
                min={50}
                max={99.9}
                step={0.1}
                value={options.ciWidth}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    ciWidth: Number(event.target.value),
                  })
                }
              />
            </label>
          )}
          {def.supportsTails && (
            <label className="field">
              <span className="field-label">Tails</span>
              <select
                value={options.tails}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    tails: Number(event.target.value),
                  })
                }
              >
                <option value={2}>Two-sided</option>
                <option value={1}>One-sided</option>
              </select>
            </label>
          )}
          {def.supportsMu && (
            <label className="field">
              <span className="field-label">Hypothesized value (μ)</span>
              <input
                type="number"
                step="any"
                value={options.mu}
                onChange={(event) =>
                  setOptions({ ...options, mu: Number(event.target.value) })
                }
              />
            </label>
          )}
          {def.supportsCorrelationMethod && (
            <label className="field">
              <span className="field-label">Method</span>
              <select
                value={options.correlationMethod}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    correlationMethod:
                      event.target.value === "spearman"
                        ? "spearman"
                        : "pearson",
                  })
                }
              >
                <option value="pearson">Pearson</option>
                <option value="spearman">Spearman</option>
              </select>
            </label>
          )}
          {def.supportsPAdj && (
            <label className="field">
              <span className="field-label">p-value adjustment</span>
              <select
                value={options.pAdj ?? "default"}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    pAdj: event.target
                      .value as AnalysisOptions["pAdj"],
                  })
                }
              >
                <option value="default">Method default</option>
                {def.id !== "ttestMatrix" && (
                  <option value="tukey">Tukey</option>
                )}
                <option value="bh">Benjamini–Hochberg (FDR)</option>
                <option value="holm">Holm</option>
                <option value="bonferroni">Bonferroni</option>
                <option value="none">None</option>
              </select>
            </label>
          )}
          {def.supportsQ && (
            <label className="field">
              <span className="field-label">ROUT Q (FDR)</span>
              <input
                type="number"
                min={0.001}
                max={0.49}
                step={0.001}
                value={options.q ?? 0.01}
                onChange={(event) =>
                  setOptions({ ...options, q: Number(event.target.value) })
                }
              />
            </label>
          )}
          {def.supportsExact && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={options.exact === true}
                onChange={(event) =>
                  setOptions({ ...options, exact: event.target.checked })
                }
              />
              <span>
                {def.id === "mcnemar"
                  ? "Use exact binomial test"
                  : def.id.startsWith("ttest")
                    ? "Also report exact Wilcoxon companion"
                    : "Use exact p-value when available"}
              </span>
            </label>
          )}
          {def.supportsInteraction && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={options.interaction === true}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    interaction: event.target.checked,
                  })
                }
              />
              <span>Include covariate × group interaction</span>
            </label>
          )}
          {def.supportsWelch && (
            <label className="checkbox-row welch-row">
              <input
                type="checkbox"
                checked={options.welch}
                onChange={(event) =>
                  setOptions({ ...options, welch: event.target.checked })
                }
              />
              <span>Welch correction (unequal variances)</span>
            </label>
          )}
        </div>

        {error !== null && (
          <div className="error-banner" role="alert">
            <strong>Analysis failed</strong>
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
              void run();
            }}
            disabled={running}
          >
            {running ? "Running…" : "Run analysis"}
          </button>
        </footer>
      </div>
    </Modal>
  );
}