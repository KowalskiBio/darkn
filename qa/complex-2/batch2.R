#!/usr/bin/env Rscript
# Overnight QA campaign - batch 2: workflows C011-C024 (Western blots,
# protein quantification, ELISA & immunoassays), from
# qa/approaches_complex.txt.
#
# Every R-backed analysis is sent through the REAL stdio protocol to
# r/darkn.R, then checked against an independent base-R calculation on the
# same fixture values. The app's R source is not modified. Numeric verdicts
# and application-layer GAPs live in qa/findings-complex-2.md.
#
# Run from the repository root:
#   Rscript qa/complex-2/batch2.R

suppressWarnings(suppressMessages(library(jsonlite)))

runner <- "r/darkn.R"
fixture_dir <- "qa/complex-2/fixtures"
if (!file.exists(runner)) stop("run from the repository root: ", runner, " not found")
if (!dir.exists(fixture_dir)) {
  stop("fixtures missing: run node qa/complex-2/make-fixtures.mjs")
}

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

group_param <- function(name, values) list(name = name, values = values)
param_row <- function(result, name) {
  hit <- Filter(function(p) identical(p$name, name), result$params %||% list())
  if (length(hit) == 0L) NULL else hit[[1L]]
}
param_est <- function(result, name) {
  row <- param_row(result, name)
  if (is.null(row)) NA_real_ else num(row$estimate)
}
coef_row <- function(result, name) {
  hit <- Filter(function(p) identical(p$name, name), result$coefTable %||% list())
  if (length(hit) == 0L) NULL else hit[[1L]]
}
coef_est <- function(result, name) {
  row <- coef_row(result, name)
  if (is.null(row)) NA_real_ else num(row$estimate)
}
tukey_row <- function(result, g1, g2) {
  hit <- Filter(function(p) {
    identical(p$group1, g1) && identical(p$group2, g2)
  }, result$tukey %||% list())
  if (length(hit) == 0L) NULL else hit[[1L]]
}

# ---- independent nonlinear fits -------------------------------------------
log10_dose <- function(x) {
  lx <- numeric(length(x))
  pos <- x > 0
  lx[pos] <- log10(x[pos])
  lx[!pos] <- min(lx[pos]) - 1
  lx
}

fit_4pl <- function(x, y) {
  lx <- log10_dose(x)
  half <- (min(y) + max(y)) / 2
  half_x <- x[which.min(abs(y - half))]
  mid <- if (half_x > 0) log10(half_x) else stats::median(lx)
  starts <- list(
    list(A = min(y), B = max(y), xmid = mid, scal = 1 / log(10)),
    list(A = min(y), B = max(y), xmid = stats::median(lx), scal = 0.5),
    list(A = 0, B = max(y) * 1.1, xmid = 0, scal = 0.5),
    list(A = 0, B = max(y) * 1.1, xmid = stats::median(lx), scal = 0.4),
    list(A = min(y) - 0.05 * diff(range(y)), B = max(y) * 1.05,
         xmid = mid, scal = 1)
  )
  for (start in starts) {
    fit <- tryCatch(
      stats::nls(y ~ SSfpl(lx, A, B, xmid, scal), start = start,
                 control = stats::nls.control(maxiter = 500, tol = 1e-10)),
      error = function(err) NULL
    )
    if (!is.null(fit)) return(fit)
  }
  stop("independent 4PL fit did not converge")
}

inverse_4pl <- function(y, fit, log_dose = TRUE) {
  cf <- stats::coef(fit)
  fraction <- (y - cf[["A"]]) / (cf[["B"]] - cf[["A"]])
  if (!is.finite(fraction) || fraction <= 0 || fraction >= 1) return(NA_real_)
  x <- cf[["xmid"]] + cf[["scal"]] * log(fraction / (1 - fraction))
  if (log_dose) 10^x else x
}

# Independent Passing-Bablok implementation: pairwise slope angles, the
# Passing-Bablok rank shift, shifted order statistic, and rank CI. Validated
# below against mcr 1.3.3.1's published reference values.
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

# ---- C011: densitometry ----------------------------------------------------
c011_raw <- read_fixture("c011_densitometry.csv")
c011 <- read_fixture("c011_fold_control_wide.csv")
add_req("c011_tt", "ttestUnpaired", list(
  a = c011$Control, b = c011$Treatment,
  welch = TRUE, tails = 2, ciWidth = 95
))
add_req("c011_anova", "anovaOne", list(
  groups = list(group_param("Control", c011$Control),
                group_param("Treatment", c011$Treatment)),
  posthoc = "tukey"
))

# ---- C012: phospho/total ---------------------------------------------------
c012 <- read_fixture("c012_phospho.csv")
add_req("c012_paired", "ttestPaired", list(
  a = c012$PctControl_Control_precomputed,
  b = c012$PctControl_Treatment_precomputed,
  tails = 2, ciWidth = 95
))

