// Deterministic fixtures for QA workflows C071-C078 (omics & multi-factor
// designs). Run from the repository root:
//
//   node qa/complex-8/make-fixtures.mjs
//
// Raw files intentionally preserve the shape a scientist would export from an
// instrument/core: long RNA-seq/proteomics tables, metabolite peak areas with
// internal standards, a 12 sample x 40 lipid matrix (plus a larger parse
// stress matrix), phosphosite time courses, 16S counts, paired platform fold
// changes, and an 8-marker flow panel. All derived quantities (log2, ratios,
// percentages, transposes, score tables) are made in the test harness through
// the real reducer or explicitly labelled manual computed columns.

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

function logNormal(random, logMean, logSd) {
  return Math.exp(logMean + normal(random) * logSd);
}

function poisson(random, lambda) {
  // Knuth for the small/moderate means used here; normal approximation for
  // large means keeps fixture generation quick and stable.
  if (lambda > 40) {
    return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * normal(random)));
  }
  const limit = Math.exp(-lambda);
  let product = 1;
  let k = 0;
  do {
    k += 1;
    product *= random();
  } while (product > limit && k < 1000);
  return k - 1;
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

/* ------------------------------- C071 ---------------------------------- */
// RNA-seq subset: 20 genes x 2 conditions x 4 biological replicates. Counts
// have a realistic mean-variance relationship (lognormal biological CV plus
// Poisson sampling). Eight genes have true effects; the published list also
// contains G03, a legacy call the new data do not support.
{
  const random = rng(710071);
  const genes = Array.from({ length: 20 }, (_, i) => `G${String(i + 1).padStart(2, "0")}`);
  const trueEffects = {
    G02: 2.2, G05: -2.0, G07: 1.6, G10: 2.5,
    G12: -1.8, G15: 1.4, G17: 2.0, G20: -2.3,
  };
  const rows = [];
  genes.forEach((gene, geneIndex) => {
    const baseMean = 45 * Math.exp(geneIndex * 0.27);
    for (const condition of ["Control", "Treated"]) {
      for (let replicate = 1; replicate <= 4; replicate += 1) {
        const effect = condition === "Treated" ? (trueEffects[gene] ?? 0) : 0;
        const bioCv = 0.20 + 0.05 * ((geneIndex + replicate) % 3);
        const mu = baseMean * 2 ** effect * logNormal(random, 0, bioCv);
        const count = poisson(random, mu);
        rows.push([gene, condition, replicate, count]);
      }
    }
  });
  files.set(
    "c071_rnaseq_normalized_counts.csv",
    csv(["Gene", "Condition", "Replicate", "NormalizedCount"], rows),
  );
  const publishedRows = genes.map((gene) => {
    const publishedDe = gene in trueEffects || gene === "G03";
    const publishedLfc = gene in trueEffects ? trueEffects[gene] : gene === "G03" ? 1.2 : 0;
    return [gene, publishedLfc, publishedDe ? "yes" : "no"];
  });
  files.set(
    "c071_published_de.csv",
    csv(["Gene", "PublishedLog2FC", "PublishedDE"], publishedRows),
  );
}

/* ------------------------------- C072 ---------------------------------- */
// Targeted metabolomics: 2 groups x 3 batches x 4 samples. Every metabolite
// area shares the internal-standard response, so the ratio (not the raw area)
// is the intended normalized quantity.
{
  const random = rng(720072);
  const rows = [];
  const batchFactor = { B1: 0.78, B2: 1.0, B3: 1.38 };
  const bases = [12000, 48000, 8500, 62000, 22000, 15000, 35000, 9500];
  for (const group of ["Control", "Treatment"]) {
    for (const batch of ["B1", "B2", "B3"]) {
      for (let rep = 1; rep <= 4; rep += 1) {
        const isArea = 100000 * batchFactor[batch] * logNormal(random, 0, 0.07);
        const row = [`${group}_${batch}_${rep}`, group, batch, isArea];
        for (let m = 0; m < 8; m += 1) {
          const responsive = (m === 0 || m === 2 || m === 5) && group === "Treatment";
          const biology = bases[m] * (responsive ? 1.8 : 1) * logNormal(random, 0, 0.16);
          const sharedLatent = 1 + 0.12 * normal(random);
          const area = biology * sharedLatent * (isArea / 100000) * logNormal(random, 0, 0.08);
          row.push(area);
        }
        rows.push(row);
      }
    }
  }
  files.set(
    "c072_metabolomics_peak_areas.csv",
    csv(
      ["Sample", "Group", "Batch", "IS_Area", ...bases.map((_, i) => `M${String(i + 1).padStart(2, "0")}_Area`)],
      rows,
    ),
  );
}

