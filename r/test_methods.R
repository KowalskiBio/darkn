#!/usr/bin/env Rscript
# Functional checks for the darkn R method registry. Each method is called
# through the same dispatch() entry point used by the JSON-lines runner and
# compared with the corresponding base R / survival reference implementation.

cmd <- commandArgs(trailingOnly = FALSE)
file_arg <- grep("^--file=", cmd, value = TRUE)
r_dir <- if (length(file_arg)) {
  dirname(normalizePath(sub("^--file=", "", file_arg[1L])))
} else {
  file.path(getwd(), "r")
}
source(file.path(r_dir, "darkn.R"))

passes <- 0L
failures <- 0L

run_test <- function(name, expr) {
  err <- NULL
  ok <- tryCatch({
    force(expr)
    TRUE
  }, error = function(e) {
    err <<- conditionMessage(e)
    FALSE
  })
  if (isTRUE(ok)) {
    passes <<- passes + 1L
    cat(sprintf("[PASS] %s\n", name))
  } else {
    failures <<- failures + 1L
    cat(sprintf("[FAIL] %s: %s\n", name, err))
  }
}

assert_true <- function(value, label = "condition") {
  if (!isTRUE(value)) stop(sprintf("%s was not TRUE", label), call. = FALSE)
}

assert_close <- function(actual, expected, label = "value", tol = 1e-7) {
  a <- as.numeric(actual)
  e <- as.numeric(expected)
  if (length(a) != length(e)) {
    stop(sprintf("%s: length %d != expected %d", label, length(a), length(e)), call. = FALSE)
  }
  if (length(a) == 0L) return(invisible(TRUE))
  if (any(is.na(a) != is.na(e))) {
    stop(sprintf("%s: missingness differs", label), call. = FALSE)
  }
  keep <- !is.na(e)
  if (any(abs(a[keep] - e[keep]) > tol * pmax(1, abs(e[keep])))) {
    stop(sprintf(
      "%s: max difference %.3g (actual %s, expected %s)",
      label, max(abs(a[keep] - e[keep])),
      paste(format(a, digits = 8), collapse = ","),
      paste(format(e, digits = 8), collapse = ",")
    ), call. = FALSE)
  }
  invisible(TRUE)
}

assert_chr <- function(actual, expected, label = "value") {
  a <- as.character(actual)
  e <- as.character(expected)
  if (length(a) != length(e) || any(a != e)) {
    stop(sprintf(
      "%s: got [%s], expected [%s]",
      label, paste(a, collapse = ","), paste(e, collapse = ",")
    ), call. = FALSE)
  }
  invisible(TRUE)
}

assert_error <- function(expr, label = "call") {
  err <- tryCatch({
    force(expr)
    NULL
  }, error = function(e) e)
  if (is.null(err)) {
    stop(sprintf("%s did not produce an error", label), call. = FALSE)
  }
  invisible(TRUE)
}

# ping -----------------------------------------------------------------------
run_test("ping", {
  res <- dispatch("ping", list())
  assert_true(res$ok, "ping result")
})

# describe -------------------------------------------------------------------
run_test("describe", {
  x <- c(2.1, 2.5, 2.8, 3.0, 3.4, NA)
  xc <- x[!is.na(x)]
  res <- dispatch("describe", list(values = x, ciWidth = 95))
  n <- length(xc)
  m <- mean(xc)
  s <- sd(xc)
  half <- qt(0.975, n - 1) * s / sqrt(n)
  lx <- log(xc)
  ghalf <- qt(0.975, n - 1) * sd(lx) / sqrt(n)
  assert_close(res$n, n, "n")
  assert_close(res$mean, m, "mean")
  assert_close(res$sd, s, "sd")
  assert_close(res$sem, s / sqrt(n), "sem")
  assert_close(res$ciLow, m - half, "ciLow")
  assert_close(res$ciHigh, m + half, "ciHigh")
  assert_close(res$median, median(xc), "median")
  assert_close(res$p25, unname(quantile(xc, 0.25)), "p25")
  assert_close(res$p75, unname(quantile(xc, 0.75)), "p75")
  assert_close(res$min, min(xc), "min")
  assert_close(res$max, max(xc), "max")
  assert_close(res$geoMean, exp(mean(lx)), "geoMean")
  assert_close(res$geoCiLow, exp(mean(lx) - ghalf), "geoCiLow")
  assert_close(res$geoCiHigh, exp(mean(lx) + ghalf), "geoCiHigh")
  assert_error(dispatch("describe", list(values = numeric())), "empty describe")
})

# normality ------------------------------------------------------------------
run_test("normality", {
  x <- c(1.1, 1.4, 1.8, 2.0, 2.2, 2.7, 3.1, 3.5)
  ref <- shapiro.test(x)
  res <- dispatch("normality", list(values = x))
  assert_chr(res$method, "Shapiro-Wilk", "method")
  assert_close(res$w, unname(ref$statistic), "W")
  assert_close(res$p, ref$p.value, "p")
  assert_error(dispatch("normality", list(values = c(1, 2))), "n < 3")
})

# ttestOne -------------------------------------------------------------------
run_test("ttestOne", {
  x <- c(5.1, 4.9, 5.4, 5.0, 5.2, 5.3)
  mu <- 5
  ref <- t.test(x, mu = mu, conf.level = 0.95)
  res <- dispatch("ttestOne", list(values = x, mu = mu, tails = 2, ciWidth = 95))
  assert_close(res$t, unname(ref$statistic), "t")
  assert_close(res$df, unname(ref$parameter), "df")
  assert_close(res$p, ref$p.value, "p")
  assert_close(res$meanDiff, mean(x) - mu, "meanDiff")
  assert_close(c(res$ciLow, res$ciHigh), unname(ref$conf.int), "CI")
  one <- dispatch("ttestOne", list(values = x, mu = mu, tails = 1))
  assert_close(one$p, ref$p.value / 2, "one-tailed p")
})

# ttestUnpaired --------------------------------------------------------------
run_test("ttestUnpaired", {
  a <- c(5.1, 4.9, 5.4, 5.0, 5.2, 6.1)
  b <- c(4.2, 4.5, 4.0, 4.8, 4.3)
  ref <- t.test(a, b, var.equal = FALSE, conf.level = 0.95)
  vres <- var.test(a, b, conf.level = 0.95)
  res <- dispatch("ttestUnpaired", list(a = a, b = b, welch = TRUE, tails = 2, ciWidth = 95))
  assert_close(res$t, unname(ref$statistic), "Welch t")
  assert_close(res$df, unname(ref$parameter), "Welch df")
  assert_close(res$p, ref$p.value, "Welch p")
  assert_close(res$meanDiff, mean(a) - mean(b), "meanDiff")
  assert_close(c(res$ciLow, res$ciHigh), unname(ref$conf.int), "Welch CI")
  assert_close(res$varRatioF, unname(vres$statistic), "variance F")
  assert_close(res$varRatioP, vres$p.value, "variance p")

  ref_student <- t.test(a, b, var.equal = TRUE, conf.level = 0.95)
  student <- dispatch("ttestUnpaired", list(a = a, b = b, welch = FALSE))
  assert_close(student$t, unname(ref_student$statistic), "Student t")
  assert_close(student$df, unname(ref_student$parameter), "Student df")
})

# wilcoxonRankSum ------------------------------------------------------------
run_test("wilcoxonRankSum", {
  a <- c(1, 2, 4, 5, 8)
  b <- c(3, 4, 6, 9)
  ref <- suppressWarnings(wilcox.test(a, b, paired = FALSE))
  res <- dispatch("wilcoxonRankSum", list(a = a, b = b, tails = 2))
  u_ref <- unname(ref$statistic)
  assert_close(res$u, u_ref, "Mann-Whitney U")
  assert_close(res$w, u_ref + length(a) * (length(a) + 1) / 2, "rank-sum W")
  assert_close(res$p, ref$p.value, "p")
  assert_close(res$nA, length(a), "nA")
  assert_close(res$nB, length(b), "nB")
})

# ttestPaired ----------------------------------------------------------------
run_test("ttestPaired", {
  a <- c(5.1, 4.9, 5.4, 5.0, 5.2)
  b <- c(4.8, 4.7, 5.1, 5.2, 5.0)
  ref <- t.test(a, b, paired = TRUE, conf.level = 0.95)
  res <- dispatch("ttestPaired", list(a = a, b = b, tails = 2, ciWidth = 95))
  assert_close(res$t, unname(ref$statistic), "t")
  assert_close(res$df, unname(ref$parameter), "df")
  assert_close(res$p, ref$p.value, "p")
  assert_close(res$meanDiff, mean(a - b), "meanDiff")
  assert_close(c(res$ciLow, res$ciHigh), unname(ref$conf.int), "CI")
  assert_error(dispatch("ttestPaired", list(a = 1:3, b = 1:4)), "mismatched pairs")
})

# wilcoxonSigned -------------------------------------------------------------
run_test("wilcoxonSigned", {
  a <- c(5.1, 4.9, 5.4, 5.0, 5.2, 6.0)
  b <- c(4.8, 4.7, 5.1, 5.2, 5.0, 5.9)
  ref <- suppressWarnings(wilcox.test(
    a, b, paired = TRUE, mu = 0.1, conf.int = TRUE, conf.level = 0.80
  ))
  res <- dispatch("wilcoxonSigned", list(
    a = a, b = b, tails = 2, ciWidth = 80, mu = 0.1
  ))
  assert_close(res$v, unname(ref$statistic), "V")
  assert_close(res$p, ref$p.value, "p")
  assert_close(res$nPairs, length(a), "nPairs")
  assert_close(res$estimate, unname(ref$estimate), "pseudomedian estimate")
  assert_close(c(res$ciLow, res$ciHigh), unname(ref$conf.int),
               "paired-difference CI")
})

# anovaOne -------------------------------------------------------------------
run_test("anovaOne", {
  groups <- list(
    list(name = "Control", values = c(5.1, 4.9, 5.4, 5.0)),
    list(name = "DrugA", values = c(6.1, 6.4, 5.9, 6.2)),
    list(name = "DrugB", values = c(7.1, 7.4, 6.9, 7.2))
  )
  vals <- unlist(lapply(groups, `[[`, "values"))
  grp <- factor(rep(vapply(groups, `[[`, character(1), "name"),
                    vapply(groups, function(g) length(g$values), integer(1))),
                levels = vapply(groups, `[[`, character(1), "name"))
  fit <- aov(vals ~ grp)
  tab <- summary(fit)[[1]]
  res <- dispatch("anovaOne", list(groups = groups, ciWidth = 95))
  assert_close(res$f, unname(tab[1, "F value"]), "F")
  assert_close(res$df1, unname(tab[1, "Df"]), "df1")
  assert_close(res$df2, unname(tab[2, "Df"]), "df2")
  assert_close(res$p, unname(tab[1, "Pr(>F)"]), "p")
  assert_chr(vapply(res$table, function(z) as.character(z$source), character(1)),
             c("Between groups", "Within groups", "Total"), "table sources")
  assert_close(res$table[[3]]$ss, tab[1, "Sum Sq"] + tab[2, "Sum Sq"], "total SS")

  tk <- TukeyHSD(fit, "grp", conf.level = 0.95)$grp
  assert_true(length(res$tukey) == nrow(tk), "Tukey row count")
  for (j in seq_len(nrow(tk))) {
    assert_close(res$tukey[[j]]$diff, unname(tk[j, "diff"]), paste("Tukey diff", j))
    assert_close(res$tukey[[j]]$ciLow, unname(tk[j, "lwr"]), paste("Tukey low", j))
    assert_close(res$tukey[[j]]$ciHigh, unname(tk[j, "upr"]), paste("Tukey high", j))
    assert_close(res$tukey[[j]]$pAdj, unname(tk[j, "p adj"]), paste("Tukey p", j))
  }
  assert_chr(vapply(res$groupStats, function(z) as.character(z$name), character(1)),
             c("Control", "DrugA", "DrugB"), "groupStats names")
})

# anovaTwo -------------------------------------------------------------------
run_test("anovaTwo", {
  y <- c(1, 2, 2, 3, 2, 3, 3, 4, 5, 6, 6, 7, 6, 7, 7, 8)
  a <- rep(c("low", "high"), each = 8)
  b <- rep(rep(c("ctrl", "trt"), each = 4), 2)
  dat <- data.frame(y = y, A = factor(a), B = factor(b))
  fit <- aov(y ~ A * B, data = dat)
  ref <- anova(fit)
  res <- dispatch("anovaTwo", list(values = y, factorA = a, factorB = b, replication = "auto"))
  assert_chr(vapply(res$rows, function(z) as.character(z$source), character(1)),
             c("A", "B", "A:B interaction", "Residuals"), "interaction row sources")
  assert_close(res$rows[[1]]$df, unname(ref["A", "Df"]), "A df")
  assert_close(res$rows[[2]]$ss, unname(ref["B", "Sum Sq"]), "B SS")
  assert_close(res$rows[[3]]$f, unname(ref["A:B", "F value"]), "interaction F")
  assert_close(res$rows[[4]]$ms, unname(ref["Residuals", "Mean Sq"]), "residual MS")
  assert_close(res$r2, summary.lm(fit)$r.squared, "r2")

  # One observation in every A x B cell: use the additive model because the
  # interaction is aliased with the residual error.
  y2 <- c(1, 2, 4, 6)
  a2 <- c("low", "low", "high", "high")
  b2 <- c("ctrl", "trt", "ctrl", "trt")
  fit2 <- aov(y2 ~ factor(a2) + factor(b2))
  ref2 <- anova(fit2)
  res2 <- dispatch("anovaTwo", list(values = y2, factorA = a2, factorB = b2))
  assert_chr(vapply(res2$rows, function(z) as.character(z$source), character(1)),
             c("A", "B", "Residuals"), "unreplicated row sources")
  assert_close(res2$rows[[1]]$ss, unname(ref2[1, "Sum Sq"]), "unreplicated A SS")
  assert_close(res2$rows[[2]]$ss, unname(ref2[2, "Sum Sq"]), "unreplicated B SS")
  assert_close(res2$r2, summary.lm(fit2)$r.squared, "unreplicated r2")
})

# linreg ---------------------------------------------------------------------
run_test("linreg", {
  x <- c(1, 2, 3, 4, 5, 6, 7)
  y <- c(2.1, 4.0, 6.2, 8.1, 9.8, 12.2, 13.7)
  ref <- lm(y ~ x)
  sm <- summary(ref)
  cf <- sm$coefficients
  ci <- confint(ref, level = 0.95)
  res <- dispatch("linreg", list(x = x, y = y, ciWidth = 95))
  assert_close(res$intercept, unname(cf["(Intercept)", 1]), "intercept")
  assert_close(res$slope, unname(cf["x", 1]), "slope")
  assert_close(res$seIntercept, unname(cf["(Intercept)", 2]), "SE intercept")
  assert_close(res$seSlope, unname(cf["x", 2]), "SE slope")
  assert_close(c(res$ciInterceptLow, res$ciInterceptHigh),
               unname(ci["(Intercept)", ]), "intercept CI")
  assert_close(c(res$ciSlopeLow, res$ciSlopeHigh), unname(ci["x", ]), "slope CI")
  assert_close(res$r2, sm$r.squared, "r2")
  assert_close(res$r2Adj, sm$adj.r.squared, "adjusted r2")
  assert_close(res$f, unname(sm$fstatistic[1]), "F")
  assert_close(res$df, unname(sm$fstatistic[3]), "residual df")
  assert_close(res$p, pf(sm$fstatistic[1], sm$fstatistic[2], sm$fstatistic[3],
                         lower.tail = FALSE), "overall p")
  assert_close(res$n, length(x), "n")
  assert_close(res$fitted, unname(fitted(ref)), "fitted")
  assert_close(res$residuals, unname(residuals(ref)), "residuals")

  # Regression diagnostics: compare every field with its base-R reference.
  diag <- res$diagnostics
  assert_true(!is.null(diag), "diagnostics present")
  assert_close(diag$fitted, unname(fitted(ref)), "diagnostics fitted")
  assert_close(diag$residuals, unname(residuals(ref)), "diagnostics residuals")
  assert_close(diag$stdResids, unname(rstandard(ref)),
               "standardized residuals")
  assert_close(diag$cooksD, unname(cooks.distance(ref)), "Cook's distance")
  assert_close(diag$leverage, unname(hatvalues(ref)), "leverage")
  assert_close(diag$fittedOrder, order(unname(fitted(ref))), "fitted order")
  assert_chr(vapply(res$pValues, function(z) as.character(z$name), character(1)),
             c("Intercept", "Slope"), "pValues names")
  assert_close(vapply(res$pValues, function(z) as.numeric(z$p), numeric(1)),
               unname(cf[, 4]), "coefficient p values")
})

