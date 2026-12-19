// Deterministic fixtures for QA workflows C001-C010 (qPCR & gene expression).
//
// Several columns are marked "precomputed (GAP)": the app has no binary
// arithmetic / exp / log2 / row-wise transforms, so those quantities are
// calculated here exactly as a scientist would calculate them in a
// spreadsheet before pasting the result back into darkn. The vitest/R
// harnesses exercise the real import, derived-column, analysis, graph and
// report paths on the importable columns; the missing in-app math is
// documented in qa/findings-complex-1.md.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(HERE, "fixtures");

const fmt = (value) => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (!Number.isFinite(value)) return "";
  return String(Number(value.toFixed(6)));
};

function csv(headers, rows) {
  return [
    headers.join(","),
    ...rows.map((row) => row.map(fmt).join(",")),
  ].join("\n") + "\n";
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((sum, x) => sum + (x - m) ** 2, 0) / (xs.length - 1));
};

const files = new Map();

/* ------------------------------- C001 ---------------------------------- */
// 6 genes x control/treatment x 3 biological replicates. Raw Ct values are
// laid out sample x gene; Delta Ct and 2^-ddCt are precomputed (GAP).
const c001Samples = [
  { sample: "C1", condition: "Control", gapdh: 18.21 },
  { sample: "C2", condition: "Control", gapdh: 18.35 },
  { sample: "C3", condition: "Control", gapdh: 18.12 },
  { sample: "T1", condition: "Treatment", gapdh: 18.28 },
  { sample: "T2", condition: "Treatment", gapdh: 18.41 },
  { sample: "T3", condition: "Treatment", gapdh: 18.19 },
];
const c001Genes = {
  IL6: { ctrl: [5.9, 6.02, 5.84], trt: [2.82, 2.95, 2.76] },
  TNF: { ctrl: [6.8, 6.92, 6.71], trt: [5.42, 5.55, 5.33] },
  CXCL8: { ctrl: [4.2, 4.35, 4.11], trt: [2.15, 2.28, 2.07] },
  MMP9: { ctrl: [9.1, 9.22, 9.02], trt: [10.05, 10.18, 9.99] },
  VEGFA: { ctrl: [5.3, 5.42, 5.21], trt: [5.0, 5.12, 4.91] },
  IFNG: { ctrl: [10.2, 10.35, 10.11], trt: [6.15, 6.28, 6.07] },
};
const c001RawRows = c001Samples.map((entry, index) => {
  const row = [entry.sample, entry.condition, entry.gapdh];
  for (const values of Object.values(c001Genes)) {
    const dct = index < 3 ? values.ctrl[index] : values.trt[index - 3];
    row.push(entry.gapdh + dct);
  }
  return row;
});
files.set(
  "c001_ct_matrix.csv",
  csv(["Sample", "Condition", "GAPDH", ...Object.keys(c001Genes)], c001RawRows),
);

const c001DctRows = [0, 1, 2].flatMap((rep) => {
  const ctrlRow = [`C${rep + 1}`];
  const trtRow = [`T${rep + 1}`];
  for (const values of Object.values(c001Genes)) {
    ctrlRow.push(values.ctrl[rep], null);
    trtRow.push(null, values.trt[rep]);
  }
  return [ctrlRow, trtRow];
});
files.set(
  "c001_dct_gene_condition.csv",
  csv(
    [
      "Sample",
      ...Object.keys(c001Genes).flatMap((gene) => [
        `${gene}_Control_dCt`,
        `${gene}_Treatment_dCt`,
      ]),
    ],
    c001DctRows,
  ),
);

const c001ControlMeans = Object.fromEntries(
  Object.entries(c001Genes).map(([gene, values]) => [gene, mean(values.ctrl)]),
);
const c001ExpressionRows = c001Samples.map((entry, index) => {
  const row = [entry.sample, entry.condition];
  for (const [gene, values] of Object.entries(c001Genes)) {
    const dct = index < 3 ? values.ctrl[index] : values.trt[index - 3];
    row.push(2 ** -(dct - c001ControlMeans[gene]));
  }
  return row;
});
files.set(
  "c001_expression_precomputed.csv",
  csv(
    ["Sample", "Condition", ...Object.keys(c001Genes).map((gene) => `${gene}_FC`)],
    c001ExpressionRows,
  ),
);

