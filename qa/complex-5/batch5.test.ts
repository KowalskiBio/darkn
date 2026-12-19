/**
 * Overnight QA campaign — batch 5: workflows C043-C052 (microbiology &
 * growth), from qa/approaches_complex.txt.
 *
 * Real path exercised throughout:
 *   CSV fixture -> parseDelimitedText/buildDataSheet (real import)
 *   -> projectReducer derived columns (native ln/log10 plus explicit no-op
 *      probes for log2, ratio, divide, subtract, exp, peak)
 *   -> buildAnalysisRequest / buildCustomFitParams (real request builders)
 *   -> r/darkn.R over the stdio protocol (real R dispatch)
 *   -> buildPlotModel (real graphs.ts) and ResultsView rendering.
 *
 * Unsupported spreadsheet steps (log2, ratios, window subsets, peak picking,
 * FIC arithmetic, log-reduction floors) are materialized by the QA harness as
 * ordinary computed columns and are explicitly identified as manual
 * workarounds. Numeric evidence is written to out/summary.json.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildAnalysisRequest,
  buildCustomFitParams,
  methodById,
  type AnalysisOptions,
} from "../../src/lib/analysis";
import {
  buildPlotModel,
  createDefaultGraphStyle,
  withYError,
  type PlotModel,
} from "../../src/lib/graphs";
import { resultsToCSV } from "../../src/lib/exportUtils";
import { buildDataSheet, parseDelimitedText } from "../../src/lib/import";
import {
  createColumn,
  type Cell,
  type Column,
  type GraphSpec,
  type Project,
  type SheetData,
  type SheetGraph,
  type SheetResults,
} from "../../src/lib/model";
import { ResultsView } from "../../src/components/ResultsView";
import { projectReducer } from "../../src/state/projectReducer";
import type { ColumnTransform } from "../../src/lib/transforms";

const REPO_ROOT = join(__dirname, "..", "..");
const FIXTURES = join(REPO_ROOT, "qa", "complex-5", "fixtures");
const OUT_DIR = join(REPO_ROOT, "qa", "complex-5", "out");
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

function runRRaw(requests: RRequest[]): REnvelope[] {
  const input =
    requests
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
    maxBuffer: 128 * 1024 * 1024,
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

function runR(requests: RRequest[]): Map<string, RResult> {
  const envelopes = runRRaw(requests);
  const byId = new Map<number, REnvelope>();
  for (const envelope of envelopes) byId.set(envelope.id, envelope);
  const out = new Map<string, RResult>();
  requests.forEach((request, index) => {
    const envelope = byId.get(index + 1);
    if (envelope === undefined) {
      throw new Error(`missing R response for ${request.key}`);
    }
    if (!envelope.ok || envelope.result === undefined) {
      throw new Error(`${request.key} failed: ${envelope.error ?? "unknown"}`);
    }
    out.set(request.key, envelope.result);
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* import / table helpers                                              */
/* ------------------------------------------------------------------ */

