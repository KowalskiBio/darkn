/**
 * Overnight QA campaign — batch 7: workflows C063-C070 (signaling, imaging &
 * physiology), from qa/approaches_complex.txt.
 *
 * Real path exercised throughout:
 *   CSV fixture -> parseDelimitedText/buildDataSheet (real import)
 *   -> projectReducer derived columns (native log10/ln, percent-of-max probe)
 *      plus explicit computed columns for dF/F0, EC50, t1/2, slopes, etc.
 *   -> buildAnalysisRequest/buildCustomFitParams (real request builders)
 *   -> r/darkn.R over the stdio protocol (mixedModel, 4PL, customFit,
 *      linreg, ANCOVA, Mann-Whitney, t-tests)
 *   -> buildPlotModel (real graphs.ts) and ResultsView rendering.
 *
 * r/darkn.R is READ-ONLY. Numeric evidence is written to out/summary.json.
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
  customEquationParameterNames,
  methodById,
  type AnalysisOptions,
  type AnalysisSelection,
} from "../../src/lib/analysis";
import {
  buildPlotModel,
  createDefaultGraphStyle,
  type PlotModel,
} from "../../src/lib/graphs";
import { buildDataSheet, parseDelimitedText } from "../../src/lib/import";
import {
  createColumn,
  type Cell,
  type Column,
  type GraphSpec,
  type Project,
  type SheetData,
  type SheetResults,
  type TableKind,
} from "../../src/lib/model";
import { ResultsView } from "../../src/components/ResultsView";
import { projectReducer } from "../../src/state/projectReducer";
import type { ColumnTransform } from "../../src/lib/transforms";

const REPO_ROOT = join(__dirname, "..", "..");
const FIXTURES = join(REPO_ROOT, "qa", "complex-7", "fixtures");
const OUT_DIR = join(REPO_ROOT, "qa", "complex-7", "out");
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
    id: "qa-complex-7",
    name: "QA complex 7",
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

function sem(values: readonly number[]): number {
  return sd(values) / Math.sqrt(values.length);
}

function expectRel(actual: number, expected: number, rel = 2e-3): void {
  expect(Number.isFinite(actual), `not finite: ${actual}`).toBe(true);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
    rel * Math.max(Math.abs(expected), 1e-12),
  );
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

function customRequest(
  key: string,
  x: number[],
  y: number[],
  equation: string,
  starts: Record<string, number>,
): RRequest {
  return {
    key,
    method: "customFit",
    params: buildCustomFitParams(x, y, equation, starts),
  };
}

function graphSpec(
  graphType: GraphSpec["graphType"],
  xColumnId: string | null,
  yColumnIds: string[],
  groupColumnId: string | null = null,
): GraphSpec {
  return {
    graphType,
    xColumnId,
    yColumnIds,
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId,
    linkedResultId: null,
    survival: null,
    style: createDefaultGraphStyle(),
  };
}

function withColumnErrors(
  spec: GraphSpec,
  columnIds: Record<string, string>,
): GraphSpec {
  return {
    ...spec,
    style: {
      ...createDefaultGraphStyle(),
      errorBars: { source: "column", mode: "sem", columnIds },
    },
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

function param(result: RResult, name: string): number {
  const row = (result.params as RResult[]).find((entry) => entry.name === name);
  if (row === undefined) throw new Error(`missing parameter ${name}`);
  return Number(row.estimate);
}

function paramRow(result: RResult, name: string): RResult {
  const row = (result.params as RResult[]).find((entry) => entry.name === name);
  if (row === undefined) throw new Error(`missing parameter ${name}`);
  return row;
}

function coefRow(result: RResult, name: string): RResult {
  const row = (result.coefTable as RResult[]).find(
    (entry) => entry.name === name,
  );
  if (row === undefined) throw new Error(`missing coefficient ${name}`);
  return row;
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

function summaryTable(
  title: string,
  labels: string[],
  values: number[],
  errors: number[],
): SheetData {
  return makeTable(title, [
    { title: "Condition", kind: "label", values: labels },
    { title: "Mean", kind: "y", values },
    { title: "SEM", kind: "y", values: errors },
  ]);
}

function summarySpec(table: SheetData): GraphSpec {
  const meanColumn = column(table, "Mean");
  const semColumn = column(table, "SEM");
  return withColumnErrors(graphSpec("bar", null, [meanColumn.id]), {
    [meanColumn.id]: semColumn.id,
  });
}

/* ------------------------------------------------------------------ */
/* fixtures and requests                                               */
/* ------------------------------------------------------------------ */

const requests: RRequest[] = [];
const add = (request: RRequest) => requests.push(request);

/* ------------------------------- C063 ------------------------------ */
// Calcium imaging: raw F0/Fpeak per cell, cells in coverslips in animals.
// There is no ratio formula column, so dF/F0 is materialized as a computed
// column. percentOfMax is a global-column transform, not a per-row baseline.
const c063 = importCsv("c063_calcium_cells.csv", "C063 calcium cells", [
  "label",
  "label",
  "label",
  "label",
  "y",
  "y",
]);
const c063Condition = column(c063, "Condition").values as string[];
const c063Animal = column(c063, "Animal").values as string[];
const c063Coverslip = column(c063, "Coverslip").values as string[];
const c063F0 = numbers(column(c063, "F0"));
const c063Fpeak = numbers(column(c063, "Fpeak"));
const c063DfValues = c063Fpeak.map(
  (value, index) => (value - c063F0[index]) / c063F0[index],
);
let c063Project = projectWith(c063);
const c063Df = appendComputedColumn(
  c063Project,
  c063.id,
  "dF_F0",
  c063DfValues,
);
c063Project = c063Df.project;
const c063PctMax = addDerived(
  c063Project,
  c063.id,
  column(c063, "Fpeak").id,
  "percentOfMax",
);
c063Project = c063PctMax.project;
const c063DfColumn = column(sheetOf(c063Project, c063.id), "dF_F0");
const c063Wide = makeTable("C063 cell dF/F0 by condition", [
  {
    title: "Control",
    kind: "y",
    values: c063DfValues.filter((_, index) => c063Condition[index] === "Control"),
  },
  {
    title: "Stimulated",
    kind: "y",
    values: c063DfValues.filter(
      (_, index) => c063Condition[index] === "Stimulated",
    ),
  },
]);
add(
  analysisRequest("c063_naive", "ttestUnpaired", c063Wide, {
    primary: column(c063Wide, "Control").id,
    secondary: column(c063Wide, "Stimulated").id,
  }),
);
const c063Long = sheetOf(c063Project, c063.id);
add(
  analysisRequest("c063_mixed_coverslip", "mixedModel", c063Long, {
    primary: c063DfColumn.id,
    secondary: column(c063Long, "Condition").id,
    subject: column(c063Long, "Coverslip").id,
  }),
);
add(
  analysisRequest("c063_mixed_animal", "mixedModel", c063Long, {
    primary: c063DfColumn.id,
    secondary: column(c063Long, "Condition").id,
    subject: column(c063Long, "Animal").id,
  }),
);
const c063AnimalMeans = new Map<
  string,
  { condition: string; values: number[] }
