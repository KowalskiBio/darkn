/**
 * Overnight QA campaign — batch 3: workflows C025-C034 (enzyme kinetics),
 * from qa/approaches_complex.txt.
 *
 * Every workflow walks the REAL pipeline:
 *   CSV fixture -> parseDelimitedText/buildDataSheet (real import)
 *   -> projectReducer derived columns (real transforms; gaps probed)
 *   -> buildAnalysisRequest / buildCustomFitParams (real request builder)
 *   -> r/darkn.R over the stdio protocol (real R dispatch)
 *   -> buildPlotModel (real graphs.ts builders, incl. overlays/diagnostics).
 *
 * R is spawned once for the independent fits and once for fits derived from
 * those results (Ki tables, Tm t-test, kobs regressions). Numeric verdicts
 * and cross-method comparisons are written to qa/complex-3/out/summary.json
 * and discussed in qa/findings-complex-3.md.
 *
 * r/darkn.R is READ-ONLY in this batch; no R source is modified.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
} from "../../src/lib/model";
import { parseRegressionDiagnostics } from "../../src/lib/rresults";
import { projectReducer } from "../../src/state/projectReducer";
import type { ColumnTransform } from "../../src/lib/transforms";

const REPO_ROOT = join(__dirname, "..", "..");
const FIXTURES = join(REPO_ROOT, "qa", "complex-3", "fixtures");
const OUT_DIR = join(REPO_ROOT, "qa", "complex-3", "out");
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
  if (child.error) {
    throw new Error(`Rscript spawn failed: ${String(child.error)}`);
  }
  if (child.status !== 0) {
    throw new Error(
      `R runner exited ${child.status}: ${child.stderr.slice(0, 4000)}`,
    );
  }
  const lines = child.stdout.split("\n").filter((line) => line.trim() !== "");
  return lines.map((line) => JSON.parse(line) as REnvelope);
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
  const text = readFileSync(join(FIXTURES, name), "utf8");
  const parsed = parseDelimitedText(text);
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
    id: "qa-complex-3",
    name: "QA complex 3",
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

const BASE_OPTIONS: AnalysisOptions = {
  ciWidth: 95,
  welch: true,
  tails: 2,
  mu: 0,
  correlationMethod: "pearson",
  nlregModel: "oneSiteBinding",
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
  methodId: "linreg" | "nlreg" | "ttestOne" | "ttestUnpaired" | "ancova",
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
    params: buildCustomFitParams(x, y, equation, starts, 95),
  };
}

/** Long/tidy table used to fit all replicates through buildAnalysisRequest. */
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

/* ------------------------------------------------------------------ */
/* result helpers                                                      */
/* ------------------------------------------------------------------ */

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

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function flattenPairs(
  sheet: SheetData,
  pairs: readonly (readonly [xTitle: string, yTitle: string])[],
): { x: number[]; y: number[] } {
  const x: number[] = [];
  const y: number[] = [];
  for (const [xTitle, yTitle] of pairs) {
    const xValues = numbers(column(sheet, xTitle));
    const yValues = numbers(column(sheet, yTitle));
    expect(yValues.length).toBe(xValues.length);
    x.push(...xValues);
    y.push(...yValues);
  }
  return { x, y };
}

