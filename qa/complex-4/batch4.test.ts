/**
 * Overnight QA campaign — batch 4: workflows C035-C042 (dose-response &
 * pharmacology), from qa/approaches_complex.txt.
 *
 * Real path exercised throughout:
 *   CSV fixture -> parseDelimitedText/buildDataSheet (real import)
 *   -> projectReducer derived columns (native log10 plus explicit no-op probes)
 *   -> buildAnalysisRequest / buildCustomFitParams (real request builders)
 *   -> r/darkn.R over the stdio protocol (real R dispatch)
 *   -> buildPlotModel (real graphs.ts: SEM, overlays, log axes, annotations,
 *      significance brackets) and ResultsView rendering.
 *
 * Unsupported spreadsheet operations (blank subtraction, vehicle division,
 * arbitrary ratios/formulas) are materialized by the QA harness as ordinary
 * computed columns and are explicitly identified as manual workarounds.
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
} from "../../src/lib/analysis";
import {
  buildPlotModel,
  createDefaultGraphStyle,
  parsePairwiseComparisons,
  withYError,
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
  type SheetGraph,
  type SheetResults,
} from "../../src/lib/model";
import { parseRegressionDiagnostics } from "../../src/lib/rresults";
import { ResultsView } from "../../src/components/ResultsView";
import { projectReducer } from "../../src/state/projectReducer";
import type { ColumnTransform } from "../../src/lib/transforms";

const REPO_ROOT = join(__dirname, "..", "..");
const FIXTURES = join(REPO_ROOT, "qa", "complex-4", "fixtures");
const OUT_DIR = join(REPO_ROOT, "qa", "complex-4", "out");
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
    id: "qa-complex-4",
    name: "QA complex 4",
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

function log10Floor(dose: number[]): number[] {
  const positive = dose.filter((value) => value > 0);
  const floor = Math.min(...positive.map((value) => Math.log10(value))) - 1;
  return dose.map((value) => (value > 0 ? Math.log10(value) : floor));
}

function flatten(x: number[], columns: number[][]): { x: number[]; y: number[] } {
  return {
    x: columns.flatMap(() => [...x]),
    y: columns.flat(),
  };
}

function replicateTable(
  title: string,
  xTitle: string,
  yTitle: string,
  flat: { x: number[]; y: number[] },
): SheetData {
  return makeTable(title, [
    { title: xTitle, kind: "x", values: flat.x },
    { title: yTitle, kind: "y", values: flat.y },
  ]);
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

function nlregRequest(
  key: string,
  table: SheetData,
  model: AnalysisOptions["nlregModelExtended"],
): RRequest {
  return analysisRequest(
    key,
    "nlreg",
    table,
    { primary: table.columns[0].id, secondary: table.columns[1].id },
    { nlregModelExtended: model },
  );
}

function linregRequest(key: string, table: SheetData): RRequest {
  return analysisRequest(key, "linreg", table, {
    primary: table.columns[0].id,
    secondary: table.columns[1].id,
  });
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

function traceY(model: PlotModel, index: number): number[] {
  const data = trace(model, index) as Plotly.PlotData;
  return (data.y as number[]).filter((value) => typeof value === "number");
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

function scalar(result: RResult, field: string): number {
  return Number(result[field]);
}

function ic50(result: RResult): Estimate {
  const xmid = estimate(result, "xmid");
  return {
    estimate: 10 ** xmid.estimate,
    se: xmid.se,
    ciLow: 10 ** xmid.ciLow,
    ciHigh: 10 ** xmid.ciHigh,
  };
}

function hillFromScal(result: RResult): Estimate {
  const scal = estimate(result, "scal");
  const transform = (value: number) => 1 / (Math.LN10 * value);
  return {
    estimate: transform(scal.estimate),
    se: scal.se / (Math.LN10 * scal.estimate ** 2),
    ciLow: transform(scal.ciHigh),
    ciHigh: transform(scal.ciLow),
  };
}

function intervalsOverlap(a: Estimate, b: Estimate): boolean {
  return Math.max(a.ciLow, b.ciLow) <= Math.min(a.ciHigh, b.ciHigh);
}

function unsupportedTransform(project: Project, sheetId: string, columnId: string) {
  const before = project;
  for (const transform of [
    "subtract",
    "divide",
    "multiply",
    "exp",
    "ratio",
    "percentOfVehicle",
  ]) {
    const after = projectReducer(project, {
      type: "column/addDerived",
      sheetId,
      columnId,
      transform: transform as ColumnTransform,
    });
    expect(after, `${transform} must be unsupported`).toBe(before);
  }
}

/* ------------------------------------------------------------------ */
/* fixtures and manually materialized normalization columns            */
/* ------------------------------------------------------------------ */

const c035Raw = importCsv("c035_cytotoxicity_raw.csv", "C035 cytotoxicity raw");
const c035Blank = importCsv("c035_blank_wells.csv", "C035 blanks");
const c035Dose = numbers(column(c035Raw, "Dose_uM"));
const c035BlankMean = Array.from({ length: 8 }, (_, rep) =>
  mean(
    [1, 2, 3, 4].map((blank) =>
      Number(column(c035Blank, `Blank_${blank}`).values[rep]),
    ),
  ),
);
const c035NormReps = Array.from({ length: 8 }, (_, rep) => {
  const raw = numbers(column(c035Raw, `Raw_rep${rep + 1}`));
  const corrected = raw.map((value) => value - c035BlankMean[rep]);
  const vehicle = corrected[0];
  return corrected.map((value) => (value / vehicle) * 100);
});
let c035Project = projectWith(c035Raw);
const c035NormIds: string[] = [];
c035NormReps.forEach((values, index) => {
  const added = appendComputedColumn(
    c035Project,
    c035Raw.id,
    `Viability_norm_rep${index + 1} (manual)`,
    values,
  );
  c035Project = added.project;
  c035NormIds.push(added.columnId);
});
const c035Flat = flatten(c035Dose, c035NormReps);
const c035Table = replicateTable(
  "C035 normalized long",
  "Dose_uM",
  "Viability_pct",
  c035Flat,
);
const c035LogX = log10Floor(c035Flat.x);

const c036: Record<"a" | "b", SheetData> = {
  a: importCsv("c036_compound_a.csv", "C036 compound A"),
  b: importCsv("c036_compound_b.csv", "C036 compound B"),
};
const c036ExperimentFlat: Record<"a" | "b", { x: number[]; y: number[] }[]> = {
  a: [],
  b: [],
};
const c036AllFlat: Record<"a" | "b", { x: number[]; y: number[] }> = {
  a: { x: [], y: [] },
  b: { x: [], y: [] },
};
for (const compound of ["a", "b"] as const) {
  for (let experiment = 1; experiment <= 5; experiment += 1) {
    const rows = column(c036[compound], "Experiment").values
      .map((value, index) => ({ value, index }))
      .filter((entry) => entry.value === experiment)
      .map((entry) => entry.index);
    const dose = rows.map((row) => Number(column(c036[compound], "Dose_uM").values[row]));
    const reps = ["Rep1", "Rep2", "Rep3"].map((title) =>
      rows.map((row) => Number(column(c036[compound], title).values[row])),
    );
    const flat = flatten(dose, reps);
    c036ExperimentFlat[compound].push(flat);
    c036AllFlat[compound].x.push(...flat.x);
    c036AllFlat[compound].y.push(...flat.y);
  }
}

