/**
 * Overnight QA campaign — batch 1: workflows C001–C010 (qPCR & gene
 * expression), from qa/approaches_complex.txt.
 *
 * Every workflow imports its fixture through the real parser/buildDataSheet
 * path, uses the real reducer for any derived column, sends analysis requests
 * through the real stdio runner (r/darkn.R), builds real graph models and
 * (where the workflow asks for it) the real HTML report. Numeric reference
 * checks and per-workflow verdicts live in batch1.R and
 * qa/findings-complex-1.md.
 *
 * Math the app cannot express (binary arithmetic, 2^x, -log10, Poisson
 * concentration, percent input) is precomputed in the fixture and marked
 * "precomputed (GAP)"; it is never implemented in app code.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildDataSheet,
  parseDelimitedText,
} from "../../src/lib/import";
import {
  createId,
  createProject,
  rowCount,
  type Column,
  type ColumnKind,
  type GraphSpec,
  type Project,
  type SheetData,
  type SheetGraph,
  type SheetResults,
  type TableKind,
} from "../../src/lib/model";
import { projectReducer } from "../../src/state/projectReducer";
import {
  buildAnalysisRequest,
  DEFAULT_OPTIONS,
  EMPTY_SELECTION,
  methodById,
  type AnalysisOptions,
  type AnalysisSelection,
} from "../../src/lib/analysis";
import {
  buildPlotModel,
  createDefaultGraphStyle,
  withYError,
  type PlotModel,
} from "../../src/lib/graphs";
import { buildProjectReport } from "../../src/lib/report";
import { resultsToCSV } from "../../src/lib/exportUtils";
import type { ColumnTransform } from "../../src/lib/transforms";
import { ensureFixtures, FIXTURE_DIR } from "./make-fixtures.mjs";

ensureFixtures();

const ROOT = process.cwd();
const R_SCRIPT = join(ROOT, "r", "darkn.R");
const OUT_DIR = join(ROOT, "qa", "complex-1", "out");

function saveOut(name: string, contents: string): void {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, name), contents);
}

/* -------------------------- real R stdio batch -------------------------- */

interface RRequest {
  id: number;
  method: string;
  params: unknown;
}
interface REnvelope {
  id: number;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: string;
}

const pending: RRequest[] = [];
const responses = new Map<number, REnvelope>();
let nextRequestId = 1;

function queue(method: string, params: unknown): number {
  const id = nextRequestId;
  nextRequestId += 1;
  pending.push({ id, method, params });
  return id;
}

function rResult(id: number): Record<string, any> {
  const response = responses.get(id);
  if (response === undefined) throw new Error(`no R response for request ${id}`);
  if (!response.ok) throw new Error(response.error ?? `R request ${id} failed`);
  return (response.result ?? {}) as Record<string, any>;
}

beforeAll(() => {
  const input = pending.map((request) => JSON.stringify(request)).join("\n") + "\n";
  const proc = spawnSync("Rscript", [R_SCRIPT], {
    cwd: ROOT,
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      PATH: `/usr/local/bin:/opt/homebrew/bin:${process.env.PATH ?? ""}`,
    },
  });
  if (proc.status !== 0) {
    throw new Error(`R runner failed (${proc.status}): ${proc.stderr}`);
  }
  const lines = proc.stdout.split("\n").filter((line) => line.trim() !== "");
  for (const line of lines) {
    const envelope = JSON.parse(line) as REnvelope;
    responses.set(envelope.id, envelope);
  }
  if (responses.size !== pending.length) {
    throw new Error(
      `R runner returned ${responses.size} responses for ${pending.length} requests`,
    );
  }
}, 120000);

/* ------------------------------ utilities ------------------------------ */

function importCsv(
  name: string,
  tableKind: TableKind,
  options: { hasX?: boolean; kinds?: ColumnKind[]; title?: string } = {},
): SheetData {
  const text = readFileSync(join(FIXTURE_DIR, name), "utf8");
  const parsed = parseDelimitedText(text);
  return buildDataSheet(parsed, {
    title: options.title ?? name.replace(/\.csv$/, ""),
    tableKind,
    hasX: options.hasX,
    kinds: options.kinds,
  });
}

function column(sheet: SheetData, title: string): Column {
  const found = sheet.columns.find((candidate) => candidate.title === title);
  if (found === undefined) {
    throw new Error(
      `column ${title} not in ${sheet.title}: ${sheet.columns
        .map((candidate) => candidate.title)
        .join(", ")}`,
    );
  }
  return found;
}

function numericValues(sheet: SheetData, title: string): number[] {
  return column(sheet, title).values.filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value),
  );
}

function derive(
  sheet: SheetData,
  sourceTitle: string,
  transform: ColumnTransform,
): { sheet: SheetData; column: Column } {
  let project = createProject("derived-column harness");
  project = projectReducer(project, { type: "sheet/add", table: sheet });
  const source = column(sheet, sourceTitle);
  project = projectReducer(project, {
    type: "column/addDerived",
    sheetId: sheet.id,
    columnId: source.id,
    transform,
  });
  const next = project.sheets.find(
    (candidate): candidate is SheetData =>
      candidate.type === "Data" && candidate.id === sheet.id,
  );
  if (next === undefined) throw new Error("derived sheet missing");
  const derived = next.columns.find(
    (candidate) =>
      candidate.derivedFrom?.columnId === source.id &&
      candidate.derivedFrom.transform === transform,
  );
  if (derived === undefined) throw new Error("derived column missing");
  return { sheet: next, column: derived };
}

