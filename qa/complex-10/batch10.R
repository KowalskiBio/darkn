#!/usr/bin/env Rscript
# Independent R cross-checks for overnight QA batch 10 (C089-C100).
#
#   Rscript qa/complex-10/batch10.R
#
# Production requests are sent through the real stdio dispatcher r/darkn.R.
# The numerical contracts are then reconstructed independently with stats::lm,
# aov, nls, t.test, optim, survival::survfit/survdiff and (when available)
# lmerTest's Satterthwaite ANOVA. Vitest expectations are not reused. The
# script writes qa/complex-10/out/batch10-r.log, merges evidence into
# qa/complex-10/out/summary.json under baseR, and exits non-zero on any
# discrepancy. r/darkn.R is READ-ONLY.

suppressWarnings(suppressMessages(library(jsonlite)))

runner <- "r/darkn.R"
fixture_dir <- "qa/complex-10/fixtures"
out_dir <- "qa/complex-10/out"
dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
log_file <- file.path(out_dir, "batch10-r.log")
sink(log_file, split = TRUE)
on.exit(sink(), add = TRUE)
if (!file.exists(runner)) stop("run from the repository root: ", runner, " not found")
if (!dir.exists(fixture_dir)) {
  stop("fixtures missing: run node qa/complex-10/make-fixtures.mjs")
}

checks <- 0L
failures <- 0L
evidence <- list()

check <- function(label, actual, expected, tol = 1e-4) {
  checks <<- checks + 1L
  ok <- length(actual) == 1L && length(expected) == 1L &&
    is.finite(actual) && is.finite(expected) &&
    abs(actual - expected) <= tol * max(1, abs(expected))
  if (!ok) {
    failures <<- failures + 1L
    cat("FAIL", label, ": actual=", format(actual),
        " expected=", format(expected), "\n")
  } else {
    cat("PASS", label, "\n")
  }
  invisible(ok)
}

check_true <- function(label, condition) {
  checks <<- checks + 1L
  if (!isTRUE(condition)) {
    failures <<- failures + 1L
    cat("FAIL", label, "\n")
  } else {
    cat("PASS", label, "\n")
  }
  invisible(isTRUE(condition))
}

check_vector <- function(label, actual, expected, tol = 1e-6) {
  checks <<- checks + 1L
  ok <- length(actual) == length(expected) &&
    all(is.finite(actual)) && all(is.finite(expected)) &&
    (length(actual) == 0L ||
       max(abs(actual - expected)) <= tol * max(1, max(abs(expected))))
  if (!ok) {
    failures <<- failures + 1L
    cat("FAIL", label, ": lengths ", length(actual), "/", length(expected),
        " maxdiff ",
        if (length(actual) == length(expected) && length(actual)) {
          format(max(abs(actual - expected)))
        } else {
          "NA"
        }, "\n")
  } else {
    cat("PASS", label, "\n")
  }
  invisible(ok)
}

read_fixture <- function(name) {
  utils::read.csv(file.path(fixture_dir, name),
                  na.strings = c("", "NA"),
                  check.names = FALSE,
                  stringsAsFactors = FALSE)
}

`%||%` <- function(a, b) if (is.null(a)) b else a

requests <- list()
keys <- character()
add_req <- function(key, method, params) {
  if (key %in% keys) stop("duplicate request key: ", key)
  keys <<- c(keys, key)
  requests[[length(requests) + 1L]] <<- list(
    id = length(requests) + 1L, key = key, method = method, params = params
  )
}

group_payload <- function(names, values) {
  lapply(seq_along(names), function(i) list(name = names[i], values = values[[i]]))
}

# ---- C089: native 4PL and custom 5PL --------------------------------------
c089 <- read_fixture("c089_binding.csv")
c089_log_dose <- log10(c089$Dose)
c089_equation <- "A + (B - A) / (1 + 10^((xmid - x) * hill))^asym"
add_req("c089_4pl", "nlreg", list(
  x = c089$Dose, y = c089$Response, model = "fourPL", ciWidth = 95
))
add_req("c089_5pl", "customFit", list(
  x = c089_log_dose, y = c089$Response, equation = c089_equation,
  starts = list(A = 3, B = 96, xmid = 0.7, hill = 1.1, asym = 1),
  ciWidth = 95
))

# ---- C090: weighted linear calibration and unweighted custom fit ----------
c090 <- read_fixture("c090_weighting.csv")
c090_weight <- 1 / c090$Response^2
add_req("c090_custom_unweighted", "customFit", list(
  x = c090$Concentration, y = c090$Response,
  equation = "intercept + slope * x",
  starts = list(intercept = 0.03, slope = 1.8), ciWidth = 95
))
add_req("c090_lin_unweighted", "linreg", list(
  x = c090$Concentration, y = c090$Response, ciWidth = 95
))
add_req("c090_lin_weighted", "linreg", list(
  x = c090$Concentration, y = c090$Response, weights = c090_weight,
  ciWidth = 95
))

# ---- C091: manual per-species normalization + eight ANCOVAs ---------------
c091 <- read_fixture("c091_parallelism.csv")
c091_species <- unique(c091$Species)
c091_top_means <- vapply(c091_species, function(sp) {
  top <- max(c091$Dilution[c091$Species == sp])
  mean(c091$Response[c091$Species == sp & c091$Dilution == top])
}, numeric(1))
names(c091_top_means) <- c091_species
c091_normalized <- 100 * c091$Response /
  c091_top_means[match(c091$Species, names(c091_top_means))]

