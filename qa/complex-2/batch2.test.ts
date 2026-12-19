/**
 * Overnight QA campaign — batch 2: workflows C011–C024 (Western blots,
 * protein quantification, ELISA & immunoassays), from
 * qa/approaches_complex.txt.
 *
 * The tests exercise the real import/buildDataSheet path, the real reducer
 * (derived columns and row removal), real analysis request builders, the real
 * R JSON-lines runner, buildPlotModel graph models and buildProjectReport.
 *
 * Spreadsheet arithmetic the app cannot express (band ratios, fold/percent of
 * control, row means/CV%, inverse calibration) is either computed in the
 * fixture and labelled "_precomputed" or done in a clearly marked manual
 * workaround. It is never presented as an app-derived result.
 *
 * Numeric oracles for every R-backed workflow live in batch2.R; verdicts and
 * gap severities live in qa/findings-complex-2.md.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { buildDataSheet, parseDelimitedText } from "../../src/lib/import";
import {
  createColumn,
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
  parsePairwiseComparisons,
  withYError,
  type PlotModel,
} from "../../src/lib/graphs";
import { buildProjectReport } from "../../src/lib/report";
import { TRANSFORMS, type ColumnTransform } from "../../src/lib/transforms";
import { ensureFixtures, FIXTURE_DIR } from "./make-fixtures.mjs";

ensureFixtures();

const ROOT = process.cwd();
const R_SCRIPT = join(ROOT, "r", "darkn.R");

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
  for (const line of proc.stdout.split("\n")) {
    if (line.trim() === "") continue;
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
  return buildDataSheet(parseDelimitedText(text), {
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
  expect(Number.isFinite(actual)).toBe(true);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
    tolerance * Math.max(1, Math.abs(expected)),
  );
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
): { project: Project; result: SheetResults } {
  const result: SheetResults = {
    type: "Results",
    id: createId(),
    title,
    analysis: { method, tableId: table.id, params, source: null },
    output,
  };
  return {
    project: projectReducer(project, { type: "results/add", sheet: result }),
    result,
  };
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

function baseProject(...tables: SheetData[]): Project {
  let project = createProject("QA batch 2");
  for (const table of tables) project = addSheet(project, table);
  return project;
}

function dataTable(
  title: string,
  tableKind: TableKind,
  columns: { title: string; kind: ColumnKind; values: (number | string | null)[] }[],
): SheetData {
  return {
    type: "Data",
    id: createId(),
    title,
    tableKind,
    columns: columns.map((entry) =>
      createColumn(entry.kind, entry.title, entry.values),
    ),
  };
}

/** Real reducer derive path. Returns the updated sheet and derived column. */
function derive(
  sheet: SheetData,
  sourceTitle: string,
  transform: ColumnTransform,
): { sheet: SheetData; column: Column } {
  let project = createProject("derived-column harness");
  project = addSheet(project, sheet);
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
      candidate.derivedFrom.transform ===
        (transform === "zScore"
          ? "zscore"
          : transform === "percentOfMax"
            ? "percentOfMax"
            : transform),
  );
  if (derived === undefined) throw new Error("derived column missing");
  return { sheet: next, column: derived };
}

/** Real reducer row-removal path (used for CV-failed ELISA standards). */
function removeRow(sheet: SheetData, rowIndex: number): SheetData {
  let project = createProject("row-filter harness");
  project = addSheet(project, sheet);
  project = projectReducer(project, {
    type: "data/removeRow",
    sheetId: sheet.id,
    rowIndex,
  });
  const next = project.sheets.find(
    (candidate): candidate is SheetData =>
      candidate.type === "Data" && candidate.id === sheet.id,
  );
  if (next === undefined) throw new Error("filtered sheet missing");
  return next;
}

function paramMap(result: Record<string, any>): Record<string, any> {
  const map: Record<string, any> = {};
  for (const row of result.params ?? []) map[String(row.name)] = row;
  return map;
}

function holmAdjust(values: readonly number[]): number[] {
  const m = values.length;
  const order = values
    .map((p, index) => ({ p, index }))
    .sort((a, b) => a.p - b.p);
  const adjusted = new Array<number>(m).fill(1);
  let running = 0;
  order.forEach((entry, rank) => {
    running = Math.max(running, Math.min(1, (m - rank) * entry.p));
    adjusted[entry.index] = running;
  });
  return adjusted;
}

function combinations<T>(values: readonly T[]): [T, T][] {
  const pairs: [T, T][] = [];
  for (let i = 0; i < values.length; i += 1) {
    for (let j = i + 1; j < values.length; j += 1) {
      pairs.push([values[i], values[j]]);
    }
  }
  return pairs;
}

/* ------------------------------ C011 -----------------------------------
 * Densitometry. Target/loading and fold-of-control arithmetic is absent
 * from the transform set, so the fixture supplies it. Welch t-test, two-
 * group ANOVA/Tukey (for SEM error bars + bracket) and the bar graph are
 * real app paths.
 * ----------------------------------------------------------------------- */

const c011Raw = importCsv("c011_densitometry.csv", "multiVariable");
const c011Fold = importCsv("c011_fold_control_wide.csv", "column");
const c011LogFold = derive(c011Fold, "Control", "log10");
const c011TtestRequest = requestFor(
  "ttestUnpaired",
  c011Fold,
  selection({
    primary: column(c011Fold, "Control").id,
    secondary: column(c011Fold, "Treatment").id,
  }),
  { welch: true },
);
const c011TtestId = queue(c011TtestRequest.method, c011TtestRequest.params);
const c011AnovaRequest = requestFor(
  "anovaOne",
  c011Fold,
  selection({
    many: [column(c011Fold, "Control").id, column(c011Fold, "Treatment").id],
  }),
  { anovaPosthoc: "tukey" },
);
const c011AnovaId = queue(c011AnovaRequest.method, c011AnovaRequest.params);

describe("C011 densitometry", () => {
  it("imports noisy bands and reproduces the precomputed normalization", () => {
    expect(rowCount(c011Raw)).toBe(12);
    expect(column(c011Raw, "Group").kind).toBe("label");
    const target = numericValues(c011Raw, "Target_BGsub");
    const loading = numericValues(c011Raw, "Loading_BGsub");
    const ratio = numericValues(c011Raw, "NormRatio_precomputed");
    const fold = numericValues(c011Raw, "FoldControl_precomputed");
    const controlMean = mean(ratio.slice(0, 6));
    ratio.forEach((value, index) => {
      expectClose(value, target[index] / loading[index], 5e-6);
      expectClose(fold[index], value / controlMean, 5e-6);
    });
    expect(mean(fold.slice(0, 6))).toBeCloseTo(1, 12);
    expect(c011LogFold.column.derivedFrom?.transform).toBe("log10");
    numericValues(c011Fold, "Control").forEach((value, index) => {
      expectClose(c011LogFold.column.values[index] as number, Math.log10(value), 1e-6);
    });
  });

  it("runs the real unpaired t-test and builds a SEM bar with a bracket", () => {
    const result = rResult(c011TtestId);
    expect(result.p).toBeGreaterThan(0);
    expect(result.p).toBeLessThan(0.05);
    const anova = rResult(c011AnovaId);
    expect(anova.groupStats).toHaveLength(2);
    let project = baseProject(c011Fold);
    const added = addResult(
      project,
      c011Fold,
      "C011 ANOVA group statistics",
      "anovaOne",
      c011AnovaRequest.params,
      anova,
    );
    project = added.project;
    const style = {
      ...createDefaultGraphStyle(),
      errorBars: { source: "results" as const, mode: "sem" as const },
      significance: { show: true, showNs: true },
    };
    const model = plot(
      graphSpec({
        graphType: "bar",
        yColumnIds: [column(c011Fold, "Control").id, column(c011Fold, "Treatment").id],
        linkedResultId: added.result.id,
        style,
      }),
      c011Fold,
      project,
    );
    const bars = model.data.filter((trace) => trace.type === "bar");
    expect(bars).toHaveLength(2);
    for (const bar of bars) {
      expect((bar as any).error_y.array[0]).toBeGreaterThan(0);
    }
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(1);
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C011 ANOVA group statistics");
    expect(report).toContain("One-way ANOVA");
  });
});