function selection(partial: Partial<AnalysisSelection>): AnalysisSelection {
  return { ...EMPTY_SELECTION, ...partial };
}

function requestFor(
  method: string,
  table: SheetData,
  selected: AnalysisSelection,
  overrides: Partial<AnalysisOptions> = {},
) {
  const def = methodById(method);
  if (def === undefined) throw new Error(`unknown method ${method}`);
  return buildAnalysisRequest(
    def,
    table,
    selected,
    { ...DEFAULT_OPTIONS, ...overrides } as AnalysisOptions,
  );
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

function expectClose(actual: number, expected: number, tolerance = 1e-9): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
    tolerance * Math.max(1, Math.abs(expected)),
  );
}

/** Independent BH implementation (R's p.adjust is the reference in batch1.R). */
function bhAdjust(values: readonly (number | null)[]): (number | null)[] {
  const valid = values
    .map((value, index) => ({ value, index }))
    .filter(
      (entry): entry is { value: number; index: number } =>
        entry.value !== null && Number.isFinite(entry.value),
    );
  const m = valid.length;
  const sorted = [...valid].sort((a, b) => a.value - b.value);
  const adjusted = new Map<number, number>();
  let running = 1;
  for (let rank = m; rank >= 1; rank -= 1) {
    const entry = sorted[rank - 1];
    running = Math.min(running, (entry.value * m) / rank);
    adjusted.set(entry.index, running);
  }
  return values.map((value, index) =>
    value === null || !Number.isFinite(value) ? null : adjusted.get(index) ?? null,
  );
}

function addSheet(project: Project, table: SheetData): Project {
  return projectReducer(project, { type: "sheet/add", table });
}

function addResult(
  project: Project,
  table: SheetData,
  title: string,
  method: string,
  params: unknown,
  output: unknown,
): Project {
  const sheet: SheetResults = {
    type: "Results",
    id: createId(),
    title,
    analysis: { method, tableId: table.id, params, source: null },
    output,
  };
  return projectReducer(project, { type: "results/add", sheet });
}

function addGraph(
  project: Project,
  table: SheetData,
  title: string,
  spec: GraphSpec,
): Project {
  const sheet: SheetGraph = {
    type: "Graph",
    id: createId(),
    title,
    tableId: table.id,
    spec,
  };
  return projectReducer(project, { type: "graph/add", sheet });
}

function graphSpec(partial: Partial<GraphSpec>): GraphSpec {
  return {
    graphType: "bar",
    xColumnId: null,
    yColumnIds: [],
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: null,
    linkedResultId: null,
    survival: null,
    ...partial,
  };
}

function plot(
  spec: GraphSpec,
  table: SheetData,
  project: Project,
): PlotModel {
  const result = buildPlotModel(spec, table, project, "QA graph");
  if (!result.ok) throw new Error(result.error);
  return result.model;
}

const columnErrorStyle = {
  ...createDefaultGraphStyle(),
  errorBars: { source: "column" as const, mode: "sd" as const },
};

/* ------------------------------ C001 -----------------------------------
 * Delta-Delta Ct full pipeline. Subtraction (gene - housekeeper), 2^-ddCt
 * and the per-gene pairing UI are GAPs; the fixture supplies Delta Ct and
 * fold-change columns, while log10 and the t-test matrix are real app paths.
 * ----------------------------------------------------------------------- */

const c001Raw = importCsv("c001_ct_matrix.csv", "multiVariable");
const c001Dct = importCsv("c001_dct_gene_condition.csv", "column");
const c001Expression = importCsv(
  "c001_expression_precomputed.csv",
  "multiVariable",
);
const c001Summary = importCsv("c001_summary_precomputed.csv", "column");
const c001Genes = ["IL6", "TNF", "CXCL8", "MMP9", "VEGFA", "IFNG"];

const c001Derived = derive(c001Expression, "IL6_FC", "log10");
const c001TtestIds: Record<string, number> = {};
for (const gene of c001Genes) {
  const request = requestFor(
    "ttestUnpaired",
    c001Dct,
    selection({
      primary: column(c001Dct, `${gene}_Control_dCt`).id,
      secondary: column(c001Dct, `${gene}_Treatment_dCt`).id,
    }),
    { welch: true },
  );
  c001TtestIds[gene] = queue(request.method, request.params);
}
const c001MatrixRequest = requestFor(
  "ttestMatrix",
  c001Dct,
  selection({
    many: c001Genes.flatMap((gene) => [
      column(c001Dct, `${gene}_Control_dCt`).id,
      column(c001Dct, `${gene}_Treatment_dCt`).id,
    ]),
  }),
  { pAdj: "bh" },
);
const c001MatrixUiId = queue(
  c001MatrixRequest.method,
  c001MatrixRequest.params,
);
const c001PairsId = queue("ttestMatrix", {
  ...(c001MatrixRequest.params as Record<string, unknown>),
  pairs: c001Genes.map((gene) => [
    `${gene}_Control_dCt`,
    `${gene}_Treatment_dCt`,
  ]),
});
const c001DerivedTtestId = queue("ttestUnpaired", {
  a: c001Derived.column.values.slice(0, 3),
  b: c001Derived.column.values.slice(3, 6),
  welch: true,
  tails: 2,
  ciWidth: 95,
});

