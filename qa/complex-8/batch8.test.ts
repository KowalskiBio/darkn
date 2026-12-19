/**
 * Overnight QA campaign — batch 8: workflows C071-C078 (omics & multi-factor
 * designs), from qa/approaches_complex.txt.
 *
 * Real path exercised throughout:
 *   CSV fixture -> parseDelimitedText/buildDataSheet (real import)
 *   -> projectReducer derived columns (native log10/ln/zScore/percentOfMax
 *      probes) and explicit manual computed columns for log2, ratios to an
 *      internal standard, percentages, reshaping, PCA scores and fold changes
 *   -> buildAnalysisRequest (real t-test matrix, ANOVA, PCA, GOF, contingency,
 *      repeated/mixed and method-comparison contracts)
 *   -> r/darkn.R over the stdio protocol (real R dispatch)
 *   -> buildPlotModel (real graphs.ts: bar, grouped bar, line, scatter,
 *      box) and ResultsView rendering.
 *
 * r/darkn.R is READ-ONLY. Unsupported spreadsheet operations are materialized
 * as ordinary computed columns and identified as manual workarounds. Numeric
 * evidence is written to out/summary.json; independent base-R checks live in
 * batch8.R.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildAnalysisRequest,
  chainableRoles,
  isChainableMethod,
  methodById,
  ttestMatrixFamilySize,
  ttestMatrixPairsFor,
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
  type SheetResults,
  type TableKind,
} from "../../src/lib/model";
import { buildProjectReport } from "../../src/lib/report";
import { projectReducer } from "../../src/state/projectReducer";
import type { ColumnTransform } from "../../src/lib/transforms";

const REPO_ROOT = join(__dirname, "..", "..");
const FIXTURES = join(REPO_ROOT, "qa", "complex-8", "fixtures");
const OUT_DIR = join(REPO_ROOT, "qa", "complex-8", "out");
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

beforeAll(() => {
  const raw = runRRaw(requests);
  const byId = new Map<number, REnvelope>();
  for (const envelope of raw) byId.set(envelope.id, envelope);
  requests.forEach((request, index) => {
    const envelope = byId.get(index + 1);
    if (envelope === undefined) {
      throw new Error(`missing R response for ${request.key}`);
    }
    envelopes.set(request.key, envelope);
  });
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
    id: "qa-complex-8",
    name: "QA complex 8",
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

function comparisonRow(result: RResult, group1: string, group2: string): RResult {
  const row = (result.comparisons as RResult[]).find(
    (entry) =>
      (entry.group1 === group1 && entry.group2 === group2) ||
      (entry.group1 === group2 && entry.group2 === group1),
  );
  if (row === undefined) {
    throw new Error(`missing comparison ${group1} / ${group2}`);
  }
  return row;
}

const evidence: Record<string, unknown> = {
  batch: "complex-8",
  workflows: "C071-C078",
  generatedAt: new Date().toISOString(),
};

/* ------------------------------- C071 ------------------------------ */
// RNA-seq subset validation. Native log2 is absent from the transform engine,
// so log2(count) is materialized as one computed column per gene/condition.
// The new pairing modes are essential: 40 columns have 780 all-pairs tests,
// but only 20 gene-wise comparisons.
const c071 = importCsv(
  "c071_rnaseq_normalized_counts.csv",
  "C071 RNA-seq normalized counts",
  ["label", "label", "y", "y"],
);
const c071Published = importCsv(
  "c071_published_de.csv",
  "C071 published DE list",
  ["label", "y", "label"],
);
const c071Genes = Array.from(
  { length: 20 },
  (_, i) => `G${String(i + 1).padStart(2, "0")}`,
);
const c071Conditions = ["Control", "Treated"];
const c071Counts = c071.columns.map((c) => c.values);
let c071Project = projectWith(c071);
const c071Ids: string[] = [];
const c071Log2: Record<string, Record<string, number[]>> = {};
for (const gene of c071Genes) {
  c071Log2[gene] = {};
  for (const condition of c071Conditions) {
    const values: number[] = [];
    for (let row = 0; row < c071Counts[0].length; row += 1) {
      if (c071Counts[0][row] === gene && c071Counts[1][row] === condition) {
        values.push(Math.log2(Number(c071Counts[3][row])));
      }
    }
    c071Log2[gene][condition] = values;
    const appended = appendComputedColumn(
      c071Project,
      c071.id,
      `${gene}_${condition}`,
      values,
    );
    c071Project = appended.project;
    c071Ids.push(appended.columnId);
  }
}
const c071Table = sheetOf(c071Project, c071.id);
// Native transform probe: log10/ln/zScore/percentOfMax exist; log2 does not.
const c071NativeLog10 = addDerived(
  c071Project,
  c071.id,
  column(c071Table, "NormalizedCount").id,
  "log10",
);
c071Project = c071NativeLog10.project;
const c071BeforeInvalid = sheetOf(c071Project, c071.id).columns.length;
const c071InvalidLog2 = projectReducer(c071Project, {
  type: "column/addDerived",
  sheetId: c071.id,
  columnId: column(c071Table, "NormalizedCount").id,
  transform: "log2" as unknown as ColumnTransform,
});
const c071AfterInvalid = sheetOf(c071InvalidLog2, c071.id).columns.length;

add(
  analysisRequest(
    "c071_suffix",
    "ttestMatrix",
    c071Table,
    { many: c071Ids },
    { pAdj: "bh", ttestMatrixPairMode: "suffix" },
  ),
);
add(
  analysisRequest(
    "c071_consecutive",
    "ttestMatrix",
    c071Table,
    { many: c071Ids },
    { pAdj: "bh", ttestMatrixPairMode: "consecutive" },
  ),
);
add(
  analysisRequest(
    "c071_all",
    "ttestMatrix",
    c071Table,
    { many: c071Ids },
    { pAdj: "bh", ttestMatrixPairMode: "all" },
  ),
);