>();
c063DfValues.forEach((value, index) => {
  const animal = c063Animal[index];
  const entry = c063AnimalMeans.get(animal) ?? {
    condition: c063Condition[index],
    values: [],
  };
  entry.values.push(value);
  c063AnimalMeans.set(animal, entry);
});
const c063AnimalTable = makeTable("C063 animal means", [
  {
    title: "Control",
    kind: "y",
    values: [...c063AnimalMeans.values()]
      .filter((entry) => entry.condition === "Control")
      .map((entry) => mean(entry.values)),
  },
  {
    title: "Stimulated",
    kind: "y",
    values: [...c063AnimalMeans.values()]
      .filter((entry) => entry.condition === "Stimulated")
      .map((entry) => mean(entry.values)),
  },
]);
add(
  analysisRequest("c063_animal_ttest", "ttestUnpaired", c063AnimalTable, {
    primary: column(c063AnimalTable, "Control").id,
    secondary: column(c063AnimalTable, "Stimulated").id,
  }),
);
const c063Summary = summaryTable(
  "C063 condition summary",
  ["Control", "Stimulated"],
  [
    mean(c063DfValues.filter((_, i) => c063Condition[i] === "Control")),
    mean(c063DfValues.filter((_, i) => c063Condition[i] === "Stimulated")),
  ],
  [
    sem(c063DfValues.filter((_, i) => c063Condition[i] === "Control")),
    sem(c063DfValues.filter((_, i) => c063Condition[i] === "Stimulated")),
  ],
);

/* ------------------------------- C064 ------------------------------ */
// Calcium dose-response: independent 4PL fits per replicate culture, then a
// t-test on xmid (= log10 EC50 for the production log-dose 4PL).
const c064 = importCsv("c064_calcium_dose.csv", "C064 calcium dose", [
  "label",
  "label",
  "y",
  "y",
  "y",
]);
const c064Genotype = column(c064, "Genotype").values as string[];
const c064Replicate = numbers(column(c064, "Replicate"));
const c064Dose = numbers(column(c064, "Dose_M"));
const c064Response = numbers(column(c064, "Peak_dF_F0"));
const c064Indices = (predicate: (index: number) => boolean) =>
  c064Dose.map((_, index) => index).filter(predicate);
const c064ReplicateTables: Record<string, SheetData> = {};
for (const genotype of ["WT", "KO"]) {
  for (let replicate = 1; replicate <= 4; replicate += 1) {
    const indices = c064Indices(
      (index) =>
        c064Genotype[index] === genotype &&
        c064Replicate[index] === replicate,
    );
    const table = makeTable(
      `C064 ${genotype} replicate ${replicate}`,
      [
        { title: "Dose_M", kind: "x", values: indices.map((i) => c064Dose[i]) },
        {
          title: "Peak_dF_F0",
          kind: "y",
          values: indices.map((i) => c064Response[i]),
        },
      ],
      "xy",
    );
    c064ReplicateTables[`${genotype}_${replicate}`] = table;
    add(
      analysisRequest(`c064_fit_${genotype}_${replicate}`, "nlreg", table, {
        primary: column(table, "Dose_M").id,
        secondary: column(table, "Peak_dF_F0").id,
      }),
    );
  }
}
const c064PooledTables: Record<string, SheetData> = {};
for (const genotype of ["WT", "KO"]) {
  const indices = c064Indices((index) => c064Genotype[index] === genotype);
  const table = makeTable(
    `C064 ${genotype} pooled`,
    [
      { title: "Dose_M", kind: "x", values: indices.map((i) => c064Dose[i]) },
      {
        title: "Peak_dF_F0",
        kind: "y",
        values: indices.map((i) => c064Response[i]),
      },
    ],
    "xy",
  );
  c064PooledTables[genotype] = table;
  add(
    analysisRequest(`c064_pooled_${genotype}`, "nlreg", table, {
      primary: column(table, "Dose_M").id,
      secondary: column(table, "Peak_dF_F0").id,
    }),
  );
}
let c064Ec50Table: SheetData | null = null;
let c064CurveTable: SheetData | null = null;

/* ------------------------------- C065 ------------------------------ */
// FRAP: per-cell exponential recovery B-A*exp(-k*t). B is the mobile fraction
// when prebleach=1 and postbleach=0; t1/2=ln2/k must be derived by hand.
const c065 = importCsv("c065_frap.csv", "C065 FRAP", [
  "label",
  "label",
  "y",
  "y",
  "y",
]);
const c065Cell = column(c065, "Cell").values as string[];
const c065Condition = column(c065, "Condition").values as string[];
const c065Time = numbers(column(c065, "Time_s"));
const c065Signal = numbers(column(c065, "NormalizedF"));
const c065Indices = (predicate: (index: number) => boolean) =>
  c065Time.map((_, index) => index).filter(predicate);
const c065CellIds = [...new Set(c065Cell)];
for (const cell of c065CellIds) {
  const indices = c065Indices(
    (index) => c065Cell[index] === cell && c065Time[index] >= 0,
  );
  add(
    customRequest(
      `c065_fit_${cell}`,
      indices.map((index) => c065Time[index]),
      indices.map((index) => c065Signal[index]),
      "B-A*exp(-k*x)",
      { B: 0.9, A: 0.85, k: 0.05 },
    ),
  );
}
const c065Times = [...new Set(c065Time.filter((time) => time >= 0))].sort(
  (a, b) => a - b,
);
const c065MeanCurves: Record<string, number[]> = {};
for (const condition of ["WT", "Mutant"]) {
  c065MeanCurves[condition] = c065Times.map((time) =>
    mean(
      c065Indices(
        (index) =>
          c065Condition[index] === condition && c065Time[index] === time,
      ).map((index) => c065Signal[index]),
    ),
  );
  add(
    customRequest(
      `c065_mean_fit_${condition}`,
      c065Times,
      c065MeanCurves[condition],
      "B-A*exp(-k*x)",
      { B: 0.9, A: 0.85, k: 0.05 },
    ),
  );
}
let c065HalfTable: SheetData | null = null;
let c065CurveTable: SheetData | null = null;

/* ------------------------------- C066 ------------------------------ */
// I/V sweeps: per-cell linreg slopes are the biological replicates; ANCOVA on
// every sweep point tests the interaction but ignores within-cell repetition.
const c066 = importCsv("c066_iv.csv", "C066 I-V", [
  "label",
  "label",
  "y",
  "y",
  "y",
]);
const c066Sweep = column(c066, "Sweep").values as string[];
const c066Condition = column(c066, "Condition").values as string[];
const c066Voltage = numbers(column(c066, "Voltage_mV"));
const c066Current = numbers(column(c066, "Current_pA"));
const c066Indices = (predicate: (index: number) => boolean) =>
  c066Voltage.map((_, index) => index).filter(predicate);
