// Deterministic fixtures for QA batch 2 (C011–C024: Western blots,
// protein quantification, ELISA & immunoassays). Run from the repo root:
//   node qa/complex-2/make-fixtures.mjs
//
// Columns marked "precomputed" are spreadsheet-style arithmetic the app
// cannot currently express (no divide/ratio/percent-of-control derived
// transform, no inverse-calibration action). They are generated from the
// raw columns in the same row so tests can prove the arithmetic and the
// findings can point at the exact missing feature. They are never passed
// off as app-derived values.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(HERE, "fixtures");

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const fmt = (value) => {
  if (!Number.isFinite(value)) return "NA";
  return String(Number(value.toFixed(6)));
};

function csv(headers, rows) {
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(row.map((cell) => (typeof cell === "number" ? fmt(cell) : cell)).join(","));
  }
  return lines.join("\n") + "\n";
}

function write(name, text) {
  writeFileSync(join(FIXTURE_DIR, name), text);
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sd(values) {
  const avg = mean(values);
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - avg) ** 2, 0) /
      (values.length - 1),
  );
}

function logistic4pl(x, bottom, top, ec50, hill) {
  if (x <= 0) return bottom;
  return bottom + (top - bottom) / (1 + (ec50 / x) ** hill);
}

function inverse4pl(y, bottom, top, ec50, hill) {
  // Inverse of the increasing 4PL used to generate the standards:
  // y = bottom + (top - bottom) / (1 + (ec50 / x)^hill).
  return ec50 * ((y - bottom) / (top - y)) ** (1 / hill);
}

