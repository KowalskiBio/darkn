/**
 * Gallery of bundled sample datasets. Choosing an entry inserts it as a
 * new Data sheet; the demo option replaces the whole project after a
 * confirm dialog (handled by App).
 */

import { rowCount, type SheetData } from "../lib/model";
import { SAMPLE_DATASETS } from "../lib/sampleData";
import { Modal } from "./Modal";

interface SamplesGalleryProps {
  onClose: () => void;
  onInsert: (sheet: SheetData, name: string) => void;
  onLoadDemo: () => void;
}

export function SamplesGallery({
  onClose,
  onInsert,
  onLoadDemo,
}: SamplesGalleryProps) {
  return (
    <Modal title="Sample datasets" onClose={onClose} width={560}>
      <div className="sample-list">
        <p className="muted">
          Insert a realistic lab dataset as a new table to explore analyses
          and graphs.
        </p>
        {SAMPLE_DATASETS.map((dataset) => {
          const sheet = dataset.build();
          return (
            <button
              key={dataset.id}
              type="button"
              className="sample-item"
              onClick={() => onInsert(sheet, dataset.name)}
            >
              <span className="sample-text">
                <span className="sample-name">{dataset.name}</span>
                <span className="sample-description">
                  {dataset.description}
                </span>
              </span>
              <span className="sample-dims">
                {rowCount(sheet)} rows · {sheet.columns.length} columns
              </span>
            </button>
          );
        })}
        <div className="modal-footer sample-demo-footer">
          <span className="field-hint">
            Or load a complete project with all five datasets.
          </span>
          <button type="button" className="primary" onClick={onLoadDemo}>
            Load demo project…
          </button>
        </div>
      </div>
    </Modal>
  );
}