const c037 = importCsv("c037_agonists.csv", "C037 full/partial agonists");
const c037Dose = numbers(column(c037, "Dose_uM"));
const c037FullReps = [1, 2, 3, 4].map((rep) =>
  numbers(column(c037, `Full_rep${rep}`)),
);
const c037PartialReps = [1, 2, 3, 4].map((rep) =>
  numbers(column(c037, `Partial_rep${rep}`)),
);
const c037FullFlat = flatten(c037Dose, c037FullReps);
const c037PartialFlat = flatten(c037Dose, c037PartialReps);

const c038 = importCsv("c038_hormesis.csv", "C038 hormesis");
const c038Dose = numbers(column(c038, "Dose_mgkg"));
const c038Flat = flatten(
  c038Dose,
  [1, 2, 3, 4].map((rep) => numbers(column(c038, `Response_rep${rep}`))),
);
const c038Table = replicateTable(
  "C038 hormesis long",
  "Dose_mgkg",
  "Response",
  c038Flat,
);

const c039Raw = importCsv("c039_mtt_raw.csv", "C039 MTT raw");
const c039Blank = importCsv("c039_mtt_blanks.csv", "C039 MTT blanks");
const c039Dose = numbers(column(c039Raw, "Dose_uM"));
const c039BlankMean = Array.from({ length: 6 }, (_, rep) =>
  mean(
    [1, 2, 3].map((blank) =>
      Number(column(c039Blank, `Blank_${blank}`).values[rep]),
    ),
  ),
);
const c039NormReps = Array.from({ length: 6 }, (_, rep) => {
  const raw = numbers(column(c039Raw, `Raw_rep${rep + 1}`));
  const corrected = raw.map((value) => value - c039BlankMean[rep]);
  return corrected.map((value) => (value / corrected[0]) * 100);
});
let c039Project = projectWith(c039Raw);
const c039NormIds: string[] = [];
c039NormReps.forEach((values, index) => {
  const added = appendComputedColumn(
    c039Project,
    c039Raw.id,
    `MTT_viability_rep${index + 1} (manual)`,
    values,
  );
  c039Project = added.project;
  c039NormIds.push(added.columnId);
});
const c039Flat = flatten(c039Dose, c039NormReps);
const c039Table = replicateTable(
  "C039 normalized long",
  "Dose_uM",
  "Viability_pct",
  c039Flat,
);

const c040Single: Record<"a" | "b", SheetData> = {
  a: importCsv("c040_single_a.csv", "C040 single A"),
  b: importCsv("c040_single_b.csv", "C040 single B"),
};
const c040Dose = numbers(column(c040Single.a, "Dose_uM"));
const c040SingleFlat = {
  a: flatten(
    c040Dose,
    [1, 2, 3, 4].map((rep) => numbers(column(c040Single.a, `Rep${rep}`))),
  ),
  b: flatten(
    c040Dose,
    [1, 2, 3, 4].map((rep) => numbers(column(c040Single.b, `Rep${rep}`))),
  ),
};
const c040Combo = importCsv("c040_combination.csv", "C040 combination");
const c040Levels = numbers(column(c040Combo, "Combo_level"));
const c040D1 = numbers(column(c040Combo, "DrugA_uM"));
const c040D2 = numbers(column(c040Combo, "DrugB_uM"));
const c040ComboReps = [1, 2, 3, 4].map((rep) =>
  numbers(column(c040Combo, `Viability_rep${rep}`)),
);
const c040MeanViability = c040Levels.map((_, row) =>
  mean(c040ComboReps.map((rep) => rep[row])),
);

const c041Raw = importCsv("c041_time_kill_cfu.csv", "C041 time-kill CFU");
const c041Time = numbers(column(c041Raw, "Time_h"));
let c041Project = projectWith(c041Raw);
const c041LogIds: string[] = [];
const c041LogColumns: number[][] = [];
for (let index = 1; index < c041Raw.columns.length; index += 1) {
  const rawColumn = c041Raw.columns[index];
  c041Project = projectReducer(c041Project, {
    type: "column/addDerived",
    sheetId: c041Raw.id,
    columnId: rawColumn.id,
    transform: "log10",
  });
  const withDerived = sheetOf(c041Project, c041Raw.id);
  const derived = withDerived.columns[withDerived.columns.length - 1];
  c041LogIds.push(derived.id);
  c041LogColumns.push(numbers(derived));
}
const c041DerivedSheet = sheetOf(c041Project, c041Raw.id);
const c041GroupNames = ["Control", "DrugA", "DrugB", "DrugC"];

const c042 = importCsv("c042_therapeutic_index.csv", "C042 therapeutic index");
const c042Dose = numbers(column(c042, "Dose_mgkg"));
const c042EfficacyReps = [1, 2, 3, 4].map((rep) =>
  numbers(column(c042, `Efficacy_rep${rep}`)),
);
const c042ToxicityReps = [1, 2, 3, 4].map((rep) =>
  numbers(column(c042, `Toxicity_rep${rep}`)),
);
const c042EfficacyFlat = flatten(c042Dose, c042EfficacyReps);
const c042ToxicityFlat = flatten(c042Dose, c042ToxicityReps);

/* ------------------------------------------------------------------ */
/* stage 1 requests                                                    */
/* ------------------------------------------------------------------ */

const staticRequests: RRequest[] = [
  nlregRequest("c035_fit", c035Table, "fourPL"),
  {
    key: "c035_custom",
    method: "customFit",
    params: buildCustomFitParams(
      c035LogX,
      c035Flat.y,
      "Bottom + (Top-Bottom)/(1+10^((x-logIC50)*Hill))",
      { Bottom: 0, Top: 100, logIC50: Math.log10(0.28), Hill: 1 },
      95,
    ),
  },
];

for (const compound of ["a", "b"] as const) {
  c036ExperimentFlat[compound].forEach((flat, index) => {
    staticRequests.push(
      nlregRequest(
        `c036${compound}_e${index + 1}`,
        replicateTable(
          `C036 ${compound} experiment ${index + 1}`,
          "Dose_uM",
          "Viability",
          flat,
        ),
        "fourPL",
      ),
    );
  });
  staticRequests.push(
    nlregRequest(
      `c036${compound}_all`,
      replicateTable(
        `C036 ${compound} pooled`,
        "Dose_uM",
        "Viability",
        c036AllFlat[compound],
      ),
      "fourPL",
    ),
  );
}

staticRequests.push(
  nlregRequest(
    "c037_full",
    replicateTable("C037 full agonist", "Dose_uM", "Response", c037FullFlat),
    "fourPL",
  ),
  nlregRequest(
    "c037_partial",
    replicateTable(
      "C037 partial agonist",
      "Dose_uM",
      "Response",
      c037PartialFlat,
    ),
    "fourPL",
  ),
  nlregRequest("c038_fit", c038Table, "gaussian"),
  nlregRequest("c039_fit", c039Table, "fourPL"),
  nlregRequest(
    "c040_single_a",
    replicateTable("C040 single A long", "Dose_uM", "Viability", c040SingleFlat.a),
    "fourPL",
  ),
  nlregRequest(
    "c040_single_b",
    replicateTable("C040 single B long", "Dose_uM", "Viability", c040SingleFlat.b),
    "fourPL",
  ),
  nlregRequest(
    "c042_efficacy",
    replicateTable(
      "C042 efficacy long",
      "Dose_mgkg",
      "Efficacy",
      c042EfficacyFlat,
    ),
    "fourPL",
  ),
  nlregRequest(
    "c042_toxicity",
    replicateTable(
      "C042 toxicity long",
      "Dose_mgkg",
      "Toxicity",
      c042ToxicityFlat,
    ),
    "fourPL",
  ),
);

