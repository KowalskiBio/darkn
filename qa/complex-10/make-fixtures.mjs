// Deterministic fixtures for QA workflows C089-C100 (assay development &
// reporting). Run from the repository root:
//
//   node qa/complex-10/make-fixtures.mjs
//
// Raw files preserve bench-export shapes: binding curves, a wide-range
// calibration set, four-species dilution curves, parallel-line potency data,
// a six-ligand Kd panel, five-mutant turnover, four-condition stability,
// three-run normalization, a 400-sample drift series, a 12-sheet study, a
// template-target table, and a blinded three-arm study. Derived quantities
// (log dose, weights, normalization factors, t90, Kd summaries, rank tables)
// are made in the test harness or explicitly labelled manual columns.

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

/* ------------------------------- C089 ---------------------------------- */
// Model discrimination: eight doses x four replicates from a symmetric
// log-logistic 4PL (bottom 3, top 96, logEC50 0.7, hill 1.1). The 5PL fit
// must decide whether the extra asymmetry parameter is identifiable.
{
  const random = rng(890089);
  const rows = [];
  const doses = [0.03, 0.1, 0.3, 1, 3, 10, 30, 100];
  for (const dose of doses) {
    for (let rep = 1; rep <= 4; rep += 1) {
      const logDose = Math.log10(dose);
      const expected = 3 + 93 / (1 + 10 ** ((0.7 - logDose) * 1.1));
      rows.push([dose, rep, expected + normal(random) * 1.1]);
    }
  }
  files.set("c089_binding.csv", csv(["Dose", "Replicate", "Response"], rows));
}

/* ------------------------------- C090 ---------------------------------- */
// Weighting comparison: a linear-range calibration series with multiplicative
// error. High calibrators dominate an unweighted fit; 1/y^2 weighting should
// improve the low-end residual pattern. Weights are derived in the harness.
{
  const random = rng(900090);
  const rows = [];
  const levels = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20];
  for (const concentration of levels) {
    for (let rep = 1; rep <= 4; rep += 1) {
      const expected = 0.03 + 1.8 * concentration;
      const response = expected * (1 + normal(random) * 0.035);
      rows.push([`CAL-${concentration}-${rep}`, concentration, response]);
    }
  }
  files.set(
    "c090_weighting.csv",
    csv(["Calibrator", "Concentration", "Response"], rows),
  );
}

/* ------------------------------- C091 ---------------------------------- */
// Cross-species parallelism: human and cynomolgus share slope/intercept;
// mouse is parallel but 20% lower; rat has a shallower, right-shifted curve.
{
  const random = rng(910091);
  const rows = [];
  const doses = [0.03, 0.1, 0.3, 1, 3, 10, 30];
  const curves = {
    Human: (x) => 100 / (1 + (1 / x) ** 1.1),
    Cynomolgus: (x) => 100 / (1 + (1 / x) ** 1.1),
    Mouse: (x) => 80 / (1 + (1 / x) ** 1.1),
    Rat: (x) => 100 / (1 + (3 / x) ** 0.55),
  };
  for (const [species, curve] of Object.entries(curves)) {
    for (const dose of doses) {
      for (let rep = 1; rep <= 3; rep += 1) {
        rows.push([
          species,
          dose,
          Math.log10(dose),
          rep,
          curve(dose) + normal(random) * 1.4,
        ]);
      }
    }
  }
  files.set(
    "c091_parallelism.csv",
    csv(["Species", "Dilution", "LogDose", "Replicate", "Response"], rows),
  );
}

/* ------------------------------- C092 ---------------------------------- */
// Potency assignment: linear parallel-line region, common slope 25 and a
// test-minus-reference vertical offset of 1.2 response units. Relative
// potency is 10^(delta/slope) = about 111.4%, inside 80-125%.
{
  const random = rng(920092);
  const rows = [];
  const doses = [0.1, 0.2, 0.5, 1, 2, 5];
  for (const [group, offset] of [
    ["A_Reference", 0],
    ["B_Test", 1.2],
  ]) {
    for (const dose of doses) {
      for (let rep = 1; rep <= 3; rep += 1) {
        const expected = 10 + 25 * Math.log10(dose) + offset;
        rows.push([group, dose, Math.log10(dose), rep, expected + normal(random) * 0.7]);
      }
    }
  }
  files.set(
    "c092_potency.csv",
    csv(["Group", "Dose", "LogDose", "Replicate", "Response"], rows),
  );
}