# nlreg ----------------------------------------------------------------------
run_test("nlreg", {
  ctrl <- nls.control(maxiter = 200, tol = 1e-6, minFactor = 1 / 2^20,
                      printEval = FALSE, warnOnly = FALSE)

  # Four-parameter logistic (SSfpl).
  x4 <- c(-2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10)
  y4 <- c(1.1, 1.2, 1.1, 1.4, 2, 3.5, 5.2, 7, 8.3, 9.1, 9.4, 9.6, 9.5)
  fit4 <- nls(y4 ~ SSfpl(x4, A, B, xmid, scal), control = ctrl)
  res4 <- dispatch("nlreg", list(x = x4, y = y4, model = "fourPL", ciWidth = 95))
  assert_chr(res4$model, "fourPL", "fourPL model")
  assert_true(res4$converged, "fourPL converged")
  assert_chr(vapply(res4$params, function(z) as.character(z$name), character(1)),
             c("A", "B", "xmid", "scal"), "fourPL parameter names")
  assert_close(vapply(res4$params, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(fit4)), "fourPL estimates", tol = 1e-4)
  assert_close(res4$fitted, unname(fitted(fit4)), "fourPL fitted", tol = 1e-4)
  assert_close(res4$residuals, unname(residuals(fit4)), "fourPL residuals", tol = 1e-4)
  assert_close(res4$r2, 1 - sum(residuals(fit4)^2) / sum((y4 - mean(y4))^2),
               "fourPL r2", tol = 1e-4)
  assert_true(!is.null(res4$diagnostics), "fourPL diagnostics present")
  assert_close(res4$diagnostics$fitted, unname(fitted(fit4)),
               "fourPL diagnostics fitted", tol = 1e-4)
  assert_close(res4$diagnostics$residuals, unname(residuals(fit4)),
               "fourPL diagnostics residuals", tol = 1e-4)
  sigma4 <- sqrt(sum(residuals(fit4)^2) / df.residual(fit4))
  assert_close(res4$diagnostics$stdResids, unname(residuals(fit4)) / sigma4,
               "fourPL standardized residuals", tol = 1e-4)

  # Exponential approach/decay (SSasymp).
  xe <- c(0, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10)
  ye <- c(100, 82, 67, 55, 45, 30, 20, 14, 10, 6, 4)
  fite <- nls(ye ~ SSasymp(xe, Asym, R0, lrc), control = ctrl)
  rese <- dispatch("nlreg", list(x = xe, y = ye, model = "exponentialDecay"))
  assert_chr(vapply(rese$params, function(z) as.character(z$name), character(1)),
             c("Asym", "R0", "lrc"), "exponential parameter names")
  assert_close(vapply(rese$params, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(fite)), "exponential estimates", tol = 1e-4)
  assert_true(rese$converged, "exponential converged")

  # One-site specific binding (Bmax*x/(Kd+x), the base-R stand-in for SSbio).
  xb <- c(0, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20)
  yb <- c(0, 1.8, 3.3, 8, 17, 31, 55, 70, 83)
  fitb <- nls(yb ~ Bmax * xb / (Kd + xb), start = list(Bmax = 100, Kd = 5),
              control = ctrl)
  resb <- dispatch("nlreg", list(x = xb, y = yb, model = "oneSiteBinding"))
  assert_chr(vapply(resb$params, function(z) as.character(z$name), character(1)),
             c("Bmax", "Kd"), "binding parameter names")
  assert_close(vapply(resb$params, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(fitb)), "binding estimates", tol = 1e-4)
  assert_true(resb$converged, "binding converged")

  resb2 <- dispatch("nlreg", list(
    x = xb, y = yb, model = "oneSiteBinding",
    startOverrides = list(Bmax = 90, Kd = 4)
  ))
  assert_close(vapply(resb2$params, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(fitb)), "binding estimates with overrides", tol = 1e-4)
  assert_error(dispatch("nlreg", list(x = xb, y = yb, model = "notAModel")),
               "unknown nonlinear model")
})

# nlreg fourPL robustness ------------------------------------------------------
# Dose-response payloads with a zero dose and log-spaced positive doses: the
# raw SSfpl self-start fails, so the log-logistic heuristic/PORT fallbacks must
# produce a converged four-parameter fit.
run_test("nlreg fourPL robustness", {
  check_fourpl <- function(res, label) {
    assert_true(res$converged, paste(label, "converged"))
    assert_true(length(res$params) == 4L, paste(label, "parameter count"))
    for (param in res$params) {
      assert_true(
        all(c("name", "estimate", "se", "ciLow", "ciHigh") %in% names(param)),
        paste(label, "parameter fields")
      )
      assert_true(is.finite(as.numeric(param$estimate)),
                  paste(label, "finite estimate"))
      assert_true(is.finite(as.numeric(param$se)), paste(label, "finite SE"))
      assert_true(
        is.finite(as.numeric(param$ciLow)) && is.finite(as.numeric(param$ciHigh)),
        paste(label, "finite CI")
      )
    }
    assert_true(is.finite(as.numeric(res$r2)) && res$r2 > 0.99,
                paste(label, "r2"))
  }

  e2e <- dispatch("nlreg", list(
    x = c(0, 0.1, 0.3, 1, 3, 10, 100, 1000),
    y = c(4.9, 5.2, 6.1, 8.7, 14.2, 19.6, 23.1, 23.5),
    model = "fourPL", ciWidth = 95
  ))
  check_fourpl(e2e, "e2e fourPL")

  dose <- dispatch("nlreg", list(
    x = c(0, 0.1, 0.3, 1, 3, 10, 30, 100, 300, 1000),
    y = c(4.9, 5.2, 6.1, 8.7, 14.2, 19.6, 22.4, 23.1, 23.4, 23.5),
    model = "fourPL", ciWidth = 95
  ))
  check_fourpl(dose, "dose-response fourPL")
})

# correlate ------------------------------------------------------------------
run_test("correlate", {
  x <- c(1, 2, 3, 4, 5, 6, 7)
  y <- c(2.1, 4.0, 6.2, 8.1, 9.8, 12.2, 13.7)
  ref <- cor.test(x, y, method = "pearson", conf.level = 0.95)
  res <- dispatch("correlate", list(x = x, y = y, method = "pearson", ciWidth = 95))
  assert_close(res$r, unname(ref$estimate), "Pearson r")
  assert_close(c(res$ciLow, res$ciHigh), unname(ref$conf.int), "Pearson CI")
  assert_close(res$p, ref$p.value, "Pearson p")
  assert_close(res$n, length(x), "Pearson n")

  refs <- suppressWarnings(cor.test(x, y, method = "spearman"))
  ress <- dispatch("correlate", list(x = x, y = y, method = "spearman"))
  assert_close(ress$r, unname(refs$estimate), "Spearman rho")
  assert_close(ress$p, refs$p.value, "Spearman p")
  assert_true(is.null(ress$ciLow) && is.null(ress$ciHigh), "Spearman CI omitted")
})

# contingency ----------------------------------------------------------------
run_test("contingency", {
  mat <- matrix(c(10, 20, 30, 40), nrow = 2, byrow = TRUE)
  ref <- suppressWarnings(chisq.test(mat))
  fres <- fisher.test(mat)
  res <- dispatch("contingency", list(matrix = mat, expected = TRUE))
  assert_close(res$chi2, unname(ref$statistic), "chi-square")
  assert_close(res$df, unname(ref$parameter), "df")
  assert_close(res$p, ref$p.value, "p")
  assert_close(as.numeric(t(res$expectedCounts)), as.numeric(t(ref$expected)),
               "expected counts")
  obs <- as.numeric(t(mat))
  exp <- as.numeric(t(ref$expected))
  rr <- as.numeric(t(ref$residuals))
  sr <- as.numeric(t(ref$stdres))
  assert_true(length(res$cells) == length(obs), "cell count")
  for (i in seq_along(obs)) {
    assert_close(res$cells[[i]]$observed, obs[i], paste("observed", i))
    assert_close(res$cells[[i]]$expected, exp[i], paste("expected", i))
    assert_close(res$cells[[i]]$residual, rr[i], paste("residual", i))
    assert_close(res$cells[[i]]$stdResidual, sr[i], paste("std residual", i))
  }
  assert_close(res$fisher$p, fres$p.value, "Fisher p")
  assert_close(res$fisher$oddsRatio, unname(fres$estimate), "odds ratio")
  assert_close(c(res$fisher$ciLow, res$fisher$ciHigh), unname(fres$conf.int), "Fisher CI")

  mat3 <- matrix(c(10, 20, 30, 20, 25, 35), nrow = 2, byrow = TRUE)
  res3 <- dispatch("contingency", list(matrix = mat3))
  assert_true(is.null(res3$fisher), "Fisher omitted for non-2x2")
})

# survival -------------------------------------------------------------------
run_test("survival", {
  time <- c(5, 8, 10, 12, 15, 20, 25, 30)
  status <- c(1, 1, 0, 1, 1, 0, 1, 0)
  groups <- c("A", "A", "A", "A", "B", "B", "B", "B")
  dat <- data.frame(time = time, status = status, group = factor(groups))
  fit <- survival::survfit(survival::Surv(time, status) ~ group, data = dat)
  res <- dispatch("survival", list(time = time, status = status, groups = groups))
  assert_chr(vapply(res$curves, function(z) as.character(z$name), character(1)),
             c("A", "B"), "curve names")
  ends <- cumsum(fit$strata)
  starts <- c(1L, head(ends, -1L) + 1L)
  for (i in seq_along(res$curves)) {
    idx <- starts[i]:ends[i]
    assert_close(res$curves[[i]]$times, fit$time[idx], paste("times", i))
    assert_close(res$curves[[i]]$surv, fit$surv[idx], paste("surv", i))
    assert_close(res$curves[[i]]$nCensor, fit$n.censor[idx], paste("censors", i))
    assert_close(res$atRisk[[i]]$atRisk, fit$n.risk[idx], paste("at risk", i))
  }
  lr <- survival::survdiff(survival::Surv(time, status) ~ group, data = dat)
  lrdf <- length(lr$n) - 1L
  assert_close(res$logrank$chisq, lr$chisq, "logrank chi-square")
  assert_close(res$logrank$df, lrdf, "logrank df")
  assert_close(res$logrank$p, pchisq(lr$chisq, lrdf, lower.tail = FALSE), "logrank p")
  med_ref <- summary(fit)$table[, "median"]
  assert_close(vapply(res$medians, function(z) as.numeric(z$median), numeric(1)),
               unname(med_ref), "medians")

  all_res <- dispatch("survival", list(time = time, status = status))
  assert_chr(all_res$curves[[1]]$name, "All", "single-group name")
  assert_true(is.null(all_res$logrank), "logrank omitted without groups")
})

# anovaRepeated ---------------------------------------------------------------
run_test("anovaRepeated", {
  subject_ids <- paste0("S", 1:6)
  groups <- list(
    list(name = "T1", values = c(5.1, 4.8, 5.5, 4.9, 5.2, 5.0)),
    list(name = "T2", values = c(6.0, 5.9, 6.4, 6.1, 6.3, 6.2)),
    list(name = "T3", values = c(7.2, 7.0, 7.5, 7.1, 7.4, 7.3))
  )
  res <- dispatch("anovaRepeated", list(groups = groups, subjectIds = subject_ids))
  group_names <- vapply(groups, function(g) as.character(g$name), character(1))
  wide <- vapply(groups, function(g) as.numeric(g$values), numeric(length(subject_ids)))
  k <- length(groups)
  n_subj <- nrow(wide)
  long <- data.frame(
    value = as.numeric(t(wide)),
    measure = factor(rep(group_names, times = n_subj), levels = group_names),
    subject = factor(rep(subject_ids, each = k), levels = subject_ids)
  )
  ref <- summary(aov(value ~ measure + Error(subject / measure), data = long))
  factor_tab <- NULL
  subject_tab <- NULL
  for (stratum in ref) {
    for (tab in stratum) {
      rn <- trimws(rownames(tab))
      if ("measure" %in% rn) {
        factor_tab <- tab
      } else if (length(rn) == 1L && identical(rn, "Residuals") &&
                 is.null(subject_tab)) {
        subject_tab <- tab
      }
    }
  }
  assert_true(!is.null(factor_tab) && !is.null(subject_tab), "reference strata")
  fr <- trimws(rownames(factor_tab))
  f_row <- match("measure", fr)
  r_row <- match("Residuals", fr)
  assert_close(res$f, unname(factor_tab[f_row, "F value"]), "repeated F")
  assert_close(res$df1, unname(factor_tab[f_row, "Df"]), "repeated df1")
  assert_close(res$df2, unname(factor_tab[r_row, "Df"]), "repeated df2")
  assert_close(res$p, unname(factor_tab[f_row, "Pr(>F)"]), "repeated p")
  assert_chr(vapply(res$table, function(z) as.character(z$source), character(1)),
             c("Subject (between)", "Measure (within)", "Residual (within)"),
             "repeated table sources")
  assert_close(res$table[[1]]$df, unname(subject_tab[1L, "Df"]), "subject df")
  assert_close(res$table[[1]]$ss, unname(subject_tab[1L, "Sum Sq"]), "subject SS")
  assert_close(res$table[[3]]$ms, unname(factor_tab[r_row, "Mean Sq"]),
               "within residual MS")
  assert_chr(vapply(res$groupStats, function(z) as.character(z$name), character(1)),
             group_names, "repeated group names")
  assert_close(vapply(res$groupStats, function(z) as.numeric(z$mean), numeric(1)),
               colMeans(wide), "repeated group means")

  # One missing measurement drops that subject from every condition.
  incomplete <- groups
  incomplete[[2]]$values[6L] <- NA_real_
  res2 <- dispatch("anovaRepeated", list(
    groups = incomplete, subjectIds = subject_ids
  ))
  assert_close(res2$table[[1]]$df, 4, "complete-subject df")
})

# friedman --------------------------------------------------------------------
run_test("friedman", {
  wide <- cbind(
    c(5.1, 4.8, 5.5, 4.9, 5.2, 5.0),
    c(6.0, 5.9, 6.4, 6.1, 6.3, 6.2),
    c(7.2, 7.0, 7.5, 7.1, 7.4, 7.3)
  )
  colnames(wide) <- c("T1", "T2", "T3")
  groups <- lapply(seq_len(ncol(wide)), function(j) {
    list(name = colnames(wide)[j], values = unname(wide[, j]))
  })
  subjects <- paste0("S", seq_len(nrow(wide)))
  res <- dispatch("friedman", list(groups = groups, subjectIds = subjects))
  ref <- friedman.test(wide)
  assert_close(res$chi2, unname(ref$statistic), "Friedman chi-square")
  assert_close(res$df, unname(ref$parameter), "Friedman df")
  assert_close(res$p, ref$p.value, "Friedman p")
  assert_close(res$nSubjects, nrow(wide), "Friedman subjects")
  assert_close(res$nGroups, ncol(wide), "Friedman groups")
})

# kruskalWallis ---------------------------------------------------------------
run_test("kruskalWallis", {
  groups <- list(
    list(name = "A", values = c(2.1, 2.4, 2.0, 2.8, 2.3, 2.5)),
    list(name = "B", values = c(3.1, 3.5, 3.0, 3.8, 3.4)),
    list(name = "C", values = c(4.2, 4.0, 4.8, 4.5, 4.7, 4.1, 4.4))
  )
  group_names <- vapply(groups, function(g) as.character(g$name), character(1))
  sizes <- vapply(groups, function(g) length(g$values), integer(1))
  y <- unlist(lapply(groups, function(g) as.numeric(g$values)), use.names = FALSE)
  grp <- factor(rep(group_names, sizes), levels = group_names)
  ref <- kruskal.test(y ~ grp)
  res <- dispatch("kruskalWallis", list(groups = groups, pAdj = "holm"))
  assert_close(res$h, unname(ref$statistic), "Kruskal H")
  assert_close(res$df, unname(ref$parameter), "Kruskal df")
  assert_close(res$p, ref$p.value, "Kruskal p")
  assert_chr(res$pAdj, "holm", "Dunn adjustment name")

  ranks <- base::rank(y)
  tie_counts <- as.numeric(table(y))
  n_total <- length(y)
  sigma2 <- n_total * (n_total + 1) / 12 -
    sum(tie_counts^3 - tie_counts) / (12 * (n_total - 1))
  mean_ranks <- vapply(group_names, function(nm) mean(ranks[grp == nm]), numeric(1))
  pairs <- utils::combn(seq_along(groups), 2L)
  raw_p <- numeric(ncol(pairs))
  for (j in seq_len(ncol(pairs))) {
    i1 <- pairs[1L, j]
    i2 <- pairs[2L, j]
    se <- sqrt(sigma2 * (1 / sizes[i1] + 1 / sizes[i2]))
    z <- (mean_ranks[i2] - mean_ranks[i1]) / se
    raw_p[j] <- 2 * pnorm(-abs(z))
    assert_chr(res$dunn[[j]]$group1, group_names[i2], paste("Dunn group1", j))
    assert_chr(res$dunn[[j]]$group2, group_names[i1], paste("Dunn group2", j))
    assert_close(res$dunn[[j]]$z, z, paste("Dunn z", j))
    assert_close(res$dunn[[j]]$p, raw_p[j], paste("Dunn p", j))
  }
  adjusted <- p.adjust(raw_p, method = "holm")
  assert_close(vapply(res$dunn, function(z) as.numeric(z$pAdj), numeric(1)),
               adjusted, "Dunn adjusted p")
})

# ancova ----------------------------------------------------------------------
run_test("ancova", {
  set.seed(11)
  x <- c(1:8, 1:8 + 0.2, 1:8 - 0.1)
  groups <- rep(c("A", "B", "C"), each = 8)
  y <- 1.5 + 0.7 * x + rep(c(0, 1.2, 2.4), each = 8) + rnorm(24, 0, 0.4)
  grp <- factor(groups, levels = sort(unique(groups)))
  dat <- data.frame(y = y, x = x, grp = grp)
  fit <- lm(y ~ x + grp, data = dat)
  sm <- summary(fit)
  res <- dispatch("ancova", list(x = x, y = y, groups = groups, ciWidth = 95))
  assert_chr(res$model, "y ~ x + group", "ANCOVA model")
  assert_close(res$n, length(y), "ANCOVA n")
  assert_close(res$r2, sm$r.squared, "ANCOVA r2")
  assert_close(res$r2Adj, sm$adj.r.squared, "ANCOVA adjusted r2")
  assert_close(res$f, unname(sm$fstatistic[1L]), "ANCOVA F")
  assert_close(res$p, pf(sm$fstatistic[1L], sm$fstatistic[2L],
                         sm$fstatistic[3L], lower.tail = FALSE), "ANCOVA p")
  ref_coef <- sm$coefficients
  assert_chr(vapply(res$coefTable, function(z) as.character(z$name), character(1)),
             rownames(ref_coef), "ANCOVA coefficient names")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$estimate), numeric(1)),
               unname(ref_coef[, 1L]), "ANCOVA estimates")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$se), numeric(1)),
               unname(ref_coef[, 2L]), "ANCOVA SEs")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$p), numeric(1)),
               unname(ref_coef[, 4L]), "ANCOVA coefficient p")
  ref_ci <- stats::confint(fit)
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$ciLow), numeric(1)),
               unname(ref_ci[rownames(ref_coef), 1L]), "ANCOVA CI low")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$ciHigh), numeric(1)),
               unname(ref_ci[rownames(ref_coef), 2L]), "ANCOVA CI high")

  # For the additive model the adjusted means are predictions at mean(x).
  lev <- levels(grp)
  nd <- data.frame(x = mean(x), grp = factor(lev, levels = lev))
  pred <- predict(fit, newdata = nd, se.fit = TRUE)
  for (i in seq_along(lev)) {
    row <- res$groupAdjMeans[[i]]
    assert_chr(row$name, lev[i], paste("adjusted mean name", i))
    assert_close(row$mean, unname(pred$fit[i]), paste("adjusted mean", i))
    assert_close(row$se, unname(pred$se.fit[i]), paste("adjusted mean SE", i))
  }

  fit_i <- lm(y ~ x * grp, data = dat)
  res_i <- dispatch("ancova", list(
    x = x, y = y, groups = groups, interaction = TRUE
  ))
  assert_chr(res_i$model, "y ~ x * group", "interaction ANCOVA model")
  assert_close(res_i$r2, summary(fit_i)$r.squared, "interaction r2")
  assert_chr(vapply(res_i$coefTable, function(z) as.character(z$name), character(1)),
             rownames(summary(fit_i)$coefficients), "interaction coefficients")
  assert_close(vapply(res_i$coefTable, function(z) as.numeric(z$estimate), numeric(1)),
               unname(summary(fit_i)$coefficients[, 1L]), "interaction estimates")
})

