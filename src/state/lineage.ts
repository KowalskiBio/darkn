import type { Project, SheetResults } from "../lib/model";

/** Runtime-only refresh state for a Results sheet. */
export interface ResultRunState {
  /** Bumped whenever the source data changes. */
  revision: number;
  /** The source changed and the visible output is out of date. */
  stale: boolean;
  /** A refresh is currently executing (or queued behind another refresh). */
  running: boolean;
  /** Revision currently being executed, if any. */
  runningRevision: number | null;
  /** Last refresh error; the previous output remains visible. */
  error: string | null;
}

export type ResultRunMap = Record<string, ResultRunState>;

export const EMPTY_RUN_STATE: ResultRunState = {
  revision: 0,
  stale: false,
  running: false,
  runningRevision: null,
  error: null,
};

function sameDataSheet(a: unknown, b: unknown): boolean {
  // Data sheets are plain JSON. Value comparison is important after
  // undo/redo because history restores structuredClone snapshots, whose
  // object identities differ even when the data is unchanged.
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Data sheets whose contents changed between two project snapshots. Deleted
 * sheets are included so dependents can surface a missing-source error
 * instead of silently keeping old output forever.
 */
export function changedDataSheetIds(
  previous: Project,
  next: Project,
): string[] {
  const previousData = new Map(
    previous.sheets
      .filter((sheet) => sheet.type === "Data")
      .map((sheet) => [sheet.id, sheet] as const),
  );
  const nextData = new Map(
    next.sheets
      .filter((sheet) => sheet.type === "Data")
      .map((sheet) => [sheet.id, sheet] as const),
  );
  const changed = new Set<string>();

  for (const [id, sheet] of nextData) {
    const before = previousData.get(id);
    if (before === undefined || !sameDataSheet(before, sheet)) {
      changed.add(id);
    }
  }
  for (const id of previousData.keys()) {
    if (!nextData.has(id)) {
      changed.add(id);
    }
  }
  return Array.from(changed);
}

export function resultsDependingOn(
  project: Project,
  dataTableIds: readonly string[],
): SheetResults[] {
  if (dataTableIds.length === 0) {
    return [];
  }
  const ids = new Set(dataTableIds);
  return project.sheets.filter(
    (sheet): sheet is SheetResults =>
      sheet.type === "Results" && ids.has(sheet.analysis.tableId),
  );
}

/**
 * Mark all Results sheets that depend on the changed Data sheets stale and
 * advance their revision. The revision is what lets the recompute queue skip
 * superseded runs.
 */
export function markDependentsStale(
  project: Project,
  dataTableIds: readonly string[],
  current: ResultRunMap,
): { runtime: ResultRunMap; staleIds: string[] } {
  const dependents = resultsDependingOn(project, dataTableIds);
  if (dependents.length === 0) {
    return { runtime: current, staleIds: [] };
  }
  const runtime: ResultRunMap = { ...current };
  const staleIds: string[] = [];
  for (const sheet of dependents) {
    const previous = runtime[sheet.id] ?? EMPTY_RUN_STATE;
    runtime[sheet.id] = {
      ...previous,
      revision: previous.revision + 1,
      stale: true,
      error: null,
    };
    staleIds.push(sheet.id);
  }
  return { runtime, staleIds };
}

/** Drop runtime entries for sheets that no longer exist. */
export function pruneRuntime(
  project: Project,
  current: ResultRunMap,
): ResultRunMap {
  const ids = new Set(
    project.sheets
      .filter((sheet) => sheet.type === "Results")
      .map((sheet) => sheet.id),
  );
  let changed = false;
  const runtime: ResultRunMap = {};
  for (const [id, state] of Object.entries(current)) {
    if (ids.has(id)) {
      runtime[id] = state;
    } else {
      changed = true;
    }
  }
  return changed ? runtime : current;
}