export function ensureFixtures() {
  mkdirSync(FIXTURE_DIR, { recursive: true });

  /* ------------------------------ C011 -------------------------------- */
  {
    const rng = mulberry32(1101);
    const rows = [];
    const controlRatios = [];
    const treatmentRatios = [];
    const raw = [];
    for (const group of ["Control", "Treatment"]) {
      for (let i = 1; i <= 6; i += 1) {
        const loading = 5000 * (1 + 0.05 * gaussian(rng));
        const targetMean = group === "Control" ? 1000 : 1650;
        const target = targetMean * (1 + 0.08 * gaussian(rng));
        const ratio = target / loading;
        raw.push({ sample: `${group[0]}${i}`, group, target, loading, ratio });
        (group === "Control" ? controlRatios : treatmentRatios).push(ratio);
      }
    }
    const controlMean = mean(controlRatios);
    for (const entry of raw) {
      rows.push([
        entry.sample,
        entry.group,
        entry.target,
        entry.loading,
        entry.ratio,
        entry.ratio / controlMean,
      ]);
    }
    write(
      "c011_densitometry.csv",
      csv(
        [
          "Sample",
          "Group",
          "Target_BGsub",
          "Loading_BGsub",
          "NormRatio_precomputed",
          "FoldControl_precomputed",
        ],
        rows,
      ),
    );
    const controlFold = raw
      .filter((entry) => entry.group === "Control")
      .map((entry) => entry.ratio / controlMean);
    const treatmentFold = raw
      .filter((entry) => entry.group === "Treatment")
      .map((entry) => entry.ratio / controlMean);
    write(
      "c011_fold_control_wide.csv",
      csv(["Control", "Treatment"], controlFold.map((value, i) => [value, treatmentFold[i]])),
    );
  }

  /* ------------------------------ C012 -------------------------------- */
  {
    const rng = mulberry32(1202);
    const rows = [];
    const controlRatios = [];
    const pairs = [];
    for (let i = 1; i <= 8; i += 1) {
      const subject = 1 + 0.08 * gaussian(rng);
      const totalControl = 5000 * subject * (1 + 0.04 * gaussian(rng));
      const totalTreatment = 5000 * subject * (1 + FigNoise(rng));
      const phosphoControl = 1200 * subject * (1 + 0.07 * gaussian(rng));
      const phosphoTreatment = 2100 * subject * (1 + 0.07 * gaussian(rng));
      const ratioControl = phosphoControl / totalControl;
      const ratioTreatment = phosphoTreatment / totalTreatment;
      controlRatios.push(ratioControl);
      pairs.push({ i, totalControl, totalTreatment, phosphoControl, phosphoTreatment, ratioControl, ratioTreatment });
    }
    const controlMean = mean(controlRatios);
    for (const entry of pairs) {
      rows.push([
        `S${entry.i}`,
        entry.phosphoControl,
        entry.totalControl,
        entry.phosphoTreatment,
        entry.totalTreatment,
        entry.ratioControl,
        entry.ratioTreatment,
        (100 * entry.ratioControl) / controlMean,
        (100 * entry.ratioTreatment) / controlMean,
      ]);
    }
    write(
      "c012_phospho.csv",
      csv(
        [
          "Sample",
          "Phospho_Control",
          "Total_Control",
          "Phospho_Treatment",
          "Total_Treatment",
          "Ratio_Control_precomputed",
          "Ratio_Treatment_precomputed",
          "PctControl_Control_precomputed",
          "PctControl_Treatment_precomputed",
        ],
        rows,
      ),
    );
  }

  /* ------------------------------ C013 -------------------------------- */
  {
    const rng = mulberry32(1303);
    const times = ["T0", "T1", "T3", "T6", "T12", "T24"];
    const effects = [0, 45, 80, 55, 25, 5];
    const subjectRows = [];
    const byTime = times.map(() => []);
    for (let s = 1; s <= 6; s += 1) {
      const subjectEffect = 10 * gaussian(rng);
      const values = effects.map((effect) => 100 + effect + subjectEffect + 5 * gaussian(rng));
      subjectRows.push([`S${s}`, ...values]);
      values.forEach((value, index) => byTime[index].push(value));
    }
    write("c013_timecourse.csv", csv(["Subject", ...times], subjectRows));
    const xyRows = times.map((time, index) => [
      [0, 1, 3, 6, 12, 24][index],
      ...byTime[index],
    ]);
    write(
      "c013_time_by_subject.csv",
      csv(["Time_h", ...Array.from({ length: 6 }, (_, i) => `S${i + 1}`)], xyRows),
    );
  }

  /* ------------------------------ C014 -------------------------------- */
  {
    const rng = mulberry32(1404);
    const rows = [];
    const k = 0.18;
    const plateau = 50;
    for (const time of [0, 1, 2, 4, 8, 12, 24]) {
      for (let rep = 1; rep <= 3; rep += 1) {
        const signal = plateau + 1200 * Math.exp(-k * time);
        rows.push([time, rep, signal * (1 + 0.04 * gaussian(rng))]);
      }
    }
    write("c014_pulse_chase.csv", csv(["Chase_h", "Replicate", "Intensity"], rows));
  }

  /* ------------------------------ C015 -------------------------------- */
  {
    const rng = mulberry32(1505);
    const standards = [];
    const concentrations = [0, 25, 50, 100, 200, 400, 800];
    for (const concentration of concentrations) {
      for (let rep = 1; rep <= 3; rep += 1) {
        const absorbance = 0.02 + 0.0018 * concentration + 0.015 * gaussian(rng);
        standards.push([concentration, rep, Math.max(0.001, absorbance)]);
      }
    }
    write(
      "c015_standards.csv",
      csv(["Concentration_ug_ml", "Replicate", "Absorbance"], standards),
    );
    const unknowns = [];
    for (const [index, trueConcentration] of [60, 150, 320, 550, 950, 1200].entries()) {
      const absorbance = 0.02 + 0.0018 * trueConcentration + 0.015 * gaussian(rng);
      unknowns.push([`U${index + 1}`, trueConcentration, absorbance]);
    }
    write(
      "c015_unknowns.csv",
      csv(["Sample", "TrueConcentration_ug_ml", "Absorbance"], unknowns),
    );
  }

  /* ------------------------------ C016 -------------------------------- */
  {
    const steps = [
      ["Lysate", 1000, 500],
      ["Clarified", 800, 480],
      ["Ammonium_sulfate", 400, 420],
      ["Ion_exchange", 120, 360],
      ["Size_exclusion", 35, 250],
      ["Final", 20, 210],
    ];
    const firstSpecific = steps[0][2] / steps[0][1];
    const firstActivity = steps[0][2];
    const rows = steps.map(([step, protein, activity]) => {
      const specific = activity / protein;
      return [step, protein, activity, specific, specific / firstSpecific, (100 * activity) / firstActivity];
    });
    write(
      "c016_purification.csv",
      csv(
        [
          "Step",
          "TotalProtein_mg",
          "Activity_U",
          "SpecificActivity_precomputed",
          "FoldEnrichment_precomputed",
          "YieldPct_precomputed",
        ],
        rows,
      ),
    );
  }

  /* ------------------------------ C017 -------------------------------- */
  {
    const rng = mulberry32(1707);
    const conditions = [
      ["IgG_control", 0.02],
      ["WT", 0.05],
      ["Mutant", 0.12],
    ];
    const longRows = [];
    const wide = conditions.map(() => []);
    for (let i = 1; i <= 6; i += 1) {
      conditions.forEach(([condition, ratioMean], index) => {
        const input = 1000 * (1 + 0.05 * gaussian(rng));
        const ratio = ratioMean * (1 + 0.1 * gaussian(rng));
        const pulldown = input * ratio;
        longRows.push([`S${i}`, condition, pulldown, input, ratio]);
        wide[index].push(ratio);
      });
    }
    write(
      "c017_coip.csv",
      csv(["Sample", "Condition", "Pulldown", "Input", "Ratio_precomputed"], longRows),
    );
    write(
      "c017_coip_wide.csv",
      csv(
        conditions.map(([condition]) => condition),
        wide[0].map((_, index) => wide.map((values) => values[index])),
      ),
    );
  }

  /* ------------------------------ C018 -------------------------------- */
  {
    const analytes = [
      ["IL6", 0.08, 2.6, 0.35, 1.05],
      ["TNFa", 0.06, 2.2, 0.8, 0.95],
      ["IL1b", 0.05, 1.8, 0.15, 1.1],
      ["IL10", 0.04, 1.5, 1.2, 1.0],
      ["CXCL8", 0.1, 3.0, 0.5, 1.15],
      ["VEGF", 0.03, 1.2, 2.5, 0.9],
    ];
    const concentrations = [0, 0.1, 0.3, 1, 3, 10, 30, 100];
    const sampleResponses = [];
    for (let s = 1; s <= 8; s += 1) sampleResponses.push([`P${s}`]);
    analytes.forEach(([name, bottom, top, ec50, hill], analyteIndex) => {
      const rng = mulberry32(1800 + analyteIndex);
      const rows = [];
      for (const concentration of concentrations) {
        for (let rep = 1; rep <= 2; rep += 1) {
          const response =
            logistic4pl(concentration, bottom, top, ec50, hill) *
            (1 + 0.035 * gaussian(rng));
          rows.push([concentration, rep, Math.max(0.001, response)]);
        }
      }
      write(
        `c018_${name}_standards.csv`,
        csv(["Concentration_ng_ml", "Replicate", "Response"], rows),
      );
      // Unknown responses: mostly mid-range; IL6 P7 above the top standard,
      // VEGF P8 below the bottom standard, to exercise range flagging.
      for (let s = 1; s <= 8; s += 1) {
        let response;
        if (name === "IL6" && s === 7) response = top * 1.35;
        else if (name === "VEGF" && s === 8) response = bottom * 0.4;
        else {
          const fraction = 0.15 + 0.7 * ((s - 1) / 7);
          response =
            logistic4pl(
              ec50 * (fraction / (1 - fraction)) ** (1 / hill),
              bottom,
              top,
              ec50,
              hill,
            ) *
            (1 + 0.03 * gaussian(rng));
        }
        sampleResponses[s - 1].push(Math.max(0.0005, response));
      }
    });
    write(
      "c018_samples.csv",
      csv(["Sample", ...analytes.map(([name]) => name)], sampleResponses),
    );
  }

  /* ------------------------------ C019 -------------------------------- */
  {
    const rng = mulberry32(1909);
    const bottom = 0.05;
    const top = 2.8;
    const ec50 = 2.2;
    const hill = 1.05;
    const concentrations = [0, 0.2, 0.5, 1, 2, 5, 10, 25];
    const rows = [];
    for (const concentration of concentrations) {
      let rep1 = logistic4pl(concentration, bottom, top, ec50, hill) * (1 + 0.03 * gaussian(rng));
      let rep2 = logistic4pl(concentration, bottom, top, ec50, hill) * (1 + 0.03 * gaussian(rng));
      if (concentration === 1) rep2 *= 1.32; // deliberate CV outlier pair
      const avg = mean([rep1, rep2]);
      const cv = (100 * sd([rep1, rep2])) / avg;
      rows.push([concentration, rep1, rep2, avg, cv, cv <= 15 ? 1 : 0]);
    }
    write(
      "c019_standards.csv",
      csv(
        [
          "Concentration_ng_ml",
          "Rep1",
          "Rep2",
          "Mean_precomputed",
          "CVpct_precomputed",
          "Use_precomputed",
        ],
        rows,
      ),
    );
    const sampleRows = [];
    for (let s = 1; s <= 8; s += 1) {
      const trueConcentration = [0.3, 0.7, 1.5, 3, 6, 12, 20, 1.2][s - 1];
      let rep1 = logistic4pl(trueConcentration, bottom, top, ec50, hill) * (1 + 0.03 * gaussian(rng));
      let rep2 = logistic4pl(trueConcentration, bottom, top, ec50, hill) * (1 + 0.03 * gaussian(rng));
      if (s === 8) rep2 *= 1.35; // CV-unqualified sample
      const avg = mean([rep1, rep2]);
      const cv = (100 * sd([rep1, rep2])) / avg;
      sampleRows.push([
        `U${s}`,
        trueConcentration,
        rep1,
        rep2,
        avg,
        cv,
        cv <= 15 ? "qualified" : "CV-outlier",
        inverse4pl(avg, bottom, top, ec50, hill),
      ]);
    }
    write(
      "c019_samples.csv",
      csv(
        [
          "Sample",
          "TrueConcentration_ng_ml",
          "Rep1",
          "Rep2",
          "Mean_precomputed",
          "CVpct_precomputed",
          "QC_precomputed",
          "Concentration_precomputed",
        ],
        sampleRows,
      ),
    );
  }

  /* ------------------------------ C020 -------------------------------- */
  {
    const rng = mulberry32(2020);
    const doses = [1, 2, 4, 8, 16];
    const longRows = [];
    const wideRows = [];
    const referenceSlope = 0.8;
    const referenceIntercept = 0.3;
    const groupEffect = 0.25;
    for (const dose of doses) {
      const logDose = Math.log10(dose);
      const refs = [];
      const tests = [];
      for (let rep = 1; rep <= 3; rep += 1) {
        const ref = referenceIntercept + referenceSlope * logDose + 0.05 * gaussian(rng);
        const test = referenceIntercept + groupEffect + referenceSlope * logDose + 0.05 * gaussian(rng);
        longRows.push(["Reference", dose, logDose, rep, ref]);
        longRows.push(["Test", dose, logDose, rep, test]);
        refs.push(ref);
        tests.push(test);
      }
      for (let rep = 0; rep < 3; rep += 1) wideRows.push([logDose, refs[rep], tests[rep]]);
    }
    write(
      "c020_parallel_long.csv",
      csv(["Formulation", "Dose", "LogDose", "Replicate", "Response"], longRows),
    );
    write(
      "c020_parallel_wide.csv",
      csv(["LogDose", "Reference", "Test"], wideRows),
    );
  }

  /* ------------------------------ C021 -------------------------------- */
  {
    const rng = mulberry32(2121);
    const matrices = [
      ["Serum", [0.95, 0.92, 0.88]],
      ["Urine", [1.02, 0.99, 0.75]],
    ];
    const levels = [
      ["Low", 10],
      ["Mid", 50],
      ["High", 200],
    ];
    const longRows = [];
    const wideColumns = [];
    const wideNames = [];
    for (const [matrix, recoveries] of matrices) {
      levels.forEach(([level, expected], levelIndex) => {
        const values = [];
        for (let rep = 1; rep <= 4; rep += 1) {
          const measured = expected * recoveries[levelIndex] * (1 + 0.04 * gaussian(rng));
          const recovery = (100 * measured) / expected;
          longRows.push([`${matrix}_${level}_${rep}`, matrix, level, expected, measured, recovery]);
          values.push(recovery);
        }
        wideColumns.push(values);
        wideNames.push(`${matrix}_${level}`);
      });
    }
    write(
      "c021_recovery.csv",
      csv(
        ["Sample", "Matrix", "SpikeLevel", "Expected", "Measured", "RecoveryPct_precomputed"],
        longRows,
      ),
    );
    write(
      "c021_recovery_wide.csv",
      csv(
        wideNames,
        wideColumns[0].map((_, index) => wideColumns.map((values) => values[index])),
      ),
    );
  }

  /* ------------------------------ C022 -------------------------------- */
  {
    const rng = mulberry32(2222);
    const rows = [];
    for (let i = 1; i <= 30; i += 1) {
      const oldLot = 5 + 195 * rng();
      const newLot = 1.04 * oldLot + 1.5 + oldLot * 0.03 * gaussian(rng);
      rows.push([
        `P${String(i).padStart(2, "0")}`,
        oldLot,
        newLot,
        (oldLot + newLot) / 2,
        oldLot - newLot,
      ]);
    }
    write(
      "c022_bridging.csv",
      csv(
        [
          "Patient",
          "OldLot",
          "NewLot",
          "PairMean_precomputed",
          "OldMinusNew_precomputed",
        ],
        rows,
      ),
    );
  }

  /* ------------------------------ C023 -------------------------------- */
  {
    const rng = mulberry32(2323);
    const stocks = [800, 1200, 1600, 2000];
    const factors = [1, 2, 4, 8, 16, 32];
    const longRows = [];
    const wideColumns = factors.map(() => []);
    stocks.forEach((stock, sampleIndex) => {
      factors.forEach((factor, factorIndex) => {
        const expected = stock / factor;
        const recoveryMean = factor <= 8 ? 1 : factor === 16 ? 0.82 : 0.65;
        const observed = expected * recoveryMean * (1 + 0.04 * gaussian(rng));
        const recovery = (100 * observed) / expected;
        longRows.push([`H${sampleIndex + 1}`, factor, expected, observed, recovery]);
        wideColumns[factorIndex].push(recovery);
      });
    });
    write(
      "c023_dilution.csv",
      csv(
        ["Sample", "DilutionFactor", "Expected", "Observed", "RecoveryPct_precomputed"],
        longRows,
      ),
    );
    write(
      "c023_recovery_wide.csv",
      csv(
        factors.map((factor) => `Dilution_${factor}`),
        wideColumns[0].map((_, index) => wideColumns.map((values) => values[index])),
      ),
    );
  }

  /* ------------------------------ C024 -------------------------------- */
  {
    const rng = mulberry32(2424);
    const nominals = [10, 25, 50, 100, 250, 500];
    const rows = [];
    for (const nominal of nominals) {
      for (let rep = 1; rep <= 2; rep += 1) {
        const old = nominal * (1 + 0.01 * gaussian(rng));
        const next = 1.06 * old + 0.3 + nominal * 0.012 * gaussian(rng);
        rows.push([nominal, rep, old, next]);
      }
    }
    write(
      "c024_calibrators.csv",
      csv(["Nominal", "Replicate", "OldLot", "NewLot"], rows),
    );
  }

  return FIXTURE_DIR;
}

function FigNoise(rng) {
  return 0.04 * gaussian(rng);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  ensureFixtures();
  console.log(`fixtures written to ${FIXTURE_DIR}`);
}