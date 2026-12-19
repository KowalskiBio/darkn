/**
 * Batch D — QA workflows S061–S070 (results, chaining & recompute).
 *
 * Method: drive the REAL async layer the way App.tsx wires it —
 * `createRecomputeQueue`, the queue hooks (onStart/onSuccess/onError/onSettled),
 * `changedDataSheetIds` + `markDependentsStale` + `pruneRuntime`, the debounced
 * recompute pass, `createHistoryManager`, the real request builders
 * (`buildAnalysisRequest` / `buildChainedAnalysisRequest` /
 * `buildRefreshRequest`) and `serializeProject` / `parseProject`.
 *
 * Only the R process is faked in the reducer/queue tests: `fakeOutput`
 * produces deterministic, method-shaped output (linreg OLS fits, Deming
 * closed form, correlation, describe, Shapiro-Wilk stand-ins) from the real
 * request params, and every run is instrumented so tests can assert on actual
 * run counts and ordering. S067/S070 additionally run against a REAL
 * `darkn-server` process with the REAL `r/darkn.R` (spawned on a private port
 * with DARKN_R_SCRIPT / DARKN_DATA_DIR); S070 kills the Rscript child
 * mid-computation and asserts bridge recovery without a frontend reload.
 * Both server suites sign in as the fixture login-file user "alice" (via
 * DARKN_LOGINS) before driving the server.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_OPTIONS,
  analysisSourceFor,
  buildAnalysisRequest,
  buildChainedAnalysisRequest,
  isChainableMethod,
  methodById,
  numericArrayFields,
  type AnalysisOptions,
  type AnalysisRequest,
  type AnalysisSelection,
  type ChainedAnalysisSelection,
  type MethodDef,
} from "../../src/lib/analysis";
import type {
  Cell,
  Column,
  ColumnKind,
  Project,
  SheetData,
  SheetResults,
  TableKind,
} from "../../src/lib/model";
import { parseProject, serializeProject } from "../../src/lib/persistence";
import { createHistoryManager, type HistoryManager } from "../../src/state/history";
import {
  changedDataSheetIds,
  EMPTY_RUN_STATE,
  markDependentsStale,
  pruneRuntime,
  type ResultRunMap,
} from "../../src/state/lineage";
import { createRecomputeQueue } from "../../src/state/recomputeQueue";
import {
  buildRefreshRequest,
  chainParentId,
  chainedChildrenOf,
  dataSheetHash,
  decodeChainBinding,
  inferAnalysisSource,
  inferChainSource,
  orderResultsByChainDependencies,
  withInferredSources,
} from "../../src/state/refresh";
import {
  projectReducer,
  type ProjectAction,
} from "../../src/state/projectReducer";

/* ------------------------------------------------------------------ */
/* deterministic fake R                                                */
/* ------------------------------------------------------------------ */

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sd(values: number[]): number {
  if (values.length < 2) {
    return Number.NaN;
  }
  const m = mean(values);
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - m) ** 2, 0) /
      (values.length - 1),
  );
}

/** Solve (XᵀX) c = Xᵀy for a degree-d polynomial via Gaussian elimination. */
function polyFit(x: number[], y: number[], degree: number): number[] {
  const size = degree + 1;
  const matrix: number[][] = [];
  for (let row = 0; row < size; row += 1) {
    const line: number[] = [];
    for (let col = 0; col < size; col += 1) {
      line.push(x.reduce((sum, value) => sum + value ** (row + col), 0));
    }
    line.push(y.reduce((sum, value, index) => sum + value * x[index] ** row, 0));
    matrix.push(line);
  }
  for (let col = 0; col < size; col += 1) {
    const pivot = matrix[col][col];
    for (let row = col + 1; row < size; row += 1) {
      const factor = matrix[row][col] / pivot;
      for (let k = col; k <= size; k += 1) {
        matrix[row][k] -= factor * matrix[col][k];
      }
    }
  }
  const coefs: number[] = [];
  for (let row = size - 1; row >= 0; row -= 1) {
    let value = matrix[row][size];
    for (let col = row + 1; col < size; col += 1) {
      value -= matrix[row][col] * coefs[size - 1 - col];
    }
    coefs.push(value / matrix[row][row]);
  }
  return coefs.reverse();
}

function polyEval(coefs: number[], x: number): number {
  return coefs.reduce((sum, coefficient, index) => sum + coefficient * x ** index, 0);
}

function linregOutput(params: Record<string, unknown>): unknown {
  const x = (params.x as number[]).filter(Number.isFinite);
  const y = (params.y as number[]).filter(Number.isFinite);
  const degree = typeof params.degree === "number" ? params.degree : 1;
  const coefs = polyFit(x, y, degree);
  const fitted = x.map((value) => polyEval(coefs, value));
  const residuals = y.map((value, index) => value - fitted[index]);
  const residualsSd = sd(residuals);
  const stdResids = residuals.map(
    (value) => (value - mean(residuals)) / residualsSd,
  );
  const fittedOrder = fitted
    .map((value, index) => [value, index] as const)
    .sort((a, b) => a[0] - b[0])
    .map(([, index]) => index);
  const termNames = ["Intercept", "x", "x²", "x³", "x⁴"].slice(0, size_ => 0) ?? [];
  void termNames;
  return {
    intercept: coefs[0],
    slope: coefs[1],
    seIntercept: 0.1,
    seSlope: 0.1,
    r2: 0.9,
    r2Adj: 0.85,
    p: 0.001,
    f: 42,
    df: x.length - degree - 1,
    n: x.length,
    degree,
    fitted,
    residuals,
    pValues: [
      { name: "Intercept", p: 0.01 },
      { name: degree === 1 ? "Slope" : "x", p: 0.02 },
    ],
    coefTable: coefs.map((coefficient, index) => ({
      name: index === 0 ? "Intercept" : `x${index > 1 ? `^${index}` : ""}`,
      estimate: coefficient,
      se: 0.1,
      t: 3,
      p: 0.05,
      ciLow: coefficient - 1,
      ciHigh: coefficient + 1,
    })),
    diagnostics: {
      fitted,
      residuals,
      stdResids,
      cooksD: residuals.map(() => 0),
      leverage: x.map(() => 1 / x.length),
      fittedOrder,
    },
    ...(degree > 1
      ? {
          curve: {
            x: [Math.min(...x), Math.max(...x)],
            y: [
              polyEval(coefs, Math.min(...x)),
              polyEval(coefs, Math.max(...x)),
            ],
          },
        }
      : {}),
  };
}

/** Deterministic Shapiro–Wilk stand-in keyed off the sample's skewness. */
function normalityOutput(params: Record<string, unknown>): unknown {
  const values = (params.values as number[]).filter(
    (value) => typeof value === "number" && Number.isFinite(value),
  );
  const m = mean(values);
  const s = sd(values);
  const skew =
    s > 0
      ? values.reduce((sum, value) => sum + ((value - m) / s) ** 3, 0) /
        values.length
      : 0;
  return {
    method: "Shapiro-Wilk",
    w: Math.max(0.5, 1 - Math.abs(skew) / 8),
    p: Math.max(0.0001, 1 - Math.abs(skew)),
  };
}

