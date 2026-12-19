#!/usr/bin/env Rscript
# Overnight QA campaign - batch 8: workflows C071-C078 (omics & multi-factor
# designs), from qa/approaches_complex.txt.
#
# Every R-backed analysis is sent through the REAL stdio protocol to
# r/darkn.R, then checked against an independent reconstruction from the raw
# fixtures (base-R t tests, p.adjust, ANOVA, prcomp, chi-square, lme4/emmeans,
# and independent Deming/Passing-Bablok implementations). The application R
# source is never modified.
#
# Run from the repository root:
#   Rscript qa/complex-8/batch8.R

suppressWarnings(suppressMessages(library(jsonlite)))

runner <- "r/darkn.R"
fixture_dir <- "qa/complex-8/fixtures"
out_dir <- "qa/complex-8/out"
if (!file.exists(runner)) stop("run from the repository root: ", runner, " not found")
if (!dir.exists(fixture_dir)) {
  stop("fixtures missing: run node qa/complex-8/make-fixtures.mjs")
}
dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
log_file <- file.path(out_dir, "batch8-r-checks.log")
sink(log_file, split = TRUE)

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
vec <- function(x) vapply(x, num, numeric(1))
mat <- function(x) {
  do.call(rbind, lapply(x, function(row) vapply(row, num, numeric(1))))
}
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
`%||%` <- function(a, b) if (is.null(a)) b else a
group_param <- function(name, values) list(name = name, values = as.numeric(values))
col_param <- function(name, values) list(name = name, values = as.numeric(values))

result_row <- function(rows, field, value) {
  hit <- Filter(function(row) identical(row[[field]], value), rows)
  if (length(hit) == 0L) NULL else hit[[1L]]
}
pair_row <- function(result, g1, g2) {
  hit <- Filter(function(row) {
    identical(row$group1, g1) && identical(row$group2, g2)
  }, result$comparisons %||% list())
  if (length(hit) == 0L) NULL else hit[[1L]]
}

# Pair construction is intentionally independent of src/lib/analysis.ts.
suffix_pairs <- function(names) {
  keys <- sub("_.*$", "", names)
  out <- list()
  for (key in unique(keys)) {
    members <- names[keys == key]
    if (length(members) >= 2L) {
      for (i in seq_len(length(members) - 1L)) {
        for (j in (i + 1L):length(members)) out[[length(out) + 1L]] <- members[c(i, j)]
      }
    }
  }
  out
}
consecutive_pairs <- function(names) {
  if (length(names) < 2L) return(list())
  lapply(seq(1L, length(names) - 1L, by = 2L), function(i) names[c(i, i + 1L)])
}
all_pairs <- function(names) {
  if (length(names) < 2L) return(list())
  cmb <- utils::combn(names, 2L)
  lapply(seq_len(ncol(cmb)), function(j) cmb[, j])
}

check_ttest_matrix <- function(label, result, columns, pairs, p_adjust) {
  check(paste(label, "comparison count"), num(result$nComparisons) == length(pairs))
  check(paste(label, "no failed comparisons"), num(result$nFailed) == 0)
  check(paste(label, "adjustment label"), identical(result$pAdj, p_adjust))
  p_raw <- numeric(length(pairs))
  mean_diff <- numeric(length(pairs))
  for (j in seq_along(pairs)) {
    x <- columns[[pairs[[j]][1L]]]
    y <- columns[[pairs[[j]][2L]]]
    test <- stats::t.test(x, y, var.equal = FALSE)
    p_raw[j] <- test$p.value
    mean_diff[j] <- mean(x) - mean(y)
  }
  r_method <- switch(
    p_adjust,
    bh = "BH", fdr = "fdr", by = "BY", holm = "holm",
    hochberg = "hochberg", bonferroni = "bonferroni", none = "none",
    stop("unsupported independent p.adjust method: ", p_adjust)
  )
  p_adj <- stats::p.adjust(p_raw, method = r_method)
  out_p <- vec(lapply(result$comparisons, function(row) row$p))
  out_adj <- vec(lapply(result$comparisons, function(row) row$pAdj))
  out_diff <- vec(lapply(result$comparisons, function(row) row$meanDiff))
  check_close(paste(label, "raw p vector"), out_p, p_raw, 2e-8)
  check_close(paste(label, "adjusted p vector"), out_adj, p_adj, 2e-8)
  check_close(paste(label, "mean-difference vector"), out_diff, mean_diff, 2e-8)
  first <- result$comparisons[[1L]]
  check(paste(label, "first pair labels"),
        identical(first$group1, pairs[[1L]][2L]) &&
          identical(first$group2, pairs[[1L]][1L]))
}

