// Deterministic fixtures for QA workflows C053-C062 (cell biology & flow
// cytometry). Run from the repository root:
//
//   node qa/complex-6/make-fixtures.mjs
//
// Raw files preserve the quantities a scientist actually records: flow
// percentages, cell-cycle counts, apoptosis quadrant counts, colony counts,
// nested field/well measurements, organoid growth curves and washout recovery.
// darkn's derived-column engine only supports log10, ln, z-score and
// percent-of-max, so arcsin/logit/sqrt transforms, plating efficiency,
// surviving fraction, viable/dead collapsing and growth-rate extraction are
// materialized by the QA harness as ordinary computed columns (the manual
// spreadsheet work a user currently has to do).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(HERE, "fixtures");

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(random) {
  const u = Math.max(random(), Number.EPSILON);
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const fmt = (value) => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (!Number.isFinite(value)) return "";
  return String(Number(value.toFixed(6)));
};

function csv(headers, rows) {
  return (
    [headers.join(","), ...rows.map((row) => row.map(fmt).join(","))].join("\n") +
    "\n"
  );
}

function multinomial(random, n, probs) {
  const counts = probs.map(() => 0);
  for (let i = 0; i < n; i += 1) {
    const u = random();
    let cumulative = 0;
    for (let j = 0; j < probs.length; j += 1) {
      cumulative += probs[j];
      if (u <= cumulative || j === probs.length - 1) {
        counts[j] += 1;
        break;
      }
    }
  }
  return counts;
}

const files = new Map();

/* ------------------------------- C053 ---------------------------------- */
// Flow percent-positive, two conditions, eight donors each. Treatment sits
// near the 100% ceiling (one donor 99.7%). The raw Welch t-test is just below
// 0.05; log10 and logit are just above it while arcsin stays below.
{
  const control = [60.5, 86.2, 75.7, 83.5, 68, 88.9, 95.3, 91.4];
  const treatment = [94, 99.7, 96.6, 91.9, 83.6, 91.8, 90.9, 86.9];
  files.set(
    "c053_flow_percent.csv",
    csv(
      ["Donor", "Control_percent", "Treatment_percent"],
      control.map((value, i) => [i + 1, value, treatment[i]]),
    ),
  );
}

/* ------------------------------- C054 ---------------------------------- */
// Cell-cycle distribution: 200 nuclei per sample, six samples per condition.
// Control profile 55/25/20; DrugA shifts toward S; DrugB arrests in G2/M.
{
  const random = rng(54054);
  const profiles = [
    ["Control", [0.55, 0.25, 0.2]],
    ["DrugA", [0.4, 0.35, 0.25]],
    ["DrugB", [0.3, 0.2, 0.5]],
  ];
  const rows = [];
  for (const [condition, probs] of profiles) {
    for (let rep = 1; rep <= 6; rep += 1) {
      const [g1, s, g2m] = multinomial(random, 200, probs);
      rows.push([`${condition}_${rep}`, condition, rep, g1, s, g2m, g1 + s + g2m]);
    }
  }
  files.set(
    "c054_cell_cycle.csv",
    csv(["Sample", "Condition", "Replicate", "G1", "S", "G2M", "Total"], rows),
  );
}

/* ------------------------------- C055 ---------------------------------- */
// Apoptosis quadrants: 1,000 events per sample, four wells per condition.
// Viable is defined as Live + Early; Dead as Late + Dead.
{
  const random = rng(55055);
  const profiles = [
    ["Control", [0.78, 0.09, 0.08, 0.05]],
    ["DrugX", [0.52, 0.17, 0.19, 0.12]],
    ["DrugY", [0.35, 0.2, 0.25, 0.2]],
  ];
  const rows = [];
  for (const [condition, probs] of profiles) {
    for (let rep = 1; rep <= 4; rep += 1) {
      const [live, early, late, dead] = multinomial(random, 1000, probs);
      rows.push([
        `${condition}_${rep}`,
        condition,
        rep,
        live,
        early,
        late,
        dead,
        live + early + late + dead,
      ]);
    }
  }
  files.set(
    "c055_apoptosis.csv",
    csv(
      ["Sample", "Condition", "Replicate", "Live", "Early", "Late", "Dead", "Total"],
      rows,
    ),
  );
}