# ---- C013: repeated time course -------------------------------------------
c013 <- read_fixture("c013_timecourse.csv")
time_names <- c("T0", "T1", "T3", "T6", "T12", "T24")
add_req("c013_repeated", "anovaRepeated", list(
  groups = lapply(time_names, function(name) group_param(name, c013[[name]])),
  subjectIds = c013$Subject
))
time_pairs <- utils::combn(time_names, 2L)
for (j in seq_len(ncol(time_pairs))) {
  a <- time_pairs[1L, j]
  b <- time_pairs[2L, j]
  add_req(paste0("c013_pair_", a, "_", b), "ttestPaired", list(
    a = c013[[a]], b = c013[[b]], tails = 2, ciWidth = 95
  ))
}

# ---- C014: exponential decay ----------------------------------------------
c014 <- read_fixture("c014_pulse_chase.csv")
add_req("c014_decay", "nlreg", list(
  x = c014$Chase_h, y = c014$Intensity,
  model = "exponentialDecay", ciWidth = 95
))

# ---- C015: linear calibration ---------------------------------------------
c015_std <- read_fixture("c015_standards.csv")
c015_unknown <- read_fixture("c015_unknowns.csv")
add_req("c015_lin", "linreg", list(
  x = c015_std$Concentration_ug_ml, y = c015_std$Absorbance, ciWidth = 95
))

# ---- C017: co-IP -----------------------------------------------------------
c017 <- read_fixture("c017_coip_wide.csv")
add_req("c017_anova", "anovaOne", list(
  groups = list(group_param("IgG_control", c017$IgG_control),
                group_param("WT", c017$WT),
                group_param("Mutant", c017$Mutant)),
  posthoc = "tukey"
))

# ---- C018: six 4PL cytokine curves ----------------------------------------
analytes <- c("IL6", "TNFa", "IL1b", "IL10", "CXCL8", "VEGF")
c018_std <- list()
for (analyte in analytes) {
  dat <- read_fixture(paste0("c018_", analyte, "_standards.csv"))
  c018_std[[analyte]] <- dat
  add_req(paste0("c018_", analyte), "nlreg", list(
    x = dat$Concentration_ng_ml, y = dat$Response,
    model = "fourPL", ciWidth = 95
  ))
}
c018_samples <- read_fixture("c018_samples.csv")

# ---- C019: sandwich ELISA --------------------------------------------------
c019_std_all <- read_fixture("c019_standards.csv")
c019_samples <- read_fixture("c019_samples.csv")
c019_keep <- c019_std_all$Use_precomputed == 1
c019_std <- c019_std_all[c019_keep, ]
add_req("c019_4pl", "nlreg", list(
  x = c019_std$Concentration_ng_ml, y = c019_std$Mean_precomputed,
  model = "fourPL", ciWidth = 95
))

# ---- C020: parallel-line ANCOVA -------------------------------------------
c020 <- read_fixture("c020_parallel_long.csv")
c020_x <- log10(c020$Dose)
add_req("c020_additive", "ancova", list(
  x = c020_x, y = c020$Response, groups = c020$Formulation,
  interaction = FALSE, ciWidth = 95
))
add_req("c020_interaction", "ancova", list(
  x = c020_x, y = c020$Response, groups = c020$Formulation,
  interaction = TRUE, ciWidth = 95
))

# ---- C021: spike recovery --------------------------------------------------
c021 <- read_fixture("c021_recovery_wide.csv")
c021_names <- c("Serum_Low", "Serum_Mid", "Serum_High",
                "Urine_Low", "Urine_Mid", "Urine_High")
for (name in c021_names) {
  add_req(paste0("c021_", name), "ttestOne", list(
    values = c021[[name]], mu = 100, tails = 2, ciWidth = 95
  ))
}

# ---- C022: method-comparison trio -----------------------------------------
c022 <- read_fixture("c022_bridging.csv")
add_req("c022_paired", "ttestPaired", list(
  a = c022$OldLot, b = c022$NewLot, tails = 2, ciWidth = 95
))
add_req("c022_deming", "deming", list(
  a = c022$OldLot, b = c022$NewLot, errorRatio = 1, ciWidth = 95
))
add_req("c022_pb", "passingBablok", list(
  a = c022$OldLot, b = c022$NewLot, ciWidth = 95
))
add_req("c022_ba", "blandAltman", list(
  a = c022$OldLot, b = c022$NewLot, ciWidth = 95
))
# Published mcr 1.3.3.1 reference case (also used by r/test_methods.R).
pb_x <- 1:8
pb_y <- c(2.1, 4.0, 6.2, 7.9, 10.1, 11.8, 14.2, 15.9)
add_req("c022_pb_reference", "passingBablok", list(
  a = pb_x, b = pb_y, ciWidth = 95
))

# ---- C023: dilution linearity ---------------------------------------------
c023_long <- read_fixture("c023_dilution.csv")
c023_wide <- read_fixture("c023_recovery_wide.csv")
factors <- c(1, 2, 4, 8, 16, 32)
add_req("c023_lin", "linreg", list(
  x = c023_long$Expected, y = c023_long$Observed, ciWidth = 95
))
for (factor in factors) {
  add_req(paste0("c023_d", factor), "ttestOne", list(
    values = c023_wide[[paste0("Dilution_", factor)]],
    mu = 100, tails = 2, ciWidth = 95
  ))
}

