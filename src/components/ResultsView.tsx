import { useState } from "react";
import { methodById } from "../lib/analysis";
import {
  copyToClipboard,
  downloadTextFile,
  resultsToCSV,
  resultsToTSV,
} from "../lib/exportUtils";
import { formatCompact, formatNumber } from "../lib/format";
import type { Project, Sheet, SheetResults } from "../lib/model";
import {
  columnarRows,
  isRecord,
  matrixRows,
  parseCorrMatrix,
  parseRegressionDiagnostics,
  parseSurvival,
  type RegressionDiagnostics,
} from "../lib/rresults";

const STAT_LABELS: Record<string, string> = {
  n: "N",
  mean: "Mean",
  sd: "SD",
  sem: "SEM",
  ciLow: "CI low",
  ciHigh: "CI high",
  median: "Median",
  p25: "25th percentile",
  p75: "75th percentile",
  min: "Minimum",
  max: "Maximum",
  geoMean: "Geometric mean",
  geoCiLow: "Geometric CI low",
  geoCiHigh: "Geometric CI high",
  t: "t",
  df: "df",
  p: "p",
  meanDiff: "Mean difference",
  varRatioF: "Variance ratio F",
  varRatioP: "Variance ratio p",
  f: "F",
  df1: "df (numerator)",
  df2: "df (denominator)",
  r: "r",
  rSquared: "R²",
  adjRSquared: "Adjusted R²",
  intercept: "Intercept",
  slope: "Slope",
  fitted: "Fitted values",
  residuals: "Residuals",
  table: "ANOVA table",
  tukey: "Tukey comparisons",
  groupStats: "Group statistics",
  curves: "Survival curves",
  logrank: "Log-rank test",
  medians: "Median survival",
  atRisk: "At risk",
  nCensor: "Censored",
  method: "Method",
  statistic: "Statistic",
  chi2: "Chi-square",
  h: "Kruskal–Wallis H",
  pAdj: "Adjusted p",
  posthoc: "Post-hoc method",
  posthocNote: "Post-hoc note",
  weighted: "Weighted",
  weightSummary: "Weight summary",
  degree: "Polynomial degree",
  curve: "Fitted curve",
  curveNote: "Curve note",
  group1: "Group 1",
  group2: "Group 2",
  meanRank1: "Mean rank 1",
  meanRank2: "Mean rank 2",
  coef: "Coefficient",
  expCoef: "Hazard ratio",
  z: "z",
  coefTable: "Coefficients",
  deviance: "Deviance",
  nullDeviance: "Null deviance",
  aic: "AIC",
  bic: "BIC",
  logLik: "Log likelihood",
  concordance: "Concordance",
  confusion: "Classification",
  lrChi2: "LR chi-square",
  lrDf: "LR df",
  lrP: "LR p",
  predictor: "Predictor",
  oddsRatio: "Odds ratio",
  orLow: "OR CI low",
  orHigh: "OR CI high",
  fixedEffects: "Fixed effects",
  groupEffect: "Group effect",
  varSubject: "Subject variance",
  sdSubject: "Subject SD",
  varResidual: "Residual variance",
  icc: "ICC",
  singular: "Singular fit",
  nSubjects: "Subjects",
  nGroups: "Groups",
  nEvent: "Events",
  nComparisons: "Comparisons",
  comparisons: "Pairwise comparisons",
  dunn: "Dunn comparisons",
  groupAdjMeans: "Adjusted group means",
  sphericityNote: "Sphericity note",
  g: "Grubbs G",
  critical: "Critical value",
  isOutlier: "Outlier detected",
  outlierIndex: "Outlier index",
  outlierValue: "Outlier value",
  outlierIndices: "Outlier indices",
  outlierValues: "Outlier values",
  rounds: "Rounds",
  nDiscordant: "Discordant pairs",
  expectedCounts: "Expected counts",
  cells: "Cell statistics",
  fisher: "Fisher exact test",
  note: "Note",
  notes: "Notes",
  warnings: "Warnings",
  pairs: "Pairwise tests",
  model: "Model",
  params: "Parameters",
  r2: "R²",
  r2Adj: "Adjusted R²",
  converged: "Converged",
  iterations: "Iterations",
};

