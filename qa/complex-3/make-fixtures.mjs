// Deterministic fixtures for QA workflows C025-C034 (enzyme kinetics).
//
// Run from the repository root:
//   node qa/complex-3/make-fixtures.mjs
//
// Every file is plain CSV with a header row. "precomputed" columns are
// quantities a scientist would currently have to calculate in a spreadsheet
// before pasting them into darkn, because the derived-column engine only
// supports log10 / ln / z-score / percent-of-max. Those gaps are exercised
// and documented by batch3.test.ts and qa/findings-complex-3.md.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(HERE, "fixtures");

/** Mulberry32: small deterministic PRNG so fixtures are reproducible. */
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
  // Box-Muller, guarded against log(0).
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

/* ------------------------------- C025 ---------------------------------- */
// Textbook Michaelis-Menten: 10 substrate concentrations in triplicate.
{
  const random = rng(25025);
  const S = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
  const Vmax = 48;
  const Km = 2.5;
  const rows = S.map((s) => {
    const v = (Vmax * s) / (Km + s);
    return [
      s,
      ...[0, 1, 2].map(() => v + (0.12 + 0.012 * v) * normal(random)),
    ];
  });
  files.set(
    "c025_michaelis_menten.csv",
    csv(["Substrate_uM", "V_rep1", "V_rep2", "V_rep3"], rows),
  );
}

/* ------------------------------- C026 ---------------------------------- */
// Substrate inhibition: Vmax*S/(Km + S + S^2/Ki), with a clear falloff.
{
  const random = rng(26026);
  const S = [0.1, 0.2, 0.5, 1, 2, 3.5, 5, 7.5, 10, 15, 20, 35, 50, 75, 100, 150, 200];
  const Vmax = 55;
  const Km = 2.2;
  const Ki = 18;
  const rows = S.map((s) => {
    const v = (Vmax * s) / (Km + s + (s * s) / Ki);
    return [
      s,
      ...[0, 1, 2].map(() => v + (0.15 + 0.018 * v) * normal(random)),
    ];
  });
  files.set(
    "c026_substrate_inhibition.csv",
    csv(["Substrate_uM", "V_rep1", "V_rep2", "V_rep3"], rows),
  );
}

/* --------------------------- C027 / C028 ------------------------------- */
// Shared dataset for Lineweaver-Burk (1/v vs 1/S) and Eadie-Hofstee
// (v vs v/S). Proportional scatter makes the linearization trap visible.
{
  const random = rng(27028);
  const S = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
  const Vmax = 32;
  const Km = 1.8;
  const rows = S.map((s) => {
    const v = (Vmax * s) / (Km + s);
    return [
      s,
      ...[0, 1, 2].map(() => v + (0.1 + 0.035 * v) * normal(random)),
    ];
  });
  files.set(
    "c027_lineweaver_burk_input.csv",
    csv(["Substrate_uM", "V_rep1", "V_rep2", "V_rep3"], rows),
  );
  files.set(
    "c028_eadie_hofstee_input.csv",
    csv(["Substrate_uM", "V_rep1", "V_rep2", "V_rep3"], rows),
  );
  // Spreadsheet workarounds: darkn derived columns cannot compute 1/x or a
  // ratio, so the linearized axes are materialized as extra CSV columns.
  files.set(
    "c027_lb_precomputed.csv",
    csv(
      ["inv_Substrate", "inv_V_rep1", "inv_V_rep2", "inv_V_rep3"],
      rows.map(([s, v1, v2, v3]) => [1 / s, 1 / v1, 1 / v2, 1 / v3]),
    ),
  );
  files.set(
    "c028_eh_precomputed.csv",
    csv(
      [
        "V_over_S_rep1",
        "V_over_S_rep2",
        "V_over_S_rep3",
        "V_rep1",
        "V_rep2",
        "V_rep3",
      ],
      rows.map(([s, v1, v2, v3]) => [
        v1 / s,
        v2 / s,
        v3 / s,
        v1,
        v2,
        v3,
      ]),
    ),
  );
}

/* ------------------------------- C029 ---------------------------------- */
// Competitive inhibition: five inhibitor levels, eight substrate levels,
// triplicate rates. True Km=2, Vmax=45, Ki=1 -> Km_app = Km*(1 + I/Ki).
{
  const random = rng(29029);
  const S = [0.2, 0.5, 1, 2, 5, 10, 20, 50];
  const inhibitors = [0, 0.5, 1, 2, 5];
  const Vmax = 45;
  const Km = 2;
  const Ki = 1;
  const rows = [];
  for (const inhibitor of inhibitors) {
    const kmApp = Km * (1 + inhibitor / Ki);
    for (const s of S) {
      const v = (Vmax * s) / (kmApp + s);
      rows.push([
        inhibitor,
        s,
        ...[0, 1, 2].map(() => v + (0.15 + 0.02 * v) * normal(random)),
      ]);
    }
  }
  files.set(
    "c029_competitive_inhibition.csv",
    csv(["Inhibitor_uM", "Substrate_uM", "V_rep1", "V_rep2", "V_rep3"], rows),
  );
}

