/**
 * Bundled sample datasets for the Samples gallery.
 *
 * Dose response, two-group comparison, and survival reuse the data in
 * samples/*.csv (imported verbatim and parsed with the real CSV importer);
 * the two-way ANOVA layout and growth curves are defined inline. Every
 * build() call produces fresh sheet/column ids so inserting the same
 * sample twice yields independent sheets.
 */

import doseResponseCsv from "../../samples/dose_response.csv?raw";
import survivalCsv from "../../samples/survival.csv?raw";
import twoGroupsCsv from "../../samples/two_groups.csv?raw";
import {
  buildDataSheet,
  parseDelimitedText,
} from "./import";
import {
  createColumn,
  createId,
  type Cell,
  type ColumnKind,
  type Project,
  type SheetData,
  type TableKind,
} from "./model";

export interface SampleDataset {
  id: string;
  name: string;
  description: string;
  build: () => SheetData;
}

interface CsvSheetOptions {
  title: string;
  tableKind: TableKind;
  titles: string[];
  kinds: ColumnKind[];
}

function csvSheet(raw: string, options: CsvSheetOptions): SheetData {
  const parsed = parseDelimitedText(raw);
  const sheet = buildDataSheet(parsed, {
    title: options.title,
    tableKind: options.tableKind,
    kinds: options.kinds,
  });
  return {
    ...sheet,
    columns: sheet.columns.map((column, index) => ({
      ...column,
      title: options.titles[index] ?? column.title,
    })),
  };
}

function literalSheet(options: {
  title: string;
  tableKind: TableKind;
  columns: Array<{ title: string; kind: ColumnKind; values: Cell[] }>;
}): SheetData {
  return {
    type: "Data",
    id: createId(),
    title: options.title,
    tableKind: options.tableKind,
    columns: options.columns.map((column) =>
      createColumn(column.kind, column.title, [...column.values]),
    ),
  };
}

const doseResponse: SampleDataset = {
  id: "dose-response",
  name: "Dose response",
  description:
    "Ten-point dose–response curve (4PL-shaped plateau); XY table for nonlinear regression.",
  build: () =>
    csvSheet(doseResponseCsv, {
      title: "Dose response",
      tableKind: "xy",
      titles: ["Dose", "Response"],
      kinds: ["x", "y"],
    }),
};

const twoGroups: SampleDataset = {
  id: "two-groups",
  name: "Two-group comparison",
  description:
    "Treatment vs. control measurements in paired columns; run an unpaired t-test.",
  build: () =>
    csvSheet(twoGroupsCsv, {
      title: "Treatment vs control",
      tableKind: "column",
      titles: ["Treatment", "Control"],
      kinds: ["y", "y"],
    }),
};

const survival: SampleDataset = {
  id: "survival",
  name: "Survival",
  description:
    "Time-to-event data with censoring status and two groups; fits Kaplan–Meier curves.",
  build: () =>
    csvSheet(survivalCsv, {
      title: "Survival",
      tableKind: "multiVariable",
      titles: ["Months", "Status", "Group"],
      kinds: ["x", "y", "label"],
    }),
};

const twoWayAnova: SampleDataset = {
  id: "two-way-anova",
  name: "Two-way ANOVA layout",
  description:
    "Response measured across Drug × Dose levels (2×3 design, two replicates); long-format layout.",
  build: () =>
    literalSheet({
      title: "Two-way ANOVA",
      tableKind: "multiVariable",
      columns: [
        {
          title: "Drug",
          kind: "label",
          values: [
            "DrugA", "DrugA", "DrugA", "DrugA", "DrugA", "DrugA",
            "DrugB", "DrugB", "DrugB", "DrugB", "DrugB", "DrugB",
          ],
        },
        {
          title: "Dose level",
          kind: "label",
          values: [
            "Low", "Low", "Mid", "Mid", "High", "High",
            "Low", "Low", "Mid", "Mid", "High", "High",
          ],
        },
        {
          title: "Response",
          kind: "y",
          values: [12.1, 11.8, 18.4, 19.1, 24.7, 25.2, 10.9, 11.3, 14.6, 15, 17.8, 18.4],
        },
      ],
    }),
};

const growthCurves: SampleDataset = {
  id: "growth-curves",
  name: "Growth curves",
  description:
    "Tumor volume over 20 days for control and two treatments; XY table with three Y series.",
  build: () =>
    literalSheet({
      title: "Growth curves",
      tableKind: "xy",
      columns: [
        {
          title: "Day",
          kind: "x",
          values: [0, 2, 4, 6, 8, 10, 12, 16, 20],
        },
        {
          title: "Control",
          kind: "y",
          values: [45, 78, 132, 228, 375, 552, 810, 1120, 1390],
        },
        {
          title: "Drug A",
          kind: "y",
          values: [44, 70, 105, 150, 205, 262, 340, 420, 505],
        },
        {
          title: "Drug B",
          kind: "y",
          values: [46, 66, 92, 124, 158, 196, 240, 282, 318],
        },
      ],
    }),
};

export const SAMPLE_DATASETS: SampleDataset[] = [
  doseResponse,
  twoGroups,
  survival,
  twoWayAnova,
  growthCurves,
];

/** A full demo project containing every bundled sample dataset. */
export function createDemoProject(name = "Sample demo project"): Project {
  return {
    version: 1,
    id: createId(),
    name,
    created_at: new Date().toISOString(),
    sheets: SAMPLE_DATASETS.map((dataset) => dataset.build()),
  };
}