/* ------------------------------- C072 ------------------------------ */
// Targeted metabolomics: 8 metabolite areas share the internal-standard
// response. Ratios are manual computed columns (no native ratio transform).
const c072 = importCsv(
  "c072_metabolomics_peak_areas.csv",
  "C072 metabolomics peak areas",
  ["label", "label", "label", "y", ...Array(8).fill("y")],
);
const c072Metabolites = Array.from(
  { length: 8 },
  (_, i) => `M${String(i + 1).padStart(2, "0")}`,
);
let c072Project = projectWith(c072);
const c072RatioIds: Record<string, string> = {};
const c072Ratios: Record<string, number[]> = {};
const c072Is = numbers(column(c072, "IS_Area"));
for (const metabolite of c072Metabolites) {
  const area = numbers(column(c072, `${metabolite}_Area`));
  // Scale by the nominal IS area so values remain in a familiar intensity
  // range; this constant cancels in group comparisons.
  const ratio = area.map((value, index) => (value / c072Is[index]) * 100000);
  c072Ratios[metabolite] = ratio;
  const appended = appendComputedColumn(
    c072Project,
    c072.id,
    `${metabolite}_per_IS`,
    ratio,
  );
  c072Project = appended.project;
  c072RatioIds[metabolite] = appended.columnId;
}
const c072Table = sheetOf(c072Project, c072.id);
const c072Batch = column(c072Table, "Batch").values.map(String);
const c072Batches = ["B1", "B2", "B3"];
const c072RawBatchTable = makeTable("C072 M01 raw area by batch", [
  ...c072Batches.map((batch) => ({
    title: batch,
    kind: "y" as const,
    values: numbers(column(c072Table, "M01_Area")).filter(
      (_, index) => c072Batch[index] === batch,
    ),
  })),
]);
const c072BatchTable = makeTable("C072 M01 normalized by batch", [
  ...c072Batches.map((batch) => ({
    title: batch,
    kind: "y" as const,
    values: c072Ratios.M01.filter((_, index) => c072Batch[index] === batch),
  })),
]);
add(
  analysisRequest("c072_raw_batch_anova", "anovaOne", c072RawBatchTable, {
    many: c072RawBatchTable.columns.map((c) => c.id),
  }),
);
add(
  analysisRequest("c072_batch_anova", "anovaOne", c072BatchTable, {
    many: c072BatchTable.columns.map((c) => c.id),
  }),
);
add(
  analysisRequest("c072_twoway", "anovaTwo", c072Table, {
    primary: c072RatioIds.M01,
    secondary: column(c072Table, "Batch").id,
    tertiary: column(c072Table, "Group").id,
  }),
);
add(
  analysisRequest(
    "c072_pca",
    "pca",
    c072Table,
    { many: c072Metabolites.map((m) => c072RatioIds[m]) },
    { pcaScale: "unit" },
  ),
);
const c072GroupBox = graphSpec(
  "groupedBar",
  null,
  ["M01", "M03", "M06"].map((m) => c072RatioIds[m]),
  column(c072Table, "Batch").id,
);

/* ------------------------------- C073 ------------------------------ */
// Lipidomics PCA: time the real 12 x 40 import, plus a 240 x 120 stress file
// through the same parser. Unit-scaled PCA is run on the 40 lipid columns.
const c073Started = performance.now();
const c073Parsed = parseDelimitedText(
  readFileSync(join(FIXTURES, "c073_lipidomics_12x40.csv"), "utf8"),
);
const c073ParseMs = performance.now() - c073Started;
const c073BuildStarted = performance.now();
const c073 = buildDataSheet(c073Parsed, {
  title: "C073 lipidomics 12x40",
  tableKind: "column",
  hasX: false,
  kinds: ["label", "label", ...Array(40).fill("y")],
});
const c073BuildMs = performance.now() - c073BuildStarted;

const c073StressStarted = performance.now();
const c073StressParsed = parseDelimitedText(
  readFileSync(join(FIXTURES, "c073_lipidomics_stress_240x120.csv"), "utf8"),
);
const c073StressParseMs = performance.now() - c073StressStarted;
const c073StressBuildStarted = performance.now();
const c073Stress = buildDataSheet(c073StressParsed, {
  title: "C073 lipidomics stress 240x120",
  tableKind: "column",
  hasX: false,
  kinds: ["label", "label", ...Array(120).fill("y")],
});
const c073StressBuildMs = performance.now() - c073StressBuildStarted;
evidence.c073ParseTimings = {
  lipid12x40: {
    parseMs: c073ParseMs,
    buildMs: c073BuildMs,
    rows: c073.columns[0].values.length,
    columns: c073.columns.length,
  },
  lipidStress240x120: {
    parseMs: c073StressParseMs,
    buildMs: c073StressBuildMs,
    rows: c073Stress.columns[0].values.length,
    columns: c073Stress.columns.length,
  },
};
const c073Lipids = Array.from(
  { length: 40 },
  (_, i) => `L${String(i + 1).padStart(2, "0")}`,
);
const c073Ids = c073Lipids.map((lipid) => column(c073, lipid).id);
add(
  analysisRequest(
    "c073_pca",
    "pca",
    c073,
    { many: c073Ids },
    { pcaScale: "unit" },
  ),
);
const c073Project = projectWith(c073);

/* ------------------------------- C074 ------------------------------ */
// Label-free proteomics: log2 is a manual computed column per protein and
// condition. Suffix pairing gives 24 protein-wise tests; the historical
// all-pairs default would run 1128 comparisons over 48 columns.
const c074 = importCsv(
  "c074_proteomics_intensities.csv",
  "C074 proteomics intensities",
  ["label", "label", "y", "y"],
);
const c074Proteins = Array.from(
  { length: 24 },
  (_, i) => `P${String(i + 1).padStart(2, "0")}`,
);
let c074Project = projectWith(c074);
const c074Ids: string[] = [];
const c074Log2: Record<string, Record<string, number[]>> = {};
for (const protein of c074Proteins) {
  c074Log2[protein] = {};
  for (const condition of c071Conditions) {
    const values: number[] = [];
    for (let row = 0; row < c074.columns[0].values.length; row += 1) {
      if (
        c074.columns[0].values[row] === protein &&
        c074.columns[1].values[row] === condition
      ) {
        values.push(Math.log2(Number(c074.columns[3].values[row])));
      }
    }
    c074Log2[protein][condition] = values;
    const appended = appendComputedColumn(
      c074Project,
      c074.id,
      `${protein}_${condition}`,
      values,
    );
    c074Project = appended.project;
    c074Ids.push(appended.columnId);
  }
}
const c074Table = sheetOf(c074Project, c074.id);
add(
  analysisRequest(
    "c074_suffix",
    "ttestMatrix",
    c074Table,
    { many: c074Ids },
    { pAdj: "bh", ttestMatrixPairMode: "suffix" },
  ),
);
add(
  analysisRequest(
    "c074_all",
    "ttestMatrix",
    c074Table,
    { many: c074Ids },
    { pAdj: "bh", ttestMatrixPairMode: "all" },
  ),
);