# ---- C024: calibration bridging -------------------------------------------
c024 <- read_fixture("c024_calibrators.csv")
add_req("c024_deming", "deming", list(
  a = c024$OldLot, b = c024$NewLot, errorRatio = 1, ciWidth = 95
))

# ---- run the real stdio runner --------------------------------------------
req_file <- tempfile(fileext = ".jsonl")
resp_file <- tempfile(fileext = ".jsonl")
err_file <- tempfile(fileext = ".log")
on.exit(unlink(c(req_file, resp_file, err_file)), add = TRUE)
writeLines(vapply(requests, function(request) {
  toJSON(request, auto_unbox = TRUE, digits = NA, na = "null", null = "null")
}, character(1)), req_file)
status <- system2("Rscript", shQuote(runner),
                  stdin = req_file, stdout = resp_file, stderr = err_file)
if (status != 0L) {
  cat("FATAL: R runner exited with status", status, "\n")
  cat(readLines(err_file, warn = FALSE), sep = "\n")
  quit(status = 1L)
}
response_lines <- readLines(resp_file, warn = FALSE)
responses <- lapply(response_lines, function(line) {
  fromJSON(line, simplifyVector = FALSE)
})
by_id <- setNames(
  responses,
  vapply(responses, function(x) as.character(x$id), character(1))
)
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

cat(sprintf("Sent %d requests through %s\n\n", length(requests), runner))

# ---- C011 checks -----------------------------------------------------------
expected_ratio <- c011_raw$Target_BGsub / c011_raw$Loading_BGsub
control_mean <- mean(expected_ratio[c011_raw$Group == "Control"])
expected_fold <- expected_ratio / control_mean
check_close("C011 fixture normalized ratio", c011_raw$NormRatio_precomputed,
            expected_ratio, 2e-6)
check_close("C011 fixture fold of control", c011_raw$FoldControl_precomputed,
            expected_fold, 5e-6)
tt <- result("c011_tt")
tt_ref <- stats::t.test(c011$Control, c011$Treatment, var.equal = FALSE)
check_close("C011 Welch t", num(tt$t), unname(tt_ref$statistic))
check_close("C011 Welch df", num(tt$df), unname(tt_ref$parameter))
check_close("C011 Welch p", num(tt$p), tt_ref$p.value)
check_close("C011 mean difference", num(tt$meanDiff),
            mean(c011$Control) - mean(c011$Treatment))
an <- result("c011_anova")
an_ref <- summary(stats::aov(
  y ~ grp,
  data = data.frame(y = c(c011$Control, c011$Treatment),
                    grp = factor(rep(c("Control", "Treatment"), each = 6)))
))[[1L]]
check_close("C011 ANOVA F", num(an$f), unname(an_ref[1L, "F value"]))
check_close("C011 ANOVA p", num(an$p), unname(an_ref[1L, "Pr(>F)"]))
tukey_ref <- stats::TukeyHSD(stats::aov(
  y ~ grp,
  data = data.frame(y = c(c011$Control, c011$Treatment),
                    grp = factor(rep(c("Control", "Treatment"), each = 6)))
))$grp
row <- tukey_row(an, "Treatment", "Control")
check("C011 Tukey row exists", !is.null(row))
if (!is.null(row)) {
  check_close("C011 Tukey difference", num(row$diff), unname(tukey_ref[1L, "diff"]))
  check_close("C011 Tukey p", num(row$pAdj), unname(tukey_ref[1L, "p adj"]))
}

# ---- C012 checks -----------------------------------------------------------
ratio_control <- c012$Phospho_Control / c012$Total_Control
ratio_treatment <- c012$Phospho_Treatment / c012$Total_Treatment
control_mean <- mean(ratio_control)
check_close("C012 fixture control ratio", c012$Ratio_Control_precomputed,
            ratio_control, 2e-6)
check_close("C012 fixture treatment ratio", c012$Ratio_Treatment_precomputed,
            ratio_treatment, 2e-6)
check_close("C012 fixture percent control",
            c012$PctControl_Control_precomputed, 100 * ratio_control / control_mean,
            3e-6)
check_close("C012 fixture percent treatment",
            c012$PctControl_Treatment_precomputed,
            100 * ratio_treatment / control_mean, 3e-6)
paired <- result("c012_paired")
paired_ref <- stats::t.test(c012$PctControl_Control_precomputed,
                            c012$PctControl_Treatment_precomputed, paired = TRUE)
check_close("C012 paired t", num(paired$t), unname(paired_ref$statistic))
check_close("C012 paired p", num(paired$p), paired_ref$p.value)
check_close("C012 paired mean difference", num(paired$meanDiff),
            mean(c012$PctControl_Control_precomputed -
                   c012$PctControl_Treatment_precomputed))

