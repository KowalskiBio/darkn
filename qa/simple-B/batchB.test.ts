/**
 * Batch B — QA workflows S021–S035 (editing & table ops).
 *
 * Method: every test drives the REAL `projectReducer`, the REAL lineage /
 * staleness machinery (`changedDataSheetIds` + `markDependentsStale`), the
 * REAL `createRecomputeQueue`, the REAL history manager, the REAL request
 * builders (`buildAnalysisRequest` / `buildRefreshRequest` / `parseClipboard`)
 * and the REAL `serializeProject` / `parseProject` — wired exactly the way
 * `App.tsx` wires them. Only the R process is faked (deterministic output from
 * the request params) because the contract under test ends at the request
 * boundary.
 *
 * Harness semantics mirrored from src/App.tsx:
 *  - dispatchTracked: reducer → history.commit (unless recordHistory:false)
 *    → handleDataTransition (cancel removed results, prune runtime, mark
 *    dependents stale, enqueue recompute).
 *  - undo/redo: history snapshot → project/replace → handleDataTransition.
 *  - queue hooks: onStart/onSuccess/onError/onSettled maintain the runtime
 *    map; applyOutput is dispatched with recordHistory:false.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPTIONS,
  analysisSourceFor,
  buildAnalysisRequest,
  methodById,
  type AnalysisRequest,
  type AnalysisSelection,
  type MethodDef,
} from "../../src/lib/analysis";
import { parseCellInput } from "../../src/lib/format";
import type {
  Cell,
  Column,
  ColumnKind,
  Project,
  SheetData,
  SheetGraph,
  SheetResults,
  TableKind,
} from "../../src/lib/model";
import { parseProject, serializeProject } from "../../src/lib/persistence";
import {
  coalesceKeyFor,
  createHistoryManager,
  type HistoryManager,
} from "../../src/state/history";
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
  dataSheetHash,
  inferAnalysisSource,
} from "../../src/state/refresh";
import { parseClipboard } from "../../src/components/DataGrid";
import {
  projectReducer,
  type ProjectAction,
} from "../../src/state/projectReducer";

/* ------------------------------------------------------------------ */
/* harness                                                             */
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

interface Harness {
  readonly project: Project;
  readonly runtime: ResultRunMap;
  readonly history: HistoryManager;
  readonly runs: { key: string; version: number; params: unknown }[];
  readonly errors: Record<string, string>;
  dispatch: (
    action: ProjectAction,
    options?: { recordHistory?: boolean },
  ) => void;
  undo: () => Project | null;
  redo: () => Project | null;
  settle: () => Promise<void>;
  sheet: (id: string) => Project["sheets"][number];
  data: (id: string) => SheetData;
  results: (id: string) => SheetResults;
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 40; index += 1) {
    await Promise.resolve();
  }
}

/** Deterministic stand-in for the R runner: mean-based output from params. */
function fakeOutput(request: AnalysisRequest): unknown {
  const params = request.params as Record<string, unknown>;
  const mean = (values: unknown): number | null => {
    if (!Array.isArray(values)) {
      return null;
    }
    const numbers = values.filter(
      (value): value is number =>
        typeof value === "number" && Number.isFinite(value),
    );
    if (numbers.length === 0) {
      return null;
    }
    return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
  };
  if (Array.isArray(params.values)) {
    return {
      n: (params.values as unknown[]).length,
      mean: mean(params.values),
    };
  }
  if (Array.isArray(params.a) && Array.isArray(params.b)) {
    return { meanA: mean(params.a), meanB: mean(params.b) };
  }
  return { ok: true };
}

/**
 * The staleness recovery App.tsx performs for a loaded/restored project.
 * (Faithful copy of the unexported `runtimeForLoadedProject` in App.tsx.)
 */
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

function makeHarness(initial: Project): Harness {
  let project = initial;
  let runtime: ResultRunMap = {};
  const errors: Record<string, string> = {};
  const runs: { key: string; version: number; params: unknown }[] = [];
  const history = createHistoryManager({
    scheduleTimer: () => null,
    cancelTimer: () => undefined,
  });

  const findTable = (sheet: SheetResults): SheetData | undefined =>
    project.sheets.find(
      (candidate): candidate is SheetData =>
        candidate.id === sheet.analysis.tableId && candidate.type === "Data",
    );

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
      const request = buildRefreshRequest(sheet, table, project.equations);
      runs.push({ key: task.key, version: task.version, params: request.params });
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

  /** App's debounced enqueueStaleResults pass (synchronous here). */
  function enqueueStale(): void {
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
        queue.enqueue({
          key: sheet.id,
          version: state.revision,
          dataHash: table !== undefined ? dataSheetHash(table) : null,
        });
      }
    }
  }

  function handleDataTransition(previous: Project, next: Project): void {
    const changed = changedDataSheetIds(previous, next);
    const nextResultIds = new Set(
      next.sheets
        .filter((sheet) => sheet.type === "Results")
        .map((sheet) => sheet.id),
    );
    for (const sheet of previous.sheets) {
      if (sheet.type === "Results" && !nextResultIds.has(sheet.id)) {
        queue.cancel(sheet.id);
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
    if (staleIds.length > 0 || restoredStale) {
      enqueueStale();
    }
  }

  function dispatch(
    action: ProjectAction,
    options: { recordHistory?: boolean } = {},
  ): void {
    const previous = project;
    const next = projectReducer(previous, action);
    if (next === previous) {
      return;
    }
    project = next;
    if (options.recordHistory !== false) {
      history.commit(previous, action);
    }
    if (action.type !== "graph/updateSpec") {
      handleDataTransition(previous, next);
    }
  }

  /** App's restoreSnapshot: replace the project, then reconcile lineage. */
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
    get errors() {
      return errors;
    },
    dispatch,
    undo,
    redo,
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
    name: "Batch B",
    created_at: new Date(0).toISOString(),
    sheets,
  };
}

function describeDef(): MethodDef {
  const def = methodById("describe");
  if (def === undefined) {
    throw new Error("describe method is not registered");
  }
  return def;
}

