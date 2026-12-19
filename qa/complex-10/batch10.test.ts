/**
 * Overnight QA campaign - batch 10: workflows C089-C100 (assay development &
 * reporting), from qa/approaches_complex.txt.
 *
 * Real path exercised throughout:
 *   CSV fixture -> parseDelimitedText/buildDataSheet (real import)
 *   -> projectReducer computed/derived columns and column renames
 *   -> buildAnalysisRequest (real 4PL/custom 5PL/custom-linear, weighted and
 *      unweighted linreg, ANCOVA, one-site binding, one-way ANOVA, exponential
 *      decay, mixed model, paired t, survival and nonlinear contracts)
 *   -> r/darkn.R over the stdio protocol (real R dispatch)
 *   -> buildPlotModel, buildLayoutFigure, graph templates, ResultsView and
 *      buildProjectReport.
 *
 * r/darkn.R is READ-ONLY. Unsupported spreadsheet operations (weights on a
 * custom equation, per-species normalization, relative-potency CI, Kd result
 * tables, t90, run normalization, shelf-life/rank/forest assembly) are
 * materialized as explicit computed columns/tables and labelled as manual
 * workarounds. Numeric evidence is written to out/summary.json; independent
 * base-R checks live in batch10.R.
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
import { buildLayoutFigure } from "../../src/lib/layout";
import {
  createColumn,
  createEmptyGraphSpec,
  createLayoutSheet,
  type Cell,
  type Column,
  type GraphSpec,
  type Project,
  type SheetData,
  type SheetGraph,
  type SheetLayout,
  type SheetResults,
  type TableKind,
} from "../../src/lib/model";
import { buildProjectReport } from "../../src/lib/report";
import {
  changedDataSheetIds,
  markDependentsStale,
} from "../../src/state/lineage";
import { projectReducer } from "../../src/state/projectReducer";
import {
  buildRefreshRequest,
  dataSheetHash,
  inferAnalysisSource,
} from "../../src/state/refresh";
import {
  applyTemplate,
  deleteTemplate,
  exportTemplates,
  importTemplates,
  listTemplates,
  saveTemplate,
} from "../../src/lib/templates";
import type { ColumnTransform } from "../../src/lib/transforms";

const REPO_ROOT = join(__dirname, "..", "..");
const FIXTURES = join(REPO_ROOT, "qa", "complex-10", "fixtures");
const OUT_DIR = join(REPO_ROOT, "qa", "complex-10", "out");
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

function indexEnvelopes(raw: REnvelope[]): void {
  const byId = new Map<number, REnvelope>();
  for (const envelope of raw) byId.set(envelope.id, envelope);
  for (let i = 0; i < requests.length; i += 1) {
    const envelope = byId.get(i + 1);
    if (envelope === undefined) {
      throw new Error(`missing R response for ${requests[i].key}`);
    }
    envelopes.set(requests[i].key, envelope);
  }
}

beforeAll(() => {
  indexEnvelopes(runRRaw(requests.slice()));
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

/* ------------------------------------------------------------------ */
/* import / reducer / analysis / graph helpers                         */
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

function strings(columnToCheck: Column): string[] {
  return columnToCheck.values.map((value) => String(value ?? ""));
}

function projectWith(sheet: SheetData): Project {
  return {
    version: 1,
    id: "qa-complex-10",
    name: "QA complex 10",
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

function expectRel(actual: number, expected: number, rel = 2e-3): void {
  expect(Number.isFinite(actual), `not finite: ${actual}`).toBe(true);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
    rel * Math.max(Math.abs(expected), 1e-12),
  );
}

function expectClose(actual: number, expected: number, tol = 1e-8): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol);
}

