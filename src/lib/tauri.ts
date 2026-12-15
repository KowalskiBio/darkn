import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Project } from "./model";
import {
  isRecord,
  parseProject,
  serializeProject,
  type WireProject,
} from "./persistence";

export type {
  AnalysisSpec,
  Cell,
  Column,
  ColumnKind,
  GraphSpec,
  GraphType,
  Project,
  Sheet,
  SheetData,
  SheetGraph,
  SheetResults,
  TableKind,
} from "./model";

/**
 * Runtime detection: inside the Tauri desktop shell we use the IPC bridge;
 * in a plain browser we talk to the standalone `darkn-server` over HTTP
 * (same JSON shapes, so only the transport differs).
 */
function detectTauri(): boolean {
  try {
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      return true;
    }
    return isTauri();
  } catch {
    return false;
  }
}

const IN_TAURI = detectTauri();

/** True inside the Tauri desktop shell; false in browser/server mode. */
export function isTauriRuntime(): boolean {
  return IN_TAURI;
}

/** One saved project as reported by `GET /api/projects` in server mode. */
export interface ServerProjectInfo {
  name: string;
  modifiedMs: number;
  sizeBytes: number;
}

/** Liveness check; resolves to "pong". */
export async function ping(): Promise<string> {
  if (IN_TAURI) {
    return invoke<string>("ping");
  }
  const response = await fetch("/api/ping");
  const text = await response.text();
  if (!response.ok) {
    throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
  }
  return text;
}

function unwrapEnvelope(value: unknown): unknown {
  // Current Rust code returns the `result` payload directly. Accept the full
  // {ok, result|error} envelope as well so a bridge change cannot break us.
  if (isRecord(value) && typeof value.ok === "boolean") {
    if (value.ok === false) {
      const message =
        typeof value.error === "string" ? value.error : "R call failed";
      throw new Error(message);
    }
    if ("result" in value) {
      return value.result ?? null;
    }
  }
  return value;
}

async function requestJson(
  url: string,
  init?: RequestInit,
): Promise<{ response: Response; text: string; payload: unknown }> {
  const response = await fetch(url, init);
  const text = await response.text();
  let payload: unknown;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = text;
    }
  }
  return { response, text, payload };
}

function httpError(response: Response, text: string): Error {
  return new Error(text || `HTTP ${response.status} ${response.statusText}`);
}

/** POST /api/<command> with a JSON body; parse the {ok, result|error} envelope. */
async function postCommand<T>(
  command: string,
  body: Record<string, unknown>,
): Promise<T> {
  const { response, text, payload } = await requestJson(`/api/${command}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (isRecord(payload) && typeof payload.ok === "boolean") {
    return unwrapEnvelope(payload) as T;
  }
  if (!response.ok) {
    throw httpError(response, text);
  }
  return payload as T;
}

/** POST variant that returns the raw payload (for responses like {ok, path}). */
async function postCommandRaw<T>(
  command: string,
  body: Record<string, unknown>,
): Promise<T> {
  const { response, text, payload } = await requestJson(`/api/${command}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (isRecord(payload) && payload.ok === false) {
    throw new Error(
      typeof payload.error === "string" ? payload.error : "Request failed",
    );
  }
  if (!response.ok) {
    throw httpError(response, text);
  }
  return payload as T;
}

/** GET /api/<command>; parse the {ok, result|error} envelope. */
async function getCommand<T>(command: string): Promise<T> {
  const { response, text, payload } = await requestJson(`/api/${command}`);
  if (isRecord(payload) && typeof payload.ok === "boolean") {
    return unwrapEnvelope(payload) as T;
  }
  if (!response.ok) {
    throw httpError(response, text);
  }
  return payload as T;
}

/** Call a method on the long-lived R process. */
export async function rInvoke<T = unknown>(
  method: string,
  params: unknown,
): Promise<T> {
  if (IN_TAURI) {
    const value = await invoke<unknown>("r_invoke", { method, params });
    return unwrapEnvelope(value) as T;
  }
  return postCommand<T>("r_invoke", { method, params });
}

/**
 * Save a project. Desktop mode writes to `path`; browser mode sends only the
 * document and returns the server-side file name (or null if the server did
 * not report one).
 */
export async function saveProject(
  path: string | null,
  project: Project,
): Promise<string | null> {
  const wire: WireProject = serializeProject(project);
  if (IN_TAURI) {
    if (path === null) {
      throw new Error("A file path is required to save in desktop mode.");
    }
    await invoke<void>("save_project", { path, project: wire });
    return path;
  }
  const payload = await postCommandRaw<unknown>("save_project", {
    project: wire,
  });
  return isRecord(payload) && typeof payload.path === "string"
    ? payload.path
    : null;
}

export async function loadProject(pathOrName: string): Promise<Project> {
  if (IN_TAURI) {
    const value = await invoke<unknown>("load_project", { path: pathOrName });
    return parseProject(value);
  }
  const value = await postCommand<unknown>("load_project", {
    name: pathOrName,
  });
  return parseProject(value);
}

/** List projects stored by the server (browser mode only). */
export async function listProjects(): Promise<ServerProjectInfo[]> {
  if (IN_TAURI) {
    return [];
  }
  const value = await getCommand<unknown>("projects");
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.name !== "string") {
      return [];
    }
    return [
      {
        name: entry.name,
        modifiedMs:
          typeof entry.modifiedMs === "number" ? entry.modifiedMs : 0,
        sizeBytes: typeof entry.sizeBytes === "number" ? entry.sizeBytes : 0,
      },
    ];
  });
}

export async function createProject(name: string): Promise<Project> {
  if (IN_TAURI) {
    const value = await invoke<unknown>("create_project", { name });
    return parseProject(value);
  }
  const value = await postCommand<unknown>("create_project", { name });
  return parseProject(value);
}

/** Human-readable message for anything thrown by invoke/R. */
export function errorMessage(error: unknown): string {
  let raw: string;
  if (error instanceof Error) {
    raw = error.message;
  } else if (typeof error === "string") {
    raw = error;
  } else if (isRecord(error) && typeof error.message === "string") {
    raw = error.message;
  } else {
    try {
      const serialized: string | undefined = JSON.stringify(error);
      raw = serialized === undefined ? String(error) : serialized;
    } catch {
      raw = String(error);
    }
  }
  return raw.replace(/^R error:\s*/i, "").trim() || "Unknown error";
}