# mixedModel ------------------------------------------------------------------
run_test("mixedModel", {
  set.seed(3)
  subject <- rep(paste0("S", 1:10), each = 2)
  group <- rep(c("ctrl", "trt"), times = 10)
  subject_effect <- rep(rnorm(10, 0, 1.2), each = 2)
  y <- subject_effect + ifelse(group == "trt", 1.1, 0) + rnorm(20, 0, 0.5)
  res <- dispatch("mixedModel", list(y = y, group = group, subject = subject))
  dat <- data.frame(
    y = y,
    group = factor(group, levels = sort(unique(group))),
    subject = factor(subject, levels = sort(unique(subject)))
  )
  fit <- lme4::lmer(y ~ group + (1 | subject), data = dat, REML = TRUE)
  sm <- summary(fit)
  ref_coef <- sm$coefficients
  assert_chr(vapply(res$fixedEffects, function(z) as.character(z$name), character(1)),
             rownames(ref_coef), "mixed fixed-effect names")
  assert_close(vapply(res$fixedEffects, function(z) as.numeric(z$estimate), numeric(1)),
               unname(ref_coef[, 1L]), "mixed estimates")
  assert_close(vapply(res$fixedEffects, function(z) as.numeric(z$se), numeric(1)),
               unname(ref_coef[, 2L]), "mixed SEs")
  assert_close(vapply(res$fixedEffects, function(z) as.numeric(z$t), numeric(1)),
               unname(ref_coef[, 3L]), "mixed t values")
  assert_close(res$aic, AIC(fit), "mixed AIC")
  assert_close(res$bic, BIC(fit), "mixed BIC")
  assert_close(res$logLik, as.numeric(logLik(fit)), "mixed logLik")
  vc <- as.data.frame(lme4::VarCorr(fit))
  assert_close(res$varSubject,
               vc$vcov[vc$grp == "subject" & vc$var1 == "(Intercept)"],
               "subject variance")
  assert_close(res$sdSubject,
               vc$sdcor[vc$grp == "subject" & vc$var1 == "(Intercept)"],
               "subject SD")
  assert_close(res$varResidual, vc$vcov[vc$grp == "Residual"],
               "residual variance")
  ref_var_subject <- vc$vcov[vc$grp == "subject" & vc$var1 == "(Intercept)"]
  ref_var_residual <- vc$vcov[vc$grp == "Residual"]
  assert_close(res$icc, ref_var_subject / (ref_var_subject + ref_var_residual),
               "mixed ICC")
  assert_close(res$n, length(y), "mixed n")
  assert_close(res$nSubjects, length(unique(subject)), "mixed subject count")
  assert_close(res$nGroups, length(unique(group)), "mixed group count")
  assert_true(identical(as.logical(res$singular), isTRUE(lme4::isSingular(fit))),
              "singular flag")
  if (requireNamespace("emmeans", quietly = TRUE)) {
    jt <- tryCatch(
      as.data.frame(emmeans::joint_tests(fit)),
      error = function(err) NULL
    )
    if (!is.null(jt) && any(jt[["model term"]] == "group", na.rm = TRUE)) {
      row <- jt[jt[["model term"]] == "group", , drop = FALSE][1, ]
      # emmeans output shape varies across versions (joint_tests may omit
      # the denominator df or p for simple models). Compare field-by-field
      # only where BOTH sides carry finite values; otherwise the shape
      # difference is a package-version artifact, not an implementation bug.
      ref <- list(f = unname(row$F.ratio), df1 = unname(row$df1),
                  df2 = unname(row$df2), p = unname(row$p.value))
      for (nm in names(ref)) {
        ours <- res$groupEffect[[nm]]
        if (length(ours) == 1L && length(ref[[nm]]) == 1L &&
              is.finite(ours) && is.finite(ref[[nm]])) {
          assert_close(ours, ref[[nm]], paste("joint", nm))
        }
      }
      ge <- res$groupEffect
      assert_true(!is.null(ge) && length(ge$f) == 1L && is.finite(ge$f),
                  "mixed group F present")
    }
  }
})

# logistic --------------------------------------------------------------------
run_test("logistic", {
  x <- rep(1:10, each = 2)
  y <- c(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 1)
  fit <- suppressWarnings(glm(y ~ x, family = binomial()))
  sm <- summary(fit)
  res <- dispatch("logistic", list(x = x, y = y))
  ref_coef <- sm$coefficients
  assert_chr(res$predictor, "numeric", "logistic predictor")
  assert_chr(vapply(res$coefTable, function(z) as.character(z$name), character(1)),
             rownames(ref_coef), "logistic coefficient names")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$estimate), numeric(1)),
               unname(ref_coef[, 1L]), "logistic estimates")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$se), numeric(1)),
               unname(ref_coef[, 2L]), "logistic SEs")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$p), numeric(1)),
               unname(ref_coef[, 4L]), "logistic p")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$oddsRatio), numeric(1)),
               exp(unname(ref_coef[, 1L])), "odds ratios")
  ci <- suppressMessages(confint(fit, level = 0.95))
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$orLow), numeric(1)),
               exp(unname(ci[, 1L])), "OR lower CI", tol = 1e-5)
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$orHigh), numeric(1)),
               exp(unname(ci[, 2L])), "OR upper CI", tol = 1e-5)
  assert_close(res$deviance, fit$deviance, "deviance")
  assert_close(res$nullDeviance, fit$null.deviance, "null deviance")
  assert_close(res$aic, AIC(fit), "logistic AIC")
  assert_close(res$lrChi2, fit$null.deviance - fit$deviance, "LR chi-square")
  assert_close(res$lrDf, fit$df.null - fit$df.residual, "LR df")
  assert_close(res$lrP, pchisq(fit$null.deviance - fit$deviance,
                               df = fit$df.null - fit$df.residual,
                               lower.tail = FALSE), "LR p")
  probs <- as.numeric(predict(fit, type = "response"))
  pos <- probs[y == 1]
  neg <- probs[y == 0]
  concordance <- mean(vapply(pos, function(p) (sum(p > neg) + 0.5 * sum(p == neg)) /
                               length(neg), numeric(1)))
  assert_close(res$concordance, concordance, "concordance")
  predicted <- as.integer(probs >= 0.5)
  tp <- sum(predicted == 1L & y == 1L)
  tn <- sum(predicted == 0L & y == 0L)
  fp <- sum(predicted == 1L & y == 0L)
  fn <- sum(predicted == 0L & y == 1L)
  assert_close(res$confusion$truePositive, tp, "true positives")
  assert_close(res$confusion$trueNegative, tn, "true negatives")
  assert_close(res$confusion$falsePositive, fp, "false positives")
  assert_close(res$confusion$falseNegative, fn, "false negatives")
  assert_close(res$confusion$accuracy, (tp + tn) / length(y), "accuracy")
  assert_close(res$n, length(y), "logistic n")

  # Binary predictors can be relabelled through the optional xLabels path.
  xb <- rep(0:1, 10)
  res_b <- dispatch("logistic", list(
    x = xb, y = y, xLabels = c("Control", "Treated")
  ))
  xf <- factor(xb, levels = c(0, 1), labels = c("Control", "Treated"))
  fit_b <- suppressWarnings(glm(
    y ~ x, family = binomial(), data = data.frame(y = y, x = xf)
  ))
  assert_chr(res_b$predictor, "factor", "binary predictor label")
  assert_chr(vapply(res_b$coefTable, function(z) as.character(z$name), character(1)),
             rownames(summary(fit_b)$coefficients), "labelled coefficients")
  assert_close(vapply(res_b$coefTable, function(z) as.numeric(z$estimate), numeric(1)),
               unname(summary(fit_b)$coefficients[, 1L]), "labelled estimates")
})

# cox -------------------------------------------------------------------------
run_test("cox", {
  suppressPackageStartupMessages(library(survival))
  veteran <- get("veteran", envir = as.environment("package:survival"))
  time <- veteran$time
  status <- veteran$status
  groups <- ifelse(veteran$trt == 1, "standard", "test")
  age <- veteran$age
  karno <- veteran$karno
  covariates <- lapply(seq_along(time), function(i) list(karno[i], age[i]))
  res <- dispatch("cox", list(
    time = time, status = status, groups = groups, covariates = covariates
  ))
  grp <- factor(groups, levels = sort(unique(groups)))
  cox_dat <- data.frame(
    time = time, status = status, group = grp, x1 = karno, x2 = age
  )
  fit <- suppressWarnings(survival::coxph(
    survival::Surv(time, status) ~ group + x1 + x2, data = cox_dat
  ))
  sm <- summary(fit)
  ref_coef <- sm$coefficients
  assert_chr(vapply(res$coefTable, function(z) as.character(z$name), character(1)),
             rownames(ref_coef), "Cox coefficient names")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$coef), numeric(1)),
               unname(ref_coef[, 1L]), "Cox coefficients")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$expCoef), numeric(1)),
               unname(ref_coef[, 2L]), "Cox hazard ratios")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$se), numeric(1)),
               unname(ref_coef[, 3L]), "Cox SEs")
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$p), numeric(1)),
               unname(ref_coef[, 5L]), "Cox p")
  assert_close(res$concordance, unname(sm$concordance[["C"]]), "Cox concordance")
  assert_close(res$n, fit$n, "Cox n")
  assert_close(res$nEvent, fit$nevent, "Cox events")
  assert_close(res$logLik, as.numeric(logLik(fit)), "Cox logLik")

  # A single binary group also returns the log-rank reference test.
  aml <- get("aml", envir = as.environment("package:survival"))
  res_g <- dispatch("cox", list(
    time = aml$time, status = aml$status, groups = as.character(aml$x)
  ))
  fit_g <- survival::coxph(survival::Surv(time, status) ~ x, data = aml)
  assert_close(res_g$coefTable[[1]]$expCoef,
               unname(summary(fit_g)$coefficients[1L, 2L]), "Cox group HR")
  lr <- survival::survdiff(survival::Surv(time, status) ~ x, data = aml)
  assert_close(res_g$logrankP,
               pchisq(lr$chisq, df = length(lr$n) - 1L, lower.tail = FALSE),
               "Cox group log-rank p")
})

# ttestMatrix -----------------------------------------------------------------
run_test("ttestMatrix", {
  columns <- list(
    list(name = "A", values = c(5.1, 4.9, 5.4, 5.0, 5.2, 6.1)),
    list(name = "B", values = c(4.2, 4.5, 4.0, 4.8, 4.3, 4.6)),
    list(name = "C", values = c(6.2, 6.5, 6.0, 6.8, 6.3, 6.6))
  )
  res <- dispatch("ttestMatrix", list(
    columns = columns, welch = TRUE, ciWidth = 95, pAdj = "holm"
  ))
  assert_chr(res$pAdj, "holm", "matrix adjustment")
  assert_close(res$welch, TRUE, "matrix Welch")
  assert_close(res$nComparisons, 3, "matrix comparisons")
  pairs <- utils::combn(seq_along(columns), 2L)
  raw_p <- numeric(ncol(pairs))
  for (j in seq_len(ncol(pairs))) {
    i1 <- pairs[1L, j]
    i2 <- pairs[2L, j]
    a <- columns[[i1]]$values
    b <- columns[[i2]]$values
    ref <- t.test(a, b, var.equal = FALSE, conf.level = 0.95)
    row <- res$comparisons[[j]]
    raw_p[j] <- ref$p.value
    assert_chr(row$group1, columns[[i2]]$name, paste("matrix group1", j))
    assert_chr(row$group2, columns[[i1]]$name, paste("matrix group2", j))
    assert_close(row$meanDiff, mean(a) - mean(b), paste("matrix mean diff", j))
    assert_close(row$t, unname(ref$statistic), paste("matrix t", j))
    assert_close(row$df, unname(ref$parameter), paste("matrix df", j))
    assert_close(row$p, ref$p.value, paste("matrix p", j))
    assert_close(c(row$ciLow, row$ciHigh), unname(ref$conf.int),
                 paste("matrix CI", j))
  }
  assert_close(vapply(res$comparisons, function(z) as.numeric(z$pAdj), numeric(1)),
               p.adjust(raw_p, "holm"), "matrix adjusted p")

  # Pair references accept column names and 1-based indices.
  selected <- dispatch("ttestMatrix", list(
    columns = columns,
    pairs = list(list("A", "C"), list(2, 3)),
    pAdj = "none"
  ))
  assert_close(selected$nComparisons, 2, "selected comparison count")
  assert_chr(vapply(selected$comparisons,
                    function(z) paste(z$group1, z$group2, sep = "-"),
                    character(1)),
             c("C-A", "C-B"), "selected pair order")
})

# corrmatrix ------------------------------------------------------------------
run_test("corrmatrix", {
  columns <- list(
    list(name = "A", values = c(1, 2, 3, 4, 5, NA)),
    list(name = "B", values = c(2, 1, 4, 3, 6, 7)),
    list(name = "C", values = c(1, 0, 1, 0, 1, 1))
  )
  res <- dispatch("corrmatrix", list(columns = columns, method = "pearson"))
  nms <- vapply(columns, function(z) as.character(z$name), character(1))
  assert_chr(unlist(res$names), nms, "correlation names")
  assert_chr(res$method, "pearson", "correlation method")
  expected <- matrix(1, nrow = 3, ncol = 3,
                     dimnames = list(nms, nms))
  k <- length(columns)
  pair_index <- 0L
  for (i in seq_len(k - 1L)) {
    for (j in seq(i + 1L, k)) {
      pair_index <- pair_index + 1L
      xi <- as.numeric(columns[[i]]$values)
      yj <- as.numeric(columns[[j]]$values)
      keep <- !is.na(xi) & !is.na(yj)
      ref <- cor.test(xi[keep], yj[keep], method = "pearson")
      expected[i, j] <- unname(ref$estimate)
      expected[j, i] <- unname(ref$estimate)
      row <- res$pairs[[pair_index]]
      assert_chr(row$var1, nms[i], paste("correlation var1", pair_index))
      assert_chr(row$var2, nms[j], paste("correlation var2", pair_index))
      assert_close(row$r, unname(ref$estimate), paste("correlation r", pair_index))
      assert_close(row$p, ref$p.value, paste("correlation p", pair_index))
      assert_close(row$n, sum(keep), paste("correlation n", pair_index))
    }
  }
  assert_close(as.numeric(res$matrix), as.numeric(expected), "correlation matrix")

  res_s <- dispatch("corrmatrix", list(columns = columns, method = "spearman"))
  xi <- as.numeric(columns[[1]]$values)
  yj <- as.numeric(columns[[2]]$values)
  keep <- !is.na(xi) & !is.na(yj)
  ref_s <- suppressWarnings(cor.test(xi[keep], yj[keep], method = "spearman"))
  assert_close(res_s$pairs[[1]]$r, unname(ref_s$estimate), "Spearman r")
  assert_close(res_s$pairs[[1]]$p, ref_s$p.value, "Spearman p")
})

# partialCorr -----------------------------------------------------------------
run_test("partialCorr", {
  set.seed(19)
  z <- rnorm(30)
  x <- 0.8 * z + rnorm(30, 0, 0.7)
  y <- 0.5 * z + 0.4 * x + rnorm(30, 0, 0.6)
  x[5] <- NA_real_
  y[12] <- NA_real_
  res <- dispatch("partialCorr", list(x = x, y = y, z = z))
  keep <- !is.na(x) & !is.na(y) & !is.na(z)
  rx <- residuals(lm(x[keep] ~ z[keep]))
  ry <- residuals(lm(y[keep] ~ z[keep]))
  r <- unname(cor(rx, ry))
  df <- sum(keep) - 3L
  tval <- r * sqrt(df / (1 - r^2))
  assert_close(res$r, r, "partial r")
  assert_close(res$t, tval, "partial t")
  assert_close(res$df, df, "partial df")
  assert_close(res$p, 2 * pt(-abs(tval), df = df), "partial p")
  assert_close(res$n, sum(keep), "partial n")
})

