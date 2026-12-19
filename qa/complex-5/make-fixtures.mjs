// Deterministic fixtures for QA workflows C043-C052 (microbiology & growth).
// Run from the repository root:
//
//   node qa/complex-5/make-fixtures.mjs
//
// Raw assay files deliberately retain the shape a plate reader / colony
// counter would export: wide time-course columns, a long MIC panel, wide
// checkerboard grids, and per-strain biofilm columns. darkn's derived-column
// engine only supports log10, ln, z-score and percent-of-max, so ratios,
// differences, windowed subsets, peak picking, FIC arithmetic and log-reduction
// floors must be materialized by the QA harness as explicit computed columns.
// Those are QA workarounds, not native darkn formula support.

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

const files = new Map();

// Smooth lag -> exponential -> decelerating/stationary OD curve. The
// exponential segment is exactly log-linear so windowed slopes have a known
// interpretation.
function growthCurve(time, p, random) {
  const { od0, mu, lag, expEnd, capacity, noise } = p;
  let od;
  if (time <= lag) {
    od = od0;
  } else if (time <= expEnd) {
    od = od0 * Math.exp(mu * (time - lag));
  } else {
    const atEnd = od0 * Math.exp(mu * (expEnd - lag));
    od = capacity - (capacity - atEnd) * Math.exp(-(time - expEnd) / 90);
  }
  return od * Math.exp(noise * normal(random));
}

/* ------------------------------- C043 ---------------------------------- */
// OD600 every 15 min for three cultures. Exponential window 90-270 min.
{
  const random = rng(43043);
  const times = Array.from({ length: 41 }, (_, i) => i * 15);
  const reps = [
    { od0: 0.05, mu: 0.0092, lag: 60, expEnd: 300, capacity: 1.1, noise: 0.015 },
    { od0: 0.052, mu: 0.0095, lag: 60, expEnd: 300, capacity: 1.15, noise: 0.015 },
    { od0: 0.048, mu: 0.0098, lag: 60, expEnd: 300, capacity: 1.05, noise: 0.015 },
  ];
  const rows = times.map((time) => [
    time,
    ...reps.map((p) => growthCurve(time, p, random)),
  ]);
  files.set(
    "c043_growth_curves.csv",
    csv(["Time_min", "OD600_rep1", "OD600_rep2", "OD600_rep3"], rows),
  );
}

/* ------------------------------- C044 ---------------------------------- */
// Four media x triplicate. True mu: LB .011, M9 .0055, BHI .009, TSB .0075.
{
  const random = rng(44044);
  const times = Array.from({ length: 25 }, (_, i) => i * 20);
  const media = [
    { name: "LB", mu: 0.011, capacity: 1.2 },
    { name: "M9", mu: 0.0055, capacity: 0.85 },
    { name: "BHI", mu: 0.009, capacity: 1.1 },
    { name: "TSB", mu: 0.0075, capacity: 1.0 },
  ];
  const curves = media.flatMap((medium, mediumIndex) =>
    Array.from({ length: 3 }, (_, rep) => ({
      medium: medium.name,
      rep: rep + 1,
      p: {
        od0: 0.048 + 0.002 * mediumIndex + 0.001 * rep,
        mu: medium.mu * (1 + 0.04 * normal(random)),
        lag: 40,
        expEnd: 280,
        capacity: medium.capacity,
        noise: 0.018,
      },
    })),
  );
  const rows = times.map((time) => [
    time,
    ...curves.map((curve) => growthCurve(time, curve.p, random)),
  ]);
  files.set(
    "c044_media_growth.csv",
    csv(
      [
        "Time_min",
        ...curves.map((curve) => `${curve.medium}_rep${curve.rep}`),
      ],
      rows,
    ),
  );
}

/* ------------------------------- C045 ---------------------------------- */
// Three competition lines over 11 serial passages. ln(A/B) has a known
// per-passage selection coefficient; counts are rounded like colony counts.
{
  const random = rng(45045);
  const passages = Array.from({ length: 11 }, (_, i) => i);
  const lines = [
    { name: "Line1", s: 0.2 },
    { name: "Line2", s: 0.22 },
    { name: "Line3", s: 0.18 },
  ];
  const rows = passages.map((passage) => {
    const values = [passage];
    for (const line of lines) {
      const logRatio = line.s * passage + 0.04 * normal(random);
      const total = 1e6 * Math.pow(2, passage);
      const ratio = Math.exp(logRatio);
      values.push(
        Math.round(total * Math.sqrt(ratio)),
        Math.round(total / Math.sqrt(ratio)),
      );
    }
    return values;
  });
  files.set(
    "c045_competition.csv",
    csv(
      [
        "Passage",
        ...lines.flatMap((line) => [`${line.name}_A`, `${line.name}_B`]),
      ],
      rows,
    ),
  );
}