function describeOutput(params: Record<string, unknown>): unknown {
  const values = (params.values as number[]).filter(
    (value) => typeof value === "number" && Number.isFinite(value),
  );
  const sorted = [...values].sort((a, b) => a - b);
  const m = mean(values);
  const s = values.length >= 2 ? sd(values) : Number.NaN;
  const sem = s / Math.sqrt(values.length);
  return {
    n: values.length,
    mean: m,
    sd: s,
    sem,
    ciLow: m - 1.96 * sem,
    ciHigh: m + 1.96 * sem,
    median:
      sorted.length % 2 === 1
        ? sorted[(sorted.length - 1) / 2]
        : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2,
    p25: sorted[Math.floor((sorted.length - 1) * 0.25)],
    p75: sorted[Math.floor((sorted.length - 1) * 0.75)],
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

function correlateOutput(params: Record<string, unknown>): unknown {
  const a = params.a as number[];
  const b = params.b as number[];
  const ma = mean(a);
  const mb = mean(b);
  const cov = a.reduce((sum, value, index) => sum + (value - ma) * (b[index] - mb), 0);
  const r = cov / Math.sqrt(a.reduce((s, v) => s + (v - ma) ** 2, 0) * b.reduce((s, v) => s + (v - mb) ** 2, 0));
  return { r, ciLow: r - 0.2, ciHigh: r + 0.2, p: Math.max(0.0001, 1 - Math.abs(r)), n: a.length };
}

/** Deming closed form (orthogonal regression when errorRatio = 1). */
function demingOutput(params: Record<string, unknown>): unknown {
  const a = params.a as number[];
  const b = params.b as number[];
  const lambda = typeof params.errorRatio === "number" ? params.errorRatio : 1;
  const ma = mean(a);
  const mb = mean(b);
  const u = a.reduce((sum, value) => sum + (value - ma) ** 2, 0);
  const q = b.reduce((sum, value) => sum + (value - mb) ** 2, 0);
  const p = a.reduce((sum, value, index) => sum + (value - ma) * (b[index] - mb), 0);
  const discriminant = (u - lambda * q) ** 2 + 4 * lambda * p ** 2;
  const slope = (lambda * q - u + Math.sqrt(discriminant)) / (2 * lambda * p);
  const intercept = mb - slope * ma;
  const fitted = a.map((value) => intercept + slope * value);
  const residuals = b.map((value, index) => value - fitted[index]);
  return {
    method: "Deming",
    intercept,
    slope,
    r: p / Math.sqrt(u * q),
    errorRatio: lambda,
    n: a.length,
    fitted,
    residuals,
    diagnostics: {
      fitted,
      residuals,
      stdResids: residuals.map((value) => value / (sd(residuals) || 1)),
      fittedOrder: fitted
        .map((value, index) => [value, index] as const)
        .sort((x, y) => x[0] - y[0])
        .map(([, index]) => index),
    },
  };
}

/** Deterministic output per method, shaped like the real r/darkn.R payloads. */
function fakeOutput(request: AnalysisRequest): unknown {
  const params = request.params as Record<string, unknown>;
  switch (request.method) {
    case "linreg":
      return linregOutput(params);
    case "normality":
      return normalityOutput(params);
    case "describe":
      return describeOutput(params);
    case "correlate":
      return correlateOutput(params);
    case "deming":
      return demingOutput(params);
    default:
      return { ok: true, method: request.method };
  }
}

/* ------------------------------------------------------------------ */
/* harness (App.tsx wiring, including the chain-cascade hooks)         */
/* ------------------------------------------------------------------ */

interface RefreshTask {
  key: string;
  version: number;
  dataHash: string | null;
}

interface RefreshResult {
  output: unknown;
  params: unknown;
  source: NonNullable<SheetResults["analysis"]["source"]>;
}

interface RunRecord {
  seq: number;
  key: string;
  version: number;
  method: string;
  params: unknown;
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 60; index += 1) {
    await Promise.resolve();
  }
}

/** Poll a condition while real I/O (server calls, child processes) runs. */
async function waitForCondition(
  check: () => boolean,
  timeoutMs = 30000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for condition");
}

/** App's runtimeForLoadedProject (stale-recovery copy). */
function restoredRuntime(project: Project): ResultRunMap {
  const runtime: ResultRunMap = {};
  for (const sheet of project.sheets) {
    if (sheet.type !== "Results") {
      continue;
    }
    const source = sheet.analysis.source;
    if (source?.dataHash === undefined) {
      continue;
    }
    const table = project.sheets.find(
      (candidate): candidate is SheetData =>
        candidate.id === sheet.analysis.tableId && candidate.type === "Data",
    );
    if (table === undefined) {
      continue;
    }
    if (dataSheetHash(table) !== source.dataHash) {
      runtime[sheet.id] = {
        revision: 1,
        stale: true,
        running: false,
        runningRevision: null,
        error: null,
      };
    }
  }
  return runtime;
}

interface Harness {
  readonly project: Project;
  readonly runtime: ResultRunMap;
  readonly history: HistoryManager;
  readonly runs: RunRecord[];
  readonly applied: { key: string; params: unknown; output: unknown }[];
  readonly errors: Record<string, string>;
  /** Fail the next run whose method matches, with this error. */
  failNext(method: string, error: string): void;
  /** Hold the next run until release()/failHeld(). */
  holdNextRun(): Deferred;
  /**
   * Deliver a result exactly the way the queue's onSuccess does in App.tsx:
   * apply the output, clear the run state, then re-snapshot chained children.
   * Used to model a manual refresh or a recreated analysis.
   */
  applyResult: (
    sheetId: string,
    result: {
      output: unknown;
      params: unknown;
      source: SheetResults["analysis"]["source"];
    },
  ) => void;
  dispatch: (
    action: ProjectAction,
    options?: { recordHistory?: boolean },
  ) => void;
  undo: () => Project | null;
  redo: () => Project | null;
  /** Fire the debounced recompute pass (App: RECOMPUTE_DEBOUNCE_MS later). */
  flushRecompute: () => void;
  settle: () => Promise<void>;
  sheet: (id: string) => Project["sheets"][number];
  data: (id: string) => SheetData;
  results: (id: string) => SheetResults;
  resultsList: () => SheetResults[];
}

function makeHarness(
  initial: Project,
  options: { immediate?: boolean } = {},
): Harness {
  const immediate = options.immediate ?? true;
  let project = initial;
  // Results created earlier in the session carry a fresh runtime entry; the
  // app creates these whenever an analysis is added or a refresh lands.
  let runtime: ResultRunMap = Object.fromEntries(
    initial.sheets
      .filter((sheet) => sheet.type === "Results")
      .map((sheet) => [sheet.id, { ...EMPTY_RUN_STATE }]),
  );
  const errors: Record<string, string> = {};
  const runs: RunRecord[] = [];
  const applied: { key: string; params: unknown; output: unknown }[] = [];
  const failures: { method: string; error: string }[] = [];
  const gates: Deferred[] = [];
  const history = createHistoryManager({
    scheduleTimer: () => null,
    cancelTimer: () => undefined,
  });
  let runSeq = 0;
  let recomputePending = false;

  const findTable = (sheet: SheetResults): SheetData | undefined =>
    project.sheets.find(
      (candidate): candidate is SheetData =>
        candidate.id === sheet.analysis.tableId && candidate.type === "Data",
    );

  const resultsList = (): SheetResults[] =>
    project.sheets.filter((sheet): sheet is SheetResults => {
      return sheet.type === "Results";
    });

  const queue = createRecomputeQueue<RefreshTask, RefreshResult>({
    shouldRun: (task) => {
      const sheet = project.sheets.find(
        (candidate) => candidate.id === task.key,
      );
      if (sheet === undefined || sheet.type !== "Results") {
        return false;
      }
      const state = runtime[task.key];
      if (
        state === undefined ||
        state.revision !== task.version ||
        !state.stale
      ) {
        return false;
      }
      const table = findTable(sheet);
      const currentHash = table !== undefined ? dataSheetHash(table) : null;
      return currentHash === task.dataHash;
    },
    run: async (task) => {
      const sheet = project.sheets.find(
        (candidate): candidate is SheetResults =>
          candidate.id === task.key && candidate.type === "Results",
      );
      if (sheet === undefined) {
        throw new Error("The results sheet no longer exists.");
      }
      const table = findTable(sheet);
      if (table === undefined) {
        throw new Error("The source data table is no longer available.");
      }
      const request = buildRefreshRequest(
        sheet,
        table,
        project.equations,
        resultsList(),
      );
      const failure = failures.find((entry) => entry.method === request.method);
      if (failure !== undefined) {
        failures.splice(failures.indexOf(failure), 1);
        throw new Error(failure.error);
      }
      const gate = gates.shift();
      if (gate !== undefined) {
        await gate.promise;
      }
      runSeq += 1;
      runs.push({
        seq: runSeq,
        key: task.key,
        version: task.version,
        method: request.method,
        params: request.params,
      });
      return {
        output: fakeOutput(request),
        params: request.params,
        source: request.source,
      };
    },
    onStart: (task) => {
      const state = runtime[task.key] ?? EMPTY_RUN_STATE;
      runtime = {
        ...runtime,
        [task.key]: { ...state, running: true, runningRevision: task.version },
      };
    },
    onSuccess: (task, result) => {
      project = projectReducer(project, {
        type: "results/applyOutput",
        sheetId: task.key,
        output: result.output,
        params: result.params,
        source: result.source,
      });
      applied.push({ key: task.key, params: result.params, output: result.output });
      delete errors[task.key];
      const state = runtime[task.key];
      if (state !== undefined && state.revision === task.version) {
        runtime = {
          ...runtime,
          [task.key]: {
            ...state,
            stale: false,
            running: false,
            runningRevision: null,
            error: null,
          },
        };
      }
      // App.tsx: results chained from a refreshed sheet re-snapshot.
      const children = orderResultsByChainDependencies(
        // chainedChildrenOf is exercised indirectly: children carry the chain
        // binding and share the same base table, so re-mark every result whose
        // chain parent just produced a fresh output.
        resultsList().filter(
          (sheet) =>
            chainParentId(sheet) === task.key &&
            runtime[sheet.id] !== undefined &&
            !runtime[sheet.id].stale,
        ),
      );
      if (children.length > 0) {
        runtime = { ...runtime };
        for (const child of children) {
          const state = runtime[child.id];
          runtime[child.id] = {
            ...state,
            revision: state.revision + 1,
            stale: true,
            error: null,
          };
        }
        scheduleRecompute();
      }
    },
    onError: (task, error) => {
      const message = error instanceof Error ? error.message : String(error);
      const state = runtime[task.key];
      if (state !== undefined && state.revision === task.version) {
        errors[task.key] = message;
        runtime = {
          ...runtime,
          [task.key]: {
            ...state,
            stale: false,
            running: false,
            runningRevision: null,
            error: message,
          },
        };
      }
      // App.tsx: a chained result cannot be fresher than a failed parent.
      const children = resultsList().filter(
        (sheet) => chainParentId(sheet) === task.key,
      );
      if (children.length > 0) {
        runtime = { ...runtime };
        const parentTitle =
          project.sheets.find((sheet) => sheet.id === task.key)?.title ??
          task.key;
        for (const child of children) {
          const state = runtime[child.id];
          if (state === undefined) {
            continue;
          }
          runtime[child.id] = {
            ...state,
            stale: false,
            running: false,
            runningRevision: null,
            error: `Upstream result “${parentTitle}” failed to refresh: ${message}`,
          };
        }
      }
    },
    onSettled: (task) => {
      const state = runtime[task.key];
      if (state !== undefined && state.runningRevision === task.version) {
        runtime = {
          ...runtime,
          [task.key]: { ...state, running: false, runningRevision: null },
        };
      }
    },
  });

  function enqueueStale(): void {
    const stale: { sheet: SheetResults; dataHash: string | null }[] = [];
    for (const sheet of project.sheets) {
      if (sheet.type !== "Results") {
        continue;
      }
      const state = runtime[sheet.id];
      if (
        state !== undefined &&
        state.stale &&
        state.runningRevision !== state.revision &&
        !queue.has(sheet.id, state.revision)
      ) {
        const table = findTable(sheet);
        stale.push({
          sheet,
          dataHash: table !== undefined ? dataSheetHash(table) : null,
        });
      }
    }
    for (const sheet of orderResultsByChainDependencies(
      stale.map((item) => item.sheet),
    )) {
      const item = stale.find((candidate) => candidate.sheet === sheet);
      if (item === undefined) {
        continue;
      }
      queue.enqueue({
        key: sheet.id,
        version: runtime[sheet.id].revision,
        dataHash: item.dataHash,
      });
    }
  }

  function scheduleRecompute(): void {
    if (immediate) {
      enqueueStale();
      return;
    }
    recomputePending = true;
  }

  function handleDataTransition(previous: Project, next: Project): void {
    const changed = changedDataSheetIds(previous, next);
    const nextResultIds = new Set(
      next.sheets
        .filter((sheet) => sheet.type === "Results")
        .map((sheet) => sheet.id),
    );
    const removedResultIds: string[] = [];
    for (const sheet of previous.sheets) {
      if (sheet.type === "Results" && !nextResultIds.has(sheet.id)) {
        queue.cancel(sheet.id);
        removedResultIds.push(sheet.id);
      }
    }
    runtime = pruneRuntime(next, runtime);
    let staleIds: string[] = [];
    if (changed.length > 0) {
      const marked = markDependentsStale(next, changed, runtime);
      runtime = marked.runtime;
      staleIds = marked.staleIds;
    }
    const restored = restoredRuntime(next);
    let restoredStale = false;
    for (const [sheetId, state] of Object.entries(restored)) {
      if (runtime[sheetId] === undefined) {
        runtime = { ...runtime, [sheetId]: state };
        restoredStale = true;
      }
    }
    // App.tsx: deleting a chain parent flags the chained result stale.
    const dangling: string[] = [];
    if (removedResultIds.length > 0) {
      const survivors = resultsList();
      const children: string[] = [];
      for (const removedId of removedResultIds) {
        for (const child of survivors) {
          if (chainParentId(child) === removedId && !children.includes(child.id)) {
            children.push(child.id);
          }
        }
      }
      for (const childId of children) {
        const state = runtime[childId];
        if (state === undefined || state.stale) {
          continue;
        }
        runtime = {
          ...runtime,
          [childId]: {
            ...state,
            revision: state.revision + 1,
            stale: true,
            error: null,
          },
        };
        dangling.push(childId);
      }
    }
    // App.tsx: undo of a deletion clears the dangling error and re-derives.
    const rechain: string[] = [];
    const restoredParents = next.sheets.filter(
      (sheet) =>
        sheet.type === "Results" &&
        !previous.sheets.some(
          (candidate) =>
            candidate.type === "Results" && candidate.id === sheet.id,
        ),
    );
    if (restoredParents.length > 0) {
      const survivors = resultsList();
      const children: string[] = [];
      for (const parent of restoredParents) {
        for (const child of survivors) {
          if (chainParentId(child) === parent.id && !children.includes(child.id)) {
            children.push(child.id);
          }
        }
      }
      for (const childId of children) {
        const state = runtime[childId];
        if (state === undefined || state.error === null) {
          continue;
        }
        runtime = {
          ...runtime,
          [childId]: {
            ...state,
            revision: state.revision + 1,
            stale: true,
            error: null,
          },
        };
        rechain.push(childId);
      }
    }
    if (
      staleIds.length > 0 ||
      restoredStale ||
      dangling.length > 0 ||
      rechain.length > 0
    ) {
      scheduleRecompute();
    }
  }

  function dispatch(
    action: ProjectAction,
    dispatchOptions: { recordHistory?: boolean } = {},
  ): void {
    const previous = project;
    const next = projectReducer(previous, action);
    if (next === previous) {
      return;
    }
    project = next;
    if (dispatchOptions.recordHistory !== false) {
      history.commit(previous, action);
    }
    if (action.type !== "graph/updateSpec") {
      handleDataTransition(previous, next);
    }
  }

  function restore(snapshot: Project): void {
    const previous = project;
    project = snapshot;
    handleDataTransition(previous, snapshot);
  }

  function undo(): Project | null {
    const previous = history.undo(project);
    if (previous === null) {
      return null;
    }
    restore(previous);
    return previous;
  }

  function redo(): Project | null {
    const next = history.redo(project);
    if (next === null) {
      return null;
    }
    restore(next);
    return next;
  }

  function applyResult(
    sheetId: string,
    result: {
      output: unknown;
      params: unknown;
      source: SheetResults["analysis"]["source"];
    },
  ): void {
    const state = runtime[sheetId];
    dispatch(
      {
        type: "results/applyOutput",
        sheetId,
        output: result.output,
        params: result.params,
        source: result.source,
      },
      { recordHistory: false },
    );
    if (state !== undefined) {
      runtime = {
        ...runtime,
        [sheetId]: {
          ...state,
          stale: false,
          running: false,
          runningRevision: null,
          error: null,
        },
      };
      delete errors[sheetId];
    }
    const children = resultsList().filter(
      (child) =>
        chainParentId(child) === sheetId &&
        runtime[child.id]?.stale !== true,
    );
    if (children.length > 0) {
      runtime = { ...runtime };
      for (const child of children) {
        const childState = runtime[child.id];
        if (childState === undefined) {
          continue;
        }
        runtime[child.id] = {
          ...childState,
          revision: childState.revision + 1,
          stale: true,
          error: null,
        };
        delete errors[child.id];
      }
      scheduleRecompute();
    }
  }

  return {
    get project() {
      return project;
    },
    get runtime() {
      return runtime;
    },
    get history() {
      return history;
    },
    get runs() {
      return runs;
    },
    get applied() {
      return applied;
    },
    get errors() {
      return errors;
    },
    failNext(method: string, error: string): void {
      failures.push({ method, error });
    },
    holdNextRun(): Deferred {
      const gate = deferred();
      gates.push(gate);
      return gate;
    },
    applyResult,
    dispatch,
    undo,
    redo,
    flushRecompute(): void {
      if (recomputePending) {
        recomputePending = false;
        enqueueStale();
      }
    },
    settle: flushMicrotasks,
    sheet: (id) => {
      const sheet = project.sheets.find((candidate) => candidate.id === id);
      if (sheet === undefined) {
        throw new Error(`sheet ${id} missing`);
      }
      return sheet;
    },
    data: (id) => {
      const sheet = project.sheets.find(
        (candidate): candidate is SheetData =>
          candidate.id === id && candidate.type === "Data",
      );
      if (sheet === undefined) {
        throw new Error(`data sheet ${id} missing`);
      }
      return sheet;
    },
    results: (id) => {
      const sheet = project.sheets.find(
        (candidate): candidate is SheetResults =>
          candidate.id === id && candidate.type === "Results",
      );
      if (sheet === undefined) {
        throw new Error(`results sheet ${id} missing`);
      }
      return sheet;
    },
    resultsList,
  };
}

/* ------------------------------------------------------------------ */
/* builders                                                            */
/* ------------------------------------------------------------------ */

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

function column(
  id: string,
  title: string,
  kind: ColumnKind,
  values: Cell[],
): Column {
  return { id, title, kind, values };
}

function table(
  id: string,
  title: string,
  kind: TableKind,
  columns: Column[],
): SheetData {
  return { type: "Data", id, title, tableKind: kind, columns };
}

function projectOf(sheets: Project["sheets"]): Project {
  return {
    version: 1,
    id: nextId("project"),
    name: "Batch D",
    created_at: new Date(0).toISOString(),
    sheets,
  };
}

function method(id: string): MethodDef {
  const def = methodById(id);
  if (def === undefined) {
    throw new Error(`${id} method is not registered`);
  }
  return def;
}

function baseSelection(primary: string | null): AnalysisSelection {
  return {
    primary,
    secondary: null,
    tertiary: null,
    many: [],
    time: null,
    status: null,
    group: null,
    subject: null,
    weights: null,
  };
}

function pairSelection(primary: string, secondary: string): AnalysisSelection {
  return { ...baseSelection(primary), secondary };
}

/**
 * Build a Results sheet exactly the way AnalysisDialog + App.onAnalysisCreated
 * do (column source): params from the real request builder, then enrichment.
 */
function makeColumnResults(
  def: MethodDef,
  tableSheet: SheetData,
  selection: AnalysisSelection,
  id: string,
  title: string,
  options: AnalysisOptions = DEFAULT_OPTIONS,
): SheetResults {
  const request = buildAnalysisRequest(def, tableSheet, selection, options);
  const created: SheetResults = {
    type: "Results",
    id,
    title,
    analysis: {
      method: request.method,
      tableId: tableSheet.id,
      params: request.params,
      source: analysisSourceFor(def, selection, options) ?? undefined,
    },
    output: fakeOutput(request),
  };
  const inferred =
    created.analysis.source == null
      ? inferAnalysisSource(created, tableSheet)
      : null;
  return {
    ...created,
    analysis: { ...created.analysis, source: created.analysis.source ?? inferred },
  };
}

/**
 * Build a chained Results sheet exactly the way AnalysisDialog (source: null)
 * + App.onAnalysisCreated (chain-binding inference) do.
 */
function makeChainedResults(
  def: MethodDef,
  parent: SheetResults,
  selection: ChainedAnalysisSelection,
  id: string,
  title: string,
  context: { table: SheetData; siblings: SheetResults[] },
  options: AnalysisOptions = DEFAULT_OPTIONS,
): SheetResults {
  const request = buildChainedAnalysisRequest(def, parent, selection, options);
  const created: SheetResults = {
    type: "Results",
    id,
    title,
    analysis: {
      method: request.method,
      // AnalysisDialog binds chained results to the parent's table id.
      tableId: parent.analysis.tableId,
      params: request.params,
      source: null,
    },
    output: fakeOutput(request),
  };
  const enriched = inferAnalysisSource(created, context.table);
  const chain =
    enriched === null
      ? inferChainSource(created, context.siblings, context.table)
      : null;
  return {
    ...created,
    analysis: { ...created.analysis, source: enriched ?? chain },
  };
}

/* ------------------------------------------------------------------ */
/* shared fixtures                                                     */
/* ------------------------------------------------------------------ */

const X_VALUES = [1, 2, 3, 4, 5, 6];
const Y_VALUES = [2.1, 4.0, 6.2, 7.9, 10.1, 12.0];

function xyTable(id = "t1"): SheetData {
  return table(id, "Dose response", "xy", [
    column("x1", "Dose", "x", [...X_VALUES]),
    column("y1", "Response", "y", [...Y_VALUES]),
  ]);
}

function linregSheet(tableSheet: SheetData, id = "r1", title = "Fit"): SheetResults {
  return makeColumnResults(
    method("linreg"),
    tableSheet,
    pairSelection(tableSheet.columns[0].id, tableSheet.columns[1].id),
    id,
    title,
  );
}

/* ------------------------------------------------------------------ */
/* S061 — chain normality on linreg residuals, then edit the source    */
/* ------------------------------------------------------------------ */

describe("S061 — chained normality re-snapshots after a source edit", () => {
  function chainedSetup() {
    const t1 = xyTable();
    const lin = linregSheet(t1, "r-lin", "Fit of Dose response");
    const parentSelection: ChainedAnalysisSelection = { primary: "residuals" };
    const norm = makeChainedResults(
      method("normality"),
      lin,
      parentSelection,
      "r-norm",
      "Normality of Fit of Dose response",
      { table: t1, siblings: [lin] },
    );
    expect(chainParentId(norm)).toBe(lin.id);
    expect(decodeChainBinding(norm.analysis.source)?.paths).toEqual([
      "residuals",
    ]);
    const harness = makeHarness(projectOf([t1, lin, norm]));
    return { harness, t1, lin, norm };
  }

  it("re-derives the chained normality from the parent's NEW residuals", async () => {
    const { harness, t1, lin, norm } = chainedSetup();
    expect(harness.runs).toEqual([]);

    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 0,
      value: 9.5,
    });
    await harness.settle();

    // One run per result, parent before child, no duplicates.
    expect(harness.runs.map((run) => run.key)).toEqual([lin.id, norm.id]);
    const linRun = harness.runs[0];
    const normRun = harness.runs[1];
    expect(linRun.version).toBe(1);
    expect(normRun.version).toBe(1);

    const linAfter = harness.results(lin.id);
    const normAfter = harness.results(norm.id);
    const newResiduals = (linAfter.output as { residuals: number[] }).residuals;
    expect(newResiduals).not.toEqual(Y_VALUES);
    // The chained params are the parent's fresh residuals, not the originals.
    expect(normAfter.analysis.params).toMatchObject({ values: newResiduals });
    expect(normRun.params).toMatchObject({ values: newResiduals });
    expect(normAfter.output).toEqual(fakeOutput({
      method: "normality",
      params: { values: newResiduals },
    } as AnalysisRequest));

    // Neither sheet is left stale or erroring.
    expect(harness.runtime[lin.id]).toMatchObject({ stale: false, error: null });
    expect(harness.runtime[norm.id]).toMatchObject({ stale: false, error: null });

    // The chain binding now carries the post-edit source hash.
    expect(normAfter.analysis.source?.dataHash).toBe(dataSheetHash(harness.data(t1.id)));
    expect(harness.data(t1.id).columns[1].values[0]).toBe(9.5);
    void t1;
  });

  it("keeps the chain binding intact across save/load (parseProject round-trip)", () => {
    const { harness, lin, norm } = chainedSetup();
    const wire = JSON.parse(JSON.stringify(serializeProject(harness.project)));
    const loaded = withInferredSources(parseProject(wire));
    const loadedNorm = loaded.sheets.find(
      (sheet): sheet is SheetResults => sheet.id === norm.id,
    );
    expect(loadedNorm).toBeDefined();
    expect(chainParentId(loadedNorm as SheetResults)).toBe(lin.id);
    expect(decodeChainBinding(loadedNorm?.analysis.source)?.paths).toEqual([
      "residuals",
    ]);
    // withInferredSources must not rebind the chain to a table column.
    expect(
      (loadedNorm?.analysis.source?.selection.primary ?? null),
    ).toBeNull();
  });

  it("a second edit re-snapshots the chain again (no stale drift)", async () => {
    const { harness, t1, lin, norm } = chainedSetup();
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 1,
      value: 5,
    });
    await harness.settle();
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 2,
      value: 11,
    });
    await harness.settle();

    expect(harness.runs.filter((run) => run.key === norm.id)).toHaveLength(2);
    const linAfter = harness.results(lin.id);
    const normAfter = harness.results(norm.id);
    expect(normAfter.analysis.params).toMatchObject({
      values: (linAfter.output as { residuals: number[] }).residuals,
    });
    expect(harness.runtime[norm.id]).toMatchObject({ stale: false });
  });
});