c041LogIds.forEach((columnId, index) => {
  const table: SheetData = {
    ...c041DerivedSheet,
    columns: [c041DerivedSheet.columns[0], c041DerivedSheet.columns.find((entry) => entry.id === columnId)!],
  };
  staticRequests.push(linregRequest(`c041_${c041GroupNames[Math.floor(index / 4)]}_rep${(index % 4) + 1}`, table));
});

/* ------------------------------------------------------------------ */
/* run R and derive stage 2                                            */
/* ------------------------------------------------------------------ */

let stage1 = new Map<string, RResult>();
let stage2 = new Map<string, RResult>();
const summary: Record<string, unknown> = {};

beforeAll(() => {
  stage1 = runR(staticRequests);

  const logIc50A = [1, 2, 3, 4, 5].map(
    (index) => estimate(stage1.get(`c036a_e${index}`)!, "xmid").estimate,
  );
  const logIc50B = [1, 2, 3, 4, 5].map(
    (index) => estimate(stage1.get(`c036b_e${index}`)!, "xmid").estimate,
  );
  const logIc50Table = makeTable("C036 replicated logIC50", [
    { title: "Compound_A_log10_IC50", kind: "y", values: logIc50A },
    { title: "Compound_B_log10_IC50", kind: "y", values: logIc50B },
  ]);

  const slopeValues: Record<string, number[]> = {};
  c041GroupNames.forEach((group) => {
    slopeValues[group] = [0, 1, 2, 3].map((rep) => {
      const result = stage1.get(`c041_${group}_rep${rep + 1}`)!;
      return scalar(result, "slope");
    });
  });
  const slopeTable = makeTable("C041 kill-rate slopes", [
    ...c041GroupNames.map((group) => ({
      title: group,
      kind: "y" as const,
      values: slopeValues[group],
    })),
  ]);

  stage2 = runR([
    analysisRequest("c036_ttest", "ttestUnpaired", logIc50Table, {
      primary: logIc50Table.columns[0].id,
      secondary: logIc50Table.columns[1].id,
    }, { welch: true }),
    analysisRequest("c041_anova", "anovaOne", slopeTable, {
      many: slopeTable.columns.map((entry) => entry.id),
    }),
  ]);

  summary.c036LogIc50 = {
    a: logIc50A,
    b: logIc50B,
    ttest: stage2.get("c036_ttest"),
  };
  summary.c041Slopes = {
    values: slopeValues,
    anova: stage2.get("c041_anova"),
  };
}, 600_000);

afterAll(() => {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    join(OUT_DIR, "summary.json"),
    JSON.stringify(summary, null, 2),
    "utf8",
  );
});

/* ------------------------------------------------------------------ */
/* C035 — cytotoxicity IC50                                            */
/* ------------------------------------------------------------------ */

describe("C035 cytotoxicity IC50", () => {
  it("blank-corrects and vehicle-normalizes all 80 wells via manual computed columns", () => {
    expect(c035Raw.columns).toHaveLength(9);
    expect(c035Blank.columns).toHaveLength(5);
    expect(c035Dose).toHaveLength(10);
    expect(c035Flat.x).toHaveLength(80);
    for (const values of c035NormReps) {
      expect(values[0]).toBeCloseTo(100, 10);
      expect(values[9]).toBeLessThan(15);
    }
    const derived = sheetOf(c035Project, c035Raw.id);
    expect(derived.columns.filter((entry) => entry.title.includes("manual"))).toHaveLength(8);
    expect(Number(column(derived, "Viability_norm_rep1 (manual)").values[0])).toBeCloseTo(100, 10);
  });

  it("probes the absent blank/vehicle formula transforms", () => {
    unsupportedTransform(
      projectWith(c035Raw),
      c035Raw.id,
      column(c035Raw, "Raw_rep1").id,
    );
    // The only directly relevant native transform is log10/ln; subtraction,
    // division and the rest of the chain currently require a spreadsheet.
    let project = projectWith(c035Raw);
    project = projectReducer(project, {
      type: "column/addDerived",
      sheetId: c035Raw.id,
      columnId: column(c035Raw, "Dose_uM").id,
      transform: "log10",
    });
    const withLog = sheetOf(project, c035Raw.id);
    expect(withLog.columns[withLog.columns.length - 1].title).toBe("Dose_uM (log10)");
  });

  it("recovers IC50 and Hill with transformed profile-CI bounds", () => {
    const fit = stage1.get("c035_fit")!;
    const top = estimate(fit, "A");
    const bottom = estimate(fit, "B");
    const mid = estimate(fit, "xmid");
    const ic = ic50(fit);
    const hill = hillFromScal(fit);
    expect(top.estimate).toBeCloseTo(100.0213, 3);
    expect(bottom.estimate).toBeCloseTo(4.899616, 3);
    expect(mid.estimate).toBeCloseTo(-0.5561121, 5);
    expect(ic.estimate).toBeCloseTo(0.2778996, 5);
    expect(ic.ciLow).toBeCloseTo(0.2692508, 5);
    expect(ic.ciHigh).toBeCloseTo(0.2868562, 5);
    expect(hill.estimate).toBeCloseTo(1.181296, 5);
    expect(hill.ciLow).toBeCloseTo(1.141845, 5);
    expect(hill.ciHigh).toBeCloseTo(1.222438, 5);
    expect(scalar(fit, "r2")).toBeGreaterThan(0.998);
    expect(fit.converged).toBe(true);
    expect(String(fit.note)).toContain("log10(dose)");
    expect(parseRegressionDiagnostics(fit.diagnostics)!.fitted).toHaveLength(80);
    summary.c035 = { top, bottom, xmid: mid, ic50: ic, hill, r2: fit.r2 };
  });

  it("can reproduce the same curve with a manually authored log-dose 4PL equation", () => {
    const fit = stage1.get("c035_fit")!;
    const custom = stage1.get("c035_custom")!;
    expect(customEquationParameterNames(
      "Bottom + (Top-Bottom)/(1+10^((x-logIC50)*Hill))",
    )).toEqual(["Bottom", "Top", "logIC50", "Hill"]);
    expect(estimate(custom, "Top").estimate).toBeCloseTo(estimate(fit, "A").estimate, 4);
    expect(estimate(custom, "Bottom").estimate).toBeCloseTo(estimate(fit, "B").estimate, 4);
    expect(estimate(custom, "logIC50").estimate).toBeCloseTo(estimate(fit, "xmid").estimate, 4);
    expect(estimate(custom, "Hill").estimate).toBeCloseTo(hillFromScal(fit).estimate, 4);
    expect(estimate(custom, "Hill").ciLow).toBeCloseTo(hillFromScal(fit).ciLow, 4);
    expect(estimate(custom, "Hill").ciHigh).toBeCloseTo(hillFromScal(fit).ciHigh, 4);
    summary.c035Custom = {
      top: estimate(custom, "Top"),
      bottom: estimate(custom, "Bottom"),
      logIC50: estimate(custom, "logIC50"),
      hill: estimate(custom, "Hill"),
    };
  });

  it("renders xmid/scal but no IC50, Hill or exponentiated CI in ResultsView", () => {
    const fit = stage1.get("c035_fit")!;
    const result = resultSheet(
      "c035-result",
      "C035 4PL",
      "nlreg",
      c035Table.id,
      { x: c035Flat.x, y: c035Flat.y, model: "fourPL", ciWidth: 95 },
      fit,
    );
    const html = renderResult(result, projectWith(c035Table));
    expect(html).toContain("Parameters");
    expect(html).toContain("xmid");
    expect(html).toContain("scal");
    expect(html).toContain("CI low");
    expect(html).toContain("CI high");
    expect(html).not.toContain("IC50");
    expect(html).not.toContain("Hill");
    expect(html).not.toContain(">EC50<");
    summary.c035ResultsView = {
      showsInternalNames: true,
      showsIc50Alias: false,
      showsHillAlias: false,
    };
  });

  it("builds SEM bars and an observed-plus-fit log-dose graph", () => {
    let semSpec = graphSpec(c035Raw.columns[0].id, c035NormIds, "scatter");
    semSpec = withYError(semSpec, "sem");
    const sem = plot(semSpec, sheetOf(c035Project, c035Raw.id), c035Project);
    expect(sem.data).toHaveLength(1);
    expect((trace(sem, 0) as Plotly.PlotData).error_y?.array).toHaveLength(10);

    const fit = stage1.get("c035_fit")!;
    const top = estimate(fit, "A").estimate;
    const bottom = estimate(fit, "B").estimate;
    const xmid = estimate(fit, "xmid").estimate;
    const scal = estimate(fit, "scal").estimate;
    const grid = Array.from({ length: 140 }, (_, index) =>
      0.003 * Math.pow(30 / 0.003, index / 139),
    );
    const lx = log10Floor(grid);
    const fitted = lx.map(
      (x) => top + (bottom - top) / (1 + Math.exp((xmid - x) / scal)),
    );
    const allX = [...c035Flat.x, ...grid];
    const overlay = makeTable("C035 overlay", [
      { title: "Dose_uM", kind: "x", values: allX },
      {
        title: "Observed viability",
        kind: "y",
        values: [
          ...c035Flat.y,
          ...Array(grid.length).fill(null),
        ],
      },
      {
        title: "4PL fit",
        kind: "y",
        values: [
          ...Array(c035Flat.y.length).fill(null),
          ...fitted,
        ],
      },
    ]);
    const style = createDefaultGraphStyle();
    style.xAxis.scale = "log10";
    const model = plot(
      { ...graphSpec(overlay.columns[0].id, [overlay.columns[1].id, overlay.columns[2].id], "line"), style },
      overlay,
    );
    expect(model.data).toHaveLength(2);
    expect(model.layout.xaxis?.type).toBe("log");
    expect(traceY(model, 0)).toHaveLength(80);
    expect(traceY(model, 1)).toHaveLength(140);
    expect((trace(model, 0) as Plotly.PlotData).mode).toBe(
      (trace(model, 1) as Plotly.PlotData).mode,
    );
    summary.c035Graph = {
      semPoints: (trace(sem, 0) as Plotly.PlotData).error_y?.array?.length,
      logAxis: model.layout.xaxis?.type,
      sharedSeriesMode: (trace(model, 0) as Plotly.PlotData).mode,
    };
  });
});

