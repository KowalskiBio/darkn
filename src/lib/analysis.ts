/** Analysis method metadata and request construction. */

import {
  findColumn,
  numericValues,
  type AnalysisOptionsSnapshot,
  type AnalysisSelectionSnapshot,
  type AnalysisSourceSnapshot,
  type Cell,
  type Column,
  type EquationDef,
  type SheetData,
  type SheetResults,
} from "./model";

export type MethodId =
  | "describe"
  | "ttestUnpaired"
  | "ttestPaired"
  | "ttestOne"
  | "wilcoxonRankSum"
  | "wilcoxonSigned"
  | "wilcoxonOne"
  | "signTest"
  | "normality"
  | "anovaOne"
  | "anovaWelch"
  | "levene"
  | "anovaTwo"
  | "linreg"
  | "smoothing"
  | "nlreg"
  | "correlate"
  | "contingency"
  | "survival"
  | "anovaRepeated"
  | "friedman"
  | "kruskalWallis"
  | "ancova"
  | "mixedModel"
  | "logistic"
  | "cox"
  | "ttestMatrix"
  | "corrmatrix"
  | "partialCorr"
  | "grubbs"
  | "routOutlier"
  | "fisherRxC"
  | "mcnemar"
  | "blandAltman"
  | "deming"
  | "passingBablok"
  | "gofChisq"
  | "roc"
  | "pca"
  | "runsTest";

export type SelectionMode =
  | "one"
  | "two"
  | "three"
  | "many"
  | "survival"
  | "repeated";

export type LegacyNlregModel =
  | "fourPL"
  | "exponentialDecay"
  | "oneSiteBinding";

export type NlregModel =
  | LegacyNlregModel
  | "quadratic"
  | "gaussian"
  | "twoPhaseDecay"
  | "twoSiteBinding"
  | "allostericSigmoid"
  | "custom";

/** Parameter name used for a Results-sheet chaining role. */
export type ChainRole = "values" | "a" | "b" | "x" | "y" | "z";

/**
 * Declares how a method can consume numeric arrays from a Results sheet.
 * One-array methods use `values`; paired methods use `a`/`b`; partial
 * correlation uses `x`/`y`/`z`.
 */
export interface ChainableSpec {
  roles: ChainRole[];
}

export type PAdjMethod =
  | "tukey"
  | "bh"
  | "by"
  | "holm"
  | "hochberg"
  | "bonferroni"
  | "none";
/**
 * Methods that predate the extended p.adjust family. The persisted document
 * schema only knows this subset, so BY/Hochberg travel in `pAdjExtended`.
 */
export type PAdjSetting = Exclude<PAdjMethod, "by" | "hochberg"> | "default";
export type PAdjExtendedMethod = Extract<PAdjMethod, "by" | "hochberg">;

export type LinregDegree = 1 | 2 | 3 | 4;
export type AnovaPosthoc = "tukey" | "dunnett" | "none";
export type AnovaPosthocSetting = AnovaPosthoc | "default";

/** How a t-test matrix chooses which column pairs to compare. */
export type TtestMatrixPairMode = "all" | "consecutive" | "suffix";
export type TtestMatrixPair = [string, string];

export interface MethodDef {
  id: MethodId;
  label: string;
  category:
    | "Description"
    | "t-tests"
    | "Nonparametric"
    | "ANOVA"
    | "Comparison of means"
    | "Assumption checks"
    | "Regression"
    | "Correlation"
    | "Contingency"
    | "Survival"
    | "Outliers"
    | "Agreement"
    | "Diagnostic"
    | "Multivariate";
  description: string;
  mode: SelectionMode;
  roleLabels: string[];
  supportsCiWidth: boolean;
  supportsWelch: boolean;
  supportsTails: boolean;
  supportsMu: boolean;
  supportsCorrelationMethod: boolean;
  supportsNlregModel: boolean;
  /** Optional capability flags are additive for older method definitions. */
  supportsExact?: boolean;
  supportsPAdj?: boolean;
  supportsQ?: boolean;
  supportsInteraction?: boolean;
  supportsPcaScale?: boolean;
  /** Levene/Brown–Forsythe group-center choice. */
  supportsLeveneCenter?: boolean;
  /** LOWESS/spline choice with smoothing fraction and grid size. */
  supportsSmoothing?: boolean;
  /** Runs-test median split on/off (off splits at the mean). */
  supportsRunsMedian?: boolean;
  /** Linear-regression polynomial degree (1–4). */
  supportsLinregDegree?: boolean;
  /** Optional weights column for linear regression. */
  supportsWeights?: boolean;
  /** One-way ANOVA post-hoc family (Tukey/Dunnett/none). */
  supportsPosthoc?: boolean;
  /** Adjustment choices that are meaningful for this method. */
  pAdjMethods?: PAdjMethod[];
  /** Present when this method can be run from Results-sheet arrays. */
  chainable?: ChainableSpec;
  /** Deming error-ratio input. */
  supportsErrorRatio?: boolean;
  /** Goodness-of-fit expected values may be counts or probabilities. */
  supportsExpectedType?: boolean;
}

