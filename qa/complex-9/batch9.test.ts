/**
 * Overnight QA campaign - batch 9: workflows C079-C088 (stability,
 * validation & QC), from qa/approaches_complex.txt.
 *
 * Real path exercised throughout:
 *   CSV fixture -> parseDelimitedText/buildDataSheet (real import)
 *   -> projectReducer derived columns (native percentOfMax probes and
 *      manual recovery, threshold, flag, BA-axis and cleaned columns)
 *   -> buildAnalysisRequest (real repeated-measures ANOVA, nonlinear
 *      regression, linear regression, ANCOVA, two-way ANOVA, describe,
 *      Shapiro-Wilk, Grubbs, ROUT, Deming, Passing-Bablok, Bland-Altman and
 *      correlation-matrix contracts)
 *   -> r/darkn.R over the stdio protocol (real R dispatch)
 *   -> buildPlotModel (real graphs.ts: bar, grouped bar, scatter, box) and
 *      ResultsView / buildProjectReport rendering.
 *
 * r/darkn.R is READ-ONLY. Unsupported spreadsheet operations are materialized
 * as ordinary computed columns and identified as manual workarounds. Numeric
 * evidence is written to out/summary.json; independent base-R checks live in
 * batch9.R.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildAnalysisRequest,
  methodById,
  type AnalysisOptions,
  type AnalysisSelection,
} from "../../src/lib/analysis";
import { ResultsView } from "../../src/components/ResultsView";
import {
  buildPlotModel,
  createDefaultGraphStyle,
  type PlotModel,
} from "../../src/lib/graphs";
import { buildDataSheet, parseDelimitedText } from "../../src/lib/import";
import {
  createColumn,
  createEmptyGraphSpec,
  type Cell,
  type Column,
  type GraphSpec,
  type Project,
  type SheetData,
  type SheetGraph,
  type SheetResults,
  type TableKind,
} from "../../src/lib/model";
import { buildProjectReport } from "../../src/lib/report";
import { projectReducer } from "../../src/state/projectReducer";
import type { ColumnTransform } from "../../src/lib/transforms";

const REPO_ROOT = join(__dirname, "..", "..");
const FIXTURES = join(REPO_ROOT, "qa", "complex-9", "fixtures");
const OUT_DIR = join(REPO_ROOT, "qa", "complex-9", "out");
const R_RUNNER = join(REPO_ROOT, "r", "darkn.R");

/* ------------------------------------------------------------------ */
/* R stdio harness                                                     */
/* ------------------------------------------------------------------ */

interface RRequest {
  key: string;
  method: string;
  params: Record<string, unknown>;
}

interface REnvelope {
  id: number;
  ok: boolean;
  result?: RResult;
  error?: string;
}

type RResult = Record<string, any>;

function runRRaw(requestsToRun: RRequest[]): REnvelope[] {
  const input =
    requestsToRun
      .map((request, index) =>
        JSON.stringify({
          id: index + 1,
          method: request.method,
          params: request.params,
        }),
      )
      .join("\n") + "\n";
  const child = spawnSync("Rscript", [R_RUNNER], {
    cwd: REPO_ROOT,
    input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: 600_000,
  });
  if (child.error) throw new Error(`Rscript spawn failed: ${String(child.error)}`);
  if (child.status !== 0) {
    throw new Error(
      `R runner exited ${child.status}: ${child.stderr.slice(0, 4000)}`,
    );
  }
  return child.stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as REnvelope);
}

const requests: RRequest[] = [];
const add = (request: RRequest) => requests.push(request);
const envelopes = new Map<string, REnvelope>();

function indexEnvelopes(raw: REnvelope[], startAt: number): void {
  const byId = new Map<number, REnvelope>();
  for (const envelope of raw) byId.set(envelope.id, envelope);
  for (let i = startAt; i < requests.length; i += 1) {
    const envelope = byId.get(i - startAt + 1);
    if (envelope === undefined) {
      throw new Error(`missing R response for ${requests[i].key}`);
    }
    envelopes.set(requests[i].key, envelope);
  }
}

beforeAll(() => {
  indexEnvelopes(runRRaw(requests.slice()), 0);
  // C088 needs a second, data-dependent dispatch: the cleaned descriptive
  // statistics and Shapiro test are built after the real ROUT response.
  const rout = envelopes.get("c088_rout");
  if (rout === undefined || !rout.ok || rout.result === undefined) {
    throw new Error(`c088_rout failed: ${rout?.error ?? "missing"}`);
  }
  const excluded = new Set(
    (rout.result.outlierIndices as number[]).map((index) => index - 1),
  );
  const cleanDonors: string[] = [];
  const cleanValues: number[] = [];
  c088Donors.forEach((donor, index) => {
    if (!excluded.has(index)) {
      cleanDonors.push(donor);
      cleanValues.push(c088Values[index]);
    }
  });
  c088CleanTable = makeTable("C088 ROUT-cleaned donors", [
    { title: "Donor", kind: "label", values: cleanDonors },
    { title: "Value", kind: "y", values: cleanValues },
  ]);
  const firstDynamic = requests.length;
  add(
    analysisRequest("c088_desc_clean", "describe", c088CleanTable, {
      primary: column(c088CleanTable, "Value").id,
    }),
  );
  add(
    analysisRequest("c088_norm_clean", "normality", c088CleanTable, {
      primary: column(c088CleanTable, "Value").id,
    }),
  );
  indexEnvelopes(runRRaw(requests.slice(firstDynamic)), firstDynamic);
});

function envelope(key: string): REnvelope {
  const found = envelopes.get(key);
  if (found === undefined) throw new Error(`missing envelope ${key}`);
  return found;
}

function rResult(key: string): RResult {
  const found = envelope(key);
  if (!found.ok || found.result === undefined) {
    throw new Error(`${key} failed: ${found.error ?? "unknown"}`);
  }
  return found.result;
}

function rError(key: string): string {
  const found = envelope(key);
  if (found.ok) throw new Error(`${key} unexpectedly succeeded`);
  return found.error ?? "";
}

/* ------------------------------------------------------------------ */
/* import / table helpers                                              */
/* ------------------------------------------------------------------ */

function importCsv(
  name: string,
  title: string,
  kinds: Column["kind"][],
): SheetData {
  const parsed = parseDelimitedText(readFileSync(join(FIXTURES, name), "utf8"));
  expect(parsed.hasHeader, `${name} header`).toBe(true);
  return buildDataSheet(parsed, {
    title,
    tableKind: "column",
    hasX: false,
    kinds,
  });
}

function column(sheet: SheetData, title: string): Column {
  const found = sheet.columns.find((entry) => entry.title === title);
  if (found === undefined) {
    throw new Error(
      `column ${title} not in ${sheet.title}: ${sheet.columns
        .map((entry) => entry.title)
        .join(", ")}`,
    );
  }
  return found;
}

function numbers(columnToCheck: Column): number[] {
  return columnToCheck.values.filter(
    (value): value is number =>
      typeof value === "number" && Number.isFinite(value),
  );
}

function projectWith(sheet: SheetData): Project {
  return {
    version: 1,
    id: "qa-complex-9",
    name: "QA complex 9",
    created_at: new Date(0).toISOString(),
    sheets: [sheet],
  };
}

function sheetOf(project: Project, sheetId: string): SheetData {
  const sheet = project.sheets.find(
    (entry): entry is SheetData => entry.type === "Data" && entry.id === sheetId,
  );
  if (sheet === undefined) throw new Error(`missing data sheet ${sheetId}`);
  return sheet;
}

function makeTable(
  title: string,
  columns: { title: string; kind: Column["kind"]; values: Cell[] }[],
  tableKind: TableKind = "column",
): SheetData {
  return {
    type: "Data",
    id: `table-${title.replace(/[^A-Za-z0-9]+/g, "-")}`,
    title,
    tableKind,
    columns: columns.map((entry) =>
      createColumn(entry.kind, entry.title, entry.values),
    ),
  };
}

function appendComputedColumn(
  project: Project,
  sheetId: string,
  title: string,
  values: Cell[],
  kind: Column["kind"] = "y",
): { project: Project; columnId: string } {
  let next = projectReducer(project, {
    type: "data/addColumn",
    sheetId,
    kind,
  });
  const withColumn = sheetOf(next, sheetId);
  const columnId = withColumn.columns[withColumn.columns.length - 1].id;
  next = projectReducer(next, {
    type: "data/setColumnTitle",
    sheetId,
    columnId,
    title,
  });
  values.forEach((value, rowIndex) => {
    next = projectReducer(next, {
      type: "data/setCell",
      sheetId,
      columnId,
      rowIndex,
      value,
    });
  });
  return { project: next, columnId };
}