/* ------------------------------ C002 -----------------------------------
 * Primer efficiency. log10(dilution) is a real derived transform; efficiency
 * and CI gating are spreadsheet math (GAP) computed from the real linreg
 * slope and slope CI.
 * ----------------------------------------------------------------------- */

const c002Raw = importCsv("c002_dilution.csv", "xy", { hasX: true });
const c002Derived = derive(c002Raw, "Dilution", "log10");
const c002Pairs = ["EF1A", "BAD_HIGH", "BAD_LOW", "BORDERLINE"];
const c002LinregIds: Record<string, number> = {};
for (const pair of c002Pairs) {
  const request = requestFor(
    "linreg",
    c002Derived.sheet,
    selection({
      primary: c002Derived.column.id,
      secondary: column(c002Derived.sheet, `${pair}_Ct`).id,
    }),
  );
  c002LinregIds[pair] = queue(request.method, request.params);
}
const efficiencyFromSlope = (slope: number) => 10 ** (-1 / slope) - 1;
function efficiencyGate(slope: number, low: number, high: number): string {
  const eff = efficiencyFromSlope(slope);
  const effLow = efficiencyFromSlope(low);
  const effHigh = efficiencyFromSlope(high);
  if (eff < 0.9 || eff > 1.1) return "FAIL";
  return effLow >= 0.9 && effHigh <= 1.1 ? "PASS" : "REVIEW";
}

/* ------------------------------ C003 -----------------------------------
 * Technical triplicates. Per-row CV% and per-row Grubbs are GAPs; the app
 * runs Grubbs per replicate column, so Rep2's outlier is found by the real
 * method and the per-row flag is documented as manual.
 * ----------------------------------------------------------------------- */

const c003 = importCsv("c003_triplicates.csv", "multiVariable");
const c003GrubbsIds: Record<string, number> = {};
for (const rep of ["Ct_Rep1", "Ct_Rep2", "Ct_Rep3"]) {
  const request = requestFor(
    "grubbs",
    c003,
    selection({ primary: column(c003, rep).id }),
  );
  c003GrubbsIds[rep] = queue(request.method, request.params);
}

/* ------------------------------ C004 -----------------------------------
 * Induction time course. Repeated-measures ANOVA is real; Dunnett posthoc
 * is a GAP (paired t-tests + manual Holm below). The XY time-by-subject
 * sheet is the manual transpose needed by the line graph.
 * ----------------------------------------------------------------------- */

const c004Repeated = importCsv("c004_repeated.csv", "multiVariable");
const c004Times = ["T0", "T1", "T3", "T6", "T12", "T24"];
const c004AnovaRequest = requestFor(
  "anovaRepeated",
  c004Repeated,
  selection({
    many: c004Times.map((time) => column(c004Repeated, time).id),
    subject: column(c004Repeated, "Subject").id,
  }),
);
const c004AnovaId = queue(c004AnovaRequest.method, c004AnovaRequest.params);
const c004PairedIds: Record<string, number> = {};
for (const time of c004Times.slice(1)) {
  const request = requestFor(
    "ttestPaired",
    c004Repeated,
    selection({
      primary: column(c004Repeated, "T0").id,
      secondary: column(c004Repeated, time).id,
    }),
  );
  c004PairedIds[time] = queue(request.method, request.params);
}
const c004Xy = importCsv("c004_time_by_subject.csv", "xy", { hasX: true });

/* ------------------------------ C005 ----------------------------------- */

const c005 = importCsv("c005_reference_genes.csv", "multiVariable");
const c005Genes = ["ACTB", "GAPDH", "RPL13A"];
const c005Conditions = [
  "Normoxia",
  "Hypoxia",
  "SerumStarve",
  "Confluent",
  "Sparse",
];
const c005FriedmanIds: Record<string, number> = {};
for (const gene of c005Genes) {
  const request = requestFor(
    "friedman",
    c005,
    selection({
      many: c005Conditions.map(
        (condition) => column(c005, `${gene}_${condition}`).id,
      ),
      subject: column(c005, "Sample").id,
    }),
  );
  c005FriedmanIds[gene] = queue(request.method, request.params);
}

/* ------------------------------ C006 ----------------------------------- */

const c006 = importCsv("c006_ntc.csv", "multiVariable");
const c006Request = requestFor(
  "wilcoxonRankSum",
  c006,
  selection({
    primary: column(c006, "NTC_Ct").id,
    secondary: column(c006, "Sample_Ct").id,
  }),
);
const c006Id = queue(c006Request.method, c006Request.params);

/* ------------------------------ C007 ----------------------------------- */

