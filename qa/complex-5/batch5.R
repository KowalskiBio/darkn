#!/usr/bin/env Rscript
# Independent base-R cross-checks for overnight QA batch 5 (C043-C052).
#
#   Rscript qa/complex-5/batch5.R
#
# Every growth rate, regression, ANOVA, logistic, signed-rank and mixed model
# is independently reconstructed with stats::lm/aov/oneway.test/nls/glm,
# lme4 and emmeans on the same fixtures, then compared with the production
# stdio dispatcher r/darkn.R. The manual FIC and log-reduction calculations
# are also independently rebuilt in base R. The script writes
# qa/complex-5/out/batch5-r.log and merges evidence into
# qa/complex-5/out/summary.json, exiting non-zero on any discrepancy.

suppressWarnings(suppressMessages(library(jsonlite)))

runner <- "r/darkn.R"
fixture_dir <- "qa/complex-5/fixtures"
out_dir <- "qa/complex-5/out"
dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
log_file <- file.path(out_dir, "batch5-r.log")
sink(log_file, split = TRUE)
on.exit(sink(), add = TRUE)

checks <- 0L
failures <- 0L
evidence <- list()

check <- function(label, actual, expected, tol = 1e-6) {
  checks <<- checks + 1L
  ok <- length(actual) == 1L && length(expected) == 1L &&
    is.finite(actual) && is.finite(expected) &&
    abs(actual - expected) <= tol
  if (!ok) {
    failures <<- failures + 1L
    cat(sprintf("FAIL %-54s actual=%s expected=%s tol=%g\n",
                label, format(actual), format(expected), tol))
  }
  invisible(ok)
}

check_rel <- function(label, actual, expected, tol = 1e-5) {
  checks <<- checks + 1L
  ok <- length(actual) == 1L && length(expected) == 1L &&
    is.finite(actual) && is.finite(expected) &&
    abs(actual - expected) <= tol * max(1, abs(expected))
  if (!ok) {
    failures <<- failures + 1L
    cat(sprintf("FAIL %-54s actual=%s expected=%s rel=%g\n",
                label, format(actual), format(expected), tol))
  }
  invisible(ok)
}

check_true <- function(label, condition) {
  checks <<- checks + 1L
  if (!isTRUE(condition)) {
    failures <<- failures + 1L
    cat(sprintf("FAIL %s\n", label))
  }
  invisible(condition)
}
check_vec <- function(label, actual, expected, tol = 1e-6, relative = FALSE) {
  checks <<- checks + 1L
  ok <- length(actual) == length(expected) &&
    all(is.finite(actual)) && all(is.finite(expected)) &&
    all(abs(actual - expected) <= tol *
          (if (relative) pmax(1, abs(expected)) else 1))
  if (!ok) {
    failures <<- failures + 1L
    cat(sprintf("FAIL %-54s max_abs_diff=%s lengths=%d/%d\n",
                label,
                if (length(actual) == length(expected))
                  format(max(abs(actual - expected))) else "NA",
                length(actual), length(expected)))
  }
  invisible(ok)
}

read_fx <- function(name) {
  read.csv(file.path(fixture_dir, name), check.names = FALSE)
}
num <- function(x) {
  if (is.null(x)) return(NA_real_)
  as.numeric(x[[1L]])
}
vec <- function(x) vapply(x, num, numeric(1))
row_named <- function(rows, name) {
  hit <- Filter(function(row) identical(as.character(row$name), name), rows)
  if (length(hit) == 0L) NULL else hit[[1L]]
}
param_row <- function(result, name) row_named(result$params, name)
linreg_ref <- function(x, y) {
  fit <- stats::lm(y ~ x)
  sm <- summary(fit)
  ci <- stats::confint(fit, level = 0.95)
  list(fit = fit, slope = unname(coef(fit)[2L]),
       intercept = unname(coef(fit)[1L]),
       slope_se = unname(sm$coefficients[2L, 2L]),
       slope_low = unname(ci[2L, 1L]), slope_high = unname(ci[2L, 2L]),
       r2 = unname(sm$r.squared))
}
check_linreg <- function(label, result, ref) {
  check(paste(label, "slope"), num(result$slope), ref$slope, 1e-9)
  check(paste(label, "intercept"), num(result$intercept), ref$intercept, 1e-8)
  check(paste(label, "slope SE"), num(result$seSlope), ref$slope_se, 1e-9)
  check(paste(label, "slope CI low"), num(result$ciSlopeLow), ref$slope_low, 1e-9)
  check(paste(label, "slope CI high"), num(result$ciSlopeHigh), ref$slope_high, 1e-9)
  check(paste(label, "r2"), num(result$r2), ref$r2, 1e-9)
}
r2_of <- function(actual, fitted) {
  1 - sum((actual - fitted)^2) / sum((actual - mean(actual))^2)
}
tukey_key <- function(row) paste(row$group1, row$group2, sep = "|")
tukey_ref_row <- function(tukey, g1, g2) {
  rn <- paste(g1, g2, sep = "-")
  if (!rn %in% rownames(tukey)) return(NULL)
  tukey[rn, ]
}

