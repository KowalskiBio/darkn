import {
  DEFAULT_OPTIONS,
  buildAnalysisRequest,
  buildChainedAnalysisRequest,
  isChainableMethod,
  methodById,
  numericArrayFields,
  type AnalysisOptions,
  type AnalysisRequest,
  type AnalysisSelection,
  type ChainedAnalysisSelection,
  type NlregModel,
  type PAdjSetting,
} from "../lib/analysis";
import {
  numericValues,
  type AnalysisOptionsSnapshot,
  type AnalysisSelectionSnapshot,
  type AnalysisSourceSnapshot,
  type Column,
  type Project,
  type SheetData,
  type SheetResults,
} from "../lib/model";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/* ----------------------------------------------------------------------- */
/* Results-sheet chaining bindings                                          */
/* ----------------------------------------------------------------------- */

/**
 * Opaque, versioned marker stored in the unused `group` selection slot of a
 * chained result's source snapshot (the same technique
 * `analysisSourceFor()` uses for weighted/polynomial state). It records which
 * sibling Results sheet the arrays came from and which output paths filled
 * each role, so a chained result can be re-derived from the parent's *current*
 * output when the underlying data changes.
 *
 * The v1 snapshot schema is not widened: `normalizeAnalysisSource` keeps
 * `group` and the role paths are carried by the binding itself, so the marker
 * survives a save/load round-trip unchanged.
 */
const CHAIN_SOURCE_PREFIX = "darkn-chain-v1:";

export interface ChainBinding {
  /** Sheet id of the Results sheet the arrays were chained from. */
  parentId: string;
  /** `ResultArrayField.path` per declared role, in role order. */
  paths: string[];
}

export function encodeChainBinding(binding: ChainBinding): string {
  return `${CHAIN_SOURCE_PREFIX}${JSON.stringify({
    parentId: binding.parentId,
    paths: [...binding.paths],
  })}`;
}

export function decodeChainBinding(
  source: AnalysisSourceSnapshot | null | undefined,
): ChainBinding | null {
  const raw = source?.selection.group;
  if (typeof raw !== "string" || !raw.startsWith(CHAIN_SOURCE_PREFIX)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw.slice(CHAIN_SOURCE_PREFIX.length));
    if (!isRecord(parsed)) {
      return null;
    }
    const parentId = parsed.parentId;
    const paths = parsed.paths;
    if (
      typeof parentId !== "string" ||
      parentId === "" ||
      !Array.isArray(paths) ||
      paths.length === 0 ||
      paths.some((path) => typeof path !== "string" || path === "")
    ) {
      return null;
    }
    return { parentId, paths: paths as string[] };
  } catch {
    return null;
  }
}

/** True when the result's source snapshot binds it to another Results sheet. */
export function isChainSource(
  source: AnalysisSourceSnapshot | null | undefined,
): boolean {
  return decodeChainBinding(source) !== null;
}

/** Sheet id of the Results sheet this result was chained from, if any. */
export function chainParentId(sheet: SheetResults): string | null {
  return decodeChainBinding(sheet.analysis.source)?.parentId ?? null;
}

/** Surviving results whose chain source is the given parent sheet. */
export function chainedChildrenOf(
  sheets: readonly SheetResults[],
  parentId: string,
): SheetResults[] {
  const cycles = chainCycleIds(sheets);
  return sheets.filter(
    (sheet) =>
      chainParentId(sheet) === parentId && !cycles.has(sheet.id),
  );
}

/**
 * Sheet ids that sit on a cycle of chain-parent links. Normal documents are
 * acyclic by construction (a chain's parent sheet must exist when the chain
 * is created), but hand-crafted project files could link two results into a
 * loop; auto-refreshing such a loop would never terminate.
 */