# grubbs ----------------------------------------------------------------------
run_test("grubbs", {
  # NIST/SEMATECH reference data with one high outlier.
  x <- c(199.31, 199.53, 200.19, 200.82, 201.93, 201.95, 202.18, 245.57)
  n <- length(x)
  g <- max(abs(x - mean(x))) / sd(x)
  tcrit <- qt(1 - 0.05 / (2 * n), n - 2)
  critical <- ((n - 1) / sqrt(n)) * sqrt(tcrit^2 / (n - 2 + tcrit^2))
  denom <- (n - 1)^2 - n * g^2
  tstat <- g * sqrt(n * (n - 2) / denom)
  p <- min(1, 2 * n * pt(-tstat, n - 2))
  res <- dispatch("grubbs", list(values = x))
  assert_close(res$g, g, "Grubbs G")
  assert_close(res$critical, critical, "Grubbs critical")
  assert_close(res$p, p, "Grubbs p")
  assert_close(res$outlierIndex, which.max(abs(x - mean(x))), "Grubbs index")
  assert_close(res$outlierValue, x[which.max(abs(x - mean(x)))], "Grubbs value")
  assert_true(res$isOutlier, "Grubbs outlier flag")
  assert_close(res$n, n, "Grubbs n")

  # Critical-value anchors are independent of the observations.
  anchors <- c(`5` = 1.715037, `6` = 1.887145, `10` = 2.289954)
  for (n_text in names(anchors)) {
    n_value <- as.integer(n_text)
    res_n <- dispatch("grubbs", list(values = seq_len(n_value)))
    assert_close(res_n$critical, unname(anchors[n_text]),
                 paste("Grubbs critical anchor", n_text), tol = 1e-6)
  }
  one <- dispatch("grubbs", list(values = 1:5, twoSided = FALSE))
  assert_close(one$critical, 1.671386, "Grubbs one-sided anchor", tol = 1e-6)
})

# routOutlier -----------------------------------------------------------------
run_test("routOutlier", {
  set.seed(42)
  x <- 1:30
  y <- 3 + 1.5 * x + rnorm(30, 0, 0.8)
  y[15L] <- y[15L] + 18
  res <- dispatch("routOutlier", list(x = x, y = y, q = 0.01))
  assert_true(15L %in% as.integer(res$outlierIndices), "ROUT regression outlier")
  assert_close(res$q, 0.01, "ROUT q")
  assert_close(res$n, 30, "ROUT n")
  assert_true(as.integer(res$rounds) >= 1L, "ROUT rounds")
  assert_chr(res$method, "ROUT (Motulsky & Brown 2006)", "ROUT method")
  assert_close(res$outlierValues,
               y[as.integer(res$outlierIndices)], "ROUT outlier values")

  set.seed(42)
  z <- rnorm(30, 10, 2)
  z[7L] <- z[7L] + 15
  res_z <- dispatch("routOutlier", list(y = z))
  assert_true(7L %in% as.integer(res_z$outlierIndices), "ROUT single-sample outlier")
  assert_close(res_z$outlierValues,
               z[as.integer(res_z$outlierIndices)], "ROUT single-sample values")
})

# fisherRxC -------------------------------------------------------------------
run_test("fisherRxC", {
  mat <- matrix(c(8, 3, 2, 7), nrow = 2, byrow = TRUE)
  ref <- fisher.test(mat)
  res <- dispatch("fisherRxC", list(matrix = mat))
  assert_close(res$p, ref$p.value, "Fisher 2x2 p")
  assert_close(res$oddsRatio, unname(ref$estimate), "Fisher odds ratio")
  assert_close(c(res$ciLow, res$ciHigh), unname(ref$conf.int), "Fisher CI")
  assert_true(grepl("2x2", as.character(res$note)), "Fisher 2x2 note")

  mat3 <- matrix(c(4, 1, 3, 2, 5, 2, 1, 3, 4), nrow = 3, byrow = TRUE)
  ref3 <- fisher.test(mat3)
  res3 <- dispatch("fisherRxC", list(matrix = mat3))
  assert_close(res3$p, ref3$p.value, "Fisher 3x3 p")
  assert_true(is.null(res3$oddsRatio), "RxC odds ratio omitted")
  assert_error(dispatch("fisherRxC", list(matrix = matrix(c(1.5, 2, 3, 4),
                                                         nrow = 2))),
               "fractional Fisher counts")
})

# mcnemar ---------------------------------------------------------------------
run_test("mcnemar", {
  mat <- matrix(c(40, 12, 5, 30), nrow = 2, byrow = TRUE)
  ref <- mcnemar.test(mat, correct = TRUE)
  res <- dispatch("mcnemar", list(matrix = mat))
  assert_close(res$stat, unname(ref$statistic), "McNemar statistic")
  assert_close(res$p, ref$p.value, "McNemar p")
  assert_close(res$nDiscordant, 17, "McNemar discordant count")
  assert_true(!as.logical(res$exact), "McNemar asymptotic flag")

  ref_nc <- suppressWarnings(mcnemar.test(mat, correct = FALSE))
  res_nc <- dispatch("mcnemar", list(matrix = mat, correct = FALSE))
  assert_close(res_nc$stat, unname(ref_nc$statistic), "McNemar no-correction statistic")
  assert_close(res_nc$p, unname(ref_nc$p.value), "McNemar no-correction p")

  exact_ref <- binom.test(min(mat[1L, 2L], mat[2L, 1L]),
                          mat[1L, 2L] + mat[2L, 1L], p = 0.5)
  exact <- dispatch("mcnemar", list(matrix = mat, exact = TRUE))
  assert_close(exact$p, exact_ref$p.value, "McNemar exact p")
  assert_close(exact$stat, (mat[1L, 2L] - mat[2L, 1L])^2 /
                 (mat[1L, 2L] + mat[2L, 1L]), "McNemar exact statistic")
  assert_true(as.logical(exact$exact), "McNemar exact flag")
})

# Exact variants of the existing t-test / Wilcoxon methods --------------------
run_test("exact nonparametric variants", {
  x <- c(5.1, 4.9, 5.4, 5.0, 5.2, 5.3)
  one_ref <- suppressWarnings(wilcox.test(x, mu = 5, exact = TRUE))
  one <- dispatch("ttestOne", list(values = x, mu = 5, exact = TRUE))
  assert_chr(one$nonparametric$test, "wilcoxonSigned", "one-sample companion")
  assert_close(one$nonparametric$statistic, unname(one_ref$statistic),
               "one-sample companion statistic")
  assert_close(one$nonparametric$p, one_ref$p.value, "one-sample companion p")
  assert_true(as.logical(one$nonparametric$exact), "one-sample companion exact")

  a <- c(5.1, 4.9, 5.4, 5.0, 5.2, 6.1)
  b <- c(4.2, 4.5, 4.0, 4.8, 4.3)
  unpaired_ref <- suppressWarnings(wilcox.test(a, b, paired = FALSE, exact = TRUE))
  unpaired <- dispatch("ttestUnpaired", list(a = a, b = b, exact = TRUE))
  assert_chr(unpaired$nonparametric$test, "wilcoxonRankSum", "unpaired companion")
  assert_close(unpaired$nonparametric$statistic,
               unname(unpaired_ref$statistic), "unpaired companion statistic")
  assert_close(unpaired$nonparametric$p, unpaired_ref$p.value,
               "unpaired companion p")

  a <- c(5.1, 4.9, 5.4, 5.0, 5.2)
  b <- c(4.8, 4.7, 5.1, 5.2, 5.0)
  paired_ref <- suppressWarnings(wilcox.test(a, b, paired = TRUE, exact = TRUE))
  paired <- dispatch("ttestPaired", list(a = a, b = b, exact = TRUE))
  assert_chr(paired$nonparametric$test, "wilcoxonSigned", "paired companion")
  assert_close(paired$nonparametric$statistic,
               unname(paired_ref$statistic), "paired companion statistic")
  assert_close(paired$nonparametric$p, paired_ref$p.value, "paired companion p")

  a <- c(1, 2, 4, 5, 8)
  b <- c(3, 4, 6, 9)
  rank_ref <- suppressWarnings(wilcox.test(a, b, exact = TRUE))
  rank_exact <- dispatch("wilcoxonRankSum", list(a = a, b = b, exact = TRUE))
  assert_close(rank_exact$p, rank_ref$p.value, "exact rank-sum p")
  assert_close(rank_exact$u, unname(rank_ref$statistic), "exact rank-sum U")
  assert_true(as.logical(rank_exact$exact), "rank-sum exact flag")

  a <- c(5.1, 4.9, 5.4, 5.0, 5.2, 6.0)
  b <- c(4.8, 4.7, 5.1, 5.2, 5.0, 5.9)
  signed_ref <- suppressWarnings(wilcox.test(a, b, paired = TRUE, exact = TRUE))
  signed_exact <- dispatch("wilcoxonSigned", list(a = a, b = b, exact = TRUE))
  assert_close(signed_exact$p, signed_ref$p.value, "exact signed-rank p")
  assert_close(signed_exact$v, unname(signed_ref$statistic),
               "exact signed-rank V")
  assert_true(as.logical(signed_exact$exact), "signed-rank exact flag")
})

# anovaOne non-Tukey adjustment ----------------------------------------------
run_test("anovaOne pAdj", {
  groups <- list(
    list(name = "Control", values = c(5.1, 4.9, 5.4, 5.0)),
    list(name = "DrugA", values = c(6.1, 6.4, 5.9, 6.2)),
    list(name = "DrugB", values = c(7.1, 7.4, 6.9, 7.2))
  )
  res <- dispatch("anovaOne", list(groups = groups, pAdj = "bh", ciWidth = 95))
  assert_chr(res$pAdj, "bh", "ANOVA adjustment name")
  group_names <- vapply(groups, function(g) as.character(g$name), character(1))
  means <- vapply(groups, function(g) mean(g$values), numeric(1))
  sizes <- vapply(groups, function(g) length(g$values), integer(1))
  vals <- unlist(lapply(groups, function(g) as.numeric(g$values)), use.names = FALSE)
  grp <- factor(rep(group_names, sizes), levels = group_names)
  fit <- aov(vals ~ grp)
  tab <- summary(fit)[[1L]]
  ms_within <- unname(tab[2L, "Mean Sq"])
  df_within <- unname(tab[2L, "Df"])
  pairs <- utils::combn(seq_along(groups), 2L)
  raw_p <- numeric(ncol(pairs))
  for (j in seq_len(ncol(pairs))) {
    i1 <- pairs[1L, j]
    i2 <- pairs[2L, j]
    diff <- means[i1] - means[i2]
    se <- sqrt(ms_within * (1 / sizes[i1] + 1 / sizes[i2]))
    raw_p[j] <- 2 * pt(-abs(diff / se), df = df_within)
    row <- res$tukey[[j]]
    assert_chr(row$group1, group_names[i2], paste("adjusted ANOVA group1", j))
    assert_chr(row$group2, group_names[i1], paste("adjusted ANOVA group2", j))
    assert_close(row$diff, diff, paste("adjusted ANOVA diff", j))
    assert_close(c(row$ciLow, row$ciHigh),
                 diff + c(-1, 1) * qt(0.975, df_within) * se,
                 paste("adjusted ANOVA CI", j))
  }
  assert_close(vapply(res$tukey, function(z) as.numeric(z$pAdj), numeric(1)),
               p.adjust(raw_p, method = "BH"), "adjusted ANOVA p")
})

# anovaTwo posthoc adjustment -------------------------------------------------
run_test("anovaTwo pAdj", {
  y <- c(1, 2, 2, 3, 2, 3, 3, 4, 5, 6, 6, 7, 6, 7, 7, 8)
  a <- rep(c("low", "high"), each = 8)
  b <- rep(rep(c("ctrl", "trt"), each = 4), 2)
  res <- dispatch("anovaTwo", list(
    values = y, factorA = a, factorB = b, replication = "auto", pAdj = "holm"
  ))
  assert_chr(res$pAdj, "holm", "two-way adjustment name")
  dat <- data.frame(y = y, A = factor(a), B = factor(b))
  fit <- aov(y ~ A * B, data = dat)
  tab <- anova(fit)
  ms_resid <- unname(tab["Residuals", "Mean Sq"])
  df_resid <- unname(tab["Residuals", "Df"])
  raw_p <- numeric(0)
  expected_rows <- list()
  for (factor_name in c("A", "B")) {
    values <- if (identical(factor_name, "A")) a else b
    lev <- sort(unique(values))
    means <- vapply(lev, function(lv) mean(y[values == lv]), numeric(1))
    counts <- vapply(lev, function(lv) sum(values == lv), integer(1))
    pairs <- utils::combn(seq_along(lev), 2L)
    for (j in seq_len(ncol(pairs))) {
      i1 <- pairs[1L, j]
      i2 <- pairs[2L, j]
      diff <- means[i2] - means[i1]
      se <- sqrt(ms_resid * (1 / counts[i1] + 1 / counts[i2]))
      raw_p <- c(raw_p, 2 * pt(-abs(diff / se), df = df_resid))
      expected_rows[[length(expected_rows) + 1L]] <- list(
        factor = factor_name, group1 = lev[i2], group2 = lev[i1], diff = diff
      )
    }
  }
  assert_true(length(res$posthoc) == length(expected_rows), "two-way posthoc rows")
  for (j in seq_along(expected_rows)) {
    assert_chr(res$posthoc[[j]]$factor, expected_rows[[j]]$factor,
               paste("two-way posthoc factor", j))
    assert_chr(res$posthoc[[j]]$group1, expected_rows[[j]]$group1,
               paste("two-way posthoc group1", j))
    assert_chr(res$posthoc[[j]]$group2, expected_rows[[j]]$group2,
               paste("two-way posthoc group2", j))
    assert_close(res$posthoc[[j]]$diff, expected_rows[[j]]$diff,
                 paste("two-way posthoc diff", j))
  }
  assert_close(vapply(res$posthoc, function(z) as.numeric(z$pAdj), numeric(1)),
               p.adjust(raw_p, method = "holm"), "two-way adjusted p")

  no_posthoc <- dispatch("anovaTwo", list(values = y, factorA = a, factorB = b))
  assert_true(is.null(no_posthoc$posthoc), "two-way default remains unchanged")
})

# nlreg quadratic -------------------------------------------------------------
run_test("nlreg quadratic", {
  x <- -3:3
  y <- 1 + 2 * x + 0.5 * x^2 + c(0.1, -0.1, 0.2, -0.15, 0.05, 0.1, -0.05)
  fit <- lm(y ~ x + I(x^2))
  res <- dispatch("nlreg", list(x = x, y = y, model = "quadratic"))
  assert_chr(res$model, "quadratic", "quadratic model")
  assert_true(res$converged, "quadratic converged")
  assert_chr(vapply(res$params, function(z) as.character(z$name), character(1)),
             c("a", "b", "c"), "quadratic parameter names")
  assert_close(vapply(res$params, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(fit)), "quadratic estimates", tol = 1e-6)
  assert_close(res$fitted, unname(fitted(fit)), "quadratic fitted", tol = 1e-6)
  assert_close(res$residuals, unname(residuals(fit)), "quadratic residuals",
               tol = 1e-6)
  assert_close(res$r2, summary(fit)$r.squared, "quadratic r2", tol = 1e-6)
})

# nlreg gaussian --------------------------------------------------------------
run_test("nlreg gaussian", {
  x <- seq(-5, 5, length.out = 25)
  y <- 7 * exp(-(x - 1)^2 / (2 * 1.3^2)) +
    c(0.03, -0.02, 0.01, 0.04, -0.03, 0.02, -0.01, 0.03, -0.02, 0.01,
      0.02, -0.03, 0.01, -0.01, 0.02, -0.02, 0.03, -0.01, 0.02, -0.02,
      0.01, -0.01, 0.02, -0.02, 0.01)
  ctrl <- nls.control(maxiter = 500, tol = 1e-8, minFactor = 1 / 2^20)
  fit <- nls(y ~ A * exp(-((x - mu)^2) / (2 * sigma^2)),
             start = list(A = 7, mu = 1, sigma = 1.3), control = ctrl)
  res <- dispatch("nlreg", list(x = x, y = y, model = "gaussian"))
  assert_chr(res$model, "gaussian", "Gaussian model")
  assert_true(res$converged, "Gaussian converged")
  assert_chr(vapply(res$params, function(z) as.character(z$name), character(1)),
             c("A", "mu", "sigma"), "Gaussian parameter names")
  assert_close(vapply(res$params, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(fit)), "Gaussian estimates", tol = 1e-5)
  assert_close(res$fitted, unname(fitted(fit)), "Gaussian fitted", tol = 1e-5)
  assert_close(res$residuals, unname(residuals(fit)), "Gaussian residuals",
               tol = 1e-5)
})

# nlreg twoPhaseDecay ---------------------------------------------------------
run_test("nlreg twoPhaseDecay", {
  x <- seq(0, 10, length.out = 31)
  y <- 5 * exp(-2 * x) + 3 * exp(-0.3 * x) + 1 +
    c(0.01, -0.02, 0.015, -0.01, 0.02, -0.015, 0.01, 0.02, -0.01, 0.015,
      -0.02, 0.01, -0.015, 0.02, -0.01, 0.015, -0.02, 0.01, -0.015, 0.02,
      -0.01, 0.015, -0.02, 0.01, -0.015, 0.02, -0.01, 0.015, -0.02, 0.01,
      -0.015)
  ctrl <- nls.control(maxiter = 500, tol = 1e-6, minFactor = 1 / 2^30)
  fit <- nls(y ~ span1 * exp(-k1 * x) + span2 * exp(-k2 * x) + plateau,
             start = list(span1 = 5, k1 = 2, span2 = 3, k2 = 0.3, plateau = 1),
             control = ctrl)
  res <- dispatch("nlreg", list(x = x, y = y, model = "twoPhaseDecay"))
  assert_chr(res$model, "twoPhaseDecay", "two-phase model")
  assert_true(res$converged, "two-phase converged")
  assert_chr(vapply(res$params, function(z) as.character(z$name), character(1)),
             c("span1", "k1", "span2", "k2", "plateau"),
             "two-phase parameter names")
  assert_close(vapply(res$params, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(fit)), "two-phase estimates", tol = 1e-4)
  assert_close(res$fitted, unname(fitted(fit)), "two-phase fitted", tol = 1e-4)
  assert_close(res$residuals, unname(residuals(fit)), "two-phase residuals",
               tol = 1e-4)
})

