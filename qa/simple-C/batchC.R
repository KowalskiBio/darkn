#!/usr/bin/env Rscript
# QA batch C (workflows S036-S060, statistical edge cases).
#
# Every case sends {"id":N,"method":"...","params":{...}} requests through the
# REAL stdio protocol (Rscript r/darkn.R), parses the JSON responses, and
# verifies the numbers against independent base R / survival references
# computed here. Graceful method errors are verified against the documented
# error contract; wrong numbers are treated as failures.
#
# Run from anywhere:  Rscript qa/simple-C/batchC.R
# Exit status 0 = every case verified (PASS / FIXED / GAP-DOCUMENTED).

suppressWarnings(suppressMessages(library(jsonlite)))

fa <- grep("^--file=", commandArgs(trailingOnly = FALSE), value = TRUE)
script_dir <- if (length(fa)) {
  dirname(normalizePath(sub("^--file=", "", fa[1L])))
} else {
  getwd()
}
root <- normalizePath(file.path(script_dir, "..", ".."))
runner <- file.path(root, "r", "darkn.R")

# ---------------------------------------------------------------------------
# Response helpers (the runner emits scalars unboxed, arrays as JSON arrays,
# and NA/NaN/Inf scalars as JSON null).
# ---------------------------------------------------------------------------

is_null <- function(x) is.null(x)
num <- function(x) {
  if (is.null(x)) return(NA_real_)
  out <- suppressWarnings(as.numeric(x))
  if (length(out) != 1L || is.na(out)) NA_real_ else out
}
vec <- function(x) {
  if (is.null(x)) return(numeric(0))
  if (is.list(x)) {
    # JSON null elements become NULL members; keep their positions as NA.
    out <- vapply(x, function(el) {
      if (is.null(el) || length(el) == 0L) {
        NA_real_
      } else {
        val <- if (is.list(el)) el[[1L]] else el
        suppressWarnings(as.numeric(val)[1L])
      }
    }, numeric(1))
  } else {
    out <- suppressWarnings(as.numeric(x))
  }
  out[!is.finite(out)] <- NA_real_
  unname(out)
}
chr <- function(x) if (is.null(x)) NA_character_ else as.character(x)

close_to <- function(actual, expected, tol = 1e-6) {
  a <- as.numeric(actual)
  e <- as.numeric(expected)
  if (length(a) != length(e)) return(FALSE)
  if (any(is.na(a) != is.na(e))) return(FALSE)
  keep <- !is.na(e)
  if (!length(keep) || !any(keep)) return(TRUE)
  all(abs(a[keep] - e[keep]) <= tol * pmax(1, abs(e[keep])))
}

expect_ok <- function(resp, label) {
  if (!isTRUE(resp$ok)) {
    stop(sprintf("%s: expected ok=true, got error '%s'", label,
                 resp$error %||% "NULL"), call. = FALSE)
  }
  invisible(resp$result)
}
expect_err <- function(resp, pattern, label) {
  if (isTRUE(resp$ok)) {
    stop(sprintf("%s: expected an error containing '%s' but the call succeeded",
                 label, pattern), call. = FALSE)
  }
  msg <- chr(resp$error)
  if (is.na(msg) || !grepl(pattern, msg, fixed = TRUE)) {
    stop(sprintf("%s: error '%s' does not contain '%s'", label, msg, pattern),
         call. = FALSE)
  }
  invisible(msg)
}
`%||%` <- function(a, b) if (is.null(a)) b else a

check <- function(cond, detail_ok, detail_bad) {
  list(ok = isTRUE(cond), detail = if (isTRUE(cond)) detail_ok else detail_bad)
}

# ---------------------------------------------------------------------------
# The 25 cases. `reqs` is a list of {method, params} requests; `check` receives
# the list of parsed responses (same order) and must stop() on any mismatch.
# `verdict` classifies the outcome: PASS (unchanged, verified), FIXED
# (behaviour corrected by this batch), GAP-DOCUMENTED (deliberate graceful
# refusal, verified and documented in qa/findings-simple-C.md).
# ---------------------------------------------------------------------------

ctrl <- nls.control(maxiter = 200, tol = 1e-6, minFactor = 1 / 2^20)

# ---- S036: unpaired t-test with a 1-value group ---------------------------
s036 <- list(
  id = "S036", label = "ttestUnpaired with a 1-value group", verdict = "PASS",
  reqs = list(list(method = "ttestUnpaired",
                   params = list(a = I(c(5.2)), b = c(4.1, 4.9, 4.4, 4.8)))),
  check = function(r) {
    msg <- expect_err(r[[1L]], "'a' must contain at least 2 non-missing value(s)",
                      "S036")
    check(TRUE, sprintf("graceful error: %s", msg))
  }
)

# ---- S037: unpaired t-test, 3 vs 20 subjects ------------------------------
s037_a <- c(5.1, 4.9, 5.4)
s037_b <- c(4.2, 4.5, 4.0, 4.8, 4.3, 4.1, 4.4, 4.7, 4.6, 4.9, 4.0, 4.3, 4.5,
            4.2, 4.6, 4.8, 4.1, 4.4, 4.7, 4.3)