function addDerived(
  project: Project,
  sheetId: string,
  sourceColumnId: string,
  transform: ColumnTransform,
): { project: Project; column: Column } {
  const next = projectReducer(project, {
    type: "column/addDerived",
    sheetId,
    columnId: sourceColumnId,
    transform,
  });
  const sheet = sheetOf(next, sheetId);
  const derived = sheet.columns.find(
    (entry) =>
      entry.derivedFrom?.columnId === sourceColumnId &&
      entry.derivedFrom.transform === transform,
  );
  if (derived === undefined) throw new Error(`missing ${transform} column`);
  return { project: next, column: derived };
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sd(values: readonly number[]): number {
  const avg = mean(values);
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - avg) ** 2, 0) /
      (values.length - 1),
  );
}

function quantileType7(values: readonly number[], probability: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const h = (sorted.length - 1) * probability;
  const lower = Math.floor(h);
  const upper = Math.ceil(h);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (h - lower) * (sorted[upper] - sorted[lower]);
}

function expectRel(actual: number, expected: number, rel = 2e-3): void {
  expect(Number.isFinite(actual), `not finite: ${actual}`).toBe(true);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
    rel * Math.max(Math.abs(expected), 1e-12),
  );
}

function expectClose(actual: number, expected: number, tol = 1e-8): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol);
}

/* ------------------------------------------------------------------ */
/* analysis / graph helpers                                            */
/* ------------------------------------------------------------------ */

const BASE_OPTIONS: AnalysisOptions = {
  ciWidth: 95,
  welch: true,
  tails: 2,
  mu: 0,
  correlationMethod: "pearson",
  nlregModel: "fourPL",
};

const EMPTY_SEL: AnalysisSelection = {
  primary: null,
  secondary: null,
  tertiary: null,
  many: [],
  time: null,
  status: null,
  group: null,
  subject: null,
  weights: null,
};

function analysisRequest(
  key: string,
  methodId: string,
  table: SheetData,
  selection: Partial<AnalysisSelection>,
  options: Partial<AnalysisOptions> = {},
): RRequest {
  const def = methodById(methodId);
  if (def === undefined) throw new Error(`missing method ${methodId}`);
  const request = buildAnalysisRequest(
    def,
    table,
    { ...EMPTY_SEL, ...selection },
    { ...BASE_OPTIONS, ...options },
  );
  return { key, method: request.method, params: request.params };
}

function graphSpec(
  graphType: GraphSpec["graphType"],
  xColumnId: string | null,
  yColumnIds: string[],
  groupColumnId: string | null = null,
): GraphSpec {
  return {
    ...createEmptyGraphSpec(graphType),
    xColumnId,
    yColumnIds,
    groupColumnId,
    style: createDefaultGraphStyle(),
  };
}

function plot(
  spec: GraphSpec,
  table: SheetData,
  project: Project = projectWith(table),
): PlotModel {
  const result = buildPlotModel(spec, table, project);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return result.model;
}

function trace(model: PlotModel, index: number): Plotly.Data {
  const entry = model.data[index];
  if (entry === undefined) throw new Error(`missing trace ${index}`);
  return entry;
}

function traceY(model: PlotModel, index: number): number[] {
  const data = trace(model, index) as Plotly.PlotData;
  return (data.y as number[]).filter((value) => typeof value === "number");
}

function resultSheet(
  id: string,
  title: string,
  method: string,
  tableId: string,
  params: unknown,
  output: unknown,
): SheetResults {
  return {
    type: "Results",
    id,
    title,
    analysis: { method, tableId, params },
    output,
  };
}

function renderResult(sheet: SheetResults, project: Project): string {
  return renderToStaticMarkup(
    createElement(ResultsView, {
      sheet,
      project,
      sigDigits: 5,
      onSigDigitsChange: () => undefined,
      onOpenSheet: () => undefined,
    }),
  );
}

function rowBySource(result: RResult, source: string): RResult {
  const row = (result.rows as RResult[]).find(
    (entry) => entry.source === source,
  );
  if (row === undefined) throw new Error(`missing ANOVA row ${source}`);
  return row;
}

const evidence: Record<string, unknown> = {
  batch: "complex-9",
  workflows: "C079-C088",
  generatedAt: new Date().toISOString(),
};

/* ------------------------------- C079 ------------------------------ */
// Freeze-thaw: native percentOfMax is column scaling, not a row-wise
// percent-of-baseline ratio. The per-row ratio is materialized manually.
const c079 = importCsv("c079_freeze_thaw.csv", "C079 freeze-thaw", [
  "label",
  "y",
  "y",
  "y",
  "y",
]);
let c079Project = projectWith(c079);
const c079Cycles = ["Cycle0", "Cycle1", "Cycle2", "Cycle3"];
const c079PctIds: Record<string, string> = {};
for (const cycle of c079Cycles.slice(1)) {
  const baseline = numbers(column(c079, "Cycle0"));
  const values = numbers(column(c079, cycle));
  const appended = appendComputedColumn(
    c079Project,
    c079.id,
    `${cycle} percent of Cycle0`,
    values.map((value, index) => (100 * value) / baseline[index]),
  );
  c079Project = appended.project;
  c079PctIds[cycle] = appended.columnId;
}
const c079PctMax = addDerived(
  c079Project,
  c079.id,
  column(c079, "Cycle3").id,
  "percentOfMax",
);
c079Project = c079PctMax.project;
const c079PctTables: Record<string, SheetData> = {};
for (const cycle of c079Cycles.slice(1)) {
  const sheet = sheetOf(c079Project, c079.id);
  const table = makeTable(`C079 ${cycle} percent baseline`, [
    { title: "Sample", kind: "label", values: c079Cycles.map(() => "") },
    {
      title: `${cycle} percent of Cycle0`,
      kind: "y",
      values: column(sheet, `${cycle} percent of Cycle0`).values,
    },
  ]);
  c079PctTables[cycle] = table;
  add(
    analysisRequest(`c079_desc_${cycle}`, "describe", table, {
      primary: column(table, `${cycle} percent of Cycle0`).id,
    }),
  );
  add(
    analysisRequest(
      `c079_accept_${cycle}`,
      "ttestOne",
      table,
      { primary: column(table, `${cycle} percent of Cycle0`).id },
      { mu: 90 },
    ),
  );
}
add(
  analysisRequest("c079_rm", "anovaRepeated", c079, {
    many: c079Cycles.map((cycle) => column(c079, cycle).id),
    subject: column(c079, "Sample").id,
  }),
);
for (const [a, b] of [
  ["Cycle0", "Cycle1"],
  ["Cycle0", "Cycle2"],
  ["Cycle0", "Cycle3"],
  ["Cycle1", "Cycle2"],
  ["Cycle1", "Cycle3"],
  ["Cycle2", "Cycle3"],
]) {
  add(
    analysisRequest(`c079_pair_${a}_${b}`, "ttestPaired", c079, {
      primary: column(c079, a).id,
      secondary: column(c079, b).id,
    }),
  );
}
const c079Bar = graphSpec(
  "bar",
  null,
  c079Cycles.map((cycle) => column(c079, cycle).id),
);

/* ------------------------------- C080 ------------------------------ */
const c080 = importCsv("c080_bench_stability.csv", "C080 bench stability", [
  "label",
  "y",
  "y",
]);
const c080Time = numbers(column(c080, "Time_h"));
const c080Conc = numbers(column(c080, "Concentration"));
const c080BaselineMean = mean(
  c080Conc.filter((_, index) => c080Time[index] === 0),
);
const c080PercentAll = c080Conc.map((value) => (100 * value) / c080BaselineMean);
let c080Project = projectWith(c080);
const c080PercentColumn = appendComputedColumn(
  c080Project,
  c080.id,
  "Percent remaining (manual baseline ratio)",
  c080PercentAll,
);
c080Project = c080PercentColumn.project;
add(
  analysisRequest(
    "c080_decay",
    "nlreg",
    c080,
    {
      primary: column(c080, "Time_h").id,
      secondary: column(c080, "Concentration").id,
    },
    { nlregModelExtended: "exponentialDecay" },
  ),
);
const c080Times = [0, 2, 4, 8];
const c080PctTables: Record<number, SheetData> = {};
for (const time of c080Times) {
  const table = makeTable(`C080 percent remaining ${time}h`, [
    {
      title: "Percent remaining",
      kind: "y",
      values: c080PercentAll.filter((_, index) => c080Time[index] === time),
    },
  ]);
  c080PctTables[time] = table;
  add(
    analysisRequest(`c080_desc_${time}`, "describe", table, {
      primary: column(table, "Percent remaining").id,
    }),
  );
  add(
    analysisRequest(
      `c080_accept_${time}`,
      "ttestOne",
      table,
      { primary: column(table, "Percent remaining").id },
      { mu: 80 },
    ),
  );
}
const c080Scatter = graphSpec(
  "scatter",
  column(c080, "Time_h").id,
  [column(c080, "Concentration").id],
);

