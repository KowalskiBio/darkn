import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { homeDir, join } from "@tauri-apps/api/path";
import { AnalysisDialog } from "./components/AnalysisDialog";
import { DataSheetView } from "./components/DataSheetView";
import { EquationManager } from "./components/EquationManager";
import { GraphDialog } from "./components/GraphDialog";
import { GraphView } from "./components/GraphView";
import { HelpDialog } from "./components/HelpDialog";
import { ReportDialog } from "./components/ReportDialog";
import { ImportDialog } from "./components/ImportDialog";
import { LayoutEditor } from "./components/LayoutEditor";
import { LoginView } from "./components/LoginView";
import { LayoutView } from "./components/LayoutView";
import { Modal } from "./components/Modal";
import {
  OnboardingTour,
  type OnboardingTourHandle,
} from "./components/OnboardingTour";
import { ResultsView } from "./components/ResultsView";
import { SamplesGallery } from "./components/SamplesGallery";
import { Sidebar } from "./components/Sidebar";
import { TemplateManager } from "./components/TemplateManager";
import { attachRequestWarnings } from "./lib/analysis";
import { createDemoProject } from "./lib/sampleData";
import {
  createDataTable,
  createProject as createLocalProject,
  layoutSheets,
  resultsSheets,
  type AnalysisSourceSnapshot,
  type Project,
  type Sheet,
  type SheetData,
  type SheetGraph,
  type SheetLayout,
  type SheetResults,
  type TableKind,
} from "./lib/model";
import {
  autosaveFilePath,
  autosaveModifiedMs,
  clearBrowserAutosave,
  loadBrowserAutosave,
  saveBrowserAutosave,
} from "./lib/persistence";
import { applyTemplate, type GraphTemplate } from "./lib/templates";
import {
  createProject as createBackendProject,
  errorMessage,
  getSessionUser,
  isTauriRuntime,
  listProjects,
  loadProject,
  logout,
  onAuthRequired,
  ping,
  rInvoke,
  saveProject,
  type AuthUser,
  type ServerProjectInfo,
} from "./lib/tauri";
import { createDebouncedScheduler } from "./state/autosave";
import { createHistoryManager } from "./state/history";
import {
  EMPTY_RUN_STATE,
  changedDataSheetIds,
  markDependentsStale,
  pruneRuntime,
  type ResultRunMap,
} from "./state/lineage";
import { projectReducer, type ProjectAction } from "./state/projectReducer";
import { createRecomputeQueue } from "./state/recomputeQueue";
import {
  buildRefreshRequest,
  chainedChildrenOf,
  dataSheetHash,
  inferAnalysisSource,
  inferChainSource,
  orderResultsByChainDependencies,
  withInferredSources,
} from "./state/refresh";
import "./styles.css";

const PROJECT_FILE_NAME = "darkn-project.json";
const RECOMPUTE_DEBOUNCE_MS = 500;
const AUTOSAVE_DEBOUNCE_MS = 800;

type DialogState =
  | { type: "analysis"; tableId: string }
  | { type: "graph"; tableId: string }
  | { type: "layout"; sheetId: string }
  | { type: "import" }
  | { type: "samples" }
  | { type: "templates" }
  | { type: "equations" }
  | null;

interface RefreshTask {
  key: string;
  version: number;
  /** Fingerprint of the source table this task was queued against. */
  dataHash: string | null;
}

interface RefreshResult {
  output: unknown;
  params: unknown;
  source: AnalysisSourceSnapshot;
}

async function defaultProjectPath(): Promise<string> {
  const home = await homeDir();
  return join(home, "Documents", PROJECT_FILE_NAME);
}

/**
 * Restore runtime staleness for a loaded/autosaved project. Results remember
 * the source-data hash they were computed from; a mismatch means the document
 * was saved after an edit but before the refresh completed.
 */