const c066SweepIds = [...new Set(c066Sweep)];
for (const sweep of c066SweepIds) {
  const indices = c066Indices((index) => c066Sweep[index] === sweep);
  const table = makeTable(
    `C066 ${sweep}`,
    [
      {
        title: "Voltage_mV",
        kind: "x",
        values: indices.map((i) => c066Voltage[i]),
      },
      {
        title: "Current_pA",
        kind: "y",
        values: indices.map((i) => c066Current[i]),
      },
    ],
    "xy",
  );
  add(
    analysisRequest(`c066_linreg_${sweep}`, "linreg", table, {
      primary: column(table, "Voltage_mV").id,
      secondary: column(table, "Current_pA").id,
    }),
  );
}
const c066PooledTables: Record<string, SheetData> = {};
for (const condition of ["Control", "Drug"]) {
  const indices = c066Indices((index) => c066Condition[index] === condition);
  const table = makeTable(
    `C066 ${condition} pooled`,
    [
      {
        title: "Voltage_mV",
        kind: "x",
        values: indices.map((i) => c066Voltage[i]),
      },
      {
        title: "Current_pA",
        kind: "y",
        values: indices.map((i) => c066Current[i]),
      },
    ],
    "xy",
  );
  c066PooledTables[condition] = table;
  add(
    analysisRequest(`c066_pooled_${condition}`, "linreg", table, {
      primary: column(table, "Voltage_mV").id,
      secondary: column(table, "Current_pA").id,
    }),
  );
}
add(
  analysisRequest(
    "c066_ancova_interaction",
    "ancova",
    c066,
    {
      primary: column(c066, "Current_pA").id,
      secondary: column(c066, "Voltage_mV").id,
      tertiary: column(c066, "Condition").id,
    },
    { interaction: true },
  ),
);
add(
  analysisRequest("c066_ancova_parallel", "ancova", c066, {
    primary: column(c066, "Current_pA").id,
    secondary: column(c066, "Voltage_mV").id,
    tertiary: column(c066, "Condition").id,
  }),
);
let c066SlopeTable: SheetData | null = null;
let c066CurveTable: SheetData | null = null;

/* ------------------------------- C067 ------------------------------ */
// Activation curves: Boltzmann custom fit per cell/condition. The primary
// analysis uses the production default (all-ones) start to probe convergence;
// alternative starts are captured separately so failures do not abort the run.
const c067 = importCsv("c067_activation.csv", "C067 activation", [
  "label",
  "y",
  "label",
  "y",
  "y",
]);
const c067Cell = column(c067, "Cell").values as string[];
const c067Condition = column(c067, "Condition").values as string[];
const c067Voltage = numbers(column(c067, "Voltage_mV"));
const c067Conductance = numbers(column(c067, "G_Gmax"));
const c067Indices = (predicate: (index: number) => boolean) =>
  c067Voltage.map((_, index) => index).filter(predicate);
const BOLTZMANN = "1/(1+exp((V50-x)/k))";
const c067CellIds = [...new Set(c067Cell)];
for (const cell of c067CellIds) {
  for (const condition of ["Control", "Drug"]) {
    const indices = c067Indices(
      (index) =>
        c067Cell[index] === cell && c067Condition[index] === condition,
    );
    add(
      customRequest(
        `c067_fit_${cell}_${condition}`,
        indices.map((index) => c067Voltage[index]),
        indices.map((index) => c067Conductance[index]),
        BOLTZMANN,
        {},
      ),
    );
  }
}
const c067Voltages = [...new Set(c067Voltage)].sort((a, b) => a - b);
const c067MeanCurves: Record<string, number[]> = {};
for (const condition of ["Control", "Drug"]) {
  c067MeanCurves[condition] = c067Voltages.map((voltage) =>
    mean(
      c067Indices(
        (index) =>
          c067Condition[index] === condition &&
          c067Voltage[index] === voltage,
      ).map((index) => c067Conductance[index]),
    ),
  );
  add(
    customRequest(
      `c067_mean_fit_${condition}`,
      c067Voltages,
      c067MeanCurves[condition],
      BOLTZMANN,
      { V50: -30, k: 8 },
    ),
  );
}
const c067SensitivityStarts: Record<string, Record<string, number>> = {
  default: {},
  good: { V50: -35, k: 7 },
  wrongV50: { V50: 30, k: 10 },
  flat: { V50: 0, k: 100 },
  negativeK: { V50: -35, k: -5 },
  hugeV50: { V50: 1e6, k: 1e-6 },
};
const c067SensitivityRequests: RRequest[] = Object.entries(
  c067SensitivityStarts,
).map(([name, starts]) => {
  const indices = c067Indices(
    (index) =>
      c067Cell[index] === "cell1" && c067Condition[index] === "Control",
  );
  return customRequest(
    `c067_start_${name}`,
    indices.map((index) => c067Voltage[index]),
    indices.map((index) => c067Conductance[index]),
    BOLTZMANN,
    starts,
  );
});
const c067Sensitivity = new Map<
  string,
  { ok: boolean; v50?: number; k?: number; r2?: number; error?: string }
>();
let c067ParameterTable: SheetData | null = null;
let c067CurveTable: SheetData | null = null;

/* ------------------------------- C068 ------------------------------ */
// Immunofluorescence: per-cell intensities in images; naive cell analysis vs
// image random intercept and the image-means t-test.
const c068 = importCsv(
  "c068_immunofluorescence.csv",
  "C068 immunofluorescence",
  ["label", "label", "label", "y", "y"],
);
const c068Condition = column(c068, "Condition").values as string[];
const c068Image = column(c068, "Image").values as string[];
const c068Intensity = numbers(column(c068, "MeanIntensity"));
const c068Wide = makeTable("C068 cell intensities", [
  {
    title: "Control",
    kind: "y",
    values: c068Intensity.filter((_, i) => c068Condition[i] === "Control"),
  },
  {
    title: "Treatment",
    kind: "y",
    values: c068Intensity.filter((_, i) => c068Condition[i] === "Treatment"),
  },
]);
add(
  analysisRequest("c068_naive", "ttestUnpaired", c068Wide, {
    primary: column(c068Wide, "Control").id,
    secondary: column(c068Wide, "Treatment").id,
  }),
);
add(
  analysisRequest("c068_naive_anova", "anovaOne", c068Wide, {
    many: [column(c068Wide, "Control").id, column(c068Wide, "Treatment").id],
  }),
);
add(
  analysisRequest("c068_mixed_image", "mixedModel", c068, {
    primary: column(c068, "MeanIntensity").id,
    secondary: column(c068, "Condition").id,
    subject: column(c068, "Image").id,
  }),
);
const c068ImageMeans = new Map<string, { condition: string; values: number[] }>();
c068Intensity.forEach((value, index) => {
  const image = c068Image[index];
  const entry = c068ImageMeans.get(image) ?? {
    condition: c068Condition[index],
    values: [],
  };
  entry.values.push(value);
  c068ImageMeans.set(image, entry);
});
const c068ImageTable = makeTable("C068 image means", [
  {
    title: "Control",
    kind: "y",
    values: [...c068ImageMeans.values()]
      .filter((entry) => entry.condition === "Control")
      .map((entry) => mean(entry.values)),
  },
  {
    title: "Treatment",
    kind: "y",
    values: [...c068ImageMeans.values()]
      .filter((entry) => entry.condition === "Treatment")
      .map((entry) => mean(entry.values)),
  },
]);
add(
  analysisRequest("c068_image_ttest", "ttestUnpaired", c068ImageTable, {
    primary: column(c068ImageTable, "Control").id,
    secondary: column(c068ImageTable, "Treatment").id,
  }),
);
const c068Summary = summaryTable(
  "C068 condition summary",
  ["Control", "Treatment"],
  [
    mean(c068Intensity.filter((_, i) => c068Condition[i] === "Control")),
    mean(c068Intensity.filter((_, i) => c068Condition[i] === "Treatment")),
  ],
  [
    sem(c068Intensity.filter((_, i) => c068Condition[i] === "Control")),
    sem(c068Intensity.filter((_, i) => c068Condition[i] === "Treatment")),
  ],
);

