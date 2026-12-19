#!/usr/bin/env Rscript
# Overnight QA campaign - batch 1: workflows C001-C010 (qPCR & gene
# expression), from qa/approaches_complex.txt.
#
# Every analysis is sent through the REAL stdio protocol to r/darkn.R (one
# runner process, JSON-lines). Each result is then checked against an
# independent base-R computation on the same fixture values. Verdicts and
# GAPs live in qa/findings-complex-1.md.

suppressWarnings(suppressMessages(library(jsonlite)))

runner <- "r/darkn.R"
fixture_dir <- "qa/complex-1/fixtures"
if (!file.exists(runner)) stop("run from the repository root: ", runner, " not found")
if (!dir.exists(fixture_dir)) stop("fixtures missing: run node qa/complex-1/make-fixtures.mjs")

read_fixture <- function(name) {
  utils::read.csv(file.path(fixture_dir, name),
                  na.strings = c("", "NA"),
                  check.names = FALSE,
                  stringsAsFactors = FALSE)
}

# ---- request registry ------------------------------------------------------
requests <- list()
keys <- character()
add_req <- function(key, method, params) {
  if (key %in% keys) stop("duplicate request key: ", key)
  keys <<- c(keys, key)
  requests[[length(requests) + 1L]] <<- list(
    id = length(requests) + 1L, method = method, params = params
  )
  invisible(key)
}

num <- function(x) {
  if (is.null(x) || length(x) == 0L) return(NA_real_)
  suppressWarnings(as.numeric(x[[1L]]))
}
int <- function(x) as.integer(num(x))
vec <- function(x) vapply(x, num, numeric(1))
close <- function(actual, expected, tol = 1e-8) {
  if (length(actual) != length(expected)) return(FALSE)
  if (any(is.na(actual) != is.na(expected))) return(FALSE)
  keep <- !is.na(expected)
  all(abs(actual[keep] - expected[keep]) <= tol * pmax(1, abs(expected[keep])))
}

passes <- 0L
failures <- 0L
check <- function(label, condition) {
  if (isTRUE(condition)) {
    passes <<- passes + 1L
    cat(sprintf("[PASS] %s\n", label))
  } else {
    failures <<- failures + 1L
    cat(sprintf("[FAIL] %s\n", label))
  }
}
check_close <- function(label, actual, expected, tol = 1e-8) {
  check(label, close(actual, expected, tol))
}

eff_from_slope <- function(slope) 10^(-1 / slope) - 1
gate_efficiency <- function(slope, low, high) {
  eff <- eff_from_slope(slope)
  # efficiency increases as slope becomes less negative, so the lower
  # efficiency limit comes from the lower (more negative) slope limit.
  eff_ci_low <- eff_from_slope(low)
  eff_ci_high <- eff_from_slope(high)
  if (eff < 0.9 || eff > 1.1) return("FAIL")
  if (eff_ci_low >= 0.9 && eff_ci_high <= 1.1) return("PASS")
  "REVIEW"
}

# ---- C001: Delta-Delta Ct full pipeline -----------------------------------\nraw <- read_fixture("c001_ct_matrix.csv")
dct <- read_fixture("c001_dct_gene_condition.csv")
genes <- c("IL6", "TNF", "CXCL8", "MMP9", "VEGFA", "IFNG")
for (gene in genes) {
  add_req(paste0("c001_tt_", gene), "ttestUnpaired", list(
    a = dct[[paste0(gene, "_Control_dCt")]],
    b = dct[[paste0(gene, "_Treatment_dCt")]],
    welch = TRUE, tails = 2, ciWidth = 95
  ))
}
matrix_columns <- lapply(genes, function(gene) {
  list(
    list(name = paste0(gene, "_Control_dCt"), values = dct[[paste0(gene, "_Control_dCt")]]),
    list(name = paste0(gene, "_Treatment_dCt"), values = dct[[paste0(gene, "_Treatment_dCt")]])
  )
})
matrix_columns <- unlist(matrix_columns, recursive = FALSE)
add_req("c001_matrix_ui", "ttestMatrix", list(
  columns = matrix_columns, welch = TRUE, ciWidth = 95, pAdj = "bh"
))
add_req("c001_matrix_pairs", "ttestMatrix", list(
  columns = matrix_columns,
  pairs = lapply(genes, function(gene) {
    list(paste0(gene, "_Control_dCt"), paste0(gene, "_Treatment_dCt"))
  }),
  welch = TRUE, ciWidth = 95, pAdj = "bh"
))