s037 <- list(
  id = "S037", label = "ttestUnpaired 3 vs 20 subjects", verdict = "PASS",
  reqs = list(list(method = "ttestUnpaired", params = list(a = s037_a, b = s037_b))),
  check = function(r) {
    res <- expect_ok(r[[1L]], "S037")
    tt <- t.test(s037_a, s037_b)          # Welch by default
    vt <- var.test(s037_a, s037_b)
    stopifnot(
      close_to(num(res$t), unname(tt$statistic)),
      close_to(num(res$df), unname(tt$parameter)),
      close_to(num(res$p), unname(tt$p.value)),
      close_to(num(res$meanDiff), mean(s037_a) - mean(s037_b)),
      close_to(c(num(res$ciLow), num(res$ciHigh)), as.numeric(tt$conf.int)),
      close_to(num(res$varRatioF), unname(vt$statistic)),
      close_to(num(res$varRatioP), unname(vt$p.value))
    )
    check(TRUE, sprintf(
      "t=%.6g df=%.6g p=%.6g (Welch ref t=%.6g df=%.6g p=%.6g); varRatioF=%.6g p=%.6g (F ref p=%.6g)",
      num(res$t), num(res$df), num(res$p), unname(tt$statistic),
      unname(tt$parameter), unname(tt$p.value),
      num(res$varRatioF), num(res$varRatioP), unname(vt$p.value)))
  }
)

# ---- S038: zero-variance t-tests ------------------------------------------
s038 <- list(
  id = "S038", label = "t-tests where every value is identical", verdict = "PASS",
  reqs = list(
    list(method = "ttestOne", params = list(values = rep(5, 6), mu = 5)),
    list(method = "ttestUnpaired", params = list(a = rep(5, 4), b = rep(6, 5))),
    list(method = "ttestUnpaired", params = list(a = rep(5, 4), b = rep(5, 5))),
    list(method = "ttestPaired", params = list(a = c(5, 5, 5, 5), b = c(4, 4, 4, 4)))
  ),
  check = function(r) {
    m1 <- expect_err(r[[1L]], "the values have zero variance", "S038 one-sample")
    m2 <- expect_err(r[[2L]], "data are essentially constant", "S038 unpaired differing constants")
    m3 <- expect_err(r[[3L]], "data are essentially constant", "S038 unpaired identical constants")
    m4 <- expect_err(r[[4L]], "the paired differences have zero variance", "S038 paired")
    check(TRUE, sprintf("graceful errors: one-sample/paired zero variance; unpaired '%s' / '%s'",
                        m2, m3))
  }
)

# ---- S039: paired test with unequal lengths --------------------------------
s039 <- list(
  id = "S039", label = "ttestPaired with unequal lengths", verdict = "PASS",
  reqs = list(
    list(method = "ttestPaired", params = list(a = 1:5, b = 1:4)),
    list(method = "ttestPaired",
         params = list(a = c(1, 2, NA, 4, 5), b = c(2, 1, 9, 6, 7)))
  ),
  check = function(r) {
    m1 <- expect_err(r[[1L]], "'a' and 'b' must have the same length", "S039 unequal")
    res <- expect_ok(r[[2L]], "S039 complete pairs")
    keep <- !is.na(c(1, 2, NA, 4, 5))
    a <- c(1, 2, 4, 5); b <- c(2, 1, 6, 7)
    tt <- t.test(a, b, paired = TRUE)
    stopifnot(
      close_to(num(res$t), unname(tt$statistic)),
      close_to(num(res$df), unname(tt$parameter)),
      close_to(num(res$p), unname(tt$p.value)),
      close_to(num(res$meanDiff), mean(a - b))
    )
    check(TRUE, sprintf(
      "unequal lengths -> '%s'; NA-pair handling: t=%.6g df=%.4g p=%.6g (ref t=%.6g)",
      m1, num(res$t), num(res$df), num(res$p), unname(tt$statistic)))
  }
)

# ---- S040: Wilcoxon with all ties ------------------------------------------
s040 <- list(
  id = "S040", label = "Wilcoxon with all ties", verdict = "PASS",
  reqs = list(
    list(method = "wilcoxonRankSum", params = list(a = rep(2, 4), b = rep(2, 5))),
    list(method = "wilcoxonSigned", params = list(a = c(1, 2, 3, 4), b = c(1, 2, 3, 4))),
    list(method = "wilcoxonRankSum", params = list(a = rep(2, 4), b = rep(2, 5), exact = TRUE))
  ),
  check = function(r) {
    ref_rs <- suppressWarnings(wilcox.test(rep(2, 4), rep(2, 5)))
    ref_sg <- suppressWarnings(wilcox.test(c(1, 2, 3, 4), c(1, 2, 3, 4), paired = TRUE))
    ref_ex <- suppressWarnings(wilcox.test(rep(2, 4), rep(2, 5), exact = TRUE))
    res1 <- expect_ok(r[[1L]], "S040 rank-sum")
    res2 <- expect_ok(r[[2L]], "S040 signed")
    res3 <- expect_ok(r[[3L]], "S040 rank-sum exact")
    stopifnot(
      close_to(num(res1$u), unname(ref_rs$statistic)),
      close_to(num(res1$w), unname(ref_rs$statistic) + 4 * 5 / 2),
      close_to(num(res1$p), unname(ref_rs$p.value)),
      close_to(num(res2$v), unname(ref_sg$statistic)),
      close_to(num(res2$p), unname(ref_sg$p.value)),
      close_to(num(res3$p), unname(ref_ex$p.value))
    )
    check(TRUE, sprintf(
      "rank-sum u=%.6g w=%.6g p=%.6g; signed v=%.6g p=%.6g; exact p=%.6g (all match R)",
      num(res1$u), num(res1$w), num(res1$p), num(res2$v), num(res2$p), num(res3$p)))
  }
)