/* ------------------------------ C012 -----------------------------------
 * Phospho/total. Paired ratios and percent-of-control need binary division
 * and a control-mean reference. Both are precomputed. The paired test and
 * before/after graph bracket use the real app.
 * ----------------------------------------------------------------------- */

const c012 = importCsv("c012_phospho.csv", "multiVariable");
const c012PairedRequest = requestFor(
  "ttestPaired",
  c012,
  selection({
    primary: column(c012, "PctControl_Control_precomputed").id,
    secondary: column(c012, "PctControl_Treatment_precomputed").id,
  }),
);
const c012PairedId = queue(c012PairedRequest.method, c012PairedRequest.params);

describe("C012 phospho/total ratio", () => {
  it("verifies ratios and percent-of-control arithmetic in the fixture", () => {
    const phosphoControl = numericValues(c012, "Phospho_Control");
    const totalControl = numericValues(c012, "Total_Control");
    const phosphoTreatment = numericValues(c012, "Phospho_Treatment");
    const totalTreatment = numericValues(c012, "Total_Treatment");
    const ratioControl = numericValues(c012, "Ratio_Control_precomputed");
    const ratioTreatment = numericValues(c012, "Ratio_Treatment_precomputed");
    const pctControl = numericValues(c012, "PctControl_Control_precomputed");
    const pctTreatment = numericValues(c012, "PctControl_Treatment_precomputed");
    const controlMean = mean(ratioControl);
    ratioControl.forEach((value, index) => {
      expectClose(value, phosphoControl[index] / totalControl[index], 1e-6);
      expectClose(ratioTreatment[index], phosphoTreatment[index] / totalTreatment[index], 1e-6);
      expectClose(pctControl[index], (100 * value) / controlMean, 2e-6);
      expectClose(pctTreatment[index], (100 * ratioTreatment[index]) / controlMean, 2e-6);
    });
    expectClose(mean(pctControl), 100, 1e-6);
  });

  it("runs the paired test and draws the paired bracket", () => {
    const result = rResult(c012PairedId);
    expect(result.p).toBeLessThan(0.05);
    let project = baseProject(c012);
    const added = addResult(
      project,
      c012,
      "C012 paired phospho/total",
      "ttestPaired",
      c012PairedRequest.params,
      result,
    );
    project = added.project;
    const model = plot(
      graphSpec({
        graphType: "paired",
        pairedMode: "columns",
        yColumnIds: [
          column(c012, "PctControl_Control_precomputed").id,
          column(c012, "PctControl_Treatment_precomputed").id,
        ],
        linkedResultId: added.result.id,
        style: {
          ...createDefaultGraphStyle(),
          significance: { show: true, showNs: false },
        },
      }),
      c012,
      project,
    );
    expect(model.data.some((trace) => trace.type === "scatter")).toBe(true);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(1);
  });
});

/* ------------------------------ C013 -----------------------------------
 * Six repeated phosphorylation measurements. anovaRepeated is real, but
 * has no Tukey rows. The all-comparisons bracket uses a documented manual
 * workaround: all 15 paired t-tests + Holm adjustment, stored as a separate
 * synthetic result; it is not passed off as app post-hoc output.
 * ----------------------------------------------------------------------- */

const c013Times = ["T0", "T1", "T3", "T6", "T12", "T24"];
const c013TimeNumbers: Record<string, number> = {
  T0: 0,
  T1: 1,
  T3: 3,
  T6: 6,
  T12: 12,
  T24: 24,
};
const c013 = importCsv("c013_timecourse.csv", "multiVariable");
const c013Xy = importCsv("c013_time_by_subject.csv", "xy", { hasX: true });
const c013RepeatedRequest = requestFor(
  "anovaRepeated",
  c013,
  selection({
    many: c013Times.map((time) => column(c013, time).id),
    subject: column(c013, "Subject").id,
  }),
);
const c013RepeatedId = queue(
  c013RepeatedRequest.method,
  c013RepeatedRequest.params,
);
const c013PairIds = new Map<string, number>();
for (const [a, b] of combinations(c013Times)) {
  const request = requestFor(
    "ttestPaired",
    c013,
    selection({ primary: column(c013, a).id, secondary: column(c013, b).id }),
  );
  c013PairIds.set(`${a}|${b}`, queue(request.method, request.params));
}

describe("C013 phosphorylation time course", () => {
  it("runs repeated-measures ANOVA but exposes no pairwise rows", () => {
    const result = rResult(c013RepeatedId);
    expect(result.f).toBeGreaterThan(0);
    expect(result.p).toBeLessThan(0.001);
    expect(result.df1).toBe(5);
    expect(result.df2).toBe(25);
    expect(result.groupStats).toHaveLength(6);
    expect(result.tukey).toBeUndefined();
    expect(parsePairwiseComparisons(result, "anovaRepeated")).toEqual([]);
    expect(String(result.sphericityNote)).toContain("Sphericity assumed");
  });

  it("draws mean ± SEM lines across the six timepoints", () => {
    const spec = withYError(
      graphSpec({
        graphType: "line",
        xColumnId: column(c013Xy, "Time_h").id,
        yColumnIds: Array.from({ length: 6 }, (_, i) => column(c013Xy, `S${i + 1}`).id),
      }),
      "sem",
    );
    const model = plot(spec, c013Xy, baseProject(c013Xy));
    expect(model.data).toHaveLength(1);
    const trace = model.data[0] as any;
    expect(trace.name).toBe("Mean");
    expect(trace.x).toEqual([0, 1, 3, 6, 12, 24]);
    expect(trace.error_y.array).toHaveLength(6);
    for (const value of trace.error_y.array) expect(value).toBeGreaterThan(0);
  });

  it("uses an explicitly labelled paired-t + Holm workaround for all 15 brackets", () => {
    const pairs = combinations(c013Times);
    const raw = pairs.map(([a, b]) => {
      const result = rResult(c013PairIds.get(`${a}|${b}`)!);
      return { a, b, result };
    });
    const adjusted = holmAdjust(raw.map((entry) => Number(entry.result.p)));
    const tukey = raw.map((entry, index) => ({
      group1: String(c013TimeNumbers[entry.a]),
      group2: String(c013TimeNumbers[entry.b]),
      diff: entry.result.meanDiff,
      ciLow: entry.result.ciLow,
      ciHigh: entry.result.ciHigh,
      pAdj: adjusted[index],
    }));
    expect(tukey).toHaveLength(15);
    expect(adjusted.every((p) => p >= 0 && p <= 1)).toBe(true);
    let project = baseProject(c013Xy);
    const added = addResult(
      project,
      c013,
      "C013 MANUAL paired t + Holm (workaround, not app post-hoc)",
      "anovaRepeated",
      { note: "manual workaround" },
      { tukey },
    );
    project = added.project;
    const spec = withYError(
      graphSpec({
        graphType: "line",
        xColumnId: column(c013Xy, "Time_h").id,
        yColumnIds: Array.from({ length: 6 }, (_, i) => column(c013Xy, `S${i + 1}`).id),
        linkedResultId: added.result.id,
        style: {
          ...createDefaultGraphStyle(),
          significance: { show: true, showNs: true },
        },
      }),
      "sem",
    );
    const model = plot(spec, c013Xy, project);
    expect((model.layout.annotations ?? []).length).toBeGreaterThanOrEqual(15);
  });
});