function describeSelection(columnId: string): AnalysisSelection {
  return {
    primary: columnId,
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

/**
 * Build a Results sheet exactly the way AnalysisDialog + App.onAnalysisCreated
 * do: params from the real request builder, `source` from analysisSourceFor
 * (no dataHash yet — that is attached when a refresh lands), and the output
 * the dialog's pre-creation R call produced.
 */
function makeDescribeResults(
  tableSheet: SheetData,
  columnId: string,
  id: string,
  title: string,
): SheetResults {
  const def = describeDef();
  const selection = describeSelection(columnId);
  const request = buildAnalysisRequest(
    def,
    tableSheet,
    selection,
    DEFAULT_OPTIONS,
  );
  const created: SheetResults = {
    type: "Results",
    id,
    title,
    analysis: {
      method: request.method,
      tableId: tableSheet.id,
      params: request.params,
      source: analysisSourceFor(def, selection, DEFAULT_OPTIONS) ?? undefined,
    },
    output: fakeOutput(request),
  };
  // App.onAnalysisCreated enriches source-less results by replaying the
  // request builder against the current table. Mirror that here so refreshes
  // have a persisted binding after the data changes.
  const inferred =
    created.analysis.source == null
      ? inferAnalysisSource(created, tableSheet)
      : null;
  return {
    ...created,
    analysis: {
      ...created.analysis,
      source: created.analysis.source ?? inferred ?? undefined,
    },
  };
}

function makeGraph(
  tableId: string,
  yColumnId: string,
  id: string,
  title: string,
): SheetGraph {
  return {
    type: "Graph",
    id,
    title,
    tableId,
    spec: {
      graphType: "scatter",
      xColumnId: null,
      yColumnIds: [yColumnId],
      timeColumnId: null,
      statusColumnId: null,
      groupColumnId: null,
      linkedResultId: null,
      survival: null,
    },
  };
}

function isFiniteOrNull(value: Cell): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function roundTrip(project: Project): Project {
  return parseProject(JSON.parse(JSON.stringify(serializeProject(project))));
}

/* ------------------------------------------------------------------ */
/* S021 — type text into a numeric Y column                            */
/* ------------------------------------------------------------------ */

describe("S021 — text typed into a numeric Y column", () => {
  it("stores the text verbatim, flags it non-numeric, and keeps analysis params numeric", () => {
    const t = table("t1", "Doses", "xy", [
      column("x", "X", "x", [1, 2, 3]),
      column("y1", "Y1", "y", [4, 5, 6]),
    ]);
    const results = makeDescribeResults(t, "y1", "r1", "Describe Y1");
    const harness = makeHarness(projectOf([t, results]));

    // The grid's input parser is the first gate: numeric-looking text becomes
    // a number, anything else stays text.
    expect(parseCellInput("12.5")).toBe(12.5);
    expect(parseCellInput("wait")).toBe("wait");

    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "y1",
      rowIndex: 0,
      value: "oops",
    });

    const stored = harness.data("t1").columns.find((c) => c.id === "y1");
    expect(stored?.values[0]).toBe("oops");
    // No coercion, no row loss, no kind change on the column.
    expect(stored?.kind).toBe("y");
    expect(harness.data("t1").columns.map((c) => c.values.length)).toEqual([3, 3]);

    // The request builder excludes the text value and reports the exclusion.
    const request = buildAnalysisRequest(
      describeDef(),
      harness.data("t1"),
      describeSelection("y1"),
      DEFAULT_OPTIONS,
    );
    expect(request.params).toMatchObject({ values: [5, 6] });
    expect(request.warnings.join(" ")).toContain("non-numeric");
  });

  it("marks dependent results stale and refreshes around the text value", async () => {
    const t = table("t1", "Doses", "xy", [
      column("x", "X", "x", [1, 2, 3]),
      column("y1", "Y1", "y", [4, 5, 6]),
    ]);
    const results = makeDescribeResults(t, "y1", "r1", "Describe Y1");
    const harness = makeHarness(projectOf([t, results]));
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "y1",
      rowIndex: 0,
      value: "oops",
    });
    expect(harness.runtime["r1"]?.stale).toBe(true);
    await harness.settle();
    // The two remaining numeric values drive the refreshed output.
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [5, 6] });
    expect(harness.results("r1").output).toEqual({ n: 2, mean: 5.5 });
    expect(harness.runtime["r1"]).toMatchObject({ stale: false, error: null });
  });

  it("FIXED: editing a live-linked derived cell keeps the typed value instead of silently reverting", () => {
    const t = table("t1", "Doses", "xy", [column("x", "X", "x", [1, 10, 100])]);
    let project = projectOf([t]);
    project = projectReducer(project, {
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "x",
      transform: "log10",
    });
    const derivedId = (project.sheets[0] as SheetData).columns[1]?.id ?? "";

    // Before the fix the typed value was wiped by the synchronous recompute:
    // the reducer re-derived the whole column from the untouched source.
    const edited = projectReducer(project, {
      type: "data/setCell",
      sheetId: "t1",
      columnId: derivedId,
      rowIndex: 0,
      value: 5,
    });
    const editedColumn = (edited.sheets[0] as SheetData).columns.find(
      (c) => c.id === derivedId,
    );
    expect(editedColumn?.values).toEqual([5, 1, 2]);
    expect(editedColumn?.derivedFrom).toBeUndefined();

    // The former source no longer moves the frozen values…
    const afterSourceEdit = projectReducer(edited, {
      type: "data/setCell",
      sheetId: "t1",
      columnId: "x",
      rowIndex: 1,
      value: 1000,
    });
    const frozen = (afterSourceEdit.sheets[0] as SheetData).columns.find(
      (c) => c.id === derivedId,
    );
    expect(frozen?.values).toEqual([5, 1, 2]);
    // …while the source column itself did change.
    expect((afterSourceEdit.sheets[0] as SheetData).columns[0]?.values).toEqual([
      1, 1000, 100,
    ]);
  });

  it("unlinks only the edited column: a downstream derived chain still recomputes", () => {
    const t = table("t1", "Doses", "xy", [column("x", "X", "x", [1, 10, 100])]);
    let project = projectOf([t]);
    project = projectReducer(project, {
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "x",
      transform: "log10",
    });
    const bId = (project.sheets[0] as SheetData).columns[1]?.id ?? "";
    project = projectReducer(project, {
      type: "column/addDerived",
      sheetId: "t1",
      columnId: bId,
      transform: "ln",
    });
    const cId = (project.sheets[0] as SheetData).columns[2]?.id ?? "";

    const edited = projectReducer(project, {
      type: "data/setCell",
      sheetId: "t1",
      columnId: bId,
      rowIndex: 0,
      value: 5,
    });
    const columns = (edited.sheets[0] as SheetData).columns;
    const b = columns.find((c) => c.id === bId);
    const c = columns.find((col) => col.id === cId);
    expect(b?.values).toEqual([5, 1, 2]);
    expect(b?.derivedFrom).toBeUndefined();
    // The tail of the chain follows the edited middle column.
    expect(c?.values).toEqual([Math.log(5), 0, Math.log(2)]);
    expect(c?.derivedFrom).toEqual({ columnId: bId, transform: "ln" });
  });

  it("committing the unchanged derived value keeps the live link", () => {
    const t = table("t1", "Doses", "xy", [column("x", "X", "x", [1, 10, 100])]);
    let project = projectOf([t]);
    project = projectReducer(project, {
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "x",
      transform: "log10",
    });
    const derivedId = (project.sheets[0] as SheetData).columns[1]?.id ?? "";
    const edited = projectReducer(project, {
      type: "data/setCell",
      sheetId: "t1",
      columnId: derivedId,
      rowIndex: 1,
      value: 1,
    });
    const derived = (edited.sheets[0] as SheetData).columns.find(
      (c) => c.id === derivedId,
    );
    expect(derived?.values).toEqual([0, 1, 2]);
    expect(derived?.derivedFrom).toEqual({ columnId: "x", transform: "log10" });
  });
});