/* ------------------------------- C075 ------------------------------ */
// Phosphoproteomics time course: log2 intensity is manual; wide repeated-
// measures tables and long mixed-model tables are explicit reshapes.
const c075 = importCsv(
  "c075_phospho_timecourse.csv",
  "C075 phospho time course",
  ["label", "label", "y", "y"],
);
let c075Project = projectWith(c075);
const c075Log2Values = numbers(column(c075, "Intensity")).map((v) =>
  Math.log2(v),
);
const c075Log2 = appendComputedColumn(
  c075Project,
  c075.id,
  "log2_Intensity",
  c075Log2Values,
);
c075Project = c075Log2.project;
const c075Table = sheetOf(c075Project, c075.id);
const c075Sites = Array.from(
  { length: 8 },
  (_, i) => `S${String(i + 1).padStart(2, "0")}`,
);
const c075Times = [0, 5, 15, 30, 60, 120];
const c075Wide: Record<string, SheetData> = {};
const c075Long: Record<string, SheetData> = {};
for (const site of c075Sites) {
  const siteRows: number[] = [];
  for (let row = 0; row < c075Table.columns[0].values.length; row += 1) {
    if (c075Table.columns[0].values[row] === site) siteRows.push(row);
  }
  const subjects = ["Subj1", "Subj2", "Subj3", "Subj4"];
  const timeColumns = c075Times.map((time) => ({
    title: `T${time}`,
    kind: "y" as const,
    values: subjects.map((subject) => {
      const row = siteRows.find(
        (index) =>
          c075Table.columns[1].values[index] === subject &&
          Number(c075Table.columns[2].values[index]) === time,
      );
      if (row === undefined) throw new Error(`missing ${site} ${subject} ${time}`);
      return Number(c075Table.columns[4].values[row]);
    }),
  }));
  c075Wide[site] = makeTable(`C075 ${site} wide log2`, [
    { title: "Subject", kind: "label", values: subjects },
    ...timeColumns,
  ]);
  c075Long[site] = makeTable(`C075 ${site} long log2`, [
    {
      title: "log2Intensity",
      kind: "y",
      values: siteRows.map((row) => Number(c075Table.columns[4].values[row])),
    },
    {
      title: "Time",
      kind: "label",
      values: siteRows.map((row) => `T${c075Table.columns[2].values[row]}`),
    },
    {
      title: "Subject",
      kind: "label",
      values: siteRows.map((row) => String(c075Table.columns[1].values[row])),
    },
  ]);
  add(
    analysisRequest(`c075_rm_${site}`, "anovaRepeated", c075Wide[site], {
      many: c075Wide[site].columns.slice(1).map((c) => c.id),
      subject: c075Wide[site].columns[0].id,
    }),
  );
  add(
    analysisRequest(`c075_mixed_${site}`, "mixedModel", c075Long[site], {
      primary: c075Long[site].columns[0].id,
      secondary: c075Long[site].columns[1].id,
      subject: c075Long[site].columns[2].id,
    }),
  );
}

/* ------------------------------- C076 ------------------------------ */
// 16S relative abundance: row totals and proportions are manual computed
// columns. GOF requires integer observed counts; expected probabilities are
// normalized to the observed total by the real builder/R method.
const c076 = importCsv(
  "c076_16s_counts.csv",
  "C076 16S phylum counts",
  ["label", "label", ...Array(5).fill("y")],
);
const c076Phyla = [
  "Firmicutes",
  "Bacteroidetes",
  "Proteobacteria",
  "Actinobacteria",
  "Verrucomicrobia",
];
let c076Project = projectWith(c076);
const c076CountMatrix = c076Phyla.map((phylum) =>
  numbers(column(c076, phylum)),
);
const c076Totals = c076CountMatrix[0].map((_, row) =>
  c076CountMatrix.reduce((sum, values) => sum + values[row], 0),
);
const c076ProportionIds: Record<string, string> = {};
const c076Proportions: Record<string, number[]> = {};
for (let p = 0; p < c076Phyla.length; p += 1) {
  const phylum = c076Phyla[p];
  const proportions = c076CountMatrix[p].map(
    (value, row) => value / c076Totals[row],
  );
  c076Proportions[phylum] = proportions;
  const appended = appendComputedColumn(
    c076Project,
    c076.id,
    `${phylum}_proportion`,
    proportions,
  );
  c076Project = appended.project;
  c076ProportionIds[phylum] = appended.columnId;
}
const c076Table = sheetOf(c076Project, c076.id);
const c076Treatment = column(c076Table, "Treatment").values.map(String);
const c076Treatments = ["Control", "Antibiotic", "Probiotic"];
const c076ControlIdx = c076Treatment
  .map((value, index) => (value === "Control" ? index : -1))
  .filter((index) => index >= 0);
const c076ControlComposition = c076Phyla.map((phylum) =>
  mean(c076ControlIdx.map((index) => c076Proportions[phylum][index])),
);
const c076Pooled: Record<string, number[]> = {};
for (const treatment of c076Treatments) {
  const indices = c076Treatment
    .map((value, index) => (value === treatment ? index : -1))
    .filter((index) => index >= 0);
  c076Pooled[treatment] = c076Phyla.map((phylum) =>
    indices.reduce((sum, index) => sum + c076Proportions[phylum][index] * c076Totals[index], 0),
  );
}
// Pooled observed values are sums of integer counts (up to floating error);
// round them so they remain valid GOF counts.
for (const treatment of c076Treatments) {
  c076Pooled[treatment] = c076Pooled[treatment].map((value) =>
    Math.round(value),
  );
}
const c076GofTable = makeTable("C076 GOF counts", [
  { title: "Phylum", kind: "label", values: c076Phyla },
  ...c076Treatments.map((treatment) => ({
    title: `${treatment}_observed`,
    kind: "y" as const,
    values: c076Pooled[treatment],
  })),
  {
    title: "Control_expected_probability",
    kind: "y",
    values: c076ControlComposition,
  },
]);
for (const treatment of c076Treatments) {
  add(
    analysisRequest(`c076_gof_${treatment}`, "gofChisq", c076GofTable, {
      primary: column(c076GofTable, `${treatment}_observed`).id,
      secondary: column(c076GofTable, "Control_expected_probability").id,
    }),
  );
}
// Scale probe: integer x10 counts must scale chi-square tenfold.
const c076ScaledTable = makeTable("C076 GOF scale probe", [
  { title: "Phylum", kind: "label", values: c076Phyla },
  {
    title: "Control_x10",
    kind: "y",
    values: c076Pooled.Control.map((value) => value * 10),
  },
  {
    title: "Control_expected_probability",
    kind: "y",
    values: c076ControlComposition,
  },
]);
add(
  analysisRequest("c076_gof_scaled_x10", "gofChisq", c076ScaledTable, {
    primary: c076ScaledTable.columns[1].id,
    secondary: c076ScaledTable.columns[2].id,
  }),
);
// Raw R error probe: proportions are not counts.
add({
  key: "c076_gof_proportions_raw",
  method: "gofChisq",
  params: {
    observed: c076ControlComposition,
    expected: c076ControlComposition,
    expectedType: "auto",
  },
});
// Dominant-phylum contingency table (manual per-sample argmax).
const c076Dominant = c076CountMatrix[0].map((_, row) => {
  let best = 0;
  for (let p = 1; p < c076Phyla.length; p += 1) {
    if (c076CountMatrix[p][row] > c076CountMatrix[best][row]) best = p;
  }
  return c076Phyla[best];
});
const c076DominantTable = makeTable("C076 dominant phyla", [
  { title: "Treatment", kind: "label", values: c076Treatment },
  { title: "Dominant", kind: "label", values: c076Dominant },
]);
add(
  analysisRequest("c076_contingency", "contingency", c076DominantTable, {
    primary: c076DominantTable.columns[0].id,
    secondary: c076DominantTable.columns[1].id,
  }),
);
const c076GroupBox = graphSpec(
  "groupedBar",
  null,
  c076Phyla.map((phylum) => c076ProportionIds[phylum]),
  column(c076Table, "Treatment").id,
);