check_pca <- function(label, result, input_matrix, unit_scale = TRUE) {
  fit <- stats::prcomp(input_matrix, center = TRUE, scale. = unit_scale)
  variance <- fit$sdev^2
  prop <- variance / sum(variance)
  check(paste(label, "observations"), num(result$nObs) == nrow(input_matrix))
  check(paste(label, "used observations"), num(result$nUsed) == nrow(input_matrix))
  check_close(paste(label, "sdev"), vec(result$sdev), as.numeric(fit$sdev), 2e-8)
  check_close(paste(label, "proportion variance"), vec(result$propVar), prop, 2e-8)
  check_close(paste(label, "cumulative variance"), vec(result$cumVar), cumsum(prop), 2e-8)
  load_names <- vapply(result$loadings, function(row) as.character(row$varName), character(1))
  check(paste(label, "loading names"), identical(load_names, colnames(input_matrix)))
  pc_count <- ncol(fit$rotation)
  load_mat <- do.call(rbind, lapply(result$loadings, function(row) {
    vapply(paste0("pc", seq_len(pc_count)), function(name) num(row[[name]]), numeric(1))
  }))
  check_close(paste(label, "loadings"), as.numeric(load_mat),
              as.numeric(unname(fit$rotation)), 2e-7)
  score_pc <- min(5L, ncol(fit$x))
  score_mat <- do.call(rbind, lapply(result$scores, function(row) {
    vapply(paste0("pc", seq_len(score_pc)), function(name) num(row[[name]]), numeric(1))
  }))
  obs_index <- vec(lapply(result$scores, function(row) row$obsIndex))
  check(paste(label, "score observation indices"),
        identical(as.integer(obs_index), seq_len(nrow(input_matrix))))
  check_close(paste(label, "scores"), as.numeric(score_mat),
              as.numeric(unname(fit$x[, seq_len(score_pc), drop = FALSE])), 2e-7)
}

# Independent Passing-Bablok implementation (pairwise slope angles, rank
# shift, shifted order statistic, and rank CI), matching the published mcr
# convention. Validated by batch 2 against mcr 1.3.3.1 reference values.
pb_reference <- function(x, y, level = 0.95) {
  n <- length(x)
  lens <- (n - 1L):1L
  left <- rep.int(seq_len(n - 1L), lens)
  right <- sequence(lens) + left
  dx <- x[right] - x[left]
  dy <- y[right] - y[left]
  positive <- suppressWarnings(stats::cor(x, y, method = "kendall")) >= 0
  eps <- 1e-12
  vertical <- abs(dx) < eps * (abs(x[right]) + abs(x[left])) / 2
  angles <- numeric(length(dx))
  angles[!vertical] <- atan(dy[!vertical] / dx[!vertical])
  angles[vertical] <- if (positive) pi / 2 else -pi / 2
  n_all <- length(angles)
  n_neg <- sum(angles <= -pi / 4)
  n_neg2 <- sum(angles < -pi / 4)
  n_pos <- sum(angles >= pi / 4)
  n_pos2 <- sum(angles > pi / 4)
  offset <- if (positive) n_neg + n_neg2 else -(n_pos + n_pos2)
  shifted_n <- n_all + offset
  sorted_angles <- sort(angles)
  shifted_median <- function(count) {
    half <- (count + 1L) %/% 2L
    if (count %% 2L == 0L) {
      tan((sorted_angles[half] + sorted_angles[half + 1L]) / 2)
    } else {
      tan(sorted_angles[half])
    }
  }
  slope <- shifted_median(shifted_n)
  alpha <- 1 - level
  d_conf <- floor(
    stats::qnorm(1 - alpha / 2) *
      sqrt(n * (n - 1) * (2 * n + 5) / 18) + 0.5
  )
  ci_rank <- function(count) {
    item <- (count + 1L) %/% 2L
    if (count %% 2L == 0L) {
      tan((sorted_angles[item] + sorted_angles[item + 1L]) / 2)
    } else {
      tan(sorted_angles[item])
    }
  }
  lower_rank <- n_all - d_conf + offset
  upper_rank <- n_all + d_conf + offset
  lowest_index <- if (positive) {
    2 * (n_neg - n_neg2) + 1
  } else {
    2 * (n_pos - n_pos2) + 1
  }
  slope_low <- if ((lower_rank + 1L) %/% 2L >= lowest_index) {
    ci_rank(lower_rank)
  } else {
    NA_real_
  }
  slope_high <- if ((upper_rank + 1L) %/% 2L <= n_all) {
    ci_rank(upper_rank)
  } else {
    NA_real_
  }
  if (is.na(slope_low) || is.na(slope_high)) {
    slope_low <- NA_real_
    slope_high <- NA_real_
  }
  intercept <- stats::median(y - slope * x)
  intercept_low <- if (is.na(slope_high)) NA_real_ else stats::median(y - slope_high * x)
  intercept_high <- if (is.na(slope_low)) NA_real_ else stats::median(y - slope_low * x)
  list(slope = slope, intercept = intercept,
       ciSlopeLow = slope_low, ciSlopeHigh = slope_high,
       ciInterceptLow = intercept_low, ciInterceptHigh = intercept_high,
       nSlopes = n_all)
}