# ---- S041: one-way ANOVA with only 2 groups --------------------------------
s041_g <- list(
  list(name = "A", values = c(5.1, 4.9, 5.4, 5.0)),
  list(name = "B", values = c(6.1, 6.4, 5.9, 6.2))
)
s041 <- list(
  id = "S041", label = "anovaOne with only 2 groups", verdict = "PASS",
  reqs = list(list(method = "anovaOne", params = list(groups = s041_g, ciWidth = 95))),
  check = function(r) {
    res <- expect_ok(r[[1L]], "S041")
    vals <- unlist(lapply(s041_g, function(g) g$values))
    grp <- factor(rep(c("A", "B"), each = 4), levels = c("A", "B"))
    fit <- aov(vals ~ grp)
    tab <- summary(fit)[[1L]]
    tk <- TukeyHSD(fit, "grp")$grp
    stopifnot(
      close_to(num(res$f), unname(tab[1L, "F value"])),
      close_to(num(res$df1), unname(tab[1L, "Df"])),
      close_to(num(res$df2), unname(tab[2L, "Df"])),
      close_to(num(res$p), unname(tab[1L, "Pr(>F)"])),
      length(res$tukey) == 1L,
      close_to(num(res$tukey[[1L]]$diff), unname(tk[1L, "diff"])),
      close_to(num(res$tukey[[1L]]$pAdj), unname(tk[1L, "p adj"])),
      close_to(c(num(res$tukey[[1L]]$ciLow), num(res$tukey[[1L]]$ciHigh)),
               unname(tk[1L, c("lwr", "upr")]))
    )
    check(TRUE, sprintf(
      "F=%.6g df1=%.4g df2=%.4g p=%.6g (ref F=%.6g p=%.6g); Tukey diff=%.6g pAdj=%.6g",
      num(res$f), num(res$df1), num(res$df2), num(res$p),
      unname(tab[1L, "F value"]), unname(tab[1L, "Pr(>F)"]),
      num(res$tukey[[1L]]$diff), num(res$tukey[[1L]]$pAdj)))
  }
)

# ---- S042: ANOVA with an empty group ---------------------------------------
s042 <- list(
  id = "S042", label = "anovaOne with an empty / all-NA group", verdict = "PASS",
  reqs = list(
    list(method = "anovaOne",
         params = list(groups = list(list(name = "A", values = c(1, 2)),
                                     list(name = "B", values = numeric())))),
    list(method = "anovaOne",
         params = list(groups = list(list(name = "A", values = c(1, 2)),
                                     list(name = "B", values = c(NA, NA)))))
  ),
  check = function(r) {
    m1 <- expect_err(r[[1L]], "must contain at least 1 non-missing value(s)", "S042 empty")
    m2 <- expect_err(r[[2L]], "must contain at least 1 non-missing value(s)", "S042 all-NA")
    check(TRUE, sprintf("graceful errors (empty and all-NA group): %s", m1))
  }
)

# ---- S043: two-way ANOVA, unbalanced design --------------------------------
s043_y <- c(1, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13)
s043_a <- c(rep("lo", 5), rep("hi", 9))
s043_b <- c(rep("ctrl", 3), rep("trt", 2), rep("ctrl", 4), rep("trt", 5))
s043 <- list(
  id = "S043", label = "anovaTwo unbalanced design", verdict = "PASS",
  reqs = list(list(method = "anovaTwo",
                   params = list(values = s043_y, factorA = s043_a, factorB = s043_b))),
  check = function(r) {
    res <- expect_ok(r[[1L]], "S043")
    fit <- aov(s043_y ~ factor(s043_a) * factor(s043_b))
    tab <- anova(fit)
    src <- vapply(res$rows, function(z) chr(z$source), character(1))
    stopifnot(identical(src, c("A", "B", "A:B interaction", "Residuals")))
    for (i in seq_len(3L)) {
      stopifnot(
        close_to(num(res$rows[[i]]$df), unname(tab[i, "Df"])),
        close_to(num(res$rows[[i]]$ss), unname(tab[i, "Sum Sq"])),
        close_to(num(res$rows[[i]]$ms), unname(tab[i, "Mean Sq"])),
        close_to(num(res$rows[[i]]$f), unname(tab[i, "F value"])),
        close_to(num(res$rows[[i]]$p), unname(tab[i, "Pr(>F)"]))
      )
    }
    stopifnot(
      close_to(num(res$rows[[4L]]$df), unname(tab[4L, "Df"])),
      close_to(num(res$rows[[4L]]$ss), unname(tab[4L, "Sum Sq"])),
      close_to(num(res$r2), summary.lm(fit)$r.squared)
    )
    check(TRUE, sprintf(
      "type-I SS match aov(y ~ A*B): A SS=%.6g p=%.3g, B SS=%.6g p=%.6g, A:B SS=%.6g p=%.4g, resid SS=%.5g df=%.4g, r2=%.6g",
      num(res$rows[[1]]$ss), num(res$rows[[1]]$p),
      num(res$rows[[2]]$ss), num(res$rows[[2]]$p),
      num(res$rows[[3]]$ss), num(res$rows[[3]]$p),
      num(res$rows[[4]]$ss), num(res$rows[[4]]$df), num(res$r2)))
  }
)