/* ------------------------------------------------------------------ */
/* S062 — chain fitted-vs-residuals, then change the fit's degree      */
/* ------------------------------------------------------------------ */

describe("S062 — chained correlate follows a changed polynomial degree", () => {
  function fittedResidualChain() {
    const t1 = xyTable();
    const lin = linregSheet(t1, "r-lin", "Fit");
    const corr = makeChainedResults(
      method("correlate"),
      lin,
      { primary: "fitted", secondary: "residuals" },
      "r-corr",
      "Correlation of Fit",
      { table: t1, siblings: [lin] },
    );
    expect(decodeChainBinding(corr.analysis.source)?.paths).toEqual([
      "fitted",
      "residuals",
    ]);
    const harness = makeHarness(projectOf([t1, lin, corr]));
    return { harness, t1, lin, corr };
  }

  it("re-runs the chain when the fit is refit at degree 2", async () => {
    const { harness, t1, lin, corr } = fittedResidualChain();
    expect(
      (harness.results(corr.id).analysis.params as { a: number[] }).a,
    ).toEqual((harness.results(lin.id).output as { fitted: number[] }).fitted);

    // The app's only degree-change path is re-running the analysis: the new
    // output lands through results/applyOutput (recordHistory:false), exactly
    // as a refresh would deliver it.
    const degree2 = makeColumnResults(
      method("linreg"),
      t1,
      pairSelection(t1.columns[0].id, t1.columns[1].id),
      lin.id,
      lin.title,
      { ...DEFAULT_OPTIONS, linregDegree: 2 },
    );
    harness.applyResult(lin.id, {
      output: degree2.output,
      params: degree2.analysis.params,
      source: degree2.analysis.source,
    });
    await harness.settle();

    // The parent's own applyOutput is not a recompute run.
    expect(harness.runs.filter((run) => run.key === lin.id)).toHaveLength(0);
    // The chained correlate re-derived exactly once from the new arrays.
    expect(harness.runs.map((run) => run.key)).toEqual([corr.id]);
    const corrAfter = harness.results(corr.id);
    const linOutput = harness.results(lin.id).output as {
      fitted: number[];
      residuals: number[];
    };
    expect(corrAfter.analysis.params).toMatchObject({
      a: linOutput.fitted,
      b: linOutput.residuals,
    });
    expect((corrAfter.analysis.params as { a: number[] }).a).not.toEqual(
      X_VALUES,
    );
    expect(harness.runtime[corr.id]).toMatchObject({ stale: false, error: null });
    void t1;
  });

  it("a degree-2 refit changes the fitted arrays the chain consumes", () => {
    const t1 = xyTable();
    const degree1 = linregSheet(t1);
    const degree2 = makeColumnResults(
      method("linreg"),
      t1,
      pairSelection(t1.columns[0].id, t1.columns[1].id),
      "r2",
      "Fit",
      { ...DEFAULT_OPTIONS, linregDegree: 2 },
    );
    const fitted1 = (degree1.output as { fitted: number[] }).fitted;
    const fitted2 = (degree2.output as { fitted: number[] }).fitted;
    expect(fitted1).not.toEqual(fitted2);
    expect(decodeChainBinding(degree2.analysis.source)?.paths).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* S063 — delete the source Results sheet of a chained result          */
/* ------------------------------------------------------------------ */

describe("S063 — dangling chain after deleting the source Results sheet", () => {
  function danglingSetup() {
    const t1 = xyTable();
    const lin = linregSheet(t1, "r-lin", "Fit");
    const norm = makeChainedResults(
      method("normality"),
      lin,
      { primary: "residuals" },
      "r-norm",
      "Normality of Fit",
      { table: t1, siblings: [lin] },
    );
    const harness = makeHarness(projectOf([t1, lin, norm]));
    return { harness, t1, lin, norm };
  }

  it("flags the chained result stale and reports the missing parent", async () => {
    const { harness, lin, norm } = danglingSetup();
    harness.dispatch({ type: "sheet/delete", sheetId: lin.id });
    await harness.settle();

    // The deletion advanced the chained result's revision: the attempted
    // re-derive fails with an informative error while the last good output
    // stays visible.
    expect(harness.runtime[norm.id]).toMatchObject({
      stale: false,
      revision: 1,
      error: expect.stringContaining("no longer exists"),
    });
    expect(harness.errors[norm.id]).toContain("no longer exists");
    expect(harness.results(norm.id).output).not.toBeNull();
    // No R call is even attempted: the chain cannot be rebuilt.
    expect(harness.runs).toEqual([]);
    void lin;
  });

  it("stays dangling (with an error) when the data is edited afterwards", async () => {
    const { harness, t1, norm } = danglingSetup();
    harness.dispatch({ type: "sheet/delete", sheetId: "r-lin" });
    await harness.settle();
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 0,
      value: 4,
    });
    await harness.settle();

    expect(harness.runs).toEqual([]);
    expect(harness.errors[norm.id]).toContain("no longer exists");
    expect(harness.runtime[norm.id]).toMatchObject({
      stale: false,
      revision: 2,
    });
  });

  it("undo of the deletion restores the chain and re-derives cleanly", async () => {
    const { harness, lin, norm } = danglingSetup();
    harness.dispatch({ type: "sheet/delete", sheetId: lin.id });
    await harness.settle();
    expect(harness.errors[norm.id]).toBeDefined();

    harness.undo();
    await harness.settle();

    expect(harness.sheet(lin.id)).toBeDefined();
    // The dangling probe never reached R; the restored chain re-derives once.
    expect(harness.runs.filter((run) => run.key === norm.id)).toHaveLength(1);
    expect(harness.errors[norm.id]).toBeUndefined();
    expect(harness.runtime[norm.id]).toMatchObject({ stale: false, error: null });
    const normAfter = harness.results(norm.id);
    const residuals = (harness.results(lin.id).output as { residuals: number[] })
      .residuals;
    expect(normAfter.analysis.params).toMatchObject({ values: residuals });
  });

  it("replacing the fit (delete + new sheet) leaves the old chain dangling but a new chain works", async () => {
    const { harness, t1, lin, norm } = danglingSetup();
    harness.dispatch({ type: "sheet/delete", sheetId: lin.id });
    await harness.settle();
    expect(harness.errors[norm.id]).toContain("no longer exists");

    const lin2 = makeColumnResults(
      method("linreg"),
      t1,
      pairSelection(t1.columns[0].id, t1.columns[1].id),
      "r-lin2",
      "Fit (deg 2)",
      { ...DEFAULT_OPTIONS, linregDegree: 2 },
    );
    harness.dispatch({ type: "results/add", sheet: lin2 });
    await harness.settle();

    // The old chain keeps reporting its missing parent...
    expect(harness.errors[norm.id]).toContain("no longer exists");
    // ...and a fresh chain from the replacement re-derives normally.
    const norm2 = makeChainedResults(
      method("normality"),
      lin2,
      { primary: "residuals" },
      "r-norm2",
      "Normality of Fit (deg 2)",
      { table: t1, siblings: [lin2] },
    );
    expect(chainParentId(norm2)).toBe(lin2.id);
    harness.dispatch({ type: "results/add", sheet: norm2 });
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 3,
      value: 8.4,
    });
    await harness.settle();
    expect(harness.runs.filter((run) => run.key === norm2.id)).toHaveLength(1);
    expect(harness.errors[norm2.id]).toBeUndefined();
    expect(harness.results(norm2.id).analysis.params).toMatchObject({
      values: (harness.results(lin2.id).output as { residuals: number[] })
        .residuals,
    });
  });
});