/* ------------------------------------------------------------------ */
/* S022 — edit source → derived recomputes → results stale → refresh   */
/* ------------------------------------------------------------------ */

describe("S022 — source edit → derived recompute → stale results → refresh", () => {
  function chainHarness(): { harness: Harness; derivedId: string } {
    const t = table("t1", "Dose", "xy", [column("x", "X", "x", [1, 10, 100])]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "x",
      transform: "log10",
    });
    const derivedId = harness.data("t1").columns[1]?.id ?? "";
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(
        harness.data("t1"),
        derivedId,
        "r1",
        "Describe log10",
      ),
    });
    return { harness, derivedId };
  }

  it("recomputes the derived column synchronously, marks results stale, then refreshes", async () => {
    const { harness, derivedId } = chainHarness();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [0, 1, 2] });

    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "x",
      rowIndex: 1,
      value: 1000,
    });

    // The derived recompute is synchronous with the edit…
    expect(harness.data("t1").columns.find((c) => c.id === derivedId)?.values).toEqual([
      0, 3, 2,
    ]);
    // …the linked result is flagged stale and in flight, while the previously
    // computed output stays visible until the fresh one lands.
    expect(harness.runtime["r1"]).toMatchObject({
      stale: true,
      revision: 1,
      running: true,
    });
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 1 });

    await harness.settle();
    const refreshed = harness.results("r1");
    expect(refreshed.analysis.params).toMatchObject({ values: [0, 3, 2] });
    expect(refreshed.output).toEqual({ n: 3, mean: 5 / 3 });
    expect(refreshed.analysis.source?.dataHash).toBe(dataSheetHash(harness.data("t1")));
    expect(harness.runtime["r1"]).toMatchObject({
      stale: false,
      running: false,
      error: null,
    });
  });

  it("a refresh started for an older revision is discarded when newer edits land", async () => {
    const { harness, derivedId } = chainHarness();

    // Two rapid edits. The first refresh starts executing (the queue pumps
    // synchronously up to the R await); the second edit supersedes it.
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "x",
      rowIndex: 0,
      value: 5,
    });
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "x",
      rowIndex: 2,
      value: 10000,
    });
    await harness.settle();

    // The derived column reflects the FINAL data (no intermediate state).
    expect(harness.data("t1").columns.find((c) => c.id === derivedId)?.values).toEqual([
      Math.log10(5),
      1,
      4,
    ]);
    // R ran for revision 1 (it cannot be cancelled mid-flight) but its output
    // was discarded; revision 2 is the only one that was applied.
    expect(harness.runs.map((run) => run.version)).toEqual([1, 2]);
    expect(harness.results("r1").analysis.params).toMatchObject({
      values: [Math.log10(5), 1, 4],
    });
    expect(harness.results("r1").output).toEqual({
      n: 3,
      mean: (Math.log10(5) + 1 + 4) / 3,
    });
    expect(harness.runtime["r1"]).toMatchObject({ stale: false, revision: 2 });
  });

  it("undo restores the pre-edit snapshot including derived values and results params", async () => {
    const { harness, derivedId } = chainHarness();
    const before = harness.project;
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "x",
      rowIndex: 1,
      value: 1000,
    });
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [0, 3, 2] });

    const undone = harness.undo();
    expect(undone).toEqual(before);
    expect(harness.data("t1").columns.find((c) => c.id === derivedId)?.values).toEqual([
      0, 1, 2,
    ]);
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [0, 1, 2] });
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 1 });
  });
});

/* ------------------------------------------------------------------ */
/* S023 — derived log10 over values containing 0 and negatives         */
/* ------------------------------------------------------------------ */