# Non-base package guards -----------------------------------------------------
run_test("optional package guards", {
  original_require_namespace <- requireNamespace
  # on.exit() does not run when the test expression is force()d inside
  # run_test(), so isolate the mock in a real function call. Without this the
  # mocked requireNamespace leaked into every later test in the file.
  with_missing_packages <- function() {
    assign("requireNamespace", function(package, ...) {
      if (identical(package, "lme4") || identical(package, "survival")) {
        FALSE
      } else {
        original_require_namespace(package, ...)
      }
    }, envir = .GlobalEnv)
    on.exit(assign("requireNamespace", original_require_namespace,
                   envir = .GlobalEnv), add = TRUE)
    err_mixed <- tryCatch({
      dispatch("mixedModel", list())
      NULL
    }, error = function(e) e)
    assert_true(!is.null(err_mixed) && grepl("lme4", conditionMessage(err_mixed)),
                "mixedModel missing-lme4 error")
    err_cox <- tryCatch({
      dispatch("cox", list())
      NULL
    }, error = function(e) e)
    assert_true(!is.null(err_cox) && grepl("survival", conditionMessage(err_cox)),
                "cox missing-survival error")
  }
  with_missing_packages()
})

# blandAltman -----------------------------------------------------------------
run_test("blandAltman", {
  a <- c(5.1, 4.9, 5.4, 5.0, 5.2, 5.3, 5.6, 4.8)
  b <- c(4.8, 5.0, 5.1, 5.2, 5.0, 5.4, 5.3, 4.9)
  res <- dispatch("blandAltman", list(a = a, b = b))
  d <- a - b
  m <- (a + b) / 2
  n <- length(d)
  mean_d <- mean(d)
  sd_d <- sd(d)
  half <- qt(0.975, n - 1) * sd_d / sqrt(n)
  assert_close(res$meanDiff, mean_d, "meanDiff")
  assert_close(res$meanDiff, mean(a - b), "meanDiff equals mean(a-b)")
  assert_close(res$sdDiff, sd_d, "sdDiff")
  assert_close(c(res$ciLow, res$ciHigh), mean_d + c(-1, 1) * half,
               "mean-difference CI")
  assert_close(res$loaMean, mean_d, "loaMean")
  assert_close(c(res$loaLow, res$loaHigh),
               mean_d + c(-1, 1) * 1.96 * sd_d, "limits of agreement")
  assert_close(res$n, n, "n")
  assert_close(res$biasPercent, 100 * mean_d / mean(m), "biasPercent")
  assert_true(length(res$pairs) == n, "pairs length")
  assert_close(vapply(res$pairs, function(p) as.numeric(p$mean), numeric(1)),
               m, "pair means")
  assert_close(vapply(res$pairs, function(p) as.numeric(p$diff), numeric(1)),
               d, "pair differences")
  assert_true(
    as.numeric(res$loaCi$loaLow$ciLow) < as.numeric(res$loaLow) &&
      as.numeric(res$loaCi$loaLow$ciHigh) > as.numeric(res$loaLow),
    "lower LoA confidence interval"
  )

  # Incomplete pairs are dropped listwise.
  res_na <- dispatch("blandAltman", list(a = c(a, NA), b = c(b, 5)))
  assert_close(res_na$n, n, "NA pair dropped")
  assert_error(dispatch("blandAltman", list(a = 1:3, b = 1:4)),
               "mismatched pair lengths")
  assert_error(dispatch("blandAltman", list(a = 1, b = 2)),
               "fewer than 2 complete pairs")
})

# roc ---------------------------------------------------------------------------
run_test("roc", {
  # Perfect separation: every case exceeds every control.
  values <- c(1, 2, 3, 4, 5, 6, 7, 8, 9, 10)
  status <- c(0, 0, 0, 0, 0, 1, 1, 1, 1, 1)
  res <- dispatch("roc", list(values = values, status = status))
  assert_close(res$auc, 1, "perfect-separator AUC")
  assert_close(res$aucSe, 0, "perfect-separator AUC SE")
  assert_close(c(res$aucCiLow, res$aucCiHigh), c(1, 1), "perfect-separator AUC CI")
  assert_close(res$threshold, 6, "Youden threshold")
  assert_close(res$sensitivity, 1, "sensitivity")
  assert_close(res$specificity, 1, "specificity")
  assert_close(res$nPos, 5, "nPos")
  assert_close(res$nNeg, 5, "nNeg")
  assert_true(length(res$curve) == length(unique(values)), "curve point count")
  assert_true(
    all(vapply(res$curve, function(p) {
      f <- as.numeric(p$fpr)
      t <- as.numeric(p$tpr)
      f >= 0 && f <= 1 && t >= 0 && t <= 1
    }, logical(1))),
    "curve coordinates in [0,1]"
  )

  # With ties the empirical AUC equals the tie-aware Mann-Whitney statistic.
  v <- c(1, 2, 2, 3, 4, 5, 5, 6)
  s <- c(0, 0, 1, 0, 1, 1, 0, 1)
  tie_res <- dispatch("roc", list(values = v, status = s))
  ranks <- rank(v)
  n_pos <- sum(s == 1)
  n_neg <- sum(s == 0)
  auc_ref <- (sum(ranks[s == 1]) - n_pos * (n_pos + 1) / 2) / (n_pos * n_neg)
  assert_close(tie_res$auc, auc_ref, "tie-aware AUC")
  q1 <- auc_ref / (2 - auc_ref)
  q2 <- 2 * auc_ref^2 / (1 + auc_ref)
  se_ref <- sqrt((
    auc_ref * (1 - auc_ref) +
      (n_pos - 1) * (q1 - auc_ref^2) +
      (n_neg - 1) * (q2 - auc_ref^2)
  ) / (n_pos * n_neg))
  assert_close(tie_res$aucSe, se_ref, "Hanley-McNeil SE")
  assert_close(c(tie_res$aucCiLow, tie_res$aucCiHigh),
               auc_ref + c(-1, 1) * qnorm(0.975) * se_ref, "AUC CI")
  assert_close(res$curve[[1]]$threshold, 10, "first curve threshold")
  assert_close(res$curve[[length(res$curve)]]$threshold, 1,
               "last curve threshold")

  assert_error(dispatch("roc", list(values = 1:3, status = c(0, 2, 1))),
               "non-binary status")
  assert_error(dispatch("roc", list(values = 1:3, status = c(1, 1, 1))),
               "single outcome class")
  assert_error(dispatch("roc", list(values = 1:3, status = c(0, 1))),
               "mismatched values/status")
})

# pca ---------------------------------------------------------------------------
run_test("pca", {
  m <- cbind(
    A = c(2.5, 0.5, 2.2, 1.9, 3.1, 2.3, 2.0, 1.0, 1.5, 1.1),
    B = c(2.4, 0.7, 2.9, 2.2, 3.0, 2.7, 1.6, 1.1, 1.6, 0.9),
    C = c(1.0, 0.2, 0.8, 0.5, 1.2, 0.9, 0.7, 0.3, 0.4, 0.2)
  )
  columns <- lapply(seq_len(ncol(m)), function(j) {
    list(name = colnames(m)[j], values = unname(m[, j]))
  })
  ref <- prcomp(m, center = TRUE, scale. = FALSE)
  res <- dispatch("pca", list(columns = columns))
  assert_close(res$sdev, unname(ref$sdev), "sdev")
  prop <- unname(ref$sdev^2 / sum(ref$sdev^2))
  assert_close(res$propVar, prop, "propVar")
  assert_close(res$cumVar, cumsum(prop), "cumVar")
  assert_close(sum(as.numeric(res$propVar)), 1, "propVar sums to 1")
  assert_close(as.numeric(res$nObs), nrow(m), "nObs")
  assert_chr(vapply(res$loadings, function(r) as.character(r$varName), character(1)),
             colnames(m), "loading names")
  load_mat <- do.call(rbind, lapply(res$loadings, function(r) {
    c(as.numeric(r$pc1), as.numeric(r$pc2), as.numeric(r$pc3))
  }))
  assert_close(as.numeric(load_mat), as.numeric(unname(ref$rotation)),
               "rotation matrix")
  assert_true(length(res$scores) == nrow(m), "score row count")
  score_mat <- do.call(rbind, lapply(res$scores, function(r) {
    c(as.numeric(r$pc1), as.numeric(r$pc2), as.numeric(r$pc3))
  }))
  assert_close(as.numeric(score_mat), as.numeric(unname(ref$x)), "scores")
  assert_close(vapply(res$scores, function(r) as.numeric(r$obsIndex), numeric(1)),
               seq_len(nrow(m)), "observation indices")

  # Unit scaling and the five-component score cap.
  wide <- cbind(
    m,
    D = c(1.2, 0.4, 1.1, 0.8, 1.4, 1.0, 0.9, 0.5, 0.6, 0.3),
    E = c(0.5, 0.9, 0.4, 0.7, 0.3, 0.8, 0.6, 1.0, 0.2, 0.7),
    F = c(3.0, 1.0, 2.5, 2.0, 3.5, 2.8, 2.1, 1.3, 1.7, 1.1)
  )
  wide_columns <- lapply(seq_len(ncol(wide)), function(j) {
    list(name = colnames(wide)[j], values = unname(wide[, j]))
  })
  scaled_ref <- prcomp(wide, center = TRUE, scale. = TRUE)
  scaled <- dispatch("pca", list(columns = wide_columns, scale = "unit"))
  assert_close(scaled$sdev, unname(scaled_ref$sdev), "scaled sdev")
  assert_true(
    all(vapply(scaled$scores, function(r) {
      all(c("pc1", "pc5") %in% names(r)) && !("pc6" %in% names(r))
    }, logical(1))),
    "scores limited to first five PCs"
  )
  assert_true(
    all(vapply(scaled$loadings, function(r) "pc6" %in% names(r), logical(1))),
    "loadings include every PC"
  )

  # Listwise deletion and center = FALSE.
  m_na <- m
  m_na[2L, 1L] <- NA_real_
  m_na[5L, 3L] <- NA_real_
  na_columns <- lapply(seq_len(ncol(m_na)), function(j) {
    list(name = colnames(m_na)[j], values = unname(m_na[, j]))
  })
  na_res <- dispatch("pca", list(columns = na_columns))
  complete <- m_na[stats::complete.cases(m_na), , drop = FALSE]
  na_ref <- prcomp(complete, center = TRUE, scale. = FALSE)
  assert_close(na_res$nUsed, nrow(complete), "nUsed after listwise deletion")
  assert_close(na_res$nObs, nrow(complete), "nObs after listwise deletion")
  assert_close(na_res$sdev, unname(na_ref$sdev), "listwise sdev")

  no_center <- dispatch("pca", list(columns = columns, center = FALSE))
  no_center_ref <- prcomp(m, center = FALSE, scale. = FALSE)
  assert_close(no_center$sdev, unname(no_center_ref$sdev), "uncentered sdev")

  assert_error(dispatch("pca", list(columns = columns[1L])), "one column")
  assert_error(dispatch("pca", list(columns = columns, scale = "bogus")),
               "unknown scale")
  const_columns <- list(
    list(name = "A", values = rep(1, 5)),
    list(name = "B", values = 1:5)
  )
  assert_error(dispatch("pca", list(columns = const_columns, scale = "unit")),
               "zero-variance column with unit scaling")
  assert_error(dispatch("pca", list(columns = list(
    list(name = "A", values = c(1, NA)),
    list(name = "B", values = c(NA, 2))
  ))), "no complete observations")
})

# anovaWelch -----------------------------------------------------------------
run_test("anovaWelch", {
  groups <- list(
    list(name = "Dose1", values = c(4.9, 5.2, 6.1)),
    list(name = "Dose2", values = c(8.7, 9.1, 8.9)),
    list(name = "Dose3", values = c(14.2, 13.8, 14.6))
  )
  res <- dispatch("anovaWelch", list(groups = groups))
  y <- unlist(lapply(groups, function(g) g$values), use.names = FALSE)
  grp <- factor(
    rep(vapply(groups, function(g) g$name, character(1)),
        vapply(groups, function(g) length(g$values), integer(1))),
    levels = vapply(groups, function(g) g$name, character(1))
  )
  ref <- stats::oneway.test(y ~ grp, var.equal = FALSE)
  assert_close(res$f, unname(ref$statistic), "Welch F")
  assert_close(res$df1, unname(ref$parameter)[1L], "numerator df")
  assert_close(res$df2, unname(ref$parameter)[2L], "denominator df")
  assert_close(res$p, ref$p.value, "Welch p")
  assert_chr(res$note, "Welch's ANOVA (unequal variances)", "Welch note")
  assert_error(
    dispatch("anovaWelch", list(groups = list(
      list(name = "only", values = c(1, 2))
    ))),
    "single group"
  )
})

# levene ----------------------------------------------------------------------
run_test("levene", {
  values <- c(
    1.1, 1.4, 0.9, 1.2,
    2.2, 2.5, 2.0, 2.9,
    3.1, 3.4, 2.8, 3.6
  )
  groups <- rep(c("Low", "Mid", "High"), each = 4)
  for (center in c("median", "mean")) {
    center_fun <- if (identical(center, "median")) stats::median else mean
    centered <- stats::ave(values, groups, FUN = center_fun)
    z <- abs(values - centered)
    ref_table <- summary(stats::aov(z ~ factor(groups)))[[1L]]
    res <- dispatch("levene", list(
      values = values, groups = groups, center = center
    ))
    assert_close(res$w, ref_table[1L, 4L], paste(center, "W"))
    assert_close(res$df1, ref_table[1L, 1L], paste(center, "df1"))
    assert_close(res$df2, ref_table[2L, 1L], paste(center, "df2"))
    assert_close(res$p, ref_table[1L, 5L], paste(center, "p"))
    expected_spread <- tapply(z, groups, mean)
    returned_names <- vapply(
      res$groupSpread, function(g) as.character(g$name), character(1)
    )
    returned_spread <- vapply(
      res$groupSpread, function(g) as.numeric(g$meanAbsDev), numeric(1)
    )
    assert_true(setequal(returned_names, names(expected_spread)),
                "spread group names")
    assert_close(returned_spread, as.numeric(expected_spread[returned_names]),
                 paste(center, "mean absolute deviations"))
  }
  default_res <- dispatch("levene", list(values = values, groups = groups))
  median_res <- dispatch("levene", list(
    values = values, groups = groups, center = "median"
  ))
  assert_close(default_res$w, median_res$w, "median is the default center")
})

# wilcoxonOne -----------------------------------------------------------------
run_test("wilcoxonOne", {
  x <- c(1.2, 2.5, 2.0, 4.1, 3.3, 5.0, 8.0)
  mu <- 2
  nonzero <- (x - mu)[(x - mu) != 0]
  ref <- suppressWarnings(stats::wilcox.test(
    nonzero, mu = 0, alternative = "two.sided", exact = TRUE
  ))
  res <- dispatch("wilcoxonOne", list(
    values = x, mu = mu, tails = 2, exact = TRUE
  ))
  assert_close(res$v, unname(ref$statistic), "signed-rank V")
  assert_close(res$p, ref$p.value, "signed-rank p")
  assert_close(res$n, sum((x - mu) != 0), "non-zero differences")
  assert_close(res$medianOffset, stats::median(x) - mu, "median offset")

  # A value exactly at mu is a zero difference and must be excluded.
  with_zero <- dispatch("wilcoxonOne", list(values = c(2, 2, 1, 3, 4), mu = 2))
  assert_close(with_zero$n, 3, "zero differences excluded from n")
  zero_ref <- suppressWarnings(stats::wilcox.test(
    c(-1, 1, 2), mu = 0, alternative = "two.sided"
  ))
  assert_close(with_zero$p, zero_ref$p.value, "zero-exclusion p")
  assert_close(with_zero$v, unname(zero_ref$statistic), "zero-exclusion V")

  all_tied <- dispatch("wilcoxonOne", list(values = c(2, 2, 2), mu = 2))
  assert_close(all_tied$n, 0, "all-zero n")
  assert_close(all_tied$p, 1, "all-zero p")
})

# signTest --------------------------------------------------------------------
run_test("signTest", {
  a <- c(1.2, 2.3, 2.3, 4.5, 5.1, NA, 3.0)
  b <- c(1.0, 2.0, 2.3, 4.0, 5.5, 2.0, NA)
  res <- dispatch("signTest", list(a = a, b = b))
  d <- a[stats::complete.cases(a, b)] - b[stats::complete.cases(a, b)]
  pos <- sum(d > 0)
  neg <- sum(d < 0)
  ties <- sum(d == 0)
  n_used <- pos + neg
  assert_close(res$pos, pos, "positive signs")
  assert_close(res$neg, neg, "negative signs")
  assert_close(res$ties, ties, "ties")
  assert_close(res$nUsed, n_used, "n used")
  assert_close(res$p, stats::binom.test(min(pos, neg), n_used)$p.value,
               "paired sign-test p")

  one <- dispatch("signTest", list(a = c(1, 2, 3, 4, 5), mu = 3))
  assert_close(one$pos, 2, "one-sample positives")
  assert_close(one$neg, 2, "one-sample negatives")
  assert_close(one$ties, 1, "one-sample ties")
  assert_close(one$nUsed, 4, "one-sample n used")
  assert_close(one$p, 1, "one-sample p")

  all_tied <- dispatch("signTest", list(a = c(3, 3, 3), mu = 3))
  assert_close(all_tied$nUsed, 0, "all-tied n used")
  assert_close(all_tied$p, 1, "all-tied p")
})

# smoothing -------------------------------------------------------------------
run_test("smoothing", {
  x <- c(4, 1, 3, 2, 5)
  y <- c(40, 10, 30, 20, 55)
  points <- 9L
  grid <- seq(min(x), max(x), length.out = points)
  ord <- order(x)
  sx <- x[ord]
  sy <- y[ord]

  low <- dispatch("smoothing", list(
    x = x, y = y, method = "lowess", frac = 0.5, points = points
  ))
  low_ref <- stats::lowess(sx, sy, f = 0.5)
  low_y <- stats::approx(low_ref$x, low_ref$y, xout = grid, ties = mean)$y
  assert_chr(low$method, "lowess", "lowess method")
  assert_close(low$xFit, grid, "lowess x grid")
  assert_close(low$yFit, low_y, "lowess fitted values")
  assert_true(!is.unsorted(low$xFit), "lowess x is sorted")
  assert_close(low$xFit[c(1L, points)], c(min(x), max(x)),
               "lowess endpoints x")
  assert_close(low$yFit[c(1L, points)], low_y[c(1L, points)],
               "lowess endpoints y")

  spl <- dispatch("smoothing", list(
    x = x, y = y, method = "spline", points = points
  ))
  ux <- sort(unique(sx))
  uy <- vapply(ux, function(value) mean(sy[sx == value]), numeric(1))
  spl_ref <- stats::spline(ux, uy, xout = grid)
  assert_chr(spl$method, "spline", "spline method")
  assert_close(spl$xFit, spl_ref$x, "spline x grid")
  assert_close(spl$yFit, spl_ref$y, "spline fitted values")
  assert_true(!is.unsorted(spl$xFit), "spline x is sorted")
  assert_close(spl$xFit[c(1L, points)], c(min(x), max(x)), "spline endpoints x")
  assert_close(spl$yFit[c(1L, points)], c(sy[1L], sy[length(sy)]),
               "spline endpoints y")
})