add_req("c091_overall_interaction", "ancova", list(
  x = c091$LogDose, y = c091_normalized, groups = c091$Species,
  interaction = TRUE, ciWidth = 95
))
add_req("c091_overall_additive", "ancova", list(
  x = c091$LogDose, y = c091_normalized, groups = c091$Species,
  ciWidth = 95
))
for (sp in c("Cynomolgus", "Mouse", "Rat")) {
  keep <- c091$Species %in% c("Human", sp)
  for (interaction in c(TRUE, FALSE)) {
    suffix <- if (interaction) "interaction" else "additive"
    params <- list(
      x = c091$LogDose[keep], y = c091_normalized[keep],
      groups = c091$Species[keep], ciWidth = 95
    )
    if (interaction) params$interaction <- TRUE
    add_req(paste0("c091_", sp, "_", suffix), "ancova", params)
  }
}

# ---- C092: parallel-line relative potency ---------------------------------
c092 <- read_fixture("c092_potency.csv")
add_req("c092_interaction", "ancova", list(
  x = c092$LogDose, y = c092$Response, groups = c092$Group,
  interaction = TRUE, ciWidth = 95
))
add_req("c092_additive", "ancova", list(
  x = c092$LogDose, y = c092$Response, groups = c092$Group,
  ciWidth = 95
))

# ---- C093: six one-site binding fits --------------------------------------
c093 <- read_fixture("c093_kd_panel.csv")
c093_ligands <- unique(c093$Ligand)
for (ligand in c093_ligands) {
  sub <- c093[c093$Ligand == ligand, , drop = FALSE]
  add_req(paste0("c093_", ligand), "nlreg", list(
    x = sub$Concentration, y = sub$Response,
    model = "oneSiteBinding", ciWidth = 95
  ))
}

# ---- C094: five-group ANOVA + Tukey ---------------------------------------
c094 <- read_fixture("c094_mutants.csv")
c094_mutants <- c("WT", "MutA", "MutB", "MutC", "MutD")
add_req("c094_anova", "anovaOne", list(
  groups = group_payload(c094_mutants, lapply(c094_mutants, function(nm) c094[[nm]])),
  ciWidth = 95, pAdj = "tukey"
))

# ---- C095: exponential decay and manual shelf life ------------------------
c095 <- read_fixture("c095_stability.csv")
c095_conditions <- c("2-8C", "25C", "30C", "40C")
for (condition in c095_conditions) {
  sub <- c095[c095$Condition == condition, , drop = FALSE]
  add_req(paste0("c095_", condition), "nlreg", list(
    x = sub$Time_months, y = sub$Response,
    model = "exponentialDecay", ciWidth = 95
  ))
}

# ---- C096: run normalization + random-intercept model ---------------------
c096 <- read_fixture("c096_crossrun.csv")
c096_runs <- unique(c096$Run)
c096_ref1 <- mean(c096$Raw[c096$Run == "Run1" & c096$Kind == "Reference"])
c096_run_factors <- vapply(c096_runs, function(run) {
  mean(c096$Raw[c096$Run == run & c096$Kind == "Reference"]) / c096_ref1
}, numeric(1))
names(c096_run_factors) <- c096_runs
c096_normalized <- c096$Raw /
  c096_run_factors[match(c096$Run, names(c096_run_factors))]
c096_test <- c096$Kind == "Test"
add_req("c096_mixed", "mixedModel", list(
  y = c096_normalized[c096_test],
  group = c096$Treatment[c096_test],
  subject = c096$Run[c096_test]
))

# ---- C097: response drift --------------------------------------------------
c097 <- read_fixture("c097_drift.csv")
add_req("c097_lin", "linreg", list(
  x = c097$RunOrder, y = c097$Response, ciWidth = 95
))

# ---- C098: nine paired t-tests and three one-site fits --------------------
c098_spec <- list(
  list(stem = "qpcr", a = "Control_Ct", b = "Treatment_Ct"),
  list(stem = "western", a = "Control_band", b = "Treatment_band"),
  list(stem = "elisa", a = "Control_conc", b = "Treatment_conc")
)
for (entry in c098_spec) {
  for (index in 1:3) {
    dat <- read_fixture(sprintf("c098_%s_%d.csv", entry$stem, index))
    add_req(sprintf("c098_%s_%d", entry$stem, index), "ttestPaired", list(
      a = dat[[entry$a]], b = dat[[entry$b]], tails = 2, ciWidth = 95
    ))
  }
}
for (index in 1:3) {
  dat <- read_fixture(sprintf("c098_kinetics_%d.csv", index))
  add_req(sprintf("c098_kinetics_%d", index), "nlreg", list(
    x = dat$Substrate, y = dat$Velocity,
    model = "oneSiteBinding", ciWidth = 95
  ))
}

# ---- C099: survival payload used by the teaching template pack ------------
c099 <- read_fixture("c099_templates.csv")
add_req("c099_survival", "survival", list(
  time = c099$Time, status = c099$Status, groups = c099$Group
))

# ---- C100: blinded and revealed ANOVA use identical values ----------------
c100 <- read_fixture("c100_blinded.csv")
c100_blinded <- c("Blinded_A", "Blinded_B", "Blinded_C")
add_req("c100_blinded_anova", "anovaOne", list(
  groups = group_payload(c100_blinded, lapply(c100_blinded, function(nm) c100[[nm]])),
  ciWidth = 95, pAdj = "tukey"
))
c100_revealed <- c("Control", "Low dose", "High dose")
add_req("c100_revealed_anova", "anovaOne", list(
  groups = group_payload(c100_revealed, lapply(c100_blinded, function(nm) c100[[nm]])),
  ciWidth = 95, pAdj = "tukey"
))

