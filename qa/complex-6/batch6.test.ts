/**
 * Overnight QA campaign — batch 6: workflows C053-C062 (cell biology & flow
 * cytometry), from qa/approaches_complex.txt.
 *
 * Real path exercised throughout:
 *   CSV fixture -> parseDelimitedText/buildDataSheet (real import)
 *   -> projectReducer derived columns (native log10/ln) and explicit manual
 *      computed columns for arcsin/sqrt/logit/plating efficiency/etc.
 *   -> buildAnalysisRequest / buildCustomFitParams (real request builders)
 *   -> r/darkn.R over the stdio protocol (real R dispatch: t-test, ANOVA +
 *      Tukey, Fisher, logistic, mixed model, Wilcoxon, custom exponential)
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
const FIXTURES = join(REPO_ROOT, "qa", "complex-6", "fixtures");
const OUT_DIR = join(REPO_ROOT, "qa", "complex-6", "out");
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
    id: "qa-complex-6",
    name: "QA complex 6",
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

function tukeyRow(result: RResult, group1: string, group2: string): RResult {
  const row = (result.tukey as RResult[]).find(
    (entry) => entry.group1 === group1 && entry.group2 === group2,
  );
  if (row === undefined) {
    throw new Error(`missing Tukey row ${group1}-${group2}`);
  }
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

/* ------------------------------------------------------------------ */
/* fixtures and requests                                               */
/* ------------------------------------------------------------------ */

const requests: RRequest[] = [];
const add = (request: RRequest) => requests.push(request);

/* ------------------------------- C053 ------------------------------ */
// Flow percent-positive: native log10/ln are available but are not the
// classic variance-stabilizing transform for proportions. arcsin/sqrt/logit
// must be materialized as ordinary computed columns.
const c053 = importCsv("c053_flow_percent.csv", "C053 flow percent", [
  "label",
  "y",
  "y",
]);
const c053Control = column(c053, "Control_percent");
const c053Treatment = column(c053, "Treatment_percent");
let c053Project = projectWith(c053);
const c053Ids: Record<string, { a: string; b: string }> = {
  raw: { a: c053Control.id, b: c053Treatment.id },
};
for (const transform of ["log10", "ln"] as const) {
  const a = addDerived(c053Project, c053.id, c053Control.id, transform);
  c053Project = a.project;
  const b = addDerived(c053Project, c053.id, c053Treatment.id, transform);
  c053Project = b.project;
  c053Ids[transform] = { a: a.column.id, b: b.column.id };
}
const c053Manual: Record<
  string,
  { a: number[]; b: number[]; fn: (p: number) => number }
> = {
  sqrt: { a: numbers(c053Control), b: numbers(c053Treatment), fn: Math.sqrt },
  arcsin: {
    a: numbers(c053Control),
    b: numbers(c053Treatment),
    fn: (p) => Math.asin(Math.sqrt(p / 100)),
  },
  logit: {
    a: numbers(c053Control),
    b: numbers(c053Treatment),
    fn: (p) => {
      const q = p / 100;
      return Math.log(q / (1 - q));
    },
  },
};
for (const [name, spec] of Object.entries(c053Manual)) {
  const a = appendComputedColumn(
    c053Project,
    c053.id,
    `Control (${name})`,
    spec.a.map(spec.fn),
  );
  c053Project = a.project;
  const b = appendComputedColumn(
    c053Project,
    c053.id,
    `Treatment (${name})`,
    spec.b.map(spec.fn),
  );
  c053Project = b.project;
  c053Ids[name] = { a: a.columnId, b: b.columnId };
}
for (const [name, ids] of Object.entries(c053Ids)) {
  add(
    analysisRequest(`c053_${name}`, "ttestUnpaired", sheetOf(c053Project, c053.id), {
      primary: ids.a,
      secondary: ids.b,
    }),
  );
}
// Back-transformed arcsin means for the figure.
const c053ArcA = c053Manual.arcsin.a.map(c053Manual.arcsin.fn);
const c053ArcB = c053Manual.arcsin.b.map(c053Manual.arcsin.fn);
const c053Back = [c053ArcA, c053ArcB].map(
  (values) => Math.sin(mean(values)) ** 2 * 100,
);
const c053Figure = makeTable("C053 back-transformed figure", [
  { title: "Condition", kind: "label", values: ["Control", "Treatment"] },
  { title: "Percent positive", kind: "y", values: c053Back },
]);

/* ------------------------------- C054 ------------------------------ */
// Cell-cycle counts -> fractions (manual division), goodness-of-fit against
// the control profile, and per-phase pairwise t-tests.
const c054 = importCsv("c054_cell_cycle.csv", "C054 cell cycle", [
  "label",
  "label",
  "y",
  "y",
  "y",
  "y",
  "y",
]);
const c054Total = numbers(column(c054, "Total"));
const c054Condition = column(c054, "Condition").values as string[];
let c054Project = projectWith(c054);
const c054Fractions: Record<string, number[]> = {};
for (const phase of ["G1", "S", "G2M"]) {
  const values = numbers(column(c054, phase)).map(
    (value, index) => value / c054Total[index],
  );
  c054Fractions[phase] = values;
  const appended = appendComputedColumn(
    c054Project,
    c054.id,
    `${phase}_fraction`,
    values,
  );
  c054Project = appended.project;
}
const c054ByCondition = (condition: string) =>
  c054Condition
    .map((value, index) => (value === condition ? index : -1))
    .filter((index) => index >= 0);
const c054WideColumns: { title: string; kind: Column["kind"]; values: Cell[] }[] =
  [];
for (const phase of ["G1", "S", "G2M"]) {
  for (const condition of ["Control", "DrugA", "DrugB"]) {
    c054WideColumns.push({
      title: `${condition}_${phase}`,
      kind: "y",
      values: c054ByCondition(condition).map(
        (index) => c054Fractions[phase][index],
      ),
    });
  }
}
const c054Wide = makeTable("C054 phase fractions", c054WideColumns);
for (const phase of ["G1", "S", "G2M"]) {
  for (const [a, b] of [
    ["Control", "DrugA"],
    ["Control", "DrugB"],
    ["DrugA", "DrugB"],
  ]) {
    add(
      analysisRequest(
        `c054_${phase}_${a}_${b}`,
        "ttestUnpaired",
        c054Wide,
        {
          primary: column(c054Wide, `${a}_${phase}`).id,
          secondary: column(c054Wide, `${b}_${phase}`).id,
        },
      ),
    );
  }
}
const c054Expected = ["G1", "S", "G2M"].map((phase) =>
  mean(c054ByCondition("Control").map((index) => c054Fractions[phase][index])),
);
for (const condition of ["DrugA", "DrugB"]) {
  const observed = ["G1", "S", "G2M"].map((phase) =>
    c054ByCondition(condition).reduce(
      (sum, index) => sum + Number(column(c054, phase).values[index]),
      0,
    ),
  );
  const gofTable = makeTable(`C054 GOF ${condition}`, [
    { title: "Observed", kind: "y", values: observed },
    { title: "Expected", kind: "y", values: c054Expected },
  ]);
  add(
    analysisRequest(`c054_gof_${condition}`, "gofChisq", gofTable, {
      primary: column(gofTable, "Observed").id,
      secondary: column(gofTable, "Expected").id,
    }),
  );
}