/* ------------------------------- C046 ---------------------------------- */
// Mammalian proliferation: 3 lines x 3 batches x days 0-6, long format.
{
  const random = rng(46046);
  const lines = [
    { name: "HeLa", doublingHours: 24 },
    { name: "MCF7", doublingHours: 30 },
    { name: "NIH3T3", doublingHours: 20 },
  ];
  const batches = [
    { name: "Batch1", factor: 0.9, rateFactor: 0.96 },
    { name: "Batch2", factor: 1.0, rateFactor: 1.0 },
    { name: "Batch3", factor: 1.1, rateFactor: 1.04 },
  ];
  const rows = [];
  for (const line of lines) {
    for (const batch of batches) {
      for (let day = 0; day <= 6; day += 1) {
        const count =
          1e5 *
          Math.pow(
            2,
            ((day * 24) / line.doublingHours) * batch.rateFactor,
          ) *
          batch.factor *
          Math.exp(0.02 * normal(random));
        rows.push([day, line.name, batch.name, Math.round(count)]);
      }
    }
  }
  files.set(
    "c046_proliferation.csv",
    csv(["Day", "Line", "Batch", "Count"], rows),
  );
}

/* ------------------------------- C047 ---------------------------------- */
// Scratch wound closure: percent confluence over 48 h, 3 genotypes x 4 wells.
// Slopes are measured on the 0-24 h linear window before full closure.
{
  const random = rng(47047);
  const times = [0, 4, 8, 12, 18, 24, 36, 48];
  const genotypes = [
    { name: "WT", rate: 3.2 },
    { name: "GeneX_KO", rate: 1.8 },
    { name: "Rescue", rate: 2.9 },
  ];
  const curves = genotypes.flatMap((genotype) =>
    Array.from({ length: 4 }, (_, rep) => ({
      name: `${genotype.name}_rep${rep + 1}`,
      rate: genotype.rate + 0.15 * normal(random),
    })),
  );
  const previous = curves.map(() => 20);
  const rows = times.map((time, timeIndex) => {
    const values = [time];
    curves.forEach((curve, index) => {
      const raw =
        timeIndex === 0
          ? 20 + 0.8 * normal(random)
          : previous[index] + curve.rate * (time - times[timeIndex - 1]) +
            1.0 * normal(random);
      const confluence = Math.min(100, Math.max(previous[index], raw));
      previous[index] = confluence;
      values.push(confluence);
    });
    return values;
  });
  files.set(
    "c047_wound_closure.csv",
    csv(["Time_h", ...curves.map((curve) => curve.name)], rows),
  );
}

/* ------------------------------- C048 ---------------------------------- */
// Biofilm crystal violet OD: four strains, six wells each. PA has a higher
// mean and much larger spread. Fixed standardized well patterns make the
// teaching contrast exact: classic ANOVA p=0.0264 (significant), Brown-Forsythe
// p=0.00016 (heteroscedastic), Welch p=0.0548 (no longer significant).
{
  const z = (values) => {
    const avg = values.reduce((sum, value) => sum + value, 0) / values.length;
    const sampleSd = Math.sqrt(
      values.reduce((sum, value) => sum + (value - avg) ** 2, 0) /
        (values.length - 1),
    );
    return values.map((value) => (value - avg) / sampleSd);
  };
  const strains = [
    { name: "SA", mean: 0.55, sd: 0.04, z: z([-1.2, -0.7, -0.2, 0.2, 0.7, 1.2]) },
    { name: "SE", mean: 0.62, sd: 0.05, z: z([-1, -0.5, -0.2, 0.3, 0.6, 1.1]) },
    { name: "PA", mean: 0.95, sd: 0.45, z: z([-1.2, -0.7, -0.2, 0.2, 0.7, 1.2]) },
    { name: "AB", mean: 0.6, sd: 0.06, z: z([-1.1, -0.4, -0.3, 0.2, 0.5, 1.2]) },
  ];
  const columns = strains.map((strain) =>
    strain.z.map((value) => strain.mean + strain.sd * value),
  );
  const rows = Array.from({ length: 6 }, (_, row) =>
    columns.map((values) => values[row]),
  );
  files.set(
    "c048_biofilm_od.csv",
    csv(strains.map((strain) => strain.name), rows),
  );
}

/* ------------------------------- C049 ---------------------------------- */
// Two-fold MIC dilution panels, six wells per concentration. The realistic
// panel has overlapping growth at 0.5/1 mg/L; the strict panel is perfectly
// separated and deliberately exercises the separation warning.
{
  const concentrations = [0.0625, 0.125, 0.25, 0.5, 1, 2, 4, 8];
  const realistic = {
    0.0625: [1, 1, 1, 1, 1, 1],
    0.125: [1, 1, 1, 1, 1, 1],
    0.25: [1, 1, 1, 1, 1, 1],
    0.5: [1, 1, 1, 1, 0, 1],
    1: [0, 0, 1, 0, 0, 0],
    2: [0, 0, 0, 0, 0, 0],
    4: [0, 0, 0, 0, 0, 0],
    8: [0, 0, 0, 0, 0, 0],
  };
  const strict = {
    0.0625: [1, 1, 1, 1, 1, 1],
    0.125: [1, 1, 1, 1, 1, 1],
    0.25: [1, 1, 1, 1, 1, 1],
    0.5: [1, 1, 1, 1, 1, 1],
    1: [0, 0, 0, 0, 0, 0],
    2: [0, 0, 0, 0, 0, 0],
    4: [0, 0, 0, 0, 0, 0],
    8: [0, 0, 0, 0, 0, 0],
  };
  const panelRows = (panel) =>
    concentrations.flatMap((concentration) =>
      panel[concentration].map((growth, index) => [
        concentration,
        index + 1,
        growth,
      ]),
    );
  files.set(
    "c049_mic_panel.csv",
    csv(["Concentration_mgL", "Replicate", "Growth"], panelRows(realistic)),
  );
  files.set(
    "c049_mic_separated.csv",
    csv(["Concentration_mgL", "Replicate", "Growth"], panelRows(strict)),
  );
}

