import type { Column } from "../lib/model";

export interface ColumnSelectProps {
  label: string;
  columns: Column[];
  value: string | null;
  onChange: (columnId: string | null) => void;
  allowNone?: boolean;
  noneLabel?: string;
}

export function ColumnSelect({
  label,
  columns,
  value,
  onChange,
  allowNone = false,
  noneLabel = "— none —",
}: ColumnSelectProps) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <select
        value={value ?? ""}
        onChange={(event) =>
          onChange(event.target.value === "" ? null : event.target.value)
        }
      >
        <option value="">{allowNone ? noneLabel : "Select a column…"}</option>
        {columns.map((column) => (
          <option key={column.id} value={column.id}>
            {column.title} ({column.kind})
          </option>
        ))}
      </select>
    </label>
  );
}

export interface ColumnChecklistProps {
  label: string;
  columns: Column[];
  selected: string[];
  onChange: (selected: string[]) => void;
}

export function ColumnChecklist({
  label,
  columns,
  selected,
  onChange,
}: ColumnChecklistProps) {
  return (
    <fieldset className="field column-checklist">
      <legend className="field-label">{label}</legend>
      {columns.length === 0 && <p className="muted">This table has no columns.</p>}
      {columns.map((column) => (
        <label key={column.id} className="checkbox-row">
          <input
            type="checkbox"
            checked={selected.includes(column.id)}
            onChange={(event) => {
              onChange(
                event.target.checked
                  ? [...selected, column.id]
                  : selected.filter((id) => id !== column.id),
              );
            }}
          />
          <span>
            {column.title} <span className="muted">({column.kind})</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}