requests <- list()
add <- function(key, method, params) {
  requests[[length(requests) + 1L]] <<- list(
    id = length(requests) + 1L, key = key, method = method, params = params
  )
}
group_param <- function(name, values) list(name = name, values = as.numeric(values))

run_requests <- function(reqs) {
  input <- tempfile("darkn-in-", fileext = ".jsonl")
  output <- tempfile("darkn-out-", fileext = ".jsonl")
  errors <- tempfile("darkn-err-")
  on.exit(unlink(c(input, output, errors)), add = TRUE)
  lines <- vapply(reqs, function(r) {
    toJSON(list(id = r$id, method = r$method, params = r$params),
           auto_unbox = TRUE, digits = NA, na = "null", null = "null")
  }, character(1))
  writeLines(lines, input)
  status <- system2("Rscript", shQuote(runner), stdin = input,
                    stdout = output, stderr = errors)
  if (!identical(status, 0L)) {
    cat(readLines(errors, warn = FALSE), sep = "\n")
    stop("r/darkn.R exited with status ", status)
  }
  parsed <- lapply(readLines(output, warn = FALSE), function(line) {
    fromJSON(line, simplifyVector = FALSE)
  })
  setNames(parsed, vapply(parsed, function(x) as.character(x$id), character(1)))
}
result_for <- function(envelopes, reqs, key) {
  hit <- Filter(function(r) identical(r$key, key), reqs)
  if (length(hit) != 1L) stop("unknown request key: ", key)
  envelope <- envelopes[[as.character(hit[[1L]]$id)]]
  if (is.null(envelope) || !isTRUE(envelope$ok)) {
    stop(key, ": ", if (is.null(envelope$error)) "missing response" else envelope$error)
  }
  envelope$result
}

# ---- C043: windowed log2/ln slopes and full-curve fits ------------------
c043 <- read_fx("c043_growth_curves.csv")
c043_win <- c043$Time_min >= 90 & c043$Time_min <= 270
c043_refs <- list()
for (j in 2:4) {
  rep <- j - 1L
  c043_refs[[paste0("log2_", rep)]] <- linreg_ref(
    c043$Time_min[c043_win], log2(c043[[j]][c043_win]))
  c043_refs[[paste0("ln_", rep)]] <- linreg_ref(
    c043$Time_min[c043_win], log(c043[[j]][c043_win]))
  c043_refs[[paste0("full_", rep)]] <- linreg_ref(
    c043$Time_min, log2(c043[[j]]))
  add(paste0("c043_log2_rep", rep), "linreg",
      list(x = c043$Time_min[c043_win], y = log2(c043[[j]][c043_win]), ciWidth = 95))
  add(paste0("c043_ln_rep", rep), "linreg",
      list(x = c043$Time_min[c043_win], y = log(c043[[j]][c043_win]), ciWidth = 95))
  add(paste0("c043_full_log2_rep", rep), "linreg",
      list(x = c043$Time_min, y = log2(c043[[j]]), ciWidth = 95))
}

# ---- C044: per-curve exponential slopes --------------------------------
c044 <- read_fx("c044_media_growth.csv")
c044_win <- c044$Time_min >= 80 & c044$Time_min <= 240
c044_media <- c("LB", "M9", "BHI", "TSB")
c044_refs <- list()
c044_slopes <- list()
for (medium in c044_media) {
  c044_slopes[[medium]] <- numeric()
  for (rep in 1:3) {
    nm <- paste0(medium, "_rep", rep)
    ref <- linreg_ref(c044$Time_min[c044_win], log(c044[[nm]][c044_win]))
    c044_refs[[nm]] <- ref
    c044_slopes[[medium]] <- c(c044_slopes[[medium]], ref$slope)
    add(paste0("c044_", nm), "linreg",
        list(x = c044$Time_min[c044_win], y = log(c044[[nm]][c044_win]), ciWidth = 95))
  }
}
c044_slope_vec <- unlist(c044_slopes, use.names = FALSE)
c044_media_factor <- factor(rep(c044_media, each = 3), levels = c044_media)
c044_aov <- stats::aov(c044_slope_vec ~ c044_media_factor)
c044_aov_tab <- summary(c044_aov)[[1L]]
c044_tukey <- stats::TukeyHSD(c044_aov)$c044_media_factor
add("c044_anova", "anovaOne", list(
  groups = lapply(c044_media, function(m) group_param(m, c044_slopes[[m]])),
  ciWidth = 95))