# ---- C002: primer efficiency ----------------------------------------------
dil <- read_fixture("c002_dilution.csv")
primer_pairs <- c("EF1A", "BAD_HIGH", "BAD_LOW", "BORDERLINE")
for (pair in primer_pairs) {
  add_req(paste0("c002_lr_", pair), "linreg", list(
    x = log10(dil$Dilution), y = dil[[paste0(pair, "_Ct")]], ciWidth = 95
  ))
}

# ---- C003: technical-triplicate QC ----------------------------------------
trip <- read_fixture("c003_triplicates.csv")
for (rep in c("Ct_Rep1", "Ct_Rep2", "Ct_Rep3")) {
  add_req(paste0("c003_grubbs_", rep), "grubbs", list(values = trip[[rep]]))
}
nist <- c(199.31, 199.53, 200.19, 200.82, 201.93, 201.95, 202.18, 245.57)
add_req("c003_grubbs_nist_two", "grubbs", list(values = nist))
add_req("c003_grubbs_nist_one", "grubbs", list(values = nist, twoSided = FALSE))

# ---- C004: induction time course ------------------------------------------
rep_df <- read_fixture("c004_repeated.csv")
time_names <- c("T0", "T1", "T3", "T6", "T12", "T24")
time_groups <- lapply(time_names, function(name) list(name = name, values = rep_df[[name]]))
add_req("c004_anova_repeated", "anovaRepeated", list(
  groups = time_groups, subjectIds = rep_df$Subject
))
for (name in time_names[-1L]) {
  add_req(paste0("c004_paired_", name), "ttestPaired", list(
    a = rep_df$T0, b = rep_df[[name]], tails = 2, ciWidth = 95
  ))
}

# ---- C005: reference-gene validation --------------------------------------
ref <- read_fixture("c005_reference_genes.csv")
ref_genes <- c("ACTB", "GAPDH", "RPL13A")
ref_conditions <- c("Normoxia", "Hypoxia", "SerumStarve", "Confluent", "Sparse")
for (gene in ref_genes) {
  groups <- lapply(ref_conditions, function(condition) {
    list(name = condition, values = ref[[paste0(gene, "_", condition)]])
  })
  add_req(paste0("c005_friedman_", gene), "friedman", list(
    groups = groups, subjectIds = ref$Sample
  ))
}

# ---- C006: no-template-control QC -----------------------------------------
ntc <- read_fixture("c006_ntc.csv")
add_req("c006_ntc_mwu", "wilcoxonRankSum", list(
  a = ntc$NTC_Ct, b = ntc$Sample_Ct, tails = 2, ciWidth = 95
))

# ---- C007: 24-gene expression screen --------------------------------------
screen <- read_fixture("c007_screen.csv")
screen_genes <- c(
  "IL6", "TNF", "CXCL8", "IL1B", "IL10", "CCL2", "MMP9", "VEGFA",
  "IFNG", "ICAM1", "VCAM1", "SOD2", "HMOX1", "NFKB1", "RELA", "AKT1",
  "MAPK1", "TP53", "BCL2", "BAX", "CASP3", "PCNA", "MKI67", "FAILED"
)
screen_columns <- unlist(lapply(screen_genes, function(gene) {
  list(
    list(name = paste0(gene, "_Control"), values = screen[[paste0(gene, "_Control")]]),
    list(name = paste0(gene, "_Treatment"), values = screen[[paste0(gene, "_Treatment")]])
  )
}), recursive = FALSE)
add_req("c007_matrix_ui", "ttestMatrix", list(
  columns = screen_columns, welch = TRUE, ciWidth = 95, pAdj = "bh"
))
add_req("c007_matrix_pairs", "ttestMatrix", list(
  columns = screen_columns,
  pairs = lapply(screen_genes, function(gene) {
    list(paste0(gene, "_Control"), paste0(gene, "_Treatment"))
  }),
  welch = TRUE, ciWidth = 95, pAdj = "bh"
))

# ---- C008: volcano summary -------------------------------------------------
volcano <- read_fixture("c008_volcano_precomputed.csv")
add_req("c008_describe_log2fc", "describe", list(values = volcano$log2FC, ciWidth = 95))