function runtimeForLoadedProject(project: Project): ResultRunMap {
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
      (candidate) =>
        candidate.id === sheet.analysis.tableId && candidate.type === "Data",
    );
    if (table === undefined || table.type !== "Data") {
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

/** Results sheets of a project, in sheet order. */
function resultsOfProject(project: Project): SheetResults[] {
  return project.sheets.filter((sheet): sheet is SheetResults => {
    return sheet.type === "Results";
  });
}

export default function App() {
  const [project, dispatch] = useReducer(
    projectReducer,
    undefined,
    () => createLocalProject("Untitled Project"),
  );
  const projectRef = useRef(project);
  projectRef.current = project;

  const [openTabIds, setOpenTabIds] = useState<string[]>(() =>
    project.sheets[0] !== undefined ? [project.sheets[0].id] : [],
  );
  const [activeSheetId, setActiveSheetId] = useState<string | null>(
    () => project.sheets[0]?.id ?? null,
  );
  const [dialog, setDialog] = useState<DialogState>(null);
  const [pendingLayoutIds, setPendingLayoutIds] =
    useState<ReadonlySet<string> | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [newTableKind, setNewTableKind] = useState<TableKind>("column");
  const [sigDigits, setSigDigits] = useState(6);
  const [backendStatus, setBackendStatus] = useState("checking backend…");
  const [notice, setNotice] = useState("");
  const [runState, setRunState] = useState<ResultRunMap>({});
  const runStateRef = useRef(runState);
  runStateRef.current = runState;
  const [historyFlags, setHistoryFlags] = useState({
    canUndo: false,
    canRedo: false,
  });
  const [pendingResume, setPendingResume] = useState<{
    project: Project;
    savedAt: Date;
  } | null>(null);
  const [projectChoices, setProjectChoices] = useState<
    ServerProjectInfo[] | null
  >(null);
  // Browser mode gates the app behind a session; desktop mode has no
  // accounts and starts ready.
  const [authChecked, setAuthChecked] = useState(isTauriRuntime());
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [loginVisible, setLoginVisible] = useState(false);
  // Bumped after sign-in so the startup effects (ping + autosave/project
  // initialization) run again for the newly authenticated user.
  const [startupNonce, setStartupNonce] = useState(0);

  const historyRef = useRef<ReturnType<
    typeof createHistoryManager
  > | null>(null);
  if (historyRef.current === null) {
    historyRef.current = createHistoryManager();
  }
  const tourRef = useRef<OnboardingTourHandle | null>(null);
  const history = historyRef.current;

  const updateRuntime = useCallback(
    (update: (current: ResultRunMap) => ResultRunMap) => {
      const next = update(runStateRef.current);
      if (next === runStateRef.current) {
        return;
      }
      runStateRef.current = next;
      setRunState(next);
    },
    [],
  );

  const syncHistoryFlags = useCallback(() => {
    setHistoryFlags({
      canUndo: history.canUndo(),
      canRedo: history.canRedo(),
    });
  }, [history]);

  const queueRef = useRef<ReturnType<
    typeof createRecomputeQueue<RefreshTask, RefreshResult>
  > | null>(null);
  const recomputeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runRefreshTaskRef = useRef<
    (task: RefreshTask) => Promise<RefreshResult>
  >(async () => {
    throw new Error("Recompute queue is not ready.");
  });
  const dispatchTrackedRef = useRef<
    (action: ProjectAction, options?: { recordHistory?: boolean }) => void
  >(() => undefined);
  const scheduleRecomputeRef = useRef<() => void>(() => undefined);
  const markSheetsStaleRef = useRef<(ids: readonly string[]) => void>(
    () => undefined,
  );

  if (queueRef.current === null) {
    queueRef.current = createRecomputeQueue<RefreshTask, RefreshResult>({
      shouldRun: (task) => {
        const sheet = projectRef.current.sheets.find(
          (candidate) =>
            candidate.id === task.key && candidate.type === "Results",
        );
        const state = runStateRef.current[task.key];
        if (
          sheet === undefined ||
          sheet.type !== "Results" ||
          state === undefined ||
          state.revision !== task.version ||
          !state.stale
        ) {
          return false;
        }
        const table = projectRef.current.sheets.find(
          (candidate) =>
            candidate.id === sheet.analysis.tableId &&
            candidate.type === "Data",
        );
        const currentHash =
          table !== undefined && table.type === "Data"
            ? dataSheetHash(table)
            : null;
        return currentHash === task.dataHash;
      },
      run: (task) => runRefreshTaskRef.current(task),
      onStart: (task) => {
        updateRuntime((current) => {
          const state = current[task.key] ?? EMPTY_RUN_STATE;
          return {
            ...current,
            [task.key]: {
              ...state,
              running: true,
              runningRevision: task.version,
            },
          };
        });
      },
      onSuccess: (task, result) => {
        dispatchTrackedRef.current(
          {
            type: "results/applyOutput",
            sheetId: task.key,
            output: result.output,
            params: result.params,
            source: result.source,
          },
          { recordHistory: false },
        );
        updateRuntime((current) => {
          const state = current[task.key];
          if (state === undefined || state.revision !== task.version) {
            return current;
          }
          return {
            ...current,
            [task.key]: {
              ...state,
              stale: false,
              running: false,
              runningRevision: null,
              error: null,
            },
          };
        });
        // Results chained from this sheet are derived from its output; the
        // fresh output makes them outdated even when the source data did not
        // change (e.g. a manual refresh or a changed fit). Re-snapshot them.
        // Children that are already stale were marked by the same edit that
        // queued this run; their queued/debounced refresh will read this fresh
        // output (the queue is topologically ordered) without another
        // revision bump.
        const stale = runStateRef.current;
        const children = chainedChildrenOf(
          resultsOfProject(projectRef.current),
          task.key,
        ).filter((child) => stale[child.id]?.stale !== true);
        if (children.length > 0) {
          markSheetsStaleRef.current(children.map((child) => child.id));
        }
      },
      onError: (task, error) => {
        const message = errorMessage(error);
        updateRuntime((current) => {
          const state = current[task.key];
          if (state === undefined || state.revision !== task.version) {
            return current;
          }
          return {
            ...current,
            [task.key]: {
              ...state,
              stale: false,
              running: false,
              runningRevision: null,
              error: message,
            },
          };
        });
        // A chained result cannot be fresher than the parent it was derived
        // from. When the parent fails to refresh, surface that on the child
        // instead of letting it look fresh against the old parent output.
        const children = chainedChildrenOf(
          resultsOfProject(projectRef.current),
          task.key,
        );
        if (children.length > 0) {
          const parentTitle =
            projectRef.current.sheets.find(
              (sheet) => sheet.id === task.key,
            )?.title ?? task.key;
          const childError = `Upstream result “${parentTitle}” failed to refresh: ${message}`;
          updateRuntime((current) => {
            let next = current;
            for (const child of children) {
              const state = current[child.id];
              if (state === undefined) {
                continue;
              }
              next =
                next === current ? { ...current } : next;
              next[child.id] = {
                ...state,
                stale: false,
                running: false,
                runningRevision: null,
                error: childError,
              };
            }
            return next;
          });
        }
      },
      onSettled: (task) => {
        updateRuntime((current) => {
          const state = current[task.key];
          if (state === undefined || state.runningRevision !== task.version) {
            return current;
          }
          return {
            ...current,
            [task.key]: {
              ...state,
              running: false,
              runningRevision: null,
            },
          };
        });
      },
    });
  }
  const queue = queueRef.current;

  const enqueueStaleResults = useCallback(() => {
    const runtime = runStateRef.current;
    const stale: { sheet: SheetResults; dataHash: string | null }[] = [];
    for (const sheet of projectRef.current.sheets) {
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
        const table = projectRef.current.sheets.find(
          (candidate) =>
            candidate.id === sheet.analysis.tableId &&
            candidate.type === "Data",
        );
        stale.push({
          sheet,
          dataHash:
            table !== undefined && table.type === "Data"
              ? dataSheetHash(table)
              : null,
        });
      }
    }
    // Chained results must re-derive from their parent's fresh output, so a
    // parent is always enqueued before the results chained from it.
    for (const entry of orderResultsByChainDependencies(
      stale.map((item) => item.sheet),
    )) {
      const item = stale.find((candidate) => candidate.sheet === entry);
      if (item === undefined) {
        continue;
      }
      queue.enqueue({
        key: entry.id,
        version: runtime[entry.id].revision,
        dataHash: item.dataHash,
      });
    }
  }, [queue]);

  const scheduleRecompute = useCallback(() => {
    if (recomputeTimerRef.current !== null) {
      clearTimeout(recomputeTimerRef.current);
    }
    recomputeTimerRef.current = setTimeout(() => {
      recomputeTimerRef.current = null;
      enqueueStaleResults();
    }, RECOMPUTE_DEBOUNCE_MS);
  }, [enqueueStaleResults]);
  scheduleRecomputeRef.current = scheduleRecompute;

  /**
   * Bump the revision of the given Results sheets and mark them stale, then
   * schedule the debounced recompute pass. Used for results chained from a
   * sheet whose output just changed.
   */
  const markSheetsStale = useCallback(
    (ids: readonly string[]) => {
      if (ids.length === 0) {
        return;
      }
      updateRuntime((current) => {
        let next = current;
        for (const id of ids) {
          const state = next[id] ?? EMPTY_RUN_STATE;
          if (next === current) {
            next = { ...current };
          }
          next[id] = {
            ...state,
            revision: state.revision + 1,
            stale: true,
            error: null,
          };
        }
        return next;
      });
      scheduleRecompute();
    },
    [scheduleRecompute, updateRuntime],
  );
  markSheetsStaleRef.current = markSheetsStale;

  const handleDataTransition = useCallback(
    (previous: Project, next: Project) => {
      const changed = changedDataSheetIds(previous, next);
      // A Results sheet that disappears (delete or undo of a create) must not
      // revive a queued/running refresh when it is restored later.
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
      const pruned = pruneRuntime(next, runStateRef.current);
      let nextRuntime = pruned;
      let staleIds: string[] = [];

      if (changed.length > 0) {
        const marked = markDependentsStale(next, changed, pruned);
        nextRuntime = marked.runtime;
        staleIds = marked.staleIds;
      }
      // Undo/redo can restore a Results sheet whose runtime entry was pruned
      // while it was deleted. Reconcile it against the source-data hash so a
      // restored stale output is not presented as fresh.
      const restored = runtimeForLoadedProject(next);
      let restoredStale = false;
      for (const [sheetId, state] of Object.entries(restored)) {
        if (nextRuntime[sheetId] === undefined) {
          if (nextRuntime === pruned) {
            nextRuntime = { ...nextRuntime };
          }
          nextRuntime[sheetId] = state;
          restoredStale = true;
        }
      }
      // Deleting the Results sheet a chain was built from leaves the chained
      // result without a source. Flag it stale so the dangling chain is
      // visible (the refresh then reports the missing parent) instead of
      // presenting an outdated snapshot as fresh.
      const danglingIds: string[] = [];
      if (removedResultIds.length > 0) {
        const survivors = resultsOfProject(next);
        const children: string[] = [];
        for (const removedId of removedResultIds) {
          for (const child of chainedChildrenOf(survivors, removedId)) {
            if (!children.includes(child.id)) {
              children.push(child.id);
            }
          }
        }
        for (const childId of children) {
          const state = nextRuntime[childId];
          if (state === undefined || state.stale) {
            continue;
          }
          nextRuntime = {
            ...nextRuntime,
            [childId]: {
              ...state,
              revision: state.revision + 1,
              stale: true,
              error: null,
            },
          };
          danglingIds.push(childId);
        }
      }
      // Undo of a deletion restores the parent sheet; chained results that
      // errored while it was gone get a clean stale flag and re-derive.
      const restoredParentIds: string[] = [];
      for (const sheet of next.sheets) {
        if (
          sheet.type === "Results" &&
          !previous.sheets.some(
            (candidate) =>
              candidate.type === "Results" && candidate.id === sheet.id,
          )
        ) {
          restoredParentIds.push(sheet.id);
        }
      }
      const rechainIds: string[] = [];
      if (restoredParentIds.length > 0) {
        const survivors = resultsOfProject(next);
        const children: string[] = [];
        for (const parentId of restoredParentIds) {
          for (const child of chainedChildrenOf(survivors, parentId)) {
            if (!children.includes(child.id)) {
              children.push(child.id);
            }
          }
        }
        for (const childId of children) {
          const state = nextRuntime[childId];
          if (state === undefined || state.error === null) {
            continue;
          }
          nextRuntime = {
            ...nextRuntime,
            [childId]: {
              ...state,
              revision: state.revision + 1,
              stale: true,
              error: null,
            },
          };
          rechainIds.push(childId);
        }
      }
      if (nextRuntime !== runStateRef.current) {
        updateRuntime(() => nextRuntime);
      }
      if (
        staleIds.length > 0 ||
        restoredStale ||
        danglingIds.length > 0 ||
        rechainIds.length > 0
      ) {
        scheduleRecompute();
      }
    },
    [queue, scheduleRecompute, updateRuntime],
  );

  const dispatchTracked = useCallback(
    (
      action: ProjectAction,
      options: { recordHistory?: boolean } = {},
    ) => {
      const previous = projectRef.current;
      const next = projectReducer(previous, action);
      if (next === previous) {
        return;
      }
      projectRef.current = next;
      dispatch(action);

      if (options.recordHistory !== false) {
        history.commit(previous, action);
        syncHistoryFlags();
      }
      // Graph spec edits are pure metadata. They cannot affect Data lineage,
      // Results staleness, or the refresh queue, so skip data reconciliation
      // entirely rather than merely observing that no Data sheet changed.
      if (action.type !== "graph/updateSpec") {
        handleDataTransition(previous, next);
      }
    },
    [dispatch, handleDataTransition, history, syncHistoryFlags],
  );
  dispatchTrackedRef.current = dispatchTracked;

  const runRefreshTask = async (task: RefreshTask): Promise<RefreshResult> => {
    const sheet = projectRef.current.sheets.find(
      (candidate): candidate is SheetResults =>
        candidate.id === task.key && candidate.type === "Results",
    );
    if (sheet === undefined) {
      throw new Error("The results sheet no longer exists.");
    }
    const table = projectRef.current.sheets.find(
      (candidate) =>
        candidate.id === sheet.analysis.tableId && candidate.type === "Data",
    );
    if (table === undefined || table.type !== "Data") {
      throw new Error("The source data table is no longer available.");
    }
    const request = buildRefreshRequest(
      sheet,
      table,
      projectRef.current.equations,
      resultsOfProject(projectRef.current),
    );
    const output = attachRequestWarnings(
      await rInvoke<unknown>(request.method, request.params),
      request.warnings,
    );
    return { output, params: request.params, source: request.source };
  };
  runRefreshTaskRef.current = runRefreshTask;

  const refreshResult = useCallback(
    (sheetId: string) => {
      const state = runStateRef.current[sheetId];
      if (state === undefined) {
        return;
      }
      if (state.running && state.runningRevision === state.revision) {
        return;
      }
      updateRuntime((current) => {
        const latest = current[sheetId];
        if (latest === undefined) {
          return current;
        }
        return {
          ...current,
          [sheetId]: { ...latest, stale: true, error: null },
        };
      });
      queue.cancel(sheetId);
      const sheet = projectRef.current.sheets.find(
        (candidate) =>
          candidate.id === sheetId && candidate.type === "Results",
      );
      const table =
        sheet !== undefined && sheet.type === "Results"
          ? projectRef.current.sheets.find(
              (candidate) =>
                candidate.id === sheet.analysis.tableId &&
                candidate.type === "Data",
            )
          : undefined;
      queue.enqueue({
        key: sheetId,
        version: state.revision,
        dataHash:
          table !== undefined && table.type === "Data"
            ? dataSheetHash(table)
            : null,
      });
    },
    [queue, updateRuntime],
  );

  const restoreSnapshot = useCallback(
    (snapshot: Project, previous: Project) => {
      projectRef.current = snapshot;
      dispatch({ type: "project/replace", project: snapshot });
      handleDataTransition(previous, snapshot);
    },
    [dispatch, handleDataTransition],
  );

  const undo = useCallback(() => {
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
    ) {
      document.activeElement.blur();
    }
    const current = projectRef.current;
    const previous = history.undo(current);
    syncHistoryFlags();
    if (previous === null) {
      return;
    }
    restoreSnapshot(previous, current);
  }, [history, restoreSnapshot, syncHistoryFlags]);

  const redo = useCallback(() => {
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
    ) {
      document.activeElement.blur();
    }
    const current = projectRef.current;
    const next = history.redo(current);
    syncHistoryFlags();
    if (next === null) {
      return;
    }
    restoreSnapshot(next, current);
  }, [history, restoreSnapshot, syncHistoryFlags]);

  const undoRef = useRef(undo);
  const redoRef = useRef(redo);
  undoRef.current = undo;
  redoRef.current = redo;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = event.metaKey || event.ctrlKey;
      if (!modifier || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          redoRef.current();
        } else {
          undoRef.current();
        }
      } else if (key === "y") {
        event.preventDefault();
        redoRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    let cancelled = false;
    ping()
      .then((reply) => {
        if (!cancelled) {
          setBackendStatus(`backend: ${reply}`);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setBackendStatus(`backend unavailable: ${errorMessage(error)}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [startupNonce]);

  // Resolve the browser session once at startup. Desktop mode has no login.
  useEffect(() => {
    if (isTauriRuntime()) {
      return;
    }
    let cancelled = false;
    getSessionUser()
      .then((user) => {
        if (cancelled) {
          return;
        }
        setAuthUser(user);
        setLoginVisible(user === null);
        setAuthChecked(true);
      })
      .catch(() => {
        if (cancelled) {
          return;
        }
        // A failed startup check is treated as signed out; the login form
        // will surface any transport problem on submit.
        setAuthUser(null);
        setLoginVisible(true);
        setAuthChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const autosaveReadyRef = useRef(false);
  const autosavePathRef = useRef<string | null>(null);
  const autosaveWriteChainRef = useRef<Promise<void>>(Promise.resolve());
  const autosaveSchedulerRef = useRef<ReturnType<
    typeof createDebouncedScheduler<Project>
  > | null>(null);
  if (autosaveSchedulerRef.current === null) {
    autosaveSchedulerRef.current = createDebouncedScheduler<Project>(
      (snapshot) => {
        autosaveWriteChainRef.current = autosaveWriteChainRef.current
          .then(async () => {
            if (!isTauriRuntime()) {
              // Browser mode: localStorage autosave so a refresh never loses
              // unsaved work (desktop mode writes to the app data directory).
              saveBrowserAutosave(snapshot);
              return;
            }
            try {
              autosavePathRef.current ??= await autosaveFilePath();
              await saveProject(autosavePathRef.current, snapshot);
            } catch (error: unknown) {
              console.warn("Autosave failed:", error);
            }
          })
          .catch((error: unknown) => {
            console.warn("Autosave failed:", error);
          });
      },
      AUTOSAVE_DEBOUNCE_MS,
    );
  }
  const autosaveScheduler = autosaveSchedulerRef.current;

  // Any protected API call can discover that the session expired. Stop
  // autosaving and show the login card; sign-in restarts startup init.
  useEffect(() => {
    if (isTauriRuntime()) {
      return;
    }
    return onAuthRequired(() => {
      autosaveReadyRef.current = false;
      // Drop any not-yet-applied startup autosave so it cannot leak into a
      // different account after the next sign-in.
      setPendingResume(null);
      setAuthUser(null);
      setLoginVisible(true);
      setAuthChecked(true);
    });
  }, []);

  useEffect(() => {
    if (autosaveReadyRef.current && !loginVisible) {
      autosaveScheduler.schedule(project);
    }
  }, [autosaveScheduler, project, loginVisible]);

  useEffect(() => {
    let cancelled = false;
    const checkAutosave = async () => {
      if (!isTauriRuntime()) {
        if (!authChecked || loginVisible) {
          return;
        }
        const saved = loadBrowserAutosave();
        if (saved) {
          if (!cancelled) {
            const recovered = withInferredSources(saved.project);
            // Autosave deliberately stays paused (autosaveReadyRef false)
            // until the resume effect below applies this snapshot, so the
            // scheduling effect cannot overwrite it first.
            setPendingResume({
              project: recovered,
              savedAt: saved.savedAt,
            });
          }
          return;
        }
        autosaveReadyRef.current = true;
        return;
      }
      try {
        const path = await autosaveFilePath();
        autosavePathRef.current = path;
        let modified = Date.now();
        try {
          modified = await autosaveModifiedMs(path);
        } catch {
          // Fall back to the current time if metadata is unavailable.
        }
        const recovered = withInferredSources(await loadProject(path));
        if (cancelled) {
          return;
        }
        // Autosave deliberately stays paused (autosaveReadyRef false) until
        // the resume effect below applies this snapshot, so the scheduling
        // effect cannot overwrite it first.
        setPendingResume({
          project: recovered,
          savedAt: new Date(modified),
        });
      } catch {
        // No readable autosave: start autosaving this session.
        if (!cancelled) {
          autosaveReadyRef.current = true;
        }
      }
    };
    void checkAutosave();
    return () => {
      cancelled = true;
    };
  }, [startupNonce, authChecked, loginVisible]);

  const replaceProject = useCallback(
    (nextProject: Project) => {
      const prepared = withInferredSources(nextProject);
      const loadedRuntime = runtimeForLoadedProject(prepared);
      history.reset();
      queue.clear();
      if (recomputeTimerRef.current !== null) {
        clearTimeout(recomputeTimerRef.current);
        recomputeTimerRef.current = null;
      }
      updateRuntime(() => loadedRuntime);
      syncHistoryFlags();
      // Any explicit project replacement cancels a pending startup resume.
      setPendingResume(null);
      autosaveReadyRef.current = true;
      projectRef.current = prepared;
      dispatch({ type: "project/replace", project: prepared });
      if (Object.values(loadedRuntime).some((state) => state.stale)) {
        scheduleRecompute();
      }
      const firstId = prepared.sheets[0]?.id ?? null;
      setOpenTabIds(firstId !== null ? [firstId] : []);
      setActiveSheetId(firstId);
      setDialog(null);
    },
    [
      history,
      queue,
      scheduleRecompute,
      syncHistoryFlags,
      updateRuntime,
    ],
  );

  // Silent auto-resume: apply a startup autosave exactly once, with no
  // Restore/Discard prompt. checkAutosave leaves autosaveReadyRef false while
  // a resume is pending, so the scheduling effect cannot overwrite the stored
  // snapshot before it is restored. The login guard keeps a resume from ever
  // being applied on top of the login screen.
  useEffect(() => {
    if (pendingResume === null || loginVisible) return;
    const resumed = pendingResume;
    setPendingResume(null);
    replaceProject(resumed.project);
    const time = resumed.savedAt.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    setNotice(`Resumed your last session (saved ${time}).`);
  }, [pendingResume, replaceProject, loginVisible]);

  const activeSheet: Sheet | undefined = project.sheets.find(
    (sheet) => sheet.id === activeSheetId,
  );
  const openSheets = openTabIds
    .map((id) => project.sheets.find((sheet) => sheet.id === id))
    .filter((sheet): sheet is Sheet => sheet !== undefined);

  function handleSignedIn(user: AuthUser) {
    // Start each signed-in browser session from a clean local slate so one
    // account's autosave or open document cannot leak into another's.
    clearBrowserAutosave();
    autosaveReadyRef.current = false;
    setPendingResume(null);
    replaceProject(createLocalProject("Untitled Project"));
    setAuthUser(user);
    setLoginVisible(false);
    setAuthChecked(true);
    setStartupNonce((nonce) => nonce + 1);
  }

  async function onSignOut() {
    try {
      await logout();
    } catch (error: unknown) {
      setNotice(`Sign out failed: ${errorMessage(error)}`);
    }
    clearBrowserAutosave();
    autosaveReadyRef.current = false;
    setPendingResume(null);
    setAuthUser(null);
    setLoginVisible(true);
    replaceProject(createLocalProject("Untitled Project"));
  }

  function openSheet(sheet: Sheet) {
    setOpenTabIds((current) =>
      current.includes(sheet.id) ? current : [...current, sheet.id],
    );
    setActiveSheetId(sheet.id);
  }

  function closeTab(sheetId: string) {
    const index = openTabIds.indexOf(sheetId);
    const nextTabs = openTabIds.filter((id) => id !== sheetId);
    setOpenTabIds(nextTabs);
    if (activeSheetId === sheetId) {
      const fallback =
        nextTabs[index - 1] ?? nextTabs[index] ?? nextTabs[0] ?? null;
      setActiveSheetId(fallback);
    }
  }

  function addTable() {
    const index =
      projectRef.current.sheets.filter((sheet) => sheet.type === "Data")
        .length + 1;
    const table = createDataTable(newTableKind, index);
    dispatchTracked({ type: "sheet/add", table });
    openSheet(table);
  }

  function addLayout() {
    // The reducer mints the sheet id, so remember the existing layouts and
    // open the newly created one as soon as the next project state arrives.
    setPendingLayoutIds(
      new Set(layoutSheets(projectRef.current).map((sheet) => sheet.id)),
    );
    dispatchTracked({ type: "layout/create", rows: 2, cols: 2 });
  }

  useEffect(() => {
    if (pendingLayoutIds === null) {
      return;
    }
    const created = layoutSheets(project).find(
      (sheet) => !pendingLayoutIds.has(sheet.id),
    );
    if (created === undefined) {
      return;
    }
    openSheet(created);
    setDialog({ type: "layout", sheetId: created.id });
    setPendingLayoutIds(null);
  }, [project, pendingLayoutIds]);

  function deleteSheet(sheet: Sheet) {
    const confirmed = window.confirm(
      `Delete “${sheet.title}”? You can undo this with Edit > Undo.`,
    );
    if (!confirmed) {
      return;
    }
    dispatchTracked({ type: "sheet/delete", sheetId: sheet.id });
    closeTab(sheet.id);
    setDialog((current) => {
      if (current === null) {
        return current;
      }
      if ("tableId" in current && current.tableId === sheet.id) {
        return null;
      }
      if ("sheetId" in current && current.sheetId === sheet.id) {
        return null;
      }
      return current;
    });
  }

  function moveSheet(sheetId: string, dir: "up" | "down") {
    dispatchTracked({ type: "sheet/move", sheetId, dir });
  }

  function duplicateSheet(sheet: Sheet) {
    dispatchTracked({ type: "sheet/duplicate", sheetId: sheet.id });
    setNotice(`Duplicated “${sheet.title}”.`);
  }

  async function onNew() {
    if (
      !window.confirm("Start a new project? Unsaved changes will be lost.")
    ) {
      return;
    }
    try {
      const fresh = await createBackendProject("Untitled Project");
      replaceProject(fresh);
      setNotice("Created a new project.");
    } catch (error: unknown) {
      replaceProject(createLocalProject("Untitled Project"));
      setNotice(
        `Created a local project (backend unavailable: ${errorMessage(error)}).`,
      );
    }
  }

  async function loadNamedProject(name: string) {
    const loaded = await loadProject(name);
    replaceProject(loaded);
    setNotice(`Loaded project from ${name}`);
  }

  async function onSave() {
    try {
      if (!isTauriRuntime()) {
        // Browser mode: the server owns naming/storage; send only the
        // document and surface the returned server-side file name.
        const serverName = await saveProject(null, projectRef.current);
        setNotice(
          serverName !== null
            ? `Saved project to ${serverName}`
            : "Saved project on the server.",
        );
        return;
      }
      const path = await defaultProjectPath();
      await saveProject(path, projectRef.current);
      setNotice(`Saved project to ${path}`);
    } catch (error: unknown) {
      setNotice(`Save failed: ${errorMessage(error)}`);
    }
  }

  async function onLoad() {
    try {
      if (!isTauriRuntime()) {
        const projects = await listProjects();
        if (projects.length === 0) {
          setNotice("No saved projects found on the server.");
          return;
        }
        if (projects.length === 1) {
          await loadNamedProject(projects[0].name);
          return;
        }
        setProjectChoices(projects);
        return;
      }
      const path = await defaultProjectPath();
      const loaded = await loadProject(path);
      replaceProject(loaded);
      setNotice(`Loaded project from ${path}`);
    } catch (error: unknown) {
      setNotice(`Load failed: ${errorMessage(error)}`);
    }
  }

  async function onProjectChosen(name: string) {
    setProjectChoices(null);
    try {
      await loadNamedProject(name);
    } catch (error: unknown) {
      setNotice(`Load failed: ${errorMessage(error)}`);
    }
  }

  function onAnalysisCreated(sheet: SheetResults, warnings: string[]) {
    const table = projectRef.current.sheets.find(
      (candidate) =>
        candidate.id === sheet.analysis.tableId && candidate.type === "Data",
    );
    // Column-bound results carry their source from the dialog (or recover it
    // by replaying the request builder against the table). Chained results
    // are bound to arrays inside another Results sheet instead; recover that
    // binding here so the async refresh layer can re-derive the chain when
    // the underlying data changes. Column inference keeps precedence so
    // ordinary analyses never lose their existing binding path.
    const inferred =
      sheet.analysis.source == null && table !== undefined && table.type === "Data"
        ? (inferAnalysisSource(sheet, table) ??
          inferChainSource(
            sheet,
            resultsOfProject(projectRef.current),
            table,
          ))
        : null;
    const enriched: SheetResults = {
      ...sheet,
      analysis: {
        ...sheet.analysis,
        source: sheet.analysis.source ?? inferred,
      },
    };
    dispatchTracked({ type: "results/add", sheet: enriched });
    openSheet(enriched);
    setDialog(null);
    setNotice(
      warnings.length > 0
        ? `Created “${sheet.title}”. ${warnings.join(" ")}`
        : `Created “${sheet.title}”.`,
    );
  }

  function onGraphCreated(sheet: SheetGraph) {
    dispatchTracked({ type: "graph/add", sheet });
    openSheet(sheet);
    setDialog(null);
    setNotice(`Created “${sheet.title}”.`);
  }

  function applyTemplateToCurrentGraph(template: GraphTemplate) {
    const target = projectRef.current.sheets.find(
      (sheet): sheet is SheetGraph =>
        sheet.id === activeSheetId && sheet.type === "Graph",
    );
    if (target === undefined) {
      setNotice("Open a graph sheet to apply a template.");
      return;
    }
    // graph/updateSpec is history-tracked, so applying a template is undoable.
    dispatchTracked({
      type: "graph/updateSpec",
      sheetId: target.id,
      spec: applyTemplate(target.spec, template),
    });
    setNotice(`Applied template “${template.name}” to “${target.title}”.`);
  }

  function onImportCreated(sheet: SheetData) {
    dispatchTracked({ type: "sheet/add", table: sheet });
    openSheet(sheet);
    setDialog(null);
    setNotice(`Imported “${sheet.title}”.`);
  }

  function onSampleChosen(sheet: SheetData, name: string) {
    dispatchTracked({ type: "sheet/add", table: sheet });
    openSheet(sheet);
    setDialog(null);
    setNotice(`Added sample dataset “${name}”.`);
  }

  function onLoadDemoProject() {
    if (
      !window.confirm(
        "Load the demo project? It replaces the current project (you can undo right after, but unsaved work will be lost if you close).",
      )
    ) {
      return;
    }
    replaceProject(createDemoProject());
    setDialog(null);
    setNotice("Loaded the sample demo project.");
  }

  const dialogTable =
    dialog !== null && "tableId" in dialog
      ? project.sheets.find(
          (sheet) => sheet.id === dialog.tableId && sheet.type === "Data",
        )
      : undefined;

  const dialogLayout: SheetLayout | undefined =
    dialog?.type === "layout"
      ? project.sheets.find(
          (sheet): sheet is SheetLayout =>
            sheet.id === dialog.sheetId && sheet.type === "Layout",
        )
      : undefined;

  const activeRunState =
    activeSheet?.type === "Results" ? runState[activeSheet.id] : undefined;

  if (!authChecked) {
    return (
      <div className="login-screen">
        <div className="login-card login-status" role="status">
          Checking session…
        </div>
      </div>
    );
  }
  if (loginVisible) {
    return <LoginView onSignedIn={handleSignedIn} />;
  }

  return (
    <div className="app-shell">
      <header className="toolbar">
        <span className="app-title">darkn</span>
        <button type="button" onClick={addTable}>
          + Table
        </button>
        <select
          className="table-kind-select"
          aria-label="New table type"
          value={newTableKind}
          onChange={(event) =>
            setNewTableKind(event.target.value as TableKind)
          }
        >
          <option value="column">Column</option>
          <option value="xy">XY</option>
          <option value="multiVariable">Multi-variable</option>
        </select>
        <button
          type="button"
          onClick={addLayout}
          title="Compose Graph sheets into a multi-panel figure"
        >
          + Layout
        </button>
        <span className="toolbar-separator" />
        <button
          type="button"
          data-tour="import"
          onClick={() => setDialog({ type: "import" })}
          title="Import a CSV/TSV file or pasted text as a new table"
        >
          Import
        </button>
        <button
          type="button"
          onClick={() => setDialog({ type: "equations" })}
          title="Manage reusable custom nonlinear-fit equations"
        >
          Equations
        </button>
        <button
          type="button"
          onClick={() => setDialog({ type: "samples" })}
          title="Insert a bundled sample dataset"
        >
          Samples
        </button>
        <button
          type="button"
          data-tour="report"
          onClick={() => setReportOpen(true)}
          title="Preview, download, or copy a full project report"
        >
          Report
        </button>
        <button
          type="button"
          data-tour="templates"
          onClick={() => setDialog({ type: "templates" })}
          title="Save, apply, and share reusable graph templates"
        >
          Templates
        </button>
        <span className="toolbar-separator" />
        <button
          type="button"
          onClick={undo}
          disabled={!historyFlags.canUndo}
          title="Undo (Cmd/Ctrl+Z)"
          aria-label="Undo"
        >
          ↩︎
        </button>
        <button
          type="button"
          onClick={redo}
          disabled={!historyFlags.canRedo}
          title="Redo (Cmd/Ctrl+Shift+Z)"
          aria-label="Redo"
        >
          ↪︎
        </button>
        <span className="toolbar-separator" />
        <button type="button" onClick={() => void onNew()}>
          New
        </button>
        <button type="button" onClick={() => void onSave()}>
          Save
        </button>
        <button type="button" onClick={() => void onLoad()}>
          Load
        </button>
        <button
          type="button"
          data-tour="tour-button"
          onClick={() => tourRef.current?.open()}
          title="Replay the guided tour"
        >
          Tour
        </button>
        <button
          type="button"
          className="help-button"
          onClick={() => setHelpOpen(true)}
          title="Help, analysis reference, and keyboard shortcuts"
          aria-label="Help"
        >
          ?
        </button>
        <span className="toolbar-spacer" />
        {!isTauriRuntime() && authUser !== null && (
          <span className="toolbar-auth">
            <span className="toolbar-user" title={authUser.user}>
              {authUser.name}
            </span>
            <button
              type="button"
              className="link-button"
              onClick={() => void onSignOut()}
            >
              Sign out
            </button>
          </span>
        )}
        <span className="toolbar-hint">
          Lab graphing &amp; statistics · R backend
        </span>
      </header>

      <div className="app-body">
        <Sidebar
          project={project}
          selectedSheetId={activeSheetId}
          onSelect={openSheet}
          onRename={(sheetId, title) =>
            dispatchTracked({ type: "sheet/rename", sheetId, title })
          }
          onDelete={deleteSheet}
          onMove={moveSheet}
          onDuplicate={duplicateSheet}
        />

        <main className="main" data-tour="main">
          <div className="tabs" role="tablist" aria-label="Open sheets">
            {openSheets.map((sheet) => {
              const state =
                sheet.type === "Results" ? runState[sheet.id] : undefined;
              return (
                <div
                  key={sheet.id}
                  className={`tab ${sheet.id === activeSheetId ? "active" : ""}`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sheet.id === activeSheetId}
                    className="tab-open"
                    onClick={() => setActiveSheetId(sheet.id)}
                    title={sheet.title}
                  >
                    {sheet.title}
                    {state?.running === true && (
                      <span
                        className="tab-status-spinner"
                        aria-label="Refreshing"
                      />
                    )}
                    {state?.stale === true && (
                      <span
                        className="tab-status-dot stale"
                        title="Stale — open this sheet to refresh"
                      />
                    )}
                    {state?.error != null && (
                      <span
                        className="tab-status-dot error"
                        title={`Refresh failed: ${state.error}`}
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    className="tab-close"
                    aria-label={`Close ${sheet.title}`}
                    onClick={() => closeTab(sheet.id)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>

          <section className="pane" data-tour="workspace">
            {activeSheet === undefined && (
              <div className="empty-state">
                <p>No sheet is open.</p>
                <p className="muted">
                  Select a sheet in the sidebar, or create a new table.
                </p>
              </div>
            )}
            {activeSheet?.type === "Data" && (
              <DataSheetView
                sheet={activeSheet}
                dispatch={dispatchTracked}
                onAddAnalysis={() =>
                  setDialog({ type: "analysis", tableId: activeSheet.id })
                }
                onAddGraph={() =>
                  setDialog({ type: "graph", tableId: activeSheet.id })
                }
              />
            )}
            {activeSheet?.type === "Results" && (
              <div className="results-sheet-shell">
                {activeRunState !== undefined &&
                  (activeRunState.stale ||
                    activeRunState.running ||
                    activeRunState.error !== null) && (
                    <div className="results-status" role="status">
                      {activeRunState.running && (
                        <span className="refresh-spinner" aria-hidden="true" />
                      )}
                      {activeRunState.running && (
                        <span className="status-running-text">
                          Refreshing…
                        </span>
                      )}
                      {activeRunState.stale && (
                        <button
                          type="button"
                          className="status-chip stale"
                          onClick={() => refreshResult(activeSheet.id)}
                          title="Re-run this analysis from the current data"
                        >
                          stale — click to refresh
                        </button>
                      )}
                      {activeRunState.error !== null && (
                        <>
                          <button
                            type="button"
                            className="status-chip error"
                            onClick={() => refreshResult(activeSheet.id)}
                            title={activeRunState.error}
                          >
                            refresh failed — retry
                          </button>
                          <span className="status-error-message">
                            {activeRunState.error}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                <ResultsView
                  sheet={activeSheet}
                  project={project}
                  sigDigits={sigDigits}
                  onSigDigitsChange={setSigDigits}
                  onOpenSheet={openSheet}
                />
              </div>
            )}
            {activeSheet?.type === "Graph" && (
              <GraphView
                sheet={activeSheet}
                project={project}
                onSpecChange={(spec) =>
                  dispatchTracked({
                    type: "graph/updateSpec",
                    sheetId: activeSheet.id,
                    spec,
                  })
                }
              />
            )}
            {activeSheet?.type === "Layout" && (
              <LayoutView
                sheet={activeSheet}
                project={project}
                onEdit={() =>
                  setDialog({ type: "layout", sheetId: activeSheet.id })
                }
              />
            )}
          </section>
        </main>
      </div>

      <footer className="statusbar">
        <span>{backendStatus}</span>
        <span className="notice">{notice}</span>
        <span>
          {project.name} · {project.sheets.length} sheet
          {project.sheets.length === 1 ? "" : "s"}
        </span>
      </footer>

      {projectChoices !== null && (
        <Modal
          title="Load project"
          onClose={() => setProjectChoices(null)}
          width={420}
        >
          <div className="project-picker">
            {projectChoices.map((choice) => (
              <button
                key={choice.name}
                type="button"
                className="project-picker-item"
                onClick={() => void onProjectChosen(choice.name)}
              >
                <span>{choice.name}</span>
                <span className="muted">
                  {new Date(choice.modifiedMs).toLocaleString()}
                </span>
              </button>
            ))}
          </div>
        </Modal>
      )}

      {dialog?.type === "analysis" &&
        dialogTable !== undefined &&
        dialogTable.type === "Data" && (
          <AnalysisDialog
            key={`analysis-${dialogTable.id}`}
            table={dialogTable}
            equations={project.equations ?? []}
            onClose={() => setDialog(null)}
            onCreated={onAnalysisCreated}
          />
        )}
      {dialog?.type === "graph" &&
        dialogTable !== undefined &&
        dialogTable.type === "Data" && (
          <GraphDialog
            key={`graph-${dialogTable.id}`}
            table={dialogTable}
            results={resultsSheets(project)}
            onClose={() => setDialog(null)}
            onCreated={onGraphCreated}
          />
        )}
      {dialog?.type === "layout" && dialogLayout !== undefined && (
        <LayoutEditor
          key={dialogLayout.id}
          project={project}
          sheet={dialogLayout}
          onGridChange={(rows, cols) =>
            dispatchTracked({
              type: "layout/setGrid",
              sheetId: dialogLayout.id,
              rows,
              cols,
            })
          }
          onCellChange={(index, graphId) =>
            dispatchTracked({
              type: "layout/setCell",
              sheetId: dialogLayout.id,
              index,
              graphId,
            })
          }
          onRemoveCell={(index) =>
            dispatchTracked({
              type: "layout/removeCell",
              sheetId: dialogLayout.id,
              index,
            })
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "import" && (
        <ImportDialog
          onClose={() => setDialog(null)}
          onCreated={onImportCreated}
        />
      )}
      {dialog?.type === "equations" && (
        <EquationManager
          equations={project.equations ?? []}
          onSave={(def) => dispatchTracked({ type: "equation/save", def })}
          onDelete={(id) => dispatchTracked({ type: "equation/delete", id })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "samples" && (
        <SamplesGallery
          onClose={() => setDialog(null)}
          onInsert={onSampleChosen}
          onLoadDemo={onLoadDemoProject}
        />
      )}
      {dialog?.type === "templates" && (
        <TemplateManager
          onClose={() => setDialog(null)}
          canApplyToCurrentGraph={activeSheet?.type === "Graph"}
          onApplyToCurrentGraph={applyTemplateToCurrentGraph}
        />
      )}
      {helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} />}
      {reportOpen && (
        <ReportDialog project={project} onClose={() => setReportOpen(false)} />
      )}
      <OnboardingTour ref={tourRef} />
    </div>
  );
}
