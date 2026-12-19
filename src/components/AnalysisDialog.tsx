import { useMemo, useState } from "react";
import {
  DEFAULT_OPTIONS,
  EMPTY_SELECTION,
  METHODS,
  analysisSourceFor,
  attachRequestWarnings,
  buildAnalysisRequest,
  buildChainedAnalysisRequest,
  customEquationParameterNames,
  isChainableMethod,
  methodById,
  numericArrayFields,
  pAdjValue,
  pairedFieldValues,
  ttestMatrixFamilySize,
  type AnalysisOptions,
  type AnalysisRequest,
  type AnalysisSelection,
  type ChainedAnalysisSelection,
  type MethodDef,
  type ResultArrayField,
  type TtestMatrixPairMode,
} from "../lib/analysis";
import {
  createId,
  type Column,
  type EquationDef,
  type SheetData,
  type SheetResults,
} from "../lib/model";
import { errorMessage, rInvoke } from "../lib/tauri";
import { ColumnChecklist, ColumnSelect } from "./ColumnPicker";
import { Modal } from "./Modal";

interface AnalysisDialogProps {
  table: SheetData;
  /**
   * Results sheets available as chaining sources. The App shell should pass
   * `results={resultsSheets(project)}`; the prop is optional so existing
   * callers keep compiling.
   */
  results?: SheetResults[];
  /** Project-level custom nonlinear-fit equations. */
  equations?: EquationDef[];
  onClose: () => void;
  onCreated: (sheet: SheetResults, warnings: string[]) => void;
}

type SourceMode = "columns" | "results";

const EMPTY_RESULTS: SheetResults[] = [];
const EMPTY_EQUATIONS: EquationDef[] = [];

function finiteCount(field: ResultArrayField): number {
  let count = 0;
  for (const value of field.values) {
    if (value !== null && Number.isFinite(value)) {
      count += 1;
    }
  }
  return count;
}