# ---- dispatch --------------------------------------------------------------
run_requests <- function(reqs) {
  infile <- tempfile()
  outfile <- tempfile()
  on.exit(unlink(c(infile, outfile)), add = TRUE)
  lines <- vapply(reqs, function(req) {
    jsonlite::toJSON(list(id = req$id, method = req$method, params = req$params),
                     auto_unbox = TRUE, digits = NA, na = "null")
  }, character(1))
  writeLines(lines, infile)
  status <- system2("Rscript", runner, stdin = infile, stdout = outfile)
  if (!identical(status, 0L)) stop("R runner exited with status ", status)
  lapply(readLines(outfile), function(line) {
    jsonlite::fromJSON(line, simplifyVector = FALSE)
  })
}

responses <- run_requests(requests)
by_id <- setNames(responses, vapply(responses, function(x) as.character(x$id), character(1)))
for (req in requests) {
  response <- by_id[[as.character(req$id)]]
  if (is.null(response)) {
    checks <<- checks + 1L
    failures <<- failures + 1L
    cat("FAIL missing response", req$key, "\n")
  } else {
    check_true(paste0("dispatch ", req$key), isTRUE(response$ok))
    if (!isTRUE(response$ok)) cat("  error:", response$error %||% "unknown", "\n")
  }
}

result <- function(key) {
  hit <- Filter(function(req) identical(req$key, key), requests)
  if (length(hit) != 1L) stop("unknown key ", key)
  response <- by_id[[as.character(hit[[1]]$id)]]
  if (!isTRUE(response$ok)) stop(key, " failed: ", response$error %||% "unknown")
  response$result
}
num <- function(value) {
  if (is.null(value) || length(value) == 0L) return(NA_real_)
  as.numeric(value[[1]])
}
vec <- function(value) as.numeric(unlist(value, use.names = FALSE))
param_row <- function(out, name) {
  rows <- Filter(function(row) identical(row$name, name), out$params)
  if (length(rows) != 1L) stop("missing parameter ", name)
  rows[[1]]
}
coef_row <- function(out, name) {
  rows <- Filter(function(row) identical(row$name, name), out$coefTable)
  if (length(rows) != 1L) stop("missing coefficient ", name)
  rows[[1]]
}

r2_of <- function(y, fit) {
  residual <- stats::residuals(fit)
  1 - sum(residual^2) / sum((y - mean(y))^2)
}

nls_control <- function(tol = 1e-6) {
  stats::nls.control(maxiter = 300L, tol = tol,
                     minFactor = 1 / 2^20, printEval = FALSE,
                     warnOnly = FALSE)
}

fit_one_site <- function(x, y) {
  fit <- tryCatch(
    stats::nls(y ~ Bmax * x / (Kd + x),
               start = list(Bmax = max(y), Kd = stats::median(x[x > 0])),
               control = nls_control()),
    error = function(err) NULL
  )
  if (is.null(fit)) {
    fit <- stats::nls(y ~ Bmax * x / (Kd + x),
                      start = list(Bmax = max(y) * 1.2,
                                   Kd = stats::median(x[x > 0])),
                      algorithm = "port", control = nls_control(1e-10))
  }
  fit
}

check_nls_result <- function(label, out, fit, y, ci = TRUE) {
  sm <- summary(fit)$coefficients
  ci_mat <- NULL
  if (ci) {
    ci_mat <- suppressWarnings(tryCatch(
      suppressMessages(stats::confint(fit, level = 0.95)),
      error = function(err) NULL
    ))
  }
  for (nm in rownames(sm)) {
    row <- param_row(out, nm)
    check(paste(label, nm, "estimate"), num(row$estimate), unname(sm[nm, 1L]))
    check(paste(label, nm, "SE"), num(row$se), unname(sm[nm, 2L]))
    if (!is.null(ci_mat) && nm %in% rownames(ci_mat)) {
      check(paste(label, nm, "CI low"), num(row$ciLow), unname(ci_mat[nm, 1L]))
      check(paste(label, nm, "CI high"), num(row$ciHigh), unname(ci_mat[nm, 2L]))
    }
  }
  check(paste(label, "R2"), num(out$r2), r2_of(y, fit))
  check_vector(paste(label, "fitted"), vec(out$fitted), as.numeric(stats::fitted(fit)))
  check_vector(paste(label, "residuals"), vec(out$residuals),
               as.numeric(stats::residuals(fit)))
}

check_lm_coefs <- function(label, out, fit, y) {
  sm <- summary(fit)$coefficients
  ci_mat <- suppressWarnings(tryCatch(
    stats::confint(fit, level = 0.95), error = function(err) NULL
  ))
  for (nm in rownames(sm)) {
    row <- coef_row(out, nm)
    check(paste(label, nm, "estimate"), num(row$estimate), unname(sm[nm, 1L]))
    check(paste(label, nm, "SE"), num(row$se), unname(sm[nm, 2L]))
    check(paste(label, nm, "p"), num(row$p), unname(sm[nm, 4L]))
    if (!is.null(ci_mat) && nm %in% rownames(ci_mat)) {
      check(paste(label, nm, "CI low"), num(row$ciLow), unname(ci_mat[nm, 1L]))
      check(paste(label, nm, "CI high"), num(row$ciHigh), unname(ci_mat[nm, 2L]))
    }
  }
  check(paste(label, "R2"), num(out$r2), unname(summary(fit)$r.squared))
  check(paste(label, "n"), num(out$n), length(y))
}

fit_ancova <- function(x, y, groups, interaction = FALSE) {
  grp <- factor(groups, levels = sort(unique(groups)))
  if (interaction) stats::lm(y ~ x * grp) else stats::lm(y ~ x + grp)
}