/* ------------------------------- C055 ------------------------------ */
// Apoptosis quadrants -> viable (Live+Early) vs dead (Late+Dead), Fisher
// exact on the collapsed 2x2, a logistic cross-check, and a grouped-bar
// summary of the count composition.
const c055 = importCsv("c055_apoptosis.csv", "C055 apoptosis", [
  "label",
  "label",
  "y",
  "y",
  "y",
  "y",
  "y",
  "y",
]);
let c055Project = projectWith(c055);
const c055Viable = numbers(column(c055, "Live")).map(
  (value, index) => value + Number(column(c055, "Early").values[index]),
);
const c055Dead = numbers(column(c055, "Late")).map(
  (value, index) => value + Number(column(c055, "Dead").values[index]),
);
const c055ViableCol = appendComputedColumn(c055Project, c055.id, "Viable", c055Viable);
c055Project = c055ViableCol.project;
const c055DeadCol = appendComputedColumn(c055Project, c055.id, "DeadCollapsed", c055Dead);
c055Project = c055DeadCol.project;
const c055Condition = column(c055, "Condition").values as string[];
const c055Aggregate = (condition: string) => {
  const indices = c055Condition
    .map((value, index) => (value === condition ? index : -1))
    .filter((index) => index >= 0);
  return {
    viable: indices.reduce((sum, index) => sum + c055Viable[index], 0),
    dead: indices.reduce((sum, index) => sum + c055Dead[index], 0),
  };
};
const c055Agg = {
  Control: c055Aggregate("Control"),
  DrugX: c055Aggregate("DrugX"),
  DrugY: c055Aggregate("DrugY"),
};
function expandedOutcomeTable(
  title: string,
  a: string,
  aCounts: { viable: number; dead: number },
  b: string,
  bCounts: { viable: number; dead: number },
): SheetData {
  const condition: string[] = [];
  const outcome: string[] = [];
  const binary: number[] = [];
  const predictor: number[] = [];
  const addRows = (
    label: string,
    counts: { viable: number; dead: number },
    x: number,
  ) => {
    for (let i = 0; i < counts.viable; i += 1) {
      condition.push(label);
      outcome.push("Viable");
      binary.push(0);
      predictor.push(x);
    }
    for (let i = 0; i < counts.dead; i += 1) {
      condition.push(label);
      outcome.push("Dead");
      binary.push(1);
      predictor.push(x);
    }
  };
  addRows(a, aCounts, 0);
  addRows(b, bCounts, 1);
  return makeTable(title, [
    { title: "Condition", kind: "label", values: condition },
    { title: "Outcome", kind: "label", values: outcome },
    { title: "Dead01", kind: "y", values: binary },
    { title: "Drug01", kind: "y", values: predictor },
  ]);
}
const c055FisherTables: Record<string, SheetData> = {};
for (const drug of ["DrugX", "DrugY"]) {
  const table = expandedOutcomeTable(
    `C055 ${drug} expanded`,
    "Control",
    c055Agg.Control,
    drug,
    c055Agg[drug as "DrugX" | "DrugY"],
  );
  c055FisherTables[drug] = table;
  add(
    analysisRequest(`c055_fisher_${drug}`, "fisherRxC", table, {
      primary: column(table, "Condition").id,
      secondary: column(table, "Outcome").id,
    }),
  );
  add(
    analysisRequest(`c055_logistic_${drug}`, "logistic", table, {
      primary: column(table, "Dead01").id,
      secondary: column(table, "Drug01").id,
    }),
  );
}
const c055Summary = makeTable("C055 stacked summary", [
  { title: "Condition", kind: "label", values: ["Control", "DrugX", "DrugY"] },
  {
    title: "Viable",
    kind: "y",
    values: [c055Agg.Control.viable, c055Agg.DrugX.viable, c055Agg.DrugY.viable],
  },
  {
    title: "Dead",
    kind: "y",
    values: [c055Agg.Control.dead, c055Agg.DrugX.dead, c055Agg.DrugY.dead],
  },
  {
    title: "PercentDead",
    kind: "y",
    values: ["Control", "DrugX", "DrugY"].map((condition) => {
      const agg = c055Agg[condition as "Control" | "DrugX" | "DrugY"];
      return (agg.dead / (agg.dead + agg.viable)) * 100;
    }),
  },
]);

/* ------------------------------- C056 ------------------------------ */
// Transfection optimization: five reagents; arcsin is the intended transform,
// logit is a second manual candidate, log10/ln/sqrt are available or manual.
const c056 = importCsv("c056_transfection.csv", "C056 transfection", [
  "label",
  "y",
  "y",
  "y",
  "y",
  "y",
]);
const c056Names = ["Reagent1", "Reagent2", "Reagent3", "Reagent4", "Reagent5"];
let c056Project = projectWith(c056);
const c056Ids: Record<string, string[]> = {
  raw: c056Names.map((name) => column(c056, name).id),
};
for (const transform of ["log10", "ln"] as const) {
  const ids: string[] = [];
  for (const name of c056Names) {
    const derived = addDerived(
      c056Project,
      c056.id,
      column(c056, name).id,
      transform,
    );
    c056Project = derived.project;
    ids.push(derived.column.id);
  }
  c056Ids[transform] = ids;
}
const c056Fns: Record<string, (p: number) => number> = {
  sqrt: Math.sqrt,
  arcsin: (p) => Math.asin(Math.sqrt(p / 100)),
  logit: (p) => {
    const q = p / 100;
    return Math.log(q / (1 - q));
  },
};
for (const [name, fn] of Object.entries(c056Fns)) {
  const ids: string[] = [];
  for (const reagent of c056Names) {
    const values = numbers(column(c056, reagent)).map(fn);
    const appended = appendComputedColumn(
      c056Project,
      c056.id,
      `${reagent} (${name})`,
      values,
    );
    c056Project = appended.project;
    ids.push(appended.columnId);
  }
  c056Ids[name] = ids;
}
for (const [name, ids] of Object.entries(c056Ids)) {
  add(
    analysisRequest(`c056_${name}`, "anovaOne", sheetOf(c056Project, c056.id), {
      many: ids,
    }),
  );
}