/* ------------------------------------------------------------------ */
/* S064 — chain from a Results sheet whose arrays are all null         */
/* ------------------------------------------------------------------ */

describe("S064 — chaining from all-null result arrays is rejected defensively", () => {
  it("all-null arrays are not eligible chain sources", () => {
    const allNull = {
      fitted: [null, null, null, null],
      residuals: [null, null, null, null],
    };
    expect(numericArrayFields(allNull)).toEqual([]);
    const empty = { fitted: [], residuals: [] };
    expect(numericArrayFields(empty)).toEqual([]);
  });

  it("the chain request builder throws a defensive error for all-null parents", () => {
    const t1 = xyTable();
    const broken: SheetResults = {
      type: "Results",
      id: "r-null",
      title: "Broken fit",
      analysis: {
        method: "linreg",
        tableId: t1.id,
        params: { x: [1, 2, 3], y: [1, 2, 3], ciWidth: 95 },
        source: null,
      },
      output: {
        fitted: [null, null, null],
        residuals: [null, null, null],
      },
    };
    const def = method("normality");
    expect(() =>
      buildChainedAnalysisRequest(def, broken, { primary: "residuals" }, DEFAULT_OPTIONS),
    ).toThrow("Choose a numeric result array.");
    expect(() =>
      buildChainedAnalysisRequest(def, broken, { primary: "fitted" }, DEFAULT_OPTIONS),
    ).toThrow("Choose a numeric result array.");
  });

  it("an unknown path errors instead of silently chaining nothing", () => {
    const t1 = xyTable();
    const lin = linregSheet(t1);
    expect(() =>
      buildChainedAnalysisRequest(
        method("normality"),
        lin,
        { primary: "does.not.exist" },
        DEFAULT_OPTIONS,
      ),
    ).toThrow("Choose a numeric result array.");
  });

  it("partially-null arrays chain with an explicit exclusion warning", () => {
    const t1 = xyTable();
    const partial: SheetResults = {
      type: "Results",
      id: "r-partial",
      title: "Partial fit",
      analysis: {
        method: "linreg",
        tableId: t1.id,
        params: { x: [1, 2, 3, 4], y: [1, 2, 3, 4], ciWidth: 95 },
        source: null,
      },
      output: { residuals: [null, 1.5, null, -0.5, 2.5] },
    };
    const request = buildChainedAnalysisRequest(
      method("normality"),
      partial,
      { primary: "residuals" },
      DEFAULT_OPTIONS,
    );
    expect(request.params).toMatchObject({ values: [1.5, -0.5, 2.5] });
    expect(request.warnings).toEqual(["2 missing values excluded."]);
  });

  it("a chain binding is not inferred from an all-null parent", () => {
    const t1 = xyTable();
    const broken: SheetResults = {
      type: "Results",
      id: "r-null",
      title: "Broken fit",
      analysis: {
        method: "linreg",
        tableId: t1.id,
        params: { x: [1, 2, 3], y: [1, 2, 3], ciWidth: 95 },
        source: null,
      },
      output: { residuals: [null, null, null] },
    };
    const orphan: SheetResults = {
      type: "Results",
      id: "r-orphan",
      title: "Normality of Broken fit",
      analysis: {
        method: "normality",
        tableId: t1.id,
        params: { values: [1, 2, 3] },
        source: null,
      },
      output: fakeOutput({
        method: "normality",
        params: { values: [1, 2, 3] },
      } as AnalysisRequest),
    };
    expect(inferChainSource(orphan, [broken], t1)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* S065 — recompute storm: 10 rapid edits, dedup/supersession          */
/* ------------------------------------------------------------------ */

describe("S065 — recompute storm collapses to one run per final state", () => {
  function stormHarness(immediate: boolean) {
    const t1 = table("t1", "Storm", "column", [
      column("y1", "Values", "y", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
    ]);
    const desc = makeColumnResults(
      method("describe"),
      t1,
      baseSelection("y1"),
      "r-desc",
      "Describe",
    );
    const norm = makeColumnResults(
      method("normality"),
      t1,
      baseSelection("y1"),
      "r-norm",
      "Normality",
    );
    const harness = makeHarness(projectOf([t1, desc, norm]), { immediate });
    return { harness, t1, desc, norm };
  }

  it("debounced: 10 rapid edits produce exactly one run per result", async () => {
    const { harness, t1, desc, norm } = stormHarness(false);
    for (let index = 0; index < 10; index += 1) {
      harness.dispatch({
        type: "data/setCell",
        sheetId: t1.id,
        columnId: "y1",
        rowIndex: index,
        value: 100 + index,
      });
    }
    // Nothing ran while the debounce was pending.
    expect(harness.runs).toEqual([]);
    harness.flushRecompute();
    await harness.settle();

    expect(harness.runs.map((run) => run.key).sort()).toEqual([
      desc.id,
      norm.id,
    ]);
    const finalValues = harness.data(t1.id).columns[0].values as number[];
    const descRun = harness.runs.find((run) => run.key === desc.id);
    expect(descRun?.version).toBe(10);
    expect(descRun?.params).toMatchObject({ values: finalValues });
    expect(harness.applied.filter((entry) => entry.key === desc.id)).toHaveLength(1);
    expect(harness.applied[0].output).toMatchObject({ n: 10, mean: mean(finalValues) });
    expect(harness.runtime[desc.id]).toMatchObject({
      revision: 10,
      stale: false,
      error: null,
    });
  });

  it("un-debounced: a running run is superseded, only the final revision runs", async () => {
    const { harness, t1, desc, norm } = stormHarness(true);
    const gate = harness.holdNextRun();
    for (let index = 0; index < 10; index += 1) {
      harness.dispatch({
        type: "data/setCell",
        sheetId: t1.id,
        columnId: "y1",
        rowIndex: index,
        value: 200 + index,
      });
      await harness.settle();
    }
    // The first edit started a run for revision 1; every later edit replaced
    // the queued task, so the queue holds exactly the final revision.
    await harness.settle();
    expect(harness.runs).toEqual([]);

    gate.resolve();
    await harness.settle();
    // The superseded revision-1 run executes but its output is discarded by
    // the queue's shouldRun guard; exactly one run per result lands for the
    // final state.
    expect(harness.runs.map((run) => [run.key, run.version])).toEqual([
      [desc.id, 1],
      [desc.id, 10],
      [norm.id, 10],
    ]);
    expect(harness.applied.map((entry) => entry.key)).toEqual([
      desc.id,
      norm.id,
    ]);
    const versions = harness.runs.map((run) => [run.key, run.version]);
    expect(versions.filter(([key]) => key === desc.id)).toEqual([
      [desc.id, 1],
      [desc.id, 10],
    ]);
    expect(versions.filter(([key]) => key === norm.id)).toEqual([
      [norm.id, 10],
    ]);
    const finalValues = harness.data(t1.id).columns[0].values as number[];
    expect(harness.results(desc.id).output).toMatchObject({
      n: 10,
      mean: mean(finalValues),
    });
    expect(harness.runtime[desc.id]).toMatchObject({ revision: 10, stale: false });
    expect(harness.runtime[norm.id]).toMatchObject({ revision: 10, stale: false });
    void t1;
  });

  it("a storm that spans the debounce boundary still lands exactly one final run per result", async () => {
    const { harness, t1, desc, norm } = stormHarness(false);
    // First burst lands (revision 1 runs), then a second storm re-queues.
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 0,
      value: 50,
    });
    harness.flushRecompute();
    await harness.settle();
    for (let index = 1; index < 10; index += 1) {
      harness.dispatch({
        type: "data/setCell",
        sheetId: t1.id,
        columnId: "y1",
        rowIndex: index,
        value: 300 + index,
      });
    }
    harness.flushRecompute();
    await harness.settle();
    expect(harness.runs.filter((run) => run.key === desc.id).map((run) => run.version)).toEqual([1, 10]);
    const finalValues = harness.data(t1.id).columns[0].values as number[];
    expect(harness.results(desc.id).output).toMatchObject({ mean: mean(finalValues) });
    expect(harness.applied.filter((entry) => entry.key === desc.id)).toHaveLength(2);
    void norm;
  });
});

/* ------------------------------------------------------------------ */
/* S066 — undo across a recompute boundary                             */
/* ------------------------------------------------------------------ */

describe("S066 — undo across a recompute boundary stays consistent", () => {
  function undoSetup() {
    const t1 = table("t1", "Undo", "column", [
      column("y1", "Values", "y", [1, 2, 3, 4]),
    ]);
    const desc = makeColumnResults(
      method("describe"),
      t1,
      baseSelection("y1"),
      "r-desc",
      "Describe",
    );
    const harness = makeHarness(projectOf([t1, desc]));
    return { harness, t1, desc };
  }

  it("the in-flight recompute is discarded for undone data and the reverted state recomputes", async () => {
    const { harness, t1, desc } = undoSetup();
    const gate = harness.holdNextRun();
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 0,
      value: 100,
    });
    await harness.settle();
    expect(harness.runs).toEqual([]); // held before instrumentation

    const restored = harness.undo();
    await harness.settle();
    expect(restored).not.toBeNull();
    // The undone document is marked stale and scheduled...
    expect(harness.runtime[desc.id]).toMatchObject({ stale: true });
    // ...the held run belongs to the undone revision and is discarded.
    gate.resolve();
    await harness.settle();

    // The in-flight run was superseded by the undo; its output was discarded
    // and the reverted state re-ran once.
    expect(harness.applied.map((entry) => entry.key)).toEqual([desc.id]);
    const runs = harness.runs.filter((run) => run.key === desc.id);
    expect(runs.map((run) => run.version)).toEqual([1, 2]);
    expect(runs[1].params).toMatchObject({ values: [1, 2, 3, 4] });
    expect(harness.results(desc.id).output).toMatchObject({ mean: 2.5 });
    expect(harness.runtime[desc.id]).toMatchObject({
      revision: 2,
      stale: false,
      error: null,
    });
    expect(harness.data(t1.id).columns[0].values).toEqual([1, 2, 3, 4]);
  });

  it("a superseded run that FAILS must not surface its error after undo", async () => {
    const { harness, t1, desc } = undoSetup();
    const gate = harness.holdNextRun();
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 0,
      value: 100,
    });
    await harness.settle();
    harness.undo();
    await harness.settle();

    gate.reject(new Error("R process exited"));
    await harness.settle();
    // The failed run belonged to the undone revision: no error, no stale mark.
    expect(harness.errors[desc.id]).toBeUndefined();
    expect(harness.runtime[desc.id]).toMatchObject({ stale: false, error: null });
    expect(harness.results(desc.id).output).toMatchObject({ mean: 2.5 });
  });

  it("undo after a landed recompute restores the pre-edit output and re-lands it", async () => {
    const { harness, t1, desc } = undoSetup();
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 0,
      value: 100,
    });
    await harness.settle();
    expect(harness.results(desc.id).output).toMatchObject({ mean: 27.25 });
    const editsBeforeUndo = harness.history.canUndo();

    harness.undo();
    await harness.settle();

    // applyOutput never entered history: the single undo step removed the edit.
    expect(editsBeforeUndo).toBe(true);
    expect(harness.history.canUndo()).toBe(false);
    expect(harness.history.canRedo()).toBe(true);
    // The restored output was marked stale and refreshed to the same values.
    expect(harness.runs.filter((run) => run.key === desc.id)).toHaveLength(2);
    expect(harness.results(desc.id).output).toMatchObject({ mean: 2.5 });
    expect(harness.runtime[desc.id]).toMatchObject({ stale: false, error: null });

    // Redo re-enters the edit and recomputes forward.
    harness.redo();
    await harness.settle();
    expect(harness.data(t1.id).columns[0].values).toEqual([100, 2, 3, 4]);
    expect(harness.results(desc.id).output).toMatchObject({ mean: 27.25 });
    expect(harness.runs.filter((run) => run.key === desc.id)).toHaveLength(3);
  });

  it("deleting the results sheet cancels the in-flight run", async () => {
    const { harness, t1, desc } = undoSetup();
    const gate = harness.holdNextRun();
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 0,
      value: 100,
    });
    await harness.settle();
    // Deleting the Results sheet cancels the queued/running refresh.
    harness.dispatch({ type: "sheet/delete", sheetId: desc.id });
    await harness.settle();
    gate.resolve();
    await harness.settle();

    expect(harness.applied).toEqual([]);
    expect(
      harness.project.sheets.some((sheet) => sheet.id === desc.id),
    ).toBe(false);
    // The already-executing R call is counted, but its output is discarded.
    expect(harness.runs.map((run) => run.key)).toEqual([desc.id]);
    // Undo restores the sheet; its saved output is stale against the current
    // data and gets refreshed from the restored source hash.
    harness.undo();
    await harness.settle();
    expect(harness.sheet(desc.id)).toBeDefined();
    expect(harness.runtime[desc.id]).toMatchObject({ stale: false, error: null });
    expect(harness.results(desc.id).output).toMatchObject({ mean: 27.25 });
  });
});