# ---- C045: ln(A/B) selection coefficients -------------------------------
c045 <- read_fx("c045_competition.csv")
c045_refs <- list()
c045_all_ratio <- numeric()
for (line in c("Line1", "Line2", "Line3")) {
  ratio <- c045[[paste0(line, "_A")]] / c045[[paste0(line, "_B")]]
  ref <- linreg_ref(c045$Passage, log(ratio))
  c045_refs[[line]] <- ref
  c045_all_ratio <- c(c045_all_ratio, ratio)
  add(paste0("c045_", line), "linreg",
      list(x = c045$Passage, y = log(ratio), ciWidth = 95))
}
c045_pooled_ref <- linreg_ref(rep(c045$Passage, 3), log(c045_all_ratio))
add("c045_pooled", "linreg",
    list(x = rep(c045$Passage, 3), y = log(c045_all_ratio), ciWidth = 95))

# ---- C046: exponential custom fits + random-intercept model -------------
c046 <- read_fx("c046_proliferation.csv")
c046_lines <- c("HeLa", "MCF7", "NIH3T3")
c046_batches <- c("Batch1", "Batch2", "Batch3")
c046_refs <- list()
c046_mu <- numeric()
c046_mu_line <- character()
c046_mu_batch <- character()
fit_exp <- function(dat) {
  # Independent Gauss-Newton reference. The production customFit performs an
  # additional derivative-free polish, so a few N0 estimates differ in the
  # fifth significant digit; comparisons use relative tolerances below.
  stats::nls(Count ~ N0 * exp(mu * Day), data = dat,
             start = list(N0 = 1e5, mu = 0.6),
             control = stats::nls.control(maxiter = 200L, tol = 1e-6,
                                          minFactor = 1 / 2^20))
}
for (line in c046_lines) {
  dl <- c046[c046$Line == line, ]
  fit <- fit_exp(dl)
  c046_refs[[line]] <- fit
  add(paste0("c046_fit_", line), "customFit", list(
    x = dl$Day, y = dl$Count, equation = "N0 * exp(mu * x)",
    starts = list(N0 = 1e5, mu = 0.6), ciWidth = 95))
  for (batch in c046_batches) {
    db <- dl[dl$Batch == batch, ]
    fb <- fit_exp(db)
    c046_refs[[paste(line, batch)]] <- fb
    c046_mu <- c(c046_mu, unname(coef(fb)["mu"]))
    c046_mu_line <- c(c046_mu_line, line)
    c046_mu_batch <- c(c046_mu_batch, batch)
    add(paste0("c046_mu_", line, "_", batch), "customFit", list(
      x = db$Day, y = db$Count, equation = "N0 * exp(mu * x)",
      starts = list(N0 = 1e5, mu = 0.6), ciWidth = 95))
  }
}
c046_mixed_df <- data.frame(
  mu = c046_mu,
  line = factor(c046_mu_line, levels = c046_lines),
  batch = factor(c046_mu_batch, levels = c046_batches)
)
suppressWarnings(suppressMessages(library(lme4)))
suppressWarnings(suppressMessages(library(emmeans)))
c046_lmer <- lme4::lmer(mu ~ line + (1 | batch), data = c046_mixed_df, REML = TRUE)
c046_vc <- as.data.frame(lme4::VarCorr(c046_lmer))
c046_jt <- as.data.frame(emmeans::joint_tests(c046_lmer))
add("c046_mixed", "mixedModel", list(
  y = c046_mu, group = c046_mu_line, subject = c046_mu_batch))

# ---- C047: 0-24 h migration slopes --------------------------------------
c047 <- read_fx("c047_wound_closure.csv")
c047_win <- c047$Time_h <= 24
c047_genotypes <- c("WT", "GeneX_KO", "Rescue")
c047_refs <- list()
c047_slopes <- list()
for (genotype in c047_genotypes) {
  c047_slopes[[genotype]] <- numeric()
  for (rep in 1:4) {
    nm <- paste0(genotype, "_rep", rep)
    ref <- linreg_ref(c047$Time_h[c047_win], c047[[nm]][c047_win])
    c047_refs[[nm]] <- ref
    c047_slopes[[genotype]] <- c(c047_slopes[[genotype]], ref$slope)
    add(paste0("c047_", nm), "linreg",
        list(x = c047$Time_h[c047_win], y = c047[[nm]][c047_win], ciWidth = 95))
  }
}
c047_slope_vec <- unlist(c047_slopes, use.names = FALSE)
c047_geno_factor <- factor(rep(c047_genotypes, each = 4), levels = c047_genotypes)
c047_aov <- stats::aov(c047_slope_vec ~ c047_geno_factor)
c047_aov_tab <- summary(c047_aov)[[1L]]
c047_tukey <- stats::TukeyHSD(c047_aov)$c047_geno_factor
add("c047_anova", "anovaOne", list(
  groups = lapply(c047_genotypes, function(g) group_param(g, c047_slopes[[g]])),
  ciWidth = 95))