export function chainCycleIds(sheets: readonly SheetResults[]): Set<string> {
  const cycles = new Set<string>();
  for (const start of sheets) {
    // Walk the parent links while remembering the traversal order. When a
    // link points back into the current path, only the path segment from the
    // re-entry point onward is the cycle; nodes leading into it are not.
    const path: string[] = [start.id];
    let current = chainParentId(start);
    while (current !== null && !cycles.has(current)) {
      const entry = path.indexOf(current);
      if (entry !== -1) {
        for (const id of path.slice(entry)) {
          cycles.add(id);
        }
        break;
      }
      path.push(current);
      const parent = sheets.find((sheet) => sheet.id === current);
      current = parent === undefined ? null : chainParentId(parent);
    }
  }
  return cycles;
}

function chainSelectionFromPaths(
  paths: readonly string[],
): ChainedAnalysisSelection {
  return {
    primary: paths[0] ?? null,
    secondary: paths[1] ?? null,
    tertiary: paths[2] ?? null,
  };
}

function chainSourceSnapshot(
  binding: ChainBinding,
  options: AnalysisOptions,
  table: SheetData,
): AnalysisSourceSnapshot {
  return {
    selection: {
      primary: null,
      secondary: null,
      tertiary: null,
      many: [],
      time: null,
      status: null,
      group: encodeChainBinding(binding),
      subject: null,
    },
    options: options as unknown as AnalysisOptionsSnapshot,
    dataHash: dataSheetHash(table),
  };
}

/**
 * Ordered distinct path combinations of the given length. Order matters:
 * chained roles are positional, and the builder rejects repeated paths.
 */
function pathCombinations(paths: string[], length: number): string[][] {
  if (length <= 0 || paths.length < length) {
    return [];
  }
  let combos: string[][] = [[]];
  for (let size = 0; size < length; size += 1) {
    const next: string[][] = [];
    for (const prefix of combos) {
      for (const path of paths) {
        if (!prefix.includes(path)) {
          next.push([...prefix, path]);
        }
      }
    }
    combos = next;
  }
  return combos;
}

/** Safety cap so a pathological output cannot stall creation/refresh. */
const MAX_CHAIN_CANDIDATES = 20000;

/**
 * Recover the chain binding of a Results-sheet-sourced analysis by replaying
 * `buildChainedAnalysisRequest` against every sibling Results sheet until the
 * stored params are reproduced exactly.
 *
 * This runs at creation time (the parent's output is unchanged, so the match
 * is exact) and as a fallback for chained documents written before bindings
 * were persisted.
 */
export function inferChainSource(
  sheet: SheetResults,
  siblings: readonly SheetResults[],
  table: SheetData,
): AnalysisSourceSnapshot | null {
  const def = definitionForResultsMethod(sheet.analysis.method);
  if (def === undefined || !isChainableMethod(def.id)) {
    return null;
  }
  const roles = def.chainable?.roles;
  if (roles === undefined || roles.length === 0) {
    return null;
  }
  const options = optionsFromParams(sheet.analysis.params);
  for (const parent of siblings) {
    if (parent.id === sheet.id || parent.type !== "Results") {
      continue;
    }
    const paths = numericArrayFields(parent.output).map((field) => field.path);
    let budget = MAX_CHAIN_CANDIDATES;
    for (const combo of pathCombinations(paths, roles.length)) {
      if (budget <= 0) {
        break;
      }
      budget -= 1;
      try {
        const request = buildChainedAnalysisRequest(
          def,
          parent,
          chainSelectionFromPaths(combo),
          options,
        );
        if (deepEqual(request.params, sheet.analysis.params)) {
          return chainSourceSnapshot(
            { parentId: parent.id, paths: combo },
            options,
            table,
          );
        }
      } catch {
        // Role combination not valid for this method; try the next one.
      }
    }
  }
  return null;
}

/**
 * Sort stale results so a chained result is always enqueued *after* the
 * Results sheet it was chained from. The serial recompute queue then applies
 * the parent's fresh output before the child re-derives from it, which keeps
 * a whole chain to exactly one run per result per data edit. Unresolvable
 * parents and cycles fall back to the original sheet order.
 */
