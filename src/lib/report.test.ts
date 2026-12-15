import { describe, expect, it } from "vitest";
import { flattenResult, resultsToCSV } from "./exportUtils";
import {
  createEmptyGraphSpec,
  type Project,
  type Sheet,
  type SheetData,
} from "./model";
import {
  buildProjectReport,
  escapeHtml,
  renderResultOutput,
  summarizeParams,
} from "./report";

const GENERATED_AT = new Date("2026-12-15T10:00:00.000Z");

function projectWith(name: string, sheets: Sheet[]): Project {
  return {
    version: 1,
    id: "project-1",
    name,
    created_at: "2026-12-15T09:00:00.000Z",
    sheets,
  };
}

function dataSheet(rowCount: number): SheetData {
  return {
    type: "Data",
    id: "data-1",
    title: "Dose table",
    tableKind: "xy",
    columns: [
      {
        id: "col-x",
        title: "Dose",
        kind: "x",
        values: Array.from({ length: rowCount }, (_, index) => index),
      },
      {
        id: "col-y",
        title: "Response",
        kind: "y",
        values: Array.from(
          { length: rowCount },
          (_, index) => `row-${index}`,
        ),
      },
    ],
  };
}

describe("buildProjectReport", () => {
  it("renders mixed sheets with a header, data, results, and graph note", () => {
    const project = projectWith("Mixed & demo", [
      dataSheet(2),
      {
        type: "Results",
        id: "results-1",
        title: "Dose results",
        analysis: {
          method: "linreg",
          tableId: "data-1",
          params: { x: [0, 1], y: [2, 3], ciWidth: 95 },
        },
        output: { slope: 2, intercept: 1, rSquared: 0.99 },
      },
      {
        type: "Graph",
        id: "graph-1",
        title: "Dose graph",
        tableId: "data-1",
        spec: createEmptyGraphSpec("scatter"),
      },
    ]);

    const html = buildProjectReport(project, GENERATED_AT);

    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("<h1>Mixed &amp; demo</h1>");
    expect(html).toContain(
      "Generated 2026-12-15T10:00:00.000Z · 3 sheets",
    );
    expect(html).toContain("Data · XY · 2 rows × 2 columns");
    expect(html).toContain(
      '<th scope="row">Dose</th><td>X</td>',
    );
    expect(html).toContain(
      '<th scope="row">Response</th><td>Y</td>',
    );
    expect(html).toContain("Results · Linear regression");
    expect(html).toContain(
      '<th scope="row">ciWidth</th><td>95</td>',
    );
    expect(html).toContain(
      '<th scope="row">slope</th><td>2</td>',
    );
    expect(html).toContain("Graph · Scatter");
    expect(html).toContain("See the interactive graph in darkn.");
    expect(html).toContain("@media print");

    const dataAt = html.indexOf("Dose table");
    const resultsAt = html.indexOf("Dose results");
    const graphAt = html.indexOf("Dose graph");
    expect(dataAt).toBeGreaterThan(-1);
    expect(resultsAt).toBeGreaterThan(dataAt);
    expect(graphAt).toBeGreaterThan(resultsAt);
  });

  it("caps data previews at 25 rows and reports the remainder", () => {
    const html = buildProjectReport(
      projectWith("Long table", [dataSheet(30)]),
      GENERATED_AT,
    );

    expect(html).toContain("<td>row-24</td>");
    expect(html).not.toContain("<td>row-25</td>");
    expect(html).toContain("… 5 more rows");
  });

  it("escapes HTML in titles and cells", () => {
    const project = projectWith("<script>alert('x')</script>", [
      {
        type: "Data",
        id: "data-1",
        title: "A <b>table</b>",
        tableKind: "column",
        columns: [
          {
            id: "col-1",
            title: "Values",
            kind: "y",
            values: ["<em>&\"'"],
          },
        ],
      },
    ]);
    const html = buildProjectReport(project, GENERATED_AT);

    expect(html).toContain(
      "<h1>&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;</h1>",
    );
    expect(html).toContain("<h2>A &lt;b&gt;table&lt;/b&gt;</h2>");
    expect(html).toContain(
      "<td>&lt;em&gt;&amp;&quot;&#39;</td>",
    );
  });
});

describe("result report flattening", () => {
  it("uses the same flattened cell text as the CSV export, HTML-escaped", () => {
    const payload = {
      method: "Example, two-sided",
      note: 'He said "hello"',
      table: [
        { name: "A", value: 1 },
        { name: "B,2", value: 2 },
      ],
    };
    const project = projectWith("Parity", [
      {
        type: "Results",
        id: "results-1",
        title: "Quoted output",
        analysis: {
          method: "ttestUnpaired",
          tableId: "missing",
          params: { a: [1], b: [2] },
        },
        output: payload,
      },
    ]);

    const html = buildProjectReport(project, GENERATED_AT);
    const csv = resultsToCSV(payload);

    // CSV needs delimiter/quote escaping; the report must not reuse that
    // escaping, only the same flattened values.
    expect(csv).toContain('"Example, two-sided"');
    expect(csv).toContain('"He said ""hello"""');
    expect(html).toContain("Example, two-sided");
    expect(html).toContain("He said &quot;hello&quot;");
    expect(html).not.toContain("&quot;Example, two-sided&quot;");
    expect(html).not.toContain(
      "&quot;He said &quot;&quot;hello&quot;&quot;&quot;",
    );

    for (const section of flattenResult(payload)) {
      for (const row of section.rows) {
        for (const cell of row) {
          if (cell !== "") {
            expect(html).toContain(escapeHtml(cell));
          }
        }
      }
    }
  });

  it("renders array-of-record sections with a header row", () => {
    const html = renderResultOutput({
      groupStats: [
        { name: "A", n: 3, mean: 1.5 },
        { name: "B", n: 4, mean: 2.5 },
      ],
    });

    expect(html).toContain(
      '<thead><tr><th scope="col">name</th><th scope="col">n</th><th scope="col">mean</th></tr></thead>',
    );
    expect(html).toContain(
      "<tbody><tr><td>A</td><td>3</td><td>1.5</td></tr>",
    );
  });

  it("does not treat matrix data as a header row", () => {
    const html = renderResultOutput({
      matrix: [
        [1, 2],
        [3, 4],
      ],
    });

    expect(html).not.toContain("<thead>");
    expect(html).toContain(
      "<tbody><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></tbody>",
    );
  });

  it("renders nested columnar records with a header row", () => {
    const html = renderResultOutput({
      model: {
        groupStats: {
          name: ["A", "B"],
          n: [3, 4],
        },
      },
    });

    expect(html).toContain("<h3>model.groupStats</h3>");
    expect(html).toContain(
      '<thead><tr><th scope="col">name</th><th scope="col">n</th></tr></thead>',
    );
  });
});

describe("summarizeParams", () => {
  it("keeps short values and condenses long vectors and group lists", () => {
    expect(
      summarizeParams({
        groups: [
          { name: "Control", values: [1, 2, 3] },
          { name: "Treated", values: [4, 5, 6] },
        ],
        ciWidth: 95,
        values: [1, 2, 3, 4, 5, 6, 7, 8, 9],
        exact: true,
      }),
    ).toEqual([
      ["groups", "Control, Treated"],
      ["ciWidth", "95"],
      ["values", "9 values"],
      ["exact", "true"],
    ]);
  });

  it("returns no rows for non-record params", () => {
    expect(summarizeParams(null)).toEqual([]);
    expect(summarizeParams([1, 2])).toEqual([]);
  });
});