/* ------------------------------- C057 ------------------------------ */
// Colony formation: plating efficiency and surviving fraction are manual
// ratios; native log10 stabilizes the positive surviving fractions.
const c057 = importCsv("c057_colony.csv", "C057 colony", [
  "label",
  "label",
  "y",
  "y",
]);
const c057Treatment = column(c057, "Treatment").values as string[];
const c057Seeded = numbers(column(c057, "Seeded"));
const c057Colonies = numbers(column(c057, "Colonies"));
const c057PE = c057Colonies.map((value, index) => (value / c057Seeded[index]) * 100);
const c057ControlPE = c057PE.filter((_, index) => c057Treatment[index] === "Control");
const c057ControlMeanPE = mean(c057ControlPE);
const c057SF = c057PE.map((value) => value / c057ControlMeanPE);
const c057Wide = makeTable("C057 surviving fractions", [
  {
    title: "Control",
    kind: "y",
    values: c057SF.filter((_, index) => c057Treatment[index] === "Control"),
  },
  {
    title: "DrugA",
    kind: "y",
    values: c057SF.filter((_, index) => c057Treatment[index] === "DrugA"),
  },
  {
    title: "DrugB",
    kind: "y",
    values: c057SF.filter((_, index) => c057Treatment[index] === "DrugB"),
  },
]);
let c057WideProject = projectWith(c057Wide);
const c057LogIds: string[] = [];
for (const name of ["Control", "DrugA", "DrugB"]) {
  const derived = addDerived(
    c057WideProject,
    c057Wide.id,
    column(c057Wide, name).id,
    "log10",
  );
  c057WideProject = derived.project;
  c057LogIds.push(derived.column.id);
}
add(
  analysisRequest("c057_raw_anova", "anovaOne", c057Wide, {
    many: ["Control", "DrugA", "DrugB"].map((name) => column(c057Wide, name).id),
  }),
);
add(
  analysisRequest("c057_log_anova", "anovaOne", sheetOf(c057WideProject, c057Wide.id), {
    many: c057LogIds,
  }),
);
const c057CountWide = makeTable("C057 counts", [
  {
    title: "Control",
    kind: "y",
    values: c057Colonies.filter((_, index) => c057Treatment[index] === "Control"),
  },
  {
    title: "DrugA",
    kind: "y",
    values: c057Colonies.filter((_, index) => c057Treatment[index] === "DrugA"),
  },
  {
    title: "DrugB",
    kind: "y",
    values: c057Colonies.filter((_, index) => c057Treatment[index] === "DrugB"),
  },
]);
let c057CountProject = projectWith(c057CountWide);
const c057CountLogIds: Record<string, string> = {};
for (const name of ["Control", "DrugA", "DrugB"]) {
  const derived = addDerived(
    c057CountProject,
    c057CountWide.id,
    column(c057CountWide, name).id,
    "log10",
  );
  c057CountProject = derived.project;
  c057CountLogIds[name] = derived.column.id;
}
for (const name of ["Control", "DrugB"]) {
  add(
    analysisRequest(`c057_shapiro_${name}_raw`, "normality", c057CountWide, {
      primary: column(c057CountWide, name).id,
    }),
  );
  add(
    analysisRequest(
      `c057_shapiro_${name}_log`,
      "normality",
      sheetOf(c057CountProject, c057CountWide.id),
      { primary: c057CountLogIds[name] },
    ),
  );
}
add(
  analysisRequest("c057_wilcoxon", "wilcoxonRankSum", c057CountWide, {
    primary: column(c057CountWide, "Control").id,
    secondary: column(c057CountWide, "DrugB").id,
  }),
);

/* ------------------------------- C058 ------------------------------ */
// Wound assay: fields nested in wells. Naive field ANOVA vs random-intercept
// mixed model; the literal "field as random intercept" is also probed.
const c058 = importCsv("c058_wound_fields.csv", "C058 wound fields", [
  "label",
  "label",
  "label",
  "y",
]);
const c058Condition = column(c058, "Condition").values as string[];
const c058Closure = numbers(column(c058, "ClosurePct"));
const c058Wide = makeTable("C058 naive field columns", [
  {
    title: "Control",
    kind: "y",
    values: c058Closure.filter((_, index) => c058Condition[index] === "Control"),
  },
  {
    title: "Treatment",
    kind: "y",
    values: c058Closure.filter((_, index) => c058Condition[index] === "Treatment"),
  },
]);
add(
  analysisRequest("c058_naive", "anovaOne", c058Wide, {
    many: [column(c058Wide, "Control").id, column(c058Wide, "Treatment").id],
  }),
);
const c058Well = column(c058, "Well").values as string[];
const c058WellMeans = new Map<string, { condition: string; values: number[] }>();
for (let index = 0; index < c058Closure.length; index += 1) {
  const well = c058Well[index];
  const entry = c058WellMeans.get(well) ?? {
    condition: c058Condition[index],
    values: [],
  };
  entry.values.push(c058Closure[index]);
  c058WellMeans.set(well, entry);
}
const c058WellTable = makeTable("C058 well means", [
  {
    title: "Control",
    kind: "y",
    values: [...c058WellMeans.values()]
      .filter((entry) => entry.condition === "Control")
      .map((entry) => mean(entry.values)),
  },
  {
    title: "Treatment",
    kind: "y",
    values: [...c058WellMeans.values()]
      .filter((entry) => entry.condition === "Treatment")
      .map((entry) => mean(entry.values)),
  },
]);
add(
  analysisRequest("c058_well_anova", "anovaOne", c058WellTable, {
    many: [
      column(c058WellTable, "Control").id,
      column(c058WellTable, "Treatment").id,
    ],
  }),
);
add(
  analysisRequest("c058_mixed", "mixedModel", c058, {
    primary: column(c058, "ClosurePct").id,
    secondary: column(c058, "Condition").id,
    subject: column(c058, "Well").id,
  }),
);
const c058FieldAsSubject: RRequest = analysisRequest(
  "c058_field_subject",
  "mixedModel",
  c058,
  {
    primary: column(c058, "ClosurePct").id,
    secondary: column(c058, "Condition").id,
    subject: column(c058, "Field").id,
  },
);

/* ------------------------------- C059 ------------------------------ */
// Organoid growth: per-organoid and per-line exponential fits, then a mixed
// model of growth rate with line fixed and batch random. A second fixture
// carries overdispersed colony-like counts for the normality-default probe.
const c059 = importCsv("c059_organoid_growth.csv", "C059 organoid growth", [
  "label",
  "label",
  "label",
  "y",
  "y",
]);
const c059Organoid = column(c059, "Organoid").values as string[];
const c059Line = column(c059, "Line").values as string[];
const c059Batch = column(c059, "Batch").values as string[];
const c059Day = numbers(column(c059, "Day"));
const c059Size = numbers(column(c059, "Size_um2"));
const c059Indices = (predicate: (index: number) => boolean) =>
  c059Organoid.map((_, index) => index).filter(predicate);