# ---- C009: droplet digital PCR --------------------------------------------
counts <- read_fixture("c009_partition_counts.csv")
conc <- read_fixture("c009_concentration_precomputed.csv")
add_req("c009_ttest_log_conc", "ttestUnpaired", list(
  a = conc$Control_lnConc, b = conc$Treatment_lnConc,
  welch = TRUE, tails = 2, ciWidth = 95
))

# ---- C010: ChIP-qPCR -------------------------------------------------------
chip <- read_fixture("c010_chip.csv")
add_req("c010_paired_log_pct", "ttestPaired", list(
  a = log10(chip$H3K4me3_PctInput), b = log10(chip$IgG_PctInput),
  tails = 2, ciWidth = 95
))

# ---- run the real stdio runner --------------------------------------------
req_file <- tempfile(fileext = ".jsonl")
resp_file <- tempfile(fileext = ".jsonl")
err_file <- tempfile(fileext = ".log")
writeLines(vapply(requests, function(request) {
  toJSON(request, auto_unbox = TRUE, digits = NA, na = "null", null = "null")
}, character(1)), req_file)
status <- system2("Rscript", shQuote(runner),
                  stdin = req_file, stdout = resp_file, stderr = err_file)
if (status != 0L) {
  cat("FATAL: R runner exited with status", status, "\n")
  cat(readLines(err_file), sep = "\n")
  quit(status = 1L)
}
response_lines <- readLines(resp_file, warn = FALSE)
responses <- lapply(response_lines, function(line) {
  fromJSON(line, simplifyVector = FALSE)
})
by_id <- setNames(responses, vapply(responses, function(x) as.character(x$id), character(1)))
result <- function(key) {
  index <- match(key, keys)
  if (is.na(index)) stop("unknown key ", key)
  response <- by_id[[as.character(index)]]
  if (is.null(response)) stop("missing response for ", key)
  if (!isTRUE(response$ok)) {
    stop(sprintf("%s failed: %s", key, response$error %||% "unknown error"))
  }
  response$result
}
`%||%` <- function(a, b) if (is.null(a)) b else a

cat(sprintf("\nSent %d requests through %s\n\n", length(requests), runner))

# ---- C001 checks -----------------------------------------------------------
for (gene in genes) {
  res <- result(paste0("c001_tt_", gene))
  reference <- stats::t.test(
    dct[[paste0(gene, "_Control_dCt")]],
    dct[[paste0(gene, "_Treatment_dCt")]],
    var.equal = FALSE
  )
  check_close(paste0("C001 ", gene, " Welch t"), num(res$t), unname(reference$statistic))
  check_close(paste0("C001 ", gene, " Welch p"), num(res$p), reference$p.value)
  check_close(paste0("C001 ", gene, " meanDiff (control-treatment)"),
              num(res$meanDiff),
              mean(dct[[paste0(gene, "_Control_dCt")]], na.rm = TRUE) -
                mean(dct[[paste0(gene, "_Treatment_dCt")]], na.rm = TRUE))
}
ui <- result("c001_matrix_ui")
check("C001 UI matrix runs all 66 pairwise comparisons", int(ui$nComparisons) == 66L)
check("C001 UI matrix reports BH family", identical(ui$pAdj, "bh"))
check("C001 UI matrix has no failed comparisons", int(ui$nFailed) == 0L)
paired_matrix <- result("c001_matrix_pairs")
check("C001 pairs matrix has exactly 6 per-gene comparisons", int(paired_matrix$nComparisons) == 6L)
raw_p <- vapply(genes, function(gene) {
  stats::t.test(dct[[paste0(gene, "_Control_dCt")]],
                dct[[paste0(gene, "_Treatment_dCt")]])$p.value
}, numeric(1))
expected_adj <- stats::p.adjust(raw_p, "BH")
got_adj <- vapply(paired_matrix$comparisons, function(x) num(x$pAdj), numeric(1))
check_close("C001 per-gene BH adjustment matches p.adjust", got_adj, expected_adj)

