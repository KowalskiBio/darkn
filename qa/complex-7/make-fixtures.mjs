// Deterministic fixtures for QA workflows C063-C070 (signaling, imaging &
// physiology). Run from the repository root:
//
//   node qa/complex-7/make-fixtures.mjs
//
// Raw files preserve what a scientist records: baseline and peak fluorescence
// for calcium imaging, agonist dose-response curves, FRAP recovery traces,
// current-voltage sweeps, activation-curve conductances, nested per-cell
// immunofluorescence, tracking speeds, and synaptic inter-event intervals.
// darkn's derived-column engine only supports log10, ln, z-score and
// percent-of-max, so per-cell dF/F0, EC50/t1/2 extraction, slope tables and
// other quantities are materialized by the QA harness as ordinary computed
// columns (the manual spreadsheet work a user currently has to do).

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
  if (value !== 0 && Math.abs(value) < 1e-4) {
    return value.toExponential(6);
  }
  return String(Number(value.toFixed(6)));
};

function csv(headers, rows) {
  return (
    [headers.join(","), ...rows.map((row) => row.map(fmt).join(","))].join("\n") +
    "\n"
  );
}

const files = new Map();

/* ------------------------------- C063 ---------------------------------- */
// Calcium imaging: 2 conditions x 4 animals x 3 coverslips x 12 cells.
// The response is peak dF/F0 derived from baseline F0 and peak F. Treatment is
// assigned at the animal level; coverslips are nested in animals.
{
  const random = rng(630063);
  const rows = [];
  const conditionMean = { Control: 1.0, Stimulated: 1.55 };
  for (const condition of ["Control", "Stimulated"]) {
    for (let animal = 1; animal <= 4; animal += 1) {
      const animalEffect = normal(random) * 0.18;
      const animalId = `${condition}_A${animal}`;
      for (let slip = 1; slip <= 3; slip += 1) {
        const slipEffect = normal(random) * 0.12;
        const slipId = `${animalId}_CS${slip}`;
        for (let cell = 1; cell <= 12; cell += 1) {
          const truth =
            conditionMean[condition] +
            animalEffect +
            slipEffect +
            normal(random) * 0.35;
          const f0 = 95 + normal(random) * 8;
          const fpeak = f0 * (1 + truth);
          rows.push([
            `${slipId}_cell${String(cell).padStart(2, "0")}`,
            condition,
            animalId,
            slipId,
            f0,
            fpeak,
          ]);
        }
      }
    }
  }
  files.set(
    "c063_calcium_cells.csv",
    csv(
      ["Cell", "Condition", "Animal", "Coverslip", "F0", "Fpeak"],
      rows,
    ),
  );
}

/* ------------------------------- C064 ---------------------------------- */
// Calcium dose-response: 2 genotypes x 4 replicate cultures x 9 agonist
// concentrations. Responses are peak dF/F0 (baseline-normalized). WT EC50 is
// 100 nM; KO is right-shifted to 630 nM.
{
  const random = rng(640064);
  const doses = [1e-9, 3e-9, 1e-8, 3e-8, 1e-7, 3e-7, 1e-6, 3e-6, 1e-5];
  const rows = [];
  const specs = [
    ["WT", -7.0, 1.1],
    ["KO", -6.2, 0.9],
  ];
  for (const [genotype, logEc50, hill] of specs) {
    for (let rep = 1; rep <= 4; rep += 1) {
      const repShift = normal(random) * 0.06;
      for (const dose of doses) {
        const logDose = Math.log10(dose);
        const response =
          5 +
          95 / (1 + 10 ** ((logEc50 + repShift - logDose) * hill)) +
          normal(random) * 3;
        rows.push([`${genotype}_R${rep}`, genotype, rep, dose, response]);
      }
    }
  }
  files.set(
    "c064_calcium_dose.csv",
    csv(["Culture", "Genotype", "Replicate", "Dose_M", "Peak_dF_F0"], rows),
  );
}

/* ------------------------------- C065 ---------------------------------- */
// FRAP: normalized fluorescence with prebleach = 1 and postbleach near 0.
// Six cells per condition; WT recovers to 0.88 with k=0.08/s, mutant to 0.55
// with k=0.035/s. Negative times are the prebleach baseline and are excluded
// from the recovery fit.
{
  const random = rng(650065);
  const times = [-5, -2, 0, 2, 5, 10, 20, 30, 45, 60, 90, 120];
  const rows = [];
  const specs = [
    ["WT", 0.88, 0.08],
    ["Mutant", 0.55, 0.035],
  ];
  for (const [condition, plateau, k] of specs) {
    for (let cell = 1; cell <= 6; cell += 1) {
      const cellPlateau = plateau + normal(random) * 0.025;
      const cellK = k * (1 + normal(random) * 0.12);
      const post = 0.05 + normal(random) * 0.008;
      for (const time of times) {
        const signal =
          time < 0
            ? 1 + normal(random) * 0.012
            : cellPlateau -
              (cellPlateau - post) * Math.exp(-cellK * time) +
              normal(random) * 0.015;
        rows.push([`${condition}_cell${cell}`, condition, cell, time, signal]);
      }
    }
  }
  files.set(
    "c065_frap.csv",
    csv(["Cell", "Condition", "CellNumber", "Time_s", "NormalizedF"], rows),
  );
}