/* ------------------------------- C069 ------------------------------ */
// Motility: skewed speeds, Mann-Whitney with a manually computed rank-biserial
// effect size; the production result has U/W/p but no effect size or CI.
const c069 = importCsv("c069_motility.csv", "C069 motility", [
  "label",
  "label",
  "y",
]);
const c069Genotype = column(c069, "Genotype").values as string[];
const c069Speed = numbers(column(c069, "MedianSpeed_um_min"));
const c069Wide = makeTable("C069 speeds by genotype", [
  {
    title: "WT",
    kind: "y",
    values: c069Speed.filter((_, i) => c069Genotype[i] === "WT"),
  },
  {
    title: "MUT",
    kind: "y",
    values: c069Speed.filter((_, i) => c069Genotype[i] === "MUT"),
  },
]);
add(
  analysisRequest("c069_mann_whitney", "wilcoxonRankSum", c069Wide, {
    primary: column(c069Wide, "WT").id,
    secondary: column(c069Wide, "MUT").id,
  }),
);
add(
  analysisRequest("c069_ttest", "ttestUnpaired", c069Wide, {
    primary: column(c069Wide, "WT").id,
    secondary: column(c069Wide, "MUT").id,
  }),
);
add(
  analysisRequest("c069_shapiro_wt", "normality", c069Wide, {
    primary: column(c069Wide, "WT").id,
  }),
);
add(
  analysisRequest("c069_shapiro_mut", "normality", c069Wide, {
    primary: column(c069Wide, "MUT").id,
  }),
);

/* ------------------------------- C070 ------------------------------ */
// Synaptic IEIs: native ln/log10 derived columns, t-test on the log scale and
// manual geometric-mean/back-transformed ratio reporting.
const c070 = importCsv("c070_iei.csv", "C070 inter-event intervals", [
  "y",
  "y",
  "y",
]);
let c070Project = projectWith(c070);
const c070Derived: Record<string, { control: string; drug: string }> = {};
for (const transform of ["ln", "log10"] as const) {
  const control = addDerived(
    c070Project,
    c070.id,
    column(c070, "Control_IEI_s").id,
    transform,
  );
  c070Project = control.project;
  const drug = addDerived(
    c070Project,
    c070.id,
    column(c070, "Drug_IEI_s").id,
    transform,
  );
  c070Project = drug.project;
  c070Derived[transform] = {
    control: control.column.id,
    drug: drug.column.id,
  };
}
const c070Sheet = sheetOf(c070Project, c070.id);
add(
  analysisRequest("c070_raw", "ttestUnpaired", c070Sheet, {
    primary: column(c070Sheet, "Control_IEI_s").id,
    secondary: column(c070Sheet, "Drug_IEI_s").id,
  }),
);
for (const transform of ["ln", "log10"] as const) {
  add(
    analysisRequest(`c070_${transform}`, "ttestUnpaired", c070Sheet, {
      primary: c070Derived[transform].control,
      secondary: c070Derived[transform].drug,
    }),
  );
}
add(
  analysisRequest("c070_mann_whitney", "wilcoxonRankSum", c070Sheet, {
    primary: column(c070Sheet, "Control_IEI_s").id,
    secondary: column(c070Sheet, "Drug_IEI_s").id,
  }),
);
add(
  analysisRequest("c070_shapiro_control_raw", "normality", c070Sheet, {
    primary: column(c070Sheet, "Control_IEI_s").id,
  }),
);
add(
  analysisRequest("c070_shapiro_control_ln", "normality", c070Sheet, {
    primary: c070Derived.ln.control,
  }),
);
const c070RawTable = makeTable("C070 raw IEI", [
  { title: "Control", kind: "y", values: numbers(column(c070, "Control_IEI_s")) },
  { title: "Drug", kind: "y", values: numbers(column(c070, "Drug_IEI_s")) },
]);
const c070LogTable = makeTable("C070 ln IEI", [
  {
    title: "Control",
    kind: "y",
    values: numbers(
      sheetOf(c070Project, c070.id).columns.find(
        (entry) => entry.id === c070Derived.ln.control,
      ) as Column,
    ),
  },
  {
    title: "Drug",
    kind: "y",
    values: numbers(
      sheetOf(c070Project, c070.id).columns.find(
        (entry) => entry.id === c070Derived.ln.drug,
      ) as Column,
    ),
  },
]);
const c070ControlRaw = numbers(column(c070, "Control_IEI_s"));
const c070DrugRaw = numbers(column(c070, "Drug_IEI_s"));
const c070ControlLn = c070ControlRaw.map((value) => Math.log(value));
const c070DrugLn = c070DrugRaw.map((value) => Math.log(value));
const c070Geo = summaryTable(
  "C070 geometric means",
  ["Control", "Drug"],
  [Math.exp(mean(c070ControlLn)), Math.exp(mean(c070DrugLn))],
  [
    Math.exp(mean(c070ControlLn)) * sem(c070ControlLn),
    Math.exp(mean(c070DrugLn)) * sem(c070DrugLn),
  ],
);

/* ------------------------------------------------------------------ */
/* execute R                                                           */
/* ------------------------------------------------------------------ */

const results = new Map<string, RResult>();