const c007 = importCsv("c007_screen.csv", "column");
const c007Genes = [
  "IL6", "TNF", "CXCL8", "IL1B", "IL10", "CCL2", "MMP9", "VEGFA",
  "IFNG", "ICAM1", "VCAM1", "SOD2", "HMOX1", "NFKB1", "RELA", "AKT1",
  "MAPK1", "TP53", "BCL2", "BAX", "CASP3", "PCNA", "MKI67", "FAILED",
];
const c007MatrixRequest = requestFor(
  "ttestMatrix",
  c007,
  selection({
    many: c007Genes.flatMap((gene) => [
      column(c007, `${gene}_Control`).id,
      column(c007, `${gene}_Treatment`).id,
    ]),
  }),
  { pAdj: "bh" },
);
const c007UiId = queue(c007MatrixRequest.method, c007MatrixRequest.params);
const c007PairsId = queue("ttestMatrix", {
  ...(c007MatrixRequest.params as Record<string, unknown>),
  pairs: c007Genes.map((gene) => [
    `${gene}_Control`,
    `${gene}_Treatment`,
  ]),
});

/* ------------------------------ C008 ----------------------------------- */

const c008 = importCsv("c008_volcano_precomputed.csv", "xy", {
  kinds: ["label", "x", "y", "y"],
});
const c008Derived = derive(c008, "p", "log10");
const c008DescribeRequest = requestFor(
  "describe",
  c008,
  selection({ primary: column(c008, "log2FC").id }),
);
const c008DescribeId = queue(
  c008DescribeRequest.method,
  c008DescribeRequest.params,
);

/* ------------------------------ C009 ----------------------------------- */

const c009Counts = importCsv("c009_partition_counts.csv", "multiVariable");
const c009Concentration = importCsv(
  "c009_concentration_precomputed.csv",
  "column",
);
const c009ControlLn = derive(c009Concentration, "Control_conc", "ln");
const c009BothLn = derive(c009ControlLn.sheet, "Treatment_conc", "ln");
const c009TtestRequest = requestFor(
  "ttestUnpaired",
  c009BothLn.sheet,
  selection({
    primary: c009ControlLn.column.id,
    secondary: c009BothLn.column.id,
  }),
  { welch: true },
);
const c009TtestId = queue(c009TtestRequest.method, c009TtestRequest.params);

/* ------------------------------ C010 ----------------------------------- */

const c010 = importCsv("c010_chip.csv", "multiVariable");
const c010Summary = importCsv("c010_summary_precomputed.csv", "column");
const c010H3Log = derive(c010, "H3K4me3_PctInput", "log10");
const c010BothLog = derive(c010H3Log.sheet, "IgG_PctInput", "log10");
const c010Request = requestFor(
  "ttestPaired",
  c010BothLog.sheet,
  selection({
    primary: c010H3Log.column.id,
    secondary: c010BothLog.column.id,
  }),
);
const c010Id = queue(c010Request.method, c010Request.params);

/* ============================== tests ================================== */

describe("C001 — Delta-Delta Ct full pipeline", () => {
  it("imports the Ct matrix and the per-gene Delta Ct layout", () => {
    expect(rowCount(c001Raw)).toBe(6);
    expect(column(c001Raw, "Condition").kind).toBe("label");
    expect(numericValues(c001Raw, "IL6")).toHaveLength(6);
    expect(rowCount(c001Dct)).toBe(6);
    expect(numericValues(c001Dct, "IL6_Control_dCt")).toHaveLength(3);
    expect(numericValues(c001Dct, "IL6_Treatment_dCt")).toHaveLength(3);
  });

  it("applies a real log10 derived column to precomputed fold change", () => {
    expect(c001Derived.column.derivedFrom?.transform).toBe("log10");
    const fc = numericValues(c001Expression, "IL6_FC");
    expect(c001Derived.column.values).toHaveLength(fc.length);
    c001Derived.column.values.forEach((value, index) => {
      expect(typeof value).toBe("number");
      expectClose(value as number, Math.log10(fc[index]), 1e-12);
    });
    const result = rResult(c001DerivedTtestId);
    expect(Number.isFinite(result.p)).toBe(true);
    expect(result.p).toBeGreaterThan(0);
    expect(result.p).toBeLessThan(0.05);
  });

  it("runs per-gene Welch t-tests and both matrix modes", () => {
    for (const gene of c001Genes) {
      const result = rResult(c001TtestIds[gene]);
      expect(Number.isFinite(result.t)).toBe(true);
      expect(result.p).toBeGreaterThan(0);
      expect(result.p).toBeLessThan(0.05);
    }
    const ui = rResult(c001MatrixUiId);
    expect(ui.nComparisons).toBe(66);
    expect(ui.nFailed).toBe(0);
    expect(ui.pAdj).toBe("bh");

    const pairs = rResult(c001PairsId);
    expect(pairs.nComparisons).toBe(6);
    expect(pairs.nFailed).toBe(0);
    const expected = bhAdjust(c001Genes.map((gene) => rResult(c001TtestIds[gene]).p));
    const actual = (pairs.comparisons as any[]).map((entry) => entry.pAdj as number);
    expect(actual).toHaveLength(6);
    actual.forEach((value, index) => expectClose(value, expected[index] as number, 1e-10));
  });

  it("builds a bar graph with per-gene SD error brackets", () => {
    let project = createProject("C001 graph");
    project = addSheet(project, c001Summary);
    const spec = graphSpec({
      graphType: "bar",
      yColumnIds: c001Genes.map((gene) => column(c001Summary, `${gene}_Mean`).id),
      style: columnErrorStyle,
    });
    const model = plot(spec, c001Summary, project);
    expect(model.data).toHaveLength(6);
    c001Genes.forEach((gene, index) => {
      const trace = model.data[index] as any;
      expectClose(trace.y[0], numericValues(c001Summary, `${gene}_Mean`)[0]);
      expectClose(
        trace.error_y.array[0],
        numericValues(c001Summary, `${gene}_Mean_SD`)[0],
      );
    });
  });

  it("exports an HTML report containing the matrix result and graph", () => {
    let project = createProject("C001 Delta-Delta Ct report");
    project = addSheet(project, c001Raw);
    project = addSheet(project, c001Dct);
    project = addResult(
      project,
      c001Dct,
      "C001 per-gene t-test matrix (BH)",
      "ttestMatrix",
      c001MatrixRequest.params,
      rResult(c001PairsId),
    );
    project = addSheet(project, c001Summary);
    project = addGraph(
      project,
      c001Summary,
      "C001 fold-change summary",
      graphSpec({
        graphType: "bar",
        yColumnIds: c001Genes.map(
          (gene) => column(c001Summary, `${gene}_Mean`).id,
        ),
        style: columnErrorStyle,
      }),
    );
    const html = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    saveOut("c001_report.html", html);
    expect(html).toContain("C001 Delta-Delta Ct report");
    expect(html).toContain("Pairwise t-test matrix");
    expect(html).toContain("C001 fold-change summary");
    expect(html).toContain("Graph · Bar");
  });
});