/* ------------------------------- C093 ---------------------------------- */
// Kd panel: six ligands spanning 0.5-20 nM Kd with Bmax 70-130 and modest
// noise. Each ligand is fit independently to a one-site binding isotherm.
{
  const random = rng(930093);
  const rows = [];
  const ligands = [
    ["Ligand_A", 0.5, 105],
    ["Ligand_B", 1.0, 92],
    ["Ligand_C", 2.0, 118],
    ["Ligand_D", 5.0, 80],
    ["Ligand_E", 10.0, 128],
    ["Ligand_F", 20.0, 72],
  ];
  const concentrations = [0.05, 0.1, 0.3, 1, 3, 10, 30, 100];
  for (const [ligand, kd, bmax] of ligands) {
    for (const concentration of concentrations) {
      for (let rep = 1; rep <= 3; rep += 1) {
        const expected = (bmax * concentration) / (kd + concentration);
        rows.push([ligand, concentration, rep, expected + normal(random) * 2.0]);
      }
    }
  }
  files.set(
    "c093_kd_panel.csv",
    csv(["Ligand", "Concentration", "Replicate", "Response"], rows),
  );
}

/* ------------------------------- C094 ---------------------------------- */
// Mutant turnover benchmark: eight kcat replicates per mutant. WT anchors
// the ranking; MutD is clearly fastest, MutC slowest.
{
  const random = rng(940094);
  const means = { WT: 10, MutA: 12, MutB: 14, MutC: 9, MutD: 20 };
  const rows = [];
  for (let rep = 1; rep <= 8; rep += 1) {
    const row = [`R${rep}`];
    for (const mean of Object.values(means)) {
      row.push(mean + normal(random) * 0.8);
    }
    rows.push(row);
  }
  files.set(
    "c094_mutants.csv",
    csv(["Replicate", ...Object.keys(means)], rows),
  );
}

/* ------------------------------- C095 ---------------------------------- */
// Stability budget: four storage conditions with k = 0.002/0.01/0.04/0.12
// per month. t90 = ln(10)/k spans 19 to 1151 months; 40C fails a 24-month
// shelf-life claim.
{
  const random = rng(950095);
  const rows = [];
  const conditions = [
    ["2-8C", 0.002],
    ["25C", 0.01],
    ["30C", 0.04],
    ["40C", 0.12],
  ];
  const timesByCondition = {
    "2-8C": [0, 120, 240, 360, 600, 900, 1200, 1800, 2400],
    "25C": [0, 24, 48, 72, 120, 180, 240, 360, 480],
    "30C": [0, 6, 12, 18, 30, 45, 60, 90, 120],
    "40C": [0, 1, 2, 3, 6, 9, 12, 18, 24],
  };
  for (const [condition, k] of conditions) {
    for (const time of timesByCondition[condition]) {
      for (let rep = 1; rep <= 3; rep += 1) {
        const expected = 10 + 90 * Math.exp(-k * time);
        rows.push([condition, time, rep, expected + normal(random) * 1.0]);
      }
    }
  }
  files.set(
    "c095_stability.csv",
    csv(["Condition", "Time_months", "Replicate", "Response"], rows),
  );
}

/* ------------------------------- C096 ---------------------------------- */
// Cross-run normalization: Run1 is the reference run; Run2 reads 10% high
// and Run3 10% low on the reference material. Test responses contain a real
// treatment effect plus small residual run offsets after normalization.
{
  const random = rng(960096);
  const rows = [];
  const runs = [
    ["Run1", 1.0, 2],
    ["Run2", 1.1, -1],
    ["Run3", 0.9, 1],
  ];
  for (const [run, factor, residualOffset] of runs) {
    for (let rep = 1; rep <= 2; rep += 1) {
      rows.push([
        run,
        `REF${rep}`,
        "Reference",
        "Reference",
        100 * factor + normal(random) * 1.5,
      ]);
    }
    for (const [treatment, base] of [
      ["Control", 50],
      ["Drug", 70],
    ]) {
      for (let sample = 1; sample <= 6; sample += 1) {
        rows.push([
          run,
          `${treatment[0]}${String(sample).padStart(2, "0")}`,
          treatment,
          "Test",
          base * factor + residualOffset + normal(random) * 2.2,
        ]);
      }
    }
  }
  files.set(
    "c096_crossrun.csv",
    csv(["Run", "Sample", "Treatment", "Kind", "Raw"], rows),
  );
}

/* ------------------------------- C097 ---------------------------------- */
// Calibration drift audit: standards after every 10 unknowns over 400
// samples. True slope is 0.02 response units per sample, an 8% upward drift
// from a 100-unit intercept.
{
  const random = rng(970097);
  const rows = [];
  for (let position = 10; position <= 400; position += 10) {
    const expected = 100 + 0.02 * position;
    rows.push([
      position,
      `STD-${String(position / 10).padStart(2, "0")}`,
      expected + normal(random) * 0.8,
    ]);
  }
  files.set("c097_drift.csv", csv(["RunOrder", "Standard", "Response"], rows));
}