const c001SummaryHeader = [];
const c001SummaryRow = [];
for (const gene of Object.keys(c001Genes)) {
  const values = c001ExpressionRows.map((row) => row[2 + Object.keys(c001Genes).indexOf(gene)]);
  c001SummaryHeader.push(`${gene}_Mean`, `${gene}_Mean_SD`);
  c001SummaryRow.push(mean(values), sd(values));
}
files.set("c001_summary_precomputed.csv", csv(c001SummaryHeader, [c001SummaryRow]));

/* ------------------------------- C002 ---------------------------------- */
// Ct vs log10(dilution). Dilution is a real raw column; log10 is applied with
// the app's derived-column transform. Efficiency and CI gates are GAP math.
const c002 = {
  EF1A: [20.0, 23.35, 26.7, 30.05, 33.4],
  BAD_HIGH: [19.5, 22.35, 25.2, 28.05, 30.9],
  BAD_LOW: [21.0, 25.05, 29.1, 33.15, 37.2],
  BORDERLINE: [20.5, 23.77, 26.56, 29.98, 33.05],
};
const c002Rows = [1, 0.1, 0.01, 0.001, 0.0001].map((dilution, index) => [
  dilution,
  ...Object.values(c002).map((values) => values[index]),
]);
files.set(
  "c002_dilution.csv",
  csv(["Dilution", ...Object.keys(c002).map((name) => `${name}_Ct`)], c002Rows),
);

/* ------------------------------- C003 ---------------------------------- */
// 12 samples measured in technical triplicate. One Rep2 well is a deliberate
// outlier. Mean/SD/CV and the exclusion flag are precomputed (GAP: no
// row-wise statistics or per-row Grubbs scan in the app).
const c003Rep1 = [24.1, 24.22, 23.98, 24.31, 24.05, 24.18, 24.27, 23.91, 24.35, 24.12, 24.2, 24.08];
const c003Rep2 = [24.16, 24.18, 24.05, 24.28, 24.11, 24.24, 29.84, 23.97, 24.3, 24.19, 24.15, 24.13];
const c003Rep3 = [24.08, 24.25, 24.01, 24.2, 24.14, 24.12, 24.31, 24.02, 24.29, 24.09, 24.23, 24.05];
const c003Rows = c003Rep1.map((_, index) => {
  const reps = [c003Rep1[index], c003Rep2[index], c003Rep3[index]];
  const m = mean(reps);
  const s = sd(reps);
  const flagged = index === 6;
  return [
    `S${String(index + 1).padStart(2, "0")}`,
    "IL6",
    ...reps,
    m,
    s,
    (100 * s) / m,
    flagged ? "EXCLUDE: Ct_Rep2 Grubbs outlier" : "",
  ];
});
files.set(
  "c003_triplicates.csv",
  csv(
    ["Sample", "Gene", "Ct_Rep1", "Ct_Rep2", "Ct_Rep3", "Mean_Ct", "SD_Ct", "CV_pct", "Flag"],
    c003Rows,
  ),
);

/* ------------------------------- C004 ---------------------------------- */
const c004Times = [0, 1, 3, 6, 12, 24];
const c004Subjects = {
  S1: [5.1, 6.02, 7.15, 8.3, 9.1, 9.85],
  S2: [4.82, 5.88, 6.99, 8.05, 8.92, 9.6],
  S3: [5.51, 6.4, 7.52, 8.61, 9.48, 10.21],
  S4: [4.95, 6.1, 7.2, 8.33, 9.2, 9.95],
};
files.set(
  "c004_repeated.csv",
  csv(
    ["Subject", ...c004Times.map((time) => `T${time}`)],
    Object.entries(c004Subjects).map(([subject, values]) => [subject, ...values]),
  ),
);
files.set(
  "c004_time_by_subject.csv",
  csv(
    ["Time_h", ...Object.keys(c004Subjects)],
    c004Times.map((time, index) => [
      time,
      ...Object.values(c004Subjects).map((values) => values[index]),
    ]),
  ),
);