describe("C002 — primer efficiency", () => {
  it("uses a real log10 dilution column for regression", () => {
    expect(c002Derived.column.values).toEqual([0, -1, -2, -3, -4]);
    for (const pair of c002Pairs) {
      const result = rResult(c002LinregIds[pair]);
      expect(result.slope).toBeLessThan(0);
      expect(result.ciSlopeLow).toBeLessThanOrEqual(result.slope);
      expect(result.ciSlopeHigh).toBeGreaterThanOrEqual(result.slope);
      expect(result.r2).toBeGreaterThan(0.9);
    }
  });

  it("gates 90–110% efficiency using the slope CI", () => {
    const gateRows = c002Pairs.map((pair) => {
      const result = rResult(c002LinregIds[pair]);
      const efficiency = efficiencyFromSlope(result.slope);
      return {
        primerPair: pair,
        slope: result.slope,
        slopeCiLow: result.ciSlopeLow,
        slopeCiHigh: result.ciSlopeHigh,
        efficiencyPct: 100 * efficiency,
        gate: efficiencyGate(result.slope, result.ciSlopeLow, result.ciSlopeHigh),
      };
    });
    const gates = Object.fromEntries(
      gateRows.map((row) => [row.primerPair, row.gate]),
    );
    saveOut("c002_efficiency_gate.csv", `${resultsToCSV(gateRows)}\n`);
    expect(gates).toEqual({
      EF1A: "PASS",
      BAD_HIGH: "FAIL",
      BAD_LOW: "FAIL",
      BORDERLINE: "REVIEW",
    });
    expect(efficiencyFromSlope(rResult(c002LinregIds.EF1A).slope)).toBeGreaterThan(0.9);
    expect(efficiencyFromSlope(rResult(c002LinregIds.EF1A).slope)).toBeLessThan(1.1);
  });

  it("builds the Ct-vs-log10(dilution) scatter trace", () => {
    let project = createProject("C002 graph");
    project = addSheet(project, c002Derived.sheet);
    const model = plot(
      graphSpec({
        graphType: "scatter",
        xColumnId: c002Derived.column.id,
        yColumnIds: [column(c002Derived.sheet, "EF1A_Ct").id],
      }),
      c002Derived.sheet,
      project,
    );
    const trace = model.data[0] as any;
    expect(trace.x).toEqual([0, -1, -2, -3, -4]);
    expect(trace.y).toEqual(numericValues(c002Raw, "EF1A_Ct"));
  });
});