/* ------------------------------- C098 ---------------------------------- */
// Full study assembly: three qPCR, three Western, three ELISA and three
// kinetics sheets. Each assay family gets one graph and each sheet gets one
// real R analysis in the harness.
{
  const random = rng(980098);
  for (let index = 1; index <= 3; index += 1) {
    const rows = [];
    const controlMean = 20 + index * 0.8;
    const treatmentMean = controlMean - (1.2 + index * 0.3);
    for (let sample = 1; sample <= 6; sample += 1) {
      rows.push([
        `Q${index}-S${sample}`,
        controlMean + normal(random) * 0.35,
        treatmentMean + normal(random) * 0.35,
      ]);
    }
    files.set(
      `c098_qpcr_${index}.csv`,
      csv(["Sample", "Control_Ct", "Treatment_Ct"], rows),
    );
  }
  for (let index = 1; index <= 3; index += 1) {
    const rows = [];
    const controlMean = 1000 + index * 120;
    const treatmentMean = controlMean * (1.3 + index * 0.1);
    for (let sample = 1; sample <= 6; sample += 1) {
      rows.push([
        `W${index}-S${sample}`,
        controlMean + normal(random) * 60,
        treatmentMean + normal(random) * 75,
      ]);
    }
    files.set(
      `c098_western_${index}.csv`,
      csv(["Sample", "Control_band", "Treatment_band"], rows),
    );
  }
  for (let index = 1; index <= 3; index += 1) {
    const rows = [];
    const controlMean = 25 + index * 5;
    const treatmentMean = controlMean * 1.5;
    for (let sample = 1; sample <= 6; sample += 1) {
      rows.push([
        `E${index}-S${sample}`,
        controlMean + normal(random) * 2.0,
        treatmentMean + normal(random) * 2.5,
      ]);
    }
    files.set(
      `c098_elisa_${index}.csv`,
      csv(["Sample", "Control_conc", "Treatment_conc"], rows),
    );
  }
  for (let index = 1; index <= 3; index += 1) {
    const rows = [];
    const vmax = 80 + index * 20;
    const km = 1 + index * 0.8;
    for (const substrate of [0.1, 0.2, 0.5, 1, 2, 5, 10, 20]) {
      const expected = (vmax * substrate) / (km + substrate);
      rows.push([`K${index}`, substrate, expected + normal(random) * 1.8]);
    }
    files.set(
      `c098_kinetics_${index}.csv`,
      csv(["Enzyme", "Substrate", "Velocity"], rows),
    );
  }
}

/* ------------------------------- C099 ---------------------------------- */
// Teaching template pack: one target table carrying dose-response, residual
// and scatter coordinates plus a survival payload for the five templates.
{
  const random = rng(990099);
  const rows = [];
  for (let index = 0; index < 24; index += 1) {
    const dose = 0.03 * 2 ** index;
    const response = 5 + 90 / (1 + (2 / dose) ** 1.1);
    const fitted = 5 + 90 / (1 + (2 / dose) ** 1.1);
    rows.push([
      dose,
      response + normal(random) * 2.2,
      fitted,
      response - fitted + normal(random) * 0.3,
      index < 12 ? 1 : 0,
      index % 3 === 0 ? 0 : 1,
      index < 12 ? "Control" : "Treated",
    ]);
  }
  files.set(
    "c099_templates.csv",
    csv(
      ["Dose", "Response", "Fitted", "Residual", "Time", "Status", "Group"],
      rows,
    ),
  );
}

/* ------------------------------- C100 ---------------------------------- */
// Blinded analysis round: three anonymized arms, ten subjects per arm. After
// the primary ANOVA, the columns are revealed as Control / Low dose / High
// dose by reducer rename only.
{
  const random = rng(100100);
  const rows = [];
  const means = [50, 62, 75];
  for (let subject = 1; subject <= 10; subject += 1) {
    rows.push([
      `B${String(subject).padStart(2, "0")}`,
      means[0] + normal(random) * 4,
      means[1] + normal(random) * 4,
      means[2] + normal(random) * 4,
    ]);
  }
  files.set(
    "c100_blinded.csv",
    csv(["Subject", "Blinded_A", "Blinded_B", "Blinded_C"], rows),
  );
}

mkdirSync(FIXTURE_DIR, { recursive: true });
for (const [name, content] of files) {
  writeFileSync(join(FIXTURE_DIR, name), content, "utf8");
}
console.log(`wrote ${files.size} fixtures to ${FIXTURE_DIR}`);