/* ------------------------------ C014 -----------------------------------
 * Pulse-chase exponential decay. k = exp(lrc) and t1/2 = ln2/k require
 * manual parameter transformation; the CI can be transformed but there is
 * no app half-life field.
 * ----------------------------------------------------------------------- */

const c014 = importCsv("c014_pulse_chase.csv", "xy", { hasX: true });
const c014Request = requestFor(
  "nlreg",
  c014,
  selection({
    primary: column(c014, "Chase_h").id,
    secondary: column(c014, "Intensity").id,
  }),
  { nlregModel: "exponentialDecay" },
);
const c014Id = queue(c014Request.method, c014Request.params);

describe("C014 pulse-chase half-life", () => {
  it("fits exponential decay and manually propagates the lrc CI to t1/2", () => {
    const result = rResult(c014Id);
    expect(result.model).toBe("exponentialDecay");
    expect(result.converged).toBe(true);
    expect(result.r2).toBeGreaterThan(0.99);
    const params = paramMap(result);
    const lrc = Number(params.lrc.estimate);
    const k = Math.exp(lrc);
    const halfLife = Math.LN2 / k;
    const halfLifeLow = Math.LN2 / Math.exp(Number(params.lrc.ciHigh));
    const halfLifeHigh = Math.LN2 / Math.exp(Number(params.lrc.ciLow));
    expect(k).toBeGreaterThan(0.15);
    expect(k).toBeLessThan(0.21);
    expect(halfLife).toBeGreaterThan(3.3);
    expect(halfLife).toBeLessThan(4.5);
    expect(halfLifeLow).toBeLessThan(halfLife);
    expect(halfLifeHigh).toBeGreaterThan(halfLife);
    expect(result.halfLife).toBeUndefined();
    expect(result.k).toBeUndefined();
    const model = plot(
      withYError(
        graphSpec({
          graphType: "line",
          xColumnId: column(c014, "Chase_h").id,
          yColumnIds: [column(c014, "Intensity").id],
        }),
        "sem",
      ),
      c014,
      baseProject(c014),
    );
    expect((model.data[0] as any).x).toEqual([0, 1, 2, 4, 8, 12, 24]);
  });
});

/* ------------------------------ C015 -----------------------------------
 * BCA/Bradford-style linear calibration. Inversion is manual because there
 * is no app back-calculation action. U5/U6 are above the top standard.
 * ----------------------------------------------------------------------- */

const c015Standards = importCsv("c015_standards.csv", "xy", { hasX: true });
const c015Unknowns = importCsv("c015_unknowns.csv", "multiVariable");
const c015Request = requestFor(
  "linreg",
  c015Standards,
  selection({
    primary: column(c015Standards, "Concentration_ug_ml").id,
    secondary: column(c015Standards, "Absorbance").id,
  }),
);
const c015Id = queue(c015Request.method, c015Request.params);

describe("C015 protein quantitation", () => {
  it("fits the standards and back-calculates unknowns by manual inversion", () => {
    const result = rResult(c015Id);
    expect(result.r2).toBeGreaterThan(0.99);
    expect(result.slope).toBeGreaterThan(0);
    const intercept = Number(result.intercept);
    const slope = Number(result.slope);
    const absorbance = numericValues(c015Unknowns, "Absorbance");
    const truth = numericValues(c015Unknowns, "TrueConcentration_ug_ml");
    const backCalculated = absorbance.map((value) => (value - intercept) / slope);
    backCalculated.forEach((value, index) => {
      expect(value).toBeGreaterThan(0);
      expect(Math.abs(value - truth[index]) / truth[index]).toBeLessThan(0.2);
    });
    const topStandard = Math.max(...numericValues(c015Standards, "Concentration_ug_ml"));
    expect(topStandard).toBe(800);
    expect(backCalculated[4]).toBeGreaterThan(topStandard);
    expect(backCalculated[5]).toBeGreaterThan(topStandard);
    expect(result.inverse).toBeUndefined();
    expect(result.backCalculated).toBeUndefined();

    const reportTable = dataTable("C015 manual back-calculation (workaround)", "column", [
      { title: "Sample", kind: "label", values: ["U1", "U2", "U3", "U4", "U5", "U6"] },
      { title: "Concentration", kind: "y", values: backCalculated },
      {
        title: "InRange",
        kind: "label",
        values: backCalculated.map((value) => (value <= topStandard ? "yes" : "above top standard")),
      },
    ]);
    let project = baseProject(c015Standards, reportTable);
    const added = addResult(
      project,
      c015Standards,
      "C015 linear calibration",
      "linreg",
      c015Request.params,
      result,
    );
    project = added.project;
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C015 manual back-calculation (workaround)");
    expect(report).toContain("above top standard");
  });

  it("graphs the standard points with replicate error bars", () => {
    const model = plot(
      withYError(
        graphSpec({
          graphType: "scatter",
          xColumnId: column(c015Standards, "Concentration_ug_ml").id,
          yColumnIds: [column(c015Standards, "Absorbance").id],
        }),
        "sd",
      ),
      c015Standards,
      baseProject(c015Standards),
    );
    const trace = model.data[0] as any;
    expect(trace.x).toHaveLength(7);
    expect(trace.error_y.array).toHaveLength(7);
  });
});

/* ------------------------------ C016 -----------------------------------
 * Purification table. All ratios are fixture arithmetic; no divide/ratio
 * transform exists. The graph and report are real.
 * ----------------------------------------------------------------------- */

const c016 = importCsv("c016_purification.csv", "column");

describe("C016 purification table", () => {
  it("verifies specific activity, enrichment and yield at every step", () => {
    const protein = numericValues(c016, "TotalProtein_mg");
    const activity = numericValues(c016, "Activity_U");
    const specific = numericValues(c016, "SpecificActivity_precomputed");
    const enrichment = numericValues(c016, "FoldEnrichment_precomputed");
    const yieldPct = numericValues(c016, "YieldPct_precomputed");
    const firstSpecific = activity[0] / protein[0];
    specific.forEach((value, index) => {
      expectClose(value, activity[index] / protein[index], 1e-6);
      expectClose(enrichment[index], value / firstSpecific, 1e-6);
      expectClose(yieldPct[index], (100 * activity[index]) / activity[0], 1e-10);
    });
    expect(enrichment[0]).toBeCloseTo(1, 12);
    expect(yieldPct[0]).toBeCloseTo(100, 12);
    expect(yieldPct[5]).toBeLessThan(yieldPct[0]);
    expect(TRANSFORMS).toEqual(["log10", "ln", "zScore", "percentOfMax"]);
    expect(TRANSFORMS).not.toContain("divide" as any);
    expect(TRANSFORMS).not.toContain("ratio" as any);
  });

  it("builds a labelled six-step specific-activity graph", () => {
    const model = plot(
      graphSpec({
        graphType: "bar",
        xColumnId: column(c016, "Step").id,
        yColumnIds: [column(c016, "SpecificActivity_precomputed").id],
      }),
      c016,
      baseProject(c016),
    );
    expect(model.data).toHaveLength(1);
    expect((model.data[0] as any).y).toHaveLength(6);
    expect((model.data[0] as any).y[5]).toBeGreaterThan((model.data[0] as any).y[0]);
  });
});

