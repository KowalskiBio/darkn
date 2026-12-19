// Deterministic fixtures for QA workflows C035-C042 (dose-response &
// pharmacology). Run from the repository root:
//
//   node qa/complex-4/make-fixtures.mjs
//
// Raw assay files deliberately keep blank wells and vehicle controls separate
// from the analysis-ready quantities. darkn's derived-column engine only
// supports log10, ln, z-score and percent-of-max, so blank subtraction,
// vehicle normalization, IC50/Hill conversion, Chou-Talalay terms and the
// therapeutic-index ratio must be materialized by the QA harness (the same
// spreadsheet/transcription work a scientist currently has to do).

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
const doses10 = [0, 0.003, 0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30];

// Four-parameter logistic on dose, with `bottom` at high dose and `top` at
// vehicle. Used only to generate data, never as an expectation in the tests.
function decreasing(dose, bottom, top, ic50, hill) {
  if (dose === 0) return top;
  return bottom + (top - bottom) / (1 + Math.pow(dose / ic50, hill));
}

function increasing(dose, bottom, top, ec50, hill) {
  if (dose === 0) return bottom;
  return bottom + (top - bottom) / (1 + Math.pow(ec50 / dose, hill));
}

/* ------------------------------- C035 ---------------------------------- */
// Cytotoxicity: 10 doses x 8 replicates with four blank wells per replicate.
// True normalized curve: top=100%, bottom=3%, IC50=0.28 uM, Hill=1.15.
{
  const random = rng(35035);
  const rows = doses10.map((dose) => {
    const viability = decreasing(dose, 3, 100, 0.28, 1.15);
    const correctedOd = 0.02 + (1.18 * viability) / 100;
    return [
      dose,
      ...Array.from({ length: 8 }, () =>
        Math.max(0.005, correctedOd + 0.075 + (0.009 + 0.008 * correctedOd) * normal(random)),
      ),
    ];
  });
  files.set(
    "c035_cytotoxicity_raw.csv",
    csv(["Dose_uM", ...Array.from({ length: 8 }, (_, i) => `Raw_rep${i + 1}`)], rows),
  );
  const blankRows = Array.from({ length: 8 }, (_, rep) => [
    rep + 1,
    ...Array.from({ length: 4 }, () => 0.075 + 0.004 * normal(random)),
  ]);
  files.set(
    "c035_blank_wells.csv",
    csv(["Replicate", "Blank_1", "Blank_2", "Blank_3", "Blank_4"], blankRows),
  );
}

/* ------------------------------- C036 ---------------------------------- */
// Two compounds, five independent experiments per compound, three wells per
// dose in each experiment. Experiment-specific IC50 jitter makes the
// replicate logIC50 t-test (not a CI-overlap eyeball) the inferential unit.
{
  const makeCompound = (seed, baseIc50, file) => {
    const random = rng(seed);
    const rows = [];
    for (let experiment = 1; experiment <= 5; experiment += 1) {
      const ic50 = baseIc50 * Math.pow(10, 0.025 * normal(random));
      const top = 100 + 1.2 * normal(random);
      const hill = 1.2 + 0.04 * normal(random);
      for (const dose of doses10) {
        const signal = decreasing(dose, 4, top, ic50, hill);
        rows.push([
          experiment,
          dose,
          ...Array.from({ length: 3 }, () => signal + 1.35 * normal(random)),
        ]);
      }
    }
    files.set(
      file,
      csv(["Experiment", "Dose_uM", "Rep1", "Rep2", "Rep3"], rows),
    );
  };
  makeCompound(36036, 0.32, "c036_compound_a.csv");
  makeCompound(36037, 0.4, "c036_compound_b.csv");
}

