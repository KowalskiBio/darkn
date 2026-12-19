# Batch F — persistence & cross-surface (S086–S095)

Date: 2026-12-19  
Scope: `qa/approaches_simple.txt` workflows 86–95, run against the real TypeScript
`serializeProject` / `parseProject` and the real Rust `darkn-core` serde model.
No R process is needed for these workflows, so none was spawned.

## Verdicts

| ID | Workflow | Verdict | Evidence / outcome |
| --- | --- | --- | --- |
| S086 | Full round-trip: all sheet types + equations + templates | **FIXED** | 384 leaf fields compared, 0 dropped / 0 added / 0 changed. Fixed direct `GraphSpec.yError` loss and the `source: null` wire mismatch. |
| S087 | Browser save → browser load (server-side naming) | **FIXED** | Real `darkn-server`: hash name, saved Rust view, load, list, overwrite, and unknown-name fallback all pass. The same TS/Rust wire fixes were required for canonical equality. |
| S088 | Desktop-saved file → web app | **FIXED** | Rust-written desktop bytes reload losslessly in TS; a copied desktop file loads through the real server. Rust now also accepts the legacy omissions the TS loader already tolerated. |
| S089 | Original pre-annotations checkpoint loads unbroken | **PASS** | `db0c538` checkpoint: all 3 Data sheets and every cell survive; Rust view is value-identical; TS re-save is a fixed point. |
| S090 | Results referencing a deleted table | **PASS** | Dangling `tableId`/`table_id` references are preserved, no source is invented, refresh reports `The source data table is no longer available.`, and the last output remains. |
| S091 | Crash simulation → autosave recovery | **PASS** | Truncated JSON is catchable, root/body corruption is handled without a crash, and malformed Data sheets degrade to usable tables. App-level nuance documented below. |
| S092 | Hand-crafted project with duplicate sheet ids | **FIXED** | `parseProject` now keeps the first occurrence of each id. Rust preserves the raw duplicates; the TS editor sees only unambiguous sheets. |
| S093 | 50-sheet project — load time | **PASS** | Final run: serialize+stringify median **2.7 ms**, parse median **4.2 ms** for a 676 KiB / 50-sheet document. |
| S094 | Unicode/quotes/emoji in sheet and column titles | **PASS** | TS fixed point, Rust UTF-8/escaping, real server save/load bytes, and HTML escaping all pass. |
| S095 | HTML report export from a 30-sheet project | **GAP-DOCUMENTED** | Escaping and Data/Results/Graph rendering pass, but the header says “30 sheets” while 2 Layout sheets render no `<section>`/`<h2>`. `report.ts` is outside this batch's ownership and was not edited. |

## Files changed by batch F

- `src/lib/persistence.ts` — three fixes (below).
- `src-tauri/crates/darkn-core/src/document.rs` — additive serde defaults plus
  `qa_simple_f_fixtures_roundtrip` and `qa_simple_f_lenient_defaults` tests.
- `qa/simple-F/batchF.test.ts` — 37 runnable assertions covering S086–S095.
- `qa/simple-F/fixtures/*.wire.json` and `*.rust.json` — generated TS inputs and
  exact Rust-serde outputs for s086/s089/s092/s094.
- `qa/findings-simple-F.md` — this report.

`src/lib/templates.ts` was exercised but needed no change. No frontend
graph/layout modules, qPCR files, `report.ts`, or other parallel-agent files
were edited.

## Source fixes

### 1. Preserve direct `GraphSpec.yError` (S086)

`parseGraphSpec` used to resolve only `spec.style`; a top-level `yError` survived
only indirectly when a style block happened to carry the mirror. Legacy or
hand-written style-less graphs therefore silently lost error bars.

The loader now validates and retains the top-level `yError`, and when a style
block exists it synchronizes `style.yError` to the authoritative direct value.
A style-less graph stays style-less (its direct field is sufficient for
`resolveYError` and for the next save), so no style block is invented.

### 2. Omit `source` when it is null on the wire (S086/S087/S088)

Rust models `AnalysisSpec.source` as `Option<Value>` with
`skip_serializing_if = "Option::is_none"`; JSON `null` deserializes to `None`,
so the backend never writes it back. The TS serializer used to emit
`"source": null`, creating the only raw-wire asymmetry for well-formed docs.
It now omits the key for both `null` and `undefined`. The in-memory model still
restores `source: null` on load through `normalizeAnalysisSource`.

### 3. Deduplicate sheet ids keep-first (S092)

`parseProject` now drops later sheets whose id was already seen. Sheet ids drive
`mapSheet`, refresh, and layout references; the reducer previously updated every
sheet sharing an id in lockstep, so a rename of `dup-1` changed both copies.
The keep-first policy matches the loader's existing tolerate-and-drop handling
of malformed entries. Re-saving the deduplicated project is a fixed point.