/* ------------------------------------------------------------------ */
/* C036 — two-compound comparison                                      */
/* ------------------------------------------------------------------ */

function c036Ic50(compound: "a" | "b"): Estimate[] {
  return [1, 2, 3, 4, 5].map((index) =>
    ic50(stage1.get(`c036${compound}_e${index}`)!),
  );
}

describe("C036 two-compound comparison", () => {
  it("fits five independent experiments per compound", () => {
    expect(c036.a.columns.map((entry) => entry.title)).toEqual([
      "Experiment",
      "Dose_uM",
      "Rep1",
      "Rep2",
      "Rep3",
    ]);
    expect(c036ExperimentFlat.a).toHaveLength(5);
    expect(c036AllFlat.a.x).toHaveLength(150);
    for (const compound of ["a", "b"] as const) {
      for (let index = 0; index < 5; index += 1) {
        const fit = stage1.get(`c036${compound}_e${index + 1}`)!;
        expect(fit.converged).toBe(true);
        expect(estimate(fit, "A").estimate).toBeGreaterThan(97);
        expect(estimate(fit, "B").estimate).toBeLessThan(7);
        expect(scalar(fit, "r2")).toBeGreaterThan(0.998);
      }
    }
  });

  it("shows that CI overlap is not a substitute for the replicated logIC50 t-test", () => {
    const a = c036Ic50("a");
    const b = c036Ic50("b");
    let overlappingPairs = 0;
    for (const left of a) {
      for (const right of b) {
        if (intervalsOverlap(left, right)) overlappingPairs += 1;
      }
    }
    expect(overlappingPairs).toBe(15);
    const pooledA = ic50(stage1.get("c036a_all")!);
    const pooledB = ic50(stage1.get("c036b_all")!);
    expect(intervalsOverlap(pooledA, pooledB)).toBe(false);

    const test = stage2.get("c036_ttest")!;
    expect(scalar(test, "p")).toBeLessThan(0.01);
    expect(scalar(test, "meanDiff")).toBeLessThan(0);
    expect(scalar(test, "ciLow")).toBeLessThan(0);
    expect(scalar(test, "ciHigh")).toBeLessThan(0);
    const foldRatio = 10 ** scalar(test, "meanDiff");
    expect(foldRatio).toBeGreaterThan(0.85);
    expect(foldRatio).toBeLessThan(1);
    summary.c036 = {
      compoundA: a,
      compoundB: b,
      pooledA,
      pooledB,
      overlappingPairs,
      ttest: test,
      geometricMeanRatioAoverB: foldRatio,
    };
  });

  it("uses the fitted xmid values as replicated log10 IC50 observations", () => {
    const expectedA = c036Ic50("a").map((entry) => Math.log10(entry.estimate));
    const expectedB = c036Ic50("b").map((entry) => Math.log10(entry.estimate));
    expect(expectedA[0]).toBeCloseTo(-0.46761, 5);
    expect(expectedB[4]).toBeCloseTo(-0.4460061, 5);
    expect(sd(expectedA)).toBeLessThan(0.02);
    expect(sd(expectedB)).toBeLessThan(0.02);
    const table = makeTable("C036 expected log IC50", [
      { title: "A", kind: "y", values: expectedA },
      { title: "B", kind: "y", values: expectedB },
    ]);
    expect(table.columns[0].values).toHaveLength(5);
  });

  it("draws both compounds and their fits on a log-dose axis", () => {
    const fitA = stage1.get("c036a_all")!;
    const fitB = stage1.get("c036b_all")!;
    const curve = (fit: RResult, dose: number[]) => {
      const a = estimate(fit, "A").estimate;
      const b = estimate(fit, "B").estimate;
      const xmid = estimate(fit, "xmid").estimate;
      const scal = estimate(fit, "scal").estimate;
      return log10Floor(dose).map(
        (x) => a + (b - a) / (1 + Math.exp((xmid - x) / scal)),
      );
    };
    const grid = Array.from({ length: 100 }, (_, index) =>
      0.003 * Math.pow(30 / 0.003, index / 99),
    );
    const nA = c036AllFlat.a.x.length;
    const nB = c036AllFlat.b.x.length;
    const ng = grid.length;
    const x = [...c036AllFlat.a.x, ...c036AllFlat.b.x, ...grid, ...grid];
    const table = makeTable("C036 overlay", [
      { title: "Dose_uM", kind: "x", values: x },
      {
        title: "A observed",
        kind: "y",
        values: [...c036AllFlat.a.y, ...Array(nB + 2 * ng).fill(null)],
      },
      {
        title: "B observed",
        kind: "y",
        values: [...Array(nA).fill(null), ...c036AllFlat.b.y, ...Array(2 * ng).fill(null)],
      },
      {
        title: "A fit",
        kind: "y",
        values: [...Array(nA + nB).fill(null), ...curve(fitA, grid), ...Array(ng).fill(null)],
      },
      {
        title: "B fit",
        kind: "y",
        values: [...Array(nA + nB + ng).fill(null), ...curve(fitB, grid)],
      },
    ]);
    const style = createDefaultGraphStyle();
    style.xAxis.scale = "log10";
    const model = plot(
      {
        ...graphSpec(
          table.columns[0].id,
          table.columns.slice(1).map((entry) => entry.id),
          "line",
        ),
        style,
        annotations: [
          {
            kind: "text",
            x: 0.5,
            y: 55,
            text: `Welch p=${scalar(stage2.get("c036_ttest")!, "p").toExponential(2)}`,
            axis: "xy",
          },
        ],
      },
      table,
    );
    expect(model.data).toHaveLength(4);
    expect(model.layout.xaxis?.type).toBe("log");
    expect(model.layout.annotations?.length).toBeGreaterThanOrEqual(1);
    summary.c036Graph = { traces: model.data.length, logAxis: true };
  });
});