/* ------------------------------ C017 -----------------------------------
 * Co-IP pulldown/input across three conditions. Ratio is precomputed;
 * one-way ANOVA/Tukey and box+points are real.
 * ----------------------------------------------------------------------- */

const c017 = importCsv("c017_coip_wide.csv", "column");
const c017Conditions = ["IgG_control", "WT", "Mutant"];
const c017AnovaRequest = requestFor(
  "anovaOne",
  c017,
  selection({ many: c017Conditions.map((name) => column(c017, name).id) }),
  { anovaPosthoc: "tukey" },
);
const c017AnovaId = queue(c017AnovaRequest.method, c017AnovaRequest.params);

describe("C017 co-immunoprecipitation", () => {
  it("verifies pulldown/input ratios and runs ANOVA with Tukey rows", () => {
    const long = importCsv("c017_coip.csv", "multiVariable");
    const pulldown = numericValues(long, "Pulldown");
    const input = numericValues(long, "Input");
    numericValues(long, "Ratio_precomputed").forEach((value, index) => {
      expectClose(value, pulldown[index] / input[index], 1e-6);
    });
    const result = rResult(c017AnovaId);
    expect(result.p).toBeLessThan(0.001);
    expect(result.tukey).toHaveLength(3);
    expect(result.groupStats).toHaveLength(3);
    const mutantVsIgg = result.tukey.find(
      (row: any) =>
        (row.group1 === "Mutant" && row.group2 === "IgG_control") ||
        (row.group1 === "IgG_control" && row.group2 === "Mutant"),
    );
    expect(mutantVsIgg).toBeDefined();
    expect(Number(mutantVsIgg.pAdj)).toBeLessThan(0.05);
  });

  it("builds a box plot with point overlay and significance brackets", () => {
    const result = rResult(c017AnovaId);
    let project = baseProject(c017);
    const added = addResult(
      project,
      c017,
      "C017 co-IP ANOVA",
      "anovaOne",
      c017AnovaRequest.params,
      result,
    );
    project = added.project;
    const model = plot(
      graphSpec({
        graphType: "box",
        yColumnIds: c017Conditions.map((name) => column(c017, name).id),
        linkedResultId: added.result.id,
        style: {
          ...createDefaultGraphStyle(),
          showPoints: true,
          significance: { show: true, showNs: false },
        } as any,
      }),
      c017,
      project,
    );
    expect(model.data.some((trace) => trace.type === "box")).toBe(true);
    expect(
      model.data.some(
        (trace) => trace.type === "box" && (trace as any).boxpoints === "all",
      ),
    ).toBe(true);
    expect((model.layout.annotations ?? []).length).toBeGreaterThanOrEqual(1);
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C017 co-IP ANOVA");
  });
});

/* ------------------------------ C018 -----------------------------------
 * Six independent 4PL standard curves. All xmid values are log10-dose; the
 * app reports EC50 only in a note (10^xmid), not as a parameter. Unknowns
 * are manually inverted and range-flagged.
 * ----------------------------------------------------------------------- */

const c018Analytes = ["IL6", "TNFa", "IL1b", "IL10", "CXCL8", "VEGF"];
const c018TrueEc50: Record<string, number> = {
  IL6: 0.35,
  TNFa: 0.8,
  IL1b: 0.15,
  IL10: 1.2,
  CXCL8: 0.5,
  VEGF: 2.5,
};
const c018Standards: Record<string, SheetData> = {};
const c018Ids: Record<string, number> = {};
for (const analyte of c018Analytes) {
  const table = importCsv(`c018_${analyte}_standards.csv`, "xy", { hasX: true });
  c018Standards[analyte] = table;
  const request = requestFor(
    "nlreg",
    table,
    selection({
      primary: column(table, "Concentration_ng_ml").id,
      secondary: column(table, "Response").id,
    }),
    { nlregModel: "fourPL" },
  );
  c018Ids[analyte] = queue(request.method, request.params);
}
const c018Samples = importCsv("c018_samples.csv", "multiVariable");

function inverse4plFromFit(
  y: number,
  params: Record<string, any>,
  logDose: boolean,
): number | null {
  const a = Number(params.A.estimate);
  const b = Number(params.B.estimate);
  const xmid = Number(params.xmid.estimate);
  const scal = Number(params.scal.estimate);
  const fraction = (y - a) / (b - a);
  if (!(fraction > 0 && fraction < 1) || !(scal !== 0)) return null;
  const x = xmid + scal * Math.log(fraction / (1 - fraction));
  return logDose ? 10 ** x : x;
}

describe("C018 multiplex cytokine panel", () => {
  it("fits all six curves and reports EC50 = 10^xmid with CIs", () => {
    for (const analyte of c018Analytes) {
      const result = rResult(c018Ids[analyte]);
      expect(result.model).toBe("fourPL");
      expect(result.r2).toBeGreaterThan(0.98);
      expect(result.converged).toBe(true);
      expect(String(result.note)).toContain("log10(dose)");
      const params = paramMap(result);
      expect(Object.keys(params).sort()).toEqual(["A", "B", "scal", "xmid"]);
      const ec50 = 10 ** Number(params.xmid.estimate);
      const ec50Low = 10 ** Number(params.xmid.ciLow);
      const ec50High = 10 ** Number(params.xmid.ciHigh);
      expect(ec50Low).toBeLessThan(ec50);
      expect(ec50High).toBeGreaterThan(ec50);
      expect(Math.abs(ec50 - c018TrueEc50[analyte]) / c018TrueEc50[analyte]).toBeLessThan(0.25);
      expect(result.ec50).toBeUndefined();
    }
  });

  it("flags only the out-of-range multiplex samples and back-calculates the rest", () => {
    const flagged: string[] = [];
    const estimated: Record<string, number[]> = {};
    for (const analyte of c018Analytes) {
      const standardY = numericValues(c018Standards[analyte], "Response");
      const low = Math.min(...standardY);
      const high = Math.max(...standardY);
      const params = paramMap(rResult(c018Ids[analyte]));
      estimated[analyte] = numericValues(c018Samples, analyte).map((value, index) => {
        if (value < low || value > high) {
          flagged.push(`${analyte}:P${index + 1}`);
          return Number.NaN;
        }
        const concentration = inverse4plFromFit(value, params, true);
        expect(concentration).not.toBeNull();
        return concentration as number;
      });
      expect(estimated[analyte].filter(Number.isFinite).length).toBeGreaterThanOrEqual(7);
    }
    expect(flagged.sort()).toEqual(["IL6:P7", "VEGF:P8"]);
    expect(Number.isFinite(estimated.IL6[6])).toBe(false);
    expect(Number.isFinite(estimated.VEGF[7])).toBe(false);
    for (const analyte of c018Analytes) {
      for (const value of estimated[analyte].filter(Number.isFinite)) {
        expect(value).toBeGreaterThan(0);
        expect(value).toBeLessThan(1000);
      }
    }
  });

  it("assembles the six-curve EC50 summary table for the report", () => {
    const ec50s = c018Analytes.map((analyte) => {
      const params = paramMap(rResult(c018Ids[analyte]));
      return 10 ** Number(params.xmid.estimate);
    });
    const summary = dataTable("C018 EC50 summary", "column", [
      { title: "Analyte", kind: "label", values: c018Analytes },
      { title: "EC50", kind: "y", values: ec50s },
      {
        title: "OutOfRange",
        kind: "label",
        values: c018Analytes.map((analyte) =>
          analyte === "IL6" ? "P7" : analyte === "VEGF" ? "P8" : "none",
        ),
      },
    ]);
    let project = baseProject(summary);
    for (const analyte of c018Analytes) {
      project = addResult(
        project,
        c018Standards[analyte],
        `C018 ${analyte} 4PL`,
        "nlreg",
        { analyte },
        rResult(c018Ids[analyte]),
      ).project;
    }
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C018 EC50 summary");
    expect(report).toContain("C018 IL6 4PL");
    expect(report).toContain("C018 VEGF 4PL");
  });
});