export function orderResultsByChainDependencies(
  sheets: readonly SheetResults[],
): SheetResults[] {
  const index = new Map<string, number>();
  sheets.forEach((sheet, position) => index.set(sheet.id, position));
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const sheet of sheets) {
    inDegree.set(sheet.id, 0);
  }
  for (const sheet of sheets) {
    const parentId = chainParentId(sheet);
    if (parentId === null || !index.has(parentId) || parentId === sheet.id) {
      continue;
    }
    inDegree.set(sheet.id, (inDegree.get(sheet.id) ?? 0) + 1);
    const list = children.get(parentId) ?? [];
    list.push(sheet.id);
    children.set(parentId, list);
  }
  const ordered: SheetResults[] = [];
  const remaining = [...sheets];
  while (remaining.length > 0) {
    const position = remaining.findIndex(
      (sheet) => (inDegree.get(sheet.id) ?? 0) === 0,
    );
    if (position === -1) {
      // Cycle: keep the remaining sheets in their original order.
      ordered.push(...remaining);
      break;
    }
    const [sheet] = remaining.splice(position, 1);
    ordered.push(sheet);
    for (const childId of children.get(sheet.id) ?? []) {
      inDegree.set(childId, Math.max(0, (inDegree.get(childId) ?? 1) - 1));
    }
  }
  return ordered;
}

/**
 * Stable fingerprint of a Data sheet. It is stored with refreshed results so
 * an autosave written between a data edit and its recompute can be detected
 * as stale after a crash/restart.
 */
export function dataSheetHash(table: SheetData): string {
  // JSON includes every column's materialized `values` and, for live-linked
  // derived columns, the `derivedFrom` source/transform metadata. Both are
  // therefore part of the refresh lineage fingerprint.
  const text = JSON.stringify(table);
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((entry, index) => deepEqual(entry, b[index]));
  }
  if (isRecord(a) && isRecord(b)) {
    const aKeys = Object.keys(a).sort();
    const bKeys = Object.keys(b).sort();
    if (!deepEqual(aKeys, bKeys)) {
      return false;
    }
    return aKeys.every((key) => deepEqual(a[key], b[key]));
  }
  return false;
}

/**
 * Sentinel stored in `AnalysisSourceSnapshot.dataHash` when a result is known
 * to be stale but has no trustworthy prior hash. Real `dataSheetHash` values
 * are 16 hex characters, so this can never collide with one.
 *
 * It is used when a column rename changes the title-derived labels embedded
 * in stored params/output: the result must be recomputed before it can be
 * presented as fresh, including after a save/reload.
 */
export const STALE_SOURCE_HASH = "stale-source";

/**
 * Drop the `name` member of `{ name, values }` records. Request builders embed
 * column titles there (ANOVA groups, t-test matrices, PCA columns, ...), so
 * after a rename the stored params still carry the old titles while a replay
 * against the current table carries the new ones. Comparing the remaining
 * structure lets lineage recovery re-bind by column id/values instead of
 * silently losing the result's source.
 */
function withoutColumnTitles(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutColumnTitles);
  }
  if (!isRecord(value)) {
    return value;
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      key === "name" &&
      typeof entry === "string" &&
      Array.isArray(value.values)
    ) {
      continue;
    }
    result[key] = withoutColumnTitles(entry);
  }
  return result;
}

/** True when two request params differ only in column-title `name` fields. */
function paramsMatchIgnoringColumnTitles(
  a: unknown,
  b: unknown,
): boolean {
  return deepEqual(withoutColumnTitles(a), withoutColumnTitles(b));
}

/**
 * Persist the stale state of Results sheets that depend on a Data table whose
 * column/table title is being renamed.
 *
 * Runtime staleness already comes from the Data-sheet JSON diff in
 * `changedDataSheetIds`, but a result whose source snapshot has no `dataHash`
 * would be treated as fresh by `withInferredSources` after a save/reload. The
 * sentinel hash preserves the rename-induced staleness across persistence.
 * Results that already carry a hash need no change: the rename alters the
 * table hash, so the existing mismatch remains (and an undo restores the
 * exact prior freshness).
 */
