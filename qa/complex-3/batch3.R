#!/usr/bin/env Rscript
# Independent base-R checks for QA workflows C025-C034.
#
# Run from the repository root:
#   Rscript qa/complex-3/batch3.R
#
# This script deliberately does NOT reuse the Vitest numeric expectations.
# It fits the models with base R (nls/lm/t.test/ANCOVA), sends the same
# fixtures through the production stdio dispatcher r/darkn.R, and asserts
# that the two implementations agree. It exits non-zero on any discrepancy.

suppressWarnings(suppressMessages(library(jsonlite)))

runner <- "r/darkn.R"
fixture_dir <- "qa/complex-3/fixtures"
checks <- 0L
failures <- 0L

check <- function(label, actual, expected, tol = 1e-4) {
  checks <<- checks + 1L
  ok <- length(actual) == 1L && length(expected) == 1L &&
    is.finite(actual) && is.finite(expected) &&
    abs(actual - expected) <= tol
  if (!ok) {
    failures <<- failures + 1L
    cat(sprintf("FAIL %-48s actual=%s expected=%s tol=%g\n",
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

param <- function(result, name) {
  hit <- Filter(function(p) identical(p$name, name), result$params)
  if (length(hit) == 0L) return(NA_real_)
  num(hit[[1L]]$estimate)
}

# ---- stdio dispatch -------------------------------------------------------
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

# ---- fixture flattening ---------------------------------------------------
flat3 <- function(d, x = 1L, ys = 2:4) {
  list(
    x = rep(d[[x]], times = length(ys)),
    y = unlist(lapply(ys, function(j) d[[j]]), use.names = FALSE)
  )
}

c025 <- read_fx("c025_michaelis_menten.csv")
f025 <- flat3(c025)
add("c025", "nlreg", list(x = f025$x, y = f025$y,
                           model = "oneSiteBinding", ciWidth = 95))

c026 <- read_fx("c026_substrate_inhibition.csv")
f026 <- flat3(c026)
eq026 <- "Vmax*x/(Km + x + x^2/Ki)"
add("c026_good", "customFit", list(
  x = f026$x, y = f026$y, equation = eq026,
  starts = list(Vmax = 55, Km = 2.2, Ki = 18), ciWidth = 95
))
add("c026_bad", "customFit", list(
  x = f026$x, y = f026$y, equation = eq026,
  starts = list(Vmax = 1000, Km = 100, Ki = 0.1), ciWidth = 95
))

lb <- read_fx("c027_lb_precomputed.csv")
f_lb <- list(
  x = rep(lb$inv_Substrate, times = 3),
  y = c(lb$inv_V_rep1, lb$inv_V_rep2, lb$inv_V_rep3)
)
eh <- read_fx("c028_eh_precomputed.csv")
f_eh <- list(
  x = c(eh$V_over_S_rep1, eh$V_over_S_rep2, eh$V_over_S_rep3),
  y = c(eh$V_rep1, eh$V_rep2, eh$V_rep3)
)
c027 <- read_fx("c027_lineweaver_burk_input.csv")
f027 <- flat3(c027)
add("c027_direct", "nlreg", list(x = f027$x, y = f027$y,
                                  model = "oneSiteBinding", ciWidth = 95))
add("c027_lb", "linreg", list(x = f_lb$x, y = f_lb$y, ciWidth = 95))
c028 <- read_fx("c028_eadie_hofstee_input.csv")
f028 <- flat3(c028)
add("c028_direct", "nlreg", list(x = f028$x, y = f028$y,
                                  model = "oneSiteBinding", ciWidth = 95))
add("c028_eh", "linreg", list(x = f_eh$x, y = f_eh$y, ciWidth = 95))

c029 <- read_fx("c029_competitive_inhibition.csv")
levels <- c(0, 0.5, 1, 2, 5)
for (level in levels) {
  sub <- c029[c029$Inhibitor_uM == level, ]
  f <- flat3(sub, x = 2L, ys = 3:5)
  add(paste0("c029_I", level), "nlreg", list(
    x = f$x, y = f$y, model = "oneSiteBinding", ciWidth = 95
  ))
}

c030 <- read_fx("c030_allosteric_sigmoid.csv")
f030 <- flat3(c030)
add("c030", "nlreg", list(x = f030$x, y = f030$y,
                           model = "allostericSigmoid", ciWidth = 95))

c031 <- read_fx("c031_thermal_stability.csv")
for (j in 2:7) {
  add(paste0("c031_col", j), "nlreg", list(
    x = c031[[1]], y = c031[[j]], model = "gaussian", ciWidth = 95
  ))
}

c032 <- read_fx("c032_ph_profile.csv")
f032 <- flat3(c032)
add("c032", "nlreg", list(x = f032$x, y = f032$y,
                           model = "gaussian", ciWidth = 95))

early <- read_fx("c033_progress_early6.csv")
full <- read_fx("c033_progress_full.csv")
for (j in 2:6) {
  add(paste0("c033_early_S", j - 1), "linreg", list(
    x = early[[1]], y = early[[j]], ciWidth = 95
  ))
  add(paste0("c033_full_S", j - 1), "linreg", list(
    x = full[[1]], y = full[[j]], ciWidth = 95
  ))
}

wt <- read_fx("c034_wt_progress.csv")
mut <- read_fx("c034_mut_progress.csv")
enzyme <- c(0.02, 0.05, 0.1, 0.2, 0.5)
for (j in 2:6) {
  add(paste0("c034_wt_E", enzyme[j - 1]), "nlreg", list(
    x = wt[[1]], y = wt[[j]], model = "exponentialDecay", ciWidth = 95
  ))
  add(paste0("c034_mut_E", enzyme[j - 1]), "nlreg", list(
    x = mut[[1]], y = mut[[j]], model = "exponentialDecay", ciWidth = 95
  ))
}

stage1 <- run_requests(requests)
R <- function(key) result_for(stage1, requests, key)

# ---- C025: one-site binding ----------------------------------------------
fit025 <- nls(y ~ Vmax * x / (Km + x), data = data.frame(f025),
              start = list(Vmax = max(f025$y), Km = stats::median(f025$x)))
s025 <- coef(fit025)
check("C025 Vmax matches base nls", param(R("c025"), "Bmax"), unname(s025["Vmax"]))
check("C025 Km matches base nls", param(R("c025"), "Kd"), unname(s025["Km"]))
check("C025 Vmax near fixture truth", unname(s025["Vmax"]), 48, tol = 0.2)
check("C025 Km near fixture truth", unname(s025["Km"]), 2.5, tol = 0.1)

# ---- C026: custom substrate inhibition -----------------------------------
fit026 <- nls(y ~ Vmax * x / (Km + x + x^2 / Ki), data = data.frame(f026),
              start = list(Vmax = 55, Km = 2.2, Ki = 18))
s026 <- coef(fit026)
check("C026 Vmax matches base nls", param(R("c026_good"), "Vmax"), unname(s026["Vmax"]))
check("C026 Km matches base nls", param(R("c026_good"), "Km"), unname(s026["Km"]))
check("C026 Ki matches base nls", param(R("c026_good"), "Ki"), unname(s026["Ki"]))
check("C026 bad-start Ki matches base nls", param(R("c026_bad"), "Ki"), unname(s026["Ki"]))
check("C026 Ki near fixture truth", unname(s026["Ki"]), 18, tol = 0.5)

# ---- C027/C028: linearized versus direct ---------------------------------
fit027 <- nls(y ~ Vmax * x / (Km + x), data = data.frame(f027),
              start = list(Vmax = max(f027$y), Km = stats::median(f027$x)))
s027 <- coef(fit027)
# Use the explicit long vectors so the OLS is exactly the QA workflow.
lb_fit <- lm(y ~ x, data = data.frame(f_lb))
eh_fit <- lm(y ~ x, data = data.frame(f_eh))
lb_vmax <- unname(1 / coef(lb_fit)[1])
lb_km <- unname(coef(lb_fit)[2] / coef(lb_fit)[1])
eh_vmax <- unname(coef(eh_fit)[1])
eh_km <- unname(-coef(eh_fit)[2])
check("C027 direct Vmax matches base nls", param(R("c027_direct"), "Bmax"), unname(s027["Vmax"]))
check("C027 direct Km matches base nls", param(R("c027_direct"), "Kd"), unname(s027["Km"]))
check("C027 LB Vmax from base lm", 1 / num(R("c027_lb")$intercept), lb_vmax)
check("C027 LB Km from base lm", num(R("c027_lb")$slope) / num(R("c027_lb")$intercept), lb_km)
check("C028 direct Vmax matches base nls", param(R("c028_direct"), "Bmax"), unname(s027["Vmax"]))
check("C028 EH Vmax from base lm", num(R("c028_eh")$intercept), eh_vmax)
check("C028 EH Km from base lm", -num(R("c028_eh")$slope), eh_km)
check("C027 LB Vmax bias (%)", 100 * (lb_vmax / unname(s027["Vmax"]) - 1), 3.04104, tol = 0.02)
check("C027 LB Km bias (%)", 100 * (lb_km / unname(s027["Km"]) - 1), 5.86397, tol = 0.02)
check("C028 EH Vmax bias (%)", 100 * (eh_vmax / unname(s027["Vmax"]) - 1), -0.119529, tol = 0.02)
check("C028 EH Km bias (%)", 100 * (eh_km / unname(s027["Km"]) - 1), 0.175904, tol = 0.02)

# ---- C029: Km_app and correct Ki -----------------------------------------
base_km_app <- numeric(length(levels))
for (i in seq_along(levels)) {
  sub <- c029[c029$Inhibitor_uM == levels[i], ]
  f <- flat3(sub, x = 2L, ys = 3:5)
  fit <- nls(y ~ Vmax * x / (Km + x), data = data.frame(f),
             start = list(Vmax = 45, Km = 2))
  base_km_app[i] <- unname(coef(fit)["Km"])
  check(paste0("C029 I=", levels[i], " Km_app"),
        param(R(paste0("c029_I", levels[i])), "Kd"), base_km_app[i])
}
km0 <- base_km_app[1]
nonzero <- levels[-1]
delta_km <- base_km_app[-1] - km0
proper_ki <- nonzero * km0 / (base_km_app[-1] - km0)
check("C029 mean Ki near fixture truth", mean(proper_ki), 1, tol = 0.1)
check("C029 Ki from Km_app slope", km0 / unname(coef(lm(base_km_app ~ levels))[2]),
      1, tol = 0.1)

stage2_requests <- list()
add2 <- function(key, method, params) {
  stage2_requests[[length(stage2_requests) + 1L]] <<- list(
    id = length(stage2_requests) + 1L, key = key, method = method, params = params
  )
}
add2("c029_ki_t", "ttestOne", list(values = proper_ki, mu = 0,
                                    tails = 2, ciWidth = 95))
add2("c029_delta_t", "ttestOne", list(values = delta_km, mu = 0,
                                      tails = 2, ciWidth = 95))
add2("c029_km_lm", "linreg", list(x = levels, y = base_km_app, ciWidth = 95))

# ---- C030: Hill/allosteric sigmoid ---------------------------------------
fit030 <- nls(y ~ Vmax * x^h / (Khalf^h + x^h), data = data.frame(f030),
              start = list(Vmax = 60, Khalf = 3, h = 2))
s030 <- coef(fit030)
check("C030 Vmax matches base nls", param(R("c030"), "Vmax"), unname(s030["Vmax"]))
check("C030 Khalf matches base nls", param(R("c030"), "Khalf"), unname(s030["Khalf"]))
check("C030 h matches base nls", param(R("c030"), "h"), unname(s030["h"]))
check("C030 h near fixture truth", unname(s030["h"]), 2.4, tol = 0.1)

# ---- C031: Gaussian Tm per curve -----------------------------------------
tm_base <- numeric(6)
for (j in 2:7) {
  dat <- data.frame(x = c031[[1]], y = c031[[j]])
  fit <- nls(y ~ A * exp(-(x - mu)^2 / (2 * sigma^2)), data = dat,
             start = list(A = max(dat$y), mu = dat$x[which.max(dat$y)], sigma = 10))
  tm_base[j - 1] <- unname(coef(fit)["mu"])
  check(paste0("C031 col", j, " Tm matches base nls"),
        param(R(paste0("c031_col", j)), "mu"), tm_base[j - 1])
}
tm_a <- tm_base[1:3]
tm_b <- tm_base[4:6]
base_tm_test <- t.test(tm_a, tm_b, var.equal = FALSE)
add2("c031_t", "ttestUnpaired", list(a = tm_a, b = tm_b, welch = TRUE,
                                     tails = 2, ciWidth = 95))

# ---- C032: Gaussian pH profile -------------------------------------------
fit032 <- nls(y ~ A * exp(-(x - mu)^2 / (2 * sigma^2)), data = data.frame(f032),
              start = list(A = max(f032$y), mu = f032$x[which.max(f032$y)], sigma = 1))
s032 <- coef(fit032)
check("C032 A matches base nls", param(R("c032"), "A"), unname(s032["A"]))
check("C032 pH optimum matches base nls", param(R("c032"), "mu"), unname(s032["mu"]))
check("C032 width matches base nls", param(R("c032"), "sigma"), unname(s032["sigma"]))
check("C032 optimum near fixture truth", unname(s032["mu"]), 7.6, tol = 0.05)

# ---- C033: early vs full slopes ------------------------------------------
early_slopes <- numeric(5)
full_slopes <- numeric(5)
for (j in 2:6) {
  early_fit <- lm(y ~ x, data = data.frame(x = early[[1]], y = early[[j]]))
  full_fit <- lm(y ~ x, data = data.frame(x = full[[1]], y = full[[j]]))
  early_slopes[j - 1] <- unname(coef(early_fit)[2])
  full_slopes[j - 1] <- unname(coef(full_fit)[2])
  check(paste0("C033 S", j - 1, " early slope"),
        num(R(paste0("c033_early_S", j - 1))$slope), early_slopes[j - 1], tol = 1e-8)
  check(paste0("C033 S", j - 1, " full slope"),
        num(R(paste0("c033_full_S", j - 1))$slope), full_slopes[j - 1], tol = 1e-8)
}
check_true("C033 early window recovers faster S1 rate",
           early_slopes[1] > full_slopes[1] * 1.5)
check("C033 S1 full/early ratio", full_slopes[1] / early_slopes[1],
      0.5954514, tol = 1e-5)

# ---- C034: kobs vs [E], WT vs mutant -------------------------------------
kobs_base <- list(wt = numeric(5), mut = numeric(5))
for (j in 2:6) {
  for (kind in c("wt", "mut")) {
    dat <- if (kind == "wt") wt else mut
    fit <- nls(y ~ SSasymp(x, Asym, R0, lrc),
               data = data.frame(x = dat[[1]], y = dat[[j]]))
    kobs_base[[kind]][j - 1] <- exp(unname(coef(fit)["lrc"]))
    darkn_lrc <- param(R(paste0("c034_", kind, "_E", enzyme[j - 1])), "lrc")
    check(paste0("C034 ", kind, " E=", enzyme[j - 1], " kobs"),
          exp(darkn_lrc), kobs_base[[kind]][j - 1])
  }
}
wt_lm <- lm(kobs_base$wt ~ enzyme)
mut_lm <- lm(kobs_base$mut ~ enzyme)
add2("c034_wt_lm", "linreg", list(x = enzyme, y = kobs_base$wt, ciWidth = 95))
add2("c034_mut_lm", "linreg", list(x = enzyme, y = kobs_base$mut, ciWidth = 95))
add2("c034_ancova", "ancova", list(
  x = rep(enzyme, 2), y = c(kobs_base$wt, kobs_base$mut),
  groups = rep(c("WT", "MUT"), each = 5), interaction = TRUE, ciWidth = 95
))
check("C034 WT slope near fixture truth", unname(coef(wt_lm)[2]), 1.2, tol = 0.03)
check("C034 mutant slope near fixture truth", unname(coef(mut_lm)[2]), 0.45, tol = 0.03)

stage2 <- run_requests(stage2_requests)
R2 <- function(key) result_for(stage2, stage2_requests, key)

# ---- Stage-2 comparisons --------------------------------------------------
check("C029 Ki t statistic", num(R2("c029_ki_t")$t),
      unname(t.test(proper_ki, mu = 0)$statistic))
check("C029 Ki p value", num(R2("c029_ki_t")$p),
      unname(t.test(proper_ki, mu = 0)$p.value))
check("C029 delta-Km t statistic", num(R2("c029_delta_t")$t),
      unname(t.test(delta_km, mu = 0)$statistic))
check("C029 delta-Km p value", num(R2("c029_delta_t")$p),
      unname(t.test(delta_km, mu = 0)$p.value))
check("C029 Km_app slope", num(R2("c029_km_lm")$slope),
      unname(coef(lm(base_km_app ~ levels))[2]), tol = 1e-8)
check_true("C029 proper Ki test significant, delta-Km test is not",
           num(R2("c029_ki_t")$p) < 0.001 &&
             num(R2("c029_delta_t")$p) > 0.05)

check("C031 Tm Welch t statistic", num(R2("c031_t")$t),
      unname(base_tm_test$statistic))
check("C031 Tm Welch p value", num(R2("c031_t")$p),
      unname(base_tm_test$p.value))
check_true("C031 Tm difference is significant",
           num(R2("c031_t")$p) < 0.001)

check("C034 WT kobs slope", num(R2("c034_wt_lm")$slope),
      unname(coef(wt_lm)[2]), tol = 1e-8)
check("C034 mutant kobs slope", num(R2("c034_mut_lm")$slope),
      unname(coef(mut_lm)[2]), tol = 1e-8)
base_ancova <- lm(c(kobs_base$wt, kobs_base$mut) ~
                    rep(enzyme, 2) * rep(c("WT", "MUT"), each = 5))
ancova_coef <- summary(base_ancova)$coefficients
interaction_name <- grep("rep\\(enzyme, 2\\):rep", rownames(ancova_coef), value = TRUE)
interaction_name <- interaction_name[grepl("WT", interaction_name)][1]
darkn_interaction <- Filter(function(row) identical(row$name, "x:grpWT"),
                            R2("c034_ancova")$coefTable)[[1]]
check("C034 ANCOVA interaction estimate", num(darkn_interaction$estimate),
      unname(ancova_coef[interaction_name, "Estimate"]))
check("C034 ANCOVA interaction p value", num(darkn_interaction$p),
      unname(ancova_coef[interaction_name, "Pr(>|t|)"]))
check_true("C034 ANCOVA interaction is significant",
           num(darkn_interaction$p) < 0.001)

cat(sprintf("\nC025-C034 base-R cross-check: %d checks, %d failures\n",
            checks, failures))
if (failures > 0L) quit(save = "no", status = 1L)
cat("PASS: production R dispatch agrees with independent base-R fits.\n")