describe("S023 — derived log10 with 0s and negatives", () => {
  function log10Harness(): { harness: Harness; derivedId: string } {
    const t = table("t1", "Signal", "column", [
      column("g1", "Group 1", "y", [0, -4, 8, 1]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "g1",
      transform: "log10",
    });
    const derivedId = harness.data("t1").columns[1]?.id ?? "";
    return { harness, derivedId };
  }

  it("maps log10(0) and log10(negative) to null — never NaN or ±Infinity", () => {
    const { harness, derivedId } = log10Harness();
    const values = harness.data("t1").columns.find((c) => c.id === derivedId)?.values ?? [];
    expect(values).toEqual([null, null, Math.log10(8), 0]);
    // Silent-corruption guard: a non-finite number would serialize as null and
    // silently change the document on save/load.
    expect(values.every(isFiniteOrNull)).toBe(true);
  });

  it("stays stable across a persistence round-trip (values and hash)", () => {
    const { harness, derivedId } = log10Harness();
    const before = harness.project;
    const parsed = roundTrip(before);
    const parsedColumn = (parsed.sheets[0] as SheetData).columns.find(
      (c) => c.id === derivedId,
    );
    expect(parsedColumn?.values).toEqual([null, null, Math.log10(8), 0]);
    expect(parsedColumn?.derivedFrom).toEqual({
      columnId: "g1",
      transform: "log10",
    });
    expect(dataSheetHash(parsed.sheets[0] as SheetData)).toBe(
      dataSheetHash(before.sheets[0] as SheetData),
    );
  });

  it("recomputes live when a 0 turns into a positive value", () => {
    const { harness, derivedId } = log10Harness();
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "g1",
      rowIndex: 0,
      value: 100,
    });
    expect(harness.data("t1").columns.find((c) => c.id === derivedId)?.values).toEqual([
      2,
      null,
      Math.log10(8),
      0,
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* S024 — derived z-score on a constant column                         */
/* ------------------------------------------------------------------ */

describe("S024 — derived z-score on a constant column", () => {
  function zHarness(values: Cell[]): { harness: Harness; derivedId: string } {
    const t = table("t1", "Assay", "column", [column("g1", "Group 1", "y", values)]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "g1",
      transform: "zScore",
    });
    const derivedId = harness.data("t1").columns[1]?.id ?? "";
    return { harness, derivedId };
  }

  it("constant column yields all nulls (no NaN, no fake 0/0 signal)", () => {
    const { harness, derivedId } = zHarness([5, 5, 5]);
    const values = harness.data("t1").columns.find((c) => c.id === derivedId)?.values ?? [];
    expect(values).toEqual([null, null, null]);
    expect(values.every(isFiniteOrNull)).toBe(true);
  });

  it("single-value column yields null too", () => {
    const { harness, derivedId } = zHarness([5]);
    expect(harness.data("t1").columns.find((c) => c.id === derivedId)?.values).toEqual([
      null,
    ]);
  });

  it("un-freezes as soon as the column stops being constant", () => {
    const { harness, derivedId } = zHarness([5, 5, 5]);
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "g1",
      rowIndex: 2,
      value: 7,
    });
    const values = harness.data("t1").columns.find((c) => c.id === derivedId)
      ?.values as Array<number | null>;
    const mean = 17 / 3;
    const sd = Math.sqrt(((5 - mean) ** 2 * 2 + (7 - mean) ** 2) / 2);
    expect(values[0]).toBeCloseTo((5 - mean) / sd, 12);
    expect(values[1]).toBeCloseTo((5 - mean) / sd, 12);
    expect(values[2]).toBeCloseTo((7 - mean) / sd, 12);
    expect(values.every(isFiniteOrNull)).toBe(true);
  });

  it("round-trips through persistence without changing the hash", () => {
    const { harness, derivedId } = zHarness([5, 5, 5]);
    const parsed = roundTrip(harness.project);
    const parsedColumn = (parsed.sheets[0] as SheetData).columns.find(
      (c) => c.id === derivedId,
    );
    expect(parsedColumn?.values).toEqual([null, null, null]);
    expect(parsedColumn?.derivedFrom).toEqual({ columnId: "g1", transform: "zscore" });
    expect(dataSheetHash(parsed.sheets[0] as SheetData)).toBe(
      dataSheetHash(harness.data("t1")),
    );
  });
});

/* ------------------------------------------------------------------ */
/* S025 — chained derivation (derive from a derived column)            */
/* ------------------------------------------------------------------ */

describe("S025 — chained derivation", () => {
  function chainHarness(): { harness: Harness; bId: string; cId: string } {
    const t = table("t1", "Dilution", "xy", [column("x", "X", "x", [10, 100])]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "x",
      transform: "log10",
    });
    const bId = harness.data("t1").columns[1]?.id ?? "";
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: bId,
      transform: "ln",
    });
    const cId = harness.data("t1").columns[2]?.id ?? "";
    return { harness, bId, cId };
  }

  it("builds ln(log10(x)) with both links intact", () => {
    const { harness, bId, cId } = chainHarness();
    const sheet = harness.data("t1");
    expect(sheet.columns.find((c) => c.id === bId)?.values).toEqual([1, 2]);
    const c = sheet.columns.find((col) => col.id === cId);
    expect(c?.values).toEqual([0, Math.log(2)]);
    expect(c?.derivedFrom).toEqual({ columnId: bId, transform: "ln" });
  });

  it("propagates a source edit through every level of the chain", () => {
    const { harness, bId, cId } = chainHarness();
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "x",
      rowIndex: 0,
      value: 1000,
    });
    const sheet = harness.data("t1");
    expect(sheet.columns.find((c) => c.id === bId)?.values).toEqual([3, 2]);
    expect(sheet.columns.find((c) => c.id === cId)?.values).toEqual([
      Math.log(3),
      Math.log(2),
    ]);
  });

  it("keeps both links and their values across a persistence round-trip", () => {
    const { harness, bId, cId } = chainHarness();
    const parsed = roundTrip(harness.project);
    const sheet = parsed.sheets[0] as SheetData;
    expect(sheet.columns.find((c) => c.id === bId)?.derivedFrom).toEqual({
      columnId: "x",
      transform: "log10",
    });
    expect(sheet.columns.find((c) => c.id === cId)?.derivedFrom).toEqual({
      columnId: bId,
      transform: "ln",
    });
    expect(sheet.columns.find((c) => c.id === cId)?.values).toEqual([0, Math.log(2)]);
  });
});

/* ------------------------------------------------------------------ */
/* S026 — remove live link → source edits must NOT move it             */
/* ------------------------------------------------------------------ */

describe("S026 — remove live link freezes the snapshot", () => {
  function linkedHarness(): { harness: Harness; derivedId: string } {
    const t = table("t1", "Raw", "xy", [column("x", "X", "x", [1, 10, 100])]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "x",
      transform: "log10",
    });
    const derivedId = harness.data("t1").columns[1]?.id ?? "";
    return { harness, derivedId };
  }

  it("keeps values, drops the link, and ignores later source edits", () => {
    const { harness, derivedId } = linkedHarness();
    harness.dispatch({
      type: "column/removeDerivedLink",
      sheetId: "t1",
      columnId: derivedId,
    });
    expect(harness.data("t1").columns.find((c) => c.id === derivedId)?.values).toEqual([
      0, 1, 2,
    ]);
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "x",
      rowIndex: 0,
      value: 10000,
    });
    expect(harness.data("t1").columns.find((c) => c.id === derivedId)?.values).toEqual([
      0, 1, 2,
    ]);
  });

  it("persists the unlink: no derived_from on the wire, values intact after reload", () => {
    const { harness, derivedId } = linkedHarness();
    harness.dispatch({
      type: "column/removeDerivedLink",
      sheetId: "t1",
      columnId: derivedId,
    });
    const wire = JSON.stringify(serializeProject(harness.project));
    expect(wire).not.toContain("derived_from");
    const parsed = roundTrip(harness.project);
    const parsedColumn = (parsed.sheets[0] as SheetData).columns.find(
      (c) => c.id === derivedId,
    );
    expect(parsedColumn?.derivedFrom).toBeUndefined();
    expect(parsedColumn?.values).toEqual([0, 1, 2]);
  });
});

/* ------------------------------------------------------------------ */
/* S027 — delete a derived column's source column                      */
/* ------------------------------------------------------------------ */