function importCsv(
  name: string,
  title: string,
  options: { tableKind?: "xy" | "column"; kinds?: Column["kind"][] } = {},
): SheetData {
  const parsed = parseDelimitedText(readFileSync(join(FIXTURES, name), "utf8"));
  expect(parsed.hasHeader, `${name} header`).toBe(true);
  return buildDataSheet(parsed, {
    title,
    tableKind: options.tableKind ?? "xy",
    hasX: options.kinds === undefined,
    ...(options.kinds === undefined ? {} : { kinds: options.kinds }),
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
    id: "qa-complex-5",
    name: "QA complex 5",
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

function appendComputedColumn(
  project: Project,
  sheetId: string,
  title: string,
  values: Cell[],
): { project: Project; columnId: string } {
  let next = projectReducer(project, {
    type: "data/addColumn",
    sheetId,
    kind: "y",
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
): Project {
  return projectReducer(project, {
    type: "column/addDerived",
    sheetId,
    columnId: sourceColumnId,
    transform,
  });
}

function makeTable(
  title: string,
  columns: { title: string; kind: Column["kind"]; values: Cell[] }[],
): SheetData {
  return {
    type: "Data",
    id: `table-${title.replace(/[^A-Za-z0-9]+/g, "-")}`,
    title,
    tableKind: "xy",
    columns: columns.map((entry) =>
      createColumn(entry.kind, entry.title, entry.values),
    ),
  };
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

function addResult(project: Project, sheet: SheetResults): Project {
  return projectReducer(project, { type: "results/add", sheet });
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

const EMPTY_SEL = {
  primary: null,
  secondary: null,
  tertiary: null,
  many: [] as string[],
  time: null,
  status: null,
  group: null,
  subject: null,
  weights: null,
};

function analysisRequest(
  key: string,
  methodId: Parameters<typeof methodById>[0],
  table: SheetData,
  selection: Partial<typeof EMPTY_SEL>,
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

function linregRequest(key: string, table: SheetData): RRequest {
  return analysisRequest(key, "linreg", table, {
    primary: table.columns[0].id,
    secondary: table.columns[1].id,
  });
}

function customFitRequest(
  key: string,
  x: number[],
  y: number[],
): RRequest {
  return {
    key,
    method: "customFit",
    params: buildCustomFitParams(
      x,
      y,
      "N0 * exp(mu * x)",
      { N0: 1e5, mu: 0.6 },
      95,
    ),
  };
}

function graphSpec(
  xColumnId: string,
  yColumnIds: string[],
  graphType: GraphSpec["graphType"] = "scatter",
): GraphSpec {
  return {
    graphType,
    xColumnId,
    yColumnIds,
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: null,
    linkedResultId: null,
    survival: null,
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

function addGraphSheet(
  project: Project,
  table: SheetData,
  id: string,
  title: string,
  spec: GraphSpec,
): Project {
  const sheet: SheetGraph = { type: "Graph", id, title, tableId: table.id, spec };
  return projectReducer(project, { type: "graph/add", sheet });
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

interface Estimate {
  estimate: number;
  se: number;
  ciLow: number;
  ciHigh: number;
}

function estimate(result: RResult, name: string): Estimate {
  const row = (result.params as RResult[]).find(
    (entry) => entry.name === name,
  );
  if (row === undefined) {
    throw new Error(`parameter ${name} missing from ${JSON.stringify(result.params)}`);
  }
  return {
    estimate: Number(row.estimate),
    se: Number(row.se),
    ciLow: Number(row.ciLow),
    ciHigh: Number(row.ciHigh),
  };
}

function coefRow(result: RResult, name: string): RResult {
  const row = (result.coefTable as RResult[]).find(
    (entry) => entry.name === name,
  );
  if (row === undefined) {
    throw new Error(`coefficient ${name} missing from ${JSON.stringify(result.coefTable)}`);
  }
  return row;
}

function scalar(result: RResult, field: string): number {
  return Number(result[field]);
}

function unsupportedTransform(
  project: Project,
  sheetId: string,
  columnId: string,
  transforms: string[],
) {
  const before = project;
  for (const transform of transforms) {
    const after = projectReducer(project, {
      type: "column/addDerived",
      sheetId,
      columnId,
      transform: transform as ColumnTransform,
    });
    expect(after, `${transform} must be unsupported`).toBe(before);
  }
}

function peakTime(times: number[], values: number[]): number {
  let best = 0;
  for (let index = 1; index < values.length; index += 1) {
    if (values[index] > values[best]) best = index;
  }
  return times[best];
}

/* ------------------------------------------------------------------ */
/* fixtures and manual workarounds                                     */
/* ------------------------------------------------------------------ */

// C043: native ln, manual log2 = ln/ln2, manual window subsets.
const c043Raw = importCsv("c043_growth_curves.csv", "C043 growth curves");
const c043Time = numbers(column(c043Raw, "Time_min"));
const c043Reps = ["OD600_rep1", "OD600_rep2", "OD600_rep3"];
const c043Window = c043Time
  .map((time, index) => ({ time, index }))
  .filter(({ time }) => time >= 90 && time <= 270);
let c043Project = projectWith(c043Raw);
const c043LnIds: string[] = [];
const c043Log2Ids: string[] = [];
const c043WindowLnIds: string[] = [];
const c043WindowLog2Ids: string[] = [];
for (const rep of c043Reps) {
  const source = column(c043Raw, rep);
  c043Project = addDerived(c043Project, c043Raw.id, source.id, "ln");
  const withLn = sheetOf(c043Project, c043Raw.id);
  const lnColumn = withLn.columns[withLn.columns.length - 1];
  c043LnIds.push(lnColumn.id);
  const log2Values = lnColumn.values.map((value) =>
    typeof value === "number" ? value / Math.LN2 : null,
  );
  const log2 = appendComputedColumn(
    c043Project,
    c043Raw.id,
    `${rep} log2 (manual)`,
    log2Values,
  );
  c043Project = log2.project;
  c043Log2Ids.push(log2.columnId);
  const windowLn = appendComputedColumn(
    c043Project,
    c043Raw.id,
    `${rep} ln window (manual)`,
    c043Window.map(({ index }) => lnColumn.values[index]),
  );
  c043Project = windowLn.project;
  c043WindowLnIds.push(windowLn.columnId);
  const windowLog2 = appendComputedColumn(
    c043Project,
    c043Raw.id,
    `${rep} log2 window (manual)`,
    c043Window.map(({ index }) => log2Values[index]),
  );
  c043Project = windowLog2.project;
  c043WindowLog2Ids.push(windowLog2.columnId);
}
const c043WindowTime = appendComputedColumn(
  c043Project,
  c043Raw.id,
  "Time window 90-270 (manual)",
  c043Window.map(({ time }) => time),
);
c043Project = c043WindowTime.project;

// C044: native ln per curve; manual window tables.
const c044Raw = importCsv("c044_media_growth.csv", "C044 media growth");
const c044Time = numbers(column(c044Raw, "Time_min"));
const c044Media = ["LB", "M9", "BHI", "TSB"];
const c044CurveNames = c044Media.flatMap((medium) =>
  [1, 2, 3].map((rep) => `${medium}_rep${rep}`),
);
let c044Project = projectWith(c044Raw);
const c044LnIds: string[] = [];
for (const name of c044CurveNames) {
  c044Project = addDerived(
    c044Project,
    c044Raw.id,
    column(c044Raw, name).id,
    "ln",
  );
  const withLn = sheetOf(c044Project, c044Raw.id);
  c044LnIds.push(withLn.columns[withLn.columns.length - 1].id);
}
const c044WindowIndices = c044Time
  .map((time, index) => ({ time, index }))
  .filter(({ time }) => time >= 80 && time <= 240)
  .map(({ index }) => index);
function c044CurveWindowTable(name: string, lnId: string): SheetData {
  const source = sheetOf(c044Project, c044Raw.id).columns.find(
    (entry) => entry.id === lnId,
  )!;
  return makeTable(`C044 ${name} window`, [
    {
      title: "Time_min",
      kind: "x",
      values: c044WindowIndices.map((index) => c044Time[index]),
    },
    {
      title: `${name} ln`,
      kind: "y",
      values: c044WindowIndices.map((index) => source.values[index]),
    },
  ]);
}

// C045: manual ratios, native ln(ratio), per-line and pooled regressions.
const c045Raw = importCsv("c045_competition.csv", "C045 strain competition");
const c045Passage = numbers(column(c045Raw, "Passage"));
const c045Lines = ["Line1", "Line2", "Line3"];
let c045Project = projectWith(c045Raw);
const c045LnRatioIds: string[] = [];
for (const line of c045Lines) {
  const a = numbers(column(c045Raw, `${line}_A`));
  const b = numbers(column(c045Raw, `${line}_B`));
  const ratio = appendComputedColumn(
    c045Project,
    c045Raw.id,
    `${line} A/B (manual)`,
    a.map((value, index) => value / b[index]),
  );
  c045Project = addDerived(
    ratio.project,
    c045Raw.id,
    ratio.columnId,
    "ln",
  );
  const withLn = sheetOf(c045Project, c045Raw.id);
  c045LnRatioIds.push(withLn.columns[withLn.columns.length - 1].id);
}
const c045Derived = sheetOf(c045Project, c045Raw.id);
const c045LnRatioValues = c045LnRatioIds.map(
  (id) => c045Derived.columns.find((entry) => entry.id === id)!.values as number[],
);
const c045PooledTable = makeTable("C045 pooled ln ratios", [
  {
    title: "Passage",
    kind: "x",
    values: c045Lines.flatMap(() => c045Passage),
  },
  {
    title: "ln ratio",
    kind: "y",
    values: c045LnRatioValues.flat(),
  },
]);
const c045CurveTable = makeTable("C045 ln ratio curves", [
  { title: "Passage", kind: "x", values: c045Passage },
  ...c045Lines.map((line, index) => ({
    title: `${line} ln(A/B)`,
    kind: "y" as const,
    values: c045LnRatioValues[index],
  })),
]);

// C046: long proliferation table, per-line and per-line/batch subsets.
const c046Raw = importCsv("c046_proliferation.csv", "C046 proliferation");
const c046LineValues = column(c046Raw, "Line").values;
const c046BatchValues = column(c046Raw, "Batch").values;
const c046DayValues = numbers(column(c046Raw, "Day"));
const c046CountValues = numbers(column(c046Raw, "Count"));
const c046Lines = ["HeLa", "MCF7", "NIH3T3"];
const c046Batches = ["Batch1", "Batch2", "Batch3"];
function c046Subset(title: string, line: string, batch?: string): SheetData {
  const indices = c046DayValues
    .map((_, index) => index)
    .filter(
      (index) =>
        c046LineValues[index] === line &&
        (batch === undefined || c046BatchValues[index] === batch),
    );
  return makeTable(title, [
    { title: "Day", kind: "x", values: indices.map((index) => c046DayValues[index]) },
    {
      title: "Count",
      kind: "y",
      values: indices.map((index) => c046CountValues[index]),
    },
  ]);
}

// C047: manual 0-24 h window tables per well; representative curves.
const c047Raw = importCsv("c047_wound_closure.csv", "C047 wound closure");
const c047Time = numbers(column(c047Raw, "Time_h"));
const c047Genotypes = ["WT", "GeneX_KO", "Rescue"];
const c047CurveNames = c047Genotypes.flatMap((genotype) =>
  [1, 2, 3, 4].map((rep) => `${genotype}_rep${rep}`),
);
const c047WindowIndices = c047Time
  .map((time, index) => ({ time, index }))
  .filter(({ time }) => time <= 24)
  .map(({ index }) => index);
function c047CurveWindowTable(name: string): SheetData {
  const values = numbers(column(c047Raw, name));
  return makeTable(`C047 ${name} window`, [
    {
      title: "Time_h",
      kind: "x",
      values: c047WindowIndices.map((index) => c047Time[index]),
    },
    {
      title: `${name} confluence`,
      kind: "y",
      values: c047WindowIndices.map((index) => values[index]),
    },
  ]);
}

// C048: wide plate layout for ANOVA; manual long reshape for Levene.
const c048Raw = importCsv("c048_biofilm_od.csv", "C048 biofilm OD");
const c048Strains = ["SA", "SE", "PA", "AB"];
const c048LongTable = makeTable("C048 biofilm long", [
  {
    title: "OD595",
    kind: "y",
    values: c048Strains.flatMap((strain) => numbers(column(c048Raw, strain))),
  },
  {
    title: "Strain",
    kind: "label",
    values: c048Strains.flatMap((strain) =>
      Array.from({ length: 6 }, () => strain),
    ),
  },
]);

// C049: native ln concentration; strict panel probes separation.
function c049Load(name: string, title: string) {
  const raw = importCsv(name, title);
  const project = addDerived(
    projectWith(raw),
    raw.id,
    column(raw, "Concentration_mgL").id,
    "ln",
  );
  const derived = sheetOf(project, raw.id);
  return {
    raw,
    project,
    derived,
    lnConc: derived.columns[derived.columns.length - 1],
  };
}
const c049Realistic = c049Load("c049_mic_panel.csv", "C049 MIC panel");
const c049Strict = c049Load("c049_mic_separated.csv", "C049 separated MIC");

// C050: paired counts; native log10 exposes the zero-count censoring.
const c050Raw = importCsv("c050_plating_counts.csv", "C050 plating counts");
const c050Before = numbers(column(c050Raw, "Before_CFU"));
const c050After = numbers(column(c050Raw, "After_CFU"));
let c050Project = addDerived(
  projectWith(c050Raw),
  c050Raw.id,
  column(c050Raw, "Before_CFU").id,
  "log10",
);
c050Project = addDerived(
  c050Project,
  c050Raw.id,
  column(c050Raw, "After_CFU").id,
  "log10",
);
const c050Derived = sheetOf(c050Project, c050Raw.id);
const c050BeforeLog = c050Derived.columns[c050Derived.columns.length - 2];
const c050AfterLog = c050Derived.columns[c050Derived.columns.length - 1];
const c050RawReductions = c050Before.map((before, index) =>
  c050After[index] > 0 ? Math.log10(before) - Math.log10(c050After[index]) : Infinity,
);
const c050FloorReductions = c050Before.map((before, index) =>
  c050After[index] > 0
    ? Math.log10(before) - Math.log10(c050After[index])
    : Math.log10(before),
);

// C051: manual Lum/OD normalization and manual argmax peak picking.
const c051Raw = importCsv("c051_quorum_sensing.csv", "C051 quorum sensing");
const c051Time = numbers(column(c051Raw, "Time_h"));
const c051Conditions = ["0", "0.1", "1", "10"];
let c051Project = projectWith(c051Raw);
const c051Normalized = new Map<string, number[]>();
for (const condition of c051Conditions) {
  for (let rep = 1; rep <= 4; rep += 1) {
    const lum = numbers(column(c051Raw, `Lum_C${condition}_rep${rep}`));
    const od = numbers(column(c051Raw, `OD_C${condition}_rep${rep}`));
    const values = lum.map((value, index) => value / od[index]);
    c051Normalized.set(`${condition}_${rep}`, values);
    const added = appendComputedColumn(
      c051Project,
      c051Raw.id,
      `Lum/OD C${condition} rep${rep} (manual)`,
      values,
    );
    c051Project = added.project;
  }
}
const c051Peaks: Record<string, number[]> = {};
for (const condition of c051Conditions) {
  c051Peaks[condition] = [1, 2, 3, 4].map((rep) =>
    peakTime(c051Time, c051Normalized.get(`${condition}_${rep}`)!),
  );
}
const c051PeakTable = makeTable("C051 peak times", [
  ...c051Conditions.map((condition) => ({
    title: `Inducer ${condition} uM`,
    kind: "y" as const,
    values: c051Peaks[condition],
  })),
]);
const c051MeanCurves = makeTable("C051 mean specific luminescence", [
  { title: "Time_h", kind: "x", values: c051Time },
  ...c051Conditions.map((condition) => ({
    title: `Inducer ${condition} uM`,
    kind: "y" as const,
    values: c051Time.map((_, timeIndex) =>
      mean(
        [1, 2, 3, 4].map(
          (rep) => c051Normalized.get(`${condition}_${rep}`)![timeIndex],
        ),
      ),
    ),
  })),
]);

// C052: manual checkerboard MIC lookup, FIC chain, isobole table.
const c052Raw = importCsv("c052_checkerboard.csv", "C052 checkerboard");
const c052A = numbers(column(c052Raw, "DrugA_mgL"));
const c052BNames = [
  "B_0",
  "B_0.03125",
  "B_0.0625",
  "B_0.125",
  "B_0.25",
  "B_0.5",
  "B_1",
  "B_2",
];
const c052B = c052BNames.map((name) => Number(name.slice(2)));
const c052Growth = c052BNames.map((name) => numbers(column(c052Raw, name)));
const c052MicA = c052A[c052Growth[0].findIndex((growth) => growth === 0)];
const c052ZeroARow = c052A.findIndex((a) => a === 0);
const c052MicB =
  c052B[c052Growth.findIndex((columnValues) => columnValues[c052ZeroARow] === 0)];
interface FicRow {
  a: number;
  b: number;
  ficA: number;
  ficB: number;
  fici: number;
  classification: string;
}
const c052FicRows: FicRow[] = [];
for (let row = 0; row < c052A.length; row += 1) {
  const a = c052A[row];
  if (a >= c052MicA) continue;
  const firstNoGrowth = c052B.findIndex(
    (_, col) => c052Growth[col][row] === 0,
  );
  if (firstNoGrowth < 0) continue;
  const b = c052B[firstNoGrowth];
  const ficA = a / c052MicA;
  const ficB = b / c052MicB;
  const fici = ficA + ficB;
  c052FicRows.push({
    a,
    b,
    ficA,
    ficB,
    fici,
    classification: fici <= 0.5 ? "synergy" : fici <= 4 ? "additive" : "antagonism",
  });
}
c052FicRows.push({
  a: c052MicA,
  b: 0,
  ficA: 1,
  ficB: 0,
  fici: 1,
  classification: "additive",
});
const c052FicTable = makeTable("C052 FIC table", [
  { title: "DrugA_mgL", kind: "y", values: c052FicRows.map((row) => row.a) },
  { title: "DrugB_mgL", kind: "y", values: c052FicRows.map((row) => row.b) },
  { title: "FIC_A", kind: "y", values: c052FicRows.map((row) => row.ficA) },
  { title: "FIC_B", kind: "y", values: c052FicRows.map((row) => row.ficB) },
  { title: "FICI", kind: "y", values: c052FicRows.map((row) => row.fici) },
]);
const c052IsoX = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 1];
const c052IsoTable = makeTable("C052 isobole", [
  { title: "FIC_A", kind: "x", values: c052IsoX },
  {
    title: "Observed FIC_B",
    kind: "y",
    values: c052IsoX.map((x) => {
      const hit = c052FicRows.find((row) => Math.abs(row.ficA - x) < 1e-12);
      return hit === undefined ? null : hit.ficB;
    }),
  },
  {
    title: "Additive isobole",
    kind: "y",
    values: c052IsoX.map((x) => 1 - x),
  },
  {
    title: "Synergy 0.5 isobole",
    kind: "y",
    values: c052IsoX.map((x) => (x <= 0.5 ? 0.5 - x : null)),
  },
]);

/* ------------------------------------------------------------------ */
/* R requests                                                          */
/* ------------------------------------------------------------------ */

const staticRequests: RRequest[] = [];

// C043 window and full-range fits.
for (let rep = 0; rep < 3; rep += 1) {
  const windowTable = makeTable(`C043 rep${rep + 1} log2 window`, [
    {
      title: "Time_min",
      kind: "x",
      values: c043Window.map(({ time }) => time),
    },
    {
      title: "log2 OD",
      kind: "y",
      values: sheetOf(c043Project, c043Raw.id).columns.find(
        (entry) => entry.id === c043WindowLog2Ids[rep],
      )!.values as number[],
    },
  ]);
  staticRequests.push(linregRequest(`c043_log2_rep${rep + 1}`, windowTable));
  const lnWindowTable = makeTable(`C043 rep${rep + 1} ln window`, [
    {
      title: "Time_min",
      kind: "x",
      values: c043Window.map(({ time }) => time),
    },
    {
      title: "ln OD",
      kind: "y",
      values: sheetOf(c043Project, c043Raw.id).columns.find(
        (entry) => entry.id === c043WindowLnIds[rep],
      )!.values as number[],
    },
  ]);
  staticRequests.push(linregRequest(`c043_ln_rep${rep + 1}`, lnWindowTable));
  const fullTable = makeTable(`C043 rep${rep + 1} full log2`, [
    { title: "Time_min", kind: "x", values: c043Time },
    {
      title: "log2 OD",
      kind: "y",
      values: sheetOf(c043Project, c043Raw.id).columns.find(
        (entry) => entry.id === c043Log2Ids[rep],
      )!.values as number[],
    },
  ]);
  staticRequests.push(linregRequest(`c043_full_log2_rep${rep + 1}`, fullTable));
}

// C044 per-curve growth rates.
c044CurveNames.forEach((name, index) => {
  staticRequests.push(
    linregRequest(`c044_${name}`, c044CurveWindowTable(name, c044LnIds[index])),
  );
});

// C045 per-line and pooled selection coefficients.
c045Lines.forEach((line, index) => {
  const table = makeTable(`C045 ${line} ln ratio`, [
    { title: "Passage", kind: "x", values: c045Passage },
    {
      title: "ln ratio",
      kind: "y",
      values: c045LnRatioValues[index],
    },
  ]);
  staticRequests.push(linregRequest(`c045_${line}`, table));
});
staticRequests.push(linregRequest("c045_pooled", c045PooledTable));

// C046 per-line fits and per-line/batch growth rates.
for (const line of c046Lines) {
  const table = c046Subset(`C046 ${line}`, line);
  staticRequests.push(
    customFitRequest(`c046_fit_${line}`, table.columns[0].values as number[], table.columns[1].values as number[]),
  );
  for (const batch of c046Batches) {
    const subset = c046Subset(`C046 ${line} ${batch}`, line, batch);
    staticRequests.push(
      customFitRequest(
        `c046_mu_${line}_${batch}`,
        subset.columns[0].values as number[],
        subset.columns[1].values as number[],
      ),
    );
  }
}

// C047 migration slopes.
for (const name of c047CurveNames) {
  staticRequests.push(
    linregRequest(`c047_${name}`, c047CurveWindowTable(name)),
  );
}

// C048 classic ANOVA, Welch, and both Levene centerings.
staticRequests.push(
  analysisRequest("c048_anova", "anovaOne", c048Raw, {
    many: c048Strains.map((strain) => column(c048Raw, strain).id),
  }),
  analysisRequest("c048_welch", "anovaWelch", c048Raw, {
    many: c048Strains.map((strain) => column(c048Raw, strain).id),
  }),
  analysisRequest(
    "c048_levene_median",
    "levene",
    c048LongTable,
    {
      primary: c048LongTable.columns[0].id,
      secondary: c048LongTable.columns[1].id,
    },
    { leveneCenter: "median" },
  ),
  analysisRequest(
    "c048_levene_mean",
    "levene",
    c048LongTable,
    {
      primary: c048LongTable.columns[0].id,
      secondary: c048LongTable.columns[1].id,
    },
    { leveneCenter: "mean" },
  ),
);

// C049 logistic on ln concentration.
staticRequests.push(
  analysisRequest("c049_logistic", "logistic", c049Realistic.derived, {
    primary: column(c049Realistic.raw, "Growth").id,
    secondary: c049Realistic.lnConc.id,
  }),
  analysisRequest("c049_separated", "logistic", c049Strict.derived, {
    primary: column(c049Strict.raw, "Growth").id,
    secondary: c049Strict.lnConc.id,
  }),
);

// C050 paired signed-rank test.
staticRequests.push(
  analysisRequest("c050_wilcoxon", "wilcoxonSigned", c050Raw, {
    primary: column(c050Raw, "Before_CFU").id,
    secondary: column(c050Raw, "After_CFU").id,
  }),
);

let stage1 = new Map<string, RResult>();
let stage2 = new Map<string, RResult>();
const summary: Record<string, unknown> = {};

beforeAll(() => {
  stage1 = runR(staticRequests);

  // C044 slope table and ANOVA.
  const c044Slopes: Record<string, number[]> = {};
  for (const medium of c044Media) {
    c044Slopes[medium] = [1, 2, 3].map((rep) =>
      scalar(stage1.get(`c044_${medium}_rep${rep}`)!, "slope"),
    );
  }
  const c044SlopeTable = makeTable("C044 growth-rate slopes", [
    ...c044Media.map((medium) => ({
      title: medium,
      kind: "y" as const,
      values: c044Slopes[medium],
    })),
  ]);

  // C046 growth-rate table for the mixed model.
  const c046MuValues: number[] = [];
  const c046MuLine: string[] = [];
  const c046MuBatch: string[] = [];
  for (const line of c046Lines) {
    for (const batch of c046Batches) {
      c046MuValues.push(
        estimate(stage1.get(`c046_mu_${line}_${batch}`)!, "mu").estimate,
      );
      c046MuLine.push(line);
      c046MuBatch.push(batch);
    }
  }
  const c046MixedTable = makeTable("C046 batch growth rates", [
    { title: "mu", kind: "y", values: c046MuValues },
    { title: "Line", kind: "label", values: c046MuLine },
    { title: "Batch", kind: "label", values: c046MuBatch },
  ]);

  // C047 slope table and representative wells.
  const c047Slopes: Record<string, number[]> = {};
  for (const genotype of c047Genotypes) {
    c047Slopes[genotype] = [1, 2, 3, 4].map((rep) =>
      scalar(stage1.get(`c047_${genotype}_rep${rep}`)!, "slope"),
    );
  }
  const c047SlopeTable = makeTable("C047 migration slopes", [
    ...c047Genotypes.map((genotype) => ({
      title: genotype,
      kind: "y" as const,
      values: c047Slopes[genotype],
    })),
  ]);

  stage2 = runR([
    analysisRequest("c044_anova", "anovaOne", c044SlopeTable, {
      many: c044SlopeTable.columns.map((entry) => entry.id),
    }),
    analysisRequest("c046_mixed", "mixedModel", c046MixedTable, {
      primary: c046MixedTable.columns[0].id,
      secondary: c046MixedTable.columns[1].id,
      subject: c046MixedTable.columns[2].id,
    }),
    analysisRequest("c047_anova", "anovaOne", c047SlopeTable, {
      many: c047SlopeTable.columns.map((entry) => entry.id),
    }),
    analysisRequest("c051_peak_anova", "anovaOne", c051PeakTable, {
      many: c051PeakTable.columns.map((entry) => entry.id),
    }),
  ]);

  summary.c044Slopes = c044Slopes;
  summary.c044Anova = stage2.get("c044_anova");
  summary.c046Mu = c046MuValues;
  summary.c046Mixed = stage2.get("c046_mixed");
  summary.c047Slopes = c047Slopes;
  summary.c047Anova = stage2.get("c047_anova");
  summary.c051Peaks = c051Peaks;
  summary.c051Anova = stage2.get("c051_peak_anova");
}, 600_000);

afterAll(() => {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    join(OUT_DIR, "summary.json"),
    JSON.stringify(summary, null, 2),
    "utf8",
  );
  const ficCsv =
    "DrugA_mgL,DrugB_mgL,FIC_A,FIC_B,FICI,Classification\n" +
    c052FicRows.map(
      (row) =>
        `${row.a},${row.b},${row.ficA},${row.ficB},${row.fici},${row.classification}`,
    ).join("\n") +
    "\n";
  writeFileSync(join(OUT_DIR, "fic-table.csv"), ficCsv, "utf8");
});

/* ------------------------------------------------------------------ */
/* C043 — bacterial growth curves                                      */
/* ------------------------------------------------------------------ */

describe("C043 bacterial growth curves", () => {
  it("imports 41 time points and proves log2/ratio/window formulas are absent", () => {
    expect(c043Raw.columns).toHaveLength(4);
    expect(c043Time).toHaveLength(41);
    expect(c043Time[1] - c043Time[0]).toBe(15);
    unsupportedTransform(c043Project, c043Raw.id, column(c043Raw, "OD600_rep1").id, [
      "log2",
      "ratio",
      "divide",
      "subtract",
      "exp",
    ]);
    // Native ln exists and is the supported route to a log2 value.
    const derived = sheetOf(c043Project, c043Raw.id);
    expect(derived.columns.filter((entry) => entry.title.endsWith("(ln)"))).toHaveLength(3);
    expect(derived.columns.filter((entry) => entry.title.includes("log2 (manual)"))).toHaveLength(3);
    summary.c043ManualSteps = {
      nativeLnColumns: 3,
      manualLog2Columns: 3,
      manualWindowColumns: 7,
      manualDoublingFormulas: 3,
    };
  });

  it("recovers windowed growth rates and doubling times from log2 and ln slopes", () => {
    const expected = [
      { log2: 0.01346467402, ln: 0.009333000834, td: 74.26842 },
      { log2: 0.01350975398, ln: 0.009364247878, td: 74.02059 },
      { log2: 0.01411318762, ln: 0.009782516205, td: 70.85572 },
    ];
    expected.forEach((want, index) => {
      const log2Fit = stage1.get(`c043_log2_rep${index + 1}`)!;
      const lnFit = stage1.get(`c043_ln_rep${index + 1}`)!;
      const log2Slope = scalar(log2Fit, "slope");
      const mu = scalar(lnFit, "slope");
      expect(log2Slope).toBeCloseTo(want.log2, 9);
      expect(mu).toBeCloseTo(want.ln, 9);
      expect(scalar(log2Fit, "r2")).toBeGreaterThan(0.998);
      expect(1 / log2Slope).toBeCloseTo(want.td, 3);
      expect(Math.LN2 / mu).toBeCloseTo(want.td, 3);
      expect(Math.LN2 / (log2Slope * Math.LN2)).toBeCloseTo(1 / log2Slope, 10);
      expect(scalar(lnFit, "ciSlopeLow")).toBeLessThan(mu);
      expect(scalar(lnFit, "ciSlopeHigh")).toBeGreaterThan(mu);
    });
  });

  it("shows why a full-curve slope is not the exponential-phase rate", () => {
    for (let rep = 1; rep <= 3; rep += 1) {
      const window = scalar(stage1.get(`c043_log2_rep${rep}`)!, "slope");
      const full = scalar(stage1.get(`c043_full_log2_rep${rep}`)!, "slope");
      expect(full).toBeLessThan(window * 0.8);
      expect(scalar(stage1.get(`c043_full_log2_rep${rep}`)!, "r2")).toBeLessThan(0.98);
    }
  });

  it("draws the log2 growth curves with the exponential window marked", () => {
    const table = makeTable("C043 log2 curves", [
      { title: "Time_min", kind: "x", values: c043Time },
      ...c043Reps.map((rep, index) => ({
        title: `${rep} log2`,
        kind: "y" as const,
        values: sheetOf(c043Project, c043Raw.id).columns.find(
          (entry) => entry.id === c043Log2Ids[index],
        )!.values as number[],
      })),
    ]);
    const model = plot(
      {
        ...graphSpec(
          table.columns[0].id,
          table.columns.slice(1).map((entry) => entry.id),
          "line",
        ),
        annotations: [
          { kind: "line", x: 90, y: 0, x2: 90, y2: 5, axis: "xy" },
          { kind: "line", x: 270, y: 0, x2: 270, y2: 5, axis: "xy" },
        ],
      },
      table,
    );
    expect(model.data).toHaveLength(3);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

/* ------------------------------------------------------------------ */
/* C044 — media comparison                                             */
/* ------------------------------------------------------------------ */

describe("C044 media comparison", () => {
  it("extracts 12 per-curve rates in the exponential window", () => {
    const expected: Record<string, number> = {
      LB_rep1: 0.01095295155,
      LB_rep2: 0.01158971907,
      LB_rep3: 0.0113929089,
      M9_rep1: 0.00582445291,
      M9_rep2: 0.005432130014,
      M9_rep3: 0.00486394541,
      BHI_rep1: 0.009285618568,
      BHI_rep2: 0.009440703803,
      BHI_rep3: 0.008653102802,
      TSB_rep1: 0.007511040004,
      TSB_rep2: 0.008293439122,
      TSB_rep3: 0.00765610007,
    };
    for (const [name, want] of Object.entries(expected)) {
      expect(scalar(stage1.get(`c044_${name}`)!, "slope")).toBeCloseTo(want, 9);
    }
    summary.c044ManualSteps = {
      nativeLnColumns: 12,
      manualWindowTables: 12,
      slopeTranscriptions: 12,
      slopeTables: 1,
      rankingSteps: 1,
    };
  });

  it("runs one-way ANOVA on mu and ranks the media", () => {
    const anova = stage2.get("c044_anova")!;
    expect(scalar(anova, "f")).toBeCloseTo(107.7558196, 6);
    expect(scalar(anova, "p")).toBeCloseTo(8.289116985e-7, 12);
    const stats = anova.groupStats as RResult[];
    const ranked = [...stats].sort(
      (a, b) => Number(b.mean) - Number(a.mean),
    );
    expect(ranked.map((row) => row.name)).toEqual(["LB", "BHI", "TSB", "M9"]);
    const csv = resultsToCSV(anova);
    expect(csv).toContain("groupStats");
    expect(csv).toContain("LB");
    summary.c044Ranked = ranked.map((row) => ({
      medium: row.name,
      meanMu: Number(row.mean),
      sd: Number(row.sd),
    }));
  });

  it("draws the four mean log-growth curves and a slope bar chart", () => {
    const means = c044Media.map((medium) =>
      c044Time.map((_, timeIndex) =>
        mean(
          [1, 2, 3].map((rep) => {
            const id = c044LnIds[c044CurveNames.indexOf(`${medium}_rep${rep}`)];
            return sheetOf(c044Project, c044Raw.id).columns.find(
              (entry) => entry.id === id,
            )!.values[timeIndex] as number;
          }),
        ),
      ),
    );
    const curveTable = makeTable("C044 mean ln curves", [
      { title: "Time_min", kind: "x", values: c044Time },
      ...c044Media.map((medium, index) => ({
        title: `${medium} mean ln OD`,
        kind: "y" as const,
        values: means[index],
      })),
    ]);
    const model = plot(
      graphSpec(
        curveTable.columns[0].id,
        curveTable.columns.slice(1).map((entry) => entry.id),
        "line",
      ),
      curveTable,
    );
    expect(model.data).toHaveLength(4);

    const slopeTable = makeTable("C044 slopes graph", [
      ...c044Media.map((medium) => ({
        title: medium,
        kind: "y" as const,
        values: (summary.c044Slopes as Record<string, number[]>)[medium],
      })),
    ]);
    const bar = plot(
      withYError(graphSpec("", slopeTable.columns.map((entry) => entry.id), "bar"), "sd"),
      slopeTable,
    );
    expect(bar.data.filter((entry) => entry.type === "bar")).toHaveLength(4);
  });
});

/* ------------------------------------------------------------------ */
/* C045 — strain competition                                           */
/* ------------------------------------------------------------------ */

describe("C045 strain competition", () => {
  it("computes ln(A/B) with a manual ratio plus native ln", () => {
    unsupportedTransform(c045Project, c045Raw.id, column(c045Raw, "Line1_A").id, [
      "ratio",
      "divide",
      "subtract",
    ]);
    const derived = sheetOf(c045Project, c045Raw.id);
    expect(
      derived.columns.filter(
        (entry) => entry.title.includes("A/B (manual)") && !entry.title.endsWith("(ln)"),
      ),
    ).toHaveLength(3);
    expect(
      derived.columns.filter((entry) => entry.title.includes("A/B (manual) (ln)")),
    ).toHaveLength(3);
    for (let line = 0; line < 3; line += 1) {
      const ratio = numbers(column(c045Raw, `${c045Lines[line]}_A`)).map(
        (value, index) =>
          value / numbers(column(c045Raw, `${c045Lines[line]}_B`))[index],
      );
      expect(c045LnRatioValues[line][10]).toBeCloseTo(Math.log(ratio[10]), 10);
    }
    summary.c045ManualSteps = {
      ratioColumns: 3,
      nativeLnColumns: 3,
      pooledTables: 1,
      graphTables: 1,
    };
  });

  it("returns selection coefficients with confidence intervals", () => {
    const expected = [
      { slope: 0.2052625892, low: 0.2006945163, high: 0.2098306621 },
      { slope: 0.2213310191, low: 0.2135353993, high: 0.2291266389 },
      { slope: 0.1819649652, low: 0.1758830103, high: 0.1880469201 },
    ];
    c045Lines.forEach((line, index) => {
      const fit = stage1.get(`c045_${line}`)!;
      expect(scalar(fit, "slope")).toBeCloseTo(expected[index].slope, 9);
      expect(scalar(fit, "ciSlopeLow")).toBeCloseTo(expected[index].low, 9);
      expect(scalar(fit, "ciSlopeHigh")).toBeCloseTo(expected[index].high, 9);
      expect(scalar(fit, "r2")).toBeGreaterThan(0.997);
    });
    const pooled = stage1.get("c045_pooled")!;
    expect(scalar(pooled, "slope")).toBeCloseTo(0.2028528578, 9);
    expect(scalar(pooled, "ciSlopeLow")).toBeCloseTo(0.1918896197, 9);
    expect(scalar(pooled, "ciSlopeHigh")).toBeCloseTo(0.213816096, 9);
    summary.c045Selection = c045Lines.map((line, index) => ({
      line,
      slope: scalar(stage1.get(`c045_${line}`)!, "slope"),
      ciLow: expected[index].low,
      ciHigh: expected[index].high,
    }));
  });

  it("draws the three ln-ratio trajectories", () => {
    const model = plot(
      graphSpec(
        c045CurveTable.columns[0].id,
        c045CurveTable.columns.slice(1).map((entry) => entry.id),
        "line",
      ),
      c045CurveTable,
    );
    expect(model.data).toHaveLength(3);
    for (let index = 0; index < 3; index += 1) {
      const y = (trace(model, index) as Plotly.PlotData).y as number[];
      expect(y[10]).toBeCloseTo(c045LnRatioValues[index][10], 10);
    }
  });
});

/* ------------------------------------------------------------------ */
/* C046 — mammalian proliferation                                      */
/* ------------------------------------------------------------------ */

describe("C046 mammalian proliferation", () => {
  it("fits an exponential per line and derives doubling times", () => {
    // Independent base-R references use nls with its relative-offset
    // criterion; production customFit reaches the same optimum and polishes
    // the nonlinear parameters further (see batch5.R).
    const expected = {
      HeLa: { n0: 96654.91396286, mu: 0.702345966230182, td: 0.986902771408 },
      MCF7: { n0: 95565.2690352685, mu: 0.566757241567284, td: 1.223005424056 },
      NIH3T3: { n0: 101028.597356611, mu: 0.833803325086769, td: 0.831307767318 },
    };
    for (const line of c046Lines) {
      const fit = stage1.get(`c046_fit_${line}`)!;
      const n0 = estimate(fit, "N0");
      const mu = estimate(fit, "mu");
      expect(n0.estimate).toBeCloseTo(expected[line as keyof typeof expected].n0, 3);
      expect(mu.estimate).toBeCloseTo(expected[line as keyof typeof expected].mu, 9);
      expect(Math.LN2 / mu.estimate).toBeCloseTo(
        expected[line as keyof typeof expected].td,
        9,
      );
      expect(scalar(fit, "r2")).toBeGreaterThan(0.92);
      expect(fit.converged).toBeTruthy();
    }
    summary.c046ManualSteps = {
      lineSubsetTables: 3,
      lineBatchSubsetTables: 9,
      doublingTimeFormulas: 3,
      growthRateTranscriptions: 9,
      mixedModelTables: 1,
    };
  });

  it("fits line as fixed and batch as random on per-batch growth rates", () => {
    const mixed = stage2.get("c046_mixed")!;
    expect(scalar(mixed, "n")).toBe(9);
    expect(scalar(mixed, "nSubjects")).toBe(3);
    expect(scalar(mixed, "nGroups")).toBe(3);
    expect(scalar(mixed, "varSubject")).toBeCloseTo(0.000782977257154842, 10);
    expect(scalar(mixed, "sdSubject")).toBeCloseTo(0.027981730774826, 9);
    expect(scalar(mixed, "varResidual")).toBeCloseTo(4.86355686149586e-5, 10);
    expect(mixed.singular).toBe(false);
    const effect = mixed.groupEffect as RResult;
    expect(Number(effect.f)).toBeCloseTo(1100.15, 2);
    expect(Number(effect.df1)).toBe(2);
    expect(Number(effect.df2)).toBe(4);
    expect(Number(effect.p)).toBeCloseTo(3.2928985839363e-6, 10);
    const fixed = mixed.fixedEffects as RResult[];
    expect(fixed.map((row) => row.name)).toEqual([
      "(Intercept)",
      "groupMCF7",
      "groupNIH3T3",
    ]);
  });

  it("draws observed means and exponential fits per line", () => {
    const grid = Array.from({ length: 7 }, (_, day) => day);
    const columns: { title: string; kind: Column["kind"]; values: Cell[] }[] = [
      { title: "Day", kind: "x", values: grid },
    ];
    for (const line of c046Lines) {
      const observed = grid.map((day) =>
        mean(
          c046Batches.map((batch) => {
            const index = c046DayValues.findIndex(
              (value, i) =>
                value === day &&
                c046LineValues[i] === line &&
                c046BatchValues[i] === batch,
            );
            return c046CountValues[index];
          }),
        ),
      );
      const fit = stage1.get(`c046_fit_${line}`)!;
      const n0 = estimate(fit, "N0").estimate;
      const mu = estimate(fit, "mu").estimate;
      columns.push(
        { title: `${line} observed`, kind: "y", values: observed },
        {
          title: `${line} fit`,
          kind: "y",
          values: grid.map((day) => n0 * Math.exp(mu * day)),
        },
      );
    }
    const table = makeTable("C046 proliferation fits", columns);
    const model = plot(
      graphSpec(
        table.columns[0].id,
        table.columns.slice(1).map((entry) => entry.id),
        "line",
      ),
      table,
    );
    expect(model.data).toHaveLength(6);
  });
});

/* ------------------------------------------------------------------ */
/* C047 — scratch wound closure                                        */
/* ------------------------------------------------------------------ */

describe("C047 scratch wound closure", () => {
  it("measures 0-24 h migration slopes per well", () => {
    const expected: Record<string, number> = {
      WT_rep1: 3.044175606,
      WT_rep2: 3.007145859,
      WT_rep3: 2.893114073,
      WT_rep4: 3.339329839,
      GeneX_KO_rep1: 1.758651485,
      GeneX_KO_rep2: 1.964692332,
      GeneX_KO_rep3: 1.989659912,
      GeneX_KO_rep4: 1.762141173,
      Rescue_rep1: 2.781070912,
      Rescue_rep2: 3.111875874,
      Rescue_rep3: 2.745605065,
      Rescue_rep4: 2.925163812,
    };
    for (const [name, want] of Object.entries(expected)) {
      expect(scalar(stage1.get(`c047_${name}`)!, "slope")).toBeCloseTo(want, 9);
    }
    summary.c047ManualSteps = {
      windowTables: 12,
      slopeTranscriptions: 12,
      slopeTables: 1,
      representativeCurveSelections: 3,
    };
  });

  it("runs ANOVA on migration rates and identifies the KO deficit", () => {
    const anova = stage2.get("c047_anova")!;
    expect(scalar(anova, "f")).toBeCloseTo(63.34136677, 6);
    expect(scalar(anova, "p")).toBeCloseTo(4.985751883e-6, 12);
    const tukey = anova.tukey as RResult[];
    const koVsWt = tukey.find(
      (row) => row.group1 === "GeneX_KO" && row.group2 === "WT",
    )!;
    expect(Number(koVsWt.diff)).toBeCloseTo(-1.202155119, 8);
    expect(Number(koVsWt.pAdj)).toBeCloseTo(6.714878017e-6, 11);
    const rescueVsWt = tukey.find(
      (row) => row.group1 === "Rescue" && row.group2 === "WT",
    )!;
    expect(Number(rescueVsWt.pAdj)).toBeCloseTo(0.3095519355, 8);
  });

  it("draws representative curves and a slope chart with brackets", () => {
    const representative = c047Genotypes.map((genotype) => {
      const slopes = (summary.c047Slopes as Record<string, number[]>)[genotype];
      const avg = mean(slopes);
      const repIndex = slopes.reduce(
        (best, value, index) =>
          Math.abs(value - avg) < Math.abs(slopes[best] - avg) ? index : best,
        0,
      );
      return `${genotype}_rep${repIndex + 1}`;
    });
    expect(representative).toEqual(["WT_rep1", "GeneX_KO_rep2", "Rescue_rep4"]);
    const curveTable = makeTable("C047 representative curves", [
      { title: "Time_h", kind: "x", values: c047Time },
      ...representative.map((name) => ({
        title: name,
        kind: "y" as const,
        values: numbers(column(c047Raw, name)),
      })),
    ]);
    const model = plot(
      graphSpec(
        curveTable.columns[0].id,
        curveTable.columns.slice(1).map((entry) => entry.id),
        "line",
      ),
      curveTable,
    );
    expect(model.data).toHaveLength(3);

    const slopeTable = makeTable("C047 slopes graph", [
      ...c047Genotypes.map((genotype) => ({
        title: genotype,
        kind: "y" as const,
        values: (summary.c047Slopes as Record<string, number[]>)[genotype],
      })),
    ]);
    const anova = stage2.get("c047_anova")!;
    const result = resultSheet(
      "c047-anova-result",
      "C047 migration ANOVA",
      "anovaOne",
      slopeTable.id,
      {},
      anova,
    );
    const project = addResult(projectWith(slopeTable), result);
    const style = createDefaultGraphStyle();
    style.errorBars = { source: "results", mode: "sem" };
    style.significance = { show: true, showNs: false };
    const bracket = plot(
      {
        ...graphSpec("", slopeTable.columns.map((entry) => entry.id), "bar"),
        linkedResultId: result.id,
        style,
      },
      slopeTable,
      project,
    );
    expect(bracket.data.filter((entry) => entry.type === "bar")).toHaveLength(3);
    expect((bracket.layout.shapes ?? []).length).toBeGreaterThanOrEqual(1);
  });
});

/* ------------------------------------------------------------------ */
/* C048 — biofilm assay                                                */
/* ------------------------------------------------------------------ */

describe("C048 biofilm assay", () => {
  it("shows classic ANOVA significance reversed by Welch under heteroscedasticity", () => {
    const classic = stage1.get("c048_anova")!;
    const welch = stage1.get("c048_welch")!;
    expect(scalar(classic, "f")).toBeCloseTo(3.798288589, 8);
    expect(scalar(classic, "p")).toBeCloseTo(0.02637600647, 10);
    expect(scalar(welch, "f")).toBeCloseTo(3.504112624, 8);
    expect(scalar(welch, "df2")).toBeCloseTo(10.56138436, 7);
    expect(scalar(welch, "p")).toBeCloseTo(0.05482798077, 10);
    expect(scalar(classic, "p")).toBeLessThan(0.05);
    expect(scalar(welch, "p")).toBeGreaterThan(0.05);
    summary.c048 = {
      classicP: scalar(classic, "p"),
      welchP: scalar(welch, "p"),
      leveneMedianP: scalar(stage1.get("c048_levene_median")!, "p"),
      leveneMeanP: scalar(stage1.get("c048_levene_mean")!, "p"),
    };
  });

  it("detects unequal spread with Levene/Brown-Forsythe", () => {
    const median = stage1.get("c048_levene_median")!;
    const meanCenter = stage1.get("c048_levene_mean")!;
    expect(scalar(median, "w")).toBeCloseTo(11.19671565, 7);
    expect(scalar(median, "p")).toBeCloseTo(0.0001576025239, 10);
    expect(scalar(meanCenter, "w")).toBeCloseTo(11.20303069, 7);
    expect(scalar(meanCenter, "p")).toBeCloseTo(0.0001570607436, 10);
    expect(scalar(median, "p")).toBeLessThan(0.001);
  });

  it("does not chain Levene into ANOVA or suggest Welch automatically", () => {
    const anovaDef = methodById("anovaOne")!;
    const leveneDef = methodById("levene")!;
    expect(anovaDef.category).toBe("ANOVA");
    expect(leveneDef.category).toBe("Assumption checks");
    expect(anovaDef.supportsWelch).toBe(false);
    const classic = stage1.get("c048_anova")!;
    expect(classic.levene).toBeUndefined();
    expect(classic.homogeneity).toBeUndefined();
    expect(classic.suggestWelch).toBeUndefined();
    const result = resultSheet(
      "c048-anova-result",
      "C048 biofilm ANOVA",
      "anovaOne",
      c048Raw.id,
      {},
      classic,
    );
    const html = renderResult(result, projectWith(c048Raw));
    expect(html).not.toContain("Levene");
    expect(html).not.toContain("Welch");
    summary.c048NoAutoSuggestion = true;
    summary.c048ManualSteps = {
      wideToLongTables: 1,
      separateWelchRuns: 1,
      separateLeveneRuns: 2,
      sdColumnsForGraph: 4,
    };
  });

  it("requires a wide-to-long reshape for Levene and draws spread", () => {
    expect(c048Raw.columns).toHaveLength(4);
    expect(c048LongTable.columns[0].values).toHaveLength(24);
    expect(c048LongTable.columns[1].values.slice(0, 6)).toEqual(
      Array.from({ length: 6 }, () => "SA"),
    );
    const sdTable = makeTable("C048 biofilm SD graph", [
      ...c048Strains.flatMap((strain) => [
        {
          title: strain,
          kind: "y" as const,
          values: numbers(column(c048Raw, strain)),
        },
        {
          title: `${strain} SD`,
          kind: "y" as const,
          values: [sd(numbers(column(c048Raw, strain)))],
        },
      ]),
    ]);
    const style = createDefaultGraphStyle();
    style.errorBars = { source: "column", mode: "sd" };
    const spec = {
      ...graphSpec(
        "",
        c048Strains.map((strain) => column(sdTable, strain).id),
        "bar",
      ),
      style,
    };
    const model = plot(spec, sdTable);
    expect(model.data.filter((entry) => entry.type === "bar")).toHaveLength(4);
    for (let index = 0; index < 4; index += 1) {
      const bar = trace(model, index) as Plotly.PlotData;
      expect(bar.error_y?.array).toHaveLength(1);
      expect(Number(bar.error_y?.array?.[0])).toBeGreaterThan(0);
    }
  });
});

/* ------------------------------------------------------------------ */
/* C049 — MIC determination                                            */
/* ------------------------------------------------------------------ */

describe("C049 MIC determination", () => {
  it("fits growth probability on ln concentration", () => {
    const fit = stage1.get("c049_logistic")!;
    const intercept = coefRow(fit, "(Intercept)");
    const slope = coefRow(fit, "x");
    expect(Number(intercept.estimate)).toBeCloseTo(-1.738052134, 8);
    expect(Number(slope.estimate)).toBeCloseTo(-5.014958388, 8);
    expect(Number(slope.se)).toBeCloseTo(1.962833043, 8);
    expect(Number(slope.p)).toBeCloseTo(0.0106200238, 9);
    expect(Number(slope.oddsRatio)).toBeCloseTo(0.006637908247, 10);
    expect(scalar(fit, "aic")).toBeCloseTo(14.97460164, 7);
    expect(scalar(fit, "deviance")).toBeCloseTo(10.97460164, 7);
    expect(scalar(fit, "concordance")).toBeGreaterThan(0.7);
    expect(fit.notes).toBeUndefined();
    const x50 = -Number(intercept.estimate) / Number(slope.estimate);
    expect(Math.exp(x50)).toBeCloseTo(0.7071067812, 9);
    summary.c049 = {
      slope: Number(slope.estimate),
      oddsRatioPerEfold: Number(slope.oddsRatio),
      medianEffectiveConc: Math.exp(x50),
      aic: scalar(fit, "aic"),
      concordance: scalar(fit, "concordance"),
    };
  });

  it("reads the operational MIC manually and probes log2 absence", () => {
    unsupportedTransform(
      c049Realistic.project,
      c049Realistic.raw.id,
      column(c049Realistic.raw, "Concentration_mgL").id,
      ["log2", "log2Concentration"],
    );
    // log10/ln are supported; verify them against a fresh project.
    let fresh = projectWith(c049Realistic.raw);
    fresh = addDerived(fresh, c049Realistic.raw.id, column(c049Realistic.raw, "Concentration_mgL").id, "log10");
    expect(sheetOf(fresh, c049Realistic.raw.id).columns).toHaveLength(4);
    let freshLn = projectWith(c049Realistic.raw);
    freshLn = addDerived(freshLn, c049Realistic.raw.id, column(c049Realistic.raw, "Concentration_mgL").id, "ln");
    expect(sheetOf(freshLn, c049Realistic.raw.id).columns).toHaveLength(4);
    const concentrations = numbers(column(c049Realistic.raw, "Concentration_mgL"));
    const growth = numbers(column(c049Realistic.raw, "Growth"));
    const unique = [...new Set(concentrations)].sort((a, b) => a - b);
    const mic = unique.find((concentration) =>
      growth.every(
        (value, index) => concentrations[index] !== concentration || value === 0,
      ),
    );
    expect(mic).toBe(2);
    summary.c049.manualMic = mic;
    summary.c049.manualSteps = {
      nativeLnColumnsPerPanel: 1,
      operationalMicScans: 1,
      modelEc50Formulas: 1,
      nativeLog2Columns: 0,
    };
  });

  it("surfaces perfect separation in the strict panel", () => {
    const fit = stage1.get("c049_separated")!;
    expect(String(fit.notes)).toContain("separation");
    const slope = coefRow(fit, "x");
    expect(Math.abs(Number(slope.estimate))).toBeGreaterThan(20);
    expect(Number(slope.oddsRatio)).toBeLessThan(1e-10);
    const result = resultSheet(
      "c049-separated-result",
      "C049 separated logistic",
      "logistic",
      c049Strict.derived.id,
      {},
      fit,
    );
    const html = renderResult(result, c049Strict.project);
    expect(html).toContain("separation");
    summary.c049.strict = {
      slope: Number(slope.estimate),
      oddsRatio: Number(slope.oddsRatio),
      noteShown: html.includes("separation"),
    };
  });
});

/* ------------------------------------------------------------------ */
/* C050 — bactericidal validation                                      */
/* ------------------------------------------------------------------ */

describe("C050 bactericidal validation", () => {
  it("runs the paired signed-rank test", () => {
    const fit = stage1.get("c050_wilcoxon")!;
    expect(scalar(fit, "v")).toBe(77);
    expect(scalar(fit, "p")).toBeCloseTo(0.0009765625, 12);
    expect(scalar(fit, "nPairs")).toBe(12);
    // ciWidth is now honored by the R method: estimate is the
    // Hodges-Lehmann pseudomedian paired difference, not a log10-reduction CI.
    expect(scalar(fit, "estimate")).toBeCloseTo(2573159.75, 6);
    expect(scalar(fit, "ciLow")).toBeCloseTo(1560685.5, 6);
    expect(scalar(fit, "ciHigh")).toBeCloseTo(3622623.5, 6);
  });

  it("reports log10 reductions and exposes the zero-count censoring", () => {
    expect(c050RawReductions.filter(Number.isFinite)).toHaveLength(11);
    expect(c050RawReductions[11]).toBe(Infinity);
    expect(mean(c050RawReductions.filter(Number.isFinite))).toBeCloseTo(
      2.609086623,
      9,
    );
    expect(mean(c050FloorReductions)).toBeCloseTo(2.897903503, 9);
    expect(c050FloorReductions[11]).toBeCloseTo(6.074889183, 9);
    const afterLogValues = c050AfterLog.values;
    expect(afterLogValues[11]).toBeNull();
    expect(afterLogValues.filter((value) => typeof value === "number")).toHaveLength(11);
    const signedRank = stage1.get("c050_wilcoxon")!;
    summary.c050 = {
      meanFiniteReduction: mean(c050RawReductions.filter(Number.isFinite)),
      meanWithDetectionFloor: mean(c050FloorReductions),
      censoredPairs: 1,
      signedRankEstimate: scalar(signedRank, "estimate"),
      signedRankCiLow: scalar(signedRank, "ciLow"),
      signedRankCiHigh: scalar(signedRank, "ciHigh"),
      nativeLog10Columns: 2,
      manualSteps: [
        "paired log10-reduction arithmetic",
        "manual detection-limit floor for the zero after count",
        "interpretation of the pseudomedian CI as CFU, not log10 reduction",
      ],
    };
  });

  it("draws the paired log-count plot; the censored pair drops out", () => {
    const table = makeTable("C050 paired log counts", [
      { title: "Before log10", kind: "y", values: c050BeforeLog.values },
      { title: "After log10", kind: "y", values: c050AfterLog.values },
    ]);
    const model = plot(graphSpec("", table.columns.map((entry) => entry.id), "paired"), table);
    expect(model.data.length).toBeGreaterThanOrEqual(1);
    const allY = model.data.flatMap((entry) =>
      Array.isArray((entry as Plotly.PlotData).y)
        ? ((entry as Plotly.PlotData).y as (number | null)[])
        : [],
    );
    expect(
      allY.some(
        (value) => typeof value === "number" && !Number.isFinite(value),
      ),
    ).toBe(false);
    const subjectTrace = trace(model, 0) as Plotly.PlotData;
    expect((subjectTrace.x as unknown[]).filter((value) => value === null)).toHaveLength(11);
  });
});

/* ------------------------------------------------------------------ */
/* C051 — quorum sensing                                               */
/* ------------------------------------------------------------------ */

describe("C051 quorum sensing", () => {
  it("normalizes luminescence to OD and picks peak times manually", () => {
    unsupportedTransform(c051Project, c051Raw.id, column(c051Raw, "Lum_C0_rep1").id, [
      "ratio",
      "divide",
      "peak",
    ]);
    expect(c051Normalized.get("0_1")![9]).toBeCloseTo(
      numbers(column(c051Raw, "Lum_C0_rep1"))[9] /
        numbers(column(c051Raw, "OD_C0_rep1"))[9],
      10,
    );
    expect(c051Peaks).toEqual({
      "0": [9, 9, 9, 9],
      "0.1": [8, 8, 8, 8],
      "1": [6, 7, 7, 7],
      "10": [5, 5, 5, 5],
    });
    summary.c051ManualSteps = {
      ratioColumns: 16,
      peakPicks: 16,
      peakTableColumns: 4,
      meanCurveColumns: 4,
      peakResolutionHours: 1,
    };
  });

  it("compares peak times across inducer concentrations", () => {
    const anova = stage2.get("c051_peak_anova")!;
    expect(scalar(anova, "f")).toBeCloseTo(190.3333333, 6);
    expect(scalar(anova, "p")).toBeCloseTo(2.210374643e-10, 15);
    const tukey = anova.tukey as RResult[];
    const highVsZero = tukey.find(
      (row) => row.group1 === "Inducer 10 uM" && row.group2 === "Inducer 0 uM",
    )!;
    expect(Number(highVsZero.diff)).toBeCloseTo(-4, 9);
    expect(Number(highVsZero.pAdj)).toBeCloseTo(1.672163519e-10, 14);
  });

  it("draws the four mean normalized curves with peak markers", () => {
    const model = plot(
      {
        ...graphSpec(
          c051MeanCurves.columns[0].id,
          c051MeanCurves.columns.slice(1).map((entry) => entry.id),
          "line",
        ),
        annotations: c051Conditions.map((condition) => ({
          kind: "line",
          x: mean(c051Peaks[condition]),
          y: 0,
          x2: mean(c051Peaks[condition]),
          y2: 2500,
          axis: "xy",
        })),
      },
      c051MeanCurves,
    );
    expect(model.data).toHaveLength(4);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(4);
  });
});

/* ------------------------------------------------------------------ */
/* C052 — checkerboard interaction panel                               */
/* ------------------------------------------------------------------ */

describe("C052 checkerboard interaction panel", () => {
  it("reads both monotherapy MICs and builds the FIC chain manually", () => {
    unsupportedTransform(c052Raw ? projectWith(c052Raw) : projectWith(c052Raw), c052Raw.id, column(c052Raw, "DrugA_mgL").id, [
      "divide",
      "ratio",
      "subtract",
      "multiply",
    ]);
    expect(c052MicA).toBe(1);
    expect(c052MicB).toBe(0.5);
    expect(c052FicRows).toHaveLength(5);
    const synergy = c052FicRows.find((row) => row.a === 0.25)!;
    expect(synergy.b).toBe(0.125);
    expect(synergy.ficA).toBe(0.25);
    expect(synergy.ficB).toBe(0.25);
    expect(synergy.fici).toBe(0.5);
    expect(synergy.classification).toBe("synergy");
    expect(c052FicRows.filter((row) => row.classification === "additive")).toHaveLength(4);
    summary.c052 = {
      micA: c052MicA,
      micB: c052MicB,
      rows: c052FicRows,
      manualSteps: [
        "MIC_A lookup",
        "MIC_B lookup",
        "per-row inhibitory B lookup",
        "FIC_A = A/MIC_A",
        "FIC_B = B/MIC_B",
        "FICI = FIC_A + FIC_B",
        "classification threshold",
        "isobole reference line",
      ],
    };
  });

  it("builds a CI table and an isobole-style scatter/line graph", () => {
    expect(c052FicTable.columns.map((entry) => entry.title)).toEqual([
      "DrugA_mgL",
      "DrugB_mgL",
      "FIC_A",
      "FIC_B",
      "FICI",
    ]);
    const model = plot(
      graphSpec(
        c052IsoTable.columns[0].id,
        c052IsoTable.columns.slice(1).map((entry) => entry.id),
        "line",
      ),
      c052IsoTable,
    );
    expect(model.data).toHaveLength(3);
    const observed = (trace(model, 0) as Plotly.PlotData).y as (number | null)[];
    expect(observed).toEqual([1, 0.5, 0.25, 0.125, 0]);
    const additive = (trace(model, 1) as Plotly.PlotData).y as number[];
    expect(additive[0]).toBe(1);
    expect(additive[7]).toBe(0);
  });
});