/* ------------------------------- C056 ---------------------------------- */
// Transfection optimization: five reagents, six wells each. The top two
// reagents sit near the ceiling; in the full five-group Tukey family the
// raw-scale comparison is not significant (p = 0.065) while arcsin
// (p = 0.0015) and logit (p = 1.1e-5) separate them.
{
  const reagents = [
    ["Reagent1", [30, 35, 33, 38, 32, 36]],
    ["Reagent2", [50, 55, 52, 58, 54, 56]],
    ["Reagent3", [68, 72, 70, 74, 69, 73]],
    ["Reagent4", [90.4, 88.4, 90.9, 88.8, 88.4, 88.4]],
    ["Reagent5", [93.7, 92.5, 91.9, 92.9, 93.7, 92]],
  ];
  files.set(
    "c056_transfection.csv",
    csv(
      ["Replicate", ...reagents.map(([name]) => name)],
      Array.from({ length: 6 }, (_, i) => [
        i + 1,
        ...reagents.map(([, values]) => values[i]),
      ]),
    ),
  );
}

/* ------------------------------- C057 ---------------------------------- */
// Colony formation: three treatment lines, 12 dishes each, with different
// seeding densities. Counts are deliberately overdispersed (negative
// binomial, variance/mean > 1), so raw-count normality fails while log10
// counts are consistent with normality.
{
  const control = [58, 136, 73, 56, 66, 173, 85, 58, 79, 69, 87, 113];
  const drugA = [56, 43, 25, 46, 35, 41, 47, 86, 39, 74, 53, 67];
  const drugB = [45, 23, 15, 17, 22, 15, 49, 18, 44, 14, 13, 11];
  const rows = [];
  const add = (line, seeded, counts) => {
    counts.forEach((count, i) => rows.push([`${line}_${i + 1}`, line, seeded, count]));
  };
  add("Control", 200, control);
  add("DrugA", 500, drugA);
  add("DrugB", 1000, drugB);
  files.set(
    "c057_colony.csv",
    csv(["Dish", "Treatment", "Seeded", "Colonies"], rows),
  );
}

/* ------------------------------- C058 ---------------------------------- */
// Wound assay pseudoreplication: 2 conditions x 6 wells x 4 fields.
// Well-to-well SD is large relative to the treatment effect; fields within a
// well are similar. Naive field-level ANOVA is anti-conservative.
{
  const y = [
    41.51, 44.68, 46.67, 44.3, 48.66, 51.35, 50.94, 48, 55.9, 59.85, 62.48,
    63.17, 55.16, 49.85, 47.94, 44.34, 66.39, 65.91, 68.6, 70.09, 42.49,
    39.33, 28.76, 39.53, 45.72, 50.09, 49.37, 41.83, 73.47, 62.67, 69.76,
    70.92, 73.73, 73.22, 76.54, 75.78, 61.82, 70.52, 76.04, 74.73, 62.25,
    60.74, 57.18, 62.31, 48.34, 47.99, 52.65, 48.1,
  ];
  const rows = [];
  let index = 0;
  for (const condition of ["Control", "Treatment"]) {
    const prefix = condition === "Control" ? "C" : "T";
    for (let well = 1; well <= 6; well += 1) {
      for (let field = 1; field <= 4; field += 1) {
        rows.push([
          `${prefix}${well}_F${field}`,
          `${prefix}${well}`,
          condition,
          y[index],
        ]);
        index += 1;
      }
    }
  }
  files.set(
    "c058_wound_fields.csv",
    csv(["Field", "Well", "Condition", "ClosurePct"], rows),
  );
}