export const METHODS: MethodDef[] = [
  {
    id: "describe",
    label: "Descriptive statistics",
    category: "Description",
    description: "N, mean, SD, SEM, confidence interval, quartiles and geometric mean.",
    mode: "one",
    roleLabels: ["Values"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    chainable: { roles: ["values"] },
  },
  {
    id: "normality",
    label: "Normality test (Shapiro–Wilk)",
    category: "Description",
    description: "Tests whether a column is consistent with a normal distribution.",
    mode: "one",
    roleLabels: ["Values"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    chainable: { roles: ["values"] },
  },
  {
    id: "ttestUnpaired",
    label: "Unpaired t-test",
    category: "t-tests",
    description: "Compares the means of two independent groups.",
    mode: "two",
    roleLabels: ["Group A", "Group B"],
    supportsCiWidth: true,
    supportsWelch: true,
    supportsTails: true,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsExact: true,
    chainable: { roles: ["a", "b"] },
  },
  {
    id: "ttestPaired",
    label: "Paired t-test",
    category: "t-tests",
    description: "Compares two paired measurements (complete pairs only).",
    mode: "two",
    roleLabels: ["Before / condition A", "After / condition B"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: true,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsExact: true,
    chainable: { roles: ["a", "b"] },
  },
  {
    id: "ttestOne",
    label: "One-sample t-test",
    category: "t-tests",
    description: "Tests whether the mean of one column differs from a value.",
    mode: "one",
    roleLabels: ["Values"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: true,
    supportsMu: true,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsExact: true,
    chainable: { roles: ["values"] },
  },
  {
    id: "wilcoxonRankSum",
    label: "Mann–Whitney U test",
    category: "Nonparametric",
    description: "Compares two independent groups without assuming normality.",
    mode: "two",
    roleLabels: ["Group A", "Group B"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: true,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsExact: true,
    chainable: { roles: ["a", "b"] },
  },
  {
    id: "wilcoxonSigned",
    label: "Wilcoxon signed-rank test",
    category: "Nonparametric",
    description:
      "Paired signed-rank test comparing two matched conditions.",
    mode: "two",
    roleLabels: ["Condition A", "Condition B"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: true,
    supportsMu: true,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsExact: true,
    chainable: { roles: ["a", "b"] },
  },
  {
    id: "wilcoxonOne",
    label: "Wilcoxon signed-rank test (one-sample)",
    category: "Nonparametric",
    description:
      "Tests one sample against a location value; zero differences are excluded from the ranks.",
    mode: "one",
    roleLabels: ["Values"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: true,
    supportsMu: true,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsExact: true,
    chainable: { roles: ["values"] },
  },
  {
    id: "signTest",
    label: "Sign test",
    category: "Nonparametric",
    description:
      "One-sample or paired sign test; zero differences are ties and are excluded from the binomial test.",
    mode: "two",
    roleLabels: ["Values / condition A", "Condition B (optional)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: true,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    chainable: { roles: ["values"] },
  },
  {
    id: "anovaOne",
    label: "One-way ANOVA",
    category: "ANOVA",
    description:
      "Compares three or more groups, with Tukey or Dunnett pairwise comparisons.",
    mode: "many",
    roleLabels: ["Group columns"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsPAdj: true,
    supportsPosthoc: true,
    pAdjMethods: [
      "tukey",
      "holm",
      "hochberg",
      "bonferroni",
      "bh",
      "by",
      "none",
    ],
  },
  {
    id: "anovaWelch",
    label: "Welch one-way ANOVA",
    category: "Comparison of means",
    description:
      "Compares group means without assuming equal variances (Satterthwaite denominator df).",
    mode: "many",
    roleLabels: ["Group columns"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
  },
  {
    id: "levene",
    label: "Levene / Brown–Forsythe test",
    category: "Assumption checks",
    description:
      "Tests homogeneity of group spread using absolute deviations from group medians (Brown–Forsythe) or means (Levene).",
    mode: "two",
    roleLabels: ["Values", "Group labels"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsLeveneCenter: true,
  },
  {
    id: "runsTest",
    label: "Runs test (randomness)",
    category: "Assumption checks",
    description:
      "Wald–Wolfowitz runs test for a sequence above/below its median, or above/below the mean when the median split is off.",
    mode: "one",
    roleLabels: ["Values (in sequence order)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsRunsMedian: true,
    chainable: { roles: ["values"] },
  },
  {
    id: "anovaTwo",
    label: "Two-way ANOVA",
    category: "ANOVA",
    description:
      "Two-factor ANOVA with an interaction term when replication allows.",
    mode: "three",
    roleLabels: ["Y (values)", "Factor A (rows)", "Factor B (columns)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsPAdj: true,
    pAdjMethods: [
      "tukey",
      "holm",
      "hochberg",
      "bonferroni",
      "bh",
      "by",
      "none",
    ],
  },
  {
    id: "linreg",
    label: "Linear regression",
    category: "Regression",
    description:
      "Fits Y against X with optional weights and polynomial terms (degrees 1–4).",
    mode: "two",
    roleLabels: ["X (predictor)", "Y (response)"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsLinregDegree: true,
    supportsWeights: true,
  },
  {
    id: "smoothing",
    label: "LOWESS / spline smoothing",
    category: "Regression",
    description:
      "Fits a LOWESS or cubic-spline curve on an evenly spaced grid over the sorted X range.",
    mode: "two",
    roleLabels: ["X (predictor)", "Y (response)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsSmoothing: true,
  },
  {
    id: "nlreg",
    label: "Nonlinear regression",
    category: "Regression",
    description:
      "4PL, exponential decay, binding, quadratic, Gaussian, or two-phase decay.",
    mode: "two",
    roleLabels: ["X (dose)", "Y (response)"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: true,
  },
  {
    id: "correlate",
    label: "Correlation",
    category: "Correlation",
    description: "Pearson or Spearman correlation with confidence interval.",
    mode: "two",
    roleLabels: ["X", "Y"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: true,
    supportsNlregModel: false,
    chainable: { roles: ["a", "b"] },
  },
  {
    id: "contingency",
    label: "Contingency table (chi-square)",
    category: "Contingency",
    description:
      "Chi-square test of independence with expected counts and residuals; Fisher exact for 2×2.",
    mode: "two",
    roleLabels: ["Row factor (A)", "Column factor (B)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
  },
  {
    id: "survival",
    label: "Kaplan–Meier survival",
    category: "Survival",
    description: "Survival curves, log-rank test and median survival.",
    mode: "survival",
    roleLabels: ["Time", "Status (1 = event, 0 = censored)", "Group (optional)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
  },
  {
    id: "ttestMatrix",
    label: "Pairwise t-test matrix",
    category: "t-tests",
    description:
      "All pairwise t-tests among selected columns, with family-wise p-value adjustment.",
    mode: "many",
    roleLabels: ["Value columns"],
    supportsCiWidth: true,
    supportsWelch: true,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsPAdj: true,
    pAdjMethods: ["holm", "hochberg", "bonferroni", "bh", "by", "none"],
  },
  {
    id: "anovaRepeated",
    label: "Repeated-measures one-way ANOVA",
    category: "ANOVA",
    description:
      "Within-subject ANOVA with one row per subject and condition columns.",
    mode: "repeated",
    roleLabels: ["Measurement columns (conditions)", "Subject ID column"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
  },
  {
    id: "friedman",
    label: "Friedman test",
    category: "Nonparametric",
    description: "Nonparametric repeated-measures test for complete subject blocks.",
    mode: "repeated",
    roleLabels: ["Measurement columns (conditions)", "Subject ID column"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
  },
  {
    id: "kruskalWallis",
    label: "Kruskal–Wallis + Dunn",
    category: "Nonparametric",
    description: "Nonparametric one-way ANOVA with Dunn pairwise comparisons.",
    mode: "many",
    roleLabels: ["Group columns"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsPAdj: true,
    pAdjMethods: ["holm", "hochberg", "bonferroni", "bh", "by", "none"],
  },
  {
    id: "ancova",
    label: "ANCOVA",
    category: "Regression",
    description:
      "Compares a response across groups while adjusting for a numeric covariate.",
    mode: "three",
    roleLabels: ["Y (response)", "X (covariate)", "Group (optional)"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsInteraction: true,
  },
  {
    id: "mixedModel",
    label: "Mixed model (random intercept)",
    category: "Regression",
    description:
      "Random-intercept model for repeated observations within subjects (lme4).",
    mode: "three",
    roleLabels: ["Y (response)", "Group (fixed factor)", "Subject (random intercept)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
  },
  {
    id: "logistic",
    label: "Logistic regression",
    category: "Regression",
    description: "Binary logistic regression with odds ratios and classification summaries.",
    mode: "two",
    roleLabels: ["Y (0/1 response)", "X (predictor)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
  },
  {
    id: "corrmatrix",
    label: "Correlation matrix",
    category: "Correlation",
    description: "Pairwise correlation coefficients and p-values for selected columns.",
    mode: "many",
    roleLabels: ["Numeric columns"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: true,
    supportsNlregModel: false,
  },
  {
    id: "partialCorr",
    label: "Partial correlation",
    category: "Correlation",
    description: "Correlation between X and Y after removing the linear effect of Z.",
    mode: "three",
    roleLabels: ["X", "Y", "Z (control)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    chainable: { roles: ["x", "y", "z"] },
  },
  {
    id: "grubbs",
    label: "Grubbs outlier test",
    category: "Outliers",
    description: "Tests the most extreme value in one column for being an outlier.",
    mode: "one",
    roleLabels: ["Values"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    chainable: { roles: ["values"] },
  },
  {
    id: "routOutlier",
    label: "ROUT outlier test",
    category: "Outliers",
    description:
      "Robust outlier detection for a single sample or a straight-line fit (Q = 1%).",
    mode: "two",
    roleLabels: ["Y (response)", "X (predictor; optional)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsQ: true,
  },
  {
    id: "fisherRxC",
    label: "Fisher exact test (R×C)",
    category: "Contingency",
    description: "Fisher exact test for a two-way table of any size.",
    mode: "two",
    roleLabels: ["Row factor", "Column factor"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
  },
  {
    id: "mcnemar",
    label: "McNemar test",
    category: "Contingency",
    description: "Paired-proportions test for a 2×2 table of matched outcomes.",
    mode: "two",
    roleLabels: ["Before / condition A", "After / condition B"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsExact: true,
  },
  {
    id: "cox",
    label: "Cox proportional hazards",
    category: "Survival",
    description:
      "Cox regression with an optional group factor and numeric covariates.",
    mode: "survival",
    roleLabels: [
      "Time",
      "Status (1 = event, 0 = censored)",
      "Group (optional)",
      "Covariate columns (optional)",
    ],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
  },
  {
    id: "blandAltman",
    label: "Bland–Altman agreement",
    category: "Agreement",
    description:
      "Mean bias, limits of agreement and confidence intervals for two measurement methods.",
    mode: "two",
    roleLabels: ["Method A", "Method B"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    chainable: { roles: ["a", "b"] },
  },
  {
    id: "deming",
    label: "Deming regression",
    category: "Agreement",
    description:
      "Errors-in-variables regression for two measurement methods, with an adjustable error ratio (lambda = 1 is orthogonal regression).",
    mode: "two",
    roleLabels: ["Method A (reference)", "Method B (test)"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsErrorRatio: true,
    chainable: { roles: ["a", "b"] },
  },
  {
    id: "passingBablok",
    label: "Passing–Bablok regression",
    category: "Agreement",
    description:
      "Robust median pairwise-slope method-comparison regression with rank-based confidence intervals (up to 2000 pairs).",
    mode: "two",
    roleLabels: ["Method A (reference)", "Method B (test)"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    chainable: { roles: ["a", "b"] },
  },
  {
    id: "gofChisq",
    label: "Chi-square goodness-of-fit",
    category: "Contingency",
    description:
      "Compares observed category counts with expected counts or probabilities; expected values are normalized to the observed total.",
    mode: "two",
    roleLabels: ["Observed counts", "Expected (counts or probabilities)"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsExpectedType: true,
  },
  {
    id: "roc",
    label: "ROC curve + AUC",
    category: "Diagnostic",
    description:
      "Empirical ROC curve, AUC with Hanley–McNeil confidence interval and Youden-optimal cutoff.",
    mode: "two",
    roleLabels: ["Values", "Status (1 = case, 0 = control)"],
    supportsCiWidth: true,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
  },
  {
    id: "pca",
    label: "Principal component analysis",
    category: "Multivariate",
    description:
      "PCA of numeric columns with variance explained, loadings and scores (listwise complete rows).",
    mode: "many",
    roleLabels: ["Numeric columns"],
    supportsCiWidth: false,
    supportsWelch: false,
    supportsTails: false,
    supportsMu: false,
    supportsCorrelationMethod: false,
    supportsNlregModel: false,
    supportsPcaScale: true,
  },
];

export function methodById(id: string): MethodDef | undefined {
  // customFit is the execution method for nonlinear regression with a custom
  // equation. It is intentionally absent from the visible METHODS picker, but
  // result labels/sidebar entries should still read "Nonlinear regression".
  const lookup = id === "customFit" ? "nlreg" : id;
  return METHODS.find((method) => method.id === lookup);
}

export interface AnalysisSelection {
  primary: string | null;
  secondary: string | null;
  tertiary?: string | null;
  many: string[];
  time: string | null;
  status: string | null;
  group: string | null;
  /** Subject/block identifier for repeated and mixed-model methods. */
  subject?: string | null;
  /** Optional weights column for linear regression. */
  weights?: string | null;
}

export const EMPTY_SELECTION: AnalysisSelection = {
  primary: null,
  secondary: null,
  tertiary: null,
  many: [],
  time: null,
  status: null,
  group: null,
  subject: null,
  weights: null,
};

export interface AnalysisOptions {
  ciWidth: number;
  welch: boolean;
  tails: number;
  mu: number;
  correlationMethod: "pearson" | "spearman";
  /** Legacy field retained so existing AnalysisOptions snapshots stay valid. */
  nlregModel: LegacyNlregModel;
  /**
   * Additive optional extension for the new nonlinear models. Existing
   * cross-agent code reads `nlregModel`; the request builder prefers this
   * field when present.
   */
  nlregModelExtended?: NlregModel;
  /** "default" keeps each R method's own default adjustment. */
  pAdj?: PAdjSetting;
  /** BY/Hochberg live outside the legacy persisted pAdj union. */
  pAdjExtended?: PAdjExtendedMethod;
  /** When true, request the exact variant (or companion test). */
  exact?: boolean;
  /** ROUT false-discovery-rate target. */
  q?: number;
  /** ANCOVA interaction term. */
  interaction?: boolean;
  /** PCA scaling: covariance (none) or correlation (unit) matrix. */
  pcaScale?: "none" | "unit";
  /** Levene/Brown–Forsythe center. */
  leveneCenter?: "median" | "mean";
  /** Smoothing curve family. */
  smoothingMethod?: "lowess" | "spline";
  /** LOWESS span (0, 1]. */
  smoothingFrac?: number;
  /** Number of evenly spaced fitted points. */
  smoothingPoints?: number;
  /** Runs-test median split; false splits at the mean. */
  runsMedian?: boolean;
  /** Polynomial degree for linear regression (default 1). */
  linregDegree?: LinregDegree;
  /** One-way ANOVA post-hoc family (default keeps the method default). */
  anovaPosthoc?: AnovaPosthocSetting;
  /** Deming regression error ratio lambda = var(error in B)/var(error in A). */
  errorRatio?: number;
  /** Goodness-of-fit expected vector interpretation. */
  expectedType?: "auto" | "counts" | "probabilities";
  /** t-test matrix pairing design (default "all"). */
  ttestMatrixPairMode?: TtestMatrixPairMode;
  /** Explicit t-test matrix pairs; overrides the pairing mode when present. */
  ttestMatrixPairs?: readonly TtestMatrixPair[];
  /**
   * Public alias for `ttestMatrixPairs`, matching the R method's `pairs`
   * parameter. When both are set, `ttestMatrixPairs` wins.
   */
  pairs?: readonly TtestMatrixPair[];
  /** Selected project-level custom equation (nlreg model "custom"). */
  customEquationId?: string;
  /** Snapshot of the equation text so the request is self-contained. */
  customEquation?: string;
  /** Optional starting values for the custom equation's parameters. */
  customStarts?: Record<string, number>;
}

export const DEFAULT_OPTIONS = {
  ciWidth: 95,
  welch: true,
  tails: 2,
  mu: 0,
  correlationMethod: "pearson",
  nlregModel: "fourPL",
  pAdj: "default",
  exact: false,
  q: 0.01,
  interaction: false,
  pcaScale: "none",
  leveneCenter: "median",
  smoothingMethod: "lowess",
  smoothingFrac: 0.5,
  smoothingPoints: 100,
  runsMedian: true,
  linregDegree: 1,
  anovaPosthoc: "default",
  errorRatio: 1,
  expectedType: "auto",
  ttestMatrixPairMode: "all",
} as const satisfies AnalysisOptions;

/** Functions that a custom equation may call, all from base R. */
export const CUSTOM_EQUATION_FUNCTIONS = [
  "exp",
  "log",
  "log10",
  "log2",
  "sqrt",
  "abs",
  "sin",
  "cos",
  "tan",
  "atan",
] as const;

type CustomEquationFunction = (typeof CUSTOM_EQUATION_FUNCTIONS)[number];

const CUSTOM_EQUATION_ARITY: Record<
  CustomEquationFunction,
  { min: number; max: number }
> = {
  exp: { min: 1, max: 1 },
  log: { min: 1, max: 2 },
  log10: { min: 1, max: 1 },
  log2: { min: 1, max: 1 },
  sqrt: { min: 1, max: 1 },
  abs: { min: 1, max: 1 },
  sin: { min: 1, max: 1 },
  cos: { min: 1, max: 1 },
  tan: { min: 1, max: 1 },
  atan: { min: 1, max: 1 },
};

const CUSTOM_EQUATION_RESERVED = new Set([
  "if",
  "else",
  "repeat",
  "while",
  "function",
  "for",
  "in",
  "next",
  "break",
  "TRUE",
  "FALSE",
  "NULL",
  "Inf",
  "NaN",
  "NA",
  "NA_integer_",
  "NA_real_",
  "NA_character_",
  "NA_complex_",
  "T",
  "F",
]);

interface CustomEquationToken {
  kind:
    | "number"
    | "identifier"
    | "operator"
    | "leftParen"
    | "rightParen"
    | "comma"
    | "equals"
    | "string"
    | "invalid";
  text: string;
}

function customEquationError(token: string): Error {
  return new Error(`Invalid equation: disallowed token '${token}'.`);
}

function isIdentifierStart(char: string): boolean {
  return (char >= "A" && char <= "Z") || (char >= "a" && char <= "z") || char === ".";
}

function isIdentifierPart(char: string): boolean {
  return isIdentifierStart(char) || (char >= "0" && char <= "9") || char === "_";
}

function isDigit(char: string): boolean {
  return char >= "0" && char <= "9";
}

/**
 * Tokenize the deliberately small custom-equation grammar. Anything outside
 * numbers, identifiers, + - * / ^, parentheses, and commas is rejected here,
 * which also keeps quotes, backticks, assignment, formulas, and comments out
 * of the parser entirely.
 */
function tokenizeCustomEquation(equation: string): CustomEquationToken[] {
  const tokens: CustomEquationToken[] = [];
  let index = 0;
  while (index < equation.length) {
    const char = equation[index] as string;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === "`" || char === "#") {
      throw customEquationError(char);
    }
    if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < equation.length) {
        if (equation[end] === "\\") {
          end += 2;
          continue;
        }
        if (equation[end] === char) {
          end += 1;
          break;
        }
        end += 1;
      }
      // Keep strings as tokens instead of rejecting during tokenization so
      // an unknown call head (e.g. system) is reported before its quoted
      // argument, matching the R validator.
      tokens.push({ kind: "string", text: equation.slice(index, end) });
      index = end;
      continue;
    }
    if (isDigit(char) || (char === "." && isDigit(equation[index + 1] ?? ""))) {
      const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(
        equation.slice(index),
      );
      const text = match?.[0] ?? char;
      if (!Number.isFinite(Number(text))) {
        throw customEquationError(text);
      }
      tokens.push({ kind: "number", text });
      index += text.length;
      continue;
    }
    if (isIdentifierStart(char)) {
      let end = index + 1;
      while (end < equation.length && isIdentifierPart(equation[end] as string)) {
        end += 1;
      }
      tokens.push({ kind: "identifier", text: equation.slice(index, end) });
      index = end;
      continue;
    }
    if (char === "(" || char === ")") {
      tokens.push({
        kind: char === "(" ? "leftParen" : "rightParen",
        text: char,
      });
      index += 1;
      continue;
    }
    if (char === ",") {
      tokens.push({ kind: "comma", text: char });
      index += 1;
      continue;
    }
    const multi = [
      "<<-",
      "->>",
      ":::",
      "<-",
      "->",
      "::",
      "**",
      "|>",
      "&&",
      "||",
      "==",
      "!=",
      "<=",
      ">=",
      ":=",
    ].find((operator) => equation.startsWith(operator, index));
    if (multi !== undefined) {
      // Defer to the parser so an earlier unknown call head is reported
      // before an invalid token inside its argument list.
      tokens.push({ kind: "invalid", text: multi });
      index += multi.length;
      continue;
    }
    if (char === "=") {
      tokens.push({ kind: "equals", text: char });
      index += 1;
      continue;
    }
    if (char === "+" || char === "-" || char === "*" || char === "/" || char === "^") {
      tokens.push({ kind: "operator", text: char });
      index += 1;
      continue;
    }
    tokens.push({ kind: "invalid", text: char });
    index += 1;
  }
  return tokens;
}

/**
 * Validate a custom equation and return its parameter identifiers in order of
 * first appearance. `x` and `pi` are reserved, as are the whitelisted function
 * names (which are only legal as call heads). This mirrors the R validator so
 * the UI can show starts before invoking the R process.
 */
export function customEquationParameterNames(equation: string): string[] {
  if (equation.trim() === "") {
    throw new Error("Invalid equation: the expression is empty.");
  }
  const tokens = tokenizeCustomEquation(equation);
  const parameters: string[] = [];
  let index = 0;

  const peek = (): CustomEquationToken | undefined => tokens[index];
  const take = (): CustomEquationToken | undefined => {
    const token = tokens[index];
    index += 1;
    return token;
  };
  const unexpected = (token: CustomEquationToken | undefined): never => {
    if (token === undefined) {
      throw new Error("Invalid equation: the expression ends unexpectedly.");
    }
    throw customEquationError(token.text);
  };

  const parseExpression = (): void => {
    parseAdditive();
  };

  const parseAdditive = (): void => {
    parseMultiplicative();
    for (;;) {
      const token = peek();
      if (token?.kind === "operator" && (token.text === "+" || token.text === "-")) {
        take();
        parseMultiplicative();
      } else {
        return;
      }
    }
  };

  const parseMultiplicative = (): void => {
    parseUnary();
    for (;;) {
      const token = peek();
      if (token?.kind === "operator" && (token.text === "*" || token.text === "/")) {
        take();
        parseUnary();
      } else {
        return;
      }
    }
  };

  const parseUnary = (): void => {
    const token = peek();
    if (token?.kind === "operator" && (token.text === "+" || token.text === "-")) {
      take();
      parseUnary();
      return;
    }
    parsePower();
  };

  const parsePower = (): void => {
    parsePrimary();
    const token = peek();
    if (token?.kind === "operator" && token.text === "^") {
      take();
      parseUnary();
    }
  };

  const parsePrimary = (): void => {
    const token = take();
    if (token === undefined) {
      throw new Error("Invalid equation: the expression ends unexpectedly.");
    }
    if (token.kind === "number") {
      return;
    }
    if (token.kind === "leftParen") {
      parseExpression();
      const close = take();
      if (close?.kind !== "rightParen") {
        unexpected(close);
      }
      return;
    }
    if (token.kind !== "identifier") {
      throw customEquationError(token.text);
    }

    const name = token.text;
    if (peek()?.kind === "leftParen") {
      if (!(CUSTOM_EQUATION_FUNCTIONS as readonly string[]).includes(name)) {
        throw customEquationError(name);
      }
      take();
      const arity = CUSTOM_EQUATION_ARITY[name as CustomEquationFunction];
      let count = 0;
      if (peek()?.kind !== "rightParen") {
        for (;;) {
          // Named arguments are outside the grammar. Report the argument
          // name, matching the R validator, before parsing its value.
          if (
            peek()?.kind === "identifier" &&
            tokens[index + 1]?.kind === "equals"
          ) {
            throw customEquationError((take() as CustomEquationToken).text);
          }
          parseExpression();
          count += 1;
          const separator = peek();
          if (separator?.kind !== "comma") {
            break;
          }
          take();
        }
      }
      const close = take();
      if (close?.kind !== "rightParen") {
        unexpected(close);
      }
      if (count < arity.min || count > arity.max) {
        throw new Error(
          arity.min === arity.max
            ? `Invalid equation: '${name}' expects ${arity.min} argument${
                arity.min === 1 ? "" : "s"
              }.`
            : `Invalid equation: '${name}' expects ${arity.min}–${arity.max} arguments.`,
        );
      }
      return;
    }

    if (name === "x" || name === "pi") {
      return;
    }
    if (
      (CUSTOM_EQUATION_FUNCTIONS as readonly string[]).includes(name) ||
      CUSTOM_EQUATION_RESERVED.has(name) ||
      /^\.\./.test(name)
    ) {
      throw customEquationError(name);
    }
    if (!parameters.includes(name)) {
      parameters.push(name);
    }
  };

  parseExpression();
  if (index < tokens.length) {
    unexpected(tokens[index]);
  }
  if (parameters.length === 0) {
    throw new Error(
      "Invalid equation: at least one parameter besides 'x' is required.",
    );
  }
  return parameters;
}

export interface CustomFitParams extends Record<string, unknown> {
  x: number[];
  y: number[];
  equation: string;
  starts?: Record<string, number>;
  ciWidth: number;
}

/**
 * Build a validated customFit request. The R method owns formula construction;
 * this helper only mirrors its grammar for UI validation and request building.
 */
export function buildCustomFitParams(
  x: readonly number[],
  y: readonly number[],
  equation: string,
  starts: Readonly<Record<string, number>> = {},
  ciWidth = 95,
): CustomFitParams {
  const parameterNames = customEquationParameterNames(equation);
  if (x.length !== y.length) {
    throw new Error("X and Y must contain the same number of values.");
  }
  if (x.length < 3) {
    throw new Error("A custom fit requires at least 3 complete observations.");
  }
  if (
    x.some((value) => !Number.isFinite(value)) ||
    y.some((value) => !Number.isFinite(value))
  ) {
    throw new Error("X and Y must contain only finite numeric values.");
  }
  if (new Set(x).size < 2) {
    throw new Error("X must contain at least 2 distinct values.");
  }
  if (!(ciWidth > 0 && ciWidth < 100)) {
    throw new Error("The confidence level must be greater than 0 and less than 100.");
  }

  const cleanStarts: Record<string, number> = {};
  for (const [name, value] of Object.entries(starts)) {
    if (!parameterNames.includes(name)) {
      throw new Error(
        `Unknown start parameter '${name}' (expected: ${parameterNames.join(", ")}).`,
      );
    }
    if (!Number.isFinite(value)) {
      throw new Error(`Start for '${name}' must be one finite number.`);
    }
    cleanStarts[name] = value;
  }

  return {
    x: [...x],
    y: [...y],
    equation,
    ...(Object.keys(cleanStarts).length > 0 ? { starts: cleanStarts } : {}),
    ciWidth,
  };
}

function resolveCustomEquation(
  options: AnalysisOptions,
  equations: readonly EquationDef[] | undefined,
): string {
  // The source snapshot is authoritative for an existing analysis: editing a
  // library entry must not silently rewrite an old result on refresh. Fall
  // back to the selected project equation for newly authored requests where
  // no snapshot exists.
  if (
    typeof options.customEquation === "string" &&
    options.customEquation.trim() !== ""
  ) {
    return options.customEquation;
  }
  const selected = equations?.find(
    (def) => def.id === options.customEquationId,
  );
  if (selected !== undefined) {
    return selected.equation;
  }
  throw new Error(
    "Choose a project equation, or create one with the Equations button.",
  );
}
/** Effective adjustment, including the extended BY/Hochberg methods. */
export function pAdjValue(options: AnalysisOptions): PAdjMethod | "default" {
  return options.pAdjExtended ?? options.pAdj ?? "default";
}

export type AnalysisRequestMethod = MethodId | "customFit";

/** A column whose null/non-finite cells were compacted out of a request. */
export interface DroppedValueSummary {
  columnTitle: string;
  droppedCount: number;
  reason: "null/non-finite";
}

export interface AnalysisRequest {
  method: AnalysisRequestMethod;
  params: Record<string, unknown>;
  warnings: string[];
  /** Per-column values dropped while compacting numeric request arrays. */
  dropped: DroppedValueSummary[];
}

/** A numeric vector stored inside a Results sheet's output. */
export interface ResultArrayField {
  /** Dot/bracket path from the output root, e.g. `residuals`. */
  path: string;
  /** Human-readable path shown in role pickers. */
  label: string;
  /** Values in output order; null marks an R NA. */
  values: (number | null)[];
}

export type ChainableMethodId =
  | "describe"
  | "normality"
  | "ttestOne"
  | "wilcoxonOne"
  | "signTest"
  | "grubbs"
  | "runsTest"
  | "ttestUnpaired"
  | "ttestPaired"
  | "wilcoxonRankSum"
  | "wilcoxonSigned"
  | "correlate"
  | "blandAltman"
  | "deming"
  | "passingBablok"
  | "partialCorr";

/** True when a method declares Results-sheet chaining roles. */
export function isChainableMethod(id: string): id is ChainableMethodId {
  return methodById(id)?.chainable !== undefined;
}

/** Declared chaining roles for a method, in picker/parameter order. */
export function chainableRoles(id: string): ChainRole[] {
  return methodById(id)?.chainable?.roles ?? [];
}

export interface ChainedAnalysisSelection {
  /** `ResultArrayField.path` for the first declared role. */
  primary: string | null;
  /** `ResultArrayField.path` for the second declared role, if any. */
  secondary?: string | null;
  /** `ResultArrayField.path` for the third declared role (partialCorr). */
  tertiary?: string | null;
  /**
   * Optional explicit role-to-path mapping. When present it takes precedence
   * over the positional slots; this keeps the persisted/simple picker shape
   * compatible while allowing callers to address roles by name.
   */
  roles?: Partial<Record<ChainRole, string | null>>;
  /** Direct role-path aliases; `a`/`b` etc. take precedence when supplied. */
  values?: string | null;
  a?: string | null;
  b?: string | null;
  x?: string | null;
  y?: string | null;
  z?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numericArray(value: unknown[]): (number | null)[] | null {
  let hasNumber = false;
  const out: (number | null)[] = [];
  for (const entry of value) {
    if (entry === null) {
      out.push(null);
      continue;
    }
    if (typeof entry !== "number" || !Number.isFinite(entry)) {
      return null;
    }
    hasNumber = true;
    out.push(entry);
  }
  return hasNumber ? out : null;
}

/**
 * Find numeric arrays in a Results payload so they can be chained into a
 * follow-up analysis. Walks nested records/arrays (e.g. survival curves and
 * the diagnostics object) but never treats arrays of records as numeric.
 */
export function numericArrayFields(output: unknown): ResultArrayField[] {
  const fields: ResultArrayField[] = [];
  const seen = new Set<string>();

  const walk = (value: unknown, path: string, depth: number) => {
    if (depth > 4) {
      return;
    }
    if (Array.isArray(value)) {
      const numeric = numericArray(value);
      if (numeric !== null) {
        if (path !== "" && !seen.has(path)) {
          seen.add(path);
          fields.push({ path, label: path, values: numeric });
        }
        return;
      }
      value.forEach((entry, index) => {
        if (Array.isArray(entry) || isRecord(entry)) {
          walk(entry, `${path}[${index}]`, depth + 1);
        }
      });
      return;
    }
    if (isRecord(value)) {
      for (const [key, entry] of Object.entries(value)) {
        const childPath = path === "" ? key : `${path}.${key}`;
        walk(entry, childPath, depth + 1);
      }
    }
  };

  walk(output, "", 0);
  return fields;
}

export function resultFieldByPath(
  fields: ResultArrayField[],
  path: string | null,
): ResultArrayField | undefined {
  if (path === null) {
    return undefined;
  }
  return fields.find((field) => field.path === path);
}

function finiteFieldValues(field: ResultArrayField): number[] {
  const values: number[] = [];
  for (const value of field.values) {
    if (value !== null && Number.isFinite(value)) {
      values.push(value);
    }
  }
  return values;
}

/** Complete pairs from two result arrays, preserving their output order. */
export function pairedFieldValues(
  first: ResultArrayField,
  second: ResultArrayField,
): { x: number[]; y: number[]; excluded: number } {
  const x: number[] = [];
  const y: number[] = [];
  const length = Math.min(first.values.length, second.values.length);
  let excluded = Math.abs(first.values.length - second.values.length);
  for (let index = 0; index < length; index += 1) {
    const a = first.values[index];
    const b = second.values[index];
    if (
      a !== null &&
      b !== null &&
      Number.isFinite(a) &&
      Number.isFinite(b)
    ) {
      x.push(a);
      y.push(b);
    } else {
      excluded += 1;
    }
  }
  return { x, y, excluded };
}

/**
 * Build a request for a Results-sheet source. Only methods whose R inputs are
 * plain numeric vectors can be chained; no new R methods are required.
 */
function chainedRolePath(
  selection: ChainedAnalysisSelection,
  role: ChainRole,
  index: number,
): string | null {
  const explicit = selection.roles?.[role];
  if (explicit !== undefined) {
    return explicit;
  }
  const direct = selection[role];
  if (direct !== undefined) {
    return direct;
  }
  const positional = [
    selection.primary,
    selection.secondary ?? null,
    selection.tertiary ?? null,
  ];
  return positional[index] ?? null;
}

/** Complete rows across two or more result arrays, in output order. */
function completeFieldColumns(
  selected: ResultArrayField[],
): { columns: number[][]; excluded: number } {
  const length = Math.min(...selected.map((field) => field.values.length));
  let excluded = selected.reduce(
    (sum, field) => sum + Math.max(0, field.values.length - length),
    0,
  );
  const columns = selected.map(() => [] as number[]);
  for (let index = 0; index < length; index += 1) {
    let complete = true;
    for (const field of selected) {
      const value = field.values[index];
      if (value === null || !Number.isFinite(value)) {
        complete = false;
        break;
      }
    }
    if (!complete) {
      excluded += 1;
      continue;
    }
    selected.forEach((field, columnIndex) => {
      columns[columnIndex].push(field.values[index] as number);
    });
  }
  return { columns, excluded };
}

function missingValueWarning(excluded: number): string[] {
  return excluded > 0
    ? [`${excluded} missing value${excluded === 1 ? "" : "s"} excluded.`]
    : [];
}

function missingWarning(excluded: number): string[] {
  return excluded > 0
    ? [
        `${excluded} row${excluded === 1 ? "" : "s"} with missing values excluded.`,
      ]
    : [];
}

/**
 * Build a request for a Results-sheet source. The method's declared
 * `chainable.roles` determine both how many arrays are required and the R
 * parameter names, so one-array, paired, and three-array methods share the
 * same picker/request path.
 */
export function buildChainedAnalysisRequest(
  def: MethodDef,
  source: SheetResults,
  selection: ChainedAnalysisSelection,
  options: AnalysisOptions,
): AnalysisRequest {
  const roles = def.chainable?.roles;
  if (roles === undefined || !isChainableMethod(def.id)) {
    throw new Error(`${def.label} cannot be run from a Results sheet.`);
  }
  const fields = numericArrayFields(source.output);
  const selected: ResultArrayField[] = [];
  const paths: string[] = [];
  for (const [index, role] of roles.entries()) {
    const path = chainedRolePath(selection, role, index);
    const field = resultFieldByPath(fields, path);
    if (field === undefined) {
      throw new Error(
        roles.length === 1
          ? "Choose a numeric result array."
          : `Choose a numeric result array for ${def.roleLabels[index] ?? role}.`,
      );
    }
    if (paths.includes(field.path)) {
      throw new Error("Choose a different result array for each role.");
    }
    paths.push(field.path);
    selected.push(field);
  }

  const warnings: string[] = [];
  const dropped: DroppedValueSummary[] = [];
  for (const field of selected) {
    const droppedCount = field.values.filter(
      (value) =>
        value === null ||
        (typeof value === "number" && !Number.isFinite(value)),
    ).length;
    if (droppedCount > 0) {
      dropped.push({
        columnTitle: field.label,
        droppedCount,
        reason: "null/non-finite",
      });
    }
  }

  if (roles.length === 1) {
    const primary = selected[0];
    const values = finiteFieldValues(primary);
    warnings.push(...missingValueWarning(primary.values.length - values.length));
    if (values.length === 0) {
      throw new Error("The selected result array has no numeric values.");
    }
    switch (def.id) {
      case "normality": {
        if (values.length < 3) {
          throw new Error(
            "Shapiro-Wilk requires at least 3 non-missing values.",
          );
        }
        if (values.length > 5000) {
          throw new Error(
            "Shapiro-Wilk supports at most 5000 non-missing values.",
          );
        }
        return { method: def.id, params: { values }, warnings, dropped };
      }
      case "ttestOne": {
        if (values.length < 2) {
          throw new Error(
            "A one-sample t-test requires at least 2 non-missing values.",
          );
        }
        const mean =
          values.reduce((sum, value) => sum + value, 0) / values.length;
        const variance =
          values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
          (values.length - 1);
        if (!(variance > 0) || !Number.isFinite(variance)) {
          throw new Error("The selected result array has zero variance.");
        }
        return {
          method: def.id,
          params: {
            values,
            mu: options.mu,
            tails: options.tails,
            ciWidth: options.ciWidth,
            ...exactOption(options),
          },
          warnings,
          dropped,
        };
      }
      case "wilcoxonOne":
        return {
          method: def.id,
          params: {
            values,
            mu: options.mu,
            tails: options.tails,
            ...exactOption(options),
          },
          warnings,
          dropped,
        };
      case "signTest":
        return {
          method: def.id,
          params: { values, mu: options.mu },
          warnings,
          dropped,
        };
      case "grubbs":
        if (values.length < 3) {
          throw new Error(
            "The Grubbs test requires at least 3 non-missing values.",
          );
        }
        return { method: def.id, params: { values }, warnings, dropped };
      case "describe":
        return {
          method: def.id,
          params: { values, ciWidth: options.ciWidth },
          warnings,
          dropped,
        };
      case "runsTest":
        if (values.length < 3) {
          throw new Error(
            "The runs test requires at least 3 non-missing values.",
          );
        }
        return {
          method: def.id,
          params: { values, median: options.runsMedian !== false },
          warnings,
          dropped,
        };
      default:
        throw new Error(`${def.label} cannot be run from a Results sheet.`);
    }
  }

  if (roles.length === 3) {
    const { columns, excluded } = completeFieldColumns(selected);
    warnings.push(...missingWarning(excluded));
    const [x, y, z] = columns;
    if (x.length < 4) {
      throw new Error(
        "Partial correlation requires at least 4 complete observations.",
      );
    }
    if (new Set(z).size < 2) {
      throw new Error(
        "The control array must contain at least 2 distinct values.",
      );
    }
    return {
      method: def.id,
      params: { x, y, z },
      warnings,
      dropped,
    };
  }

  // Independent-group tests must not discard a valid value in one array just
  // because the same-index value in the other array is missing. Paired
  // methods, in contrast, use complete pairs only.
  const independent =
    def.id === "ttestUnpaired" || def.id === "wilcoxonRankSum";
  let columns: number[][];
  if (independent) {
    const excluded = selected.reduce(
      (sum, field) => sum + field.values.length - finiteFieldValues(field).length,
      0,
    );
    warnings.push(...missingValueWarning(excluded));
    columns = selected.map((field) => finiteFieldValues(field));
  } else {
    const complete = completeFieldColumns(selected);
    warnings.push(...missingWarning(complete.excluded));
    columns = complete.columns;
  }

  const [a, b] = columns;
  switch (def.id) {
    case "ttestUnpaired":
      if (a.length < 2 || b.length < 2) {
        throw new Error(
          "An unpaired t-test requires at least 2 values per group.",
        );
      }
      return {
        method: def.id,
        params: {
          a,
          b,
          welch: options.welch,
          tails: options.tails,
          ciWidth: options.ciWidth,
          ...exactOption(options),
        },
        warnings,
        dropped,
      };
    case "ttestPaired":
      if (a.length < 2) {
        throw new Error(
          "A paired t-test requires at least 2 complete pairs.",
        );
      }
      return {
        method: def.id,
        params: {
          a,
          b,
          tails: options.tails,
          ciWidth: options.ciWidth,
          ...exactOption(options),
        },
        warnings,
        dropped,
      };
    case "wilcoxonRankSum":
      if (a.length < 1 || b.length < 1) {
        throw new Error(
          "The rank-sum test requires at least 1 value per group.",
        );
      }
      return {
        method: def.id,
        params: {
          a,
          b,
          tails: options.tails,
          ciWidth: options.ciWidth,
          ...exactOption(options),
        },
        warnings,
        dropped,
      };
    case "wilcoxonSigned":
      if (a.length < 1) {
        throw new Error(
          "The signed-rank test requires at least 1 complete pair.",
        );
      }
      return {
        method: def.id,
        params: {
          a,
          b,
          tails: options.tails,
          ciWidth: options.ciWidth,
          ...exactOption(options),
        },
        warnings,
        dropped,
      };
    case "correlate":
      if (a.length < 3) {
        throw new Error("Correlation requires at least 3 complete pairs.");
      }
      return {
        method: def.id,
        params: { a, b, method: options.correlationMethod },
        warnings,
        dropped,
      };
    case "blandAltman":
      if (a.length < 2) {
        throw new Error(
          "Bland–Altman analysis requires at least 2 complete pairs.",
        );
      }
      return {
        method: def.id,
        params: { a, b, ciWidth: options.ciWidth },
        warnings,
        dropped,
      };
    case "deming": {
      if (a.length < 3) {
        throw new Error(
          "Deming regression requires at least 3 complete pairs.",
        );
      }
      const errorRatio = options.errorRatio ?? 1;
      if (!(errorRatio > 0) || !Number.isFinite(errorRatio)) {
        throw new Error("The Deming error ratio must be greater than 0.");
      }
      return {
        method: def.id,
        params: { a, b, errorRatio, ciWidth: options.ciWidth },
        warnings,
        dropped,
      };
    }
    case "passingBablok":
      if (a.length < 3) {
        throw new Error(
          "Passing–Bablok regression requires at least 3 complete pairs.",
        );
      }
      if (a.length > 2000) {
        throw new Error(
          "Passing–Bablok regression is limited to 2000 complete pairs because its pairwise slope set grows quadratically.",
        );
      }
      return {
        method: def.id,
        params: { a, b, ciWidth: options.ciWidth },
        warnings,
        dropped,
      };
    default:
      throw new Error(`${def.label} cannot be run from a Results sheet.`);
  }
}

function requireColumn(
  table: SheetData,
  columnId: string | null,
  role: string,
): Column {
  const column = findColumn(table, columnId);
  if (column === undefined) {
    throw new Error(`Choose a column for ${role}.`);
  }
  return column;
}

function requireNumbers(column: Column, role: string): number[] {
  const values = numericValues(column);
  if (values.length === 0) {
    throw new Error(`“${column.title}” has no numeric values for ${role}.`);
  }
  return values;
}

function pairedNumbers(
  first: Column,
  second: Column,
  role: string,
): { a: number[]; b: number[] } {
  const a: number[] = [];
  const b: number[] = [];
  const length = Math.min(first.values.length, second.values.length);
  for (let index = 0; index < length; index += 1) {
    const av = first.values[index];
    const bv = second.values[index];
    if (
      typeof av === "number" &&
      Number.isFinite(av) &&
      typeof bv === "number" &&
      Number.isFinite(bv)
    ) {
      a.push(av);
      b.push(bv);
    }
  }
  if (a.length === 0) {
    throw new Error(`No complete numeric pairs for ${role}.`);
  }
  return { a, b };
}

/**
 * Complete X/Y rows with an aligned weights column. R validates that the
 * weights vector has the same length as the x/y vectors it receives and that
 * every weight is finite and strictly positive, so validate the same rows
 * here before sending the request.
 */
function weightedPairedNumbers(
  first: Column,
  second: Column,
  weight: Column,
  role: string,
): { x: number[]; y: number[]; weights: number[] } {
  const x: number[] = [];
  const y: number[] = [];
  const weights: number[] = [];
  const length = Math.min(first.values.length, second.values.length);
  for (let index = 0; index < length; index += 1) {
    const firstValue = first.values[index];
    const secondValue = second.values[index];
    if (
      typeof firstValue !== "number" ||
      !Number.isFinite(firstValue) ||
      typeof secondValue !== "number" ||
      !Number.isFinite(secondValue)
    ) {
      continue;
    }
    const weightValue = weight.values[index];
    if (
      typeof weightValue !== "number" ||
      !Number.isFinite(weightValue) ||
      weightValue <= 0
    ) {
      throw new Error(
        `“${weight.title}” must contain a finite, positive weight for every complete ${role} row.`,
      );
    }
    x.push(firstValue);
    y.push(secondValue);
    weights.push(weightValue);
  }
  if (x.length === 0) {
    throw new Error(`No complete numeric pairs for ${role}.`);
  }
  return { x, y, weights };
}

function exclusionWarning(column: Column): string | null {
  const nonEmpty = column.values.filter(
    (value) => value !== null && value !== undefined,
  ).length;
  const numeric = numericValues(column).length;
  if (numeric < nonEmpty) {
    const excluded = nonEmpty - numeric;
    return `“${column.title}”: ${excluded} non-numeric value${
      excluded === 1 ? "" : "s"
    } excluded.`;
  }
  return null;
}

/**
 * Count cells that numeric compaction removes because they are null or
 * non-finite. Text cells are reported separately by `exclusionWarning`, so
 * they are deliberately not counted here.
 */
function droppedValueCount(column: Column): number {
  let count = 0;
  for (const value of column.values) {
    if (value === null || value === undefined) {
      count += 1;
    } else if (typeof value === "number" && !Number.isFinite(value)) {
      count += 1;
    }
  }
  return count;
}

/**
 * The subset of dropped cells that `exclusionWarning` does not already
 * report: null/undefined. NaN and infinities are non-empty non-numeric cells
 * and are surfaced by the existing non-numeric warning, so counting them
 * again here would emit duplicate warnings.
 */
function silentDroppedValueCount(column: Column): number {
  let count = 0;
  for (const value of column.values) {
    if (value === null || value === undefined) {
      count += 1;
    }
  }
  return count;
}

/**
 * Attach request-time warnings to an R result payload so the exclusion is
 * visible on the Results sheet (and survives save/reload), not only in the
 * transient "analysis created" toast.
 */
export function attachRequestWarnings(
  output: unknown,
  warnings: readonly string[],
): unknown {
  if (warnings.length === 0) {
    return output;
  }
  if (typeof output !== "object" || output === null || Array.isArray(output)) {
    return output;
  }
  const record = output as Record<string, unknown>;
  const existing = Array.isArray(record.warnings)
    ? record.warnings.filter((entry): entry is string => typeof entry === "string")
    : [];
  return { ...record, warnings: [...existing, ...warnings] };
}

function groupValue(value: Cell): number | string {
  return value === null ? "" : value;
}

/** Label cells become strings so R's character-vector contract accepts them. */
function labelValue(value: Cell | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : null;
  }
  return value;
}

function rawNumberValue(value: Cell | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function alignedNumbers(column: Column, length: number): (number | null)[] {
  return Array.from({ length }, (_, index) =>
    rawNumberValue(column.values[index]),
  );
}

function alignedLabels(column: Column, length: number): (string | null)[] {
  return Array.from({ length }, (_, index) =>
    labelValue(column.values[index]),
  );
}

function selectedColumns(table: SheetData, ids: string[]): Column[] {
  return ids
    .map((id) => findColumn(table, id))
    .filter((column): column is Column => column !== undefined);
}

/**
 * Condition words that may appear on either side of a gene/block name in a
 * t-test matrix design (e.g. `IL6_Control`, `Treated_IL6`,
 * `IL6_Control_dCt`). They are removed to form the pairing key.
 */
const PAIR_CONDITION_TOKENS = new Set([
  "control",
  "ctrl",
  "treated",
  "treatment",
  "treat",
  "trt",
  "untreated",
  "vehicle",
  "veh",
  "placebo",
  "saline",
  "dmso",
  "mock",
  "drug",
  "compound",
  "wt",
  "wildtype",
  "mutant",
  "mut",
  "ko",
  "knockout",
  "ki",
  "knockin",
  "naive",
  "transfected",
  "untransfected",
  "before",
  "after",
  "baseline",
  "pre",
  "post",
  "case",
  "normal",
  "tumor",
  "tumour",
  "disease",
  "healthy",
  "infected",
  "uninfected",
  "stimulated",
  "unstimulated",
  "activated",
  "resting",
  "test",
  "reference",
  "ref",
  "experimental",
  "experiment",
  "sham",
  "ipsilateral",
  "contralateral",
  "left",
  "right",
]);

/**
 * Condition words that can also be a block name (WT, mutant, KO). In the
 * all-condition-name fallback, prefer stripping a treatment/control affix so
 * `WT_Control` and `WT_Treated` still share the block key `wt`.
 */
const PAIR_BLOCK_CONDITION_TOKENS = new Set([
  "wt",
  "wildtype",
  "mutant",
  "mut",
  "ko",
  "knockout",
  "ki",
  "knockin",
]);

function pairNameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token !== "");
}

/**
 * Pairing key for "pair by name suffix": drop condition words wherever they
 * appear, leaving the shared gene/block name (and any measurement suffix).
 * Names made only of condition words keep a block candidate by stripping a
 * treatment/control affix (e.g. `WT_Control` and `WT_Treated` both key `wt`).
 */
export function ttestMatrixPairKey(name: string): string {
  const tokens = pairNameTokens(name);
  if (tokens.length === 0) {
    return "";
  }
  const kept = tokens.filter((token) => !PAIR_CONDITION_TOKENS.has(token));
  if (kept.length > 0) {
    return kept.join("_");
  }
  if (tokens.length > 1) {
    const first = tokens[0];
    const last = tokens[tokens.length - 1];
    const firstIsAffix =
      PAIR_CONDITION_TOKENS.has(first) &&
      !PAIR_BLOCK_CONDITION_TOKENS.has(first);
    const lastIsAffix =
      PAIR_CONDITION_TOKENS.has(last) &&
      !PAIR_BLOCK_CONDITION_TOKENS.has(last);
    if (lastIsAffix && !firstIsAffix) {
      return tokens.slice(0, -1).join("_");
    }
    if (firstIsAffix && !lastIsAffix) {
      return tokens.slice(1).join("_");
    }
    // Both or neither token is a treatment/control affix; prefer the suffix
    // as the condition so `WT_Mutant` pairs with other `WT_*` columns.
    return tokens.slice(0, -1).join("_");
  }
  return tokens[0];
}

/**
 * Build the requested t-test matrix design. "all" is the historical
 * all-pairs family; "consecutive" pairs columns in selection order; "suffix"
 * pairs columns that share a gene/block name after removing condition words.
 */
export function ttestMatrixPairsFor(
  columns: readonly { name: string }[],
  mode: TtestMatrixPairMode,
): TtestMatrixPair[] {
  const pairs: TtestMatrixPair[] = [];
  if (mode === "consecutive") {
    for (let index = 0; index + 1 < columns.length; index += 2) {
      pairs.push([columns[index].name, columns[index + 1].name]);
    }
    return pairs;
  }
  if (mode === "suffix") {
    const groups = new Map<string, string[]>();
    for (const column of columns) {
      const key = ttestMatrixPairKey(column.name);
      if (key === "") {
        continue;
      }
      const names = groups.get(key) ?? [];
      names.push(column.name);
      groups.set(key, names);
    }
    for (const names of groups.values()) {
      for (let i = 0; i < names.length; i += 1) {
        for (let j = i + 1; j < names.length; j += 1) {
          pairs.push([names[i], names[j]]);
        }
      }
    }
    return pairs;
  }
  for (let i = 0; i < columns.length; i += 1) {
    for (let j = i + 1; j < columns.length; j += 1) {
      pairs.push([columns[i].name, columns[j].name]);
    }
  }
  return pairs;
}

/** Number of comparisons the selected pairing mode will send to R. */
export function ttestMatrixFamilySize(
  columns: readonly { name: string }[],
  mode: TtestMatrixPairMode,
): number {
  if (mode === "all") {
    return (columns.length * (columns.length - 1)) / 2;
  }
  return ttestMatrixPairsFor(columns, mode).length;
}

/** Only send non-default options so the R method contracts stay unchanged. */
function exactOption(options: AnalysisOptions): Record<string, unknown> {
  return options.exact === true ? { exact: true } : {};
}

function pAdjOption(
  options: AnalysisOptions,
  def: MethodDef,
): Record<string, unknown> {
  const pAdj = pAdjValue(options);
  if (pAdj === "default") {
    return {};
  }
  // Keep method-specific choices valid when the dialog preserves options
  // across a method switch (e.g. Tukey is not a t-test-matrix adjustment).
  if (def.pAdjMethods !== undefined && !def.pAdjMethods.includes(pAdj)) {
    return {};
  }
  return { pAdj };
}

function linregDegreeOption(
  options: AnalysisOptions,
): Record<string, unknown> {
  const degree = options.linregDegree ?? 1;
  return degree !== 1 ? { degree } : {};
}

function anovaPosthocOption(
  options: AnalysisOptions,
): Record<string, unknown> {
  const posthoc = options.anovaPosthoc;
  return posthoc !== undefined && posthoc !== "default" ? { posthoc } : {};
}

function qOption(options: AnalysisOptions): Record<string, unknown> {
  return typeof options.q === "number" && Number.isFinite(options.q)
    ? { q: options.q }
    : {};
}

function completeRows(columns: (number | string | null)[][]): number {
  if (columns.length === 0) {
    return 0;
  }
  let complete = 0;
  for (let index = 0; index < columns[0].length; index += 1) {
    if (
      columns.every((column) => {
        const value = column[index];
        return value !== null && value !== "";
      })
    ) {
      complete += 1;
    }
  }
  return complete;
}

function alignedAnovaInputs(
  yColumn: Column,
  aColumn: Column,
  bColumn: Column,
): {
  values: (number | null)[];
  factorA: (string | null)[];
  factorB: (string | null)[];
  excluded: number;
} {
  const length = Math.max(
    yColumn.values.length,
    aColumn.values.length,
    bColumn.values.length,
  );
  const values: (number | null)[] = [];
  const factorA: (string | null)[] = [];
  const factorB: (string | null)[] = [];
  let complete = 0;
  for (let index = 0; index < length; index += 1) {
    const rawY = yColumn.values[index];
    const value =
      typeof rawY === "number" && Number.isFinite(rawY) ? rawY : null;
    const a = labelValue(aColumn.values[index]);
    const b = labelValue(bColumn.values[index]);
    values.push(value);
    factorA.push(a);
    factorB.push(b);
    if (value !== null && a !== null && a !== "" && b !== null && b !== "") {
      complete += 1;
    }
  }
  if (complete === 0) {
    throw new Error("No complete rows for two-way ANOVA.");
  }
  return { values, factorA, factorB, excluded: length - complete };
}

function contingencyMatrix(
  rowColumn: Column,
  columnColumn: Column,
): { matrix: number[][]; excluded: number } {
  const length = Math.max(rowColumn.values.length, columnColumn.values.length);
  const rowLevels = new Set<string>();
  const columnLevels = new Set<string>();
  const pairs: [string, string][] = [];
  let excluded = 0;
  for (let index = 0; index < length; index += 1) {
    const row = labelValue(rowColumn.values[index]);
    const column = labelValue(columnColumn.values[index]);
    if (row === null || row === "" || column === null || column === "") {
      excluded += 1;
      continue;
    }
    rowLevels.add(row);
    columnLevels.add(column);
    pairs.push([row, column]);
  }
  if (rowLevels.size < 2 || columnLevels.size < 2) {
    throw new Error(
      "Contingency table requires at least 2 categories in each label column.",
    );
  }
  const rows = Array.from(rowLevels).sort();
  const columns = Array.from(columnLevels).sort();
  const rowIndex = new Map(rows.map((value, index) => [value, index]));
  const columnIndex = new Map(columns.map((value, index) => [value, index]));
  const matrix = rows.map(() => columns.map(() => 0));
  for (const [row, column] of pairs) {
    const r = rowIndex.get(row);
    const c = columnIndex.get(column);
    if (r !== undefined && c !== undefined) {
      matrix[r][c] += 1;
    }
  }
  return { matrix, excluded };
}

/**
 * The persisted v1 source-snapshot schema predates weighted/polynomial
 * regression, ANOVA post-hoc selection, and BY/Hochberg adjustments. Keep
 * those additive values in an opaque, versioned marker in the unused `group`
 * selection slot for the affected methods so refresh/save-load can rebuild
 * the request without widening the persisted schema. Ordinary analyses
 * continue to use the existing source-inference path.
 */
const SOURCE_STATE_PREFIX = "darkn-source-state-v1:";

interface AnalysisSourceState {
  weights?: string;
  linregDegree?: LinregDegree;
  anovaPosthoc?: AnovaPosthoc;
  pAdjExtended?: PAdjExtendedMethod;
  errorRatio?: number;
  expectedType?: "auto" | "counts" | "probabilities";
  ttestMatrixPairMode?: TtestMatrixPairMode;
  ttestMatrixPairs?: TtestMatrixPair[];
}

function sourceStateFor(
  def: MethodDef,
  selection: AnalysisSelection,
  options: AnalysisOptions,
): AnalysisSourceState | null {
  const state: AnalysisSourceState = {};
  if (def.supportsWeights && selection.weights) {
    state.weights = selection.weights;
  }
  if (
    def.supportsLinregDegree &&
    options.linregDegree !== undefined &&
    options.linregDegree !== 1
  ) {
    state.linregDegree = options.linregDegree;
  }
  if (
    def.supportsPosthoc &&
    options.anovaPosthoc !== undefined &&
    options.anovaPosthoc !== "default"
  ) {
    state.anovaPosthoc = options.anovaPosthoc;
  }
  if (
    options.pAdjExtended !== undefined &&
    (def.pAdjMethods ?? []).includes(options.pAdjExtended)
  ) {
    state.pAdjExtended = options.pAdjExtended;
  }
  if (
    def.supportsErrorRatio &&
    options.errorRatio !== undefined &&
    options.errorRatio !== 1
  ) {
    state.errorRatio = options.errorRatio;
  }
  if (
    def.supportsExpectedType &&
    options.expectedType !== undefined &&
    options.expectedType !== "auto"
  ) {
    state.expectedType = options.expectedType;
  }
  if (
    def.id === "ttestMatrix" &&
    options.ttestMatrixPairMode !== undefined &&
    options.ttestMatrixPairMode !== "all"
  ) {
    state.ttestMatrixPairMode = options.ttestMatrixPairMode;
  }
  const explicitPairs = options.ttestMatrixPairs ?? options.pairs;
  if (
    def.id === "ttestMatrix" &&
    explicitPairs !== undefined &&
    explicitPairs.length > 0
  ) {
    state.ttestMatrixPairs = explicitPairs.map(([a, b]) => [a, b]);
  }
  return Object.keys(state).length > 0 ? state : null;
}

function parseSourceState(value: string): AnalysisSourceState | null {
  if (!value.startsWith(SOURCE_STATE_PREFIX)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(value.slice(SOURCE_STATE_PREFIX.length));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    const state: AnalysisSourceState = {};
    if (typeof record.weights === "string" && record.weights !== "") {
      state.weights = record.weights;
    }
    if (
      record.linregDegree === 1 ||
      record.linregDegree === 2 ||
      record.linregDegree === 3 ||
      record.linregDegree === 4
    ) {
      state.linregDegree = record.linregDegree;
    }
    if (
      record.anovaPosthoc === "tukey" ||
      record.anovaPosthoc === "dunnett" ||
      record.anovaPosthoc === "none"
    ) {
      state.anovaPosthoc = record.anovaPosthoc;
    }
    if (
      record.pAdjExtended === "by" ||
      record.pAdjExtended === "hochberg"
    ) {
      state.pAdjExtended = record.pAdjExtended;
    }
    if (
      typeof record.errorRatio === "number" &&
      Number.isFinite(record.errorRatio) &&
      record.errorRatio > 0
    ) {
      state.errorRatio = record.errorRatio;
    }
    if (
      record.expectedType === "auto" ||
      record.expectedType === "counts" ||
      record.expectedType === "probabilities"
    ) {
      state.expectedType = record.expectedType;
    }
    if (
      record.ttestMatrixPairMode === "all" ||
      record.ttestMatrixPairMode === "consecutive" ||
      record.ttestMatrixPairMode === "suffix"
    ) {
      state.ttestMatrixPairMode = record.ttestMatrixPairMode;
    }
    if (Array.isArray(record.ttestMatrixPairs)) {
      const pairs: TtestMatrixPair[] = [];
      for (const entry of record.ttestMatrixPairs) {
        if (
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === "string" &&
          typeof entry[1] === "string"
        ) {
          pairs.push([entry[0], entry[1]]);
        }
      }
      if (pairs.length > 0) {
        state.ttestMatrixPairs = pairs;
      }
    }
    return Object.keys(state).length > 0 ? state : null;
  } catch {
    return null;
  }
}

/**
 * Build the persisted source binding for options that the v1 snapshot schema
 * cannot represent directly. Returns null for ordinary analyses so the
 * existing inference path stays unchanged.
 */
export function analysisSourceFor(
  def: MethodDef,
  selection: AnalysisSelection,
  options: AnalysisOptions,
): AnalysisSourceSnapshot | null {
  const state = sourceStateFor(def, selection, options);
  const isCustomFit =
    def.id === "nlreg" &&
    (options.nlregModelExtended ?? options.nlregModel) === "custom";
  if (state === null && !isCustomFit) {
    return null;
  }
  const selectionSnapshot: AnalysisSelectionSnapshot = {
    primary: selection.primary,
    secondary: selection.secondary,
    tertiary: selection.tertiary ?? null,
    many: [...selection.many],
    time: selection.time,
    status: selection.status,
    group:
      state === null
        ? selection.group
        : `${SOURCE_STATE_PREFIX}${JSON.stringify(state)}`,
    subject: selection.subject ?? null,
  };
  // The persisted snapshot union predates twoSiteBinding and
  // allostericSigmoid. Keep writing the runtime model id; readers validate
  // it through refresh.ts rather than relying on the old type union.
  const optionsSnapshot = {
    ciWidth: options.ciWidth,
    welch: options.welch,
    tails: options.tails,
    mu: options.mu,
    correlationMethod: options.correlationMethod,
    nlregModel: options.nlregModel,
    ...(options.nlregModelExtended !== undefined
      ? { nlregModelExtended: options.nlregModelExtended }
      : {}),
    pAdj: options.pAdj ?? "default",
    exact: options.exact ?? false,
    q: options.q,
    interaction: options.interaction ?? false,
    ...(options.customEquationId !== undefined
      ? { customEquationId: options.customEquationId }
      : {}),
    ...(options.customEquation !== undefined
      ? { customEquation: options.customEquation }
      : {}),
    ...(options.customStarts !== undefined
      ? { customStarts: options.customStarts }
      : {}),
  } as AnalysisOptionsSnapshot;
  return { selection: selectionSnapshot, options: optionsSnapshot };
}

function restoreSourceState(
  def: MethodDef,
  selection: AnalysisSelection,
  options: AnalysisOptions,
): { selection: AnalysisSelection; options: AnalysisOptions } {
  const canCarrySourceState =
    def.supportsWeights === true ||
    def.supportsLinregDegree === true ||
    def.supportsPosthoc === true ||
    def.supportsErrorRatio === true ||
    def.supportsExpectedType === true ||
    def.id === "ttestMatrix" ||
    (def.pAdjMethods ?? []).some(
      (method) => method === "by" || method === "hochberg",
    );
  if (!canCarrySourceState || selection.group === null) {
    return { selection, options };
  }
  const state = parseSourceState(selection.group);
  if (state === null) {
    return { selection, options };
  }
  const restoredSelection: AnalysisSelection = {
    ...selection,
    weights: selection.weights ?? state.weights ?? null,
  };
  const restoredOptions: AnalysisOptions = { ...options };
  if (
    restoredOptions.linregDegree === undefined &&
    state.linregDegree !== undefined
  ) {
    restoredOptions.linregDegree = state.linregDegree;
  }
  if (
    (restoredOptions.anovaPosthoc === undefined ||
      restoredOptions.anovaPosthoc === "default") &&
    state.anovaPosthoc !== undefined
  ) {
    restoredOptions.anovaPosthoc = state.anovaPosthoc;
  }
  if (
    restoredOptions.pAdjExtended === undefined &&
    state.pAdjExtended !== undefined
  ) {
    restoredOptions.pAdjExtended = state.pAdjExtended;
  }
  if (
    restoredOptions.errorRatio === undefined &&
    state.errorRatio !== undefined
  ) {
    restoredOptions.errorRatio = state.errorRatio;
  }
  if (
    restoredOptions.expectedType === undefined &&
    state.expectedType !== undefined
  ) {
    restoredOptions.expectedType = state.expectedType;
  }
  if (
    (restoredOptions.ttestMatrixPairMode === undefined ||
      restoredOptions.ttestMatrixPairMode === "all") &&
    state.ttestMatrixPairMode !== undefined
  ) {
    restoredOptions.ttestMatrixPairMode = state.ttestMatrixPairMode;
  }
  if (
    restoredOptions.ttestMatrixPairs === undefined &&
    state.ttestMatrixPairs !== undefined
  ) {
    restoredOptions.ttestMatrixPairs = state.ttestMatrixPairs;
  }
  return { selection: restoredSelection, options: restoredOptions };
}

export function buildAnalysisRequest(
  def: MethodDef,
  table: SheetData,
  selection: AnalysisSelection,
  options: AnalysisOptions,
  equations?: readonly EquationDef[],
  pairOverride?: readonly (readonly [string, string])[],
): AnalysisRequest {
  const restored = restoreSourceState(def, selection, options);
  selection = restored.selection;
  options = restored.options;
  const warnings: string[] = [];
  const dropped: DroppedValueSummary[] = [];
  const droppedColumns = new Set<string>();
  const noteExclusions = (column: Column) => {
    const warning = exclusionWarning(column);
    if (warning !== null) {
      warnings.push(warning);
    }
  };
  const noteDropped = (column: Column) => {
    if (droppedColumns.has(column.id)) {
      return;
    }
    droppedColumns.add(column.id);
    const droppedCount = droppedValueCount(column);
    if (droppedCount === 0) {
      return;
    }
    dropped.push({
      columnTitle: column.title,
      droppedCount,
      reason: "null/non-finite",
    });
    const silentCount = silentDroppedValueCount(column);
    if (silentCount > 0) {
      warnings.push(
        `${column.title}: ${silentCount} of ${column.values.length} values excluded (non-finite after transform).`,
      );
    }
  };
  const numbers = (column: Column, role: string): number[] => {
    noteDropped(column);
    return requireNumbers(column, role);
  };
  const paired = (
    first: Column,
    second: Column,
    role: string,
  ): { a: number[]; b: number[] } => {
    noteDropped(first);
    noteDropped(second);
    return pairedNumbers(first, second, role);
  };
  const weightedPaired = (
    first: Column,
    second: Column,
    weight: Column,
    role: string,
  ): { x: number[]; y: number[]; weights: number[] } => {
    noteDropped(first);
    noteDropped(second);
    return weightedPairedNumbers(first, second, weight, role);
  };

  switch (def.id) {
    case "describe": {
      const column = requireColumn(table, selection.primary, "values");
      noteExclusions(column);
      const values = numbers(column, "descriptive statistics");
      return {
        method: def.id,
        params: {
          values,
          // `x` keeps compatibility with the original describe stub.
          x: values,
          ciWidth: options.ciWidth,
        },
        warnings,
        dropped,
      };
    }
    case "normality": {
      const column = requireColumn(table, selection.primary, "values");
      noteExclusions(column);
      const values = numbers(column, "the normality test");
      return {
        method: def.id,
        params: { x: values, values },
        warnings,
        dropped,
      };
    }
    case "ttestUnpaired": {
      const aColumn = requireColumn(table, selection.primary, "group A");
      const bColumn = requireColumn(table, selection.secondary, "group B");
      noteExclusions(aColumn);
      noteExclusions(bColumn);
      return {
        method: def.id,
        params: {
          a: numbers(aColumn, "group A"),
          b: numbers(bColumn, "group B"),
          welch: options.welch,
          tails: options.tails,
          ciWidth: options.ciWidth,
          ...exactOption(options),
        },
        warnings,
        dropped,
      };
    }
    case "ttestPaired": {
      const aColumn = requireColumn(table, selection.primary, "condition A");
      const bColumn = requireColumn(table, selection.secondary, "condition B");
      noteExclusions(aColumn);
      noteExclusions(bColumn);
      const { a, b } = paired(aColumn, bColumn, "the paired t-test");
      return {
        method: def.id,
        params: {
          a,
          b,
          tails: options.tails,
          ciWidth: options.ciWidth,
          ...exactOption(options),
        },
        warnings,
        dropped,
      };
    }
    case "ttestOne": {
      const column = requireColumn(table, selection.primary, "values");
      noteExclusions(column);
      const values = numbers(column, "the one-sample t-test");
      return {
        method: def.id,
        params: {
          x: values,
          values,
          mu: options.mu,
          tails: options.tails,
          ciWidth: options.ciWidth,
          ...exactOption(options),
        },
        warnings,
        dropped,
      };
    }
    case "wilcoxonRankSum": {
      const aColumn = requireColumn(table, selection.primary, "group A");
      const bColumn = requireColumn(table, selection.secondary, "group B");
      noteExclusions(aColumn);
      noteExclusions(bColumn);
      return {
        method: def.id,
        params: {
          a: numbers(aColumn, "group A"),
          b: numbers(bColumn, "group B"),
          tails: options.tails,
          ciWidth: options.ciWidth,
          ...exactOption(options),
        },
        warnings,
        dropped,
      };
    }
    case "wilcoxonSigned": {
      const aColumn = requireColumn(table, selection.primary, "condition A");
      const bColumn = requireColumn(table, selection.secondary, "condition B");
      noteExclusions(aColumn);
      noteExclusions(bColumn);
      const { a, b } = paired(
        aColumn,
        bColumn,
        "the signed-rank test",
      );
      if (a.length < 1) {
        throw new Error(
          "The signed-rank test requires at least 1 complete pair.",
        );
      }
      return {
        method: def.id,
        params: {
          a,
          b,
          tails: options.tails,
          ciWidth: options.ciWidth,
          ...exactOption(options),
        },
        warnings,
        dropped,
      };
    }
    case "wilcoxonOne": {
      const column = requireColumn(table, selection.primary, "values");
      noteExclusions(column);
      const values = numbers(column, "the one-sample signed-rank test");
      return {
        method: def.id,
        params: {
          values,
          mu: options.mu,
          tails: options.tails,
          ...exactOption(options),
        },
        warnings,
        dropped,
      };
    }
    case "signTest": {
      const aColumn = requireColumn(
        table,
        selection.primary,
        "values / condition A",
      );
      noteExclusions(aColumn);
      const bColumn = findColumn(table, selection.secondary);
      if (bColumn === undefined) {
        return {
          method: def.id,
          params: {
            a: numbers(aColumn, "the sign test"),
            mu: options.mu,
          },
          warnings,
          dropped,
        };
      }
      noteExclusions(bColumn);
      const { a, b } = paired(aColumn, bColumn, "the sign test");
      return {
        method: def.id,
        params: { a, b, mu: options.mu },
        warnings,
        dropped,
      };
    }
    case "anovaOne": {
      const selected = selection.many
        .map((id) => findColumn(table, id))
        .filter((column): column is Column => column !== undefined);
      if (selected.length < 2) {
        throw new Error("Select at least two group columns for one-way ANOVA.");
      }
      const groups = selected.map((column) => {
        noteExclusions(column);
        return {
          name: column.title,
          values: numbers(column, `group “${column.title}”`),
        };
      });
      return {
        method: def.id,
        params: {
          groups,
          ciWidth: options.ciWidth,
          ...pAdjOption(options, def),
          ...anovaPosthocOption(options),
        },
        warnings,
        dropped,
      };
    }
    case "anovaWelch": {
      const selected = selectedColumns(table, selection.many);
      if (selected.length < 2) {
        throw new Error("Select at least two group columns for Welch ANOVA.");
      }
      const groups = selected.map((column) => {
        noteExclusions(column);
        return {
          name: column.title,
          values: numbers(column, `group “${column.title}”`),
        };
      });
      return {
        method: def.id,
        params: { groups },
        warnings,
        dropped,
      };
    }
    case "levene": {
      const valueColumn = requireColumn(table, selection.primary, "values");
      const groupColumn = requireColumn(
        table,
        selection.secondary,
        "group labels",
      );
      noteExclusions(valueColumn);
      const length = Math.max(
        valueColumn.values.length,
        groupColumn.values.length,
      );
      const alignedValues = alignedNumbers(valueColumn, length);
      const alignedGroups = alignedLabels(groupColumn, length);
      const values: number[] = [];
      const groups: string[] = [];
      for (let index = 0; index < length; index += 1) {
        const value = alignedValues[index];
        const group = alignedGroups[index];
        if (value !== null && group !== null && group !== "") {
          values.push(value);
          groups.push(group);
        }
      }
      const excluded = length - values.length;
      if (excluded > 0) {
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing values or labels excluded.`,
        );
      }
      if (values.length === 0) {
        throw new Error("No complete rows for Levene's test.");
      }
      if (new Set(groups).size < 2) {
        throw new Error("Levene's test requires at least two groups.");
      }
      return {
        method: def.id,
        params: {
          values,
          groups,
          center: options.leveneCenter ?? "median",
        },
        warnings,
        dropped,
      };
    }
    case "runsTest": {
      const column = requireColumn(table, selection.primary, "values");
      noteExclusions(column);
      const values = numbers(column, "the runs test");
      return {
        method: def.id,
        params: { values, median: options.runsMedian !== false },
        warnings,
        dropped,
      };
    }
    case "anovaTwo": {
      const yColumn = requireColumn(table, selection.primary, "Y values");
      const aColumn = requireColumn(table, selection.secondary, "factor A");
      const bColumn = requireColumn(
        table,
        selection.tertiary ?? null,
        "factor B",
      );
      const { values, factorA, factorB, excluded } = alignedAnovaInputs(
        yColumn,
        aColumn,
        bColumn,
      );
      if (excluded > 0) {
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing values or labels excluded.`,
        );
      }
      return {
        method: def.id,
        params: { values, factorA, factorB, ...pAdjOption(options, def) },
        warnings,
        dropped,
      };
    }
    case "linreg": {
      const xColumn = requireColumn(table, selection.primary, "X");
      const yColumn = requireColumn(table, selection.secondary, "Y");
      noteExclusions(xColumn);
      noteExclusions(yColumn);
      const weightColumn =
        selection.weights !== null && selection.weights !== undefined
          ? requireColumn(table, selection.weights, "weights")
          : undefined;
      if (weightColumn !== undefined) {
        const { x, y, weights } = weightedPaired(
          xColumn,
          yColumn,
          weightColumn,
          "linear regression",
        );
        return {
          method: def.id,
          params: {
            x,
            y,
            weights,
            ciWidth: options.ciWidth,
            ...linregDegreeOption(options),
          },
          warnings,
          dropped,
        };
      }
      const { a: x, b: y } = paired(
        xColumn,
        yColumn,
        "linear regression",
      );
      return {
        method: def.id,
        params: {
          x,
          y,
          ciWidth: options.ciWidth,
          ...linregDegreeOption(options),
        },
        warnings,
        dropped,
      };
    }
    case "smoothing": {
      const xColumn = requireColumn(table, selection.primary, "X");
      const yColumn = requireColumn(table, selection.secondary, "Y");
      noteExclusions(xColumn);
      noteExclusions(yColumn);
      const { a: x, b: y } = paired(xColumn, yColumn, "smoothing");
      const method = options.smoothingMethod ?? "lowess";
      const frac = options.smoothingFrac ?? 0.5;
      const points = options.smoothingPoints ?? 100;
      if (!(frac > 0 && frac <= 1)) {
        throw new Error("The LOWESS fraction must be greater than 0 and at most 1.");
      }
      if (!Number.isInteger(points) || points < 2) {
        throw new Error("The number of fitted points must be an integer of at least 2.");
      }
      return {
        method: def.id,
        params: { x, y, method, frac, points },
        warnings,
        dropped,
      };
    }
    case "nlreg": {
      const xColumn = requireColumn(table, selection.primary, "X");
      const yColumn = requireColumn(table, selection.secondary, "Y");
      noteExclusions(xColumn);
      noteExclusions(yColumn);
      const { a: x, b: y } = paired(
        xColumn,
        yColumn,
        "nonlinear regression",
      );
      const model = options.nlregModelExtended ?? options.nlregModel;
      if (model === "custom") {
        const equation = resolveCustomEquation(options, equations);
        return {
          method: "customFit",
          params: buildCustomFitParams(
            x,
            y,
            equation,
            options.customStarts ?? {},
            options.ciWidth,
          ),
          warnings,
          dropped,
        };
      }
      return {
        method: def.id,
        params: {
          x,
          y,
          model,
          ciWidth: options.ciWidth,
        },
        warnings,
        dropped,
      };
    }
    case "correlate": {
      const xColumn = requireColumn(table, selection.primary, "X");
      const yColumn = requireColumn(table, selection.secondary, "Y");
      noteExclusions(xColumn);
      noteExclusions(yColumn);
      const { a: x, b: y } = paired(xColumn, yColumn, "correlation");
      return {
        method: def.id,
        params: { x, y, method: options.correlationMethod },
        warnings,
        dropped,
      };
    }
    case "contingency": {
      const rowColumn = requireColumn(table, selection.primary, "row factor");
      const columnColumn = requireColumn(
        table,
        selection.secondary,
        "column factor",
      );
      const { matrix, excluded } = contingencyMatrix(rowColumn, columnColumn);
      if (excluded > 0) {
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing labels excluded.`,
        );
      }
      return {
        method: def.id,
        params: { matrix },
        warnings,
        dropped,
      };
    }
    case "survival": {
      const timeColumn = requireColumn(table, selection.time, "time");
      const statusColumn = requireColumn(table, selection.status, "status");
      const time: number[] = [];
      const status: number[] = [];
      const groups: (number | string)[] = [];
      const groupColumn = findColumn(table, selection.group);
      const length = Math.min(timeColumn.values.length, statusColumn.values.length);
      for (let index = 0; index < length; index += 1) {
        const timeValue = timeColumn.values[index];
        const statusValue = statusColumn.values[index];
        if (
          typeof timeValue === "number" &&
          Number.isFinite(timeValue) &&
          typeof statusValue === "number" &&
          Number.isFinite(statusValue)
        ) {
          time.push(timeValue);
          status.push(statusValue);
          if (groupColumn !== undefined) {
            groups.push(groupValue(groupColumn.values[index] ?? null));
          }
        }
      }
      if (time.length === 0) {
        throw new Error("No rows with numeric time and status values.");
      }
      const params: Record<string, unknown> = { time, status };
      if (groupColumn !== undefined) {
        params.groups = groups;
      }
      return { method: def.id, params, warnings, dropped };
    }
    case "anovaRepeated":
    case "friedman": {
      const conditionColumns = selectedColumns(table, selection.many);
      if (conditionColumns.length < 2) {
        throw new Error("Select at least two measurement columns.");
      }
      const subjectColumn = requireColumn(
        table,
        selection.subject ?? null,
        "subject IDs",
      );
      conditionColumns.forEach(noteExclusions);
      const length = Math.max(
        subjectColumn.values.length,
        ...conditionColumns.map((column) => column.values.length),
      );
      const conditionValues = conditionColumns.map((column) =>
        alignedNumbers(column, length),
      );
      const subjectIds = alignedLabels(subjectColumn, length);
      const complete = completeRows([...conditionValues, subjectIds]);
      if (complete === 0) {
        throw new Error(
          "No complete subject has a measurement in every condition.",
        );
      }
      if (complete < length) {
        const excluded = length - complete;
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing subjects or measurements excluded.`,
        );
      }
      const groups = conditionColumns.map((column, index) => ({
        name: column.title,
        values: conditionValues[index],
      }));
      return {
        method: def.id,
        params: { groups, subjectIds },
        warnings,
        dropped,
      };
    }
    case "kruskalWallis": {
      const groupColumns = selectedColumns(table, selection.many);
      if (groupColumns.length < 2) {
        throw new Error("Select at least two group columns.");
      }
      const groups = groupColumns.map((column) => {
        noteExclusions(column);
        return {
          name: column.title,
          values: alignedNumbers(column, column.values.length),
        };
      });
      return {
        method: def.id,
        params: { groups, ...pAdjOption(options, def) },
        warnings,
        dropped,
      };
    }
    case "ancova": {
      const yColumn = requireColumn(table, selection.primary, "Y response");
      const xColumn = requireColumn(table, selection.secondary, "X covariate");
      const groupColumn = findColumn(table, selection.tertiary ?? null);
      noteExclusions(yColumn);
      noteExclusions(xColumn);
      const length = Math.max(
        yColumn.values.length,
        xColumn.values.length,
        groupColumn?.values.length ?? 0,
      );
      const y = alignedNumbers(yColumn, length);
      const x = alignedNumbers(xColumn, length);
      const params: Record<string, unknown> = { x, y };
      const completeColumns: (number | string | null)[][] = [x, y];
      if (groupColumn !== undefined) {
        params.groups = alignedLabels(groupColumn, length);
        completeColumns.push(params.groups as (string | null)[]);
      }
      const complete = completeRows(completeColumns);
      if (complete === 0) {
        throw new Error("No complete rows for ANCOVA.");
      }
      if (complete < length) {
        const excluded = length - complete;
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing values or labels excluded.`,
        );
      }
      return {
        method: def.id,
        params: {
          ...params,
          ciWidth: options.ciWidth,
          ...(options.interaction === true ? { interaction: true } : {}),
        },
        warnings,
        dropped,
      };
    }
    case "mixedModel": {
      const yColumn = requireColumn(table, selection.primary, "Y response");
      const groupColumn = requireColumn(
        table,
        selection.secondary,
        "fixed-factor group",
      );
      const subjectColumn = requireColumn(
        table,
        selection.subject ?? selection.tertiary ?? null,
        "subject IDs",
      );
      noteExclusions(yColumn);
      const length = Math.max(
        yColumn.values.length,
        groupColumn.values.length,
        subjectColumn.values.length,
      );
      const y = alignedNumbers(yColumn, length);
      const group = alignedLabels(groupColumn, length);
      const subject = alignedLabels(subjectColumn, length);
      const complete = completeRows([y, group, subject]);
      if (complete === 0) {
        throw new Error("No complete rows for the mixed model.");
      }
      if (complete < length) {
        const excluded = length - complete;
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing values or labels excluded.`,
        );
      }
      return {
        method: def.id,
        params: { y, group, subject },
        warnings,
        dropped,
      };
    }
    case "logistic": {
      const yColumn = requireColumn(
        table,
        selection.primary,
        "binary Y response",
      );
      const xColumn = requireColumn(table, selection.secondary, "X predictor");
      noteExclusions(yColumn);
      noteExclusions(xColumn);
      const length = Math.max(yColumn.values.length, xColumn.values.length);
      const y = alignedNumbers(yColumn, length);
      const x = alignedNumbers(xColumn, length);
      const complete = completeRows([y, x]);
      if (complete === 0) {
        throw new Error("No complete rows for logistic regression.");
      }
      if (complete < length) {
        const excluded = length - complete;
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing values excluded.`,
        );
      }
      return { method: def.id, params: { y, x }, warnings, dropped };
    }
    case "ttestMatrix": {
      const valueColumns = selectedColumns(table, selection.many);
      if (valueColumns.length < 2) {
        throw new Error("Select at least two value columns.");
      }
      const columns = valueColumns.map((column) => {
        noteExclusions(column);
        return {
          name: column.title,
          values: alignedNumbers(column, column.values.length),
        };
      });
      const pairMode = options.ttestMatrixPairMode ?? "all";
      const explicitPairs =
        pairOverride ?? options.ttestMatrixPairs ?? options.pairs;
      const pairs: TtestMatrixPair[] | null =
        explicitPairs !== undefined
          ? explicitPairs.map(([a, b]) => [a, b])
          : pairMode === "all"
            ? null
            : ttestMatrixPairsFor(columns, pairMode);
      if (pairs !== null && pairs.length === 0) {
        throw new Error(
          "No column pairs match the selected pairing mode. Choose different columns or use All pairs.",
        );
      }
      if (
        explicitPairs === undefined &&
        pairMode === "consecutive" &&
        valueColumns.length % 2 === 1
      ) {
        warnings.push(
          "The last selected column has no consecutive partner and is omitted from the t-test matrix.",
        );
      }
      return {
        method: def.id,
        params: {
          columns,
          // Only non-default designs need to be persisted; the R method's
          // default is the same all-pairs family.
          ...(pairs !== null
            ? {
                ...(pairMode !== "all" ? { pairMode } : {}),
                pairs,
              }
            : {}),
          welch: options.welch,
          ciWidth: options.ciWidth,
          ...pAdjOption(options, def),
        },
        warnings,
        dropped,
      };
    }
    case "corrmatrix": {
      const valueColumns = selectedColumns(table, selection.many);
      if (valueColumns.length < 2) {
        throw new Error("Select at least two numeric columns.");
      }
      const columns = valueColumns.map((column) => {
        noteExclusions(column);
        return {
          name: column.title,
          values: alignedNumbers(column, column.values.length),
        };
      });
      return {
        method: def.id,
        params: { columns, method: options.correlationMethod },
        warnings,
        dropped,
      };
    }
    case "partialCorr": {
      const xColumn = requireColumn(table, selection.primary, "X");
      const yColumn = requireColumn(table, selection.secondary, "Y");
      const zColumn = requireColumn(
        table,
        selection.tertiary ?? null,
        "control variable Z",
      );
      noteExclusions(xColumn);
      noteExclusions(yColumn);
      noteExclusions(zColumn);
      const length = Math.max(
        xColumn.values.length,
        yColumn.values.length,
        zColumn.values.length,
      );
      const x = alignedNumbers(xColumn, length);
      const y = alignedNumbers(yColumn, length);
      const z = alignedNumbers(zColumn, length);
      const complete = completeRows([x, y, z]);
      if (complete === 0) {
        throw new Error("No complete rows for partial correlation.");
      }
      if (complete < length) {
        const excluded = length - complete;
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing values excluded.`,
        );
      }
      return { method: def.id, params: { x, y, z }, warnings, dropped };
    }
    case "grubbs": {
      const column = requireColumn(table, selection.primary, "values");
      noteExclusions(column);
      return {
        method: def.id,
        params: {
          values: alignedNumbers(column, column.values.length),
        },
        warnings,
        dropped,
      };
    }
    case "routOutlier": {
      const yColumn = requireColumn(table, selection.primary, "Y response");
      const xColumn = findColumn(table, selection.secondary);
      noteExclusions(yColumn);
      const params: Record<string, unknown> = {
        y: alignedNumbers(yColumn, yColumn.values.length),
        ...qOption(options),
      };
      if (xColumn !== undefined) {
        noteExclusions(xColumn);
        const length = Math.max(yColumn.values.length, xColumn.values.length);
        params.y = alignedNumbers(yColumn, length);
        params.x = alignedNumbers(xColumn, length);
      }
      return { method: def.id, params, warnings, dropped };
    }
    case "fisherRxC": {
      const rowColumn = requireColumn(table, selection.primary, "row factor");
      const columnColumn = requireColumn(
        table,
        selection.secondary,
        "column factor",
      );
      const { matrix, excluded } = contingencyMatrix(rowColumn, columnColumn);
      if (excluded > 0) {
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing labels excluded.`,
        );
      }
      return { method: def.id, params: { matrix }, warnings, dropped };
    }
    case "mcnemar": {
      const firstColumn = requireColumn(
        table,
        selection.primary,
        "condition A",
      );
      const secondColumn = requireColumn(
        table,
        selection.secondary,
        "condition B",
      );
      const { matrix, excluded } = contingencyMatrix(
        firstColumn,
        secondColumn,
      );
      if (matrix.length !== 2 || matrix[0].length !== 2) {
        throw new Error(
          "McNemar's test requires exactly two outcome categories per condition.",
        );
      }
      if (excluded > 0) {
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing labels excluded.`,
        );
      }
      return {
        method: def.id,
        params: { matrix, ...exactOption(options) },
        warnings,
        dropped,
      };
    }
    case "blandAltman": {
      const aColumn = requireColumn(table, selection.primary, "method A");
      const bColumn = requireColumn(table, selection.secondary, "method B");
      noteExclusions(aColumn);
      noteExclusions(bColumn);
      const { a, b } = paired(
        aColumn,
        bColumn,
        "Bland–Altman agreement analysis",
      );
      if (a.length < 2) {
        throw new Error(
          "Bland–Altman analysis requires at least 2 complete pairs.",
        );
      }
      return {
        method: def.id,
        params: { a, b, ciWidth: options.ciWidth },
        warnings,
        dropped,
      };
    }
    case "deming": {
      const aColumn = requireColumn(table, selection.primary, "method A");
      const bColumn = requireColumn(table, selection.secondary, "method B");
      noteExclusions(aColumn);
      noteExclusions(bColumn);
      const { a, b } = paired(
        aColumn,
        bColumn,
        "Deming regression",
      );
      if (a.length < 3) {
        throw new Error(
          "Deming regression requires at least 3 complete pairs.",
        );
      }
      const errorRatio = options.errorRatio ?? 1;
      if (!(errorRatio > 0) || !Number.isFinite(errorRatio)) {
        throw new Error("The Deming error ratio must be greater than 0.");
      }
      return {
        method: def.id,
        params: { a, b, errorRatio, ciWidth: options.ciWidth },
        warnings,
        dropped,
      };
    }
    case "passingBablok": {
      const aColumn = requireColumn(table, selection.primary, "method A");
      const bColumn = requireColumn(table, selection.secondary, "method B");
      noteExclusions(aColumn);
      noteExclusions(bColumn);
      const { a, b } = paired(
        aColumn,
        bColumn,
        "Passing–Bablok regression",
      );
      if (a.length < 3) {
        throw new Error(
          "Passing–Bablok regression requires at least 3 complete pairs.",
        );
      }
      if (a.length > 2000) {
        throw new Error(
          "Passing–Bablok regression is limited to 2000 complete pairs because its pairwise slope set grows quadratically.",
        );
      }
      return {
        method: def.id,
        params: { a, b, ciWidth: options.ciWidth },
        warnings,
        dropped,
      };
    }
    case "gofChisq": {
      const observedColumn = requireColumn(
        table,
        selection.primary,
        "observed counts",
      );
      const expectedColumn = requireColumn(
        table,
        selection.secondary,
        "expected counts or probabilities",
      );
      noteExclusions(observedColumn);
      noteExclusions(expectedColumn);
      const { a: observed, b: expected } = paired(
        observedColumn,
        expectedColumn,
        "chi-square goodness-of-fit",
      );
      if (observed.length < 2) {
        throw new Error(
          "Chi-square goodness-of-fit requires at least 2 categories.",
        );
      }
      if (
        observed.some(
          (value) =>
            value < 0 ||
            !Number.isFinite(value) ||
            Math.abs(value - Math.round(value)) > 1e-8,
        )
      ) {
        throw new Error("Observed values must be non-negative integer counts.");
      }
      if (observed.reduce((sum, value) => sum + value, 0) <= 0) {
        throw new Error("Observed counts must have a positive total.");
      }
      if (
        expected.some(
          (value) => value < 0 || !Number.isFinite(value),
        )
      ) {
        throw new Error(
          "Expected values must be finite, non-negative numbers.",
        );
      }
      if (expected.reduce((sum, value) => sum + value, 0) <= 0) {
        throw new Error("Expected values must have a positive sum.");
      }
      return {
        method: def.id,
        params: {
          observed,
          expected,
          expectedType: options.expectedType ?? "auto",
        },
        warnings,
        dropped,
      };
    }
    case "roc": {
      const valuesColumn = requireColumn(table, selection.primary, "values");
      const statusColumn = requireColumn(table, selection.secondary, "status");
      noteExclusions(valuesColumn);
      const length = Math.max(
        valuesColumn.values.length,
        statusColumn.values.length,
      );
      const values = alignedNumbers(valuesColumn, length);
      const status = alignedNumbers(statusColumn, length);
      const invalidStatus = statusColumn.values.some(
        (value) =>
          value !== null &&
          value !== undefined &&
          !(typeof value === "number" && (value === 0 || value === 1)),
      );
      if (invalidStatus) {
        throw new Error(
          `“${statusColumn.title}” must contain only 0 (control) or 1 (case) values for ROC analysis.`,
        );
      }
      const complete = completeRows([values, status]);
      if (complete === 0) {
        throw new Error("No complete rows for ROC analysis.");
      }
      const completeStatus: number[] = [];
      for (let index = 0; index < length; index += 1) {
        const value = values[index];
        const state = status[index];
        if (value !== null && state !== null) {
          completeStatus.push(state);
        }
      }
      if (
        !completeStatus.includes(0) ||
        !completeStatus.includes(1)
      ) {
        throw new Error(
          "ROC analysis requires at least one case (1) and one control (0).",
        );
      }
      if (complete < length) {
        const excluded = length - complete;
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing values excluded.`,
        );
      }
      return {
        method: def.id,
        params: { values, status, ciWidth: options.ciWidth },
        warnings,
        dropped,
      };
    }
    case "pca": {
      const valueColumns = selectedColumns(table, selection.many);
      if (valueColumns.length < 2) {
        throw new Error("Select at least two numeric columns for PCA.");
      }
      const length = Math.max(
        ...valueColumns.map((column) => column.values.length),
      );
      const pcaColumns = valueColumns.map((column) => {
        noteExclusions(column);
        return {
          name: column.title,
          values: alignedNumbers(column, length),
        };
      });
      const complete = completeRows(
        pcaColumns.map((column) => column.values),
      );
      if (complete < 2) {
        throw new Error("PCA requires at least 2 complete rows.");
      }
      if (complete < length) {
        const excluded = length - complete;
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing values excluded (listwise).`,
        );
      }
      return {
        method: def.id,
        params: {
          columns: pcaColumns,
          center: true,
          scale: options.pcaScale ?? "none",
        },
        warnings,
        dropped,
      };
    }
    case "cox": {
      const timeColumn = requireColumn(table, selection.time, "time");
      const statusColumn = requireColumn(table, selection.status, "status");
      const groupColumn = findColumn(table, selection.group);
      const covariateColumns = selectedColumns(table, selection.many);
      if (groupColumn === undefined && covariateColumns.length === 0) {
        throw new Error(
          "Cox regression requires a group column or at least one covariate column.",
        );
      }
      const length = Math.max(
        timeColumn.values.length,
        statusColumn.values.length,
        groupColumn?.values.length ?? 0,
        ...covariateColumns.map((column) => column.values.length),
      );
      const time = alignedNumbers(timeColumn, length);
      const status = alignedNumbers(statusColumn, length);
      const completeColumns: (number | string | null)[][] = [time, status];
      const params: Record<string, unknown> = { time, status };
      if (groupColumn !== undefined) {
        const groups = alignedLabels(groupColumn, length);
        params.groups = groups;
        completeColumns.push(groups);
      }
      if (covariateColumns.length > 0) {
        covariateColumns.forEach(noteExclusions);
        const covariateValues = covariateColumns.map((column) =>
          alignedNumbers(column, length),
        );
        completeColumns.push(...covariateValues);
        params.covariates = Array.from({ length }, (_, rowIndex) =>
          covariateValues.map((column) => column[rowIndex]),
        );
      }
      const complete = completeRows(completeColumns);
      if (complete === 0) {
        throw new Error("No complete rows for Cox regression.");
      }
      if (complete < length) {
        const excluded = length - complete;
        warnings.push(
          `${excluded} row${excluded === 1 ? "" : "s"} with missing values excluded.`,
        );
      }
      return { method: def.id, params, warnings, dropped };
    }
  }
}