# ---- C013 checks -----------------------------------------------------------
long <- data.frame(
  value = as.numeric(t(as.matrix(c013[, time_names]))),
  measure = factor(rep(time_names, times = nrow(c013)), levels = time_names),
  subject = factor(rep(c013$Subject, each = length(time_names)))
)
fit_rep <- stats::aov(value ~ measure + Error(subject/measure), data = long)
strata <- summary(fit_rep)
measure_tab <- NULL
for (stratum in strata) {
  for (tab in stratum) {
    if ("measure" %in% trimws(rownames(tab))) measure_tab <- tab
  }
}
rep_res <- result("c013_repeated")
check_close("C013 repeated F", num(rep_res$f), unname(measure_tab["measure", "F value"]))
check_close("C013 repeated df1", num(rep_res$df1), unname(measure_tab["measure", "Df"]))
check_close("C013 repeated df2", num(rep_res$df2), unname(measure_tab["Residuals", "Df"]))
check_close("C013 repeated p", num(rep_res$p), unname(measure_tab["measure", "Pr(>F)"]))
check("C013 no Tukey rows", is.null(rep_res$tukey) || length(rep_res$tukey) == 0L)
raw_p <- numeric(ncol(time_pairs))
for (j in seq_len(ncol(time_pairs))) {
  a <- time_pairs[1L, j]
  b <- time_pairs[2L, j]
  res <- result(paste0("c013_pair_", a, "_", b))
  ref <- stats::t.test(c013[[a]], c013[[b]], paired = TRUE)
  raw_p[j] <- ref$p.value
  check_close(paste0("C013 paired ", a, " vs ", b, " p"), num(res$p), ref$p.value)
  check_close(paste0("C013 paired ", a, " vs ", b, " diff"), num(res$meanDiff),
              mean(c013[[a]] - c013[[b]]))
}
adjusted <- stats::p.adjust(raw_p, method = "holm")
check("C013 Holm family size", length(adjusted) == 15L)
check("C013 all Holm-adjusted p in [0,1]", all(adjusted >= 0 & adjusted <= 1))

# ---- C014 checks -----------------------------------------------------------
decay <- result("c014_decay")
decay_ref <- stats::nls(Intensity ~ SSasymp(Chase_h, Asym, R0, lrc),
                        data = c014,
                        control = stats::nls.control(maxiter = 200, tol = 1e-8))
decay_coef <- stats::coef(decay_ref)
check_close("C014 Asym", param_est(decay, "Asym"), unname(decay_coef["Asym"]), 1e-6)
check_close("C014 R0", param_est(decay, "R0"), unname(decay_coef["R0"]), 1e-6)
check_close("C014 lrc", param_est(decay, "lrc"), unname(decay_coef["lrc"]), 1e-6)
k <- exp(param_est(decay, "lrc"))
half_life <- log(2) / k
k_ref <- exp(unname(decay_coef["lrc"]))
half_ref <- log(2) / k_ref
check_close("C014 k = exp(lrc)", k, k_ref, 1e-6)
check_close("C014 half-life", half_life, half_ref, 1e-6)
lrc_row <- param_row(decay, "lrc")
check("C014 lrc CI present", !is.null(lrc_row) &&
        is.finite(num(lrc_row$ciLow)) && is.finite(num(lrc_row$ciHigh)))
check("C014 half-life in 3.3-4.5 h", half_life > 3.3 && half_life < 4.5)

# ---- C015 checks -----------------------------------------------------------
lin <- result("c015_lin")
lin_ref <- stats::lm(Absorbance ~ Concentration_ug_ml, data = c015_std)
lin_ci <- stats::confint(lin_ref)
check_close("C015 intercept", num(lin$intercept), unname(stats::coef(lin_ref)[1L]))
check_close("C015 slope", num(lin$slope), unname(stats::coef(lin_ref)[2L]))
check_close("C015 slope CI low", num(lin$ciSlopeLow), unname(lin_ci[2L, 1L]))
check_close("C015 slope CI high", num(lin$ciSlopeHigh), unname(lin_ci[2L, 2L]))
unknown <- (c015_unknown$Absorbance - num(lin$intercept)) / num(lin$slope)
check("C015 all back-calculated values positive", all(unknown > 0))
check("C015 U5 above 800 standard", unknown[5L] > 800)
check("C015 U6 above 800 standard", unknown[6L] > 800)
check("C015 back-calculation within 20% of truth",
      all(abs(unknown - c015_unknown$TrueConcentration_ug_ml) /
            c015_unknown$TrueConcentration_ug_ml < 0.20))
check("C015 no inverse field", is.null(lin$inverse) && is.null(lin$backCalculated))

# ---- C016 checks (no R method required) -----------------------------------
c016 <- read_fixture("c016_purification.csv")
specific <- c016$Activity_U / c016$TotalProtein_mg
enrichment <- specific / specific[1L]
yield <- 100 * c016$Activity_U / c016$Activity_U[1L]
check_close("C016 specific activity", c016$SpecificActivity_precomputed,
            specific, 2e-6)
check_close("C016 fold enrichment", c016$FoldEnrichment_precomputed,
            enrichment, 2e-6)
check_close("C016 yield", c016$YieldPct_precomputed, yield, 1e-8)
check("C016 yield declines", utils::tail(yield, 1L) < yield[1L])