/* ------------------------------- C081 ------------------------------ */
const c081 = importCsv("c081_dilution_linearity.csv", "C081 dilution linearity", [
  "label",
  "y",
  "y",
  "y",
]);
const c081Expected = numbers(column(c081, "Expected"));
const c081Observed = numbers(column(c081, "Observed"));
const c081Recovery = c081Observed.map(
  (value, index) => (100 * value) / c081Expected[index],
);
let c081Project = projectWith(c081);
const c081RecoveryColumn = appendComputedColumn(
  c081Project,
  c081.id,
  "Recovery percent (manual ratio)",
  c081Recovery,
);
c081Project = c081RecoveryColumn.project;
const c081PctMax = addDerived(
  c081Project,
  c081.id,
  column(c081, "Observed").id,
  "percentOfMax",
);
c081Project = c081PctMax.project;
add(
  analysisRequest("c081_lin", "linreg", c081, {
    primary: column(c081, "Expected").id,
    secondary: column(c081, "Observed").id,
  }),
);
const c081Factors = [1, 2, 4, 8, 16];
const c081Dilutions = numbers(column(c081, "Dilution"));
for (const factor of c081Factors) {
  const table = makeTable(`C081 recovery at ${factor}x`, [
    {
      title: "Recovery",
      kind: "y",
      values: c081Recovery.filter(
        (_, index) => c081Dilutions[index] === factor,
      ),
    },
  ]);
  add(
    analysisRequest(
      `c081_recovery_${factor}`,
      "ttestOne",
      table,
      { primary: column(table, "Recovery").id },
      { mu: 100 },
    ),
  );
}
const c081Samples = [
  ...new Set(column(c081, "Sample").values.map((value) => String(value))),
];
for (const sample of c081Samples) {
  const table = makeTable(`C081 ${sample} recoveries`, [
    {
      title: "Recovery",
      kind: "y",
      values: c081Recovery.filter(
        (_, index) => String(column(c081, "Sample").values[index]) === sample,
      ),
    },
  ]);
  add(
    analysisRequest(
      `c081_sample_${sample}`,
      "ttestOne",
      table,
      { primary: column(table, "Recovery").id },
      { mu: 100 },
    ),
  );
}
const c081Scatter: GraphSpec = {
  ...graphSpec(
    "scatter",
    column(c081, "Expected").id,
    [column(c081, "Observed").id],
  ),
  annotations: [
    {
      kind: "line",
      axis: "xy",
      x: 0,
      y: 0,
      x2: 200,
      y2: 200,
      text: "Identity (y = x)",
    },
  ],
};

/* ------------------------------- C082 ------------------------------ */
const c082 = importCsv("c082_matrix_effect.csv", "C082 matrix effect", [
  "label",
  "label",
  "y",
  "y",
]);
const c082Spike = numbers(column(c082, "Spike"));
const c082Measured = numbers(column(c082, "Measured"));
const c082Recovery = c082Measured.map(
  (value, index) => (100 * value) / c082Spike[index],
);
let c082Project = projectWith(c082);
const c082RecoveryColumn = appendComputedColumn(
  c082Project,
  c082.id,
  "Recovery percent (manual ratio)",
  c082Recovery,
);
c082Project = c082RecoveryColumn.project;
add(
  analysisRequest(
    "c082_ancova_interaction",
    "ancova",
    c082,
    {
      primary: column(c082, "Measured").id,
      secondary: column(c082, "Spike").id,
      tertiary: column(c082, "Matrix").id,
    },
    { interaction: true },
  ),
);
add(
  analysisRequest("c082_ancova_additive", "ancova", c082, {
    primary: column(c082, "Measured").id,
    secondary: column(c082, "Spike").id,
    tertiary: column(c082, "Matrix").id,
  }),
);
const c082MatrixValues = column(c082, "Matrix").values.map(String);
for (const matrix of ["Buffer", "Serum"]) {
  const indices = c082MatrixValues
    .map((value, index) => (value === matrix ? index : -1))
    .filter((index) => index >= 0);
  const matrixTable = makeTable(`C082 ${matrix}`, [
    {
      title: "Spike",
      kind: "y",
      values: indices.map((index) => c082Spike[index]),
    },
    {
      title: "Measured",
      kind: "y",
      values: indices.map((index) => c082Measured[index]),
    },
    {
      title: "Recovery",
      kind: "y",
      values: indices.map((index) => c082Recovery[index]),
    },
  ]);
  add(
    analysisRequest(`c082_lin_${matrix}`, "linreg", matrixTable, {
      primary: column(matrixTable, "Spike").id,
      secondary: column(matrixTable, "Measured").id,
    }),
  );
  add(
    analysisRequest(
      `c082_recovery_${matrix}`,
      "ttestOne",
      matrixTable,
      { primary: column(matrixTable, "Recovery").id },
      { mu: 100 },
    ),
  );
}
const c082BufferSeries = appendComputedColumn(
  c082Project,
  c082.id,
  "Buffer measured (manual matrix series)",
  c082Measured.map((value, index) =>
    c082MatrixValues[index] === "Buffer" ? value : null,
  ),
);
c082Project = c082BufferSeries.project;
const c082SerumSeries = appendComputedColumn(
  c082Project,
  c082.id,
  "Serum measured (manual matrix series)",
  c082Measured.map((value, index) =>
    c082MatrixValues[index] === "Serum" ? value : null,
  ),
);
c082Project = c082SerumSeries.project;
// XY scatter has no label-series split; matrix-specific Y columns are the
// manual workaround for two overlaid regression series.
const c082Scatter = graphSpec(
  "scatter",
  column(c082, "Spike").id,
  [c082BufferSeries.columnId, c082SerumSeries.columnId],
);

/* ------------------------------- C083 ------------------------------ */
const c083 = importCsv("c083_precision.csv", "C083 inter-day precision", [
  "label",
  "label",
  "label",
  "label",
  "y",
  "y",
]);
const c083Levels = column(c083, "Level").values.map(String);
const c083LevelTables: Record<string, SheetData> = {};
for (const level of ["Low", "High"]) {
  const indices = c083Levels
    .map((value, index) => (value === level ? index : -1))
    .filter((index) => index >= 0);
  const table = makeTable(`C083 ${level}`, [
    {
      title: "Day",
      kind: "label",
      values: indices.map((index) => column(c083, "Day").values[index]),
    },
    {
      title: "Operator",
      kind: "label",
      values: indices.map((index) => column(c083, "Operator").values[index]),
    },
    {
      title: "Value",
      kind: "y",
      values: indices.map((index) => column(c083, "Value").values[index]),
    },
  ]);
  c083LevelTables[level] = table;
  add(
    analysisRequest(`c083_two_${level}`, "anovaTwo", table, {
      primary: column(table, "Value").id,
      secondary: column(table, "Day").id,
      tertiary: column(table, "Operator").id,
    }),
  );
  add(
    analysisRequest(`c083_desc_${level}`, "describe", table, {
      primary: column(table, "Value").id,
    }),
  );
}
const c083HighBox = graphSpec(
  "box",
  null,
  [column(c083LevelTables.High, "Value").id],
  column(c083LevelTables.High, "Day").id,
);

/* ------------------------------- C084 ------------------------------ */
const c084 = importCsv("c084_lod_loq.csv", "C084 LOD LOQ", [
  "label",
  "label",
  "label",
  "y",
  "y",
]);
const c084Types = column(c084, "Type").values.map(String);
const c084Signal = numbers(column(c084, "Signal"));
const c084BlankSignal = c084Signal.filter(
  (_, index) => c084Types[index] === "Blank",
);
const c084BlankMean = mean(c084BlankSignal);
const c084BlankSd = sd(c084BlankSignal);
const c084LodSignal = c084BlankMean + 3 * c084BlankSd;
const c084LoqSignal = c084BlankMean + 10 * c084BlankSd;
let c084Project = projectWith(c084);
const c084LodFlag = appendComputedColumn(
  c084Project,
  c084.id,
  "Above LOD (manual rule flag)",
  c084Signal.map((value) => (value > c084LodSignal ? 1 : 0)),
);
c084Project = c084LodFlag.project;
const c084LoqFlag = appendComputedColumn(
  c084Project,
  c084.id,
  "Above LOQ (manual rule flag)",
  c084Signal.map((value) => (value > c084LoqSignal ? 1 : 0)),
);
c084Project = c084LoqFlag.project;
const c084LodColumn = appendComputedColumn(
  c084Project,
  c084.id,
  "LOD signal (manual mean+3SD)",
  c084Signal.map(() => c084LodSignal),
);
c084Project = c084LodColumn.project;
const c084LoqColumn = appendComputedColumn(
  c084Project,
  c084.id,
  "LOQ signal (manual mean+10SD)",
  c084Signal.map(() => c084LoqSignal),
);
c084Project = c084LoqColumn.project;
const c084ThresholdColumns = [c084LodColumn, c084LoqColumn];
const c084BlankTable = makeTable("C084 blanks", [
  {
    title: "Signal",
    kind: "y",
    values: c084BlankSignal,
  },
]);
const c084CalTable = makeTable("C084 calibrators", [
  {
    title: "Concentration",
    kind: "y",
    values: numbers(column(c084, "Concentration")).filter(
      (_, index) => c084Types[index] === "Calibrator",
    ),
  },
  {
    title: "Signal",
    kind: "y",
    values: c084Signal.filter((_, index) => c084Types[index] === "Calibrator"),
  },
]);
add(
  analysisRequest("c084_blank_desc", "describe", c084BlankTable, {
    primary: column(c084BlankTable, "Signal").id,
  }),
);
add(
  analysisRequest("c084_blank_norm", "normality", c084BlankTable, {
    primary: column(c084BlankTable, "Signal").id,
  }),
);
add(
  analysisRequest("c084_cal_lin", "linreg", c084CalTable, {
    primary: column(c084CalTable, "Concentration").id,
    secondary: column(c084CalTable, "Signal").id,
  }),
);
const c084Scatter = graphSpec(
  "scatter",
  column(c084, "Concentration").id,
  [
    column(c084, "Signal").id,
    c084ThresholdColumns[0].columnId,
    c084ThresholdColumns[1].columnId,
  ],
);