/* ------------------------------------------------------------------ */
/* C037 — full vs partial agonist                                      */
/* ------------------------------------------------------------------ */

describe("C037 full vs partial agonist", () => {
  it("identifies B as top/Emax only because both curves are increasing", () => {
    const full = stage1.get("c037_full")!;
    const partial = stage1.get("c037_partial")!;
    const fullTop = estimate(full, "B");
    const partialTop = estimate(partial, "B");
    expect(fullTop.estimate).toBeCloseTo(99.36777, 3);
    expect(fullTop.ciLow).toBeCloseTo(98.36834, 3);
    expect(fullTop.ciHigh).toBeCloseTo(100.3964, 3);
    expect(partialTop.estimate).toBeCloseTo(56.92039, 3);
    expect(partialTop.ciLow).toBeCloseTo(55.37699, 3);
    expect(partialTop.ciHigh).toBeCloseTo(58.66597, 3);
    expect(fullTop.ciLow).toBeGreaterThan(partialTop.ciHigh);
    expect(estimate(full, "A").estimate).toBeLessThan(10);
    expect(estimate(partial, "A").estimate).toBeLessThan(10);
    summary.c037 = {
      fullTop,
      partialTop,
      topDifference: fullTop.estimate - partialTop.estimate,
      topSeDifference: Math.hypot(fullTop.se, partialTop.se),
      decreasingCurveTopIsA: estimate(stage1.get("c035_fit")!, "A").estimate,
    };
  });

  it("renders generic A/B/xmid/scal rows rather than an Emax/top comparison", () => {
    for (const [key, title] of [
      ["c037_full", "C037 full"],
      ["c037_partial", "C037 partial"],
    ] as const) {
      const table = key === "c037_full" ? c037FullFlat : c037PartialFlat;
      const result = resultSheet(
        `${key}-result`,
        title,
        "nlreg",
        c037.id,
        { model: "fourPL", ciWidth: 95 },
        stage1.get(key)!,
      );
      const html = renderResult(result, projectWith(c037));
      expect(html).toContain("<td>B</td>");
      expect(html).toContain("CI low");
      expect(html).toContain("CI high");
      expect(html).not.toContain("Emax");
      expect(html).not.toContain("Top");
      expect(html).not.toContain(">EC50<");
      expect(table.x).toHaveLength(40);
    }
  });

  it("overlays full and partial curves with top labels", () => {
    const full = stage1.get("c037_full")!;
    const partial = stage1.get("c037_partial")!;
    const topFull = estimate(full, "B");
    const topPartial = estimate(partial, "B");
    const table = makeTable("C037 observed and fits", [
      { title: "Dose_uM", kind: "x", values: [...c037Dose, ...c037Dose] },
      {
        title: "Full agonist",
        kind: "y",
        values: [...c037FullReps[0], ...Array(c037Dose.length).fill(null)],
      },
      {
        title: "Partial agonist",
        kind: "y",
        values: [...Array(c037Dose.length).fill(null), ...c037PartialReps[0]],
      },
    ]);
    const style = createDefaultGraphStyle();
    style.xAxis.scale = "log10";
    const model = plot(
      {
        ...graphSpec(
          table.columns[0].id,
          [table.columns[1].id, table.columns[2].id],
          "scatter",
        ),
        style,
        annotations: [
          {
            kind: "text",
            x: 3,
            y: topFull.estimate,
            text: `Full top ${topFull.estimate.toFixed(1)}%`,
            axis: "xy",
          },
          {
            kind: "text",
            x: 3,
            y: topPartial.estimate,
            text: `Partial top ${topPartial.estimate.toFixed(1)}%`,
            axis: "xy",
          },
        ],
      },
      table,
    );
    expect(model.data).toHaveLength(2);
    expect(model.layout.xaxis?.type).toBe("log");
    expect(model.layout.annotations).toHaveLength(2);
    summary.c037Graph = { topFull: topFull.estimate, topPartial: topPartial.estimate };
  });
});

/* ------------------------------------------------------------------ */
/* C038 — hormetic bell                                                */
/* ------------------------------------------------------------------ */

describe("C038 hormetic bell-shaped response", () => {
  it("fits a Gaussian and reports the peak-dose CI", () => {
    const fit = stage1.get("c038_fit")!;
    const amplitude = estimate(fit, "A");
    const peak = estimate(fit, "mu");
    const width = estimate(fit, "sigma");
    expect(amplitude.estimate).toBeCloseTo(149.058, 2);
    expect(peak.estimate).toBeCloseTo(6.999852, 5);
    expect(peak.ciLow).toBeCloseTo(6.946995, 5);
    expect(peak.ciHigh).toBeCloseTo(7.053248, 5);
    expect(width.estimate).toBeCloseTo(4.030822, 5);
    expect(scalar(fit, "r2")).toBeGreaterThan(0.997);
    expect(c038Dose).toHaveLength(16);
    summary.c038 = { amplitude, peakDose: peak, width, r2: fit.r2 };
  });

  it("draws the bell curve with a peak-dose confidence band", () => {
    const fit = stage1.get("c038_fit")!;
    const amplitude = estimate(fit, "A").estimate;
    const peak = estimate(fit, "mu");
    const width = estimate(fit, "sigma").estimate;
    const grid = Array.from({ length: 180 }, (_, index) => 0.1 + (29.9 * index) / 179);
    const table = makeTable("C038 bell", [
      { title: "Dose_mgkg", kind: "x", values: grid },
      {
        title: "Gaussian fit",
        kind: "y",
        values: grid.map(
          (x) => amplitude * Math.exp(-((x - peak.estimate) ** 2) / (2 * width ** 2)),
        ),
      },
    ]);
    const model = plot(
      {
        ...graphSpec(table.columns[0].id, [table.columns[1].id], "line"),
        annotations: [
          {
            kind: "rect",
            x: peak.ciLow,
            y: 0,
            x2: peak.ciHigh,
            y2: 160,
            axis: "xy",
          },
          {
            kind: "line",
            x: peak.estimate,
            y: 0,
            x2: peak.estimate,
            y2: 160,
            axis: "xy",
          },
        ],
      },
      table,
    );
    expect(model.data).toHaveLength(1);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(2);
    summary.c038Graph = { peak: peak.estimate, ci: [peak.ciLow, peak.ciHigh] };
  });
});