deming_reference <- function(x, y, lambda = 1, level = 0.95) {
  n <- length(x)
  mx <- mean(x)
  my <- mean(y)
  u <- sum((x - mx)^2)
  q <- sum((y - my)^2)
  p <- sum((x - mx) * (y - my))
  slope <- (lambda * q - u + sqrt((u - lambda * q)^2 + 4 * lambda * p^2)) /
    (2 * lambda * p)
  intercept <- my - slope * mx
  r <- p / sqrt(u * q)
  se_slope <- sqrt(slope^2 * ((1 - r^2) / r^2) / (n - 2))
  se_intercept <- sqrt(se_slope^2 * sum(x^2) / n)
  crit <- stats::qt((1 + level) / 2, n - 2)
  list(slope = slope, intercept = intercept,
       ciSlopeLow = slope - crit * se_slope,
       ciSlopeHigh = slope + crit * se_slope,
       ciInterceptLow = intercept - crit * se_intercept,
       ciInterceptHigh = intercept + crit * se_intercept)
}

# ---- C071: RNA-seq subset validation --------------------------------------
c071 <- read_fixture("c071_rnaseq_normalized_counts.csv")
c071_genes <- sprintf("G%02d", 1:20)
c071_conditions <- c("Control", "Treated")
c071_columns <- list()
for (gene in c071_genes) {
  for (condition in c071_conditions) {
    values <- c071$NormalizedCount[
      c071$Gene == gene & c071$Condition == condition
    ]
    c071_columns[[paste0(gene, "_", condition)]] <- log2(values)
  }
}
c071_names <- names(c071_columns)
add_req("c071_suffix", "ttestMatrix", list(
  columns = lapply(c071_names, function(name) col_param(name, c071_columns[[name]])),
  pairs = suffix_pairs(c071_names), welch = TRUE, ciWidth = 95, pAdj = "bh"
))
add_req("c071_consecutive", "ttestMatrix", list(
  columns = lapply(c071_names, function(name) col_param(name, c071_columns[[name]])),
  pairs = consecutive_pairs(c071_names), welch = TRUE, ciWidth = 95, pAdj = "bh"
))
add_req("c071_all", "ttestMatrix", list(
  columns = lapply(c071_names, function(name) col_param(name, c071_columns[[name]])),
  welch = TRUE, ciWidth = 95, pAdj = "bh"
))

# ---- C072: targeted metabolomics ------------------------------------------
c072 <- read_fixture("c072_metabolomics_peak_areas.csv")
c072_metabolites <- sprintf("M%02d", 1:8)
c072_batches <- c("B1", "B2", "B3")
c072_ratios <- lapply(c072_metabolites, function(metabolite) {
  (c072[[paste0(metabolite, "_Area")]] / c072$IS_Area) * 100000
})
names(c072_ratios) <- c072_metabolites
raw_batch_groups <- lapply(c072_batches, function(batch) {
  group_param(batch, c072$M01_Area[c072$Batch == batch])
})
ratio_batch_groups <- lapply(c072_batches, function(batch) {
  group_param(batch, c072_ratios$M01[c072$Batch == batch])
})
add_req("c072_raw_batch_anova", "anovaOne", list(
  groups = raw_batch_groups, ciWidth = 95
))
add_req("c072_batch_anova", "anovaOne", list(
  groups = ratio_batch_groups, ciWidth = 95
))
add_req("c072_twoway", "anovaTwo", list(
  values = c072_ratios$M01, factorA = c072$Batch, factorB = c072$Group
))
add_req("c072_pca", "pca", list(
  columns = lapply(c072_metabolites, function(name) {
    col_param(paste0(name, "_per_IS"), c072_ratios[[name]])
  }),
  scale = "unit"
))

# ---- C073: lipidomics PCA --------------------------------------------------
c073 <- read_fixture("c073_lipidomics_12x40.csv")
c073_lipids <- sprintf("L%02d", 1:40)
add_req("c073_pca", "pca", list(
  columns = lapply(c073_lipids, function(name) col_param(name, c073[[name]])),
  scale = "unit"
))

# ---- C074: label-free proteomics ------------------------------------------
c074 <- read_fixture("c074_proteomics_intensities.csv")
c074_proteins <- sprintf("P%02d", 1:24)
c074_columns <- list()
for (protein in c074_proteins) {
  for (condition in c071_conditions) {
    values <- c074$Intensity[
      c074$Protein == protein & c074$Condition == condition
    ]
    c074_columns[[paste0(protein, "_", condition)]] <- log2(values)
  }
}
c074_names <- names(c074_columns)
add_req("c074_suffix", "ttestMatrix", list(
  columns = lapply(c074_names, function(name) col_param(name, c074_columns[[name]])),
  pairs = suffix_pairs(c074_names), welch = TRUE, ciWidth = 95, pAdj = "bh"
))
add_req("c074_all", "ttestMatrix", list(
  columns = lapply(c074_names, function(name) col_param(name, c074_columns[[name]])),
  welch = TRUE, ciWidth = 95, pAdj = "bh"
))