function rms(values: readonly number[]): number {
  return Math.sqrt(mean(values.map((value) => value * value)));
}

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
  try {
    const request = buildAnalysisRequest(
      def,
      table,
      { ...EMPTY_SEL, ...selection },
      { ...BASE_OPTIONS, ...options },
    );
    return { key, method: request.method, params: request.params };
  } catch (error) {
    throw new Error(
      `${key} (${methodId}) on ${table.title} [${table.columns
        .map((entry) => `${entry.title}:${entry.kind}:${entry.values.length}`)
        .join(", ")}]: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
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

function coefContaining(result: RResult, fragment: string): RResult {
  const row = (result.coefTable as RResult[]).find((entry) =>
    String(entry.name).includes(fragment),
  );
  if (row === undefined) throw new Error(`missing coefficient *${fragment}*`);
  return row;
}

const evidence: Record<string, unknown> = {
  batch: "complex-10",
  workflows: "C089-C100",
  generatedAt: new Date().toISOString(),
  verdicts: {
    C089: "PASS with manual model-comparison diagnostics",
    C090: "GAP: customFit has no weights; weighted linreg is the native path",
    C091: "PASS with manual per-species normalization",
    C092: "GAP R-C2-02: relative-potency CI is external",
    C093: "PASS with manual results-to-forest assembly",
    C094: "PASS with manual ranked export",
    C095: "PASS with manual k/t90 shelf-life table",
    C096: "PASS with manual run ratios; run is the random intercept",
    C097: "PASS with manual drift-percent rule",
    C098: "PASS: report renders Data/Results/Graph and Layout sheets",
    C099: "PASS: five templates round-trip and preserve bindings",
    C100: "PASS: rename marks results stale; refresh restores labels and brackets",
  },
};

/* ------------------------------- C089 ------------------------------ */
// Native 4PL on raw dose, plus a native derived log10(dose) column for the
// custom 5PL equation. The extra asymmetry parameter is assessed for both
// improvement in fit and practical identifiability (finite Wald interval).
const c089 = importCsv("c089_binding.csv", "C089 binding", [
  "x",
  "label",
  "y",
]);
const c089Dose = column(c089, "Dose");
const c089Response = column(c089, "Response");
const c089Log = addDerived(projectWith(c089), c089.id, c089Dose.id, "log10");
const c089LogTable = sheetOf(c089Log.project, c089.id);
const C089_EQUATION =
  "A + (B - A) / (1 + 10^((xmid - x) * hill))^asym";
add(
  analysisRequest("c089_4pl", "nlreg", c089, {
    primary: c089Dose.id,
    secondary: c089Response.id,
  }, { nlregModel: "fourPL" }),
);
add(
  analysisRequest("c089_5pl", "nlreg", c089LogTable, {
    primary: c089Log.column.id,
    secondary: c089Response.id,
  }, {
    nlregModelExtended: "custom",
    customEquation: C089_EQUATION,
    customStarts: { A: 3, B: 96, xmid: 0.7, hill: 1.1, asym: 1 },
  }),
);

/* ------------------------------- C090 ------------------------------ */
// Inverse-square weights are an ordinary manual computed column. The custom
// nonlinear/custom-linear path has no weights field; linreg is the only
// builder path that transmits weights to R.
const c090 = importCsv("c090_weighting.csv", "C090 calibration", [
  "label",
  "x",
  "y",
]);
const c090Conc = column(c090, "Concentration");
const c090Response = column(c090, "Response");
const c090Weight = appendComputedColumn(
  projectWith(c090),
  c090.id,
  "Manual 1/y^2 weight",
  numbers(c090Response).map((value) => 1 / (value * value)),
);
const c090Table = sheetOf(c090Weight.project, c090.id);
const c090CustomRequest = analysisRequest(
  "c090_custom_unweighted",
  "nlreg",
  c090Table,
  {
    primary: c090Conc.id,
    secondary: c090Response.id,
    // This is intentionally supplied: the nlreg/custom branch must ignore it.
    weights: c090Weight.columnId,
  },
  {
    nlregModelExtended: "custom",
    customEquation: "intercept + slope * x",
    customStarts: { intercept: 0.03, slope: 1.8 },
  },
);
add(c090CustomRequest);
add(
  analysisRequest("c090_lin_unweighted", "linreg", c090Table, {
    primary: c090Conc.id,
    secondary: c090Response.id,
  }),
);
add(
  analysisRequest("c090_lin_weighted", "linreg", c090Table, {
    primary: c090Conc.id,
    secondary: c090Response.id,
    weights: c090Weight.columnId,
  }),
);

/* ------------------------------- C091 ------------------------------ */
// Each species is normalized to its own top-dilution mean (manual ratio), then
// ANCOVA interaction/additive models are fit overall and for Human vs each
// other species on filtered real data tables.
const c091 = importCsv("c091_parallelism.csv", "C091 parallelism", [
  "label",
  "x",
  "x",
  "label",
  "y",
]);
const c091Species = strings(column(c091, "Species"));
const c091Dilution = numbers(column(c091, "Dilution"));
const c091LogDose = numbers(column(c091, "LogDose"));
const c091Response = numbers(column(c091, "Response"));
const c091TopMean = new Map<string, number>();
for (const species of [...new Set(c091Species)]) {
  const top = Math.max(
    ...c091Dilution.filter((_, index) => c091Species[index] === species),
  );
  c091TopMean.set(
    species,
    mean(
      c091Response.filter(
        (_, index) =>
          c091Species[index] === species && c091Dilution[index] === top,
      ),
    ),
  );
}
const c091Normalized = c091Response.map(
  (value, index) => (100 * value) / c091TopMean.get(c091Species[index])!,
);
const c091NormColumn = appendComputedColumn(
  projectWith(c091),
  c091.id,
  "Manual percent of species top",
  c091Normalized,
);
const c091Table = sheetOf(c091NormColumn.project, c091.id);
function filteredAncovaTable(
  title: string,
  keep: (species: string) => boolean,
): SheetData {
  const indices = c091Species
    .map((species, index) => (keep(species) ? index : -1))
    .filter((index) => index >= 0);
  return makeTable(title, [
    {
      title: "Normalized",
      kind: "y",
      values: indices.map((index) => c091Normalized[index]),
    },
    {
      title: "LogDose",
      kind: "x",
      values: indices.map((index) => c091LogDose[index]),
    },
    {
      title: "Species",
      kind: "label",
      values: indices.map((index) => c091Species[index]),
    },
  ]);
}
const c091Pairs: Record<string, SheetData> = {};
for (const [key, species] of [
  ["Cynomolgus", "Cynomolgus"],
  ["Mouse", "Mouse"],
  ["Rat", "Rat"],
] as const) {
  c091Pairs[key] = filteredAncovaTable(
    `C091 Human vs ${key}`,
    (entry) => entry === "Human" || entry === species,
  );
}
for (const interaction of [true, false]) {
  const suffix = interaction ? "interaction" : "additive";
  add(
    analysisRequest(
      `c091_overall_${suffix}`,
      "ancova",
      c091Table,
      {
        primary: c091NormColumn.columnId,
        secondary: column(c091Table, "LogDose").id,
        tertiary: column(c091Table, "Species").id,
      },
      { interaction },
    ),
  );
  for (const [key, table] of Object.entries(c091Pairs)) {
    add(
      analysisRequest(
        `c091_${key}_${suffix}`,
        "ancova",
        table,
        {
          primary: column(table, "Normalized").id,
          secondary: column(table, "LogDose").id,
          tertiary: column(table, "Species").id,
        },
        { interaction },
      ),
    );
  }
}

/* ------------------------------- C092 ------------------------------ */
// Parallel-line potency: additive ANCOVA supplies slope/intercept shift.
// Relative potency and its delta-method interval are external calculations.
const c092 = importCsv("c092_potency.csv", "C092 potency", [
  "label",
  "x",
  "x",
  "label",
  "y",
]);
const c092LogDose = column(c092, "LogDose");
const c092Response = column(c092, "Response");
const c092Group = column(c092, "Group");
add(
  analysisRequest("c092_interaction", "ancova", c092, {
    primary: c092Response.id,
    secondary: c092LogDose.id,
    tertiary: c092Group.id,
  }, { interaction: true }),
);
add(
  analysisRequest("c092_additive", "ancova", c092, {
    primary: c092Response.id,
    secondary: c092LogDose.id,
    tertiary: c092Group.id,
  }),
);
const c092X = numbers(c092LogDose);
const c092Y = numbers(c092Response);
const c092G = strings(c092Group);

/* ------------------------------- C093 ------------------------------ */
// Six real one-site binding fits. Result parameters are manually assembled
// into a table and a forest-style estimate + CI graph.
const c093 = importCsv("c093_kd_panel.csv", "C093 Kd panel", [
  "label",
  "x",
  "label",
  "y",
]);
const c093Ligands = [...new Set(strings(column(c093, "Ligand")))];
const c093Conc = numbers(column(c093, "Concentration"));
const c093Response = numbers(column(c093, "Response"));
const c093Tables: Record<string, SheetData> = {};
for (const ligand of c093Ligands) {
  const indices = strings(column(c093, "Ligand"))
    .map((value, index) => (value === ligand ? index : -1))
    .filter((index) => index >= 0);
  const table = makeTable(`C093 ${ligand}`, [
    {
      title: "Concentration",
      kind: "x",
      values: indices.map((index) => c093Conc[index]),
    },
    {
      title: "Response",
      kind: "y",
      values: indices.map((index) => c093Response[index]),
    },
  ]);
  c093Tables[ligand] = table;
  add(
    analysisRequest(`c093_${ligand}`, "nlreg", table, {
      primary: column(table, "Concentration").id,
      secondary: column(table, "Response").id,
    }, { nlregModel: "oneSiteBinding" }),
  );
}

/* ------------------------------- C094 ------------------------------ */
// Five-mutant one-way ANOVA + Tukey, then a manual ranked export table and a
// real result-linked bar graph with significance brackets.
const c094 = importCsv("c094_mutants.csv", "C094 mutant turnover", [
  "x",
  "y",
  "y",
  "y",
  "y",
  "y",
]);
const c094Mutants = ["WT", "MutA", "MutB", "MutC", "MutD"];
const c094Ids = c094Mutants.map((name) => column(c094, name).id);
add(
  analysisRequest("c094_anova", "anovaOne", c094, {
    many: c094Ids,
  }, { pAdj: "tukey" }),
);

/* ------------------------------- C095 ------------------------------ */
// Four exponential-decay fits; k = exp(lrc) and t90 = ln(10)/k are manual
// derived parameters. Shelf-life decisions and the display table are manual.
const c095 = importCsv("c095_stability.csv", "C095 stability", [
  "label",
  "x",
  "label",
  "y",
]);
const c095Conditions = ["2-8C", "25C", "30C", "40C"];
const c095ConditionValues = strings(column(c095, "Condition"));
const c095TimeValues = numbers(column(c095, "Time_months"));
const c095ResponseValues = numbers(column(c095, "Response"));
const c095Tables: Record<string, SheetData> = {};
for (const condition of c095Conditions) {
  const indices = c095ConditionValues
    .map((value, index) => (value === condition ? index : -1))
    .filter((index) => index >= 0);
  const table = makeTable(`C095 ${condition}`, [
    {
      title: "Time_months",
      kind: "x",
      values: indices.map((index) => c095TimeValues[index]),
    },
    {
      title: "Response",
      kind: "y",
      values: indices.map((index) => c095ResponseValues[index]),
    },
  ]);
  c095Tables[condition] = table;
  add(
    analysisRequest(`c095_${condition}`, "nlreg", table, {
      primary: column(table, "Time_months").id,
      secondary: column(table, "Response").id,
    }, { nlregModel: "exponentialDecay" }),
  );
}

/* ------------------------------- C096 ------------------------------ */
// Run2/Run3 normalization factors are RunX reference mean / Run1 reference
// mean (manual). Only Test rows enter the mixed model; Run is the random
// intercept, which is darkn's supported way to express a run random effect.
const c096 = importCsv("c096_crossrun.csv", "C096 cross-run", [
  "label",
  "label",
  "label",
  "label",
  "y",
]);
const c096Run = strings(column(c096, "Run"));
const c096Sample = strings(column(c096, "Sample"));
const c096Treatment = strings(column(c096, "Treatment"));
const c096Kind = strings(column(c096, "Kind"));
const c096Raw = numbers(column(c096, "Raw"));
const c096RefMean = new Map<string, number>();
for (const run of [...new Set(c096Run)]) {
  c096RefMean.set(
    run,
    mean(
      c096Raw.filter(
        (_, index) => c096Run[index] === run && c096Kind[index] === "Reference",
      ),
    ),
  );
}
const c096Factors = c096Run.map(
  (run) => c096RefMean.get(run)! / c096RefMean.get("Run1")!,
);
const c096Normalized = c096Raw.map((value, index) => value / c096Factors[index]);
const c096FactorColumn = appendComputedColumn(
  projectWith(c096),
  c096.id,
  "Manual run factor",
  c096Factors,
);
const c096NormColumn = appendComputedColumn(
  c096FactorColumn.project,
  c096.id,
  "Manual normalized response",
  c096Normalized,
);
const c096TestTable = makeTable("C096 normalized test rows", [
  {
    title: "Run",
    kind: "label",
    values: c096Run.filter((_, index) => c096Kind[index] === "Test"),
  },
  {
    title: "Sample",
    kind: "label",
    values: c096Sample.filter((_, index) => c096Kind[index] === "Test"),
  },
  {
    title: "Treatment",
    kind: "label",
    values: c096Treatment.filter((_, index) => c096Kind[index] === "Test"),
  },
  {
    title: "Normalized",
    kind: "y",
    values: c096Normalized.filter((_, index) => c096Kind[index] === "Test"),
  },
]);
add(
  analysisRequest("c096_mixed", "mixedModel", c096TestTable, {
    primary: column(c096TestTable, "Normalized").id,
    secondary: column(c096TestTable, "Treatment").id,
    subject: column(c096TestTable, "Run").id,
  }),
);

/* ------------------------------- C097 ------------------------------ */
// Calibration standards every ten unknowns: real response-vs-order
// regression, manual percent-drift and a manual acceptance annotation.
const c097 = importCsv("c097_drift.csv", "C097 drift", [
  "x",
  "label",
  "y",
]);
const c097Order = column(c097, "RunOrder");
const c097Response = column(c097, "Response");
add(
  analysisRequest("c097_lin", "linreg", c097, {
    primary: c097Order.id,
    secondary: c097Response.id,
  }),
);

/* ------------------------------- C098 ------------------------------ */
// Twelve real imported sheets and 12 real R analyses. Four graph sheets feed
// one 2x2 layout; buildProjectReport receives all 29 sheets.
interface C098Entry {
  family: "qPCR" | "Western" | "ELISA" | "kinetics";
  index: number;
  table: SheetData;
  key: string;
}
const c098Entries: C098Entry[] = [];
for (const family of ["qPCR", "Western", "ELISA"] as const) {
  const fileStem = family === "qPCR" ? "qpcr" : family.toLowerCase();
  const columns =
    family === "qPCR"
      ? ["Control_Ct", "Treatment_Ct"]
      : family === "Western"
        ? ["Control_band", "Treatment_band"]
        : ["Control_conc", "Treatment_conc"];
  for (let index = 1; index <= 3; index += 1) {
    const table = importCsv(
      `c098_${fileStem}_${index}.csv`,
      `C098 ${family} ${index}`,
      ["label", "y", "y"],
    );
    const key = `c098_${fileStem}_${index}`;
    c098Entries.push({ family, index, table, key });
    add(
      analysisRequest(key, "ttestPaired", table, {
        primary: column(table, columns[0]).id,
        secondary: column(table, columns[1]).id,
      }),
    );
  }
}
for (let index = 1; index <= 3; index += 1) {
  const table = importCsv(
    `c098_kinetics_${index}.csv`,
    `C098 kinetics ${index}`,
    ["label", "x", "y"],
  );
  const key = `c098_kinetics_${index}`;
  c098Entries.push({ family: "kinetics", index, table, key });
  add(
    analysisRequest(key, "nlreg", table, {
      primary: column(table, "Substrate").id,
      secondary: column(table, "Velocity").id,
    }, { nlregModel: "oneSiteBinding" }),
  );
}
function c098Entry(family: C098Entry["family"], index: number): C098Entry {
  const found = c098Entries.find(
    (entry) => entry.family === family && entry.index === index,
  );
  if (found === undefined) throw new Error(`missing C098 ${family} ${index}`);
  return found;
}
const c098Qpcr = c098Entry("qPCR", 1).table;
const c098Western = c098Entry("Western", 1).table;
const c098Elisa = c098Entry("ELISA", 1).table;
const c098Kinetics = c098Entry("kinetics", 1).table;
const c098GraphSheets: SheetGraph[] = [
  {
    type: "Graph",
    id: "c098-qpcr-graph",
    title: "C098 qPCR paired graph",
    tableId: c098Qpcr.id,
    spec: {
      ...graphSpec("paired", null, [
        column(c098Qpcr, "Control_Ct").id,
        column(c098Qpcr, "Treatment_Ct").id,
      ]),
      pairedMode: "columns",
    },
  },
  {
    type: "Graph",
    id: "c098-western-graph",
    title: "C098 Western graph",
    tableId: c098Western.id,
    spec: graphSpec("bar", null, [
      column(c098Western, "Control_band").id,
      column(c098Western, "Treatment_band").id,
    ]),
  },
  {
    type: "Graph",
    id: "c098-elisa-graph",
    title: "C098 ELISA graph",
    tableId: c098Elisa.id,
    spec: graphSpec(
      "groupedBar",
      null,
      [column(c098Elisa, "Control_conc").id, column(c098Elisa, "Treatment_conc").id],
      column(c098Elisa, "Sample").id,
    ),
  },
  {
    type: "Graph",
    id: "c098-kinetics-graph",
    title: "C098 kinetics graph",
    tableId: c098Kinetics.id,
    spec: graphSpec(
      "scatter",
      column(c098Kinetics, "Substrate").id,
      [column(c098Kinetics, "Velocity").id],
    ),
  },
];
const c098Layout: SheetLayout = {
  ...createLayoutSheet(2, 2, 1),
  id: "c098-layout",
  title: "C098 2x2 study layout",
  cells: c098GraphSheets.map((graph) => ({ graphId: graph.id })),
};
function c098Results(): SheetResults[] {
  return c098Entries.map((entry) =>
    resultSheet(
      `${entry.key}-result`,
      `C098 ${entry.family} ${entry.index} result`,
      entry.family === "kinetics" ? "nlreg" : "ttestPaired",
      entry.table.id,
      {},
      rResult(entry.key),
    ),
  );
}
function c098Project(): Project {
  return {
    ...projectWith(c098Entries[0].table),
    name: "C098 full study",
    sheets: [
      ...c098Entries.map((entry) => entry.table),
      ...c098Results(),
      ...c098GraphSheets,
      c098Layout,
    ],
  };
}

/* ------------------------------- C099 ------------------------------ */
// Five real graph templates: bar, dose-response, survival, scatter and
// residual diagnostics. Templates store graph type/style/annotations only.
const c099 = importCsv("c099_templates.csv", "C099 teaching targets", [
  "x",
  "y",
  "y",
  "y",
  "x",
  "y",
  "label",
]);
const c099Dose = column(c099, "Dose");
const c099Response = column(c099, "Response");
const c099Fitted = column(c099, "Fitted");
const c099Residual = column(c099, "Residual");
const c099Time = column(c099, "Time");
const c099Status = column(c099, "Status");
const c099Group = column(c099, "Group");
add(
  analysisRequest("c099_survival", "survival", c099, {
    time: c099Time.id,
    status: c099Status.id,
    group: c099Group.id,
  }),
);
const c099SourceSpecs: GraphSpec[] = [
  {
    ...graphSpec("bar", null, [c099Response.id], c099Group.id),
    style: {
      ...createDefaultGraphStyle(),
      series: {
        ...createDefaultGraphStyle().series,
        palette: "classic",
        markerSize: 13,
      },
      background: "lightGray",
    },
    annotations: [
      { kind: "text", x: 0.5, y: 0.95, axis: "paper", text: "Bar pack" },
    ],
  },
  {
    ...graphSpec("scatter", c099Dose.id, [c099Response.id]),
    style: {
      ...createDefaultGraphStyle(),
      xAxis: { ...createDefaultGraphStyle().xAxis, scale: "log10" },
      series: {
        ...createDefaultGraphStyle().series,
        palette: "grayscale",
        markerSize: 11,
      },
    },
    annotations: [
      { kind: "line", x: 0.03, y: 5, x2: 50, y2: 95, text: "Dose guide" },
    ],
  },
  {
    ...createEmptyGraphSpec("survival"),
    timeColumnId: c099Time.id,
    statusColumnId: c099Status.id,
    groupColumnId: c099Group.id,
    style: {
      ...createDefaultGraphStyle(),
      series: {
        ...createDefaultGraphStyle().series,
        palette: "classic",
        lineWidth: 4,
      },
    },
    annotations: [
      { kind: "text", x: 0.5, y: 0.9, axis: "paper", text: "KM pack" },
    ],
  },
  {
    ...graphSpec("scatter", c099Dose.id, [c099Fitted.id]),
    style: {
      ...createDefaultGraphStyle(),
      series: {
        ...createDefaultGraphStyle().series,
        palette: "grayscale",
        markerSize: 7,
      },
    },
    annotations: [
      { kind: "rect", x: 0.1, y: 5, x2: 10, y2: 95, text: "Scatter ROI" },
    ],
  },
  {
    ...graphSpec("scatter", c099Fitted.id, [c099Residual.id]),
    style: {
      ...createDefaultGraphStyle(),
      series: {
        ...createDefaultGraphStyle().series,
        palette: "classic",
        markerSize: 10,
      },
      showPoints: true,
    },
    annotations: [
      { kind: "line", x: 0, y: 0, x2: 100, y2: 0, text: "Zero residual" },
    ],
  },
];

/* ------------------------------- C100 ------------------------------ */
// ANOVA runs while the columns are blinded. A reducer rename then reveals the
// arms; a second real request shows what a normal refresh would update.
const c100 = importCsv("c100_blinded.csv", "C100 blinded", [
  "x",
  "y",
  "y",
  "y",
]);
const c100BlindedNames = ["Blinded_A", "Blinded_B", "Blinded_C"];
const c100RevealedNames = ["Control", "Low dose", "High dose"];
const c100BlindedIds = c100BlindedNames.map((name) => column(c100, name).id);
add(
  analysisRequest("c100_blinded_anova", "anovaOne", c100, {
    many: c100BlindedIds,
  }, { pAdj: "tukey" }),
);
let c100RenamedProject = projectWith(c100);
for (let index = 0; index < c100BlindedIds.length; index += 1) {
  c100RenamedProject = projectReducer(c100RenamedProject, {
    type: "data/setColumnTitle",
    sheetId: c100.id,
    columnId: c100BlindedIds[index],
    title: c100RevealedNames[index],
  });
}
const c100Renamed = sheetOf(c100RenamedProject, c100.id);
add(
  analysisRequest("c100_revealed_anova", "anovaOne", c100Renamed, {
    many: c100BlindedIds,
  }, { pAdj: "tukey" }),
);

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

describe("C089 model discrimination", () => {
  it("fits real native 4PL and custom 5PL models", () => {
    const four = rResult("c089_4pl");
    const five = rResult("c089_5pl");
    expect(four.model).toBe("fourPL");
    expect(five.model).toBe("custom");
    expect(five.equation).toBe(C089_EQUATION);
    expectRel(Number(four.r2), 0.9992172348, 2e-6);
    expectRel(Number(five.r2), 0.9992348444, 2e-6);
    const asym = paramRow(five, "asym");
    expectRel(Number(asym.estimate), 0.8657842, 2e-4);
    expect(Number(asym.ciLow)).toBeLessThan(1);
    expect(Number(asym.ciHigh)).toBeGreaterThan(1);
    expect(four.note).toContain("log10(dose)");
    expect(paramRow(four, "xmid").estimate).toBeDefined();
  });

  it("compares residuals and records the manual identifiability decision", () => {
    const four = rResult("c089_4pl");
    const five = rResult("c089_5pl");
    const fourResiduals = four.residuals as number[];
    const fiveResiduals = five.residuals as number[];
    expect(fourResiduals).toHaveLength(32);
    expect(fiveResiduals).toHaveLength(32);
    const fourSse = fourResiduals.reduce((sum, value) => sum + value ** 2, 0);
    const fiveSse = fiveResiduals.reduce((sum, value) => sum + value ** 2, 0);
    expect(fiveSse).toBeLessThan(fourSse);
    const lowDoseRms =
      rms(fourResiduals.filter((_, index) => index < 16)) -
      rms(fiveResiduals.filter((_, index) => index < 16));
    const asym = paramRow(five, "asym");
    evidence.c089 = {
      r2FourPl: Number(four.r2),
      r2FivePl: Number(five.r2),
      sseFourPl: fourSse,
      sseFivePl: fiveSse,
      asym: Number(asym.estimate),
      asymCi: [Number(asym.ciLow), Number(asym.ciHigh)],
      lowDoseRmsImprovement: lowDoseRms,
      decision:
        "5PL gain is negligible (delta R2 < 0.0001) and asym CI crosses 1; keep 4PL",
    };
    expect(Number(five.r2) - Number(four.r2)).toBeLessThan(0.001);
    expect(evidence.c089).toBeDefined();
  });
});

describe("C090 weighting comparison", () => {
  it("proves custom-fit requests drop weights while linreg transmits them", () => {
    expect(c090CustomRequest.method).toBe("customFit");
    expect(c090CustomRequest.params).not.toHaveProperty("weights");
    expect(envelope("c090_custom_unweighted").ok).toBe(true);
    expect(rResult("c090_custom_unweighted").weighted).toBeUndefined();
    const weighted = rResult("c090_lin_weighted");
    expect(weighted.weighted).toBe(true);
    expect(weighted.weightSummary.n).toBe(32);
    expect(rResult("c090_lin_unweighted").weighted).toBeUndefined();
    expectRel(
      Number(rResult("c090_lin_unweighted").slope),
      Number(rResult("c090_custom_unweighted").params.find(
        (row: RResult) => row.name === "slope",
      ).estimate),
      1e-5,
    );
  });

  it("shows the low-end residual improvement from native weighted linreg", () => {
    const unweighted = rResult("c090_lin_unweighted");
    const weighted = rResult("c090_lin_weighted");
    const x = c090CustomRequest.params.x as number[];
    const low = x.map((value, index) => (value <= 0.5 ? index : -1)).filter(
      (index) => index >= 0,
    );
    const high = x.map((value, index) => (value >= 10 ? index : -1)).filter(
      (index) => index >= 0,
    );
    const lowUnweighted = rms(
      low.map((index) => (unweighted.residuals as number[])[index]),
    );
    const lowWeighted = rms(
      low.map((index) => (weighted.residuals as number[])[index]),
    );
    const highUnweighted = rms(
      high.map((index) => (unweighted.residuals as number[])[index]),
    );
    const highWeighted = rms(
      high.map((index) => (weighted.residuals as number[])[index]),
    );
    expect(lowWeighted).toBeLessThan(lowUnweighted);
    evidence.c090 = {
      weightFormula: "1 / response^2 (manual computed column)",
      customFitAcceptsWeights: false,
      slopeUnweighted: Number(unweighted.slope),
      slopeWeighted: Number(weighted.slope),
      lowEndRmsUnweighted: lowUnweighted,
      lowEndRmsWeighted: lowWeighted,
      highEndRmsUnweighted: highUnweighted,
      highEndRmsWeighted: highWeighted,
      weightedR2: Number(weighted.r2),
      workaround:
        "Use native weighted linreg for the linear custom equation; customFit silently has no weights contract",
    };
  });
});

describe("C091 cross-species parallelism", () => {
  it("runs real overall interaction and additive ANCOVA models", () => {
    const interaction = rResult("c091_overall_interaction");
    const additive = rResult("c091_overall_additive");
    expect(interaction.model).toBe("y ~ x * group");
    expect(additive.model).toBe("y ~ x + group");
    expect(interaction.n).toBe(84);
    expect(additive.n).toBe(84);
    const interactionRows = (interaction.coefTable as RResult[]).filter((row) =>
      String(row.name).includes("x:grp"),
    );
    expect(interactionRows).toHaveLength(3);
    expect(interaction.r2).toBeGreaterThan(additive.r2);
    evidence.c091 = {
      normalization: "manual 100 * response / species top-dilution mean",
      topMeans: Object.fromEntries(c091TopMean),
      overallInteractionR2: Number(interaction.r2),
      overallAdditiveR2: Number(additive.r2),
    };
  });

  it("identifies Rat as non-parallel and Mouse/Cynomolgus as assay-compatible", () => {
    const decisions: Record<string, unknown> = {};
    for (const species of ["Cynomolgus", "Mouse", "Rat"]) {
      const interaction = rResult(`c091_${species}_interaction`);
      const additive = rResult(`c091_${species}_additive`);
      const slopeTerm = coefContaining(interaction, "x:grp");
      const p = Number(slopeTerm.p);
      decisions[species] = {
        interactionTerm: slopeTerm.name,
        interactionP: p,
        additiveGroupP: Number(coefContaining(additive, "grp").p),
        parallel: p >= 0.05,
      };
    }
    expect((decisions.Cynomolgus as RResult).parallel).toBe(true);
    expect((decisions.Mouse as RResult).parallel).toBe(true);
    expect((decisions.Rat as RResult).parallel).toBe(false);
    expect((decisions.Rat as RResult).interactionP).toBeLessThan(0.01);
    expect((decisions.Mouse as RResult).additiveGroupP).toBeGreaterThan(0.05);
    (evidence.c091 as Record<string, unknown>).humanComparisons = decisions;
  });

  it("renders a real parallelism result", () => {
    const table = c091Pairs.Rat;
    const result = resultSheet(
      "c091-rat-result",
      "C091 Human vs Rat interaction",
      "ancova",
      table.id,
      {},
      rResult("c091_Rat_interaction"),
    );
    const html = renderResult(result, { ...projectWith(table), sheets: [table, result] });
    expect(html).toContain("ANCOVA");
    expect(html).toContain("x:grpRat");
  });
});

describe("C092 parallel-line potency", () => {
  it("derives relative potency and an external delta-method 95% CI", () => {
    const additive = rResult("c092_additive");
    const slope = Number(coefRow(additive, "x").estimate);
    const shift = Number(coefRow(additive, "grpB_Test").estimate);
    const relativePotency = 10 ** (shift / slope);
    expectRel(relativePotency, 1.12584, 2e-4);

    // Independent OLS covariance reconstruction; the production contract
    // returns coefficient SEs but no covariance or relative-potency CI.
    const design = c092X.map((x, index) => [
      1,
      x,
      c092G[index] === "B_Test" ? 1 : 0,
    ]);
    const xtx = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    for (const row of design) {
      for (let i = 0; i < 3; i += 1) {
        for (let j = 0; j < 3; j += 1) xtx[i][j] += row[i] * row[j];
      }
    }
    const inverse = invert3(xtx);
    const fitted = design.map(
      (row) =>
        Number(coefRow(additive, "(Intercept)").estimate) +
        slope * row[1] +
        shift * row[2],
    );
    const residuals = c092Y.map((value, index) => value - fitted[index]);
    const df = c092Y.length - 3;
    const mse = residuals.reduce((sum, value) => sum + value ** 2, 0) / df;
    const covariance = inverse.map((row) => row.map((value) => value * mse));
    const logRp = Math.log(relativePotency);
    const gradient = [
      0,
      (-Math.log(10) * shift) / (slope * slope),
      Math.log(10) / slope,
    ];
    const variance =
      gradient[1] ** 2 * covariance[1][1] +
      2 * gradient[1] * gradient[2] * covariance[1][2] +
      gradient[2] ** 2 * covariance[2][2];
    const t95Df33 = 2.0345152636248955;
    const halfWidth = t95Df33 * Math.sqrt(variance);
    const ci = [Math.exp(logRp - halfWidth), Math.exp(logRp + halfWidth)];
    expectRel(ci[0], 1.082919, 2e-4);
    expectRel(ci[1], 1.170462, 2e-4);
    const acceptance = {
      lowerPct: ci[0] * 100,
      estimatePct: relativePotency * 100,
      upperPct: ci[1] * 100,
      pass: ci[0] >= 0.8 && ci[1] <= 1.25,
    };
    expect(acceptance.pass).toBe(true);
    expect(additive.relativePotency).toBeUndefined();
    expect(additive.potencyCiLow).toBeUndefined();
    evidence.c092 = {
      slope,
      testMinusReferenceShift: shift,
      relativePotency,
      ci95: ci,
      acceptance,
      method: "external delta method on log(relative potency), t(33)",
      nativeGap: "R-C2-02: ANCOVA has no relative-potency or covariance output",
    };
  });

  it("verifies the common-slope premise before assigning potency", () => {
    const interaction = rResult("c092_interaction");
    const term = coefContaining(interaction, "x:grp");
    expect(Number(term.p)).toBeGreaterThan(0.05);
    (evidence.c092 as Record<string, unknown>).interactionP = Number(term.p);
  });
});

function invert3(matrix: number[][]): number[][] {
  const [a, b, c] = matrix[0];
  const [d, e, f] = matrix[1];
  const [g, h, i] = matrix[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const determinant = a * A + b * B + c * C;
  if (Math.abs(determinant) < 1e-15) throw new Error("singular matrix");
  return [
    [A, -(b * i - c * h), b * f - c * e],
    [B, a * i - c * g, -(a * f - c * d)],
    [C, -(a * h - b * g), a * e - b * d],
  ].map((row) => row.map((value) => value / determinant));
}

describe("C093 Kd panel", () => {
  it("fits all six ligands with the real one-site binding model", () => {
    const expectedKd: Record<string, number> = {
      Ligand_A: 0.513,
      Ligand_B: 1.048,
      Ligand_C: 1.989,
      Ligand_D: 5.311,
      Ligand_E: 9.936,
      Ligand_F: 18.952,
    };
    const estimates: Record<string, number> = {};
    for (const ligand of c093Ligands) {
      const result = rResult(`c093_${ligand}`);
      expect(result.model).toBe("oneSiteBinding");
      expect(result.converged).toBe(true);
      const kd = Number(paramRow(result, "Kd").estimate);
      expectRel(kd, expectedKd[ligand], 3e-3);
      expect(Number(paramRow(result, "Bmax").estimate)).toBeGreaterThan(0);
      expect(Number(result.r2)).toBeGreaterThan(0.98);
      estimates[ligand] = kd;
    }
    evidence.c093 = { kd: estimates };
  });

  it("assembles a results-to-table forest-style graph with manual CIs", () => {
    const rows = c093Ligands.map((ligand, index) => {
      const result = rResult(`c093_${ligand}`);
      const kdRow = paramRow(result, "Kd");
      const kd = Number(kdRow.estimate);
      const low = Number(kdRow.ciLow);
      const high = Number(kdRow.ciHigh);
      const half =
        Number.isFinite(low) && Number.isFinite(high)
          ? (high - low) / 2
          : 1.96 * Number(kdRow.se);
      return {
        ligand,
        index: index + 1,
        kd,
        half,
        low: Number.isFinite(low) ? low : kd - half,
        high: Number.isFinite(high) ? high : kd + half,
      };
    });
    const table = makeTable("C093 manual forest table", [
      { title: "Ligand", kind: "label", values: rows.map((row) => row.ligand) },
      { title: "Rank", kind: "x", values: rows.map((row) => row.index) },
      { title: "Kd", kind: "y", values: rows.map((row) => row.kd) },
      {
        title: "Manual Kd 95% halfwidth",
        kind: "y",
        values: rows.map((row) => row.half),
      },
    ]);
    const kdColumn = column(table, "Kd");
    const errorColumn = column(table, "Manual Kd 95% halfwidth");
    const spec: GraphSpec = {
      ...graphSpec("scatter", column(table, "Rank").id, [kdColumn.id]),
      style: {
        ...createDefaultGraphStyle(),
        errorBars: {
          source: "column",
          mode: "ci95",
          columnIds: { [kdColumn.id]: errorColumn.id },
        },
      },
      annotations: rows.map((row) => ({
        kind: "text" as const,
        x: row.index,
        y: row.kd,
        text: row.ligand.replace("Ligand_", ""),
      })),
    };
    const model = plot(spec, table);
    expect(traceY(model, 0)).toEqual(rows.map((row) => row.kd));
    const errorY = (trace(model, 0) as Plotly.PlotData).error_y as RResult;
    expect(errorY.array).toEqual(rows.map((row) => row.half));
    expect(model.layout.annotations).toHaveLength(6);
    (evidence.c093 as Record<string, unknown>).forest = rows;
    (evidence.c093 as Record<string, unknown>).nativeForestPlot = false;
  });
});

describe("C094 mutant turnover benchmark", () => {
  it("runs real one-way ANOVA and Tukey comparisons", () => {
    const result = rResult("c094_anova");
    expect(Number(result.df1)).toBe(4);
    expect(Number(result.df2)).toBe(35);
    expect(Number(result.p)).toBeLessThan(1e-15);
    expect(result.tukey).toHaveLength(10);
    const means = (result.groupStats as RResult[]).map((row) => Number(row.mean));
    expect(means[4]).toBeGreaterThan(means[0]);
    expect(means[3]).toBeLessThan(means[0]);
    evidence.c094 = {
      f: Number(result.f),
      p: Number(result.p),
      groupStats: result.groupStats,
      tukey: result.tukey,
    };
  });

  it("builds the ranked export and significance-annotated real graph", () => {
    const result = rResult("c094_anova");
    const ranked = (result.groupStats as RResult[])
      .map((row) => ({ name: String(row.name), mean: Number(row.mean) }))
      .sort((a, b) => b.mean - a.mean)
      .map((row, index) => ({ rank: index + 1, ...row }));
    expect(ranked[0].name).toBe("MutD");
    expect(ranked[ranked.length - 1].name).toBe("MutC");
    const resultSheetValue = resultSheet(
      "c094-anova-result",
      "C094 mutant ANOVA",
      "anovaOne",
      c094.id,
      {},
      result,
    );
    const spec: GraphSpec = {
      ...graphSpec("bar", null, c094Ids),
      linkedResultId: resultSheetValue.id,
      style: {
        ...createDefaultGraphStyle(),
        errorBars: { source: "results", mode: "ci95" },
        significance: { show: true, showNs: false },
      },
    };
    const graphSheet: SheetGraph = {
      type: "Graph",
      id: "c094-ranked-graph",
      title: "C094 ranked kcat",
      tableId: c094.id,
      spec,
    };
    const project: Project = {
      ...projectWith(c094),
      sheets: [c094, resultSheetValue, graphSheet],
    };
    const model = plot(spec, c094, project);
    expect(model.data).toHaveLength(5);
    expect((model.layout.shapes ?? []).length).toBeGreaterThan(0);
    expect((model.layout.annotations ?? []).length).toBeGreaterThan(0);
    const html = renderResult(resultSheetValue, project);
    expect(html).toContain("MutD");
    (evidence.c094 as Record<string, unknown>).ranked = ranked;
    (evidence.c094 as Record<string, unknown>).graphBrackets =
      (model.layout.shapes ?? []).length;
  });
});

describe("C095 stability budget", () => {
  it("derives k and t90 for all four real exponential fits", () => {
    const expectedT90: Record<string, number> = {
      "2-8C": 1144.46,
      "25C": 232.32,
      "30C": 56.42,
      "40C": 18.53,
    };
    const shelf: Record<string, unknown>[] = [];
    for (const condition of c095Conditions) {
      const result = rResult(`c095_${condition}`);
      expect(result.model).toBe("exponentialDecay");
      const lrc = Number(paramRow(result, "lrc").estimate);
      const k = Math.exp(lrc);
      const t90 = Math.log(10) / k;
      expectRel(t90, expectedT90[condition], 3e-3);
      shelf.push({
        condition,
        lrc,
        k,
        t90,
        r2: Number(result.r2),
        pass24Months: t90 >= 24,
      });
    }
    expect(shelf.find((row) => row.condition === "40C")?.pass24Months).toBe(false);
    expect(shelf.find((row) => row.condition === "30C")?.pass24Months).toBe(true);
    evidence.c095 = { shelf, nativeT90: false };
  });

  it("builds the manual shelf-life table and a real bar graph", () => {
    const rows = c095Conditions.map((condition) => {
      const result = rResult(`c095_${condition}`);
      const k = Math.exp(Number(paramRow(result, "lrc").estimate));
      return { condition, k, t90: Math.log(10) / k };
    });
    const table = makeTable("C095 manual shelf-life table", [
      { title: "Condition", kind: "label", values: rows.map((row) => row.condition) },
      { title: "k per month", kind: "y", values: rows.map((row) => row.k) },
      { title: "t90 months", kind: "y", values: rows.map((row) => row.t90) },
      {
        title: "24-month gate",
        kind: "label",
        values: rows.map((row) => (row.t90 >= 24 ? "Pass" : "Fail")),
      },
    ]);
    const spec = graphSpec(
      "bar",
      null,
      [column(table, "t90 months").id],
      column(table, "Condition").id,
    );
    const model = plot(spec, table);
    expect(traceY(model, 0)).toEqual(rows.map((row) => row.t90));
    expect((trace(model, 0) as RResult).x).toEqual([0, 1, 2, 3]);
    (evidence.c095 as Record<string, unknown>).table = rows;
  });
});

describe("C096 cross-run normalization", () => {
  it("uses manual reference ratios and a real run-random-intercept model", () => {
    const result = rResult("c096_mixed");
    expect(Number(result.n)).toBe(36);
    expect(Number(result.nSubjects)).toBe(3);
    expect(Number(result.nGroups)).toBe(2);
    const fixed = result.fixedEffects as RResult[];
    const drug = fixed.find((row) => row.name === "groupDrug");
    expect(drug).toBeDefined();
    expect(Number(drug!.estimate)).toBeGreaterThan(15);
    expect(Number(result.groupEffect.p)).toBeLessThan(1e-6);
    expect(Number(result.varSubject)).toBeGreaterThanOrEqual(0);
    expectRel(c096Factors[0], 1, 1e-12);
    expect(c096Factors[c096Run.indexOf("Run2")]).toBeGreaterThan(1);
    expect(c096Factors[c096Run.indexOf("Run3")]).toBeLessThan(1);
    const normalizedReferenceMeans = [...new Set(c096Run)].map((run) =>
      mean(
        c096Normalized.filter(
          (_, index) => c096Run[index] === run && c096Kind[index] === "Reference",
        ),
      ),
    );
    for (const value of normalizedReferenceMeans) {
      expectRel(value, normalizedReferenceMeans[0], 2e-3);
    }
    evidence.c096 = {
      normalization: "manual RunX reference mean / Run1 reference mean",
      runFactors: {
        Run1: c096Factors[c096Run.indexOf("Run1")],
        Run2: c096Factors[c096Run.indexOf("Run2")],
        Run3: c096Factors[c096Run.indexOf("Run3")],
      },
      normalizedReferenceMeans,
      fixedEffects: result.fixedEffects,
      groupEffect: result.groupEffect,
      varRun: Number(result.varSubject),
      varResidual: Number(result.varResidual),
      icc: Number(result.icc),
      singular: result.singular,
    };
  });
});

describe("C097 calibration drift audit", () => {
  it("detects the real run-order slope and quantifies drift manually", () => {
    const result = rResult("c097_lin");
    const slope = Number(result.slope);
    const intercept = Number(result.intercept);
    expectRel(slope, 0.02, 0.08);
    expect(Number(result.p)).toBeLessThan(1e-10);
    expect(Number(result.n)).toBe(40);
    const drift400Pct = (100 * slope * 400) / intercept;
    expect(drift400Pct).toBeGreaterThan(5);
    const spec: GraphSpec = {
      ...graphSpec("scatter", c097Order.id, [c097Response.id]),
      annotations: [
        {
          kind: "line",
          x: 10,
          y: intercept + slope * 10,
          x2: 400,
          y2: intercept + slope * 400,
          text: "Manual drift fit",
        },
        {
          kind: "text",
          x: 250,
          y: intercept + slope * 250,
          text: `slope p=${Number(result.p).toExponential(2)}`,
        },
      ],
    };
    const model = plot(spec, c097);
    expect(traceY(model, 0)).toHaveLength(40);
    expect(model.layout.shapes).toHaveLength(1);
    expect(model.layout.annotations).toHaveLength(1);
    evidence.c097 = {
      slope,
      intercept,
      slopeP: Number(result.p),
      r2: Number(result.r2),
      drift400Pct,
      rule: "drift% = 100 * slope * 400 / intercept (manual)",
    };
  });
});

describe("C098 full study assembly", () => {
  it("runs all 12 real analyses across four assay families", () => {
    expect(c098Entries).toHaveLength(12);
    for (const entry of c098Entries) {
      const result = rResult(entry.key);
      if (entry.family === "kinetics") {
        expect(result.model).toBe("oneSiteBinding");
        expect(Number(paramRow(result, "Kd").estimate)).toBeGreaterThan(0);
        expect(Number(result.r2)).toBeGreaterThan(0.99);
      } else {
        expect(Number(result.df)).toBe(5);
        expect(Number.isFinite(Number(result.p))).toBe(true);
      }
    }
    evidence.c098 = {
      dataSheets: 12,
      analyses: c098Entries.map((entry) => ({
        key: entry.key,
        p: entry.family === "kinetics" ? null : Number(rResult(entry.key).p),
        r2: entry.family === "kinetics" ? Number(rResult(entry.key).r2) : null,
      })),
    };
  });

  it("builds four graph sheets and a real 2x2 layout", () => {
    const project = c098Project();
    expect(project.sheets).toHaveLength(29);
    expect(c098Layout.rows).toBe(2);
    expect(c098Layout.cols).toBe(2);
    expect(c098Layout.cells).toHaveLength(4);
    for (const graph of c098GraphSheets) {
      const model = plot(graph.spec, c098Entry(
        graph.id.includes("qpcr")
          ? "qPCR"
          : graph.id.includes("western")
            ? "Western"
            : graph.id.includes("elisa")
              ? "ELISA"
              : "kinetics",
        1,
      ).table);
      expect(model.data.length).toBeGreaterThan(0);
    }
    const layout = buildLayoutFigure(project, c098Layout);
    expect(layout.errors).toEqual([]);
    expect(layout.model.data.length).toBeGreaterThanOrEqual(4);
    expect(layout.model.layout.xaxis?.domain).toBeDefined();
    expect(layout.model.layout.xaxis2?.domain).toBeDefined();
    expect(layout.model.layout.xaxis3?.domain).toBeDefined();
    expect(layout.model.layout.xaxis4?.domain).toBeDefined();
    expect(layout.model.layout.annotations?.length).toBeGreaterThanOrEqual(4);
    (evidence.c098 as Record<string, unknown>).layoutPanels = 4;
    (evidence.c098 as Record<string, unknown>).layoutTraces =
      layout.model.data.length;
  });

  it("renders every result and the Layout into a print-ready report", () => {
    const project = c098Project();
    const report = buildProjectReport(
      project,
      new Date("2026-12-19T00:00:00.000Z"),
    );
    expect(report).toContain("<!DOCTYPE html>");
    expect(report).toContain("@media print");
    expect(report).toContain("29 sheets");
    for (const entry of c098Entries) {
      expect(report).toContain(
        `C098 ${entry.family} ${entry.index} result`,
      );
    }
    for (const graph of c098GraphSheets) {
      expect(report).toContain(graph.title);
    }
    const sectionCount = (report.match(/class="report-sheet"/g) ?? []).length;
    expect(sectionCount).toBe(29); // 12 Data + 12 Results + 4 Graph + 1 Layout
    expect(report).toContain("C098 2x2 study layout");
    expect(report).toContain("Layout · 2 × 2 grid · 4 cells");
    for (let index = 0; index < c098GraphSheets.length; index += 1) {
      expect(report).toContain(
        `Cell ${index + 1} (row ${Math.floor(index / 2) + 1}, column ${
          (index % 2) + 1
        })</th><td>${c098GraphSheets[index].title}`,
      );
    }
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(join(OUT_DIR, "c098-report.html"), report, "utf8");
    (evidence.c098 as Record<string, unknown>).report = {
      projectSheets: project.sheets.length,
      renderedSections: sectionCount,
      layoutRendered: true,
      bytes: report.length,
    };
  });
});

describe("C099 teaching template pack", () => {
  it("round-trips five templates and applies them without changing bindings", () => {
    for (const template of listTemplates()) deleteTemplate(template.id);
    const names = [
      "Teaching bar",
      "Teaching dose-response",
      "Teaching survival",
      "Teaching scatter",
      "Teaching residuals",
    ];
    const saved = c099SourceSpecs.map((spec, index) =>
      saveTemplate(names[index], spec),
    );
    expect(saved.map((template) => template.graphType)).toEqual([
      "bar",
      "scatter",
      "survival",
      "scatter",
      "scatter",
    ]);
    expect(saved[0].style.title.text).toBe("");
    const json = exportTemplates();
    expect(JSON.parse(json)).toHaveLength(5);
    for (const template of listTemplates()) deleteTemplate(template.id);
    expect(listTemplates()).toHaveLength(0);
    expect(importTemplates(json)).toEqual({ imported: 5, total: 5 });
    const library = listTemplates();
    expect(library.map((template) => template.name)).toEqual(names);

    const survivalResult = rResult("c099_survival");
    expect(survivalResult.curves).toHaveLength(2);
    expect(Number(survivalResult.logrank.p)).toBeGreaterThanOrEqual(0);
    const targets: GraphSpec[] = [
      {
        ...graphSpec("bar", null, [c099Fitted.id], c099Group.id),
        linkedResultId: "target-bar-result",
        style: {
          ...createDefaultGraphStyle(),
          title: { show: true, text: "Target bar title", subtitle: "keep" },
        },
      },
      {
        ...graphSpec("scatter", c099Fitted.id, [c099Dose.id]),
        linkedResultId: "target-dose-result",
        style: {
          ...createDefaultGraphStyle(),
          title: { show: true, text: "Target dose title", subtitle: "keep" },
        },
      },
      {
        ...createEmptyGraphSpec("survival"),
        timeColumnId: c099Time.id,
        statusColumnId: c099Status.id,
        groupColumnId: c099Group.id,
        survival: survivalResult,
        linkedResultId: "target-survival-result",
        style: {
          ...createDefaultGraphStyle(),
          title: { show: true, text: "Target survival title", subtitle: "keep" },
        },
      },
      {
        ...graphSpec("scatter", c099Response.id, [c099Dose.id]),
        linkedResultId: "target-scatter-result",
        style: {
          ...createDefaultGraphStyle(),
          title: { show: true, text: "Target scatter title", subtitle: "keep" },
        },
      },
      {
        ...graphSpec("scatter", c099Fitted.id, [c099Response.id]),
        linkedResultId: "target-residual-result",
        style: {
          ...createDefaultGraphStyle(),
          title: { show: true, text: "Target residual title", subtitle: "keep" },
        },
      },
    ];
    const applied = targets.map((target, index) =>
      applyTemplate(target, library[index]),
    );
    const targetTitles = targets.map((target) => target.style?.title.text);
    applied.forEach((spec, index) => {
      expect(spec.graphType).toBe(saved[index].graphType);
      expect(spec.xColumnId).toBe(targets[index].xColumnId);
      expect(spec.yColumnIds).toEqual(targets[index].yColumnIds);
      expect(spec.timeColumnId).toBe(targets[index].timeColumnId);
      expect(spec.statusColumnId).toBe(targets[index].statusColumnId);
      expect(spec.groupColumnId).toBe(targets[index].groupColumnId);
      expect(spec.linkedResultId).toBe(targets[index].linkedResultId);
      expect(spec.survival).toBe(targets[index].survival);
      expect(spec.style?.title.text).toBe(targetTitles[index]);
      expect(spec.annotations).toEqual(saved[index].annotations);
    });
    expect(applied[0].style?.series.palette).toBe("classic");
    expect(applied[0].style?.series.markerSize).toBe(13);
    expect(applied[1].style?.xAxis.scale).toBe("log10");
    expect(applied[2].style?.series.lineWidth).toBe(4);
    expect(applied[4].style?.showPoints).toBe(true);

    // Every restyled graph runs through the real builder. The survival target
    // keeps its cached production payload; the others need no R payload.
    const project: Project = {
      ...projectWith(c099),
      sheets: [
        c099,
        ...applied.map((spec, index) => ({
          type: "Graph" as const,
          id: `c099-target-${index}`,
          title: targetTitles[index]!,
          tableId: c099.id,
          spec,
        })),
      ],
    };
    for (const graph of project.sheets.filter(
      (sheet): sheet is SheetGraph => sheet.type === "Graph",
    )) {
      const model = plot(graph.spec, c099, project);
      expect(model.data.length).toBeGreaterThan(0);
    }
    evidence.c099 = {
      templates: library.map((template) => ({
        name: template.name,
        graphType: template.graphType,
        annotations: template.annotations.length,
      })),
      bindingsPreserved: true,
      survivalPayloadPreserved: true,
      titlesPreserved: targetTitles,
      allFiveGraphsRendered: true,
    };
  });

  it("imports a second copy with unique names instead of duplicate ids", () => {
    const original = JSON.parse(exportTemplates()) as Record<string, unknown>[];
    const copy = original.map((entry, index) => ({
      ...entry,
      id: `imported-copy-${index}`,
    }));
    const before = listTemplates().length;
    const result = importTemplates(JSON.stringify(copy));
    expect(result.imported).toBe(5);
    expect(result.total).toBe(before + 5);
    const names = listTemplates().map((template) => template.name);
    for (const name of [
      "Teaching bar",
      "Teaching dose-response",
      "Teaching survival",
      "Teaching scatter",
      "Teaching residuals",
    ]) {
      expect(names).toContain(`${name} (2)`);
    }
  });
});

describe("C100 blinded analysis round", () => {
  it("runs the real ANOVA while blinded and binds by column id", () => {
    const result = rResult("c100_blinded_anova");
    expect(Number(result.p)).toBeLessThan(1e-8);
    expect((result.groupStats as RResult[]).map((row) => row.name)).toEqual(
      c100BlindedNames,
    );
    const resultSheetValue = resultSheet(
      "c100-blinded-result",
      "C100 blinded ANOVA",
      "anovaOne",
      c100.id,
      {},
      result,
    );
    const graph: SheetGraph = {
      type: "Graph",
      id: "c100-blinded-graph",
      title: "C100 blinded graph",
      tableId: c100.id,
      spec: {
        ...graphSpec("bar", null, c100BlindedIds),
        linkedResultId: resultSheetValue.id,
        style: {
          ...createDefaultGraphStyle(),
          errorBars: { source: "results", mode: "ci95" },
          significance: { show: true, showNs: false },
        },
      },
    };
    const project: Project = {
      ...projectWith(c100),
      sheets: [c100, resultSheetValue, graph],
    };
    const model = plot(graph.spec, c100, project);
    expect(model.data).toHaveLength(3);
    expect((model.layout.shapes ?? []).length).toBeGreaterThan(0);
    evidence.c100 = {
      blindedP: Number(result.p),
      blindedBrackets: (model.layout.shapes ?? []).length,
      columnIds: c100BlindedIds,
    };
  });

  it("reveals labels by reducer rename; dependent result goes stale and refreshes", () => {
    expect(c100Renamed.columns.map((entry) => entry.title)).toEqual([
      "Subject",
      ...c100RevealedNames,
    ]);
    const oldResult = rResult("c100_blinded_anova");
    const bindRequest = analysisRequest(
      "c100_bind_for_rename",
      "anovaOne",
      c100,
      { many: c100BlindedIds },
      { pAdj: "tukey" },
    );
    const oldResultSheet = resultSheet(
      "c100-blinded-result",
      "C100 blinded ANOVA",
      bindRequest.method,
      c100.id,
      bindRequest.params,
      oldResult,
    );
    // Bind the result to its source columns the same way the app does at
    // creation, then rename the columns underneath it.
    const source = inferAnalysisSource(oldResultSheet, c100);
    expect(source).not.toBeNull();
    const boundResultSheet: SheetResults = {
      ...oldResultSheet,
      analysis: { ...oldResultSheet.analysis, source },
    };
    const oldGraph: SheetGraph = {
      type: "Graph",
      id: "c100-renamed-graph",
      title: "C100 revealed graph",
      tableId: c100.id,
      spec: {
        ...graphSpec("bar", null, c100BlindedIds),
        linkedResultId: oldResultSheet.id,
        style: {
          ...createDefaultGraphStyle(),
          errorBars: { source: "results", mode: "ci95" },
          significance: { show: true, showNs: false },
        },
      },
    };
    const beforeRename: Project = {
      ...projectWith(c100),
      sheets: [c100, boundResultSheet, oldGraph],
    };
    let renamedProject = beforeRename;
    for (let index = 0; index < c100BlindedIds.length; index += 1) {
      renamedProject = projectReducer(renamedProject, {
        type: "data/setColumnTitle",
        sheetId: c100.id,
        columnId: c100BlindedIds[index],
        title: c100RevealedNames[index],
      });
    }
    const renamedTable = sheetOf(renamedProject, c100.id);
    const staleResult = renamedProject.sheets.find(
      (sheet): sheet is SheetResults =>
        sheet.type === "Results" && sheet.id === oldResultSheet.id,
    );
    expect(staleResult).toBeDefined();
    if (staleResult === undefined) throw new Error("missing stale result");

    // The rename is a lineage change: the stored source hash no longer
    // matches, and the app's normal dependent-stale machinery picks it up.
    expect(staleResult.analysis.source?.dataHash).toBe(dataSheetHash(c100));
    expect(dataSheetHash(renamedTable)).not.toBe(
      staleResult.analysis.source?.dataHash,
    );
    const changed = changedDataSheetIds(beforeRename, renamedProject);
    expect(changed).toEqual([c100.id]);
    const marked = markDependentsStale(renamedProject, changed, {});
    expect(marked.staleIds).toEqual([oldResultSheet.id]);
    expect(marked.runtime[oldResultSheet.id]).toMatchObject({
      stale: true,
      revision: 1,
      error: null,
    });

    // Until the recompute lands, the graph uses the revealed tick labels but
    // the stored result still has blinded labels, so no bracket can match.
    const renamedModel = plot(oldGraph.spec, renamedTable, renamedProject);
    expect(renamedModel.data).toHaveLength(3);
    const tickText = (renamedModel.layout.xaxis as RResult).ticktext;
    expect(tickText).toEqual(c100RevealedNames);
    expect((oldResult.groupStats as RResult[]).map((row) => row.name)).toEqual(
      c100BlindedNames,
    );
    expect(renamedModel.layout.shapes ?? []).toHaveLength(0);

    // Recompute through the real refresh path: the request is rebuilt from
    // the id-based source selection and the current titles.
    const refresh = buildRefreshRequest(staleResult, renamedTable);
    expect(
      ((refresh.params as RResult).groups as RResult[]).map((row) => row.name),
    ).toEqual(c100RevealedNames);
    const refreshed = rResult("c100_revealed_anova");
    expect((refreshed.groupStats as RResult[]).map((row) => row.name)).toEqual(
      c100RevealedNames,
    );
    expectRel(Number(refreshed.p), Number(oldResult.p), 1e-10);

    const refreshedProject = projectReducer(renamedProject, {
      type: "results/applyOutput",
      sheetId: oldResultSheet.id,
      output: refreshed,
      params: refresh.params,
      source: refresh.source,
    });
    const refreshedSheet = refreshedProject.sheets.find(
      (sheet): sheet is SheetResults =>
        sheet.type === "Results" && sheet.id === oldResultSheet.id,
    );
    expect(refreshedSheet).toBeDefined();
    if (refreshedSheet === undefined) {
      throw new Error("missing refreshed result");
    }
    expect(
      ((refreshedSheet.output as RResult).groupStats as RResult[]).map(
        (row) => row.name,
      ),
    ).toEqual(c100RevealedNames);
    expect(refreshedSheet.analysis.source?.dataHash).toBe(
      dataSheetHash(renamedTable),
    );

    const refreshedModel = plot(
      oldGraph.spec,
      renamedTable,
      refreshedProject,
    );
    expect((refreshedModel.layout.shapes ?? []).length).toBeGreaterThan(0);
    (evidence.c100 as Record<string, unknown>).rename = {
      titles: renamedTable.columns.map((entry) => entry.title),
      storedResultLabels: (
        (refreshedSheet.output as RResult).groupStats as RResult[]
      ).map((row) => row.name),
      staleAfterRename: marked.staleIds,
      bracketsBeforeRefresh: (renamedModel.layout.shapes ?? []).length,
      refreshedBrackets: (refreshedModel.layout.shapes ?? []).length,
      conclusion:
        "Rename marks the dependent result stale; recompute refreshes stored labels and restores brackets",
    };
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