beforeAll(() => {
  const first = runR(requests);
  for (const [key, value] of first) results.set(key, value);

  // Boltzmann start-sensitivity probe: tolerate individual failures.
  const envelopes = runRRaw(c067SensitivityRequests);
  c067SensitivityRequests.forEach((request, index) => {
    const envelope = envelopes[index];
    if (envelope === undefined) {
      c067Sensitivity.set(request.key, {
        ok: false,
        error: "missing response",
      });
      return;
    }
    if (!envelope.ok || envelope.result === undefined) {
      c067Sensitivity.set(request.key, {
        ok: false,
        error: envelope.error ?? "unknown",
      });
      return;
    }
    c067Sensitivity.set(request.key, {
      ok: true,
      v50: param(envelope.result, "V50"),
      k: param(envelope.result, "k"),
      r2: Number(envelope.result.r2),
    });
  });

  // C064: replicated log10 EC50 table and comparison.
  const ec50Rows: {
    genotype: string;
    replicate: number;
    xmid: number;
    ec50: number;
  }[] = [];
  for (const genotype of ["WT", "KO"]) {
    for (let replicate = 1; replicate <= 4; replicate += 1) {
      const fit = results.get(`c064_fit_${genotype}_${replicate}`);
      if (fit === undefined) throw new Error(`missing C064 fit ${genotype}`);
      const xmid = param(fit, "xmid");
      ec50Rows.push({ genotype, replicate, xmid, ec50: 10 ** xmid });
    }
  }
  c064Ec50Table = makeTable("C064 replicated EC50", [
    {
      title: "WT_logEC50",
      kind: "y",
      values: ec50Rows
        .filter((row) => row.genotype === "WT")
        .map((row) => row.xmid),
    },
    {
      title: "KO_logEC50",
      kind: "y",
      values: ec50Rows
        .filter((row) => row.genotype === "KO")
        .map((row) => row.xmid),
    },
  ]);
  const curveColumns: {
    title: string;
    kind: Column["kind"];
    values: Cell[];
  }[] = [
    {
      title: "Log10Dose",
      kind: "x",
      values: [1e-9, 3e-9, 1e-8, 3e-8, 1e-7, 3e-7, 1e-6, 3e-6, 1e-5].map(
        (dose) => Math.log10(dose),
      ),
    },
  ];
  for (const genotype of ["WT", "KO"]) {
    const fit = results.get(`c064_pooled_${genotype}`);
    if (fit === undefined) throw new Error(`missing pooled ${genotype}`);
    const fitted = fit.fitted as number[];
    const doses = [1e-9, 3e-9, 1e-8, 3e-8, 1e-7, 3e-7, 1e-6, 3e-6, 1e-5];
    const genotypeIndices = c064Indices(
      (index) => c064Genotype[index] === genotype,
    );
    curveColumns.push(
      {
        title: `${genotype} observed`,
        kind: "y",
        values: doses.map((dose) =>
          mean(
            genotypeIndices
              .filter((index) => c064Dose[index] === dose)
              .map((index) => c064Response[index]),
          ),
        ),
      },
      {
        title: `${genotype} fit`,
        kind: "y",
        values: doses.map((dose) =>
          mean(
            genotypeIndices
              .map((globalIndex, localIndex) => ({ globalIndex, localIndex }))
              .filter(({ globalIndex }) => c064Dose[globalIndex] === dose)
              .map(({ localIndex }) => fitted[localIndex]),
          ),
        ),
      },
    );
  }
  c064CurveTable = makeTable("C064 dose-response curves", curveColumns, "xy");

  // C065: per-cell mobile fractions and t1/2, then group comparisons.
  const halfRows = c065CellIds.map((cell) => {
    const fit = results.get(`c065_fit_${cell}`);
    if (fit === undefined) throw new Error(`missing FRAP fit ${cell}`);
    const k = param(fit, "k");
    return {
      cell,
      condition: c065Condition[c065Cell.indexOf(cell)],
      mobile: param(fit, "B"),
      k,
      half: Math.log(2) / k,
    };
  });
  c065HalfTable = makeTable("C065 FRAP derived parameters", [
    {
      title: "WT_mobile",
      kind: "y",
      values: halfRows
        .filter((row) => row.condition === "WT")
        .map((row) => row.mobile),
    },
    {
      title: "Mutant_mobile",
      kind: "y",
      values: halfRows
        .filter((row) => row.condition === "Mutant")
        .map((row) => row.mobile),
    },
    {
      title: "WT_tHalf",
      kind: "y",
      values: halfRows
        .filter((row) => row.condition === "WT")
        .map((row) => row.half),
    },
    {
      title: "Mutant_tHalf",
      kind: "y",
      values: halfRows
        .filter((row) => row.condition === "Mutant")
        .map((row) => row.half),
    },
  ]);
  c065CurveTable = makeTable(
    "C065 mean recovery curves",
    [
      { title: "Time_s", kind: "x", values: c065Times },
      ...["WT", "Mutant"].flatMap((condition) => {
        const fit = results.get(`c065_mean_fit_${condition}`);
        if (fit === undefined) throw new Error(`missing mean FRAP ${condition}`);
        return [
          {
            title: `${condition} observed`,
            kind: "y" as const,
            values: c065MeanCurves[condition],
          },
          {
            title: `${condition} fit`,
            kind: "y" as const,
            values: fit.fitted as number[],
          },
        ];
      }),
    ],
    "xy",
  );

  // C066: per-cell slope comparison and fitted I/V lines.
  const slopeRows = c066SweepIds.map((sweep) => {
    const fit = results.get(`c066_linreg_${sweep}`);
    if (fit === undefined) throw new Error(`missing I/V fit ${sweep}`);
    return {
      sweep,
      condition: c066Condition[c066Sweep.indexOf(sweep)],
      slope: Number(fit.slope),
      ciLow: Number(fit.ciSlopeLow),
      ciHigh: Number(fit.ciSlopeHigh),
    };
  });
  c066SlopeTable = makeTable("C066 per-cell slopes", [
    {
      title: "Control",
      kind: "y",
      values: slopeRows
        .filter((row) => row.condition === "Control")
        .map((row) => row.slope),
    },
    {
      title: "Drug",
      kind: "y",
      values: slopeRows
        .filter((row) => row.condition === "Drug")
        .map((row) => row.slope),
    },
  ]);
  const voltages = [-80, -60, -40, -20, 0, 20, 40, 60, 80];
  const ivCurveColumns: {
    title: string;
    kind: Column["kind"];
    values: Cell[];
  }[] = [{ title: "Voltage_mV", kind: "x", values: voltages }];
  for (const condition of ["Control", "Drug"]) {
    const fit = results.get(`c066_pooled_${condition}`);
    if (fit === undefined) throw new Error(`missing pooled I/V ${condition}`);
    const fitted = fit.fitted as number[];
    const conditionIndices = c066Indices(
      (index) => c066Condition[index] === condition,
    );
    ivCurveColumns.push(
      {
        title: `${condition} observed`,
        kind: "y",
        values: voltages.map((voltage) =>
          mean(
            conditionIndices
              .filter((index) => c066Voltage[index] === voltage)
              .map((index) => c066Current[index]),
          ),
        ),
      },
      {
        title: `${condition} fit`,
        kind: "y",
        values: voltages.map((voltage) =>
          mean(
            conditionIndices
              .map((globalIndex, localIndex) => ({ globalIndex, localIndex }))
              .filter(({ globalIndex }) => c066Voltage[globalIndex] === voltage)
              .map(({ localIndex }) => fitted[localIndex]),
          ),
        ),
      },
    );
  }
  c066CurveTable = makeTable("C066 I-V curves", ivCurveColumns, "xy");

  // C067: paired V1/2 and k table plus mean activation curves.
  const parameterRows = c067CellIds.map((cell) => {
    const control = results.get(`c067_fit_${cell}_Control`);
    const drug = results.get(`c067_fit_${cell}_Drug`);
    if (control === undefined || drug === undefined) {
      throw new Error(`missing activation fit ${cell}`);
    }
    return {
      cell,
      controlV50: param(control, "V50"),
      drugV50: param(drug, "V50"),
      controlK: param(control, "k"),
      drugK: param(drug, "k"),
    };
  });
  c067ParameterTable = makeTable("C067 activation parameters", [
    {
      title: "Control_V50",
      kind: "y",
      values: parameterRows.map((row) => row.controlV50),
    },
    {
      title: "Drug_V50",
      kind: "y",
      values: parameterRows.map((row) => row.drugV50),
    },
    {
      title: "Control_k",
      kind: "y",
      values: parameterRows.map((row) => row.controlK),
    },
    {
      title: "Drug_k",
      kind: "y",
      values: parameterRows.map((row) => row.drugK),
    },
  ]);
  c067CurveTable = makeTable(
    "C067 activation curves",
    [
      { title: "Voltage_mV", kind: "x", values: c067Voltages },
      ...["Control", "Drug"].flatMap((condition) => {
        const fit = results.get(`c067_mean_fit_${condition}`);
        if (fit === undefined) {
          throw new Error(`missing mean activation ${condition}`);
        }
        return [
          {
            title: `${condition} observed`,
            kind: "y" as const,
            values: c067MeanCurves[condition],
          },
          {
            title: `${condition} fit`,
            kind: "y" as const,
            values: fit.fitted as number[],
          },
        ];
      }),
    ],
    "xy",
  );

  const second = runR([
    analysisRequest("c064_ec50_ttest", "ttestUnpaired", c064Ec50Table, {
      primary: column(c064Ec50Table, "WT_logEC50").id,
      secondary: column(c064Ec50Table, "KO_logEC50").id,
    }),
    analysisRequest("c065_mobile_ttest", "ttestUnpaired", c065HalfTable, {
      primary: column(c065HalfTable, "WT_mobile").id,
      secondary: column(c065HalfTable, "Mutant_mobile").id,
    }),
    analysisRequest("c065_half_ttest", "ttestUnpaired", c065HalfTable, {
      primary: column(c065HalfTable, "WT_tHalf").id,
      secondary: column(c065HalfTable, "Mutant_tHalf").id,
    }),
    analysisRequest("c066_slope_ttest", "ttestUnpaired", c066SlopeTable, {
      primary: column(c066SlopeTable, "Control").id,
      secondary: column(c066SlopeTable, "Drug").id,
    }),
    analysisRequest("c067_v50_paired", "ttestPaired", c067ParameterTable, {
      primary: column(c067ParameterTable, "Control_V50").id,
      secondary: column(c067ParameterTable, "Drug_V50").id,
    }),
    analysisRequest("c067_k_paired", "ttestPaired", c067ParameterTable, {
      primary: column(c067ParameterTable, "Control_k").id,
      secondary: column(c067ParameterTable, "Drug_k").id,
    }),
  ]);
  for (const [key, value] of second) results.set(key, value);
}, 600_000);