/* ------------------------------------------------------------------ */
/* C039 — full MTT pipeline and paper figure set                       */
/* ------------------------------------------------------------------ */

describe("C039 MTT viability pipeline", () => {
  it("normalizes six replicates to paired vehicle and fits the 4PL", () => {
    expect(c039Raw.columns).toHaveLength(7);
    expect(c039Blank.columns).toHaveLength(4);
    for (const values of c039NormReps) {
      expect(values[0]).toBeCloseTo(100, 10);
      expect(values[9]).toBeLessThan(20);
    }
    const fit = stage1.get("c039_fit")!;
    const ic = ic50(fit);
    const hill = hillFromScal(fit);
    expect(estimate(fit, "A").estimate).toBeCloseTo(101.2298, 3);
    expect(estimate(fit, "B").estimate).toBeCloseTo(6.733599, 3);
    expect(ic.estimate).toBeCloseTo(0.4592577, 5);
    expect(ic.ciLow).toBeCloseTo(0.4340341, 5);
    expect(ic.ciHigh).toBeCloseTo(0.4862426, 5);
    expect(hill.estimate).toBeCloseTo(1.047692, 5);
    expect(hill.ciLow).toBeCloseTo(0.9946458, 5);
    expect(hill.ciHigh).toBeCloseTo(1.103734, 5);
    expect(scalar(fit, "r2")).toBeGreaterThan(0.997);
    summary.c039 = { ic50: ic, hill, top: estimate(fit, "A"), bottom: estimate(fit, "B") };
  });

  it("builds a four-panel paper figure and a residual diagnostic", () => {
    const derived = sheetOf(c039Project, c039Raw.id);
    let project = c039Project;

    let rawSem = graphSpec(c039Raw.columns[0].id, c039Raw.columns.slice(1).map((entry) => entry.id), "scatter");
    rawSem = withYError(rawSem, "sem");
    project = addGraphSheet(project, c039Raw, "c039-raw", "C039 raw OD", rawSem);
    const rawModel = plot(rawSem, c039Raw, project);
    expect((trace(rawModel, 0) as Plotly.PlotData).error_y?.array).toHaveLength(10);

    let normSem = graphSpec(c039Raw.columns[0].id, c039NormIds, "scatter");
    normSem = withYError(normSem, "sem");
    project = addGraphSheet(project, derived, "c039-normalized", "C039 normalized", normSem);
    const normModel = plot(normSem, derived, project);
    expect((trace(normModel, 0) as Plotly.PlotData).error_y?.array).toHaveLength(10);

    const fit = stage1.get("c039_fit")!;
    const top = estimate(fit, "A").estimate;
    const bottom = estimate(fit, "B").estimate;
    const xmid = estimate(fit, "xmid").estimate;
    const scal = estimate(fit, "scal").estimate;
    const grid = Array.from({ length: 120 }, (_, index) =>
      0.003 * Math.pow(30 / 0.003, index / 119),
    );
    const fittedGrid = log10Floor(grid).map(
      (x) => top + (bottom - top) / (1 + Math.exp((xmid - x) / scal)),
    );
    const overlay = makeTable("C039 fit overlay", [
      { title: "Dose_uM", kind: "x", values: [...c039Flat.x, ...grid] },
      {
        title: "Observed",
        kind: "y",
        values: [...c039Flat.y, ...Array(grid.length).fill(null)],
      },
      {
        title: "4PL fit",
        kind: "y",
        values: [...Array(c039Flat.y.length).fill(null), ...fittedGrid],
      },
    ]);
    const overlayStyle = createDefaultGraphStyle();
    overlayStyle.xAxis.scale = "log10";
    const overlaySpec = {
      ...graphSpec(
        overlay.columns[0].id,
        [overlay.columns[1].id, overlay.columns[2].id],
        "line",
      ),
      style: overlayStyle,
    };
    project = addGraphSheet(project, overlay, "c039-fit", "C039 fitted curve", overlaySpec);
    const overlayModel = plot(overlaySpec, overlay, project);
    expect(overlayModel.layout.xaxis?.type).toBe("log");

    const diagnostics = parseRegressionDiagnostics(fit.diagnostics)!;
    const residualTable = makeTable("C039 residual diagnostics", [
      { title: "Fitted", kind: "x", values: diagnostics.fitted as number[] },
      { title: "Residual", kind: "y", values: diagnostics.residuals as number[] },
    ]);
    const residualSpec: GraphSpec = {
      ...graphSpec(residualTable.columns[0].id, [residualTable.columns[1].id], "scatter"),
      annotations: [
        {
          kind: "line",
          x: Math.min(...(diagnostics.fitted as number[])),
          y: 0,
          x2: Math.max(...(diagnostics.fitted as number[])),
          y2: 0,
          axis: "xy",
        },
      ],
    };
    project = addGraphSheet(project, residualTable, "c039-residual", "C039 residuals", residualSpec);
    const residualModel = plot(residualSpec, residualTable, project);
    expect(residualModel.layout.shapes).toHaveLength(1);

    project = projectReducer(project, { type: "layout/create", rows: 2, cols: 2 });
    const layout = project.sheets.find((entry) => entry.type === "Layout");
    expect(layout).toBeDefined();
    if (layout === undefined || layout.type !== "Layout") throw new Error("layout missing");
    const graphIds = ["c039-raw", "c039-normalized", "c039-fit", "c039-residual"];
    graphIds.forEach((graphId, index) => {
      project = projectReducer(project, {
        type: "layout/setCell",
        sheetId: layout.id,
        index,
        graphId,
      });
    });
    const finalLayout = project.sheets.find(
      (entry): entry is Extract<typeof entry, { type: "Layout" }> =>
        entry.type === "Layout" && entry.id === layout.id,
    )!;
    expect(finalLayout.cells).toHaveLength(4);
    expect(finalLayout.cells.every((cell) => cell.graphId !== null)).toBe(true);
    summary.c039FigureSet = {
      graphs: graphIds,
      layout: { rows: finalLayout.rows, cols: finalLayout.cols },
      rawSem: (trace(rawModel, 0) as Plotly.PlotData).error_y?.array?.length,
      normalizedSem: (trace(normModel, 0) as Plotly.PlotData).error_y?.array?.length,
      residualPoints: traceY(residualModel, 0).length,
      sharedOverlayMode: (trace(overlayModel, 0) as Plotly.PlotData).mode,
    };
  });
});

/* ------------------------------------------------------------------ */
/* C040 — Chou-Talalay combination index                               */
/* ------------------------------------------------------------------ */

