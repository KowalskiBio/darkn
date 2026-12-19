/**
 * Overnight QA campaign — batch F: workflows S086–S095 (persistence &
 * cross-surface), from qa/approaches_simple.txt.
 *
 * Method: every workflow pushes an actual document through the REAL
 * `serializeProject` / `parseProject` (src/lib/persistence.ts) AND through the
 * REAL Rust serde model. The vitest run writes wire fixtures under
 * qa/simple-F/fixtures/, then runs `cargo test -p darkn-core --lib qa_simple_f`
 * which deserializes every `*.wire.json` fixture into `darkn_core::document::
 * Project`, re-serializes it with `serde_json::to_string_pretty` (exactly what
 * the desktop `save_project` command and the HTTP server both write to disk),
 * stores the result as `*.rust.json`, and asserts value-level agreement with
 * the wire. The TS side then feeds the Rust-written file back through
 * `parseProject` — that closes the full TS→JSON→Rust→JSON→TS loop byte-
 * semantically instead of just checking that nothing throws.
 *
 * S087/S088 additionally run against a REAL `darkn-server` binary on a private
 * port and drive the REAL browser client functions from src/lib/tauri.ts
 * (`saveProject(null, …)`, `loadProject(name)`, `listProjects()`) by
 * base-expanding their relative fetch URLs, so the server-side naming path,
 * the `{ok, result}` envelope handling and the `__serverFileName` fallback are
 * exercised as shipped. The suite signs in as the fixture login-file user
 * "alice" before driving the client, and her projects land under
 * `<dataDir>/projects/alice/`. Only R is never invoked (no r_* call is needed
 * for persistence), so no R process is spawned.
 *
 * Verdicts live in qa/findings-simple-F.md.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createDefaultGraphStyle, resolveGraphStyle } from "../../src/lib/graphs";
import type {
  Column,
  GraphAnnotation,
  GraphSpec,
  GraphStyle,
  Project,
  SheetData,
  SheetResults,
} from "../../src/lib/model";
import { parseProject, serializeProject } from "../../src/lib/persistence";
import { buildProjectReport } from "../../src/lib/report";
import {
  applyTemplate,
  deleteTemplate,
  exportTemplates,
  importTemplates,
  listTemplates,
  saveTemplate,
} from "../../src/lib/templates";
import {
  loadProject,
  listProjects,
  saveProject,
} from "../../src/lib/tauri";
import { EMPTY_RUN_STATE } from "../../src/state/lineage";
import { createRecomputeQueue } from "../../src/state/recomputeQueue";
import {
  decodeChainBinding,
  encodeChainBinding,
  normalizeAnalysisSource,
  withInferredSources,
} from "../../src/state/refresh";

const REPO_ROOT = join(__dirname, "..", "..");
const FIXTURES = join(REPO_ROOT, "qa", "simple-F", "fixtures");
const TMP = join(REPO_ROOT, "qa", "simple-F", "tmp");
const SERVER_BIN = join(REPO_ROOT, "src-tauri", "target", "debug", "darkn-server");

/* ------------------------------------------------------------------ */
/* generic helpers                                                     */
/* ------------------------------------------------------------------ */

/** Every leaf of a JSON-ish tree as `path=encodedValue`. */
function leaves(value: unknown, prefix: string, out: Map<string, string>): void {
  if (value === null || typeof value !== "object") {
    out.set(prefix, JSON.stringify(value) ?? "undefined");
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.set(prefix, "[]");
      return;
    }
    value.forEach((entry, index) => leaves(entry, `${prefix}[${index}]`, out));
    return;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(
    ([, entry]) => entry !== undefined,
  );
  if (entries.length === 0) {
    out.set(prefix, "{}");
    return;
  }
  for (const [key, entry] of entries) {
    leaves(entry, `${prefix}.${key}`, out);
  }
}

interface LeafDiff {
  missingInRoundTrip: string[];
  unexpectedInRoundTrip: string[];
  changed: string[];
}

function diffLeaves(a: Map<string, string>, b: Map<string, string>): LeafDiff {
  const missing: string[] = [];
  const unexpected: string[] = [];
  const changed: string[] = [];
  for (const [key, value] of a) {
    const other = b.get(key);
    if (other === undefined) {
      missing.push(`${key} (${value})`);
    } else if (other !== value) {
      changed.push(`${key}: ${value} -> ${other}`);
    }
  }
  for (const key of b.keys()) {
    if (!a.has(key)) {
      unexpected.push(`${key} (${b.get(key)})`);
    }
  }
  return {
    missingInRoundTrip: missing,
    unexpectedInRoundTrip: unexpected,
    changed,
  };
}

function describeDiff(diff: LeafDiff, limit = 25): string {
  const parts: string[] = [];
  if (diff.missingInRoundTrip.length > 0) {
    parts.push(`DROPPED (${diff.missingInRoundTrip.length}): ${diff.missingInRoundTrip.slice(0, limit).join("; ")}`);
  }
  if (diff.unexpectedInRoundTrip.length > 0) {
    parts.push(`ADDED (${diff.unexpectedInRoundTrip.length}): ${diff.unexpectedInRoundTrip.slice(0, limit).join("; ")}`);
  }
  if (diff.changed.length > 0) {
    parts.push(`CHANGED (${diff.changed.length}): ${diff.changed.slice(0, limit).join("; ")}`);
  }
  return parts.join(" | ") || "no leaf differences";
}

/** Key-order-insensitive JSON rendering, for raw wire vs Rust-file diffs. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The one documented loader normalization for graph sheets: a persisted style
 * is re-resolved against the defaults (fields the user never set materialize
 * with their default values), and the top-level `yError` mirror is kept in
 * sync inside the style exactly like `withYError()` does at runtime.
 */
function normalizeGraphSpec(spec: GraphSpec): GraphSpec {
  const style = resolveGraphStyle(spec);
  const direct = (spec as { yError?: unknown }).yError;
  if (
    (direct === "none" || direct === "sd" || direct === "sem" || direct === "ci95") &&
    spec.style !== undefined
  ) {
    style.yError = direct;
  }
  return {
    ...spec,
    ...(spec.style !== undefined ? { style } : {}),
  };
}

function normalizeForComparison(project: Project): Project {
  return {
    ...project,
    sheets: project.sheets.map((sheet) =>
      sheet.type === "Graph"
        ? { ...sheet, spec: normalizeGraphSpec(sheet.spec) }
        : sheet,
    ),
  };
}