# ---- C089 independent nonlinear fits --------------------------------------
c089_4pl <- stats::nls(
  y ~ SSfpl(x, A, B, xmid, scal),
  data = data.frame(x = c089_log_dose, y = c089$Response)
)
check_nls_result("C089 4PL", result("c089_4pl"), c089_4pl, c089$Response)
check_true("C089 4PL notes log10 dose",
           grepl("log10\\(dose\\)", result("c089_4pl")$note %||% ""))

# The custom surface is fitted with a derivative-free optimizer followed by a
# bounded nls refinement, independently of customFit's AST machinery.
c089_obj <- function(p) {
  fitted <- p[1L] + (p[2L] - p[1L]) /
    (1 + 10^((p[3L] - c089_log_dose) * p[4L]))^p[5L]
  if (any(!is.finite(fitted))) return(1e100)
  sum((c089$Response - fitted)^2)
}
c089_opt <- stats::optim(
  c(3, 96, 0.7, 1.1, 1), c089_obj, method = "Nelder-Mead",
  control = list(maxit = 10000L, reltol = 1e-14)
)
check_true("C089 5PL optim converged", c089_opt$convergence == 0L)
c089_start <- as.list(stats::setNames(
  c089_opt$par, c("A", "B", "xmid", "hill", "asym")
))
c089_5pl <- stats::nls(
  y ~ A + (B - A) / (1 + 10^((xmid - x) * hill))^asym,
  data = data.frame(x = c089_log_dose, y = c089$Response),
  start = c089_start, algorithm = "port", control = nls_control(1e-10)
)
check_nls_result("C089 5PL", result("c089_5pl"), c089_5pl, c089$Response)
c089_asym <- param_row(result("c089_5pl"), "asym")
check_true("C089 asym CI crosses 1",
           num(c089_asym$ciLow) < 1 && num(c089_asym$ciHigh) > 1)
check_true("C089 delta R2 is negligible",
           abs(num(result("c089_5pl")$r2) - num(result("c089_4pl")$r2)) < 0.001)
evidence$c089 <- list(
  r2FourPl = num(result("c089_4pl")$r2),
  r2FivePl = num(result("c089_5pl")$r2),
  asym = num(c089_asym$estimate),
  asymCi = c(num(c089_asym$ciLow), num(c089_asym$ciHigh)),
  independentSseFourPl = sum(stats::residuals(c089_4pl)^2),
  independentSseFivePl = sum(stats::residuals(c089_5pl)^2)
)

# ---- C090 independent OLS / WLS -------------------------------------------
c090_lm <- stats::lm(Response ~ Concentration, data = c090)
c090_wlm <- stats::lm(Response ~ Concentration, data = c090, weights = c090_weight)
check("C090 unweighted intercept", num(result("c090_lin_unweighted")$intercept),
      unname(stats::coef(c090_lm)[1L]))
check("C090 unweighted slope", num(result("c090_lin_unweighted")$slope),
      unname(stats::coef(c090_lm)[2L]))
check("C090 unweighted slope SE", num(result("c090_lin_unweighted")$seSlope),
      unname(summary(c090_lm)$coefficients[2L, 2L]))
check("C090 unweighted R2", num(result("c090_lin_unweighted")$r2),
      unname(summary(c090_lm)$r.squared))
check("C090 weighted intercept", num(result("c090_lin_weighted")$intercept),
      unname(stats::coef(c090_wlm)[1L]))
check("C090 weighted slope", num(result("c090_lin_weighted")$slope),
      unname(stats::coef(c090_wlm)[2L]))
check("C090 weighted slope SE", num(result("c090_lin_weighted")$seSlope),
      unname(summary(c090_wlm)$coefficients[2L, 2L]))
check("C090 weighted R2", num(result("c090_lin_weighted")$r2),
      unname(summary(c090_wlm)$r.squared))
check_true("C090 weighted flag", isTRUE(result("c090_lin_weighted")$weighted))
check("C090 weight n", num(result("c090_lin_weighted")$weightSummary$n),
      length(c090_weight))
check("C090 weight min", num(result("c090_lin_weighted")$weightSummary$min),
      min(c090_weight))
check("C090 weight max", num(result("c090_lin_weighted")$weightSummary$max),
      max(c090_weight))
check("C090 custom intercept", num(param_row(result("c090_custom_unweighted"),
                                               "intercept")$estimate),
      unname(stats::coef(c090_lm)[1L]))
check("C090 custom slope", num(param_row(result("c090_custom_unweighted"),
                                           "slope")$estimate),
      unname(stats::coef(c090_lm)[2L]))
check("C090 custom R2", num(result("c090_custom_unweighted")$r2),
      unname(summary(c090_lm)$r.squared))
check_vector("C090 weighted residuals", vec(result("c090_lin_weighted")$residuals),
             as.numeric(stats::residuals(c090_wlm)))
c090_low <- c090$Concentration <= 0.5
c090_high <- c090$Concentration >= 10
low_unweighted <- sqrt(mean(stats::residuals(c090_lm)[c090_low]^2))
low_weighted <- sqrt(mean(stats::residuals(c090_wlm)[c090_low]^2))
high_unweighted <- sqrt(mean(stats::residuals(c090_lm)[c090_high]^2))
high_weighted <- sqrt(mean(stats::residuals(c090_wlm)[c090_high]^2))
check_true("C090 weighting improves low-end RMS", low_weighted < low_unweighted)
evidence$c090 <- list(
  slopeUnweighted = unname(stats::coef(c090_lm)[2L]),
  slopeWeighted = unname(stats::coef(c090_wlm)[2L]),
  lowEndRmsUnweighted = low_unweighted,
  lowEndRmsWeighted = low_weighted,
  highEndRmsUnweighted = high_unweighted,
  highEndRmsWeighted = high_weighted
)