# ---- C075: phosphoproteomics time course ----------------------------------
c075 <- read_fixture("c075_phospho_timecourse.csv")
c075_sites <- sprintf("S%02d", 1:8)
c075_times <- c(0, 5, 15, 30, 60, 120)
c075_subjects <- sprintf("Subj%d", 1:4)
for (site in c075_sites) {
  site_df <- c075[c075$Site == site, ]
  wide_values <- lapply(c075_times, function(time) {
    vapply(c075_subjects, function(subject) {
      log2(site_df$Intensity[
        site_df$Subject == subject & site_df$Time_min == time
      ])
    }, numeric(1))
  })
  groups <- lapply(seq_along(c075_times), function(i) {
    group_param(paste0("T", c075_times[i]), wide_values[[i]])
  })
  add_req(paste0("c075_rm_", site), "anovaRepeated", list(
    groups = groups, subjectIds = c075_subjects
  ))
  add_req(paste0("c075_mixed_", site), "mixedModel", list(
    y = log2(site_df$Intensity),
    group = paste0("T", site_df$Time_min),
    subject = site_df$Subject
  ))
}

# ---- C076: 16S relative abundance -----------------------------------------
c076 <- read_fixture("c076_16s_counts.csv")
c076_phyla <- c("Firmicutes", "Bacteroidetes", "Proteobacteria",
                 "Actinobacteria", "Verrucomicrobia")
c076_treatments <- c("Control", "Antibiotic", "Probiotic")
count_matrix <- as.matrix(c076[, c076_phyla])
totals <- rowSums(count_matrix)
proportions <- count_matrix / totals
control_idx <- which(c076$Treatment == "Control")
control_composition <- colMeans(proportions[control_idx, , drop = FALSE])
pooled <- lapply(c076_treatments, function(treatment) {
  colSums(count_matrix[c076$Treatment == treatment, , drop = FALSE])
})
names(pooled) <- c076_treatments
for (treatment in c076_treatments) {
  add_req(paste0("c076_gof_", treatment), "gofChisq", list(
    observed = as.numeric(pooled[[treatment]]),
    expected = as.numeric(control_composition),
    expectedType = "auto"
  ))
}
add_req("c076_gof_scaled_x10", "gofChisq", list(
  observed = as.numeric(pooled$Control * 10),
  expected = as.numeric(control_composition),
  expectedType = "auto"
))
add_req("c076_gof_proportions_raw", "gofChisq", list(
  observed = as.numeric(control_composition),
  expected = as.numeric(control_composition),
  expectedType = "auto"
))
dominant <- c076_phyla[max.col(count_matrix, ties.method = "first")]
row_levels <- sort(unique(c076$Treatment))
col_levels <- sort(unique(dominant))
contingency <- table(
  factor(c076$Treatment, levels = row_levels),
  factor(dominant, levels = col_levels)
)
contingency_rows <- lapply(seq_len(nrow(contingency)), function(i) {
  as.numeric(contingency[i, ])
})
add_req("c076_contingency", "contingency", list(matrix = contingency_rows))

# ---- C077: cross-platform validation --------------------------------------
c077 <- read_fixture("c077_cross_platform_log2fc.csv")
add_req("c077_paired", "ttestPaired", list(
  a = c077$Microarray_log2FC, b = c077$qPCR_log2FC, tails = 2, ciWidth = 95
))
add_req("c077_deming", "deming", list(
  a = c077$Microarray_log2FC, b = c077$qPCR_log2FC,
  errorRatio = 1, ciWidth = 95
))
add_req("c077_pb", "passingBablok", list(
  a = c077$Microarray_log2FC, b = c077$qPCR_log2FC, ciWidth = 95
))
add_req("c077_ba", "blandAltman", list(
  a = c077$Microarray_log2FC, b = c077$qPCR_log2FC, ciWidth = 95
))

# ---- C078: flow panel screening -------------------------------------------
c078 <- read_fixture("c078_flow_panel.csv")
c078_markers <- c("CD3", "CD4", "CD8", "CD19", "CD56", "HLADR", "PD1", "Ki67")
c078_columns <- list()
for (marker in c078_markers) {
  for (group in c("Control", "Treated")) {
    values <- c078[[marker]][c078$Group == group]
    c078_columns[[paste0(marker, "_", group)]] <- log2(values)
  }
}
c078_names <- names(c078_columns)
add_req("c078_holm", "ttestMatrix", list(
  columns = lapply(c078_names, function(name) col_param(name, c078_columns[[name]])),
  pairs = suffix_pairs(c078_names), welch = TRUE, ciWidth = 95, pAdj = "holm"
))