/* ------------------------------------------------------------------ */
/* S067 — autosave while an R call is in flight (real server)          */
/* ------------------------------------------------------------------ */

/* Integration fixtures: a real darkn-server with the real r/darkn.R. */

const REPO_ROOT = new URL("../../", import.meta.url).pathname;
const SERVER_BIN = `${REPO_ROOT}src-tauri/target/debug/darkn-server`;
const REAL_R_SCRIPT = `${REPO_ROOT}r/darkn.R`;
const TMP_DIR = `${REPO_ROOT}qa/simple-D/tmp`;

// The auth-enabled server protects every /api/* route except /api/ping, so
// attach the current server's session cookie to the file's direct fetches.
const realFetch = globalThis.fetch;
let activeSessionCookie: string | null = null;
globalThis.fetch = ((
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => {
  const url =
    typeof input === "string" || input instanceof URL
      ? new URL(input, "http://127.0.0.1").toString()
      : input;
  if (activeSessionCookie !== null) {
    const resolved = typeof url === "string" ? new URL(url) : new URL(url.url);
    if (resolved.pathname.startsWith("/api/")) {
      const headers = new Headers(init?.headers);
      if (!headers.has("Cookie")) {
        headers.set("Cookie", activeSessionCookie);
      }
      return realFetch(url, { ...init, headers });
    }
  }
  return realFetch(url, init);
}) as typeof fetch;

afterAll(() => {
  globalThis.fetch = realFetch;
});

async function waitForPing(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/ping`);
      if (response.ok && (await response.text()) === "pong") {
        return;
      }
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`darkn-server did not come up on port ${port}`);
}

interface ServerHandle {
  pid: number;
  port: number;
  stop: () => Promise<void>;
  sessionCookie: string | null;
}

async function startServer(config: {
  port: number;
  rScript: string;
  dataDir: string;
}): Promise<ServerHandle | null> {
  const { spawn, spawnSync } = await import("node:child_process");
  const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
  // Keep the binary under test current (cargo is already required by the
  // real-R legs).
  spawnSync("cargo", ["build", "-q", "-p", "darkn-server"], {
    cwd: `${REPO_ROOT}src-tauri`,
    stdio: "ignore",
  });
  if (!existsSync(SERVER_BIN)) {
    return null;
  }
  // Fixture login file (same argon2id hash as scripts/e2e-auth.sh):
  // user "alice", password "alice-pw".
  mkdirSync(TMP_DIR, { recursive: true });
  const loginsPath = `${TMP_DIR}/logins`;
  writeFileSync(
    loginsPath,
    "alice $argon2id$v=19$m=19456,t=2,p=1$ZGFya24tZHVtbXktc2FsdA$xE5cq2tuI8OGhYPCzSn2vr9bkO1ysr87yNwcoWZs5aQ\n",
  );
  const child = spawn(SERVER_BIN, [], {
    env: {
      ...process.env,
      DARKN_PORT: String(config.port),
      DARKN_DATA_DIR: config.dataDir,
      DARKN_R_SCRIPT: config.rScript,
      DARKN_LOGINS: loginsPath,
      PATH: `/usr/local/bin:/opt/homebrew/bin:${process.env.PATH ?? ""}`,
    },
    stdio: "ignore",
  });
  await waitForPing(config.port, 20000);
  const login = await realFetch(
    `http://127.0.0.1:${config.port}/api/auth/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user: "alice", password: "alice-pw" }),
    },
  );
  if (!login.ok) {
    child.kill("SIGTERM");
    return null;
  }
  const setCookies: (string | null)[] = login.headers.getSetCookie?.() ?? [
    login.headers.get("set-cookie"),
  ];
  const sessionCookie =
    setCookies
      .filter((value): value is string => typeof value === "string")
      .find((value) => value.startsWith("darkn_session="))
      ?.split(";", 1)[0] ?? null;
  activeSessionCookie = sessionCookie;
  return {
    pid: child.pid ?? 0,
    port: config.port,
    sessionCookie,
    stop: async () => {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        setTimeout(resolve, 3000);
      });
    },
  };
}