# ---- C017 checks -----------------------------------------------------------
an <- result("c017_anova")
y <- c(c017$IgG_control, c017$WT, c017$Mutant)
grp <- factor(rep(c("IgG_control", "WT", "Mutant"), each = 6),
              levels = c("IgG_control", "WT", "Mutant"))
fit_aov <- stats::aov(y ~ grp)
tab <- summary(fit_aov)[[1L]]
check_close("C017 ANOVA F", num(an$f), unname(tab[1L, "F value"]))
check_close("C017 ANOVA p", num(an$p), unname(tab[1L, "Pr(>F)"]))
tukey_ref <- stats::TukeyHSD(fit_aov)$grp
check_close("C017 WT-IgG Tukey p", num(tukey_row(an, "WT", "IgG_control")$pAdj),
            unname(tukey_ref["WT-IgG_control", "p adj"]))
check_close("C017 Mutant-IgG Tukey p",
            num(tukey_row(an, "Mutant", "IgG_control")$pAdj),
            unname(tukey_ref["Mutant-IgG_control", "p adj"]))
check_close("C017 Mutant-WT Tukey p", num(tukey_row(an, "Mutant", "WT")$pAdj),
            unname(tukey_ref["Mutant-WT", "p adj"]))
check("C017 Mutant vs IgG significant",
      num(tukey_row(an, "Mutant", "IgG_control")$pAdj) < 0.05)

# ---- C018 checks -----------------------------------------------------------
flagged <- character()
estimated <- list()
for (analyte in analytes) {
  dat <- c018_std[[analyte]]
  res <- result(paste0("c018_", analyte))
  fit <- fit_4pl(dat$Concentration_ng_ml, dat$Response)
  cf <- stats::coef(fit)
  check_close(paste0("C018 ", analyte, " A"), param_est(res, "A"),
              unname(cf["A"]), 2e-4)
  check_close(paste0("C018 ", analyte, " B"), param_est(res, "B"),
              unname(cf["B"]), 2e-4)
  check_close(paste0("C018 ", analyte, " xmid"), param_est(res, "xmid"),
              unname(cf["xmid"]), 2e-4)
  check_close(paste0("C018 ", analyte, " scal"), param_est(res, "scal"),
              unname(cf["scal"]), 2e-4)
  ec50 <- 10^param_est(res, "xmid")
  check(paste0("C018 ", analyte, " EC50 near fixture truth"),
        abs(ec50 - c(IL6 = 0.35, TNFa = 0.8, IL1b = 0.15,
                     IL10 = 1.2, CXCL8 = 0.5, VEGF = 2.5)[[analyte]]) /
          c(IL6 = 0.35, TNFa = 0.8, IL1b = 0.15,
            IL10 = 1.2, CXCL8 = 0.5, VEGF = 2.5)[[analyte]] < 0.25)
  check(paste0("C018 ", analyte, " log-dose note"),
        grepl("log10\\(dose\\)", res$note %||% ""))
  low <- min(dat$Response)
  high <- max(dat$Response)
  values <- c018_samples[[analyte]]
  estimated[[analyte]] <- vapply(seq_along(values), function(i) {
    if (values[i] < low || values[i] > high) {
      flagged <<- c(flagged, paste0(analyte, ":P", i))
      return(NA_real_)
    }
    inverse_4pl(values[i], fit)
  }, numeric(1))
}
check("C018 exactly two out-of-range samples",
      identical(sort(flagged), c("IL6:P7", "VEGF:P8")))
check("C018 all in-range estimates positive",
      all(vapply(estimated, function(x) all(x[is.finite(x)] > 0), logical(1))))

# ---- C019 checks -----------------------------------------------------------
rep_mean <- rowMeans(c019_std_all[, c("Rep1", "Rep2")])
rep_cv <- 100 * apply(c019_std_all[, c("Rep1", "Rep2")], 1L,
                      function(x) stats::sd(x) / mean(x))
check_close("C019 fixture duplicate means", c019_std_all$Mean_precomputed,
            rep_mean, 2e-6)
check_close("C019 fixture duplicate CV", c019_std_all$CVpct_precomputed,
            rep_cv, 2e-3)
failed <- which(rep_cv > 15)
check("C019 one failed standard at 1 ng/ml", identical(failed, 4L))
clean_keep <- rep_cv <= 15
check("C019 clean curve has seven standards", sum(clean_keep) == 7L)
fit019 <- fit_4pl(c019_std_all$Concentration_ng_ml[clean_keep],
                  rep_mean[clean_keep])
res019 <- result("c019_4pl")
cf019 <- stats::coef(fit019)
check_close("C019 A", param_est(res019, "A"), unname(cf019["A"]), 2e-4)
check_close("C019 B", param_est(res019, "B"), unname(cf019["B"]), 2e-4)
check_close("C019 xmid", param_est(res019, "xmid"), unname(cf019["xmid"]), 2e-4)
check_close("C019 scal", param_est(res019, "scal"), unname(cf019["scal"]), 2e-4)
sample_mean <- rowMeans(c019_samples[, c("Rep1", "Rep2")])
sample_cv <- 100 * apply(c019_samples[, c("Rep1", "Rep2")], 1L,
                         function(x) stats::sd(x) / mean(x))