# ---- run the real stdio runner --------------------------------------------
req_file <- tempfile(fileext = ".jsonl")
resp_file <- tempfile(fileext = ".jsonl")
err_file <- tempfile(fileext = ".log")
on.exit(unlink(c(req_file, resp_file, err_file)), add = TRUE)
writeLines(vapply(requests, function(request) {
  jsonlite::toJSON(request, auto_unbox = TRUE, digits = NA,
                   na = "null", null = "null")
}, character(1)), req_file)
status <- system2("Rscript", shQuote(runner),
                  stdin = req_file, stdout = resp_file, stderr = err_file)
if (status != 0L) {
  cat("FATAL: R runner exited with status", status, "\n")
  cat(readLines(err_file, warn = FALSE), sep = "\n")
  sink()
  quit(status = 1L)
}
response_lines <- readLines(resp_file, warn = FALSE)
responses <- lapply(response_lines, function(line) {
  jsonlite::fromJSON(line, simplifyVector = FALSE)
})
by_id <- setNames(
  responses,
  vapply(responses, function(x) as.character(x$id), character(1))
)
response_for <- function(key) {
  index <- match(key, keys)
  if (is.na(index)) stop("unknown key ", key)
  response <- by_id[[as.character(index)]]
  if (is.null(response)) stop("missing response for ", key)
  response
}
result <- function(key) {
  response <- response_for(key)
  if (!isTRUE(response$ok)) {
    stop(sprintf("%s failed: %s", key, response$error %||% "unknown error"))
  }
  response$result
}

cat(sprintf("Sent %d requests through %s\n\n", length(requests), runner))

# ---- C071 checks -----------------------------------------------------------
check_ttest_matrix("C071 suffix BH", result("c071_suffix"),
                   c071_columns, suffix_pairs(c071_names), "bh")
check_ttest_matrix("C071 consecutive BH", result("c071_consecutive"),
                   c071_columns, consecutive_pairs(c071_names), "bh")
check_ttest_matrix("C071 all-pairs BH", result("c071_all"),
                   c071_columns, all_pairs(c071_names), "bh")
check("C071 all-pairs family is 780",
      num(result("c071_all")$nComparisons) == 780)
g02_suffix <- pair_row(result("c071_suffix"), "G02_Treated", "G02_Control")
g02_all <- pair_row(result("c071_all"), "G02_Treated", "G02_Control")
check("C071 G02 suffix significant", num(g02_suffix$pAdj) < 0.05)
check("C071 G02 adjusted p changes with family",
      !isTRUE(all.equal(num(g02_suffix$pAdj), num(g02_all$pAdj))))
g03_suffix <- pair_row(result("c071_suffix"), "G03_Treated", "G03_Control")
check("C071 published-only G03 is not significant", num(g03_suffix$pAdj) > 0.05)

# ---- C072 checks -----------------------------------------------------------
raw_batch_fit <- summary(stats::aov(
  value ~ batch,
  data = data.frame(
    value = unlist(lapply(c072_batches, function(batch) {
      c072$M01_Area[c072$Batch == batch]
    })),
    batch = factor(rep(c072_batches, each = sum(c072$Batch == "B1")))
  )
))[[1L]]
ratio_batch_fit <- summary(stats::aov(
  value ~ batch,
  data = data.frame(
    value = unlist(lapply(c072_batches, function(batch) {
      c072_ratios$M01[c072$Batch == batch]
    })),
    batch = factor(rep(c072_batches, each = sum(c072$Batch == "B1")))
  )
))[[1L]]
raw_anova <- result("c072_raw_batch_anova")
ratio_anova <- result("c072_batch_anova")
check_close("C072 raw M01 batch F", num(raw_anova$f),
            unname(raw_batch_fit[1L, "F value"]))
check_close("C072 raw M01 batch p", num(raw_anova$p),
            unname(raw_batch_fit[1L, "Pr(>F)"]))
check_close("C072 IS-normalized M01 batch F", num(ratio_anova$f),
            unname(ratio_batch_fit[1L, "F value"]))
check_close("C072 IS-normalized M01 batch p", num(ratio_anova$p),
            unname(ratio_batch_fit[1L, "Pr(>F)"]))
check("C072 raw batch effect is significant", num(raw_anova$p) < 0.05)
check("C072 normalization removes M01 batch effect", num(ratio_anova$p) > 0.05)
two_way <- result("c072_twoway")
two_ref <- stats::anova(stats::aov(
  value ~ batch * group,
  data = data.frame(
    value = c072_ratios$M01,
    batch = factor(c072$Batch),
    group = factor(c072$Group)
  )
))
two_rows <- two_way$rows
batch_row <- result_row(two_rows, "source", "A")
group_row <- result_row(two_rows, "source", "B")
interaction_row <- result_row(two_rows, "source", "A:B interaction")
check("C072 two-way rows exist",
      !is.null(batch_row) && !is.null(group_row) && !is.null(interaction_row))
