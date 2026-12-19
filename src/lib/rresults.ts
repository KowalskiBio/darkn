/** Defensive parsers for R result payloads.
 *
 * The R contract says vectors are always arrays (auto_unbox = FALSE), but the
 * older runner used auto_unbox = TRUE. `toArray` accepts both so the UI is
 * robust either way. Missing/invalid fields become null.
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toArray(value: unknown): unknown[] {
  if (value === null || value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

export function toNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function toNumberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return null;
}

export function firstNumber(value: unknown): number | null {
  for (const entry of toArray(value)) {
    const parsed = toNumber(entry);
    if (parsed !== null) {
      return parsed;
    }
  }
  return null;
}

export function firstString(value: unknown): string | null {
  for (const entry of toArray(value)) {
    if (typeof entry === "string") {
      return entry;
    }
  }
  return null;
}

/** Array of numbers preserving positions; non-numeric entries become null. */
export function numberList(value: unknown): (number | null)[] {
  return toArray(value).map(toNumberOrNull);
}

/** Finite numbers only (for plotting). */
export function finiteNumbers(value: unknown): number[] {
  const result: number[] = [];
  for (const entry of toArray(value)) {
    const parsed = toNumber(entry);
    if (parsed !== null) {
      result.push(parsed);
    }
  }
  return result;
}

/** Strings from either a flat array or an array of one-element arrays. */
export function stringList(value: unknown): string[] {
  const result: string[] = [];
  for (const entry of toArray(value)) {
    if (typeof entry === "string") {
      result.push(entry);
      continue;
    }
    const nested = firstString(entry);
    if (nested !== null) {
      result.push(nested);
    }
  }
  return result;
}

/**
 * R matrices reach the frontend as an array of row arrays. Return that shape
 * only when every row has the same width and every cell is primitive.
 */
export function matrixRows(value: unknown): unknown[][] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  const rows: unknown[][] = [];
  let width: number | null = null;
  for (const entry of value) {
    if (!Array.isArray(entry) || !entry.every(isPrimitiveValue)) {
      return null;
    }
    if (width === null) {
      width = entry.length;
      if (width === 0) {
        return null;
      }
    } else if (entry.length !== width) {
      return null;
    }
    rows.push(entry);
  }
  return rows;
}

function isPrimitiveValue(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  );
}

/** Numeric matrix payload; non-numeric cells become null. */
export function numberMatrix(value: unknown): (number | null)[][] | null {
  const rows = matrixRows(value);
  if (rows === null) {
    return null;
  }
  return rows.map((row) =>
    row.map((entry) => {
      if (typeof entry === "number" && Number.isFinite(entry)) {
        return entry;
      }
      return null;
    }),
  );
}

export interface MatrixResult {
  values: (number | null)[][];
  rowNames: string[];
  columnNames: string[];
}

/** Parse a matrix and attach matching row/column labels when available. */
export function parseMatrix(
  value: unknown,
  names?: unknown,
): MatrixResult | null {
  const values = numberMatrix(value);
  if (values === null) {
    return null;
  }
  const labels = stringList(names);
  const rowNames =
    labels.length === values.length
      ? labels
      : values.map((_, index) => String(index + 1));
  const columnNames =
    labels.length === (values[0]?.length ?? 0)
      ? labels
      : (values[0] ?? []).map((_, index) => String(index + 1));
  return { values, rowNames, columnNames };
}

export interface CorrPair {
  var1: string;
  var2: string;
  r: number | null;
  p: number | null;
  n: number | null;
}

export interface CorrMatrixResult {
  names: string[];
  method: string | null;
  matrix: MatrixResult | null;
  pairs: CorrPair[] | null;
}

function parseCorrPair(value: unknown, index: number): CorrPair | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    var1: firstString(value.var1) ?? `Variable ${index + 1}`,
    var2: firstString(value.var2) ?? `Variable ${index + 1}`,
    r: firstNumber(value.r),
    p: firstNumber(value.p),
    n: firstNumber(value.n),
  };
}

/** Defensive parser for the corrmatrix payload. */
export function parseCorrMatrix(value: unknown): CorrMatrixResult {
  const record = isRecord(value) ? value : {};
  const names = stringList(record.names);
  const rawPairs = Array.isArray(record.pairs)
    ? record.pairs
    : (columnarRows(record.pairs) ?? []);
  const pairs = rawPairs
    .map((entry, index) => parseCorrPair(entry, index))
    .filter((entry): entry is CorrPair => entry !== null);
  return {
    names,
    method: firstString(record.method),
    matrix: parseMatrix(record.matrix, names),
    pairs: pairs.length > 0 ? pairs : null,
  };
}