/* ------------------------------ C019 -----------------------------------
 * Sandwich ELISA. Duplicate means and CV% are precomputed; the CV-failed
 * standard is removed with the real reducer. 4PL inversion is manual.
 * ----------------------------------------------------------------------- */

const c019Standards = importCsv("c019_standards.csv", "xy", { hasX: true });
const c019Cv = numericValues(c019Standards, "CVpct_precomputed");
const c019FailedIndex = c019Cv.findIndex((value) => value > 15);
const c019Clean = removeRow(c019Standards, c019FailedIndex);
const c019Request = requestFor(
  "nlreg",
  c019Clean,
  selection({
    primary: column(c019Clean, "Concentration_ng_ml").id,
    secondary: column(c019Clean, "Mean_precomputed").id,
  }),
  { nlregModel: "fourPL" },
);
const c019Id = queue(c019Request.method, c019Request.params);
const c019Samples = importCsv("c019_samples.csv", "multiVariable");

describe("C019 sandwich ELISA", () => {
  it("computes duplicate mean/CV in the fixture and removes the failed standard", () => {
    expect(c019FailedIndex).toBe(3);
    expect(rowCount(c019Standards)).toBe(8);
    const rep1 = numericValues(c019Standards, "Rep1");
    const rep2 = numericValues(c019Standards, "Rep2");
    const avg = numericValues(c019Standards, "Mean_precomputed");
    const cv = numericValues(c019Standards, "CVpct_precomputed");
    rep1.forEach((value, index) => {
      expectClose(avg[index], mean([value, rep2[index]]), 1e-5);
      expectClose(cv[index], (100 * sd([value, rep2[index]])) / avg[index], 1e-3);
    });
    expect(cv[3]).toBeGreaterThan(15);
    expect(rowCount(c019Clean)).toBe(7);
    expect(numericValues(c019Clean, "CVpct_precomputed").every((value) => value <= 15)).toBe(true);
  });

  it("fits the clean curve and back-calculates only CV-qualified samples", () => {
    const result = rResult(c019Id);
    expect(result.r2).toBeGreaterThan(0.999);
    expect(String(result.note)).toContain("log10(dose)");
    const params = paramMap(result);
    const cv = numericValues(c019Samples, "CVpct_precomputed");
    const truth = numericValues(c019Samples, "TrueConcentration_ng_ml");
    const qualified: number[] = [];
    numericValues(c019Samples, "Mean_precomputed").forEach((value, index) => {
      if (cv[index] > 15) return;
      const concentration = inverse4plFromFit(value, params, true);
      expect(concentration).not.toBeNull();
      expect(Math.abs((concentration as number) - truth[index]) / truth[index]).toBeLessThan(0.25);
      qualified.push(index);
    });
    expect(qualified).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(cv[7]).toBeGreaterThan(15);
    expect(column(c019Samples, "QC_precomputed").values[7]).toBe("CV-outlier");

    const table = dataTable("C019 CV-qualified concentrations", "column", [
      {
        title: "Sample",
        kind: "label",
        values: qualified.map((index) => `U${index + 1}`),
      },
      {
        title: "Concentration",
        kind: "y",
        values: qualified.map((index) => {
          const value = numericValues(c019Samples, "Mean_precomputed")[index];
          return inverse4plFromFit(value, params, true) as number;
        }),
      },
    ]);
    let project = baseProject(table);
    project = addResult(
      project,
      c019Clean,
      "C019 clean 4PL fit",
      "nlreg",
      c019Request.params,
      result,
    ).project;
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C019 CV-qualified concentrations");
    expect(report).not.toContain("U8</td>");
  });

  it("graphs duplicate means with SD from the surviving standards", () => {
    const model = plot(
      withYError(
        graphSpec({
          graphType: "scatter",
          xColumnId: column(c019Clean, "Concentration_ng_ml").id,
          yColumnIds: [column(c019Clean, "Rep1").id, column(c019Clean, "Rep2").id],
        }),
        "sd",
      ),
      c019Clean,
      baseProject(c019Clean),
    );
    expect(model.data).toHaveLength(1);
    expect((model.data[0] as any).name).toBe("Mean");
    expect((model.data[0] as any).x).toHaveLength(7);
    expect((model.data[0] as any).error_y.array).toHaveLength(7);
  });
});

/* ------------------------------ C020 -----------------------------------
 * Parallel-line potency. Log dose is a REAL derived log10 column. The
 * ANCOVA output has coefficients/SE/p and adjusted means but no residual
 * df, coefficient CIs, covariance, or relative potency. Those omissions
 * are asserted explicitly; an external delta-method CI shows what the
 * workflow requires.
 * ----------------------------------------------------------------------- */

const c020Long = importCsv("c020_parallel_long.csv", "multiVariable");
const c020Log = derive(c020Long, "Dose", "log10");
const c020AdditiveRequest = requestFor(
  "ancova",
  c020Log.sheet,
  selection({
    primary: column(c020Log.sheet, "Response").id,
    secondary: c020Log.column.id,
    tertiary: column(c020Log.sheet, "Formulation").id,
  }),
);
const c020AdditiveId = queue(
  c020AdditiveRequest.method,
  c020AdditiveRequest.params,
);
const c020InteractionRequest = requestFor(
  "ancova",
  c020Log.sheet,
  selection({
    primary: column(c020Log.sheet, "Response").id,
    secondary: c020Log.column.id,
    tertiary: column(c020Log.sheet, "Formulation").id,
  }),
  { interaction: true },
);
const c020InteractionId = queue(
  c020InteractionRequest.method,
  c020InteractionRequest.params,
);
const c020Wide = importCsv("c020_parallel_wide.csv", "xy", { hasX: true });

/** Ordinary 3-column OLS covariance, used only to demonstrate the missing
 * relative-potency CI. The app output itself cannot supply this matrix. */