check_close("C072 two-way batch p", num(batch_row$p),
            unname(two_ref["batch", "Pr(>F)"]))
check_close("C072 two-way group p", num(group_row$p),
            unname(two_ref["group", "Pr(>F)"]))
check_close("C072 two-way interaction p", num(interaction_row$p),
            unname(two_ref["batch:group", "Pr(>F)"]))
check("C072 two-way group effect is significant", num(group_row$p) < 0.05)
c072_matrix <- do.call(cbind, c072_ratios)
colnames(c072_matrix) <- paste0(c072_metabolites, "_per_IS")
check_pca("C072 unit-scaled metabolite PCA", result("c072_pca"), c072_matrix, TRUE)

# ---- C073 checks -----------------------------------------------------------
c073_matrix <- as.matrix(c073[, c073_lipids])
check_pca("C073 unit-scaled lipid PCA", result("c073_pca"), c073_matrix, TRUE)
check("C073 first three PCs explain over 90%",
      sum(vec(result("c073_pca")$propVar)[1:3]) > 0.90)

# ---- C074 checks -----------------------------------------------------------
check_ttest_matrix("C074 protein-wise BH", result("c074_suffix"),
                   c074_columns, suffix_pairs(c074_names), "bh")
check_ttest_matrix("C074 all-pairs BH", result("c074_all"),
                   c074_columns, all_pairs(c074_names), "bh")
check("C074 protein-wise family is 24",
      num(result("c074_suffix")$nComparisons) == 24)
check("C074 all-pairs family is 1128",
      num(result("c074_all")$nComparisons) == 1128)
for (protein in c("P02", "P06", "P09", "P14", "P18", "P23")) {
  row <- pair_row(result("c074_suffix"), paste0(protein, "_Treated"),
                  paste0(protein, "_Control"))
  check(paste("C074", protein, "BH hit"), num(row$pAdj) < 0.05)
}

# ---- C075 checks -----------------------------------------------------------
for (site in c075_sites) {
  site_df <- c075[c075$Site == site, ]
  wide_values <- lapply(c075_times, function(time) {
    vapply(c075_subjects, function(subject) {
      log2(site_df$Intensity[
        site_df$Subject == subject & site_df$Time_min == time
      ])
    }, numeric(1))
  })
  wide <- do.call(cbind, wide_values)
  colnames(wide) <- paste0("T", c075_times)
  rownames(wide) <- c075_subjects
  long <- data.frame(
    value = as.numeric(t(wide)),
    measure = factor(rep(colnames(wide), times = nrow(wide)),
                     levels = colnames(wide)),
    subject = factor(rep(rownames(wide), each = ncol(wide)),
                     levels = rownames(wide))
  )
  fit_rep <- stats::aov(value ~ measure + Error(subject/measure), data = long)
  strata <- summary(fit_rep)
  measure_tab <- NULL
  for (stratum in strata) {
    for (tab in stratum) {
      if ("measure" %in% trimws(rownames(tab))) measure_tab <- tab
    }
  }
  rm_result <- result(paste0("c075_rm_", site))
  check_close(paste("C075", site, "repeated F"), num(rm_result$f),
              unname(measure_tab["measure", "F value"]))
  check_close(paste("C075", site, "repeated p"), num(rm_result$p),
              unname(measure_tab["measure", "Pr(>F)"]))
  check_close(paste("C075", site, "repeated df2"), num(rm_result$df2),
              unname(measure_tab["Residuals", "Df"]))

  group_levels <- sort(unique(paste0("T", site_df$Time_min)))
  subject_levels <- sort(unique(site_df$Subject))
  dat <- data.frame(
    y = log2(site_df$Intensity),
    group = factor(paste0("T", site_df$Time_min), levels = group_levels),
    subject = factor(site_df$Subject, levels = subject_levels)
  )
  fit_mixed <- lme4::lmer(y ~ group + (1 | subject), data = dat, REML = TRUE)
  mixed_result <- result(paste0("c075_mixed_", site))
  jt <- as.data.frame(emmeans::joint_tests(fit_mixed))
  jt_row <- jt[jt[["model term"]] == "group", , drop = FALSE]
  check(paste("C075", site, "mixed group-effect row"), nrow(jt_row) == 1L)
  check_close(paste("C075", site, "mixed F"),
              num(mixed_result$groupEffect$f), unname(jt_row[["F.ratio"]]))
  check_close(paste("C075", site, "mixed p"),
              num(mixed_result$groupEffect$p), unname(jt_row[["p.value"]]))
  check_close(paste("C075", site, "mixed AIC"), num(mixed_result$aic),
              unname(stats::AIC(fit_mixed)))
  check_close(paste("C075", site, "mixed BIC"), num(mixed_result$bic),
              unname(stats::BIC(fit_mixed)))
  vc <- as.data.frame(lme4::VarCorr(fit_mixed))
  check_close(paste("C075", site, "subject variance"),
              num(mixed_result$varSubject),
              vc$vcov[vc$grp == "subject" & vc$var1 == "(Intercept)"])
  check_close(paste("C075", site, "residual variance"),
              num(mixed_result$varResidual), vc$vcov[vc$grp == "Residual"])
  check(paste("C075", site, "mixed dimensions"),
        num(mixed_result$n) == 24 && num(mixed_result$nSubjects) == 4 &&
          num(mixed_result$nGroups) == 6)
  check_close(paste("C075", site, "repeated and mixed p agree"),
              num(rm_result$p), num(mixed_result$groupEffect$p), 2e-3)
  if (site %in% c("S06", "S07", "S08")) {
    check(paste("C075", site, "null profile remains non-significant"),
          num(rm_result$p) > 0.05 && num(mixed_result$groupEffect$p) > 0.05)
  } else {
    check(paste("C075", site, "changing profile is significant"),
          num(rm_result$p) < 0.05 && num(mixed_result$groupEffect$p) < 0.05)
  }
}