export interface TTestMatrixResult {
  comparisons: Record<string, unknown>[] | null;
  pAdj: string | null;
  welch: boolean | null;
  nComparisons: number | null;
}

export function parseTTestMatrix(value: unknown): TTestMatrixResult {
  const record = isRecord(value) ? value : {};
  return {
    comparisons: recordArray(record.comparisons),
    pAdj: firstString(record.pAdj),
    welch: typeof record.welch === "boolean" ? record.welch : null,
    nComparisons: firstNumber(record.nComparisons),
  };
}

/**
 * jsonlite serializes data frames column-wise: {colA: [...], colB: [...]}.
 * Convert that shape to row records when every field is an array of equal
 * length. Returns null for row-oriented objects or scalar records.
 */
export function columnarRows(
  value: unknown,
  minLength = 1,
): Record<string, unknown>[] | null {
  if (!isRecord(value)) {
    return null;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) {
    return null;
  }
  if (!entries.every(([, entry]) => Array.isArray(entry))) {
    return null;
  }
  const columns = entries.map(([key, entry]) => ({
    key,
    values: entry as unknown[],
  }));
  const length = columns[0].values.length;
  if (length < minLength || !columns.every((column) => column.values.length === length)) {
    return null;
  }
  const rows: Record<string, unknown>[] = [];
  for (let index = 0; index < length; index += 1) {
    const row: Record<string, unknown> = {};
    for (const column of columns) {
      row[column.key] = column.values[index] ?? null;
    }
    rows.push(row);
  }
  return rows;
}

/* ------------------------------- describe ------------------------------- */

export interface DescribeResult {
  n: number | null;
  mean: number | null;
  sd: number | null;
  sem: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  median: number | null;
  p25: number | null;
  p75: number | null;
  min: number | null;
  max: number | null;
  geoMean: number | null;
  geoCiLow: number | null;
  geoCiHigh: number | null;
}

export function parseDescribe(value: unknown): DescribeResult {
  const record = isRecord(value) ? value : {};
  return {
    n: firstNumber(record.n),
    mean: firstNumber(record.mean),
    sd: firstNumber(record.sd),
    sem: firstNumber(record.sem),
    ciLow: firstNumber(record.ciLow),
    ciHigh: firstNumber(record.ciHigh),
    median: firstNumber(record.median),
    p25: firstNumber(record.p25),
    p75: firstNumber(record.p75),
    min: firstNumber(record.min),
    max: firstNumber(record.max),
    geoMean: firstNumber(record.geoMean),
    geoCiLow: firstNumber(record.geoCiLow),
    geoCiHigh: firstNumber(record.geoCiHigh),
  };
}

/* ------------------------------- t tests -------------------------------- */

export interface TTestResult {
  t: number | null;
  df: number | null;
  p: number | null;
  meanDiff: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  varRatioF: number | null;
  varRatioP: number | null;
}

export function parseTTest(value: unknown): TTestResult {
  const record = isRecord(value) ? value : {};
  return {
    t: firstNumber(record.t),
    df: firstNumber(record.df),
    p: firstNumber(record.p),
    meanDiff: firstNumber(record.meanDiff),
    ciLow: firstNumber(record.ciLow),
    ciHigh: firstNumber(record.ciHigh),
    varRatioF: firstNumber(record.varRatioF),
    varRatioP: firstNumber(record.varRatioP),
  };
}

/* -------------------------------- ANOVA --------------------------------- */

export interface GroupStat {
  name: string;
  n: number | null;
  mean: number | null;
  sd: number | null;
  sem: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
}

function parseGroupStat(value: unknown, fallbackName: string): GroupStat | null {
  if (!isRecord(value)) {
    return null;
  }
  const name =
    firstString(value.name) ??
    firstString(value.group) ??
    firstString(value.label) ??
    fallbackName;
  return {
    name,
    n: firstNumber(value.n),
    mean: firstNumber(value.mean),
    sd: firstNumber(value.sd),
    sem: firstNumber(value.sem),
    ciLow: firstNumber(value.ciLow),
    ciHigh: firstNumber(value.ciHigh),
    median: firstNumber(value.median),
    min: firstNumber(value.min),
    max: firstNumber(value.max),
  };
}