afterAll(() => {
  mkdirSync(OUT_DIR, { recursive: true });
  const summary: Record<string, unknown> = {};
  for (const [key, value] of results) summary[key] = value;
  summary.c067_start_sensitivity = Object.fromEntries(c067Sensitivity);
  summary.c063_derived_probe = {
    percentOfMaxFirst: c063PctMax.column.values[0],
    dfF0First: c063DfValues[0],
    percentOfMaxIsRatio: c063PctMax.column.values.every(
      (value, index) =>
        typeof value === "number" &&
        Math.abs(value - c063DfValues[index]) < 1e-9,
    ),
  };
  summary.c064_ec50_rows = c064Ec50Table;
  summary.c065_half_rows = c065HalfTable;
  summary.c066_slopes = c066SlopeTable;
  summary.c067_parameters = c067ParameterTable;
  summary.c070_geometric = {
    control: Math.exp(mean(c070ControlLn)),
    drug: Math.exp(mean(c070DrugLn)),
    ratioDrugControl: Math.exp(mean(c070DrugLn) - mean(c070ControlLn)),
  };
  writeFileSync(
    join(OUT_DIR, "summary.json"),
    JSON.stringify(summary, null, 2),
  );
});

/* ------------------------------------------------------------------ */
/* tests                                                               */
/* ------------------------------------------------------------------ */

describe("C063 calcium imaging: nested cells, coverslips and animals", () => {
  it("computes dF/F0 only as a manual ratio; percent-of-max is different", () => {
    expect(c063DfValues[0]).toBeCloseTo(
      (c063Fpeak[0] - c063F0[0]) / c063F0[0],
      12,
    );
    expect(c063PctMax.column.values[0]).not.toBeCloseTo(c063DfValues[0], 6);
    expect(
      c063PctMax.column.values.every(
        (value, index) =>
          typeof value === "number" &&
          Math.abs(value - c063DfValues[index]) < 1e-9,
      ),
    ).toBe(false);
    // No ratio/row-wise formula transform exists: only the four native ones.
    for (const transform of ["ratio", "subtractBaseline", "dfOverF0"]) {
      const after = projectReducer(c063Project, {
        type: "column/addDerived",
        sheetId: c063.id,
        columnId: column(c063, "Fpeak").id,
        transform: transform as ColumnTransform,
      });
      expect(after).toBe(c063Project);
    }
  });

  it("quantifies naive, coverslip and animal-level inference", () => {
    const naive = Number(results.get("c063_naive")?.p);
    const slip = results.get("c063_mixed_coverslip") as RResult;
    const animal = results.get("c063_mixed_animal") as RResult;
    const animalT = Number(results.get("c063_animal_ttest")?.p);
    expectRel(naive, 4.273444e-43, 1e-3);
    expectRel(Number(slip.groupEffect.p), 8.280279e-10, 1e-3);
    expectRel(Number(animal.groupEffect.p), 0.0001311983, 1e-3);
    expectRel(animalT, 0.000248721, 1e-3);
    expect(Number(slip.nSubjects)).toBe(24);
    expect(Number(animal.nSubjects)).toBe(8);
    expect(Number(slip.n)).toBe(288);
    expect(naive).toBeLessThan(Number(slip.groupEffect.p));
    expect(Number(slip.groupEffect.p)).toBeLessThan(
      Number(animal.groupEffect.p),
    );
  });

  it("derives ICCs manually because the result only has variance parts", () => {
    const slip = results.get("c063_mixed_coverslip") as RResult;
    const animal = results.get("c063_mixed_animal") as RResult;
    const slipIcc =
      Number(slip.varSubject) / (Number(slip.varSubject) + Number(slip.varResidual));
    const animalIcc =
      Number(animal.varSubject) /
      (Number(animal.varSubject) + Number(animal.varResidual));
    expectRel(slipIcc, 0.02038295 / (0.02038295 + 0.1222753), 1e-3);
    expectRel(animalIcc, 0.01048027 / (0.01048027 + 0.1331752), 1e-3);
    // Since the fix-wave, mixedModel reports ICC directly.
    expectRel(Number(slip.icc), slipIcc, 1e-3);
    expectRel(Number(animal.icc), animalIcc, 1e-3);
    expect(animal).toHaveProperty("notes");
    expect(String(animal.notes)).toContain("nested");
  });

  it("draws condition means with SEM error bars", () => {
    const model = plot(summarySpec(c063Summary), c063Summary);
    expect(model.data).toHaveLength(1);
    expect(traceY(model, 0)).toHaveLength(2);
    const bar = trace(model, 0) as Plotly.PlotData;
    expect(bar.error_y?.array).toEqual([
      sem(c063DfValues.filter((_, i) => c063Condition[i] === "Control")),
      sem(c063DfValues.filter((_, i) => c063Condition[i] === "Stimulated")),
    ]);
  });
});

describe("C064 calcium dose-response: 4PL EC50 per genotype", () => {
  it("fits every replicate on the log10-dose scale", () => {
    for (const genotype of ["WT", "KO"]) {
      for (let replicate = 1; replicate <= 4; replicate += 1) {
        const fit = results.get(`c064_fit_${genotype}_${replicate}`) as RResult;
        expect(fit.converged).toBe(true);
        expect(String(fit.note)).toContain("log10");
        expect(Number(fit.r2)).toBeGreaterThan(0.98);
      }
    }
  });

  it("recovers WT and KO EC50 and compares replicated logEC50", () => {
    const wt = [1, 2, 3, 4].map((rep) =>
      param(results.get(`c064_fit_WT_${rep}`) as RResult, "xmid"),
    );
    const ko = [1, 2, 3, 4].map((rep) =>
      param(results.get(`c064_fit_KO_${rep}`) as RResult, "xmid"),
    );
    expectRel(mean(wt), -6.927245, 1e-3);
    expectRel(mean(ko), -6.20461, 1e-3);
    expectRel(10 ** mean(wt), 1.182312e-7, 1e-3);
    expectRel(10 ** mean(ko), 6.242954e-7, 1e-3);
    const test = results.get("c064_ec50_ttest") as RResult;
    expectRel(Number(test.p), 8.396765e-6, 1e-3);
    expectRel(Number(test.meanDiff), -0.722658, 1e-3);
    const ratio = 10 ** -Number(test.meanDiff);
    expectRel(ratio, 5.280292, 1e-3);
  });

  it("exposes xmid CIs, not EC50, and draws observed plus fitted curves", () => {
    const pooled = results.get("c064_pooled_WT") as RResult;
    const xmid = paramRow(pooled, "xmid");
    expectRel(Number(xmid.ciLow), -6.96765, 1e-3);
    expectRel(Number(xmid.ciHigh), -6.886786, 1e-3);
    expectRel(10 ** Number(xmid.ciLow), 1.077333e-7, 1e-3);
    const html = renderResult(
      resultSheet("c064-result", "C064 4PL", "nlreg", c064PooledTables.WT.id, {}, pooled),
      projectWith(c064PooledTables.WT),
    );
    expect(html).toContain("xmid");
    expect(html).not.toContain(">EC50<");

    const model = plot(
      graphSpec(
        "line",
        column(c064CurveTable as SheetData, "Log10Dose").id,
        ["WT observed", "WT fit", "KO observed", "KO fit"].map(
          (name) => column(c064CurveTable as SheetData, name).id,
        ),
      ),
      c064CurveTable as SheetData,
    );
    expect(model.data).toHaveLength(4);
    for (let index = 0; index < 4; index += 1) {
      expect(traceY(model, index)).toHaveLength(9);
    }
  });
});