async function serverInvoke(
  port: number,
  method: string,
  params: unknown,
): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${port}/api/r_invoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method, params }),
  });
  const payload = (await response.json()) as {
    ok: boolean;
    result?: unknown;
    error?: string;
  };
  if (!payload.ok) {
    throw new Error(payload.error ?? "R call failed");
  }
  return payload.result ?? null;
}

describe("S067 — autosave during an in-flight R call (real server, real R)", () => {
  let server: ServerHandle | null = null;
  const port = 18000 + (process.pid % 2000);

  beforeAll(async () => {
    server = await startServer({
      port,
      rScript: REAL_R_SCRIPT,
      dataDir: `${TMP_DIR}/s067-data`,
    });
  }, 30000);

  afterAll(async () => {
    await server?.stop();
  }, 10000);

  it("an autosave written mid-flight stays internally consistent and reloads as stale", async (ctx) => {
    if (server === null) {
      ctx.skip();
    }
    const { writeFile, readFile, mkdtemp, mkdir } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    await mkdir(TMP_DIR, { recursive: true });
    const dir = await mkdtemp(`${TMP_DIR}/autosave-`);
    const autosavePath = path.join(dir, "darkn-autosave.json");

    const t1 = xyTable("t-s067");
    const lin = linregSheet(t1, "r-s067", "Fit");
    // First refresh completed BEFORE the edit: the source hash is committed.
    const firstRequest = buildRefreshRequest(lin, t1);
    const firstOutput = await serverInvoke(
      port,
      firstRequest.method,
      firstRequest.params,
    );
    const refreshed = projectReducer(
      projectOf([t1, lin]),
      {
        type: "results/applyOutput",
        sheetId: lin.id,
        output: firstOutput,
        params: firstRequest.params,
        source: firstRequest.source,
      },
    );
    expect(
      (refreshed.sheets[1] as SheetResults).analysis.source?.dataHash,
    ).toBe(dataSheetHash(t1));

    // No fake recompute pass: in the app the R call is in flight while the
    // autosave timer fires, so the fake queue must not land first.
    const harness = makeHarness(refreshed, { immediate: false });
    // User edits a cell -> refresh (real R) goes in flight.
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 0,
      value: 30,
    });
    await harness.settle();

    const secondRequest = buildRefreshRequest(
      harness.results(lin.id),
      harness.data(t1.id),
      undefined,
      harness.resultsList(),
    );
    const inFlight = serverInvoke(port, secondRequest.method, secondRequest.params);
    // The autosave (App: debounced 800 ms) fires while the R call is running.
    const snapshot = harness.project;
    await writeFile(autosavePath, JSON.stringify(serializeProject(snapshot)));

    const output = (await inFlight) as { fitted: number[]; residuals: number[] };
    expect(output.residuals).toHaveLength(6);
    harness.dispatch({
      type: "results/applyOutput",
      sheetId: lin.id,
      output,
      params: secondRequest.params,
      source: secondRequest.source,
    }, { recordHistory: false });
    await harness.settle();

    // The mid-flight autosave must contain the edited data with the OLD
    // output and the OLD source hash — never a half-applied refresh.
    const saved = JSON.parse(await readFile(autosavePath, "utf8")) as unknown;
    const parsed = parseProject(saved);
    const savedResults = parsed.sheets.find(
      (sheet): sheet is SheetResults => sheet.id === lin.id,
    );
    expect(savedResults).toBeDefined();
    expect(savedResults?.output).toEqual(firstOutput);
    expect(savedResults?.analysis.source?.dataHash).toBe(dataSheetHash(t1));
    const savedTable = parsed.sheets.find(
      (sheet): sheet is SheetData => sheet.id === t1.id,
    );
    expect(savedTable?.columns[1].values[0]).toBe(30);
    expect(dataSheetHash(savedTable as SheetData)).not.toBe(
      savedResults?.analysis.source?.dataHash,
    );

    // Reloading the autosave marks the result stale (hash mismatch), and a
    // fresh recompute over the real server reproduces the in-flight output.
    const runtime = restoredRuntime(withInferredSources(parsed));
    expect(runtime[lin.id]).toMatchObject({ stale: true, revision: 1 });
    const reloaded = withInferredSources(parsed);
    const reloadedTable = reloaded.sheets.find(
      (sheet): sheet is SheetData => sheet.id === t1.id,
    ) as SheetData;
    const reloadedResults = reloaded.sheets.find(
      (sheet): sheet is SheetResults => sheet.id === lin.id,
    ) as SheetResults;
    const recomputeRequest = buildRefreshRequest(
      reloadedResults,
      reloadedTable,
      undefined,
      resultsOfProjectStatic(reloaded),
    );
    const recomputeOutput = (await serverInvoke(
      port,
      recomputeRequest.method,
      recomputeRequest.params,
    )) as { residuals: number[] };
    expect(recomputeOutput.residuals).toEqual(output.residuals);

    // The post-landing autosave is consistent and NOT stale.
    const postPath = path.join(dir, "darkn-post.json");
    await writeFile(
      postPath,
      JSON.stringify(serializeProject(harness.project)),
    );
    const postParsed = withInferredSources(
      parseProject(JSON.parse(await readFile(postPath, "utf8"))),
    );
    expect(restoredRuntime(postParsed)[lin.id]).toBeUndefined();
    expect(
      (postParsed.sheets.find(
        (sheet): sheet is SheetResults => sheet.id === lin.id,
      ) as SheetResults).output,
    ).toEqual(output);
  }, 60000);
});

/** Module-scope helper mirroring App.resultsOfProject for the server tests. */
function resultsOfProjectStatic(project: Project): SheetResults[] {
  return project.sheets.filter((sheet): sheet is SheetResults => {
    return sheet.type === "Results";
  });
}

/* ------------------------------------------------------------------ */
/* S068 — load an autosave produced by an older document version       */
/* ------------------------------------------------------------------ */