describe("C040 Chou-Talalay combination index", () => {
  it("recovers the two single-drug curves used to invert dose at Fa", () => {
    const a = stage1.get("c040_single_a")!;
    const b = stage1.get("c040_single_b")!;
    expect(ic50(a).estimate).toBeCloseTo(0.2508046, 5);
    expect(ic50(b).estimate).toBeCloseTo(0.8033946, 5);
    expect(hillFromScal(a).estimate).toBeCloseTo(1.099138, 5);
    expect(hillFromScal(b).estimate).toBeCloseTo(1.363748, 5);
    expect(estimate(a, "A").estimate).toBeGreaterThan(99);
    expect(estimate(b, "A").estimate).toBeGreaterThan(99);
  });

  it("materializes every Fa, Dx and CI step as a manual computed column", () => {
    const fitA = stage1.get("c040_single_a")!;
    const fitB = stage1.get("c040_single_b")!;
    const top = mean([estimate(fitA, "A").estimate, estimate(fitB, "A").estimate]);
    const bottom = mean([estimate(fitA, "B").estimate, estimate(fitB, "B").estimate]);
    const fa = c040MeanViability.map((value) => (top - value) / (top - bottom));
    const fu = fa.map((value) => 1 - value);
    const dx = (fit: RResult, fraction: number) =>
      10 ** (
        estimate(fit, "xmid").estimate +
        estimate(fit, "scal").estimate * Math.log(fraction / (1 - fraction))
      );
    const dxA = fa.map((value) => dx(fitA, value));
    const dxB = fa.map((value) => dx(fitB, value));
    const termA = c040D1.map((dose, index) => dose / dxA[index]);
    const termB = c040D2.map((dose, index) => dose / dxB[index]);
    const ci = termA.map((value, index) => value + termB[index]);
    const expectedTargets = [0.55, 0.7, 0.85, 1, 1.25, 1.6];
    ci.forEach((value, index) => expect(value).toBeCloseTo(expectedTargets[index], 1));
    expect(fa.every((value) => value > 0 && value < 1)).toBe(true);
    expect(ci[0]).toBeLessThan(1);
    expect(ci[2]).toBeLessThan(1);
    expect(ci[3]).toBeGreaterThan(0.95);
    expect(ci[3]).toBeLessThan(1.05);
    expect(ci[5]).toBeGreaterThan(1);

    let project = projectWith(c040Combo);
    const derivedIds: string[] = [];
    const chain: [string, Cell[]][] = [
      ["Mean viability (manual)", c040MeanViability],
      ["Fa = (top-V)/(top-bottom) (manual)", fa],
      ["Fu = 1-Fa (manual)", fu],
      ["DxA at Fa (manual)", dxA],
      ["DxB at Fa (manual)", dxB],
      ["D1/DxA (manual)", termA],
      ["D2/DxB (manual)", termB],
      ["CI = D1/DxA + D2/DxB (manual)", ci],
    ];
    for (const [title, values] of chain) {
      const added = appendComputedColumn(project, c040Combo.id, title, values);
      project = added.project;
      derivedIds.push(added.columnId);
    }
    const withChain = sheetOf(project, c040Combo.id);
    expect(withChain.columns.filter((entry) => entry.title.includes("manual"))).toHaveLength(8);
    expect(derivedIds).toHaveLength(8);
    unsupportedTransform(project, c040Combo.id, column(c040Combo, "Viability_rep1").id);

    // Replicate CI values are the scatter observations; means drive the
    // target checks above. This mirrors what a scientist must do by hand.
    const repFa = c040ComboReps.flat().map((value) => (top - value) / (top - bottom));
    const repDxA = repFa.map((value) => dx(fitA, value));
    const repDxB = repFa.map((value) => dx(fitB, value));
    const repD1 = Array.from({ length: 4 }, () => c040D1).flat();
    const repD2 = Array.from({ length: 4 }, () => c040D2).flat();
    const repCi = repD1.map(
      (dose, index) => dose / repDxA[index] + repD2[index] / repDxB[index],
    );
    const graphTable = makeTable("C040 CI vs Fa", [
      { title: "Fa", kind: "x", values: [...fa, ...repFa] },
      {
        title: "Mean CI",
        kind: "y",
        values: [...ci, ...Array(repCi.length).fill(null)],
      },
      {
        title: "Replicate CI",
        kind: "y",
        values: [...Array(ci.length).fill(null), ...repCi],
      },
    ]);
    const model = plot(
      {
        ...graphSpec(
          graphTable.columns[0].id,
          [graphTable.columns[1].id, graphTable.columns[2].id],
          "scatter",
        ),
        annotations: [
          {
            kind: "line",
            x: 0,
            y: 1,
            x2: 1,
            y2: 1,
            axis: "xy",
          },
          {
            kind: "text",
            x: 0.5,
            y: 1.05,
            text: "CI = 1 (additive)",
            axis: "xy",
          },
        ],
      },
      graphTable,
    );
    expect(model.data).toHaveLength(2);
    expect(traceY(model, 0)).toHaveLength(6);
    expect(traceY(model, 1)).toHaveLength(24);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(1);
    expect(model.layout.annotations?.length).toBeGreaterThanOrEqual(1);

    summary.c040 = {
      top,
      bottom,
      fa,
      fu,
      dxA,
      dxB,
      termA,
      termB,
      ci,
      expectedTargets,
      replicateCi: repCi,
      manualSteps: chain.map(([title]) => title),
      classes: ci.map((value) =>
        value < 0.9 ? "synergy" : value > 1.1 ? "antagonism" : "additive",
      ),
    };
  });
});

/* ------------------------------------------------------------------ */
/* C041 — time-kill curves                                             */
/* ------------------------------------------------------------------ */