/* ------------------------------- C050 ---------------------------------- */
// Paired plating counts before/after treatment for 12 isolates. Pair 11 is
// an unchanged-control tie; pair 12 is below the 1 CFU detection limit after
// treatment (a censored log reduction, not a zero count to log10).
{
  const random = rng(50050);
  const before = [];
  for (let i = 0; i < 12; i += 1) {
    before.push(Math.round(5e5 + 4e6 * random()));
  }
  const reductions = [2.1, 2.8, 3.4, 2.5, 3.9, 2.2, 3.1, 2.7, 3.6, 2.4, 0, null];
  const rows = before.map((count, index) => {
    let after;
    if (index === 10) {
      after = count;
    } else if (index === 11) {
      after = 0;
    } else {
      after = Math.max(1, Math.round(count * Math.pow(10, -reductions[index])));
    }
    return [`Iso${String(index + 1).padStart(2, "0")}`, count, after];
  });
  files.set(
    "c050_plating_counts.csv",
    csv(["Isolate", "Before_CFU", "After_CFU"], rows),
  );
}

/* ------------------------------- C051 ---------------------------------- */
// Quorum sensing: luminescence and OD every hour for 4 inducer levels x 4
// replicate cultures. Specific luminescence (Lum/OD) has a Gaussian peak
// whose time shifts earlier with inducer.
{
  const random = rng(51051);
  const times = Array.from({ length: 13 }, (_, i) => i);
  const conditions = [
    { label: "0", peak: 9, amplitude: 900, sigma: 1.7 },
    { label: "0.1", peak: 8, amplitude: 1200, sigma: 1.6 },
    { label: "1", peak: 6.5, amplitude: 1700, sigma: 1.5 },
    { label: "10", peak: 5, amplitude: 2300, sigma: 1.4 },
  ];
  const curves = conditions.flatMap((condition) =>
    Array.from({ length: 4 }, (_, rep) => ({
      condition,
      rep: rep + 1,
      peakJitter: 0.2 * normal(random),
      odScale: 0.9 + 0.05 * normal(random),
    })),
  );
  const rows = times.map((time) => {
    const values = [time];
    for (const curve of curves) {
      const od =
        (0.05 + 0.75 / (1 + Math.exp(-(time - 5) / 1.8))) * curve.odScale;
      const specific =
        80 +
        curve.condition.amplitude *
          Math.exp(
            -((time - (curve.condition.peak + curve.peakJitter)) ** 2) /
              (2 * curve.condition.sigma ** 2),
          );
      const lum = od * specific * Math.exp(0.025 * normal(random));
      values.push(lum, od * Math.exp(0.01 * normal(random)));
    }
    return values;
  });
  files.set(
    "c051_quorum_sensing.csv",
    csv(
      [
        "Time_h",
        ...curves.flatMap((curve) => [
          `Lum_C${curve.condition.label}_rep${curve.rep}`,
          `OD_C${curve.condition.label}_rep${curve.rep}`,
        ]),
      ],
      rows,
    ),
  );
}

/* ------------------------------- C052 ---------------------------------- */
// Checkerboard: rows are drug A (mg/L), columns drug B (mg/L). Binary growth
// is 1 below the inhibitory boundary. Monotherapy MICs: A=1, B=0.5 mg/L.
{
  const aRows = [0, 0.125, 0.25, 0.5, 1, 2, 4];
  const bCols = [0, 0.03125, 0.0625, 0.125, 0.25, 0.5, 1, 2];
  const boundary = (a) => {
    if (a === 0) return 0.5;
    if (a === 0.125) return 0.25;
    if (a === 0.25) return 0.125;
    if (a === 0.5) return 0.0625;
    return 0;
  };
  const rows = aRows.map((a) => [
    a,
    ...bCols.map((b) => (b < boundary(a) ? 1 : 0)),
  ]);
  files.set(
    "c052_checkerboard.csv",
    csv(
      ["DrugA_mgL", ...bCols.map((b) => `B_${b}`)],
      rows,
    ),
  );
}

mkdirSync(FIXTURE_DIR, { recursive: true });
for (const [name, contents] of files) {
  writeFileSync(join(FIXTURE_DIR, name), contents, "utf8");
}
console.log(`wrote ${files.size} fixtures to ${FIXTURE_DIR}`);