/* ------------------------------- C059 ---------------------------------- */
// Organoid growth: 3 lines x 3 batches x 3 organoids, five days.
// Batch shifts both baseline size and growth rate. Per-organoid exponential
// rates are fitted by customFit, then modeled with line fixed/batch random.
{
  const random = rng(59059);
  const lines = [
    ["LineA", 80, 0.18],
    ["LineB", 90, 0.24],
    ["LineC", 70, 0.13],
  ];
  const batches = [
    ["B1", 5, 0.012],
    ["B2", 0, 0],
    ["B3", -5, -0.012],
  ];
  const days = [0, 3, 7, 10, 14];
  const rows = [];
  for (const [line, baseSize, baseRate] of lines) {
    for (const [batch, sizeOffset, rateOffset] of batches) {
      for (let organoid = 1; organoid <= 3; organoid += 1) {
        const id = `${line}_${batch}_O${organoid}`;
        const s0 = baseSize + sizeOffset + 4 * normal(random);
        const k = baseRate + rateOffset + 0.008 * normal(random);
        for (const day of days) {
          const size = s0 * Math.exp(k * day) * (1 + 0.05 * normal(random));
          rows.push([id, line, batch, day, size]);
        }
      }
    }
  }
  files.set(
    "c059_organoid_growth.csv",
    csv(["Organoid", "Line", "Batch", "Day", "Size_um2"], rows),
  );

  // Colony-like organoid counts per well (3 lines x 3 batches x 4 wells),
  // overdispersed negative-binomial counts. Used for the normality-default
  // probe requested for C059.
  const counts = {
    LineA: [30, 30, 18, 25, 36, 45, 23, 26, 53, 9, 19, 44],
    LineB: [17, 47, 34, 15, 12, 44, 20, 44, 42, 68, 22, 54],
    LineC: [55, 33, 55, 30, 60, 88, 47, 40, 47, 53, 117, 146],
  };
  const countRows = [];
  for (const [line, values] of Object.entries(counts)) {
    values.forEach((count, i) => {
      const batch = `B${Math.floor(i / 4) + 1}`;
      countRows.push([`${line}_${batch}_W${(i % 4) + 1}`, line, batch, count]);
    });
  }
  files.set(
    "c059_organoid_counts.csv",
    csv(["Well", "Line", "Batch", "ColonyCount"], countRows),
  );
}

/* ------------------------------- C060 ---------------------------------- */
// EdU proliferation index, ten fields per condition. Includes 0% and 100%
// boundary values: arcsin handles them, logit needs an explicit adjustment,
// and native log10 silently drops the 0% row.
{
  const control = [8, 12, 15, 10, 9, 11, 14, 0, 13, 10];
  const treatment = [45, 52, 48, 55, 50, 47, 53, 100, 49, 51];
  files.set(
    "c060_edu.csv",
    csv(
      ["Field", "Control_percent", "Treatment_percent"],
      control.map((value, i) => [i + 1, value, treatment[i]]),
    ),
  );
}

/* ------------------------------- C061 ---------------------------------- */
// Transwell migration: 2 conditions x 6 wells x 3 fields, counts per field.
// Strong well clustering (ICC ~0.85) makes the naive field ANOVA misleading.
{
  const y = [
    90, 86, 75, 36, 36, 14, 30, 29, 33, 12, 38, 26, 28, 37, 37, 50, 64, 63,
    75, 63, 76, 70, 60, 64, 66, 72, 62, 64, 65, 79, 46, 52, 49, 48, 47, 48,
  ];
  const rows = [];
  let index = 0;
  for (const condition of ["Control", "Treatment"]) {
    const prefix = condition === "Control" ? "C" : "T";
    for (let well = 1; well <= 6; well += 1) {
      for (let field = 1; field <= 3; field += 1) {
        rows.push([
          `${prefix}${well}_F${field}`,
          `${prefix}${well}`,
          condition,
          y[index],
        ]);
        index += 1;
      }
    }
  }
  files.set(
    "c061_transwell.csv",
    csv(["Field", "Well", "Condition", "MigratedCells"], rows),
  );
}

/* ------------------------------- C062 ---------------------------------- */
// Drug washout recovery: three concentrations x four replicate wells,
// sampled over 24 h. Recovery follows B - A*exp(-k*t) with slower k at higher
// concentration; t1/2 = ln2/k.
{
  const random = rng(62062);
  const concentrations = [
    ["0_uM", 0.8],
    ["1_uM", 0.35],
    ["10_uM", 0.12],
  ];
  const times = [0, 1, 2, 4, 8, 12, 24];
  const rows = [];
  for (const [label, baseK] of concentrations) {
    for (let rep = 1; rep <= 4; rep += 1) {
      const k = baseK * (1 + 0.08 * normal(random));
      const b = 100 + 1.5 * normal(random);
      const a = b - 15 + 2 * normal(random);
      for (const time of times) {
        const recovery = b - a * Math.exp(-k * time) + 1.5 * normal(random);
        rows.push([`${label}_R${rep}`, label, rep, time, recovery]);
      }
    }
  }
  files.set(
    "c062_washout.csv",
    csv(["Well", "Concentration", "Replicate", "Time_h", "RecoveryPct"], rows),
  );
}

mkdirSync(FIXTURE_DIR, { recursive: true });
for (const [name, content] of files) {
  writeFileSync(join(FIXTURE_DIR, name), content);
}
console.log(`wrote ${files.size} fixtures to ${FIXTURE_DIR}`);