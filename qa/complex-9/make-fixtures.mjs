// Deterministic fixtures for QA workflows C079-C088 (stability, validation
// and QC). Run from the repository root:
//
//   node qa/complex-9/make-fixtures.mjs
//
// Raw files intentionally preserve the shape a scientist would export from
// the bench: a freeze-thaw aliquot series, bench-hold decay, serial-dilution
// recovery, matrix spikes, a 3 day x 3 operator x 2 level precision design,
// blanks plus low calibrators, 20 plates of triplicates, a 40-sample reader
// comparison, a 2x2 robustness grid, and 120 healthy-donor values with three
// planted outliers. Derived quantities (recovery %, thresholds, flags,
// variance components, reference limits) are made in the test harness through
// the real reducer where possible and explicitly labelled manual computed
// columns elsewhere.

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

/* ------------------------------- C079 ---------------------------------- */
// Freeze-thaw stability: 10 independent aliquots measured after 0, 1, 2 and
// 3 freeze-thaw cycles. The mean loss reaches about 14% at cycle 3, so the
// pre-set 90%-of-baseline acceptance limit is crossed at the last cycle.
{
  const random = rng(790079);
  const rows = [];
  const multipliers = [1.0, 0.985, 0.94, 0.86];
  for (let subject = 1; subject <= 10; subject += 1) {
    const baseline = 100 + normal(random) * 8;
    const row = [`FT${String(subject).padStart(2, "0")}`];
    for (let cycle = 0; cycle < 4; cycle += 1) {
      const value = baseline * multipliers[cycle] * (1 + normal(random) * 0.012);
      row.push(value);
    }
    rows.push(row);
  }
  files.set(
    "c079_freeze_thaw.csv",
    csv(["Sample", "Cycle0", "Cycle1", "Cycle2", "Cycle3"], rows),
  );
}

/* ------------------------------- C080 ---------------------------------- */
// Bench stability: 6 independent aliquots at each of 0/2/4/8 h. The
// generating curve is 10 + 90*exp(-0.05*t), so 2 h and 4 h stay above the
// 80% remaining limit while 8 h falls below it.
{
  const random = rng(800080);
  const rows = [];
  const times = [0, 2, 4, 8];
  for (const time of times) {
    for (let rep = 1; rep <= 6; rep += 1) {
      const expected = 10 + 90 * Math.exp(-0.05 * time);
      const value = expected + normal(random) * 2.0;
      rows.push([`BH-${time}h-${rep}`, time, value]);
    }
  }
  files.set(
    "c080_bench_stability.csv",
    csv(["Aliquot", "Time_h", "Concentration"], rows),
  );
}

/* ------------------------------- C081 ---------------------------------- */
// Dilution linearity: six samples with different starting concentrations,
// each measured at 1/2/4/8/16-fold dilution. Recovery is essentially 100%
// through 8-fold and drops to about 90% at 16-fold.
{
  const random = rng(810081);
  const baselines = [80, 120, 200, 60, 150, 100];
  const factors = [1, 2, 4, 8, 16];
  const recovery = { 1: 1.0, 2: 1.005, 4: 0.995, 8: 0.985, 16: 0.9 };
  const rows = [];
  baselines.forEach((baseline, sampleIndex) => {
    for (const factor of factors) {
      const expected = baseline / factor;
      const observed = expected * recovery[factor] * (1 + normal(random) * 0.018);
      rows.push([
        `DL${String(sampleIndex + 1).padStart(2, "0")}`,
        factor,
        expected,
        observed,
      ]);
    }
  });
  files.set(
    "c081_dilution_linearity.csv",
    csv(["Sample", "Dilution", "Expected", "Observed"], rows),
  );
}

/* ------------------------------- C082 ---------------------------------- */
// Matrix effect: buffer and serum spikes at six levels with four replicates.
// Buffer recovers proportionally; serum has a 0.86 proportional response,
// so the ANCOVA interaction (parallel-slope) test rejects.
{
  const random = rng(820082);
  const levels = [5, 10, 25, 50, 100, 200];
  const rows = [];
  for (const matrix of ["Buffer", "Serum"]) {
    for (const level of levels) {
      for (let rep = 1; rep <= 4; rep += 1) {
        const response = matrix === "Buffer" ? 1.0 : 0.86;
        const cv = matrix === "Buffer" ? 0.02 : 0.025;
        const measured = level * response * (1 + normal(random) * cv);
        rows.push([`${matrix}-${level}-${rep}`, matrix, level, measured]);
      }
    }
  }
  files.set(
    "c082_matrix_effect.csv",
    csv(["Sample", "Matrix", "Spike", "Measured"], rows),
  );
}

/* ------------------------------- C083 ---------------------------------- */
// Inter-day precision: 3 days x 3 operators x 2 levels with two replicates
// per cell. Day is the dominant random effect at both levels; the design
// supports a replicated two-way random-effects decomposition.
{
  const random = rng(830083);
  const days = ["Day1", "Day2", "Day3"];
  const operators = ["Op1", "Op2", "Op3"];
  const dayEffect = {};
  const opEffect = {};
  for (const day of days) {
    dayEffect[day] = { Low: normal(random) * 0.25, High: normal(random) * 3.0 };
  }
  for (const operator of operators) {
    opEffect[operator] = {
      Low: normal(random) * 0.15,
      High: normal(random) * 2.4,
    };
  }
  const cellEffect = {};
  for (const day of days) {
    for (const operator of operators) {
      cellEffect[`${day}:${operator}`] = {
        Low: normal(random) * 0.2,
        High: normal(random) * 1.0,
      };
    }
  }
  const rows = [];
  let run = 0;
  for (const level of ["Low", "High"]) {
    const base = level === "Low" ? 10 : 100;
    for (const day of days) {
      for (const operator of operators) {
        for (let rep = 1; rep <= 2; rep += 1) {
          run += 1;
          const residual =
            normal(random) * (level === "Low" ? 0.12 : 0.9);
          const value =
            base +
            dayEffect[day][level] +
            opEffect[operator][level] +
            cellEffect[`${day}:${operator}`][level] +
            residual;
          rows.push([
            `PR${String(run).padStart(2, "0")}`,
            day,
            operator,
            level,
            rep,
            value,
          ]);
        }
      }
    }
  }
  files.set(
    "c083_precision.csv",
    csv(["Run", "Day", "Operator", "Level", "Replicate", "Value"], rows),
  );
}