# ---- C091 independent ANCOVA models ---------------------------------------
c091_out_int <- result("c091_overall_interaction")
c091_out_add <- result("c091_overall_additive")
c091_fit_int <- fit_ancova(c091$LogDose, c091_normalized,
                           c091$Species, TRUE)
c091_fit_add <- fit_ancova(c091$LogDose, c091_normalized,
                           c091$Species, FALSE)
check_lm_coefs("C091 overall interaction", c091_out_int, c091_fit_int,
               c091_normalized)
check_lm_coefs("C091 overall additive", c091_out_add, c091_fit_add,
               c091_normalized)
check_true("C091 interaction model has three x:grp terms",
           sum(grepl("^x:grp", vapply(c091_out_int$coefTable,
                                       function(row) row$name, character(1)))) == 3L)
check_true("C091 interaction R2 exceeds additive",
           num(c091_out_int$r2) > num(c091_out_add$r2))

c091_decisions <- list()
for (sp in c("Cynomolgus", "Mouse", "Rat")) {
  keep <- c091$Species %in% c("Human", sp)
  x <- c091$LogDose[keep]
  y <- c091_normalized[keep]
  groups <- c091$Species[keep]
  out_int <- result(paste0("c091_", sp, "_interaction"))
  out_add <- result(paste0("c091_", sp, "_additive"))
  fit_int <- fit_ancova(x, y, groups, TRUE)
  fit_add <- fit_ancova(x, y, groups, FALSE)
  check_lm_coefs(paste0("C091 ", sp, " interaction"), out_int, fit_int, y)
  check_lm_coefs(paste0("C091 ", sp, " additive"), out_add, fit_add, y)
  int_name <- grep("^x:grp", rownames(summary(fit_int)$coefficients),
                   value = TRUE)
  add_name <- grep("^grp", rownames(summary(fit_add)$coefficients),
                   value = TRUE)
  int_p <- unname(summary(fit_int)$coefficients[int_name, 4L])
  add_p <- unname(summary(fit_add)$coefficients[add_name, 4L])
  check(paste0("C091 ", sp, " interaction p"),
        num(coef_row(out_int, int_name)$p), int_p)
  check(paste0("C091 ", sp, " additive group p"),
        num(coef_row(out_add, add_name)$p), add_p)
  c091_decisions[[sp]] <- list(
    interactionTerm = int_name, interactionP = int_p,
    additiveGroupP = add_p, parallel = int_p >= 0.05
  )
}
check_true("C091 Rat is non-parallel",
           !isTRUE(c091_decisions$Rat$parallel))
check_true("C091 Mouse is parallel",
           isTRUE(c091_decisions$Mouse$parallel))
check_true("C091 Cynomolgus is parallel",
           isTRUE(c091_decisions$Cynomolgus$parallel))
check_true("C091 Mouse additive group effect is nonsignificant",
           c091_decisions$Mouse$additiveGroupP > 0.05)
evidence$c091 <- list(
  topMeans = as.list(c091_top_means),
  overallInteractionR2 = num(c091_out_int$r2),
  overallAdditiveR2 = num(c091_out_add$r2),
  humanComparisons = c091_decisions
)

# ---- C092 independent relative potency and delta interval -----------------
c092_fit_int <- fit_ancova(c092$LogDose, c092$Response, c092$Group, TRUE)
c092_fit_add <- fit_ancova(c092$LogDose, c092$Response, c092$Group, FALSE)
c092_out_int <- result("c092_interaction")
c092_out_add <- result("c092_additive")
check_lm_coefs("C092 interaction", c092_out_int, c092_fit_int, c092$Response)
check_lm_coefs("C092 additive", c092_out_add, c092_fit_add, c092$Response)
c092_coef <- stats::coef(c092_fit_add)
c092_slope <- unname(c092_coef["x"])
c092_shift <- unname(c092_coef["grpB_Test"])
c092_rp <- 10^(c092_shift / c092_slope)
c092_cov <- stats::vcov(c092_fit_add)
c092_gradient <- c(
  0,
  -log(10) * c092_shift / c092_slope^2,
  log(10) / c092_slope
)
c092_var <- as.numeric(t(c092_gradient) %*% c092_cov %*% c092_gradient)
c092_half <- stats::qt(0.975, df = stats::df.residual(c092_fit_add)) *
  sqrt(c092_var)
c092_ci <- exp(log(c092_rp) + c(-1, 1) * c092_half)
check("C092 relative potency", c092_rp, 1.1258395465622484, tol = 1e-8)
check("C092 RP CI low", c092_ci[1L], 1.0829188582055658, tol = 1e-8)
check("C092 RP CI high", c092_ci[2L], 1.170461364671223, tol = 1e-8)
check("C092 production slope", num(coef_row(c092_out_add, "x")$estimate),
      c092_slope)
check("C092 production shift", num(coef_row(c092_out_add, "grpB_Test")$estimate),
      c092_shift)
check_true("C092 interaction premise holds",
           num(coef_row(c092_out_int, "x:grpB_Test")$p) > 0.05)
check_true("C092 80-125% acceptance holds",
           c092_ci[1L] >= 0.8 && c092_ci[2L] <= 1.25)
check_true("C092 native relative potency is absent",
           is.null(c092_out_add$relativePotency) &&
             is.null(c092_out_add$potencyCiLow))
