import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPTIONS,
  analysisSourceFor,
  buildAnalysisRequest,
  buildCustomFitParams,
  customEquationParameterNames,
  methodById,
  type AnalysisOptions,
  type AnalysisSelection,
} from "./analysis";
import {
  createDataTable,
  type EquationDef,
  type SheetData,
  type SheetResults,
} from "./model";
import {
  buildRefreshRequest,
  inferAnalysisSource,
} from "../state/refresh";

function expectEquationError(equation: string, token: string): void {
  let caught: unknown;
  try {
    customEquationParameterNames(equation);
  } catch (error: unknown) {
    caught = error;
  }
  expect(caught, `equation should reject: ${equation}`).toBeInstanceOf(Error);
  expect((caught as Error).message).toContain(`'${token}'`);
}

describe("custom equation validation", () => {
  it("maps the hidden execution method back to nonlinear regression", () => {
    expect(methodById("customFit")?.id).toBe("nlreg");
  });

  it("returns parameter names in first-appearance order", () => {
    expect(customEquationParameterNames("Vmax * x / (Km + x)")).toEqual([
      "Vmax",
      "Km",
    ]);
    expect(
      customEquationParameterNames(
        "baseline + amplitude * sin(2 * pi * frequency * x + phase)",
      ),
    ).toEqual(["baseline", "amplitude", "frequency", "phase"]);
    expect(
      customEquationParameterNames("offset + scale * log(x + shift, 2)"),
    ).toEqual(["offset", "scale", "shift"]);
    expect(customEquationParameterNames("a + b * a")).toEqual(["a", "b"]);
  });

  it("supports the allowed arithmetic and function grammar", () => {
    expect(() =>
      customEquationParameterNames(
        "(a + b * x^2) / (1 + exp(-k * x)) + sqrt(abs(x))",
      ),
    ).not.toThrow();
    expect(() =>
      customEquationParameterNames("a + log10(x) + log2(x) + atan(x)"),
    ).not.toThrow();
  });

  it("rejects unsafe, unsupported, and reserved syntax with a token", () => {
    expectEquationError('system("x")', "system");
    expectEquationError('eval(parse(text = "1 + 1"))', "eval");
    expectEquationError("x ~ y", "~");
    expectEquationError("x <- 1", "<-");
    expectEquationError("a = 1", "=");
    expectEquationError("`+` (1, 2)", "`");
    expectEquationError('"x" + y', '"x"');
    expectEquationError("log(x, base = 2)", "base");
    expectEquationError("x + exp", "exp");
    expectEquationError("x + ...", "...");
    expectEquationError("x + ..1", "..1");
    expectEquationError("x ** 2", "**");
    expectEquationError("if (x > 0) x else 1", "if");
    expectEquationError("x + unknown_fn(x)", "unknown_fn");
    expectEquationError("x + exp(x, 2)", "exp");
    expectEquationError("x + pi()", "pi");
  });

  it("requires at least one fitted parameter", () => {
    expect(() => customEquationParameterNames("x + pi")).toThrow(
      /at least one parameter/,
    );
    expect(() => customEquationParameterNames("")).toThrow(/empty/);
  });
});