/* ------------------------------- C084 ---------------------------------- */
// LOD/LOQ: 12 blanks plus six low calibrator levels with six replicates.
// Signal = 0.05 + 0.20*concentration + noise. The blank SD is about 0.015,
// giving an LOD near 0.3 ng/mL and an LOQ near 1.0 ng/mL.
{
  const random = rng(840084);
  const rows = [];
  for (let rep = 1; rep <= 12; rep += 1) {
    const signal = 0.05 + normal(random) * 0.015;
    rows.push([`BLK${String(rep).padStart(2, "0")}`, "Blank", "Blank", 0, signal]);
  }
  const calibrators = [0.1, 0.2, 0.5, 1.0, 2.0, 5.0];
  for (const concentration of calibrators) {
    for (let rep = 1; rep <= 6; rep += 1) {
      const signal = 0.05 + 0.2 * concentration + normal(random) * 0.015;
      rows.push([
        `CAL-${concentration}-${rep}`,
        "Calibrator",
        String(concentration),
        concentration,
        signal,
      ]);
    }
  }
  files.set(
    "c084_lod_loq.csv",
    csv(["Sample", "Type", "Level", "Concentration", "Signal"], rows),
  );
}

/* ------------------------------- C085 ---------------------------------- */
// Outlier policy audit: 20 plates in triplicate. Plate P07 has a planted
// high well (Rep2 = 1.80) with the other two wells close together, which is
// exactly the n=3 configuration Grubbs can flag.
{
  const random = rng(850085);
  const rows = [];
  for (let plate = 1; plate <= 20; plate += 1) {
    const id = `P${String(plate).padStart(2, "0")}`;
    if (plate === 7) {
      rows.push([id, 1.0, 1.8, 1.02]);
      continue;
    }
    const base = 1 + normal(random) * 0.01;
    rows.push([
      id,
      base * (1 + normal(random) * 0.015),
      base * (1 + normal(random) * 0.015),
      base * (1 + normal(random) * 0.015),
    ]);
  }
  files.set("c085_plate_triplicates.csv", csv(["Plate", "Rep1", "Rep2", "Rep3"], rows));
}

/* ------------------------------- C086 ---------------------------------- */
// Instrument comparison: 40 samples spanning the assay range measured on
// two readers. Reader B has a small proportional (+3%) and constant (+2)
// bias, with slightly larger imprecision.
{
  const random = rng(860086);
  const rows = [];
  for (let i = 1; i <= 40; i += 1) {
    const truth = 5 + (195 * (i - 1)) / 39 + normal(random) * 2.5;
    const readerA = truth + normal(random) * 1.5;
    const readerB = 2 + 1.03 * truth + normal(random) * 2.0;
    rows.push([`MC${String(i).padStart(2, "0")}`, readerA, readerB]);
  }
  files.set("c086_reader_comparison.csv", csv(["Sample", "ReaderA", "ReaderB"], rows));
}

/* ------------------------------- C087 ---------------------------------- */
// Robustness mini-DoE: pH 6.8/7.2 x temperature 35/39 with five runs per
// cell. Small main effects hide a substantial pH x temperature interaction,
// so the robustness claim fails on the interaction term.
{
  const random = rng(870087);
  const rows = [];
  let run = 0;
  for (const ph of [6.8, 7.2]) {
    for (const temperature of [35, 39]) {
      for (let rep = 1; rep <= 5; rep += 1) {
        run += 1;
        const phEffect = ph === 7.2 ? 2.0 : 0;
        const tempEffect = temperature === 39 ? -1.0 : 0;
        const interaction = ph === 7.2 && temperature === 39 ? 5.0 : 0;
        const activity = 100 + phEffect + tempEffect + interaction + normal(random) * 1.5;
        rows.push([
          `DOE${String(run).padStart(2, "0")}`,
          ph,
          temperature,
          activity,
        ]);
      }
    }
  }
  files.set(
    "c087_robustness_doe.csv",
    csv(["Run", "pH", "Temperature", "Activity"], rows),
  );
}

/* ------------------------------- C088 ---------------------------------- */
// Reference range: 120 healthy donors from a normal core distribution plus
// three planted outliers. The central-95% interval must be recomputed after
// the ROUT exclusions.
{
  const random = rng(880088);
  const rows = [];
  const planted = { 17: 2.4, 63: 7.9, 101: 8.3 };
  for (let i = 1; i <= 120; i += 1) {
    const value = i in planted ? planted[i] : 5 + normal(random) * 0.55;
    rows.push([`HD${String(i).padStart(3, "0")}`, value]);
  }
  files.set("c088_reference_donors.csv", csv(["Donor", "Value"], rows));
}

mkdirSync(FIXTURE_DIR, { recursive: true });
for (const [name, content] of files) {
  writeFileSync(join(FIXTURE_DIR, name), content);
}
console.log(`wrote ${files.size} fixtures to ${FIXTURE_DIR}`);