/* ------------------------------- C005 ---------------------------------- */
// 3 candidate reference genes x 5 conditions x 6 samples. ACTB is stable;
// GAPDH drifts with condition; RPL13A is unstable.
const c005Conditions = ["Normoxia", "Hypoxia", "SerumStarve", "Confluent", "Sparse"];
const c005Bases = {
  ACTB: [17.2, 17.5, 17.1, 17.4, 17.3, 17.6],
  GAPDH: [18.0, 18.3, 17.9, 18.2, 18.1, 18.4],
  RPL13A: [20.1, 20.4, 19.9, 20.3, 20.0, 20.5],
};
const c005Effects = {
  ACTB: [0, 0.05, -0.03, 0.02, -0.04],
  GAPDH: [0, 0.35, 0.7, 1.05, 1.4],
  RPL13A: [0, -0.8, 0.9, -1.1, 1.3],
};
const c005Residual = [
  [0.02, -0.03, 0.01, -0.02, 0.03, -0.01],
  [-0.02, 0.02, -0.01, 0.03, -0.02, 0.01],
  [0.01, 0.02, -0.02, 0.01, -0.03, 0.02],
  [-0.01, -0.02, 0.03, -0.01, 0.02, -0.03],
  [0.03, -0.01, 0.02, -0.02, 0.01, -0.02],
];
const c005Rows = c005Bases.ACTB.map((_, sampleIndex) => {
  const row = [`S${sampleIndex + 1}`];
  for (const gene of Object.keys(c005Bases)) {
    c005Conditions.forEach((__, conditionIndex) => {
      row.push(
        c005Bases[gene][sampleIndex] +
          c005Effects[gene][conditionIndex] +
          c005Residual[conditionIndex][sampleIndex],
      );
    });
  }
  return row;
});
files.set(
  "c005_reference_genes.csv",
  csv(
    [
      "Sample",
      ...Object.keys(c005Bases).flatMap((gene) =>
        c005Conditions.map((condition) => `${gene}_${condition}`),
      ),
    ],
    c005Rows,
  ),
);

/* ------------------------------- C006 ---------------------------------- */
const c006Ntc = [40, 40, 33.42, 40, 40, 40, 40, 39.1];
const c006Samples = [22.4, 23.1, 24.8, 25.2, 22.9, 26.4, 23.7, 24.1, 25.8, 22.6, 23.3, 24.9];
files.set(
  "c006_ntc.csv",
  csv(
    ["NTC_Well", "NTC_Ct", "Sample_Well", "Sample_Ct"],
    Array.from({ length: Math.max(c006Ntc.length, c006Samples.length) }, (_, index) => [
      index < c006Ntc.length ? `NTC${String(index + 1).padStart(2, "0")}` : "",
      index < c006Ntc.length ? c006Ntc[index] : null,
      index < c006Samples.length ? `S${String(index + 1).padStart(2, "0")}` : "",
      index < c006Samples.length ? c006Samples[index] : null,
    ]),
  ),
);

/* ------------------------------- C007 ---------------------------------- */
const c007Genes = [
  "IL6", "TNF", "CXCL8", "IL1B", "IL10", "CCL2", "MMP9", "VEGFA",
  "IFNG", "ICAM1", "VCAM1", "SOD2", "HMOX1", "NFKB1", "RELA", "AKT1",
  "MAPK1", "TP53", "BCL2", "BAX", "CASP3", "PCNA", "MKI67", "FAILED",
];
const c007Hits = new Set(["IL6", "CXCL8", "IFNG", "HMOX1", "BAX", "CXCL10"]);
const c007Noise = [
  [0.05, -0.04, 0.03, -0.02],
  [-0.03, 0.04, -0.02, 0.01],
  [0.02, 0.01, -0.04, 0.03],
];
const c007Rows = [0, 1, 2, 3].map((rep) => {
  const row = [`R${rep + 1}`];
  c007Genes.forEach((gene, geneIndex) => {
    if (gene === "FAILED") {
      row.push(rep === 0 ? 22.1 : null, rep === 0 ? 22.4 : null);
      return;
    }
    const base = 18 + (geneIndex % 8) * 0.8;
    const effect = c007Hits.has(gene) ? 2.4 + (geneIndex % 4) * 0.35 : 0.15;
    const control = base + c007Noise[geneIndex % 3][rep];
    const treatment = base - effect + c007Noise[(geneIndex + 1) % 3][rep];
    row.push(control, treatment);
  });
  return row;
});
files.set(
  "c007_screen.csv",
  csv(
    ["Replicate", ...c007Genes.flatMap((gene) => [`${gene}_Control`, `${gene}_Treatment`])],
    c007Rows,
  ),
);