/* ------------------------------- C077 ------------------------------ */
// Cross-platform validation on log2 fold changes. Deming, Passing-Bablok and
// Bland-Altman are all native R methods; graphs use materialized fitted
// values because there is no results-to-table conversion.
const c077 = importCsv(
  "c077_cross_platform_log2fc.csv",
  "C077 cross-platform log2FC",
  ["label", "y", "y"],
);
const c077Array = column(c077, "Microarray_log2FC").id;
const c077Qpcr = column(c077, "qPCR_log2FC").id;
add(
  analysisRequest("c077_paired", "ttestPaired", c077, {
    primary: c077Array,
    secondary: c077Qpcr,
  }),
);
add(
  analysisRequest("c077_deming", "deming", c077, {
    primary: c077Array,
    secondary: c077Qpcr,
  }),
);
add(
  analysisRequest("c077_pb", "passingBablok", c077, {
    primary: c077Array,
    secondary: c077Qpcr,
  }),
);
add(
  analysisRequest("c077_ba", "blandAltman", c077, {
    primary: c077Array,
    secondary: c077Qpcr,
  }),
);

/* ------------------------------- C078 ------------------------------ */
// Flow panel: log2 MFI per marker/group, suffix-paired t-test matrix with
// Holm. There is no heatmap graph type, so grouped multi-series bars are the
// heatmap-style summary workaround.
const c078 = importCsv(
  "c078_flow_panel.csv",
  "C078 flow panel",
  ["label", "label", ...Array(8).fill("y")],
);
const c078Markers = ["CD3", "CD4", "CD8", "CD19", "CD56", "HLADR", "PD1", "Ki67"];
let c078Project = projectWith(c078);
const c078Ids: string[] = [];
const c078Log2: Record<string, Record<string, number[]>> = {};
for (const marker of c078Markers) {
  c078Log2[marker] = {};
  for (const group of ["Control", "Treated"]) {
    const values: number[] = [];
    for (let row = 0; row < c078.columns[0].values.length; row += 1) {
      if (c078.columns[1].values[row] === group) {
        values.push(Math.log2(Number(column(c078, marker).values[row])));
      }
    }
    c078Log2[marker][group] = values;
    const appended = appendComputedColumn(
      c078Project,
      c078.id,
      `${marker}_${group}`,
      values,
    );
    c078Project = appended.project;
    c078Ids.push(appended.columnId);
  }
}
const c078Table = sheetOf(c078Project, c078.id);
add(
  analysisRequest(
    "c078_holm",
    "ttestMatrix",
    c078Table,
    { many: c078Ids },
    { pAdj: "holm", ttestMatrixPairMode: "suffix" },
  ),
);
const c078GroupBox = graphSpec(
  "groupedBar",
  null,
  c078Markers.map((marker) => column(c078Table, marker).id),
  column(c078Table, "Group").id,
);

/* ------------------------------------------------------------------ */
/* tests                                                              */
/* ------------------------------------------------------------------ */

describe("C071 RNA-seq subset validation", () => {
  it("uses real import, native transforms, and manual log2 computed columns", () => {
    expect(c071.columns.map((c) => c.title)).toEqual([
      "Gene",
      "Condition",
      "Replicate",
      "NormalizedCount",
    ]);
    expect(c071.columns[0].values).toHaveLength(160);
    expect(c071Log2.G01.Control).toHaveLength(4);
    expect(c071Log2.G01.Control[0]).toBeCloseTo(
      Math.log2(Number(c071.columns[3].values[0])),
      12,
    );
    expect(numbers(c071NativeLog10.column)[0]).toBeCloseTo(
      Math.log10(Number(c071.columns[3].values[0])),
      12,
    );
    // The reducer silently ignores an unsupported log2 transform request;
    // there is no native log2 derived column.
    expect(c071AfterInvalid).toBe(c071BeforeInvalid);
    expect(
      sheetOf(c071InvalidLog2, c071.id).columns.some(
        (entry) => entry.derivedFrom?.transform === ("log2" as never),
      ),
    ).toBe(false);
    expect(c071Ids).toHaveLength(40);
  });

  it("distinguishes 20 gene-wise pairs from the 780-test all-pairs family", () => {
    const names = c071Genes.flatMap((gene) =>
      c071Conditions.map((condition) => ({ name: `${gene}_${condition}` })),
    );
    expect(ttestMatrixPairsFor(names, "suffix")).toHaveLength(20);
    expect(ttestMatrixPairsFor(names, "consecutive")).toHaveLength(20);
    expect(ttestMatrixPairsFor(names, "all")).toHaveLength(780);
    expect(ttestMatrixFamilySize(names, "suffix")).toBe(20);
    expect(ttestMatrixFamilySize(names, "all")).toBe(780);

    const suffix = rResult("c071_suffix");
    const consecutive = rResult("c071_consecutive");
    const all = rResult("c071_all");
    expect(suffix.nComparisons).toBe(20);
    expect(consecutive.nComparisons).toBe(20);
    expect(all.nComparisons).toBe(780);
    expect(suffix.pAdj).toBe("bh");
    expect(all.pAdj).toBe("bh");
    expect(suffix.comparisons).toHaveLength(20);
    expect(all.comparisons).toHaveLength(780);

    const g02Suffix = comparisonRow(suffix, "G02_Treated", "G02_Control");
    const g02All = comparisonRow(all, "G02_Treated", "G02_Control");
    expect(Number(g02Suffix.pAdj)).toBeLessThan(0.05);
    expect(Number(g02All.pAdj)).not.toBe(Number(g02Suffix.pAdj));
    // BH is rank-dependent; the much larger all-pairs family can occasionally
    // yield a smaller adjusted p when hundreds of cross-gene tests are strong.
    expect(Number(g02All.pAdj)).toBeLessThan(Number(g02Suffix.pAdj));
    expect(Number(comparisonRow(suffix, "G03_Treated", "G03_Control").pAdj)).toBeGreaterThan(0.05);
    evidence.c071Family = {
      suffix: suffix.nComparisons,
      consecutive: consecutive.nComparisons,
      all: all.nComparisons,
      g02PAdjSuffix: Number(g02Suffix.pAdj),
      g02PAdjAll: Number(g02All.pAdj),
    };
  });

  it("annotates agreement with the published list and renders/exports results", () => {
    const suffix = rResult("c071_suffix");
    const observed = new Map<string, boolean>();
    for (const gene of c071Genes) {
      const row = comparisonRow(suffix, `${gene}_Treated`, `${gene}_Control`);
      observed.set(gene, Number(row.pAdj) < 0.05);
    }
    const published = new Map<string, boolean>();
    const publishedGenes = column(c071Published, "Gene").values.map(String);
    const publishedCalls = column(c071Published, "PublishedDE").values.map(String);
    publishedGenes.forEach((gene, index) => {
      published.set(gene, publishedCalls[index] === "yes");
    });
    const annotations = c071Genes.map((gene) => {
      const pub = published.get(gene) === true;
      const obs = observed.get(gene) === true;
      return {
        gene,
        published: pub ? "DE" : "not DE",
        observed: obs ? "DE" : "not DE",
        status: pub === obs ? "agree" : pub ? "published-only" : "new-only",
      };
    });
    expect(annotations.find((row) => row.gene === "G03")?.status).toBe(
      "published-only",
    );
    expect(annotations.filter((row) => row.status === "agree").length).toBeGreaterThanOrEqual(18);
    expect([...observed.values()].filter(Boolean).length).toBeGreaterThanOrEqual(7);

    const annotationTable = makeTable("C071 DE agreement annotations", [
      { title: "Gene", kind: "label", values: annotations.map((r) => r.gene) },
      { title: "Published", kind: "label", values: annotations.map((r) => r.published) },
      { title: "Observed", kind: "label", values: annotations.map((r) => r.observed) },
      { title: "Agreement", kind: "label", values: annotations.map((r) => r.status) },
    ]);
    const results = resultSheet(
      "c071-results",
      "C071 gene-wise t-test matrix",
      "ttestMatrix",
      c071Table.id,
      {},
      suffix,
    );
    const project: Project = {
      ...projectWith(c071Table),
      sheets: [c071Table, results, annotationTable],
    };
    const html = renderResult(results, project);
    expect(html).toContain("Adjusted p");
    expect(html).toContain("G02");
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C071 DE agreement annotations");
    expect(report).toContain("published-only");
    evidence.c071Annotation = {
      observedHits: [...observed.values()].filter(Boolean).length,
      publishedHits: [...published.values()].filter(Boolean).length,
      agreements: annotations.filter((row) => row.status === "agree").length,
    };
  });
});