const c059LineFits: Record<string, RRequest> = {};
for (const line of ["LineA", "LineB", "LineC"]) {
  const indices = c059Indices((index) => c059Line[index] === line);
  c059LineFits[line] = customRequest(
    `c059_line_${line}`,
    indices.map((index) => c059Day[index]),
    indices.map((index) => c059Size[index]),
    "y0*exp(k*x)",
    { y0: 80, k: 0.15 },
  );
  add(c059LineFits[line]);
}
const c059OrganoidIds = [...new Set(c059Organoid)];
for (const id of c059OrganoidIds) {
  const indices = c059Indices((index) => c059Organoid[index] === id);
  add(
    customRequest(
      `c059_rate_${id}`,
      indices.map((index) => c059Day[index]),
      indices.map((index) => c059Size[index]),
      "y0*exp(k*x)",
      { y0: 80, k: 0.15 },
    ),
  );
}
const c059Counts = importCsv("c059_organoid_counts.csv", "C059 organoid counts", [
  "label",
  "label",
  "label",
  "y",
]);
const c059CountLine = column(c059Counts, "Line").values as string[];
const c059CountValues = numbers(column(c059Counts, "ColonyCount"));
const c059CountWide = makeTable("C059 count columns", [
  {
    title: "LineA",
    kind: "y",
    values: c059CountValues.filter((_, index) => c059CountLine[index] === "LineA"),
  },
  {
    title: "LineB",
    kind: "y",
    values: c059CountValues.filter((_, index) => c059CountLine[index] === "LineB"),
  },
  {
    title: "LineC",
    kind: "y",
    values: c059CountValues.filter((_, index) => c059CountLine[index] === "LineC"),
  },
]);
let c059CountProject = projectWith(c059CountWide);
const c059CountLogIds: string[] = [];
for (const name of ["LineA", "LineB", "LineC"]) {
  const derived = addDerived(
    c059CountProject,
    c059CountWide.id,
    column(c059CountWide, name).id,
    "log10",
  );
  c059CountProject = derived.project;
  c059CountLogIds.push(derived.column.id);
}
for (const name of ["LineA", "LineB", "LineC"]) {
  add(
    analysisRequest(`c059_count_shapiro_${name}`, "normality", c059CountWide, {
      primary: column(c059CountWide, name).id,
    }),
  );
  add(
    analysisRequest(
      `c059_count_shapiro_${name}_log`,
      "normality",
      sheetOf(c059CountProject, c059CountWide.id),
      { primary: c059CountLogIds[["LineA", "LineB", "LineC"].indexOf(name)] },
    ),
  );
}
add(
  analysisRequest("c059_count_anova_raw", "anovaOne", c059CountWide, {
    many: ["LineA", "LineB", "LineC"].map(
      (name) => column(c059CountWide, name).id,
    ),
  }),
);
add(
  analysisRequest(
    "c059_count_anova_log",
    "anovaOne",
    sheetOf(c059CountProject, c059CountWide.id),
    { many: c059CountLogIds },
  ),
);
// Mean growth curves for the figure.
const c059Days = [...new Set(c059Day)].sort((a, b) => a - b);
const c059CurveColumns: { title: string; kind: Column["kind"]; values: Cell[] }[] =
  [{ title: "Day", kind: "x", values: c059Days }];
for (const line of ["LineA", "LineB", "LineC"]) {
  c059CurveColumns.push({
    title: line,
    kind: "y",
    values: c059Days.map((day) =>
      mean(
        c059Indices(
          (index) => c059Line[index] === line && c059Day[index] === day,
        ).map((index) => c059Size[index]),
      ),
    ),
  });
}
const c059Curves = makeTable("C059 mean growth curves", c059CurveColumns, "xy");

/* ------------------------------- C060 ------------------------------ */
// EdU index: raw vs arcsin vs logit consistency, plus the boundary behavior
// of native logs (0% becomes null and is silently dropped).
const c060 = importCsv("c060_edu.csv", "C060 EdU", ["label", "y", "y"]);
const c060Control = column(c060, "Control_percent");
const c060Treatment = column(c060, "Treatment_percent");
let c060Project = projectWith(c060);
const c060Ids: Record<string, { a: string; b: string }> = {
  raw: { a: c060Control.id, b: c060Treatment.id },
};
for (const transform of ["log10", "ln"] as const) {
  const a = addDerived(c060Project, c060.id, c060Control.id, transform);
  c060Project = a.project;
  const b = addDerived(c060Project, c060.id, c060Treatment.id, transform);
  c060Project = b.project;
  c060Ids[transform] = { a: a.column.id, b: b.column.id };
}
const c060Fns: Record<string, (p: number) => number> = {
  arcsin: (p) => Math.asin(Math.sqrt(p / 100)),
  sqrt: Math.sqrt,
  logit: (p) => {
    const q = Math.min(99.5, Math.max(0.5, p)) / 100;
    return Math.log(q / (1 - q));
  },
};
for (const [name, fn] of Object.entries(c060Fns)) {
  const a = appendComputedColumn(
    c060Project,
    c060.id,
    `Control (${name})`,
    numbers(c060Control).map(fn),
  );
  c060Project = a.project;
  const b = appendComputedColumn(
    c060Project,
    c060.id,
    `Treatment (${name})`,
    numbers(c060Treatment).map(fn),
  );
  c060Project = b.project;
  c060Ids[name] = { a: a.columnId, b: b.columnId };
}
const c060Requests: Record<string, RRequest> = {};
for (const [name, ids] of Object.entries(c060Ids)) {
  c060Requests[name] = analysisRequest(
    `c060_${name}`,
    "ttestUnpaired",
    sheetOf(c060Project, c060.id),
    { primary: ids.a, secondary: ids.b },
  );
  add(c060Requests[name]);
}
add(
  analysisRequest("c060_wilcoxon", "wilcoxonRankSum", c060, {
    primary: c060Control.id,
    secondary: c060Treatment.id,
  }),
);