# ---- S044: two-way with replication but missing cells ----------------------
s044_y <- 1:9
s044_a <- c(rep("lo", 3), rep("hi", 6))
s044_b <- c(rep("ctrl", 6), rep("trt", 3))
s044 <- list(
  id = "S044", label = "anovaTwo with a missing cell", verdict = "FIXED",
  reqs = list(
    list(method = "anovaTwo",
         params = list(values = s044_y, factorA = s044_a, factorB = s044_b)),
    list(method = "anovaTwo",
         params = list(values = s044_y, factorA = s044_a, factorB = s044_b,
                       replication = "none"))
  ),
  check = function(r) {
    res_auto <- expect_ok(r[[1L]], "S044 auto")
    res_add <- expect_ok(r[[2L]], "S044 additive")
    fit_add <- aov(s044_y ~ factor(s044_a) + factor(s044_b))
    tab <- anova(fit_add)
    src <- vapply(res_auto$rows, function(z) chr(z$source), character(1))
    stopifnot(identical(src, c("A", "B", "Residuals")))
    for (i in seq_len(3L)) {
      stopifnot(
        close_to(num(res_auto$rows[[i]]$df), unname(tab[i, "Df"])),
        close_to(num(res_auto$rows[[i]]$ss), unname(tab[i, "Sum Sq"]))
      )
    }
    # The additive variant must report identical numbers and no note.
    src_add <- vapply(res_add$rows, function(z) chr(z$source), character(1))
    stopifnot(identical(src_add, src), is_null(res_add$note))
    stopifnot(!is_null(res_auto$note), grepl("cells are empty", chr(res_auto$note)))
    check(TRUE, sprintf(
      "the inestimable A:B row is dropped with a note; SS A=%.5g B=%.5g resid=%.5g df=%.4g match aov(y~A+B)",
      num(res_auto$rows[[1]]$ss), num(res_auto$rows[[2]]$ss),
      num(res_auto$rows[[3]]$ss), num(res_auto$rows[[3]]$df)))
  }
)

# ---- S045: repeated measures, subject missing one timepoint ----------------
s045_groups <- list(
  list(name = "T1", values = c(5.1, 4.8, 5.5, 4.9, 5.2, 5.0)),
  list(name = "T2", values = c(6.0, 5.9, 6.4, 6.1, 6.3, NA)),
  list(name = "T3", values = c(7.2, 7.0, 7.5, 7.1, 7.4, 7.3))
)
s045 <- list(
  id = "S045", label = "anovaRepeated with a subject missing one timepoint",
  verdict = "FIXED",
  reqs = list(list(method = "anovaRepeated",
                   params = list(groups = s045_groups,
                                 subjectIds = paste0("S", 1:6)))),
  check = function(r) {
    res <- expect_ok(r[[1L]], "S045")
    wide <- cbind(s045_groups[[1]]$values[1:5], s045_groups[[2]]$values[1:5],
                  s045_groups[[3]]$values[1:5])
    long <- data.frame(
      value = as.numeric(t(wide)),
      measure = factor(rep(c("T1", "T2", "T3"), times = 5), levels = c("T1", "T2", "T3")),
      subject = factor(rep(paste0("S", 1:5), each = 3))
    )
    fit <- aov(value ~ measure + Error(subject / measure), data = long)
    within_tab <- NULL
    for (stratum in summary(fit)) {
      for (tab in stratum) {
        if ("measure" %in% trimws(rownames(tab))) within_tab <- tab
      }
    }
    f_row <- match("measure", trimws(rownames(within_tab)))
    r_row <- match("Residuals", trimws(rownames(within_tab)))
    stopifnot(
      close_to(num(res$f), unname(within_tab[f_row, "F value"])),
      close_to(num(res$df1), unname(within_tab[f_row, "Df"])),
      close_to(num(res$df2), unname(within_tab[r_row, "Df"])),
      close_to(num(res$p), unname(within_tab[f_row, "Pr(>F)"])),
      !is_null(res$note), grepl("S6", chr(res$note))
    )
    check(TRUE, sprintf(
      "S6 dropped; F=%.6g df1=%.4g df2=%.4g p=%.3g (ref F=%.6g p=%.3g); note='%s'",
      num(res$f), num(res$df1), num(res$df2), num(res$p),
      unname(within_tab[f_row, "F value"]), unname(within_tab[f_row, "Pr(>F)"]),
      chr(res$note)))
  }
)

# ---- S046: Friedman with missing values ------------------------------------
s046 <- list(
  id = "S046", label = "friedman with missing values", verdict = "FIXED",
  reqs = list(list(method = "friedman",
                   params = list(groups = s045_groups, subjectIds = paste0("S", 1:6)))),
  check = function(r) {
    res <- expect_ok(r[[1L]], "S046")
    wide <- cbind(s045_groups[[1]]$values[1:5], s045_groups[[2]]$values[1:5],
                  s045_groups[[3]]$values[1:5])
    ref <- friedman.test(wide)
    stopifnot(
      close_to(num(res$chi2), unname(ref$statistic)),
      close_to(num(res$df), unname(ref$parameter)),
      close_to(num(res$p), unname(ref$p.value)),
      close_to(num(res$nSubjects), 5),
      !is_null(res$note), grepl("S6", chr(res$note))
    )
    check(TRUE, sprintf(
      "chi2=%.6g df=%.4g p=%.6g (ref chi2=%.6g p=%.6g), nSubjects=%.4g; note='%s'",
      num(res$chi2), num(res$df), num(res$p),
      unname(ref$statistic), unname(ref$p.value), num(res$nSubjects), chr(res$note)))
  }
)

# ---- S047: linear regression with n=2 --------------------------------------
s047 <- list(
  id = "S047", label = "linreg with n=2 (saturated, zero residual df)",
  verdict = "GAP-DOCUMENTED",
  reqs = list(list(method = "linreg", params = list(x = c(1, 2), y = c(2, 4)))),
  check = function(r) {
    msg <- expect_err(r[[1L]], "at least 3 complete observations are required", "S047")
    check(TRUE, sprintf("deliberate refusal (no residual df -> no SE/p/CI): %s", msg))
  }
)

