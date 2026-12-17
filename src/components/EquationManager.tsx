import { useMemo, useState } from "react";
import {
  buildCustomFitParams,
  customEquationParameterNames,
} from "../lib/analysis";
import { createId, type EquationDef } from "../lib/model";
import { errorMessage, rInvoke } from "../lib/tauri";
import { Modal } from "./Modal";

interface EquationManagerProps {
  equations: EquationDef[];
  onSave: (def: EquationDef) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

interface CustomFitParameter {
  name: string;
  estimate: number;
  se: number;
  ciLow: number;
  ciHigh: number;
}

interface CustomFitResult {
  equation?: string;
  params?: CustomFitParameter[];
  r2?: number;
  converged?: boolean;
  iterations?: number | null;
}

interface Draft {
  id: string | null;
  name: string;
  equation: string;
}

const NEW_DRAFT: Draft = {
  id: null,
  name: "",
  equation: "Vmax * x / (Km + x)",
};

const DEFAULT_TEST_X = "0, 0.1, 0.3, 1, 3, 10";
const DEFAULT_TEST_Y = "0.2, 1.1, 3.4, 7.8, 12.1, 15.3";

function formatCreated(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function parseNumberList(text: string, label: string): number[] {
  const trimmed = text.trim();
  if (trimmed === "") {
    throw new Error(`${label} needs at least three numeric values.`);
  }
  const parts = trimmed.split(/[\s,;]+/).filter((part) => part !== "");
  const values = parts.map((part) => Number(part));
  if (values.some((value) => !Number.isFinite(value))) {
    throw new Error(`${label} must contain only finite numbers.`);
  }
  return values;
}

function formatNumber(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? String(Number(value.toPrecision(8)))
    : "—";
}

/**
 * Project-level custom nonlinear-equation library. Saving is delegated to the
 * App's history-tracked reducer; Test fit calls the R `customFit` method
 * directly with user-provided sample data.
 */
export function EquationManager({
  equations,
  onSave,
  onDelete,
  onClose,
}: EquationManagerProps) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState("");
  const [testX, setTestX] = useState(DEFAULT_TEST_X);
  const [testY, setTestY] = useState(DEFAULT_TEST_Y);
  const [testStarts, setTestStarts] = useState<Record<string, string>>({});
  const [testRunning, setTestRunning] = useState(false);
  const [testError, setTestError] = useState("");
  const [testResult, setTestResult] = useState<CustomFitResult | null>(null);
  const [status, setStatus] = useState("");

  const draftParameters = useMemo(() => {
    if (draft === null || draft.equation.trim() === "") {
      return { names: [] as string[], error: "" };
    }
    try {
      return { names: customEquationParameterNames(draft.equation), error: "" };
    } catch (error: unknown) {
      return {
        names: [] as string[],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [draft]);

  const startNew = () => {
    setDraft({ ...NEW_DRAFT });
    setFormError("");
    setTestError("");
    setTestResult(null);
    setTestStarts({});
    setStatus("");
  };

  const startEdit = (def: EquationDef) => {
    setDraft({ id: def.id, name: def.name, equation: def.equation });
    setFormError("");
    setTestError("");
    setTestResult(null);
    setTestStarts({});
    setStatus("");
  };

  const save = () => {
    if (draft === null) {
      return;
    }
    const name = draft.name.trim();
    if (name === "") {
      setFormError("Give this equation a name.");
      return;
    }
    try {
      customEquationParameterNames(draft.equation);
    } catch (error: unknown) {
      setFormError(errorMessage(error));
      return;
    }
    const existing = equations.find((entry) => entry.id === draft.id);
    const def: EquationDef = {
      id: draft.id ?? createId(),
      name,
      equation: draft.equation.trim(),
      // Preserve the original creation timestamp across edits.
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    };
    onSave(def);
    setStatus(`Saved “${name}”.`);
    setFormError("");
    setDraft(null);
    setTestResult(null);
    setTestError("");
  };

  const remove = (def: EquationDef) => {
    if (!window.confirm(`Delete equation “${def.name}”?`)) {
      return;
    }
    onDelete(def.id);
    if (draft?.id === def.id) {
      setDraft(null);
      setTestResult(null);
    }
    setStatus(`Deleted “${def.name}”.`);
  };

  const runTest = async () => {
    if (draft === null) {
      return;
    }
    setTestError("");
    setTestResult(null);
    let params;
    try {
      const x = parseNumberList(testX, "Test X");
      const y = parseNumberList(testY, "Test Y");
      const names = customEquationParameterNames(draft.equation);
      const starts: Record<string, number> = {};
      for (const name of names) {
        const raw = testStarts[name];
        if (raw === undefined || raw.trim() === "") {
          continue;
        }
        const value = Number(raw);
        if (!Number.isFinite(value)) {
          throw new Error(`Start for '${name}' must be one finite number.`);
        }
        starts[name] = value;
      }
      params = buildCustomFitParams(x, y, draft.equation, starts, 95);
    } catch (error: unknown) {
      setTestError(errorMessage(error));
      return;
    }
    setTestRunning(true);
    try {
      // Deliberately call the R method directly: this validates the draft
      // even before it is saved into the project.
      const result = await rInvoke<CustomFitResult>("customFit", params);
      setTestResult(result);
    } catch (error: unknown) {
      setTestError(errorMessage(error));
    } finally {
      setTestRunning(false);
    }
  };

  return (
    <Modal title="Custom equations" onClose={onClose} width={760}>
      <div className="equation-manager">
        <p className="muted">
          Equations are written in terms of <code>x</code>. Every other
          identifier is a fitted parameter, for example{" "}
          <code>Vmax * x / (Km + x)</code>. Allowed functions:{" "}
          {[
            "exp",
            "log",
            "log10",
            "log2",
            "sqrt",
            "abs",
            "sin",
            "cos",
            "tan",
            "atan",
          ].join(", ")}
          .
        </p>

        <div className="equation-toolbar">
          <button type="button" className="primary" onClick={startNew}>
            + New equation
          </button>
        </div>

        {draft !== null && (
          <section className="equation-editor" aria-label="Equation editor">
            <h3>{draft.id === null ? "New equation" : "Edit equation"}</h3>
            <div className="form-grid">
              <label className="field">
                <span className="field-label">Name</span>
                <input
                  value={draft.name}
                  placeholder="Michaelis–Menten"
                  onChange={(event) =>
                    setDraft({ ...draft, name: event.target.value })
                  }
                />
              </label>
              <label className="field">
                <span className="field-label">Equation</span>
                <input
                  value={draft.equation}
                  spellCheck={false}
                  placeholder="Vmax * x / (Km + x)"
                  onChange={(event) =>
                    setDraft({ ...draft, equation: event.target.value })
                  }
                />
                <span className="field-hint">
                  {draftParameters.error !== ""
                    ? draftParameters.error
                    : draftParameters.names.length > 0
                      ? `Parameters: ${draftParameters.names.join(", ")}`
                      : "Use x as the predictor and name each fitted parameter."}
                </span>
              </label>
            </div>
            {formError !== "" && (
              <div className="error-banner" role="alert">
                <p>{formError}</p>
              </div>
            )}
            <div className="equation-editor-actions">
              <button type="button" className="primary" onClick={save}>
                Save equation
              </button>
              <button type="button" onClick={() => setDraft(null)}>
                Cancel
              </button>
            </div>

            <section className="equation-test" aria-label="Test fit">
              <h4>Test fit</h4>
              <p className="field-hint">
                Supply sample X/Y values and optional starts. Test fit runs the
                R customFit method directly and does not save the equation.
              </p>
              <div className="form-grid">
                <label className="field">
                  <span className="field-label">X values</span>
                  <textarea
                    className="import-textarea"
                    rows={2}
                    value={testX}
                    onChange={(event) => setTestX(event.target.value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Y values</span>
                  <textarea
                    className="import-textarea"
                    rows={2}
                    value={testY}
                    onChange={(event) => setTestY(event.target.value)}
                  />
                </label>
              </div>
              {draftParameters.names.length > 0 && (
                <div className="parameter-grid equation-starts">
                  {draftParameters.names.map((name) => (
                    <label className="field" key={name}>
                      <span className="field-label">Start: {name}</span>
                      <input
                        type="number"
                        step="any"
                        placeholder="1"
                        value={testStarts[name] ?? ""}
                        onChange={(event) =>
                          setTestStarts({
                            ...testStarts,
                            [name]: event.target.value,
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              )}
              <button
                type="button"
                disabled={testRunning || draftParameters.error !== ""}
                onClick={() => void runTest()}
              >
                {testRunning ? "Fitting…" : "Test fit"}
              </button>
              {testError !== "" && (
                <div className="error-banner" role="alert">
                  <p>{testError}</p>
                </div>
              )}
              {testResult !== null && (
                <div className="equation-test-result">
                  <p>
                    <strong>R²:</strong> {formatNumber(testResult.r2)} ·{" "}
                    <strong>Converged:</strong>{" "}
                    {testResult.converged === true ? "yes" : "no"}
                    {typeof testResult.iterations === "number"
                      ? ` · Iterations: ${testResult.iterations}`
                      : ""}
                  </p>
                  <table className="result-table">
                    <thead>
                      <tr>
                        <th>Parameter</th>
                        <th>Estimate</th>
                        <th>SE</th>
                        <th>CI low</th>
                        <th>CI high</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(testResult.params ?? []).map((param) => (
                        <tr key={param.name}>
                          <th scope="row">{param.name}</th>
                          <td>{formatNumber(param.estimate)}</td>
                          <td>{formatNumber(param.se)}</td>
                          <td>{formatNumber(param.ciLow)}</td>
                          <td>{formatNumber(param.ciHigh)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </section>
        )}

        {equations.length === 0 ? (
          <p className="muted">
            No custom equations yet. Use “New equation” to add one.
          </p>
        ) : (
          <table className="equation-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Equation</th>
                <th scope="col">Saved</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {equations.map((def) => (
                <tr key={def.id}>
                  <td>{def.name}</td>
                  <td>
                    <code>{def.equation}</code>
                  </td>
                  <td>{formatCreated(def.createdAt)}</td>
                  <td>
                    <div className="template-actions">
                      <button type="button" onClick={() => startEdit(def)}>
                        Edit / test
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => remove(def)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {status !== "" && (
          <p className="export-status" role="status">
            {status}
          </p>
        )}
      </div>
    </Modal>
  );
}