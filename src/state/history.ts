import type { Project } from "../lib/model";
import type { ProjectAction } from "./projectReducer";

export const HISTORY_LIMIT = 100;

/** Keystroke streams that must collapse into a single history entry. */
export function coalesceKeyFor(action: ProjectAction): string | null {
  switch (action.type) {
    case "data/setColumnTitle":
      return `column-title:${action.sheetId}:${action.columnId}`;
    case "graph/updateSpec":
      // A slider drag produces many spec updates; keep one undo entry for
      // the whole burst, scoped to the graph sheet being edited.
      return `graph/updateSpec:${action.sheetId}`;
    default:
      return null;
  }
}

function clone(project: Project): Project {
  return structuredClone(project);
}

export interface HistoryManagerOptions {
  limit?: number;
  delayMs?: number;
  /** Test seam; defaults to the global timers. */
  scheduleTimer?: (callback: () => void, delayMs: number) => unknown;
  cancelTimer?: (handle: unknown) => void;
}

export interface HistoryManager {
  /**
   * Record a committed mutation. `before` is the project state prior to the
   * action. Returns true when a new past entry was pushed.
   */
  commit: (before: Project, action: ProjectAction) => boolean;
  /** Flush an in-progress coalesced stream into the history stack. */
  flushPending: () => boolean;
  /** Returns the project to restore, or null when there is nothing to undo. */
  undo: (current: Project) => Project | null;
  /** Returns the project to restore, or null when there is nothing to redo. */
  redo: (current: Project) => Project | null;
  reset: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  hasPending: () => boolean;
  pendingCount: () => number;
}

export function createHistoryManager(
  options: HistoryManagerOptions = {},
): HistoryManager {
  const limit = options.limit ?? HISTORY_LIMIT;
  const delayMs = options.delayMs ?? 500;
  const schedule: (callback: () => void, delayMs: number) => unknown =
    options.scheduleTimer ?? ((callback, delay) => setTimeout(callback, delay));
  const cancel: (handle: unknown) => void =
    options.cancelTimer ??
    ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let past: Project[] = [];
  let future: Project[] = [];
  let pending: { key: string; before: Project; timer: unknown } | null = null;

  const pushPast = (project: Project) => {
    past = [...past, clone(project)];
    if (past.length > limit) {
      past = past.slice(past.length - limit);
    }
  };

  const clearFuture = () => {
    if (future.length > 0) {
      future = [];
    }
  };

  const flushPending = (): boolean => {
    if (pending === null) {
      return false;
    }
    if (pending.timer !== null) {
      cancel(pending.timer);
    }
    const { before } = pending;
    pending = null;
    pushPast(before);
    return true;
  };

  return {
    commit(before: Project, action: ProjectAction): boolean {
      const key = coalesceKeyFor(action);
      if (key !== null && pending !== null && pending.key === key) {
        // Same typing stream: keep collapsing, restart the debounce window.
        if (pending.timer !== null) {
          cancel(pending.timer);
        }
        pending.timer = schedule(() => {
          if (pending !== null && pending.key === key) {
            const { before: snapshot } = pending;
            pending = null;
            pushPast(snapshot);
          }
        }, delayMs);
        return false;
      }
      flushPending();
      if (key !== null) {
        clearFuture();
        pending = {
          key,
          before: clone(before),
          timer: schedule(() => {
            if (pending !== null && pending.key === key) {
              const { before: snapshot } = pending;
              pending = null;
              pushPast(snapshot);
            }
          }, delayMs),
        };
        return false;
      }
      flushPending();
      clearFuture();
      pushPast(before);
      return true;
    },
    flushPending,
    undo(current: Project): Project | null {
      flushPending();
      if (past.length === 0) {
        return null;
      }
      const previous = past[past.length - 1] as Project;
      past = past.slice(0, past.length - 1);
      future = [...future, clone(current)];
      if (future.length > limit) {
        future = future.slice(future.length - limit);
      }
      return previous;
    },
    redo(current: Project): Project | null {
      flushPending();
      if (future.length === 0) {
        return null;
      }
      const next = future[future.length - 1] as Project;
      future = future.slice(0, future.length - 1);
      pushPast(current);
      return next;
    },
    reset() {
      if (pending !== null && pending.timer !== null) {
        cancel(pending.timer);
      }
      pending = null;
      past = [];
      future = [];
    },
    canUndo() {
      return past.length > 0 || pending !== null;
    },
    canRedo() {
      return future.length > 0;
    },
    hasPending() {
      return pending !== null;
    },
    pendingCount() {
      return pending === null ? 0 : past.length;
    },
  };
}