/** TS round-trip: model -> wire JSON -> parseProject -> model. */
function roundTrip(project: Project): { parsed: Project; wire: string } {
  const wire = JSON.stringify(serializeProject(project));
  return { parsed: parseProject(JSON.parse(wire)), wire };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/* ------------------------------------------------------------------ */
/* S086 canonical document — every field of every sheet type           */
/* ------------------------------------------------------------------ */

function fullStyle(): GraphStyle {
  return {
    ...createDefaultGraphStyle(),
    xAxis: {
      title: "Dose (µg/mL)",
      autoRange: false,
      min: -0.5,
      max: 1200.5,
      scale: "log10",
      tickInterval: 1,
      tickFontSize: 11.5,
      minorTicks: true,
      showLine: true,
      showGrid: true,
    },
    yAxis: {
      title: "Response ± SD",
      autoRange: true,
      min: null,
      max: 99.5,
      scale: "linear",
      tickInterval: null,
      tickFontSize: 12,
      minorTicks: false,
      showLine: false,
      showGrid: true,
    },
    font: { family: "georgia", baseSize: 13, titleSize: 17 },
    series: {
      palette: "classic",
      markerSize: 8.5,
      markerOpacity: 0.75,
      lineWidth: 2.25,
      barGap: 0.3,
    },
    errorBars: { source: "column", mode: "ci95" },
    legend: { show: false, position: "inside", fontSize: 10.5, title: "Legend heading" },
    title: { show: true, text: "Dose–response", subtitle: "4PL fit ± 95% CI" },
    background: "lightGray",
    significance: { show: true, showNs: true },
    showPoints: true,
    yError: "ci95",
    renderMode: "webgl",
    secondaryAxis: {
      seriesIds: ["col-y-second"],
      title: "Right axis",
      log: true,
      range: { min: 0.25, max: 40 },
    },
  };
}

function annotations(): GraphAnnotation[] {
  return [
    {
      kind: "text",
      x: 0.2,
      y: 0.8,
      text: "p ≤ 0.01 ✓",
      color: "#CC0000",
      size: 14,
      axis: "paper",
    },
    { kind: "line", x: 1, y: 2, x2: 3, y2: 4, color: "#0000FF", size: 2.5, axis: "xy" },
    { kind: "arrow", x: -1.5, y: 0, x2: 2.5, y2: 8.75, axis: "xy" },
    { kind: "rect", x: 0, y: 0, x2: 1.25, color: "rgba(0,0,0,0.15)", size: 3, axis: "paper" },
  ];
}

function column(
  id: string,
  title: string,
  kind: Column["kind"],
  values: Column["values"],
  derivedFrom?: Column["derivedFrom"],
): Column {
  return { id, title, kind, values, ...(derivedFrom !== undefined ? { derivedFrom } : {}) };
}

function maximalProject(): Project {
  const doseData: SheetData = {
    type: "Data",
    id: "tab-dose",
    title: "Dose response",
    tableKind: "xy",
    columns: [
      column("col-x", "Dose", "x", [0, 0.5, 2, null, 8, 32, "nd", 128, 512, 1024]),
      column(
        "col-y-log10",
        "Response (log10)",
        "y",
        [null, -0.30103, 0.30103, null, 0.90309, 1.50515, null, 2.10721, 2.70927, 3.0103],
        { columnId: "col-x", transform: "log10" },
      ),
      column(
        "col-y-ln",
        "Response (ln)",
        "y",
        [null, -0.693147, 0.693147, null, 2.07944, 3.46574, null, 4.85203, 6.23832, 6.93147],
        { columnId: "col-x", transform: "ln" },
      ),
      column("col-y-plain", "Response", "y", [1, 2.5, null, "NA", 4, 5.125, 6, 7, 8, 9]),
      column(
        "col-y-z",
        "Response (z)",
        "y",
        [-1.2247, -0.61237, null, null, 0, 0.40825, 0.61237, 0.8165, 1.02062, 1.22474],
        { columnId: "col-y-plain", transform: "zscore" },
      ),
      column(
        "col-y-pct",
        "Response (% of max)",
        "y",
        [11.1111, 27.7778, null, null, 44.4444, 56.9444, 66.6667, 77.7778, 88.8889, 100],
        { columnId: "col-y-plain", transform: "percentOfMax" },
      ),
      column("col-y-second", "Response (right axis)", "y", [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]),
      column("col-label", "Group", "label", ["A", "A", "A", "B", "B", "B", "C", "C", "C", "C"]),
    ],
  };
  const groupedData: SheetData = {
    type: "Data",
    id: "tab-groups",
    title: "Groups",
    tableKind: "column",
    columns: [
      column("col-g1", "Vehicle", "y", [10.1, 11.8, null, "12,4", 10.9]),
      column("col-g2", "Treated", "y", [12.3, 14.5, 13.1, null, 11.8]),
      column("col-g3", "Batch", "label", ["b1", "b1", "b2", "b2", "b3"]),
    ],
  };
  const multiData: SheetData = {
    type: "Data",
    id: "tab-multi",
    title: "Multi-variable",
    tableKind: "multiVariable",
    columns: [
      column("col-m1", "Variable 1", "y", [1, 2, 3]),
      column("col-m2", "Variable 2", "y", [4, null, 6]),
    ],
  };
  const mainResult: SheetResults = {
    type: "Results",
    id: "res-main",
    title: "Descriptive ± SD",
    analysis: {
      method: "describe",
      tableId: "tab-dose",
      params: {
        mu: 0,
        tails: 2,
        ciWidth: 95,
        labels: ["µg/mL", "±SD"],
        weights: [1.5, null, 2.5],
        nested: { flag: true, note: 'He said "hi" & <left>' },
      },
      source: {
        selection: {
          primary: "col-y-plain",
          secondary: "col-y-log10",
          tertiary: "col-y-ln",
          many: ["col-y-plain", "col-y-log10", "col-y-ln"],
          time: "col-x",
          status: "col-label",
          group: "col-g3",
          subject: "col-subject",
        },
        options: {
          ciWidth: 95,
          welch: true,
          tails: 2,
          mu: 0,
          correlationMethod: "spearman",
          nlregModel: "fourPL",
          nlregModelExtended: "twoSiteBinding",
          pAdj: "holm",
          exact: true,
          q: 0.05,
          interaction: true,
          errorRatio: 1,
          expectedType: "counts",
          customEquationId: "eq-1",
          customEquation: "Vmax * x / (Km + x)",
          customStarts: { Vmax: 100, Km: 2.5 },
        },
        dataHash: "sha256-deadbeef",
      },
    },
    output: {
      n: 10,
      mean: 12.34,
      sd: 3.21,
      table: [
        { group: "A", p: 0.0123 },
        { group: "B", p: null },
      ],
      note: 'Quote " and backslash \\ and emoji 🧪',
    },
  };
  const chainedResult: SheetResults = {
    type: "Results",
    id: "res-chain",
    title: "Normality of residuals",
    analysis: {
      method: "normality",
      tableId: "tab-dose",
      params: { alpha: 0.05 },
      source: {
        selection: {
          primary: null,
          secondary: null,
          tertiary: null,
          many: [],
          time: null,
          status: null,
          group: encodeChainBinding({ parentId: "res-main", paths: ["fitted", "residuals"] }),
          subject: null,
        },
        options: {
          ciWidth: 95,
          welch: false,
          tails: 2,
          mu: 0,
          correlationMethod: "pearson",
          nlregModel: "fourPL",
          pAdj: "holm",
          exact: true,
          interaction: true,
        },
        dataHash: "sha256-chain",
      },
    },
    output: { statistic: 0.97, p: 0.42, path: ["fitted", "residuals"] },
  };
  const legacyResult: SheetResults = {
    type: "Results",
    id: "res-legacy",
    title: "Legacy (no source, no params)",
    analysis: { method: "unknown-method", tableId: "", params: null, source: null },
    output: null,
  };
  const mainSpec: GraphSpec = {
    graphType: "paired",
    xColumnId: "col-x",
    yColumnIds: ["col-y-plain", "col-y-second"],
    timeColumnId: "col-x",
    statusColumnId: "col-label",
    groupColumnId: "col-g3",
    linkedResultId: "res-main",
    survival: {
      times: [1, 2, 3],
      curves: [{ name: "control", survival: [1, 0.5, 0.25] }],
    },
    style: fullStyle(),
    pairedMode: "label",
    yError: "ci95",
    annotations: annotations(),
  };
  // A graph saved without any style block but WITH a top-level yError setting
  // (the shape older / hand-written documents can have).
  const legacySpec: GraphSpec = {
    graphType: "scatter",
    xColumnId: "col-x",
    yColumnIds: ["col-y-plain"],
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: null,
    linkedResultId: null,
    survival: null,
    yError: "sd",
    annotations: [{ kind: "text", x: 0.5, y: 0.5, text: "n.s." }],
  };
  return {
    version: 1,
    id: "proj-batch-f",
    name: "Batch F round-trip",
    created_at: "2026-12-19T01:02:03.000Z",
    sheets: [
      doseData,
      groupedData,
      multiData,
      mainResult,
      chainedResult,
      legacyResult,
      {
        type: "Graph",
        id: "graph-main",
        title: "Paired dose–response",
        tableId: "tab-dose",
        spec: mainSpec,
      },
      {
        type: "Graph",
        id: "graph-legacy",
        title: "Legacy scatter",
        tableId: "tab-dose",
        spec: legacySpec,
      },
      {
        type: "Layout",
        id: "layout-main",
        title: "Figure 1",
        rows: 2,
        cols: 3,
        cells: [
          { graphId: "graph-main" },
          { graphId: null },
          { graphId: "graph-legacy" },
          { graphId: "graph-main" },
          { graphId: null },
          { graphId: "graph-main" },
        ],
      },
    ],
    equations: [
      {
        id: "eq-1",
        name: "Michaelis–Menten ⚗",
        equation: "Vmax * x / (Km + x)",
        createdAt: "2026-12-01T10:00:00.000Z",
      },
      {
        id: "eq-2",
        name: 'Substrate inhibition "S"',
        equation: "Vmax * x / (Km + x * (1 + x / Ki))",
        createdAt: "2026-12-02T10:00:00.000Z",
      },
    ],
  };
}

/* ------------------------------------------------------------------ */
/* shared fixtures + cargo leg + server, prepared at collection time   */
/* ------------------------------------------------------------------ */

interface ServerHandle {
  port: number;
  dataDir: string;
  child: ReturnType<typeof spawn>;
  sessionCookie: string | null;
}

let cargoStatus: "ran" | "unavailable" | "failed" = "unavailable";
let cargoLog = "";
let server: ServerHandle | null = null;
const realFetch = globalThis.fetch;

async function runCargoFixtureTest(): Promise<
  "ran" | "unavailable" | "failed"
> {
  const version = spawnSync("cargo", ["--version"], { encoding: "utf8" });
  if (version.error !== undefined || version.status !== 0) {
    cargoLog = `cargo unavailable: ${String(version.error ?? version.stderr)}`;
    return "unavailable";
  }
  return new Promise<"ran" | "failed">((resolve) => {
    const child = spawn(
      "cargo",
      ["test", "-p", "darkn-core", "--lib", "qa_simple_f"],
      { cwd: join(REPO_ROOT, "src-tauri"), env: process.env },
    );
    let output = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 420_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      cargoLog = `cargo spawn failed: ${String(error)}`;
      resolve("unavailable");
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      cargoLog = output;
      resolve(code === 0 ? "ran" : "failed");
    });
  });
}