# ---- C002 checks -----------------------------------------------------------
gate_status <- character()
for (pair in primer_pairs) {
  res <- result(paste0("c002_lr_", pair))
  fit <- stats::lm(dil[[paste0(pair, "_Ct")]] ~ log10(dil$Dilution))
  ci <- stats::confint(fit)
  check_close(paste0("C002 ", pair, " slope"), num(res$slope), unname(stats::coef(fit)[2L]))
  check_close(paste0("C002 ", pair, " slope CI"),
              c(num(res$ciSlopeLow), num(res$ciSlopeHigh)), as.numeric(ci[2L, ]))
  gate_status[pair] <- gate_efficiency(num(res$slope), num(res$ciSlopeLow), num(res$ciSlopeHigh))
}
check("C002 EF1A passes the 90-110% CI gate", gate_status[["EF1A"]] == "PASS")
check("C002 steep pair fails the gate", gate_status[["BAD_HIGH"]] == "FAIL")
check("C002 shallow pair fails the gate", gate_status[["BAD_LOW"]] == "FAIL")
check("C002 borderline pair is flagged for review (point in range, CI crosses)",
      gate_status[["BORDERLINE"]] == "REVIEW")
cat("C002 gate statuses:", paste(names(gate_status), gate_status, sep = "="), "\n")

# ---- C003 checks -----------------------------------------------------------
grubbs_reference <- function(x) {
  n <- length(x)
  g <- max(abs(x - mean(x))) / stats::sd(x)
  tcrit <- stats::qt(1 - 0.05 / (2 * n), n - 2)
  critical <- ((n - 1) / sqrt(n)) * sqrt(tcrit^2 / (n - 2 + tcrit^2))
  denom <- (n - 1)^2 - n * g^2
  tstat <- g * sqrt(n * (n - 2) / denom)
  list(g = g, critical = critical,
       p_two = min(1, 2 * n * stats::pt(-tstat, n - 2)),
       p_one = min(1, n * stats::pt(-tstat, n - 2)),
       index = which.max(abs(x - mean(x))))
}
for (rep in c("Ct_Rep1", "Ct_Rep2", "Ct_Rep3")) {
  res <- result(paste0("c003_grubbs_", rep))
  reference <- grubbs_reference(trip[[rep]])
  check_close(paste0("C003 ", rep, " G"), num(res$g), reference$g)
  check_close(paste0("C003 ", rep, " critical"), num(res$critical), reference$critical)
  check_close(paste0("C003 ", rep, " two-sided p"), num(res$p), reference$p_two)
  if (isTRUE(res$isOutlier)) {
    check(paste0("C003 ", rep, " outlier index"), int(res$outlierIndex) == reference$index)
  } else {
    check(paste0("C003 ", rep, " reports no outlier index"), is.null(res$outlierIndex))
  }
}
check("C003 Rep2 flags S07 as the outlier",
      isTRUE(result("c003_grubbs_Ct_Rep2")$isOutlier) &&
        int(result("c003_grubbs_Ct_Rep2")$outlierIndex) == 7L)
check("C003 clean Rep1/Rep3 do not flag an outlier",
      !isTRUE(result("c003_grubbs_Ct_Rep1")$isOutlier) &&
        !isTRUE(result("c003_grubbs_Ct_Rep3")$isOutlier))
nist_ref <- grubbs_reference(nist)
check_close("C003 NIST two-sided p regression", num(result("c003_grubbs_nist_two")$p), nist_ref$p_two)
check_close("C003 one-sided p uses n tail (fixed bug)", num(result("c003_grubbs_nist_one")$p), nist_ref$p_one)
check("C003 one-sided p is half two-sided for symmetric G",
      abs(num(result("c003_grubbs_nist_one")$p) -
            num(result("c003_grubbs_nist_two")$p) / 2) < 1e-12)

# ---- C004 checks -----------------------------------------------------------
mat <- as.matrix(rep_df[time_names])
rownames(mat) <- rep_df$Subject
y <- as.numeric(t(mat))
measure <- factor(rep(time_names, times = nrow(mat)), levels = time_names)
subject <- factor(rep(rownames(mat), each = ncol(mat)))
fit <- stats::aov(y ~ measure + Error(subject / measure))
strata <- summary(fit)
f_ref <- NA_real_
p_ref <- NA_real_
for (stratum in strata) {
  for (tab in stratum) {
    rn <- trimws(rownames(tab))
    if ("measure" %in% rn) {
      f_ref <- unname(tab[match("measure", rn), "F value"])
      p_ref <- unname(tab[match("measure", rn), "Pr(>F)"])
    }
  }
}
anova_res <- result("c004_anova_repeated")
check_close("C004 repeated-measures F", num(anova_res$f), f_ref)
check_close("C004 repeated-measures p", num(anova_res$p), p_ref)
check("C004 sphericity limitation is surfaced",
      grepl("no Greenhouse-Geisser", anova_res$sphericityNote %||% "", fixed = TRUE))