describe("customFit request building", () => {
  const x = [0, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20];
  const y = [0, 1.8, 3.3, 8, 17, 31, 55, 70, 83];
  const equation = "Vmax * x / (Km + x)";
  const def: EquationDef = {
    id: "eq-mm",
    name: "Michaelis–Menten",
    equation,
    createdAt: new Date(0).toISOString(),
  };

  it("validates starts and numeric inputs", () => {
    expect(buildCustomFitParams(x, y, equation, { Vmax: 100, Km: 5 })).toEqual({
      x,
      y,
      equation,
      starts: { Vmax: 100, Km: 5 },
      ciWidth: 95,
    });
    expect(buildCustomFitParams(x, y, equation)).not.toHaveProperty("starts");
    expect(() =>
      buildCustomFitParams(x, y, equation, { Vmax: 100, unknown: 1 }),
    ).toThrow(/unknown/i);
    expect(() =>
      buildCustomFitParams(x, y, equation, { Vmax: Number.NaN }),
    ).toThrow(/finite/);
    expect(() => buildCustomFitParams([1, 2], [1, 2], equation)).toThrow(
      /at least 3/,
    );
    expect(() => buildCustomFitParams([1, 1, 1], [1, 2, 3], equation)).toThrow(
      /distinct/,
    );
    expect(() =>
      buildCustomFitParams(x, y, equation, {}, 100),
    ).toThrow(/confidence level/);
  });

  it("builds a customFit request and a refreshable source snapshot", () => {
    const base = createDataTable("xy", 1);
    const xColumn = { ...base.columns[0], values: x };
    const yColumn = { ...base.columns[1], values: y };
    const table: SheetData = {
      ...base,
      columns: [xColumn, yColumn],
    };
    const selection: AnalysisSelection = {
      primary: xColumn.id,
      secondary: yColumn.id,
      tertiary: null,
      many: [],
      time: null,
      status: null,
      group: null,
      subject: null,
      weights: null,
    };
    const options: AnalysisOptions = {
      ...DEFAULT_OPTIONS,
      nlregModelExtended: "custom",
      customEquationId: def.id,
      customEquation: def.equation,
      customStarts: { Vmax: 100, Km: 5 },
    };
    const method = methodById("nlreg");
    expect(method).toBeDefined();
    if (method === undefined) {
      return;
    }

    const request = buildAnalysisRequest(method, table, selection, options, [
      def,
    ]);
    expect(request.method).toBe("customFit");
    expect(request.params).toMatchObject({
      x,
      y,
      equation,
      starts: { Vmax: 100, Km: 5 },
      ciWidth: 95,
    });

    const source = analysisSourceFor(method, selection, options);
    expect(source).not.toBeNull();
    expect(source?.options).toMatchObject({
      nlregModelExtended: "custom",
      customEquationId: def.id,
      customEquation: equation,
      customStarts: { Vmax: 100, Km: 5 },
    });
    expect(source?.selection.primary).toBe(xColumn.id);

    const result: SheetResults = {
      type: "Results",
      id: "result-custom",
      title: "Custom fit",
      analysis: {
        method: request.method,
        tableId: table.id,
        params: request.params,
        source: source ?? undefined,
      },
      output: null,
    };
    const withoutSource: SheetResults = {
      ...result,
      analysis: { ...result.analysis, source: undefined },
    };
    const inferred = inferAnalysisSource(withoutSource, table);
    expect(inferred?.selection).toMatchObject({
      primary: xColumn.id,
      secondary: yColumn.id,
    });
    expect(inferred?.options).toMatchObject({
      nlregModelExtended: "custom",
      customEquation: equation,
      customStarts: { Vmax: 100, Km: 5 },
    });
    const edited: SheetData = {
      ...table,
      columns: [
        { ...xColumn, values: [1, 2, 3, 4, 5] },
        { ...yColumn, values: [2, 4, 5, 4, 5] },
      ],
    };
    // Refresh uses the persisted equation snapshot, not an edited library
    // entry, so an existing result stays reproducible.
    const refreshed = buildRefreshRequest(result, edited, [
      { ...def, equation: "Vmax * x / (Km + x) + 999" },
    ]);
    expect(refreshed.method).toBe("customFit");
    expect(refreshed.params).toMatchObject({
      x: [1, 2, 3, 4, 5],
      y: [2, 4, 5, 4, 5],
      equation,
      starts: { Vmax: 100, Km: 5 },
    });
  });

  it("falls back to the selected project equation when no snapshot exists", () => {
    const base = createDataTable("xy", 1);
    const xColumn = { ...base.columns[0], values: [1, 2, 3, 4] };
    const yColumn = { ...base.columns[1], values: [2, 4, 6, 8] };
    const table: SheetData = { ...base, columns: [xColumn, yColumn] };
    const method = methodById("nlreg");
    if (method === undefined) {
      throw new Error("nlreg method missing");
    }
    const options: AnalysisOptions = {
      ...DEFAULT_OPTIONS,
      nlregModelExtended: "custom",
      customEquationId: def.id,
    };
    const request = buildAnalysisRequest(
      method,
      table,
      {
        primary: xColumn.id,
        secondary: yColumn.id,
        tertiary: null,
        many: [],
        time: null,
        status: null,
        group: null,
        subject: null,
        weights: null,
      },
      options,
      [def],
    );
    expect(request.method).toBe("customFit");
    expect(request.params.equation).toBe(equation);
  });
});