describe("S068 — legacy v1 autosave loads and refreshes", () => {
  it("parses v1-minus-fields documents, infers lineage, and recomputes", async () => {
    const t1 = xyTable("t-legacy");
    const lin = linregSheet(t1, "r-legacy", "Legacy fit");
    // An older writer: version 1, row-matrix data, `table_id` naming, no
    // `source` lineage, no equations, no graph/layout style fields.
    const legacy = {
      version: 1,
      id: "legacy-project",
      name: "Legacy autosave",
      created_at: "2024-01-02T03:04:05.000Z",
      sheets: [
        {
          type: "Data",
          id: "t-legacy",
          title: "Dose response",
          kind: "xy",
          rows: X_VALUES.map((value, index) => [value, Y_VALUES[index]]),
        },
        {
          type: "Results",
          id: "r-legacy",
          title: "Legacy fit",
          analysis: {
            method: "linreg",
            table_id: "t-legacy",
            params: lin.analysis.params,
          },
          output: lin.output,
        },
        {
          type: "Graph",
          id: "g-legacy",
          title: "Legacy graph",
          table_id: "t-legacy",
          spec: {
            graphType: "scatter",
            xColumnId: "x1",
            yColumnIds: ["y1"],
          },
        },
        {
          type: "Layout",
          id: "l-legacy",
          title: "Legacy layout",
          rows: 2,
          cols: 2,
          cells: [{ graph_id: "g-legacy" }],
        },
      ],
      equations: [
        { id: "e1", name: "Line", equation: "y = a*x + b" },
        { id: "bad", name: "missing equation" },
      ],
    };

    const parsed = parseProject(legacy);
    expect(parsed.version).toBe(1);
    expect(parsed.id).toBe("legacy-project");
    // Row-matrix data is rebuilt into columns.
    const parsedTable = parsed.sheets.find(
      (sheet): sheet is SheetData => sheet.id === "t-legacy",
    ) as SheetData;
    expect(parsedTable.tableKind).toBe("xy");
    expect(parsedTable.columns.map((column) => column.values)).toEqual([
      X_VALUES,
      Y_VALUES,
    ]);
    // Results naming from the older wire shape is normalized.
    const parsedResult = parsed.sheets.find(
      (sheet): sheet is SheetResults => sheet.id === "r-legacy",
    ) as SheetResults;
    expect(parsedResult.analysis.tableId).toBe("t-legacy");
    expect(parsedResult.analysis.source).toBeNull();
    // Missing/short optional structures get safe defaults.
    const parsedGraph = parsed.sheets.find(
      (sheet): sheet is Extract<Project["sheets"][number], { type: "Graph" }> =>
        sheet.id === "g-legacy",
    );
    expect(parsedGraph?.spec.annotations).toBeUndefined();
    const parsedLayout = parsed.sheets.find(
      (sheet) => sheet.id === "l-legacy",
    );
    expect(parsedLayout).toMatchObject({ type: "Layout", rows: 2, cols: 2 });
    // Malformed equations are dropped, not fatal.
    expect(parsed.equations).toEqual([
      {
        id: "e1",
        name: "Line",
        equation: "y = a*x + b",
        createdAt: expect.any(String),
      },
    ]);

    // Lineage is recovered by replaying the real request builder.
    const loaded = withInferredSources(parsed);
    const loadedResult = loaded.sheets.find(
      (sheet): sheet is SheetResults => sheet.id === "r-legacy",
    ) as SheetResults;
    const loadedTable = loaded.sheets.find(
      (sheet): sheet is SheetData => sheet.id === "t-legacy",
    ) as SheetData;
    expect(loadedResult.analysis.source).not.toBeNull();
    expect(loadedResult.analysis.source?.selection.primary).toBe(
      loadedTable.columns[0].id,
    );
    expect(loadedResult.analysis.source?.selection.secondary).toBe(
      loadedTable.columns[1].id,
    );
    expect(loadedResult.analysis.source?.dataHash).toBe(
      dataSheetHash(loadedTable),
    );
    // The stored hash matches the stored data: the loaded result is fresh.
    expect(restoredRuntime(loaded)["r-legacy"]).toBeUndefined();

    // The legacy result is fully refreshable: one edit re-runs it with the
    // current source data through the inferred binding.
    const previousSlope = (lin.output as { slope: number }).slope;
    const harness = makeHarness(loaded);
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t-legacy",
      columnId: loadedTable.columns[1].id,
      rowIndex: 0,
      value: 99,
    });
    await harness.settle();
    expect(harness.runs.map((run) => run.key)).toEqual(["r-legacy"]);
    expect(harness.runs[0].params).toMatchObject({
      x: X_VALUES,
      y: [99, 4.0, 6.2, 7.9, 10.1, 12.0],
    });
    expect(harness.runtime["r-legacy"]).toMatchObject({
      stale: false,
      error: null,
    });
    expect(
      (harness.results("r-legacy").output as { slope: number }).slope,
    ).not.toBeCloseTo(previousSlope, 5);
  });

  it("an old autosave with no source hash is marked stale after a data edit, not on load", async () => {
    const legacyTable = table("t1", "T", "xy", [
      column("x1", "X", "x", [1, 2, 3, 4]),
      column("y1", "Y", "y", [1, 2, 3, 5]),
    ]);
    const legacyResult = makeColumnResults(
      method("linreg"),
      legacyTable,
      pairSelection("x1", "y1"),
      "r1",
      "Fit",
    );
    const legacy = {
      version: 1,
      id: "legacy-2",
      name: "Legacy",
      created_at: "2024-01-01T00:00:00.000Z",
      sheets: [
        {
          type: "Data",
          id: "t1",
          title: "T",
          kind: "xy",
          columns: [
            { id: "x1", title: "X", kind: "x", values: [1, 2, 3, 4] },
            { id: "y1", title: "Y", kind: "y", values: [1, 2, 3, 5] },
          ],
        },
        {
          type: "Results",
          id: "r1",
          title: "Fit",
          analysis: {
            method: "linreg",
            table_id: "t1",
            params: legacyResult.analysis.params,
          },
          output: legacyResult.output,
        },
      ],
    };
    const loaded = withInferredSources(parseProject(legacy));
    const result = loaded.sheets.find(
      (sheet): sheet is SheetResults => sheet.id === "r1",
    ) as SheetResults;
    expect(result.analysis.source).not.toBeNull();
    expect(restoredRuntime(loaded)["r1"]).toBeUndefined();

    const harness = makeHarness(loaded, { immediate: false });
    const legacyLoadedTable = loaded.sheets.find(
      (sheet): sheet is SheetData => sheet.id === "t1",
    ) as SheetData;
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: legacyLoadedTable.columns[1].id,
      rowIndex: 3,
      value: 9,
    });
    // The edit marks the legacy result stale before any recompute runs.
    expect(harness.runtime["r1"]).toMatchObject({
      stale: true,
      revision: 1,
      error: null,
    });
    harness.flushRecompute();
    await harness.settle();
    expect(harness.runtime["r1"]).toMatchObject({
      stale: false,
      error: null,
    });
    expect(harness.runs.map((run) => run.key)).toEqual(["r1"]);
    expect(harness.runs[0].params).toMatchObject({
      y: [1, 2, 3, 9],
    });
  });
});

/* ------------------------------------------------------------------ */
/* S069 — three-deep chain A -> B -> C                                 */
/* ------------------------------------------------------------------ */

