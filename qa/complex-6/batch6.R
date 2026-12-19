#!/usr/bin/env Rscript
# Independent base-R cross-checks for overnight QA batch 6 (C053-C062).
#
#   Rscript qa/complex-6/batch6.R
#
# Every statistic is reconstructed independently with stats::t.test, aov,
# TukeyHSD, fisher.test, glm, shapiro.test, nls and lme4/emmeans on the same
# deterministic fixtures, then compared with the production stdio dispatcher
# r/darkn.R. Vitest expectations are not reused. The script writes
# qa/complex-6/out/batch6-r.log, merges numeric evidence into
# qa/complex-6/out/summary.json (baseR key), and exits non-zero on any
# discrepancy.

suppressWarnings(suppressMessages({
  library(jsonlite)
  library(lme4)
  library(emmeans)
}))

runner <- "r/darkn.R"
fixture_dir <- "qa/complex-6/fixtures"
out_dir <- "qa/complex-6/out"
dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
log_file <- file.path(out_dir, "batch6-r.log")
sink(log_file, split = TRUE)
on.exit(sink(), add = TRUE)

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
    cat(sprintf("FAIL %-52s actual=%s expected=%s tol=%g\n",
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

read_fx <- function(name) {
  read.csv(file.path(fixture_dir, name), check.names = FALSE)
}

num <- function(x) {
  if (is.null(x)) return(NA_real_)
  as.numeric(x[[1L]])
}
param <- function(result, name) {
  hit <- Filter(function(p) identical(p$name, name), result$params)
  if (length(hit) == 0L) return(NA_real_)
  num(hit[[1L]]$estimate)
}
tukey_row <- function(result, g1, g2) {
  hit <- Filter(function(r) identical(r$group1, g1) && identical(r$group2, g2),
                result$tukey)
  if (length(hit) == 0L) return(NULL)
  hit[[1L]]
}

# ---- production stdio dispatch -------------------------------------------
requests <- list()
add <- function(key, method, params) {
  requests[[length(requests) + 1L]] <<- list(
    id = length(requests) + 1L, key = key, method = method, params = params
  )
}

run_requests <- function(reqs) {
  input <- tempfile("darkn-in-", fileext = ".jsonl")
  output <- tempfile("darkn-out-", fileext = ".jsonl")
  errors <- tempfile("darkn-err-")
  on.exit(unlink(c(input, output, errors)), add = TRUE)
  lines <- vapply(reqs, function(r) {
    toJSON(
      list(id = r$id, method = r$method, params = r$params),
      auto_unbox = TRUE, digits = NA, na = "null", null = "null"
    )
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

# ---- C053: two-sample percentages and candidate transforms ---------------
c053 <- read_fx("c053_flow_percent.csv")
trans053 <- list(
  raw = function(p) p,
  log10 = function(p) log10(p),
  arcsin = function(p) asin(sqrt(p / 100)),
  logit = function(p) { q <- p / 100; log(q / (1 - q)) },
  sqrt = function(p) sqrt(p)
)
for (nm in names(trans053)) {
  f <- trans053[[nm]]
  add(paste0("c053_", nm), "ttestUnpaired",
      list(a = f(c053$Control_percent), b = f(c053$Treatment_percent),
           welch = TRUE, tails = 2, ciWidth = 95))
}

# ---- C054: cell-cycle fractions, GOF and per-phase t-tests ---------------
c054 <- read_fx("c054_cell_cycle.csv")
c054$G1f <- c054$G1 / c054$Total
c054$Sf <- c054$S / c054$Total
c054$G2Mf <- c054$G2M / c054$Total
ctrl_profile <- colMeans(c054[c054$Condition == "Control",
                              c("G1f", "Sf", "G2Mf")])
for (cond in c("DrugA", "DrugB")) {
  sub <- c054[c054$Condition == cond, ]
  observed <- colSums(sub[, c("G1", "S", "G2M")])
  add(paste0("c054_gof_", cond), "gofChisq",
      list(observed = as.numeric(observed),
           expected = as.numeric(ctrl_profile * sum(observed))))
}
for (phase in c("G1f", "Sf", "G2Mf")) {
  for (pair in list(c("Control", "DrugA"), c("Control", "DrugB"),
                    c("DrugA", "DrugB"))) {
    add(paste0("c054_", phase, "_", pair[1], "_", pair[2]),
        "ttestUnpaired",
        list(a = c054[[phase]][c054$Condition == pair[1]],
             b = c054[[phase]][c054$Condition == pair[2]],
             welch = TRUE, tails = 2, ciWidth = 95))
  }
}

# ---- C055: collapsed 2x2 Fisher and logistic -----------------------------
c055 <- read_fx("c055_apoptosis.csv")
c055$Viable <- c055$Live + c055$Early
c055$Dead <- c055$Late + c055$Dead
agg055 <- function(cond) {
  sub <- c055[c055$Condition == cond, ]
  c(viable = sum(sub$Viable), dead = sum(sub$Dead))
}
for (drug in c("DrugX", "DrugY")) {
  ca <- agg055("Control")
  cb <- agg055(drug)
  mat <- matrix(c(ca[["viable"]], cb[["viable"]],
                  ca[["dead"]], cb[["dead"]]), nrow = 2, byrow = TRUE)
  add(paste0("c055_fisher_", drug), "fisherRxC", list(matrix = mat))
  y <- c(rep(0, ca[["viable"]] + cb[["viable"]]),
         rep(1, ca[["dead"]] + cb[["dead"]]))
  x <- c(rep(0, ca[["viable"]]), rep(1, cb[["viable"]]),
         rep(0, ca[["dead"]]), rep(1, cb[["dead"]]))
  add(paste0("c055_logistic_", drug), "logistic", list(y = y, x = x))
}

# ---- C056: five-group ANOVA/Tukey on candidate scales --------------------
c056 <- read_fx("c056_transfection.csv")
trans056 <- list(
  raw = function(p) p,
  log10 = function(p) log10(p),
  sqrt = function(p) sqrt(p),
  arcsin = function(p) asin(sqrt(p / 100)),
  logit = function(p) { q <- p / 100; log(q / (1 - q)) }
)
for (nm in names(trans056)) {
  f <- trans056[[nm]]
  groups <- lapply(paste0("Reagent", 1:5), function(reagent) {
    list(name = reagent, values = f(c056[[reagent]]))
  })
  add(paste0("c056_", nm), "anovaOne", list(groups = groups, ciWidth = 95))
}

# ---- C057: plating efficiency, surviving fraction, overdispersion --------
c057 <- read_fx("c057_colony.csv")
c057$PE <- c057$Colonies / c057$Seeded * 100
control_pe <- mean(c057$PE[c057$Treatment == "Control"])
c057$SF <- c057$PE / control_pe
sf_groups <- lapply(c("Control", "DrugA", "DrugB"), function(trt) {
  list(name = trt, values = c057$SF[c057$Treatment == trt])
})
add("c057_sf_raw", "anovaOne", list(groups = sf_groups, ciWidth = 95))
sf_log_groups <- lapply(sf_groups, function(g) {
  list(name = g$name, values = log10(g$values))
})
add("c057_sf_log", "anovaOne", list(groups = sf_log_groups, ciWidth = 95))
for (trt in c("Control", "DrugB")) {
  add(paste0("c057_shapiro_", trt, "_raw"), "normality",
      list(values = c057$Colonies[c057$Treatment == trt]))
  add(paste0("c057_shapiro_", trt, "_log"), "normality",
      list(values = log10(c057$Colonies[c057$Treatment == trt])))
}
add("c057_wilcoxon", "wilcoxonRankSum",
    list(a = c057$Colonies[c057$Treatment == "Control"],
         b = c057$Colonies[c057$Treatment == "DrugB"], tails = 2))

# ---- C058/C061: naive ANOVA vs random-intercept mixed models -------------
add_mixed <- function(prefix, data, response, group, subject) {
  add(paste0(prefix, "_mixed"), "mixedModel",
      list(y = data[[response]], group = data[[group]],
           subject = data[[subject]]))
}
c058 <- read_fx("c058_wound_fields.csv")
add("c058_naive", "anovaOne", list(
  groups = list(
    list(name = "Control", values = c058$ClosurePct[c058$Condition == "Control"]),
    list(name = "Treatment", values = c058$ClosurePct[c058$Condition == "Treatment"])
  ), ciWidth = 95
))
add_mixed("c058", c058, "ClosurePct", "Condition", "Well")
c058_field_subject <- list(
  id = length(requests) + 1L, key = "c058_field_subject",
  method = "mixedModel",
  params = list(y = c058$ClosurePct, group = c058$Condition,
                subject = c058$Field)
)
requests[[length(requests) + 1L]] <- c058_field_subject

c061 <- read_fx("c061_transwell.csv")
add("c061_naive", "anovaOne", list(
  groups = list(
    list(name = "Control", values = c061$MigratedCells[c061$Condition == "Control"]),
    list(name = "Treatment", values = c061$MigratedCells[c061$Condition == "Treatment"])
  ), ciWidth = 95
))
add_mixed("c061", c061, "MigratedCells", "Condition", "Well")

# ---- C059: exponential growth fits, rates mixed model, counts ------------
c059 <- read_fx("c059_organoid_growth.csv")
for (line in c("LineA", "LineB", "LineC")) {
  sub <- c059[c059$Line == line, ]
  add(paste0("c059_line_", line), "customFit",
      list(x = sub$Day, y = sub$Size_um2, equation = "y0*exp(k*x)",
           starts = list(y0 = 80, k = 0.15), ciWidth = 95))
}
for (id in unique(c059$Organoid)) {
  sub <- c059[c059$Organoid == id, ]
  add(paste0("c059_rate_", id), "customFit",
      list(x = sub$Day, y = sub$Size_um2, equation = "y0*exp(k*x)",
           starts = list(y0 = 80, k = 0.15), ciWidth = 95))
}
c059_counts <- read_fx("c059_organoid_counts.csv")
for (line in c("LineA", "LineB", "LineC")) {
  add(paste0("c059_count_shapiro_", line), "normality",
      list(values = c059_counts$ColonyCount[c059_counts$Line == line]))
  add(paste0("c059_count_shapiro_", line, "_log"), "normality",
      list(values = log10(c059_counts$ColonyCount[c059_counts$Line == line])))
}
add("c059_count_anova_raw", "anovaOne", list(
  groups = lapply(c("LineA", "LineB", "LineC"), function(line) {
    list(name = line, values = c059_counts$ColonyCount[c059_counts$Line == line])
  }), ciWidth = 95
))
add("c059_count_anova_log", "anovaOne", list(
  groups = lapply(c("LineA", "LineB", "LineC"), function(line) {
    list(name = line,
         values = log10(c059_counts$ColonyCount[c059_counts$Line == line]))
  }), ciWidth = 95
))

# ---- C060: boundary-value percentages ------------------------------------
c060 <- read_fx("c060_edu.csv")
trans060 <- list(
  raw = function(p) p,
  log10 = function(p) log10(p),
  arcsin = function(p) asin(sqrt(p / 100)),
  logit = function(p) {
    q <- pmin(99.5, pmax(0.5, p)) / 100
    log(q / (1 - q))
  },
  sqrt = function(p) sqrt(p)
)
for (nm in names(trans060)) {
  f <- trans060[[nm]]
  add(paste0("c060_", nm), "ttestUnpaired",
      list(a = f(c060$Control_percent), b = f(c060$Treatment_percent),
           welch = TRUE, tails = 2, ciWidth = 95))
}
add("c060_wilcoxon", "wilcoxonRankSum",
    list(a = c060$Control_percent, b = c060$Treatment_percent, tails = 2))

# ---- C062: exponential recovery, half-time, ANOVA ------------------------
c062 <- read_fx("c062_washout.csv")
for (conc in c("0_uM", "1_uM", "10_uM")) {
  sub <- c062[c062$Concentration == conc, ]
  add(paste0("c062_conc_", conc), "customFit",
      list(x = sub$Time_h, y = sub$RecoveryPct,
           equation = "B-A*exp(-k*x)",
           starts = list(B = 100, A = 85, k = 0.3), ciWidth = 95))
}
for (well in unique(c062$Well)) {
  sub <- c062[c062$Well == well, ]
  add(paste0("c062_well_", well), "customFit",
      list(x = sub$Time_h, y = sub$RecoveryPct,
           equation = "B-A*exp(-k*x)",
           starts = list(B = 100, A = 85, k = 0.3), ciWidth = 95))
}

envelopes <- run_requests(requests)

# ---- independent comparisons ---------------------------------------------
for (nm in names(trans053)) {
  f <- trans053[[nm]]
  expected <- t.test(f(c053$Control_percent), f(c053$Treatment_percent))$p.value
  actual <- num(result_for(envelopes, requests, paste0("c053_", nm))$p)
  check(paste("C053", nm, "Welch p"), actual, expected, 1e-6)
}
evidence$c053 <- list(
  rawP = unname(t.test(c053$Control_percent, c053$Treatment_percent)$p.value),
  arcsinP = unname(t.test(trans053$arcsin(c053$Control_percent),
                          trans053$arcsin(c053$Treatment_percent))$p.value),
  logitP = unname(t.test(trans053$logit(c053$Control_percent),
                         trans053$logit(c053$Treatment_percent))$p.value)
)

for (cond in c("DrugA", "DrugB")) {
  sub <- c054[c054$Condition == cond, ]
  observed <- colSums(sub[, c("G1", "S", "G2M")])
  expected <- suppressWarnings(
    chisq.test(observed, p = ctrl_profile)$p.value
  )
  actual <- num(result_for(envelopes, requests,
                           paste0("c054_gof_", cond))$p)
  check(paste("C054", cond, "GOF p"), actual, expected, 1e-6)
}
for (phase in c("G1f", "Sf", "G2Mf")) {
  for (pair in list(c("Control", "DrugA"), c("Control", "DrugB"),
                    c("DrugA", "DrugB"))) {
    expected <- t.test(c054[[phase]][c054$Condition == pair[1]],
                       c054[[phase]][c054$Condition == pair[2]])$p.value
    actual <- num(result_for(
      envelopes, requests,
      paste0("c054_", phase, "_", pair[1], "_", pair[2])
    )$p)
    check(paste("C054", phase, pair[1], "vs", pair[2]), actual, expected, 1e-6)
  }
}
evidence$c054 <- list(controlProfile = as.list(ctrl_profile))

for (drug in c("DrugX", "DrugY")) {
  ca <- agg055("Control")
  cb <- agg055(drug)
  mat <- matrix(c(ca[["viable"]], cb[["viable"]],
                  ca[["dead"]], cb[["dead"]]), nrow = 2, byrow = TRUE)
  expected_fisher <- fisher.test(mat)
  actual_fisher <- result_for(envelopes, requests,
                              paste0("c055_fisher_", drug))
  check(paste("C055", drug, "Fisher p"), num(actual_fisher$p),
        unname(expected_fisher$p.value), 1e-6)
  check(paste("C055", drug, "Fisher OR"), num(actual_fisher$oddsRatio),
        unname(expected_fisher$estimate), 1e-6)

  y <- c(rep(0, ca[["viable"]] + cb[["viable"]]),
         rep(1, ca[["dead"]] + cb[["dead"]]))
  x <- c(rep(0, ca[["viable"]]), rep(1, cb[["viable"]]),
         rep(0, ca[["dead"]]), rep(1, cb[["dead"]]))
  fit <- glm(y ~ x, family = binomial())
  expected_or <- unname(exp(coef(fit)[["x"]]))
  actual_logistic <- result_for(envelopes, requests,
                                paste0("c055_logistic_", drug))
  coef_row <- Filter(function(r) identical(r$name, "x"),
                     actual_logistic$coefTable)[[1L]]
  check(paste("C055", drug, "logistic OR"), num(coef_row$oddsRatio),
        expected_or, 1e-5)
}
evidence$c055 <- list(
  control = agg055("Control"),
  drugX = agg055("DrugX"),
  drugY = agg055("DrugY")
)

for (nm in names(trans056)) {
  f <- trans056[[nm]]
  dat <- data.frame(
    y = unlist(lapply(paste0("Reagent", 1:5), function(r) f(c056[[r]]))),
    g = factor(rep(paste0("Reagent", 1:5), each = 6),
               levels = paste0("Reagent", 1:5))
  )
  fit <- aov(y ~ g, data = dat)
  expected_p <- summary(fit)[[1L]][[1L, "Pr(>F)"]]
  expected_tukey <- TukeyHSD(fit)$g["Reagent5-Reagent4", "p adj"]
  result <- result_for(envelopes, requests, paste0("c056_", nm))
  check(paste("C056", nm, "ANOVA p"), num(result$p), expected_p, 1e-6)
  actual_tukey <- tukey_row(result, "Reagent5", "Reagent4")
  check(paste("C056", nm, "Tukey R5-R4"), num(actual_tukey$pAdj),
        unname(expected_tukey), 1e-6)
}
evidence$c056 <- list(
  rawTukey = unname(TukeyHSD(aov(
    unlist(lapply(paste0("Reagent", 1:5), function(r) c056[[r]])) ~
      factor(rep(paste0("Reagent", 1:5), each = 6),
             levels = paste0("Reagent", 1:5))
  ))$g["Reagent5-Reagent4", "p adj"])
)

for (nm in c("raw", "log")) {
  groups <- if (nm == "raw") sf_groups else sf_log_groups
  dat <- data.frame(
    y = unlist(lapply(groups, function(g) g$values)),
    g = factor(rep(vapply(groups, function(g) g$name, character(1)),
                   vapply(groups, function(g) length(g$values), integer(1))),
               levels = vapply(groups, function(g) g$name, character(1)))
  )
  fit <- aov(y ~ g, data = dat)
  expected_p <- summary(fit)[[1L]][[1L, "Pr(>F)"]]
  expected_tukey <- TukeyHSD(fit)$g["DrugB-DrugA", "p adj"]
  result <- result_for(envelopes, requests, paste0("c057_sf_", nm))
  check(paste("C057", nm, "ANOVA p"), num(result$p), expected_p, 1e-6)
  check(paste("C057", nm, "Tukey DrugB-DrugA"),
        num(tukey_row(result, "DrugB", "DrugA")$pAdj),
        unname(expected_tukey), 1e-6)
}
for (trt in c("Control", "DrugB")) {
  raw <- c057$Colonies[c057$Treatment == trt]
  check(paste("C057", trt, "Shapiro raw"),
        num(result_for(envelopes, requests,
                       paste0("c057_shapiro_", trt, "_raw"))$p),
        unname(shapiro.test(raw)$p.value), 1e-6)
  check(paste("C057", trt, "Shapiro log"),
        num(result_for(envelopes, requests,
                       paste0("c057_shapiro_", trt, "_log"))$p),
        unname(shapiro.test(log10(raw))$p.value), 1e-6)
}
expected_wilcox <- suppressWarnings(
  wilcox.test(c057$Colonies[c057$Treatment == "Control"],
              c057$Colonies[c057$Treatment == "DrugB"])$p.value
)
check("C057 Wilcoxon p",
      num(result_for(envelopes, requests, "c057_wilcoxon")$p),
      unname(expected_wilcox), 1e-6)
evidence$c057 <- list(
  controlMeanPE = control_pe,
  controlVarMean = var(c057$Colonies[c057$Treatment == "Control"]) /
    mean(c057$Colonies[c057$Treatment == "Control"]),
  drugBVarMean = var(c057$Colonies[c057$Treatment == "DrugB"]) /
    mean(c057$Colonies[c057$Treatment == "DrugB"])
)

mixed_check <- function(prefix, data, response, subject, label) {
  naive <- anova(lm(stats::as.formula(paste(response, "~ Condition")),
                    data = data))
  naive_p <- naive[[1L, "Pr(>F)"]]
  well_means <- aggregate(
    stats::as.formula(paste(response, "~ Well + Condition")),
    data = data, FUN = mean
  )
  well_p <- anova(lm(stats::as.formula(paste(response, "~ Condition")),
                     data = well_means))[[1L, "Pr(>F)"]]
  fit <- lmer(stats::as.formula(paste(response, "~ Condition + (1|",
                                      subject, ")")),
              data = data, REML = TRUE)
  jt <- as.data.frame(emmeans::joint_tests(fit))
  mixed_p <- jt[jt[["model term"]] == "Condition", "p.value"]
  vc <- as.data.frame(VarCorr(fit))
  vs <- vc$vcov[vc$grp == subject]
  vr <- vc$vcov[vc$grp == "Residual"]
  icc <- vs / (vs + vr)

  naive_result <- result_for(envelopes, requests, paste0(prefix, "_naive"))
  mixed_result <- result_for(envelopes, requests, paste0(prefix, "_mixed"))
  check(paste(label, "naive ANOVA p"), num(naive_result$p), naive_p, 1e-6)
  check(paste(label, "mixed p"), num(mixed_result$groupEffect$p), mixed_p, 1e-5)
  check(paste(label, "varSubject"), num(mixed_result$varSubject), vs, 1e-4)
  check(paste(label, "varResidual"), num(mixed_result$varResidual), vr, 1e-4)
  list(naiveP = naive_p, wellMeanP = well_p, mixedP = mixed_p,
       varSubject = vs, varResidual = vr, icc = icc)
}
evidence$c058 <- mixed_check("c058", c058, "ClosurePct", "Well", "C058")
evidence$c061 <- mixed_check("c061", c061, "MigratedCells", "Well", "C061")

field_envelope <- envelopes[[as.character(c058_field_subject$id)]]
check_true("C058 field-as-subject rejected",
           !isTRUE(field_envelope$ok) &&
             grepl("more than one observation", field_envelope$error))

for (line in c("LineA", "LineB", "LineC")) {
  sub <- c059[c059$Line == line, ]
  fit <- nls(Size_um2 ~ y0 * exp(k * Day), data = sub,
             start = list(y0 = 80, k = 0.15),
             control = nls.control(maxiter = 200))
  result <- result_for(envelopes, requests, paste0("c059_line_", line))
  check(paste("C059", line, "k"), param(result, "k"),
        unname(coef(fit)[["k"]]), 1e-4)
  check(paste("C059", line, "y0"), param(result, "y0"),
        unname(coef(fit)[["y0"]]), 1e-4)
}
rate_rows <- do.call(rbind, lapply(unique(c059$Organoid), function(id) {
  sub <- c059[c059$Organoid == id, ]
  fit <- nls(Size_um2 ~ y0 * exp(k * Day), data = sub,
             start = list(y0 = 80, k = 0.15),
             control = nls.control(maxiter = 200))
  data.frame(Organoid = id, Line = sub$Line[1L], Batch = sub$Batch[1L],
             Rate = unname(coef(fit)[["k"]]))
}))
add("c059_rate_mixed", "mixedModel",
    list(y = rate_rows$Rate, group = rate_rows$Line,
         subject = rate_rows$Batch))
rate_envelopes <- run_requests(requests[length(requests)])
rate_result <- result_for(rate_envelopes,
                          requests[length(requests)],
                          "c059_rate_mixed")
rate_fit <- lmer(Rate ~ Line + (1 | Batch), data = rate_rows, REML = TRUE)
rate_jt <- as.data.frame(emmeans::joint_tests(rate_fit))
rate_vc <- as.data.frame(VarCorr(rate_fit))
rate_vs <- rate_vc$vcov[rate_vc$grp == "Batch"]
rate_vr <- rate_vc$vcov[rate_vc$grp == "Residual"]
check("C059 rate mixed line p", num(rate_result$groupEffect$p),
      rate_jt[rate_jt[["model term"]] == "Line", "p.value"], 1e-5)
check("C059 rate mixed batch variance", num(rate_result$varSubject),
      rate_vs, 1e-4)
check("C059 rate mixed residual variance", num(rate_result$varResidual),
      rate_vr, 1e-4)
evidence$c059 <- list(
  lineK = vapply(c("LineA", "LineB", "LineC"), function(line) {
    unname(coef(nls(Size_um2 ~ y0 * exp(k * Day),
                    data = c059[c059$Line == line, ],
                    start = list(y0 = 80, k = 0.15)))[["k"]])
  }, numeric(1)),
  rateBatchVar = rate_vs,
  rateResidualVar = rate_vr,
  rateICC = rate_vs / (rate_vs + rate_vr),
  rateLineP = rate_jt[rate_jt[["model term"]] == "Line", "p.value"]
)

for (line in c("LineA", "LineB", "LineC")) {
  raw <- c059_counts$ColonyCount[c059_counts$Line == line]
  check(paste("C059", line, "count Shapiro raw"),
        num(result_for(envelopes, requests,
                       paste0("c059_count_shapiro_", line))$p),
        unname(shapiro.test(raw)$p.value), 1e-6)
  check(paste("C059", line, "count Shapiro log"),
        num(result_for(envelopes, requests,
                       paste0("c059_count_shapiro_", line, "_log"))$p),
        unname(shapiro.test(log10(raw))$p.value), 1e-6)
}
for (nm in c("raw", "log")) {
  values <- if (nm == "raw") c059_counts$ColonyCount else
    log10(c059_counts$ColonyCount)
  fit <- aov(values ~ Line, data = c059_counts)
  result <- result_for(envelopes, requests,
                       paste0("c059_count_anova_", nm))
  check(paste("C059", nm, "count ANOVA p"), num(result$p),
        summary(fit)[[1L]][[1L, "Pr(>F)"]], 1e-6)
}

for (nm in names(trans060)) {
  f <- trans060[[nm]]
  a <- f(c060$Control_percent)
  b <- f(c060$Treatment_percent)
  keep_a <- is.finite(a)
  keep_b <- is.finite(b)
  expected <- t.test(a[keep_a], b[keep_b])$p.value
  result <- result_for(envelopes, requests, paste0("c060_", nm))
  check(paste("C060", nm, "Welch p"), num(result$p), expected, 1e-6)
}
c060_log_req <- Filter(function(r) identical(r$key, "c060_log10"),
                       requests)[[1L]]
c060_raw_req <- Filter(function(r) identical(r$key, "c060_raw"),
                       requests)[[1L]]
check("C060 native log10 drops 0%",
      sum(is.finite(c060_log_req$params$a)), 9, 0)
check("C060 raw keeps 0%",
      sum(is.finite(c060_raw_req$params$a)), 10, 0)
expected_wilcox <- suppressWarnings(
  wilcox.test(c060$Control_percent, c060$Treatment_percent)$p.value
)
check("C060 Wilcoxon p",
      num(result_for(envelopes, requests, "c060_wilcoxon")$p),
      unname(expected_wilcox), 1e-6)
evidence$c060 <- list(
  rawP = unname(t.test(c060$Control_percent, c060$Treatment_percent)$p.value),
  arcsinP = unname(t.test(trans060$arcsin(c060$Control_percent),
                          trans060$arcsin(c060$Treatment_percent))$p.value),
  logitP = unname(t.test(trans060$logit(c060$Control_percent),
                         trans060$logit(c060$Treatment_percent))$p.value)
)

half_rows <- do.call(rbind, lapply(unique(c062$Well), function(well) {
  sub <- c062[c062$Well == well, ]
  fit <- nls(RecoveryPct ~ B - A * exp(-k * Time_h), data = sub,
             start = list(B = 100, A = 85, k = 0.3),
             control = nls.control(maxiter = 500))
  data.frame(Well = well, Concentration = sub$Concentration[1L],
             k = unname(coef(fit)[["k"]]),
             tHalf = log(2) / unname(coef(fit)[["k"]]))
}))
for (conc in c("0_uM", "1_uM", "10_uM")) {
  sub <- c062[c062$Concentration == conc, ]
  fit <- nls(RecoveryPct ~ B - A * exp(-k * Time_h), data = sub,
             start = list(B = 100, A = 85, k = 0.3),
             control = nls.control(maxiter = 500))
  result <- result_for(envelopes, requests, paste0("c062_conc_", conc))
  check(paste("C062", conc, "k"), param(result, "k"),
        unname(coef(fit)[["k"]]), 1e-4)
  check(paste("C062", conc, "tHalf"),
        log(2) / param(result, "k"),
        log(2) / unname(coef(fit)[["k"]]), 1e-4)
  for (well in unique(sub$Well)) {
    well_result <- result_for(envelopes, requests,
                              paste0("c062_well_", well))
    well_sub <- c062[c062$Well == well, ]
    well_fit <- nls(RecoveryPct ~ B - A * exp(-k * Time_h),
                    data = well_sub,
                    start = list(B = 100, A = 85, k = 0.3),
                    control = nls.control(maxiter = 500))
    check(paste("C062", well, "k"), param(well_result, "k"),
          unname(coef(well_fit)[["k"]]), 1e-4)
  }
}
add("c062_half_anova", "anovaOne", list(
  groups = lapply(c("0_uM", "1_uM", "10_uM"), function(conc) {
    list(name = conc, values = half_rows$tHalf[half_rows$Concentration == conc])
  }), ciWidth = 95
))
half_envelopes <- run_requests(requests[length(requests)])
half_result <- result_for(half_envelopes, requests[length(requests)],
                          "c062_half_anova")
half_fit <- aov(tHalf ~ Concentration, data = half_rows)
check("C062 half-time ANOVA p", num(half_result$p),
      summary(half_fit)[[1L]][[1L, "Pr(>F)"]], 1e-6)
check("C062 half-time Tukey 10-0",
      num(tukey_row(half_result, "10_uM", "0_uM")$pAdj),
      unname(TukeyHSD(half_fit)$Concentration["10_uM-0_uM", "p adj"]), 1e-6)
evidence$c062 <- list(
  concentrationK = vapply(c("0_uM", "1_uM", "10_uM"), function(conc) {
    unname(coef(nls(RecoveryPct ~ B - A * exp(-k * Time_h),
                    data = c062[c062$Concentration == conc, ],
                    start = list(B = 100, A = 85, k = 0.3)))[["k"]])
  }, numeric(1)),
  halfTimeAnovaP = summary(half_fit)[[1L]][[1L, "Pr(>F)"]]
)

# ---- write evidence -------------------------------------------------------
evidence$checks <- checks
evidence$failures <- failures
summary_path <- file.path(out_dir, "summary.json")
merged <- list()
if (file.exists(summary_path)) {
  merged <- tryCatch(
    fromJSON(summary_path, simplifyVector = FALSE),
    error = function(err) list()
  )
}
merged$baseR <- evidence
writeLines(
  toJSON(merged, auto_unbox = TRUE, digits = NA, na = "null", null = "null",
         pretty = TRUE),
  summary_path
)

cat(sprintf("\nBase-R cross-checks: %d checks, %d failures\n", checks, failures))
cat("Log: ", log_file, "\n", sep = "")
cat("Summary: ", summary_path, "\n", sep = "")
if (failures > 0L) quit(status = 1L)