/* ------------------------------- C037 ---------------------------------- */
// Full and partial agonists on the same dose axis, four replicates per dose.
// Both curves increase: fourPL B is the upper asymptote (top/Emax), A bottom.
{
  const random = rng(37037);
  const rows = doses10.map((dose) => {
    const full = increasing(dose, 5, 100, 0.5, 1.1);
    const partial = increasing(dose, 8, 58, 0.8, 0.9);
    return [
      dose,
      ...Array.from({ length: 4 }, () => full + 1.4 * normal(random)),
      ...Array.from({ length: 4 }, () => partial + 1.1 * normal(random)),
    ];
  });
  files.set(
    "c037_agonists.csv",
    csv(
      [
        "Dose_uM",
        ...Array.from({ length: 4 }, (_, i) => `Full_rep${i + 1}`),
        ...Array.from({ length: 4 }, (_, i) => `Partial_rep${i + 1}`),
      ],
      rows,
    ),
  );
}

/* ------------------------------- C038 ---------------------------------- */
// Hormetic bell: low-dose stimulation and high-dose suppression, four reps.
// Gaussian peak parameters: amplitude=150, mu=7, sigma=4.
{
  const random = rng(38038);
  const hormesisDoses = [0, 0.1, 0.3, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 10, 15, 20, 30];
  const rows = hormesisDoses.map((dose) => {
    const response = 150 * Math.exp(-((dose - 7) ** 2) / (2 * 4 ** 2));
    return [
      dose,
      ...Array.from({ length: 4 }, () => Math.max(0, response + 2.2 * normal(random))),
    ];
  });
  files.set(
    "c038_hormesis.csv",
    csv(["Dose_mgkg", ...Array.from({ length: 4 }, (_, i) => `Response_rep${i + 1}`)], rows),
  );
}

/* ------------------------------- C039 ---------------------------------- */
// Full MTT pipeline: 10 doses x 6 wells, three blanks per replicate column.
// True curve: top=100%, bottom=4%, IC50=0.45 uM, Hill=1.0.
{
  const random = rng(39039);
  const rows = doses10.map((dose) => {
    const viability = decreasing(dose, 4, 100, 0.45, 1.0);
    const correctedOd = 0.025 + (0.95 * viability) / 100;
    return [
      dose,
      ...Array.from({ length: 6 }, () =>
        Math.max(0.005, correctedOd + 0.068 + (0.008 + 0.007 * correctedOd) * normal(random)),
      ),
    ];
  });
  files.set(
    "c039_mtt_raw.csv",
    csv(["Dose_uM", ...Array.from({ length: 6 }, (_, i) => `Raw_rep${i + 1}`)], rows),
  );
  files.set(
    "c039_mtt_blanks.csv",
    csv(
      ["Replicate", "Blank_1", "Blank_2", "Blank_3"],
      Array.from({ length: 6 }, (_, rep) => [
        rep + 1,
        ...Array.from({ length: 3 }, () => 0.068 + 0.0035 * normal(random)),
      ]),
    ),
  );
}

/* ------------------------------- C040 ---------------------------------- */
// Chou-Talalay: two single-agent 4PL curves and a six-level fixed-ratio
// combination. The combo responses are generated from known CI targets
// (0.55, 0.70, 0.85, 1.00, 1.25, 1.60) so the manually derived CI can be
// checked. The fixture itself stores only the observed combo viabilities.
{
  const single = (seed, bottom, top, ic50, hill, file) => {
    const random = rng(seed);
    const rows = doses10.map((dose) => {
      const signal = decreasing(dose, bottom, top, ic50, hill);
      return [
        dose,
        ...Array.from({ length: 4 }, () => signal + 0.85 * normal(random)),
      ];
    });
    files.set(
      file,
      csv(["Dose_uM", ...Array.from({ length: 4 }, (_, i) => `Rep${i + 1}`)], rows),
    );
  };
  single(40040, 4, 100, 0.25, 1.1, "c040_single_a.csv");
  single(40041, 5, 100, 0.8, 1.35, "c040_single_b.csv");

  const random = rng(40042);
  const a = { ic50: 0.25, hill: 1.1 };
  const b = { ic50: 0.8, hill: 1.35 };
  const dx = (drug, fa) =>
    drug.ic50 * Math.pow(fa / (1 - fa), 1 / drug.hill);
  const d1Levels = [0.03, 0.06, 0.12, 0.25, 0.5, 1.0];
  const targets = [0.55, 0.7, 0.85, 1.0, 1.25, 1.6];
  const rows = d1Levels.map((d1, index) => {
    const d2 = 3.2 * d1;
    const target = targets[index];
    let low = 1e-8;
    let high = 1 - 1e-8;
    for (let iteration = 0; iteration < 200; iteration += 1) {
      const mid = (low + high) / 2;
      const ci = d1 / dx(a, mid) + d2 / dx(b, mid);
      if (ci > target) low = mid;
      else high = mid;
    }
    const fa = (low + high) / 2;
    const viability = 4.5 + 95.5 * (1 - fa);
    return [
      index + 1,
      d1,
      d2,
      ...Array.from({ length: 4 }, () => viability + 0.65 * normal(random)),
    ];
  });
  files.set(
    "c040_combination.csv",
    csv(
      [
        "Combo_level",
        "DrugA_uM",
        "DrugB_uM",
        ...Array.from({ length: 4 }, (_, i) => `Viability_rep${i + 1}`),
      ],
      rows,
    ),
  );
}

