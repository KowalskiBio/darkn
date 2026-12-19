#!/usr/bin/env Rscript
# Independent base-R cross-checks for overnight QA batch 7 (C063-C070).
#
#   Rscript qa/complex-7/batch7.R
#
# Every statistic is reconstructed independently with stats::t.test,
# stats::wilcox.test, stats::shapiro.test, stats::nls, stats::lm, lme4::lmer
# and emmeans::joint_tests on the same deterministic fixtures, then compared
# with the production stdio dispatcher r/darkn.R. Vitest expectations are not
# reused. The script writes qa/complex-7/out/batch7-r.log, merges numeric
# evidence into qa/complex-7/out/summary.json (baseR key), and exits non-zero
# on any discrepancy.

suppressWarnings(suppressMessages({
  library(jsonlite)
  library(lme4)
  library(emmeans)
}))

runner <- "r/darkn.R"
fixture_dir <- "qa/complex-7/fixtures"
out_dir <- "qa/complex-7/out"
dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
log_file <- file.path(out_dir, "batch7-r.log")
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
coef_row <- function(result, name) {
  hit <- Filter(function(r) identical(r$name, name), result$coefTable)
  if (length(hit) == 0L) return(NULL)
  hit[[1L]]
}
mixed_p <- function(fit, term = "group") {
  jt <- as.data.frame(emmeans::joint_tests(fit))
  row <- jt[jt[["model term"]] == term, , drop = FALSE]
  if (nrow(row) != 1L) return(NA_real_)
  unname(row$p.value)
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

unpaired <- function(a, b) {
  list(a = a, b = b, welch = TRUE, tails = 2, ciWidth = 95)
}

# ---- C063: nested calcium imaging ----------------------------------------
c063 <- read_fx("c063_calcium_cells.csv")
c063$df <- (c063$Fpeak - c063$F0) / c063$F0
ctrl <- c063$df[c063$Condition == "Control"]
stim <- c063$df[c063$Condition == "Stimulated"]
add("c063_naive", "ttestUnpaired", unpaired(ctrl, stim))
add("c063_mixed_coverslip", "mixedModel",
    list(y = c063$df, group = c063$Condition, subject = c063$Coverslip))
add("c063_mixed_animal", "mixedModel",
    list(y = c063$df, group = c063$Condition, subject = c063$Animal))
animal_means <- aggregate(df ~ Animal + Condition, data = c063, FUN = mean)
add("c063_animal_ttest", "ttestUnpaired", unpaired(
  animal_means$df[animal_means$Condition == "Control"],
  animal_means$df[animal_means$Condition == "Stimulated"]
))
env <- run_requests(requests)
naive <- result_for(env, requests, "c063_naive")
check("C063 naive cell t-test p", num(naive$p),
      unname(t.test(ctrl, stim)$p.value), 1e-6)
slip_ind <- lmer(df ~ Condition + (1 | Coverslip), data = c063, REML = TRUE)
animal_ind <- lmer(df ~ Condition + (1 | Animal), data = c063, REML = TRUE)
slip <- result_for(env, requests, "c063_mixed_coverslip")
animal <- result_for(env, requests, "c063_mixed_animal")
check("C063 coverslip group F", num(slip$groupEffect$f),
      unname(as.data.frame(joint_tests(slip_ind))$F.ratio[
        as.data.frame(joint_tests(slip_ind))[["model term"]] == "Condition"]), 1e-4)
check("C063 coverslip group p", num(slip$groupEffect$p),
      mixed_p(slip_ind, "Condition"), 1e-6)
check("C063 coverslip subject variance", num(slip$varSubject),
      unname(as.data.frame(VarCorr(slip_ind))$vcov[
        as.data.frame(VarCorr(slip_ind))$grp == "Coverslip"]), 1e-4)
check("C063 coverslip residual variance", num(slip$varResidual),
      unname(as.data.frame(VarCorr(slip_ind))$vcov[
        as.data.frame(VarCorr(slip_ind))$grp == "Residual"]), 1e-4)
check("C063 animal group p", num(animal$groupEffect$p),
      mixed_p(animal_ind, "Condition"), 1e-6)
check("C063 animal subject variance", num(animal$varSubject),
      unname(as.data.frame(VarCorr(animal_ind))$vcov[
        as.data.frame(VarCorr(animal_ind))$grp == "Animal"]), 1e-4)
check("C063 animal means p", num(result_for(env, requests, "c063_animal_ttest")$p),
      unname(t.test(df ~ Condition, data = animal_means)$p.value), 1e-6)
evidence$c063 <- list(
  naiveP = unname(t.test(ctrl, stim)$p.value),
  coverslipP = mixed_p(slip_ind, "Condition"),
  animalP = mixed_p(animal_ind, "Condition"),
  animalMeansP = unname(t.test(df ~ Condition, data = animal_means)$p.value),
  coverslipICC = unname(as.data.frame(VarCorr(slip_ind))$vcov[1] /
                        sum(as.data.frame(VarCorr(slip_ind))$vcov)),
  animalICC = unname(as.data.frame(VarCorr(animal_ind))$vcov[1] /
                     sum(as.data.frame(VarCorr(animal_ind))$vcov)),
  naiveN = length(ctrl) + length(stim),
  animalN = nrow(animal_means)
)

# ---- C064: replicate-culture 4PL / EC50 ----------------------------------
c064 <- read_fx("c064_calcium_dose.csv")
independent_xmid <- list()
for (genotype in c("WT", "KO")) {
  for (replicate in 1:4) {
    key <- paste0("c064_fit_", genotype, "_", replicate)
    sub <- c064[c064$Genotype == genotype & c064$Replicate == replicate, ]
    add(key, "nlreg", list(x = sub$Dose_M, y = sub$Peak_dF_F0,
                           model = "fourPL", ciWidth = 95))
    lx <- log10(sub$Dose_M)
    half <- (min(sub$Peak_dF_F0) + max(sub$Peak_dF_F0)) / 2
    fit <- nls(
      Peak_dF_F0 ~ A + (B - A) / (1 + exp((xmid - lx) / scal)),
      data = data.frame(lx = lx, Peak_dF_F0 = sub$Peak_dF_F0),
      start = list(A = min(sub$Peak_dF_F0), B = max(sub$Peak_dF_F0),
                   xmid = lx[which.min(abs(sub$Peak_dF_F0 - half))],
                   scal = 1 / log(10)),
      control = nls.control(maxiter = 500)
    )
    independent_xmid[[key]] <- unname(coef(fit)[["xmid"]])
  }
}
env <- run_requests(requests)
for (genotype in c("WT", "KO")) {
  for (replicate in 1:4) {
    key <- paste0("c064_fit_", genotype, "_", replicate)
    check(paste("C064", genotype, replicate, "xmid"),
          param(result_for(env, requests, key), "xmid"),
          independent_xmid[[key]], 1e-4)
    check(paste("C064", genotype, replicate, "r2"),
          num(result_for(env, requests, key)$r2),
          local({
            res <- result_for(env, requests, key)
            1 - sum(unlist(res$residuals)^2) /
              sum((c064$Peak_dF_F0[c064$Genotype == genotype &
                                   c064$Replicate == replicate] -
                   mean(c064$Peak_dF_F0[c064$Genotype == genotype &
                                        c064$Replicate == replicate]))^2)
          }), 1e-6)
  }
}
wt_xmid <- vapply(1:4, function(r)
  independent_xmid[[paste0("c064_fit_WT_", r)]], numeric(1))
ko_xmid <- vapply(1:4, function(r)
  independent_xmid[[paste0("c064_fit_KO_", r)]], numeric(1))
add("c064_ec50_ttest", "ttestUnpaired", unpaired(wt_xmid, ko_xmid))
env <- run_requests(requests)
check("C064 replicate logEC50 t-test p",
      num(result_for(env, requests, "c064_ec50_ttest")$p),
      unname(t.test(wt_xmid, ko_xmid)$p.value), 1e-6)
evidence$c064 <- list(
  wtXmid = wt_xmid,
  koXmid = ko_xmid,
  wtGeometricEC50 = 10^mean(wt_xmid),
  koGeometricEC50 = 10^mean(ko_xmid),
  ec50RatioKOoverWT = 10^(mean(ko_xmid) - mean(wt_xmid)),
  logEc50P = unname(t.test(wt_xmid, ko_xmid)$p.value)
)

# ---- C065: FRAP custom exponential ---------------------------------------
c065 <- read_fx("c065_frap.csv")
c065 <- c065[c065$Time_s >= 0, ]
half_rows <- list()
for (cell in unique(c065$Cell)) {
  sub <- c065[c065$Cell == cell, ]
  key <- paste0("c065_fit_", cell)
  add(key, "customFit", list(
    x = sub$Time_s, y = sub$NormalizedF, equation = "B-A*exp(-k*x)",
    starts = list(B = 0.9, A = 0.85, k = 0.05), ciWidth = 95
  ))
  fit <- nls(NormalizedF ~ B - A * exp(-k * Time_s), data = sub,
             start = list(B = 0.9, A = 0.85, k = 0.05),
             control = nls.control(maxiter = 500))
  half_rows[[cell]] <- data.frame(
    cell = cell, condition = sub$Condition[1],
    mobile = unname(coef(fit)[["B"]]),
    k = unname(coef(fit)[["k"]]),
    tHalf = log(2) / unname(coef(fit)[["k"]])
  )
}
half_rows <- do.call(rbind, half_rows)
env <- run_requests(requests)
for (cell in unique(c065$Cell)) {
  res <- result_for(env, requests, paste0("c065_fit_", cell))
  check(paste("C065", cell, "mobile"), param(res, "B"),
        half_rows$mobile[half_rows$cell == cell], 1e-4)
  check(paste("C065", cell, "k"), param(res, "k"),
        half_rows$k[half_rows$cell == cell], 1e-4)
}
add("c065_mobile_ttest", "ttestUnpaired", unpaired(
  half_rows$mobile[half_rows$condition == "WT"],
  half_rows$mobile[half_rows$condition == "Mutant"]
))
add("c065_half_ttest", "ttestUnpaired", unpaired(
  half_rows$tHalf[half_rows$condition == "WT"],
  half_rows$tHalf[half_rows$condition == "Mutant"]
))
env <- run_requests(requests)
check("C065 mobile fraction t-test p",
      num(result_for(env, requests, "c065_mobile_ttest")$p),
      unname(t.test(mobile ~ condition, data = half_rows)$p.value), 1e-6)
check("C065 t1/2 t-test p",
      num(result_for(env, requests, "c065_half_ttest")$p),
      unname(t.test(tHalf ~ condition, data = half_rows)$p.value), 1e-6)
evidence$c065 <- list(
  mobileP = unname(t.test(mobile ~ condition, data = half_rows)$p.value),
  halfP = unname(t.test(tHalf ~ condition, data = half_rows)$p.value),
  wtMobileMean = mean(half_rows$mobile[half_rows$condition == "WT"]),
  mutantMobileMean = mean(half_rows$mobile[half_rows$condition == "Mutant"]),
  wtHalfMean = mean(half_rows$tHalf[half_rows$condition == "WT"]),
  mutantHalfMean = mean(half_rows$tHalf[half_rows$condition == "Mutant"])
)

# ---- C066: I/V slopes and ANCOVA -----------------------------------------
c066 <- read_fx("c066_iv.csv")
slope_rows <- list()
for (sweep in unique(c066$Sweep)) {
  sub <- c066[c066$Sweep == sweep, ]
  key <- paste0("c066_linreg_", sweep)
  add(key, "linreg", list(x = sub$Voltage_mV, y = sub$Current_pA,
                          ciWidth = 95))
  fit <- lm(Current_pA ~ Voltage_mV, data = sub)
  slope_rows[[sweep]] <- data.frame(
    sweep = sweep, condition = sub$Condition[1],
    slope = unname(coef(fit)[["Voltage_mV"]])
  )
}
slope_rows <- do.call(rbind, slope_rows)
add("c066_ancova_interaction", "ancova", list(
  x = c066$Voltage_mV, y = c066$Current_pA, groups = c066$Condition,
  interaction = TRUE, ciWidth = 95
))
env <- run_requests(requests)
for (sweep in unique(c066$Sweep)) {
  check(paste("C066", sweep, "slope"),
        num(result_for(env, requests, paste0("c066_linreg_", sweep))$slope),
        slope_rows$slope[slope_rows$sweep == sweep], 1e-4)
}
control_slopes <- slope_rows$slope[slope_rows$condition == "Control"]
drug_slopes <- slope_rows$slope[slope_rows$condition == "Drug"]
add("c066_slope_ttest", "ttestUnpaired", unpaired(control_slopes, drug_slopes))
env <- run_requests(requests)
check("C066 per-cell slope t-test p",
      num(result_for(env, requests, "c066_slope_ttest")$p),
      unname(t.test(control_slopes, drug_slopes)$p.value), 1e-6)
ancova_ind <- lm(Current_pA ~ Voltage_mV * Condition, data = c066)
ancova_res <- result_for(env, requests, "c066_ancova_interaction")
check("C066 ANCOVA interaction estimate",
      num(coef_row(ancova_res, "x:grpDrug")$estimate),
      unname(coef(ancova_ind)[["Voltage_mV:ConditionDrug"]]), 1e-4)
check("C066 ANCOVA interaction p",
      num(coef_row(ancova_res, "x:grpDrug")$p),
      unname(summary(ancova_ind)$coefficients[
        "Voltage_mV:ConditionDrug", "Pr(>|t|)"]), 1e-6)
evidence$c066 <- list(
  controlSlope = mean(control_slopes),
  drugSlope = mean(drug_slopes),
  slopeP = unname(t.test(control_slopes, drug_slopes)$p.value),
  ancovaInteractionP = unname(summary(ancova_ind)$coefficients[
    "Voltage_mV:ConditionDrug", "Pr(>|t|)"])
)

# ---- C067: paired Boltzmann activation curves ----------------------------
c067 <- read_fx("c067_activation.csv")
param_rows <- list()
for (cell in unique(c067$Cell)) {
  for (condition in c("Control", "Drug")) {
    sub <- c067[c067$Cell == cell & c067$Condition == condition, ]
    key <- paste0("c067_fit_", cell, "_", condition)
    add(key, "customFit", list(
      x = sub$Voltage_mV, y = sub$G_Gmax,
      equation = "1/(1+exp((V50-x)/k))", ciWidth = 95
    ))
    fit <- nls(G_Gmax ~ 1 / (1 + exp((V50 - Voltage_mV) / k)), data = sub,
               start = list(V50 = 1, k = 1),
               control = nls.control(maxiter = 500))
    param_rows[[key]] <- data.frame(
      cell = cell, condition = condition,
      v50 = unname(coef(fit)[["V50"]]), k = unname(coef(fit)[["k"]])
    )
  }
}
param_rows <- do.call(rbind, param_rows)
env <- run_requests(requests)
for (cell in unique(c067$Cell)) {
  for (condition in c("Control", "Drug")) {
    key <- paste0("c067_fit_", cell, "_", condition)
    res <- result_for(env, requests, key)
    check(paste("C067", cell, condition, "V50"), param(res, "V50"),
          param_rows$v50[param_rows$cell == cell &
                          param_rows$condition == condition], 1e-4)
    check(paste("C067", cell, condition, "k"), param(res, "k"),
          param_rows$k[param_rows$cell == cell &
                       param_rows$condition == condition], 1e-4)
  }
}
control_v50 <- param_rows$v50[param_rows$condition == "Control"]
drug_v50 <- param_rows$v50[param_rows$condition == "Drug"]
control_k <- param_rows$k[param_rows$condition == "Control"]
drug_k <- param_rows$k[param_rows$condition == "Drug"]
add("c067_v50_paired", "ttestPaired", list(
  a = control_v50, b = drug_v50, tails = 2, ciWidth = 95
))
add("c067_k_paired", "ttestPaired", list(
  a = control_k, b = drug_k, tails = 2, ciWidth = 95
))
env <- run_requests(requests)
check("C067 paired V50 p", num(result_for(env, requests, "c067_v50_paired")$p),
      unname(t.test(control_v50, drug_v50, paired = TRUE)$p.value), 1e-6)
check("C067 paired k p", num(result_for(env, requests, "c067_k_paired")$p),
      unname(t.test(control_k, drug_k, paired = TRUE)$p.value), 1e-6)
evidence$c067 <- list(
  v50P = unname(t.test(control_v50, drug_v50, paired = TRUE)$p.value),
  kP = unname(t.test(control_k, drug_k, paired = TRUE)$p.value),
  controlV50 = mean(control_v50), drugV50 = mean(drug_v50),
  controlK = mean(control_k), drugK = mean(drug_k)
)

# ---- C068: immunofluorescence pseudoreplication --------------------------
c068 <- read_fx("c068_immunofluorescence.csv")
ctrl_cells <- c068$MeanIntensity[c068$Condition == "Control"]
trt_cells <- c068$MeanIntensity[c068$Condition == "Treatment"]
add("c068_naive", "ttestUnpaired", unpaired(ctrl_cells, trt_cells))
add("c068_naive_anova", "anovaOne", list(groups = list(
  list(name = "Control", values = ctrl_cells),
  list(name = "Treatment", values = trt_cells)
), ciWidth = 95))
add("c068_mixed_image", "mixedModel", list(
  y = c068$MeanIntensity, group = c068$Condition, subject = c068$Image
))
image_means <- aggregate(MeanIntensity ~ Image + Condition,
                         data = c068, FUN = mean)
add("c068_image_ttest", "ttestUnpaired", unpaired(
  image_means$MeanIntensity[image_means$Condition == "Control"],
  image_means$MeanIntensity[image_means$Condition == "Treatment"]
))
env <- run_requests(requests)
check("C068 naive cell t-test p", num(result_for(env, requests, "c068_naive")$p),
      unname(t.test(ctrl_cells, trt_cells)$p.value), 1e-6)
image_ind <- lmer(MeanIntensity ~ Condition + (1 | Image),
                  data = c068, REML = TRUE)
check("C068 image mixed p",
      num(result_for(env, requests, "c068_mixed_image")$groupEffect$p),
      mixed_p(image_ind, "Condition"), 1e-6)
check("C068 image means p",
      num(result_for(env, requests, "c068_image_ttest")$p),
      unname(t.test(MeanIntensity ~ Condition, data = image_means)$p.value), 1e-6)
vc <- as.data.frame(VarCorr(image_ind))
var_image <- unname(vc$vcov[vc$grp == "Image"])
var_resid <- unname(vc$vcov[vc$grp == "Residual"])
icc <- var_image / (var_image + var_resid)
evidence$c068 <- list(
  naiveP = unname(t.test(ctrl_cells, trt_cells)$p.value),
  imageMixedP = mixed_p(image_ind, "Condition"),
  imageMeansP = unname(t.test(MeanIntensity ~ Condition,
                              data = image_means)$p.value),
  varImage = var_image, varResidual = var_resid, icc = icc,
  designEffect = 1 + (20 - 1) * icc
)

# ---- C069: skewed motility, Mann-Whitney ---------------------------------
c069 <- read_fx("c069_motility.csv")
wt <- c069$MedianSpeed_um_min[c069$Genotype == "WT"]
mut <- c069$MedianSpeed_um_min[c069$Genotype == "MUT"]
add("c069_mann_whitney", "wilcoxonRankSum", list(a = wt, b = mut, tails = 2))
add("c069_ttest", "ttestUnpaired", unpaired(wt, mut))
add("c069_shapiro_wt", "normality", list(values = wt))
add("c069_shapiro_mut", "normality", list(values = mut))
env <- run_requests(requests)
wt_ind <- suppressWarnings(wilcox.test(wt, mut))
check("C069 Mann-Whitney U", num(result_for(env, requests, "c069_mann_whitney")$u),
      unname(wt_ind$statistic), 1e-6)
check("C069 Mann-Whitney p", num(result_for(env, requests, "c069_mann_whitney")$p),
      unname(wt_ind$p.value), 1e-6)
check("C069 Welch t-test p", num(result_for(env, requests, "c069_ttest")$p),
      unname(t.test(wt, mut)$p.value), 1e-6)
check("C069 Shapiro WT p", num(result_for(env, requests, "c069_shapiro_wt")$p),
      unname(shapiro.test(wt)$p.value), 1e-6)
check("C069 Shapiro MUT p", num(result_for(env, requests, "c069_shapiro_mut")$p),
      unname(shapiro.test(mut)$p.value), 1e-6)
evidence$c069 <- list(
  mannWhitneyU = unname(wt_ind$statistic),
  mannWhitneyP = unname(wt_ind$p.value),
  welchP = unname(t.test(wt, mut)$p.value),
  rankBiserial = 2 * unname(wt_ind$statistic) / (length(wt) * length(mut)) - 1,
  wtMedian = median(wt), mutMedian = median(mut),
  wtShapiroP = unname(shapiro.test(wt)$p.value),
  mutShapiroP = unname(shapiro.test(mut)$p.value)
)

# ---- C070: log-transformed inter-event intervals -------------------------
c070 <- read_fx("c070_iei.csv")
for (transform in c("raw", "ln", "log10")) {
  a <- switch(transform,
              raw = c070$Control_IEI_s,
              ln = log(c070$Control_IEI_s),
              log10 = log10(c070$Control_IEI_s))
  b <- switch(transform,
              raw = c070$Drug_IEI_s,
              ln = log(c070$Drug_IEI_s),
              log10 = log10(c070$Drug_IEI_s))
  add(paste0("c070_", transform), "ttestUnpaired", unpaired(a, b))
}
add("c070_mann_whitney", "wilcoxonRankSum", list(
  a = c070$Control_IEI_s, b = c070$Drug_IEI_s, tails = 2
))
add("c070_shapiro_control_raw", "normality",
    list(values = c070$Control_IEI_s))
add("c070_shapiro_control_ln", "normality",
    list(values = log(c070$Control_IEI_s)))
env <- run_requests(requests)
for (transform in c("raw", "ln", "log10")) {
  a <- switch(transform,
              raw = c070$Control_IEI_s,
              ln = log(c070$Control_IEI_s),
              log10 = log10(c070$Control_IEI_s))
  b <- switch(transform,
              raw = c070$Drug_IEI_s,
              ln = log(c070$Drug_IEI_s),
              log10 = log10(c070$Drug_IEI_s))
  check(paste("C070", transform, "t-test p"),
        num(result_for(env, requests, paste0("c070_", transform))$p),
        unname(t.test(a, b)$p.value), 1e-6)
}
iei_ind <- suppressWarnings(wilcox.test(c070$Control_IEI_s, c070$Drug_IEI_s))
check("C070 Mann-Whitney p",
      num(result_for(env, requests, "c070_mann_whitney")$p),
      unname(iei_ind$p.value), 1e-6)
check("C070 raw Shapiro p",
      num(result_for(env, requests, "c070_shapiro_control_raw")$p),
      unname(shapiro.test(c070$Control_IEI_s)$p.value), 1e-6)
check("C070 ln Shapiro p",
      num(result_for(env, requests, "c070_shapiro_control_ln")$p),
      unname(shapiro.test(log(c070$Control_IEI_s))$p.value), 1e-6)
evidence$c070 <- list(
  rawP = unname(t.test(c070$Control_IEI_s, c070$Drug_IEI_s)$p.value),
  lnP = unname(t.test(log(c070$Control_IEI_s), log(c070$Drug_IEI_s))$p.value),
  mannWhitneyP = unname(iei_ind$p.value),
  geometricControl = exp(mean(log(c070$Control_IEI_s))),
  geometricDrug = exp(mean(log(c070$Drug_IEI_s))),
  ratioDrugControl = exp(mean(log(c070$Drug_IEI_s)) -
                         mean(log(c070$Control_IEI_s))),
  rawShapiroP = unname(shapiro.test(c070$Control_IEI_s)$p.value),
  lnShapiroP = unname(shapiro.test(log(c070$Control_IEI_s))$p.value)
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