check_close("C019 fixture sample means", c019_samples$Mean_precomputed,
            sample_mean, 2e-6)
check_close("C019 fixture sample CV", c019_samples$CVpct_precomputed,
            sample_cv, 2e-3)
qualified <- which(sample_cv <= 15)
check("C019 U8 is the CV outlier", identical(which(sample_cv > 15), 8L))
back <- vapply(qualified, function(i) {
  inverse_4pl(sample_mean[i], fit019)
}, numeric(1))
truth <- c019_samples$TrueConcentration_ng_ml[qualified]
check("C019 seven qualified sample estimates", length(back) == 7L)
check("C019 back-calculated concentrations within 25%",
      all(abs(back - truth) / truth < 0.25))
check("C019 qualified samples are U1-U7", identical(qualified, 1:7))

# ---- C020 checks -----------------------------------------------------------
add <- result("c020_additive")
inter <- result("c020_interaction")
fit_add <- stats::lm(Response ~ c020_x + Formulation, data = c020)
sm_add <- summary(fit_add)$coefficients
check("C020 additive model label", identical(add$model, "y ~ x + group"))
check_close("C020 intercept", coef_est(add, "(Intercept)"),
            unname(sm_add["(Intercept)", "Estimate"]))
check_close("C020 common slope", coef_est(add, "x"),
            unname(sm_add["c020_x", "Estimate"]))
check_close("C020 group effect", coef_est(add, "grpTest"),
            unname(sm_add["FormulationTest", "Estimate"]))
check_close("C020 slope SE", num(coef_row(add, "x")$se),
            unname(sm_add["c020_x", "Std. Error"]))
check_close("C020 slope p", num(coef_row(add, "x")$p),
            unname(sm_add["c020_x", "Pr(>|t|)"]))
check("C020 no coefficient CIs", is.null(coef_row(add, "x")$ciLow) &&
        is.null(coef_row(add, "x")$ciHigh))
check("C020 no residual df", is.null(add$dfResidual))
check("C020 no covariance", is.null(add$covariance))
check("C020 no relative potency", is.null(add$relativePotency))
fit_int <- stats::lm(Response ~ c020_x * Formulation, data = c020)
sm_int <- summary(fit_int)$coefficients
check_close("C020 interaction estimate", coef_est(inter, "x:grpTest"),
            unname(sm_int["c020_x:FormulationTest", "Estimate"]))
check_close("C020 interaction p", num(coef_row(inter, "x:grpTest")$p),
            unname(sm_int["c020_x:FormulationTest", "Pr(>|t|)"]))
check("C020 slopes are parallel", num(coef_row(inter, "x:grpTest")$p) > 0.05)
# What the app cannot return: slope CI, covariance, residual df, and a
# relative-potency interval.
slope_ci <- stats::confint(fit_add, "c020_x", level = 0.95)
check("C020 common-slope CI is below 1", slope_ci[2L] < 1)
cf <- stats::coef(fit_add)
slope <- unname(cf["c020_x"])
delta <- unname(cf["FormulationTest"])
rp <- 10^(delta / slope)
v <- stats::vcov(fit_add)
g <- c(0, -delta / slope^2, 1 / slope)
var_log10_rp <- as.numeric(t(g) %*% v %*% g)
se_log10_rp <- sqrt(var_log10_rp)
crit <- stats::qt(0.975, stats::df.residual(fit_add))
rp_ci <- 10^(delta / slope + c(-1, 1) * crit * se_log10_rp)
check("C020 relative potency ~2.37", abs(rp - 2.370648) < 1e-4)
check("C020 relative potency 95% CI inside 2.0-2.8",
      rp_ci[1L] > 2.0 && rp_ci[2L] < 2.8)
# Fieller interval for the ratio delta/slope, as an independent check on the
# delta-method interval above.
f_crit <- stats::qf(0.95, 1, stats::df.residual(fit_add))
a11 <- v["c020_x", "c020_x"]
a22 <- v["FormulationTest", "FormulationTest"]
a12 <- v["c020_x", "FormulationTest"]
fa <- slope^2 - f_crit * a11
fb <- -2 * (delta * slope - f_crit * a12)
fc <- delta^2 - f_crit * a22
disc <- fb^2 - 4 * fa * fc
fieller_log <- if (disc >= 0 && fa != 0) {
  sort((-fb + c(-1, 1) * sqrt(disc)) / (2 * fa))
} else {
  c(NA_real_, NA_real_)
}
fieller_rp <- 10^fieller_log
check("C020 Fieller relative-potency CI inside 2.0-2.8",
      all(is.finite(fieller_rp)) && fieller_rp[1L] > 2.0 && fieller_rp[2L] < 2.8)
check("C020 delta and Fieller intervals broadly agree",
      abs(fieller_rp[1L] - rp_ci[1L]) < 0.1 &&
        abs(fieller_rp[2L] - rp_ci[2L]) < 0.1)