/* ------------------------------- C066 ---------------------------------- */
// Current-voltage relations: 2 conditions x 5 cells, command voltages -80 to
// +80 mV. Control slope 1.2 pA/mV, drug slope 0.55 pA/mV. Each cell has a
// random slope/intercept and is measured at every voltage (repeated sweep).
{
  const random = rng(660066);
  const voltages = [-80, -60, -40, -20, 0, 20, 40, 60, 80];
  const rows = [];
  const specs = [
    ["Control", 1.2],
    ["Drug", 0.55],
  ];
  for (const [condition, slope] of specs) {
    for (let cell = 1; cell <= 5; cell += 1) {
      const cellSlope = slope + normal(random) * 0.08;
      const intercept = normal(random) * 1.5;
      for (const voltage of voltages) {
        const current =
          intercept + cellSlope * voltage + normal(random) * 3;
        rows.push([
          `${condition}_cell${cell}`,
          condition,
          cell,
          voltage,
          current,
        ]);
      }
    }
  }
  files.set(
    "c066_iv.csv",
    csv(["Sweep", "Condition", "CellNumber", "Voltage_mV", "Current_pA"], rows),
  );
}

/* ------------------------------- C067 ---------------------------------- */
// Channel activation: normalized conductance vs voltage for 10 paired cells
// measured before and after drug. Control V1/2=-35 mV, k=7; drug shifts V1/2
// to -22 mV with k=8. Each row is one voltage from one cell/condition.
{
  const random = rng(670067);
  const voltages = [];
  for (let v = -80; v <= 40; v += 10) voltages.push(v);
  const rows = [];
  for (let cell = 1; cell <= 10; cell += 1) {
    const cellV50 = normal(random) * 3;
    const cellK = normal(random) * 0.6;
    const pairShift = 13 + normal(random) * 1.5;
    for (const [condition, baseV50, baseK] of [
      ["Control", -35, 7],
      ["Drug", -35, 7],
    ]) {
      const v50 = baseV50 + cellV50 + (condition === "Drug" ? pairShift : 0);
      const k = baseK + cellK + (condition === "Drug" ? 1 : 0);
      for (const voltage of voltages) {
        const g = 1 / (1 + Math.exp((v50 - voltage) / k));
        const noisy = Math.min(1.03, Math.max(-0.03, g + normal(random) * 0.03));
        rows.push([`cell${cell}`, cell, condition, voltage, noisy]);
      }
    }
  }
  files.set(
    "c067_activation.csv",
    csv(["Cell", "CellNumber", "Condition", "Voltage_mV", "G_Gmax"], rows),
  );
}

/* ------------------------------- C068 ---------------------------------- */
// Immunofluorescence: 2 conditions x 6 images x 20 cells. Image-level
// clustering (SD 12) is large relative to cell noise (SD 18), so naive
// cell-level inference is strongly anti-conservative.
{
  const random = rng(680068);
  const rows = [];
  const specs = [
    ["Control", 100],
    ["Treatment", 120],
  ];
  for (const [condition, center] of specs) {
    for (let image = 1; image <= 6; image += 1) {
      const imageEffect = normal(random) * 12;
      for (let cell = 1; cell <= 20; cell += 1) {
        const intensity = center + imageEffect + normal(random) * 18;
        rows.push([
          `${condition}_img${image}_cell${String(cell).padStart(2, "0")}`,
          condition,
          `${condition}_img${image}`,
          cell,
          intensity,
        ]);
      }
    }
  }
  files.set(
    "c068_immunofluorescence.csv",
    csv(["Cell", "Condition", "Image", "CellNumber", "MeanIntensity"], rows),
  );
}

/* ------------------------------- C069 ---------------------------------- */
// Motility tracking: median speeds per tracked cell, 25 cells per genotype.
// Both samples are right-skewed (lognormal); MUT is slower with a heavier
// tail, so Mann-Whitney is the primary comparison.
{
  const random = rng(690069);
  const rows = [];
  const specs = [
    ["WT", Math.log(12), 0.7],
    ["MUT", Math.log(6.5), 0.7],
  ];
  for (const [genotype, mu, sigma] of specs) {
    for (let cell = 1; cell <= 25; cell += 1) {
      const speed = Math.exp(mu + normal(random) * sigma);
      rows.push([`${genotype}_cell${cell}`, genotype, speed]);
    }
  }
  files.set(
    "c069_motility.csv",
    csv(["Cell", "Genotype", "MedianSpeed_um_min"], rows),
  );
}

/* ------------------------------- C070 ---------------------------------- */
// Synaptic events: 80 inter-event intervals per condition. Control is
// exponential with mean 0.8 s; drug lengthens events to mean 1.6 s. The
// distributions are heavily right-skewed, so inference is on ln(IEI) and
// geometric means are back-transformed.
{
  const random = rng(700070);
  const n = 80;
  const rows = [];
  for (let i = 0; i < n; i += 1) {
    const control = -Math.log(Math.max(random(), Number.EPSILON)) * 0.8;
    const drug = -Math.log(Math.max(random(), Number.EPSILON)) * 1.6;
    rows.push([i + 1, control, drug]);
  }
  files.set(
    "c070_iei.csv",
    csv(["Event", "Control_IEI_s", "Drug_IEI_s"], rows),
  );
}

mkdirSync(FIXTURE_DIR, { recursive: true });
for (const [name, content] of files) {
  writeFileSync(join(FIXTURE_DIR, name), content);
}
console.log(`wrote ${files.size} fixtures to ${FIXTURE_DIR}`);