describe("S027 — deleting a derived column's source", () => {
  function derivedHarness(): { harness: Harness; derivedId: string } {
    const t = table("t1", "Raw", "xy", [column("x", "X", "x", [1, 10, 100])]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "x",
      transform: "log10",
    });
    const derivedId = harness.data("t1").columns[1]?.id ?? "";
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(harness.data("t1"), derivedId, "r1", "Describe log"),
    });
    return { harness, derivedId };
  }

  it("keeps the derived values (no data loss) and keeps them refreshable", async () => {
    const { harness, derivedId } = derivedHarness();
    harness.dispatch({
      type: "data/removeColumn",
      sheetId: "t1",
      columnId: "x",
    });
    const sheet = harness.data("t1");
    expect(sheet.columns.some((c) => c.id === "x")).toBe(false);
    const derived = sheet.columns.find((c) => c.id === derivedId);
    // The materialized snapshot survives the deletion.
    expect(derived?.values).toEqual([0, 1, 2]);
    // The link metadata stays but points at a missing column; the grid
    // tooltip surfaces this state as "missing source column".
    expect(derived?.derivedFrom).toEqual({ columnId: "x", transform: "log10" });

    // Results built on the derived column still refresh from the snapshot.
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [0, 1, 2] });
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 1 });
    expect(harness.errors["r1"]).toBeUndefined();
  });

  it("results on the DERIVED column itself fail informatively when it is deleted", async () => {
    const { harness, derivedId } = derivedHarness();
    // Give the result a real output first (one refresh cycle).
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "x",
      rowIndex: 2,
      value: 1000,
    });
    await harness.settle();
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 4 / 3 });

    harness.dispatch({
      type: "data/removeColumn",
      sheetId: "t1",
      columnId: derivedId,
    });
    await harness.settle();
    expect(harness.errors["r1"]).toContain("Choose a column for values");
    expect(harness.runtime["r1"]?.error).toContain("Choose a column for values");
    // The last good output remains visible with the error — not silently
    // presented as fresh (stale=false but error is set and shown in the tab).
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 4 / 3 });
  });

  it("undo brings the source back and the live link resumes", async () => {
    const { harness, derivedId } = derivedHarness();
    const before = harness.project;
    harness.dispatch({
      type: "data/removeColumn",
      sheetId: "t1",
      columnId: "x",
    });
    const restored = harness.undo();
    expect(restored).toEqual(before);
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "x",
      rowIndex: 0,
      value: 1000,
    });
    expect(harness.data("t1").columns.find((c) => c.id === derivedId)?.values).toEqual([
      3, 1, 2,
    ]);
  });

  it("a chained derivation keeps its snapshot when the grandsource is deleted", () => {
    const t = table("t1", "Raw", "xy", [column("x", "X", "x", [10, 100])]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "x",
      transform: "log10",
    });
    const bId = harness.data("t1").columns[1]?.id ?? "";
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: bId,
      transform: "ln",
    });
    const cId = harness.data("t1").columns[2]?.id ?? "";

    harness.dispatch({ type: "data/removeColumn", sheetId: "t1", columnId: "x" });
    const sheet = harness.data("t1");
    expect(sheet.columns.find((c) => c.id === bId)?.values).toEqual([1, 2]);
    // The tail recomputes from the middle column's surviving snapshot.
    expect(sheet.columns.find((c) => c.id === cId)?.values).toEqual([0, Math.log(2)]);
  });
});

/* ------------------------------------------------------------------ */
/* S028 — add rows to a table that already feeds results               */
/* ------------------------------------------------------------------ */

describe("S028 — add rows to a table feeding results", () => {
  function fedHarness(): Harness {
    const t = table("t1", "Groups", "column", [
      column("g1", "Group 1", "y", [1, 2, 3]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(t, "g1", "r1", "Describe"),
    });
    return harness;
  }

  it("an appended empty row refreshes to the same numbers (blank excluded)", async () => {
    const harness = fedHarness();
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 2 });

    harness.dispatch({ type: "data/addRow", sheetId: "t1" });
    expect(harness.data("t1").columns[0]?.values).toEqual([1, 2, 3, null]);
    expect(harness.runtime["r1"]?.stale).toBe(true);
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [1, 2, 3] });
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 2 });
    expect(harness.runtime["r1"]).toMatchObject({ stale: false, error: null });
  });

  it("filling the new row refreshes the numbers and moves linked derived columns", async () => {
    const harness = fedHarness();
    harness.dispatch({ type: "data/addRow", sheetId: "t1" });
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "g1",
      rowIndex: 3,
      value: 10,
    });
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [1, 2, 3, 10] });
    expect(harness.results("r1").output).toEqual({ n: 4, mean: 4 });

    // A derived column tracks the grown source, and a result built on the
    // derived column sees the recomputed values (they ALL move — mean/SD do).
    const t = table("t2", "Derived feed", "column", [
      column("g2", "Group 1", "y", [1, 2, 3]),
    ]);
    const harness2 = makeHarness(projectOf([t]));
    harness2.dispatch({
      type: "column/addDerived",
      sheetId: "t2",
      columnId: "g2",
      transform: "zScore",
    });
    const dId = harness2.data("t2").columns[1]?.id ?? "";
    harness2.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(harness2.data("t2"), dId, "r2", "Describe z"),
    });
    const zBefore = harness2.data("t2").columns.find((c) => c.id === dId)?.values;
    harness2.dispatch({ type: "data/addRow", sheetId: "t2" });
    harness2.dispatch({
      type: "data/setCell",
      sheetId: "t2",
      columnId: "g2",
      rowIndex: 3,
      value: 100,
    });
    const zAfter = harness2.data("t2").columns.find((c) => c.id === dId)?.values;
    expect(zAfter).toHaveLength(4);
    expect(zAfter).not.toEqual(zBefore);
    await harness2.settle();
    expect(harness2.results("r2").analysis.params).toMatchObject({ values: zAfter });
  });
});

/* ------------------------------------------------------------------ */
/* S029 — delete all rows from a table feeding results                 */
/* ------------------------------------------------------------------ */