# ---- S048: regression with constant X --------------------------------------
s048 <- list(
  id = "S048", label = "linreg with constant X", verdict = "PASS",
  reqs = list(list(method = "linreg",
                   params = list(x = rep(3, 5), y = c(1, 2, 3, 4, 5)))),
  check = function(r) {
    msg <- expect_err(r[[1L]], "'x' must contain at least 2 distinct values", "S048")
    check(TRUE, sprintf("graceful error: %s", msg))
  }
)

# ---- S049: regression with a single leverage-1 outlier ---------------------
s049_x <- c(0, rep(1, 5))
s049_y <- c(100, 2.1, 1.9, 2.0, 2.2, 1.8)
s049 <- list(
  id = "S049", label = "linreg with a single leverage-1 outlier", verdict = "PASS",
  reqs = list(list(method = "linreg", params = list(x = s049_x, y = s049_y))),
  check = function(r) {
    res <- expect_ok(r[[1L]], "S049")
    fit <- lm(s049_y ~ s049_x)
    cf <- summary(fit)$coefficients
    ci <- confint(fit)
    lev <- vec(res$diagnostics$leverage)
    cooks <- vec(res$diagnostics$cooksD)
    stopifnot(
      close_to(num(res$intercept), unname(cf[1L, 1L])),
      close_to(num(res$slope), unname(cf[2L, 1L])),
      close_to(num(res$seIntercept), unname(cf[1L, 2L])),
      close_to(num(res$seSlope), unname(cf[2L, 2L])),
      close_to(num(res$f), unname(summary(fit)$fstatistic[1L])),
      close_to(num(res$r2), summary(fit)$r.squared),
      close_to(lev, unname(hatvalues(fit))),
      is_null(res$diagnostics$cooksD[[1L]]),          # lm gives NaN at h=1
      close_to(cooks[2:6], unname(cooks.distance(fit))[2:6]),
      is_null(res$diagnostics$stdResids[[1L]]),
      close_to(vec(res$residuals), unname(residuals(fit)))
    )
    check(TRUE, sprintf(
      "outlier at x=0 has leverage 1.0, residual 0, Cook's D undefined (JSON null, lm gives NaN); slope=%.6g se=%.6g match lm",
      num(res$slope), num(res$seSlope)))
  }
)

# ---- S050: degree-4 polynomial on exactly 5 points -------------------------
s050 <- list(
  id = "S050", label = "linreg degree-4 on exactly 5 points", verdict = "FIXED",
  reqs = list(list(method = "linreg",
                   params = list(x = 1:5, y = c(1, 4, 9, 16, 25), degree = 4))),
  check = function(r) {
    res <- expect_ok(r[[1L]], "S050")
    fit <- lm(c(1, 4, 9, 16, 25) ~ poly(1:5, 4, raw = TRUE))
    est <- vapply(res$coefTable, function(z) num(z$estimate), numeric(1))
    stopifnot(
      close_to(est, unname(coef(fit)), tol = 1e-6),
      all(vapply(res$coefTable, function(z) is_null(z$se), logical(1))),
      all(vapply(res$coefTable, function(z) is_null(z$p), logical(1))),
      all(vapply(res$coefTable, function(z) is_null(z$ciLow), logical(1))),
      close_to(num(res$df), 0), close_to(num(res$r2), 1),
      is_null(res$r2Adj), is_null(res$f), is_null(res$p),
      length(res$curve$x) == 100L
    )
    check(TRUE, sprintf(
      "saturated fit: estimates match lm (x^2 coef=%.6g), df=%.4g, r2=%.4g, all SE/t/p/CI null; zero-df path no longer calls qt(df=0) (no NaN warning)",
      est[3L], num(res$df), num(res$r2)))
  }
)

# ---- S051: weighted regression containing a zero weight --------------------
s051 <- list(
  id = "S051", label = "linreg with a zero weight", verdict = "GAP-DOCUMENTED",
  reqs = list(list(method = "linreg",
                   params = list(x = 1:8, y = c(2.1, 4, 6.2, 7.9, 10.1, 11.8, 14.2, 15.9),
                                 weights = c(1, 1, 2, 2, 3, 3, 4, 0)))),
  check = function(r) {
    msg <- expect_err(r[[1L]], "'weights' must contain only finite positive numbers", "S051")
    check(TRUE, sprintf("deliberate contract (positive weights only, covered by r/test_methods.R): %s", msg))
  }
)

# ---- S052: 4PL on decreasing data ------------------------------------------
s052_x <- c(0.01, 0.03, 0.1, 0.3, 1, 3, 10)
s052_y <- c(96, 94, 88, 72, 45, 18, 7)
s052 <- list(
  id = "S052", label = "nlreg fourPL on decreasing data", verdict = "FIXED",
  reqs = list(list(method = "nlreg",
                   params = list(x = s052_x, y = s052_y, model = "fourPL", ciWidth = 95))),
  check = function(r) {
    res <- expect_ok(r[[1L]], "S052")
    lx <- log10(s052_x)
    ref <- nls(s052_y ~ SSfpl(lx, A, B, xmid, scal), control = ctrl)
    est <- vapply(res$params, function(z) num(z$estimate), numeric(1))
    stopifnot(
      isTRUE(res$converged),
      identical(vapply(res$params, function(z) chr(z$name), character(1)),
                c("A", "B", "xmid", "scal")),
      close_to(est, unname(coef(ref)), tol = 1e-4),
      close_to(vec(res$fitted), unname(fitted(ref)), tol = 1e-4),
      close_to(num(res$r2), 1 - sum(residuals(ref)^2) / sum((s052_y - mean(s052_y))^2), tol = 1e-4),
      !is_null(res$note), grepl("log10(dose) scale", chr(res$note), fixed = TRUE)
    )
    check(TRUE, sprintf(
      "converged on the log10-dose scale: A=%.5g B=%.5g xmid=%.5g scal=%.5g (ref %.5g/%.5g/%.5g/%.5g), r2=%.6g; note present",
      est[1], est[2], est[3], est[4], unname(coef(ref)[1]), unname(coef(ref)[2]),
      unname(coef(ref)[3]), unname(coef(ref)[4]), num(res$r2)))
  }
)

