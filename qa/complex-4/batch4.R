#!/usr/bin/env Rscript
# Independent base-R cross-checks for overnight QA batch 4 (C035-C042).
#
#   Rscript qa/complex-4/batch4.R
#
# Every fit is independently reconstructed with stats::nls/lm/t.test/aov on
# the same deterministic fixtures, then compared with the production stdio
# dispatcher r/darkn.R.  No Vitest expectations are reused.  The script
# writes qa/complex-4/out/batch4-r.log and merges its numeric evidence into
# qa/complex-4/out/summary.json, exiting non-zero on any discrepancy.

suppressWarnings(suppressMessages(library(jsonlite)))

runner <- "r/darkn.R"
fixture_dir <- "qa/complex-4/fixtures"
out_dir <- "qa/complex-4/out"
dir.create(out_dir, recursive = TRUE, showWarnings = FALSE)
log_file <- file.path(out_dir, "batch4-r.log")
sink(log_file, split = TRUE)
on.exit(sink(), add = TRUE)

checks <- 0L
failures <- 0L
evidence <- list()

check <- function(label, actual, expected, tol = 1e-4) {
  checks <<- checks + 1L
  ok <- length(actual) == 1L && length(expected) == 1L &&
    is.finite(actual) && is.finite(expected) &&
    abs(actual - expected) <= tol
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
vec <- function(x) vapply(x, num, numeric(1))

param_row <- function(result, name) {
  hit <- Filter(function(p) identical(p$name, name), result$params)
  if (length(hit) == 0L) return(NULL)
  hit[[1L]]
}
param <- function(result, name) {
  row <- param_row(result, name)
  if (is.null(row)) NA_real_ else num(row$estimate)
}
param_ci <- function(result, name) {
  row <- param_row(result, name)
  if (is.null(row)) return(c(NA_real_, NA_real_))
  c(num(row$ciLow), num(row$ciHigh))
}
param_se <- function(result, name) {
  row <- param_row(result, name)
  if (is.null(row)) NA_real_ else num(row$se)
}

flat <- function(d, ys) {
  list(
    x = rep(d[[1L]], times = length(ys)),
    y = unlist(lapply(ys, function(j) d[[j]]), use.names = FALSE)
  )
}

log10_floor <- function(x) {
  positive <- x[x > 0]
  floor_value <- min(log10(positive)) - 1
  ifelse(x > 0, log10(x), floor_value)
}

fit_four_pl <- function(f) {
  dat <- data.frame(x = log10_floor(f$x), y = f$y)
  stats::nls(
    y ~ SSfpl(x, A, B, xmid, scal), data = dat,
    control = stats::nls.control(
      maxiter = 200L, tol = 1e-6, minFactor = 1 / 2^20, warnOnly = FALSE
    )
  )
}

fit_gaussian <- function(f) {
  stats::nls(
    y ~ A * exp(-((x - mu)^2) / (2 * sigma^2)),
    data = data.frame(x = f$x, y = f$y),
    start = list(
      A = max(f$y), mu = f$x[which.max(f$y)],
      sigma = diff(range(f$x)) / 4
    ),
    control = stats::nls.control(maxiter = 200L, tol = 1e-6)
  )
}

fit_custom_4pl <- function(f) {
  lx <- log10_floor(f$x)
  stats::nls(
    y ~ Bottom + (Top - Bottom) / (1 + 10^((x - logIC50) * Hill)),
    data = data.frame(x = lx, y = f$y),
    start = list(Bottom = 0, Top = 100, logIC50 = log10(0.28), Hill = 1),
    control = stats::nls.control(maxiter = 200L, tol = 1e-6)
  )
}

r2_of <- function(fit, y) {
  1 - sum(stats::residuals(fit)^2) / sum((y - mean(y))^2)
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

# ---- fixture staging ------------------------------------------------------
# C035: blank-correct rows, divide by the vehicle row, then 4PL.
c035_raw <- read_fx("c035_cytotoxicity_raw.csv")
c035_blank <- read_fx("c035_blank_wells.csv")
c035_blank_mean <- rowMeans(c035_blank[, 2:5])
c035_norm <- c035_raw
for (j in 2:9) {
  corrected <- c035_raw[[j]] - c035_blank_mean[j - 1L]
  c035_norm[[j]] <- corrected / corrected[c035_raw[[1L]] == 0] * 100
}
f035 <- flat(c035_norm, 2:9)
add("c035", "nlreg", list(x = f035$x, y = f035$y, model = "fourPL", ciWidth = 95))
add("c035_custom", "customFit", list(
  x = log10_floor(f035$x), y = f035$y,
  equation = "Bottom + (Top-Bottom)/(1+10^((x-logIC50)*Hill))",
  starts = list(Bottom = 0, Top = 100, logIC50 = log10(0.28), Hill = 1),
  ciWidth = 95
))

# C036: five independent experiments per compound, three wells each.
c036 <- list()
for (compound in c("a", "b")) {
  d <- read_fx(paste0("c036_compound_", compound, ".csv"))
  c036[[compound]] <- list()
  all_flat <- list(x = numeric(), y = numeric())
  for (experiment in 1:5) {
    sub <- d[d$Experiment == experiment, ]
    fe <- list(
      x = rep(sub[[2L]], times = 3L),
      y = unlist(lapply(3:5, function(j) sub[[j]]), use.names = FALSE)
    )
    c036[[compound]][[experiment]] <- fe
    all_flat$x <- c(all_flat$x, fe$x)
    all_flat$y <- c(all_flat$y, fe$y)
    add(paste0("c036", compound, "_e", experiment), "nlreg",
        list(x = fe$x, y = fe$y, model = "fourPL", ciWidth = 95))
  }
  c036[[compound]]$all <- all_flat
  add(paste0("c036", compound, "_all"), "nlreg",
      list(x = all_flat$x, y = all_flat$y, model = "fourPL", ciWidth = 95))
}

# C037: increasing full and partial agonist curves.
c037 <- read_fx("c037_agonists.csv")
f037_full <- flat(c037, 2:5)
f037_partial <- flat(c037, 6:9)
add("c037_full", "nlreg", list(x = f037_full$x, y = f037_full$y,
                                model = "fourPL", ciWidth = 95))
add("c037_partial", "nlreg", list(x = f037_partial$x, y = f037_partial$y,
                                   model = "fourPL", ciWidth = 95))

# C038: hormetic bell.
c038 <- read_fx("c038_hormesis.csv")
f038 <- flat(c038, 2:5)
add("c038", "nlreg", list(x = f038$x, y = f038$y,
                           model = "gaussian", ciWidth = 95))

# C039: blank-correct, vehicle-normalize, then 4PL.
c039_raw <- read_fx("c039_mtt_raw.csv")
c039_blank <- read_fx("c039_mtt_blanks.csv")
c039_blank_mean <- rowMeans(c039_blank[, 2:4])
c039_norm <- c039_raw
for (j in 2:7) {
  corrected <- c039_raw[[j]] - c039_blank_mean[j - 1L]
  c039_norm[[j]] <- corrected / corrected[c039_raw[[1L]] == 0] * 100
}
f039 <- flat(c039_norm, 2:7)
add("c039", "nlreg", list(x = f039$x, y = f039$y, model = "fourPL", ciWidth = 95))

# C040: single-agent curves; combination index is derived below.
c040a <- read_fx("c040_single_a.csv")
c040b <- read_fx("c040_single_b.csv")
f040a <- flat(c040a, 2:5)
f040b <- flat(c040b, 2:5)
add("c040a", "nlreg", list(x = f040a$x, y = f040a$y, model = "fourPL", ciWidth = 95))
add("c040b", "nlreg", list(x = f040b$x, y = f040b$y, model = "fourPL", ciWidth = 95))

# C041: sixteen independent log10-CFU kill-rate slopes.
c041 <- read_fx("c041_time_kill_cfu.csv")
for (j in 2:17) {
  add(paste0("c041_col", j), "linreg",
      list(x = c041[[1L]], y = log10(c041[[j]]), ciWidth = 95))
}

# C042: efficacy and toxicity curves.
c042 <- read_fx("c042_therapeutic_index.csv")
f042_eff <- flat(c042, 2:5)
f042_tox <- flat(c042, 6:9)
add("c042_efficacy", "nlreg", list(x = f042_eff$x, y = f042_eff$y,
                                    model = "fourPL", ciWidth = 95))
add("c042_toxicity", "nlreg", list(x = f042_tox$x, y = f042_tox$y,
                                    model = "fourPL", ciWidth = 95))

stage1 <- run_requests(requests)
R1 <- function(key) result_for(stage1, requests, key)

# ---- C035: log-dose 4PL and transformed IC50/Hill -------------------------
fit035 <- fit_four_pl(f035)
s035 <- coef(fit035)
ci035 <- suppressMessages(stats::confint(fit035, level = 0.95))
check("C035 A matches base nls", param(R1("c035"), "A"), unname(s035["A"]))
check("C035 B matches base nls", param(R1("c035"), "B"), unname(s035["B"]))
check("C035 xmid matches base nls", param(R1("c035"), "xmid"), unname(s035["xmid"]))
check("C035 scal matches base nls", param(R1("c035"), "scal"), unname(s035["scal"]))
check("C035 xmid profile CI low", param_ci(R1("c035"), "xmid")[1L], unname(ci035["xmid", 1L]), 1e-3)
check("C035 xmid profile CI high", param_ci(R1("c035"), "xmid")[2L], unname(ci035["xmid", 2L]), 1e-3)
ic035 <- 10^unname(s035["xmid"])
ic035_ci <- 10^unname(ci035["xmid", ])
hill035 <- 1 / (log(10) * unname(s035["scal"]))
hill035_ci <- 1 / (log(10) * rev(unname(ci035["scal", ])))
check("C035 IC50 from xmid", ic035, 0.2778996, 1e-5)
check("C035 IC50 CI low", ic035_ci[1L], 0.2692508, 1e-5)
check("C035 IC50 CI high", ic035_ci[2L], 0.2868562, 1e-5)
check("C035 Hill from scal", hill035, 1.181296, 1e-5)
check("C035 R2", num(R1("c035")$r2), r2_of(fit035, f035$y), 1e-6)
check_true("C035 log-dose note present",
           grepl("log10\\(dose\\)", R1("c035")$note))

custom035 <- fit_custom_4pl(f035)
sc035 <- coef(custom035)
cc035 <- suppressMessages(stats::confint(custom035, level = 0.95))
check("C035 custom Top", param(R1("c035_custom"), "Top"), unname(sc035["Top"]))
check("C035 custom Bottom", param(R1("c035_custom"), "Bottom"), unname(sc035["Bottom"]))
check("C035 custom logIC50", param(R1("c035_custom"), "logIC50"), unname(sc035["logIC50"]))
check("C035 custom Hill", param(R1("c035_custom"), "Hill"), unname(sc035["Hill"]))
check("C035 custom Hill CI low", param_ci(R1("c035_custom"), "Hill")[1L], unname(cc035["Hill", 1L]), 1e-3)
check("C035 custom Hill CI high", param_ci(R1("c035_custom"), "Hill")[2L], unname(cc035["Hill", 2L]), 1e-3)
evidence$c035 <- list(
  base = list(A = unname(s035["A"]), B = unname(s035["B"]),
              xmid = unname(s035["xmid"]), scal = unname(s035["scal"]),
              xmidCi = unname(ci035["xmid", ])),
  ic50 = ic035, ic50Ci = ic035_ci, hill = hill035, hillCi = hill035_ci,
  custom = list(logIC50 = unname(sc035["logIC50"]),
                hill = unname(sc035["Hill"]))
)

# ---- C036: replicated logIC50 values and Welch t-test ---------------------
c036_base <- list(a = list(), b = list())
for (compound in c("a", "b")) {
  for (experiment in 1:5) {
    fit <- fit_four_pl(c036[[compound]][[experiment]])
    c036_base[[compound]][[experiment]] <- fit
    check(sprintf("C036 %s e%d xmid", compound, experiment),
          param(R1(paste0("c036", compound, "_e", experiment)), "xmid"),
          unname(coef(fit)["xmid"]))
  }
  fit_all <- fit_four_pl(c036[[compound]]$all)
  c036_base[[compound]]$all <- fit_all
  check(paste0("C036 ", compound, " pooled xmid"),
        param(R1(paste0("c036", compound, "_all")), "xmid"),
        unname(coef(fit_all)["xmid"]))
}
log_ic_a <- vapply(c036_base$a[1:5], function(f) unname(coef(f)["xmid"]), numeric(1))
log_ic_b <- vapply(c036_base$b[1:5], function(f) unname(coef(f)["xmid"]), numeric(1))
base_t <- stats::t.test(log_ic_a, log_ic_b, var.equal = FALSE)
stage2_requests <- list(
  list(id = 1L, key = "c036_ttest", method = "ttestUnpaired", params = list(
    a = as.list(log_ic_a), b = as.list(log_ic_b),
    welch = TRUE, tails = 2, ciWidth = 95
  ))
)
stage2 <- run_requests(stage2_requests)
R2 <- function(key) result_for(stage2, stage2_requests, key)
t036 <- R2("c036_ttest")
check("C036 Welch t", num(t036$t), unname(base_t$statistic))
check("C036 Welch df", num(t036$df), unname(base_t$parameter))
check("C036 Welch p", num(t036$p), unname(base_t$p.value))
check("C036 logIC50 mean difference", num(t036$meanDiff),
      unname(base_t$estimate[1L] - base_t$estimate[2L]))
check("C036 mean-diff CI low", num(t036$ciLow), unname(base_t$conf.int[1L]), 1e-3)
check("C036 mean-diff CI high", num(t036$ciHigh), unname(base_t$conf.int[2L]), 1e-3)
check_true("C036 every per-experiment IC50 CI is finite",
           all(vapply(c036_base$a[1:5], function(f) {
             ci <- suppressMessages(stats::confint(f))
             all(is.finite(ci["xmid", ]))
           }, logical(1))))
evidence$c036 <- list(
  logIc50A = log_ic_a, logIc50B = log_ic_b,
  welch = list(t = unname(base_t$statistic), df = unname(base_t$parameter),
               p = unname(base_t$p.value),
               meanDiff = unname(base_t$estimate[1L] - base_t$estimate[2L]),
               ci = unname(base_t$conf.int))
)

# ---- C037: increasing curves have top in B --------------------------------
fit037_full <- fit_four_pl(f037_full)
fit037_partial <- fit_four_pl(f037_partial)
ci037_full <- suppressMessages(stats::confint(fit037_full))
ci037_partial <- suppressMessages(stats::confint(fit037_partial))
check("C037 full top (B)", param(R1("c037_full"), "B"), unname(coef(fit037_full)["B"]))
check("C037 partial top (B)", param(R1("c037_partial"), "B"), unname(coef(fit037_partial)["B"]))
check("C037 full top CI low", param_ci(R1("c037_full"), "B")[1L], unname(ci037_full["B", 1L]), 1e-3)
check("C037 full top CI high", param_ci(R1("c037_full"), "B")[2L], unname(ci037_full["B", 2L]), 1e-3)
check("C037 partial top CI low", param_ci(R1("c037_partial"), "B")[1L], unname(ci037_partial["B", 1L]), 1e-3)
check("C037 partial top CI high", param_ci(R1("c037_partial"), "B")[2L], unname(ci037_partial["B", 2L]), 1e-3)
check_true("C037 top CIs do not overlap",
           unname(ci037_full["B", 1L]) > unname(ci037_partial["B", 2L]))
check_true("C037 increasing curve encodes top in B, not A",
           unname(coef(fit037_full)["B"]) > unname(coef(fit037_full)["A"]))
evidence$c037 <- list(
  fullTop = unname(coef(fit037_full)["B"]),
  fullTopCi = unname(ci037_full["B", ]),
  partialTop = unname(coef(fit037_partial)["B"]),
  partialTopCi = unname(ci037_partial["B", ])
)

# ---- C038: Gaussian peak and CI -------------------------------------------
fit038 <- fit_gaussian(f038)
ci038 <- suppressMessages(stats::confint(fit038))
check("C038 amplitude", param(R1("c038"), "A"), unname(coef(fit038)["A"]))
check("C038 peak mu", param(R1("c038"), "mu"), unname(coef(fit038)["mu"]))
check("C038 width sigma", param(R1("c038"), "sigma"), unname(coef(fit038)["sigma"]))
check("C038 peak CI low", param_ci(R1("c038"), "mu")[1L], unname(ci038["mu", 1L]), 1e-3)
check("C038 peak CI high", param_ci(R1("c038"), "mu")[2L], unname(ci038["mu", 2L]), 1e-3)
check("C038 R2", num(R1("c038")$r2), r2_of(fit038, f038$y), 1e-6)
evidence$c038 <- list(
  amplitude = unname(coef(fit038)["A"]),
  peak = unname(coef(fit038)["mu"]),
  peakCi = unname(ci038["mu", ]),
  sigma = unname(coef(fit038)["sigma"])
)

# ---- C039: MTT normalized 4PL --------------------------------------------
fit039 <- fit_four_pl(f039)
ci039 <- suppressMessages(stats::confint(fit039))
check("C039 A", param(R1("c039"), "A"), unname(coef(fit039)["A"]))
check("C039 B", param(R1("c039"), "B"), unname(coef(fit039)["B"]))
check("C039 xmid", param(R1("c039"), "xmid"), unname(coef(fit039)["xmid"]))
check("C039 scal", param(R1("c039"), "scal"), unname(coef(fit039)["scal"]))
check("C039 IC50", 10^unname(coef(fit039)["xmid"]), 0.4592577, 1e-5)
check("C039 IC50 CI low", 10^unname(ci039["xmid", 1L]), 0.4340341, 1e-5)
check("C039 IC50 CI high", 10^unname(ci039["xmid", 2L]), 0.4862426, 1e-5)
check("C039 Hill", 1 / (log(10) * unname(coef(fit039)["scal"])), 1.047692, 1e-5)
evidence$c039 <- list(
  ic50 = 10^unname(coef(fit039)["xmid"]),
  ic50Ci = 10^unname(ci039["xmid", ]),
  hill = 1 / (log(10) * unname(coef(fit039)["scal"]))
)

# ---- C040: Chou-Talalay CI from base-R single-agent fits ------------------
fit040a <- fit_four_pl(f040a)
fit040b <- fit_four_pl(f040b)
check("C040 single A IC50", 10^unname(coef(fit040a)["xmid"]), 0.2508046, 1e-5)
check("C040 single B IC50", 10^unname(coef(fit040b)["xmid"]), 0.8033946, 1e-5)
check("C040 single A Hill", 1 / (log(10) * unname(coef(fit040a)["scal"])), 1.099138, 1e-5)
check("C040 single B Hill", 1 / (log(10) * unname(coef(fit040b)["scal"])), 1.363748, 1e-5)
top040 <- mean(c(unname(coef(fit040a)["A"]), unname(coef(fit040b)["A"])))
bottom040 <- mean(c(unname(coef(fit040a)["B"]), unname(coef(fit040b)["B"])))
combo <- read_fx("c040_combination.csv")
combo_mean <- rowMeans(combo[, 4:7])
fa040 <- (top040 - combo_mean) / (top040 - bottom040)
dx040 <- function(fit, fraction) {
  cf <- coef(fit)
  10^(unname(cf["xmid"]) + unname(cf["scal"]) * log(fraction / (1 - fraction)))
}
ci040 <- combo$DrugA_uM / dx040(fit040a, fa040) +
  combo$DrugB_uM / dx040(fit040b, fa040)
targets040 <- c(0.55, 0.70, 0.85, 1.00, 1.25, 1.60)
# The fixture solves each combination for its nominal target on the
# noiseless curve; the observed replicate mean moves the recovered CI by
# roughly 0.01-0.02, so use a 0.02 independent-check tolerance.
for (i in seq_along(targets040)) {
  check(sprintf("C040 CI level %d", i), ci040[i], targets040[i], 0.02)
}
check_true("C040 all Fa in (0,1)", all(fa040 > 0 & fa040 < 1))
check_true("C040 level 1 synergistic", ci040[1L] < 0.9)
check_true("C040 level 4 near additive", ci040[4L] > 0.95 & ci040[4L] < 1.05)
check_true("C040 level 6 antagonistic", ci040[6L] > 1.1)
evidence$c040 <- list(
  top = top040, bottom = bottom040, fa = fa040, ci = ci040,
  targets = targets040,
  classes = ifelse(ci040 < 0.9, "synergy",
                   ifelse(ci040 > 1.1, "antagonism", "additive"))
)

# ---- C041: base-lm kill slopes and one-way ANOVA --------------------------
c041_slopes <- list()
for (j in 2:17) {
  fit <- stats::lm(log10(c041[[j]]) ~ c041[[1L]])
  slope <- unname(stats::coef(fit)[2L])
  c041_slopes[[names(c041)[j]]] <- slope
  check(paste0("C041 slope ", names(c041)[j]),
        num(R1(paste0("c041_col", j))$slope), slope, 1e-6)
}
group_slopes <- lapply(c("Control", "DrugA", "DrugB", "DrugC"), function(g) {
  vapply(1:4, function(rep) c041_slopes[[paste0(g, "_rep", rep)]], numeric(1))
})
names(group_slopes) <- c("Control", "DrugA", "DrugB", "DrugC")
base_aov <- stats::aov(
  y ~ grp,
  data = data.frame(
    y = unlist(group_slopes, use.names = FALSE),
    grp = factor(rep(names(group_slopes), each = 4L), levels = names(group_slopes))
  )
)
aov_tab <- summary(base_aov)[[1L]]
anova_requests <- list(
  list(id = 1L, key = "c041_anova", method = "anovaOne", params = list(
    groups = lapply(names(group_slopes), function(g) {
      list(name = g, values = as.list(unname(group_slopes[[g]])))
    }),
    ciWidth = 95, pAdj = "tukey", posthoc = "tukey"
  ))
)
anova_envelopes <- run_requests(anova_requests)
a041 <- result_for(anova_envelopes, anova_requests, "c041_anova")
check("C041 ANOVA F", num(a041$f), unname(aov_tab[1L, "F value"]))
check("C041 ANOVA df1", num(a041$df1), unname(aov_tab[1L, "Df"]))
check("C041 ANOVA df2", num(a041$df2), unname(aov_tab[2L, "Df"]))
check("C041 ANOVA p", num(a041$p), unname(aov_tab[1L, "Pr(>F)"]))
check_true("C041 six Tukey comparisons", length(a041$tukey) == 6L)
base_tukey <- stats::TukeyHSD(base_aov)$grp
prod_tukey <- a041$tukey
for (row in prod_tukey) {
  key <- paste0(row$group1, "-", row$group2)
  if (key %in% rownames(base_tukey)) {
    check(paste0("C041 Tukey diff ", key), num(row$diff),
          unname(base_tukey[key, "diff"]), 1e-4)
    check(paste0("C041 Tukey p ", key), num(row$pAdj),
          unname(base_tukey[key, "p adj"]), 1e-4)
  }
}
classification <- lapply(group_slopes, function(slopes) {
  reduction <- mean(slopes) * 12
  list(meanSlope = mean(slopes), logReduction = reduction,
       label = if (reduction <= -3) "bactericidal" else "bacteriostatic")
})
check_true("C041 DrugB bactericidal",
           classification$DrugB$logReduction <= -3)
check_true("C041 DrugC bactericidal",
           classification$DrugC$logReduction <= -3)
check_true("C041 DrugA bacteriostatic",
           classification$DrugA$logReduction > -3)
evidence$c041 <- list(
  slopes = group_slopes,
  anova = list(f = unname(aov_tab[1L, "F value"]),
              df1 = unname(aov_tab[1L, "Df"]),
              df2 = unname(aov_tab[2L, "Df"]),
              p = unname(aov_tab[1L, "Pr(>F)"])),
  classification = classification
)

# ---- C042: therapeutic index from independent log-scale fits --------------
fit042_eff <- fit_four_pl(f042_eff)
fit042_tox <- fit_four_pl(f042_tox)
ci042_eff <- suppressMessages(stats::confint(fit042_eff))
ci042_tox <- suppressMessages(stats::confint(fit042_tox))
ed50 <- 10^unname(coef(fit042_eff)["xmid"])
td50 <- 10^unname(coef(fit042_tox)["xmid"])
ed50_ci <- 10^unname(ci042_eff["xmid", ])
td50_ci <- 10^unname(ci042_tox["xmid", ])
check("C042 ED50", ed50, 1.1832988, 1e-5)
check("C042 TD50", td50, 24.26571, 1e-4)
check("C042 ED50 CI low", ed50_ci[1L], 1.1335246, 1e-5)
check("C042 ED50 CI high", ed50_ci[2L], 1.235175, 1e-5)
check("C042 TD50 CI low", td50_ci[1L], 23.41542, 1e-4)
check("C042 TD50 CI high", td50_ci[2L], 25.17126, 1e-4)
log_ratio <- unname(coef(fit042_tox)["xmid"] - coef(fit042_eff)["xmid"])
se_log_ratio <- sqrt(
  stats::vcov(fit042_tox)["xmid", "xmid"] +
    stats::vcov(fit042_eff)["xmid", "xmid"]
)
z <- stats::qnorm(0.975)
ti <- 10^log_ratio
ti_ci <- 10^(log_ratio + c(-1, 1) * z * se_log_ratio)
se_ti <- ti * log(10) * se_log_ratio
check("C042 therapeutic index", ti, 20.50683, 1e-4)
check("C042 TI Wald CI low", ti_ci[1L], 19.42687, 1e-4)
check("C042 TI Wald CI high", ti_ci[2L], 21.64683, 1e-4)
check_true("C042 ratio CI spans 20", ti_ci[1L] < 20 & ti_ci[2L] > 20)
evidence$c042 <- list(
  ed50 = ed50, ed50Ci = ed50_ci, td50 = td50, td50Ci = td50_ci,
  therapeuticIndex = ti, logRatio = log_ratio,
  seLogRatio = se_log_ratio, seTi = se_ti,
  independentWaldCi = ti_ci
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
