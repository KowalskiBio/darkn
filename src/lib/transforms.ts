/**
 * Lightweight column transforms for Task: transform columns.
 *
 * Derived columns are computed once at edit time from the source column's
 * current values — they are a static copy, NOT a live-linked formula. The
 * DataGrid surfaces this in the menu tooltip.
 */

import type { Cell } from "./model";

export type ColumnTransform = "log10" | "ln" | "zScore" | "percentOfMax";

/** Suffix used in the derived column title: "<orig> (log10)" etc. */
export const TRANSFORM_LABELS: Record<ColumnTransform, string> = {
  log10: "log10",
  ln: "ln",
  zScore: "z-score",
  percentOfMax: "% of max",
};

/** Menu order. */
export const TRANSFORMS: ColumnTransform[] = [
  "log10",
  "ln",
  "zScore",
  "percentOfMax",
];

function unary(values: Cell[], transform: (value: number) => number): Cell[] {
  return values.map((value) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return null;
    }
    const result = transform(value);
    return Number.isFinite(result) ? result : null;
  });
}

/**
 * Apply a transform to raw cell values. Blank cells, text, and values whose
 * result is undefined (log of a non-positive number, z-score of a constant
 * column, % of a zero/empty maximum) become null rather than NaN/Infinity.
 */
export function applyTransform(
  values: Cell[],
  transform: ColumnTransform,
): Cell[] {
  switch (transform) {
    case "log10":
      return unary(values, Math.log10);
    case "ln":
      return unary(values, Math.log);
    case "zScore": {
      const numbers = values.filter(
        (value): value is number =>
          typeof value === "number" && Number.isFinite(value),
      );
      if (numbers.length < 2) {
        return values.map(() => null);
      }
      const mean =
        numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
      const sampleSd = Math.sqrt(
        numbers.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
          (numbers.length - 1),
      );
      if (!Number.isFinite(sampleSd) || sampleSd === 0) {
        return values.map(() => null);
      }
      return unary(values, (value) => (value - mean) / sampleSd);
    }
    case "percentOfMax": {
      const numbers = values.filter(
        (value): value is number =>
          typeof value === "number" && Number.isFinite(value),
      );
      const max = numbers.reduce((best, value) => Math.max(best, value), -Infinity);
      if (!Number.isFinite(max) || max === 0) {
        return values.map(() => null);
      }
      return unary(values, (value) => (value / max) * 100);
    }
  }
}