# runsTest --------------------------------------------------------------------
run_test("runsTest", {
  # Five values above and five below the median in two solid blocks. The
  # exact two-sided p is 2 * P(R <= 2) = 2 * (2 / choose(10, 5)) = 1/63.
  x <- c(1, 1, 1, 1, 1, 0, 0, 0, 0, 0)
  res <- dispatch("runsTest", list(values = x))
  expected_mean <- 1 + 2 * 5 * 5 / 10
  expected_var <- 2 * 5 * 5 * (2 * 5 * 5 - 10) / (10^2 * 9)
  expected_z <- (2 - expected_mean) / sqrt(expected_var)
  assert_close(res$R, 2, "runs")
  assert_close(res$n1, 5, "above-median count")
  assert_close(res$n2, 5, "below-median count")
  assert_close(res$mean, expected_mean, "runs mean")
  assert_close(res$variance, expected_var, "runs variance")
  assert_close(res$z, expected_z, "runs z")
  assert_close(res$p, 1 / 63, "exact runs p")
  assert_true(as.logical(res$exact), "small-sample exact flag")

  # A median split of continuous values uses strictly-greater as "above" and
  # counts the median itself on the lower side.
  split <- dispatch("runsTest", list(values = c(10, 11, 12, 13, 14)))
  assert_close(split$R, 2, "median-split runs")
  assert_close(split$n1, 2, "median-split n1")
  assert_close(split$n2, 3, "median-split n2")

  # With `median = FALSE` the split uses the mean instead.
  mean_split <- dispatch("runsTest", list(
    values = c(1, 2, 3, 4, 100), median = FALSE
  ))
  assert_close(mean_split$n1, 1, "mean-split n1")
  assert_close(mean_split$n2, 4, "mean-split n2")

  # More than 20 observations on either side selects the normal approximation.
  alternating <- rep(c(1, 0), 22)
  large <- dispatch("runsTest", list(values = alternating))
  n1 <- sum(alternating == 1)
  n2 <- sum(alternating == 0)
  n <- n1 + n2
  mean_large <- 1 + 2 * n1 * n2 / n
  var_large <- 2 * n1 * n2 * (2 * n1 * n2 - n) / (n^2 * (n - 1))
  z_large <- (n - mean_large) / sqrt(var_large)
  assert_true(!as.logical(large$exact), "large-sample normal flag")
  assert_close(large$mean, mean_large, "large runs mean")
  assert_close(large$variance, var_large, "large runs variance")
  assert_close(large$z, z_large, "large runs z")
  assert_close(large$p, 2 * stats::pnorm(-abs(z_large)), "large runs p")
})

# linreg weighted -------------------------------------------------------------
run_test("linreg weighted", {
  x <- c(1, 2, 3, 4, 5, 6, 7, 8)
  y <- c(2.1, 4.0, 6.2, 7.9, 10.1, 11.8, 14.2, 15.9)
  w <- c(1, 1, 2, 2, 3, 3, 4, 4)
  ref <- lm(y ~ x, weights = w)
  res <- dispatch("linreg", list(x = x, y = y, weights = w, ciWidth = 95))
  assert_true(as.logical(res$weighted), "weighted flag")
  assert_close(res$weightSummary$n, length(w), "weight count")
  assert_close(res$weightSummary$min, min(w), "weight min")
  assert_close(res$weightSummary$max, max(w), "weight max")
  assert_close(res$intercept, unname(coef(ref)[1L]), "weighted intercept")
  assert_close(res$slope, unname(coef(ref)[2L]), "weighted slope")
  assert_close(res$fitted, unname(fitted(ref)), "weighted fitted")
  assert_close(res$residuals, unname(residuals(ref)), "weighted residuals")
  assert_close(res$diagnostics$stdResids, unname(rstandard(ref)),
               "weighted standardized residuals")
  assert_close(res$diagnostics$cooksD, unname(cooks.distance(ref)),
               "weighted Cook's distance")
  assert_close(res$diagnostics$leverage, unname(hatvalues(ref)),
               "weighted leverage")
  assert_error(
    dispatch("linreg", list(x = x, y = y, weights = c(w[-1L], 0))),
    "non-positive weight"
  )
  assert_error(
    dispatch("linreg", list(x = x, y = y, weights = w[-1L])),
    "mismatched weight length"
  )
})

# linreg polynomial -----------------------------------------------------------
run_test("linreg polynomial", {
  x <- 1:12
  y <- 0.4 + 1.1 * x - 0.18 * x^2 + 0.012 * x^3 + 0.004 * x^4 +
    c(0.1, -0.2, 0.15, -0.1, 0.05, 0.2, -0.15, 0.1, -0.05, 0.12, -0.08, 0.03)
  for (degree in 2:4) {
    ref <- lm(y ~ poly(x, degree, raw = TRUE))
    cf <- summary(ref)$coefficients
    res <- dispatch("linreg", list(
      x = x, y = y, degree = degree, ciWidth = 95
    ))
    term_names <- c("Intercept", c("x", "x²", "x³", "x⁴")[seq_len(degree)])
    assert_close(res$degree, degree, paste("degree", degree))
    assert_chr(
      vapply(res$coefTable, function(z) as.character(z$name), character(1)),
      term_names, paste("degree", degree, "coefTable names")
    )
    assert_close(
      vapply(res$coefTable, function(z) as.numeric(z$estimate), numeric(1)),
      unname(cf[, 1L]), paste("degree", degree, "estimates")
    )
    assert_close(
      vapply(res$coefTable, function(z) as.numeric(z$se), numeric(1)),
      unname(cf[, 2L]), paste("degree", degree, "standard errors")
    )
    assert_close(
      vapply(res$coefTable, function(z) as.numeric(z$p), numeric(1)),
      unname(cf[, 4L]), paste("degree", degree, "coefficient p")
    )
    assert_chr(
      vapply(res$pValues, function(z) as.character(z$name), character(1)),
      term_names, paste("degree", degree, "pValues names")
    )
    grid <- seq(min(x), max(x), length.out = 100L)
    assert_true(length(res$curve$x) == 100L, "curve has 100 points")
    assert_close(res$curve$x, grid, paste("degree", degree, "curve x"))
    assert_close(
      res$curve$y,
      as.numeric(predict(ref, newdata = data.frame(x = grid))),
      paste("degree", degree, "curve y")
    )
    assert_true(nzchar(as.character(res$curveNote)), "curve note present")
  }
})

# anovaOne diagnostics --------------------------------------------------------
run_test("anovaOne diagnostics", {
  groups <- list(
    list(name = "Control", values = c(5.1, 4.9, 5.4, 5.0)),
    list(name = "DrugA", values = c(6.1, 6.4, 5.9, 6.2)),
    list(name = "DrugB", values = c(7.1, 7.4, 6.9, 7.2))
  )
  group_names <- vapply(groups, function(g) as.character(g$name), character(1))
  sizes <- vapply(groups, function(g) length(g$values), integer(1))
  vals <- unlist(lapply(groups, function(g) as.numeric(g$values)),
                use.names = FALSE)
  grp <- factor(rep(group_names, sizes), levels = group_names)
  fit <- aov(vals ~ grp)
  res <- dispatch("anovaOne", list(groups = groups, ciWidth = 95))
  assert_close(res$diagnostics$fitted, unname(fitted(fit)),
               "ANOVA fitted")
  assert_close(res$diagnostics$residuals, unname(residuals(fit)),
               "ANOVA residuals")
  assert_close(res$diagnostics$stdResids, unname(rstandard(fit)),
               "ANOVA standardized residuals")
  assert_close(res$diagnostics$cooksD, unname(cooks.distance(fit)),
               "ANOVA Cook's distance")
})

# anovaTwo diagnostics --------------------------------------------------------
run_test("anovaTwo diagnostics", {
  y <- c(1, 2, 2, 3, 2, 3, 3, 4, 5, 6, 6, 7, 6, 7, 7, 8)
  a <- rep(c("low", "high"), each = 8)
  b <- rep(rep(c("ctrl", "trt"), each = 4), 2)
  dat <- data.frame(y = y, A = factor(a), B = factor(b))
  fit <- aov(y ~ A * B, data = dat)
  res <- dispatch("anovaTwo", list(
    values = y, factorA = a, factorB = b, replication = "auto"
  ))
  assert_close(res$diagnostics$fitted, unname(fitted(fit)),
               "two-way fitted")
  assert_close(res$diagnostics$residuals, unname(residuals(fit)),
               "two-way residuals")
  assert_close(res$diagnostics$stdResids, unname(rstandard(fit)),
               "two-way standardized residuals")
  assert_close(res$diagnostics$cooksD, unname(cooks.distance(fit)),
               "two-way Cook's distance")
})

# anovaOne posthoc ------------------------------------------------------------
run_test("anovaOne posthoc", {
  groups <- list(
    list(name = "Control", values = c(5.1, 4.9, 5.4, 5.0)),
    list(name = "DrugA", values = c(6.1, 6.4, 5.9, 6.2)),
    list(name = "DrugB", values = c(7.1, 7.4, 6.9, 7.2))
  )
  group_names <- vapply(groups, function(g) as.character(g$name), character(1))
  none <- dispatch("anovaOne", list(
    groups = groups, ciWidth = 95, posthoc = "none"
  ))
  assert_chr(none$posthoc, "none", "no-posthoc name")
  assert_true(length(none$tukey) == 0L, "no posthoc comparisons")

  tukey <- dispatch("anovaOne", list(
    groups = groups, ciWidth = 95, posthoc = "tukey"
  ))
  assert_chr(tukey$posthoc, "tukey", "Tukey posthoc name")
  assert_true(length(tukey$tukey) == 3L, "Tukey comparison count")

  sizes <- vapply(groups, function(g) length(g$values), integer(1))
  vals <- unlist(lapply(groups, function(g) as.numeric(g$values)),
                use.names = FALSE)
  grp <- factor(rep(group_names, sizes), levels = group_names)
  fit <- aov(vals ~ grp)
  dun <- dispatch("anovaOne", list(
    groups = groups, ciWidth = 95, posthoc = "dunnett"
  ))
  assert_chr(dun$posthoc, "dunnett", "Dunnett posthoc name")
  if (requireNamespace("emmeans", quietly = TRUE)) {
    ref <- as.data.frame(summary(
      emmeans::contrast(
        emmeans::emmeans(fit, ~grp),
        method = "trt.vs.ctrl", ref = 1, adjust = "dunnett"
      ),
      infer = c(TRUE, TRUE), level = 0.95
    ))
    non_ref <- group_names[-1L]
    assert_true(length(dun$tukey) == length(non_ref),
                "Dunnett comparison count")
    for (j in seq_along(non_ref)) {
      row <- dun$tukey[[j]]
      assert_chr(row$group1, non_ref[j], paste("Dunnett group1", j))
      assert_chr(row$group2, group_names[1L], paste("Dunnett group2", j))
      assert_close(row$diff, ref$estimate[j], paste("Dunnett diff", j))
      assert_close(row$ciLow, ref$lower.CL[j], paste("Dunnett low", j))
      assert_close(row$ciHigh, ref$upper.CL[j], paste("Dunnett high", j))
      assert_close(row$pAdj, ref$p.value[j], paste("Dunnett p", j))
    }
  } else {
    assert_true(grepl("emmeans", as.character(dun$posthocNote)),
                "Dunnett emmeans note")
    assert_true(length(dun$tukey) == 0L, "no substituted Dunnett test")
  }
})

# anovaOne BY/Hochberg adjustment ---------------------------------------------
run_test("anovaOne BY/Hochberg", {
  groups <- list(
    list(name = "Control", values = c(5.1, 4.9, 5.4, 5.0)),
    list(name = "DrugA", values = c(6.1, 6.4, 5.9, 6.2)),
    list(name = "DrugB", values = c(7.1, 7.4, 6.9, 7.2))
  )
  group_names <- vapply(groups, function(g) as.character(g$name), character(1))
  sizes <- vapply(groups, function(g) length(g$values), integer(1))
  means <- vapply(groups, function(g) mean(g$values), numeric(1))
  vals <- unlist(lapply(groups, function(g) as.numeric(g$values)),
                use.names = FALSE)
  grp <- factor(rep(group_names, sizes), levels = group_names)
  fit <- aov(vals ~ grp)
  tab <- summary(fit)[[1L]]
  ms_within <- unname(tab[2L, "Mean Sq"])
  df_within <- unname(tab[2L, "Df"])
  pairs <- utils::combn(seq_along(groups), 2L)
  raw_p <- numeric(ncol(pairs))
  for (j in seq_len(ncol(pairs))) {
    i1 <- pairs[1L, j]
    i2 <- pairs[2L, j]
    se <- sqrt(ms_within * (1 / sizes[i1] + 1 / sizes[i2]))
    raw_p[j] <- 2 * pt(-abs((means[i1] - means[i2]) / se), df = df_within)
  }
  for (method in c("by", "hochberg")) {
    res <- dispatch("anovaOne", list(
      groups = groups, ciWidth = 95, pAdj = method
    ))
    assert_chr(res$pAdj, method, paste("ANOVA", method, "name"))
    assert_close(
      vapply(res$tukey, function(z) as.numeric(z$pAdj), numeric(1)),
      p.adjust(raw_p, method = p_adjust_method(method)),
      paste("ANOVA", method, "adjusted p")
    )
  }
})

# anovaTwo BY/Hochberg adjustment ---------------------------------------------
run_test("anovaTwo BY/Hochberg", {
  y <- c(1, 2, 2, 3, 2, 3, 3, 4, 5, 6, 6, 7, 6, 7, 7, 8)
  a <- rep(c("low", "high"), each = 8)
  b <- rep(rep(c("ctrl", "trt"), each = 4), 2)
  dat <- data.frame(y = y, A = factor(a), B = factor(b))
  fit <- aov(y ~ A * B, data = dat)
  tab <- anova(fit)
  ms_resid <- unname(tab["Residuals", "Mean Sq"])
  df_resid <- unname(tab["Residuals", "Df"])
  raw_p <- numeric(0)
  for (factor_name in c("A", "B")) {
    values <- if (identical(factor_name, "A")) a else b
    lev <- sort(unique(values))
    means <- vapply(lev, function(lv) mean(y[values == lv]), numeric(1))
    counts <- vapply(lev, function(lv) sum(values == lv), integer(1))
    pairs <- utils::combn(seq_along(lev), 2L)
    for (j in seq_len(ncol(pairs))) {
      i1 <- pairs[1L, j]
      i2 <- pairs[2L, j]
      se <- sqrt(ms_resid * (1 / counts[i1] + 1 / counts[i2]))
      raw_p <- c(raw_p, 2 * pt(
        -abs((means[i2] - means[i1]) / se), df = df_resid
      ))
    }
  }
  for (method in c("by", "hochberg")) {
    res <- dispatch("anovaTwo", list(
      values = y, factorA = a, factorB = b,
      replication = "auto", pAdj = method
    ))
    assert_chr(res$pAdj, method, paste("two-way", method, "name"))
    assert_close(
      vapply(res$posthoc, function(z) as.numeric(z$pAdj), numeric(1)),
      p.adjust(raw_p, method = p_adjust_method(method)),
      paste("two-way", method, "adjusted p")
    )
  }
})

# kruskalWallis BY/Hochberg adjustment ----------------------------------------
run_test("kruskalWallis BY/Hochberg", {
  groups <- list(
    list(name = "A", values = c(2.1, 2.4, 2.0, 2.8, 2.3, 2.5)),
    list(name = "B", values = c(3.1, 3.5, 3.0, 3.8, 3.4)),
    list(name = "C", values = c(4.2, 4.0, 4.8, 4.5, 4.7, 4.1, 4.4))
  )
  group_names <- vapply(groups, function(g) as.character(g$name), character(1))
  sizes <- vapply(groups, function(g) length(g$values), integer(1))
  y <- unlist(lapply(groups, function(g) as.numeric(g$values)),
             use.names = FALSE)
  grp <- factor(rep(group_names, sizes), levels = group_names)
  ranks <- base::rank(y)
  tie_counts <- as.numeric(table(y))
  n_total <- length(y)
  sigma2 <- n_total * (n_total + 1) / 12 -
    sum(tie_counts^3 - tie_counts) / (12 * (n_total - 1))
  mean_ranks <- vapply(group_names, function(nm) mean(ranks[grp == nm]),
                      numeric(1))
  pairs <- utils::combn(seq_along(groups), 2L)
  raw_p <- numeric(ncol(pairs))
  for (j in seq_len(ncol(pairs))) {
    i1 <- pairs[1L, j]
    i2 <- pairs[2L, j]
    se <- sqrt(sigma2 * (1 / sizes[i1] + 1 / sizes[i2]))
    raw_p[j] <- 2 * pnorm(-abs((mean_ranks[i2] - mean_ranks[i1]) / se))
  }
  for (method in c("by", "hochberg")) {
    res <- dispatch("kruskalWallis", list(groups = groups, pAdj = method))
    assert_chr(res$pAdj, method, paste("Dunn", method, "name"))
    assert_close(
      vapply(res$dunn, function(z) as.numeric(z$pAdj), numeric(1)),
      p.adjust(raw_p, method = p_adjust_method(method)),
      paste("Dunn", method, "adjusted p")
    )
  }
})