# ---- S053: 4PL containing x=0 ----------------------------------------------
s053_x <- c(0, 0.1, 0.3, 1, 3, 10, 30, 100)
s053_y <- c(5.0, 5.4, 7.0, 15.0, 45.0, 78.0, 91.0, 95.0)
s053 <- list(
  id = "S053", label = "nlreg fourPL containing x=0", verdict = "FIXED",
  reqs = list(list(method = "nlreg",
                   params = list(x = s053_x, y = s053_y, model = "fourPL", ciWidth = 95))),
  check = function(r) {
    res <- expect_ok(r[[1L]], "S053")
    lx <- log10(s053_x)
    lx[1L] <- log10(0.1) - 1     # zero dose -> one decade below the smallest positive
    ref <- nls(s053_y ~ SSfpl(lx, A, B, xmid, scal), control = ctrl)
    est <- vapply(res$params, function(z) num(z$estimate), numeric(1))
    stopifnot(
      isTRUE(res$converged),
      close_to(est, unname(coef(ref)), tol = 1e-4),
      close_to(vec(res$fitted), unname(fitted(ref)), tol = 1e-4),
      !is_null(res$note), grepl("log10(dose) scale", chr(res$note), fixed = TRUE)
    )
    check(TRUE, sprintf(
      "converged on the log10-dose scale (x=0 placed at log10(0.1)-1): A=%.5g B=%.5g xmid=%.5g (EC50=%.4g) scal=%.5g; note present",
      est[1], est[2], est[3], 10^est[3], est[4]))
  }
)

# ---- S054: customFit with unidentifiable parameters -------------------------
s054 <- list(
  id = "S054", label = "customFit with unidentifiable parameters", verdict = "PASS",
  reqs = list(
    list(method = "customFit",
         params = list(x = 1:8, y = c(2.1, 4, 6.2, 7.9, 10.1, 11.8, 14.2, 15.9),
                       equation = "a*x + b*x", starts = list(a = 1, b = 1))),
    list(method = "customFit",
         params = list(x = 1:4, y = c(1, 3, 2, 5),
                       equation = "a + b*x + c*x^2 + d*x^3",
                       starts = list(a = 1, b = 1, c = 1, d = 1)))
  ),
  check = function(r) {
    m1 <- expect_err(r[[1L]], "the custom equation did not converge", "S054 unidentifiable")
    res <- expect_ok(r[[2L]], "S054 saturated")
    ref <- lm(c(1, 3, 2, 5) ~ poly(1:4, 3, raw = TRUE))
    est <- vapply(res$params, function(z) num(z$estimate), numeric(1))
    stopifnot(
      isTRUE(res$converged), close_to(num(res$r2), 1),
      close_to(est, unname(coef(ref)), tol = 1e-6),
      all(vapply(res$params, function(z) is_null(z$se), logical(1)))
    )
    check(TRUE, sprintf(
      "unidentifiable a*x+b*x -> '%s'; saturated 4-param/4-point control fits exactly (r2=%.4g, SE null as df=0)",
      m1, num(res$r2)))
  }
)

# ---- S055: Cox with everything censored ------------------------------------
s055 <- list(
  id = "S055", label = "cox with everything censored", verdict = "FIXED",
  reqs = list(list(method = "cox",
                   params = list(time = c(5, 8, 12, 20, 30, 45),
                                 status = c(0, 0, 0, 0, 0, 0),
                                 groups = c("A", "A", "A", "B", "B", "B")))),
  check = function(r) {
    msg <- expect_err(r[[1L]], "no events: every observation is censored", "S055")
    check(TRUE, sprintf("previously returned ok=true with NA coefficients and logrankP=1; now: %s", msg))
  }
)

# ---- S056: Cox with simultaneous events ------------------------------------
s056_t <- c(5, 5, 5, 8, 12, 12, 20, 20, 30, 45)
s056_s <- c(1, 1, 1, 0, 1, 1, 1, 0, 1, 0)
s056_g <- c("A", "A", "B", "A", "B", "A", "B", "B", "A", "B")
s056 <- list(
  id = "S056", label = "cox with simultaneous events (ties)", verdict = "PASS",
  reqs = list(list(method = "cox",
                   params = list(time = s056_t, status = s056_s, groups = s056_g))),
  check = function(r) {
    suppressPackageStartupMessages(suppressWarnings(library(survival)))
    res <- expect_ok(r[[1L]], "S056")
    d <- data.frame(time = s056_t, status = s056_s, group = factor(s056_g))
    fit <- coxph(Surv(time, status) ~ group, data = d)
    cf <- summary(fit)$coefficients
    lr <- survdiff(Surv(time, status) ~ group, data = d)
    row <- res$coefTable[[1L]]
    stopifnot(
      chr(row$name) == "groupB",
      close_to(num(row$coef), unname(cf[1L, 1L])),
      close_to(num(row$expCoef), unname(cf[1L, 2L])),
      close_to(num(row$se), unname(cf[1L, 3L])),
      close_to(num(row$z), unname(cf[1L, 4L])),
      close_to(num(row$p), unname(cf[1L, 5L])),
      close_to(num(res$concordance), unname(summary(fit)$concordance[["C"]])),
      close_to(num(res$nEvent), 7),
      close_to(num(res$logrankP),
               pchisq(unname(lr$chisq), length(lr$n) - 1L, lower.tail = FALSE))
    )
    check(TRUE, sprintf(
      "Efron ties: coef=%.6g HR=%.6g p=%.6g (ref %.6g/%.6g/%.6g), concordance=%.6g, logrankP=%.6g (ref %.6g)",
      num(row$coef), num(row$expCoef), num(row$p), unname(cf[1L, 1L]),
      unname(cf[1L, 2L]), unname(cf[1L, 5L]), num(res$concordance),
      num(res$logrankP), pchisq(unname(lr$chisq), 1, lower.tail = FALSE)))
  }
)

