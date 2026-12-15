import { methodById } from "../lib/analysis";
import { formatCompact, formatNumber } from "../lib/format";
import type { Project, Sheet, SheetResults } from "../lib/model";
import {
  columnarRows,
  isRecord,
  matrixRows,
  parseCorrMatrix,
  parseSurvival,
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

export function ResultsView({
  sheet,
  project,
  sigDigits,
  onSigDigitsChange,
  onOpenSheet,
}: ResultsViewProps) {
  const method = methodById(sheet.analysis.method);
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