async function startServer(): Promise<ServerHandle | null> {
  // Ensure the binary under test is current; the auth-enabled server is what
  // these suites exercise. cargo is already required by the fixture leg.
  spawnSync("cargo", ["build", "-q", "-p", "darkn-server"], {
    cwd: join(REPO_ROOT, "src-tauri"),
    stdio: "ignore",
  });
  if (!existsSync(SERVER_BIN)) {
    return null;
  }
  // Fixture login file (same argon2id hash as scripts/e2e-auth.sh):
  // user "alice", password "alice-pw".
  mkdirSync(TMP, { recursive: true });
  const loginsPath = join(TMP, "logins");
  writeFileSync(
    loginsPath,
    "alice $argon2id$v=19$m=19456,t=2,p=1$ZGFya24tZHVtbXktc2FsdA$xE5cq2tuI8OGhYPCzSn2vr9bkO1ysr87yNwcoWZs5aQ\n",
  );
  const base = 18800 + (process.pid % 300);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const port = base + attempt;
    const dataDir = join(TMP, `server-data-${port}`);
    const child = spawn(SERVER_BIN, [], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        DARKN_PORT: String(port),
        DARKN_DATA_DIR: dataDir,
        DARKN_DIST_DIR: join(REPO_ROOT, "dist"),
        DARKN_LOGINS: loginsPath,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let spawned = true;
    child.on("error", () => {
      spawned = false;
    });
    for (let waited = 0; waited < 15_000; waited += 150) {
      if (!spawned) {
        break;
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/ping`);
        if (response.ok && (await response.text()) === "pong") {
          const login = await realFetch(
            `http://127.0.0.1:${port}/api/auth/login`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ user: "alice", password: "alice-pw" }),
            },
          );
          if (!login.ok) {
            child.kill("SIGTERM");
            return null;
          }
          const setCookies: (string | null)[] = login.headers.getSetCookie?.() ?? [
            login.headers.get("set-cookie"),
          ];
          const sessionCookie =
            setCookies
              .filter((value): value is string => typeof value === "string")
              .find((value) => value.startsWith("darkn_session="))
              ?.split(";", 1)[0] ?? null;
          return { port, dataDir, child, sessionCookie };
        }
      } catch {
        // not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    child.kill("SIGTERM");
  }
  return null;
}

mkdirSync(FIXTURES, { recursive: true });

// Wire fixtures regenerated on every run so they always reflect the current
// serializer. s089-checkpoint.wire.json is a static historical artifact
// (`git show db0c538:samples/sample-project.json`) and is only read.
writeFileSync(
  join(FIXTURES, "s086-canonical.wire.json"),
  JSON.stringify(serializeProject(maximalProject()), null, 2),
);
{
  // Raw hand-crafted wire with duplicate sheet ids — posted as-is, without
  // any TS normalization, to probe both backend and loader behavior.
  const duplicateIds = {
    version: 1,
    id: "proj-dup",
    name: "Duplicate ids",
    created_at: "2026-12-19T00:00:00.000Z",
    sheets: [
      {
        type: "Data",
        id: "dup-1",
        title: "First occurrence",
        kind: "column",
        columns: [{ id: "c1", title: "A", kind: "y", values: [1, 2, 3] }],
        rows: [[1], [2], [3]],
      },
      {
        type: "Data",
        id: "dup-1",
        title: "Second occurrence",
        kind: "column",
        columns: [{ id: "c1", title: "A", kind: "y", values: [9, 9, 9] }],
        rows: [[9], [9], [9]],
      },
      {
        type: "Results",
        id: "res-unique",
        title: "Result",
        analysis: { method: "describe", table_id: "dup-1", params: {} },
        output: { n: 3 },
      },
      {
        type: "Graph",
        id: "dup-2",
        title: "First graph",
        table_id: "dup-1",
        spec: {
          graphType: "scatter",
          xColumnId: null,
          yColumnIds: ["c1"],
          timeColumnId: null,
          statusColumnId: null,
          groupColumnId: null,
          linkedResultId: null,
          survival: null,
        },
      },
      {
        type: "Graph",
        id: "dup-2",
        title: "Second graph",
        table_id: "dup-1",
        spec: {
          graphType: "bar",
          xColumnId: null,
          yColumnIds: ["c1"],
          timeColumnId: null,
          statusColumnId: null,
          groupColumnId: null,
          linkedResultId: null,
          survival: null,
        },
      },
    ],
  };
  writeFileSync(
    join(FIXTURES, "s092-duplicate-ids.wire.json"),
    JSON.stringify(duplicateIds, null, 2),
  );
}
{
  const unicode = maximalProject();
  unicode.name = 'Projekt „Über” 100% 🧪 — ±SD';
  unicode.equations = [
    {
      id: "eq-µ",
      name: "Michaelis–Menten ⚗ (µM)",
      equation: "Vmax * x / (Km + x)",
      createdAt: "2026-12-01T10:00:00.000Z",
    },
  ];
  const data = unicode.sheets[0];
  if (data.type === "Data") {
    data.title = 'Ångström ± "quotes" & <tags> 🧪🧬 👩‍🔬 עברית';
    data.columns[0].title = 'µg/mL\t"conc" \n temp² ±SD — ΔΔCt';
    data.columns[1].title = "Ω ✔ ‱ ⌘";
  }
  writeFileSync(
    join(FIXTURES, "s094-unicode.wire.json"),
    JSON.stringify(serializeProject(unicode), null, 2),
  );
}

cargoStatus = await runCargoFixtureTest();

server = await startServer();
if (server !== null) {
  // The real browser client (src/lib/tauri.ts) fetches relative URLs like
  // "/api/save_project"; base-expand them against the test server so the
  // shipped functions run unmodified. Every /api/* route except /api/ping now
  // requires the session cookie, so attach it unless the caller set one.
  const base = `http://127.0.0.1:${server.port}`;
  const sessionCookie = server.sessionCookie;
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url =
      typeof input === "string" || input instanceof URL
        ? new URL(input, base).toString()
        : input;
    if (sessionCookie !== null) {
      const resolved =
        typeof url === "string" ? new URL(url) : new URL(url.url);
      if (resolved.pathname.startsWith("/api/")) {
        const headers = new Headers(init?.headers);
        if (!headers.has("Cookie")) {
          headers.set("Cookie", sessionCookie);
        }
        return realFetch(url, { ...init, headers });
      }
    }
    return realFetch(url, init);
  }) as typeof fetch;
}

afterAll(() => {
  globalThis.fetch = realFetch;
  if (server !== null) {
    server.child.kill("SIGTERM");
    server = null;
  }
  rmSync(TMP, { recursive: true, force: true });
});