/* ------------------------------- C061 ------------------------------ */
// Transwell migration: counts per field nested within wells.
const c061 = importCsv("c061_transwell.csv", "C061 transwell", [
  "label",
  "label",
  "label",
  "y",
]);
const c061Condition = column(c061, "Condition").values as string[];
const c061Counts = numbers(column(c061, "MigratedCells"));
const c061Wide = makeTable("C061 naive field columns", [
  {
    title: "Control",
    kind: "y",
    values: c061Counts.filter((_, index) => c061Condition[index] === "Control"),
  },
  {
    title: "Treatment",
    kind: "y",
    values: c061Counts.filter((_, index) => c061Condition[index] === "Treatment"),
  },
]);
add(
  analysisRequest("c061_naive", "anovaOne", c061Wide, {
    many: [column(c061Wide, "Control").id, column(c061Wide, "Treatment").id],
  }),
);
const c061Well = column(c061, "Well").values as string[];
const c061WellMeans = new Map<string, { condition: string; values: number[] }>();
for (let index = 0; index < c061Counts.length; index += 1) {
  const well = c061Well[index];
  const entry = c061WellMeans.get(well) ?? {
    condition: c061Condition[index],
    values: [],
  };
  entry.values.push(c061Counts[index]);
  c061WellMeans.set(well, entry);
}
const c061WellTable = makeTable("C061 well means", [
  {
    title: "Control",
    kind: "y",
    values: [...c061WellMeans.values()]
      .filter((entry) => entry.condition === "Control")
      .map((entry) => mean(entry.values)),
  },
  {
    title: "Treatment",
    kind: "y",
    values: [...c061WellMeans.values()]
      .filter((entry) => entry.condition === "Treatment")
      .map((entry) => mean(entry.values)),
  },
]);
add(
  analysisRequest("c061_well_anova", "anovaOne", c061WellTable, {
    many: [
      column(c061WellTable, "Control").id,
      column(c061WellTable, "Treatment").id,
    ],
  }),
);
add(
  analysisRequest("c061_mixed", "mixedModel", c061, {
    primary: column(c061, "MigratedCells").id,
    secondary: column(c061, "Condition").id,
    subject: column(c061, "Well").id,
  }),
);

/* ------------------------------- C062 ------------------------------ */
// Drug washout: per-well and per-concentration exponential recovery fits;
// t1/2 = ln2/k is derived and compared across concentrations.
const c062 = importCsv("c062_washout.csv", "C062 washout", [
  "label",
  "label",
  "y",
  "y",
  "y",
]);
const c062Well = column(c062, "Well").values as string[];
const c062Conc = column(c062, "Concentration").values as string[];
const c062Time = numbers(column(c062, "Time_h"));
const c062Recovery = numbers(column(c062, "RecoveryPct"));
const c062Indices = (predicate: (index: number) => boolean) =>
  c062Well.map((_, index) => index).filter(predicate);
for (const concentration of ["0_uM", "1_uM", "10_uM"]) {
  const indices = c062Indices((index) => c062Conc[index] === concentration);
  add(
    customRequest(
      `c062_conc_${concentration}`,
      indices.map((index) => c062Time[index]),
      indices.map((index) => c062Recovery[index]),
      "B-A*exp(-k*x)",
      { B: 100, A: 85, k: 0.3 },
    ),
  );
}
for (const well of [...new Set(c062Well)]) {
  const indices = c062Indices((index) => c062Well[index] === well);
  add(
    customRequest(
      `c062_well_${well}`,
      indices.map((index) => c062Time[index]),
      indices.map((index) => c062Recovery[index]),
      "B-A*exp(-k*x)",
      { B: 100, A: 85, k: 0.3 },
    ),
  );
}
const c062Times = [...new Set(c062Time)].sort((a, b) => a - b);
const c062CurveColumns: { title: string; kind: Column["kind"]; values: Cell[] }[] =
  [{ title: "Time_h", kind: "x", values: c062Times }];
for (const concentration of ["0_uM", "1_uM", "10_uM"]) {
  c062CurveColumns.push({
    title: concentration,
    kind: "y",
    values: c062Times.map((time) =>
      mean(
        c062Indices(
          (index) =>
            c062Conc[index] === concentration && c062Time[index] === time,
        ).map((index) => c062Recovery[index]),
      ),
    ),
  });
}
const c062Curves = makeTable("C062 mean recovery curves", c062CurveColumns, "xy");

/* ------------------------------------------------------------------ */
/* execute R                                                           */
/* ------------------------------------------------------------------ */

const results = new Map<string, RResult>();
let c058FieldError = "";
let c059RatesTable: SheetData | null = null;
let c062HalfTable: SheetData | null = null;

beforeAll(() => {
  const first = runR(requests);
  for (const [key, value] of first) results.set(key, value);

  // Literal "field as random intercept" is invalid: one field == one row.
  const fieldEnvelope = runRRaw([c058FieldAsSubject])[0];
  c058FieldError = fieldEnvelope.ok ? "" : (fieldEnvelope.error ?? "unknown");

  // C059: collect per-organoid rates, then fit rate ~ line + (1|batch).
  const rateRows = c059OrganoidIds.map((id) => {
    const index = c059Organoid.indexOf(id);
    const result = results.get(`c059_rate_${id}`);
    if (result === undefined) throw new Error(`missing rate fit ${id}`);
    return {
      id,
      line: c059Line[index],
      batch: c059Batch[index],
      k: param(result, "k"),
    };
  });
  c059RatesTable = makeTable("C059 organoid rates", [
    { title: "Organoid", kind: "label", values: rateRows.map((row) => row.id) },
    { title: "Line", kind: "label", values: rateRows.map((row) => row.line) },
    { title: "Batch", kind: "label", values: rateRows.map((row) => row.batch) },
    { title: "Rate", kind: "y", values: rateRows.map((row) => row.k) },
  ]);

  // C062: collect per-well t1/2 values into a wide table for ANOVA.
  const halfRows = [...new Set(c062Well)].map((well) => {
    const result = results.get(`c062_well_${well}`);
    if (result === undefined) throw new Error(`missing washout fit ${well}`);
    const k = param(result, "k");
    return {
      well,
      concentration: c062Conc[c062Well.indexOf(well)],
      k,
      half: Math.log(2) / k,
    };
  });
  c062HalfTable = makeTable("C062 recovery half-times", [
    {
      title: "0_uM",
      kind: "y",
      values: halfRows
        .filter((row) => row.concentration === "0_uM")
        .map((row) => row.half),
    },
    {
      title: "1_uM",
      kind: "y",
      values: halfRows
        .filter((row) => row.concentration === "1_uM")
        .map((row) => row.half),
    },
    {
      title: "10_uM",
      kind: "y",
      values: halfRows
        .filter((row) => row.concentration === "10_uM")
        .map((row) => row.half),
    },
  ]);

  const day14Indices = c059Indices((index) => c059Day[index] === 14);
  const c059Day14 = makeTable("C059 day14", [
    {
      title: "Size",
      kind: "y",
      values: day14Indices.map((index) => c059Size[index]),
    },
    {
      title: "Line",
      kind: "label",
      values: day14Indices.map((index) => c059Line[index]),
    },
    {
      title: "Batch",
      kind: "label",
      values: day14Indices.map((index) => c059Batch[index]),
    },
  ]);
  const second = runR([
    analysisRequest("c059_rate_mixed", "mixedModel", c059RatesTable, {
      primary: column(c059RatesTable, "Rate").id,
      secondary: column(c059RatesTable, "Line").id,
      subject: column(c059RatesTable, "Batch").id,
    }),
    analysisRequest("c059_day14_mixed", "mixedModel", c059Day14, {
      primary: column(c059Day14, "Size").id,
      secondary: column(c059Day14, "Line").id,
      subject: column(c059Day14, "Batch").id,
    }),
    analysisRequest("c062_half_anova", "anovaOne", c062HalfTable, {
      many: ["0_uM", "1_uM", "10_uM"].map(
        (name) => column(c062HalfTable as SheetData, name).id,
      ),
    }),
  ]);
  for (const [key, value] of second) results.set(key, value);
}, 600_000);