# ---- C076 checks -----------------------------------------------------------
gof_reference <- function(observed, probabilities) {
  total <- sum(observed)
  expected <- probabilities * total
  statistic <- sum((observed - expected)^2 / expected)
  df <- length(observed) - 1L
  list(expected = expected, chiSq = statistic, df = df,
       p = stats::pchisq(statistic, df = df, lower.tail = FALSE),
       residuals = (observed - expected) / sqrt(expected),
       total = total)
}
for (treatment in c076_treatments) {
  gof <- result(paste0("c076_gof_", treatment))
  ref <- gof_reference(as.numeric(pooled[[treatment]]), control_composition)
  check(paste("C076", treatment, "expected type"),
        identical(gof$expectedType, "probabilities"))
  check_close(paste("C076", treatment, "GOF expected"), vec(gof$expected),
              as.numeric(ref$expected), 2e-8)
  check_close(paste("C076", treatment, "GOF chi-square"), num(gof$chiSq),
              ref$chiSq, 2e-8)
  check_close(paste("C076", treatment, "GOF p"), num(gof$p), ref$p, 2e-8)
  check_close(paste("C076", treatment, "GOF residuals"),
              vec(gof$residuals), as.numeric(ref$residuals), 2e-8)
  check(paste("C076", treatment, "GOF total"), num(gof$total) == ref$total)
  if (treatment == "Control") {
    check("C076 control composition is consistent at 5%", num(gof$p) > 0.05)
  } else {
    check(paste("C076", treatment, "composition differs"), num(gof$p) < 0.05)
  }
}
scaled <- result("c076_gof_scaled_x10")
control_gof <- result("c076_gof_Control")
check_close("C076 tenfold counts scale chi-square tenfold",
            num(scaled$chiSq), num(control_gof$chiSq) * 10, 2e-8)
check("C076 tenfold counts reduce p", num(scaled$p) < num(control_gof$p))
raw_prop <- response_for("c076_gof_proportions_raw")
check("C076 raw proportions are rejected", !isTRUE(raw_prop$ok))
check("C076 raw proportion error mentions integer counts",
      grepl("integer counts", raw_prop$error %||% "", ignore.case = TRUE))
cont_result <- result("c076_contingency")
cont_ref <- suppressWarnings(stats::chisq.test(contingency))
check_close("C076 dominant-phylum chi-square", num(cont_result$chi2),
            unname(cont_ref$statistic), 2e-8)
check_close("C076 dominant-phylum p", num(cont_result$p),
            unname(cont_ref$p.value), 2e-8)
check_close("C076 dominant-phylum expected counts",
            as.numeric(mat(cont_result$expectedCounts)),
            as.numeric(unname(cont_ref$expected)), 2e-8)
check("C076 dominant-phylum association is significant",
      num(cont_result$p) < 0.05)

# ---- C077 checks -----------------------------------------------------------
paired <- result("c077_paired")
paired_ref <- stats::t.test(c077$Microarray_log2FC, c077$qPCR_log2FC,
                            paired = TRUE)
check_close("C077 paired t", num(paired$t), unname(paired_ref$statistic))
check_close("C077 paired p", num(paired$p), paired_ref$p.value)
check_close("C077 paired mean difference", num(paired$meanDiff),
            mean(c077$Microarray_log2FC - c077$qPCR_log2FC))
deming <- result("c077_deming")
deming_ref <- deming_reference(c077$Microarray_log2FC, c077$qPCR_log2FC)
check_close("C077 Deming slope", num(deming$slope), deming_ref$slope)
check_close("C077 Deming intercept", num(deming$intercept), deming_ref$intercept)
check_close("C077 Deming slope CI low", num(deming$ciSlopeLow),
            deming_ref$ciSlopeLow)
