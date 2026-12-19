#!/usr/bin/env Rscript
# Independent base-R cross-checks for overnight QA batch 9 (C079-C088).
#
#   Rscript qa/complex-9/batch9.R
#
# Every production request is sent through the real stdio dispatcher
# r/darkn.R. Statistics are then reconstructed independently with stats::aov,
# t.test, lm, nls, shapiro.test, Grubbs' closed forms, robust fences, and
# standalone Deming/Passing-Bablok implementations on the same deterministic
# fixtures. Vitest expectations are not reused. The script writes
# qa/complex-9/out/batch9-r.log, merges numeric evidence into
# qa/complex-9/out/summary.json (baseR key), and exits non-zero on any
# discrepancy. r/darkn.R is READ-ONLY.

suppressWarnings(suppressMessages(library(jsonlite)))

runner <- "r/darkn.R"
fixture_dir <- "qa/complex-9/fixtures"
out_dir <- "qa/complex-9/out"
dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
log_file <- file.path(out_dir, "batch9-r.log")
sink(log_file, split = TRUE)
on.exit(sink(), add = TRUE)
if (!file.exists(runner)) stop("run from the repository root: ", runner, " not found")
if (!dir.exists(fixture_dir)) {
  stop("fixtures missing: run node qa/complex-9/make-fixtures.mjs")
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
    cat("FAIL", label, ": actual=", format(actual), " expected=", format(expected), "\n")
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

check_set <- function(label, actual, expected) {
  checks <<- checks + 1L
  ok <- length(actual) == length(expected) && all(actual == expected)
  if (!ok) {
    failures <<- failures + 1L
    cat("FAIL", label, ": actual=", paste(actual, collapse = ","),
        " expected=", paste(expected, collapse = ","), "\n")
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

mean_ci <- function(x, level = 0.95) {
  test <- stats::t.test(x, conf.level = level)
  list(mean = mean(x), sd = stats::sd(x), ciLow = unname(test$conf.int[1]),
       ciHigh = unname(test$conf.int[2]), pZero = unname(test$p.value))
}

# ---- request registry ------------------------------------------------------
requests <- list()
keys <- character()
add_req <- function(key, method, params) {
  if (key %in% keys) stop("duplicate request key: ", key)
  keys <<- c(keys, key)
  requests[[length(requests) + 1L]] <<- list(
    id = length(requests) + 1L, key = key, method = method, params = params
  )
}

c079 <- read_fixture("c079_freeze_thaw.csv")
c079_cycles <- paste0("Cycle", 0:3)
for (cycle in c079_cycles[-1]) {
  pct <- 100 * c079[[cycle]] / c079$Cycle0
  add_req(paste0("c079_desc_", cycle), "describe", list(values = pct, ciWidth = 95))
  add_req(paste0("c079_accept_", cycle), "ttestOne",
          list(values = pct, mu = 90, tails = 2, ciWidth = 95))
}
add_req("c079_rm", "anovaRepeated", list(
  groups = lapply(c079_cycles, function(name) list(name = name, values = c079[[name]])),
  subjectIds = c079$Sample
))
c079_pairs <- list(c("Cycle0","Cycle1"), c("Cycle0","Cycle2"),
                   c("Cycle0","Cycle3"), c("Cycle1","Cycle2"),
                   c("Cycle1","Cycle3"), c("Cycle2","Cycle3"))
for (pair in c079_pairs) {
  add_req(paste0("c079_pair_", pair[1], "_", pair[2]), "ttestPaired",
          list(a = c079[[pair[1]]], b = c079[[pair[2]]], tails = 2, ciWidth = 95))
}

c080 <- read_fixture("c080_bench_stability.csv")
add_req("c080_decay", "nlreg", list(
  x = c080$Time_h, y = c080$Concentration,
  model = "exponentialDecay", ciWidth = 95
))
c080_baseline <- mean(c080$Concentration[c080$Time_h == 0])
for (time in c(0, 2, 4, 8)) {
  pct <- 100 * c080$Concentration[c080$Time_h == time] / c080_baseline
  add_req(paste0("c080_desc_", time), "describe", list(values = pct, ciWidth = 95))
  add_req(paste0("c080_accept_", time), "ttestOne",
          list(values = pct, mu = 80, tails = 2, ciWidth = 95))
}

c081 <- read_fixture("c081_dilution_linearity.csv")
c081_recovery <- 100 * c081$Observed / c081$Expected
add_req("c081_lin", "linreg",
        list(x = c081$Expected, y = c081$Observed, ciWidth = 95))
for (factor in c(1, 2, 4, 8, 16)) {
  add_req(paste0("c081_recovery_", factor), "ttestOne",
          list(values = c081_recovery[c081$Dilution == factor],
               mu = 100, tails = 2, ciWidth = 95))
}
for (sample in unique(c081$Sample)) {
  add_req(paste0("c081_sample_", sample), "ttestOne",
          list(values = c081_recovery[c081$Sample == sample],
               mu = 100, tails = 2, ciWidth = 95))
}

c082 <- read_fixture("c082_matrix_effect.csv")
c082_recovery <- 100 * c082$Measured / c082$Spike
add_req("c082_ancova_interaction", "ancova",
        list(x = c082$Spike, y = c082$Measured, groups = c082$Matrix,
             interaction = TRUE, ciWidth = 95))
add_req("c082_ancova_additive", "ancova",
        list(x = c082$Spike, y = c082$Measured, groups = c082$Matrix,
             ciWidth = 95))
for (matrix in c("Buffer", "Serum")) {
  idx <- c082$Matrix == matrix
  add_req(paste0("c082_lin_", matrix), "linreg",
          list(x = c082$Spike[idx], y = c082$Measured[idx], ciWidth = 95))
  add_req(paste0("c082_recovery_", matrix), "ttestOne",
          list(values = c082_recovery[idx], mu = 100, tails = 2, ciWidth = 95))
}

c083 <- read_fixture("c083_precision.csv")
for (level in c("Low", "High")) {
  idx <- c083$Level == level
  add_req(paste0("c083_two_", level), "anovaTwo",
          list(values = c083$Value[idx], factorA = c083$Day[idx],
               factorB = c083$Operator[idx]))
  add_req(paste0("c083_desc_", level), "describe",
          list(values = c083$Value[idx], ciWidth = 95))
}

c084 <- read_fixture("c084_lod_loq.csv")
blank <- c084$Type == "Blank"
cal <- c084$Type == "Calibrator"
add_req("c084_blank_desc", "describe", list(values = c084$Signal[blank], ciWidth = 95))
add_req("c084_blank_norm", "normality", list(values = c084$Signal[blank]))
add_req("c084_cal_lin", "linreg",
        list(x = c084$Concentration[cal], y = c084$Signal[cal], ciWidth = 95))

c085 <- read_fixture("c085_plate_triplicates.csv")
for (i in seq_len(nrow(c085))) {
  values <- as.numeric(c085[i, c("Rep1", "Rep2", "Rep3")])
  plate <- c085$Plate[i]
  add_req(paste0("c085_grubbs_", plate), "grubbs", list(values = values))
  add_req(paste0("c085_grubbs_one_", plate), "grubbs",
          list(values = values, twoSided = FALSE))
}

c086 <- read_fixture("c086_reader_comparison.csv")
add_req("c086_deming", "deming",
        list(a = c086$ReaderA, b = c086$ReaderB, errorRatio = 1, ciWidth = 95))
add_req("c086_pb", "passingBablok",
        list(a = c086$ReaderA, b = c086$ReaderB, ciWidth = 95))
add_req("c086_ba", "blandAltman",
        list(a = c086$ReaderA, b = c086$ReaderB, ciWidth = 95))
add_req("c086_corr", "corrmatrix", list(
  columns = list(
    list(name = "ReaderA", values = c086$ReaderA),
    list(name = "ReaderB", values = c086$ReaderB)
  ),
  method = "pearson"
))

c087 <- read_fixture("c087_robustness_doe.csv")
add_req("c087_two", "anovaTwo",
        list(values = c087$Activity, factorA = as.character(c087$pH),
             factorB = as.character(c087$Temperature), pAdj = "tukey"))

c088 <- read_fixture("c088_reference_donors.csv")
add_req("c088_desc", "describe", list(values = c088$Value, ciWidth = 95))
add_req("c088_norm", "normality", list(values = c088$Value))
add_req("c088_rout", "routOutlier", list(y = c088$Value, q = 0.01))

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
  responses <- lapply(readLines(outfile), function(line) {
    jsonlite::fromJSON(line, simplifyVector = FALSE)
  })
  responses
}

`%||%` <- function(a, b) if (is.null(a)) b else a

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
    if (!isTRUE(response$ok)) {
      cat("  error:", response$error %||% "unknown", "\n")
    }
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
coef_row <- function(result, name) {
  rows <- Filter(function(row) identical(row$name, name), result$coefTable)
  if (length(rows) != 1L) stop("missing coefficient ", name)
  rows[[1]]
}

# ---- C079 independent repeated-measures ANOVA -----------------------------
long <- data.frame(
  subject = factor(rep(c079$Sample, times = 4)),
  cycle = factor(rep(c079_cycles, each = nrow(c079)), levels = c079_cycles),
  value = as.numeric(unlist(c079[c079_cycles], use.names = FALSE))
)
fit <- stats::aov(value ~ cycle + Error(subject / cycle), data = long)
rm_tab <- summary(fit)[["Error: subject:cycle"]][[1]]
check("C079 RM F", num(result("c079_rm")$f), unname(rm_tab["cycle", "F value"]))
check("C079 RM df1", num(result("c079_rm")$df1), unname(rm_tab["cycle", "Df"]))
check("C079 RM p", num(result("c079_rm")$p), unname(rm_tab["cycle", "Pr(>F)"]))
for (pair in c079_pairs) {
  key <- paste0("c079_pair_", pair[1], "_", pair[2])
  ref <- stats::t.test(c079[[pair[1]]], c079[[pair[2]]], paired = TRUE)
  check(paste0(key, " p"), num(result(key)$p), unname(ref$p.value))
  check(paste0(key, " meanDiff"), num(result(key)$meanDiff),
        unname(ref$estimate))
}
for (cycle in c079_cycles[-1]) {
  pct <- 100 * c079[[cycle]] / c079$Cycle0
  ref <- mean_ci(pct)
  out <- result(paste0("c079_desc_", cycle))
  check(paste0("C079 ", cycle, " mean"), num(out$mean), ref$mean)
  check(paste0("C079 ", cycle, " sd"), num(out$sd), ref$sd)
  check(paste0("C079 ", cycle, " ciLow"), num(out$ciLow), ref$ciLow)
  check(paste0("C079 ", cycle, " ciHigh"), num(out$ciHigh), ref$ciHigh)
  accept <- result(paste0("c079_accept_", cycle))
  test90 <- stats::t.test(pct, mu = 90)
  check(paste0("C079 ", cycle, " p vs 90"), num(accept$p), unname(test90$p.value))
  check(paste0("C079 ", cycle, " meanDiff vs 90"), num(accept$meanDiff),
        mean(pct) - 90)
}
evidence$c079 <- list(rmP = unname(rm_tab["cycle", "Pr(>F)"]),
                      cycle3Mean = mean(100 * c079$Cycle3 / c079$Cycle0),
                      cycle3Pass = mean_ci(100 * c079$Cycle3 / c079$Cycle0)$ciLow >= 90)

# ---- C080 independent nonlinear fit and percent remaining -----------------
c080_fit <- stats::nls(Concentration ~ SSasymp(Time_h, Asym, R0, lrc), data = c080)
c080_coef <- summary(c080_fit)$coefficients
c080_out <- result("c080_decay")
c080_profile_ci <- suppressMessages(stats::confint(c080_fit, level = 0.95))
for (name in c("Asym", "R0", "lrc")) {
  param <- Filter(function(row) identical(row$name, name), c080_out$params)[[1]]
  check(paste0("C080 ", name), num(param$estimate), unname(c080_coef[name, "Estimate"]))
  check(paste0("C080 ", name, " SE"), num(param$se), unname(c080_coef[name, "Std. Error"]))
  for (side in c("low", "high")) {
    reference_limit <- c080_profile_ci[name, if (side == "low") 1L else 2L]
    dispatched_limit <- param[[if (side == "low") "ciLow" else "ciHigh"]]
    if (is.finite(reference_limit)) {
      check(paste0("C080 ", name, " CI ", side), num(dispatched_limit), reference_limit)
    } else {
      check_true(paste0("C080 ", name, " unbounded CI ", side, " serializes null"),
                 is.na(reference_limit) && is.null(dispatched_limit))
    }
  }
}
c080_r2 <- 1 - sum(stats::residuals(c080_fit)^2) /
  sum((c080$Concentration - mean(c080$Concentration))^2)
check("C080 r2", num(c080_out$r2), c080_r2)
for (time in c(0, 2, 4, 8)) {
  pct <- 100 * c080$Concentration[c080$Time_h == time] / c080_baseline
  ref <- mean_ci(pct)
  out <- result(paste0("c080_desc_", time))
  check(paste0("C080 ", time, "h mean"), num(out$mean), ref$mean)
  check(paste0("C080 ", time, "h sd"), num(out$sd), ref$sd)
  check(paste0("C080 ", time, "h ciLow"), num(out$ciLow), ref$ciLow)
  check(paste0("C080 ", time, "h ciHigh"), num(out$ciHigh), ref$ciHigh)
  accept <- result(paste0("c080_accept_", time))
  test80 <- stats::t.test(pct, mu = 80)
  check(paste0("C080 ", time, "h p vs 80"), num(accept$p), unname(test80$p.value))
  check(paste0("C080 ", time, "h meanDiff vs 80"), num(accept$meanDiff),
        mean(pct) - 80)
}
evidence$c080 <- list(
  k = exp(unname(c080_coef["lrc", "Estimate"])),
  halfLife = log(2) / exp(unname(c080_coef["lrc", "Estimate"])),
  r2 = c080_r2,
  eightHourMean = mean(100 * c080$Concentration[c080$Time_h == 8] / c080_baseline),
  eightHourPass = mean_ci(100 * c080$Concentration[c080$Time_h == 8] / c080_baseline)$ciLow >= 80
)

# ---- C081 independent regression and recovery tests -----------------------
c081_fit <- stats::lm(Observed ~ Expected, data = c081)
c081_summary <- summary(c081_fit)
c081_ci <- stats::confint(c081_fit, level = 0.95)
c081_out <- result("c081_lin")
check("C081 slope", num(c081_out$slope), unname(stats::coef(c081_fit)["Expected"]))
check("C081 intercept", num(c081_out$intercept), unname(stats::coef(c081_fit)["(Intercept)"]))
check("C081 slope CI low", num(c081_out$ciSlopeLow), c081_ci["Expected", 1])
check("C081 slope CI high", num(c081_out$ciSlopeHigh), c081_ci["Expected", 2])
check("C081 r2", num(c081_out$r2), unname(c081_summary$r.squared))
check("C081 slope=0 p", num(c081_out$p),
      unname(c081_summary$coefficients["Expected", "Pr(>|t|)"]))
for (factor in c(1, 2, 4, 8, 16)) {
  values <- c081_recovery[c081$Dilution == factor]
  ref <- stats::t.test(values, mu = 100)
  out <- result(paste0("c081_recovery_", factor))
  check(paste0("C081 ", factor, "x meanDiff"), num(out$meanDiff), mean(values) - 100)
  check(paste0("C081 ", factor, "x ciLow"), num(out$ciLow), unname(ref$conf.int[1]))
  check(paste0("C081 ", factor, "x ciHigh"), num(out$ciHigh), unname(ref$conf.int[2]))
  check(paste0("C081 ", factor, "x p"), num(out$p), unname(ref$p.value))
}
for (sample in unique(c081$Sample)) {
  values <- c081_recovery[c081$Sample == sample]
  ref <- stats::t.test(values, mu = 100)
  out <- result(paste0("c081_sample_", sample))
  check(paste0("C081 ", sample, " meanDiff"), num(out$meanDiff), mean(values) - 100)
  check(paste0("C081 ", sample, " p"), num(out$p), unname(ref$p.value))
}
evidence$c081 <- list(slope = unname(stats::coef(c081_fit)["Expected"]),
                      slopeCi = unname(c081_ci["Expected", ]),
                      slopeOneInCi = c081_ci["Expected", 1] < 1 &&
                        c081_ci["Expected", 2] > 1,
                      recovery16 = mean(c081_recovery[c081$Dilution == 16]))

# ---- C082 independent ANCOVA / matrix recovery ----------------------------
c082_interaction <- stats::lm(Measured ~ Spike * Matrix, data = c082)
c082_additive <- stats::lm(Measured ~ Spike + Matrix, data = c082)
int_coef <- summary(c082_interaction)$coefficients
add_coef <- summary(c082_additive)$coefficients
out_int <- result("c082_ancova_interaction")
out_add <- result("c082_ancova_additive")
check("C082 interaction estimate", num(coef_row(out_int, "x:grpSerum")$estimate),
      unname(int_coef["Spike:MatrixSerum", "Estimate"]))
check("C082 interaction p", num(coef_row(out_int, "x:grpSerum")$p),
      unname(int_coef["Spike:MatrixSerum", "Pr(>|t|)"]))
check("C082 additive group estimate", num(coef_row(out_add, "grpSerum")$estimate),
      unname(add_coef["MatrixSerum", "Estimate"]))
check("C082 additive group p", num(coef_row(out_add, "grpSerum")$p),
      unname(add_coef["MatrixSerum", "Pr(>|t|)"]))
for (matrix in c("Buffer", "Serum")) {
  idx <- c082$Matrix == matrix
  fit_matrix <- stats::lm(Measured ~ Spike, data = c082[idx, ])
  ci_matrix <- stats::confint(fit_matrix, level = 0.95)
  out_matrix <- result(paste0("c082_lin_", matrix))
  check(paste0("C082 ", matrix, " slope"),
        num(out_matrix$slope), unname(stats::coef(fit_matrix)["Spike"]))
  check(paste0("C082 ", matrix, " slope low"),
        num(out_matrix$ciSlopeLow), ci_matrix["Spike", 1])
  check(paste0("C082 ", matrix, " slope high"),
        num(out_matrix$ciSlopeHigh), ci_matrix["Spike", 2])
  ref <- stats::t.test(c082_recovery[idx], mu = 100)
  recovery <- result(paste0("c082_recovery_", matrix))
  check(paste0("C082 ", matrix, " recovery mean"),
        num(recovery$meanDiff), mean(c082_recovery[idx]) - 100)
  check(paste0("C082 ", matrix, " recovery ciLow"),
        num(recovery$ciLow), unname(ref$conf.int[1]))
  check(paste0("C082 ", matrix, " recovery ciHigh"),
        num(recovery$ciHigh), unname(ref$conf.int[2]))
  check(paste0("C082 ", matrix, " recovery p"),
        num(recovery$p), unname(ref$p.value))
}
evidence$c082 <- list(
  interactionP = unname(int_coef["Spike:MatrixSerum", "Pr(>|t|)"]),
  bufferSlope = unname(stats::coef(stats::lm(Measured ~ Spike, data = c082[c082$Matrix == "Buffer", ]))["Spike"]),
  serumSlope = unname(stats::coef(stats::lm(Measured ~ Spike, data = c082[c082$Matrix == "Serum", ]))["Spike"]),
  bufferRecovery = mean(c082_recovery[c082$Matrix == "Buffer"]),
  serumRecovery = mean(c082_recovery[c082$Matrix == "Serum"])
)

# ---- C083 independent two-way decompositions ------------------------------
evidence$c083 <- list()
for (level in c("Low", "High")) {
  idx <- c083$Level == level
  dat <- c083[idx, ]
  fit_two <- stats::aov(Value ~ Day * Operator, data = dat)
  tab <- summary(fit_two)[[1]]
  rownames(tab) <- trimws(rownames(tab))
  out <- result(paste0("c083_two_", level))
  mapping <- c(A = "Day", B = "Operator", "A:B interaction" = "Day:Operator",
               Residuals = "Residuals")
  for (source in names(mapping)) {
    rn <- mapping[[source]]
    row <- Filter(function(entry) identical(entry$source, source), out$rows)[[1]]
    check(paste0("C083 ", level, " ", source, " df"),
          num(row$df), unname(tab[rn, "Df"]))
    check(paste0("C083 ", level, " ", source, " SS"),
          num(row$ss), unname(tab[rn, "Sum Sq"]))
    check(paste0("C083 ", level, " ", source, " MS"),
          num(row$ms), unname(tab[rn, "Mean Sq"]))
    if (source != "Residuals") {
      check(paste0("C083 ", level, " ", source, " F"),
            num(row$f), unname(tab[rn, "F value"]))
      check(paste0("C083 ", level, " ", source, " p"),
            num(row$p), unname(tab[rn, "Pr(>F)"]))
    }
  }
  desc <- result(paste0("c083_desc_", level))
  ref_desc <- mean_ci(dat$Value)
  check(paste0("C083 ", level, " mean"), num(desc$mean), ref_desc$mean)
  check(paste0("C083 ", level, " sd"), num(desc$sd), ref_desc$sd)
  check(paste0("C083 ", level, " ciLow"), num(desc$ciLow), ref_desc$ciLow)
  check(paste0("C083 ", level, " ciHigh"), num(desc$ciHigh), ref_desc$ciHigh)
  ms_a <- unname(tab["Day", "Mean Sq"])
  ms_b <- unname(tab["Operator", "Mean Sq"])
  ms_ab <- unname(tab["Day:Operator", "Mean Sq"])
  ms_res <- unname(tab["Residuals", "Mean Sq"])
  evidence$c083[[level]] <- list(
    day = max(0, (ms_a - ms_ab) / 6),
    operator = max(0, (ms_b - ms_ab) / 6),
    interaction = max(0, (ms_ab - ms_res) / 2),
    residual = ms_res,
    cvPercent = 100 * stats::sd(dat$Value) / mean(dat$Value)
  )
}

# ---- C084 independent blank/calibration thresholds ------------------------
blank_values <- c084$Signal[blank]
blank_mean <- mean(blank_values)
blank_sd <- stats::sd(blank_values)
blank_desc <- result("c084_blank_desc")
blank_norm <- result("c084_blank_norm")
check("C084 blank n", num(blank_desc$n), length(blank_values))
check("C084 blank mean", num(blank_desc$mean), blank_mean)
check("C084 blank sd", num(blank_desc$sd), blank_sd)
check("C084 blank CI low", num(blank_desc$ciLow), mean_ci(blank_values)$ciLow)
check("C084 blank CI high", num(blank_desc$ciHigh), mean_ci(blank_values)$ciHigh)
sh <- stats::shapiro.test(blank_values)
check("C084 Shapiro W", num(blank_norm$w), unname(sh$statistic))
check("C084 Shapiro p", num(blank_norm$p), unname(sh$p.value))
cal_fit <- stats::lm(Signal ~ Concentration, data = c084[cal, ])
cal_out <- result("c084_cal_lin")
check("C084 calibration slope", num(cal_out$slope),
      unname(stats::coef(cal_fit)["Concentration"]))
check("C084 calibration intercept", num(cal_out$intercept),
      unname(stats::coef(cal_fit)["(Intercept)"]))
check("C084 calibration r2", num(cal_out$r2),
      unname(summary(cal_fit)$r.squared))
lod_signal <- blank_mean + 3 * blank_sd
loq_signal <- blank_mean + 10 * blank_sd
lod_conc <- (lod_signal - unname(stats::coef(cal_fit)["(Intercept)"])) /
  unname(stats::coef(cal_fit)["Concentration"])
loq_conc <- (loq_signal - unname(stats::coef(cal_fit)["(Intercept)"])) /
  unname(stats::coef(cal_fit)["Concentration"])
rates <- lapply(c(0.1, 0.2, 0.5, 1, 2, 5), function(level) {
  values <- c084$Signal[cal & c084$Concentration == level]
  c(level = level, lod = mean(values > lod_signal), loq = mean(values > loq_signal))
})
evidence$c084 <- list(
  lodSignal = lod_signal, loqSignal = loq_signal,
  lodConcentration = lod_conc, loqConcentration = loq_conc,
  rates = rates,
  blankFlags = sum(blank_values > lod_signal)
)
check_true("C084 no blank above LOD", all(blank_values <= lod_signal))
check_true("C084 LOD below LOQ", lod_conc < loq_conc)
check("C084 0.2 detection LOD", rates[[2]]["lod"], 5 / 6)
check("C084 0.5 detection LOQ", rates[[3]]["loq"], 0.5)
check("C084 1.0 detection LOQ", rates[[4]]["loq"], 1)

# ---- C085 independent Grubbs closed forms ---------------------------------
grubbs_reference <- function(values, alpha = 0.05, two_sided = TRUE) {
  x <- as.numeric(values)
  n <- length(x)
  g <- max(abs(x - mean(x))) / stats::sd(x)
  tail <- if (two_sided) alpha / (2 * n) else alpha / n
  tcrit <- stats::qt(1 - tail, n - 2)
  critical <- ((n - 1) / sqrt(n)) * sqrt(tcrit^2 / (n - 2 + tcrit^2))
  denom <- (n - 1)^2 - n * g^2
  tstat <- if (denom > 0) g * sqrt(n * (n - 2) / denom) else Inf
  multiplier <- if (two_sided) 2 * n else n
  p <- min(1, multiplier * stats::pt(-tstat, n - 2))
  idx <- which.max(abs(x - mean(x)))
  is_outlier <- g > critical
  list(g = g, critical = critical, p = p,
       outlierIndex = if (is_outlier) idx else NA_integer_,
       outlierValue = if (is_outlier) x[idx] else NA_real_,
       isOutlier = is_outlier)
}
flagged_two <- character()
flagged_one <- character()
for (i in seq_len(nrow(c085))) {
  values <- as.numeric(c085[i, c("Rep1", "Rep2", "Rep3")])
  plate <- c085$Plate[i]
  for (mode in c("two", "one")) {
    two_sided <- mode == "two"
    key <- if (two_sided) paste0("c085_grubbs_", plate) else
      paste0("c085_grubbs_one_", plate)
    out <- result(key)
    ref <- grubbs_reference(values, two_sided = two_sided)
    check(paste0(key, " G"), num(out$g), ref$g)
    check(paste0(key, " critical"), num(out$critical), ref$critical)
    check(paste0(key, " p"), num(out$p), ref$p)
    if (ref$isOutlier) {
      check(paste0(key, " index"), num(out$outlierIndex), ref$outlierIndex)
      check(paste0(key, " value"), num(out$outlierValue), ref$outlierValue)
    } else {
      check_true(paste0(key, " index is NA"), is.na(num(out$outlierIndex)))
      check_true(paste0(key, " value is NA"), is.na(num(out$outlierValue)))
    }
    check_true(paste0(key, " flag"), identical(out$isOutlier, ref$isOutlier))
    if (ref$isOutlier) {
      if (two_sided) flagged_two <- c(flagged_two, plate) else
        flagged_one <- c(flagged_one, plate)
    }
  }
}
check_set("C085 two-sided flag set", flagged_two, c("P02", "P07", "P08"))
check_set("C085 one-sided flag set", flagged_one, c("P02", "P07", "P08", "P16"))
evidence$c085 <- list(
  twoSided = flagged_two,
  oneSided = flagged_one,
  p07TwoSidedP = result("c085_grubbs_P07")$p,
  p07OneSidedP = result("c085_grubbs_one_P07")$p
)

# ---- C086 independent method comparison -----------------------------------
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
  lowest_index <- if (positive) 2 * (n_neg - n_neg2) + 1 else 2 * (n_pos - n_pos2) + 1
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

deming_ref <- deming_reference(c086$ReaderA, c086$ReaderB)
deming_out <- result("c086_deming")
for (name in c("slope", "intercept", "ciSlopeLow", "ciSlopeHigh",
               "ciInterceptLow", "ciInterceptHigh")) {
  check(paste0("C086 Deming ", name), num(deming_out[[name]]), deming_ref[[name]])
}
pb_ref <- pb_reference(c086$ReaderA, c086$ReaderB)
pb_out <- result("c086_pb")
for (name in c("slope", "intercept", "ciSlopeLow", "ciSlopeHigh",
               "ciInterceptLow", "ciInterceptHigh", "nSlopes")) {
  check(paste0("C086 PB ", name), num(pb_out[[name]]), pb_ref[[name]])
}
d <- c086$ReaderA - c086$ReaderB
m <- (c086$ReaderA + c086$ReaderB) / 2
ba_out <- result("c086_ba")
ba_ci <- stats::t.test(d)$conf.int
check("C086 BA meanDiff", num(ba_out$meanDiff), mean(d))
check("C086 BA sdDiff", num(ba_out$sdDiff), stats::sd(d))
check("C086 BA CI low", num(ba_out$ciLow), unname(ba_ci[1]))
check("C086 BA CI high", num(ba_out$ciHigh), unname(ba_ci[2]))
check("C086 BA LoA low", num(ba_out$loaLow), mean(d) - 1.96 * stats::sd(d))
check("C086 BA LoA high", num(ba_out$loaHigh), mean(d) + 1.96 * stats::sd(d))
check("C086 BA bias percent", num(ba_out$biasPercent), 100 * mean(d) / mean(m))
check("C086 BA n", num(ba_out$n), length(d))
check("C086 BA first pair mean", num(ba_out$pairs[[1]]$mean), m[1])
check("C086 BA first pair diff", num(ba_out$pairs[[1]]$diff), d[1])
cor_ref <- stats::cor.test(c086$ReaderA, c086$ReaderB, method = "pearson")
cor_out <- result("c086_corr")
check("C086 correlation r", num(cor_out$pairs[[1]]$r), unname(cor_ref$estimate))
check("C086 correlation p", num(cor_out$pairs[[1]]$p), unname(cor_ref$p.value))
check("C086 correlation n", num(cor_out$pairs[[1]]$n), length(d))
evidence$c086 <- list(
  demingSlope = deming_ref$slope,
  demingCi = c(deming_ref$ciSlopeLow, deming_ref$ciSlopeHigh),
  pbSlope = pb_ref$slope,
  pbCi = c(pb_ref$ciSlopeLow, pb_ref$ciSlopeHigh),
  baBias = mean(d),
  baLoA = c(mean(d) - 1.96 * stats::sd(d), mean(d) + 1.96 * stats::sd(d)),
  r = unname(cor_ref$estimate)
)

# ---- C087 independent robustness ANOVA ------------------------------------
c087$pH_factor <- factor(c087$pH)
c087$temperature_factor <- factor(c087$Temperature)
c087_fit <- stats::aov(Activity ~ pH_factor * temperature_factor, data = c087)
c087_tab <- summary(c087_fit)[[1]]
rownames(c087_tab) <- trimws(rownames(c087_tab))
c087_out <- result("c087_two")
c087_map <- c(A = "pH_factor", B = "temperature_factor",
              "A:B interaction" = "pH_factor:temperature_factor",
              Residuals = "Residuals")
for (source in names(c087_map)) {
  rn <- c087_map[[source]]
  row <- Filter(function(entry) identical(entry$source, source), c087_out$rows)[[1]]
  check(paste0("C087 ", source, " df"), num(row$df), unname(c087_tab[rn, "Df"]))
  check(paste0("C087 ", source, " SS"), num(row$ss), unname(c087_tab[rn, "Sum Sq"]))
  check(paste0("C087 ", source, " MS"), num(row$ms), unname(c087_tab[rn, "Mean Sq"]))
  if (source != "Residuals") {
    check(paste0("C087 ", source, " F"), num(row$f), unname(c087_tab[rn, "F value"]))
    check(paste0("C087 ", source, " p"), num(row$p), unname(c087_tab[rn, "Pr(>F)"]))
  }
}
check_true("C087 native posthoc has two main-effect families",
           length(c087_out$posthoc) == 2L)
c087_cell <- function(ph, temperature) {
  mean(c087$Activity[c087$pH == ph & c087$Temperature == temperature])
}
c087_contrast <- c087_cell(7.2, 39) - c087_cell(7.2, 35) -
  (c087_cell(6.8, 39) - c087_cell(6.8, 35))
evidence$c087 <- list(
  interactionP = unname(c087_tab["pH_factor:temperature_factor", "Pr(>F)"]),
  temperatureP = unname(c087_tab["temperature_factor", "Pr(>F)"]),
  interactionContrast = c087_contrast
)
check_true("C087 interaction contrast positive", c087_contrast > 3)

# ---- C088 independent robust fence + descriptives -------------------------
desc_out <- result("c088_desc")
desc_ref <- mean_ci(c088$Value)
check("C088 n", num(desc_out$n), length(c088$Value))
check("C088 mean", num(desc_out$mean), desc_ref$mean)
check("C088 sd", num(desc_out$sd), desc_ref$sd)
check("C088 mean CI low", num(desc_out$ciLow), desc_ref$ciLow)
check("C088 mean CI high", num(desc_out$ciHigh), desc_ref$ciHigh)
check("C088 median", num(desc_out$median), stats::median(c088$Value))
check("C088 p25", num(desc_out$p25),
      unname(stats::quantile(c088$Value, 0.25, type = 7)))
check("C088 p75", num(desc_out$p75),
      unname(stats::quantile(c088$Value, 0.75, type = 7)))
check("C088 geometric mean", num(desc_out$geoMean), exp(mean(log(c088$Value))))
sh_raw <- stats::shapiro.test(c088$Value)
norm_out <- result("c088_norm")
check("C088 Shapiro W", num(norm_out$w), unname(sh_raw$statistic))
check("C088 Shapiro p", num(norm_out$p), unname(sh_raw$p.value))
q1 <- unname(stats::quantile(c088$Value, 0.25, type = 7))
q3 <- unname(stats::quantile(c088$Value, 0.75, type = 7))
iqr <- stats::IQR(c088$Value)
fence_indices <- which(c088$Value < q1 - 1.5 * iqr | c088$Value > q3 + 1.5 * iqr)
rout <- result("c088_rout")
check_set("C088 ROUT/fence indices", as.integer(unlist(rout$outlierIndices)),
          as.integer(fence_indices))
check_set("C088 ROUT/fence values", as.numeric(unlist(rout$outlierValues)),
          c088$Value[fence_indices])
check("C088 ROUT q", num(rout$q), 0.01)

clean_values <- c088$Value[-fence_indices]
clean_reqs <- list(
  list(id = 1L, key = "c088_desc_clean", method = "describe",
       params = list(values = clean_values, ciWidth = 95)),
  list(id = 2L, key = "c088_norm_clean", method = "normality",
       params = list(values = clean_values))
)
clean_responses <- run_requests(clean_reqs)
clean_by_id <- setNames(clean_responses,
                        vapply(clean_responses, function(x) as.character(x$id), character(1)))
for (req in clean_reqs) {
  check_true(paste0("dispatch ", req$key), isTRUE(clean_by_id[[as.character(req$id)]]$ok))
}
clean_desc <- clean_by_id[["1"]]$result
clean_norm <- clean_by_id[["2"]]$result
clean_ref <- mean_ci(clean_values)
check("C088 clean n", num(clean_desc$n), length(clean_values))
check("C088 clean mean", num(clean_desc$mean), clean_ref$mean)
check("C088 clean sd", num(clean_desc$sd), clean_ref$sd)
check("C088 clean CI low", num(clean_desc$ciLow), clean_ref$ciLow)
check("C088 clean CI high", num(clean_desc$ciHigh), clean_ref$ciHigh)
clean_shapiro <- stats::shapiro.test(clean_values)
check("C088 clean Shapiro W", num(clean_norm$w), unname(clean_shapiro$statistic))
check("C088 clean Shapiro p", num(clean_norm$p), unname(clean_shapiro$p.value))
parametric <- c(mean(clean_values) - 1.96 * stats::sd(clean_values),
                mean(clean_values) + 1.96 * stats::sd(clean_values))
empirical <- unname(stats::quantile(clean_values, c(0.025, 0.975), type = 7))
evidence$c088 <- list(
  rawShapiroP = unname(sh_raw$p.value),
  cleanShapiroP = unname(clean_shapiro$p.value),
  outliers = as.integer(unlist(rout$outlierIndices)),
  cleanN = length(clean_values),
  parametricCentral95 = parametric,
  empiricalCentral95 = empirical
)
check_true("C088 raw Shapiro rejects", sh_raw$p.value < 0.001)
check_true("C088 clean Shapiro passes", clean_shapiro$p.value > 0.05)

# ---- persist ---------------------------------------------------------------
evidence$checks <- checks
evidence$failures <- failures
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