export function parseGroupStats(value: unknown): GroupStat[] | null {
  if (Array.isArray(value)) {
    const stats = value
      .map((entry, index) => parseGroupStat(entry, `Group ${index + 1}`))
      .filter((entry): entry is GroupStat => entry !== null);
    return stats.length > 0 ? stats : null;
  }
  if (isRecord(value)) {
    // data.frame-style column-wise object: {name: [...], mean: [...], ...}
    const rows = columnarRows(value);
    if (rows !== null) {
      const stats = rows
        .map((entry, index) => parseGroupStat(entry, `Group ${index + 1}`))
        .filter((entry): entry is GroupStat => entry !== null);
      return stats.length > 0 ? stats : null;
    }
    // A single group's statistics.
    if ("mean" in value || "sd" in value || "sem" in value) {
      const single = parseGroupStat(value, "Group 1");
      return single !== null ? [single] : null;
    }
    // Also accept {groupName: {mean: ..., sd: ...}, ...}.
    const stats: GroupStat[] = [];
    for (const [name, entry] of Object.entries(value)) {
      const parsed = parseGroupStat(entry, name);
      if (parsed !== null) {
        stats.push(parsed);
      }
    }
    return stats.length > 0 ? stats : null;
  }
  return null;
}

export interface AnovaResult {
  f: number | null;
  df1: number | null;
  df2: number | null;
  p: number | null;
  table: Record<string, unknown>[] | null;
  tukey: Record<string, unknown>[] | null;
  groupStats: GroupStat[] | null;
}

function recordArray(value: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(value)) {
    const rows = value.filter(isRecord);
    return rows.length > 0 ? rows : null;
  }
  return columnarRows(value);
}

export function parseAnova(value: unknown): AnovaResult {
  const record = isRecord(value) ? value : {};
  return {
    f: firstNumber(record.f),
    df1: firstNumber(record.df1),
    df2: firstNumber(record.df2),
    p: firstNumber(record.p),
    table: recordArray(record.table),
    tukey: recordArray(record.tukey),
    groupStats: parseGroupStats(record.groupStats),
  };
}

/* ------------------------------- ANCOVA -------------------------------- */

export interface AncovaCoefficient {
  name: string | null;
  estimate: number | null;
  se: number | null;
  t: number | null;
  p: number | null;
  ciLow: number | null;
  ciHigh: number | null;
}

export interface AncovaResult {
  coefTable: AncovaCoefficient[] | null;
  f: number | null;
  p: number | null;
  r2: number | null;
  r2Adj: number | null;
  n: number | null;
  model: string | null;
}

function parseAncovaCoefficient(value: unknown): AncovaCoefficient | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    name: firstString(value.name),
    estimate: firstNumber(value.estimate),
    se: firstNumber(value.se),
    t: firstNumber(value.t),
    p: firstNumber(value.p),
    ciLow: firstNumber(value.ciLow),
    ciHigh: firstNumber(value.ciHigh),
  };
}

/**
 * Parse an ANCOVA payload. Coefficient confidence limits are optional so
 * results produced before they were added still parse cleanly.
 */
export function parseAncova(value: unknown): AncovaResult {
  const record = isRecord(value) ? value : {};
  const rows = recordArray(record.coefTable);
  return {
    coefTable:
      rows === null
        ? null
        : rows
            .map(parseAncovaCoefficient)
            .filter((row): row is AncovaCoefficient => row !== null),
    f: firstNumber(record.f),
    p: firstNumber(record.p),
    r2: firstNumber(record.r2),
    r2Adj: firstNumber(record.r2Adj),
    n: firstNumber(record.n),
    model: firstString(record.model),
  };
}

/* ----------------------------- mixed model ------------------------------ */

export interface MixedModelResult {
  icc: number | null;
  varSubject: number | null;
  sdSubject: number | null;
  varResidual: number | null;
  n: number | null;
  nSubjects: number | null;
  nGroups: number | null;
  singular: boolean | null;
}

/** Parse a mixed-model payload; a missing ICC stays null, never NaN. */
export function parseMixedModel(value: unknown): MixedModelResult {
  const record = isRecord(value) ? value : {};
  return {
    icc: firstNumber(record.icc),
    varSubject: firstNumber(record.varSubject),
    sdSubject: firstNumber(record.sdSubject),
    varResidual: firstNumber(record.varResidual),
    n: firstNumber(record.n),
    nSubjects: firstNumber(record.nSubjects),
    nGroups: firstNumber(record.nGroups),
    singular:
      typeof record.singular === "boolean" ? record.singular : null,
  };
}

/* ------------------------------ regression ------------------------------ */