paired_p <- numeric()
for (name in time_names[-1L]) {
  res <- result(paste0("c004_paired_", name))
  reference <- stats::t.test(rep_df$T0, rep_df[[name]], paired = TRUE)
  check_close(paste0("C004 paired t ", name), num(res$t), unname(reference$statistic))
  check_close(paste0("C004 paired p ", name), num(res$p), reference$p.value)
  paired_p[name] <- num(res$p)
}
expected_holm <- stats::p.adjust(paired_p, "holm")
check("C004 manual Holm family has one adjusted value per post-baseline timepoint",
      length(expected_holm) == 5L && all(is.finite(expected_holm)))
cat("C004 manual Holm-adjusted paired p:",
    paste(names(expected_holm), signif(expected_holm, 4), sep = "="), "\n")

# ---- C005 checks -----------------------------------------------------------
chi_values <- numeric()
for (gene in ref_genes) {
  mat <- vapply(ref_conditions, function(condition) ref[[paste0(gene, "_", condition)]], numeric(6))
  reference <- stats::friedman.test(mat)
  res <- result(paste0("c005_friedman_", gene))
  check_close(paste0("C005 ", gene, " Friedman chi2"), num(res$chi2), unname(reference$statistic))
  check_close(paste0("C005 ", gene, " Friedman p"), num(res$p), reference$p.value)
  chi_values[gene] <- num(res$chi2)
}
check("C005 ACTB is the most stable candidate (smallest chi2)",
      names(which.min(chi_values)) == "ACTB")
check("C005 GAPDH drift is significant", num(result("c005_friedman_GAPDH")$p) < 0.05)

# ---- C006 checks -----------------------------------------------------------
ntc_values <- ntc$NTC_Ct[!is.na(ntc$NTC_Ct)]
sample_values <- ntc$Sample_Ct[!is.na(ntc$Sample_Ct)]
reference <- suppressWarnings(stats::wilcox.test(ntc_values, sample_values, paired = FALSE))
res <- result("c006_ntc_mwu")
check("C006 NTC n", int(res$nA) == length(ntc_values))
check("C006 sample n", int(res$nB) == length(sample_values))
check_close("C006 Mann-Whitney U", num(res$u), unname(reference$statistic))
check_close("C006 rank-sum W reconstructed",
            num(res$w), unname(reference$statistic) + length(ntc_values) * (length(ntc_values) + 1) / 2)
check_close("C006 Mann-Whitney p", num(res$p), reference$p.value)
check("C006 flags the NTC well below Ct 35",
      any(ntc_values < 35) && which(ntc_values < 35) == 3L)
check("C006 NTC distribution differs from samples", num(res$p) < 0.05)

# ---- C007 checks -----------------------------------------------------------
ui <- result("c007_matrix_ui")
check("C007 UI matrix computes all 1128 pairs", int(ui$nComparisons) == choose(48, 2))
check("C007 UI matrix no longer aborts on a failed gene", int(ui$nFailed) == 93L)
check("C007 UI matrix reports the failed-comparison count",
      grepl("93 comparison", ui$note %||% "", fixed = TRUE))
ui_p <- vapply(ui$comparisons, function(x) num(x$p), numeric(1))
check("C007 failed comparisons carry NA p", sum(is.na(ui_p)) == 93L)
check("C007 valid UI p-values remain finite", sum(is.finite(ui_p)) == choose(48, 2) - 93L)

screen_pairs <- result("c007_matrix_pairs")
check("C007 pairs matrix has 24 gene comparisons", int(screen_pairs$nComparisons) == 24L)
check("C007 pairs matrix reports one failed gene pair", int(screen_pairs$nFailed) == 1L)
failed_row <- Filter(function(x) !is.null(x$error), screen_pairs$comparisons)
check("C007 failed pair is FAILED and reports NA p",
      length(failed_row) == 1L && is.na(num(failed_row[[1L]]$p)) &&
        grepl("FAILED", paste(failed_row[[1L]]$group1, failed_row[[1L]]$group2), fixed = TRUE))
