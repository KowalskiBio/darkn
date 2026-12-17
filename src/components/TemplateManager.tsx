import { useRef, useState, type ChangeEvent } from "react";
import { downloadTextFile } from "../lib/exportUtils";
import { GRAPH_TYPE_LABELS } from "../lib/model";
import {
  deleteTemplate,
  exportTemplates,
  importTemplates,
  listTemplates,
  type GraphTemplate,
} from "../lib/templates";
import { Modal } from "./Modal";

export interface TemplateManagerProps {
  onClose: () => void;
  /** Apply the chosen template to the active Graph sheet, if there is one. */
  onApplyToCurrentGraph?: (template: GraphTemplate) => void;
  canApplyToCurrentGraph?: boolean;
}

function formatCreated(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

/**
 * Library manager for graph templates: inspect, apply, delete, export, and
 * import. Templates live in localStorage and are independent of the open
 * project document.
 */
export function TemplateManager({
  onClose,
  onApplyToCurrentGraph,
  canApplyToCurrentGraph = false,
}: TemplateManagerProps) {
  const [templates, setTemplates] = useState<GraphTemplate[]>(() =>
    listTemplates(),
  );
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [pasteText, setPasteText] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refresh = () => setTemplates(listTemplates());

  const remove = (template: GraphTemplate) => {
    if (!window.confirm(`Delete template “${template.name}”?`)) {
      return;
    }
    deleteTemplate(template.id);
    refresh();
    setError("");
    setStatus(`Deleted “${template.name}”.`);
  };

  const applyToCurrent = (template: GraphTemplate) => {
    onApplyToCurrentGraph?.(template);
    setError("");
    setStatus(`Applied “${template.name}” to the current graph.`);
  };

  const exportAll = () => {
    downloadTextFile(
      "darkn-graph-templates.json",
      exportTemplates(),
      "application/json",
    );
    setError("");
    setStatus("Downloaded the template library as JSON.");
  };

  const importPayload = (payload: string) => {
    if (payload.trim() === "") {
      setStatus("");
      setError("Paste template JSON or choose a file first.");
      return;
    }
    const result = importTemplates(payload);
    if (result.imported === 0) {
      setStatus("");
      setError("No valid templates found in that JSON.");
      return;
    }
    refresh();
    setPasteText("");
    setError("");
    setStatus(
      `Imported ${result.imported} template${
        result.imported === 1 ? "" : "s"
      }; the library now holds ${result.total}.`,
    );
  };

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Allow selecting the same file again after a failed import.
    event.target.value = "";
    if (file === undefined) {
      return;
    }
    try {
      importPayload(await file.text());
    } catch {
      setStatus("");
      setError("Could not read that file.");
    }
  };

  return (
    <Modal title="Graph templates" onClose={onClose} width={720}>
      <div className="template-manager">
        <p className="muted template-manager-intro">
          Templates capture graph type, style, and annotations. Data columns,
          linked results, and graph titles always stay with the target graph.
          The library is stored in this browser.
        </p>

        {templates.length === 0 ? (
          <p className="template-empty">
            No templates yet. Use “Save as template” on a graph to create one.
          </p>
        ) : (
          <table className="template-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Graph type</th>
                <th scope="col">Created</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {templates.map((template) => (
                <tr key={template.id}>
                  <td>{template.name}</td>
                  <td>{GRAPH_TYPE_LABELS[template.graphType]}</td>
                  <td>{formatCreated(template.createdAt)}</td>
                  <td>
                    <div className="template-actions">
                      <button
                        type="button"
                        disabled={
                          !canApplyToCurrentGraph ||
                          onApplyToCurrentGraph === undefined
                        }
                        title={
                          canApplyToCurrentGraph
                            ? "Apply to the open Graph sheet"
                            : "Open a Graph sheet to apply a template"
                        }
                        onClick={() => applyToCurrent(template)}
                      >
                        Apply to current graph
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => remove(template)}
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

        <section className="template-transfer" aria-label="Export and import">
          <h3>Export / import</h3>
          <div className="template-transfer-row">
            <button
              type="button"
              onClick={exportAll}
              disabled={templates.length === 0}
            >
              Export all (JSON)
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
            >
              Import file…
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(event) => {
                void importFile(event);
              }}
            />
          </div>
          <label className="field">
            <span className="field-label">Paste template JSON</span>
            <textarea
              className="import-textarea"
              value={pasteText}
              placeholder='[{"id": "…", "name": "…", "graphType": "bar", …}]'
              onChange={(event) => setPasteText(event.target.value)}
            />
          </label>
          <div className="template-transfer-row">
            <button type="button" onClick={() => importPayload(pasteText)}>
              Import pasted JSON
            </button>
          </div>
        </section>

        {status !== "" && (
          <p className="export-status" role="status">
            {status}
          </p>
        )}
        {error !== "" && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}

        <footer className="modal-footer">
          <button type="button" onClick={onClose}>
            Close
          </button>
        </footer>
      </div>
    </Modal>
  );
}