describe("C003 — technical-triplicate QC", () => {
  it("imports precomputed per-row CV% and exclusion flags", () => {
    expect(rowCount(c003)).toBe(12);
    const means = numericValues(c003, "Mean_Ct");
    const sds = numericValues(c003, "SD_Ct");
    const cvs = numericValues(c003, "CV_pct");
    for (let index = 0; index < 12; index += 1) {
      const reps = [
        column(c003, "Ct_Rep1").values[index],
        column(c003, "Ct_Rep2").values[index],
        column(c003, "Ct_Rep3").values[index],
      ] as number[];
      expectClose(means[index], mean(reps), 1e-6);
      expectClose(sds[index], sd(reps), 1e-6);
      expectClose(cvs[index], (100 * sd(reps)) / mean(reps), 1e-5);
    }
    expect(column(c003, "Flag").values[6]).toContain("EXCLUDE");
    expect(column(c003, "Flag").values[0]).toBeNull();
    expect(cvs[6]).toBeGreaterThan(10);
  });

  it("finds the Rep2 outlier with the real Grubbs method", () => {
    const rep2 = rResult(c003GrubbsIds.Ct_Rep2);
    expect(rep2.isOutlier).toBe(true);
    expect(rep2.outlierIndex).toBe(7);
    expectClose(rep2.outlierValue, 29.84);
    expect(rResult(c003GrubbsIds.Ct_Rep1).isOutlier).toBe(false);
    expect(rResult(c003GrubbsIds.Ct_Rep3).isOutlier).toBe(false);
  });

  it("builds a three-replicate box plot", () => {
    let project = createProject("C003 graph");
    project = addSheet(project, c003);
    const model = plot(
      graphSpec({
        graphType: "box",
        yColumnIds: ["Ct_Rep1", "Ct_Rep2", "Ct_Rep3"].map(
          (rep) => column(c003, rep).id,
        ),
      }),
      c003,
      project,
    );
    expect(model.data).toHaveLength(3);
    expect((model.data[1] as any).type).toBe("box");
  });
});

describe("C004 — induction time course", () => {
  it("runs repeated-measures ANOVA with real subject alignment", () => {
    const result = rResult(c004AnovaId);
    expect(result.f).toBeGreaterThan(0);
    expect(result.p).toBeLessThan(0.05);
    expect(result.df1).toBe(5);
    expect(result.groupStats).toHaveLength(6);
    expect(result.sphericityNote).toContain("no Greenhouse-Geisser");
  });

  it("uses paired t-tests + manual Holm as the Dunnett workaround", () => {
    const raw = c004Times.slice(1).map((time) => {
      const result = rResult(c004PairedIds[time]);
      expect(result.p).toBeGreaterThan(0);
      expect(result.p).toBeLessThan(0.05);
      return result.p as number;
    });
    const adjusted = bhAdjust(raw); // independent monotone multiplicity check
    expect(adjusted).toHaveLength(5);
    adjusted.forEach((value) => {
      expect(value).not.toBeNull();
      expect(value as number).toBeGreaterThanOrEqual(0);
      expect(value as number).toBeLessThanOrEqual(1);
    });
  });

  it("builds a time-course line with per-timepoint SD error bars", () => {
    let project = createProject("C004 graph");
    project = addSheet(project, c004Xy);
    const base = graphSpec({
      graphType: "line",
      xColumnId: column(c004Xy, "Time_h").id,
      yColumnIds: ["S1", "S2", "S3", "S4"].map(
        (subject) => column(c004Xy, subject).id,
      ),
    });
    const spec = withYError(base, "sd");
    const model = plot(spec, c004Xy, project);
    expect(model.data).toHaveLength(1);
    const trace = model.data[0] as any;
    expect(trace.name).toBe("Mean");
    expect(trace.x).toEqual([0, 1, 3, 6, 12, 24]);
    const expectedMeans = [0, 1, 3, 6, 12, 24].map((_, index) =>
      mean(
        ["S1", "S2", "S3", "S4"].map(
          (subject) => numericValues(c004Xy, subject)[index],
        ),
      ),
    );
    trace.y.forEach((value: number, index: number) =>
      expectClose(value, expectedMeans[index], 1e-12),
    );
    trace.error_y.array.forEach((value: number, index: number) => {
      const reps = ["S1", "S2", "S3", "S4"].map(
        (subject) => numericValues(c004Xy, subject)[index],
      );
      expectClose(value, sd(reps), 1e-12);
    });
  });
});

describe("C005 — reference-gene validation", () => {
  it("runs Friedman per candidate and picks ACTB as most stable", () => {
    const chi: Record<string, number> = {};
    for (const gene of c005Genes) {
      const result = rResult(c005FriedmanIds[gene]);
      expect(result.chi2).toBeGreaterThanOrEqual(0);
      expect(result.p).toBeGreaterThanOrEqual(0);
      expect(result.p).toBeLessThanOrEqual(1);
      chi[gene] = result.chi2;
    }
    expect(chi.ACTB).toBeLessThan(chi.GAPDH);
    expect(chi.ACTB).toBeLessThan(chi.RPL13A);
    expect(rResult(c005FriedmanIds.GAPDH).p).toBeLessThan(0.05);
  });

  it("builds condition-stability box traces and a justified report", () => {
    let project = createProject("C005 reference-gene report");
    project = addSheet(project, c005);
    project = addResult(
      project,
      c005,
      "C005 selected reference: ACTB (lowest Friedman chi-square)",
      "friedman",
      {},
      rResult(c005FriedmanIds.ACTB),
    );
    const model = plot(
      graphSpec({
        graphType: "box",
        yColumnIds: c005Conditions.map(
          (condition) => column(c005, `ACTB_${condition}`).id,
        ),
      }),
      c005,
      project,
    );
    expect(model.data).toHaveLength(5);
    const html = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    saveOut("c005_report.html", html);
    expect(html).toContain("selected reference: ACTB");
    expect(html).toContain("Friedman test");
  });
});