check("C020 residual df is 27", stats::df.residual(fit_add) == 27)
adj_ref <- vapply(c("Reference", "Test"), function(level) {
  nd <- data.frame(c020_x = mean(c020_x),
                   Formulation = factor(level, levels = c("Reference", "Test")))
  unname(stats::predict(fit_add, newdata = nd))
}, numeric(1))
check("C020 two adjusted means", length(add$groupAdjMeans) == 2L)
check_close("C020 adjusted mean Reference", num(add$groupAdjMeans[[1L]]$mean),
            unname(adj_ref["Reference"]))
check_close("C020 adjusted mean Test", num(add$groupAdjMeans[[2L]]$mean),
            unname(adj_ref["Test"]))

# ---- C021 checks -----------------------------------------------------------
for (name in c021_names) {
  res <- result(paste0("c021_", name))
  ref <- stats::t.test(c021[[name]], mu = 100)
  check_close(paste0("C021 ", name, " mean"), mean(c021[[name]]),
              unname(ref$estimate))
  check_close(paste0("C021 ", name, " t"), num(res$t), unname(ref$statistic))
  check_close(paste0("C021 ", name, " p"), num(res$p), ref$p.value)
  check_close(paste0("C021 ", name, " CI low"), num(res$ciLow), ref$conf.int[1L])
  check_close(paste0("C021 ", name, " CI high"), num(res$ciHigh), ref$conf.int[2L])
  acceptable <- mean(c021[[name]]) >= 80 && mean(c021[[name]]) <= 120
  expected_acceptable <- name != "Urine_High"
  check(paste0("C021 ", name, " 80-120 acceptance gate"),
        identical(acceptable, expected_acceptable))
}
check("C021 urine high mean < 80", mean(c021$Urine_High) < 80)
check("C021 serum low statistically biased but practically acceptable",
      result("c021_Serum_Low")$p < 0.05 &&
        mean(c021$Serum_Low) > 80 && mean(c021$Serum_Low) < 120)
c021_long <- read_fixture("c021_recovery.csv")
recovery <- 100 * c021_long$Measured / c021_long$Expected
check_close("C021 fixture recovery", c021_long$RecoveryPct_precomputed,
            recovery, 2e-6)

# ---- C022 checks -----------------------------------------------------------
paired <- result("c022_paired")
deming <- result("c022_deming")
pb <- result("c022_pb")
ba <- result("c022_ba")
paired_ref <- stats::t.test(c022$OldLot, c022$NewLot, paired = TRUE)
check_close("C022 paired t", num(paired$t), unname(paired_ref$statistic))
check_close("C022 paired p", num(paired$p), paired_ref$p.value)
check_close("C022 paired mean difference", num(paired$meanDiff),
            mean(c022$OldLot - c022$NewLot))
dem_ref <- deming_reference(c022$OldLot, c022$NewLot)
check_close("C022 Deming slope", num(deming$slope), dem_ref$slope)
check_close("C022 Deming intercept", num(deming$intercept), dem_ref$intercept)
check_close("C022 Deming slope CI low", num(deming$ciSlopeLow), dem_ref$ciSlopeLow)
check_close("C022 Deming slope CI high", num(deming$ciSlopeHigh), dem_ref$ciSlopeHigh)
check_close("C022 Deming intercept CI low", num(deming$ciInterceptLow),
            dem_ref$ciInterceptLow)
check_close("C022 Deming intercept CI high", num(deming$ciInterceptHigh),
            dem_ref$ciInterceptHigh)
check("C022 Deming slope CI excludes 1", num(deming$ciSlopeLow) > 1)
pb_ref <- pb_reference(c022$OldLot, c022$NewLot)
check_close("C022 PB slope", num(pb$slope), pb_ref$slope)
check_close("C022 PB intercept", num(pb$intercept), pb_ref$intercept)
check_close("C022 PB slope CI low", num(pb$ciSlopeLow), pb_ref$ciSlopeLow)
check_close("C022 PB slope CI high", num(pb$ciSlopeHigh), pb_ref$ciSlopeHigh)
check_close("C022 PB intercept CI low", num(pb$ciInterceptLow),
            pb_ref$ciInterceptLow)
check_close("C022 PB intercept CI high", num(pb$ciInterceptHigh),
            pb_ref$ciInterceptHigh)