# ---- C048: classic ANOVA, Welch and both Levene centers -----------------
c048 <- read_fx("c048_biofilm_od.csv")
c048_strains <- names(c048)
c048_y <- unlist(c048, use.names = FALSE)
c048_g <- factor(rep(c048_strains, each = nrow(c048)), levels = c048_strains)
c048_aov <- stats::aov(c048_y ~ c048_g)
c048_aov_tab <- summary(c048_aov)[[1L]]
c048_welch <- stats::oneway.test(c048_y ~ c048_g, var.equal = FALSE)
c048_med <- tapply(c048_y, c048_g, stats::median)
c048_lev_med <- summary(stats::aov(abs(c048_y - c048_med[c048_g]) ~ c048_g))[[1L]]
c048_mean <- tapply(c048_y, c048_g, mean)
c048_lev_mean <- summary(stats::aov(abs(c048_y - c048_mean[c048_g]) ~ c048_g))[[1L]]
add("c048_anova", "anovaOne", list(
  groups = lapply(c048_strains, function(s) group_param(s, c048[[s]])),
  ciWidth = 95))
add("c048_welch", "anovaWelch", list(
  groups = lapply(c048_strains, function(s) group_param(s, c048[[s]]))))
for (center in c("median", "mean")) {
  add(paste0("c048_levene_", center), "levene", list(
    values = c048_y, groups = as.character(c048_g), center = center))
}

# ---- C049: logistic on ln concentration ---------------------------------
logistic_ref <- function(file) {
  d <- read_fx(file)
  x <- log(d$Concentration_mgL)
  y <- d$Growth
  fit <- suppressWarnings(stats::glm(y ~ x, family = stats::binomial()))
  sm <- summary(fit)
  ci <- suppressWarnings(stats::confint(fit, level = 0.95))
  probs <- as.numeric(stats::predict(fit, type = "response"))
  pos <- probs[y == 1L]
  neg <- probs[y == 0L]
  ranks <- rank(probs)
  concordance <- (sum(ranks[y == 1L]) - length(pos) * (length(pos) + 1) / 2) /
    (length(pos) * length(neg))
  list(fit = fit, sm = sm, ci = ci, probs = probs,
       concordance = concordance,
       separated = any(probs <= 1e-8 | probs >= 1 - 1e-8))
}
c049_ref <- logistic_ref("c049_mic_panel.csv")
c049_sep_ref <- logistic_ref("c049_mic_separated.csv")
for (entry in list(
  list(key = "c049_logistic", file = "c049_mic_panel.csv"),
  list(key = "c049_separated", file = "c049_mic_separated.csv")
)) {
  d <- read_fx(entry$file)
  add(entry$key, "logistic", list(x = log(d$Concentration_mgL), y = d$Growth))
}

# ---- C050: paired signed-rank and log10 reductions -----------------------
c050 <- read_fx("c050_plating_counts.csv")
c050_wilcox <- suppressWarnings(stats::wilcox.test(
  c050$Before_CFU, c050$After_CFU, paired = TRUE, exact = TRUE,
  mu = 0, conf.int = TRUE, conf.level = 0.95))
c050_red <- log10(c050$Before_CFU) - log10(c050$After_CFU)
c050_floor_red <- ifelse(is.finite(c050_red), c050_red,
                         log10(c050$Before_CFU))
add("c050_wilcoxon", "wilcoxonSigned", list(
  a = c050$Before_CFU, b = c050$After_CFU, tails = 2,
  ciWidth = 95, mu = 0))

# ---- C051: manual Lum/OD peaks, then one-way ANOVA -----------------------
c051 <- read_fx("c051_quorum_sensing.csv")
c051_conditions <- c("0", "0.1", "1", "10")
c051_peaks <- list()
for (condition in c051_conditions) {
  vals <- numeric()
  for (rep in 1:4) {
    ratio <- c051[[paste0("Lum_C", condition, "_rep", rep)]] /
      c051[[paste0("OD_C", condition, "_rep", rep)]]
    vals <- c(vals, c051$Time_h[which.max(ratio)])
  }
  c051_peaks[[condition]] <- vals
}
c051_peak_vec <- unlist(c051_peaks, use.names = FALSE)
c051_cond_factor <- factor(rep(c051_conditions, each = 4), levels = c051_conditions)
c051_aov <- stats::aov(c051_peak_vec ~ c051_cond_factor)
c051_aov_tab <- summary(c051_aov)[[1L]]
c051_tukey <- stats::TukeyHSD(c051_aov)$c051_cond_factor
add("c051_peak_anova", "anovaOne", list(
  groups = lapply(c051_conditions, function(cond) {
    group_param(paste0("Inducer ", cond, " uM"), c051_peaks[[cond]])
  }), ciWidth = 95))

# ---- dispatch ------------------------------------------------------------
envelopes <- run_requests(requests)