### 4. Accept the TS loader's lenient legacy shapes in Rust (S088)

Additive-only `document.rs` changes (serialization of complete documents is
unchanged):

- `TableKind: Default = Column`, `ColumnKind: Default = Y`;
- `SheetData.kind` and `Column.kind` use `#[serde(default)]`;
- `AnalysisSpec.table_id` and `SheetGraph.table_id` default to `""`;
- `SheetResults.output` defaults to JSON null;
- layout `rows` / `cols` default to 1 (the TS `normalizeLayoutGrid` fallback).

`qa_simple_f_lenient_defaults` proves these are real deserializable and
re-serializable defaults, and that absent `source` remains absent on output.

## Test method (why this is not “it did not throw”)

1. `batchF.test.ts` builds a maximal canonical project and writes
   `fixtures/s086-canonical.wire.json` using the shipped TS serializer.
2. The same vitest run invokes
   `cargo test -p darkn-core --lib qa_simple_f`. The Rust test parses every
   `*.wire.json` into `darkn_core::document::Project`, checks value-level
   equality, and writes `*.rust.json` with `serde_json::to_string_pretty` — the
   exact call used by both desktop `save_project` and the HTTP server.
3. TS reads each `*.rust.json`, runs it through `parseProject` and
   `serializeProject`, and compares canonical JSON with the original wire.
   Canonicalization sorts object keys recursively; array order is significant.
   `1` and `1.0` compare equal because Rust stores cells as `f64`; on the Rust
   side the comparator does not collapse distinct large integers.
4. S087/S088 spawn the actual `src-tauri/target/debug/darkn-server` on
   `18800 + pid % 300` with an isolated data dir. The real browser client
   functions (`saveProject`, `loadProject`, `listProjects`) run unmodified after
   base-expanding their relative `/api/...` fetch URLs to that server.

Note: the pre-existing debug server binary initially rejected `Layout` because
it predated the Layout source variant. Rebuilding with
`cargo build -p darkn-server` resolved that build-artifact drift; it was not a
source defect.

## S086 field-by-field inventory

The canonical project has 9 sheets (3 Data, 3 Results, 2 Graph, 1 Layout), two
equations, and a template exercised through save/apply/export/import. The leaf
diff covers all of the following (wire names shown where they differ):

- **Project:** `version`, `id`, `name`, `created_at`, `sheets`, `equations`.
- **Equations:** `id`, `name`, `equation`, camelCase `createdAt`.
- **Data sheet:** `type`, `id`, `title`, `tableKind` → wire `kind`, `columns`,
  and materialized wire `rows`.
  - `tableKind`: `xy`, `column`, `multiVariable`.
  - **Column:** `id`, `title`, `kind`, `values`, `derivedFrom` → wire
    `derived_from`.
  - `kind`: `x`, `y`, `label`.
  - `derivedFrom`: `columnId` → `column_id`, `transform`; all four transforms
    `log10`, `ln`, `zscore`, `percentOfMax`, with materialized values retained.
  - **Cells:** finite numbers, strings (`"nd"`, `"NA"`, `"12,4"`), and nulls.
- **Results sheet:** `type`, `id`, `title`, `analysis`, `output` (object with
  nested table/null/string/emoji, and a legacy null output).
  - **Analysis:** `method`, `tableId` → `table_id`, `params` (numbers, null,
    arrays, nested object, quotes), `source` (full and legacy null).
  - **Source selection:** `primary`, `secondary`, `tertiary`, `many`, `time`,
    `status`, `group`, `subject`.
  - **Chain binding:** `group` contains `darkn-chain-v1:` with `parentId` and
    `paths`; decoding returns the original binding.
  - **Source options:** `ciWidth`, `welch`, `tails`, `mu`,
    `correlationMethod`, `nlregModel`, `nlregModelExtended`, `pAdj`, `exact`,
    `q`, `interaction`, `errorRatio`, `expectedType`, `customEquationId`,
    `customEquation`, `customStarts`; plus `dataHash`.
- **Graph sheet:** `type`, `id`, `title`, `tableId` → `table_id`, `spec`.
  - **Spec:** `graphType`, `xColumnId`, `yColumnIds`, `timeColumnId`,
    `statusColumnId`, `groupColumnId`, `linkedResultId`, `survival`, `style`,
    `pairedMode`, `yError`, `annotations`.
  - **Style:** complete x/y axis blocks (`title`, `autoRange`, `min`, `max`,
    `scale`, `tickInterval`, `tickFontSize`, `minorTicks`, `showLine`,
    `showGrid`); `font.family/baseSize/titleSize`;
    `series.palette/markerSize/markerOpacity/lineWidth/barGap`;
    `errorBars.source/mode`; `legend.show/position/fontSize/title`;
    `title.show/text/subtitle`; `background`;
    `significance.show/showNs`; `showPoints`; `yError`; `renderMode`;
    `secondaryAxis.seriesIds/title/log/range.min/range.max`.
  - **Annotations:** all four kinds (`text`, `line`, `arrow`, `rect`) and every
    optional field `x2`, `y2`, `text`, `color`, `size`, `axis`.
  - **Graph variants:** full styled `paired` graph and a style-less legacy
    `scatter` graph carrying direct `yError: "sd"`.
