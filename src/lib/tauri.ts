import { invoke } from "@tauri-apps/api/core";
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

/** Liveness check; resolves to "pong". */
export function ping(): Promise<string> {
  return invoke<string>("ping");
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

/** Call a method on the long-lived R process. */
export async function rInvoke<T = unknown>(
  method: string,
  params: unknown,
): Promise<T> {
  const value = await invoke<unknown>("r_invoke", { method, params });
  return unwrapEnvelope(value) as T;
}

export async function saveProject(
  path: string,
  project: Project,
): Promise<void> {
  const wire: WireProject = serializeProject(project);
  await invoke<void>("save_project", { path, project: wire });
}

export async function loadProject(path: string): Promise<Project> {
  const value = await invoke<unknown>("load_project", { path });
  return parseProject(value);
}

export async function createProject(name: string): Promise<Project> {
  const value = await invoke<unknown>("create_project", { name });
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