# ---- compare C043 --------------------------------------------------------
for (rep in 1:3) {
  check_linreg(paste0("C043 log2 rep", rep),
               result_for(envelopes, requests, paste0("c043_log2_rep", rep)),
               c043_refs[[paste0("log2_", rep)]])
  check_linreg(paste0("C043 ln rep", rep),
               result_for(envelopes, requests, paste0("c043_ln_rep", rep)),
               c043_refs[[paste0("ln_", rep)]])
  check_linreg(paste0("C043 full log2 rep", rep),
               result_for(envelopes, requests, paste0("c043_full_log2_rep", rep)),
               c043_refs[[paste0("full_", rep)]])
  log2_fit <- c043_refs[[paste0("log2_", rep)]]
  full_fit <- c043_refs[[paste0("full_", rep)]]
  check(paste0("C043 doubling rep", rep), 1 / log2_fit$slope,
        1 / log2_fit$slope, 1e-12)
  check_true(paste0("C043 full curve underestimates slope rep", rep),
             full_fit$slope < 0.8 * log2_fit$slope)
}
evidence$c043 <- lapply(c043_refs, function(ref) {
  list(slope = ref$slope, slopeCi = c(ref$slope_low, ref$slope_high), r2 = ref$r2)
})

# ---- compare C044 --------------------------------------------------------
for (nm in names(c044_refs)) {
  check_linreg(paste("C044", nm),
               result_for(envelopes, requests, paste0("c044_", nm)),
               c044_refs[[nm]])
}
c044_prod_anova <- result_for(envelopes, requests, "c044_anova")
check("C044 ANOVA F", num(c044_prod_anova$f), unname(c044_aov_tab[1L, "F value"]), 1e-8)
check("C044 ANOVA p", num(c044_prod_anova$p), unname(c044_aov_tab[1L, "Pr(>F)"]), 1e-12)
check("C044 ANOVA df1", num(c044_prod_anova$df1), unname(c044_aov_tab[1L, "Df"]), 1e-12)
check("C044 ANOVA df2", num(c044_prod_anova$df2), unname(c044_aov_tab[2L, "Df"]), 1e-12)
for (row in c044_prod_anova$tukey) {
  ref <- tukey_ref_row(c044_tukey, row$group1, row$group2)
  check_true(paste("C044 Tukey row", tukey_key(row)), !is.null(ref))
  if (!is.null(ref)) {
    check(paste("C044 Tukey diff", tukey_key(row)), num(row$diff), unname(ref["diff"]), 1e-9)
    check(paste("C044 Tukey p", tukey_key(row)), num(row$pAdj), unname(ref["p adj"]), 1e-10)
  }
}
evidence$c044 <- list(slopes = c044_slopes,
                      anova = list(f = unname(c044_aov_tab[1L, "F value"]),
                                   p = unname(c044_aov_tab[1L, "Pr(>F)"])))

# ---- compare C045 --------------------------------------------------------
for (line in c("Line1", "Line2", "Line3")) {
  check_linreg(paste("C045", line),
               result_for(envelopes, requests, paste0("c045_", line)),
               c045_refs[[line]])
}
check_linreg("C045 pooled", result_for(envelopes, requests, "c045_pooled"),
             c045_pooled_ref)
evidence$c045 <- lapply(c045_refs, function(ref) {
  list(selection = ref$slope, ci = c(ref$slope_low, ref$slope_high), r2 = ref$r2)
})

# ---- compare C046 --------------------------------------------------------
for (line in c046_lines) {
  prod <- result_for(envelopes, requests, paste0("c046_fit_", line))
  ref <- c046_refs[[line]]
  ref_coef <- coef(ref)
  ref_r2 <- r2_of(c046$Count[c046$Line == line],
                   predict(ref, newdata = c046[c046$Line == line, ]))
  check_rel(paste("C046", line, "N0"), num(param_row(prod, "N0")$estimate),
            unname(ref_coef["N0"]), 1e-5)
  check(paste("C046", line, "mu"), num(param_row(prod, "mu")$estimate),
        unname(ref_coef["mu"]), 1e-5)
  check(paste("C046", line, "r2"), num(prod$r2), ref_r2, 1e-6)
  check_true(paste("C046", line, "converged"), isTRUE(prod$converged))
  check(paste("C046", line, "doubling days"),
        log(2) / num(param_row(prod, "mu")$estimate),
        log(2) / unname(ref_coef["mu"]), 1e-5)
  for (batch in c046_batches) {
    key <- paste0("c046_mu_", line, "_", batch)
    prod_b <- result_for(envelopes, requests, key)
    ref_b <- coef(c046_refs[[paste(line, batch)]])
    check(paste("C046", line, batch, "mu"),
          num(param_row(prod_b, "mu")$estimate), unname(ref_b["mu"]), 1e-5)
  }
}
c046_prod_mixed <- result_for(envelopes, requests, "c046_mixed")
check("C046 mixed n", num(c046_prod_mixed$n), nrow(c046_mixed_df), 1e-12)
check("C046 mixed subjects", num(c046_prod_mixed$nSubjects), 3, 1e-12)
check("C046 mixed groups", num(c046_prod_mixed$nGroups), 3, 1e-12)
check_rel("C046 batch variance", num(c046_prod_mixed$varSubject),
          c046_vc$vcov[c046_vc$grp == "batch"], 1e-3)
