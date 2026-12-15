import { useMemo, useState } from "react";
import { copyToClipboard, downloadTextFile } from "../lib/exportUtils";
import type { Project } from "../lib/model";
import { buildProjectReport } from "../lib/report";
import { Modal } from "./Modal";

interface ReportDialogProps {
  project: Project;
  onClose: () => void;
}

interface ReportNotice {
  kind: "success" | "error";
  text: string;
}

function reportFileStem(name: string): string {
  const stem = name
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ");
  return stem === "" ? "darkn-report" : `${stem}-report`;
}

/**
 * Preview the whole project as a self-contained HTML report. Download and
 * clipboard actions use plain DOM APIs so they behave the same in the Tauri
 * webview and in a browser.
 */
export function ReportDialog({ project, onClose }: ReportDialogProps) {
  const [notice, setNotice] = useState<ReportNotice | null>(null);
  const html = useMemo(() => buildProjectReport(project), [project]);

  const downloadReport = () => {
    try {
      downloadTextFile(
        `${reportFileStem(project.name)}.html`,
        html,
        "text/html;charset=utf-8",
      );
      setNotice({
        kind: "success",
        text: "Downloaded the HTML report.",
      });
    } catch (error: unknown) {
      setNotice({
        kind: "error",
        text: `Could not download the report: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  };

  const copyReport = async () => {
    try {
      await copyToClipboard(html);
      setNotice({
        kind: "success",
        text: "Copied the HTML report to the clipboard.",
      });
    } catch (error: unknown) {
      setNotice({
        kind: "error",
        text: `Could not copy the report: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  };

  return (
    <Modal title="Project report" onClose={onClose} width={960}>
      <p className="field-hint">
        The preview below is the complete report. Download the HTML and open it
        in a browser, then use Print → Save as PDF for a PDF copy.
      </p>
      <iframe
        title="Project report preview"
        srcDoc={html}
        sandbox=""
        style={{
          display: "block",
          width: "100%",
          height: "60vh",
          marginTop: 10,
          border: "1px solid var(--border)",
          borderRadius: 4,
          background: "#ffffff",
        }}
      />
      {notice !== null && (
        <p
          className={`results-export-note ${notice.kind}`}
          role="status"
          style={{ marginTop: 8, textAlign: "left" }}
        >
          {notice.text}
        </p>
      )}
      <footer className="modal-footer">
        <button type="button" onClick={() => void copyReport()}>
          Copy HTML
        </button>
        <button type="button" className="primary" onClick={downloadReport}>
          Download HTML
        </button>
      </footer>
    </Modal>
  );
}