describe("C072 targeted metabolomics", () => {
  it("normalizes to the internal standard with manual ratio columns", () => {
    for (let index = 0; index < c072Is.length; index += 1) {
      expectRel(
        c072Ratios.M01[index],
        (Number(column(c072, "M01_Area").values[index]) / c072Is[index]) * 100000,
        1e-12,
      );
    }
    expect(c072Ratios.M01).toHaveLength(24);
    expect(c072RatioIds.M08).toBeTruthy();
  });

  it("detects batch structure by one-way and two-way ANOVA", () => {
    const rawOneWay = rResult("c072_raw_batch_anova");
    expect(Number(rawOneWay.f)).toBeGreaterThan(0);
    expect(Number(rawOneWay.p)).toBeLessThan(0.05);
    const oneWay = rResult("c072_batch_anova");
    expect(Number(oneWay.f)).toBeGreaterThan(0);
    expect(Number(oneWay.p)).toBeGreaterThan(0.05);
    const twoWay = rResult("c072_twoway");
    const rows = twoWay.rows as RResult[];
    const batchRow = rows.find((row) => row.source === "A");
    const groupRow = rows.find((row) => row.source === "B");
    const interactionRow = rows.find((row) => row.source === "A:B interaction");
    expect(batchRow).toBeDefined();
    expect(groupRow).toBeDefined();
    expect(interactionRow).toBeDefined();
    expect(Number(batchRow!.p)).toBeGreaterThan(0.05);
    expect(Number(groupRow!.p)).toBeLessThan(0.05);
    evidence.c072Anova = {
      rawOneWayF: Number(rawOneWay.f),
      rawOneWayP: Number(rawOneWay.p),
      normalizedOneWayF: Number(oneWay.f),
      normalizedOneWayP: Number(oneWay.p),
      twoWayBatchP: Number(batchRow!.p),
      twoWayGroupP: Number(groupRow!.p),
      twoWayInteractionP: Number(interactionRow!.p),
    };
  });

  it("renders PCA scores and builds a grouped batch graph", () => {
    const pca = rResult("c072_pca");
    const pcaSheet = resultSheet(
      "c072-pca-results",
      "C072 metabolite PCA",
      "pca",
      c072Table.id,
      {},
      pca,
    );
    const html = renderResult(pcaSheet, {
      ...projectWith(c072Table),
      sheets: [c072Table, pcaSheet],
    });
    expect(html).toContain("Prop Var");
    expect(html).toContain("Scores");

    const model = plot(c072GroupBox, c072Table, projectWith(c072Table));
    expect(model.data).toHaveLength(3);
    const m01Trace = traceY(model, 0);
    const expected = c072Batches.map((batch) =>
      mean(
        c072Ratios.M01.filter((_, index) => c072Batch[index] === batch),
      ),
    );
    expect(m01Trace).toHaveLength(3);
    m01Trace.forEach((value, index) => expectRel(value, expected[index], 1e-12));
  });
});

describe("C073 lipidomics PCA and scores-to-graph gap", () => {
  it("times the real 12x40 and 240x120 parses", () => {
    expect(c073Parsed.hasHeader).toBe(true);
    expect(c073.columns).toHaveLength(42);
    expect(c073.columns[0].values).toHaveLength(12);
    expect(c073StressParsed.hasHeader).toBe(true);
    expect(c073Stress.columns).toHaveLength(122);
    expect(c073Stress.columns[0].values).toHaveLength(240);
    expect(c073ParseMs).toBeLessThan(10_000);
    expect(c073StressParseMs).toBeLessThan(10_000);
    expect(c073BuildMs).toBeLessThan(10_000);
    expect(c073StressBuildMs).toBeLessThan(10_000);
  });

  it("returns unit-scaled PCA variance, loadings, and scores", () => {
    const pca = rResult("c073_pca");
    expect(pca.nObs).toBe(12);
    expect(pca.nUsed).toBe(12);
    expect(pca.loadings).toHaveLength(40);
    expect(pca.scores).toHaveLength(12);
    const prop = (pca.propVar as number[]).map(Number);
    const cum = (pca.cumVar as number[]).map(Number);
    expect(prop).toHaveLength(12);
    expectRel(prop.reduce((a, b) => a + b, 0), 1, 1e-10);
    expectRel(cum[cum.length - 1], 1, 1e-10);
    for (let index = 1; index < cum.length; index += 1) {
      expect(cum[index]).toBeGreaterThanOrEqual(cum[index - 1]);
    }
    expect(Number(pca.scores[0].obsIndex)).toBe(1);
    expect(Number.isFinite(Number(pca.scores[0].pc1))).toBe(true);
    expect(Number.isFinite(Number(pca.scores[11].pc5))).toBe(true);
    evidence.c073Pca = {
      propVar: prop,
      cumVar: cum,
      scoreRows: pca.scores.length,
      loadingRows: pca.loadings.length,
    };
  });

  it("documents that scores cannot reach a graph without manual materialization", () => {
    expect(isChainableMethod("pca")).toBe(false);
    expect(chainableRoles("pca")).toHaveLength(0);
    const pca = rResult("c073_pca");
    const results = resultSheet(
      "c073-pca-results",
      "C073 lipid PCA",
      "pca",
      c073.id,
      {},
      pca,
    );
    const project: Project = {
      ...c073Project,
      sheets: [c073, results],
    };
    const html = renderResult(results, project);
    expect(html).toContain("Obs Index");
    expect(html).toContain("Pc1");

    // A graph spec can only reference SheetData columns, not result fields.
    const invalid = graphSpec("scatter", "obsIndex", ["pc1"]);
    const failed = buildPlotModel(invalid, c073, project);
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error("expected scores graph to fail");
    expect(failed.error).toContain("X column");

    // Workaround: copy the 12 scores into ordinary columns, map obsIndex to
    // sample IDs manually, and split PC2 by group for a two-series graph.
    const workaroundStarted = performance.now();
    const sampleIds = column(c073, "Sample").values.map(String);
    const groups = column(c073, "Group").values.map(String);
    const scores = pca.scores as RResult[];
    const scoreTable = makeTable("C073 materialized PCA scores", [
      { title: "Sample", kind: "label", values: sampleIds },
      {
        title: "PC1",
        kind: "x",
        values: scores.map((row) => Number(row.pc1)),
      },
      {
        title: "Control PC2",
        kind: "y",
        values: scores.map((row, index) =>
          groups[index] === "Control" ? Number(row.pc2) : null,
        ),
      },
      {
        title: "Treatment PC2",
        kind: "y",
        values: scores.map((row, index) =>
          groups[index] === "Treatment" ? Number(row.pc2) : null,
        ),
      },
    ]);
    const scoreSpec = graphSpec(
      "scatter",
      column(scoreTable, "PC1").id,
      [column(scoreTable, "Control PC2").id, column(scoreTable, "Treatment PC2").id],
    );
    const model = plot(scoreSpec, scoreTable, projectWith(scoreTable));
    expect(model.data).toHaveLength(2);
    const controlY = traceY(model, 0);
    const treatmentY = traceY(model, 1);
    expect(controlY).toHaveLength(6);
    expect(treatmentY).toHaveLength(6);
    expect(controlY[0]).toBeCloseTo(Number(scores[0].pc2), 12);
    evidence.c073ScoresWorkaround = {
      manualScoreRows: scores.length,
      materializedColumns: 3,
      manualSampleMappings: sampleIds.length,
      elapsedMs: performance.now() - workaroundStarted,
      pcaChainable: false,
      directGraphError: failed.error,
    };
  });
});