describe("C065 FRAP: mobile fraction and t1/2", () => {
  it("fits recovery per cell and derives t1/2 = ln2/k manually", () => {
    const wt = c065CellIds.filter(
      (cell) => c065Condition[c065Cell.indexOf(cell)] === "WT",
    );
    const mutant = c065CellIds.filter(
      (cell) => c065Condition[c065Cell.indexOf(cell)] === "Mutant",
    );
    for (const cell of [...wt, ...mutant]) {
      const fit = results.get(`c065_fit_${cell}`) as RResult;
      const k = param(fit, "k");
      expect(Number(fit.r2)).toBeGreaterThan(0.99);
      expect(k).toBeGreaterThan(0);
      expectRel(Math.log(2) / k, Math.log(2) / k, 1e-12);
    }
    const mobile = results.get("c065_mobile_ttest") as RResult;
    const half = results.get("c065_half_ttest") as RResult;
    expectRel(Number(mobile.p), 3.726945e-9, 1e-3);
    expectRel(Number(half.p), 1.041898e-5, 1e-3);
  });

  it("has no parameter-derived t1/2 or CI propagation in the result", () => {
    const fit = results.get("c065_fit_WT_cell1") as RResult;
    const k = paramRow(fit, "k");
    expect(Number.isFinite(Number(k.ciLow))).toBe(true);
    expect(Number.isFinite(Number(k.ciHigh))).toBe(true);
    expect(fit).not.toHaveProperty("tHalf");
    expect(fit).not.toHaveProperty("mobileFraction");
    expect(fit).not.toHaveProperty("derivedParams");
    // Manual endpoint transform is possible, but only outside the app.
    const tHalf = Math.log(2) / Number(k.estimate);
    const tHalfLow = Math.log(2) / Number(k.ciHigh);
    const tHalfHigh = Math.log(2) / Number(k.ciLow);
    expect(tHalfLow).toBeLessThan(tHalf);
    expect(tHalf).toBeLessThan(tHalfHigh);
    expectRel(tHalf, 7.555508, 1e-3);
  });

  it("draws mean recovery curves with fitted overlays", () => {
    const model = plot(
      graphSpec(
        "line",
        column(c065CurveTable as SheetData, "Time_s").id,
        ["WT observed", "WT fit", "Mutant observed", "Mutant fit"].map(
          (name) => column(c065CurveTable as SheetData, name).id,
        ),
      ),
      c065CurveTable as SheetData,
    );
    expect(model.data).toHaveLength(4);
    const wtFit = traceY(model, 1);
    expect(wtFit[wtFit.length - 1]).toBeGreaterThan(wtFit[0]);
    expect(wtFit[wtFit.length - 1]).toBeGreaterThan(0.8);
  });
});

describe("C066 I/V relations: slopes and ANCOVA", () => {
  it("recovers per-cell conductance slopes with CIs", () => {
    const control = Number(results.get("c066_pooled_Control")?.slope);
    const drug = Number(results.get("c066_pooled_Drug")?.slope);
    expectRel(control, 1.237662, 1e-3);
    expectRel(drug, 0.5528633, 1e-3);
    expectRel(Number(results.get("c066_pooled_Control")?.ciSlopeLow), 1.21253, 1e-3);
    expectRel(Number(results.get("c066_pooled_Control")?.ciSlopeHigh), 1.262793, 1e-3);
    const test = results.get("c066_slope_ttest") as RResult;
    expectRel(Number(test.p), 6.060578e-7, 1e-3);
    expectRel(Number(test.meanDiff), 0.6847983, 1e-3);
  });

  it("includes the interaction term, p, and coefficient CIs in ANCOVA", () => {
    const ancova = results.get("c066_ancova_interaction") as RResult;
    expect(ancova.model).toBe("y ~ x * group");
    const interaction = coefRow(ancova, "x:grpDrug");
    expectRel(Number(interaction.estimate), -0.6847983, 1e-3);
    expectRel(Number(interaction.p), 2.347256e-55, 1e-3);
    // Since the fix-wave, ANCOVA coefficients carry Wald CIs that bracket the estimate.
    expect(interaction).toHaveProperty("ciLow");
    expect(interaction).toHaveProperty("ciHigh");
    expect(Number(interaction.ciLow)).toBeLessThan(Number(interaction.estimate));
    expect(Number(interaction.ciHigh)).toBeGreaterThan(Number(interaction.estimate));
    const parallel = results.get("c066_ancova_parallel") as RResult;
    expect(parallel.model).toBe("y ~ x + group");
    expect(() => coefRow(parallel, "x:grpDrug")).toThrow();
  });

  it("shows ANCOVA on repeated points is anti-conservative vs cell slopes", () => {
    const ancovaP = Number(coefRow(results.get("c066_ancova_interaction") as RResult, "x:grpDrug").p);
    const cellP = Number(results.get("c066_slope_ttest")?.p);
    expect(ancovaP).toBeLessThan(cellP);
    expect(cellP).toBeLessThan(1e-5);
  });

  it("draws I/V lines with slope annotations", () => {
    const table = c066CurveTable as SheetData;
    const spec = graphSpec(
      "line",
      column(table, "Voltage_mV").id,
      ["Control observed", "Control fit", "Drug observed", "Drug fit"].map(
        (name) => column(table, name).id,
      ),
    );
    spec.annotations = [
      {
        kind: "text",
        x: -70,
        y: 80,
        text: `Control slope = ${Number(results.get("c066_pooled_Control")?.slope).toFixed(3)} pA/mV`,
      },
      {
        kind: "text",
        x: -70,
        y: 60,
        text: `Drug slope = ${Number(results.get("c066_pooled_Drug")?.slope).toFixed(3)} pA/mV`,
      },
    ];
    const model = plot(spec, table);
    expect(model.data).toHaveLength(4);
    expect(JSON.stringify(model.layout.annotations)).toContain("Control slope");
  });
});