function ancovaCovariance(
  table: SheetData,
  xTitle: string,
  yTitle: string,
  groupTitle: string,
  intercept: number,
  slope: number,
  delta: number,
): { covariance: number[][]; df: number } {
  const x = numericValues(table, xTitle);
  const y = numericValues(table, yTitle);
  const groups = column(table, groupTitle).values;
  const rows: number[][] = [];
  const residuals: number[] = [];
  for (let i = 0; i < y.length; i += 1) {
    const isTest = groups[i] === "Test" ? 1 : 0;
    rows.push([1, x[i], isTest]);
    residuals.push(y[i] - (intercept + slope * x[i] + delta * isTest));
  }
  const xtx = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const row of rows) {
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) xtx[i][j] += row[i] * row[j];
    }
  }
  const inv = invert3(xtx);
  const df = y.length - 3;
  const sigma2 = residuals.reduce((sum, value) => sum + value * value, 0) / df;
  return { covariance: inv.map((row) => row.map((value) => value * sigma2)), df };
}

function invert3(m: number[][]): number[][] {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const determinant = a * A + b * B + c * C;
  const inv = [
    [A, -(b * i - c * h), b * f - c * e],
    [B, a * i - c * g, -(a * f - c * d)],
    [C, -(a * h - b * g), a * e - b * d],
  ];
  return inv.map((row) => row.map((value) => value / determinant));
}