export interface RegressionDiagnostics {
  fitted: (number | null)[];
  residuals: (number | null)[];
  stdResids: (number | null)[];
  cooksD: (number | null)[] | null;
  leverage: (number | null)[] | null;
  /** 1-based observation indices ordered by fitted value (R `order`). */
  fittedOrder: (number | null)[] | null;
}

/**
 * Parse the optional `diagnostics` object shared by linreg and nlreg.
 * Returns null when the payload predates diagnostics or has no arrays.
 */
export function parseRegressionDiagnostics(
  value: unknown,
): RegressionDiagnostics | null {
  if (!isRecord(value)) {
    return null;
  }
  const fitted = numberList(value.fitted);
  const residuals = numberList(value.residuals);
  const stdResids = numberList(value.stdResids);
  if (
    fitted.length === 0 &&
    residuals.length === 0 &&
    stdResids.length === 0
  ) {
    return null;
  }
  return {
    fitted,
    residuals,
    stdResids,
    cooksD: value.cooksD === undefined ? null : numberList(value.cooksD),
    leverage:
      value.leverage === undefined ? null : numberList(value.leverage),
    fittedOrder:
      value.fittedOrder === undefined
        ? null
        : numberList(value.fittedOrder),
  };
}

export interface LinregResult {
  intercept: number | null;
  slope: number | null;
  rSquared: number | null;
  adjRSquared: number | null;
  p: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  fitted: (number | null)[] | null;
  residuals: (number | null)[] | null;
  diagnostics: RegressionDiagnostics | null;
}

export function parseLinreg(value: unknown): LinregResult {
  const record = isRecord(value) ? value : {};
  const fitted = record.fitted === undefined ? null : numberList(record.fitted);
  const residuals =
    record.residuals === undefined ? null : numberList(record.residuals);
  return {
    intercept: firstNumber(record.intercept),
    slope: firstNumber(record.slope),
    rSquared: firstNumber(record.rSquared ?? record.r2),
    adjRSquared: firstNumber(record.adjRSquared ?? record.adjR2),
    p: firstNumber(record.p),
    ciLow: firstNumber(record.ciLow),
    ciHigh: firstNumber(record.ciHigh),
    fitted,
    residuals,
    diagnostics: parseRegressionDiagnostics(record.diagnostics),
  };
}

/* ------------------------------ correlation ----------------------------- */

export interface CorrelateResult {
  r: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  p: number | null;
  n: number | null;
  method: string | null;
}

export function parseCorrelate(value: unknown): CorrelateResult {
  const record = isRecord(value) ? value : {};
  return {
    r: firstNumber(record.r),
    ciLow: firstNumber(record.ciLow),
    ciHigh: firstNumber(record.ciHigh),
    p: firstNumber(record.p),
    n: firstNumber(record.n),
    method: firstString(record.method),
  };
}

/* ------------------------------- survival ------------------------------- */

export interface SurvivalCurve {
  name: string;
  times: (number | null)[];
  surv: (number | null)[];
  nCensor: (number | null)[];
}

export interface SurvivalResult {
  curves: SurvivalCurve[];
  logrank: Record<string, unknown> | null;
  medians: (number | null)[];
  atRisk: unknown;
}

function parseCurve(value: unknown, index: number): SurvivalCurve | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    name: firstString(value.name) ?? `Group ${index + 1}`,
    times: numberList(value.times ?? value.time),
    surv: numberList(value.surv ?? value.survival),
    nCensor: numberList(
      value.nCensor ?? value["n.censor"] ?? value.censored,
    ),
  };
}

export function parseSurvival(value: unknown): SurvivalResult {
  const record = isRecord(value) ? value : {};
  const rawCurves = Array.isArray(record.curves)
    ? record.curves
    : (columnarRows(record.curves) ?? []);
  const curves = rawCurves
    .map((entry, index) => parseCurve(entry, index))
    .filter((entry): entry is SurvivalCurve => entry !== null);
  return {
    curves,
    logrank: isRecord(record.logrank) ? record.logrank : null,
    medians: numberList(record.medians),
    atRisk: record.atRisk ?? null,
  };
}

/** Pairs of finite (x, y) values from parallel arrays, for plotting. */
export function finitePairs(
  xs: (number | null)[],
  ys: (number | null)[],
): { x: number[]; y: number[] } {
  const x: number[] = [];
  const y: number[] = [];
  const length = Math.min(xs.length, ys.length);
  for (let index = 0; index < length; index += 1) {
    const xv = xs[index];
    const yv = ys[index];
    if (xv !== null && yv !== null && Number.isFinite(xv) && Number.isFinite(yv)) {
      x.push(xv);
      y.push(yv);
    }
  }
  return { x, y };
}