evidence$c092 <- list(
  slope = c092_slope, testMinusReferenceShift = c092_shift,
  relativePotency = c092_rp, ci95 = c092_ci,
  interactionP = num(coef_row(c092_out_int, "x:grpB_Test")$p),
  nativeGap = "R-C2-02: computed externally with base-R vcov and delta method"
)

# ---- C093 independent one-site fits ---------------------------------------
c093_kd <- list()
for (ligand in c093_ligands) {
  sub <- c093[c093$Ligand == ligand, , drop = FALSE]
  fit <- fit_one_site(sub$Concentration, sub$Response)
  out <- result(paste0("c093_", ligand))
  check_nls_result(paste0("C093 ", ligand), out, fit, sub$Response)
  check_true(paste0("C093 ", ligand, " converged"), isTRUE(out$converged))
  check_true(paste0("C093 ", ligand, " R2 > 0.98"), num(out$r2) > 0.98)
  kd <- num(param_row(out, "Kd")$estimate)
  c093_kd[[ligand]] <- kd
}
evidence$c093 <- list(kd = c093_kd)

# ---- C094 independent ANOVA and Tukey -------------------------------------
c094_long <- data.frame(
  y = as.numeric(unlist(c094[c094_mutants], use.names = FALSE)),
  grp = factor(rep(c094_mutants, each = nrow(c094)), levels = c094_mutants)
)
c094_fit <- stats::aov(y ~ grp, data = c094_long)
c094_tab <- summary(c094_fit)[[1L]]
c094_out <- result("c094_anova")
check("C094 F", num(c094_out$f), unname(c094_tab[1L, "F value"]))
check("C094 p", num(c094_out$p), unname(c094_tab[1L, "Pr(>F)"]))
check("C094 df1", num(c094_out$df1), unname(c094_tab[1L, "Df"]))
check("C094 df2", num(c094_out$df2), unname(c094_tab[2L, "Df"]))
for (i in seq_along(c094_mutants)) {
  values <- c094[[c094_mutants[i]]]
  row <- c094_out$groupStats[[i]]
  check(paste0("C094 ", c094_mutants[i], " mean"), num(row$mean), mean(values))
  check(paste0("C094 ", c094_mutants[i], " sd"), num(row$sd), stats::sd(values))
  check(paste0("C094 ", c094_mutants[i], " n"), num(row$n), length(values))
}
c094_tukey <- stats::TukeyHSD(c094_fit, "grp")$grp
for (row in c094_out$tukey) {
  rn <- paste0(row$group1, "-", row$group2)
  check(paste0("C094 Tukey ", rn, " diff"), num(row$diff),
        unname(c094_tukey[rn, "diff"]))
  check(paste0("C094 Tukey ", rn, " low"), num(row$ciLow),
        unname(c094_tukey[rn, "lwr"]))
  check(paste0("C094 Tukey ", rn, " high"), num(row$ciHigh),
        unname(c094_tukey[rn, "upr"]))
  check(paste0("C094 Tukey ", rn, " p"), num(row$pAdj),
        unname(c094_tukey[rn, "p adj"]))
}
evidence$c094 <- list(
  f = num(c094_out$f), p = num(c094_out$p),
  groupMeans = as.list(stats::setNames(
    vapply(c094_mutants, function(nm) mean(c094[[nm]]), numeric(1)),
    c094_mutants
  ))
)

# ---- C095 independent exponential decay and t90 ---------------------------
c095_shelf <- list()
for (condition in c095_conditions) {
  sub <- c095[c095$Condition == condition, , drop = FALSE]
  fit <- stats::nls(
    Response ~ SSasymp(Time_months, Asym, R0, lrc),
    data = sub, control = nls_control()
  )
  out <- result(paste0("c095_", condition))
  check_nls_result(paste0("C095 ", condition), out, fit, sub$Response)
  lrc <- unname(stats::coef(fit)["lrc"])
  k <- exp(lrc)
  t90 <- log(10) / k
  check(paste0("C095 ", condition, " k"), k,
        exp(num(param_row(out, "lrc")$estimate)))
  check(paste0("C095 ", condition, " t90"), t90,
        log(10) / exp(num(param_row(out, "lrc")$estimate)))
  c095_shelf[[condition]] <- list(
    lrc = lrc, k = k, t90 = t90, r2 = r2_of(sub$Response, fit),
    pass24Months = t90 >= 24
  )
}
check_true("C095 40C fails 24-month gate",
           !isTRUE(c095_shelf[["40C"]]$pass24Months))
check_true("C095 30C passes 24-month gate",
           isTRUE(c095_shelf[["30C"]]$pass24Months))
evidence$c095 <- list(shelf = c095_shelf)

# ---- C096 independent mixed model -----------------------------------------
c096_dat <- data.frame(
  y = c096_normalized[c096_test],
  group = factor(c096$Treatment[c096_test],
                 levels = sort(unique(c096$Treatment[c096_test]))),
  subject = factor(c096$Run[c096_test],
                   levels = sort(unique(c096$Run[c096_test])))
)
c096_fit <- lme4::lmer(y ~ group + (1 | subject), data = c096_dat, REML = TRUE)
c096_out <- result("c096_mixed")
c096_fixed <- summary(c096_fit)$coefficients
for (nm in rownames(c096_fixed)) {
  row <- Filter(function(entry) identical(entry$name, nm),
                c096_out$fixedEffects)[[1]]
  check(paste0("C096 ", nm, " estimate"), num(row$estimate),
        unname(c096_fixed[nm, 1L]))
  check(paste0("C096 ", nm, " SE"), num(row$se),
        unname(c096_fixed[nm, 2L]))
  check(paste0("C096 ", nm, " t"), num(row$t),
        unname(c096_fixed[nm, 3L]))
}
c096_vc <- as.data.frame(lme4::VarCorr(c096_fit))
c096_var_run <- c096_vc$vcov[c096_vc$grp == "subject"]
c096_var_resid <- c096_vc$vcov[c096_vc$grp == "Residual"]
check("C096 run variance", num(c096_out$varSubject), c096_var_run)
check("C096 residual variance", num(c096_out$varResidual), c096_var_resid)
check("C096 ICC", num(c096_out$icc),
      c096_var_run / (c096_var_run + c096_var_resid))