describe("S029 — delete all rows from a table feeding results", () => {
  function fedHarness(): Harness {
    const t = table("t1", "Groups", "column", [
      column("g1", "Group 1", "y", [1, 2, 3]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(t, "g1", "r1", "Describe"),
    });
    return harness;
  }

  it("shrinks the refresh per row, then fails informatively at zero rows — old output stays, flagged by an error", async () => {
    const harness = fedHarness();
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 2 });

    harness.dispatch({ type: "data/removeRow", sheetId: "t1", rowIndex: 0 });
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [2, 3] });

    harness.dispatch({ type: "data/removeRow", sheetId: "t1", rowIndex: 0 });
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [3] });

    harness.dispatch({ type: "data/removeRow", sheetId: "t1", rowIndex: 0 });
    expect(harness.data("t1").columns[0]?.values).toEqual([]);
    await harness.settle();
    expect(harness.errors["r1"]).toContain("no numeric values");
    expect(harness.runtime["r1"]).toMatchObject({ stale: false, running: false });
    // The last good output remains on the sheet; the error badge (tab + pane)
    // is what stops it from being mistaken for fresh output.
    expect(harness.results("r1").output).toEqual({ n: 1, mean: 3 });
  });

  it("a zero-row table round-trips through persistence (no phantom rows on reload)", () => {
    const harness = fedHarness();
    harness.dispatch({ type: "data/removeRow", sheetId: "t1", rowIndex: 0 });
    harness.dispatch({ type: "data/removeRow", sheetId: "t1", rowIndex: 0 });
    harness.dispatch({ type: "data/removeRow", sheetId: "t1", rowIndex: 0 });
    const parsed = roundTrip(harness.project);
    const parsedTable = parsed.sheets[0] as SheetData;
    expect(parsedTable.columns[0]?.values).toEqual([]);
    expect(serializeProject(parsed).sheets[0]).toMatchObject({ rows: [] });
  });

  it("recovers: adding a row again refreshes the result", async () => {
    const harness = fedHarness();
    for (let index = 0; index < 3; index += 1) {
      harness.dispatch({ type: "data/removeRow", sheetId: "t1", rowIndex: 0 });
    }
    await harness.settle();
    harness.dispatch({ type: "data/addRow", sheetId: "t1" });
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "g1",
      rowIndex: 0,
      value: 7,
    });
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [7] });
    expect(harness.results("r1").output).toEqual({ n: 1, mean: 7 });
    expect(harness.runtime["r1"]).toMatchObject({ stale: false, error: null });
  });

  it("undo of the row deletions restores rows, derived values and refreshes results", async () => {
    const t = table("t1", "Groups", "column", [
      column("g1", "Group 1", "y", [1, 2, 3]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "g1",
      transform: "log10",
    });
    const dId = harness.data("t1").columns[1]?.id ?? "";
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(harness.data("t1"), dId, "r1", "Describe log"),
    });
    const before = harness.project;

    harness.dispatch({ type: "data/removeRow", sheetId: "t1", rowIndex: 2 });
    harness.dispatch({ type: "data/removeRow", sheetId: "t1", rowIndex: 1 });
    harness.dispatch({ type: "data/removeRow", sheetId: "t1", rowIndex: 0 });
    await harness.settle();
    expect(harness.data("t1").columns[0]?.values).toEqual([]);

    // Row deletions are not a typing stream: each one is its own undo step.
    expect(harness.undo()).not.toBeNull();
    expect(harness.data("t1").columns[0]?.values).toEqual([1]);
    expect(harness.undo()).not.toBeNull();
    expect(harness.data("t1").columns[0]?.values).toEqual([1, 2]);
    expect(harness.undo()).toEqual(before);
    expect(harness.data("t1").columns.find((c) => c.id === dId)?.values).toEqual([
      0,
      Math.log10(2),
      Math.log10(3),
    ]);
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({
      values: [0, Math.log10(2), Math.log10(3)],
    });
  });
});

/* ------------------------------------------------------------------ */
/* S030 — rename a table that results/graphs reference                 */
/* ------------------------------------------------------------------ */

describe("S030 — rename a table referenced by results/graphs", () => {
  function referencedHarness(): Harness {
    const t = table("t1", "Table 1", "xy", [
      column("x", "X", "x", [1, 10, 100]),
      column("y1", "Y1", "y", [4, 5, 6]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(t, "y1", "r1", "Describe of Table 1"),
    });
    harness.dispatch({ type: "graph/add", sheet: makeGraph("t1", "y1", "g1", "Graph") });
    return harness;
  }

  it("references are by id: rename leaves results/graph bindings intact", async () => {
    const harness = referencedHarness();
    harness.dispatch({ type: "sheet/rename", sheetId: "t1", title: "Dose response" });
    expect(harness.data("t1").title).toBe("Dose response");
    expect(harness.results("r1").analysis.tableId).toBe("t1");
    expect(harness.sheet("g1")).toMatchObject({ type: "Graph", tableId: "t1" });

    // The staleness machinery still works after the rename.
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "y1",
      rowIndex: 0,
      value: 40,
    });
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [40, 5, 6] });
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 17 });
  });

  it("a rename alone triggers one harmless refresh cycle (values unchanged)", async () => {
    const harness = referencedHarness();
    const runsBefore = harness.runs.length;
    const paramsBefore = harness.results("r1").analysis.params;
    harness.dispatch({ type: "sheet/rename", sheetId: "t1", title: "Dose response" });
    await harness.settle();
    // The rename is a Data-sheet JSON change, so the dependent result is
    // marked stale and re-run once; the rebuilt request is identical because
    // column ids and values did not change.
    expect(harness.runs.length).toBe(runsBefore + 1);
    expect(harness.results("r1").analysis.params).toEqual(paramsBefore);
    expect(harness.runtime["r1"]).toMatchObject({ stale: false, error: null });
  });

  it("renaming to the same title is a true no-op (no state change, no history entry)", () => {
    const harness = referencedHarness();
    const before = harness.project;
    const couldUndoBefore = harness.history.canUndo();
    harness.dispatch({ type: "sheet/rename", sheetId: "t1", title: "Table 1" });
    expect(harness.project).toBe(before);
    expect(harness.history.canUndo()).toBe(couldUndoBefore);
  });

  it("the new title round-trips through persistence", () => {
    const harness = referencedHarness();
    harness.dispatch({ type: "sheet/rename", sheetId: "t1", title: "Dose response" });
    const parsed = roundTrip(harness.project);
    expect((parsed.sheets[0] as SheetData).title).toBe("Dose response");
    expect(parsed.sheets[1]).toMatchObject({
      type: "Results",
      analysis: { tableId: "t1" },
    });
  });
});

/* ------------------------------------------------------------------ */
/* S031 — paste a block larger than the grid                           */
/* ------------------------------------------------------------------ */