function flattenReplicates(sheet: SheetData, repTitles: string[]): {
  x: number[];
  y: number[];
} {
  const xColumn = sheet.columns.find((entry) => entry.kind === "x");
  if (xColumn === undefined) throw new Error(`${sheet.title} has no X column`);
  const x = numbers(xColumn);
  const xAll: number[] = [];
  const yAll: number[] = [];
  for (const title of repTitles) {
    const y = numbers(column(sheet, title));
    expect(y.length).toBe(x.length);
    xAll.push(...x);
    yAll.push(...y);
  }
  return { x: xAll, y: yAll };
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

/* ------------------------------------------------------------------ */
/* fixtures and requests                                               */
/* ------------------------------------------------------------------ */

const c025 = importCsv("c025_michaelis_menten.csv", "C025 Michaelis-Menten");
const c026 = importCsv("c026_substrate_inhibition.csv", "C026 substrate inhibition");
const c027 = importCsv("c027_lineweaver_burk_input.csv", "C027 Lineweaver-Burk");
const c027Lb = importCsv(
  "c027_lb_precomputed.csv",
  "C027 Lineweaver-Burk precomputed",
);
const c028 = importCsv("c028_eadie_hofstee_input.csv", "C028 Eadie-Hofstee");
const c028Eh = importCsv(
  "c028_eh_precomputed.csv",
  "C028 Eadie-Hofstee precomputed",
);
const c029 = importCsv("c029_competitive_inhibition.csv", "C029 competitive inhibition", {
  kinds: ["y", "x", "y", "y", "y"],
});
const c030 = importCsv("c030_allosteric_sigmoid.csv", "C030 allosteric sigmoid");
const c031 = importCsv("c031_thermal_stability.csv", "C031 thermal stability");
const c032 = importCsv("c032_ph_profile.csv", "C032 pH profile");
const c033Full = importCsv("c033_progress_full.csv", "C033 progress full");
const c033Early = importCsv("c033_progress_early6.csv", "C033 progress early 6");
const c034Wt = importCsv("c034_wt_progress.csv", "C034 WT progress");
const c034Mut = importCsv("c034_mut_progress.csv", "C034 mutant progress");

const C026_EQUATION = "Vmax*x/(Km + x + x^2/Ki)";
const c025Flat = flattenReplicates(c025, ["V_rep1", "V_rep2", "V_rep3"]);
const c026Flat = flattenReplicates(c026, ["V_rep1", "V_rep2", "V_rep3"]);
const c027Flat = flattenReplicates(c027, ["V_rep1", "V_rep2", "V_rep3"]);
const c027LbFlat = flattenPairs(c027Lb, [
  ["inv_Substrate", "inv_V_rep1"],
  ["inv_Substrate", "inv_V_rep2"],
  ["inv_Substrate", "inv_V_rep3"],
]);
const c028Flat = flattenReplicates(c028, ["V_rep1", "V_rep2", "V_rep3"]);
const c028EhFlat = flattenPairs(c028Eh, [
  ["V_over_S_rep1", "V_rep1"],
  ["V_over_S_rep2", "V_rep2"],
  ["V_over_S_rep3", "V_rep3"],
]);
const c030Flat = flattenReplicates(c030, ["V_rep1", "V_rep2", "V_rep3"]);
const c032Flat = flattenReplicates(c032, [
  "Activity_rep1",
  "Activity_rep2",
  "Activity_rep3",
]);

const staticRequests: RRequest[] = [
  nlregRequest(
    "c025_fit",
    replicateTable("C025 long", "Substrate_uM", "Velocity", c025Flat),
    "oneSiteBinding",
  ),
  customRequest("c026_good", c026Flat.x, c026Flat.y, C026_EQUATION, {
    Vmax: 55,
    Km: 2.2,
    Ki: 18,
  }),
  customRequest("c026_nostart", c026Flat.x, c026Flat.y, C026_EQUATION, {}),
  customRequest("c026_bad1", c026Flat.x, c026Flat.y, C026_EQUATION, {
    Vmax: 1,
    Km: 1,
    Ki: 1,
  }),
  customRequest("c026_bad2", c026Flat.x, c026Flat.y, C026_EQUATION, {
    Vmax: 1000,
    Km: 100,
    Ki: 0.1,
  }),
  customRequest("c026_pathological", c026Flat.x, c026Flat.y, C026_EQUATION, {
    Vmax: -10,
    Km: -1,
    Ki: 0,
  }),
  nlregRequest(
    "c027_direct",
    replicateTable("C027 long", "Substrate_uM", "Velocity", c027Flat),
    "oneSiteBinding",
  ),
  nlregRequest(
    "c028_direct",
    replicateTable("C028 long", "Substrate_uM", "Velocity", c028Flat),
    "oneSiteBinding",
  ),
  linregRequest(
    "c027_lb",
    replicateTable("C027 LB long", "inv_Substrate", "inv_V", c027LbFlat),
  ),
  linregRequest(
    "c028_eh",
    replicateTable("C028 EH long", "V_over_S", "V", c028EhFlat),
  ),
];

// C029: one one-site fit per inhibitor curve.
const inhibitorLevels = [0, 0.5, 1, 2, 5];
const c029Curves = new Map<number, { x: number[]; y: number[] }>();
for (const level of inhibitorLevels) {
  const rows = c029.columns[0].values
    .map((value, index) => ({ value, index }))
    .filter((entry) => entry.value === level)
    .map((entry) => entry.index);
  const x: number[] = [];
  const y: number[] = [];
  for (const title of ["V_rep1", "V_rep2", "V_rep3"]) {
    const values = column(c029, title).values;
    for (const rowIndex of rows) {
      x.push(Number(column(c029, "Substrate_uM").values[rowIndex]));
      y.push(Number(values[rowIndex]));
    }
  }
  c029Curves.set(level, { x, y });
  const curveTable = makeTable(`C029 I=${level}`, [
    { title: "Substrate_uM", kind: "x", values: x },
    { title: "Velocity", kind: "y", values: y },
  ]);
  staticRequests.push(
    analysisRequest(`c029_I${level}`, "nlreg", curveTable, {
      primary: curveTable.columns[0].id,
      secondary: curveTable.columns[1].id,
    }, { nlregModelExtended: "oneSiteBinding" }),
  );
}

staticRequests.push(
  nlregRequest(
    "c030_fit",
    replicateTable("C030 long", "Substrate_uM", "Velocity", c030Flat),
    "allostericSigmoid",
  ),
);

// C031: one Gaussian fit per independent melt curve.
const c031Columns = [
  "EnzA_rep1",
  "EnzA_rep2",
  "EnzA_rep3",
  "EnzB_rep1",
  "EnzB_rep2",
  "EnzB_rep3",
];
for (const title of c031Columns) {
  const table = makeTable(`C031 ${title}`, [
    { title: "Temp_C", kind: "x", values: column(c031, "Temp_C").values },
    { title: "Activity", kind: "y", values: column(c031, title).values },
  ]);
  staticRequests.push(
    analysisRequest(`c031_${title}`, "nlreg", table, {
      primary: table.columns[0].id,
      secondary: table.columns[1].id,
    }, { nlregModelExtended: "gaussian" }),
  );
}

staticRequests.push(
  nlregRequest(
    "c032_fit",
    replicateTable("C032 long", "pH", "Activity", c032Flat),
    "gaussian",
  ),
);

// C033: early-window and full-curve slopes for each substrate.
const c033Substrates = ["S1_product", "S2_product", "S3_product", "S4_product", "S5_product"];
for (const title of c033Substrates) {
  const earlyTable = makeTable(`C033 early ${title}`, [
    { title: "Time_min", kind: "x", values: column(c033Early, "Time_min").values },
    { title: "Product", kind: "y", values: column(c033Early, title).values },
  ]);
  const fullTable = makeTable(`C033 full ${title}`, [
    { title: "Time_min", kind: "x", values: column(c033Full, "Time_min").values },
    { title: "Product", kind: "y", values: column(c033Full, title).values },
  ]);
  staticRequests.push(
    analysisRequest(`c033_early_${title}`, "linreg", earlyTable, {
      primary: earlyTable.columns[0].id,
      secondary: earlyTable.columns[1].id,
    }),
    analysisRequest(`c033_full_${title}`, "linreg", fullTable, {
      primary: fullTable.columns[0].id,
      secondary: fullTable.columns[1].id,
    }),
  );
}

// C034: one exponential-decay fit per enzyme concentration and mutant.
const enzymeLevels = [0.02, 0.05, 0.1, 0.2, 0.5];
for (const [label, sheet] of [
  ["wt", c034Wt],
  ["mut", c034Mut],
] as const) {
  for (const level of enzymeLevels) {
    const title = `E_${String(level).replace(".", "p")}`;
    const table = makeTable(`C034 ${label} ${title}`, [
      { title: "Time_min", kind: "x", values: column(sheet, "Time_min").values },
      { title: "Signal", kind: "y", values: column(sheet, title).values },
    ]);
    staticRequests.push(
      analysisRequest(`c034_${label}_${title}`, "nlreg", table, {
        primary: table.columns[0].id,
        secondary: table.columns[1].id,
      }, { nlregModelExtended: "exponentialDecay" }),
    );
  }
}

/* ------------------------------------------------------------------ */
/* run R: stage 1 independent, stage 2 derived                         */
/* ------------------------------------------------------------------ */

let stage1 = new Map<string, RResult>();
let stage2 = new Map<string, RResult>();
const summary: Record<string, unknown> = {};

beforeAll(() => {
  stage1 = runR(staticRequests);

  // C029: Km(app) per curve -> delta Km and the dimensionally correct Ki.
  const km0 = estimate(stage1.get("c029_I0")!, "Kd").estimate;
  const kmApps = inhibitorLevels.map(
    (level) => estimate(stage1.get(`c029_I${level}`)!, "Kd").estimate,
  );
  const nonZero = inhibitorLevels.slice(1);
  const deltaKm = nonZero.map((level, index) => kmApps[index + 1] - km0);
  const properKi = nonZero.map(
    (level, index) => (level * km0) / (kmApps[index + 1] - km0),
  );
  let c029Project = projectWith(
    makeTable("C029 derived Ki", [
      { title: "Inhibitor_uM", kind: "x", values: nonZero },
      { title: "Km_app", kind: "y", values: kmApps.slice(1) },
    ]),
  );
  const c029SheetId = (c029Project.sheets[0] as SheetData).id;
  const deltaAdded = appendComputedColumn(
    c029Project,
    c029SheetId,
    "deltaKm (Km_app - Km0)",
    deltaKm,
  );
  c029Project = deltaAdded.project;
  const kiAdded = appendComputedColumn(
    c029Project,
    c029SheetId,
    "Ki = I*Km0/(Km_app-Km0)",
    properKi,
  );
  c029Project = kiAdded.project;
  const c029Derived = sheetOf(c029Project, c029SheetId);
  const c029KmTable = makeTable("C029 Km_app vs inhibitor", [
    { title: "Inhibitor_uM", kind: "x", values: inhibitorLevels },
    { title: "Km_app", kind: "y", values: kmApps },
  ]);

  // C031: Tm per melt curve -> two-group t-test.
  const tmA = ["EnzA_rep1", "EnzA_rep2", "EnzA_rep3"].map(
    (title) => estimate(stage1.get(`c031_${title}`)!, "mu").estimate,
  );
  const tmB = ["EnzB_rep1", "EnzB_rep2", "EnzB_rep3"].map(
    (title) => estimate(stage1.get(`c031_${title}`)!, "mu").estimate,
  );
  const tmTable = makeTable("C031 Tm replicates", [
    { title: "Enzyme_A_Tm", kind: "y", values: tmA },
    { title: "Enzyme_B_Tm", kind: "y", values: tmB },
  ]);

  // C034: kobs = exp(lrc) per curve -> kobs vs [E] regressions + ANCOVA.
  const kobs: Record<"wt" | "mut", number[]> = { wt: [], mut: [] };
  const kobsCi: Record<"wt" | "mut", [number, number][]> = { wt: [], mut: [] };
  for (const label of ["wt", "mut"] as const) {
    for (const level of enzymeLevels) {
      const title = `E_${String(level).replace(".", "p")}`;
      const lrc = estimate(stage1.get(`c034_${label}_${title}`)!, "lrc");
      kobs[label].push(Math.exp(lrc.estimate));
      kobsCi[label].push([Math.exp(lrc.ciLow), Math.exp(lrc.ciHigh)]);
    }
  }
  const kobsTable = makeTable("C034 kobs", [
    { title: "Enzyme_uM", kind: "x", values: enzymeLevels },
    { title: "WT_kobs", kind: "y", values: kobs.wt },
    { title: "MUT_kobs", kind: "y", values: kobs.mut },
  ]);

  const derivedRequests: RRequest[] = [
    analysisRequest("c029_tt_delta", "ttestOne", c029Derived, {
      primary: deltaAdded.columnId,
    }, { mu: 0 }),
    analysisRequest("c029_tt_ki", "ttestOne", c029Derived, {
      primary: kiAdded.columnId,
    }, { mu: 0 }),
    linregRequest("c029_kmapp_lr", c029KmTable),
    analysisRequest("c031_tt", "ttestUnpaired", tmTable, {
      primary: tmTable.columns[0].id,
      secondary: tmTable.columns[1].id,
    }, { welch: true }),
    analysisRequest("c034_wt_lr", "linreg", kobsTable, {
      primary: kobsTable.columns[0].id,
      secondary: kobsTable.columns[1].id,
    }),
    analysisRequest("c034_mut_lr", "linreg", kobsTable, {
      primary: kobsTable.columns[0].id,
      secondary: kobsTable.columns[2].id,
    }),
  ];
  // ANCOVA puts the response in primary, the covariate in secondary, and
  // the WT/mutant label column in tertiary.
  const ancovaTable = makeTable("C034 ANCOVA input", [
    { title: "Enzyme_uM", kind: "x", values: [...enzymeLevels, ...enzymeLevels] },
    { title: "kobs", kind: "y", values: [...kobs.wt, ...kobs.mut] },
    {
      title: "Mutant",
      kind: "label",
      values: [
        ...Array(enzymeLevels.length).fill("WT"),
        ...Array(enzymeLevels.length).fill("MUT"),
      ],
    },
  ]);
  derivedRequests.push(
    analysisRequest(
      "c034_ancova",
      "ancova",
      ancovaTable,
      {
        primary: ancovaTable.columns[1].id,
        secondary: ancovaTable.columns[0].id,
        tertiary: ancovaTable.columns[2].id,
      },
      { interaction: true },
    ),
  );

  stage2 = runR(derivedRequests);

  summary.c029 = {
    km0,
    kmApps,
    deltaKm,
    properKi,
    deltaTtest: stage2.get("c029_tt_delta"),
    kiTtest: stage2.get("c029_tt_ki"),
    kmAppLinreg: stage2.get("c029_kmapp_lr"),
  };
  summary.c031 = { tmA, tmB, ttest: stage2.get("c031_tt") };
  summary.c034 = {
    kobs,
    kobsCi,
    wtLinreg: stage2.get("c034_wt_lr"),
    mutLinreg: stage2.get("c034_mut_lr"),
    ancova: stage2.get("c034_ancova"),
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
/* C025 — textbook Michaelis-Menten                                    */
/* ------------------------------------------------------------------ */

describe("C025 textbook Michaelis-Menten", () => {
  it("imports 10 substrate concentrations in triplicate", () => {
    expect(c025.columns.map((entry) => entry.title)).toEqual([
      "Substrate_uM",
      "V_rep1",
      "V_rep2",
      "V_rep3",
    ]);
    expect(numbers(column(c025, "Substrate_uM"))).toHaveLength(10);
    expect(c025Flat.x).toHaveLength(30);
    expect(c025Flat.y.every((value) => value > 0)).toBe(true);
  });

  it("supports ln as a real reducer transform but has no reciprocal transform", () => {
    let project = projectWith(c025);
    const substrate = column(c025, "Substrate_uM");
    project = projectReducer(project, {
      type: "column/addDerived",
      sheetId: c025.id,
      columnId: substrate.id,
      transform: "ln",
    });
    const withLn = sheetOf(project, c025.id);
    const ln = withLn.columns[withLn.columns.length - 1];
    expect(ln.title).toBe("Substrate_uM (ln)");
    expect(ln.derivedFrom).toEqual({
      columnId: substrate.id,
      transform: "ln",
    });
    expect(Number(ln.values[0])).toBeCloseTo(Math.log(0.1), 12);
    expect(Number(ln.values[9])).toBeCloseTo(Math.log(100), 12);

    // The workflow needs 1/v and 1/[S]. The reducer has no such transform,
    // so the action is a no-op and the columns must be made in a spreadsheet.
    const before = project;
    const after = projectReducer(project, {
      type: "column/addDerived",
      sheetId: c025.id,
      columnId: substrate.id,
      transform: "reciprocal" as ColumnTransform,
    });
    expect(after).toBe(before);
  });

  it("recovers Vmax and Km with CIs and regression diagnostics", () => {
    const fit = stage1.get("c025_fit")!;
    const vmax = estimate(fit, "Bmax");
    const km = estimate(fit, "Kd");
    expect(vmax.estimate).toBeCloseTo(48.0707626, 4);
    expect(km.estimate).toBeCloseTo(2.49638427, 4);
    expect(vmax.ciLow).toBeLessThan(48);
    expect(vmax.ciHigh).toBeGreaterThan(48);
    expect(km.ciLow).toBeLessThan(2.5);
    expect(km.ciHigh).toBeGreaterThan(2.5);
    expect(scalar(fit, "r2")).toBeGreaterThan(0.999);
    expect(fit.converged).toBe(true);

    const diagnostics = parseRegressionDiagnostics(fit.diagnostics);
    expect(diagnostics).not.toBeNull();
    expect(diagnostics!.fitted).toHaveLength(30);
    expect(diagnostics!.residuals).toHaveLength(30);
    expect(diagnostics!.stdResids).toHaveLength(30);
    summary.c025 = { vmax, km, r2: scalar(fit, "r2") };
  });

  it("draws SEM error bars and a fitted-curve overlay via graphs.ts", () => {
    // Wide triplicate layout: graphs.ts combines the three Y columns at each
    // X into mean +/- SEM.
    let semSpec = graphSpec(
      column(c025, "Substrate_uM").id,
      ["V_rep1", "V_rep2", "V_rep3"].map((title) => column(c025, title).id),
      "scatter",
    );
    semSpec = withYError(semSpec, "sem");
    const semModel = plot(semSpec, c025);
    expect(semModel.data).toHaveLength(1);
    const semTrace = trace(semModel, 0) as Plotly.PlotData;
    expect(semTrace.name).toBe("Mean");
    expect(semTrace.error_y?.array).toHaveLength(10);

    // Overlay: raw observations plus a dense fitted curve in one graph.
    const fit = stage1.get("c025_fit")!;
    const vmax = estimate(fit, "Bmax").estimate;
    const km = estimate(fit, "Kd").estimate;
    const grid = Array.from({ length: 120 }, (_, index) =>
      0.1 * Math.pow(100 / 0.1, index / 119),
    );
    const overlay = makeTable("C025 overlay", [
      {
        title: "Substrate_uM",
        kind: "x",
        values: [...c025Flat.x, ...grid],
      },
      {
        title: "Observed v",
        kind: "y",
        values: [...c025Flat.y, ...grid.map(() => null)],
      },
      {
        title: "One-site fit",
        kind: "y",
        values: [
          ...c025Flat.x.map(() => null),
          ...grid.map((x) => (vmax * x) / (km + x)),
        ],
      },
    ]);
    const model = plot(
      graphSpec(
        overlay.columns[0].id,
        [overlay.columns[1].id, overlay.columns[2].id],
        "line",
      ),
      overlay,
    );
    expect(model.data).toHaveLength(2);
    expect((trace(model, 0) as Plotly.PlotData).name).toBe("Observed v");
    expect((trace(model, 1) as Plotly.PlotData).name).toBe("One-site fit");
    expect(traceY(model, 0)).toHaveLength(30);
    expect(traceY(model, 1)).toHaveLength(120);
    summary.c025Graph = {
      semErrorBars: (semTrace.error_y?.array as number[]).length,
      overlayTraceLengths: [traceY(model, 0).length, traceY(model, 1).length],
    };
  });

  it("builds residual and standardized-residual diagnostic graphs", () => {
    const fit = stage1.get("c025_fit")!;
    const diagnostics = parseRegressionDiagnostics(fit.diagnostics)!;
    const fitted = diagnostics.fitted as number[];
    const residuals = diagnostics.residuals as number[];
    const stdResids = diagnostics.stdResids as number[];
    const table = makeTable("C025 residuals", [
      { title: "Fitted", kind: "x", values: fitted },
      { title: "Residual", kind: "y", values: residuals },
      { title: "Std residual", kind: "y", values: stdResids },
    ]);
    const minFit = Math.min(...fitted);
    const maxFit = Math.max(...fitted);
    const residualSpec: GraphSpec = {
      ...graphSpec(table.columns[0].id, [table.columns[1].id], "scatter"),
      annotations: [
        {
          kind: "line",
          x: minFit,
          y: 0,
          x2: maxFit,
          y2: 0,
          axis: "xy",
        },
      ],
    };
    const residualModel = plot(residualSpec, table);
    expect(residualModel.layout.shapes).toHaveLength(1);

    const stdSpec: GraphSpec = {
      ...graphSpec(table.columns[0].id, [table.columns[2].id], "scatter"),
      annotations: [
        { kind: "line", x: minFit, y: -2, x2: maxFit, y2: -2, axis: "xy" },
        { kind: "line", x: minFit, y: 2, x2: maxFit, y2: 2, axis: "xy" },
      ],
    };
    const stdModel = plot(stdSpec, table);
    expect(stdModel.layout.shapes).toHaveLength(2);
    const maxAbsStd = Math.max(...stdResids.map(Math.abs));
    // The noisiest triplicate point is deliberately outside |2|: the
    // diagnostic lines are visual guides, not an automatic outlier verdict.
    expect(maxAbsStd).toBeGreaterThan(2);
    expect(maxAbsStd).toBeLessThan(4);
  });
});

/* ------------------------------------------------------------------ */
/* C026 — substrate inhibition                                         */
/* ------------------------------------------------------------------ */

describe("C026 substrate inhibition", () => {
  it("validates the 3-parameter equation and start names", () => {
    expect(customEquationParameterNames(C026_EQUATION)).toEqual([
      "Vmax",
      "Km",
      "Ki",
    ]);
    expect(() =>
      buildCustomFitParams(
        c026Flat.x,
        c026Flat.y,
        C026_EQUATION,
        { Vmax: 55, Km: 2.2, Ki: 18, extra: 1 },
        95,
      ),
    ).toThrow(/Unknown start parameter 'extra'/);
  });

  it("converges from plausible starts and recovers Ki", () => {
    const fit = stage1.get("c026_good")!;
    const vmax = estimate(fit, "Vmax");
    const km = estimate(fit, "Km");
    const ki = estimate(fit, "Ki");
    expect(vmax.estimate).toBeCloseTo(55.2733525, 3);
    expect(km.estimate).toBeCloseTo(2.18085474, 3);
    expect(ki.estimate).toBeCloseTo(17.6864906, 3);
    expect(ki.ciLow).toBeLessThan(18);
    expect(ki.ciHigh).toBeGreaterThan(18);
    expect(scalar(fit, "r2")).toBeGreaterThan(0.99);
    expect(fit.converged).toBe(true);
    expect(fit.diagnostics.fitted).toHaveLength(c026Flat.x.length);
    summary.c026 = { vmax, km, ki, r2: scalar(fit, "r2") };
  });

  it("is insensitive to the supplied start on this well-identified curve", () => {
    const reference = estimate(stage1.get("c026_good")!, "Ki").estimate;
    const keys = [
      "c026_nostart",
      "c026_bad1",
      "c026_bad2",
      "c026_pathological",
    ];
    const estimates = keys.map((key) => ({
      key,
      ki: estimate(stage1.get(key)!, "Ki").estimate,
      vmax: estimate(stage1.get(key)!, "Vmax").estimate,
      r2: scalar(stage1.get(key)!, "r2"),
    }));
    for (const entry of estimates) {
      expect(entry.ki).toBeCloseTo(reference, 4);
      expect(entry.vmax).toBeCloseTo(55.2733525, 3);
    }
    summary.c026StartSensitivity = estimates;
  });

  it("overlays the inhibited fit on the raw falloff data", () => {
    const fit = stage1.get("c026_good")!;
    const vmax = estimate(fit, "Vmax").estimate;
    const km = estimate(fit, "Km").estimate;
    const ki = estimate(fit, "Ki").estimate;
    const grid = Array.from({ length: 160 }, (_, index) =>
      0.1 * Math.pow(200 / 0.1, index / 159),
    );
    const table = makeTable("C026 overlay", [
      { title: "Substrate_uM", kind: "x", values: [...c026Flat.x, ...grid] },
      {
        title: "Observed v",
        kind: "y",
        values: [...c026Flat.y, ...grid.map(() => null)],
      },
      {
        title: "Substrate-inhibition fit",
        kind: "y",
        values: [
          ...c026Flat.x.map(() => null),
          ...grid.map(
            (x) => (vmax * x) / (km + x + (x * x) / ki),
          ),
        ],
      },
    ]);
    const model = plot(
      graphSpec(
        table.columns[0].id,
        [table.columns[1].id, table.columns[2].id],
        "line",
      ),
      table,
    );
    expect(model.data).toHaveLength(2);
    expect(traceY(model, 0)).toHaveLength(51);
    expect(traceY(model, 1)).toHaveLength(160);
    const peak = Math.max(...traceY(model, 1));
    const end = traceY(model, 1)[traceY(model, 1).length - 1];
    expect(end).toBeLessThan(peak * 0.2);
  });
});
/* ------------------------------------------------------------------ */
/* C027 — Lineweaver-Burk double reciprocal                            */
/* ------------------------------------------------------------------ */

function percentError(observed: number, reference: number): number {
  return ((observed - reference) / reference) * 100;
}

describe("C027 Lineweaver-Burk double reciprocal", () => {
  it("uses precomputed reciprocal columns because the reducer has no reciprocal/ratio transform", () => {
    expect(c027Lb.columns.map((entry) => entry.title)).toEqual([
      "inv_Substrate",
      "inv_V_rep1",
      "inv_V_rep2",
      "inv_V_rep3",
    ]);
    expect(Number(column(c027Lb, "inv_Substrate").values[0])).toBeCloseTo(10, 12);
    const rawV = Number(column(c027, "V_rep1").values[0]);
    expect(Number(column(c027Lb, "inv_V_rep1").values[0])).toBeCloseTo(
      1 / rawV,
      5,
    );

    // A generic "ratio" is just as unsupported as a reciprocal: the reducer
    // returns the identical project object, so a spreadsheet is required.
    const project = projectWith(c027);
    const after = projectReducer(project, {
      type: "column/addDerived",
      sheetId: c027.id,
      columnId: column(c027, "V_rep1").id,
      transform: "ratio" as ColumnTransform,
    });
    expect(after).toBe(project);
  });

  it("quantifies LB bias against the direct nonlinear fit", () => {
    const direct = stage1.get("c027_direct")!;
    const lb = stage1.get("c027_lb")!;
    const directVmax = estimate(direct, "Bmax");
    const directKm = estimate(direct, "Kd");
    const intercept = scalar(lb, "intercept");
    const slope = scalar(lb, "slope");
    const lbVmax = 1 / intercept;
    const lbKm = slope / intercept;

    expect(lbVmax).toBeCloseTo(33.3686, 3);
    expect(lbKm).toBeCloseTo(1.944248, 3);
    expect(scalar(lb, "r2")).toBeGreaterThan(0.99);

    const vmaxPct = percentError(lbVmax, directVmax.estimate);
    const kmPct = percentError(lbKm, directKm.estimate);
    expect(vmaxPct).toBeGreaterThan(0);
    expect(vmaxPct).toBeLessThan(10);
    expect(kmPct).toBeGreaterThan(0);
    expect(kmPct).toBeLessThan(10);
    // The bias is not merely theoretical: LB Vmax lies above the direct-fit
    // 95% CI, while Km remains inside it on this dataset.
    expect(lbVmax).toBeGreaterThan(directVmax.ciHigh);
    expect(lbKm).toBeGreaterThan(directKm.ciLow);
    expect(lbKm).toBeLessThan(directKm.ciHigh);

    // Delta-method 95% CI from the OLS covariance of (intercept, slope).
    const n = c027LbFlat.x.length;
    const xbar = mean(c027LbFlat.x);
    const sxx = c027LbFlat.x.reduce(
      (sum, value) => sum + (value - xbar) ** 2,
      0,
    );
    const residuals = lb.residuals as number[];
    const sigma2 =
      residuals.reduce((sum, value) => sum + value * value, 0) / (n - 2);
    const varIntercept = sigma2 * (1 / n + (xbar * xbar) / sxx);
    const varSlope = sigma2 / sxx;
    const covariance = (-sigma2 * xbar) / sxx;
    const gradVmax = [-1 / (intercept * intercept), 0];
    const gradKm = [
      -slope / (intercept * intercept),
      1 / intercept,
    ];
    const seVmax = Math.sqrt(
      gradVmax[0] ** 2 * varIntercept + gradVmax[1] ** 2 * varSlope,
    );
    const seKm = Math.sqrt(
      gradKm[0] ** 2 * varIntercept +
        gradKm[1] ** 2 * varSlope +
        2 * gradKm[0] * gradKm[1] * covariance,
    );
    const tCrit = 2.048407; // qt(0.975, df = 28)
    const lbVmaxCi: [number, number] = [
      lbVmax - tCrit * seVmax,
      lbVmax + tCrit * seVmax,
    ];
    const lbKmCi: [number, number] = [
      lbKm - tCrit * seKm,
      lbKm + tCrit * seKm,
    ];
    expect(lbVmaxCi[0]).toBeLessThan(lbVmax);
    expect(lbVmaxCi[1]).toBeGreaterThan(lbVmax);
    expect(lbKmCi[0]).toBeLessThan(lbKm);
    expect(lbKmCi[1]).toBeGreaterThan(lbKm);

    summary.c027 = {
      direct: { vmax: directVmax, km: directKm, r2: scalar(direct, "r2") },
      lineweaverBurk: {
        intercept,
        slope,
        vmax: lbVmax,
        km: lbKm,
        vmaxCi: lbVmaxCi,
        kmCi: lbKmCi,
        r2: scalar(lb, "r2"),
      },
      vmaxPercentError: vmaxPct,
      kmPercentError: kmPct,
      vmaxOutsideDirectCi: lbVmax > directVmax.ciHigh,
      kmInsideDirectCi: lbKm > directKm.ciLow && lbKm < directKm.ciHigh,
    };
  });

  it("plots the reciprocal observations and the R fitted line", () => {
    const lb = stage1.get("c027_lb")!;
    const table = makeTable("C027 LB plot", [
      { title: "1/[S]", kind: "x", values: c027LbFlat.x },
      { title: "Observed 1/v", kind: "y", values: c027LbFlat.y },
      { title: "LB fitted", kind: "y", values: lb.fitted as number[] },
    ]);
    const model = plot(
      graphSpec(
        table.columns[0].id,
        [table.columns[1].id, table.columns[2].id],
        "line",
      ),
      table,
    );
    expect(model.data).toHaveLength(2);
    expect((trace(model, 0) as Plotly.PlotData).name).toBe("Observed 1/v");
    expect((trace(model, 1) as Plotly.PlotData).name).toBe("LB fitted");
    expect(traceY(model, 0)).toHaveLength(30);
    expect(traceY(model, 1)).toHaveLength(30);
  });
});

/* ------------------------------------------------------------------ */
/* C028 — Eadie-Hofstee                                                */
/* ------------------------------------------------------------------ */

describe("C028 Eadie-Hofstee", () => {
  it("uses precomputed v/[S] ratio columns", () => {
    expect(c028Eh.columns.map((entry) => entry.title)).toEqual([
      "V_over_S_rep1",
      "V_over_S_rep2",
      "V_over_S_rep3",
      "V_rep1",
      "V_rep2",
      "V_rep3",
    ]);
    const s0 = Number(column(c028, "Substrate_uM").values[0]);
    const v0 = Number(column(c028, "V_rep1").values[0]);
    expect(Number(column(c028Eh, "V_over_S_rep1").values[0])).toBeCloseTo(
      v0 / s0,
      4,
    );
  });

  it("quantifies EH agreement with the direct nonlinear fit", () => {
    const direct = stage1.get("c028_direct")!;
    const eh = stage1.get("c028_eh")!;
    const directVmax = estimate(direct, "Bmax");
    const directKm = estimate(direct, "Kd");
    const ehVmax = scalar(eh, "intercept");
    const ehKm = -scalar(eh, "slope");

    expect(ehVmax).toBeCloseTo(32.34497, 3);
    expect(ehKm).toBeCloseTo(1.839776, 3);
    expect(scalar(eh, "r2")).toBeGreaterThan(0.98);

    const vmaxPct = percentError(ehVmax, directVmax.estimate);
    const kmPct = percentError(ehKm, directKm.estimate);
    expect(Math.abs(vmaxPct)).toBeLessThan(1);
    expect(Math.abs(kmPct)).toBeLessThan(1);

    // EH coefficient CIs map directly to the intercept and negated slope.
    const ehVmaxCi: [number, number] = [
      scalar(eh, "ciInterceptLow"),
      scalar(eh, "ciInterceptHigh"),
    ];
    const ehKmCi: [number, number] = [
      -scalar(eh, "ciSlopeHigh"),
      -scalar(eh, "ciSlopeLow"),
    ];
    expect(ehVmaxCi[0]).toBeLessThan(ehVmax);
    expect(ehVmaxCi[1]).toBeGreaterThan(ehVmax);
    expect(ehKmCi[0]).toBeLessThan(ehKm);
    expect(ehKmCi[1]).toBeGreaterThan(ehKm);

    summary.c028 = {
      direct: { vmax: directVmax, km: directKm, r2: scalar(direct, "r2") },
      eadieHofstee: {
        intercept: ehVmax,
        slope: scalar(eh, "slope"),
        vmax: ehVmax,
        km: ehKm,
        vmaxCi: ehVmaxCi,
        kmCi: ehKmCi,
        r2: scalar(eh, "r2"),
      },
      vmaxPercentError: vmaxPct,
      kmPercentError: kmPct,
      note: "No measurable attenuation in this low-noise, wide-[S] design; see findings for the errors-in-variables caveat.",
    };
  });

  it("plots the EH ratio-axis observations and fitted line", () => {
    const eh = stage1.get("c028_eh")!;
    const table = makeTable("C028 EH plot", [
      { title: "v/[S]", kind: "x", values: c028EhFlat.x },
      { title: "Observed v", kind: "y", values: c028EhFlat.y },
      { title: "EH fitted", kind: "y", values: eh.fitted as number[] },
    ]);
    const model = plot(
      graphSpec(
        table.columns[0].id,
        [table.columns[1].id, table.columns[2].id],
        "line",
      ),
      table,
    );
    expect(model.data).toHaveLength(2);
    expect(traceY(model, 0)).toHaveLength(30);
    expect(traceY(model, 1)).toHaveLength(30);
  });
});

/* ------------------------------------------------------------------ */
/* C029 — competitive inhibition                                       */
/* ------------------------------------------------------------------ */

describe("C029 competitive inhibition", () => {
  it("imports five inhibitor levels with eight substrate concentrations", () => {
    expect(c029.columns.map((entry) => entry.kind)).toEqual([
      "y",
      "x",
      "y",
      "y",
      "y",
    ]);
    expect(c029.columns[0].values).toHaveLength(40);
    expect([...new Set(c029.columns[0].values)]).toEqual([
      0,
      0.5,
      1,
      2,
      5,
    ]);
    for (const level of inhibitorLevels) {
      expect(c029Curves.get(level)!.x).toHaveLength(24);
    }
  });

  it("keeps Vmax unchanged while Km_app grows with inhibitor", () => {
    const kmApps: number[] = [];
    const vmaxes: number[] = [];
    for (const level of inhibitorLevels) {
      const fit = stage1.get(`c029_I${level}`)!;
      const vmax = estimate(fit, "Bmax");
      const km = estimate(fit, "Kd");
      expect(vmax.estimate).toBeGreaterThan(44);
      expect(vmax.estimate).toBeLessThan(46);
      expect(scalar(fit, "r2")).toBeGreaterThan(0.99);
      kmApps.push(km.estimate);
      vmaxes.push(vmax.estimate);
    }
    for (let index = 1; index < kmApps.length; index += 1) {
      expect(kmApps[index]).toBeGreaterThan(kmApps[index - 1]);
    }
    expect(Math.max(...vmaxes) - Math.min(...vmaxes)).toBeLessThan(0.5);
    expect(kmApps[0]).toBeCloseTo(1.988663, 3);
    expect(kmApps[4]).toBeCloseTo(11.81533, 3);
  });

  it("computes the dimensionally correct Ki, not the workflow's delta-Km", () => {
    const km0 = estimate(stage1.get("c029_I0")!, "Kd").estimate;
    const nonZero = inhibitorLevels.slice(1);
    const kmApps = nonZero.map(
      (level) => estimate(stage1.get(`c029_I${level}`)!, "Kd").estimate,
    );
    const deltaKm = kmApps.map((kmApp) => kmApp - km0);
    const properKi = nonZero.map(
      (level, index) => (level * km0) / (kmApps[index] - km0),
    );

    expect(deltaKm[0]).toBeCloseTo(1.123017, 3);
    expect(deltaKm[3]).toBeCloseTo(9.826667, 3);
    for (const ki of properKi) {
      expect(ki).toBeGreaterThan(0.8);
      expect(ki).toBeLessThan(1.2);
    }
    expect(mean(properKi)).toBeCloseTo(0.9656053, 3);

    const kiTest = stage2.get("c029_tt_ki")!;
    expect(scalar(kiTest, "p")).toBeLessThan(0.001);
    expect(scalar(kiTest, "ciLow")).toBeLessThan(1);
    expect(scalar(kiTest, "ciHigh")).toBeGreaterThan(1);
    expect(scalar(kiTest, "meanDiff")).toBeCloseTo(0.9656053, 3);

    // The text's "Ki = Km_app - Km" is a delta-Km, not Ki: it scales with
    // [I] and the one-sample test of those four values is not even
    // significant at 0.05, whereas the true Ki is recovered above.
    const deltaTest = stage2.get("c029_tt_delta")!;
    expect(scalar(deltaTest, "p")).toBeGreaterThan(0.05);
    expect(deltaTest.ciLow).toBeDefined();

    // Km_app = Km0 + (Km0/Ki)[I], so Ki = Km0/slope.
    const kmRegression = stage2.get("c029_kmapp_lr")!;
    const kmSlope = scalar(kmRegression, "slope");
    const kmIntercept = scalar(kmRegression, "intercept");
    expect(kmSlope).toBeGreaterThan(1.8);
    expect(kmSlope).toBeLessThan(2.2);
    expect(kmIntercept).toBeCloseTo(km0, 0);
    expect(scalar(kmRegression, "r2")).toBeGreaterThan(0.999);
    const kiFromSlope = km0 / kmSlope;
    expect(kiFromSlope).toBeGreaterThan(0.9);
    expect(kiFromSlope).toBeLessThan(1.1);

    summary.c029Ki = {
      km0,
      deltaKm,
      properKi,
      deltaTtest: deltaTest,
      kiTtest: kiTest,
      kmAppSlope: kmSlope,
      kmAppIntercept: kmIntercept,
      kiFromSlope,
    };
  });

  it("plots Km_app versus inhibitor with the fitted line", () => {
    const km0 = estimate(stage1.get("c029_I0")!, "Kd").estimate;
    const kmApps = inhibitorLevels.map(
      (level) => estimate(stage1.get(`c029_I${level}`)!, "Kd").estimate,
    );
    const regression = stage2.get("c029_kmapp_lr")!;
    const table = makeTable("C029 Kmapp plot", [
      { title: "Inhibitor_uM", kind: "x", values: inhibitorLevels },
      { title: "Km_app", kind: "y", values: kmApps },
      { title: "Linear fit", kind: "y", values: regression.fitted as number[] },
    ]);
    const model = plot(
      graphSpec(
        table.columns[0].id,
        [table.columns[1].id, table.columns[2].id],
        "line",
      ),
      table,
    );
    expect(model.data).toHaveLength(2);
    expect(traceY(model, 0)).toHaveLength(5);
    expect(traceY(model, 1)).toHaveLength(5);
    expect(kmApps[0]).toBeCloseTo(km0, 10);
  });
});

/* ------------------------------------------------------------------ */
/* C030 — allosteric sigmoid                                           */
/* ------------------------------------------------------------------ */

describe("C030 allosteric sigmoid", () => {
  it("imports the sigmoid substrate series", () => {
    expect(numbers(column(c030, "Substrate_uM"))).toHaveLength(10);
    expect(c030Flat.x).toHaveLength(30);
    // The lowest substrate concentrations are near the baseline, so a few
    // background-subtracted rates are slightly negative; that is realistic.
    expect(c030Flat.y.filter((value) => value > 0).length).toBeGreaterThan(25);
  });

  it("recovers Vmax, Khalf, and a Hill coefficient near 2.4", () => {
    const fit = stage1.get("c030_fit")!;
    const vmax = estimate(fit, "Vmax");
    const khalf = estimate(fit, "Khalf");
    const h = estimate(fit, "h");
    expect(vmax.estimate).toBeCloseTo(59.9145889, 3);
    expect(khalf.estimate).toBeCloseTo(2.9514847, 3);
    expect(h.estimate).toBeCloseTo(2.39319159, 3);
    expect(vmax.ciLow).toBeLessThan(60);
    expect(vmax.ciHigh).toBeGreaterThan(60);
    expect(khalf.ciLow).toBeLessThan(khalf.estimate);
    expect(khalf.ciHigh).toBeGreaterThan(khalf.estimate);
    // The 95% CI is narrow enough that it need not contain the nominal 3.0.
    expect(khalf.ciHigh).toBeGreaterThan(2.9);
    expect(h.ciLow).toBeLessThan(2.4);
    expect(h.ciHigh).toBeGreaterThan(2.4);
    expect(h.estimate).toBeGreaterThan(1);
    expect(scalar(fit, "r2")).toBeGreaterThan(0.999);
    expect(fit.converged).toBe(true);
    summary.c030 = { vmax, khalf, h, r2: scalar(fit, "r2") };
  });

  it("overlays the sigmoidal fit and checks the half-saturation point", () => {
    const fit = stage1.get("c030_fit")!;
    const vmax = estimate(fit, "Vmax").estimate;
    const khalf = estimate(fit, "Khalf").estimate;
    const h = estimate(fit, "h").estimate;
    const grid = Array.from(
      { length: 160 },
      (_, index) => 0.05 * Math.pow(50 / 0.05, index / 159),
    );
    const table = makeTable("C030 overlay", [
      { title: "Substrate_uM", kind: "x", values: [...c030Flat.x, ...grid] },
      {
        title: "Observed v",
        kind: "y",
        values: [...c030Flat.y, ...grid.map(() => null)],
      },
      {
        title: "Hill fit",
        kind: "y",
        values: [
          ...c030Flat.x.map(() => null),
          ...grid.map(
            (x) =>
              (vmax * Math.pow(x, h)) /
              (Math.pow(khalf, h) + Math.pow(x, h)),
          ),
        ],
      },
    ]);
    const model = plot(
      graphSpec(
        table.columns[0].id,
        [table.columns[1].id, table.columns[2].id],
        "line",
      ),
      table,
    );
    expect(model.data).toHaveLength(2);
    expect(traceY(model, 0)).toHaveLength(30);
    expect(traceY(model, 1)).toHaveLength(160);
    const halfIndex = grid.findIndex((x) => x >= khalf);
    expect(halfIndex).toBeGreaterThan(0);
    expect(traceY(model, 1)[halfIndex]).toBeCloseTo(vmax / 2, 0);
  });
});

/* ------------------------------------------------------------------ */
/* C031 — thermal stability                                            */
/* ------------------------------------------------------------------ */

describe("C031 thermal stability", () => {
  it("imports three independent melt curves per enzyme", () => {
    expect(c031.columns).toHaveLength(7);
    expect(numbers(column(c031, "Temp_C"))).toHaveLength(11);
    expect(c031Columns).toHaveLength(6);
  });

  it("fits a Gaussian Tm to every melt curve", () => {
    const tmA: number[] = [];
    const tmB: number[] = [];
    for (const title of c031Columns) {
      const fit = stage1.get(`c031_${title}`)!;
      const tm = estimate(fit, "mu");
      const amplitude = estimate(fit, "A");
      expect(amplitude.estimate).toBeGreaterThan(90);
      expect(amplitude.estimate).toBeLessThan(110);
      expect(scalar(fit, "r2")).toBeGreaterThan(0.99);
      if (title.startsWith("EnzA")) {
        expect(Math.abs(tm.estimate - 48)).toBeLessThan(0.5);
        tmA.push(tm.estimate);
      } else {
        expect(Math.abs(tm.estimate - 56)).toBeLessThan(0.5);
        tmB.push(tm.estimate);
      }
    }
    expect(mean(tmA)).toBeCloseTo(47.975717, 3);
    expect(mean(tmB)).toBeCloseTo(56.046693, 3);
    summary.c031Tm = { tmA, tmB };
  });

  it("finds a significant Tm difference with Welch's t-test", () => {
    const test = stage2.get("c031_tt")!;
    const difference = scalar(test, "meanDiff");
    expect(difference).toBeCloseTo(-8.070975, 3);
    expect(scalar(test, "p")).toBeLessThan(0.0001);
    expect(scalar(test, "ciHigh")).toBeLessThan(0);
    expect(scalar(test, "ciLow")).toBeCloseTo(-8.603776, 3);
    expect(scalar(test, "ciHigh")).toBeCloseTo(-7.538173, 3);
    summary.c031Ttest = test;
  });

  it("overlays both fitted melt curves with Tm markers", () => {
    const averageParam = (prefix: string, name: string): number =>
      mean(
        c031Columns
          .filter((title) => title.startsWith(prefix))
          .map((title) => estimate(stage1.get(`c031_${title}`)!, name).estimate),
      );
    const aA = averageParam("EnzA", "A");
    const aMu = averageParam("EnzA", "mu");
    const aSigma = averageParam("EnzA", "sigma");
    const bA = averageParam("EnzB", "A");
    const bMu = averageParam("EnzB", "mu");
    const bSigma = averageParam("EnzB", "sigma");
    const grid = Array.from({ length: 150 }, (_, index) => 20 + (50 * index) / 149);
    const table = makeTable("C031 melt fits", [
      { title: "Temp_C", kind: "x", values: grid },
      {
        title: "Enzyme A fit",
        kind: "y",
        values: grid.map(
          (x) => aA * Math.exp(-((x - aMu) ** 2) / (2 * aSigma ** 2)),
        ),
      },
      {
        title: "Enzyme B fit",
        kind: "y",
        values: grid.map(
          (x) => bA * Math.exp(-((x - bMu) ** 2) / (2 * bSigma ** 2)),
        ),
      },
    ]);
    const spec: GraphSpec = {
      ...graphSpec(
        table.columns[0].id,
        [table.columns[1].id, table.columns[2].id],
        "line",
      ),
      annotations: [
        { kind: "line", x: aMu, y: 0, x2: aMu, y2: 110, axis: "xy" },
        { kind: "line", x: bMu, y: 0, x2: bMu, y2: 110, axis: "xy" },
      ],
    };
    const model = plot(spec, table);
    expect(model.data).toHaveLength(2);
    expect(model.layout.shapes).toHaveLength(2);
    const aY = traceY(model, 0);
    const bY = traceY(model, 1);
    expect(grid[aY.indexOf(Math.max(...aY))]).toBeCloseTo(48, 0);
    expect(grid[bY.indexOf(Math.max(...bY))]).toBeCloseTo(56, 0);
  });
});

/* ------------------------------------------------------------------ */
/* C032 — pH optimum                                                   */
/* ------------------------------------------------------------------ */

describe("C032 pH optimum", () => {
  it("imports the pH 4-10 activity profile in triplicate", () => {
    expect(numbers(column(c032, "pH"))).toHaveLength(13);
    expect(c032Flat.x).toHaveLength(39);
  });

  it("recovers the Gaussian optimum and width", () => {
    const fit = stage1.get("c032_fit")!;
    const amplitude = estimate(fit, "A");
    const optimum = estimate(fit, "mu");
    const width = estimate(fit, "sigma");
    expect(amplitude.estimate).toBeCloseTo(100.4779786, 3);
    expect(optimum.estimate).toBeCloseTo(7.6019846, 3);
    expect(width.estimate).toBeCloseTo(0.794527, 3);
    expect(optimum.ciLow).toBeLessThan(7.6);
    expect(optimum.ciHigh).toBeGreaterThan(7.6);
    expect(scalar(fit, "r2")).toBeGreaterThan(0.99);
    summary.c032 = {
      amplitude,
      optimum,
      width,
      r2: scalar(fit, "r2"),
    };
  });

  it("plots the pH curve with a vertical line at the fitted optimum", () => {
    const fit = stage1.get("c032_fit")!;
    const amplitude = estimate(fit, "A").estimate;
    const optimum = estimate(fit, "mu").estimate;
    const width = estimate(fit, "sigma").estimate;
    const grid = Array.from({ length: 160 }, (_, index) => 4 + (6 * index) / 159);
    const table = makeTable("C032 pH fit", [
      { title: "pH", kind: "x", values: [...c032Flat.x, ...grid] },
      {
        title: "Observed activity",
        kind: "y",
        values: [...c032Flat.y, ...grid.map(() => null)],
      },
      {
        title: "Gaussian fit",
        kind: "y",
        values: [
          ...c032Flat.x.map(() => null),
          ...grid.map(
            (x) =>
              amplitude * Math.exp(-((x - optimum) ** 2) / (2 * width ** 2)),
          ),
        ],
      },
    ]);
    const spec: GraphSpec = {
      ...graphSpec(
        table.columns[0].id,
        [table.columns[1].id, table.columns[2].id],
        "line",
      ),
      annotations: [
        {
          kind: "line",
          x: optimum,
          y: 0,
          x2: optimum,
          y2: 110,
          axis: "xy",
        },
      ],
    };
    const model = plot(spec, table);
    expect(model.data).toHaveLength(2);
    expect(model.layout.shapes).toHaveLength(1);
    expect(traceY(model, 0)).toHaveLength(39);
    expect(traceY(model, 1)).toHaveLength(160);
  });
});

/* ------------------------------------------------------------------ */
/* C033 — progress curves and early windows                            */
/* ------------------------------------------------------------------ */

describe("C033 progress curves and early windows", () => {
  it("imports full curves plus a manually cut early-window sheet", () => {
    expect(numbers(column(c033Full, "Time_min"))).toHaveLength(15);
    expect(numbers(column(c033Early, "Time_min"))).toHaveLength(6);
    for (const columnTitle of ["Time_min", ...c033Substrates]) {
      expect(column(c033Early, columnTitle).values).toEqual(
        column(c033Full, columnTitle).values.slice(0, 6),
      );
    }
  });

  it("shows that whole-curve linreg underestimates the fastest initial rates", () => {
    const nominalV0 = [12, 8, 5, 3, 1.5];
    const earlySlopes: number[] = [];
    const fullSlopes: number[] = [];
    for (let index = 0; index < c033Substrates.length; index += 1) {
      const title = c033Substrates[index];
      const early = stage1.get(`c033_early_${title}`)!;
      const full = stage1.get(`c033_full_${title}`)!;
      const earlySlope = scalar(early, "slope");
      const fullSlope = scalar(full, "slope");
      expect(scalar(early, "ciSlopeLow")).toBeLessThan(earlySlope);
      expect(scalar(early, "ciSlopeHigh")).toBeGreaterThan(earlySlope);
      expect(scalar(early, "r2")).toBeGreaterThan(0.98);
      earlySlopes.push(earlySlope);
      fullSlopes.push(fullSlope);
    }
    expect(earlySlopes[0]).toBeCloseTo(11.13545, 2);
    expect(fullSlopes[0]).toBeCloseTo(6.630619, 3);
    expect(fullSlopes[0] / earlySlopes[0]).toBeLessThan(0.65);
    expect(fullSlopes[1] / earlySlopes[1]).toBeLessThan(0.8);
    expect(fullSlopes[2] / earlySlopes[2]).toBeLessThan(0.9);

    const earlyMae = mean(
      earlySlopes.map((slope, index) => Math.abs(slope - nominalV0[index])),
    );
    const fullMae = mean(
      fullSlopes.map((slope, index) => Math.abs(slope - nominalV0[index])),
    );
    expect(earlyMae).toBeLessThan(fullMae);
    summary.c033 = {
      nominalV0,
      earlySlopes,
      fullSlopes,
      fullOverEarly: fullSlopes.map((slope, index) => slope / earlySlopes[index]),
      earlyMae,
      fullMae,
    };
  });

  it("documents that linreg has no first-N/row-range request parameter", () => {
    const fullRequest = staticRequests.find(
      (request) => request.key === "c033_full_S1_product",
    )!;
    expect(Object.keys(fullRequest.params).sort()).toEqual([
      "ciWidth",
      "x",
      "y",
    ]);
    const earlyRequest = staticRequests.find(
      (request) => request.key === "c033_early_S1_product",
    )!;
    expect((earlyRequest.params.x as number[]).length).toBe(6);
    expect((fullRequest.params.x as number[]).length).toBe(15);
  });

  it("plots the full curve with whole-curve and early-window fits", () => {
    const title = "S1_product";
    const early = stage1.get(`c033_early_${title}`)!;
    const full = stage1.get(`c033_full_${title}`)!;
    const fullTimes = numbers(column(c033Full, "Time_min"));
    const earlyTimes = numbers(column(c033Early, "Time_min"));
    const table = makeTable("C033 S1 fits", [
      {
        title: "Time_min",
        kind: "x",
        values: [...fullTimes, ...fullTimes.slice(0, 6), ...earlyTimes],
      },
      {
        title: "Observed product",
        kind: "y",
        values: [
          ...numbers(column(c033Full, title)),
          ...Array(12).fill(null),
        ],
      },
      {
        title: "Whole-curve fit",
        kind: "y",
        values: [
          ...(full.fitted as number[]),
          ...Array(12).fill(null),
        ],
      },
      {
        title: "Early-window fit",
        kind: "y",
        values: [
          ...Array(15).fill(null),
          ...(early.fitted as number[]),
        ],
      },
    ]);
    const model = plot(
      graphSpec(
        table.columns[0].id,
        [table.columns[1].id, table.columns[2].id, table.columns[3].id],
        "line",
      ),
      table,
    );
    expect(model.data).toHaveLength(3);
    expect(traceY(model, 0)).toHaveLength(15);
    expect(traceY(model, 1)).toHaveLength(15);
    expect(traceY(model, 2)).toHaveLength(6);
  });
});

/* ------------------------------------------------------------------ */
/* C034 — single-turnover kcat/KM                                      */
/* ------------------------------------------------------------------ */

describe("C034 single-turnover kcat/KM", () => {
  it("imports WT and mutant progress curves at five enzyme levels", () => {
    expect(c034Wt.columns).toHaveLength(6);
    expect(c034Mut.columns).toHaveLength(6);
    expect(numbers(column(c034Wt, "Time_min"))).toHaveLength(17);
    expect(enzymeLevels.map((level) => `E_${String(level).replace(".", "p")}`))
      .toEqual(["E_0p02", "E_0p05", "E_0p1", "E_0p2", "E_0p5"]);
  });

  it("converts exponentialDecay lrc to kobs and shows WT is faster", () => {
    const wtKobs: number[] = [];
    const mutKobs: number[] = [];
    for (const level of enzymeLevels) {
      const suffix = `E_${String(level).replace(".", "p")}`;
      const wtLrc = estimate(stage1.get(`c034_wt_${suffix}`)!, "lrc");
      const mutLrc = estimate(stage1.get(`c034_mut_${suffix}`)!, "lrc");
      const wt = Math.exp(wtLrc.estimate);
      const mut = Math.exp(mutLrc.estimate);
      expect(wt).toBeGreaterThan(mut);
      expect(Math.exp(wtLrc.ciLow)).toBeLessThan(wt);
      expect(Math.exp(wtLrc.ciHigh)).toBeGreaterThan(wt);
      wtKobs.push(wt);
      mutKobs.push(mut);
    }
    expect(wtKobs[0]).toBeCloseTo(0.03491625, 6);
    expect(wtKobs[4]).toBeCloseTo(0.6015332, 5);
    expect(mutKobs[4]).toBeCloseTo(0.2312644, 5);
    for (let index = 1; index < enzymeLevels.length; index += 1) {
      expect(wtKobs[index]).toBeGreaterThan(wtKobs[index - 1]);
      expect(mutKobs[index]).toBeGreaterThan(mutKobs[index - 1]);
    }
    summary.c034Kobs = { enzymeLevels, wtKobs, mutKobs };
  });

  it("regresses kobs on [E] and compares WT/mutant slopes", () => {
    const wt = stage2.get("c034_wt_lr")!;
    const mut = stage2.get("c034_mut_lr")!;
    const wtSlope = scalar(wt, "slope");
    const mutSlope = scalar(mut, "slope");
    expect(wtSlope).toBeCloseTo(1.180625, 4);
    expect(mutSlope).toBeCloseTo(0.4419899, 4);
    expect(scalar(wt, "ciSlopeLow")).toBeCloseTo(1.176068, 4);
    expect(scalar(wt, "ciSlopeHigh")).toBeCloseTo(1.185182, 4);
    expect(scalar(mut, "ciSlopeLow")).toBeCloseTo(0.4405937, 4);
    expect(scalar(mut, "ciSlopeHigh")).toBeCloseTo(0.4433861, 4);
    expect(scalar(wt, "r2")).toBeGreaterThan(0.9999);
    expect(scalar(mut, "r2")).toBeGreaterThan(0.9999);
    expect(wtSlope / mutSlope).toBeGreaterThan(2.5);
    expect(wtSlope / mutSlope).toBeLessThan(2.85);
    expect(scalar(wt, "intercept")).toBeCloseTo(0.01092591, 4);
    expect(scalar(mut, "intercept")).toBeCloseTo(0.01028642, 4);
  });

  it("confirms unequal slopes with an ANCOVA interaction", () => {
    const ancova = stage2.get("c034_ancova")!;
    const rows = ancova.coefTable as RResult[];
    const interaction = rows.find((row) => row.name === "x:grpWT");
    expect(interaction).toBeDefined();
    const wtSlope = scalar(stage2.get("c034_wt_lr")!, "slope");
    const mutSlope = scalar(stage2.get("c034_mut_lr")!, "slope");
    expect(Number(interaction!.estimate)).toBeCloseTo(wtSlope - mutSlope, 8);
    expect(Number(interaction!.p)).toBeLessThan(1e-10);
    summary.c034Ancova = ancova;
  });

  it("plots kobs versus [E] with both fitted lines", () => {
    const wt = stage2.get("c034_wt_lr")!;
    const mut = stage2.get("c034_mut_lr")!;
    const wtKobs = enzymeLevels.map((level) => {
      const suffix = `E_${String(level).replace(".", "p")}`;
      return Math.exp(estimate(stage1.get(`c034_wt_${suffix}`)!, "lrc").estimate);
    });
    const mutKobs = enzymeLevels.map((level) => {
      const suffix = `E_${String(level).replace(".", "p")}`;
      return Math.exp(estimate(stage1.get(`c034_mut_${suffix}`)!, "lrc").estimate);
    });
    const table = makeTable("C034 kobs plot", [
      { title: "Enzyme_uM", kind: "x", values: [...enzymeLevels, ...enzymeLevels] },
      {
        title: "WT kobs",
        kind: "y",
        values: [...wtKobs, ...Array(enzymeLevels.length).fill(null)],
      },
      {
        title: "WT fit",
        kind: "y",
        values: [...(wt.fitted as number[]), ...Array(enzymeLevels.length).fill(null)],
      },
      {
        title: "Mutant kobs",
        kind: "y",
        values: [...Array(enzymeLevels.length).fill(null), ...mutKobs],
      },
      {
        title: "Mutant fit",
        kind: "y",
        values: [...Array(enzymeLevels.length).fill(null), ...(mut.fitted as number[])],
      },
    ]);
    const model = plot(
      graphSpec(
        table.columns[0].id,
        table.columns.slice(1).map((entry) => entry.id),
        "line",
      ),
      table,
    );
    expect(model.data).toHaveLength(4);
    expect((trace(model, 0) as Plotly.PlotData).name).toBe("WT kobs");
    expect((trace(model, 3) as Plotly.PlotData).name).toBe("Mutant fit");
    for (let index = 0; index < 4; index += 1) {
      expect(traceY(model, index)).toHaveLength(5);
    }
  });
});