raw_p <- vapply(screen_genes, function(gene) {
  a <- screen[[paste0(gene, "_Control")]]
  b <- screen[[paste0(gene, "_Treatment")]]
  a <- a[!is.na(a)]
  b <- b[!is.na(b)]
  if (length(a) < 2L || length(b) < 2L) return(NA_real_)
  tryCatch(stats::t.test(a, b)$p.value, error = function(e) NA_real_)
}, numeric(1))
expected_adj <- stats::p.adjust(raw_p, "BH")
got_adj <- vapply(screen_pairs$comparisons, function(x) num(x$pAdj), numeric(1))
check_close("C007 per-gene BH family matches p.adjust with NA for FAILED", got_adj, expected_adj)
valid_hits <- screen_pairs$comparisons[vapply(screen_pairs$comparisons,
                                               function(x) is.null(x$error), logical(1))]
ord <- order(vapply(valid_hits, function(x) num(x$pAdj), numeric(1)))
check("C007 hit list sorts by adjusted p",
      all(diff(vapply(valid_hits[ord], function(x) num(x$pAdj), numeric(1))) >= 0))
top_genes <- sub("_Treatment$", "", vapply(valid_hits[ord][1:6], function(x) x$group1, character(1)))
check("C007 expected strong genes are among the smallest adjusted p",
      all(c("IL6", "CXCL8", "IFNG") %in% top_genes))

# ---- C008 checks -----------------------------------------------------------
res <- result("c008_describe_log2fc")
check_close("C008 log2FC mean", num(res$mean), mean(volcano$log2FC))
check_close("C008 log2FC SD", num(res$sd), stats::sd(volcano$log2FC))
check_close("C008 supplied -log10(p) matches base R",
            volcano$negLog10P, -log10(volcano$p), tol = 1e-5)

# ---- C009 checks -----------------------------------------------------------
control_conc <- -log(1 - counts$PositivePartitions[counts$Condition == "Control"] /
                       counts$TotalPartitions[counts$Condition == "Control"]) / 0.001
treatment_conc <- -log(1 - counts$PositivePartitions[counts$Condition == "Treatment"] /
                         counts$TotalPartitions[counts$Condition == "Treatment"]) / 0.001
check_close("C009 Poisson concentration reconstruction (control)",
            conc$Control_conc, control_conc, tol = 1e-5)
check_close("C009 Poisson concentration reconstruction (treatment)",
            conc$Treatment_conc, treatment_conc, tol = 1e-5)
reference <- stats::t.test(conc$Control_lnConc, conc$Treatment_lnConc, var.equal = FALSE)
res <- result("c009_ttest_log_conc")
check_close("C009 log-concentration Welch t", num(res$t), unname(reference$statistic))
check_close("C009 log-concentration p", num(res$p), reference$p.value)
check("C009 treatment copies are higher", mean(conc$Treatment_conc) > mean(conc$Control_conc))

# ---- C010 checks -----------------------------------------------------------
h3_pct <- 2^(chip$H3K4me3_Ct_Input - chip$H3K4me3_Ct_IP) * chip$DilutionFactor
igg_pct <- 2^(chip$IgG_Ct_Input - chip$IgG_Ct_IP) * chip$DilutionFactor
check_close("C010 percent-input reconstruction (H3K4me3)", chip$H3K4me3_PctInput, h3_pct, tol = 1e-5)
check_close("C010 percent-input reconstruction (IgG)", chip$IgG_PctInput, igg_pct, tol = 1e-5)
reference <- stats::t.test(log10(chip$H3K4me3_PctInput), log10(chip$IgG_PctInput), paired = TRUE)
res <- result("c010_paired_log_pct")
check_close("C010 paired log10 enrichment t", num(res$t), unname(reference$statistic))
check_close("C010 paired log10 enrichment p", num(res$p), reference$p.value)
check_close("C010 paired mean log10 difference", num(res$meanDiff),
            mean(log10(chip$H3K4me3_PctInput) - log10(chip$IgG_PctInput)))

cat(sprintf("\n%d passed, %d failed\n", passes, failures))
if (failures > 0L) quit(status = 1L)
cat("All batch 1 R checks passed.\n")