- **Layout sheet:** `type`, `id`, `title`, `rows`, `cols`, `cells`; each cell's
  `graphId` → `graph_id`, including explicit null cells and duplicate graph
  references.

Additional S086 assertions: the second TS serialize/parse pass is
byte-identical; all derived transforms survive with their source ids;
annotations/style extras/survival/pairedMode survive; equations survive; the
template library export/import round-trips and the applied graph retains the
template's resolved style, y-error mode, annotations, and graph type.

## Per-workflow notes

### S087 / S088 — real HTTP server and desktop bytes

`saveProject(null, project)` returns a 16-hex-digit `.json` name; the file on
disk is exactly the canonical Rust serde view. `loadProject(name)` restores the
same project, `listProjects()` reports size/mtime, re-saving the same document
reuses one hash-named file, and an unknown name follows the shipped
most-recent-project fallback. Copying `s086-canonical.rust.json` into the
server's projects directory as `desktop-export.json` makes it listable and
loadable by that name.

### S089 — checkpoint provenance and row-matrix normalization

The fixture is extracted from `git show db0c538:samples/sample-project.json`.
It contains 3 Data sheets and empty `rows` matrices with authoritative column
`values`. The loader keeps every column value verbatim; Rust preserves the raw
empty `rows`; TS serialization regenerates `rows` from column values and is a
fixed point from the first re-save onward.

### S090 — dangling references

Both Results `tableId` and Graph `tableId` remain `tab-deleted`. The source
snapshot is not re-pointed to the unrelated surviving table. The queue mirror
uses the shipped `App.runRefreshTask` lookup/error text and verifies the old
output `{n: 5, mean: 3.5}` is not wiped.

### S091 — corrupt autosave nuance

`JSON.parse` throws a catchable `SyntaxError`; `parseProject` rejects non-object
roots with `Project file is not a JSON object.`; parseable garbage is handled
with fallbacks. In `App.tsx` (`checkAutosave`), a load/parse failure enters the
catch branch that starts a fresh autosaving session. Therefore a **corrupt**
autosave does not show the recovery banner; the banner is for a loadable one.
This is existing intended-looking behavior (“No readable autosave”), not a
crash, and is recorded as a nuance rather than a persistence defect.

### S092 — duplicate ids

Raw fixture ids are `[dup-1, dup-1, res-unique, dup-2, dup-2]`; loaded ids are
`[dup-1, res-unique, dup-2]`, retaining the first data values `[1,2,3]` and the
first graph. No “Second occurrence” sheets remain to be edited in lockstep.
Rust intentionally stores the raw duplicates as-is; the TS loader dedupes on the
way back out, and that deduped document is stable.

### S093 — measured budget

50 sheets = 10 Data (4 columns × 1,000 rows each), 15 Results, 15 Graph, 10
Layout. Five measured iterations; final run: serialize+stringify median
**2.7 ms** (min 2.2 ms), parse median **4.2 ms** (min 3.7 ms), wire **676 KiB**.
The assertion budget is a generous 2,000 ms per median; the numbers above are
the evidence, not the budget.

### S094 — Unicode pipeline

Covers Hebrew, symbol scripts, emoji with ZWJ, combining marks, `µ`, `±`,
`Δ`, smart quotes, tabs/newlines, quotes, ampersands, and angle brackets in
project/sheet/column/equation names. Rust writes raw UTF-8 with JSON-required
escapes; server bytes contain the UTF-8 and escaped quotes; report HTML escapes
markup while preserving the Unicode text. The report renders sheets rather than
the project-level equation library, so equation text is not expected in HTML.

### S095 — documented Layout report gap

`src/lib/report.ts:386-397` switches only on `Data`, `Results`, and `Graph`
(there is no `case "Layout"`), while line 398 counts `project.sheets.length`.
For the 30-sheet fixture (6 Data + 12 Results + 10 Graph + 2 Layout), the header
therefore says “30 sheets” but only **28** sections and **28** `<h2>` elements
are emitted; “Layout 1”/“Layout 2” are absent. This is documented, not fixed,
because `report.ts` is outside batch F ownership. Data/Results/Graph content,
self-contained structure, and hostile-title/output escaping all pass.