/* ------------------------------- C085 ------------------------------ */
const c085 = importCsv("c085_plate_triplicates.csv", "C085 triplicate audit", [
  "label",
  "y",
  "y",
  "y",
]);
const c085PlateTables: Record<string, SheetData> = {};
const c085Rows: number[][] = [];
for (let rowIndex = 0; rowIndex < c085.columns[0].values.length; rowIndex += 1) {
  const plate = String(column(c085, "Plate").values[rowIndex]);
  const values = ["Rep1", "Rep2", "Rep3"].map((name) =>
    Number(column(c085, name).values[rowIndex]),
  );
  c085Rows.push(values);
  const table = makeTable(`C085 ${plate}`, [
    { title: "Rep1", kind: "y", values: [values[0]] },
    { title: "Rep2", kind: "y", values: [values[1]] },
    { title: "Rep3", kind: "y", values: [values[2]] },
  ]);
  c085PlateTables[plate] = table;
  // One row per plate means one real Grubbs dispatch per triplicate set.
  const valuesColumn = makeTable(`C085 ${plate} values`, [
    { title: "Triplicate", kind: "y", values },
  ]);
  add(
    analysisRequest(`c085_grubbs_${plate}`, "grubbs", valuesColumn, {
      primary: column(valuesColumn, "Triplicate").id,
    }),
  );
  add({
    key: `c085_grubbs_one_${plate}`,
    method: "grubbs",
    params: { values, twoSided: false },
  });
}
const c085Grouped = graphSpec(
  "groupedBar",
  column(c085, "Plate").id,
  ["Rep1", "Rep2", "Rep3"].map((name) => column(c085, name).id),
);

/* ------------------------------- C086 ------------------------------ */
const c086 = importCsv("c086_reader_comparison.csv", "C086 reader comparison", [
  "label",
  "y",
  "y",
]);
const c086A = numbers(column(c086, "ReaderA"));
const c086B = numbers(column(c086, "ReaderB"));
const c086Mean = c086A.map((value, index) => (value + c086B[index]) / 2);
const c086Diff = c086A.map((value, index) => value - c086B[index]);
let c086Project = projectWith(c086);
const c086MeanColumn = appendComputedColumn(
  c086Project,
  c086.id,
  "BA mean (manual axis)",
  c086Mean,
);
c086Project = c086MeanColumn.project;
const c086DiffColumn = appendComputedColumn(
  c086Project,
  c086.id,
  "BA difference A-B (manual axis)",
  c086Diff,
);
c086Project = c086DiffColumn.project;
add(
  analysisRequest("c086_deming", "deming", c086, {
    primary: column(c086, "ReaderA").id,
    secondary: column(c086, "ReaderB").id,
  }),
);
add(
  analysisRequest("c086_pb", "passingBablok", c086, {
    primary: column(c086, "ReaderA").id,
    secondary: column(c086, "ReaderB").id,
  }),
);
add(
  analysisRequest("c086_ba", "blandAltman", c086, {
    primary: column(c086, "ReaderA").id,
    secondary: column(c086, "ReaderB").id,
  }),
);
add(
  analysisRequest("c086_corr", "corrmatrix", c086, {
    many: [column(c086, "ReaderA").id, column(c086, "ReaderB").id],
  }),
);
const c086Comparison = graphSpec(
  "scatter",
  column(c086, "ReaderA").id,
  [column(c086, "ReaderB").id],
);
const c086BaPlot = graphSpec(
  "scatter",
  c086MeanColumn.columnId,
  [c086DiffColumn.columnId],
);

/* ------------------------------- C087 ------------------------------ */
const c087 = importCsv("c087_robustness_doe.csv", "C087 robustness DoE", [
  "label",
  "y",
  "y",
  "y",
]);
const c087AnovaTable = makeTable("C087 ANOVA layout", [
  {
    title: "pH",
    kind: "label",
    values: column(c087, "pH").values.map((value) => String(value)),
  },
  {
    title: "Temperature",
    kind: "label",
    values: column(c087, "Temperature").values.map((value) => String(value)),
  },
  {
    title: "Activity",
    kind: "y",
    values: column(c087, "Activity").values,
  },
]);
add(
  analysisRequest(
    "c087_two",
    "anovaTwo",
    c087AnovaTable,
    {
      primary: column(c087AnovaTable, "Activity").id,
      secondary: column(c087AnovaTable, "pH").id,
      tertiary: column(c087AnovaTable, "Temperature").id,
    },
    { pAdj: "tukey" },
  ),
);
const c087TempValues = column(c087AnovaTable, "Temperature").values.map(String);
const c087ActivityValues = numbers(column(c087AnovaTable, "Activity"));
let c087Project = projectWith(c087AnovaTable);
const c087TempSeries: Record<string, string> = {};
for (const temperature of ["35", "39"]) {
  const series = appendComputedColumn(
    c087Project,
    c087AnovaTable.id,
    `${temperature} C activity (manual series)`,
    c087ActivityValues.map((value, index) =>
      c087TempValues[index] === temperature ? value : null,
    ),
  );
  c087Project = series.project;
  c087TempSeries[temperature] = series.columnId;
}
const c087Grouped = graphSpec(
  "groupedBar",
  column(c087AnovaTable, "pH").id,
  [c087TempSeries["35"], c087TempSeries["39"]],
  column(c087AnovaTable, "pH").id,
);

/* ------------------------------- C088 ------------------------------ */
const c088 = importCsv("c088_reference_donors.csv", "C088 reference donors", [
  "label",
  "y",
]);
const c088Donors = column(c088, "Donor").values.map(String);
const c088Values = numbers(column(c088, "Value"));
let c088CleanTable: SheetData | undefined;
add(
  analysisRequest("c088_desc", "describe", c088, {
    primary: column(c088, "Value").id,
  }),
);
add(
  analysisRequest("c088_norm", "normality", c088, {
    primary: column(c088, "Value").id,
  }),
);
add(
  analysisRequest("c088_rout", "routOutlier", c088, {
    primary: column(c088, "Value").id,
  }),
);
const c088Box = graphSpec("box", null, [column(c088, "Value").id]);

/* ------------------------------------------------------------------ */
/* tests                                                               */
/* ------------------------------------------------------------------ */