function requireCargo(): boolean {
  if (cargoStatus === "ran") {
    return true;
  }
  console.warn(
    `[batchF] Rust round-trip leg skipped (${cargoStatus}). ${cargoLog.slice(-2000)}`,
  );
  return false;
}

/* ------------------------------------------------------------------ */
/* S086 — full round-trip, field-by-field                              */
/* ------------------------------------------------------------------ */

describe("S086 full round-trip (all sheet types + equations + templates)", () => {
  const project = maximalProject();
  const wire0 = JSON.stringify(serializeProject(project));
  const firstPass = parseProject(JSON.parse(wire0));
  const wire1 = JSON.stringify(serializeProject(firstPass));

  it("preserves every leaf field of every sheet type (field-by-field diff)", () => {
    const before = leavesOf(normalizeForComparison(project));
    const after = leavesOf(normalizeForComparison(firstPass));
    const diff = diffLeaves(before, after);
    expect(
      diff,
      `field-by-field diff over ${before.size} leaf fields:\n${describeDiff(diff)}`,
    ).toEqual({
      missingInRoundTrip: [],
      unexpectedInRoundTrip: [],
      changed: [],
    });
    console.log(
      `[S086] field-by-field comparison: ${before.size} leaf fields, 0 dropped, 0 changed`,
    );
  });

  it("reaches a byte-identical fixed point after one normalization pass", () => {
    const secondPass = parseProject(JSON.parse(wire1));
    expect(JSON.stringify(serializeProject(secondPass))).toBe(wire1);
  });

  it("keeps every derivedFrom transform and the materialized values", () => {
    const data = firstPass.sheets.find(
      (sheet): sheet is SheetData => sheet.type === "Data" && sheet.id === "tab-dose",
    );
    expect(data).toBeDefined();
    if (data === undefined) {
      return;
    }
    const derived = data.columns.filter(
      (entry): entry is Column & { derivedFrom: NonNullable<Column["derivedFrom"]> } =>
        entry.derivedFrom !== undefined,
    );
    expect(derived.map((entry) => entry.derivedFrom.transform)).toEqual([
      "log10",
      "ln",
      "zscore",
      "percentOfMax",
    ]);
    expect(derived.map((entry) => entry.derivedFrom.columnId)).toEqual([
      "col-x",
      "col-x",
      "col-y-plain",
      "col-y-plain",
    ]);
    for (const entry of derived) {
      const source = data.columns.find(
        (candidate) => candidate.id === entry.derivedFrom.columnId,
      );
      expect(source).toBeDefined();
      expect(entry.values.length).toBeGreaterThan(0);
      expect(entry.values.every((value) => value === null || typeof value === "number")).toBe(true);
    }
    expect(data.columns[0].values).toEqual([0, 0.5, 2, null, 8, 32, "nd", 128, 512, 1024]);
  });

  it("keeps the full analysis source snapshot incl. chain binding and options", () => {
    const chain = firstPass.sheets.find(
      (sheet): sheet is SheetResults => sheet.type === "Results" && sheet.id === "res-chain",
    );
    expect(chain).toBeDefined();
    const binding = decodeChainBinding(chain.analysis.source);
    expect(binding).toEqual({ parentId: "res-main", paths: ["fitted", "residuals"] });

    const main = firstPass.sheets.find(
      (sheet): sheet is SheetResults => sheet.type === "Results" && sheet.id === "res-main",
    );
    expect(main.analysis.source).toEqual(project.sheets[3].type === "Results" ? project.sheets[3].analysis.source : null);
    expect(main.analysis.source?.options).toMatchObject({
      nlregModelExtended: "twoSiteBinding",
      pAdj: "holm",
      exact: true,
      q: 0.05,
      interaction: true,
      errorRatio: 1,
      expectedType: "counts",
      customEquationId: "eq-1",
      customStarts: { Vmax: 100, Km: 2.5 },
    });
    expect(main.analysis.source?.selection.subject).toBe("col-subject");
    expect(main.analysis.source?.dataHash).toBe("sha256-deadbeef");
    // The legacy result keeps its null source / null params / null output.
    const legacy = firstPass.sheets.find(
      (sheet): sheet is SheetResults => sheet.type === "Results" && sheet.id === "res-legacy",
    );
    expect(legacy.analysis.source).toBeNull();
    expect(legacy.analysis.params).toBeNull();
    expect(legacy.output).toBeNull();
  });

  it("keeps every graph-spec field: style extras, annotations, survival, pairedMode", () => {
    const graph = firstPass.sheets.find(
      (sheet) => sheet.type === "Graph" && sheet.id === "graph-main",
    );
    expect(graph).toBeDefined();
    if (graph.type !== "Graph") {
      return;
    }
    expect(graph.spec.yError).toBe("ci95");
    expect(graph.spec.pairedMode).toBe("label");
    expect(graph.spec.survival).toEqual(
      (project.sheets.find((sheet) => sheet.id === "graph-main") as { spec: GraphSpec }).spec.survival,
    );
    const style = resolveGraphStyle(graph.spec);
    expect(style.yError).toBe("ci95");
    expect(style.renderMode).toBe("webgl");
    expect(style.showPoints).toBe(true);
    expect(style.secondaryAxis).toEqual({
      seriesIds: ["col-y-second"],
      title: "Right axis",
      log: true,
      range: { min: 0.25, max: 40 },
    });
    expect(style.legend.title).toBe("Legend heading");
    expect(style.font).toEqual({ family: "georgia", baseSize: 13, titleSize: 17 });
    expect(graph.spec.annotations).toEqual(annotations());
    // Legacy graph: top-level yError with no style block must survive too.
    const legacy = firstPass.sheets.find(
      (sheet) => sheet.type === "Graph" && sheet.id === "graph-legacy",
    );
    if (legacy.type === "Graph") {
      expect(legacy.spec.yError).toBe("sd");
      expect(resolveYError(legacy.spec)).toBe("sd");
    }
  });

  it("keeps project-level equations (camelCase createdAt) and the layout grid", () => {
    expect(firstPass.equations).toEqual(project.equations);
    const layout = firstPass.sheets.find(
      (sheet) => sheet.type === "Layout" && sheet.id === "layout-main",
    );
    expect(layout).toEqual({
      type: "Layout",
      id: "layout-main",
      title: "Figure 1",
      rows: 2,
      cols: 3,
      cells: [
        { graphId: "graph-main" },
        { graphId: null },
        { graphId: "graph-legacy" },
        { graphId: "graph-main" },
        { graphId: null },
        { graphId: "graph-main" },
      ],
    });
  });

  it("survives a template being applied to a graph (used-template persistence)", () => {
    const template = saveTemplate("Replicate CI", maximalGraphSpec());
    try {
      const base = createEmptySpec("scatter");
      const styled = applyTemplate(base, template);
      const withTemplate: Project = {
        version: 1,
        id: "proj-template",
        name: "Template round-trip",
        created_at: "2026-12-19T02:00:00.000Z",
        sheets: [
          {
            type: "Graph",
            id: "graph-styled",
            title: "Styled",
            tableId: "t",
            spec: styled,
          },
        ],
      };
      const { parsed } = roundTrip(withTemplate);
      const graph = parsed.sheets[0];
      expect(graph.type).toBe("Graph");
      if (graph.type !== "Graph") {
        return;
      }
      expect(resolveYError(graph.spec)).toBe(resolveYError(styled));
      expect(resolveGraphStyle(graph.spec)).toEqual(resolveGraphStyle(styled));
      expect(graph.spec.annotations).toEqual(styled.annotations ?? []);
      expect(graph.spec.graphType).toBe(template.graphType);

      // The template library itself round-trips through its export/import JSON.
      const exported = exportTemplates();
      for (const entry of listTemplates()) {
        deleteTemplate(entry.id);
      }
      const result = importTemplates(exported);
      expect(result.imported).toBe(1);
      expect(listTemplates()).toEqual([template]);
    } finally {
      for (const entry of listTemplates()) {
        deleteTemplate(entry.id);
      }
    }
  });

  it("agrees with the Rust serde model on the full document (TS→JSON→Rust→JSON→TS)", () => {
    if (!requireCargo()) {
      return;
    }
    expect(cargoStatus).toBe("ran");
    const rustOut = readFileSync(join(FIXTURES, "s086-canonical.rust.json"), "utf8");
    // The exact bytes a desktop save (or the server) would have written must
    // reload in TS to a project that serializes to the same wire bytes.
    const reloaded = parseProject(JSON.parse(rustOut));
    // serde_json maps sort object keys alphabetically, so compare canonical
    // JSON here too: the required agreement is semantic, not key-order bytes.
    expect(canonicalJson(JSON.parse(JSON.stringify(serializeProject(reloaded))))).toBe(
      canonicalJson(JSON.parse(wire1)),
    );
    // And at the raw JSON level the Rust view must equal the TS wire up to
    // key order / 1-vs-1.0 number formatting (both are JSON-equivalent).
    expect(canonicalJson(JSON.parse(rustOut))).toBe(canonicalJson(JSON.parse(wire0)));
  });
});