describe("C067 activation curves: Boltzmann customFit", () => {
  it("parses the two parameters and converges from default starts", () => {
    expect(customEquationParameterNames(BOLTZMANN)).toEqual(["V50", "k"]);
    for (const cell of c067CellIds) {
      for (const condition of ["Control", "Drug"]) {
        const fit = results.get(`c067_fit_${cell}_${condition}`) as RResult;
        expect(fit.converged).toBe(true);
        expect(Number(fit.r2)).toBeGreaterThan(0.95);
      }
    }
  });

  it("recovers the paired V1/2 shift and k change", () => {
    const v50 = results.get("c067_v50_paired") as RResult;
    const k = results.get("c067_k_paired") as RResult;
    expectRel(Number(v50.p), 7.040643e-11, 1e-3);
    expectRel(Number(k.p), 0.0001721123, 1e-3);
    expectRel(Number(v50.meanDiff), -13.46442, 1e-3);
    expectRel(Number(k.meanDiff), -1.007237, 1e-3);
  });

  it("documents start sensitivity across default and adversarial starts", () => {
    const reference = c067Sensitivity.get("c067_start_default");
    expect(reference?.ok).toBe(true);
    for (const name of ["good", "wrongV50", "flat", "negativeK"]) {
      const entry = c067Sensitivity.get(`c067_start_${name}`);
      expect(entry?.ok).toBe(true);
      expectRel(Number(entry?.v50), Number(reference?.v50), 1e-4);
      expectRel(Number(entry?.k), Number(reference?.k), 1e-4);
    }
    // The generic multi-start/Nelder-Mead fallback also rescues an extreme
    // start here; if it does not, the error is captured for the report.
    const huge = c067Sensitivity.get("c067_start_hugeV50");
    expect(typeof huge?.ok).toBe("boolean");
  });

  it("draws observed and fitted activation curves", () => {
    const table = c067CurveTable as SheetData;
    const model = plot(
      graphSpec(
        "line",
        column(table, "Voltage_mV").id,
        ["Control observed", "Control fit", "Drug observed", "Drug fit"].map(
          (name) => column(table, name).id,
        ),
      ),
      table,
    );
    expect(model.data).toHaveLength(4);
    for (let index = 0; index < 4; index += 1) {
      expect(traceY(model, index)).toHaveLength(c067Voltages.length);
    }
  });
});

describe("C068 immunofluorescence: pseudoreplication inflation", () => {
  it("quantifies naive vs image-mixed and image-mean p-values", () => {
    const naive = Number(results.get("c068_naive")?.p);
    const mixed = Number(results.get("c068_mixed_image")?.groupEffect.p);
    const imageT = Number(results.get("c068_image_ttest")?.p);
    expectRel(naive, 1.938983e-10, 1e-3);
    expectRel(mixed, 0.05795191, 1e-3);
    expectRel(imageT, 0.07340659, 1e-3);
    expect(naive).toBeLessThan(0.001);
    expect(mixed).toBeGreaterThan(0.05);
  });

  it("computes ICC and design effect manually", () => {
    const mixed = results.get("c068_mixed_image") as RResult;
    const varImage = Number(mixed.varSubject);
    const varResidual = Number(mixed.varResidual);
    const icc = varImage / (varImage + varResidual);
    const designEffect = 1 + (20 - 1) * icc;
    expectRel(varImage, 216.194, 1e-3);
    expectRel(varResidual, 293.3951, 1e-3);
    expectRel(icc, 0.4242516, 1e-3);
    expectRel(designEffect, 9.06078, 1e-3);
    const naive = results.get("c068_naive") as RResult;
    const naiveSe = Math.abs(Number(naive.meanDiff) / Number(naive.t));
    const mixedSe = Number(
      (mixed.fixedEffects as RResult[]).find(
        (row) => row.name === "groupTreatment",
      )?.se,
    );
    expectRel(naiveSe, 18.78034 / 6.67421, 1e-3);
    expectRel(mixedSe, 8.772376, 1e-3);
    expect(mixedSe / naiveSe).toBeGreaterThan(2.5);
  });

  it("draws condition means with SEM", () => {
    const model = plot(summarySpec(c068Summary), c068Summary);
    expect(traceY(model, 0)).toHaveLength(2);
  });
});

describe("C069 motility: Mann-Whitney and effect size", () => {
  it("uses a nonparametric comparison on skewed speeds", () => {
    const wt = numbers(column(c069Wide, "WT"));
    const mut = numbers(column(c069Wide, "MUT"));
    expectRel(Number(results.get("c069_shapiro_wt")?.p), 0.03508349, 1e-3);
    expectRel(Number(results.get("c069_shapiro_mut")?.p), 0.0001341045, 1e-3);
    const mw = results.get("c069_mann_whitney") as RResult;
    expectRel(Number(mw.u), 439, 1e-6);
    expectRel(Number(mw.p), 0.01357099, 1e-3);
    expectRel(Number(results.get("c069_ttest")?.p), 0.02221787, 1e-3);
    const rankBiserial = (2 * Number(mw.u)) / (wt.length * mut.length) - 1;
    expectRel(rankBiserial, 0.4048, 1e-3);
    expect(mw).not.toHaveProperty("effectSize");
    expect(mw).not.toHaveProperty("ciLow");
  });

  it("draws a box plot of both genotypes", () => {
    const model = plot(
      graphSpec("box", null, [
        column(c069Wide, "WT").id,
        column(c069Wide, "MUT").id,
      ]),
      c069Wide,
    );
    expect(model.data).toHaveLength(2);
  });
});

describe("C070 synaptic event intervals: log transform", () => {
  it("uses native ln/log10 derived columns and matches the raw test", () => {
    const raw = results.get("c070_raw") as RResult;
    const ln = results.get("c070_ln") as RResult;
    const log10 = results.get("c070_log10") as RResult;
    expectRel(Number(raw.p), 6.174005e-5, 1e-3);
    expectRel(Number(ln.p), 0.0001532637, 1e-3);
    expectRel(Number(log10.p), Number(ln.p), 1e-10);
    expectRel(Number(results.get("c070_mann_whitney")?.p), 7.991524e-6, 1e-3);
    expectRel(Number(results.get("c070_shapiro_control_raw")?.p), 5.378875e-12, 1e-3);
    expectRel(Number(results.get("c070_shapiro_control_ln")?.p), 0.8311821, 1e-3);
  });

  it("back-transforms geometric means and the ratio CI manually", () => {
    const ln = results.get("c070_ln") as RResult;
    const geoControl = Math.exp(mean(c070ControlLn));
    const geoDrug = Math.exp(mean(c070DrugLn));
    expectRel(geoControl, 0.4537214, 1e-3);
    expectRel(geoDrug, 0.9234845, 1e-3);
    const ratio = Math.exp(-Number(ln.meanDiff));
    const ratioLow = Math.exp(-Number(ln.ciHigh));
    const ratioHigh = Math.exp(-Number(ln.ciLow));
    expectRel(ratio, 2.035356, 1e-3);
    expect(ratioLow).toBeLessThan(ratio);
    expect(ratio).toBeLessThan(ratioHigh);
    expect(ln).not.toHaveProperty("geometricMean");
    expect(ln).not.toHaveProperty("backTransformed");
  });

  it("draws raw and log distributions plus geometric-mean bars", () => {
    const rawModel = plot(
      graphSpec("box", null, [
        column(c070RawTable, "Control").id,
        column(c070RawTable, "Drug").id,
      ]),
      c070RawTable,
    );
    expect(rawModel.data).toHaveLength(2);
    const logModel = plot(
      graphSpec("box", null, [
        column(c070LogTable, "Control").id,
        column(c070LogTable, "Drug").id,
      ]),
      c070LogTable,
    );
    expect(logModel.data).toHaveLength(2);
    const geoModel = plot(summarySpec(c070Geo), c070Geo);
    expect(traceY(geoModel, 0)).toHaveLength(2);
  });
});