describe("S031 — paste a block larger than the grid", () => {
  it("expands rows and columns with correct new titles and kinds", () => {
    const t = table("t1", "Grid", "xy", [
      column("x", "X", "x", [1, 2]),
      column("y1", "Y1", "y", [3, 4]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "data/paste",
      sheetId: "t1",
      startRow: 0,
      startColumn: 0,
      values: [
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
      ],
    });
    const sheet = harness.data("t1");
    expect(sheet.columns).toHaveLength(3);
    expect(sheet.columns.map((c) => c.title)).toEqual(["X", "Y1", "Y2"]);
    expect(sheet.columns.map((c) => c.kind)).toEqual(["x", "y", "y"]);
    expect(sheet.columns.map((c) => c.values)).toEqual([
      [1, 4, 7],
      [2, 5, 8],
      [3, 6, 9],
    ]);
  });

  it("expands when pasting beyond the current bottom-right corner", () => {
    const t = table("t1", "Grid", "xy", [
      column("x", "X", "x", [1, 2]),
      column("y1", "Y1", "y", [3, 4]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "data/paste",
      sheetId: "t1",
      startRow: 2,
      startColumn: 1,
      values: [
        [10, 11],
        [12, 13],
      ],
    });
    const sheet = harness.data("t1");
    expect(sheet.columns).toHaveLength(3);
    expect(sheet.columns.map((c) => c.values)).toEqual([
      [1, 2, null, null],
      [3, 4, 10, 12],
      [null, null, 11, 13],
    ]);
  });

  it("derived columns follow a paste that grows their source", () => {
    const t = table("t1", "Grid", "xy", [column("x", "X", "x", [1, 2])]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "x",
      transform: "log10",
    });
    const dId = harness.data("t1").columns[1]?.id ?? "";
    harness.dispatch({
      type: "data/paste",
      sheetId: "t1",
      startRow: 0,
      startColumn: 0,
      values: [[100], [1000], [10000]],
    });
    const sheet = harness.data("t1");
    expect(sheet.columns[0]?.values).toEqual([100, 1000, 10000]);
    expect(sheet.columns.find((c) => c.id === dId)?.values).toEqual([2, 3, 4]);
  });

  it("DOCUMENTED: pasting onto a live-linked column itself is overwritten by the recompute", () => {
    const t = table("t1", "Grid", "xy", [column("x", "X", "x", [1, 10])]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "column/addDerived",
      sheetId: "t1",
      columnId: "x",
      transform: "log10",
    });
    const dId = harness.data("t1").columns[1]?.id ?? "";
    harness.dispatch({
      type: "data/paste",
      sheetId: "t1",
      startRow: 0,
      startColumn: 1,
      values: [[5], [6]],
    });
    // Live-link semantics win for block operations: the pasted 5/6 into the
    // derived column are replaced by the recompute of the untouched source.
    expect(harness.data("t1").columns.find((c) => c.id === dId)?.values).toEqual([0, 1]);
  });

  it("real clipboard input (trailing newline, blank interior row) pastes as nulls", () => {
    const t = table("t1", "Grid", "column", [column("g1", "Group 1", "y", [])]);
    const harness = makeHarness(projectOf([t]));
    const values = parseClipboard("1\t2\n\n3\t4\n");
    harness.dispatch({
      type: "data/paste",
      sheetId: "t1",
      startRow: 0,
      startColumn: 0,
      values,
    });
    expect(harness.data("t1").columns[0]?.values).toEqual([1, null, 3]);
    expect(harness.data("t1").columns).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ */
/* S032 — undo a multi-cell paste: one step or many?                   */
/* ------------------------------------------------------------------ */

describe("S032 — undo a multi-cell paste", () => {
  it("a paste is a single history entry: one undo removes the whole block and its new columns", () => {
    const t = table("t1", "Grid", "xy", [
      column("x", "X", "x", [1, 2]),
      column("y1", "Y1", "y", [3, 4]),
    ]);
    const before = projectOf([t]);
    const harness = makeHarness(before);
    const pasteAction: ProjectAction = {
      type: "data/paste",
      sheetId: "t1",
      startRow: 0,
      startColumn: 0,
      values: [
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
      ],
    };
    // Pastes are not coalesced — each is its own undo step.
    expect(coalesceKeyFor(pasteAction)).toBeNull();

    harness.dispatch(pasteAction);
    expect(harness.data("t1").columns).toHaveLength(3);

    const undone = harness.undo();
    expect(undone).toEqual(before);
    expect(harness.data("t1").columns).toHaveLength(2);
    expect(harness.data("t1").columns[0]?.values).toEqual([1, 2]);

    harness.redo();
    expect(harness.data("t1").columns).toHaveLength(3);
    expect(harness.data("t1").columns.map((c) => c.values)).toEqual([
      [1, 4, 7],
      [2, 5, 8],
      [3, 6, 9],
    ]);
  });

  it("two pastes are two undo steps", () => {
    const t = table("t1", "Grid", "xy", [
      column("x", "X", "x", [1, 2]),
      column("y1", "Y1", "y", [3, 4]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "data/paste",
      sheetId: "t1",
      startRow: 0,
      startColumn: 0,
      values: [
        [10, 20],
        [30, 40],
      ],
    });
    const afterFirst = harness.project;
    harness.dispatch({
      type: "data/paste",
      sheetId: "t1",
      startRow: 0,
      startColumn: 0,
      values: [[99]],
    });

    expect(harness.undo()).toEqual(afterFirst);
    expect(harness.data("t1").columns[0]?.values).toEqual([10, 30]);
    expect(harness.undo()).not.toBeNull();
    expect(harness.data("t1").columns[0]?.values).toEqual([1, 2]);
  });
});

/* ------------------------------------------------------------------ */
/* S033 — redo immediately after a recompute lands                     */
/* ------------------------------------------------------------------ */

describe("S033 — redo after a recompute lands", () => {
  it("a recompute landing between undo and redo never corrupts output and keeps redo alive", async () => {
    const t = table("t1", "Groups", "column", [
      column("g1", "Group 1", "y", [1, 2, 3]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(t, "g1", "r1", "Describe"),
    });
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 2 });
    const base = harness.project;

    // The refresh for this edit starts executing right away (the queue pumps
    // synchronously up to the R await), so the undo below happens while the
    // run is in flight — the exact "recompute lands around undo/redo" window.
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "g1",
      rowIndex: 0,
      value: 10,
    });
    const edited = harness.project;
    expect(harness.runtime["r1"]).toMatchObject({ stale: true, revision: 1 });

    // Undo while the refresh is pending.
    expect(harness.undo()).toEqual(base);
    expect(harness.runtime["r1"]).toMatchObject({ stale: true, revision: 2 });
    expect(harness.history.canRedo()).toBe(true);

    // The pre-undo run must be discarded; the undo-state run lands instead.
    await harness.settle();
    expect(harness.runs.map((run) => run.version)).toEqual([1, 2]);
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [1, 2, 3] });
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 2 });
    expect(harness.runtime["r1"]).toMatchObject({ stale: false, revision: 2 });

    // Redo immediately after the recompute landed.
    expect(harness.redo()).toEqual(edited);
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [10, 2, 3] });
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 5 });
    expect(harness.runtime["r1"]).toMatchObject({ stale: false, revision: 3 });
  });

  it("applyOutput never enters history: exactly one undo step per user edit", async () => {
    const t = table("t1", "Groups", "column", [
      column("g1", "Group 1", "y", [1, 2, 3]),
    ]);
    const initial = projectOf([t]);
    const harness = makeHarness(initial);
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(t, "g1", "r1", "Describe"),
    });
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "g1",
      rowIndex: 0,
      value: 10,
    });
    await harness.settle(); // the refresh lands here (applyOutput)

    // Two user actions (results/add + setCell) → exactly two undo steps;
    // the landing recompute contributed none.
    expect(harness.undo()).not.toBeNull(); // → base with values [1,2,3]
    expect(harness.data("t1").columns[0]?.values).toEqual([1, 2, 3]);
    expect(harness.undo()).toEqual(initial); // → before results/add
    expect(harness.undo()).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* S034 — duplicate a Results sheet, then edit the original's source   */