function labelFor(key: string): string {
  const known = STAT_LABELS[key];
  if (known !== undefined) {
    return known;
  }
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function isPrimitive(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  );
}

function isSimple(value: unknown): boolean {
  if (isPrimitive(value)) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.length <= 8 && value.every(isPrimitive);
  }
  return false;
}

function scalarText(value: unknown, sigDigits: number): string {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "—";
    }
    if (value.length === 1) {
      return scalarText(value[0], sigDigits);
    }
  }
  return formatCompact(value, sigDigits);
}

function KeyValueTable({
  entries,
  sigDigits,
}: {
  entries: [string, unknown][];
  sigDigits: number;
}) {
  return (
    <table className="result-table key-value-table">
      <tbody>
        {entries.map(([key, value]) => (
          <tr key={key}>
            <th scope="row">{labelFor(key)}</th>
            <td>{scalarText(value, sigDigits)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MatrixTable({
  values,
  rowLabels,
  columnLabels,
  sigDigits,
}: {
  values: unknown[][];
  rowLabels?: string[];
  columnLabels?: string[];
  sigDigits: number;
}) {
  if (values.length === 0) {
    return <p className="muted">No matrix values.</p>;
  }
  const width = Math.max(...values.map((row) => row.length));
  return (
    <div className="table-scroll">
      <table className="result-table matrix-table">
        <thead>
          <tr>
            <th scope="col" aria-label="Row" />
            {Array.from({ length: width }, (_, columnIndex) => (
              <th key={columnIndex} scope="col">
                {columnLabels?.[columnIndex] ?? columnIndex + 1}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {values.map((row, rowIndex) => (
            <tr key={rowIndex}>
              <th scope="row">{rowLabels?.[rowIndex] ?? rowIndex + 1}</th>
              {Array.from({ length: width }, (_, columnIndex) => (
                <td key={columnIndex}>
                  {formatCompact(row[columnIndex], sigDigits)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CorrelationResult({
  value,
  sigDigits,
}: {
  value: unknown;
  sigDigits: number;
}) {
  const result = parseCorrMatrix(value);
  if (result.matrix === null) {
    return <p className="muted">No correlation matrix was returned.</p>;
  }
  return (
    <div className="result-record">
      {result.method !== null && (
        <KeyValueTable
          entries={[["method", result.method]]}
          sigDigits={sigDigits}
        />
      )}
      <section className="result-section">
        <h3>Correlation matrix</h3>
        <MatrixTable
          values={result.matrix.values}
          rowLabels={result.matrix.rowNames}
          columnLabels={result.matrix.columnNames}
          sigDigits={sigDigits}
        />
      </section>
      {result.pairs !== null && (
        <section className="result-section">
          <h3>Pairwise tests</h3>
          <ObjectArrayTable
            rows={result.pairs.map((pair) => ({ ...pair }))}
            sigDigits={sigDigits}
          />
        </section>
      )}
    </div>
  );
}

function ObjectArrayTable({
  rows,
  sigDigits,
}: {
  rows: Record<string, unknown>[];
  sigDigits: number;
}) {
  const keys: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!keys.includes(key)) {
        keys.push(key);
      }
    }
  }
  if (keys.length === 0) {
    return <p className="muted">No rows.</p>;
  }
  return (
    <div className="table-scroll">
      <table className="result-table">
        <thead>
          <tr>
            {keys.map((key) => (
              <th key={key}>{labelFor(key)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {keys.map((key) => (
                <td key={key}>{formatCompact(row[key], sigDigits)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PrimitiveList({
  values,
  sigDigits,
}: {
  values: unknown[];
  sigDigits: number;
}) {
  if (values.length <= 10) {
    return (
      <div className="value-list">
        {values.map((value, index) => (
          <span key={index} className="value-chip">
            {formatCompact(value, sigDigits)}
          </span>
        ))}
      </div>
    );
  }
  return (
    <details className="value-details">
      <summary>{values.length} values</summary>
      <div className="table-scroll">
        <table className="result-table index-value-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            {values.map((value, index) => (
              <tr key={index}>
                <td>{index + 1}</td>
                <td>{formatCompact(value, sigDigits)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function ResultRecord({
  record,
  sigDigits,
  depth,
}: {
  record: Record<string, unknown>;
  sigDigits: number;
  depth: number;
}) {
  const entries = Object.entries(record);
  if (entries.length === 0) {
    return <p className="muted">Empty result.</p>;
  }
  const simple = entries.filter(([, value]) => isSimple(value));
  const complex = entries.filter(([, value]) => !isSimple(value));
  return (
    <div className="result-record">
      {simple.length > 0 && (
        <KeyValueTable entries={simple} sigDigits={sigDigits} />
      )}
      {complex.map(([key, value]) => (
        <section key={key} className="result-section">
          <h3>{labelFor(key)}</h3>
          <ResultValue value={value} sigDigits={sigDigits} depth={depth + 1} />
        </section>
      ))}
    </div>
  );
}

function SurvivalCurves({
  value,
  sigDigits,
}: {
  value: unknown;
  sigDigits: number;
}) {
  const result = parseSurvival(value);
  if (result.curves.length === 0) {
    return <p className="muted">No survival curves were returned.</p>;
  }
  return (
    <div className="survival-curves">
      {result.curves.map((curve, index) => {
        const rowCount = Math.max(curve.times.length, curve.surv.length);
        const censorPerRow = curve.nCensor.length === rowCount;
        return (
          <section key={`${curve.name}-${index}`} className="survival-curve">
            <h4>
              {curve.name}
              <span className="muted">
                {" "}
                · {rowCount} time point{rowCount === 1 ? "" : "s"}
              </span>
            </h4>
            {!censorPerRow && curve.nCensor.length > 0 && (
              <p className="muted">
                Censored: {curve.nCensor.map((n) => n ?? "—").join(", ")}
              </p>
            )}
            <div className="table-scroll survival-table-scroll">
              <table className="result-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Survival</th>
                    {censorPerRow && <th>Censored</th>}
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: rowCount }, (_, rowIndex) => (
                    <tr key={rowIndex}>
                      <td>
                        {curve.times[rowIndex] === null ||
                        curve.times[rowIndex] === undefined
                          ? "—"
                          : formatNumber(
                              curve.times[rowIndex] as number,
                              sigDigits,
                            )}
                      </td>
                      <td>
                        {curve.surv[rowIndex] === null ||
                        curve.surv[rowIndex] === undefined
                          ? "—"
                          : formatNumber(
                              curve.surv[rowIndex] as number,
                              sigDigits,
                            )}
                      </td>
                      {censorPerRow && (
                        <td>
                          {curve.nCensor[rowIndex] === null ||
                          curve.nCensor[rowIndex] === undefined
                            ? "—"
                            : formatNumber(
                                curve.nCensor[rowIndex] as number,
                                sigDigits,
                              )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </div>
  );
}

function ResultValue({
  value,
  sigDigits,
  depth,
}: {
  value: unknown;
  sigDigits: number;
  depth: number;
}) {
  if (value === null || value === undefined) {
    return <span className="muted">—</span>;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="muted">—</span>;
    }
    if (value.every(isRecord)) {
      return <ObjectArrayTable rows={value} sigDigits={sigDigits} />;
    }
    const matrix = matrixRows(value);
    if (matrix !== null) {
      return <MatrixTable values={matrix} sigDigits={sigDigits} />;
    }
    if (value.every(isPrimitive)) {
      return <PrimitiveList values={value} sigDigits={sigDigits} />;
    }
    return (
      <pre className="output-view">{JSON.stringify(value, null, 2)}</pre>
    );
  }
  if (isRecord(value)) {
    const rows = columnarRows(value, 2);
    if (rows !== null) {
      return <ObjectArrayTable rows={rows} sigDigits={sigDigits} />;
    }
    return <ResultRecord record={value} sigDigits={sigDigits} depth={depth} />;
  }
  return <span>{formatCompact(value, sigDigits)}</span>;
}

/* ------------------------ regression diagnostics ------------------------ */

// Acklam's inverse normal CDF approximation, used only for Q-Q plot
// positions; no charting dependency is needed.
const NORMAL_P_LOW = 0.02425;
const NORMAL_A = [
  -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
  1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
];
const NORMAL_B = [
  -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
  6.680131188771972e1, -1.328068155288572e1,
];
const NORMAL_C = [
  -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
  -2.549732539343734, 4.374664141464968, 2.938163982698783,
];
const NORMAL_D = [
  7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
  3.754408661907416,
];

function normalQuantile(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p < NORMAL_P_LOW) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((NORMAL_C[0] * q + NORMAL_C[1]) * q + NORMAL_C[2]) * q +
        NORMAL_C[3]) *
        q +
        NORMAL_C[4]) *
        q +
        NORMAL_C[5]) /
      ((((NORMAL_D[0] * q + NORMAL_D[1]) * q + NORMAL_D[2]) * q +
        NORMAL_D[3]) *
        q +
        1)
    );
  }
  if (p > 1 - NORMAL_P_LOW) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(
      (((((NORMAL_C[0] * q + NORMAL_C[1]) * q + NORMAL_C[2]) * q +
        NORMAL_C[3]) *
        q +
        NORMAL_C[4]) *
        q +
        NORMAL_C[5]) /
      ((((NORMAL_D[0] * q + NORMAL_D[1]) * q + NORMAL_D[2]) * q +
        NORMAL_D[3]) *
        q +
        1)
    );
  }
  const q = p - 0.5;
  const r = q * q;
  return (
    ((((((NORMAL_A[0] * r + NORMAL_A[1]) * r + NORMAL_A[2]) * r +
      NORMAL_A[3]) *
      r +
      NORMAL_A[4]) *
      r +
      NORMAL_A[5]) *
      q) /
    (((((NORMAL_B[0] * r + NORMAL_B[1]) * r + NORMAL_B[2]) * r +
      NORMAL_B[3]) *
      r +
      NORMAL_B[4]) *
      r +
      1)
  );
}

function sampleQuantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  if (sorted.length === 1) return sorted[0];
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const weight = position - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

function valueExtent(values: number[]): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (min === Infinity || max === -Infinity) {
    return [0, 1];
  }
  if (min === max) {
    const pad = Math.abs(min) * 0.05 || 1;
    return [min - pad, max + pad];
  }
  const pad = (max - min) * 0.06;
  return [min - pad, max + pad];
}

function axisTicks(min: number, max: number, count: number): number[] {
  const ticks: number[] = [];
  for (let index = 0; index <= count; index += 1) {
    ticks.push(min + ((max - min) * index) / count);
  }
  return ticks;
}

interface PlotPoint {
  x: number;
  y: number;
}

interface ReferenceLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function ScatterPlot({
  points,
  xLabel,
  yLabel,
  zeroLine = false,
  referenceLine = null,
}: {
  points: PlotPoint[];
  xLabel: string;
  yLabel: string;
  zeroLine?: boolean;
  referenceLine?: ReferenceLine | null;
}) {
  const width = 340;
  const height = 240;
  const margin = { top: 12, right: 14, bottom: 42, left: 52 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const [xMin, xMax] = valueExtent(points.map((point) => point.x));
  const [yMin, yMax] = valueExtent(points.map((point) => point.y));
  const sx = (value: number) =>
    margin.left + ((value - xMin) / (xMax - xMin)) * plotWidth;
  const sy = (value: number) =>
    margin.top + plotHeight - ((value - yMin) / (yMax - yMin)) * plotHeight;
  const xTicks = axisTicks(xMin, xMax, 4);
  const yTicks = axisTicks(yMin, yMax, 4);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      aria-label={`${yLabel} versus ${xLabel}`}
      style={{
        maxWidth: "100%",
        height: "auto",
        border: "1px solid var(--border)",
        borderRadius: 4,
        background: "var(--panel)",
      }}
    >
      {xTicks.map((tick, index) => (
        <g key={`x-${index}`}>
          <line
            x1={sx(tick)}
            x2={sx(tick)}
            y1={margin.top}
            y2={margin.top + plotHeight}
            stroke="var(--border)"
            strokeWidth={0.5}
          />
          <text
            x={sx(tick)}
            y={height - 26}
            textAnchor="middle"
            fontSize={9}
            fill="var(--text-muted)"
          >
            {formatNumber(tick, 3)}
          </text>
        </g>
      ))}
      {yTicks.map((tick, index) => (
        <g key={`y-${index}`}>
          <line
            x1={margin.left}
            x2={margin.left + plotWidth}
            y1={sy(tick)}
            y2={sy(tick)}
            stroke="var(--border)"
            strokeWidth={0.5}
          />
          <text
            x={margin.left - 6}
            y={sy(tick) + 3}
            textAnchor="end"
            fontSize={9}
            fill="var(--text-muted)"
          >
            {formatNumber(tick, 3)}
          </text>
        </g>
      ))}
      <line
        x1={margin.left}
        x2={margin.left + plotWidth}
        y1={margin.top + plotHeight}
        y2={margin.top + plotHeight}
        stroke="var(--border-strong)"
      />
      <line
        x1={margin.left}
        x2={margin.left}
        y1={margin.top}
        y2={margin.top + plotHeight}
        stroke="var(--border-strong)"
      />
      {zeroLine && yMin < 0 && yMax > 0 && (
        <line
          x1={margin.left}
          x2={margin.left + plotWidth}
          y1={sy(0)}
          y2={sy(0)}
          stroke="var(--text-faint)"
          strokeDasharray="4 3"
        />
      )}
      {referenceLine !== null && (
        <line
          x1={sx(referenceLine.x1)}
          y1={sy(referenceLine.y1)}
          x2={sx(referenceLine.x2)}
          y2={sy(referenceLine.y2)}
          stroke="var(--text-faint)"
          strokeDasharray="5 3"
        />
      )}
      {points.map((point, index) => (
        <circle
          key={index}
          cx={sx(point.x)}
          cy={sy(point.y)}
          r={2.6}
          fill="var(--accent)"
          fillOpacity={0.75}
        />
      ))}
      <text
        x={margin.left + plotWidth / 2}
        y={height - 6}
        textAnchor="middle"
        fontSize={11}
        fill="var(--text-muted)"
      >
        {xLabel}
      </text>
      <text
        transform={`translate(12 ${margin.top + plotHeight / 2}) rotate(-90)`}
        textAnchor="middle"
        fontSize={11}
        fill="var(--text-muted)"
      >
        {yLabel}
      </text>
    </svg>
  );
}

interface DiagnosticsFlag {
  row: number;
  stdResid: number | null;
  cooksD: number | null;
  leverage: number | null;
  reasons: string[];
}

function diagnosticsFlags(
  diagnostics: RegressionDiagnostics,
): DiagnosticsFlag[] {
  const count = Math.max(
    diagnostics.stdResids.length,
    diagnostics.cooksD?.length ?? 0,
  );
  const n =
    diagnostics.residuals.length ||
    diagnostics.fitted.length ||
    count;
  const cooksThreshold = n > 0 ? 4 / n : Infinity;
  const flags: DiagnosticsFlag[] = [];
  for (let index = 0; index < count; index += 1) {
    const stdResid =
      index < diagnostics.stdResids.length
        ? diagnostics.stdResids[index]
        : null;
    const cooksD =
      diagnostics.cooksD !== null && index < diagnostics.cooksD.length
        ? diagnostics.cooksD[index]
        : null;
    const leverage =
      diagnostics.leverage !== null && index < diagnostics.leverage.length
        ? diagnostics.leverage[index]
        : null;
    const stdFlag =
      typeof stdResid === "number" &&
      Number.isFinite(stdResid) &&
      Math.abs(stdResid) > 2;
    const cooksFlag =
      typeof cooksD === "number" &&
      Number.isFinite(cooksD) &&
      cooksD > cooksThreshold;
    if (!stdFlag && !cooksFlag) {
      continue;
    }
    const reasons: string[] = [];
    if (stdFlag) reasons.push("|std residual| > 2");
    if (cooksFlag) reasons.push("Cook's D > 4/n");
    flags.push({
      row: index + 1,
      stdResid,
      cooksD,
      leverage,
      reasons,
    });
  }
  return flags;
}

function RegressionDiagnosticsView({
  value,
  sigDigits,
}: {
  value: unknown;
  sigDigits: number;
}) {
  const diagnostics = parseRegressionDiagnostics(value);
  if (diagnostics === null) {
    return null;
  }

  const residualPoints: PlotPoint[] = [];
  const pointCount = Math.min(
    diagnostics.fitted.length,
    diagnostics.residuals.length,
  );
  for (let index = 0; index < pointCount; index += 1) {
    const fitted = diagnostics.fitted[index];
    const residual = diagnostics.residuals[index];
    if (
      typeof fitted === "number" &&
      Number.isFinite(fitted) &&
      typeof residual === "number" &&
      Number.isFinite(residual)
    ) {
      residualPoints.push({ x: fitted, y: residual });
    }
  }

  const stdValues: number[] = [];
  for (const value of diagnostics.stdResids) {
    if (typeof value === "number" && Number.isFinite(value)) {
      stdValues.push(value);
    }
  }
  const fallbackResiduals: number[] = [];
  if (stdValues.length === 0) {
    for (const value of diagnostics.residuals) {
      if (typeof value === "number" && Number.isFinite(value)) {
        fallbackResiduals.push(value);
      }
    }
  }
  const qqValues = stdValues.length > 0 ? stdValues : fallbackResiduals;
  const qqLabel =
    stdValues.length > 0 ? "Standardized residual" : "Residual";
  const sortedQq = [...qqValues].sort((a, b) => a - b);
  const qqPoints: PlotPoint[] = sortedQq.map((value, index) => ({
    x: normalQuantile((index + 0.375) / (sortedQq.length + 0.25)),
    y: value,
  }));

  let referenceLine: ReferenceLine | null = null;
  if (sortedQq.length >= 2) {
    const theoreticalQ1 = normalQuantile(0.25);
    const theoreticalQ3 = normalQuantile(0.75);
    const sampleQ1 = sampleQuantile(sortedQq, 0.25);
    const sampleQ3 = sampleQuantile(sortedQq, 0.75);
    if (theoreticalQ3 !== theoreticalQ1) {
      const slope = (sampleQ3 - sampleQ1) / (theoreticalQ3 - theoreticalQ1);
      const intercept = sampleQ1 - slope * theoreticalQ1;
      const firstX = qqPoints[0].x;
      const lastX = qqPoints[qqPoints.length - 1].x;
      referenceLine = {
        x1: firstX,
        y1: slope * firstX + intercept,
        x2: lastX,
        y2: slope * lastX + intercept,
      };
    }
  }

  const flags = diagnosticsFlags(diagnostics);
  const hasCooks = diagnostics.cooksD !== null;
  const hasLeverage = diagnostics.leverage !== null;
  const n = diagnostics.residuals.length || diagnostics.fitted.length;

  return (
    <section className="result-section regression-diagnostics">
      <h3>Regression diagnostics</h3>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 16,
          alignItems: "flex-start",
        }}
      >
        <figure style={{ margin: 0 }}>
          <ScatterPlot
            points={residualPoints}
            xLabel="Fitted"
            yLabel="Residual"
            zeroLine
          />
          <figcaption className="muted" style={{ fontSize: 12 }}>
            Residuals vs fitted
          </figcaption>
        </figure>
        <figure style={{ margin: 0 }}>
          <ScatterPlot
            points={qqPoints}
            xLabel="Theoretical quantile"
            yLabel={qqLabel}
            referenceLine={referenceLine}
          />
          <figcaption className="muted" style={{ fontSize: 12 }}>
            Normal Q–Q plot
          </figcaption>
        </figure>
      </div>
      <h4 style={{ marginBottom: 6 }}>Flagged observations</h4>
      <p className="muted" style={{ marginTop: 0, fontSize: 12 }}>
        Flags: |standardized residual| &gt; 2
        {hasCooks && n > 0
          ? ` or Cook's D > 4/n (${formatNumber(4 / n, 3)})`
          : ""}
        .
      </p>
      {flags.length === 0 ? (
        <p className="muted">No observations were flagged.</p>
      ) : (
        <div className="table-scroll">
          <table className="result-table">
            <thead>
              <tr>
                <th>Row</th>
                <th>Std. residual</th>
                {hasCooks && <th>Cook&apos;s D</th>}
                {hasLeverage && <th>Leverage</th>}
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {flags.map((flag) => (
                <tr key={flag.row}>
                  <td>{flag.row}</td>
                  <td>
                    {flag.stdResid === null
                      ? "—"
                      : formatNumber(flag.stdResid, sigDigits)}
                  </td>
                  {hasCooks && (
                    <td>
                      {flag.cooksD === null
                        ? "—"
                        : formatNumber(flag.cooksD, sigDigits)}
                    </td>
                  )}
                  {hasLeverage && (
                    <td>
                      {flag.leverage === null
                        ? "—"
                        : formatNumber(flag.leverage, sigDigits)}
                    </td>
                  )}
                  <td>{flag.reasons.join("; ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ResultBody({
  output,
  sigDigits,
}: {
  output: unknown;
  sigDigits: number;
}) {
  if (output === null || output === undefined) {
    return <p className="placeholder">R returned no output for this analysis.</p>;
  }
  if (isRecord(output)) {
    const corr = parseCorrMatrix(output);
    if (corr.matrix !== null && (corr.names.length > 0 || corr.pairs !== null)) {
      return <CorrelationResult value={output} sigDigits={sigDigits} />;
    }
  }
  if (isRecord(output) && Array.isArray(output.curves)) {
    const rest: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(output)) {
      if (key !== "curves") {
        rest[key] = value;
      }
    }
    return (
      <>
        <section className="result-section">
          <h3>Survival curves</h3>
          <SurvivalCurves value={output} sigDigits={sigDigits} />
        </section>
        {Object.keys(rest).length > 0 && (
          <ResultRecord record={rest} sigDigits={sigDigits} depth={0} />
        )}
      </>
    );
  }
  if (isRecord(output) && isRecord(output.diagnostics)) {
    const rest: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(output)) {
      if (key !== "diagnostics") {
        rest[key] = value;
      }
    }
    return (
      <>
        {Object.keys(rest).length > 0 && (
          <ResultValue value={rest} sigDigits={sigDigits} depth={0} />
        )}
        <RegressionDiagnosticsView
          value={output.diagnostics}
          sigDigits={sigDigits}
        />
      </>
    );
  }
  return <ResultValue value={output} sigDigits={sigDigits} depth={0} />;
}

function formatParamValue(
  key: string,
  value: unknown,
  sigDigits: number,
): string {
  if (key === "groups" && Array.isArray(value)) {
    const names = value.map((entry) => {
      if (isRecord(entry) && typeof entry.name === "string") {
        return entry.name;
      }
      return "?";
    });
    return names.length > 0 ? names.join(", ") : "—";
  }
  return formatCompact(value, sigDigits);
}

interface ResultsViewProps {
  sheet: SheetResults;
  project: Project;
  sigDigits: number;
  onSigDigitsChange: (value: number) => void;
  onOpenSheet: (sheet: Sheet) => void;
}

interface ExportNotice {
  sheetId: string;
  kind: "success" | "error";
  text: string;
}

function exportFileStem(title: string): string {
  const stem = title
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ");
  return stem === "" ? "darkn-results" : stem;
}

export function ResultsView({
  sheet,
  project,
  sigDigits,
  onSigDigitsChange,
  onOpenSheet,
}: ResultsViewProps) {
  const [exportNotice, setExportNotice] = useState<ExportNotice | null>(null);
  const method = methodById(sheet.analysis.method);
  const visibleNotice =
    exportNotice?.sheetId === sheet.id ? exportNotice : null;

  const copyResults = async () => {
    try {
      await copyToClipboard(resultsToTSV(sheet.output));
      setExportNotice({
        sheetId: sheet.id,
        kind: "success",
        text: "Copied results as tab-separated values.",
      });
    } catch (error: unknown) {
      setExportNotice({
        sheetId: sheet.id,
        kind: "error",
        text: `Could not copy results: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  };

  const downloadResults = () => {
    try {
      downloadTextFile(
        `${exportFileStem(sheet.title)}.csv`,
        resultsToCSV(sheet.output),
        "text/csv;charset=utf-8",
      );
      setExportNotice({
        sheetId: sheet.id,
        kind: "success",
        text: "Downloaded results as CSV.",
      });
    } catch (error: unknown) {
      setExportNotice({
        sheetId: sheet.id,
        kind: "error",
        text: `Could not download results: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  };
  const source = project.sheets.find(
    (candidate) =>
      candidate.id === sheet.analysis.tableId && candidate.type === "Data",
  );
  const paramRecord = isRecord(sheet.analysis.params)
    ? sheet.analysis.params
    : null;
  const hasBothVectorKeys =
    paramRecord !== null && "values" in paramRecord && "x" in paramRecord;
  const paramEntries =
    paramRecord !== null
      ? Object.entries(paramRecord).filter(([key]) => {
          if (!hasBothVectorKeys) {
            return true;
          }
          // One-sample methods use `x`; describe uses `values`.
          return sheet.analysis.method === "describe"
            ? key !== "x"
            : key !== "values";
        })
      : [];

  return (
    <div className="results-view">
      <header className="results-header">
        <div>
          <h2>{sheet.title}</h2>
          <p className="muted">
            {method?.label ?? sheet.analysis.method}
            {" · "}
            {source !== undefined && source.type === "Data" ? (
              <button
                type="button"
                className="link-button"
                onClick={() => onOpenSheet(source)}
              >
                {source.title}
              </button>
            ) : (
              "source table unavailable"
            )}
          </p>
        </div>
        <div className="results-header-actions">
          <div
            className="results-export"
            role="group"
            aria-label="Export results"
          >
            <button
              type="button"
              className="small-button"
              onClick={() => void copyResults()}
              title="Copy the full result as tab-separated values"
            >
              Copy TSV
            </button>
            <button
              type="button"
              className="small-button"
              onClick={downloadResults}
              title="Download the full result as a CSV file"
            >
              Download CSV
            </button>
          </div>
          <label className="sig-digits">
            <span>Significant digits</span>
            <input
              type="number"
              min={1}
              max={15}
              value={sigDigits}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (Number.isFinite(next)) {
                  onSigDigitsChange(
                    Math.min(15, Math.max(1, Math.round(next))),
                  );
                }
              }}
            />
          </label>
          {visibleNotice !== null && (
            <p
              className={`results-export-note ${visibleNotice.kind}`}
              role="status"
            >
              {visibleNotice.text}
            </p>
          )}
        </div>
      </header>

      {paramEntries.length > 0 && (
        <div className="param-chips">
          {paramEntries.map(([key, value]) => (
            <span key={key} className="param-chip">
              <strong>{labelFor(key)}:</strong>{" "}
              {formatParamValue(key, value, sigDigits)}
            </span>
          ))}
        </div>
      )}

      <ResultBody output={sheet.output} sigDigits={sigDigits} />
    </div>
  );
}