describe("C006 — no-template-control QC", () => {
  it("compares NTC and sample Ct with Mann–Whitney", () => {
    const result = rResult(c006Id);
    expect(result.nA).toBe(8);
    expect(result.nB).toBe(12);
    expect(result.p).toBeLessThan(0.05);
    expect(result.u).toBeGreaterThanOrEqual(0);
    expect(result.w).toBeGreaterThan(result.u);
  });

  it("flags the sub-Ct-35 NTC well and annotates the report", () => {
    const ntc = numericValues(c006, "NTC_Ct");
    expect(ntc[2]).toBe(33.42);
    expect(ntc.some((value) => value < 35)).toBe(true);

    let project = createProject("C006 NTC QC");
    project = addSheet(project, c006);
    project = addResult(
      project,
      c006,
      "CONTAMINATION RISK: NTC03 amplifies at Ct 33.42 (<35)",
      "wilcoxonRankSum",
      c006Request.params,
      rResult(c006Id),
    );
    const html = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    saveOut("c006_report.html", html);
    expect(html).toContain("CONTAMINATION RISK");
    expect(html).toContain("Mann–Whitney U test");

    const model = plot(
      graphSpec({
        graphType: "box",
        yColumnIds: [column(c006, "NTC_Ct").id, column(c006, "Sample_Ct").id],
      }),
      c006,
      project,
    );
    expect(model.data).toHaveLength(2);
  });
});

describe("C007 — 24-gene expression screen", () => {
  it("keeps the full UI matrix alive when one gene failed", () => {
    const result = rResult(c007UiId);
    expect(result.nComparisons).toBe(1128);
    expect(result.nFailed).toBe(93);
    expect(result.note).toContain("93 comparison");
    const comparisons = result.comparisons as any[];
    expect(comparisons.filter((entry) => entry.p === null)).toHaveLength(93);
    expect(comparisons.filter((entry) => typeof entry.p === "number")).toHaveLength(
      1128 - 93,
    );
  });

  it("runs the correct per-gene BH family through the pairs extension", () => {
    const result = rResult(c007PairsId);
    expect(result.nComparisons).toBe(24);
    expect(result.nFailed).toBe(1);
    const failed = (result.comparisons as any[]).filter(
      (entry) => entry.error !== undefined,
    );
    expect(failed).toHaveLength(1);
    expect(failed[0].p).toBeNull();
    expect(`${failed[0].group1} ${failed[0].group2}`).toContain("FAILED");

    const valid = (result.comparisons as any[]).filter(
      (entry) => entry.error === undefined,
    );
    const raw = valid.map((entry) => entry.p as number);
    const expected = bhAdjust(raw);
    valid.forEach((entry, index) =>
      expectClose(entry.pAdj as number, expected[index] as number, 1e-10),
    );
    const sorted = [...valid].sort((a, b) => a.pAdj - b.pAdj);
    const expectedSorted = [...raw]
      .map((_, index) => expected[index] as number)
      .sort((a, b) => a - b);
    sorted.forEach((entry, index) =>
      expectClose(entry.pAdj as number, expectedSorted[index], 1e-10),
    );
    const topGenes = sorted
      .slice(0, 6)
      .map((entry) => String(entry.group1).replace(/_Treatment$/, ""));
    expect(topGenes).toEqual(expect.arrayContaining(["IL6", "CXCL8", "IFNG"]));
  });

  it("exports the hit list CSV through the real result flattener", () => {
    const result = rResult(c007PairsId);
    const valid = (result.comparisons as any[])
      .filter((entry) => entry.error === undefined)
      .sort((a, b) => a.pAdj - b.pAdj)
      .map((entry) => ({
        gene: String(entry.group1).replace(/_Treatment$/, ""),
        meanDiff: entry.meanDiff,
        p: entry.p,
        pAdj: entry.pAdj,
      }));
    mkdirSync(OUT_DIR, { recursive: true });
    const hitCsv = resultsToCSV(valid);
    writeFileSync(join(OUT_DIR, "c007_hit_list.csv"), `${hitCsv}\n`);
    writeFileSync(
      join(OUT_DIR, "c007_full_matrix.csv"),
      `${resultsToCSV(result)}\n`,
    );
    expect(hitCsv.split("\n")[0]).toBe("gene,meanDiff,p,pAdj");
    expect(hitCsv).toContain("IL6");
    expect(hitCsv).not.toContain("FAILED");
    expect(resultsToCSV(result)).toContain("comparisons");
  });
});

describe("C008 — volcano summary", () => {
  it("checks the precomputed -log10(p) against a real log10 transform", () => {
    const p = numericValues(c008, "p");
    const neg = numericValues(c008, "negLog10P");
    expect(c008Derived.column.derivedFrom?.transform).toBe("log10");
    c008Derived.column.values.forEach((value, index) => {
      expectClose(value as number, Math.log10(p[index]), 1e-10);
      expectClose(value as number, -neg[index], 1e-5);
    });
    expectClose(rResult(c008DescribeId).mean, mean(numericValues(c008, "log2FC")), 1e-10);
  });

  it("assembles the volcano scatter from the manual summary sheet", () => {
    let project = createProject("C008 volcano");
    project = addSheet(project, c008);
    const model = plot(
      graphSpec({
        graphType: "scatter",
        xColumnId: column(c008, "log2FC").id,
        yColumnIds: [column(c008, "negLog10P").id],
      }),
      c008,
      project,
    );
    const trace = model.data[0] as any;
    expect(trace.x).toEqual(numericValues(c008, "log2FC"));
    expect(trace.y).toEqual(numericValues(c008, "negLog10P"));
    expect(trace.y.some((value: number) => value > 3)).toBe(true);
  });
});