afterAll(() => {
  mkdirSync(OUT_DIR, { recursive: true });
  const summary: Record<string, unknown> = {};
  for (const [key, value] of results) summary[key] = value;
  summary.c058_field_as_subject_error = c058FieldError;
  writeFileSync(
    join(OUT_DIR, "summary.json"),
    JSON.stringify(summary, null, 2),
  );
});

/* ------------------------------------------------------------------ */
/* tests                                                               */
/* ------------------------------------------------------------------ */

describe("C053 flow percent-positive: variance-stabilizing choices", () => {
  it("imports percentages and runs the real t-test on each candidate", () => {
    expectRel(Number(results.get("c053_raw")?.p), 0.0448727);
    expectRel(Number(results.get("c053_log10")?.p), 0.0516325);
    expectRel(Number(results.get("c053_ln")?.p), 0.0516325);
    expectRel(Number(results.get("c053_sqrt")?.p), 0.0480352);
    expectRel(Number(results.get("c053_arcsin")?.p), 0.0344381);
    expectRel(Number(results.get("c053_logit")?.p), 0.0566387);
  });

  it("shows the choice changes the 0.05 conclusion", () => {
    expect(Number(results.get("c053_raw")?.p)).toBeLessThan(0.05);
    expect(Number(results.get("c053_arcsin")?.p)).toBeLessThan(0.05);
    expect(Number(results.get("c053_log10")?.p)).toBeGreaterThan(0.05);
    expect(Number(results.get("c053_logit")?.p)).toBeGreaterThan(0.05);
  });

  it("has no arcsin/sqrt/logit derived transform in the reducer", () => {
    for (const transform of ["arcsin", "sqrt", "logit", "arcsinSqrt"]) {
      const after = projectReducer(c053Project, {
        type: "column/addDerived",
        sheetId: c053.id,
        columnId: c053Control.id,
        transform: transform as ColumnTransform,
      });
      expect(after, `${transform} must be unsupported`).toBe(c053Project);
    }
  });

  it("custom equations can express sqrt/logit but only as nlreg models", () => {
    expect(customEquationParameterNames("a*sqrt(x)")).toEqual(["a"]);
    expect(customEquationParameterNames("a*log(x/(1-x))")).toEqual(["a"]);
    expect(() => customEquationParameterNames("a*asin(sqrt(x))")).toThrow();
    const fit = buildCustomFitParams(
      [0.1, 0.2, 0.3, 0.4],
      [1, 2, 3, 4],
      "a*sqrt(x)",
      { a: 1 },
    );
    expect(fit.equation).toBe("a*sqrt(x)");
  });

  it("back-transforms arcsin means for the bar figure", () => {
    const model = plot(
      graphSpec("bar", null, [column(c053Figure, "Percent positive").id]),
      c053Figure,
    );
    const ys = traceY(model, 0);
    expect(ys).toHaveLength(2);
    expectRel(ys[0], c053Back[0]);
    expectRel(ys[1], c053Back[1]);
    expect(ys[0]).toBeGreaterThan(0);
    expect(ys[1]).toBeLessThanOrEqual(100);
  });
});

describe("C054 cell-cycle distribution", () => {
  it("rejects the control profile for both drugs by goodness-of-fit", () => {
    expectRel(Number(results.get("c054_gof_DrugA")?.p), 6.607799e-38, 1e-3);
    expectRel(Number(results.get("c054_gof_DrugB")?.p), 5.083957e-186, 1e-3);
    expect(Number(results.get("c054_gof_DrugA")?.chiSq)).toBeGreaterThan(100);
    expect(Number(results.get("c054_gof_DrugB")?.chiSq)).toBeGreaterThan(800);
  });

  it("compares each phase with real t-tests", () => {
    expectRel(Number(results.get("c054_G1_Control_DrugA")?.p), 1.3605e-6);
    expectRel(Number(results.get("c054_G2M_Control_DrugB")?.p), 3.5942e-8);
    expectRel(Number(results.get("c054_S_DrugA_DrugB")?.p), 1.4711e-5);
  });

  it("draws a grouped phase-composition graph", () => {
    const sheet = sheetOf(c054Project, c054.id);
    const model = plot(
      graphSpec(
        "groupedBar",
        null,
        ["G1_fraction", "S_fraction", "G2M_fraction"].map(
          (name) => column(sheet, name).id,
        ),
        column(sheet, "Condition").id,
      ),
      sheet,
      c054Project,
    );
    expect(model.data.length).toBe(3);
    const g1 = traceY(model, 0);
    expect(g1).toHaveLength(3);
    expectRel(g1[0], mean(c054ByCondition("Control").map((i) => c054Fractions.G1[i])));
  });
});

describe("C055 apoptosis quadrant collapse and Fisher", () => {
  it("collapses to viable/dead and runs Fisher on the real 2x2 table", () => {
    const fx = results.get("c055_fisher_DrugX");
    const fy = results.get("c055_fisher_DrugY");
    expectRel(Number(fx?.p), 1.501828e-86, 1e-3);
    expectRel(Number(fy?.p), 2.029854e-233, 1e-3);
    // Builder sorts labels: rows Control/Drug, columns Dead/Viable.
    expectRel(Number(fx?.oddsRatio), 1 / 3.047517, 1e-3);
    expectRel(Number(fy?.oddsRatio), 1 / 5.649773, 1e-3);
    expect(fx?.note).toContain("2x2");
  });

  it("cross-checks the death odds with logistic regression", () => {
    const lx = results.get("c055_logistic_DrugX");
    const ly = results.get("c055_logistic_DrugY");
    const coefX = (lx?.coefTable as RResult[]).find(
      (entry) => entry.name === "x",
    );
    const coefY = (ly?.coefTable as RResult[]).find(
      (entry) => entry.name === "x",
    );
    expectRel(Number(coefX?.oddsRatio), 3.047517, 1e-3);
    expectRel(Number(coefY?.oddsRatio), 5.649773, 1e-3);
    expect(Number(lx?.concordance)).toBeGreaterThan(0.5);
  });

  it("builds the stacked summary table and grouped count graph", () => {
    expect(numbers(column(c055Summary, "Viable"))).toEqual([
      c055Agg.Control.viable,
      c055Agg.DrugX.viable,
      c055Agg.DrugY.viable,
    ]);
    expectRel(Number(column(c055Summary, "PercentDead").values[0]), 12.625);
    const sheet = sheetOf(c055Project, c055.id);
    const model = plot(
      graphSpec(
        "groupedBar",
        null,
        [c055ViableCol.columnId, c055DeadCol.columnId],
        column(sheet, "Condition").id,
      ),
      sheet,
      c055Project,
    );
    expect(model.data.length).toBe(2);
    expect(traceY(model, 0)).toHaveLength(3);
  });
});