describe("C079 freeze-thaw stability", () => {
  it("distinguishes native column scaling from per-row baseline ratios", () => {
    const sheet = sheetOf(c079Project, c079.id);
    const native = numbers(column(sheet, "Cycle3 (% of max)"));
    const cycle0 = numbers(column(c079, "Cycle0"));
    const cycle3 = numbers(column(c079, "Cycle3"));
    const manual = numbers(column(sheet, "Cycle3 percent of Cycle0"));
    const max = Math.max(...cycle3);
    expectRel(native[0], (100 * cycle3[0]) / max, 1e-12);
    expectRel(manual[0], (100 * cycle3[0]) / cycle0[0], 1e-12);
    expect(native[0]).not.toBe(manual[0]);
  });

  it("runs real repeated-measures ANOVA and paired follow-ups", () => {
    const rm = rResult("c079_rm");
    expectRel(Number(rm.f), 191.5532, 1e-4);
    expect(Number(rm.df1)).toBe(3);
    expect(Number(rm.df2)).toBe(27);
    expect(Number(rm.p)).toBeLessThan(1e-15);
    const means = new Map(
      (rm.groupStats as RResult[]).map((entry) => [
        String(entry.name),
        Number(entry.mean),
      ]),
    );
    expectRel(means.get("Cycle0")!, mean(numbers(column(c079, "Cycle0"))), 1e-10);
    expectRel(means.get("Cycle3")!, mean(numbers(column(c079, "Cycle3"))), 1e-10);

    const pairKeys = [
      "c079_pair_Cycle0_Cycle1",
      "c079_pair_Cycle0_Cycle2",
      "c079_pair_Cycle0_Cycle3",
      "c079_pair_Cycle1_Cycle2",
      "c079_pair_Cycle1_Cycle3",
      "c079_pair_Cycle2_Cycle3",
    ];
    const pairP = pairKeys.map((key) => Number(rResult(key).p));
    expect(pairP[0]).toBeGreaterThan(0.05);
    expect(Math.min(...pairP.slice(1))).toBeLessThan(0.001);
    const bonferroni = pairP.map((p) => Math.min(1, p * pairP.length));
    expect(bonferroni[0]).toBeGreaterThan(0.05);
    expect(Math.max(...bonferroni.slice(1))).toBeLessThan(0.001);
  });

  it("makes the 90%-of-baseline acceptance decision with native CIs", () => {
    const decisions: Record<string, unknown> = {};
    for (const cycle of c079Cycles.slice(1)) {
      const desc = rResult(`c079_desc_${cycle}`);
      const accept = rResult(`c079_accept_${cycle}`);
      expectRel(
        Number(desc.mean),
        mean(numbers(column(sheetOf(c079Project, c079.id), `${cycle} percent of Cycle0`))),
        1e-10,
      );
      expect(Number(desc.ciLow)).toBeLessThan(Number(desc.mean));
      expect(Number(desc.ciHigh)).toBeGreaterThan(Number(desc.mean));
      decisions[cycle] = {
        mean: Number(desc.mean),
        ciLow: Number(desc.ciLow),
        ciHigh: Number(desc.ciHigh),
        pVs90: Number(accept.p),
        pass: Number(desc.ciLow) >= 90,
      };
    }
    expect((decisions.Cycle1 as RResult).pass).toBe(true);
    expect((decisions.Cycle2 as RResult).pass).toBe(true);
    expect((decisions.Cycle3 as RResult).pass).toBe(false);
    expect(Number(rResult("c079_desc_Cycle3").ciHigh)).toBeLessThan(90);
    evidence.c079 = {
      decisions,
      rmP: Number(rResult("c079_rm").p),
      posthoc: "No native RM Tukey; six paired t-tests with manual Bonferroni",
    };
  });

  it("builds a real multi-series bar graph and renders the RM result", () => {
    const model = plot(c079Bar, c079);
    expect(model.data).toHaveLength(4);
    for (let index = 0; index < 4; index += 1) {
      expect(traceY(model, index)).toHaveLength(10);
    }
    const sheet = resultSheet(
      "c079-rm-results",
      "C079 RM ANOVA",
      "anovaRepeated",
      c079.id,
      {},
      rResult("c079_rm"),
    );
    const html = renderResult(sheet, {
      ...projectWith(c079),
      sheets: [c079, sheet],
    });
    expect(html).toContain("Cycle0");
    expect(html).toContain("Cycle3");
  });
});

describe("C080 bench stability", () => {
  it("fits the real exponential-decay model and derives k/half-life manually", () => {
    const fit = rResult("c080_decay");
    expect(fit.converged).toBe(true);
    expect(Number(fit.r2)).toBeGreaterThan(0.95);
    const params = new Map(
      (fit.params as RResult[]).map((entry) => [String(entry.name), entry]),
    );
    const lrc = Number(params.get("lrc")!.estimate);
    const k = Math.exp(lrc);
    const halfLife = Math.log(2) / k;
    expect(k).toBeGreaterThan(0);
    expect(halfLife).toBeGreaterThan(0);
    expect(Number.isFinite(halfLife)).toBe(true);
    expect(params.has("k")).toBe(false);
    expect(params.has("halfLife")).toBe(false);
    evidence.c080Fit = {
      r2: Number(fit.r2),
      lrc,
      k,
      halfLife,
      asymCiLow: params.get("Asym")!.ciLow,
      note: "k and half-life are manual exp(lrc) and ln(2)/k; no native derived-parameter CI",
    };
  });

  it("computes percent remaining with CI and flags the 8 h timepoint", () => {
    const decisions: Record<string, unknown> = {};
    for (const time of c080Times) {
      const pct = c080PercentAll.filter(
        (_, index) => c080Time[index] === time,
      );
      const desc = rResult(`c080_desc_${time}`);
      expectRel(Number(desc.mean), mean(pct), 1e-10);
      expectRel(Number(desc.sd), sd(pct), 1e-10);
      const accept = rResult(`c080_accept_${time}`);
      decisions[time] = {
        mean: Number(desc.mean),
        ciLow: Number(desc.ciLow),
        ciHigh: Number(desc.ciHigh),
        pVs80: Number(accept.p),
        pass: Number(desc.ciLow) >= 80,
      };
    }
    expect((decisions[0] as RResult).pass).toBe(true);
    expect((decisions[2] as RResult).pass).toBe(true);
    expect((decisions[4] as RResult).pass).toBe(true);
    expect((decisions[8] as RResult).pass).toBe(false);
    expect(Number(rResult("c080_desc_8").ciHigh)).toBeLessThan(80);
    evidence.c080 = decisions;
  });

  it("builds the decay scatter and renders nonlinear parameters", () => {
    const model = plot(c080Scatter, c080);
    expect(model.data).toHaveLength(1);
    expect(traceY(model, 0)).toHaveLength(24);
    const sheet = resultSheet(
      "c080-decay-results",
      "C080 exponential decay",
      "nlreg",
      c080.id,
      {},
      rResult("c080_decay"),
    );
    const html = renderResult(sheet, {
      ...projectWith(c080),
      sheets: [c080, sheet],
    });
    expect(html).toContain("Asym");
    expect(html).toContain("R0");
  });
});

