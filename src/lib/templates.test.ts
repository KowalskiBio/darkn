// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  createDefaultGraphStyle,
  resolveGraphStyle,
  withYError,
} from "./graphs";
import {
  createEmptyGraphSpec,
  type GraphAnnotation,
  type GraphSpec,
} from "./model";
import {
  applyTemplate,
  deleteTemplate,
  exportTemplates,
  importTemplates,
  listTemplates,
  saveTemplate,
  TEMPLATE_STORAGE_KEY,
} from "./templates";

function makeSpec(overrides: Partial<GraphSpec> = {}): GraphSpec {
  return {
    ...createEmptyGraphSpec("scatter"),
    xColumnId: "x-column",
    yColumnIds: ["y-one", "y-two"],
    timeColumnId: "time-column",
    statusColumnId: "status-column",
    groupColumnId: "group-column",
    linkedResultId: "result-1",
    survival: { cached: true },
    ...overrides,
  };
}

function styledSpec(
  graphType: GraphSpec["graphType"],
  stylePatch: {
    palette?: "colorblind" | "grayscale" | "classic";
    markerSize?: number;
    xTitle?: string;
    titleText?: string;
  } = {},
  annotations: GraphAnnotation[] = [],
): GraphSpec {
  const style = createDefaultGraphStyle();
  style.series = {
    ...style.series,
    palette: stylePatch.palette ?? style.series.palette,
    markerSize: stylePatch.markerSize ?? style.series.markerSize,
  };
  style.xAxis = { ...style.xAxis, title: stylePatch.xTitle ?? "" };
  style.title = { ...style.title, text: stylePatch.titleText ?? "" };
  return makeSpec({
    graphType,
    style,
    annotations,
  });
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("template library persistence", () => {
  it("saves the presentation portion of a graph and lists it", () => {
    const template = saveTemplate(
      "  Publication style  ",
      styledSpec(
        "line",
        { palette: "classic", markerSize: 14, titleText: "Do not copy" },
        [{ kind: "text", x: 1, y: 2, text: "p < 0.05" }],
      ),
    );

    expect(template.name).toBe("Publication style");
    expect(template.graphType).toBe("line");
    expect(template.annotations).toEqual([
      { kind: "text", x: 1, y: 2, text: "p < 0.05" },
    ]);
    expect(template.style.series.palette).toBe("classic");
    expect(template.style.series.markerSize).toBe(14);
    // The graph title is deliberately not part of a template.
    expect(template.style.title.text).toBe("");
    expect(template).not.toHaveProperty("xColumnId");
    expect(template).not.toHaveProperty("yColumnIds");

    const stored = JSON.parse(
      window.localStorage.getItem(TEMPLATE_STORAGE_KEY) ?? "[]",
    ) as unknown[];
    expect(stored).toHaveLength(1);
    expect(listTemplates()).toHaveLength(1);
  });

  it("deletes templates and keeps localStorage in sync", () => {
    const first = saveTemplate("First", makeSpec());
    const second = saveTemplate("Second", makeSpec());

    deleteTemplate(first.id);

    expect(listTemplates().map((template) => template.name)).toEqual([
      "Second",
    ]);
    const stored = JSON.parse(
      window.localStorage.getItem(TEMPLATE_STORAGE_KEY) ?? "[]",
    ) as { id: string }[];
    expect(stored.map((template) => template.id)).toEqual([second.id]);
  });
});

describe("applyTemplate", () => {
  it("overrides style and annotations while preserving data bindings", () => {
    const target = styledSpec(
      "scatter",
      {
        palette: "grayscale",
        markerSize: 3,
        xTitle: "Target X",
        titleText: "Target title",
      },
      [{ kind: "text", x: 0, y: 0, text: "target note" }],
    );
    const source = withYError(
      styledSpec(
        "bar",
        {
          palette: "classic",
          markerSize: 19,
          xTitle: "Template X",
          titleText: "Template title",
        },
        [
          {
            kind: "arrow",
            x: 1,
            y: 2,
            x2: 3,
            y2: 4,
            text: "template note",
          },
        ],
      ),
      "sem",
    );
    const template = saveTemplate("House style", source);

    const applied = applyTemplate(target, template);

    expect(applied.graphType).toBe("bar");
    expect(applied.style?.series.palette).toBe("classic");
    expect(applied.style?.series.markerSize).toBe(19);
    expect(applied.style?.xAxis.title).toBe("Template X");
    expect(applied.yError).toBe("sem");
    expect(applied.annotations).toEqual(source.annotations);

    // Data bindings, cached payloads, and the target title stay put.
    expect(applied.xColumnId).toBe("x-column");
    expect(applied.yColumnIds).toEqual(["y-one", "y-two"]);
    expect(applied.timeColumnId).toBe("time-column");
    expect(applied.statusColumnId).toBe("status-column");
    expect(applied.groupColumnId).toBe("group-column");
    expect(applied.linkedResultId).toBe("result-1");
    expect(applied.survival).toEqual({ cached: true });
    expect(applied.style?.title.text).toBe("Target title");

    // Applying is non-mutating.
    expect(target.style?.series.palette).toBe("grayscale");
    expect(target.style?.series.markerSize).toBe(3);
    expect(target.annotations).toEqual([
      { kind: "text", x: 0, y: 0, text: "target note" },
    ]);
    expect(resolveGraphStyle(target).series.palette).toBe("grayscale");
  });

  it("falls back to template defaults for a partial imported style", () => {
    const target = styledSpec("scatter", { palette: "classic" });
    const applied = applyTemplate(target, {
      id: "partial",
      name: "Partial",
      createdAt: new Date(0).toISOString(),
      graphType: "scatter",
      style: {
        ...createDefaultGraphStyle(),
        series: {
          ...createDefaultGraphStyle().series,
          palette: "grayscale",
        },
      },
      annotations: [],
    });

    expect(applied.style?.series.palette).toBe("grayscale");
    expect(applied.xColumnId).toBe("x-column");
  });
});

describe("template export/import", () => {
  it("round-trips the library through JSON", () => {
    saveTemplate("Alpha", styledSpec("scatter", { palette: "classic" }));
    saveTemplate(
      "Beta",
      styledSpec("box", { markerSize: 11 }, [
        { kind: "rect", x: 0, y: 0, x2: 1, y2: 1 },
      ]),
    );
    const exported = exportTemplates();

    for (const template of listTemplates()) {
      deleteTemplate(template.id);
    }
    expect(listTemplates()).toEqual([]);

    const result = importTemplates(exported);

    expect(result.imported).toBe(2);
    expect(result.total).toBe(2);
    const names = listTemplates().map((template) => template.name);
    expect(names).toEqual(["Alpha", "Beta"]);
    expect(listTemplates()[1].annotations).toEqual([
      { kind: "rect", x: 0, y: 0, x2: 1, y2: 1 },
    ]);
  });

  it("merges by id and suffixes duplicate names", () => {
    const original = saveTemplate("Alpha", makeSpec());
    const renamed = {
      ...original,
      name: "Renamed",
      createdAt: new Date(1).toISOString(),
    };
    const merged = importTemplates(JSON.stringify([renamed]));
    expect(merged.total).toBe(1);
    expect(listTemplates()[0].name).toBe("Renamed");

    const payload = JSON.stringify([
      {
        id: "import-1",
        name: "Renamed",
        createdAt: new Date(2).toISOString(),
        graphType: "bar",
        style: createDefaultGraphStyle(),
        annotations: [],
      },
      {
        id: "import-2",
        name: "Renamed",
        createdAt: new Date(3).toISOString(),
        graphType: "bar",
        style: createDefaultGraphStyle(),
        annotations: [],
      },
    ]);
    const result = importTemplates(payload);

    expect(result.imported).toBe(2);
    expect(result.total).toBe(3);
    expect(listTemplates().map((template) => template.name)).toEqual([
      "Renamed",
      "Renamed (2)",
      "Renamed (3)",
    ]);
  });

  it("ignores malformed JSON without damaging the library", () => {
    saveTemplate("Keep me", makeSpec());
    const result = importTemplates("{not json");

    expect(result).toEqual({ imported: 0, total: 1 });
    expect(listTemplates().map((template) => template.name)).toEqual([
      "Keep me",
    ]);
  });
});