function hasNonZeroVariance(field: ResultArrayField): boolean {
  const values: number[] = [];
  for (const value of field.values) {
    if (value !== null && Number.isFinite(value)) {
      values.push(value);
    }
  }
  if (values.length < 2) {
    return false;
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.some((value) => value !== mean);
}

/** Number of complete rows shared by the supplied result arrays. */
function completeFieldCount(fields: ResultArrayField[]): number {
  if (fields.length === 0) {
    return 0;
  }
  const length = Math.min(...fields.map((field) => field.values.length));
  let count = 0;
  for (let index = 0; index < length; index += 1) {
    if (
      fields.every((field) => {
        const value = field.values[index];
        return value !== null && Number.isFinite(value);
      })
    ) {
      count += 1;
    }
  }
  return count;
}

/** Minimum number of complete rows a chained method needs. */
function minimumCompleteRows(def: MethodDef): number {
  switch (def.id) {
    case "normality":
    case "correlate":
    case "deming":
    case "passingBablok":
      return 3;
    case "ttestOne":
    case "ttestUnpaired":
    case "ttestPaired":
    case "blandAltman":
      return 2;
    case "partialCorr":
      return 4;
    case "grubbs":
    case "runsTest":
      return 3;
    default:
      return 1;
  }
}

/** Independent-group tests consume each array as its own sample. */
function isIndependentArrayMethod(def: MethodDef): boolean {
  return def.id === "ttestUnpaired" || def.id === "wilcoxonRankSum";
}

/** Numeric arrays that satisfy a method's per-array R-side requirements. */
function fieldsForMethod(
  methodId: string,
  fields: ResultArrayField[],
): ResultArrayField[] {
  const def = methodById(methodId);
  if (def?.chainable === undefined) {
    return [];
  }
  switch (methodId) {
    case "normality":
      return fields.filter((field) => {
        const n = finiteCount(field);
        return n >= 3 && n <= 5000;
      });
    case "ttestOne":
      return fields.filter(
        (field) => finiteCount(field) >= 2 && hasNonZeroVariance(field),
      );
    case "ttestUnpaired":
    case "ttestPaired":
      return fields.filter((field) => finiteCount(field) >= 2);
    case "correlate":
      return fields.filter((field) => finiteCount(field) >= 3);
    case "passingBablok":
      return fields.filter((field) => {
        const n = finiteCount(field);
        return n >= 3 && n <= 2000;
      });
    case "deming":
      return fields.filter((field) => finiteCount(field) >= 3);
    case "blandAltman":
      return fields.filter((field) => finiteCount(field) >= 2);
    case "grubbs":
    case "runsTest":
      return fields.filter((field) => finiteCount(field) >= 3);
    case "partialCorr":
      return fields.filter((field) => finiteCount(field) >= 4);
    default:
      return fields.filter((field) => finiteCount(field) >= 1);
  }
}

function firstDistinctCombination(
  fields: ResultArrayField[],
  count: number,
  chosen: ResultArrayField[] = [],
): ResultArrayField[] | null {
  if (chosen.length === count) {
    return chosen;
  }
  for (const field of fields) {
    if (chosen.some((entry) => entry.path === field.path)) {
      continue;
    }
    const found = firstDistinctCombination(fields, count, [...chosen, field]);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

function firstCompleteCombination(
  fields: ResultArrayField[],
  count: number,
  minimum: number,
  chosen: ResultArrayField[] = [],
): ResultArrayField[] | null {
  if (chosen.length === count) {
    return completeFieldCount(chosen) >= minimum ? chosen : null;
  }
  for (const field of fields) {
    if (chosen.some((entry) => entry.path === field.path)) {
      continue;
    }
    const next = [...chosen, field];
    if (completeFieldCount(next) < minimum) {
      continue;
    }
    const found = firstCompleteCombination(
      fields,
      count,
      minimum,
      next,
    );
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** Fields that can be paired with at least one other field for correlate. */
function pairableCorrelateFields(
  fields: ResultArrayField[],
): ResultArrayField[] {
  const eligible = fieldsForMethod("correlate", fields);
  return eligible.filter((first) =>
    eligible.some(
      (second) =>
        second.path !== first.path &&
        pairedFieldValues(first, second).x.length >= 3,
    ),
  );
}

function preferredField(
  fields: ResultArrayField[],
  names: string[],
): ResultArrayField | undefined {
  for (const name of names) {
    const exact = fields.find((field) => field.path === name);
    if (exact !== undefined) {
      return exact;
    }
  }
  for (const name of names) {
    const nested = fields.find(
      (field) => field.path === `diagnostics.${name}`,
    );
    if (nested !== undefined) {
      return nested;
    }
  }
  return undefined;
}

function compatibleResultsFor(
  def: MethodDef,
  results: SheetResults[],
  fieldsByResult: Map<string, ResultArrayField[]>,
): SheetResults[] {
  const roleCount = def.chainable?.roles.length ?? 0;
  if (roleCount === 0) {
    return [];
  }
  return results.filter((sheet) => {
    const fields = fieldsByResult.get(sheet.id) ?? [];
    const eligible = fieldsForMethod(def.id, fields);
    if (roleCount === 1) {
      return eligible.length > 0;
    }
    if (isIndependentArrayMethod(def)) {
      return firstDistinctCombination(eligible, roleCount) !== null;
    }
    return (
      firstCompleteCombination(
        eligible,
        roleCount,
        minimumCompleteRows(def),
      ) !== null
    );
  });
}

function defaultChainSelection(
  def: MethodDef,
  fields: ResultArrayField[],
): ChainedAnalysisSelection {
  const roleCount = def.chainable?.roles.length ?? 0;
  const eligible = fieldsForMethod(def.id, fields);
  if (roleCount <= 1) {
    const preferred =
      preferredField(eligible, ["residuals", "fitted"]) ?? eligible[0];
    return {
      primary: preferred?.path ?? null,
      secondary: null,
      tertiary: null,
    };
  }
  if (def.id === "correlate") {
    const pairable = pairableCorrelateFields(fields);
    const fitted = preferredField(pairable, ["fitted"]);
    const x = fitted ?? pairable[0];
    const preferredResiduals = preferredField(pairable, ["residuals"]);
    const y =
      preferredResiduals !== undefined &&
      preferredResiduals.path !== x?.path
        ? preferredResiduals
        : pairable.find((field) => field.path !== x?.path);
    return {
      primary: x?.path ?? null,
      secondary: y?.path ?? null,
      tertiary: null,
    };
  }
  const combination = isIndependentArrayMethod(def)
    ? (firstDistinctCombination(eligible, roleCount) ?? [])
    : (firstCompleteCombination(
        eligible,
        roleCount,
        minimumCompleteRows(def),
      ) ?? []);
  return {
    primary: combination[0]?.path ?? null,
    secondary: combination[1]?.path ?? null,
    tertiary: combination[2]?.path ?? null,
  };
}

function initialSelection(
  def: MethodDef,
  table: SheetData,
): AnalysisSelection {
  const xColumn = table.columns.find((column) => column.kind === "x");
  const labelColumns = table.columns.filter(
    (column) => column.kind === "label",
  );
  const labelColumn = labelColumns[0];
  const yColumns = table.columns.filter((column) => column.kind === "y");
  const first = yColumns[0] ?? table.columns[0];
  const second = yColumns[1] ?? table.columns[1];

  switch (def.mode) {
    case "one":
      return { ...EMPTY_SELECTION, primary: first?.id ?? null };
    case "two": {
      if (
        def.id === "contingency" ||
        def.id === "fisherRxC" ||
        def.id === "mcnemar"
      ) {
        return {
          ...EMPTY_SELECTION,
          primary: (labelColumns[0] ?? first)?.id ?? null,
          secondary: (labelColumns[1] ?? second)?.id ?? null,
        };
      }
      if (def.id === "logistic") {
        return {
          ...EMPTY_SELECTION,
          primary: (yColumns[0] ?? first)?.id ?? null,
          secondary: (xColumn ?? second)?.id ?? null,
        };
      }
      if (def.id === "routOutlier") {
        return {
          ...EMPTY_SELECTION,
          primary: (yColumns[0] ?? first)?.id ?? null,
          secondary: null,
        };
      }
      if (def.id === "levene") {
        return {
          ...EMPTY_SELECTION,
          primary: (yColumns[0] ?? first)?.id ?? null,
          secondary: (labelColumn ?? second)?.id ?? null,
        };
      }
      if (def.id === "smoothing") {
        return {
          ...EMPTY_SELECTION,
          primary: (xColumn ?? first)?.id ?? null,
          secondary: (yColumns[0] ?? second)?.id ?? null,
        };
      }
      if (def.id === "signTest") {
        return {
          ...EMPTY_SELECTION,
          primary: (yColumns[0] ?? first)?.id ?? null,
          secondary: null,
        };
      }
      const primary =
        def.id === "linreg" || def.id === "correlate" || def.id === "nlreg"
          ? (xColumn ?? first)
          : first;
      return {
        ...EMPTY_SELECTION,
        primary: primary?.id ?? null,
        secondary: second?.id ?? null,
      };
    }
    case "three": {
      if (def.id === "ancova") {
        return {
          ...EMPTY_SELECTION,
          primary: (yColumns[0] ?? first)?.id ?? null,
          secondary: (xColumn ?? second)?.id ?? null,
          tertiary: labelColumn?.id ?? null,
        };
      }
      if (def.id === "mixedModel") {
        return {
          ...EMPTY_SELECTION,
          primary: (yColumns[0] ?? first)?.id ?? null,
          secondary: (labelColumns[0] ?? first)?.id ?? null,
          subject: (labelColumns[1] ?? labelColumns[0] ?? second)?.id ?? null,
        };
      }
      if (def.id === "partialCorr") {
        const values = yColumns.length >= 3 ? yColumns : table.columns;
        return {
          ...EMPTY_SELECTION,
          primary: (values[0] ?? first)?.id ?? null,
          secondary: (values[1] ?? second)?.id ?? null,
          tertiary: (values[2] ?? table.columns[2])?.id ?? null,
        };
      }
      return {
        ...EMPTY_SELECTION,
        primary: (yColumns[0] ?? first)?.id ?? null,
        secondary: (labelColumns[0] ?? first)?.id ?? null,
        tertiary: (labelColumns[1] ?? second)?.id ?? null,
      };
    }
    case "many":
      return {
        ...EMPTY_SELECTION,
        many: yColumns.map((column) => column.id),
      };
    case "survival":
      return {
        ...EMPTY_SELECTION,
        time: (xColumn ?? first)?.id ?? null,
        status: (yColumns[0] ?? second)?.id ?? null,
        group: labelColumn?.id ?? null,
        many: [],
      };
    case "repeated":
      return {
        ...EMPTY_SELECTION,
        many: yColumns.map((column) => column.id),
        subject: labelColumn?.id ?? null,
      };
  }
}

export function AnalysisDialog({
  table,
  results: resultsProp,
  equations: equationsProp,
  onClose,
  onCreated,
}: AnalysisDialogProps) {
  const results = resultsProp ?? EMPTY_RESULTS;
  const equations = equationsProp ?? EMPTY_EQUATIONS;
  const [methodId, setMethodId] = useState<string>("describe");
  const def = methodById(methodId) ?? METHODS[0];
  const [sourceMode, setSourceMode] = useState<SourceMode>("columns");
  const [resultSourceId, setResultSourceId] = useState<string | null>(null);
  const [chainSelection, setChainSelection] =
    useState<ChainedAnalysisSelection>({
      primary: null,
      secondary: null,
      tertiary: null,
    });
  const [selection, setSelection] = useState<AnalysisSelection>(() =>
    initialSelection(def, table),
  );
  const [options, setOptions] = useState<AnalysisOptions>(DEFAULT_OPTIONS);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const columns = table.columns;
  const ttestMatrixPairMode: TtestMatrixPairMode =
    options.ttestMatrixPairMode ?? "all";
  const ttestMatrixColumns = selection.many
    .map((id) => columns.find((column) => column.id === id))
    .filter((column): column is Column => column !== undefined)
    .map((column) => ({ name: column.title }));
  const ttestMatrixFamily =
    def.id === "ttestMatrix"
      ? ttestMatrixFamilySize(ttestMatrixColumns, ttestMatrixPairMode)
      : 0;

  const availableMethods = useMemo(
    () =>
      sourceMode === "results"
        ? METHODS.filter((method) => isChainableMethod(method.id))
        : METHODS,
    [sourceMode],
  );

  const groupedMethods = useMemo(() => {
    const groups = new Map<string, MethodDef[]>();
    for (const method of availableMethods) {
      const existing = groups.get(method.category) ?? [];
      existing.push(method);
      groups.set(method.category, existing);
    }
    return Array.from(groups.entries());
  }, [availableMethods]);

  const fieldsByResult = useMemo(() => {
    const map = new Map<string, ResultArrayField[]>();
    for (const sheet of results) {
      map.set(sheet.id, numericArrayFields(sheet.output));
    }
    return map;
  }, [results]);

  const compatibleResults = useMemo(
    () =>
      sourceMode === "results"
        ? compatibleResultsFor(def, results, fieldsByResult)
        : [],
    [sourceMode, def, results, fieldsByResult],
  );

  const selectedResult =
    results.find((sheet) => sheet.id === resultSourceId) ?? null;
  const selectedFields =
    selectedResult !== null
      ? (fieldsByResult.get(selectedResult.id) ?? [])
      : [];
  const chainRoles = def.chainable?.roles ?? [];
  const eligibleFields = fieldsForMethod(def.id, selectedFields);
  const selectedPaths = [
    chainSelection.primary,
    chainSelection.secondary ?? null,
    chainSelection.tertiary ?? null,
  ];
  const roleFields = chainRoles.map((_, index) =>
    eligibleFields.filter(
      (field) =>
        !selectedPaths.some(
          (path, otherIndex) =>
            otherIndex !== index && path === field.path,
        ),
    ),
  );
  const setRolePath = (index: number, path: string | null) => {
    const next: ChainedAnalysisSelection = {
      primary: chainSelection.primary,
      secondary: chainSelection.secondary ?? null,
      tertiary: chainSelection.tertiary ?? null,
    };
    const slots = ["primary", "secondary", "tertiary"] as const;
    const slot = slots[index];
    if (slot === undefined) {
      return;
    }
    next[slot] = path;
    for (let later = index + 1; later < slots.length; later += 1) {
      const laterSlot = slots[later];
      if (next[laterSlot] === path) {
        next[laterSlot] = null;
      }
    }
    setChainSelection(next);
  };
  const linearityFields =
    def.id === "correlate"
      ? pairableCorrelateFields(selectedFields)
      : [];
  const canApplyLinearity =
    preferredField(linearityFields, ["fitted"]) !== undefined &&
    preferredField(linearityFields, ["residuals"]) !== undefined;

  const applyResultDefaults = (
    target: MethodDef,
    sheet: SheetResults | undefined,
  ) => {
    if (sheet === undefined) {
      setChainSelection({
        primary: null,
        secondary: null,
        tertiary: null,
      });
      return;
    }
    setChainSelection(
      defaultChainSelection(target, fieldsByResult.get(sheet.id) ?? []),
    );
  };

  const changeSourceMode = (mode: SourceMode) => {
    setSourceMode(mode);
    setError(null);
    if (mode === "columns") {
      return;
    }
    const nextDef = isChainableMethod(def.id)
      ? def
      : (methodById("normality") ?? METHODS[0]);
    if (nextDef.id !== def.id) {
      setMethodId(nextDef.id);
    }
    const compatible = compatibleResultsFor(nextDef, results, fieldsByResult);
    const first = compatible[0];
    setResultSourceId(first?.id ?? null);
    applyResultDefaults(nextDef, first);
  };

  const changeMethod = (nextId: string) => {
    setMethodId(nextId);
    const nextDef = methodById(nextId);
    if (nextDef !== undefined) {
      // Options persist across method switches, so drop an adjustment that
      // the next method cannot use (e.g. Tukey for a t-test matrix).
      const currentPAdj = pAdjValue(options);
      if (
        nextDef.pAdjMethods !== undefined &&
        currentPAdj !== "default" &&
        !nextDef.pAdjMethods.includes(currentPAdj)
      ) {
        setOptions({
          ...options,
          pAdj: "default",
          pAdjExtended: undefined,
        });
      }
      if (sourceMode === "results") {
        const compatible = compatibleResultsFor(
          nextDef,
          results,
          fieldsByResult,
        );
        const current = compatible.find(
          (sheet) => sheet.id === resultSourceId,
        );
        const chosen = current ?? compatible[0];
        setResultSourceId(chosen?.id ?? null);
        applyResultDefaults(nextDef, chosen);
      } else {
        setSelection(initialSelection(nextDef, table));
      }
    }
    setError(null);
  };

  const changeResultSource = (id: string) => {
    setResultSourceId(id);
    applyResultDefaults(
      def,
      results.find((sheet) => sheet.id === id),
    );
    setError(null);
  };

  const applyLinearityCheck = () => {
    const pairable = pairableCorrelateFields(selectedFields);
    const fitted = preferredField(pairable, ["fitted"]);
    const residuals = preferredField(pairable, ["residuals"]);
    if (
      fitted !== undefined &&
      residuals !== undefined &&
      fitted.path !== residuals.path
    ) {
      setChainSelection({
        primary: fitted.path,
        secondary: residuals.path,
        tertiary: null,
      });
    }
  };

  const run = async () => {
    setError(null);
    let request: AnalysisRequest;
    let sourceTitle: string;
    let tableId: string;
    let chained: boolean;
    try {
      if (sourceMode === "results") {
        if (selectedResult === null) {
          throw new Error("Choose a Results sheet to chain from.");
        }
        request = buildChainedAnalysisRequest(
          def,
          selectedResult,
          chainSelection,
          options,
        );
        sourceTitle = selectedResult.title;
        tableId = selectedResult.analysis.tableId;
        chained = true;
      } else {
        request = buildAnalysisRequest(
          def,
          table,
          selection,
          options,
          equations,
        );
        sourceTitle = table.title;
        tableId = table.id;
        chained = false;
      }
    } catch (caught) {
      setError(errorMessage(caught));
      return;
    }
    setRunning(true);
    try {
      const output = attachRequestWarnings(
        await rInvoke<unknown>(request.method, request.params),
        request.warnings,
      );
      const sheet: SheetResults = {
        type: "Results",
        id: createId(),
        title: `${def.label} of ${sourceTitle}`,
        analysis: {
          method: request.method,
          tableId,
          params: request.params,
          // Chained results are bound to arrays, not to Data-sheet columns.
          // Additive options the v1 snapshot schema cannot hold are stored
          // as a versioned marker by analysisSourceFor().
          source: chained
            ? null
            : (analysisSourceFor(def, selection, options) ?? undefined),
        },
        output,
      };
      onCreated(sheet, request.warnings);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRunning(false);
    }
  };

  const customModel =
    def.id === "nlreg" &&
    (options.nlregModelExtended ?? options.nlregModel) === "custom";
  const selectedEquation = equations.find(
    (entry) => entry.id === options.customEquationId,
  );
  const customEquation = customModel
    ? (selectedEquation?.equation ?? options.customEquation ?? "")
    : "";
  const customParameterInfo = useMemo(() => {
    if (!customModel || customEquation.trim() === "") {
      return { names: [] as string[], error: "" };
    }
    try {
      return {
        names: customEquationParameterNames(customEquation),
        error: "",
      };
    } catch (error: unknown) {
      return {
        names: [] as string[],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [customModel, customEquation]);

  const chooseCustomEquation = (id: string) => {
    const selected = equations.find((entry) => entry.id === id);
    setOptions({
      ...options,
      customEquationId: id === "" ? undefined : id,
      customEquation: selected?.equation,
      customStarts: undefined,
    });
    setError(null);
  };

  const setCustomStart = (name: string, raw: string) => {
    const starts = { ...(options.customStarts ?? {}) };
    if (raw.trim() === "") {
      delete starts[name];
    } else {
      const value = Number(raw);
      if (Number.isFinite(value)) {
        starts[name] = value;
      }
    }
    setOptions({
      ...options,
      customStarts: Object.keys(starts).length > 0 ? starts : undefined,
    });
  };

  return (
    <Modal title={`Analysis — ${table.title}`} onClose={onClose} width={560}>
      <div className="form-grid">
        <label className="field">
          <span className="field-label">Source</span>
          <select
            value={sourceMode}
            onChange={(event) =>
              changeSourceMode(
                event.target.value === "results" ? "results" : "columns",
              )
            }
          >
            <option value="columns">Data columns</option>
            <option value="results">From results…</option>
          </select>
          <span className="field-hint">
            {sourceMode === "results"
              ? "Chain a follow-up analysis from numeric arrays in a Results sheet."
              : "Use columns from this Data sheet."}
          </span>
        </label>

        <label className="field">
          <span className="field-label">Method</span>
          <select
            value={methodId}
            onChange={(event) => changeMethod(event.target.value)}
          >
            {groupedMethods.map(([category, methods]) => (
              <optgroup key={category} label={category}>
                {methods.map((method) => (
                  <option key={method.id} value={method.id}>
                    {method.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>

        <p className="method-description">{def.description}</p>

        {sourceMode === "results" && (
          <>
            <label className="field">
              <span className="field-label">Results sheet</span>
              <select
                value={resultSourceId ?? ""}
                onChange={(event) => changeResultSource(event.target.value)}
                disabled={compatibleResults.length === 0}
              >
                {compatibleResults.length === 0 && (
                  <option value="">No compatible Results sheets</option>
                )}
                {compatibleResults.map((sheet) => (
                  <option key={sheet.id} value={sheet.id}>
                    {sheet.title}
                  </option>
                ))}
              </select>
              <span className="field-hint">
                {compatibleResults.length === 0
                  ? "Run an analysis that produces numeric arrays (for example linear regression) first."
                  : "Only Results sheets with arrays suitable for this method are listed."}
              </span>
            </label>

            {selectedResult !== null &&
              chainRoles.map((role, index) => (
                <label className="field" key={role}>
                  <span className="field-label">
                    {def.roleLabels[index] ?? role}
                  </span>
                  <select
                    value={selectedPaths[index] ?? ""}
                    onChange={(event) =>
                      setRolePath(
                        index,
                        event.target.value === ""
                          ? null
                          : event.target.value,
                      )
                    }
                  >
                    {(roleFields[index] ?? []).length === 0 && (
                      <option value="">No numeric arrays</option>
                    )}
                    {(roleFields[index] ?? []).map((field) => (
                      <option key={field.path} value={field.path}>
                        {field.label} ({finiteCount(field)} values)
                      </option>
                    ))}
                  </select>
                </label>
              ))}

            {selectedResult !== null && def.id === "correlate" && (
              <button
                type="button"
                onClick={applyLinearityCheck}
                disabled={!canApplyLinearity}
                title="Use fitted values as X and residuals as Y"
              >
                Use fitted vs residuals (linearity check)
              </button>
            )}
          </>
        )}

        {sourceMode === "columns" && def.mode === "one" && (
          <ColumnSelect
            label={def.roleLabels[0]}
            columns={columns}
            value={selection.primary}
            onChange={(primary) => setSelection({ ...selection, primary })}
          />
        )}

        {sourceMode === "columns" && def.mode === "two" && (
          <>
            <ColumnSelect
              label={def.roleLabels[0]}
              columns={columns}
              value={selection.primary}
              onChange={(primary) => setSelection({ ...selection, primary })}
            />
            <ColumnSelect
              label={def.roleLabels[1]}
              columns={columns}
              value={selection.secondary}
              onChange={(secondary) =>
                setSelection({ ...selection, secondary })
              }
              allowNone={def.id === "routOutlier" || def.id === "signTest"}
            />
            {def.id === "signTest" && (
              <span className="field-hint">
                Leave condition B empty for a one-sample sign test against μ.
              </span>
            )}
            {def.supportsWeights && (
              <>
                <ColumnSelect
                  label="Weights (optional)"
                  columns={columns}
                  value={selection.weights ?? null}
                  onChange={(weights) =>
                    setSelection({ ...selection, weights })
                  }
                  allowNone
                />
                <span className="field-hint">
                  Weights must be finite and greater than zero for every
                  complete X/Y row. Leave empty for ordinary least squares.
                </span>
              </>
            )}
          </>
        )}

        {sourceMode === "columns" && def.mode === "three" && (
          <>
            <ColumnSelect
              label={def.roleLabels[0]}
              columns={columns}
              value={selection.primary}
              onChange={(primary) => setSelection({ ...selection, primary })}
            />
            <ColumnSelect
              label={def.roleLabels[1]}
              columns={columns}
              value={selection.secondary}
              onChange={(secondary) =>
                setSelection({ ...selection, secondary })
              }
            />
            {def.id === "mixedModel" ? (
              <ColumnSelect
                label={def.roleLabels[2]}
                columns={columns}
                value={selection.subject ?? null}
                onChange={(subject) =>
                  setSelection({ ...selection, subject })
                }
              />
            ) : (
              <ColumnSelect
                label={def.roleLabels[2]}
                columns={columns}
                value={selection.tertiary ?? null}
                onChange={(tertiary) =>
                  setSelection({ ...selection, tertiary })
                }
                allowNone={def.id === "ancova"}
              />
            )}
          </>
        )}

        {sourceMode === "columns" && def.mode === "many" && (
          <>
            <ColumnChecklist
              label={def.roleLabels[0]}
              columns={columns}
              selected={selection.many}
              onChange={(many) => setSelection({ ...selection, many })}
            />
            {def.id === "ttestMatrix" && (
              <label className="field">
                <span className="field-label">Pairing</span>
                <select
                  value={ttestMatrixPairMode}
                  onChange={(event) =>
                    setOptions({
                      ...options,
                      ttestMatrixPairMode:
                        event.target.value === "consecutive"
                          ? "consecutive"
                          : event.target.value === "suffix"
                            ? "suffix"
                            : "all",
                    })
                  }
                >
                  <option value="all">All pairs</option>
                  <option value="consecutive">
                    Pair consecutive columns
                  </option>
                  <option value="suffix">Pair by name suffix</option>
                </select>
                <span className="field-hint">
                  Family size: {ttestMatrixFamily}{" "}
                  {ttestMatrixFamily === 1 ? "comparison" : "comparisons"}
                  {ttestMatrixPairMode === "consecutive" &&
                    ttestMatrixColumns.length % 2 === 1 &&
                    ttestMatrixColumns.length > 0 &&
                    " (the last selected column is unpaired)"}
                  {ttestMatrixPairMode === "suffix" &&
                    ttestMatrixFamily === 0 &&
                    " — no names share a gene/block; try All pairs or consecutive"}
                </span>
              </label>
            )}
          </>
        )}

        {sourceMode === "columns" && def.mode === "repeated" && (
          <>
            <ColumnChecklist
              label={def.roleLabels[0]}
              columns={columns}
              selected={selection.many}
              onChange={(many) => setSelection({ ...selection, many })}
            />
            <ColumnSelect
              label={def.roleLabels[1]}
              columns={columns}
              value={selection.subject ?? null}
              onChange={(subject) => setSelection({ ...selection, subject })}
            />
          </>
        )}

        {sourceMode === "columns" && def.mode === "survival" && (
          <>
            <ColumnSelect
              label={def.roleLabels[0]}
              columns={columns}
              value={selection.time}
              onChange={(time) => setSelection({ ...selection, time })}
            />
            <ColumnSelect
              label={def.roleLabels[1]}
              columns={columns}
              value={selection.status}
              onChange={(status) => setSelection({ ...selection, status })}
            />
            <ColumnSelect
              label={def.roleLabels[2]}
              columns={columns}
              value={selection.group}
              onChange={(group) => setSelection({ ...selection, group })}
              allowNone
            />
            {def.id === "cox" && (
              <ColumnChecklist
                label={def.roleLabels[3]}
                columns={columns.filter((column) => column.kind !== "label")}
                selected={selection.many}
                onChange={(many) => setSelection({ ...selection, many })}
              />
            )}
          </>
        )}

        <div className="parameter-grid">
          {def.supportsNlregModel && (
            <>
              <label className="field">
                <span className="field-label">Model</span>
                <select
                  value={options.nlregModelExtended ?? options.nlregModel}
                  onChange={(event) => {
                    const model = event.target.value as NonNullable<
                      AnalysisOptions["nlregModelExtended"]
                    >;
                    if (model === "custom") {
                      const first = equations[0];
                      setOptions({
                        ...options,
                        nlregModelExtended: "custom",
                        customEquationId:
                          options.customEquationId ?? first?.id,
                        customEquation:
                          options.customEquation ?? first?.equation,
                        customStarts: undefined,
                      });
                    } else if (
                      model === "quadratic" ||
                      model === "gaussian" ||
                      model === "twoPhaseDecay" ||
                      model === "twoSiteBinding" ||
                      model === "allostericSigmoid"
                    ) {
                      setOptions({
                        ...options,
                        nlregModelExtended: model,
                      });
                    } else {
                      setOptions({
                        ...options,
                        nlregModel: model,
                        nlregModelExtended: undefined,
                      });
                    }
                  }}
                >
                  <option value="fourPL">Four-parameter logistic (4PL)</option>
                  <option value="exponentialDecay">Exponential decay</option>
                  <option value="oneSiteBinding">One-site binding</option>
                  <option value="quadratic">Quadratic</option>
                  <option value="gaussian">Gaussian</option>
                  <option value="twoPhaseDecay">Two-phase decay</option>
                  <option value="twoSiteBinding">Two-site binding</option>
                  <option value="allostericSigmoid">
                    Allosteric sigmoid (Hill)
                  </option>
                  <option value="custom">Custom…</option>
                </select>
              </label>
              {customModel && (
                <>
                  <label className="field">
                    <span className="field-label">Project equation</span>
                    <select
                      value={options.customEquationId ?? ""}
                      onChange={(event) =>
                        chooseCustomEquation(event.target.value)
                      }
                    >
                      <option value="">Choose an equation…</option>
                      {options.customEquationId !== undefined &&
                        selectedEquation === undefined && (
                          <option value={options.customEquationId}>
                            Saved equation (not in project)
                          </option>
                        )}
                      {equations.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.name}
                        </option>
                      ))}
                    </select>
                    <span className="field-hint">
                      {equations.length === 0
                        ? "Create one with the Equations toolbar button."
                        : "Equations are managed with the Equations toolbar button."}
                    </span>
                  </label>
                  {customEquation.trim() !== "" && (
                    <label className="field">
                      <span className="field-label">Formula</span>
                      <code className="equation-formula">{customEquation}</code>
                    </label>
                  )}
                  {customParameterInfo.error !== "" && (
                    <span className="field-hint">
                      {customParameterInfo.error}
                    </span>
                  )}
                  {customParameterInfo.names.map((name) => (
                    <label className="field" key={name}>
                      <span className="field-label">Start: {name}</span>
                      <input
                        type="number"
                        step="any"
                        placeholder="1 (default)"
                        value={options.customStarts?.[name] ?? ""}
                        onChange={(event) =>
                          setCustomStart(name, event.target.value)
                        }
                      />
                    </label>
                  ))}
                </>
              )}
            </>
          )}
          {def.supportsErrorRatio && (
            <label className="field">
              <span className="field-label">Error ratio (λ)</span>
              <input
                type="number"
                min={0.000001}
                step="any"
                value={options.errorRatio ?? 1}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    errorRatio: Number(event.target.value),
                  })
                }
              />
              <span className="field-hint">
                Ratio of error variances B/A; 1 gives orthogonal
                (Deming) regression.
              </span>
            </label>
          )}
          {def.supportsExpectedType && (
            <label className="field">
              <span className="field-label">Expected values</span>
              <select
                value={options.expectedType ?? "auto"}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    expectedType:
                      event.target.value === "counts"
                        ? "counts"
                        : event.target.value === "probabilities"
                          ? "probabilities"
                          : "auto",
                  })
                }
              >
                <option value="auto">Auto-detect counts or probabilities</option>
                <option value="counts">Expected counts</option>
                <option value="probabilities">Probabilities</option>
              </select>
            </label>
          )}
          {def.supportsCiWidth && (
            <label className="field">
              <span className="field-label">Confidence level (%)</span>
              <input
                type="number"
                min={50}
                max={99.9}
                step={0.1}
                value={options.ciWidth}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    ciWidth: Number(event.target.value),
                  })
                }
              />
            </label>
          )}
          {def.supportsTails && (
            <label className="field">
              <span className="field-label">Tails</span>
              <select
                value={options.tails}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    tails: Number(event.target.value),
                  })
                }
              >
                <option value={2}>Two-sided</option>
                <option value={1}>One-sided</option>
              </select>
            </label>
          )}
          {def.supportsMu && (
            <label className="field">
              <span className="field-label">Hypothesized value (μ)</span>
              <input
                type="number"
                step="any"
                value={options.mu}
                onChange={(event) =>
                  setOptions({ ...options, mu: Number(event.target.value) })
                }
              />
            </label>
          )}
          {def.supportsCorrelationMethod && (
            <label className="field">
              <span className="field-label">Method</span>
              <select
                value={options.correlationMethod}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    correlationMethod:
                      event.target.value === "spearman"
                        ? "spearman"
                        : "pearson",
                  })
                }
              >
                <option value="pearson">Pearson</option>
                <option value="spearman">Spearman</option>
              </select>
            </label>
          )}
          {def.supportsLinregDegree && (
            <label className="field">
              <span className="field-label">Polynomial degree</span>
              <select
                value={options.linregDegree ?? 1}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    linregDegree: Number(
                      event.target.value,
                    ) as AnalysisOptions["linregDegree"],
                  })
                }
              >
                <option value={1}>1 (linear)</option>
                <option value={2}>2 (quadratic)</option>
                <option value={3}>3 (cubic)</option>
                <option value={4}>4 (quartic)</option>
              </select>
            </label>
          )}
          {def.supportsPosthoc && (
            <label className="field">
              <span className="field-label">Post-hoc comparisons</span>
              <select
                value={options.anovaPosthoc ?? "default"}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    anovaPosthoc: event.target
                      .value as AnalysisOptions["anovaPosthoc"],
                  })
                }
              >
                <option value="default">Method default (Tukey)</option>
                <option value="tukey">Tukey HSD</option>
                <option value="dunnett">
                  Dunnett (vs first group)
                </option>
                <option value="none">None</option>
              </select>
            </label>
          )}
          {def.supportsPAdj && (
            <label className="field">
              <span className="field-label">p-value adjustment</span>
              <select
                value={pAdjValue(options)}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === "by" || value === "hochberg") {
                    setOptions({
                      ...options,
                      pAdjExtended: value,
                    });
                  } else {
                    setOptions({
                      ...options,
                      pAdj: value as AnalysisOptions["pAdj"],
                      pAdjExtended: undefined,
                    });
                  }
                }}
              >
                <option value="default">Method default</option>
                {(def.pAdjMethods ?? []).includes("tukey") && (
                  <option value="tukey">Tukey HSD</option>
                )}
                {(def.pAdjMethods ?? []).includes("holm") && (
                  <option value="holm">Holm</option>
                )}
                {(def.pAdjMethods ?? []).includes("hochberg") && (
                  <option value="hochberg">Hochberg</option>
                )}
                {(def.pAdjMethods ?? []).includes("bonferroni") && (
                  <option value="bonferroni">Bonferroni</option>
                )}
                {(def.pAdjMethods ?? []).includes("bh") && (
                  <option value="bh">Benjamini–Hochberg (FDR)</option>
                )}
                {(def.pAdjMethods ?? []).includes("by") && (
                  <option value="by">Benjamini–Yekutieli (FDR)</option>
                )}
                {(def.pAdjMethods ?? []).includes("none") && (
                  <option value="none">None</option>
                )}
              </select>
            </label>
          )}
          {def.supportsPcaScale && (
            <label className="field">
              <span className="field-label">Scaling</span>
              <select
                value={options.pcaScale ?? "none"}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    pcaScale:
                      event.target.value === "unit" ? "unit" : "none",
                  })
                }
              >
                <option value="none">Center only (covariance)</option>
                <option value="unit">
                  Scale to unit variance (correlation)
                </option>
              </select>
            </label>
          )}
          {def.supportsLeveneCenter && (
            <label className="field">
              <span className="field-label">Group center</span>
              <select
                value={options.leveneCenter ?? "median"}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    leveneCenter:
                      event.target.value === "mean" ? "mean" : "median",
                  })
                }
              >
                <option value="median">Median (Brown–Forsythe)</option>
                <option value="mean">Mean (Levene)</option>
              </select>
            </label>
          )}
          {def.supportsSmoothing && (
            <>
              <label className="field">
                <span className="field-label">Smoother</span>
                <select
                  value={options.smoothingMethod ?? "lowess"}
                  onChange={(event) =>
                    setOptions({
                      ...options,
                      smoothingMethod:
                        event.target.value === "spline" ? "spline" : "lowess",
                    })
                  }
                >
                  <option value="lowess">LOWESS</option>
                  <option value="spline">Cubic spline</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">LOWESS fraction</span>
                <input
                  type="number"
                  min={0.05}
                  max={1}
                  step={0.05}
                  value={options.smoothingFrac ?? 0.5}
                  disabled={
                    (options.smoothingMethod ?? "lowess") !== "lowess"
                  }
                  onChange={(event) =>
                    setOptions({
                      ...options,
                      smoothingFrac: Number(event.target.value),
                    })
                  }
                />
              </label>
              <label className="field">
                <span className="field-label">Fitted points</span>
                <input
                  type="number"
                  min={2}
                  max={10000}
                  step={1}
                  value={options.smoothingPoints ?? 100}
                  onChange={(event) =>
                    setOptions({
                      ...options,
                      smoothingPoints: Number(event.target.value),
                    })
                  }
                />
              </label>
            </>
          )}
          {def.supportsRunsMedian && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={options.runsMedian !== false}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    runsMedian: event.target.checked,
                  })
                }
              />
              <span>Split at the median (off = split at the mean)</span>
            </label>
          )}
          {def.supportsQ && (
            <label className="field">
              <span className="field-label">ROUT Q (FDR)</span>
              <input
                type="number"
                min={0.001}
                max={0.49}
                step={0.001}
                value={options.q ?? 0.01}
                onChange={(event) =>
                  setOptions({ ...options, q: Number(event.target.value) })
                }
              />
            </label>
          )}
          {def.supportsExact && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={options.exact === true}
                onChange={(event) =>
                  setOptions({ ...options, exact: event.target.checked })
                }
              />
              <span>
                {def.id === "mcnemar"
                  ? "Use exact binomial test"
                  : def.id.startsWith("ttest")
                    ? "Also report exact Wilcoxon companion"
                    : "Use exact p-value when available"}
              </span>
            </label>
          )}
          {def.supportsInteraction && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={options.interaction === true}
                onChange={(event) =>
                  setOptions({
                    ...options,
                    interaction: event.target.checked,
                  })
                }
              />
              <span>Include covariate × group interaction</span>
            </label>
          )}
          {def.supportsWelch && (
            <label className="checkbox-row welch-row">
              <input
                type="checkbox"
                checked={options.welch}
                onChange={(event) =>
                  setOptions({ ...options, welch: event.target.checked })
                }
              />
              <span>Welch correction (unequal variances)</span>
            </label>
          )}
        </div>

        {error !== null && (
          <div className="error-banner" role="alert">
            <strong>Analysis failed</strong>
            <p>{error}</p>
          </div>
        )}

        <footer className="modal-footer">
          <button type="button" onClick={onClose} disabled={running}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              void run();
            }}
            disabled={running}
          >
            {running ? "Running…" : "Run analysis"}
          </button>
        </footer>
      </div>
    </Modal>
  );
}