/* ------------------------------- C073 ---------------------------------- */
// Lipidomics: 12 samples x 40 lipid species. Three latent modules give a
// meaningful PCA; the treatment shift is concentrated in module 1. A separate
// 240 x 120 matrix exercises import scaling well beyond the study size.
{
  const random = rng(730073);
  const rows = [];
  const lipids = Array.from({ length: 40 }, (_, i) => `L${String(i + 1).padStart(2, "0")}`);
  for (let sample = 1; sample <= 12; sample += 1) {
    const group = sample <= 6 ? "Control" : "Treatment";
    const latent = [normal(random), normal(random), normal(random)];
    const row = [`S${String(sample).padStart(2, "0")}`, group];
    for (let j = 0; j < lipids.length; j += 1) {
      const module = j < 14 ? 0 : j < 27 ? 1 : 2;
      const loading = [0.9, 0.65, 0.5][module];
      const groupShift = group === "Treatment" && module === 0 ? 1.4 : 0;
      const base = 8 + (j % 10) * 0.75;
      const log2Value = base + loading * latent[module] + groupShift + normal(random) * 0.22;
      row.push(2 ** log2Value);
    }
    rows.push(row);
  }
  files.set(
    "c073_lipidomics_12x40.csv",
    csv(["Sample", "Group", ...lipids], rows),
  );

  const stressRandom = rng(730074);
  const stressLipids = Array.from(
    { length: 120 },
    (_, i) => `L${String(i + 1).padStart(3, "0")}`,
  );
  const stressRows = [];
  for (let sample = 1; sample <= 240; sample += 1) {
    const group = sample % 2 === 0 ? "Case" : "Control";
    const row = [`X${String(sample).padStart(3, "0")}`, group];
    const latent = normal(stressRandom);
    for (let j = 0; j < stressLipids.length; j += 1) {
      const log2Value =
        7 +
        (j % 17) * 0.45 +
        0.55 * latent +
        (group === "Case" && j % 11 === 0 ? 0.8 : 0) +
        normal(stressRandom) * 0.3;
      row.push(2 ** log2Value);
    }
    stressRows.push(row);
  }
  files.set(
    "c073_lipidomics_stress_240x120.csv",
    csv(["Sample", "Group", ...stressLipids], stressRows),
  );
}