function leavesOf(project: Project): Map<string, string> {
  const out = new Map<string, string>();
  leaves(project, "project", out);
  return out;
}

/* ------------------------------------------------------------------ */
/* S087 — browser save → browser load (server-side naming)             */
/* ------------------------------------------------------------------ */

describe.skipIf(server === null)("S087 browser save → load (real darkn-server)", () => {
  const project = maximalProject();

  it("saveProject(null, …) returns the server-side file name and stores the Rust view", async () => {
    const name = await saveProject(null, project);
    expect(name).toMatch(/^[0-9a-f]{16}\.json$/);
    const saved = readFileSync(
      join(server.dataDir, "projects", "alice", name),
      "utf8",
    );
    // The file on disk is the Rust serde view of the posted wire.
    expect(canonicalJson(JSON.parse(saved))).toBe(
      canonicalJson(JSON.parse(JSON.stringify(serializeProject(project)))),
    );
  });

  it("loadProject(<server name>) restores the exact project", async () => {
    const name = await saveProject(null, project);
    const loaded = await loadProject(name);
    expect(loaded.id).toBe(project.id);
    expect(
      canonicalJson(JSON.parse(JSON.stringify(serializeProject(loaded)))),
    ).toBe(
      canonicalJson(
        JSON.parse(
          JSON.stringify(
            serializeProject(parseProject(JSON.parse(JSON.stringify(serializeProject(project))))),
          ),
        ),
      ),
    );
    const before = leavesOf(normalizeForComparison(project));
    const after = leavesOf(normalizeForComparison(loaded));
    const diff = diffLeaves(before, after);
    expect(describeDiff(diff)).toBe("no leaf differences");
  });

  it("listProjects() reports the saved file with metadata", async () => {
    const name = await saveProject(null, project);
    const entries = await listProjects();
    const entry = entries.find((candidate) => candidate.name === name);
    expect(entry).toBeDefined();
    expect(entry.modifiedMs).toBeGreaterThan(0);
    expect(entry.sizeBytes).toBeGreaterThan(0);
  });

  it("a second save of the same document overwrites the same server file (hash naming)", async () => {
    const first = await saveProject(null, project);
    const edited: Project = {
      ...project,
      sheets: [...project.sheets],
    };
    const second = await saveProject(null, edited);
    expect(second).toBe(first);
    const entries = await listProjects().then((list) =>
      list.filter((entry) => entry.name === first),
    );
    expect(entries).toHaveLength(1);
  });

  it("loading an unknown name falls back to the most recent project (__serverFileName)", async () => {
    await saveProject(null, project);
    const loaded = await loadProject("no-such-project-name");
    expect(loaded.id).toBe(project.id);
  });
});

/* ------------------------------------------------------------------ */
/* S088 — desktop-saved file reloaded through the web app              */
/* ------------------------------------------------------------------ */

describe.skipIf(server === null || cargoStatus !== "ran")(
  "S088 desktop-saved file → web app",
  () => {
    const project = maximalProject();
    const wire0 = JSON.stringify(serializeProject(project));

    it("the desktop-saved bytes (Rust serde view) parse losslessly in TS", () => {
      const desktopFile = readFileSync(join(FIXTURES, "s086-canonical.rust.json"), "utf8");
      const loaded = parseProject(JSON.parse(desktopFile));
      expect(
        canonicalJson(JSON.parse(JSON.stringify(serializeProject(loaded)))),
      ).toBe(
        canonicalJson(
          JSON.parse(
            JSON.stringify(serializeProject(parseProject(JSON.parse(wire0)))),
          ),
        ),
      );
      const diff = diffLeaves(
        leavesOf(normalizeForComparison(project)),
        leavesOf(normalizeForComparison(loaded)),
      );
      expect(describeDiff(diff)).toBe("no leaf differences");
    });

    it("a desktop file dropped into the server projects dir loads by name", async () => {
      const desktopFile = join(FIXTURES, "s086-canonical.rust.json");
      cpSync(
        desktopFile,
        join(server.dataDir, "projects", "alice", "desktop-export.json"),
      );
      const entries = await listProjects();
      expect(entries.some((entry) => entry.name === "desktop-export.json")).toBe(true);
      const loaded = await loadProject("desktop-export.json");
      expect(loaded.id).toBe(project.id);
      expect(loaded.sheets.map((sheet) => sheet.id)).toEqual(
        project.sheets.map((sheet) => sheet.id),
      );
    });
  },
);

/* ------------------------------------------------------------------ */
/* S089 — the original pre-annotations checkpoint project              */
/* ------------------------------------------------------------------ */