describe("C056 transfection optimization", () => {
  it("runs ANOVA + Tukey on raw and every candidate transform", () => {
    expectRel(Number(results.get("c056_raw")?.p), 1.1611e-25, 1e-3);
    expectRel(Number(results.get("c056_arcsin")?.p), 6.7012e-26, 1e-3);
    expectRel(Number(results.get("c056_logit")?.p), 1.4891e-25, 1e-3);
    expectRel(Number(results.get("c056_log10")?.p), 6.6468e-23, 1e-3);
    expectRel(Number(results.get("c056_sqrt")?.p), 1.9901e-24, 1e-3);
  });

  it("changes whether Reagent5 beats Reagent4 in the Tukey family", () => {
    const raw = tukeyRow(results.get("c056_raw"), "Reagent5", "Reagent4");
    const arcsin = tukeyRow(
      results.get("c056_arcsin"),
      "Reagent5 (arcsin)",
      "Reagent4 (arcsin)",
    );
    const logit = tukeyRow(
      results.get("c056_logit"),
      "Reagent5 (logit)",
      "Reagent4 (logit)",
    );
    const log10 = tukeyRow(
      results.get("c056_log10"),
      "Reagent5 (log10)",
      "Reagent4 (log10)",
    );
    expectRel(Number(raw.pAdj), 0.0648972);
    expectRel(Number(arcsin.pAdj), 0.00149855);
    expectRel(Number(logit.pAdj), 1.14682e-5);
    expectRel(Number(log10.pAdj), 0.622689);
    expect(Number(raw.pAdj)).toBeGreaterThan(0.05);
    expect(Number(arcsin.pAdj)).toBeLessThan(0.05);
    expect(Number(logit.pAdj)).toBeLessThan(0.05);
  });

  it("picks Reagent5 as the numerical winner and draws the raw-percent bars", () => {
    const means = c056Names.map((name) => mean(numbers(column(c056, name))));
    expect(means.indexOf(Math.max(...means))).toBe(4);
    const model = plot(
      graphSpec(
        "bar",
        null,
        c056Names.map((name) => column(c056, name).id),
      ),
      c056,
    );
    expect(model.data.length).toBe(5);
    // Row-label bars plot the six raw wells; the first point is Reagent5's
    // first well and the trace mean is the reagent mean.
    expectRel(traceY(model, 4)[0], 93.7);
    expectRel(mean(traceY(model, 4)), means[4]);
  });
});

describe("C057 colony formation and overdispersion", () => {
  it("derives plating efficiency and surviving fraction manually", () => {
    expectRel(c057ControlMeanPE, 43.875, 1e-6);
    expect(c057SF.every((value) => value > 0)).toBe(true);
    expectRel(mean(c057SF.filter((_, i) => c057Treatment[i] === "Control")), 1);
  });

  it("changes the DrugB-DrugA Tukey conclusion after log10", () => {
    const raw = tukeyRow(results.get("c057_raw_anova"), "DrugB", "DrugA");
    const log = tukeyRow(
      results.get("c057_log_anova"),
      "DrugB (log10)",
      "DrugA (log10)",
    );
    expectRel(Number(results.get("c057_raw_anova")?.p), 6.021938e-11, 1e-3);
    expectRel(Number(results.get("c057_log_anova")?.p), 1.486733e-17, 1e-3);
    expectRel(Number(raw.pAdj), 0.1816689);
    expectRel(Number(log.pAdj), 4.927433e-10);
    expect(Number(raw.pAdj)).toBeGreaterThan(0.05);
    expect(Number(log.pAdj)).toBeLessThan(0.05);
  });

  it("detects overdispersion and does not auto-gate on normality", () => {
    expectRel(Number(results.get("c057_shapiro_Control_raw")?.p), 0.01744619);
    expectRel(Number(results.get("c057_shapiro_Control_log")?.p), 0.1684435);
    expectRel(Number(results.get("c057_shapiro_DrugB_raw")?.p), 0.005001851);
    expectRel(Number(results.get("c057_shapiro_DrugB_log")?.p), 0.06296394);
    const anova = results.get("c057_raw_anova") as RResult;
    expect(anova).not.toHaveProperty("normality");
    expect(anova).not.toHaveProperty("shapiro");
    expect(Number(results.get("c057_wilcoxon")?.p)).toBeGreaterThan(0);
  });
});

describe("C058 wound assay pseudoreplication", () => {
  it("quantifies naive field ANOVA vs the well random-intercept model", () => {
    const naive = Number(results.get("c058_naive")?.p);
    const mixed = Number(results.get("c058_mixed")?.groupEffect.p);
    const well = Number(results.get("c058_well_anova")?.p);
    expectRel(naive, 0.002143852);
    expectRel(mixed, 0.1430207);
    expectRel(well, 0.1430207);
    expect(naive).toBeLessThan(0.01);
    expect(mixed).toBeGreaterThan(0.05);
  });

  it("reports the ICC the app does not surface", () => {
    const mixed = results.get("c058_mixed") as RResult;
    const icc =
      Number(mixed.varSubject) / (Number(mixed.varSubject) + Number(mixed.varResidual));
    expectRel(icc, 0.8988852);
    expectRel(Number(mixed.varSubject), 125.18, 1e-3);
    expectRel(Number(mixed.varResidual), 14.08138, 1e-3);
    expect(c058FieldError).toContain("more than one observation");
    expect(c058FieldError).toContain("number of subjects");
  });

  it("renders variance components but no ICC label in ResultsView", () => {
    const mixed = results.get("c058_mixed");
    const sheet = resultSheet(
      "res-c058",
      "C058 mixed",
      "mixedModel",
      c058.id,
      {},
      mixed,
    );
    const project: Project = {
      ...projectWith(c058),
      sheets: [c058, sheet],
    };
    const html = renderResult(sheet, project);
    expect(html).toContain("Subject variance");
    expect(html).toContain("Residual variance");
    // Since the fix-wave, mixedModel surfaces ICC directly in ResultsView.
    expect(html).toContain("ICC");
  });
});

