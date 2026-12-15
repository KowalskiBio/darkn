import type { Cell } from "./model";

const NUMERIC_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function formatNumber(value: number, significantDigits = 6): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  if (value === 0) {
    return "0";
  }
  const digits = Math.min(15, Math.max(1, Math.round(significantDigits)));
  const rounded = Number.parseFloat(value.toPrecision(digits));
  if (!Number.isFinite(rounded)) {
    return "—";
  }
  if (rounded === 0) {
    return "0";
  }
  return String(rounded);
}

export function formatCell(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) {
    return "";
  }
  return String(cell);
}

export function parseCellInput(text: string): Cell {
  const trimmed = text.trim();
  if (trimmed === "") {
    return null;
  }
  if (NUMERIC_PATTERN.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return text;
}

export function formatCompact(value: unknown, significantDigits = 6): string {
  if (value === null || value === undefined) {
    return "—";
  }
  if (typeof value === "number") {
    return formatNumber(value, significantDigits);
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "[]";
    }
    const allPrimitive = value.every(
      (entry) =>
        entry === null ||
        typeof entry === "number" ||
        typeof entry === "string" ||
        typeof entry === "boolean",
    );
    if (allPrimitive && value.length <= 6) {
      return value
        .map((entry) => formatCompact(entry, significantDigits))
        .join(", ");
    }
    return `[${value.length} values]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    return keys.length === 0 ? "{}" : `{${keys.length} fields}`;
  }
  return String(value);
}