describe("S069 — three-deep chain refreshes in order exactly once", () => {
  function tripleChain() {
    const t1 = xyTable();
    const a = linregSheet(t1, "r-a", "A: fit");
    const b = makeChainedResults(
      method("deming"),
      a,
      { primary: "fitted", secondary: "residuals" },
      "r-b",
      "B: Deming of A",
      { table: t1, siblings: [a] },
    );
    const c = makeChainedResults(
      method("normality"),
      b,
      { primary: "residuals" },
      "r-c",
      "C: Normality of B",
      { table: t1, siblings: [a, b] },
    );
    expect(chainParentId(b)).toBe(a.id);
    expect(chainParentId(c)).toBe(b.id);
    // Deliberately reverse the sheet order: the queue must still run A, B, C.
    const harness = makeHarness(projectOf([t1, c, b, a]));
    return { harness, t1, a, b, c };
  }

  it("runs A, B, C once each in dependency order after a source edit", async () => {
    const { harness, t1, a, b, c } = tripleChain();
    harness.dispatch({
      type: "data/setCell",
      sheetId: t1.id,
      columnId: "y1",
      rowIndex: 5,
      value: 20,
    });
    await harness.settle();

    expect(harness.runs.map((run) => run.key)).toEqual([a.id, b.id, c.id]);
    expect(harness.runs.map((run) => run.version)).toEqual([1, 1, 1]);
    expect(harness.applied.map((entry) => entry.key)).toEqual([
      a.id,
      b.id,
      c.id,
    ]);

    const aOut = harness.results(a.id).output as {
      fitted: number[];
      residuals: number[];
    };
    const bOut = harness.results(b.id).output as { residuals: number[] };
    expect(harness.results(b.id).analysis.params).toMatchObject({
      a: aOut.fitted,
      b: aOut.residuals,
    });
    expect(harness.results(c.id).analysis.params).toMatchObject({
      values: bOut.residuals,
    });
    for (const id of [a.id, b.id, c.id]) {
      expect(harness.runtime[id]).toMatchObject({ stale: false, error: null });
    }
  });

  it("a manual parent refresh cascades B then C exactly once each", async () => {
    const { harness, t1, a, b, c } = tripleChain();
    const degree2 = makeColumnResults(
      method("linreg"),
      t1,
      pairSelection(t1.columns[0].id, t1.columns[1].id),
      a.id,
      a.title,
      { ...DEFAULT_OPTIONS, linregDegree: 2 },
    );
    harness.applyResult(a.id, {
      output: degree2.output,
      params: degree2.analysis.params,
      source: degree2.analysis.source,
    });
    await harness.settle();

    // A was applied directly; only its descendants re-ran, in order.
    expect(harness.runs.map((run) => run.key)).toEqual([b.id, c.id]);
    const aOut = harness.results(a.id).output as {
      fitted: number[];
      residuals: number[];
    };
    const bOut = harness.results(b.id).output as { residuals: number[] };
    expect(harness.results(b.id).analysis.params).toMatchObject({
      a: aOut.fitted,
      b: aOut.residuals,
    });
    expect(harness.results(c.id).analysis.params).toMatchObject({
      values: bOut.residuals,
    });
  });

  it("orderResultsByChainDependencies and cascades stay safe on cycles", () => {
    const t1 = xyTable();
    const a = linregSheet(t1, "r-a");
    const b = makeChainedResults(
      method("normality"),
      a,
      { primary: "residuals" },
      "r-b",
      "B",
      { table: t1, siblings: [a] },
    );
    const selection = b.analysis.source?.selection;
    const cyclicA: SheetResults = {
      ...a,
      analysis: {
        ...a.analysis,
        source: {
          selection: {
            primary: null,
            secondary: null,
            tertiary: null,
            many: [],
            time: null,
            status: null,
            subject: null,
            ...selection,
            group: `darkn-chain-v1:${JSON.stringify({
              parentId: "r-b",
              paths: ["residuals"],
            })}`,
          },
          options: b.analysis.source!.options,
          dataHash: "cycle",
        },
      },
    };
    const cyclicB: SheetResults = {
      ...b,
      analysis: {
        ...b.analysis,
        source: {
          ...b.analysis.source,
          selection: {
            ...b.analysis.source!.selection,
            group: `darkn-chain-v1:${JSON.stringify({
              parentId: "r-a",
              paths: ["residuals"],
            })}`,
          },
        },
      },
    };
    expect(chainParentId(cyclicA)).toBe("r-b");
    expect(chainParentId(cyclicB)).toBe("r-a");
    // Neither sheet can be topologically first; the original order is kept.
    expect(
      orderResultsByChainDependencies([cyclicA, cyclicB]).map(
        (sheet) => sheet.id,
      ),
    ).toEqual(["r-a", "r-b"]);
    // Cascade helpers refuse to auto-refresh a cycle.
    expect(chainedChildrenOf([cyclicA, cyclicB], "r-a")).toEqual([]);
    expect(chainedChildrenOf([cyclicA, cyclicB], "r-b")).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* S070 — kill the R child mid-computation, bridge recovers            */
/* ------------------------------------------------------------------ */

describe("S070 — killing the R process mid-computation (real server)", () => {
  let server: ServerHandle | null = null;
  const port = 19000 + (process.pid % 2000);
  const slowScript = `${TMP_DIR}/darkn-slow.R`;
  const markerFile = `${TMP_DIR}/s070-qa-slow-started`;

  beforeAll(async () => {
    // Build a copy of the repo's r/darkn.R with one extra test-only method
    // that sleeps long enough to kill the child mid-computation. The repo
    // script itself is not modified.
    const { readFile, writeFile, mkdir, rm } = await import("node:fs/promises");
    await mkdir(TMP_DIR, { recursive: true });
    const original = await readFile(REAL_R_SCRIPT, "utf8");
    const marker = "if (sys.nframe() == 0L) {";
    const insertion = [
      "# Test-only slow method used by qa/simple-D (S070).",
      'register_method("qaSlow", function(params) {',
      '  writeLines("started", params$marker)',
      "  Sys.sleep(as.numeric(params$seconds))",
      "  list(ok = TRUE)",
      "})",
      "",
    ].join("\n");
    const index = original.lastIndexOf(marker);
    if (index === -1) {
      throw new Error("could not locate the stdio entry point in r/darkn.R");
    }
    await writeFile(
      slowScript,
      original.slice(0, index) + insertion + original.slice(index),
    );
    await rm(markerFile, { force: true });
    server = await startServer({
      port,
      rScript: slowScript,
      dataDir: `${TMP_DIR}/s070-data`,
    });
  }, 40000);

  afterAll(async () => {
    await server?.stop();
    // The R child may outlive the server briefly; make sure the private
    // slow-script process is gone.
    try {
      const { exec } = await import("node:child_process");
      const promisified = await import("node:util");
      await promisified.promisify(exec)(
        `pkill -9 -f ${slowScript.replace(/\./g, "\\.")} || true`,
      );
    } catch {
      // best effort
    }
  }, 10000);

  async function killRChildren(): Promise<number> {
    const { execFile } = await import("node:child_process");
    const promisified = await import("node:util");
    const pgrep = promisified.promisify(execFile);
    // Rscript is a direct child of darkn-server. Matching by parent pid is
    // robust against the child's argv/title (R rewrites its process name).
    let stdout = "";
    try {
      ({ stdout } = await pgrep("pgrep", ["-P", String(server?.pid ?? 0)]));
    } catch {
      // pgrep exits 1 when there are no children.
      return 0;
    }
    const pids = stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map(Number);
    for (const pid of pids) {
      process.kill(pid, "SIGKILL");
    }
    return pids.length;
  }

  async function waitForMarkerPath(
    marker: string,
    timeoutMs: number,
  ): Promise<void> {
    const { readFile } = await import("node:fs/promises");
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if ((await readFile(marker, "utf8")).includes("started")) {
          return;
        }
      } catch {
        // not written yet
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("qaSlow never started");
  }

  async function waitForMarker(timeoutMs: number): Promise<void> {
    await waitForMarkerPath(markerFile, timeoutMs);
  }

  it("the bridge fails the in-flight call, then recovers without a reload", async (ctx) => {
    if (server === null) {
      ctx.skip();
    }
    const inFlight = serverInvoke(port, "qaSlow", {
      seconds: 10,
      marker: markerFile,
    }).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await waitForMarker(15000);
    const killed = await killRChildren();
    expect(killed).toBeGreaterThanOrEqual(1);

    // The in-flight call fails with a user-visible message.
    const settled = await inFlight;
    expect(settled.ok).toBe(false);
    if (settled.ok) {
      throw new Error("unreachable");
    }
    expect(settled.error).toBeInstanceOf(Error);
    expect((settled.error as Error).message).toBe(
      "R error: R process exited",
    );

    // The server itself never went down.
    const ping = await fetch(`http://127.0.0.1:${port}/api/ping`);
    expect(await ping.text()).toBe("pong");

    // A retry right afterwards respawns R and succeeds — no frontend reload,
    // no server restart.
    const t1 = xyTable("t-s070");
    const retryRequest = buildAnalysisRequest(
      method("linreg"),
      t1,
      pairSelection(t1.columns[0].id, t1.columns[1].id),
      DEFAULT_OPTIONS,
    );
    const retried = await serverInvoke(port, retryRequest.method, retryRequest.params);
    expect((retried as { residuals: number[] }).residuals).toHaveLength(6);

    // And a chained normality over the REAL residuals works on the same bridge.
    const residuals = (retried as { residuals: number[] }).residuals;
    const normality = await serverInvoke(port, "normality", { values: residuals });
    expect(normality).toMatchObject({ method: "Shapiro-Wilk" });
  }, 90000);

  it("the recompute queue surfaces the kill as an error and a retry re-derives the chain", async (ctx) => {
    if (server === null) {
      ctx.skip();
    }
    // Drive the real queue + real builders against the live server: the first
    // run is killed mid-computation (a queued qaSlow call runs inside the run
    // hook so the kill window is deterministic), the retry succeeds, and the
    // chained normality re-derives from the fresh residuals.
    const t1 = xyTable("t-s070b");
    const lin = linregSheet(t1, "r-s070b", "Fit");
    const norm = makeChainedResults(
      method("normality"),
      lin,
      { primary: "residuals" },
      "r-s070b-norm",
      "Normality of Fit",
      { table: t1, siblings: [lin] },
    );
    expect(chainParentId(norm)).toBe(lin.id);
    const project = projectOf([t1, lin, norm]);

    let runtime: ResultRunMap = {
      [lin.id]: { revision: 1, stale: true, running: false, runningRevision: null, error: null },
      [norm.id]: { revision: 1, stale: true, running: false, runningRevision: null, error: null },
    };
    const errors: Record<string, string> = {};
    const applied: string[] = [];
    const queue = createRecomputeQueue<RefreshTask, RefreshResult>({
      shouldRun: (task) => {
        const sheet = project.sheets.find((candidate) => candidate.id === task.key);
        const state = runtime[task.key];
        return (
          sheet !== undefined &&
          state !== undefined &&
          state.revision === task.version &&
          state.stale
        );
      },
      run: async (task) => {
        const sheet = project.sheets.find(
          (candidate): candidate is SheetResults =>
            candidate.id === task.key && candidate.type === "Results",
        ) as SheetResults;
        const table = project.sheets.find(
          (candidate): candidate is SheetData =>
            candidate.id === sheet.analysis.tableId,
        ) as SheetData;
        const request = buildRefreshRequest(
          sheet,
          table,
          undefined,
          resultsOfProjectStatic(project),
        );
        if (task.version === 1 && task.key === lin.id) {
          // The R child is killed while this run is in flight: the slow call
          // rejects and the whole refresh fails with the bridge's error.
          const marker = `${TMP_DIR}/s070b-marker`;
          const slow = serverInvoke(port, "qaSlow", {
            seconds: 30,
            marker,
          }).then(
            (value) => ({ ok: true as const, value }),
            (error: unknown) => ({ ok: false as const, error }),
          );
          await waitForMarkerPath(marker, 15000);
          const killed = await killRChildren();
          expect(killed).toBeGreaterThanOrEqual(1);
          const settled = await slow;
          expect(settled.ok).toBe(false);
          if (settled.ok) {
            throw new Error("unreachable");
          }
          throw new Error(
            settled.error instanceof Error
              ? settled.error.message
              : String(settled.error),
          );
        }
        const output = await serverInvoke(port, request.method, request.params);
        return { output, params: request.params, source: request.source };
      },
      onStart: (task) => {
        runtime = {
          ...runtime,
          [task.key]: {
            ...(runtime[task.key] ?? EMPTY_RUN_STATE),
            running: true,
            runningRevision: task.version,
          },
        };
      },
      onSuccess: (task, result) => {
        applied.push(task.key);
        delete errors[task.key];
        const updated = projectReducer(project, {
          type: "results/applyOutput",
          sheetId: task.key,
          output: result.output,
          params: result.params,
          source: result.source,
        });
        (project as { sheets: Project["sheets"] }).sheets = updated.sheets;
        runtime = {
          ...runtime,
          [task.key]: {
            ...(runtime[task.key] ?? EMPTY_RUN_STATE),
            stale: false,
            running: false,
            runningRevision: null,
            error: null,
          },
        };
      },
      onError: (task, error) => {
        const message = error instanceof Error ? error.message : String(error);
        errors[task.key] = message;
        runtime = {
          ...runtime,
          [task.key]: {
            ...(runtime[task.key] ?? EMPTY_RUN_STATE),
            stale: false,
            running: false,
            runningRevision: null,
            error: message,
          },
        };
        // App.tsx: a chained result cannot be fresher than a failed parent.
        for (const child of resultsOfProjectStatic(project)) {
          if (chainParentId(child) !== task.key) {
            continue;
          }
          runtime = {
            ...runtime,
            [child.id]: {
              ...(runtime[child.id] ?? EMPTY_RUN_STATE),
              stale: false,
              running: false,
              runningRevision: null,
              error: `Upstream result failed to refresh: ${message}`,
            },
          };
        }
      },
      onSettled: (task) => {
        runtime = {
          ...runtime,
          [task.key]: {
            ...(runtime[task.key] ?? EMPTY_RUN_STATE),
            running: false,
            runningRevision: null,
          },
        };
      },
    });

    // Parents enqueue before chained children.
    const ordered = orderResultsByChainDependencies([lin, norm]);
    expect(ordered.map((sheet) => sheet.id)).toEqual([lin.id, norm.id]);
    for (const sheet of ordered) {
      queue.enqueue({
        key: sheet.id,
        version: runtime[sheet.id].revision,
        dataHash: dataSheetHash(t1),
      });
    }
    // The first run hit the killed R child.
    await waitForCondition(() => errors[lin.id] !== undefined);
    expect(errors[lin.id]).toBe("R error: R process exited");
    expect(applied).toEqual([]);

    // Retry: mark stale again and re-enqueue (the "refresh failed — retry"
    // button path). This time the R call succeeds and the chain follows.
    runtime = {
      ...runtime,
      [lin.id]: { ...(runtime[lin.id] ?? EMPTY_RUN_STATE), revision: 2, stale: true, error: null },
    };
    queue.enqueue({
      key: lin.id,
      version: 2,
      dataHash: dataSheetHash(t1),
    });
    await waitForCondition(() => applied.includes(lin.id));
    expect(errors[lin.id]).toBeUndefined();
    expect(applied).toEqual([lin.id]);

    // The chained normality re-derives from the fresh residuals over real R.
    runtime = {
      ...runtime,
      [norm.id]: { ...(runtime[norm.id] ?? EMPTY_RUN_STATE), revision: 2, stale: true, error: null },
    };
    queue.enqueue({
      key: norm.id,
      version: 2,
      dataHash: dataSheetHash(t1),
    });
    await waitForCondition(() => applied.includes(norm.id));
    expect(applied).toEqual([lin.id, norm.id]);
    const linAfter = project.sheets.find(
      (sheet): sheet is SheetResults => sheet.id === lin.id,
    ) as SheetResults;
    const normAfter = project.sheets.find(
      (sheet): sheet is SheetResults => sheet.id === norm.id,
    ) as SheetResults;
    const residuals = (linAfter.output as { residuals: number[] }).residuals;
    expect(normAfter.analysis.params).toMatchObject({ values: residuals });
    const direct = (await serverInvoke(port, "normality", {
      values: residuals,
    })) as { w: number };
    expect(normAfter.output).toEqual(direct);
  }, 90000);
});