describe("C074 label-free proteomics", () => {
  it("runs 24 protein-wise BH tests instead of 1128 all-pairs tests", () => {
    const suffix = rResult("c074_suffix");
    const all = rResult("c074_all");
    expect(suffix.nComparisons).toBe(24);
    expect(all.nComparisons).toBe(1128);
    expect(suffix.comparisons).toHaveLength(24);
    expect(all.comparisons).toHaveLength(1128);
    for (const protein of ["P02", "P06", "P09", "P14", "P18", "P23"]) {
      const row = comparisonRow(suffix, `${protein}_Treated`, `${protein}_Control`);
      expect(Number(row.pAdj)).toBeLessThan(0.05);
    }
    const p02Suffix = Number(
      comparisonRow(suffix, "P02_Treated", "P02_Control").pAdj,
    );
    const p02All = Number(
      comparisonRow(all, "P02_Treated", "P02_Control").pAdj,
    );
    expect(p02All).not.toBe(p02Suffix);
    evidence.c074Family = {
      suffix: suffix.nComparisons,
      all: all.nComparisons,
      p02PAdjSuffix: p02Suffix,
      p02PAdjAll: p02All,
    };
  });

  it("exports a ranked fold-change table and builds a volcano-style graph", () => {
    const suffix = rResult("c074_suffix");
    const rows = c074Proteins.map((protein) => {
      const control = c074Log2[protein].Control;
      const treated = c074Log2[protein].Treated;
      const log2FC = mean(treated) - mean(control);
      const row = comparisonRow(suffix, `${protein}_Treated`, `${protein}_Control`);
      return {
        protein,
        log2FC,
        pAdj: Number(row.pAdj),
        negLogP: -Math.log10(Math.max(Number(row.pAdj), 1e-300)),
      };
    });
    const ranked = [...rows].sort((a, b) => b.log2FC - a.log2FC);
    mkdirSync(OUT_DIR, { recursive: true });
    const csv = [
      "Protein,log2FC,pAdjBH,-log10(pAdjBH)",
      ...ranked.map(
        (row) =>
          `${row.protein},${row.log2FC.toFixed(6)},${row.pAdj.toExponential(6)},${row.negLogP.toFixed(6)}`,
      ),
    ].join("\n") + "\n";
    writeFileSync(join(OUT_DIR, "c074_ranked_fold_change.csv"), csv, "utf8");
    expect(ranked[0].log2FC).toBeGreaterThan(ranked[ranked.length - 1].log2FC);
    expect(readFileSync(join(OUT_DIR, "c074_ranked_fold_change.csv"), "utf8")).toContain(
      "Protein,log2FC,pAdjBH",
    );

    const volcano = makeTable("C074 volcano summary", [
      { title: "Protein", kind: "label", values: rows.map((r) => r.protein) },
      { title: "log2FC", kind: "x", values: rows.map((r) => r.log2FC) },
      { title: "negLogP", kind: "y", values: rows.map((r) => r.negLogP) },
    ]);
    const model = plot(
      graphSpec("scatter", column(volcano, "log2FC").id, [
        column(volcano, "negLogP").id,
      ]),
      volcano,
    );
    expect(model.data).toHaveLength(1);
    expect(traceY(model, 0)).toHaveLength(24);
    evidence.c074Ranked = {
      rows: ranked.length,
      topPositive: ranked[0],
      topNegative: ranked[ranked.length - 1],
    };
  });
});

describe("C075 phosphoproteomics time course", () => {
  it("compares repeated-measures ANOVA with a subject random-intercept model", () => {
    const comparisons: Record<string, unknown> = {};
    for (const site of c075Sites) {
      const rm = rResult(`c075_rm_${site}`);
      const mixed = rResult(`c075_mixed_${site}`);
      expect(Number.isFinite(Number(rm.f))).toBe(true);
      expect(Number.isFinite(Number(rm.p))).toBe(true);
      expect(mixed.groupEffect).not.toBeNull();
      expect(Number.isFinite(Number(mixed.groupEffect.p))).toBe(true);
      expect(mixed.n).toBe(24);
      expect(mixed.nSubjects).toBe(4);
      if (["S06", "S07", "S08"].includes(site)) {
        expect(Number(rm.p)).toBeGreaterThan(0.05);
        expect(Number(mixed.groupEffect.p)).toBeGreaterThan(0.05);
      } else {
        expect(Number(rm.p)).toBeLessThan(0.05);
        expect(Number(mixed.groupEffect.p)).toBeLessThan(0.05);
      }
      comparisons[site] = {
        repeatedP: Number(rm.p),
        mixedP: Number(mixed.groupEffect.p),
        repeatedF: Number(rm.f),
        mixedF: Number(mixed.groupEffect.f),
      };
    }
    evidence.c075Comparison = comparisons;
  });

  it("builds mean time-course lines with per-time SEM columns", () => {
    const series = c075Sites.map((site) => {
      const wide = c075Wide[site];
      const means = c075Times.map((_, timeIndex) =>
        mean(numbers(wide.columns[timeIndex + 1])),
      );
      const sems = c075Times.map((_, timeIndex) => {
        const values = numbers(wide.columns[timeIndex + 1]);
        return sd(values) / Math.sqrt(values.length);
      });
      return { site, means, sems };
    });
    const timeTable = makeTable("C075 mean log2 time courses", [
      { title: "Time_min", kind: "x", values: c075Times },
      ...series.flatMap((entry) => [
        { title: entry.site, kind: "y" as const, values: entry.means },
        { title: `${entry.site}_SEM`, kind: "y" as const, values: entry.sems },
      ]),
    ]);
    const yIds = series.map((entry) => column(timeTable, entry.site).id);
    const semIds = series.map((entry) => column(timeTable, `${entry.site}_SEM`).id);
    const spec = graphSpec("line", column(timeTable, "Time_min").id, yIds);
    spec.style!.errorBars = {
      source: "column",
      mode: "sem",
      columnIds: Object.fromEntries(yIds.map((id, index) => [id, semIds[index]])),
    };
    const model = plot(spec, timeTable);
    expect(model.data).toHaveLength(c075Sites.length);
    series.forEach((entry, index) => {
      const values = traceY(model, index);
      expect(values).toHaveLength(6);
      values.forEach((value, timeIndex) =>
        expectRel(value, entry.means[timeIndex], 1e-12),
      );
    });
    const mixed = rResult("c075_mixed_S01");
    const mixedSheet = resultSheet(
      "c075-mixed-results",
      "C075 S01 mixed model",
      "mixedModel",
      c075Long.S01.id,
      {},
      mixed,
    );
    const html = renderResult(mixedSheet, {
      ...projectWith(c075Long.S01),
      sheets: [c075Long.S01, mixedSheet],
    });
    expect(html).toContain("Group effect");
  });
});