describe("C020 parallel-line potency", () => {
  it("uses a real log10 dose column and returns additive/interaction ANCOVA", () => {
    numericValues(c020Long, "LogDose").forEach((value, index) => {
      const dose = numericValues(c020Long, "Dose")[index];
      expectClose(value, Math.log10(dose), 1e-6);
      expectClose(c020Log.column.values[index] as number, Math.log10(dose), 1e-12);
    });
    const additive = rResult(c020AdditiveId);
    expect(additive.model).toBe("y ~ x + group");
    expect(additive.n).toBe(30);
    const names = additive.coefTable.map((row: any) => row.name);
    expect(names).toEqual(["(Intercept)", "x", "grpTest"]);
    for (const row of additive.coefTable) {
      expect(row.estimate).toBeDefined();
      expect(row.se).toBeDefined();
      expect(row.p).toBeDefined();
      // Since the fix-wave, ANCOVA coefficients carry Wald CIs.
      expect(Number(row.ciLow)).toBeLessThan(Number(row.estimate));
      expect(Number(row.ciHigh)).toBeGreaterThan(Number(row.estimate));
    }
    expect(additive.dfResidual).toBeUndefined();
    expect(additive.covariance).toBeUndefined();
    expect(additive.relativePotency).toBeUndefined();
    expect(additive.groupAdjMeans).toHaveLength(2);

    const interaction = rResult(c020InteractionId);
    const interactionRow = interaction.coefTable.find(
      (row: any) => row.name === "x:grpTest",
    );
    expect(interactionRow).toBeDefined();
    expect(Number(interactionRow.p)).toBeGreaterThan(0.05);
    // Since the fix-wave, the interaction coefficient carries a Wald CI too.
    expect(Number(interactionRow.ciLow)).toBeLessThan(Number(interactionRow.estimate));
  });

  it("computes relative potency and the CI that the app output cannot supply", () => {
    const additive = rResult(c020AdditiveId);
    const byName: Record<string, any> = {};
    for (const row of additive.coefTable) byName[row.name] = row;
    const intercept = Number(byName["(Intercept)"].estimate);
    const slope = Number(byName.x.estimate);
    const delta = Number(byName.grpTest.estimate);
    const relativePotency = 10 ** (delta / slope);
    expect(relativePotency).toBeGreaterThan(2.2);
    expect(relativePotency).toBeLessThan(2.55);
    const { covariance, df } = ancovaCovariance(
      c020Log.sheet,
      "Dose (log10)",
      "Response",
      "Formulation",
      intercept,
      slope,
      delta,
    );
    expect(df).toBe(27);
    const gradient = [0, -delta / slope ** 2, 1 / slope];
    const varianceLog10 =
      gradient[0] * (covariance[0][0] * gradient[0] + covariance[0][1] * gradient[1] + covariance[0][2] * gradient[2]) +
      gradient[1] * (covariance[1][0] * gradient[0] + covariance[1][1] * gradient[1] + covariance[1][2] * gradient[2]) +
      gradient[2] * (covariance[2][0] * gradient[0] + covariance[2][1] * gradient[1] + covariance[2][2] * gradient[2]);
    const logRp = Math.log10(relativePotency);
    const halfWidth = 2.051829516 * Math.sqrt(varianceLog10);
    const low = 10 ** (logRp - halfWidth);
    const high = 10 ** (logRp + halfWidth);
    expect(low).toBeLessThan(relativePotency);
    expect(high).toBeGreaterThan(relativePotency);
    expect(low).toBeGreaterThan(2.0);
    expect(high).toBeLessThan(2.8);

    let project = baseProject(c020Long);
    project = addResult(
      project,
      c020Long,
      "C020 additive ANCOVA",
      "ancova",
      c020AdditiveRequest.params,
      additive,
    ).project;
    project = addResult(
      project,
      c020Long,
      "C020 interaction ANCOVA (parallelism)",
      "ancova",
      c020InteractionRequest.params,
      rResult(c020InteractionId),
    ).project;
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C020 additive ANCOVA");
    expect(report).toContain("C020 interaction ANCOVA (parallelism)");
  });

  it("graphs replicate means and manually annotates the fitted parallel lines", () => {
    const additive = rResult(c020AdditiveId);
    const byName: Record<string, any> = {};
    for (const row of additive.coefTable) byName[row.name] = row;
    const intercept = Number(byName["(Intercept)"].estimate);
    const slope = Number(byName.x.estimate);
    const delta = Number(byName.grpTest.estimate);
    const xMax = Math.log10(16);
    const spec = withYError(
      graphSpec({
        graphType: "line",
        xColumnId: column(c020Wide, "LogDose").id,
        yColumnIds: [column(c020Wide, "Reference").id, column(c020Wide, "Test").id],
        annotations: [
          {
            kind: "line",
            axis: "xy",
            x: 0,
            y: intercept,
            x2: xMax,
            y2: intercept + slope * xMax,
            text: "Reference fit (manual annotation)",
          },
          {
            kind: "line",
            axis: "xy",
            x: 0,
            y: intercept + delta,
            x2: xMax,
            y2: intercept + delta + slope * xMax,
            text: "Test fit (manual annotation)",
          },
        ],
      }),
      "sem",
    );
    const model = plot(spec, c020Wide, baseProject(c020Wide));
    expect(model.data.map((trace: any) => trace.name)).toEqual(["Reference", "Test"]);
    expect((model.data[0] as any).x).toHaveLength(5);
    expect((model.data[1] as any).x).toHaveLength(5);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

/* ------------------------------ C021 -----------------------------------
 * Spike recovery into two matrices. Percent recovery is precomputed.
 * One-sample t-tests are run for each matrix × level; practical acceptance
 * is 80–120%, so a tiny significant bias is not automatically a failure.
 * ----------------------------------------------------------------------- */

const c021Wide = importCsv("c021_recovery_wide.csv", "column");
const c021Names = [
  "Serum_Low",
  "Serum_Mid",
  "Serum_High",
  "Urine_Low",
  "Urine_Mid",
  "Urine_High",
];
const c021Ids: Record<string, number> = {};
for (const name of c021Names) {
  const request = requestFor(
    "ttestOne",
    c021Wide,
    selection({ primary: column(c021Wide, name).id }),
    { mu: 100 },
  );
  c021Ids[name] = queue(request.method, request.params);
}

describe("C021 spike recovery", () => {
  it("runs all six recovery tests and separates significance from 80–120% acceptance", () => {
    const means: Record<string, number> = {};
    for (const name of c021Names) {
      const result = rResult(c021Ids[name]);
      const values = numericValues(c021Wide, name);
      means[name] = mean(values);
      expect(Number.isFinite(result.p)).toBe(true);
      expect(result.ciLow).toBeDefined();
      expect(result.ciHigh).toBeDefined();
    }
    expect(means.Serum_Low).toBeGreaterThan(80);
    expect(means.Serum_Low).toBeLessThan(120);
    expect(rResult(c021Ids.Serum_Low).p).toBeLessThan(0.05);
    expect(means.Serum_High).toBeGreaterThan(80);
    expect(rResult(c021Ids.Serum_High).p).toBeLessThan(0.05);
    expect(means.Urine_High).toBeLessThan(80);
    expect(rResult(c021Ids.Urine_High).p).toBeLessThan(0.001);
    expect(means.Urine_Low).toBeGreaterThan(80);
    expect(means.Urine_Mid).toBeGreaterThan(80);
    expect(rResult(c021Ids.Serum_Mid).p).toBeGreaterThan(0.05);
    expect(rResult(c021Ids.Urine_Mid).p).toBeGreaterThan(0.05);
  });

  it("graphs six recovery groups with 80/100/120% reference lines", () => {
    const model = plot(
      graphSpec({
        graphType: "bar",
        yColumnIds: c021Names.map((name) => column(c021Wide, name).id),
        annotations: [80, 100, 120].map((level) => ({
          kind: "line" as const,
          axis: "xy" as const,
          x: -0.5,
          y: level,
          x2: 5.5,
          y2: level,
          text: `${level}%`,
        })),
        style: { ...createDefaultGraphStyle(), showPoints: true } as any,
      }),
      c021Wide,
      baseProject(c021Wide),
    );
    expect(model.data.filter((trace) => trace.type === "bar")).toHaveLength(6);
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(3);
  });
});

/* ------------------------------ C022 -----------------------------------
 * Lot-to-lot method-comparison trio on 30 real paired samples. Pair
 * mean/difference for the Bland–Altman graph are fixture/precomputed
 * because the derived transform set has no binary arithmetic.
 * ----------------------------------------------------------------------- */

const c022 = importCsv("c022_bridging.csv", "multiVariable");
function c022Request(method: string, overrides: Partial<AnalysisOptions> = {}) {
  return requestFor(
    method,
    c022,
    selection({
      primary: column(c022, "OldLot").id,
      secondary: column(c022, "NewLot").id,
    }),
    overrides,
  );
}
const c022PairedRequest = c022Request("ttestPaired");
const c022DemingRequest = c022Request("deming", { errorRatio: 1 });
const c022PbRequest = c022Request("passingBablok");
const c022BaRequest = c022Request("blandAltman");
const c022PairedId = queue(c022PairedRequest.method, c022PairedRequest.params);
const c022DemingId = queue(c022DemingRequest.method, c022DemingRequest.params);
const c022PbId = queue(c022PbRequest.method, c022PbRequest.params);
const c022BaId = queue(c022BaRequest.method, c022BaRequest.params);

describe("C022 lot-to-lot bridging", () => {
  it("runs the paired t-test, Deming and Passing–Bablok on the same 30 pairs", () => {
    const paired = rResult(c022PairedId);
    const deming = rResult(c022DemingId);
    const pb = rResult(c022PbId);
    expect(paired.p).toBeLessThan(0.001);
    expect(paired.meanDiff).toBeLessThan(0);
    expect(deming.n).toBe(30);
    expect(deming.slope).toBeGreaterThan(1);
    expect(deming.ciSlopeLow).toBeGreaterThan(1);
    expect(deming.ciInterceptLow).toBeLessThan(0);
    expect(deming.ciInterceptHigh).toBeGreaterThan(0);
    expect(deming.errorRatio).toBe(1);
    expect(deming.fitted).toHaveLength(30);
    expect(deming.residuals).toHaveLength(30);
    expect(pb.n).toBe(30);
    expect(pb.nSlopes).toBe(435);
    expect(pb.slope).toBeGreaterThan(1);
    expect(pb.ciSlopeLow).toBeGreaterThan(1);
    expect(pb.ciInterceptLow).toBeLessThan(0);
    expect(pb.ciInterceptHigh).toBeGreaterThan(0);
    expect(pb.positiveCorrelation).toBe(true);
    expect(pb.fitted).toHaveLength(30);
  });

  it("runs Bland–Altman and reproduces its per-pair mean/difference columns", () => {
    const ba = rResult(c022BaId);
    const paired = rResult(c022PairedId);
    expect(ba.n).toBe(30);
    expectClose(Number(ba.meanDiff), Number(paired.meanDiff), 1e-12);
    expect(ba.loaLow).toBeLessThan(0);
    expect(ba.loaHigh).toBeGreaterThan(0);
    expect(ba.biasPercent).toBeLessThan(0);
    expect(ba.pairs).toHaveLength(30);
    const pairMeans = numericValues(c022, "PairMean_precomputed");
    const pairDiffs = numericValues(c022, "OldMinusNew_precomputed");
    ba.pairs.forEach((pair: any, index: number) => {
      expectClose(Number(pair.mean), pairMeans[index], 2e-6);
      expectClose(Number(pair.diff), pairDiffs[index], 2e-6);
    });
    expect(ba.loaCi.loaLow.ciLow).toBeLessThan(ba.loaLow);
    expect(ba.loaCi.loaHigh.ciHigh).toBeGreaterThan(ba.loaHigh);
  });

  it("builds Deming/PB/identity comparison lines and a Bland–Altman plot", () => {
    const deming = rResult(c022DemingId);
    const pb = rResult(c022PbId);
    const ba = rResult(c022BaId);
    const maxX = Math.max(...numericValues(c022, "OldLot"));
    const comparison = plot(
      graphSpec({
        graphType: "scatter",
        xColumnId: column(c022, "OldLot").id,
        yColumnIds: [column(c022, "NewLot").id],
        annotations: [
          { kind: "line", axis: "xy", x: 0, y: 0, x2: maxX, y2: maxX, text: "identity" },
          {
            kind: "line",
            axis: "xy",
            x: 0,
            y: Number(deming.intercept),
            x2: maxX,
            y2: Number(deming.intercept) + Number(deming.slope) * maxX,
            text: "Deming",
          },
          {
            kind: "line",
            axis: "xy",
            x: 0,
            y: Number(pb.intercept),
            x2: maxX,
            y2: Number(pb.intercept) + Number(pb.slope) * maxX,
            text: "Passing–Bablok",
          },
        ],
      }),
      c022,
      baseProject(c022),
    );
    expect((comparison.data[0] as any).x).toHaveLength(30);
    expect((comparison.layout.shapes ?? []).length).toBeGreaterThanOrEqual(3);

    const baPlot = plot(
      graphSpec({
        graphType: "scatter",
        xColumnId: column(c022, "PairMean_precomputed").id,
        yColumnIds: [column(c022, "OldMinusNew_precomputed").id],
        annotations: [
          {
            kind: "line",
            axis: "xy",
            x: 0,
            y: Number(ba.meanDiff),
            x2: maxX * 1.1,
            y2: Number(ba.meanDiff),
            text: "bias",
          },
          {
            kind: "line",
            axis: "xy",
            x: 0,
            y: Number(ba.loaLow),
            x2: maxX * 1.1,
            y2: Number(ba.loaLow),
            text: "lower LoA",
          },
          {
            kind: "line",
            axis: "xy",
            x: 0,
            y: Number(ba.loaHigh),
            x2: maxX * 1.1,
            y2: Number(ba.loaHigh),
            text: "upper LoA",
          },
        ],
      }),
      c022,
      baseProject(c022),
    );
    expect((baPlot.data[0] as any).x).toHaveLength(30);
    expect((baPlot.layout.shapes ?? []).length).toBeGreaterThanOrEqual(3);

    let project = baseProject(c022);
    for (const [title, request, result] of [
      ["C022 paired t-test", c022PairedRequest, rResult(c022PairedId)],
      ["C022 Deming", c022DemingRequest, deming],
      ["C022 Passing–Bablok", c022PbRequest, pb],
      ["C022 Bland–Altman", c022BaRequest, ba],
    ] as const) {
      project = addResult(project, c022, title, request.method, request.params, result).project;
    }
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C022 Deming");
    expect(report).toContain("C022 Passing–Bablok");
    expect(report).toContain("C022 Bland–Altman");
  });
});

/* ------------------------------ C023 -----------------------------------
 * Dilution linearity. Overall observed~expected slope CI contains 1, but
 * per-dilution one-sample tests identify 16× and 32× as affected. This is
 * intentional: the overall slope alone is not a sufficient gate.
 * ----------------------------------------------------------------------- */

const c023Long = importCsv("c023_dilution.csv", "multiVariable");
const c023Wide = importCsv("c023_recovery_wide.csv", "column");
const c023Factors = [1, 2, 4, 8, 16, 32];
const c023LinRequest = requestFor(
  "linreg",
  c023Long,
  selection({
    primary: column(c023Long, "Expected").id,
    secondary: column(c023Long, "Observed").id,
  }),
);
const c023LinId = queue(c023LinRequest.method, c023LinRequest.params);
const c023Ids: Record<number, number> = {};
for (const factor of c023Factors) {
  const request = requestFor(
    "ttestOne",
    c023Wide,
    selection({ primary: column(c023Wide, `Dilution_${factor}`).id }),
    { mu: 100 },
  );
  c023Ids[factor] = queue(request.method, request.params);
}

describe("C023 dilution linearity", () => {
  it("shows the overall slope gate passes while 16×/32× recovery fails", () => {
    const lin = rResult(c023LinId);
    expect(lin.slope).toBeGreaterThan(0.95);
    expect(lin.slope).toBeLessThan(1.05);
    expect(lin.ciSlopeLow).toBeLessThan(1);
    expect(lin.ciSlopeHigh).toBeGreaterThan(1);
    const affected: number[] = [];
    for (const factor of c023Factors) {
      const result = rResult(c023Ids[factor]);
      const avg = mean(numericValues(c023Wide, `Dilution_${factor}`));
      if (avg < 80 || avg > 120 || result.p < 0.05) affected.push(factor);
      if (factor < 16) expect(result.p).toBeGreaterThan(0.05);
      else expect(result.p).toBeLessThan(0.01);
    }
    expect(affected).toEqual([16, 32]);
  });

  it("draws observed-vs-expected identity and per-dilution 100% references", () => {
    const expected = numericValues(c023Long, "Expected");
    const maxExpected = Math.max(...expected);
    const scatter = plot(
      graphSpec({
        graphType: "scatter",
        xColumnId: column(c023Long, "Expected").id,
        yColumnIds: [column(c023Long, "Observed").id],
        annotations: [
          { kind: "line", axis: "xy", x: 0, y: 0, x2: maxExpected, y2: maxExpected, text: "identity" },
        ],
      }),
      c023Long,
      baseProject(c023Long),
    );
    expect((scatter.layout.shapes ?? []).length).toBeGreaterThanOrEqual(1);
    const bars = plot(
      graphSpec({
        graphType: "bar",
        yColumnIds: c023Factors.map((factor) => column(c023Wide, `Dilution_${factor}`).id),
        annotations: [
          { kind: "line", axis: "xy", x: -0.5, y: 100, x2: 5.5, y2: 100, text: "100%" },
        ],
      }),
      c023Wide,
      baseProject(c023Wide),
    );
    expect(bars.data.filter((trace) => trace.type === "bar")).toHaveLength(6);
    expect((bars.layout.shapes ?? []).length).toBeGreaterThanOrEqual(1);
  });
});

/* ------------------------------ C024 -----------------------------------
 * Calibration bridging with Deming. Acceptance is |fitted bias| <= 10% at
 * every calibrator level, not whether the slope CI excludes 1.
 * ----------------------------------------------------------------------- */

const c024 = importCsv("c024_calibrators.csv", "multiVariable");
const c024DemingRequest = requestFor(
  "deming",
  c024,
  selection({
    primary: column(c024, "OldLot").id,
    secondary: column(c024, "NewLot").id,
  }),
  { errorRatio: 1 },
);
const c024DemingId = queue(c024DemingRequest.method, c024DemingRequest.params);

describe("C024 calibration bridging", () => {
  it("accepts the new lot against ±10% bias despite a slope CI above 1", () => {
    const result = rResult(c024DemingId);
    expect(result.n).toBe(12);
    expect(result.ciSlopeLow).toBeGreaterThan(1);
    const old = numericValues(c024, "OldLot");
    const next = numericValues(c024, "NewLot");
    const nominal = numericValues(c024, "Nominal");
    const levels = [...new Set(nominal)];
    const fittedBias: number[] = [];
    const observedBias: number[] = [];
    for (const level of levels) {
      const indices = nominal
        .map((value, index) => (value === level ? index : -1))
        .filter((index) => index >= 0);
      const meanOld = mean(indices.map((index) => old[index]));
      const meanNew = mean(indices.map((index) => next[index]));
      const predicted = Number(result.intercept) + Number(result.slope) * meanOld;
      fittedBias.push((100 * (predicted - meanOld)) / meanOld);
      observedBias.push((100 * (meanNew - meanOld)) / meanOld);
    }
    expect(fittedBias.every((value) => Math.abs(value) <= 10)).toBe(true);
    expect(observedBias.every((value) => Math.abs(value) <= 10)).toBe(true);

    const oldMax = Math.max(...old);
    const model = plot(
      graphSpec({
        graphType: "scatter",
        xColumnId: column(c024, "OldLot").id,
        yColumnIds: [column(c024, "NewLot").id],
        annotations: [
          { kind: "line", axis: "xy", x: 0, y: 0, x2: oldMax, y2: oldMax, text: "identity" },
          {
            kind: "line",
            axis: "xy",
            x: 0,
            y: Number(result.intercept),
            x2: oldMax,
            y2: Number(result.intercept) + Number(result.slope) * oldMax,
            text: "Deming",
          },
        ],
      }),
      c024,
      baseProject(c024),
    );
    expect((model.layout.shapes ?? []).length).toBeGreaterThanOrEqual(2);

    let project = baseProject(c024);
    project = addResult(
      project,
      c024,
      "C024 Deming calibration bridge",
      "deming",
      c024DemingRequest.params,
      result,
    ).project;
    const report = buildProjectReport(project, new Date("2026-12-19T00:00:00Z"));
    expect(report).toContain("C024 Deming calibration bridge");
  });
});