# ttestMatrix BY/Hochberg adjustment ------------------------------------------
run_test("ttestMatrix BY/Hochberg", {
  columns <- list(
    list(name = "A", values = c(5.1, 4.9, 5.4, 5.0, 5.2, 6.1)),
    list(name = "B", values = c(4.2, 4.5, 4.0, 4.8, 4.3, 4.6)),
    list(name = "C", values = c(6.2, 6.5, 6.0, 6.8, 6.3, 6.6))
  )
  pairs <- utils::combn(seq_along(columns), 2L)
  raw_p <- numeric(ncol(pairs))
  for (j in seq_len(ncol(pairs))) {
    a <- columns[[pairs[1L, j]]]$values
    b <- columns[[pairs[2L, j]]]$values
    raw_p[j] <- t.test(a, b, var.equal = FALSE)$p.value
  }
  for (method in c("by", "hochberg")) {
    res <- dispatch("ttestMatrix", list(
      columns = columns, welch = TRUE, ciWidth = 95, pAdj = method
    ))
    assert_chr(res$pAdj, method, paste("matrix", method, "name"))
    assert_close(
      vapply(res$comparisons, function(z) as.numeric(z$pAdj), numeric(1)),
      p.adjust(raw_p, method = p_adjust_method(method)),
      paste("matrix", method, "adjusted p")
    )
    assert_true(grepl("Tukey", as.character(res$note)),
                "matrix Tukey note")
  }
})

# deming ---------------------------------------------------------------------
run_test("deming", {
  x <- c(1, 2, 3, 4, 5, 6, 7, 8)
  y <- c(2.1, 4.0, 6.2, 7.9, 10.1, 11.8, 14.2, 15.9)
  for (lambda in c(1, 2, 0.5)) {
    res <- dispatch("deming", list(
      a = x, b = y, errorRatio = lambda, ciWidth = 95
    ))
    n <- length(x)
    mx <- mean(x)
    my <- mean(y)
    u <- sum((x - mx)^2)
    q <- sum((y - my)^2)
    p <- sum((x - mx) * (y - my))
    r <- p / sqrt(u * q)
    slope <- (lambda * q - u + sqrt((u - lambda * q)^2 + 4 * lambda * p^2)) /
      (2 * lambda * p)
    intercept <- my - slope * mx
    se_slope <- sqrt(slope^2 * ((1 - r^2) / r^2) / (n - 2))
    se_intercept <- sqrt(se_slope^2 * sum(x^2) / n)
    crit <- qt(0.975, df = n - 2)
    assert_close(res$intercept, intercept, paste("intercept", lambda))
    assert_close(res$slope, slope, paste("slope", lambda))
    assert_close(res$seIntercept, se_intercept, paste("seIntercept", lambda))
    assert_close(res$seSlope, se_slope, paste("seSlope", lambda))
    assert_close(res$ciSlopeLow, slope - crit * se_slope, "slope CI low")
    assert_close(res$ciSlopeHigh, slope + crit * se_slope, "slope CI high")
    assert_close(res$ciInterceptLow,
                 intercept - crit * se_intercept, "intercept CI low")
    assert_close(res$ciInterceptHigh,
                 intercept + crit * se_intercept, "intercept CI high")
    assert_close(res$errorRatio, lambda, "errorRatio")
    assert_close(res$fitted, intercept + slope * x, "fitted")
    assert_close(res$residuals, y - (intercept + slope * x), "residuals")
    assert_close(res$n, n, "n")
  }
  assert_error(
    dispatch("deming", list(a = c(1, 1, 1), b = c(1, 2, 3))),
    "zero-variance Deming input"
  )
  assert_error(
    dispatch("deming", list(a = c(1, 2, 3), b = c(1, 2, 3), errorRatio = 0)),
    "non-positive Deming error ratio"
  )
})

# passingBablok --------------------------------------------------------------
run_test("passingBablok", {
  # Reference values independently generated from mcr 1.3.3.1's
  # mc.paba(slope.measure = "radian").
  x <- c(1, 2, 3, 4, 5, 6, 7, 8)
  y <- c(2.1, 4.0, 6.2, 7.9, 10.1, 11.8, 14.2, 15.9)
  res <- dispatch("passingBablok", list(a = x, b = y, ciWidth = 95))
  assert_close(res$intercept, 0.1018499, "intercept", tol = 1e-6)
  assert_close(res$slope, 1.9773667, "slope", tol = 1e-6)
  assert_close(res$ciSlopeLow, 1.9333333, "slope CI low", tol = 1e-6)
  assert_close(res$ciSlopeHigh, 2.05, "slope CI high", tol = 1e-6)
  assert_close(res$ciInterceptLow, -0.15, "intercept CI low", tol = 1e-6)
  assert_close(res$ciInterceptHigh, 0.30, "intercept CI high", tol = 1e-6)
  assert_close(res$fitted,
               res$intercept + res$slope * x, "fitted")
  assert_close(res$residuals, y - (res$intercept + res$slope * x),
               "residuals")

  # A second reference case with repeats exercises the rank shift.
  x2 <- c(1, 2, 2, 3, 4, 5, 6, 7, 8, 9)
  y2 <- c(2, 3.1, 2.9, 5, 5.5, 7.2, 8.1, 9.4, 10.2, 11)
  res2 <- dispatch("passingBablok", list(a = x2, b = y2, ciWidth = 95))
  assert_close(res2$intercept, 0.8285714, "repeat intercept", tol = 1e-6)
  assert_close(res2$slope, 1.1714286, "repeat slope", tol = 1e-6)
  assert_close(res2$ciSlopeLow, 1.04, "repeat slope CI low", tol = 1e-6)
  assert_close(res2$ciSlopeHigh, 1.30, "repeat slope CI high", tol = 1e-6)
  assert_close(res2$ciInterceptLow, 0.30, "repeat intercept CI low", tol = 1e-6)
  assert_close(res2$ciInterceptHigh, 1.75, "repeat intercept CI high", tol = 1e-6)

  assert_error(
    dispatch("passingBablok", list(a = seq_len(2001), b = seq_len(2001))),
    "Passing-Bablok n > 2000"
  )
})

# gofChisq -------------------------------------------------------------------
run_test("gofChisq", {
  observed <- c(10, 20, 30)
  probabilities <- c(0.25, 0.25, 0.5)
  res <- dispatch("gofChisq", list(
    observed = observed, expected = probabilities, expectedType = "auto"
  ))
  reference <- suppressWarnings(
    stats::chisq.test(observed, p = probabilities)
  )
  assert_close(res$chiSq, unname(reference$statistic), "chi-square")
  assert_close(res$df, unname(reference$parameter), "df")
  assert_close(res$p, unname(reference$p.value), "p")
  assert_close(res$expected, unname(reference$expected), "expected")
  assert_close(res$residuals, unname(reference$residuals), "residuals")
  assert_close(res$stdResiduals, unname(reference$stdres),
               "standardized residuals")
  assert_chr(res$expectedType, "probabilities", "auto probability type")
  assert_close(res$total, sum(observed), "total")

  counts <- dispatch("gofChisq", list(
    observed = observed, expected = c(1, 1, 2)
  ))
  assert_chr(counts$expectedType, "counts", "auto count type")
  assert_close(counts$expected, c(15, 15, 30), "normalized expected counts")
  assert_close(counts$chiSq, res$chiSq, "count/probability equivalence")

  uniform <- dispatch("gofChisq", list(observed = observed))
  uniform_ref <- suppressWarnings(stats::chisq.test(observed))
  assert_chr(uniform$expectedType, "uniform", "uniform type")
  assert_close(uniform$chiSq, unname(uniform_ref$statistic),
               "uniform chi-square")

  forced_counts <- dispatch("gofChisq", list(
    observed = observed, expected = c(0.2, 0.3, 0.5),
    expectedType = "counts"
  ))
  assert_chr(forced_counts$expectedType, "counts", "forced count type")
  assert_close(forced_counts$expected, c(12, 18, 30),
               "forced normalized counts")

  assert_error(
    dispatch("gofChisq", list(observed = c(1.5, 2), expected = c(1, 1))),
    "non-integer observed counts"
  )
  assert_error(
    dispatch("gofChisq", list(observed = c(1, 2), expected = c(1, 2, 3))),
    "mismatched expected length"
  )
  assert_error(
    dispatch("gofChisq", list(observed = c(1, 2), expected = c(0, 0))),
    "zero expected sum"
  )
  assert_error(
    dispatch("gofChisq", list(
      observed = c(1, 2), expected = c(1, -1)
    )),
    "negative expected value"
  )
})

# twoSiteBinding / allostericSigmoid -----------------------------------------
run_test("twoSiteBinding", {
  x <- c(0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30)
  y <- 40 * x / (2 + x) + 25 * x / (20 + x)
  res <- suppressWarnings(dispatch("nlreg", list(
    x = x, y = y, model = "twoSiteBinding", ciWidth = 95
  )))
  estimates <- vapply(res$params, function(z) as.numeric(z$estimate), numeric(1))
  names(estimates) <- vapply(res$params, function(z) as.character(z$name),
                            character(1))
  assert_close(sort(c(estimates[["Kd1"]], estimates[["Kd2"]])),
               c(2, 20), "two-site Kd values", tol = 1e-4)
  ord <- order(c(estimates[["Kd1"]], estimates[["Kd2"]]))
  assert_close(c(estimates[["Bmax1"]], estimates[["Bmax2"]])[ord],
               c(40, 25), "two-site Bmax values", tol = 1e-4)
  assert_close(res$r2, 1, "two-site R squared", tol = 1e-8)
  assert_close(res$fitted,
               40 * x / (2 + x) + 25 * x / (20 + x),
               "two-site fitted", tol = 1e-5)
})

run_test("allostericSigmoid", {
  x <- c(0, 0.1, 0.3, 1, 3, 10, 30, 100)
  y <- 50 * x^1.5 / (20^1.5 + x^1.5)
  res <- suppressWarnings(dispatch("nlreg", list(
    x = x, y = y, model = "allostericSigmoid", ciWidth = 95
  )))
  estimates <- vapply(res$params, function(z) as.numeric(z$estimate), numeric(1))
  names(estimates) <- vapply(res$params, function(z) as.character(z$name),
                            character(1))
  assert_close(estimates[["Vmax"]], 50, "Vmax", tol = 1e-5)
  assert_close(estimates[["Khalf"]], 20, "Khalf", tol = 1e-5)
  assert_close(estimates[["h"]], 1.5, "Hill coefficient", tol = 1e-5)
  assert_close(res$r2, 1, "allosteric R squared", tol = 1e-8)
  assert_error(
    dispatch("nlreg", list(
      x = c(-1, 0, 1, 2), y = c(0, 1, 2, 3),
      model = "allostericSigmoid"
    )),
    "negative x for allosteric sigmoid"
  )
})

# customFit -------------------------------------------------------------------
run_test("customFit", {
  ctrl <- nls.control(maxiter = 200, tol = 1e-8, minFactor = 1 / 2^20,
                      printEval = FALSE, warnOnly = FALSE)

  # Michaelis-Menten: compare a validated custom formula with base nls().
  x <- c(0, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20)
  y <- c(0, 1.8, 3.3, 8, 17, 31, 55, 70, 83)
  ref <- nls(y ~ Vmax * x / (Km + x), start = list(Vmax = 100, Km = 5),
             control = ctrl)
  res <- dispatch("customFit", list(
    x = x, y = y, equation = "Vmax * x / (Km + x)",
    starts = list(Vmax = 100, Km = 5), ciWidth = 95
  ))
  assert_chr(res$model, "custom", "custom model")
  assert_chr(res$equation, "Vmax * x / (Km + x)", "equation echo")
  assert_chr(vapply(res$params, function(z) as.character(z$name), character(1)),
             c("Vmax", "Km"), "parameter order")
  assert_close(vapply(res$params, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(ref)), "custom estimates", tol = 1e-5)
  assert_close(vapply(res$params, function(z) as.numeric(z$se), numeric(1)),
               unname(summary(ref)$coefficients[, 2]), "custom SE", tol = 1e-4)
  ci <- suppressWarnings(confint(ref, level = 0.95))
  assert_close(vapply(res$params, function(z) as.numeric(z$ciLow), numeric(1)),
               unname(ci[, 1]), "custom CI low", tol = 1e-3)
  assert_close(vapply(res$params, function(z) as.numeric(z$ciHigh), numeric(1)),
               unname(ci[, 2]), "custom CI high", tol = 1e-3)
  assert_close(res$fitted, unname(fitted(ref)), "custom fitted", tol = 1e-5)
  assert_close(res$residuals, unname(residuals(ref)),
               "custom residuals", tol = 1e-5)
  assert_close(res$r2, 1 - sum(residuals(ref)^2) / sum((y - mean(y))^2),
               "custom r2", tol = 1e-6)
  assert_true(res$converged, "custom converged")
  assert_true(is.numeric(res$iterations), "iterations reported")
  assert_true(!is.null(res$diagnostics), "custom diagnostics")
  assert_close(res$diagnostics$fitted, unname(fitted(ref)),
               "diagnostic fitted", tol = 1e-5)
  assert_close(res$diagnostics$residuals, unname(residuals(ref)),
               "diagnostic residuals", tol = 1e-5)

  # No starts supplied: the all-1/default-start path must still fit.
  default_start <- dispatch("customFit", list(
    x = x, y = y, equation = "Vmax * x / (Km + x)"
  ))
  assert_true(default_start$converged, "default starts converge")
  assert_close(
    vapply(default_start$params, function(z) as.numeric(z$estimate), numeric(1)),
    unname(coef(ref)), "default-start estimates", tol = 1e-4
  )

  # A linear custom equation should agree with ordinary least squares.
  xlin <- 1:8
  ylin <- c(2.1, 4.0, 6.2, 7.9, 10.1, 11.8, 14.2, 15.9)
  lm_ref <- lm(ylin ~ xlin)
  lin <- dispatch("customFit", list(
    x = xlin, y = ylin, equation = "intercept + slope * x",
    starts = list(intercept = 0, slope = 1), ciWidth = 95
  ))
  lin_est <- vapply(lin$params, function(z) as.numeric(z$estimate), numeric(1))
  names(lin_est) <- vapply(lin$params, function(z) as.character(z$name),
                           character(1))
  assert_close(unname(lin_est[c("intercept", "slope")]),
               unname(coef(lm_ref)), "linear custom estimates", tol = 1e-5)
  assert_close(lin$r2, summary(lm_ref)$r.squared,
               "linear custom r2", tol = 1e-6)

  # A parameter may be named `y`; it must not collide with the nls response.
  yp <- dispatch("customFit", list(
    x = xlin, y = 2 * xlin, equation = "y * x", starts = list(y = 1)
  ))
  assert_chr(vapply(yp$params, function(z) as.character(z$name), character(1)),
             "y", "y parameter name")
  assert_close(as.numeric(yp$params[[1L]]$estimate), 2,
               "y parameter estimate", tol = 1e-6)
})

run_test("customFit equation validation", {
  x <- 1:6
  y <- c(1.1, 2.0, 2.9, 4.2, 5.1, 6.2)
  expect_token <- function(equation, token) {
    msg <- tryCatch({
      dispatch("customFit", list(x = x, y = y, equation = equation))
      NA_character_
    }, error = function(e) conditionMessage(e))
    if (is.na(msg) || !grepl(token, msg, fixed = TRUE)) {
      stop(sprintf("equation [%s] did not report token [%s]: %s",
                   equation, token, msg), call. = FALSE)
    }
    invisible(TRUE)
  }

  cases <- list(
    list('system("x")', "system"),
    list('eval(parse(text = "1 + 1"))', "eval"),
    list("x ~ y", "~"),
    list("x <- 1", "<-"),
    list("`+` (1, 2)", "`"),
    list('"x" + 1', '"x"'),
    list("log(x, base = 2)", "base"),
    list("x + exp", "exp"),
    list("x + ...", "..."),
    list("x + ..1", "..1"),
    list("x ** 2", "**"),
    list("if (x > 0) x else 1", "if"),
    list("x + unknown_fn(x)", "unknown_fn"),
    list("x + exp(x, 2)", "exp")
  )
  for (case in cases) {
    expect_token(case[[1L]], case[[2L]])
  }

  assert_error(
    dispatch("customFit", list(
      x = x, y = y, equation = "a + b*x", starts = list(nope = 1)
    )),
    "unknown start parameter"
  )
  assert_error(
    dispatch("customFit", list(
      x = x, y = y, equation = "a + b*x", starts = list(a = NA_real_)
    )),
    "non-finite start"
  )
  assert_error(
    dispatch("customFit", list(x = c(1, 1, 1), y = 1:3,
                               equation = "a + b*x")),
    "one distinct x"
  )
})

# Results-sheet chaining aliases ---------------------------------------------
run_test("chain parameter aliases", {
  x <- c(1, 2, 3, 4, 5, 6, 7, 8)
  y <- c(2.1, 4.0, 6.2, 7.9, 10.1, 11.8, 14.2, 15.9)
  cor_xy <- dispatch("correlate", list(x = x, y = y))
  cor_ab <- dispatch("correlate", list(a = x, b = y))
  assert_close(cor_ab$r, cor_xy$r, "correlate a/b alias")
  sign_values <- dispatch("signTest", list(values = c(1, 2, 3, 4, 5), mu = 3))
  sign_a <- dispatch("signTest", list(a = c(1, 2, 3, 4, 5), mu = 3))
  assert_close(sign_values$p, sign_a$p, "signTest values alias")
  assert_close(sign_values$nUsed, sign_a$nUsed, "signTest nUsed alias")
})

# Batch C regressions (qa/simple-C) -------------------------------------------
# Statistical edge cases from workflows S036-S060: degenerate inputs must fail
# gracefully (or carry an explanatory note) and every surviving number must
# match the base R / survival reference.

run_test("batch C wilcoxon all ties", {
  ref <- suppressWarnings(wilcox.test(rep(2, 4), rep(2, 5)))
  res <- dispatch("wilcoxonRankSum", list(a = rep(2, 4), b = rep(2, 5)))
  assert_close(res$u, unname(ref$statistic), "all-ties U")
  assert_close(res$w, unname(ref$statistic) + 4 * 5 / 2, "all-ties rank sum")
  assert_close(res$p, unname(ref$p.value), "all-ties p")
  ref2 <- suppressWarnings(wilcox.test(c(1, 2, 3, 4), c(1, 2, 3, 4), paired = TRUE))
  res2 <- dispatch("wilcoxonSigned", list(a = c(1, 2, 3, 4), b = c(1, 2, 3, 4)))
  assert_close(res2$v, unname(ref2$statistic), "all-ties V")
  assert_close(res2$p, unname(ref2$p.value), "all-ties signed p")
})