check("C096 n", num(c096_out$n), nrow(c096_dat))
check("C096 subjects", num(c096_out$nSubjects), nlevels(c096_dat$subject))
check("C096 groups", num(c096_out$nGroups), nlevels(c096_dat$group))
check("C096 drug effect > 15",
      num(Filter(function(row) identical(row$name, "groupDrug"),
                 c096_out$fixedEffects)[[1]]$estimate),
      unname(lme4::fixef(c096_fit)["groupDrug"]))
check_true("C096 drug effect exceeds 15", unname(lme4::fixef(c096_fit)["groupDrug"]) > 15)
# Independent Satterthwaite F test from lmerTest (not emmeans::joint_tests).
if (requireNamespace("lmerTest", quietly = TRUE)) {
  c096_lmerTest <- lmerTest::lmer(
    y ~ group + (1 | subject), data = c096_dat, REML = TRUE
  )
  c096_anova <- stats::anova(c096_lmerTest)
  check("C096 Satterthwaite F", num(c096_out$groupEffect$f),
        unname(c096_anova[1L, "F value"]))
  check("C096 Satterthwaite df1", num(c096_out$groupEffect$df1),
        unname(c096_anova[1L, "NumDF"]))
  check("C096 Satterthwaite df2", num(c096_out$groupEffect$df2),
        unname(c096_anova[1L, "DenDF"]))
  check("C096 Satterthwaite p", num(c096_out$groupEffect$p),
        unname(c096_anova[1L, "Pr(>F)"]))
} else {
  check("C096 two-level F equals t squared", num(c096_out$groupEffect$f),
        unname(c096_fixed["groupDrug", 3L])^2)
}
evidence$c096 <- list(
  runFactors = as.list(c096_run_factors),
  fixedEffects = c096_out$fixedEffects,
  groupEffect = c096_out$groupEffect,
  varRun = c096_var_run, varResidual = c096_var_resid,
  icc = c096_var_run / (c096_var_run + c096_var_resid)
)

# ---- C097 independent drift regression ------------------------------------
c097_fit <- stats::lm(Response ~ RunOrder, data = c097)
c097_out <- result("c097_lin")
check("C097 intercept", num(c097_out$intercept),
      unname(stats::coef(c097_fit)[1L]))
check("C097 slope", num(c097_out$slope),
      unname(stats::coef(c097_fit)[2L]))
check("C097 slope SE", num(c097_out$seSlope),
      unname(summary(c097_fit)$coefficients[2L, 2L]))
check("C097 slope p", num(c097_out$p),
      unname(summary(c097_fit)$coefficients[2L, 4L]))
check("C097 R2", num(c097_out$r2), unname(summary(c097_fit)$r.squared))
c097_drift <- 100 * unname(stats::coef(c097_fit)[2L]) * 400 /
  unname(stats::coef(c097_fit)[1L])
check_true("C097 drift exceeds 5%", c097_drift > 5)
evidence$c097 <- list(
  slope = unname(stats::coef(c097_fit)[2L]),
  intercept = unname(stats::coef(c097_fit)[1L]),
  slopeP = unname(summary(c097_fit)$coefficients[2L, 4L]),
  drift400Pct = c097_drift
)

# ---- C098 independent paired tests and kinetics ---------------------------
c098_evidence <- list()
for (entry in c098_spec) {
  for (index in 1:3) {
    key <- sprintf("c098_%s_%d", entry$stem, index)
    dat <- read_fixture(sprintf("c098_%s_%d.csv", entry$stem, index))
    ref <- stats::t.test(dat[[entry$a]], dat[[entry$b]], paired = TRUE,
                         conf.level = 0.95)
    out <- result(key)
    check(paste0("C098 ", key, " t"), num(out$t), unname(ref$statistic))
    check(paste0("C098 ", key, " df"), num(out$df), unname(ref$parameter))
    check(paste0("C098 ", key, " p"), num(out$p), unname(ref$p.value))
    check(paste0("C098 ", key, " meanDiff"), num(out$meanDiff),
          unname(ref$estimate))
    check(paste0("C098 ", key, " CI low"), num(out$ciLow),
          unname(ref$conf.int[1L]))
    check(paste0("C098 ", key, " CI high"), num(out$ciHigh),
          unname(ref$conf.int[2L]))
    c098_evidence[[key]] <- list(
      t = unname(ref$statistic), df = unname(ref$parameter),
      p = unname(ref$p.value), meanDiff = unname(ref$estimate)
    )
  }
}
for (index in 1:3) {
  key <- sprintf("c098_kinetics_%d", index)
  dat <- read_fixture(sprintf("c098_kinetics_%d.csv", index))
  fit <- fit_one_site(dat$Substrate, dat$Velocity)
  out <- result(key)
  check_nls_result(paste0("C098 ", key), out, fit, dat$Velocity)
  check_true(paste0("C098 ", key, " R2 > 0.99"), num(out$r2) > 0.99)
  c098_evidence[[key]] <- list(
    Bmax = unname(stats::coef(fit)["Bmax"]),
    Kd = unname(stats::coef(fit)["Kd"]),
    r2 = r2_of(dat$Velocity, fit)
  )
}
evidence$c098 <- c098_evidence