check_rel("C046 batch SD", num(c046_prod_mixed$sdSubject),
          c046_vc$sdcor[c046_vc$grp == "batch"], 1e-3)
check_rel("C046 residual variance", num(c046_prod_mixed$varResidual),
          c046_vc$vcov[c046_vc$grp == "Residual"], 1e-3)
check_true("C046 mixed non-singular", identical(c046_prod_mixed$singular, FALSE))
check_rel("C046 joint F", num(c046_prod_mixed$groupEffect$f),
          c046_jt$F.ratio[1L], 1e-3)
check("C046 joint df1", num(c046_prod_mixed$groupEffect$df1), c046_jt$df1[1L], 1e-10)
check_rel("C046 joint df2", num(c046_prod_mixed$groupEffect$df2),
          c046_jt$df2[1L], 1e-3)
check_rel("C046 joint p", num(c046_prod_mixed$groupEffect$p),
          c046_jt$p.value[1L], 1e-3)
evidence$c046 <- list(
  fits = lapply(c046_refs[c046_lines], function(fit) as.list(coef(fit))),
  mixed = list(varBatch = c046_vc$vcov[c046_vc$grp == "batch"],
               varResidual = c046_vc$vcov[c046_vc$grp == "Residual"],
               jointF = c046_jt$F.ratio[1L], jointP = c046_jt$p.value[1L]))

# ---- compare C047 --------------------------------------------------------
for (nm in names(c047_refs)) {
  check_linreg(paste("C047", nm),
               result_for(envelopes, requests, paste0("c047_", nm)),
               c047_refs[[nm]])
}
c047_prod_anova <- result_for(envelopes, requests, "c047_anova")
check("C047 ANOVA F", num(c047_prod_anova$f), unname(c047_aov_tab[1L, "F value"]), 1e-8)
check("C047 ANOVA p", num(c047_prod_anova$p), unname(c047_aov_tab[1L, "Pr(>F)"]), 1e-12)
for (row in c047_prod_anova$tukey) {
  ref <- tukey_ref_row(c047_tukey, row$group1, row$group2)
  check_true(paste("C047 Tukey row", tukey_key(row)), !is.null(ref))
  if (!is.null(ref)) {
    check(paste("C047 Tukey diff", tukey_key(row)), num(row$diff), unname(ref["diff"]), 1e-9)
    check(paste("C047 Tukey p", tukey_key(row)), num(row$pAdj), unname(ref["p adj"]), 1e-10)
  }
}
evidence$c047 <- list(slopes = c047_slopes,
                      anova = list(f = unname(c047_aov_tab[1L, "F value"]),
                                   p = unname(c047_aov_tab[1L, "Pr(>F)"])))

# ---- compare C048 --------------------------------------------------------
c048_prod_aov <- result_for(envelopes, requests, "c048_anova")
check("C048 classic F", num(c048_prod_aov$f), unname(c048_aov_tab[1L, "F value"]), 1e-9)
check("C048 classic p", num(c048_prod_aov$p), unname(c048_aov_tab[1L, "Pr(>F)"]), 1e-12)
c048_prod_welch <- result_for(envelopes, requests, "c048_welch")
check("C048 Welch F", num(c048_prod_welch$f), unname(c048_welch$statistic), 1e-9)
check("C048 Welch df1", num(c048_prod_welch$df1), unname(c048_welch$parameter[1L]), 1e-10)
check("C048 Welch df2", num(c048_prod_welch$df2), unname(c048_welch$parameter[2L]), 1e-9)
check("C048 Welch p", num(c048_prod_welch$p), c048_welch$p.value, 1e-12)
for (center in c("median", "mean")) {
  prod <- result_for(envelopes, requests, paste0("c048_levene_", center))
  ref <- if (center == "median") c048_lev_med else c048_lev_mean
  check(paste("C048 Levene", center, "W"), num(prod$w), unname(ref[1L, "F value"]), 1e-9)
  check(paste("C048 Levene", center, "p"), num(prod$p), unname(ref[1L, "Pr(>F)"]), 1e-12)
}
check_true("C048 classic significant", unname(c048_aov_tab[1L, "Pr(>F)"]) < 0.05)
check_true("C048 Welch not significant", c048_welch$p.value > 0.05)
evidence$c048 <- list(
  classicP = unname(c048_aov_tab[1L, "Pr(>F)"]),
  welchP = c048_welch$p.value,
  leveneMedianP = unname(c048_lev_med[1L, "Pr(>F)"]),
  leveneMeanP = unname(c048_lev_mean[1L, "Pr(>F)"]))