check("C022 PB pairwise slope count", num(pb$nSlopes) == 435)
check("C022 PB slope CI excludes 1", num(pb$ciSlopeLow) > 1)
# mcr reference case: both production and the independent implementation.
pb_mcr <- result("c022_pb_reference")
pb_ref_mcr <- pb_reference(pb_x, pb_y)
check_close("C022 mcr reference slope", num(pb_mcr$slope), 1.9773667, 1e-6)
check_close("C022 mcr reference intercept", num(pb_mcr$intercept), 0.1018499, 1e-6)
check_close("C022 mcr reference slope CI low", num(pb_mcr$ciSlopeLow), 1.9333333, 1e-6)
check_close("C022 mcr reference slope CI high", num(pb_mcr$ciSlopeHigh), 2.05, 1e-6)
check_close("C022 mcr reference intercept CI low", num(pb_mcr$ciInterceptLow), -0.15, 1e-6)
check_close("C022 mcr reference intercept CI high", num(pb_mcr$ciInterceptHigh), 0.30, 1e-6)
check_close("C022 independent mcr slope", pb_ref_mcr$slope, 1.9773667, 1e-6)
# Bland-Altman.
d <- c022$OldLot - c022$NewLot
m <- (c022$OldLot + c022$NewLot) / 2
mean_d <- mean(d)
sd_d <- stats::sd(d)
loa_low <- mean_d - 1.96 * sd_d
loa_high <- mean_d + 1.96 * sd_d
check_close("C022 BA bias", num(ba$meanDiff), mean_d)
check_close("C022 BA SD of differences", num(ba$sdDiff), sd_d)
check_close("C022 BA lower LoA", num(ba$loaLow), loa_low)
check_close("C022 BA upper LoA", num(ba$loaHigh), loa_high)
check_close("C022 BA bias CI low", num(ba$ciLow), paired_ref$conf.int[1L])
check_close("C022 BA bias CI high", num(ba$ciHigh), paired_ref$conf.int[2L])
check_close("C022 BA percent bias", num(ba$biasPercent), 100 * mean_d / mean(m))
check_close("C022 BA pair means", vec(lapply(ba$pairs, function(p) p$mean)), m,
            2e-6)
check_close("C022 BA pair differences", vec(lapply(ba$pairs, function(p) p$diff)), d,
            2e-6)
check("C022 BA LoA brackets zero", num(ba$loaLow) < 0 && num(ba$loaHigh) > 0)

# ---- C023 checks -----------------------------------------------------------
lin <- result("c023_lin")
lin_ref <- stats::lm(Observed ~ Expected, data = c023_long)
lin_ci <- stats::confint(lin_ref)
check_close("C023 observed-vs-expected slope", num(lin$slope),
            unname(stats::coef(lin_ref)["Expected"]))
check_close("C023 slope CI low", num(lin$ciSlopeLow), unname(lin_ci["Expected", 1L]))
check_close("C023 slope CI high", num(lin$ciSlopeHigh), unname(lin_ci["Expected", 2L]))
check("C023 overall slope CI contains 1",
      num(lin$ciSlopeLow) < 1 && num(lin$ciSlopeHigh) > 1)
affected <- integer()
for (factor in factors) {
  res <- result(paste0("c023_d", factor))
  values <- c023_wide[[paste0("Dilution_", factor)]]
  ref <- stats::t.test(values, mu = 100)
  check_close(paste0("C023 ", factor, "x t"), num(res$t), unname(ref$statistic))
  check_close(paste0("C023 ", factor, "x p"), num(res$p), ref$p.value)
  check_close(paste0("C023 ", factor, "x mean"), mean(values), unname(ref$estimate))
  is_affected <- mean(values) < 80 || mean(values) > 120 || ref$p.value < 0.05
  if (is_affected) affected <- c(affected, factor)
  if (factor < 16) {
    check(paste0("C023 ", factor, "x recovery acceptable"), ref$p.value > 0.05)
  } else {
    check(paste0("C023 ", factor, "x recovery affected"), ref$p.value < 0.01)
  }
}
check("C023 affected dilutions are 16x and 32x", identical(affected, c(16, 32)))

# ---- C024 checks -----------------------------------------------------------
dem <- result("c024_deming")
dem_ref <- deming_reference(c024$OldLot, c024$NewLot)
check_close("C024 Deming slope", num(dem$slope), dem_ref$slope)
check_close("C024 Deming intercept", num(dem$intercept), dem_ref$intercept)
check_close("C024 Deming slope CI low", num(dem$ciSlopeLow), dem_ref$ciSlopeLow)
check_close("C024 Deming slope CI high", num(dem$ciSlopeHigh), dem_ref$ciSlopeHigh)
check("C024 slope CI excludes 1", num(dem$ciSlopeLow) > 1)
levels <- sort(unique(c024$Nominal))
fitted_bias <- numeric(length(levels))
observed_bias <- numeric(length(levels))
for (i in seq_along(levels)) {
  idx <- c024$Nominal == levels[i]
  mean_old <- mean(c024$OldLot[idx])
  mean_new <- mean(c024$NewLot[idx])
  predicted <- num(dem$intercept) + num(dem$slope) * mean_old
  fitted_bias[i] <- 100 * (predicted - mean_old) / mean_old
  observed_bias[i] <- 100 * (mean_new - mean_old) / mean_old
}
check("C024 all fitted calibrator biases within +/-10%",
      all(abs(fitted_bias) <= 10))
check("C024 all observed calibrator biases within +/-10%",
      all(abs(observed_bias) <= 10))
check("C024 six calibrator levels", length(levels) == 6L)

cat(sprintf("\n%d checks, %d failures\n", passes + failures, failures))
if (failures > 0L) quit(status = 1L)
cat("All batch-2 independent base-R checks passed.\n")