/* ------------------------------- C074 ---------------------------------- */
// Label-free proteomics: 24 proteins x 2 groups x 4 replicates, raw intensity
// spanning roughly 1e3 to 1e9. Six proteins have true abundance changes.
{
  const random = rng(740074);
  const proteins = Array.from({ length: 24 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`);
  const trueEffects = { P02: 2.3, P06: -2.1, P09: 1.8, P14: 2.6, P18: -1.7, P23: 2.0 };
  const rows = [];
  proteins.forEach((protein, index) => {
    const logMean = Math.log(10 ** 3) + (index / 23) * Math.log(10 ** 6);
    for (const condition of ["Control", "Treated"]) {
      for (let replicate = 1; replicate <= 4; replicate += 1) {
        const effect = condition === "Treated" ? (trueEffects[protein] ?? 0) : 0;
        const intensity = logNormal(random, logMean + effect * Math.LN2, 0.20);
        rows.push([protein, condition, replicate, intensity]);
      }
    }
  });
  files.set(
    "c074_proteomics_intensities.csv",
    csv(["Protein", "Condition", "Replicate", "Intensity"], rows),
  );
}

/* ------------------------------- C075 ---------------------------------- */
// Phosphoproteomics: 8 sites x 6 subjects x 6 time points. Sites S01-S03 are
// transient, S04-S05 sustained, and S06-S08 null. Subject random intercepts
// make the repeated-measures and mixed-model comparison meaningful.
{
  const random = rng(750075);
  const rows = [];
  const sites = Array.from({ length: 8 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`);
  const times = [0, 5, 15, 30, 60, 120];
  const profiles = {
    transient: [0, 1.8, 2.8, 2.0, 0.8, 0.1],
    sustained: [0, 0.8, 1.5, 2.2, 2.5, 2.6],
    null: [0, 0.1, -0.1, 0.2, 0, 0.1],
  };
  for (const site of sites) {
    const siteIndex = Number(site.slice(1));
    const kind = siteIndex <= 3 ? "transient" : siteIndex <= 5 ? "sustained" : "null";
    for (let subject = 1; subject <= 6; subject += 1) {
      const subjectEffect = normal(random) * 0.48;
      const amplitude = 0.85 + (subject / 6) * 0.3 + normal(random) * 0.05;
      times.forEach((time, timeIndex) => {
        const signal =
          12.5 +
          (siteIndex % 4) * 0.55 +
          subjectEffect +
          profiles[kind][timeIndex] * amplitude +
          normal(random) * 0.22;
        rows.push([site, `Subj${subject}`, time, Math.round(2 ** signal)]);
      });
    }
  }
  files.set(
    "c075_phospho_timecourse.csv",
    csv(["Site", "Subject", "Time_min", "Intensity"], rows),
  );
}

/* ------------------------------- C076 ---------------------------------- */
// 16S: 3 treatments x 15 samples, five phyla, realistic library-size variation
// and overdispersed counts. Control composition is the GOF reference.
{
  const random = rng(760076);
  const phyla = ["Firmicutes", "Bacteroidetes", "Proteobacteria", "Actinobacteria", "Verrucomicrobia"];
  const composition = {
    Control: [0.42, 0.35, 0.12, 0.07, 0.04],
    Antibiotic: [0.18, 0.20, 0.45, 0.10, 0.07],
    Probiotic: [0.30, 0.48, 0.10, 0.08, 0.04],
  };
  const rows = [];
  for (const treatment of ["Control", "Antibiotic", "Probiotic"]) {
    for (let sample = 1; sample <= 15; sample += 1) {
      const depth = 4000 + Math.floor(random() * 8000);
      const counts = composition[treatment].map((p) =>
        poisson(random, depth * p * logNormal(random, 0, 0.20)),
      );
      rows.push([`${treatment}_${sample}`, treatment, ...counts]);
    }
  }
  files.set(
    "c076_16s_counts.csv",
    csv(["Sample", "Treatment", ...phyla], rows),
  );
}

/* ------------------------------- C077 ---------------------------------- */
// Cross-platform validation: 12 genes, log2 fold changes on microarray and
// qPCR. qPCR has a small proportional bias and one outlying gene.
{
  const random = rng(770077);
  const genes = Array.from({ length: 12 }, (_, i) => `G${String(i + 1).padStart(2, "0")}`);
  const microarray = [-2.4, -1.8, -1.2, -0.8, -0.4, 0.2, 0.5, 0.9, 1.3, 1.8, 2.2, 2.8];
  const rows = genes.map((gene, index) => {
    const outlier = gene === "G10" ? 0.35 : 0;
    const qpcr = 0.05 + 1.03 * microarray[index] + normal(random) * 0.10 + outlier;
    return [gene, microarray[index], qpcr];
  });
  files.set(
    "c077_cross_platform_log2fc.csv",
    csv(["Gene", "Microarray_log2FC", "qPCR_log2FC"], rows),
  );
}

/* ------------------------------- C078 ---------------------------------- */
// Flow panel: 8 markers x 2 groups x 6 samples. Three markers truly change;
// marker MFI spans two orders of magnitude.
{
  const random = rng(780078);
  const markers = ["CD3", "CD4", "CD8", "CD19", "CD56", "HLADR", "PD1", "Ki67"];
  const trueEffects = { CD8: 1.6, PD1: 1.35, Ki67: -1.2 };
  const baselines = [900, 1400, 700, 450, 300, 18000, 650, 2200];
  const rows = [];
  for (const group of ["Control", "Treated"]) {
    for (let sample = 1; sample <= 6; sample += 1) {
      const row = [`${group}_${sample}`, group];
      markers.forEach((marker, index) => {
        const effect = group === "Treated" ? (trueEffects[marker] ?? 0) : 0;
        row.push(logNormal(random, Math.log(baselines[index]) + effect * Math.LN2, 0.20));
      });
      rows.push(row);
    }
  }
  files.set(
    "c078_flow_panel.csv",
    csv(["Sample", "Group", ...markers], rows),
  );
}

mkdirSync(FIXTURE_DIR, { recursive: true });
for (const [name, text] of files) {
  writeFileSync(join(FIXTURE_DIR, name), text, "utf8");
}
console.log(`wrote ${files.size} fixtures to ${FIXTURE_DIR}`);
for (const name of [...files.keys()].sort()) console.log(`  ${name}`);