# ---- S057: Kaplan-Meier with a 1-subject group -----------------------------
s057_t <- c(10, 5, 8, 12, 15)
s057_s <- c(1, 1, 0, 1, 1)
s057_g <- c("Solo", "A", "A", "A", "A")
s057 <- list(
  id = "S057", label = "survival with a 1-subject group", verdict = "PASS",
  reqs = list(list(method = "survival",
                   params = list(time = s057_t, status = s057_s, groups = s057_g))),
  check = function(r) {
    suppressPackageStartupMessages(suppressWarnings(library(survival)))
    res <- expect_ok(r[[1L]], "S057")
    d <- data.frame(time = s057_t, status = s057_s, group = factor(s057_g, levels = c("Solo", "A")))
    sf <- survfit(Surv(time, status) ~ group, data = d)
    ends <- cumsum(as.integer(sf$strata))
    starts <- c(1L, head(ends, -1L) + 1L)
    ref_names <- sub("^[^=]*=", "", names(sf$strata))
    stopifnot(identical(vapply(res$curves, function(z) chr(z$name), character(1)), ref_names))
    for (i in seq_along(ref_names)) {
      idx <- starts[i]:ends[i]
      stopifnot(
        close_to(vec(res$curves[[i]]$times), unname(sf$time[idx])),
        close_to(vec(res$curves[[i]]$surv), unname(sf$surv[idx])),
        identical(as.integer(unlist(res$curves[[i]]$nCensor)), as.integer(sf$n.censor[idx])),
        close_to(vec(res$atRisk[[i]]$atRisk), unname(sf$n.risk[idx]))
      )
    }
    lr <- survdiff(Surv(time, status) ~ group, data = d)
    med_a <- summary(survfit(Surv(time, status) ~ 1, data = d[d$group == "A", ]))$table["median"]
    stopifnot(
      close_to(num(res$medians[[1]]$median), 10),   # single event at t=10
      close_to(num(res$medians[[2]]$median), unname(med_a)),
      close_to(num(res$logrank$chisq), unname(lr$chisq)),
      close_to(num(res$logrank$p), pchisq(unname(lr$chisq), 1, lower.tail = FALSE))
    )
    check(TRUE, sprintf(
      "Solo curve (t=10, surv=0, atRisk=1) and A curve match survfit; medians 10/12; logrank chisq=%.6g p=%.6g",
      num(res$logrank$chisq), num(res$logrank$p)))
  }
)

# ---- S058: contingency with a zero margin row/column -----------------------
s058 <- list(
  id = "S058", label = "contingency / fisherRxC with a zero margin", verdict = "FIXED",
  reqs = list(
    list(method = "contingency", params = list(matrix = matrix(c(0, 0, 10, 20), 2, byrow = TRUE))),
    list(method = "fisherRxC", params = list(matrix = matrix(c(0, 0, 10, 20), 2, byrow = TRUE))),
    list(method = "contingency", params = list(matrix = matrix(c(0, 10, 0, 20), 2, byrow = TRUE))),
    list(method = "fisherRxC", params = list(matrix = matrix(c(0, 10, 0, 20), 2, byrow = TRUE)))
  ),
  check = function(r) {
    m1 <- expect_err(r[[1L]], "a row or column margin is zero", "S058 chi2 zero row")
    m2 <- expect_err(r[[2L]], "a row or column margin is zero", "S058 fisher zero row")
    m3 <- expect_err(r[[3L]], "a row or column margin is zero", "S058 chi2 zero col")
    m4 <- expect_err(r[[4L]], "a row or column margin is zero", "S058 fisher zero col")
    check(TRUE, sprintf(
      "previously chi2=null/df=1 and vacuous Fisher p=1 leaked through; now all four requests fail gracefully ('%s')",
      m1))
  }
)

# ---- S059: Fisher exact on tiny counts -------------------------------------
s059_m <- matrix(c(1, 3, 5, 2), 2, byrow = TRUE)
s059 <- list(
  id = "S059", label = "Fisher exact on tiny counts (n<20)", verdict = "FIXED",
  reqs = list(
    list(method = "fisherRxC", params = list(matrix = s059_m)),
    list(method = "contingency", params = list(matrix = s059_m))
  ),
  check = function(r) {
    res_f <- expect_ok(r[[1L]], "S059 fisherRxC")
    res_c <- expect_ok(r[[2L]], "S059 contingency")
    ft <- fisher.test(s059_m)
    ct <- suppressWarnings(chisq.test(s059_m))
    stopifnot(
      close_to(num(res_f$p), unname(ft$p.value)),
      close_to(num(res_f$oddsRatio), unname(ft$estimate)),
      close_to(c(num(res_f$ciLow), num(res_f$ciHigh)), unname(ft$conf.int)),
      close_to(num(res_c$chi2), unname(ct$statistic)),
      close_to(num(res_c$p), unname(ct$p.value)),
      close_to(num(res_c$fisher$p), unname(ft$p.value)),
      !is_null(res_c$note), grepl("below 5", chr(res_c$note))
    )
    check(TRUE, sprintf(
      "Fisher p=%.6g OR=%.6g (ref %.6g/%.6g); chi2=%.6g p=%.6g with small-expected note (min expected %.4g < 5)",
      num(res_f$p), num(res_f$oddsRatio), unname(ft$estimate), unname(ft$p.value),
      num(res_c$chi2), num(res_c$p), min(ct$expected)))
  }
)