/* ------------------------------- C041 ---------------------------------- */
// Time-kill: raw CFU/mL for four antibiotics, four independent cultures each.
// Control grows, DrugA is bacteriostatic, DrugB/C are bactericidal (>=3 log10
// CFU reduction from baseline at 12 h).
{
  const random = rng(41041);
  const times = [0, 1, 2, 4, 6, 8, 12];
  const groups = [
    { name: "Control", slope: 0.085, jitter: 0.008 },
    { name: "DrugA", slope: 0.005, jitter: 0.006 },
    { name: "DrugB", slope: -0.3, jitter: 0.012 },
    { name: "DrugC", slope: -0.46, jitter: 0.018 },
  ];
  const replicateSlopes = groups.map((group) =>
    Array.from({ length: 4 }, () => group.slope + group.jitter * normal(random)),
  );
  const rows = times.map((time) => {
    const values = [time];
    groups.forEach((group, groupIndex) => {
      for (let rep = 0; rep < 4; rep += 1) {
        const logCfu = 6.5 + replicateSlopes[groupIndex][rep] * time + 0.045 * normal(random);
        values.push(Math.max(1, Math.round(Math.pow(10, logCfu))));
      }
    });
    return values;
  });
  files.set(
    "c041_time_kill_cfu.csv",
    csv(
      [
        "Time_h",
        ...groups.flatMap((group) =>
          Array.from({ length: 4 }, (_, rep) => `${group.name}_rep${rep + 1}`),
        ),
      ],
      rows,
    ),
  );
}

/* ------------------------------- C042 ---------------------------------- */
// Therapeutic index: increasing efficacy and toxicity curves on one dose
// axis, four replicates. True ED50=1.2 mg/kg, TD50=24 mg/kg, TI=20.
{
  const random = rng(42042);
  const tiDoses = [0, 0.03, 0.1, 0.3, 1, 3, 10, 30, 100, 300];
  const rows = tiDoses.map((dose) => {
    const efficacy = increasing(dose, 5, 100, 1.2, 1.3);
    const toxicity = increasing(dose, 8, 100, 24, 1.5);
    return [
      dose,
      ...Array.from({ length: 4 }, () => efficacy + 1.2 * normal(random)),
      ...Array.from({ length: 4 }, () => toxicity + 1.0 * normal(random)),
    ];
  });
  files.set(
    "c042_therapeutic_index.csv",
    csv(
      [
        "Dose_mgkg",
        ...Array.from({ length: 4 }, (_, i) => `Efficacy_rep${i + 1}`),
        ...Array.from({ length: 4 }, (_, i) => `Toxicity_rep${i + 1}`),
      ],
      rows,
    ),
  );
}

mkdirSync(FIXTURE_DIR, { recursive: true });
for (const [name, contents] of files) {
  writeFileSync(join(FIXTURE_DIR, name), contents, "utf8");
}
console.log(`wrote ${files.size} fixtures to ${FIXTURE_DIR}`);