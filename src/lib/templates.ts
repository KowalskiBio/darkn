import {
  createDefaultGraphStyle,
  resolveGraphStyle,
  resolveYError,
} from "./graphs";
import {
  GRAPH_TYPE_LABELS,
  type GraphAnnotation,
  type GraphSpec,
  type GraphStyle,
  type GraphType,
} from "./model";

/** Namespaced so the library is independent of project documents. */
export const TEMPLATE_STORAGE_KEY = "darkn.templates.v1";

/**
 * A reusable graph recipe. It captures the graph type plus the full
 * presentation (style and annotations) but deliberately not the data/column
 * bindings or the graph title, which belong to the target graph.
 */
export interface GraphTemplate {
  id: string;
  name: string;
  createdAt: string;
  graphType: GraphType;
  style: GraphStyle;
  annotations: GraphAnnotation[];
}

export interface ImportTemplatesResult {
  /** Number of valid entries read from the imported payload. */
  imported: number;
  /** Number of templates in the library after the merge. */
  total: number;
}

const GRAPH_TYPE_IDS = new Set<string>(Object.keys(GRAPH_TYPE_LABELS));
const ANNOTATION_KINDS = new Set(["text", "line", "arrow", "rect"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneValue<T>(value: T): T {
  if (value === undefined) {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Recursive merge used for style objects. Plain objects merge key-by-key;
 * arrays and primitives from the override replace the base value. The
 * template always wins on conflicts.
 */
function deepMerge(base: unknown, override: unknown): unknown {
  if (Array.isArray(override)) {
    return cloneValue(override);
  }
  if (isRecord(override)) {
    const result: Record<string, unknown> = isRecord(base)
      ? { ...base }
      : {};
    for (const [key, value] of Object.entries(override)) {
      result[key] =
        key in result ? deepMerge(result[key], value) : cloneValue(value);
    }
    return result;
  }
  return cloneValue(override);
}

function storage(): Storage | null {
  try {
    const candidate = (
      globalThis as typeof globalThis & { localStorage?: Storage }
    ).localStorage;
    return candidate ?? null;
  } catch {
    // Access can throw in locked-down webviews / opaque origins.
    return null;
  }
}

// Fallback for environments without localStorage (private webviews, tests).
let memoryTemplates: GraphTemplate[] = [];

function newTemplateId(): string {
  try {
    if (
      typeof crypto !== "undefined" &&
      typeof crypto.randomUUID === "function"
    ) {
      return crypto.randomUUID();
    }
  } catch {
    // Fall through to the deterministic-enough local id.
  }
  return `template-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

function normalizeAnnotations(value: unknown): GraphAnnotation[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const annotations: GraphAnnotation[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const kind = entry.kind;
    if (
      typeof kind !== "string" ||
      !ANNOTATION_KINDS.has(kind) ||
      typeof entry.x !== "number" ||
      !Number.isFinite(entry.x) ||
      typeof entry.y !== "number" ||
      !Number.isFinite(entry.y)
    ) {
      continue;
    }
    annotations.push(cloneValue(entry) as unknown as GraphAnnotation);
  }
  return annotations;
}

function normalizeStyle(value: unknown): GraphStyle {
  const defaults = createDefaultGraphStyle();
  if (!isRecord(value)) {
    return defaults;
  }
  return deepMerge(defaults, value) as GraphStyle;
}

function normalizeTemplate(value: unknown): GraphTemplate | null {
  if (!isRecord(value)) {
    return null;
  }
  const id =
    typeof value.id === "string" && value.id.trim() !== "" ? value.id : null;
  const name = typeof value.name === "string" ? value.name : null;
  const graphType =
    typeof value.graphType === "string" && GRAPH_TYPE_IDS.has(value.graphType)
      ? (value.graphType as GraphType)
      : null;
  if (id === null || name === null || graphType === null) {
    return null;
  }
  return {
    id,
    name,
    createdAt:
      typeof value.createdAt === "string"
        ? value.createdAt
        : new Date(0).toISOString(),
    graphType,
    style: normalizeStyle(value.style),
    annotations: normalizeAnnotations(value.annotations),
  };
}

function readTemplates(): GraphTemplate[] {
  const store = storage();
  if (store === null) {
    return cloneValue(memoryTemplates);
  }
  try {
    const raw = store.getItem(TEMPLATE_STORAGE_KEY);
    if (raw === null) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .map((entry) => normalizeTemplate(entry))
      .filter((entry): entry is GraphTemplate => entry !== null);
  } catch {
    return [];
  }
}

function writeTemplates(templates: GraphTemplate[]): void {
  memoryTemplates = cloneValue(templates);
  const store = storage();
  if (store === null) {
    return;
  }
  try {
    store.setItem(TEMPLATE_STORAGE_KEY, JSON.stringify(templates));
  } catch {
    // Quota / privacy errors must not break graph editing.
  }
}

function uniqueName(base: string, used: ReadonlySet<string>): string {
  if (!used.has(base)) {
    return base;
  }
  let suffix = 2;
  while (used.has(`${base} (${suffix})`)) {
    suffix += 1;
  }
  return `${base} (${suffix})`;
}

/**
 * Capture the presentation portion of a graph spec. The title block is
 * intentionally reset: a template must not overwrite the target graph's
 * title or subtitle.
 */
function captureStyle(spec: GraphSpec): GraphStyle {
  const style = resolveGraphStyle(spec);
  const yError = resolveYError(spec);
  if (yError !== "none") {
    style.yError = yError;
  }
  style.title = { ...createDefaultGraphStyle().title };
  return style;
}

/** All templates in library order (oldest saved first). */
export function listTemplates(): GraphTemplate[] {
  return readTemplates();
}

/**
 * Save the style/annotations of `spec` as a new template. Data bindings,
 * linked results, survival payloads, and title are not stored.
 */
export function saveTemplate(
  name: string,
  spec: GraphSpec,
): GraphTemplate {
  const trimmed = name.trim();
  const template: GraphTemplate = {
    id: newTemplateId(),
    name: trimmed === "" ? "Untitled template" : trimmed,
    createdAt: new Date().toISOString(),
    graphType: spec.graphType,
    style: captureStyle(spec),
    annotations: normalizeAnnotations(spec.annotations),
  };
  const templates = readTemplates();
  templates.push(template);
  writeTemplates(templates);
  return cloneValue(template);
}

export function deleteTemplate(id: string): void {
  writeTemplates(readTemplates().filter((template) => template.id !== id));
}

/**
 * Apply a template to a graph spec. Data/column bindings (and the linked
 * result / survival payload) always come from the target spec; the graph
 * type, style, and annotations come from the template. Style objects are
 * deep-merged so partial imported templates still work, and the target's
 * title block is preserved.
 */
export function applyTemplate(
  spec: GraphSpec,
  template: GraphTemplate,
): GraphSpec {
  const targetStyle = resolveGraphStyle(spec);
  const templateStyle = normalizeStyle(template.style);
  const mergedStyle = deepMerge(targetStyle, templateStyle) as GraphStyle;
  // Title is graph content, not template presentation.
  mergedStyle.title = { ...targetStyle.title };
  const templateAnnotations = Array.isArray(template.annotations)
    ? template.annotations
    : [];

  const next: GraphSpec = {
    ...spec,
    graphType: GRAPH_TYPE_IDS.has(template.graphType)
      ? template.graphType
      : spec.graphType,
    style: mergedStyle,
    // The template's annotation array is the override half of the merge;
    // deepMerge replaces arrays as a unit rather than merging by index.
    annotations: deepMerge(
      spec.annotations ?? [],
      templateAnnotations,
    ) as GraphAnnotation[],
  };

  // GraphSpec.yError and its style mirror must stay in sync. A template that
  // does not mention the option clears the target's direct override.
  const templateYError = templateStyle.yError;
  if (
    templateYError === "none" ||
    templateYError === "sd" ||
    templateYError === "sem" ||
    templateYError === "ci95"
  ) {
    next.yError = templateYError;
  } else {
    delete next.yError;
  }

  const resolved = resolveGraphStyle(next);
  resolved.title = { ...targetStyle.title };
  next.style = resolved;
  return next;
}

/** Serialize the library for download / clipboard sharing. */
export function exportTemplates(): string {
  return JSON.stringify(listTemplates(), null, 2);
}

/**
 * Merge a JSON payload into the library. Entries are matched by id (later
 * entries replace earlier ones). Name collisions are made unique with a
 * " (2)", " (3)", … suffix so imports never silently overwrite a template.
 */
export function importTemplates(json: string): ImportTemplatesResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { imported: 0, total: readTemplates().length };
  }

  const entries = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.templates)
      ? parsed.templates
      : [];
  const library = readTemplates();
  const byId = new Map(library.map((template) => [template.id, template]));
  const usedNames = new Set(library.map((template) => template.name));
  let imported = 0;

  for (const entry of entries) {
    const normalized = normalizeTemplate(entry);
    if (normalized === null) {
      continue;
    }
    const existing = byId.get(normalized.id);
    if (existing !== undefined) {
      usedNames.delete(existing.name);
    }
    const name = usedNames.has(normalized.name)
      ? uniqueName(normalized.name, usedNames)
      : normalized.name;
    byId.set(normalized.id, { ...normalized, name });
    usedNames.add(name);
    imported += 1;
  }

  const next = Array.from(byId.values());
  writeTemplates(next);
  return { imported, total: next.length };
}

/** Exposed for tests and for callers that need to inspect merge behavior. */
export const __templateInternals = {
  captureStyle,
  deepMerge,
  normalizeTemplate,
};