check_close("C077 Deming slope CI high", num(deming$ciSlopeHigh),
            deming_ref$ciSlopeHigh)
check_close("C077 Deming intercept CI low", num(deming$ciInterceptLow),
            deming_ref$ciInterceptLow)
check_close("C077 Deming intercept CI high", num(deming$ciInterceptHigh),
            deming_ref$ciInterceptHigh)
check_close("C077 Deming fitted", vec(deming$fitted),
            deming_ref$intercept + deming_ref$slope * c077$Microarray_log2FC,
            2e-8)
pb <- result("c077_pb")
pb_ref <- pb_reference(c077$Microarray_log2FC, c077$qPCR_log2FC)
check_close("C077 Passing-Bablok slope", num(pb$slope), pb_ref$slope)
check_close("C077 Passing-Bablok intercept", num(pb$intercept), pb_ref$intercept)
check_close("C077 Passing-Bablok slope CI low", num(pb$ciSlopeLow),
            pb_ref$ciSlopeLow)
check_close("C077 Passing-Bablok slope CI high", num(pb$ciSlopeHigh),
            pb_ref$ciSlopeHigh)
check_close("C077 Passing-Bablok intercept CI low", num(pb$ciInterceptLow),
            pb_ref$ciInterceptLow)
check_close("C077 Passing-Bablok intercept CI high", num(pb$ciInterceptHigh),
            pb_ref$ciInterceptHigh)
check("C077 Passing-Bablok slope count", num(pb$nSlopes) == 66)
ba <- result("c077_ba")
d <- c077$Microarray_log2FC - c077$qPCR_log2FC
m <- (c077$Microarray_log2FC + c077$qPCR_log2FC) / 2
mean_d <- mean(d)
sd_d <- stats::sd(d)
check_close("C077 Bland-Altman bias", num(ba$meanDiff), mean_d)
check_close("C077 Bland-Altman SD", num(ba$sdDiff), sd_d)
check_close("C077 Bland-Altman lower LoA", num(ba$loaLow), mean_d - 1.96 * sd_d)
check_close("C077 Bland-Altman upper LoA", num(ba$loaHigh), mean_d + 1.96 * sd_d)
check_close("C077 Bland-Altman bias CI low", num(ba$ciLow),
            paired_ref$conf.int[1L])
check_close("C077 Bland-Altman bias CI high", num(ba$ciHigh),
            paired_ref$conf.int[2L])
check_close("C077 Bland-Altman pair means",
            vec(lapply(ba$pairs, function(row) row$mean)), m, 2e-8)
check_close("C077 Bland-Altman pair differences",
            vec(lapply(ba$pairs, function(row) row$diff)), d, 2e-8)
check("C077 Bland-Altman LoA brackets zero",
      num(ba$loaLow) < 0 && num(ba$loaHigh) > 0)

# ---- C078 checks -----------------------------------------------------------
check_ttest_matrix("C078 marker-wise Holm", result("c078_holm"),
                   c078_columns, suffix_pairs(c078_names), "holm")
check("C078 family is 8", num(result("c078_holm")$nComparisons) == 8)
for (marker in c("CD8", "PD1", "Ki67")) {
  row <- pair_row(result("c078_holm"), paste0(marker, "_Treated"),
                  paste0(marker, "_Control"))
  check(paste("C078", marker, "Holm hit"), num(row$pAdj) < 0.05)
}
for (marker in c("CD3", "CD56")) {
  row <- pair_row(result("c078_holm"), paste0(marker, "_Treated"),
                  paste0(marker, "_Control"))
  check(paste("C078", marker, "not significant"), num(row$pAdj) > 0.05)
}

# ---- machine-readable evidence --------------------------------------------
r_summary <- list(
  requests = length(requests),
  checks = passes + failures,
  passed = passes,
  failed = failures,
  log = log_file,
  completedAt = format(Sys.time(), "%Y-%m-%dT%H:%M:%SZ", tz = "UTC")
)
jsonlite::write_json(r_summary, file.path(out_dir, "r-checks.json"),
                     auto_unbox = TRUE, pretty = TRUE, na = "null")
summary_path <- file.path(out_dir, "summary.json")
if (file.exists(summary_path)) {
  summary <- tryCatch(
    jsonlite::fromJSON(summary_path, simplifyVector = FALSE),
    error = function(err) list()
  )
  summary$rIndependent <- r_summary
  jsonlite::write_json(summary, summary_path,
                       auto_unbox = TRUE, pretty = TRUE, na = "null")
}

cat(sprintf("\n%d checks, %d failures\n", passes + failures, failures))
if (failures > 0L) {
  sink()
  quit(status = 1L)
}
cat("All batch-8 independent R checks passed.\n")
sink()