/* ------------------------------------------------------------------ */

describe("S034 — duplicate a Results sheet, then edit the original's source", () => {
  it("the duplicate is an independent live view: both sheets refresh from the same table", async () => {
    const t = table("t1", "Groups", "column", [
      column("g1", "Group 1", "y", [1, 2, 3]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(t, "g1", "r1", "Describe"),
    });
    harness.dispatch({ type: "sheet/duplicate", sheetId: "r1" });

    const copySheet = harness.project.sheets.find(
      (sheet): sheet is SheetResults =>
        sheet.type === "Results" && sheet.id !== "r1",
    );
    expect(copySheet).toBeDefined();
    if (copySheet === undefined) {
      throw new Error("duplicate missing");
    }
    expect(copySheet.title).toBe("Describe (copy)");
    expect(copySheet.analysis.tableId).toBe("t1");
    expect(copySheet.analysis).not.toBe(harness.results("r1").analysis);
    expect(copySheet.output).toEqual({ n: 3, mean: 2 });
    // The duplicate has no runtime entry of its own yet.
    expect(harness.runtime[copySheet.id]).toBeUndefined();

    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "g1",
      rowIndex: 0,
      value: 10,
    });
    expect(harness.runtime["r1"]?.stale).toBe(true);
    expect(harness.runtime[copySheet.id]?.stale).toBe(true);
    await harness.settle();
    expect(harness.results("r1").output).toEqual({ n: 3, mean: 5 });
    expect(harness.results(copySheet.id).output).toEqual({ n: 3, mean: 5 });
    expect(harness.results(copySheet.id).analysis.params).toMatchObject({
      values: [10, 2, 3],
    });
  });

  it("both copies keep distinct ids and their bindings across persistence", () => {
    const t = table("t1", "Groups", "column", [
      column("g1", "Group 1", "y", [1, 2, 3]),
    ]);
    const harness = makeHarness(projectOf([t]));
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(t, "g1", "r1", "Describe"),
    });
    harness.dispatch({ type: "sheet/duplicate", sheetId: "r1" });
    const parsed = roundTrip(harness.project);
    const resultsSheets = parsed.sheets.filter(
      (sheet): sheet is SheetResults => sheet.type === "Results",
    );
    expect(resultsSheets).toHaveLength(2);
    expect(new Set(resultsSheets.map((sheet) => sheet.id)).size).toBe(2);
    for (const sheet of resultsSheets) {
      expect(sheet.analysis.tableId).toBe("t1");
      expect(sheet.analysis.source?.selection.primary).toBe("g1");
    }
  });
});

/* ------------------------------------------------------------------ */
/* S035 — reorder sheets after building dependencies                   */
/* ------------------------------------------------------------------ */

describe("S035 — reorder sheets after building dependencies", () => {
  function dependencyProject(): Harness {
    const t1 = table("t1", "Table 1", "xy", [
      column("x", "X", "x", [1, 10, 100]),
      column("y1", "Y1", "y", [4, 5, 6]),
    ]);
    const t2 = table("t2", "Table 2", "column", [
      column("g1", "Group 1", "y", [7, 8]),
    ]);
    const harness = makeHarness(projectOf([t1, t2]));
    harness.dispatch({
      type: "results/add",
      sheet: makeDescribeResults(harness.data("t1"), "y1", "r1", "Describe Y1"),
    });
    harness.dispatch({
      type: "graph/add",
      sheet: makeGraph("t1", "y1", "g1", "Graph Y1"),
    });
    return harness;
  }

  it("moves stay inside a type group and never swap across types", () => {
    const harness = dependencyProject();
    // Order: t1, t2, r1, g1.
    const movedDown = projectReducer(harness.project, {
      type: "sheet/move",
      sheetId: "t1",
      dir: "down",
    });
    expect(movedDown.sheets.map((sheet) => sheet.id)).toEqual([
      "t2",
      "t1",
      "r1",
      "g1",
    ]);
    // Results has no Results neighbor above → true no-op (same object).
    expect(
      projectReducer(movedDown, { type: "sheet/move", sheetId: "r1", dir: "up" }),
    ).toBe(movedDown);
    // Numeric steps behave like the named directions.
    const movedUp = projectReducer(movedDown, {
      type: "sheet/move",
      sheetId: "t1",
      dir: -1,
    });
    expect(movedUp.sheets.map((sheet) => sheet.id)).toEqual([
      "t1",
      "t2",
      "r1",
      "g1",
    ]);
  });

  it("reordering does not mark anything stale or trigger recomputes", () => {
    const harness = dependencyProject();
    const runsBefore = harness.runs.length;
    const runtimeBefore = harness.runtime;
    harness.dispatch({ type: "sheet/move", sheetId: "t1", dir: "down" });
    expect(harness.runtime).toEqual(runtimeBefore);
    expect(harness.runs.length).toBe(runsBefore);
  });

  it("dependencies still refresh after reordering, and order survives persistence", async () => {
    const harness = dependencyProject();
    harness.dispatch({ type: "sheet/move", sheetId: "t1", dir: "down" });
    harness.dispatch({
      type: "data/setCell",
      sheetId: "t1",
      columnId: "y1",
      rowIndex: 0,
      value: 40,
    });
    await harness.settle();
    expect(harness.results("r1").analysis.params).toMatchObject({ values: [40, 5, 6] });
    expect(harness.sheet("g1")).toMatchObject({ tableId: "t1" });

    const parsed = roundTrip(harness.project);
    expect(parsed.sheets.map((sheet) => sheet.id)).toEqual(
      harness.project.sheets.map((sheet) => sheet.id),
    );
  });

  it("moving at a group boundary is a no-op", () => {
    const t1 = table("t1", "Only table", "column", [column("g1", "G", "y", [1])]);
    const before = projectOf([t1]);
    expect(
      projectReducer(before, { type: "sheet/move", sheetId: "t1", dir: "up" }),
    ).toBe(before);
    expect(
      projectReducer(before, { type: "sheet/move", sheetId: "t1", dir: "down" }),
    ).toBe(before);
    expect(
      projectReducer(before, { type: "sheet/move", sheetId: "missing", dir: "down" }),
    ).toBe(before);
  });
});