# ---- S060: ROC where all values are identical ------------------------------
s060_v <- rep(5, 10)
s060_s <- c(0, 0, 0, 0, 0, 1, 1, 1, 1, 1)
s060 <- list(
  id = "S060", label = "roc where all values are identical", verdict = "PASS",
  reqs = list(list(method = "roc", params = list(values = s060_v, status = s060_s))),
  check = function(r) {
    res <- expect_ok(r[[1L]], "S060")
    pos <- s060_v[s060_s == 1]; neg <- s060_v[s060_s == 0]
    auc_mw <- mean(outer(pos, neg, function(p, n) (p > n) + 0.5 * (p == n)))
    # Hanley-McNeil SE, computed independently of the runner.
    auc <- auc_mw
    q1 <- auc / (2 - auc); q2 <- 2 * auc^2 / (1 + auc)
    var_se <- (auc * (1 - auc) + 4 * (q1 - auc^2) + 4 * (q2 - auc^2)) / 25
    se <- sqrt(var_se)
    stopifnot(
      close_to(num(res$auc), auc_mw),
      close_to(num(res$aucSe), se),
      close_to(c(num(res$aucCiLow), num(res$aucCiHigh)), auc + c(-1, 1) * qnorm(0.975) * se),
      close_to(num(res$sensitivity), 1), close_to(num(res$specificity), 0),
      close_to(num(res$threshold), 5),
      length(res$curve) == 1L
    )
    check(TRUE, sprintf(
      "degenerate marker: AUC=%.6g (Mann-Whitney ref %.6g), SE=%.6g (Hanley ref %.6g), sens=1 spec=0 at the only threshold",
      num(res$auc), auc_mw, num(res$aucSe), se))
  }
)

cases <- list(s036, s037, s038, s039, s040, s041, s042, s043, s044, s045,
              s046, s047, s048, s049, s050, s051, s052, s053, s054, s055,
              s056, s057, s058, s059, s060)

# ---------------------------------------------------------------------------
# Send every request through the real stdio protocol in one runner process.
# ---------------------------------------------------------------------------
requests <- unlist(lapply(cases, function(cs) {
  vapply(seq_along(cs$reqs), function(i) {
    toJSON(list(id = i, method = cs$reqs[[i]]$method, params = cs$reqs[[i]]$params),
           auto_unbox = TRUE, digits = NA, na = "null")
  }, character(1))
}), use.names = FALSE)

req_file <- tempfile(fileext = ".jsonl")
resp_file <- tempfile(fileext = ".jsonl")
err_file <- tempfile(fileext = ".log")
writeLines(requests, req_file)
status <- system2("Rscript", shQuote(runner),
                  stdin = req_file, stdout = resp_file, stderr = err_file)
if (status != 0L) {
  cat("FATAL: R runner exited with status", status, "\n")
  cat(readLines(err_file), sep = "\n")
  quit(status = 1L)
}
response_lines <- readLines(resp_file)
stderr_text <- paste(readLines(err_file, warn = FALSE), collapse = "\n")
if (length(response_lines) != length(requests)) {
  cat(sprintf("FATAL: %d requests but %d responses\n",
              length(requests), length(response_lines)))
  quit(status = 1L)
}
responses <- lapply(response_lines, function(line) fromJSON(line, simplifyVector = FALSE))

# Split the flat response list back per case.
cursor <- 1L
results <- list()
for (cs in cases) {
  k <- length(cs$reqs)
  results[[cs$id]] <- responses[cursor:(cursor + k - 1L)]
  cursor <- cursor + k
}

# Regression guard: no NaN leakage warnings on stderr from any case.
stderr_bad <- grepl("NaNs produced", stderr_text)

# ---------------------------------------------------------------------------
# Run the checks and report.
# ---------------------------------------------------------------------------
cat("darkn QA batch C (S036-S060) - protocol-level run against r/darkn.R\n")
cat(sprintf("runner: %s, %d requests\n\n", runner, length(requests)))

passed <- 0L; failed <- 0L
verdict_counts <- c("PASS" = 0L, "FIXED" = 0L, "GAP-DOCUMENTED" = 0L)
for (cs in cases) {
  detail <- tryCatch(cs$check(results[[cs$id]]), error = function(e) {
    list(ok = FALSE, detail = conditionMessage(e))
  })
  if (detail$ok && !stderr_bad) {
    passed <- passed + 1L
    verdict_counts[[cs$verdict]] <- verdict_counts[[cs$verdict]] + 1L
    cat(sprintf("%s %-15s %s\n", cs$id, cs$verdict, detail$detail))
  } else {
    failed <- failed + 1L
    cat(sprintf("%s FAIL         %s\n", cs$id, detail$detail))
    if (stderr_bad) cat("      (runner stderr contained 'NaNs produced')\n")
  }
}

cat("\n----\n")
cat(sprintf("verified: %d   failed: %d\n", passed, failed))
cat(sprintf("verdicts: PASS=%d  FIXED=%d  GAP-DOCUMENTED=%d\n",
            verdict_counts[["PASS"]], verdict_counts[["FIXED"]],
            verdict_counts[["GAP-DOCUMENTED"]]))
if (nzchar(stderr_text)) {
  cat("runner stderr (informational):\n")
  cat(stderr_text, "\n")
}
quit(status = if (failed == 0L) 0L else 1L)