/* ------------------------------- C008 ---------------------------------- */
// Precomputed volcano summary. log2FC and -log10(p) are derived in a
// spreadsheet (GAP); p is also imported so the app's real log10 transform can
// be checked against the supplied -log10(p) column.
const c008Genes = c007Genes.filter((gene) => gene !== "FAILED");
const c008Rows = c008Genes.map((gene, index) => {
  const log2fc = ((index % 7) - 3) * 0.85 + (c007Hits.has(gene) ? 1.6 : 0);
  const p = Math.min(0.95, 10 ** (-(0.35 + ((index * 7) % 23) / 3)));
  return [gene, log2fc, p.toExponential(12), -Math.log10(p)];
});
files.set(
  "c008_volcano_precomputed.csv",
  csv(["Gene", "log2FC", "p", "negLog10P"], c008Rows),
);

/* ------------------------------- C009 ---------------------------------- */
const c009ControlPos = [120, 135, 118, 142];
const c009ControlTotal = [12000, 12500, 11800, 13000];
const c009TreatmentPos = [520, 480, 555, 505];
const c009TreatmentTotal = [12200, 11900, 12600, 12100];
const c009CountRows = [];
for (let i = 0; i < 4; i += 1) {
  c009CountRows.push([`C${i + 1}`, "Control", c009ControlPos[i], c009ControlTotal[i], 0.001]);
  c009CountRows.push([`T${i + 1}`, "Treatment", c009TreatmentPos[i], c009TreatmentTotal[i], 0.001]);
}
files.set(
  "c009_partition_counts.csv",
  csv(["Lane", "Condition", "PositivePartitions", "TotalPartitions", "DropletVolume_uL"], c009CountRows),
);
const c009ConcentrationRows = [0, 1, 2, 3].map((index) => {
  const control = -Math.log(1 - c009ControlPos[index] / c009ControlTotal[index]) / 0.001;
  const treatment = -Math.log(1 - c009TreatmentPos[index] / c009TreatmentTotal[index]) / 0.001;
  return [`L${index + 1}`, control, treatment, Math.log(control), Math.log(treatment)];
});
files.set(
  "c009_concentration_precomputed.csv",
  csv(
    ["Lane", "Control_conc", "Treatment_conc", "Control_lnConc", "Treatment_lnConc"],
    c009ConcentrationRows,
  ),
);

/* ------------------------------- C010 ---------------------------------- */
const c010Input = [26.1, 25.92, 26.21, 26.03];
const c010H3Ip = [23.72, 23.55, 23.9, 23.61];
const c010IggIp = [25.81, 25.6, 25.95, 25.72];
const c010Rows = c010Input.map((input, index) => {
  const h3 = 2 ** (input - c010H3Ip[index]) * 10;
  const igg = 2 ** (input - c010IggIp[index]) * 10;
  return [`S${index + 1}`, 10, input, c010H3Ip[index], input, c010IggIp[index], h3, igg];
});
files.set(
  "c010_chip.csv",
  csv(
    [
      "Sample", "DilutionFactor", "H3K4me3_Ct_Input", "H3K4me3_Ct_IP",
      "IgG_Ct_Input", "IgG_Ct_IP", "H3K4me3_PctInput", "IgG_PctInput",
    ],
    c010Rows,
  ),
);
const c010H3 = c010Rows.map((row) => row[6]);
const c010Igg = c010Rows.map((row) => row[7]);
files.set(
  "c010_summary_precomputed.csv",
  csv(
    ["H3K4me3_Mean", "H3K4me3_Mean_SD", "IgG_Mean", "IgG_Mean_SD"],
    [[mean(c010H3), sd(c010H3), mean(c010Igg), sd(c010Igg)]],
  ),
);

export function ensureFixtures() {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  for (const [name, text] of files) {
    writeFileSync(join(FIXTURE_DIR, name), text);
  }
  return [...files.keys()];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const written = ensureFixtures();
  console.log(`wrote ${written.length} fixtures to ${FIXTURE_DIR}`);
}