describe("C076 16S relative abundance", () => {
  it("computes manual proportions and runs count-based GOF", () => {
    for (let row = 0; row < c076Totals.length; row += 1) {
      const total = c076Phyla.reduce(
        (sum, phylum) => sum + c076Proportions[phylum][row],
        0,
      );
      expectRel(total, 1, 1e-12);
    }
    expectRel(
      c076ControlComposition.reduce((sum, value) => sum + value, 0),
      1,
      1e-12,
    );
    for (const treatment of c076Treatments) {
      const result = rResult(`c076_gof_${treatment}`);
      expect(result.expectedType).toBe("probabilities");
      expect(result.n).toBe(5);
      expectRel(
        (result.expected as number[]).reduce((sum, value) => sum + Number(value), 0),
        Number(result.total),
        1e-10,
      );
      if (treatment === "Control") {
        expect(Number(result.p)).toBeGreaterThan(0.05);
      } else {
        expect(Number(result.p)).toBeLessThan(0.05);
      }
      evidence[`c076Gof_${treatment}`] = {
        chiSq: Number(result.chiSq),
        p: Number(result.p),
        total: Number(result.total),
      };
    }
  });

  it("rejects proportions as observed and shows count-scale sensitivity", () => {
    expect(rError("c076_gof_proportions_raw")).toMatch(/integer counts/i);
    const proportionTable = makeTable("C076 invalid proportion GOF", [
      { title: "Phylum", kind: "label", values: c076Phyla },
      {
        title: "Control_mean_proportion",
        kind: "y",
        values: c076ControlComposition,
      },
      {
        title: "Expected",
        kind: "y",
        values: c076ControlComposition,
      },
    ]);
    expect(() =>
      analysisRequest("c076_bad_proportions", "gofChisq", proportionTable, {
        primary: proportionTable.columns[1].id,
        secondary: proportionTable.columns[2].id,
      }),
    ).toThrow(/non-negative integer counts/i);

    const control = rResult("c076_gof_Control");
    const scaled = rResult("c076_gof_scaled_x10");
    expectRel(Number(scaled.chiSq), Number(control.chiSq) * 10, 1e-10);
    expect(Number(scaled.p)).toBeLessThan(Number(control.p));
    const withWeights = analysisRequest("c076_weights_probe", "gofChisq", c076GofTable, {
      primary: column(c076GofTable, "Control_observed").id,
      secondary: column(c076GofTable, "Control_expected_probability").id,
      weights: column(c076GofTable, "Control_observed").id,
    });
    expect(withWeights.params).not.toHaveProperty("weights");
    evidence.c076Scale = {
      chiSq: Number(control.chiSq),
      chiSqTimes10: Number(scaled.chiSq),
      ratio: Number(scaled.chiSq) / Number(control.chiSq),
      p: Number(control.p),
      pTimes10: Number(scaled.p),
      weightsForwarded: false,
    };
  });

  it("runs dominant-phylum contingency and a multi-series composition graph", () => {
    const contingency = rResult("c076_contingency");
    expect(Number(contingency.chi2)).toBeGreaterThan(0);
    expect(Number(contingency.p)).toBeLessThan(0.05);
    expect(contingency.expectedCounts).toHaveLength(3);
    for (const row of contingency.expectedCounts as number[][]) {
      expect(row).toHaveLength(3);
      for (const value of row) expect(Number(value)).toBeGreaterThan(0);
    }
    const model = plot(c076GroupBox, c076Table, projectWith(c076Table));
    expect(model.data).toHaveLength(5);
    const firmicutes = traceY(model, 0);
    expect(firmicutes).toHaveLength(3);
    c076Treatments.forEach((treatment, index) => {
      const expected = mean(
        c076Proportions.Firmicutes.filter(
          (_, row) => c076Treatment[row] === treatment,
        ),
      );
      expectRel(firmicutes[index], expected, 1e-12);
    });
    const gofSheet = resultSheet(
      "c076-gof-results",
      "C076 antibiotic GOF",
      "gofChisq",
      c076GofTable.id,
      {},
      rResult("c076_gof_Antibiotic"),
    );
    const html = renderResult(gofSheet, {
      ...projectWith(c076GofTable),
      sheets: [c076GofTable, gofSheet],
    });
    expect(html).toContain("Expected");
    expect(html).toContain("Chi Sq");
  });
});