# ---- C099 independent Kaplan-Meier and log-rank ---------------------------
c099_dat <- data.frame(
  time = c099$Time, status = c099$Status,
  group = factor(c099$Group, levels = unique(c099$Group))
)
c099_fit <- survival::survfit(survival::Surv(time, status) ~ group,
                              data = c099_dat)
c099_out <- result("c099_survival")
check_true("C099 two curves", length(c099_out$curves) == 2L)
strata_names <- names(c099_fit$strata)
curve_names <- sub("^[^=]*=", "", strata_names)
ends <- cumsum(as.integer(c099_fit$strata))
starts <- c(1L, head(ends, -1L) + 1L)
for (i in seq_along(curve_names)) {
  idx <- starts[i]:ends[i]
  curve <- c099_out$curves[[i]]
  check_true(paste0("C099 curve name ", curve_names[i]),
             identical(curve$name, curve_names[i]))
  check_vector(paste0("C099 ", curve_names[i], " times"),
               vec(curve$times), as.numeric(c099_fit$time[idx]), tol = 0)
  check_vector(paste0("C099 ", curve_names[i], " survival"),
               vec(curve$surv), as.numeric(c099_fit$surv[idx]), tol = 1e-10)
  check_vector(paste0("C099 ", curve_names[i], " censoring"),
               vec(curve$nCensor), as.numeric(c099_fit$n.censor[idx]), tol = 0)
  subfit <- survival::survfit(
    survival::Surv(time, status) ~ 1,
    data = c099_dat[c099_dat$group == curve_names[i], , drop = FALSE]
  )
  med <- unname(summary(subfit)$table["median"])
  check(paste0("C099 ", curve_names[i], " median"),
        num(c099_out$medians[[i]]$median), med)
  check_vector(paste0("C099 ", curve_names[i], " at-risk"),
               vec(c099_out$atRisk[[i]]$atRisk),
               as.numeric(c099_fit$n.risk[idx]), tol = 0)
}
c099_lr <- survival::survdiff(survival::Surv(time, status) ~ group,
                               data = c099_dat)
check("C099 logrank chi-square", num(c099_out$logrank$chisq),
      unname(c099_lr$chisq))
check("C099 logrank df", num(c099_out$logrank$df), length(c099_lr$n) - 1L)
check("C099 logrank p", num(c099_out$logrank$p),
      stats::pchisq(unname(c099_lr$chisq), df = length(c099_lr$n) - 1L,
                    lower.tail = FALSE))
evidence$c099 <- list(
  logrank = c099_out$logrank,
  medians = c099_out$medians,
  note = "Template binding/title semantics are checked in Vitest, not R"
)

# ---- C100 independent ANOVA invariance under renames ----------------------
for (key in c("c100_blinded_anova", "c100_revealed_anova")) {
  out <- result(key)
  fit <- stats::aov(y ~ grp, data = data.frame(
    y = as.numeric(unlist(c100[c100_blinded], use.names = FALSE)),
    grp = factor(rep(c100_blinded, each = nrow(c100)), levels = c100_blinded)
  ))
  tab <- summary(fit)[[1L]]
  check(paste0("C100 ", key, " F"), num(out$f), unname(tab[1L, "F value"]))
  check(paste0("C100 ", key, " p"), num(out$p), unname(tab[1L, "Pr(>F)"]))
  check(paste0("C100 ", key, " df1"), num(out$df1), unname(tab[1L, "Df"]))
  check(paste0("C100 ", key, " df2"), num(out$df2), unname(tab[2L, "Df"]))
  for (i in seq_along(c100_blinded)) {
    check(paste0("C100 ", key, " mean ", i),
          num(out$groupStats[[i]]$mean), mean(c100[[c100_blinded[i]]]))
  }
}
check("C100 rename leaves p invariant",
      num(result("c100_blinded_anova")$p),
      num(result("c100_revealed_anova")$p), tol = 0)
check_true("C100 blinded labels retained",
           identical(vapply(result("c100_blinded_anova")$groupStats,
                            function(row) row$name, character(1)),
                     c100_blinded))
check_true("C100 revealed labels updated",
           identical(vapply(result("c100_revealed_anova")$groupStats,
                            function(row) row$name, character(1)),
                     c100_revealed))
evidence$c100 <- list(
  blindedP = num(result("c100_blinded_anova")$p),
  revealedP = num(result("c100_revealed_anova")$p),
  note = "Rename/staleness semantics are verified through projectReducer in Vitest"
)

# ---- persist ---------------------------------------------------------------
evidence$checks <- checks
evidence$failures <- failures
evidence$requests <- length(requests)
evidence$completedAt <- format(Sys.time(), "%Y-%m-%dT%H:%M:%SZ", tz = "UTC")
summary_file <- file.path(out_dir, "summary.json")
if (file.exists(summary_file)) {
  existing <- tryCatch(
    jsonlite::fromJSON(summary_file, simplifyVector = FALSE),
    error = function(err) list()
  )
  existing$baseR <- evidence
  jsonlite::write_json(existing, summary_file, auto_unbox = TRUE,
                       pretty = TRUE, null = "null", na = "null")
} else {
  jsonlite::write_json(list(baseR = evidence), summary_file,
                       auto_unbox = TRUE, pretty = TRUE,
                       null = "null", na = "null")
}
cat("\n", checks, "checks,", failures, "failures\n")
if (failures > 0L) quit(save = "no", status = 1L)
quit(save = "no", status = 0L)