/* ------------------------------- C030 ---------------------------------- */
// Allosteric sigmoid kinetics: Hill coefficient h = 2.4.
{
  const random = rng(30030);
  const S = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];
  const Vmax = 60;
  const Khalf = 3;
  const h = 2.4;
  const rows = S.map((s) => {
    const v = (Vmax * Math.pow(s, h)) / (Math.pow(Khalf, h) + Math.pow(s, h));
    return [
      s,
      ...[0, 1, 2].map(() => v + (0.1 + 0.012 * v) * normal(random)),
    ];
  });
  files.set(
    "c030_allosteric_sigmoid.csv",
    csv(["Substrate_uM", "V_rep1", "V_rep2", "V_rep3"], rows),
  );
}

/* ------------------------------- C031 ---------------------------------- */
// Thermal stability: three independent melt curves per enzyme. Gaussian
// bell parameters: A=100; enzyme A Tm=48, sigma=6; enzyme B Tm=56, sigma=5.
{
  const random = rng(31031);
  const temps = [20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70];
  const bell = (t, mu, sigma) => 100 * Math.exp(-((t - mu) ** 2) / (2 * sigma ** 2));
  // Independent melt preparations vary slightly around the nominal Tm.
  const tmA = [0, 1, 2].map(() => 48 + 0.35 * normal(random));
  const tmB = [0, 1, 2].map(() => 56 + 0.35 * normal(random));
  const rows = temps.map((t) => [
    t,
    ...tmA.map((mu) => bell(t, mu, 6) + 1.5 * normal(random)),
    ...tmB.map((mu) => bell(t, mu, 5) + 1.5 * normal(random)),
  ]);
  files.set(
    "c031_thermal_stability.csv",
    csv(
      ["Temp_C", "EnzA_rep1", "EnzA_rep2", "EnzA_rep3", "EnzB_rep1", "EnzB_rep2", "EnzB_rep3"],
      rows,
    ),
  );
}

/* ------------------------------- C032 ---------------------------------- */
// pH-rate profile: bell-shaped activity with optimum near pH 7.6.
{
  const random = rng(32032);
  const pH = [];
  for (let value = 4; value <= 10.0001; value += 0.5) pH.push(Number(value.toFixed(2)));
  const rows = pH.map((ph) => {
    const activity = 100 * Math.exp(-((ph - 7.6) ** 2) / (2 * 0.8 ** 2));
    return [
      ph,
      ...[0, 1, 2].map(() => activity + 1.2 * normal(random)),
    ];
  });
  files.set(
    "c032_ph_profile.csv",
    csv(["pH", "Activity_rep1", "Activity_rep2", "Activity_rep3"], rows),
  );
}

/* ------------------------------- C033 ---------------------------------- */
// Progress curves: five substrates on separate sheets. Full 13-point curves
// plus a pre-cut six-point early window (the manual workaround for the lack
// of a "fit first N points" option in linreg).
{
  const random = rng(33033);
  const times = [0, 0.2, 0.4, 0.6, 0.8, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12];
  const v0 = [12, 8, 5, 3, 1.5];
  const pMax = 100;
  const fullRows = times.map((t) => [
    t,
    ...v0.map((rate) => {
      const k = rate / pMax;
      const product = pMax * (1 - Math.exp(-k * t));
      return product + (0.12 + 0.002 * product) * normal(random);
    }),
  ]);
  // The early-window file is exactly the first six rows of the full curve:
  // that is the manual "copy the early points to another sheet" workaround.
  const earlyRows = fullRows.slice(0, 6);
  const headers = ["Time_min", "S1_product", "S2_product", "S3_product", "S4_product", "S5_product"];
  files.set("c033_progress_full.csv", csv(headers, fullRows));
  files.set("c033_progress_early6.csv", csv(headers, earlyRows));
}

/* ------------------------------- C034 ---------------------------------- */
// Single-turnover kcat/KM: exponential decay at five enzyme concentrations
// for wild type and a slower mutant. kobs = intercept + slope*[E].
{
  const times = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60];
  const enzymes = [0.02, 0.05, 0.1, 0.2, 0.5];
  const makeRows = (seed, intercept, slope) => {
    const random = rng(seed);
    return times.map((t) => [
      t,
      ...enzymes.map((e) => {
        const kobs = intercept + slope * e;
        const signal = 5 + 95 * Math.exp(-kobs * t);
        return signal + 0.5 * normal(random);
      }),
    ]);
  };
  const headers = [
    "Time_min",
    ...enzymes.map((e) => `E_${String(e).replace(".", "p")}`),
  ];
  files.set("c034_wt_progress.csv", csv(headers, makeRows(34034, 0.01, 1.2)));
  files.set("c034_mut_progress.csv", csv(headers, makeRows(34035, 0.01, 0.45)));
}

mkdirSync(FIXTURE_DIR, { recursive: true });
for (const [name, contents] of files) {
  writeFileSync(join(FIXTURE_DIR, name), contents, "utf8");
}
console.log(`wrote ${files.size} fixtures to ${FIXTURE_DIR}`);