describe("C077 cross-platform validation", () => {
  it("runs paired t, Deming, Passing-Bablok, and Bland-Altman", () => {
    const paired = rResult("c077_paired");
    const deming = rResult("c077_deming");
    const pb = rResult("c077_pb");
    const ba = rResult("c077_ba");
    expect(paired.n).toBeUndefined();
    expect(Number.isFinite(Number(paired.p))).toBe(true);
    expect(Number(deming.slope)).toBeGreaterThan(0.9);
    expect(Number(deming.slope)).toBeLessThan(1.2);
    expect(Number(pb.slope)).toBeGreaterThan(0.9);
    expect(Number(pb.slope)).toBeLessThan(1.2);
    expect(deming.fitted).toHaveLength(12);
    expect(pb.fitted).toHaveLength(12);
    expect(deming.ciSlopeLow).toBeDefined();
    expect(pb.ciSlopeLow).toBeDefined();

    const a = numbers(column(c077, "Microarray_log2FC"));
    const b = numbers(column(c077, "qPCR_log2FC"));
    const differences = a.map((value, index) => value - b[index]);
    const means = a.map((value, index) => (value + b[index]) / 2);
    const meanDiff = mean(differences);
    const sdDiff = sd(differences);
    expectRel(Number(ba.meanDiff), meanDiff, 1e-12);
    expectRel(Number(ba.sdDiff), sdDiff, 1e-12);
    expectRel(Number(ba.loaLow), meanDiff - 1.96 * sdDiff, 1e-12);
    expectRel(Number(ba.loaHigh), meanDiff + 1.96 * sdDiff, 1e-12);
    expect(ba.pairs).toHaveLength(12);
    expectRel(Number(ba.pairs[0].mean), means[0], 1e-12);
    expectRel(Number(ba.pairs[0].diff), differences[0], 1e-12);
    evidence.c077Agreement = {
      pairedP: Number(paired.p),
      demingSlope: Number(deming.slope),
      demingIntercept: Number(deming.intercept),
      pbSlope: Number(pb.slope),
      pbIntercept: Number(pb.intercept),
      baBias: Number(ba.meanDiff),
      baLoaLow: Number(ba.loaLow),
      baLoaHigh: Number(ba.loaHigh),
    };
  });

  it("builds method-comparison and Bland-Altman graphs from materialized fits", () => {
    const deming = rResult("c077_deming");
    const pb = rResult("c077_pb");
    const ba = rResult("c077_ba");
    const a = numbers(column(c077, "Microarray_log2FC"));
    const b = numbers(column(c077, "qPCR_log2FC"));
    const comparisonTable = makeTable("C077 method comparison", [
      { title: "Microarray", kind: "x", values: a },
      { title: "qPCR", kind: "y", values: b },
      { title: "Identity", kind: "y", values: a },
      { title: "Deming fit", kind: "y", values: (deming.fitted as number[]).map(Number) },
      { title: "PB fit", kind: "y", values: (pb.fitted as number[]).map(Number) },
    ]);
    const comparisonModel = plot(
      graphSpec("line", column(comparisonTable, "Microarray").id, [
        column(comparisonTable, "qPCR").id,
        column(comparisonTable, "Identity").id,
        column(comparisonTable, "Deming fit").id,
        column(comparisonTable, "PB fit").id,
      ]),
      comparisonTable,
    );
    expect(comparisonModel.data).toHaveLength(4);
    const identityIndex = comparisonModel.data.findIndex(
      (entry) => entry.name === "Identity",
    );
    expect(identityIndex).toBeGreaterThanOrEqual(0);
    expect(traceY(comparisonModel, identityIndex)).toEqual(a);
    const demingIndex = comparisonModel.data.findIndex(
      (entry) => entry.name === "Deming fit",
    );
    expect(demingIndex).toBeGreaterThanOrEqual(0);
    expect(traceY(comparisonModel, demingIndex)).toEqual(
      (deming.fitted as number[]).map(Number),
    );

    const baTable = makeTable("C077 Bland-Altman plot data", [
      {
        title: "Mean",
        kind: "x",
        values: a.map((value, index) => (value + b[index]) / 2),
      },
      {
        title: "Difference",
        kind: "y",
        values: a.map((value, index) => value - b[index]),
      },
      {
        title: "Bias",
        kind: "y",
        values: a.map(() => Number(ba.meanDiff)),
      },
      {
        title: "LoA low",
        kind: "y",
        values: a.map(() => Number(ba.loaLow)),
      },
      {
        title: "LoA high",
        kind: "y",
        values: a.map(() => Number(ba.loaHigh)),
      },
    ]);
    const baModel = plot(
      graphSpec("line", column(baTable, "Mean").id, [
        column(baTable, "Difference").id,
        column(baTable, "Bias").id,
        column(baTable, "LoA low").id,
        column(baTable, "LoA high").id,
      ]),
      baTable,
    );
    expect(baModel.data).toHaveLength(4);
    const biasIndex = baModel.data.findIndex((entry) => entry.name === "Bias");
    expect(biasIndex).toBeGreaterThanOrEqual(0);
    expect(
      traceY(baModel, biasIndex).every(
        (value) => value === Number(ba.meanDiff),
      ),
    ).toBe(true);
    const baSheet = resultSheet(
      "c077-ba-results",
      "C077 Bland-Altman",
      "blandAltman",
      c077.id,
      {},
      ba,
    );
    const html = renderResult(baSheet, {
      ...projectWith(c077),
      sheets: [c077, baSheet],
    });
    expect(html).toContain("Mean difference");
    expect(html).toContain("Loa Low");
  });
});

describe("C078 flow panel screening", () => {
  it("runs an 8-marker suffix-paired matrix with Holm adjustment", () => {
    const result = rResult("c078_holm");
    expect(result.nComparisons).toBe(8);
    expect(result.pAdj).toBe("holm");
    expect(result.comparisons).toHaveLength(8);
    for (const marker of ["CD8", "PD1", "Ki67"]) {
      const row = comparisonRow(result, `${marker}_Treated`, `${marker}_Control`);
      expect(Number(row.pAdj)).toBeLessThan(0.05);
    }
    for (const marker of ["CD3", "CD56"]) {
      const row = comparisonRow(result, `${marker}_Treated`, `${marker}_Control`);
      expect(Number(row.pAdj)).toBeGreaterThan(0.05);
    }
    const cd8 = comparisonRow(result, "CD8_Treated", "CD8_Control");
    evidence.c078Holm = {
      comparisons: result.nComparisons,
      cd8PAdj: Number(cd8.pAdj),
      cd8MeanDiff: Number(cd8.meanDiff),
    };
  });

  it("uses multi-series grouped bars as the heatmap-style workaround", () => {
    const model = plot(c078GroupBox, c078Table, projectWith(c078Table));
    expect(model.data).toHaveLength(8);
    c078Markers.forEach((marker, index) => {
      const values = traceY(model, index);
      expect(values).toHaveLength(2);
      const control = numbers(column(c078Table, marker)).filter(
        (_, row) => column(c078Table, "Group").values[row] === "Control",
      );
      const treated = numbers(column(c078Table, marker)).filter(
        (_, row) => column(c078Table, "Group").values[row] === "Treated",
      );
      expectRel(values[0], mean(control), 1e-12);
      expectRel(values[1], mean(treated), 1e-12);
    });
    const heatmap = graphSpec(
      "heatmap" as unknown as GraphSpec["graphType"],
      null,
      [c078Ids[0]],
    );
    const unsupported = buildPlotModel(heatmap, c078Table, projectWith(c078Table));
    expect(unsupported.ok).toBe(false);
    if (unsupported.ok) throw new Error("expected heatmap to be unsupported");
    expect(unsupported.error).toBe("Unsupported graph type.");
    const results = resultSheet(
      "c078-results",
      "C078 marker screen",
      "ttestMatrix",
      c078Table.id,
      {},
      rResult("c078_holm"),
    );
    const html = renderResult(results, {
      ...projectWith(c078Table),
      sheets: [c078Table, results],
    });
    expect(html).toContain("Adjusted p");
    evidence.c078Graph = {
      groupedBarSeries: model.data.length,
      heatmapSupported: false,
    };
  });
});

afterAll(() => {
  mkdirSync(OUT_DIR, { recursive: true });
  evidence.rRequests = requests.length;
  evidence.completedAt = new Date().toISOString();
  // Preserve the independent R merge when the full suite reruns this file
  // after batch8.R has already annotated summary.json.
  const summaryPath = join(OUT_DIR, "summary.json");
  if (existsSync(summaryPath)) {
    try {
      const prior = JSON.parse(readFileSync(summaryPath, "utf8")) as {
        rIndependent?: unknown;
      };
      if (prior.rIndependent !== undefined) {
        evidence.rIndependent = prior.rIndependent;
      }
    } catch {
      // A malformed prior summary must not break evidence generation.
    }
  }
  const payload = `${JSON.stringify(evidence, null, 2)}\n`;
  writeFileSync(summaryPath, payload, "utf8");
  writeFileSync(join(OUT_DIR, "vitest-summary.json"), payload, "utf8");
});