export function markRenameStaleResults(
  project: Project,
  tableId: string,
): Project {
  let changed = false;
  const sheets = project.sheets.map((sheet) => {
    if (
      sheet.type !== "Results" ||
      sheet.analysis.tableId !== tableId ||
      sheet.analysis.source == null ||
      sheet.analysis.source.dataHash !== undefined
    ) {
      return sheet;
    }
    changed = true;
    return {
      ...sheet,
      analysis: {
        ...sheet.analysis,
        source: {
          ...sheet.analysis.source,
          dataHash: STALE_SOURCE_HASH,
        },
      },
    };
  });
  return changed ? { ...project, sheets } : project;
}

function numberOption(
  params: Record<string, unknown>,
  key: string,
  fallback: number,
): number {
  const value = params[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nlregModel(value: unknown): NlregModel | undefined {
  return value === "fourPL" ||
    value === "exponentialDecay" ||
    value === "oneSiteBinding" ||
    value === "quadratic" ||
    value === "gaussian" ||
    value === "twoPhaseDecay" ||
    value === "twoSiteBinding" ||
    value === "allostericSigmoid" ||
    value === "custom"
    ? value
    : undefined;
}

function errorRatioOption(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function expectedTypeOption(
  value: unknown,
): AnalysisOptions["expectedType"] | undefined {
  return value === "auto" ||
    value === "counts" ||
    value === "probabilities"
    ? value
    : undefined;
}

function customStartsOption(
  value: unknown,
): Record<string, number> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const starts: Record<string, number> = {};
  for (const [name, raw] of Object.entries(value)) {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      starts[name] = raw;
    }
  }
  return Object.keys(starts).length > 0 ? starts : undefined;
}

function customEquationOption(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function legacyNlregModel(
  value: NlregModel | undefined,
): AnalysisOptions["nlregModel"] {
  return value === "fourPL" ||
    value === "exponentialDecay" ||
    value === "oneSiteBinding"
    ? value
    : DEFAULT_OPTIONS.nlregModel;
}

function pAdjSetting(value: unknown): PAdjSetting | undefined {
  return value === "tukey" ||
    value === "bh" ||
    value === "holm" ||
    value === "bonferroni" ||
    value === "none" ||
    value === "default"
    ? value
    : undefined;
}

function optionsFromParams(params: unknown): AnalysisOptions {
  const record = isRecord(params) ? params : {};
  const model = nlregModel(record.model);
  const customEquation = customEquationOption(record.equation);
  const customStarts = customStartsOption(record.starts);
  const isCustomFit = customEquation !== undefined;
  const q =
    typeof record.q === "number" && Number.isFinite(record.q)
      ? record.q
      : undefined;
  const errorRatio = errorRatioOption(record.errorRatio);
  const expectedType = expectedTypeOption(record.expectedType);
  return {
    ciWidth: numberOption(record, "ciWidth", DEFAULT_OPTIONS.ciWidth),
    welch:
      typeof record.welch === "boolean" ? record.welch : DEFAULT_OPTIONS.welch,
    tails: numberOption(record, "tails", DEFAULT_OPTIONS.tails),
    mu: numberOption(record, "mu", DEFAULT_OPTIONS.mu),
    correlationMethod:
      record.method === "spearman" || record.method === "pearson"
        ? record.method
        : DEFAULT_OPTIONS.correlationMethod,
    nlregModel: legacyNlregModel(model),
    ...(model !== undefined || isCustomFit
      ? { nlregModelExtended: isCustomFit ? ("custom" as const) : model }
      : {}),
    pAdj: pAdjSetting(record.pAdj) ?? DEFAULT_OPTIONS.pAdj,
    exact: record.exact === true,
    // Rout's request builder only emits q when it is a finite number. Keep it
    // absent for older documents instead of injecting a new parameter.
    q,
    interaction: record.interaction === true,
    ...(errorRatio !== undefined ? { errorRatio } : {}),
    ...(expectedType !== undefined ? { expectedType } : {}),
    ...(isCustomFit ? { customEquation } : {}),
    ...(customStarts !== undefined ? { customStarts } : {}),
  };
}

function selectionWith(
  partial: Partial<AnalysisSelectionSnapshot>,
): AnalysisSelection {
  return {
    primary: partial.primary ?? null,
    secondary: partial.secondary ?? null,
    tertiary: partial.tertiary ?? null,
    many: partial.many ?? [],
    time: partial.time ?? null,
    status: partial.status ?? null,
    group: partial.group ?? null,
    subject: partial.subject ?? null,
  };
}

function alignedNumbers(
  column: Column,
  length: number,
): (number | null)[] {
  return Array.from({ length }, (_, index) => {
    const value = column.values[index];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  });
}

function groupMatches(table: SheetData, group: unknown): Column[] {
  if (!isRecord(group) || typeof group.name !== "string") {
    return [];
  }
  const values = group.values;
  if (!Array.isArray(values)) {
    return [];
  }
  const matches = table.columns.filter((column) => {
    return (
      deepEqual(numericValues(column), values) ||
      deepEqual(alignedNumbers(column, values.length), values)
    );
  });
  if (matches.length <= 1) {
    return matches;
  }
  // Duplicate values are common (e.g. two groups sharing a column copy);
  // the embedded group title disambiguates.
  const named = matches.filter((column) => column.title === group.name);
  return named.length > 0 ? named : matches;
}

function derivedMany(
  table: SheetData,
  params: Record<string, unknown>,
): string[] | null {
  for (const key of ["groups", "columns"] as const) {
    const entries = params[key];
    if (!Array.isArray(entries)) {
      continue;
    }
    const ids: string[] = [];
    for (const entry of entries) {
      const match = groupMatches(table, entry)[0];
      if (match === undefined) {
        ids.length = 0;
        break;
      }
      ids.push(match.id);
    }
    if (ids.length > 0) {
      return ids;
    }
  }
  return null;
}

function tableColumnsMatchingAligned(
  table: SheetData,
  expected: unknown[],
): string[] {
  return table.columns
    .filter((column) =>
      deepEqual(alignedNumbers(column, expected.length), expected),
    )
    .map((column) => column.id);
}

function derivedCovariates(
  table: SheetData,
  params: Record<string, unknown>,
): string[] {
  const matrix = params.covariates;
  if (!Array.isArray(matrix) || matrix.length === 0) {
    return [];
  }
  const rows = matrix.filter(Array.isArray);
  if (rows.length !== matrix.length) {
    return [];
  }
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const ids: string[] = [];
  for (let columnIndex = 0; columnIndex < width; columnIndex += 1) {
    const expected = rows.map((row) => row[columnIndex] ?? null);
    const matches = tableColumnsMatchingAligned(table, expected);
    if (matches.length === 0) {
      return [];
    }
    ids.push(matches[0] as string);
  }
  return ids;
}

function candidateSelections(
  sheet: SheetResults,
  table: SheetData,
): AnalysisSelection[] {
  const def = definitionForResultsMethod(sheet.analysis.method);
  if (def === undefined) {
    return [];
  }
  const ids = table.columns.map((column) => column.id);
  const params = isRecord(sheet.analysis.params) ? sheet.analysis.params : {};
  const candidates: AnalysisSelection[] = [];
  const seen = new Set<string>();
  const add = (partial: Partial<AnalysisSelectionSnapshot>) => {
    const selection = selectionWith(partial);
    const key = JSON.stringify(selection);
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(selection);
    }
  };

  switch (def.mode) {
    case "one":
      for (const id of ids) {
        add({ primary: id });
      }
      break;
    case "two":
      for (const primary of ids) {
        // routOutlier allows X to be omitted.
        add({ primary, secondary: null });
        for (const secondary of ids) {
          add({ primary, secondary });
        }
      }
      break;
    case "three": {
      // mixedModel stores the subject role in `subject`; ancova allows the
      // group column to be omitted. Everything else requires all three
      // columns, so the null-tertiary candidate is skipped for them.
      const mixedModel = def.id === "mixedModel";
      const optionalTertiary = def.id === "ancova";
      for (const primary of ids) {
        for (const secondary of ids) {
          if (mixedModel) {
            for (const subject of ids) {
              add({ primary, secondary, subject });
            }
            continue;
          }
          if (optionalTertiary) {
            add({ primary, secondary, tertiary: null });
          }
          for (const tertiary of ids) {
            add({ primary, secondary, tertiary });
          }
        }
      }
      break;
    }
    case "many": {
      const fromParams = derivedMany(table, params);
      if (fromParams !== null && fromParams.length >= 2) {
        add({ many: fromParams });
      }
      const yIds = table.columns
        .filter((column) => column.kind === "y")
        .map((column) => column.id);
      if (yIds.length >= 2) {
        add({ many: yIds });
      }
      if (ids.length >= 2) {
        add({ many: ids });
      }
      break;
    }
    case "repeated": {
      const fromParams = derivedMany(table, params);
      const manyOptions =
        fromParams !== null && fromParams.length >= 2 ? [fromParams] : [];
      const yIds = table.columns
        .filter((column) => column.kind === "y")
        .map((column) => column.id);
      if (yIds.length >= 2) {
        manyOptions.push(yIds);
      }
      for (const many of manyOptions) {
        for (const subject of [null, ...ids]) {
          add({ many, subject });
        }
      }
      break;
    }
    case "survival": {
      const covariates = derivedCovariates(table, params);
      for (const time of ids) {
        for (const status of ids) {
          add({ time, status, group: null, many: covariates });
          for (const group of ids) {
            add({ time, status, group, many: covariates });
          }
        }
      }
      break;
    }
  }
  return candidates;
}

/**
 * Recover the column selection and options that produced a Results sheet.
 *
 * AnalysisDialog stores R-ready values, so the binding is inferred by
 * replaying the request builder against the current table and comparing the
 * generated params to the stored ones. This is exact at creation time and
 * also covers project files written before bindings were persisted.
 */
function definitionForResultsMethod(methodId: string) {
  // customFit is an execution method selected from nonlinear regression; it
  // shares nlreg's column roles and source binding.
  return methodById(methodId === "customFit" ? "nlreg" : methodId);
}

export function inferAnalysisSource(
  sheet: SheetResults,
  table: SheetData,
): AnalysisSourceSnapshot | null {
  const def = definitionForResultsMethod(sheet.analysis.method);
  if (def === undefined || table.columns.length === 0) {
    return null;
  }
  const options = optionsFromParams(sheet.analysis.params);
  const currentHash = dataSheetHash(table);
  for (const selection of candidateSelections(sheet, table)) {
    try {
      const request = buildAnalysisRequest(def, table, selection, options);
      const exact = deepEqual(request.params, sheet.analysis.params);
      if (
        !exact &&
        !paramsMatchIgnoringColumnTitles(
          request.params,
          sheet.analysis.params,
        )
      ) {
        continue;
      }
      return {
        selection: {
          primary: selection.primary,
          secondary: selection.secondary,
          tertiary: selection.tertiary ?? null,
          many: [...selection.many],
          time: selection.time,
          status: selection.status,
          group: selection.group,
          subject: selection.subject ?? null,
        },
        // New nonlinear ids are persisted additively; the v1 snapshot
        // type only lists the original ids.
        options: { ...options } as AnalysisOptionsSnapshot,
        // An exact replay proves the stored output still describes the
        // current table. A title-only match means a column was renamed after
        // the result was produced: re-bind the ids, but keep the result
        // stale so its stored labels are refreshed before being trusted.
        dataHash: exact ? currentHash : STALE_SOURCE_HASH,
      };
    } catch {
      // Candidate did not satisfy the method's requirements; try the next.
    }
  }
  return null;
}

/** Attach inferred bindings to results that predate persisted lineage. */
export function withInferredSources(project: Project): Project {
  let changed = false;
  const siblings = project.sheets.filter(
    (sheet): sheet is SheetResults => sheet.type === "Results",
  );
  const sheets = project.sheets.map((sheet) => {
    if (sheet.type !== "Results") {
      return sheet;
    }
    const table = project.sheets.find(
      (candidate) =>
        candidate.id === sheet.analysis.tableId && candidate.type === "Data",
    );
    if (table === undefined || table.type !== "Data") {
      return sheet;
    }
    if (sheet.analysis.source != null) {
      if (sheet.analysis.source.dataHash !== undefined) {
        return sheet;
      }
      // Documents written before hashes existed are assumed to be fresh.
      changed = true;
      return {
        ...sheet,
        analysis: {
          ...sheet.analysis,
          source: {
            ...sheet.analysis.source,
            dataHash: dataSheetHash(table),
          },
        },
      };
    }
    const source =
      inferAnalysisSource(sheet, table) ??
      inferChainSource(sheet, siblings, table);
    if (source === null) {
      return sheet;
    }
    changed = true;
    return {
      ...sheet,
      analysis: { ...sheet.analysis, source },
    };
  });
  return changed ? { ...project, sheets } : project;
}

export interface RefreshRequest extends AnalysisRequest {
  source: AnalysisSourceSnapshot;
}

/** Build a fresh R request from the current source-table contents. */
export function buildRefreshRequest(
  sheet: SheetResults,
  table: SheetData,
  equations?: Parameters<typeof buildAnalysisRequest>[4],
  siblings?: readonly SheetResults[],
): RefreshRequest {
  const def = definitionForResultsMethod(sheet.analysis.method);
  if (def === undefined) {
    throw new Error(`Unknown analysis method “${sheet.analysis.method}”.`);
  }
  const storedSource = sheet.analysis.source;
  const binding = storedSource != null ? decodeChainBinding(storedSource) : null;
  if (binding !== null && storedSource != null) {
    // Chained results are bound to arrays inside another Results sheet, not
    // to Data-sheet columns. Re-derive the request from the parent's current
    // output so the chain re-snapshots when the underlying data changes.
    const source = storedSource;
    const parent = siblings?.find(
      (candidate) => candidate.id === binding.parentId,
    );
    if (parent === undefined) {
      throw new Error(
        "The results sheet this analysis was chained from no longer exists. Re-run the chain from the updated results.",
      );
    }
    if (def.chainable === undefined || !isChainableMethod(def.id)) {
      throw new Error(
        `This result was chained from another Results sheet, but “${def.label}” cannot be refreshed from one. Create the analysis again.`,
      );
    }
    const request = buildChainedAnalysisRequest(
      def,
      parent,
      chainSelectionFromPaths(binding.paths),
      source.options,
    );
    return {
      ...request,
      source: { ...source, dataHash: dataSheetHash(table) },
    };
  }
  let source = sheet.analysis.source ?? inferAnalysisSource(sheet, table) ?? null;
  if (source === null) {
    // Chained documents written before bindings were persisted: recover the
    // chain from the sibling outputs, then fall back to the column error.
    const chain =
      siblings !== undefined
        ? inferChainSource(sheet, siblings, table)
        : null;
    if (chain !== null) {
      const chainBinding = decodeChainBinding(chain);
      const parent =
        chainBinding === null
          ? undefined
          : siblings?.find(
              (candidate) => candidate.id === chainBinding.parentId,
            );
      if (chainBinding !== null && parent !== undefined) {
        const request = buildChainedAnalysisRequest(
          def,
          parent,
          chainSelectionFromPaths(chainBinding.paths),
          chain.options,
        );
        return {
          ...request,
          source: { ...chain, dataHash: dataSheetHash(table) },
        };
      }
    }
  }
  if (source === null) {
    throw new Error(
      "Could not determine which columns this analysis used. Create the analysis again from the source table.",
    );
  }
  const request = buildAnalysisRequest(
    def,
    table,
    source.selection,
    source.options,
    equations,
  );
  return {
    ...request,
    source: { ...source, dataHash: dataSheetHash(table) },
  };
}

function normalizeOptions(value: Record<string, unknown>): AnalysisOptions {
  const model = nlregModel(value.nlregModelExtended);
  const legacy = nlregModel(value.nlregModel);
  const customEquation = customEquationOption(value.customEquation);
  const customEquationId =
    typeof value.customEquationId === "string" &&
    value.customEquationId !== ""
      ? value.customEquationId
      : undefined;
  const customStarts = customStartsOption(value.customStarts);
  const q =
    typeof value.q === "number" && Number.isFinite(value.q)
      ? value.q
      : undefined;
  const errorRatio = errorRatioOption(value.errorRatio);
  const expectedType = expectedTypeOption(value.expectedType);
  return {
    ciWidth:
      typeof value.ciWidth === "number"
        ? value.ciWidth
        : DEFAULT_OPTIONS.ciWidth,
    welch:
      typeof value.welch === "boolean"
        ? value.welch
        : DEFAULT_OPTIONS.welch,
    tails:
      typeof value.tails === "number" ? value.tails : DEFAULT_OPTIONS.tails,
    mu: typeof value.mu === "number" ? value.mu : DEFAULT_OPTIONS.mu,
    correlationMethod:
      value.correlationMethod === "spearman" ||
      value.correlationMethod === "pearson"
        ? value.correlationMethod
        : DEFAULT_OPTIONS.correlationMethod,
    nlregModel: legacyNlregModel(model ?? legacy),
    ...(model !== undefined ? { nlregModelExtended: model } : {}),
    pAdj: pAdjSetting(value.pAdj) ?? DEFAULT_OPTIONS.pAdj,
    exact: value.exact === true,
    q,
    interaction: value.interaction === true,
    ...(errorRatio !== undefined ? { errorRatio } : {}),
    ...(expectedType !== undefined ? { expectedType } : {}),
    ...(customEquationId !== undefined ? { customEquationId } : {}),
    ...(customEquation !== undefined ? { customEquation } : {}),
    ...(customStarts !== undefined ? { customStarts } : {}),
  };
}

/** Convert persisted/loose source JSON into the strict snapshot shape. */
export function normalizeAnalysisSource(
  value: unknown,
): AnalysisSourceSnapshot | null {
  if (!isRecord(value)) {
    return null;
  }
  const selection = isRecord(value.selection) ? value.selection : null;
  const options = isRecord(value.options) ? value.options : null;
  if (selection === null || options === null) {
    return null;
  }
  const stringOrNull = (entry: unknown): string | null =>
    typeof entry === "string" ? entry : null;
  const many = Array.isArray(selection.many)
    ? selection.many.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  return {
    selection: {
      primary: stringOrNull(selection.primary),
      secondary: stringOrNull(selection.secondary),
      tertiary: stringOrNull(selection.tertiary),
      many,
      time: stringOrNull(selection.time),
      status: stringOrNull(selection.status),
      group: stringOrNull(selection.group),
      subject: stringOrNull(selection.subject),
    },
    // The old snapshot union does not list the newest nonlinear model ids.
    // Runtime values are validated by nlregModel() above.
    options: normalizeOptions(options) as unknown as AnalysisOptionsSnapshot,
    dataHash: typeof value.dataHash === "string" ? value.dataHash : undefined,
  };
}

// Keep the snapshot type referenced here so a model shape change is caught by
// the compiler rather than silently dropping fields.
export type { AnalysisOptionsSnapshot };