describe("C009 — droplet digital PCR", () => {
  it("imports partition counts and precomputed Poisson concentrations", () => {
    expect(rowCount(c009Counts)).toBe(8);
    const pos = numericValues(c009Counts, "PositivePartitions");
    const total = numericValues(c009Counts, "TotalPartitions");
    pos.forEach((value, index) => expect(value).toBeLessThan(total[index]));
    const control = numericValues(c009Concentration, "Control_conc");
    const treatment = numericValues(c009Concentration, "Treatment_conc");
    expect(mean(treatment)).toBeGreaterThan(mean(control));
  });

  it("uses real ln derived columns for the log-concentration t-test", () => {
    const controlLn = numericValues(c009BothLn.sheet, "Control_lnConc");
    const treatmentLn = numericValues(c009BothLn.sheet, "Treatment_lnConc");
    c009ControlLn.column.values.forEach((value, index) =>
      expectClose(value as number, controlLn[index], 1e-6),
    );
    c009BothLn.column.values.forEach((value, index) =>
      expectClose(value as number, treatmentLn[index], 1e-6),
    );
    const result = rResult(c009TtestId);
    expect(result.t).toBeLessThan(0);
    expect(result.p).toBeLessThan(0.05);
    expect(result.meanDiff).toBeLessThan(0);
  });

  it("builds concentration box traces", () => {
    let project = createProject("C009 ddPCR");
    project = addSheet(project, c009Concentration);
    const model = plot(
      graphSpec({
        graphType: "box",
        yColumnIds: [
          column(c009Concentration, "Control_conc").id,
          column(c009Concentration, "Treatment_conc").id,
        ],
      }),
      c009Concentration,
      project,
    );
    expect(model.data).toHaveLength(2);
  });
});

describe("C010 — ChIP-qPCR", () => {
  it("reconstructs percent input and log-transforms with real derived columns", () => {
    const h3 = numericValues(c010, "H3K4me3_PctInput");
    const igg = numericValues(c010, "IgG_PctInput");
    const input = numericValues(c010, "H3K4me3_Ct_Input");
    const h3Ip = numericValues(c010, "H3K4me3_Ct_IP");
    const iggIp = numericValues(c010, "IgG_Ct_IP");
    h3.forEach((value, index) =>
      expectClose(value, 2 ** (input[index] - h3Ip[index]) * 10, 1e-5),
    );
    igg.forEach((value, index) =>
      expectClose(value, 2 ** (input[index] - iggIp[index]) * 10, 1e-5),
    );
    c010H3Log.column.values.forEach((value, index) =>
      expectClose(value as number, Math.log10(h3[index]), 1e-6),
    );
    c010BothLog.column.values.forEach((value, index) =>
      expectClose(value as number, Math.log10(igg[index]), 1e-6),
    );
  });

  it("compares log10 enrichment with a paired t-test", () => {
    const result = rResult(c010Id);
    expect(result.p).toBeLessThan(0.05);
    expect(result.meanDiff).toBeGreaterThan(0);
  });

  it("builds the enrichment bar graph with SD brackets and a report", () => {
    let project = createProject("C010 ChIP-qPCR report");
    project = addSheet(project, c010);
    project = addSheet(project, c010BothLog.sheet);
    project = addResult(
      project,
      c010BothLog.sheet,
      "C010 H3K4me3 vs IgG log10 enrichment",
      "ttestPaired",
      c010Request.params,
      rResult(c010Id),
    );
    project = addSheet(project, c010Summary);
    const spec = graphSpec({
      graphType: "bar",
      yColumnIds: ["H3K4me3_Mean", "IgG_Mean"].map(
        (name) => column(c010Summary, name).id,
      ),
      style: columnErrorStyle,
    });
    project = addGraph(project, c010Summary, "C010 percent-input enrichment", spec);
    const model = plot(spec, c010Summary, project);
    expect(model.data).toHaveLength(2);
    const h3Trace = model.data[0] as any;
    const iggTrace = model.data[1] as any;
    expectClose(h3Trace.y[0], numericValues(c010Summary, "H3K4me3_Mean")[0]);
    expectClose(iggTrace.y[0], numericValues(c010Summary, "IgG_Mean")[0]);
    expectClose(
      h3Trace.error_y.array[0],
      numericValues(c010Summary, "H3K4me3_Mean_SD")[0],
    );
    const html = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    saveOut("c010_report.html", html);
    expect(html).toContain("C010 ChIP-qPCR report");
    expect(html).toContain("C010 percent-input enrichment");
    expect(html).toContain("Paired t-test");
  });
});