describe("C041 time-kill curves", () => {
  it("uses native log10 derived columns for all 16 cultures", () => {
    expect(c041Raw.columns).toHaveLength(17);
    expect(c041LogIds).toHaveLength(16);
    expect(c041DerivedSheet.columns).toHaveLength(33);
    for (let index = 0; index < 16; index += 1) {
      expect(c041LogColumns[index]).toHaveLength(7);
      expect(c041LogColumns[index][0]).toBeCloseTo(
        Math.log10(Number(c041Raw.columns[index + 1].values[0])),
        10,
      );
    }
  });

  it("fits kill-rate slopes and compares them by one-way ANOVA", () => {
    const anova = stage2.get("c041_anova")!;
    expect(scalar(anova, "f")).toBeCloseTo(1394.12, 0);
    expect(scalar(anova, "df1")).toBe(3);
    expect(scalar(anova, "df2")).toBe(12);
    expect(scalar(anova, "p")).toBeLessThan(1e-14);
    expect(anova.tukey).toHaveLength(6);
    expect(anova.groupStats).toHaveLength(4);
    expect(parsePairwiseComparisons(anova, "anovaOne")).toHaveLength(6);
    for (const group of c041GroupNames) {
      const slopes = [0, 1, 2, 3].map((rep) =>
        scalar(stage1.get(`c041_${group}_rep${rep + 1}`)!, "slope"),
      );
      expect(slopes).toHaveLength(4);
    }
    summary.c041AnovaCheck = {
      f: anova.f,
      p: anova.p,
      tukey: anova.tukey,
      groupStats: anova.groupStats,
    };
  });

  it("classifies bactericidal versus bacteriostatic from 12-hour log reduction", () => {
    const classifications: Record<string, { meanSlope: number; logReduction: number; label: string }> = {};
    for (const group of c041GroupNames) {
      const slopes = [0, 1, 2, 3].map((rep) =>
        scalar(stage1.get(`c041_${group}_rep${rep + 1}`)!, "slope"),
      );
      const avg = mean(slopes);
      const logReduction = avg * 12;
      const label = logReduction <= -3 ? "bactericidal" : "bacteriostatic";
      classifications[group] = { meanSlope: avg, logReduction, label };
    }
    expect(classifications.Control.label).toBe("bacteriostatic");
    expect(classifications.DrugA.label).toBe("bacteriostatic");
    expect(classifications.DrugB.label).toBe("bactericidal");
    expect(classifications.DrugC.label).toBe("bactericidal");
    expect(classifications.DrugB.logReduction).toBeLessThan(-3);
    expect(classifications.DrugC.logReduction).toBeLessThan(-5);
    summary.c041Classification = classifications;
  });

  it("draws mean log-kill curves and an ANOVA significance bracket", () => {
    const means = c041GroupNames.map((_, groupIndex) =>
      c041Time.map((__, timeIndex) =>
        mean(
          [0, 1, 2, 3].map(
            (rep) => c041LogColumns[groupIndex * 4 + rep][timeIndex],
          ),
        ),
      ),
    );
    const fitLines = means.map((values, groupIndex) => {
      const slope = mean(
        [0, 1, 2, 3].map((rep) =>
          scalar(stage1.get(`c041_${c041GroupNames[groupIndex]}_rep${rep + 1}`)!, "slope"),
        ),
      );
      const intercept = mean(values.map((value, index) => value - slope * c041Time[index]));
      return c041Time.map((time) => intercept + slope * time);
    });
    const curveTable = makeTable("C041 log-kill curves", [
      { title: "Time_h", kind: "x", values: c041Time },
      ...c041GroupNames.flatMap((group, index) => [
        { title: `${group} mean`, kind: "y" as const, values: means[index] },
        { title: `${group} fit`, kind: "y" as const, values: fitLines[index] },
      ]),
    ]);
    const curveModel = plot(
      {
        ...graphSpec(
          curveTable.columns[0].id,
          curveTable.columns.slice(1).map((entry) => entry.id),
          "line",
        ),
        annotations: [
          {
            kind: "line",
            x: 0,
            y: 3.5,
            x2: 12,
            y2: 3.5,
            axis: "xy",
          },
        ],
      },
      curveTable,
    );
    expect(curveModel.data).toHaveLength(8);
    expect((curveModel.layout.shapes ?? []).length).toBeGreaterThanOrEqual(1);

    const anova = stage2.get("c041_anova")!;
    const slopes = makeTable("C041 slopes for ANOVA graph", [
      ...c041GroupNames.map((group) => ({
        title: group,
        kind: "y" as const,
        values: [0, 1, 2, 3].map((rep) =>
          scalar(stage1.get(`c041_${group}_rep${rep + 1}`)!, "slope"),
        ),
      })),
    ]);
    const result = resultSheet(
      "c041-anova-result",
      "C041 ANOVA on kill slopes",
      "anovaOne",
      slopes.id,
      {},
      anova,
    );
    const project = addResult(projectWith(slopes), result);
    const style = createDefaultGraphStyle();
    style.errorBars = { source: "results", mode: "sem" };
    style.significance = { show: true, showNs: false };
    const bracketModel = plot(
      {
        ...graphSpec(
          "",
          slopes.columns.map((entry) => entry.id),
          "bar",
        ),
        linkedResultId: result.id,
        style,
      },
      slopes,
      project,
    );
    expect(bracketModel.data.filter((entry) => entry.type === "bar")).toHaveLength(4);
    expect((bracketModel.layout.shapes ?? []).length).toBeGreaterThanOrEqual(1);
    summary.c041Graph = {
      curveTraces: curveModel.data.length,
      brackets: (bracketModel.layout.shapes ?? []).length,
    };
  });
});

/* ------------------------------------------------------------------ */
/* C042 — therapeutic index                                            */
/* ------------------------------------------------------------------ */

describe("C042 therapeutic index", () => {
  it("derives ED50, TD50 and their ratio from the two xmid parameters", () => {
    const efficacy = stage1.get("c042_efficacy")!;
    const toxicity = stage1.get("c042_toxicity")!;
    const ed = ic50(efficacy);
    const td = ic50(toxicity);
    expect(ed.estimate).toBeCloseTo(1.1832988, 5);
    expect(ed.ciLow).toBeCloseTo(1.1335246, 5);
    expect(ed.ciHigh).toBeCloseTo(1.235175, 5);
    expect(td.estimate).toBeCloseTo(24.26571, 4);
    expect(td.ciLow).toBeCloseTo(23.41542, 4);
    expect(td.ciHigh).toBeCloseTo(25.17126, 4);
    const xmidE = estimate(efficacy, "xmid");
    const xmidT = estimate(toxicity, "xmid");
    const logRatio = xmidT.estimate - xmidE.estimate;
    const seLogRatio = Math.hypot(xmidT.se, xmidE.se);
    const ti = 10 ** logRatio;
    const z = 1.959963984540054;
    const tiCi: [number, number] = [
      10 ** (logRatio - z * seLogRatio),
      10 ** (logRatio + z * seLogRatio),
    ];
    const seTi = ti * Math.LN10 * seLogRatio;
    expect(ti).toBeCloseTo(20.50683, 4);
    expect(tiCi[0]).toBeCloseTo(19.42687, 4);
    expect(tiCi[1]).toBeCloseTo(21.64683, 4);
    expect(tiCi[0]).toBeLessThan(20);
    expect(tiCi[1]).toBeGreaterThan(20);
    expect(seTi).toBeGreaterThan(0.5);
    expect(seTi).toBeLessThan(0.65);
    summary.c042 = {
      ed50: ed,
      td50: td,
      therapeuticIndex: ti,
      logRatio,
      seLogRatio,
      seTi,
      independentWaldCi: tiCi,
      nativeRatioOutput: false,
    };
  });

  it("renders xmid rather than native ED50/TD50 or a ratio result", () => {
    for (const key of ["c042_efficacy", "c042_toxicity"]) {
      const result = resultSheet(
        `${key}-result`,
        key,
        "nlreg",
        c042.id,
        { model: "fourPL", ciWidth: 95 },
        stage1.get(key)!,
      );
      const html = renderResult(result, projectWith(c042));
      expect(html).toContain("xmid");
      expect(html).not.toContain("ED50");
      expect(html).not.toContain("TD50");
      expect(html).not.toContain("Therapeutic");
    }
  });

  it("plots efficacy and toxicity on log dose with ED50/TD50 markers", () => {
    const efficacy = stage1.get("c042_efficacy")!;
    const toxicity = stage1.get("c042_toxicity")!;
    const ed = ic50(efficacy).estimate;
    const td = ic50(toxicity).estimate;
    const table = makeTable("C042 curves", [
      { title: "Dose_mgkg", kind: "x", values: [...c042Dose, ...c042Dose] },
      {
        title: "Efficacy",
        kind: "y",
        values: [...c042EfficacyReps[0], ...Array(c042Dose.length).fill(null)],
      },
      {
        title: "Toxicity",
        kind: "y",
        values: [...Array(c042Dose.length).fill(null), ...c042ToxicityReps[0]],
      },
    ]);
    const style = createDefaultGraphStyle();
    style.xAxis.scale = "log10";
    const model = plot(
      {
        ...graphSpec(
          table.columns[0].id,
          [table.columns[1].id, table.columns[2].id],
          "scatter",
        ),
        style,
        annotations: [
          { kind: "line", x: ed, y: 0, x2: ed, y2: 110, axis: "xy" },
          { kind: "line", x: td, y: 0, x2: td, y2: 110, axis: "xy" },
          {
            kind: "text",
            x: 8,
            y: 25,
            text: `TI = ${(td / ed).toFixed(2)}`,
            axis: "xy",
          },
        ],
      },
      table,
    );
    expect(model.data).toHaveLength(2);
    expect(model.layout.xaxis?.type).toBe("log");
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(2);
    expect(model.layout.annotations?.length).toBeGreaterThanOrEqual(1);
    summary.c042Graph = { ed50: ed, td50: td, logAxis: true };
  });
});