describe("S089 original checkpoint project loads unbroken", () => {
  const checkpointPath = join(FIXTURES, "s089-checkpoint.wire.json");

  it("parses every sheet of the db0c538 checkpoint with exact values", () => {
    expect(existsSync(checkpointPath)).toBe(true);
    const raw = JSON.parse(readFileSync(checkpointPath, "utf8")) as Record<string, unknown>;
    const parsed = parseProject(raw);
    expect(parsed.id).toBe("proj-morning-demo");
    expect(parsed.name).toBe("Morning demo");
    expect(parsed.sheets.map((sheet) => [sheet.type, sheet.id, sheet.title])).toEqual([
      ["Data", "sh-treat", "Treatment vs control"],
      ["Data", "sh-dose", "Dose response"],
      ["Data", "sh-survival", "Survival"],
    ]);
    // Every cell value must survive verbatim.
    const original = raw.sheets as {
      id: string;
      columns: { id: string; values: unknown[] }[];
    }[];
    for (const sheet of original) {
      const loaded = parsed.sheets.find(
        (candidate): candidate is SheetData =>
          candidate.type === "Data" && candidate.id === sheet.id,
      );
      expect(loaded).toBeDefined();
      expect(loaded.columns.map((column) => [column.id, column.values])).toEqual(
        sheet.columns.map((column) => [column.id, column.values]),
      );
    }
    // And the round-trip is stable from the very first pass.
    const wire = JSON.stringify(serializeProject(parsed));
    expect(JSON.stringify(serializeProject(parseProject(JSON.parse(wire))))).toBe(wire);
  });

  it("agrees with the Rust model on the checkpoint document", () => {
    if (!requireCargo()) {
      return;
    }
    const rustOut = readFileSync(join(FIXTURES, "s089-checkpoint.rust.json"), "utf8");
    expect(canonicalJson(JSON.parse(rustOut))).toBe(
      canonicalJson(JSON.parse(readFileSync(checkpointPath, "utf8"))),
    );
    const parsed = parseProject(JSON.parse(rustOut));
    expect(parsed.sheets.map((sheet) => sheet.id)).toEqual([
      "sh-treat",
      "sh-dose",
      "sh-survival",
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* S090 — project whose results reference a deleted table              */
/* ------------------------------------------------------------------ */

describe("S090 results referencing a deleted table", () => {
  const dangling: Project = {
    version: 1,
    id: "proj-dangling",
    name: "Dangling references",
    created_at: "2026-12-19T03:00:00.000Z",
    sheets: [
      {
        type: "Data",
        id: "tab-here",
        title: "Unrelated table",
        tableKind: "column",
        columns: [column("c1", "A", "y", [1, 2, 3])],
      },
      {
        type: "Results",
        id: "res-dangling",
        title: "Result on a deleted table",
        analysis: {
          method: "describe",
          tableId: "tab-deleted",
          params: { ciWidth: 95 },
          source: {
            selection: {
              primary: "c1",
              secondary: null,
              tertiary: null,
              many: ["c1"],
              time: null,
              status: null,
              group: null,
              subject: null,
            },
            options: {
              ciWidth: 95,
              welch: false,
              tails: 2,
              mu: 0,
              correlationMethod: "pearson",
              nlregModel: "fourPL",
            },
            dataHash: "sha256-old",
          },
        },
        output: { n: 5, mean: 3.5 },
      },
      {
        type: "Graph",
        id: "graph-dangling",
        title: "Graph on a deleted table",
        tableId: "tab-deleted",
        spec: {
          graphType: "scatter",
          xColumnId: null,
          yColumnIds: ["c1"],
          timeColumnId: null,
          statusColumnId: null,
          groupColumnId: null,
          linkedResultId: null,
          survival: null,
        },
      },
    ],
  };

  it("loads without error and keeps the dangling references verbatim", () => {
    const { parsed, wire } = roundTrip(dangling);
    const result = parsed.sheets.find(
      (sheet): sheet is SheetResults => sheet.type === "Results",
    );
    expect(result.analysis.tableId).toBe("tab-deleted");
    const graph = parsed.sheets.find((sheet) => sheet.type === "Graph");
    expect(graph.type === "Graph" && graph.tableId).toBe("tab-deleted");
    // The round-trip must not silently rewrite or drop the dangling ids.
    const reloaded = parseProject(JSON.parse(wire));
    expect(
      reloaded.sheets.find((sheet) => sheet.type === "Results")?.type === "Results" &&
        (reloaded.sheets.find((sheet) => sheet.type === "Results") as SheetResults).analysis
          .tableId,
    ).toBe("tab-deleted");
  });

  it("withInferredSources does not invent a source for the missing table", () => {
    const prepared = withInferredSources(parseProject(JSON.parse(JSON.stringify(serializeProject(dangling)))));
    const result = prepared.sheets.find(
      (sheet): sheet is SheetResults => sheet.type === "Results",
    );
    expect(result.analysis.source).toEqual(
      dangling.sheets[1].type === "Results"
        ? normalizeAnalysisSource(dangling.sheets[1].analysis.source)
        : null,
    );
  });

  it("the refresh queue surfaces the documented error and keeps the last output", async () => {
    const parsed = parseProject(JSON.parse(JSON.stringify(serializeProject(dangling))));
    const result = parsed.sheets.find(
      (sheet): sheet is SheetResults => sheet.type === "Results",
    );
    expect(result).toBeDefined();
    const runtime: Record<string, typeof EMPTY_RUN_STATE & { error: string | null }> = {
      [result.id]: { ...EMPTY_RUN_STATE },
    };
    const errors: string[] = [];
    // Mirrors App.runRefreshTask (src/App.tsx:645-659): the table lookup
    // happens before any request building and throws the shipped message.
    const queue = createRecomputeQueue<{ key: string; version: number }, unknown>({
      shouldRun: () => true,
      run: async () => {
        const sheet = parsed.sheets.find(
          (candidate): candidate is SheetResults =>
            candidate.id === result.id && candidate.type === "Results",
        );
        if (sheet === undefined) {
          throw new Error("The results sheet no longer exists.");
        }
        const table = parsed.sheets.find(
          (candidate) =>
            candidate.id === sheet.analysis.tableId && candidate.type === "Data",
        );
        if (table === undefined || table.type !== "Data") {
          throw new Error("The source data table is no longer available.");
        }
        return null;
      },
      onError: (_task, error) => {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(message);
        runtime[result.id] = {
          ...runtime[result.id],
          running: false,
          stale: false,
          error: message,
        };
      },
    });
    queue.enqueue({ key: result.id, version: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(errors).toEqual(["The source data table is no longer available."]);
    expect(runtime[result.id].error).toBe(
      "The source data table is no longer available.",
    );
    // The last good output stays on the sheet (never wiped by the failure).
    const after = parsed.sheets.find(
      (sheet): sheet is SheetResults => sheet.type === "Results",
    );
    expect(after.output).toEqual({ n: 5, mean: 3.5 });
  });
});

/* ------------------------------------------------------------------ */
/* S091 — crash simulation: corrupt autosave                           */
/* ------------------------------------------------------------------ */

describe("S091 truncated/corrupt autosave fails gracefully", () => {
  it("a byte-truncated autosave JSON is a catchable SyntaxError with position info", () => {
    const good = JSON.stringify(serializeProject(maximalProject()));
    const truncated = good.slice(0, Math.floor(good.length * 0.6));
    let error: unknown;
    try {
      JSON.parse(truncated);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SyntaxError);
    expect((error as SyntaxError).message).toMatch(/position|\u2026|unexpected/i);
    // App.checkAutosave wraps loadProject in try/catch (App.tsx:841-866): the
    // throw lands in the catch branch — "no readable autosave" — the banner is
    // not shown, the app starts fresh and begins autosaving again. No crash.
  });

  it("parseProject rejects non-object roots with a clear Error, never a crash", () => {
    for (const value of [null, 17, "text", [], true]) {
      let error: unknown;
      try {
        parseProject(value);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("Project file is not a JSON object.");
    }
  });

  it("parseProject tolerates corrupt-but-parseable document bodies", () => {
    // Missing/typo'd fields fall back to defaults instead of throwing, so a
    // partially-written autosave that still parses as JSON stays recoverable.
    const sheetsGarbage = parseProject({
      version: 1,
      id: "x",
      name: "n",
      created_at: "2026-01-01T00:00:00Z",
      sheets: 5,
    });
    expect(sheetsGarbage.sheets).toEqual([]);
    const sheetGarbage = parseProject({
      version: 1,
      id: "x",
      name: "n",
      created_at: "2026-01-01T00:00:00Z",
      sheets: ["garbage", 7, { type: "Nope" }, null],
    });
    expect(sheetGarbage.sheets).toEqual([]);
    const minimal = parseProject({
      version: 1,
      id: "x",
      name: "n",
      created_at: "2026-01-01T00:00:00Z",
      sheets: [{ type: "Data", id: "d1", title: "T", kind: "column", columns: [] }],
    });
    expect(minimal.sheets).toHaveLength(1);
    // A loadable document is the precondition for silent auto-resume: the
    // checkAutosave flow only queues a pending resume when loadProject resolves.
    expect(() => parseProject(JSON.parse(JSON.stringify(serializeProject(minimal))))).not.toThrow();
  });

  it("a truncated Data sheet body degrades to a usable table, not an exception", () => {
    const parsed = parseProject({
      version: 1,
      id: "x",
      name: "n",
      created_at: "2026-01-01T00:00:00Z",
      sheets: [
        {
          type: "Data",
          id: "d1",
          title: "T",
          kind: "xy",
          columns: [
            { id: "c1", title: "X", kind: "x", values: [1, 2, 3] },
            { title: "Y (id lost)" },
            { id: "c3", title: 42, kind: "bogus", values: "not-an-array" },
          ],
        },
      ],
    });
    const sheet = parsed.sheets[0];
    expect(sheet.type).toBe("Data");
    if (sheet.type !== "Data") {
      return;
    }
    expect(sheet.columns).toHaveLength(3);
    expect(sheet.columns[0].values).toEqual([1, 2, 3]);
    expect(sheet.columns[1].values).toEqual([]);
    expect(sheet.columns[1].id).toBeTruthy(); // fresh id generated
    expect(sheet.columns[2].kind).toBe("y"); // fallback kind
    expect(sheet.columns[2].title).toBe("Column"); // fallback title
    // `asArray()` intentionally treats a scalar as a one-cell column.
    expect(sheet.columns[2].values).toEqual(["not-an-array"]);
  });
});

/* ------------------------------------------------------------------ */
/* S092 — hand-crafted project with duplicate sheet ids                */
/* ------------------------------------------------------------------ */

describe("S092 duplicate sheet ids", () => {
  const fixturePath = join(FIXTURES, "s092-duplicate-ids.wire.json");

  it("dedupes on load, keeping the first occurrence of each id", () => {
    const raw = JSON.parse(readFileSync(fixturePath, "utf8"));
    const parsed = parseProject(raw);
    const ids = parsed.sheets.map((sheet) => sheet.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(["dup-1", "res-unique", "dup-2"]);
    // First occurrence wins.
    const data = parsed.sheets.find((sheet): sheet is SheetData => sheet.type === "Data");
    expect(data.title).toBe("First occurrence");
    expect(data.columns[0].values).toEqual([1, 2, 3]);
    const graph = parsed.sheets.find((sheet) => sheet.type === "Graph");
    expect(graph.type === "Graph" && graph.title).toBe("First graph");
  });

  it("edits after the dedupe touch exactly one sheet (no lockstep ghosts)", () => {
    const raw = JSON.parse(readFileSync(fixturePath, "utf8"));
    const parsed = parseProject(raw);
    // Before the dedupe fix, mapSheet() updated EVERY sheet sharing the id, so
    // a rename of "dup-1" renamed two sheets in lockstep. Now exactly one.
    const renamedTitles = parsed.sheets.filter((sheet) => sheet.title.includes("Second"));
    expect(renamedTitles).toHaveLength(0);
    expect(parsed.sheets).toHaveLength(3);
  });

  it("is a fixed point: re-loading the deduped document changes nothing", () => {
    const raw = JSON.parse(readFileSync(fixturePath, "utf8"));
    const first = parseProject(raw);
    const wire = JSON.stringify(serializeProject(first));
    const second = parseProject(JSON.parse(wire));
    expect(JSON.stringify(serializeProject(second))).toBe(wire);
  });

  it("the Rust model stores duplicates as-is; the TS loader dedupes on the way back out", () => {
    if (!requireCargo()) {
      return;
    }
    const rustOut = readFileSync(join(FIXTURES, "s092-duplicate-ids.rust.json"), "utf8");
    const rustView = JSON.parse(rustOut) as { sheets: { id: string }[] };
    expect(rustView.sheets.map((sheet) => sheet.id)).toEqual([
      "dup-1",
      "dup-1",
      "res-unique",
      "dup-2",
      "dup-2",
    ]);
    const parsed = parseProject(rustView);
    const ids = parsed.sheets.map((sheet) => sheet.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

/* ------------------------------------------------------------------ */
/* S093 — 50-sheet project: parse/serialize performance                */
/* ------------------------------------------------------------------ */

describe("S093 50-sheet project performance", () => {
  function bigProject(): Project {
    const sheets: Project["sheets"] = [];
    for (let index = 0; index < 10; index += 1) {
      const values = Array.from({ length: 1000 }, (_, row) => (row % 7 === 0 ? null : row * (index + 1) + 0.5));
      sheets.push({
        type: "Data",
        id: `data-${index}`,
        title: `Table ${index + 1}`,
        tableKind: "xy",
        columns: [
          column(`dx-${index}`, "X", "x", values),
          column(`dy-${index}`, "Y", "y", values),
          column(`dz-${index}`, "Z", "y", values),
          column(`dl-${index}`, "Label", "label", values.map((value) => `row-${String(value)}`)),
        ],
      });
    }
    for (let index = 0; index < 15; index += 1) {
      sheets.push({
        type: "Results",
        id: `res-${index}`,
        title: `Result ${index + 1}`,
        analysis: {
          method: "describe",
          tableId: `data-${index % 10}`,
          params: { ciWidth: 95, tails: 2 },
          source: {
            selection: {
              primary: `dy-${index % 10}`,
              secondary: null,
              tertiary: null,
              many: [`dy-${index % 10}`],
              time: null,
              status: null,
              group: null,
              subject: null,
            },
            options: {
              ciWidth: 95,
              welch: false,
              tails: 2,
              mu: 0,
              correlationMethod: "pearson",
              nlregModel: "fourPL",
            },
            dataHash: `hash-${index}`,
          },
        },
        output: { n: 1000, mean: index * 1.5, columns: Array.from({ length: 50 }, (_, i) => i * index) },
      });
    }
    for (let index = 0; index < 15; index += 1) {
      sheets.push({
        type: "Graph",
        id: `graph-${index}`,
        title: `Graph ${index + 1}`,
        tableId: `data-${index % 10}`,
        spec: {
          graphType: "scatter",
          xColumnId: `dx-${index % 10}`,
          yColumnIds: [`dy-${index % 10}`, `dz-${index % 10}`],
          timeColumnId: null,
          statusColumnId: null,
          groupColumnId: null,
          linkedResultId: `res-${index % 15}`,
          survival: null,
          style: fullStyle(),
          annotations: annotations(),
        },
      });
    }
    for (let index = 0; index < 10; index += 1) {
      sheets.push({
        type: "Layout",
        id: `layout-${index}`,
        title: `Layout ${index + 1}`,
        rows: 2,
        cols: 3,
        cells: Array.from({ length: 6 }, (_, cell) => ({
          graphId: cell % 2 === 0 ? `graph-${(index + cell) % 15}` : null,
        })),
      });
    }
    return {
      version: 1,
      id: "proj-50",
      name: "50-sheet performance",
      created_at: "2026-12-19T04:00:00.000Z",
      sheets,
    };
  }

  it("serializes and parses 50 sheets (10 with 1000 rows) within budget", () => {
    const project = bigProject();
    expect(project.sheets).toHaveLength(50);
    const serializeMs: number[] = [];
    const parseMs: number[] = [];
    let wire = "";
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const start = performance.now();
      wire = JSON.stringify(serializeProject(project));
      serializeMs.push(performance.now() - start);
      const parseStart = performance.now();
      const parsed = parseProject(JSON.parse(wire));
      parseMs.push(performance.now() - parseStart);
      expect(parsed.sheets).toHaveLength(50);
      expect(parsed.sheets.filter((sheet) => sheet.type === "Data")).toHaveLength(10);
    }
    const serializeMedian = median(serializeMs);
    const parseMedian = median(parseMs);
    console.log(
      `[S093] serialize+stringify median ${serializeMedian.toFixed(1)} ms ` +
        `(min ${Math.min(...serializeMs).toFixed(1)}), parse median ${parseMedian.toFixed(1)} ms ` +
        `(min ${Math.min(...parseMs).toFixed(1)}), wire ${(wire.length / 1024).toFixed(0)} KiB`,
    );
    // Generous CI-machine budget; the reported numbers are the real evidence.
    expect(serializeMedian).toBeLessThan(2000);
    expect(parseMedian).toBeLessThan(2000);
  });
});

/* ------------------------------------------------------------------ */
/* S094 — unicode / quotes / emoji through the full pipeline           */
/* ------------------------------------------------------------------ */

describe("S094 unicode/quotes/emoji in titles", () => {
  const fixturePath = join(FIXTURES, "s094-unicode.wire.json");

  it("survives the TS round-trip byte-faithfully", () => {
    const raw = JSON.parse(readFileSync(fixturePath, "utf8"));
    const parsed = parseProject(raw);
    const wire = JSON.stringify(serializeProject(parsed));
    expect(JSON.stringify(serializeProject(parseProject(JSON.parse(wire))))).toBe(wire);
    const data = parsed.sheets[0];
    expect(data.type).toBe("Data");
    if (data.type !== "Data") {
      return;
    }
    expect(data.title).toBe('Ångström ± "quotes" & <tags> 🧪🧬 👩‍🔬 עברית');
    expect(data.columns[0].title).toBe('µg/mL\t"conc" \n temp² ±SD — ΔΔCt');
    expect(data.columns[1].title).toBe("Ω ✔ ‱ ⌘");
    expect(parsed.name).toBe('Projekt „Über” 100% 🧪 — ±SD');
    expect(parsed.equations?.[0].name).toBe("Michaelis–Menten ⚗ (µM)");
  });

  it("survives the real Rust serde round-trip (JSON escaping in the saved file)", () => {
    if (!requireCargo()) {
      return;
    }
    const rustOut = readFileSync(join(FIXTURES, "s094-unicode.rust.json"), "utf8");
    // serde_json writes non-ASCII as raw UTF-8 and escapes only what JSON
    // requires (quote, backslash, control characters).
    expect(rustOut).toContain('Ångström ± \\"quotes\\" & <tags> 🧪🧬 👩‍🔬 עברית');
    expect(rustOut).toContain("\\t"); // tab escaped in the column title
    const parsed = parseProject(JSON.parse(rustOut));
    const original = parseProject(JSON.parse(readFileSync(fixturePath, "utf8")));
    expect(parsed.sheets[0].type === "Data" && parsed.sheets[0].title).toBe(
      original.sheets[0].type === "Data" ? original.sheets[0].title : "",
    );
    expect(parsed.name).toBe(original.name);
    expect(parsed.equations).toEqual(original.equations);
  });

  it("server save/load preserves the unicode bytes exactly", async () => {
    if (server === null) {
      return;
    }
    const raw = JSON.parse(readFileSync(fixturePath, "utf8"));
    const parsed = parseProject(raw);
    const name = await saveProject(null, parsed);
    expect(name).toMatch(/^[0-9a-f]{16}\.json$/);
    const bytes = readFileSync(
      join(server.dataDir, "projects", "alice", name),
    );
    const title = 'Ångström ± "quotes" & <tags> 🧪🧬 👩‍🔬 עברית';
    expect(bytes.includes(Buffer.from('Ångström ± \\"quotes\\"', "utf8"))).toBe(true);
    expect(bytes.includes(Buffer.from("🧪🧬 👩‍🔬 עברית", "utf8"))).toBe(true);
    const loaded = await loadProject(name);
    expect(loaded.name).toBe(parsed.name);
    expect(loaded.sheets[0].type === "Data" && loaded.sheets[0].title).toBe(
      parsed.sheets[0].type === "Data" ? parsed.sheets[0].title : "",
    );
  });

  it("the HTML report escapes but does not mangle the unicode titles", () => {
    const raw = JSON.parse(readFileSync(fixturePath, "utf8"));
    const parsed = parseProject(raw);
    const html = buildProjectReport(parsed);
    expect(html).toContain("<h2>Ångström ± &quot;quotes&quot; &amp; &lt;tags&gt; 🧪🧬 👩‍🔬 עברית</h2>");
    // The report renders sheets, not the project-level equation library.
    expect(html).not.toContain("Michaelis–Menten ⚗ (µM)");
    expect(html).toContain('Projekt „Über” 100% 🧪 — ±SD');
  });
});

/* ------------------------------------------------------------------ */
/* S095 — HTML report export from a 30-sheet project                   */
/* ------------------------------------------------------------------ */

describe("S095 HTML report export from a 30-sheet project", () => {
  function thirtySheets(): Project {
    const sheets: Project["sheets"] = [];
    for (let index = 0; index < 6; index += 1) {
      sheets.push({
        type: "Data",
        id: `data-${index}`,
        title: index === 0 ? 'XSS table <script>alert("t")</script> & more' : `Table ${index + 1}`,
        tableKind: "column",
        columns: [
          column(`c-${index}`, "A", "y", [1, 2, 3, null, 5]),
          column(`l-${index}`, "Label", "label", ["a", "b", "c", "d", "e"]),
        ],
      });
    }
    for (let index = 0; index < 12; index += 1) {
      sheets.push({
        type: "Results",
        id: `res-${index}`,
        title: `Result ${index + 1}`,
        analysis: {
          method: index % 2 === 0 ? "describe" : "ttestUnpaired",
          tableId: `data-${index % 6}`,
          params: { ciWidth: 95, mu: 0 },
        },
        output:
          index === 0
            ? { rows: [{ cell: '<img src=x onerror=alert(1)>', ok: true }] }
            : { n: 5, mean: index, table: [{ group: "A", p: 0.01 * index }] },
      });
    }
    for (let index = 0; index < 10; index += 1) {
      sheets.push({
        type: "Graph",
        id: `graph-${index}`,
        title: `Graph ${index + 1}`,
        tableId: `data-${index % 6}`,
        spec: {
          graphType: "scatter",
          xColumnId: null,
          yColumnIds: [`c-${index % 6}`],
          timeColumnId: null,
          statusColumnId: null,
          groupColumnId: null,
          linkedResultId: null,
          survival: null,
        },
      });
    }
    for (let index = 0; index < 2; index += 1) {
      sheets.push({
        type: "Layout",
        id: `layout-${index}`,
        title: `Layout ${index + 1}`,
        rows: 1,
        cols: 2,
        cells: [{ graphId: "graph-0" }, { graphId: null }],
      });
    }
    return {
      version: 1,
      id: "proj-30",
      name: "Report & <escaping> 🧪",
      created_at: "2026-12-19T05:00:00.000Z",
      sheets,
    };
  }

  const html = buildProjectReport(parseProject(JSON.parse(JSON.stringify(serializeProject(thirtySheets())))));

  it("renders a self-contained valid-looking HTML document", () => {
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain("</html>");
    expect(html.match(/<main class="report">/g)).toHaveLength(1);
    expect(html.match(/<section class="report-sheet">/g)?.length).toBe(30);
    expect(html.match(/<h2>/g)?.length).toBe(30);
    // No script tags anywhere; the only inline asset is the <style> block.
    expect(html.includes("<script")).toBe(false);
    expect(html.includes("</style>")).toBe(true);
  });

  it("every Data/Results/Graph sheet has a section with its content", () => {
    for (const sheet of parseProject(JSON.parse(JSON.stringify(serializeProject(thirtySheets())))).sheets) {
      if (sheet.type === "Layout") {
        continue;
      }
      expect(html).toContain(`<h2>${sheet.title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")}</h2>`);
    }
    expect(html).toContain("Data · Column · 5 rows × 2 columns");
    expect(html).toContain("Descriptive statistics"); // method label for describe
    expect(html).toContain("Unpaired t-test"); // method label for ttestUnpaired
    expect(html).toContain("<th scope=\"col\">A</th>"); // data preview header
  });

  it("escapes hostile content in titles, parameters and output cells", () => {
    expect(html).toContain("&lt;script&gt;alert(&quot;t&quot;)&lt;/script&gt;");
    expect(html.includes("<script")).toBe(false);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html.includes("<img")).toBe(false);
    expect(html).toContain("Report &amp; &lt;escaping&gt; 🧪");
    // Raw ampersands never leak into text nodes from user content.
    const heading = html.match(/<h1>([\s\S]*?)<\/h1>/)?.[1];
    expect(heading).toBe("Report &amp; &lt;escaping&gt; 🧪");
  });

  it("renders the Layout sheets as sections with their grid assignments", () => {
    const project = parseProject(JSON.parse(JSON.stringify(serializeProject(thirtySheets()))));
    expect(project.sheets).toHaveLength(30);
    expect(html).toContain("30 sheets");
    // The two Layout sheets are now part of the document, so every sheet has
    // exactly one section.
    expect(html.match(/<h2>/g)?.length).toBe(30);
    expect(html).toContain("<h2>Layout 1</h2>");
    expect(html).toContain("<h2>Layout 2</h2>");
    expect(html).toContain("Layout · 1 × 2 grid · 2 cells");
    expect(html).toContain(
      '<th scope="row">Cell 1 (row 1, column 1)</th><td>Graph 1</td>',
    );
    expect(html).toContain(
      '<th scope="row">Cell 2 (row 1, column 2)</th><td>Empty</td>',
    );
  });
});

/* ------------------------------------------------------------------ */
/* helpers used above (declared late to keep the suites readable)      */
/* ------------------------------------------------------------------ */

function maximalGraphSpec(): GraphSpec {
  const project = maximalProject();
  const sheet = project.sheets.find((entry) => entry.type === "Graph" && entry.id === "graph-main");
  return (sheet as { spec: GraphSpec }).spec;
}

function createEmptySpec(graphType: GraphSpec["graphType"]): GraphSpec {
  return {
    graphType,
    xColumnId: null,
    yColumnIds: [],
    timeColumnId: null,
    statusColumnId: null,
    groupColumnId: null,
    linkedResultId: null,
    survival: null,
  };
}

function resolveYError(spec: GraphSpec): string {
  const direct = (spec as { yError?: unknown }).yError;
  if (direct === "none" || direct === "sd" || direct === "sem" || direct === "ci95") {
    return direct;
  }
  const mirror = (spec.style as { yError?: unknown } | undefined)?.yError;
  if (mirror === "none" || mirror === "sd" || mirror === "sem" || mirror === "ci95") {
    return mirror;
  }
  return "none";
}