describe("C081 dilution linearity", () => {
  it("uses native percent-of-max only as a probe; recovery is a manual ratio", () => {
    const sheet = sheetOf(c081Project, c081.id);
    const native = numbers(column(sheet, "Observed (% of max)"));
    const recovery = numbers(column(sheet, "Recovery percent (manual ratio)"));
    expectRel(native[0], (100 * c081Observed[0]) / Math.max(...c081Observed), 1e-12);
    expectRel(recovery[0], (100 * c081Observed[0]) / c081Expected[0], 1e-12);
    expect(native[0]).not.toBe(recovery[0]);
  });

  it("tests slope against 1 by CI containment, not the native slope=0 p-value", () => {
    const fit = rResult("c081_lin");
    const slope = Number(fit.slope);
    const low = Number(fit.ciSlopeLow);
    const high = Number(fit.ciSlopeHigh);
    expect(Number(fit.r2)).toBeGreaterThan(0.99);
    expect(low).toBeGreaterThan(1);
    expect(high).toBeGreaterThan(1);
    expect(Number(fit.p)).toBeLessThan(1e-10); // H0: slope = 0, not slope = 1
    expectRel(slope, 1.014902, 1e-4);
    evidence.c081Slope = {
      slope,
      low,
      high,
      r2: Number(fit.r2),
      slopeOneInCi: low < 1 && high > 1,
      nativePTestsSlopeZero: true,
      acceptance: "Slope-vs-1 gate fails: the 95% slope CI is wholly above 1",
    };
  });

  it("audits recovery at each dilution and for every sample", () => {
    const decisions: Record<string, unknown> = {};
    for (const factor of c081Factors) {
      const result = rResult(`c081_recovery_${factor}`);
      const meanRecovery = 100 + Number(result.meanDiff);
      decisions[factor] = {
        meanRecovery,
        ciLow: Number(result.ciLow),
        ciHigh: Number(result.ciHigh),
        p: Number(result.p),
        pass: meanRecovery >= 90 && meanRecovery <= 110 && Number(result.p) > 0.05,
      };
    }
    for (const factor of [1, 2, 4, 8]) {
      expect((decisions[factor] as RResult).pass).toBe(true);
    }
    expect((decisions[16] as RResult).pass).toBe(false);
    expect((decisions[16] as RResult).meanRecovery).toBeLessThan(90);
    expect((decisions[16] as RResult).p).toBeLessThan(0.001);
    for (const sample of c081Samples) {
      expect(rResult(`c081_sample_${sample}`).p).toBeDefined();
    }
    evidence.c081 = decisions;
  });

  it("draws the identity line and the regression line on the real graph", () => {
    const fit = rResult("c081_lin");
    const annotated: GraphSpec = {
      ...c081Scatter,
      annotations: [
        ...(c081Scatter.annotations ?? []),
        {
          kind: "line",
          axis: "xy",
          x: 0,
          y: Number(fit.intercept),
          x2: 200,
          y2: Number(fit.intercept) + Number(fit.slope) * 200,
          text: "Fitted regression",
        },
      ],
    };
    const model = plot(annotated, c081);
    expect(model.data).toHaveLength(1);
    expect(traceY(model, 0)).toHaveLength(30);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

describe("C082 matrix effect", () => {
  it("runs the ANCOVA parallel-slope test and rejects a common slope", () => {
    const interaction = rResult("c082_ancova_interaction");
    const coef = new Map(
      (interaction.coefTable as RResult[]).map((entry) => [
        String(entry.name),
        entry,
      ]),
    );
    const interactionTerm = coef.get("x:grpSerum");
    expect(interactionTerm).toBeDefined();
    expect(Number(interactionTerm!.p)).toBeLessThan(1e-20);
    expect(Number(interactionTerm!.estimate)).toBeLessThan(0);
    const additive = rResult("c082_ancova_additive");
    expect((additive.coefTable as RResult[]).length).toBe(3);
    expect(
      (additive.coefTable as RResult[]).some((entry) =>
        String(entry.name).includes(":"),
      ),
    ).toBe(false);
    evidence.c082Ancova = {
      interactionP: Number(interactionTerm!.p),
      interactionEstimate: Number(interactionTerm!.estimate),
      additiveValidUnderNonParallelSlopes: false,
    };
  });

  it("quantifies matrix-specific slopes and recovery bias", () => {
    const decisions: Record<string, unknown> = {};
    for (const matrix of ["Buffer", "Serum"]) {
      const fit = rResult(`c082_lin_${matrix}`);
      const recovery = rResult(`c082_recovery_${matrix}`);
      const meanRecovery = 100 + Number(recovery.meanDiff);
      decisions[matrix] = {
        slope: Number(fit.slope),
        slopeCiLow: Number(fit.ciSlopeLow),
        slopeCiHigh: Number(fit.ciSlopeHigh),
        meanRecovery,
        recoveryCiLow: Number(recovery.ciLow),
        recoveryCiHigh: Number(recovery.ciHigh),
        p: Number(recovery.p),
      };
    }
    const buffer = decisions.Buffer as RResult;
    const serum = decisions.Serum as RResult;
    expect(Number(buffer.slopeCiLow)).toBeLessThan(1);
    expect(Number(buffer.slopeCiHigh)).toBeGreaterThan(1);
    expect(Number(serum.slopeCiHigh)).toBeLessThan(1);
    expect(Number(buffer.meanRecovery)).toBeGreaterThan(90);
    expect(Number(buffer.meanRecovery)).toBeLessThan(110);
    expect(Number(buffer.p)).toBeGreaterThan(0.05);
    expect(Number(serum.meanRecovery)).toBeLessThan(90);
    expect(Number(serum.p)).toBeLessThan(1e-10);
    evidence.c082 = {
      decisions,
      acceptance: "Buffer passes 90-110% recovery; serum fails and slopes are non-parallel",
    };
  });

  it("builds grouped matrix scatter with manually annotated fits", () => {
    const buffer = rResult("c082_lin_Buffer");
    const serum = rResult("c082_lin_Serum");
    const annotated: GraphSpec = {
      ...c082Scatter,
      annotations: [buffer, serum].map((fit, index) => ({
        kind: "line" as const,
        axis: "xy" as const,
        x: 0,
        y: Number(fit.intercept),
        x2: 200,
        y2: Number(fit.intercept) + Number(fit.slope) * 200,
        text: index === 0 ? "Buffer fit" : "Serum fit",
      })),
    };
    const model = plot(annotated, sheetOf(c082Project, c082.id), c082Project);
    expect(model.data).toHaveLength(2);
    expect(traceY(model, 0)).toHaveLength(24);
    expect(traceY(model, 1)).toHaveLength(24);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

describe("C083 inter-day precision", () => {
  it("runs real two-way ANOVA at both levels", () => {
    const low = rResult("c083_two_Low");
    const high = rResult("c083_two_High");
    for (const result of [low, high]) {
      expect(Number(rowBySource(result, "A").p)).toBeLessThan(0.05);
      expect(Number(rowBySource(result, "B").p)).toBeLessThan(0.05);
      expect(Number(rowBySource(result, "A:B interaction").p)).toBeLessThan(0.05);
      expect(Number(rowBySource(result, "Residuals").df)).toBe(9);
      expect(Number(result.r2)).toBeGreaterThan(0.9);
    }
  });

  it("derives random-effect variance components manually from native MS", () => {
    const components: Record<string, unknown> = {};
    for (const level of ["Low", "High"]) {
      const result = rResult(`c083_two_${level}`);
      const msA = Number(rowBySource(result, "A").ms);
      const msB = Number(rowBySource(result, "B").ms);
      const msAB = Number(rowBySource(result, "A:B interaction").ms);
      const msResidual = Number(rowBySource(result, "Residuals").ms);
      const residual = msResidual;
      const interaction = Math.max(0, (msAB - msResidual) / 2);
      const operator = Math.max(0, (msB - msAB) / (3 * 2));
      const day = Math.max(0, (msA - msAB) / (3 * 2));
      const values = numbers(column(c083LevelTables[level], "Value"));
      const cv = (100 * sd(values)) / mean(values);
      const desc = rResult(`c083_desc_${level}`);
      expectRel(Number(desc.mean), mean(values), 1e-10);
      expectRel(Number(desc.sd), sd(values), 1e-10);
      expect(result.varianceComponents).toBeUndefined();
      components[level] = { day, operator, interaction, residual, cv };
    }
    const low = components.Low as RResult;
    const high = components.High as RResult;
    expect(Number(low.operator)).toBeGreaterThan(Number(low.day));
    expect(Number(high.day)).toBeGreaterThan(Number(high.operator));
    expect(Number(low.cv)).toBeGreaterThan(0);
    expect(Number(high.cv)).toBeGreaterThan(0);
    evidence.c083 = {
      components,
      note: "Expected-MS random-effect decomposition and CV% are manual; native output stops at SS/MS/df/F/p",
    };
  });

  it("builds the real grouped/box precision graph", () => {
    const model = plot(c083HighBox, c083LevelTables.High);
    expect(model.data.length).toBeGreaterThanOrEqual(1);
    expect(
      model.data.reduce((sum, entry) => sum + ((entry as Plotly.PlotData).y as number[]).length, 0),
    ).toBe(18);
  });
});

describe("C084 LOD/LOQ estimation", () => {
  it("matches native blank descriptives and Shapiro-Wilk", () => {
    const desc = rResult("c084_blank_desc");
    expect(Number(desc.n)).toBe(12);
    expectRel(Number(desc.mean), c084BlankMean, 1e-10);
    expectRel(Number(desc.sd), c084BlankSd, 1e-10);
    expect(Number(rResult("c084_blank_norm").p)).toBeGreaterThan(0.05);
    expectRel(c084LodSignal, Number(desc.mean) + 3 * Number(desc.sd), 1e-12);
    expectRel(c084LoqSignal, Number(desc.mean) + 10 * Number(desc.sd), 1e-12);
  });

  it("derives LOD/LOQ concentrations and audits detection rates manually", () => {
    const fit = rResult("c084_cal_lin");
    const slope = Number(fit.slope);
    const intercept = Number(fit.intercept);
    const lodConcentration = (c084LodSignal - intercept) / slope;
    const loqConcentration = (c084LoqSignal - intercept) / slope;
    expectRel(lodConcentration, 0.1764738, 1e-3);
    expectRel(loqConcentration, 0.531012, 1e-3);
    const concentrations = numbers(column(c084, "Concentration"));
    const rates = [0.1, 0.2, 0.5, 1, 2, 5].map((level) => {
      const indices = concentrations
        .map((value, index) =>
          c084Types[index] === "Calibrator" && value === level ? index : -1,
        )
        .filter((index) => index >= 0);
      return {
        level,
        lod: indices.filter((index) => c084Signal[index] > c084LodSignal).length /
          indices.length,
        loq: indices.filter((index) => c084Signal[index] > c084LoqSignal).length /
          indices.length,
      };
    });
    const at = (level: number) => rates.find((entry) => entry.level === level)!;
    expect(at(0.1).lod).toBe(0);
    expect(at(0.2).lod).toBeCloseTo(5 / 6, 10);
    expect(at(0.5).loq).toBeCloseTo(0.5, 10);
    expect(at(1).loq).toBe(1);
    expect(at(5).loq).toBe(1);
    const blankFlags = numbers(
      column(sheetOf(c084Project, c084.id), "Above LOD (manual rule flag)"),
    ).filter((_, index) => c084Types[index] === "Blank");
    expect(blankFlags.every((flag) => flag === 0)).toBe(true);
    evidence.c084 = {
      lodSignal: c084LodSignal,
      loqSignal: c084LoqSignal,
      lodConcentration,
      loqConcentration,
      rates,
      note: "Thresholds are manual mean+3SD/mean+10SD columns; detection flags are manual 0/1 rules",
    };
  });

  it("builds the calibration graph with both manual threshold lines", () => {
    const model = plot(c084Scatter, sheetOf(c084Project, c084.id), c084Project);
    expect(model.data).toHaveLength(3);
    expect(traceY(model, 0)).toHaveLength(48);
    expect(traceY(model, 1)).toHaveLength(48);
    expect(traceY(model, 2)).toHaveLength(48);
  });
});

describe("C085 outlier policy audit", () => {
  it("sweeps all 20 triplicates with real Grubbs dispatches", () => {
    const twoSided: string[] = [];
    const oneSided: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      const plate = `P${String(index + 1).padStart(2, "0")}`;
      if (rResult(`c085_grubbs_${plate}`).isOutlier === true) twoSided.push(plate);
      if (rResult(`c085_grubbs_one_${plate}`).isOutlier === true) {
        oneSided.push(plate);
      }
    }
    expect(twoSided).toEqual(["P02", "P07", "P08"]);
    expect(oneSided).toEqual(["P02", "P07", "P08", "P16"]);
    evidence.c085Sweep = {
      twoSided,
      oneSided,
      twoSidedFalsePositives: ["P02", "P08"],
      oneSidedExtra: "P16",
    };
  });

  it("keeps one-sided and two-sided p/critical values coherent at n=3", () => {
    const two = rResult("c085_grubbs_P07");
    const one = rResult("c085_grubbs_one_P07");
    expect(Number(two.n)).toBe(3);
    expect(Number(two.outlierIndex)).toBe(2);
    expectRel(Number(two.outlierValue), 1.8, 1e-12);
    expect(two.isOutlier).toBe(true);
    expect(one.isOutlier).toBe(true);
    expect(Number(two.g)).toBe(Number(one.g));
    expect(Number(two.critical)).toBeGreaterThan(Number(one.critical));
    expectRel(Number(two.p), 2 * Number(one.p), 1e-10);
    expect(Number(two.p)).toBeLessThan(0.05);
    expect(Number(one.p)).toBeLessThan(0.05);
    evidence.c085P07 = {
      g: Number(two.g),
      twoSidedCritical: Number(two.critical),
      oneSidedCritical: Number(one.critical),
      twoSidedP: Number(two.p),
      oneSidedP: Number(one.p),
    };
  });

  it("justifies only the planted P07 exclusion; tiny-effect flags are not auto-excluded", () => {
    const exclusions = [
      {
        plate: "P07",
        well: "Rep2",
        value: 1.8,
        reason: "Planted assignable high well; Grubbs two-sided p=0.0419",
        exclude: true,
      },
      {
        plate: "P02",
        well: "Rep2",
        reason: "Unadjusted n=3 flag with trivial absolute effect; investigate, do not auto-exclude",
        exclude: false,
      },
      {
        plate: "P08",
        well: "Rep1",
        reason: "Unadjusted n=3 flag with trivial absolute effect; investigate, do not auto-exclude",
        exclude: false,
      },
    ];
    expect(exclusions.filter((entry) => entry.exclude).map((entry) => entry.plate)).toEqual([
      "P07",
    ]);
    evidence.c085Exclusions = exclusions;
    evidence.c085Note =
      "20 two-sided tests have no sweep-level multiplicity control; 2/20 non-planted plates flag. One-sided adds P16.";
  });

  it("builds the triplicate graph and a report containing every sweep result", () => {
    const model = plot(c085Grouped, c085);
    expect(model.data).toHaveLength(3);
    expect(traceY(model, 0)).toHaveLength(20);
    expect(traceY(model, 1)).toHaveLength(20);
    expect(traceY(model, 2)).toHaveLength(20);

    const resultSheets: SheetResults[] = [];
    for (let index = 0; index < 20; index += 1) {
      const plate = `P${String(index + 1).padStart(2, "0")}`;
      resultSheets.push(
        resultSheet(
          `c085-${plate}-results`,
          `C085 ${plate} Grubbs`,
          "grubbs",
          c085.id,
          {},
          rResult(`c085_grubbs_${plate}`),
        ),
      );
    }
    const graphSheet: SheetGraph = {
      type: "Graph",
      id: "c085-triplicates-graph",
      title: "C085 triplicate audit graph",
      tableId: c085.id,
      spec: c085Grouped,
    };
    const project: Project = {
      ...projectWith(c085),
      sheets: [c085, ...resultSheets, graphSheet],
    };
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C085 P07 Grubbs");
    expect(report).toContain("C085 P02 Grubbs");
    expect(report).toContain("C085 P20 Grubbs");
    expect(report.length).toBeGreaterThan(10_000);
    const p07Html = renderResult(resultSheets[6], project);
    expect(p07Html).toContain("1.8");
  });
});

describe("C086 instrument comparison", () => {
  it("runs Deming, Passing-Bablok, Bland-Altman and correlation", () => {
    const deming = rResult("c086_deming");
    const pb = rResult("c086_pb");
    const ba = rResult("c086_ba");
    const corr = rResult("c086_corr");
    expectRel(Number(deming.slope), 1.04806, 1e-4);
    expect(Number(deming.ciSlopeLow)).toBeGreaterThan(1);
    expectRel(Number(pb.slope), 1.050547, 1e-4);
    expect(Number(pb.ciSlopeLow)).toBeGreaterThan(1);
    expect(Number(pb.nSlopes)).toBe(780);
    expectRel(Number(ba.meanDiff), mean(c086Diff), 1e-10);
    expectRel(Number(ba.sdDiff), sd(c086Diff), 1e-10);
    expect(Number(ba.ciLow)).toBeLessThan(0);
    expect(Number(ba.ciHigh)).toBeLessThan(0);
    expectRel(
      Number(ba.loaLow),
      Number(ba.meanDiff) - 1.96 * Number(ba.sdDiff),
      1e-10,
    );
    expectRel(
      Number(ba.loaHigh),
      Number(ba.meanDiff) + 1.96 * Number(ba.sdDiff),
      1e-10,
    );
    expect((ba.pairs as RResult[]).length).toBe(40);
    expectRel(Number((ba.pairs as RResult[])[0].mean), c086Mean[0], 1e-10);
    expectRel(Number((ba.pairs as RResult[])[0].diff), c086Diff[0], 1e-10);
    const pair = (corr.pairs as RResult[])[0];
    expectRel(Number(pair.r), 0.9990988, 1e-4);
    expect(Number(pair.p)).toBeLessThan(1e-40);
    expect(Number(pair.n)).toBe(40);
    evidence.c086 = {
      demingSlope: Number(deming.slope),
      demingCi: [Number(deming.ciSlopeLow), Number(deming.ciSlopeHigh)],
      pbSlope: Number(pb.slope),
      pbCi: [Number(pb.ciSlopeLow), Number(pb.ciSlopeHigh)],
      baBias: Number(ba.meanDiff),
      baLoA: [Number(ba.loaLow), Number(ba.loaHigh)],
      r: Number(pair.r),
      acceptance:
        "Not interchangeable: both slope CIs exclude 1 and BA bias CI excludes 0; high r alone is not agreement",
    };
  });

  it("builds the method-comparison and BA graphs with manual axes/fits", () => {
    const deming = rResult("c086_deming");
    const pb = rResult("c086_pb");
    const minA = Math.min(...c086A);
    const maxA = Math.max(...c086A);
    const comparison: GraphSpec = {
      ...c086Comparison,
      annotations: [
        {
          kind: "line",
          axis: "xy",
          x: minA,
          y: minA,
          x2: maxA,
          y2: maxA,
          text: "Identity",
        },
        {
          kind: "line",
          axis: "xy",
          x: minA,
          y: Number(deming.intercept) + Number(deming.slope) * minA,
          x2: maxA,
          y2: Number(deming.intercept) + Number(deming.slope) * maxA,
          text: "Deming fit",
        },
        {
          kind: "line",
          axis: "xy",
          x: minA,
          y: Number(pb.intercept) + Number(pb.slope) * minA,
          x2: maxA,
          y2: Number(pb.intercept) + Number(pb.slope) * maxA,
          text: "Passing-Bablok fit",
        },
      ],
    };
    const model = plot(comparison, c086);
    expect(model.data).toHaveLength(1);
    expect(traceY(model, 0)).toHaveLength(40);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(3);

    const ba = rResult("c086_ba");
    const minMean = Math.min(...c086Mean);
    const maxMean = Math.max(...c086Mean);
    const horizontal = (y: number, text: string) => ({
      kind: "line" as const,
      axis: "xy" as const,
      x: minMean,
      y,
      x2: maxMean,
      y2: y,
      text,
    });
    const baSpec: GraphSpec = {
      ...c086BaPlot,
      annotations: [
        horizontal(Number(ba.meanDiff), "Mean bias (manual annotation)"),
        horizontal(Number(ba.loaLow), "Lower LoA"),
        horizontal(Number(ba.loaHigh), "Upper LoA"),
      ],
    };
    const baModel = plot(baSpec, sheetOf(c086Project, c086.id), c086Project);
    expect(baModel.data).toHaveLength(1);
    expect(traceY(baModel, 0)).toHaveLength(40);
    expect((baModel.layout.shapes ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("renders all four results sheets and graphs into the real report", () => {
    const specs: [string, string, string, RResult][] = [
      ["c086-deming", "C086 Deming", "deming", rResult("c086_deming")],
      ["c086-pb", "C086 Passing-Bablok", "passingBablok", rResult("c086_pb")],
      ["c086-ba", "C086 Bland-Altman", "blandAltman", rResult("c086_ba")],
      ["c086-corr", "C086 correlation", "corrmatrix", rResult("c086_corr")],
    ];
    const sheets: SheetResults[] = specs.map(([id, title, method, output]) =>
      resultSheet(id, title, method, c086.id, {}, output),
    );
    const graphSheets: SheetGraph[] = [
      {
        type: "Graph",
        id: "c086-comparison-graph",
        title: "C086 reader comparison graph",
        tableId: c086.id,
        spec: c086Comparison,
      },
      {
        type: "Graph",
        id: "c086-ba-graph",
        title: "C086 Bland-Altman graph",
        tableId: c086.id,
        spec: c086BaPlot,
      },
    ];
    const project: Project = {
      ...c086Project,
      sheets: [sheetOf(c086Project, c086.id), ...sheets, ...graphSheets],
    };
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C086 Deming");
    expect(report).toContain("C086 Passing-Bablok");
    expect(report).toContain("C086 Bland-Altman");
    expect(report).toContain("C086 correlation");
    expect(report).toContain("reader comparison graph");
    expect(report).toContain("Bland-Altman graph");
    const baHtml = renderResult(sheets[2], project);
    expect(baHtml.length).toBeGreaterThan(100);
  });
});

describe("C087 robustness mini-DoE", () => {
  it("rejects robustness on the real two-way interaction term", () => {
    const result = rResult("c087_two");
    const ph = rowBySource(result, "A");
    const temperature = rowBySource(result, "B");
    const interaction = rowBySource(result, "A:B interaction");
    expect(Number(ph.p)).toBeLessThan(0.001);
    expect(Number(temperature.p)).toBeGreaterThan(0.05);
    expect(Number(interaction.p)).toBeLessThan(0.001);
    expect(Number(interaction.df)).toBe(1);
    expect(Number(rowBySource(result, "Residuals").df)).toBe(16);
    expect((result.posthoc as RResult[]).length).toBe(2);
    const phValues = column(c087AnovaTable, "pH").values.map(String);
    const tempValues = column(c087AnovaTable, "Temperature").values.map(String);
    const activity = numbers(column(c087AnovaTable, "Activity"));
    const cellMean = (ph: string, temperature: string) =>
      mean(
        activity.filter(
          (_, index) =>
            phValues[index] === ph && tempValues[index] === temperature,
        ),
      );
    const contrast =
      cellMean("7.2", "39") -
      cellMean("7.2", "35") -
      (cellMean("6.8", "39") - cellMean("6.8", "35"));
    expect(contrast).toBeGreaterThan(3);
    evidence.c087 = {
      phP: Number(ph.p),
      temperatureP: Number(temperature.p),
      interactionP: Number(interaction.p),
      interactionContrast: contrast,
      acceptance: "Robustness claim fails: pH x temperature interaction is significant",
      posthocNote: "Native posthoc has two main-effect families; simple-effect slices are manual",
    };
  });

  it("builds the real 2x2 graph and renders the interaction result", () => {
    const model = plot(
      c087Grouped,
      sheetOf(c087Project, c087AnovaTable.id),
      c087Project,
    );
    expect(model.data).toHaveLength(2);
    expect(traceY(model, 0)).toHaveLength(2);
    expect(traceY(model, 1)).toHaveLength(2);
    evidence.c087Graph = {
      traces: model.data.length,
      plottedCellMeans: 4,
      note: "Temperature-specific Y columns are manual; grouped bars show pH means per temperature",
    };
    const sheet = resultSheet(
      "c087-two-results",
      "C087 robustness ANOVA",
      "anovaTwo",
      c087AnovaTable.id,
      {},
      rResult("c087_two"),
    );
    const html = renderResult(sheet, {
      ...projectWith(c087AnovaTable),
      sheets: [c087AnovaTable, sheet],
    });
    expect(html.toLowerCase()).toContain("interaction");
  });
});

describe("C088 reference range establishment", () => {
  it("runs Shapiro-Wilk and ROUT on all 120 donors", () => {
    const desc = rResult("c088_desc");
    expect(Number(desc.n)).toBe(120);
    expectRel(Number(desc.mean), mean(c088Values), 1e-10);
    expectRel(Number(desc.sd), sd(c088Values), 1e-10);
    expect(Number(rResult("c088_norm").p)).toBeLessThan(0.001);
    const rout = rResult("c088_rout");
    expect(rout.outlierIndices).toEqual([17, 63, 101]);
    expect(rout.outlierValues).toEqual([2.4, 7.9, 8.3]);
    expect(Number(rout.q)).toBe(0.01);
    expect(Number(rout.rounds)).toBeGreaterThanOrEqual(2);
  });

  it("re-dispatches cleaned descriptives and Shapiro after ROUT", () => {
    const clean = rResult("c088_desc_clean");
    expect(Number(clean.n)).toBe(117);
    expectRel(Number(clean.mean), 5.014304, 1e-4);
    expectRel(Number(clean.sd), 0.5802591, 1e-4);
    expect(Number(rResult("c088_norm_clean").p)).toBeGreaterThan(0.05);
    expect(c088CleanTable).toBeDefined();
    expect(c088CleanTable!.columns[1].values).toHaveLength(117);
  });

  it("documents parametric and empirical central-95% intervals as manual", () => {
    const clean = rResult("c088_desc_clean");
    const excluded = new Set(
      (rResult("c088_rout").outlierIndices as number[]).map(
        (index) => index - 1,
      ),
    );
    const cleanValues = c088Values.filter((_, index) => !excluded.has(index));
    const parametric = [
      Number(clean.mean) - 1.96 * Number(clean.sd),
      Number(clean.mean) + 1.96 * Number(clean.sd),
    ];
    const empirical = [
      quantileType7(cleanValues, 0.025),
      quantileType7(cleanValues, 0.975),
    ];
    expectRel(parametric[0], 3.8770, 1e-3);
    expectRel(parametric[1], 6.1516, 1e-3);
    expectRel(empirical[0], 3.989455, 1e-5);
    expectRel(empirical[1], 6.300489, 1e-5);
    expect(clean.central95).toBeUndefined();
    expect(clean.referenceLow).toBeUndefined();
    expect(clean.referenceHigh).toBeUndefined();
    evidence.c088 = {
      rawShapiroP: Number(rResult("c088_norm").p),
      cleanShapiroP: Number(rResult("c088_norm_clean").p),
      outliers: rResult("c088_rout").outlierIndices,
      nClean: Number(clean.n),
      parametricCentral95: parametric,
      empiricalCentral95: empirical,
      note: "Describe CI is a CI for the mean, not a reference interval; central 95% is manual",
    };
  });

  it("builds the box graph with annotated limits and a full report", () => {
    const clean = rResult("c088_desc_clean");
    const horizontalLimit = (y: number, text: string) => ({
      kind: "line" as const,
      axis: "xy" as const,
      x: 0,
      y,
      x2: 1,
      y2: y,
      text,
    });
    const annotated: GraphSpec = {
      ...c088Box,
      annotations: [
        horizontalLimit(
          Number(clean.mean) - 1.96 * Number(clean.sd),
          "Central 95% low (manual)",
        ),
        horizontalLimit(
          Number(clean.mean) + 1.96 * Number(clean.sd),
          "Central 95% high (manual)",
        ),
      ],
    };
    const model = plot(annotated, c088);
    expect(model.data.length).toBeGreaterThanOrEqual(1);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(2);

    const rawSheets = [
      resultSheet("c088-desc", "C088 raw descriptives", "describe", c088.id, {}, rResult("c088_desc")),
      resultSheet("c088-norm", "C088 raw Shapiro", "normality", c088.id, {}, rResult("c088_norm")),
      resultSheet("c088-rout", "C088 ROUT", "routOutlier", c088.id, {}, rResult("c088_rout")),
      resultSheet("c088-clean-desc", "C088 clean descriptives", "describe", c088CleanTable!.id, {}, rResult("c088_desc_clean")),
      resultSheet("c088-clean-norm", "C088 clean Shapiro", "normality", c088CleanTable!.id, {}, rResult("c088_norm_clean")),
    ];
    const graphSheet: SheetGraph = {
      type: "Graph",
      id: "c088-box-graph",
      title: "C088 donor box graph",
      tableId: c088.id,
      spec: c088Box,
    };
    const project: Project = {
      ...projectWith(c088),
      sheets: [c088, c088CleanTable!, ...rawSheets, graphSheet],
    };
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C088 ROUT");
    expect(report).toContain("C088 clean descriptives");
    expect(report).toContain("C088 clean Shapiro");
    expect(report).toContain("donor box graph");
    const routHtml = renderResult(rawSheets[2], project);
    expect(routHtml).toContain("17");
  });
});

afterAll(() => {
  mkdirSync(OUT_DIR, { recursive: true });
  evidence.rRequests = requests.length;
  evidence.completedAt = new Date().toISOString();
  // Keep the independent base-R merge when the full suite reruns this file.
  let previous: Record<string, unknown> = {};
  try {
    previous = JSON.parse(
      readFileSync(join(OUT_DIR, "summary.json"), "utf8"),
    ) as Record<string, unknown>;
  } catch {
    // First run: there is no prior summary to preserve.
  }
  const merged = {
    ...evidence,
    ...(previous.baseR === undefined ? {} : { baseR: previous.baseR }),
  };
  const payload = `${JSON.stringify(merged, null, 2)}\n`;
  writeFileSync(join(OUT_DIR, "summary.json"), payload, "utf8");
  writeFileSync(join(OUT_DIR, "vitest-summary.json"), payload, "utf8");
});