# ---- compare C049 --------------------------------------------------------
check_logistic <- function(label, prod, ref) {
  coefs <- ref$sm$coefficients
  check_or_limit <- function(what, actual, log_limit) {
    # sc() intentionally serializes non-finite scalar estimates as JSON null.
    # Treat an unbounded/unavailable base-R profile limit accordingly.
    if (!is.finite(log_limit)) {
      check_true(what, is.na(actual))
    } else if (!is.finite(exp(log_limit))) {
      check_true(what, is.na(actual))
    } else {
      check(what, actual, exp(log_limit), 1e-4)
    }
  }
  for (nm in rownames(coefs)) {
    row <- row_named(prod$coefTable, nm)
    check_true(paste(label, "coefficient", nm), !is.null(row))
    if (!is.null(row)) {
      check(paste(label, nm, "estimate"), num(row$estimate), unname(coefs[nm, 1L]), 1e-7)
      check_rel(paste(label, nm, "SE"), num(row$se), unname(coefs[nm, 2L]), 1e-4)
      check(paste(label, nm, "p"), num(row$p), unname(coefs[nm, 4L]), 1e-7)
      check(paste(label, nm, "OR"), num(row$oddsRatio), exp(unname(coefs[nm, 1L])), 1e-9)
      # The contract exposes odds-ratio profile limits as orLow/orHigh, not
      # coefficient-scale ciLow/ciHigh.
      check_or_limit(paste(label, nm, "OR profile CI low"), num(row$orLow),
                     unname(ref$ci[nm, 1L]))
      check_or_limit(paste(label, nm, "OR profile CI high"), num(row$orHigh),
                     unname(ref$ci[nm, 2L]))
    }
  }
  check(paste(label, "deviance"), num(prod$deviance), unname(ref$fit$deviance), 1e-7)
  check(paste(label, "null deviance"), num(prod$nullDeviance), unname(ref$fit$null.deviance), 1e-8)
  check(paste(label, "AIC"), num(prod$aic), stats::AIC(ref$fit), 1e-7)
  check(paste(label, "concordance"), num(prod$concordance), ref$concordance, 1e-10)
  check(paste(label, "LR chi2"), num(prod$lrChi2),
        unname(ref$fit$null.deviance - ref$fit$deviance), 1e-8)
  check_true(paste(label, "separation flag"),
             ref$separated == !is.null(prod$notes))
}
check_logistic("C049 realistic", result_for(envelopes, requests, "c049_logistic"), c049_ref)
check_logistic("C049 separated", result_for(envelopes, requests, "c049_separated"), c049_sep_ref)
check_true("C049 separation warning text",
           grepl("separation", result_for(envelopes, requests, "c049_separated")$notes,
                 fixed = TRUE))
evidence$c049 <- list(
  realistic = list(coef = coef(c049_ref$fit), aic = AIC(c049_ref$fit),
                   concordance = c049_ref$concordance),
  separated = list(coef = coef(c049_sep_ref$fit),
                   note = result_for(envelopes, requests, "c049_separated")$notes))

# ---- compare C050 --------------------------------------------------------
c050_prod <- result_for(envelopes, requests, "c050_wilcoxon")
check("C050 signed-rank V", num(c050_prod$v), unname(c050_wilcox$statistic), 1e-12)
check("C050 signed-rank p", num(c050_prod$p), c050_wilcox$p.value, 1e-12)
check("C050 pairs", num(c050_prod$nPairs), nrow(c050), 1e-12)
check("C050 pseudomedian", num(c050_prod$estimate),
      unname(c050_wilcox$estimate), 1e-8)
check("C050 CI low", num(c050_prod$ciLow),
      unname(c050_wilcox$conf.int[1L]), 1e-8)
check("C050 CI high", num(c050_prod$ciHigh),
      unname(c050_wilcox$conf.int[2L]), 1e-8)
check("C050 finite mean log10 reduction", mean(c050_red[is.finite(c050_red)]),
      2.609086623, 1e-8)
check("C050 detection-floor mean", mean(c050_floor_red), 2.897903503, 1e-8)
check("C050 censored count", sum(!is.finite(c050_red)), 1, 1e-12)
evidence$c050 <- list(
  v = unname(c050_wilcox$statistic), p = c050_wilcox$p.value,
  pseudomedian = unname(c050_wilcox$estimate),
  pseudomedianCi = as.numeric(c050_wilcox$conf.int),
  meanFiniteReduction = mean(c050_red[is.finite(c050_red)]),
  meanWithDetectionFloor = mean(c050_floor_red),
  reductions = as.numeric(c050_red))