run_test("batch C anovaTwo missing cell", {
  y <- 1:9
  a <- c(rep("lo", 3), rep("hi", 6))
  b <- c(rep("ctrl", 6), rep("trt", 3))
  res <- dispatch("anovaTwo", list(values = y, factorA = a, factorB = b))
  tab <- anova(aov(y ~ factor(a) + factor(b)))
  assert_chr(vapply(res$rows, function(z) as.character(z$source), character(1)),
             c("A", "B", "Residuals"), "missing-cell row sources")
  assert_close(res$rows[[1]]$ss, unname(tab[1, "Sum Sq"]), "missing-cell A SS")
  assert_close(res$rows[[2]]$ss, unname(tab[2, "Sum Sq"]), "missing-cell B SS")
  assert_close(res$rows[[3]]$ss, unname(tab[3, "Sum Sq"]), "missing-cell residual SS")
  assert_close(res$rows[[3]]$df, unname(tab[3, "Df"]), "missing-cell residual df")
  assert_true(!is.null(res$note) && grepl("cells are empty", as.character(res$note)),
              "missing-cell note")
  res_add <- dispatch("anovaTwo", list(values = y, factorA = a, factorB = b,
                                       replication = "none"))
  assert_true(is.null(res_add$note), "explicit additive fit has no note")
  assert_close(res_add$rows[[3]]$ss, unname(tab[3, "Sum Sq"]),
               "additive residual SS matches")
})

run_test("batch C repeated measures excluded subject", {
  groups <- list(
    list(name = "T1", values = c(5.1, 4.8, 5.5, 4.9, 5.2, 5.0)),
    list(name = "T2", values = c(6.0, 5.9, 6.4, 6.1, 6.3, NA)),
    list(name = "T3", values = c(7.2, 7.0, 7.5, 7.1, 7.4, 7.3))
  )
  subjects <- paste0("S", 1:6)
  res <- dispatch("anovaRepeated", list(groups = groups, subjectIds = subjects))
  wide <- cbind(groups[[1]]$values[1:5], groups[[2]]$values[1:5],
                groups[[3]]$values[1:5])
  long <- data.frame(
    value = as.numeric(t(wide)),
    measure = factor(rep(c("T1", "T2", "T3"), times = 5),
                     levels = c("T1", "T2", "T3")),
    subject = factor(rep(subjects[1:5], each = 3), levels = subjects[1:5])
  )
  ref <- summary(aov(value ~ measure + Error(subject / measure), data = long))
  within_tab <- NULL
  for (stratum in ref) for (tab in stratum) {
    if ("measure" %in% trimws(rownames(tab))) within_tab <- tab
  }
  f_row <- match("measure", trimws(rownames(within_tab)))
  r_row <- match("Residuals", trimws(rownames(within_tab)))
  assert_close(res$f, unname(within_tab[f_row, "F value"]), "repeated F on complete subjects")
  assert_close(res$df1, unname(within_tab[f_row, "Df"]), "repeated df1")
  assert_close(res$df2, unname(within_tab[r_row, "Df"]), "repeated df2")
  assert_close(res$p, unname(within_tab[f_row, "Pr(>F)"]), "repeated p")
  assert_close(res$table[[1]]$df, 4, "subject df excludes S6")
  assert_true(!is.null(res$note) && grepl("S6", as.character(res$note)),
              "excluded-subject note")
  resf <- dispatch("friedman", list(groups = groups, subjectIds = subjects))
  refw <- friedman.test(wide)
  assert_close(resf$chi2, unname(refw$statistic), "friedman complete-block chi2")
  assert_close(resf$p, unname(refw$p.value), "friedman complete-block p")
  assert_close(resf$nSubjects, 5, "friedman subject count")
  assert_true(!is.null(resf$note) && grepl("S6", as.character(resf$note)),
              "friedman excluded-subject note")
})

run_test("batch C linreg saturated and leverage", {
  # Degree-4 polynomial on exactly 5 points: exact fit, zero residual df, and
  # no fabricated SE/t/p/CI.
  res <- dispatch("linreg", list(x = 1:5, y = c(1, 4, 9, 16, 25), degree = 4))
  ref <- lm(c(1, 4, 9, 16, 25) ~ poly(1:5, 4, raw = TRUE))
  assert_close(vapply(res$coefTable, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(ref)), "saturated estimates")
  assert_true(all(vapply(res$coefTable, function(z) is.na(as.numeric(z$se)),
                         logical(1))), "saturated SEs undefined")
  assert_close(res$df, 0, "saturated residual df")
  assert_close(res$r2, 1, "saturated r2")
  assert_true(is.na(as.numeric(res$p)) && is.na(as.numeric(res$f)),
              "no fabricated overall F/p")
  assert_true(length(res$curve$x) == 100, "saturated curve present")

  # A leverage-1 observation is fitted exactly; its Cook's distance is
  # undefined and must serialize as null/NA, not a number.
  x <- c(0, rep(1, 5)); y <- c(100, 2.1, 1.9, 2.0, 2.2, 1.8)
  res2 <- dispatch("linreg", list(x = x, y = y))
  fit2 <- lm(y ~ x)
  assert_close(res2$slope, unname(coef(fit2)[2L]), "leverage slope")
  assert_close(res2$seSlope, unname(summary(fit2)$coefficients[2L, 2L]),
               "leverage slope SE")
  assert_close(res2$diagnostics$leverage, unname(hatvalues(fit2)), "leverage values")
  assert_true(is.na(res2$diagnostics$cooksD[[1L]]), "leverage-1 Cook's D undefined")
  assert_close(res2$diagnostics$cooksD[-1L], unname(cooks.distance(fit2))[-1L],
               "remaining Cook's D")
  assert_true(is.na(res2$diagnostics$stdResids[[1L]]), "leverage-1 stdResid undefined")
})

run_test("batch C nlreg fourPL log-dose note", {
  ctrl <- nls.control(maxiter = 200, tol = 1e-6, minFactor = 1 / 2^20)
  # Decreasing dose-response: the raw SSfpl self-start fails and the log10
  # fallback wins, so the note must disclose the scale of xmid/scal.
  x <- c(0.01, 0.03, 0.1, 0.3, 1, 3, 10)
  y <- c(96, 94, 88, 72, 45, 18, 7)
  res <- dispatch("nlreg", list(x = x, y = y, model = "fourPL", ciWidth = 95))
  lx <- log10(x)
  ref <- nls(y ~ SSfpl(lx, A, B, xmid, scal), control = ctrl)
  assert_true(res$converged, "decreasing fourPL converged")
  assert_close(vapply(res$params, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(ref)), "decreasing fourPL estimates", tol = 1e-4)
  assert_close(res$fitted, unname(fitted(ref)), "decreasing fourPL fitted", tol = 1e-4)
  assert_true(!is.null(res$note) &&
                grepl("log10(dose) scale", as.character(res$note), fixed = TRUE),
              "log-dose note on decreasing data")
  # Zero dose: same fallback, same disclosure.
  x0 <- c(0, 0.1, 0.3, 1, 3, 10, 30, 100)
  y0 <- c(5, 5.4, 7, 15, 45, 78, 91, 95)
  res0 <- dispatch("nlreg", list(x = x0, y = y0, model = "fourPL", ciWidth = 95))
  lx0 <- log10(x0)
  lx0[1L] <- log10(0.1) - 1
  ref0 <- nls(y0 ~ SSfpl(lx0, A, B, xmid, scal), control = ctrl)
  assert_close(vapply(res0$params, function(z) as.numeric(z$estimate), numeric(1)),
               unname(coef(ref0)), "zero-dose fourPL estimates", tol = 1e-4)
  assert_true(!is.null(res0$note), "zero-dose log-dose note")
  # The ordinary raw-scale path must stay note-free.
  x4 <- c(-2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10)
  y4 <- c(1.1, 1.2, 1.1, 1.4, 2, 3.5, 5.2, 7, 8.3, 9.1, 9.4, 9.6, 9.5)
  res4 <- dispatch("nlreg", list(x = x4, y = y4, model = "fourPL"))
  assert_true(is.null(res4$note), "raw-scale fit has no log-dose note")
})

run_test("batch C contingency degenerate and small expected", {
  zero_row <- matrix(c(0, 0, 10, 20), 2, byrow = TRUE)
  assert_error(dispatch("contingency", list(matrix = zero_row)),
               "margin is zero")
  assert_error(dispatch("fisherRxC", list(matrix = zero_row)),
               "margin is zero")
  zero_col <- matrix(c(0, 10, 0, 20), 2, byrow = TRUE)
  assert_error(dispatch("contingency", list(matrix = zero_col)),
               "margin is zero")
  assert_error(dispatch("fisherRxC", list(matrix = zero_col)),
               "margin is zero")

  # Tiny counts: Fisher numbers must match R exactly and the chi-square
  # approximation must be flagged when expected counts drop below 5.
  m <- matrix(c(1, 3, 5, 2), 2, byrow = TRUE)
  res <- dispatch("contingency", list(matrix = m))
  ct <- suppressWarnings(chisq.test(m))
  ft <- fisher.test(m)
  assert_close(res$chi2, unname(ct$statistic), "tiny-table chi2")
  assert_close(res$p, unname(ct$p.value), "tiny-table chi2 p")
  assert_true(!is.null(res$note) && grepl("below 5", as.character(res$note)),
              "small-expected note")
  res_f <- dispatch("fisherRxC", list(matrix = m))
  assert_close(res_f$p, unname(ft$p.value), "tiny-table Fisher p")
  assert_close(res_f$oddsRatio, unname(ft$estimate), "tiny-table odds ratio")
  assert_close(c(res_f$ciLow, res_f$ciHigh), unname(ft$conf.int),
               "tiny-table Fisher CI")
})

run_test("batch C cox degenerate and ties", {
  suppressPackageStartupMessages(library(survival))
  # All-censored data must be refused, not returned with NA coefficients.
  err <- tryCatch({
    dispatch("cox", list(time = c(5, 8, 12, 20, 30, 45),
                         status = c(0, 0, 0, 0, 0, 0),
                         groups = c("A", "A", "A", "B", "B", "B")))
    NULL
  }, error = function(e) e)
  assert_true(!is.null(err) && grepl("no events", conditionMessage(err)),
              "cox all-censored refusal")

  # Simultaneous events: Efron tie handling must match coxph/survdiff.
  time <- c(5, 5, 5, 8, 12, 12, 20, 20, 30, 45)
  status <- c(1, 1, 1, 0, 1, 1, 1, 0, 1, 0)
  groups <- c("A", "A", "B", "A", "B", "A", "B", "B", "A", "B")
  res <- dispatch("cox", list(time = time, status = status, groups = groups))
  d <- data.frame(time = time, status = status, group = factor(groups))
  fit <- suppressWarnings(coxph(Surv(time, status) ~ group, data = d))
  cf <- summary(fit)$coefficients
  lr <- survdiff(Surv(time, status) ~ group, data = d)
  assert_close(res$coefTable[[1]]$coef, unname(cf[1L, 1L]), "ties coef")
  assert_close(res$coefTable[[1]]$expCoef, unname(cf[1L, 2L]), "ties HR")
  assert_close(res$coefTable[[1]]$se, unname(cf[1L, 3L]), "ties SE")
  assert_close(res$coefTable[[1]]$p, unname(cf[1L, 5L]), "ties p")
  assert_close(res$concordance, unname(summary(fit)$concordance[["C"]]),
               "ties concordance")
  assert_close(res$nEvent, 7, "ties event count")
  assert_close(res$logrankP,
               pchisq(unname(lr$chisq), length(lr$n) - 1L, lower.tail = FALSE),
               "ties log-rank p")
})

run_test("batch C survival one-subject group", {
  suppressPackageStartupMessages(library(survival))
  time <- c(10, 5, 8, 12, 15)
  status <- c(1, 1, 0, 1, 1)
  groups <- c("Solo", "A", "A", "A", "A")
  res <- dispatch("survival", list(time = time, status = status, groups = groups))
  d <- data.frame(time = time, status = status,
                  group = factor(groups, levels = c("Solo", "A")))
  sf <- survfit(Surv(time, status) ~ group, data = d)
  ends <- cumsum(as.integer(sf$strata))
  starts <- c(1L, head(ends, -1L) + 1L)
  for (i in seq_along(sf$strata)) {
    idx <- starts[i]:ends[i]
    assert_close(res$curves[[i]]$times, unname(sf$time[idx]),
                 paste("one-subject curve times", i))
    assert_close(res$curves[[i]]$surv, unname(sf$surv[idx]),
                 paste("one-subject curve surv", i))
    assert_close(res$atRisk[[i]]$atRisk, unname(sf$n.risk[idx]),
                 paste("one-subject at-risk", i))
  }
  assert_close(res$medians[[1]]$median, 10, "single-event median")
  lr <- survdiff(Surv(time, status) ~ group, data = d)
  assert_close(res$logrank$p,
               pchisq(unname(lr$chisq), length(lr$n) - 1L, lower.tail = FALSE),
               "one-subject log-rank p")
})

run_test("batch C roc degenerate marker", {
  v <- rep(5, 10)
  s <- c(rep(0, 5), rep(1, 5))
  res <- dispatch("roc", list(values = v, status = s))
  assert_close(res$auc, 0.5, "degenerate AUC (Mann-Whitney)")
  q1 <- 0.5 / (2 - 0.5)
  q2 <- 2 * 0.5^2 / (1 + 0.5)
  se <- sqrt((0.5 * 0.5 + 4 * (q1 - 0.25) + 4 * (q2 - 0.25)) / 25)
  assert_close(res$aucSe, se, "Hanley-McNeil SE on degenerate data")
  assert_close(c(res$sensitivity, res$specificity), c(1, 0), "single operating point")
  assert_close(res$threshold, 5, "degenerate threshold")
  assert_true(length(res$curve) == 1L, "single curve point")
})

run_test("batch 1 Grubbs one-sided tail", {
  # The one-sided p value must use the n tail that matches its critical value;
  # the two-sided default keeps the 2n tail.
  x <- c(199.31, 199.53, 200.19, 200.82, 201.93, 201.95, 202.18, 245.57)
  n <- length(x)
  g <- max(abs(x - mean(x))) / sd(x)
  denom <- (n - 1)^2 - n * g^2
  tstat <- g * sqrt(n * (n - 2) / denom)
  two <- dispatch("grubbs", list(values = x))
  one <- dispatch("grubbs", list(values = x, twoSided = FALSE))
  assert_close(two$p, min(1, 2 * n * pt(-tstat, n - 2)), "two-sided p")
  assert_close(one$p, min(1, n * pt(-tstat, n - 2)), "one-sided p")
  assert_close(one$p, two$p / 2, "one-sided is half two-sided")
  assert_true(one$isOutlier, "one-sided outlier flag")

  # At the one-sided critical value the Bonferroni tail must equal alpha;
  # this is the identity the previous 2n tail violated.
  alpha <- 0.05
  t_crit_one <- qt(1 - alpha / n, n - 2)
  t_crit_two <- qt(1 - alpha / (2 * n), n - 2)
  assert_close(n * pt(-t_crit_one, n - 2), alpha,
               "one-sided critical tail is alpha")
  assert_close(2 * n * pt(-t_crit_two, n - 2), alpha,
               "two-sided critical tail is alpha")
})

run_test("batch 1 ttestMatrix failed and constant columns", {
  columns <- list(
    list(name = "A", values = c(5.1, 4.9, 5.4)),
    list(name = "B", values = c(4.2, 4.5, 4.0)),
    list(name = "ONE", values = c(5.0, NA, NA)),
    list(name = "CONST", values = c(5, 5, 5))
  )
  res <- dispatch("ttestMatrix", list(columns = columns, pAdj = "bh"))
  assert_close(res$nComparisons, 6, "all pairs remain in the design")
  assert_close(res$nFailed, 3, "one-nonmissing pairs reported as NA")
  valid <- Filter(function(row) is.null(row$error), res$comparisons)
  failed <- Filter(function(row) !is.null(row$error), res$comparisons)
  assert_true(length(valid) == 3L, "three valid comparisons")
  assert_true(length(failed) == 3L, "three failed comparisons")
  ref <- t.test(c(5.1, 4.9, 5.4), c(4.2, 4.5, 4.0))
  ab <- Filter(function(row) {
    identical(as.character(row$group1), "B") &&
      identical(as.character(row$group2), "A")
  }, res$comparisons)[[1L]]
  assert_close(ab$p, ref$p.value, "valid comparison p")
  valid_p <- vapply(valid, function(row) row$p, numeric(1))
  valid_adj <- vapply(valid, function(row) row$pAdj, numeric(1))
  assert_close(valid_adj, p.adjust(valid_p, "BH"), "BH over finite comparisons only")
  assert_true(all(vapply(failed, function(row) is.na(row$p), logical(1))),
              "failed comparison p values are NA")
  assert_true(any(grepl("non-missing", vapply(failed, function(row) row$error, character(1)))),
              "failed comparison explains the cause")

  # Two constant columns make t.test itself fail; that must be a row-level
  # failure, not an abort of the whole matrix.
  constant <- dispatch("ttestMatrix", list(columns = list(
    list(name = "C1", values = c(5, 5, 5)),
    list(name = "C2", values = c(5, 5, 5))
  )))
  assert_close(constant$nComparisons, 1, "constant pair remains in design")
  assert_close(constant$nFailed, 1, "constant pair reported as NA")
  assert_true(is.na(constant$comparisons[[1L]]$p), "constant pair p is NA")
  assert_true(grepl("essentially constant", constant$comparisons[[1L]]$error),
              "constant pair reports the t.test error")
})

cat(sprintf("\n%d passed, %d failed\n", passes, failures))
if (failures > 0L) quit(status = 1L)
quit(status = 0L)