describe("C059 organoid growth and count overdispersion", () => {
  it("fits per-line exponential growth with real custom fits", () => {
    expectRel(param(results.get("c059_line_LineA"), "k"), 0.173598, 1e-3);
    expectRel(param(results.get("c059_line_LineB"), "k"), 0.243331, 1e-3);
    expectRel(param(results.get("c059_line_LineC"), "k"), 0.129661, 1e-3);
    expect(Number(results.get("c059_line_LineA")?.r2)).toBeGreaterThan(0.9);
  });

  it("quantifies batch variance in a line-fixed/batch-random mixed model", () => {
    const mixed = results.get("c059_rate_mixed") as RResult;
    const icc =
      Number(mixed.varSubject) / (Number(mixed.varSubject) + Number(mixed.varResidual));
    expect(Number(mixed.groupEffect.p)).toBeLessThan(0.001);
    expectRel(Number(mixed.varSubject), 5.016464e-5, 5e-3);
    expectRel(icc, 0.3622423, 5e-3);
    expect(Number(mixed.nSubjects)).toBe(3);
    expect(Number(mixed.n)).toBe(27);
    const day14 = results.get("c059_day14_mixed") as RResult;
    expect(Number(day14.groupEffect.p)).toBeLessThan(0.001);
  });

  it("draws per-line growth curves", () => {
    const model = plot(
      graphSpec(
        "line",
        column(c059Curves, "Day").id,
        ["LineA", "LineB", "LineC"].map((name) => column(c059Curves, name).id),
      ),
      c059Curves,
    );
    expect(model.data.length).toBe(3);
    const a = traceY(model, 0);
    expect(a[a.length - 1]).toBeGreaterThan(a[0]);
  });

  it("probes overdispersed colony counts without an automatic normality gate", () => {
    expectRel(Number(results.get("c059_count_shapiro_LineC")?.p), 0.0138256);
    expectRel(Number(results.get("c059_count_shapiro_LineC_log")?.p), 0.3603155);
    expectRel(Number(results.get("c059_count_anova_raw")?.p), 0.002495461);
    expectRel(Number(results.get("c059_count_anova_log")?.p), 0.002130056);
    const anova = results.get("c059_count_anova_raw") as RResult;
    expect(anova).not.toHaveProperty("normality");
    expect(anova).not.toHaveProperty("shapiro");
    const lineC = numbers(column(c059CountWide, "LineC"));
    const dispersion = sd(lineC) ** 2 / mean(lineC);
    expect(dispersion).toBeGreaterThan(10);
  });
});

describe("C060 EdU transformation consistency", () => {
  it("keeps the same conclusion across raw/arcsin/logit/sqrt", () => {
    expectRel(Number(results.get("c060_raw")?.p), 5.811e-6);
    expectRel(Number(results.get("c060_arcsin")?.p), 2.73552e-5);
    expectRel(Number(results.get("c060_logit")?.p), 0.000290268);
    expectRel(Number(results.get("c060_sqrt")?.p), 2.78419e-8);
    for (const name of ["raw", "arcsin", "logit", "sqrt"]) {
      expect(Number(results.get(`c060_${name}`)?.p)).toBeLessThan(0.001);
    }
  });

  it("shows native logs silently drop the 0% boundary row", () => {
    const rawRequest = c060Requests.raw;
    const logRequest = c060Requests.log10;
    expect((rawRequest.params.a as number[]).length).toBe(10);
    expect((logRequest.params.a as number[]).length).toBe(9);
    expect((logRequest.params.b as number[]).length).toBe(10);
    expectRel(Number(results.get("c060_log10")?.p), 1.51853e-11);
    const derived = sheetOf(c060Project, c060.id).columns.find(
      (entry) => entry.id === c060Ids.log10.a,
    );
    expect(derived?.values.filter((value) => value === null)).toHaveLength(1);

    // A derived null is treated as missing, not as a non-numeric exclusion,
    // so the request builder emits no warning about the lost observation.
    const def = methodById("ttestUnpaired");
    if (def === undefined) throw new Error("missing ttestUnpaired");
    const built = buildAnalysisRequest(
      def,
      sheetOf(c060Project, c060.id),
      {
        ...EMPTY_SEL,
        primary: c060Ids.log10.a,
        secondary: c060Ids.log10.b,
      },
      BASE_OPTIONS,
    );
    expect((built.params.a as number[]).length).toBe(9);
    // Since the fix-wave, derived nulls that get compacted out emit an explicit
    // warning instead of silently dropping the observation.
    expect(built.warnings.length).toBeGreaterThan(0);
    expect(built.warnings.join(" ")).toMatch(/1 of 10 values excluded/);
  });

  it("has a nonparametric sensitivity check", () => {
    expect(Number(results.get("c060_wilcoxon")?.p)).toBeLessThan(0.001);
  });
});

describe("C061 transwell nested migration", () => {
  it("quantifies naive field ANOVA vs the well random-intercept model", () => {
    const naive = Number(results.get("c061_naive")?.p);
    const mixed = Number(results.get("c061_mixed")?.groupEffect.p);
    expectRel(naive, 0.005123485);
    expectRel(mixed, 0.1139792);
    expect(naive).toBeLessThan(0.01);
    expect(mixed).toBeGreaterThan(0.05);
  });

  it("reports the intraclass correlation", () => {
    const mixed = results.get("c061_mixed") as RResult;
    const icc =
      Number(mixed.varSubject) / (Number(mixed.varSubject) + Number(mixed.varResidual));
    expectRel(icc, 0.8445797);
    expectRel(Number(mixed.varSubject), 301.5963, 1e-3);
    expectRel(Number(mixed.varResidual), 55.5, 1e-3);
  });
});

describe("C062 drug washout recovery", () => {
  it("fits exponential recovery per concentration and derives t1/2", () => {
    const k0 = param(results.get("c062_conc_0_uM"), "k");
    const k1 = param(results.get("c062_conc_1_uM"), "k");
    const k10 = param(results.get("c062_conc_10_uM"), "k");
    expectRel(k0, 0.7526829, 1e-3);
    expectRel(k1, 0.3308882, 1e-3);
    expectRel(k10, 0.1311722, 1e-3);
    expectRel(Math.log(2) / k0, 0.920902, 1e-3);
    expectRel(Math.log(2) / k1, 2.094808, 1e-3);
    expectRel(Math.log(2) / k10, 5.284252, 1e-3);
    expect(Number(results.get("c062_conc_0_uM")?.r2)).toBeGreaterThan(0.98);
  });

  it("compares per-well t1/2 across concentrations by ANOVA", () => {
    expectRel(Number(results.get("c062_half_anova")?.p), 1.911099e-7, 1e-3);
    const tukey = tukeyRow(
      results.get("c062_half_anova"),
      "10_uM",
      "0_uM",
    );
    expect(Number(tukey.pAdj)).toBeLessThan(0.001);
  });

  it("draws mean recovery curves per concentration", () => {
    const model = plot(
      graphSpec(
        "line",
        column(c062Curves, "Time_h").id,
        ["0_uM", "1_uM", "10_uM"].map(
          (name) => column(c062Curves, name).id,
        ),
      ),
      c062Curves,
    );
    expect(model.data.length).toBe(3);
    for (let index = 0; index < 3; index += 1) {
      const ys = traceY(model, index);
      expect(ys[ys.length - 1]).toBeGreaterThan(ys[0]);
    }
  });
});