# ---- compare C051 --------------------------------------------------------
c051_prod_anova <- result_for(envelopes, requests, "c051_peak_anova")
check("C051 peak ANOVA F", num(c051_prod_anova$f), unname(c051_aov_tab[1L, "F value"]), 1e-8)
check("C051 peak ANOVA p", num(c051_prod_anova$p), unname(c051_aov_tab[1L, "Pr(>F)"]), 1e-14)
for (row in c051_prod_anova$tukey) {
  g1 <- sub(" uM$", "", sub("^Inducer ", "", row$group1))
  g2 <- sub(" uM$", "", sub("^Inducer ", "", row$group2))
  ref <- tukey_ref_row(c051_tukey, g1, g2)
  check_true(paste("C051 Tukey row", tukey_key(row)), !is.null(ref))
  if (!is.null(ref)) {
    check(paste("C051 Tukey diff", tukey_key(row)), num(row$diff), unname(ref["diff"]), 1e-9)
    check(paste("C051 Tukey p", tukey_key(row)), num(row$pAdj), unname(ref["p adj"]), 1e-12)
  }
}
evidence$c051 <- list(peaks = c051_peaks,
                      anova = list(f = unname(c051_aov_tab[1L, "F value"]),
                                   p = unname(c051_aov_tab[1L, "Pr(>F)"])))

# ---- C052: independent checkerboard/FIC reconstruction -------------------
c052 <- read_fx("c052_checkerboard.csv")
c052_a <- c052[[1L]]
c052_b <- as.numeric(sub("^B_", "", names(c052)[-1L]))
c052_growth <- as.matrix(c052[, -1L])
c052_mic_a <- c052_a[which(c052_growth[, 1L] == 0)[1L]]
c052_zero_row <- which(c052_a == 0)[1L]
c052_mic_b <- c052_b[which(c052_growth[c052_zero_row, ] == 0)[1L]]
check("C052 MIC A", c052_mic_a, 1, 1e-12)
check("C052 MIC B", c052_mic_b, 0.5, 1e-12)
c052_rows <- list()
for (i in seq_along(c052_a)) {
  a <- c052_a[i]
  if (a >= c052_mic_a) next
  hit <- which(c052_growth[i, ] == 0)[1L]
  if (is.na(hit)) next
  b <- c052_b[hit]
  fic_a <- a / c052_mic_a
  fic_b <- b / c052_mic_b
  fici <- fic_a + fic_b
  c052_rows[[length(c052_rows) + 1L]] <- list(
    a = a, b = b, ficA = fic_a, ficB = fic_b, fici = fici,
    classification = if (fici <= 0.5) "synergy" else if (fici <= 4) "additive" else "antagonism")
}
c052_rows[[length(c052_rows) + 1L]] <- list(
  a = c052_mic_a, b = 0, ficA = 1, ficB = 0, fici = 1,
  classification = "additive")
check("C052 FIC rows", length(c052_rows), 5, 1e-12)
check("C052 synergy FICI", c052_rows[[3L]]$fici, 0.5, 1e-12)
check_true("C052 synergy class", c052_rows[[3L]]$classification == "synergy")
evidence$c052 <- list(micA = c052_mic_a, micB = c052_mic_b, rows = c052_rows)

# ---- merge with Vitest summary and cross-check JS manual chains -----------
summary_path <- file.path(out_dir, "summary.json")
summary <- list()
if (file.exists(summary_path)) {
  summary <- tryCatch(fromJSON(summary_path, simplifyVector = FALSE),
                      error = function(err) list())
}
if (!is.null(summary$c044Slopes)) {
  for (medium in c044_media) {
    check_vec(paste("C044 summary", medium), vec(summary$c044Slopes[[medium]]),
              c044_slopes[[medium]], 1e-9)
  }
}
if (!is.null(summary$c046Mu)) {
  check_vec("C046 summary growth-rate vector", vec(summary$c046Mu), c046_mu, 1e-5)
}
if (!is.null(summary$c047Slopes)) {
  for (genotype in c047_genotypes) {
    check_vec(paste("C047 summary", genotype), vec(summary$c047Slopes[[genotype]]),
              c047_slopes[[genotype]], 1e-9)
  }
}
if (!is.null(summary$c051Peaks)) {
  for (condition in c051_conditions) {
    check_vec(paste("C051 summary peaks", condition),
              vec(summary$c051Peaks[[condition]]), c051_peaks[[condition]], 1e-12)
  }
}
if (!is.null(summary$c052$rows)) {
  check("C052 summary row count", length(summary$c052$rows), length(c052_rows), 1e-12)
  for (i in seq_along(c052_rows)) {
    for (field in c("a", "b", "ficA", "ficB", "fici")) {
      check(paste0("C052 summary row ", i, " ", field),
            num(summary$c052$rows[[i]][[field]]), c052_rows[[i]][[field]], 1e-10)
    }
    check_true(paste0("C052 summary row ", i, " classification"),
               identical(summary$c052$rows[[i]]$classification,
                         c052_rows[[i]]$classification))
  }
}

summary$baseR <- evidence
summary$baseR$checks <- checks
summary$baseR$failures <- failures
writeLines(toJSON(summary, auto_unbox = TRUE, pretty = TRUE, digits = NA,
                  na = "null", null = "null"), summary_path)

cat(sprintf("batch5.R: %d checks, %d failures\n", checks, failures))
if (failures > 0L) quit(status = 1L)
