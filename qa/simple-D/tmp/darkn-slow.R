#!/usr/bin/env Rscript
# darkn R runner: newline-delimited JSON-RPC over stdio.
#
# Request:  {"id": N, "method": "...", "params": {...}}
# Response: {"id": N, "ok": true, "result": ...}
#        or {"id": N, "ok": false, "error": "..."}
#
# Base R (stats) + the recommended survival package + jsonlite. Methods are
# registered in `registry`; protocol handling lives at the bottom of the file.

suppressWarnings(suppressMessages(library(jsonlite)))

registry <- new.env(parent = emptyenv())

register_method <- function(name, handler) {
  assign(name, handler, envir = registry)
}

# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

# Scalar JSON values are wrapped explicitly; atomic vectors stay vectors and
# therefore serialize as arrays with auto_unbox = FALSE.
sc <- function(x) {
  if (length(x) != 1L) {
    stop("internal error: attempted to serialize a non-scalar as a scalar", call. = FALSE)
  }
  if (is.factor(x)) {
    x <- as.character(x)
  }
  if ((is.numeric(x) || is.integer(x)) && !is.finite(x)) {
    x <- if (is.integer(x)) NA_integer_ else NA_real_
  }
  jsonlite::unbox(x)
}

na_sc <- function() {
  sc(NA_real_)
}

num_vec <- function(x) {
  x <- suppressWarnings(as.numeric(x))
  x[!is.finite(x)] <- NA_real_
  unname(x)
}

method_error <- function(ctx, msg) {
  stop(sprintf("%s: %s", ctx, msg), call. = FALSE)
}

as_numeric_input <- function(x, arg, ctx) {
  bad <- function() {
    method_error(ctx, sprintf("'%s' must be a numeric vector", arg))
  }

  if (is.null(x)) {
    bad()
  }

  if (is.list(x)) {
    if (length(x) == 0L) {
      return(numeric())
    }
    out <- numeric(length(x))
    for (i in seq_along(x)) {
      el <- x[[i]]
      if (is.null(el)) {
        out[i] <- NA_real_
      } else if (length(el) == 1L && is.numeric(el)) {
        out[i] <- as.numeric(el)
      } else if (length(el) == 1L && is.logical(el) && is.na(el)) {
        out[i] <- NA_real_
      } else if (length(el) == 1L && is.character(el) &&
                 (is.na(el) || el %in% c("NA", "NaN"))) {
        out[i] <- NA_real_
      } else {
        bad()
      }
    }
    return(out)
  }

  if (is.factor(x) || !(is.numeric(x) || (is.logical(x) && all(is.na(x))))) {
    bad()
  }
  as.numeric(x)
}

as_character_input <- function(x, arg, ctx, allow_empty = TRUE) {
  bad <- function() {
    method_error(ctx, sprintf("'%s' must be a character vector", arg))
  }
  if (is.null(x)) {
    bad()
  }
  if (is.list(x)) {
    if (length(x) == 0L) {
      return(character())
    }
    out <- character(length(x))
    for (i in seq_along(x)) {
      el <- x[[i]]
      if (is.null(el)) {
        out[i] <- NA_character_
      } else if (length(el) == 1L && is.logical(el) && is.na(el)) {
        out[i] <- NA_character_
      } else if (length(el) == 1L && is.character(el)) {
        out[i] <- el
      } else if (length(el) == 1L && is.factor(el)) {
        out[i] <- as.character(el)
      } else {
        bad()
      }
    }
  } else if (is.factor(x)) {
    out <- as.character(x)
  } else if (is.character(x)) {
    out <- x
  } else {
    bad()
  }
  if (!allow_empty && any(!is.na(out) & !nzchar(out))) {
    method_error(ctx, sprintf("'%s' must not contain empty strings", arg))
  }
  out
}

scalar_numeric_param <- function(x, arg, ctx, default = NULL) {
  if (is.null(x)) {
    if (is.null(default)) {
      method_error(ctx, sprintf("'%s' is required", arg))
    }
    return(default)
  }
  if (is.list(x)) {
    if (length(x) != 1L) {
      method_error(ctx, sprintf("'%s' must be one number", arg))
    }
    x <- x[[1L]]
  }
  if (length(x) != 1L || !is.numeric(x) || is.na(x) || !is.finite(x)) {
    method_error(ctx, sprintf("'%s' must be one finite number", arg))
  }
  as.numeric(x)
}

string_param <- function(x, arg, ctx, default = NULL) {
  if (is.null(x)) {
    if (is.null(default)) {
      method_error(ctx, sprintf("'%s' is required", arg))
    }
    return(default)
  }
  if (is.list(x)) {
    if (length(x) != 1L) {
      method_error(ctx, sprintf("'%s' must be one string", arg))
    }
    x <- x[[1L]]
  }
  if (is.factor(x)) {
    x <- as.character(x)
  }
  if (length(x) != 1L || !is.character(x) || is.na(x)) {
    method_error(ctx, sprintf("'%s' must be one string", arg))
  }
  x
}

logical_param <- function(x, arg, ctx, default = FALSE) {
  if (is.null(x)) {
    return(default)
  }
  if (is.list(x)) {
    if (length(x) != 1L) {
      method_error(ctx, sprintf("'%s' must be true or false", arg))
    }
    x <- x[[1L]]
  }
  if (length(x) != 1L || is.na(x) || !is.logical(x)) {
    method_error(ctx, sprintf("'%s' must be true or false", arg))
  }
  isTRUE(x)
}

# Tri-state flag: NULL when absent (the caller keeps its default behaviour),
# otherwise a validated TRUE/FALSE.
optional_logical_param <- function(x, arg, ctx) {
  if (is.null(x)) {
    return(NULL)
  }
  logical_param(x, arg, ctx)
}

p_adjust_method_param <- function(x, arg, ctx, allowed, default) {
  method <- string_param(x, arg, ctx, default = default)
  if (!(method %in% allowed)) {
    method_error(ctx, sprintf(
      "'%s' must be one of: %s", arg, paste(allowed, collapse = ", ")
    ))
  }
  # "fdr" is the stats::p.adjust alias for "bh".
  if (identical(method, "fdr")) method <- "bh"
  method
}

p_adjust_method <- function(method) {
  switch(method,
         bh = "BH", fdr = "BH", by = "BY",
         holm = "holm", hochberg = "hochberg",
         bonferroni = "bonferroni", none = "none",
         "BH")
}

ci_param <- function(params, ctx) {
  width <- scalar_numeric_param(params$ciWidth, "ciWidth", ctx, default = 95)
  if (width <= 0 || width >= 100) {
    method_error(ctx, "'ciWidth' must be greater than 0 and less than 100")
  }
  width / 100
}

tails_param <- function(params, ctx) {
  tails <- scalar_numeric_param(params$tails, "tails", ctx, default = 2)
  if (!(tails %in% c(1, 2))) {
    method_error(ctx, "'tails' must be 1 or 2")
  }
  as.integer(tails)
}

clean_numeric <- function(x, arg, ctx, min_length = 1L) {
  x <- x[!is.na(x)]
  if (any(!is.finite(x))) {
    method_error(ctx, sprintf("'%s' must contain only finite numbers or missing values", arg))
  }
  if (length(x) < min_length) {
    method_error(ctx, sprintf("'%s' must contain at least %d non-missing value(s)", arg, min_length))
  }
  x
}

complete_pair <- function(x, y, ctx, x_arg = "x", y_arg = "y") {
  if (length(x) != length(y)) {
    method_error(ctx, sprintf("'%s' and '%s' must have the same length", x_arg, y_arg))
  }
  if (any(is.infinite(x) | is.infinite(y))) {
    method_error(ctx, "inputs must contain only finite numbers or missing values")
  }
  keep <- !(is.na(x) | is.na(y))
  list(x = x[keep], y = y[keep], n = sum(keep))
}

# One-sided p-values use the direction suggested by the observed effect, as
# there is no separate direction argument in the method contract.
one_or_two_sided_p <- function(p_two_sided, tails) {
  if (tails == 1L) p_two_sided / 2 else p_two_sided
}

# ---------------------------------------------------------------------------
# Descriptive statistics and normality
# ---------------------------------------------------------------------------

register_method("ping", function(params) {
  list(ok = sc(TRUE))
})

register_method("describe", function(params) {
  ctx <- "describe"
  # `x` is accepted as a backwards-compatible alias for the original scaffold.
  raw <- if (!is.null(params$values)) params$values else params$x
  x <- clean_numeric(as_numeric_input(raw, "values", ctx), "values", ctx)
  ci <- ci_param(params, ctx)
  n <- length(x)
  m <- mean(x)
  s <- if (n >= 2L) stats::sd(x) else NA_real_
  sem <- s / sqrt(n)
  probs <- as.numeric(stats::quantile(x, probs = c(0.25, 0.75), names = FALSE, type = 7))

  if (n >= 2L) {
    tq <- stats::qt((1 + ci) / 2, df = n - 1L)
    ci_half <- tq * sem
    ci_low <- m - ci_half
    ci_high <- m + ci_half
  } else {
    ci_low <- NA_real_
    ci_high <- NA_real_
  }

  # The geometric summaries are only defined for strictly positive data.
  if (all(x > 0)) {
    lx <- log(x)
    geo_mean <- exp(mean(lx))
    if (n >= 2L) {
      geo_half <- stats::qt((1 + ci) / 2, df = n - 1L) * stats::sd(lx) / sqrt(n)
      geo_low <- exp(mean(lx) - geo_half)
      geo_high <- exp(mean(lx) + geo_half)
    } else {
      geo_low <- NA_real_
      geo_high <- NA_real_
    }
  } else {
    geo_mean <- NA_real_
    geo_low <- NA_real_
    geo_high <- NA_real_
  }

  list(
    n = sc(as.integer(n)),
    mean = sc(m),
    sd = sc(s),
    sem = sc(sem),
    ciLow = sc(ci_low),
    ciHigh = sc(ci_high),
    median = sc(stats::median(x)),
    p25 = sc(probs[1L]),
    p75 = sc(probs[2L]),
    min = sc(min(x)),
    max = sc(max(x)),
    geoMean = sc(geo_mean),
    geoCiLow = sc(geo_low),
    geoCiHigh = sc(geo_high)
  )
})

register_method("normality", function(params) {
  ctx <- "normality"
  x <- clean_numeric(as_numeric_input(params$values, "values", ctx), "values", ctx)
  n <- length(x)
  if (n < 3L) {
    method_error(ctx, "Shapiro-Wilk requires at least 3 non-missing values")
  }
  if (n > 5000L) {
    method_error(ctx, "Shapiro-Wilk supports at most 5000 non-missing values")
  }
  test <- tryCatch(
    stats::shapiro.test(x),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  list(
    method = sc("Shapiro-Wilk"),
    w = sc(unname(test$statistic)),
    p = sc(unname(test$p.value))
  )
})

# ---------------------------------------------------------------------------
# t-tests and nonparametric two-sample tests
# ---------------------------------------------------------------------------

run_one_sample_t <- function(x, mu, tails, level, ctx) {
  if (length(x) < 2L) {
    method_error(ctx, "at least 2 non-missing values are required")
  }
  if (stats::sd(x) == 0) {
    method_error(ctx, "the values have zero variance")
  }
  test <- tryCatch(
    stats::t.test(x, mu = mu, alternative = "two.sided", conf.level = level),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  ci <- as.numeric(test$conf.int)
  list(
    t = sc(unname(test$statistic)),
    df = sc(unname(test$parameter)),
    p = sc(one_or_two_sided_p(unname(test$p.value), tails)),
    meanDiff = sc(mean(x) - mu),
    ciLow = sc(ci[1L]),
    ciHigh = sc(ci[2L])
  )
}

register_method("ttestOne", function(params) {
  ctx <- "ttestOne"
  x <- clean_numeric(as_numeric_input(params$values, "values", ctx), "values", ctx)
  mu <- scalar_numeric_param(params$mu, "mu", ctx, default = 0)
  tails <- tails_param(params, ctx)
  level <- ci_param(params, ctx)
  exact <- optional_logical_param(params$exact, "exact", ctx)
  result <- run_one_sample_t(x, mu, tails, level, ctx)
  if (!is.null(exact)) {
    result$nonparametric <- companion_wilcoxon(
      "wilcoxonSigned",
      stats::wilcox.test(x, mu = mu, alternative = "two.sided", exact = exact),
      exact, tails
    )
  }
  result
})

register_method("ttestUnpaired", function(params) {
  ctx <- "ttestUnpaired"
  a <- clean_numeric(as_numeric_input(params$a, "a", ctx), "a", ctx, min_length = 2L)
  b <- clean_numeric(as_numeric_input(params$b, "b", ctx), "b", ctx, min_length = 2L)
  welch <- logical_param(params$welch, "welch", ctx, default = TRUE)
  tails <- tails_param(params, ctx)
  level <- ci_param(params, ctx)
  exact <- optional_logical_param(params$exact, "exact", ctx)

  test <- tryCatch(
    stats::t.test(a, b, var.equal = !welch, alternative = "two.sided", conf.level = level),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  ci <- as.numeric(test$conf.int)

  # The variance-ratio test is informative regardless of whether the Welch or
  # Student version of the t-test was requested. Failure of this auxiliary
  # test should not discard an otherwise valid t-test.
  var_test <- tryCatch(
    stats::var.test(a, b, alternative = "two.sided", conf.level = level),
    error = function(err) NULL
  )
  if (is.null(var_test)) {
    var_f <- NA_real_
    var_p <- NA_real_
  } else {
    var_f <- unname(var_test$statistic)
    var_p <- unname(var_test$p.value)
  }

  result <- list(
    t = sc(unname(test$statistic)),
    df = sc(unname(test$parameter)),
    p = sc(one_or_two_sided_p(unname(test$p.value), tails)),
    meanDiff = sc(mean(a) - mean(b)),
    ciLow = sc(ci[1L]),
    ciHigh = sc(ci[2L]),
    varRatioF = sc(var_f),
    varRatioP = sc(var_p)
  )
  if (!is.null(exact)) {
    result$nonparametric <- companion_wilcoxon(
      "wilcoxonRankSum",
      stats::wilcox.test(a, b, paired = FALSE, alternative = "two.sided",
                         exact = exact),
      exact, tails
    )
  }
  result
})

register_method("ttestPaired", function(params) {
  ctx <- "ttestPaired"
  a_raw <- as_numeric_input(params$a, "a", ctx)
  b_raw <- as_numeric_input(params$b, "b", ctx)
  pair <- complete_pair(a_raw, b_raw, ctx, "a", "b")
  if (pair$n < 2L) {
    method_error(ctx, "at least 2 complete pairs are required")
  }
  a <- pair$x
  b <- pair$y
  tails <- tails_param(params, ctx)
  level <- ci_param(params, ctx)
  exact <- optional_logical_param(params$exact, "exact", ctx)
  if (stats::sd(a - b) == 0) {
    method_error(ctx, "the paired differences have zero variance")
  }

  test <- tryCatch(
    stats::t.test(a, b, paired = TRUE, alternative = "two.sided", conf.level = level),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  ci <- as.numeric(test$conf.int)
  result <- list(
    t = sc(unname(test$statistic)),
    df = sc(unname(test$parameter)),
    p = sc(one_or_two_sided_p(unname(test$p.value), tails)),
    meanDiff = sc(mean(a - b)),
    ciLow = sc(ci[1L]),
    ciHigh = sc(ci[2L])
  )
  if (!is.null(exact)) {
    result$nonparametric <- companion_wilcoxon(
      "wilcoxonSigned",
      stats::wilcox.test(a, b, paired = TRUE, alternative = "two.sided",
                         exact = exact),
      exact, tails
    )
  }
  result
})

register_method("wilcoxonRankSum", function(params) {
  ctx <- "wilcoxonRankSum"
  a <- clean_numeric(as_numeric_input(params$a, "a", ctx), "a", ctx)
  b <- clean_numeric(as_numeric_input(params$b, "b", ctx), "b", ctx)
  tails <- tails_param(params, ctx)
  exact <- optional_logical_param(params$exact, "exact", ctx)

  test <- tryCatch(
    suppressWarnings(stats::wilcox.test(
      a, b, paired = FALSE, alternative = "two.sided", exact = exact
    )),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  # R's wilcox.test() labels its statistic "W" but reports the Mann-Whitney
  # U value (the rank sum minus nA(nA+1)/2). Return that as u and reconstruct
  # the rank-sum W so both quantities are mathematically meaningful.
  u <- unname(test$statistic)
  w <- u + length(a) * (length(a) + 1) / 2
  result <- list(
    u = sc(u),
    w = sc(w),
    p = sc(one_or_two_sided_p(unname(test$p.value), tails)),
    nA = sc(as.integer(length(a))),
    nB = sc(as.integer(length(b)))
  )
  if (!is.null(exact)) result$exact <- sc(exact)
  result
})

register_method("wilcoxonSigned", function(params) {
  ctx <- "wilcoxonSigned"
  a_raw <- as_numeric_input(params$a, "a", ctx)
  b_raw <- as_numeric_input(params$b, "b", ctx)
  pair <- complete_pair(a_raw, b_raw, ctx, "a", "b")
  if (pair$n < 1L) {
    method_error(ctx, "at least 1 complete pair is required")
  }
  tails <- tails_param(params, ctx)
  exact <- optional_logical_param(params$exact, "exact", ctx)
  level <- ci_param(params, ctx)
  mu <- scalar_numeric_param(params$mu, "mu", ctx, default = 0)

  # The method contract exposes a CI width and location shift. Ask
  # stats::wilcox.test for its distribution-free confidence interval on the
  # Hodges-Lehmann pseudomedian of the paired differences instead of silently
  # discarding those options.
  test <- tryCatch(
    suppressWarnings(stats::wilcox.test(
      pair$x, pair$y, paired = TRUE, mu = mu, alternative = "two.sided",
      exact = exact, conf.int = TRUE, conf.level = level
    )),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  ci <- test$conf.int
  result <- list(
    v = sc(unname(test$statistic)),
    p = sc(one_or_two_sided_p(unname(test$p.value), tails)),
    nPairs = sc(as.integer(pair$n)),
    estimate = sc(if (is.null(test$estimate)) NA_real_ else unname(test$estimate)),
    ciLow = sc(if (!is.null(ci) && length(ci) >= 2L) unname(ci[1L]) else NA_real_),
    ciHigh = sc(if (!is.null(ci) && length(ci) >= 2L) unname(ci[2L]) else NA_real_)
  )
  if (!is.null(exact)) result$exact <- sc(exact)
  result
})

# One-sample Wilcoxon signed-rank test against a hypothesized location. R
# excludes zero differences from the rank calculation; `n` reports the number
# of non-zero differences actually used and `medianOffset` is median(values)-
# mu, the robust location shift on the original scale.
register_method("wilcoxonOne", function(params) {
  ctx <- "wilcoxonOne"
  x_raw <- as_numeric_input(params$values, "values", ctx)
  if (any(is.infinite(x_raw))) {
    method_error(ctx, "'values' must contain only finite numbers or missing values")
  }
  x <- x_raw[!is.na(x_raw)]
  if (length(x) < 1L) {
    method_error(ctx, "at least 1 non-missing value is required")
  }
  mu <- scalar_numeric_param(params$mu, "mu", ctx, default = 0)
  tails <- tails_param(params, ctx)
  exact <- optional_logical_param(params$exact, "exact", ctx)

  differences <- x - mu
  nonzero <- differences[differences != 0]
  n_used <- length(nonzero)
  if (n_used > 0L) {
    # wilcox.test does not drop zero differences itself; doing it here makes
    # `n`, the ranks, and the exact null distribution all use the same cases.
    test <- tryCatch(
      suppressWarnings(stats::wilcox.test(
        nonzero, mu = 0, alternative = "two.sided", exact = exact
      )),
      error = function(err) method_error(ctx, conditionMessage(err))
    )
    v_value <- unname(test$statistic)
    p_value <- unname(test$p.value)
  } else {
    v_value <- 0
    p_value <- 1
  }
  result <- list(
    v = sc(v_value),
    p = sc(one_or_two_sided_p(p_value, tails)),
    n = sc(as.integer(n_used)),
    medianOffset = sc(stats::median(x) - mu)
  )
  if (!is.null(exact)) result$exact <- sc(exact)
  result
})

# Sign test for a one-sample location or paired differences. Ties contribute
# to `ties` but not to the binomial test, whose null probability is 1/2.
register_method("signTest", function(params) {
  ctx <- "signTest"
  # One-array chaining supplies `values`; paired callers keep using a/b.
  a_input <- if (!is.null(params$a)) params$a else params$values
  a_raw <- as_numeric_input(a_input, "a", ctx)
  if (any(is.infinite(a_raw))) {
    method_error(ctx, "'a' must contain only finite numbers or missing values")
  }
  mu <- scalar_numeric_param(params$mu, "mu", ctx, default = 0)

  if (is.null(params$b)) {
    d <- a_raw[!is.na(a_raw)] - mu
  } else {
    b_raw <- as_numeric_input(params$b, "b", ctx)
    if (length(a_raw) != length(b_raw)) {
      method_error(ctx, "'a' and 'b' must have the same length")
    }
    if (any(is.infinite(b_raw))) {
      method_error(ctx, "'b' must contain only finite numbers or missing values")
    }
    keep <- !(is.na(a_raw) | is.na(b_raw))
    d <- a_raw[keep] - b_raw[keep] - mu
  }

  pos <- as.integer(sum(d > 0))
  neg <- as.integer(sum(d < 0))
  ties <- as.integer(sum(d == 0))
  n_used <- as.integer(pos + neg)
  p_value <- if (n_used > 0L) {
    stats::binom.test(min(pos, neg), n_used, p = 0.5)$p.value
  } else {
    1
  }

  list(
    pos = sc(pos),
    neg = sc(neg),
    ties = sc(ties),
    p = sc(p_value),
    nUsed = sc(n_used)
  )
})

# Companion Wilcoxon test for the t-test methods. Passing the optional
# `exact` flag (a classic journal-style workflow that reports the
# nonparametric variant alongside the t-test) adds a `nonparametric` object
# to the result.
companion_wilcoxon <- function(kind, call, exact, tails) {
  test <- tryCatch(
    suppressWarnings(call),
    error = function(err) NULL
  )
  if (is.null(test)) {
    return(NULL)
  }
  list(
    test = sc(kind),
    statistic = sc(unname(test$statistic)),
    p = sc(one_or_two_sided_p(unname(test$p.value), tails)),
    exact = sc(isTRUE(exact))
  )
}

# ---------------------------------------------------------------------------
# ANOVA
# ---------------------------------------------------------------------------

register_method("anovaOne", function(params) {
  ctx <- "anovaOne"
  groups <- params$groups
  if (is.null(groups) || !is.list(groups) || length(groups) < 2L) {
    method_error(ctx, "'groups' must contain at least 2 groups")
  }
  level <- ci_param(params, ctx)

  group_names <- character(length(groups))
  group_values <- vector("list", length(groups))
  for (i in seq_along(groups)) {
    g <- groups[[i]]
    if (is.null(g) || is.null(g$name) || is.null(g$values)) {
      method_error(ctx, sprintf("group %d must have 'name' and 'values'", i))
    }
    group_names[i] <- string_param(g$name, sprintf("groups[[%d]]$name", i), ctx)
    group_values[[i]] <- clean_numeric(
      as_numeric_input(g$values, sprintf("groups[[%d]]$values", i), ctx),
      sprintf("groups[[%d]]$values", i),
      ctx
    )
  }
  if (anyDuplicated(group_names)) {
    method_error(ctx, "group names must be unique")
  }

  y <- unlist(group_values, use.names = FALSE)
  grp <- factor(rep(group_names, vapply(group_values, length, integer(1))),
                levels = group_names)
  dat <- data.frame(y = y, grp = grp)
  fit <- tryCatch(
    stats::aov(y ~ grp, data = dat),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  tab <- summary(fit)[[1L]]
  if (nrow(tab) < 2L || is.na(tab[2L, "Df"]) || tab[2L, "Df"] <= 0) {
    method_error(ctx, "not enough residual degrees of freedom for one-way ANOVA")
  }

  df_between <- unname(tab[1L, "Df"])
  df_within <- unname(tab[2L, "Df"])
  ss_between <- unname(tab[1L, "Sum Sq"])
  ss_within <- unname(tab[2L, "Sum Sq"])
  ms_between <- unname(tab[1L, "Mean Sq"])
  ms_within <- unname(tab[2L, "Mean Sq"])
  f_value <- unname(tab[1L, "F value"])
  p_value <- unname(tab[1L, "Pr(>F)"])
  ss_total <- ss_between + ss_within
  df_total <- df_between + df_within

  table_rows <- list(
    list(source = sc("Between groups"), df = sc(df_between), ss = sc(ss_between),
         ms = sc(ms_between), f = sc(f_value), p = sc(p_value)),
    list(source = sc("Within groups"), df = sc(df_within), ss = sc(ss_within),
         ms = sc(ms_within), f = na_sc(), p = na_sc()),
    list(source = sc("Total"), df = sc(df_total), ss = sc(ss_total),
         ms = na_sc(), f = na_sc(), p = na_sc())
  )

  p_adj <- p_adjust_method_param(
    params$pAdj, "pAdj", ctx,
    allowed = c("tukey", "bh", "fdr", "holm", "hochberg",
                "bonferroni", "by", "none"),
    default = "tukey"
  )
  posthoc <- NULL
  if (!is.null(params$posthoc)) {
    posthoc <- string_param(params$posthoc, "posthoc", ctx)
    if (!(posthoc %in% c("tukey", "dunnett", "none"))) {
      method_error(ctx, "'posthoc' must be 'tukey', 'dunnett', or 'none'")
    }
  }
  posthoc_note <- NULL

  pairwise_rows <- list()
  if (identical(posthoc, "none")) {
    # Explicit request for no pairwise comparisons.
  } else if (identical(posthoc, "dunnett")) {
    # Dunnett compares every group with the first (reference) group. It is
    # only reported when emmeans can supply the actual Dunnett adjustment;
    # never substitute unadjusted t-tests under the Dunnett label.
    if (!requireNamespace("emmeans", quietly = TRUE)) {
      posthoc_note <- "Dunnett post-hoc comparisons require the emmeans package."
    } else {
      dunnett <- tryCatch({
        emm <- emmeans::emmeans(fit, ~ grp)
        co <- emmeans::contrast(
          emm, method = "trt.vs.ctrl", ref = 1, adjust = "dunnett"
        )
        as.data.frame(summary(co, infer = c(TRUE, TRUE), level = level))
      }, error = function(err) NULL)
      needed <- c("estimate", "lower.CL", "upper.CL", "p.value")
      if (is.null(dunnett) || !all(needed %in% colnames(dunnett))) {
        posthoc_note <- paste(
          "Dunnett post-hoc comparisons could not be computed with emmeans."
        )
      } else {
        non_ref <- group_names[-1L]
        if (nrow(dunnett) == length(non_ref)) {
          for (j in seq_len(nrow(dunnett))) {
            pairwise_rows[[j]] <- list(
              group1 = sc(non_ref[j]),
              group2 = sc(group_names[1L]),
              diff = sc(unname(dunnett$estimate[j])),
              ciLow = sc(unname(dunnett$lower.CL[j])),
              ciHigh = sc(unname(dunnett$upper.CL[j])),
              pAdj = sc(unname(dunnett$p.value[j]))
            )
          }
        } else {
          posthoc_note <- paste(
            "Dunnett post-hoc comparisons could not be computed with emmeans."
          )
        }
      }
    }
  } else if (identical(p_adj, "tukey")) {
    tukey <- tryCatch(
      stats::TukeyHSD(fit, "grp", conf.level = level)$grp,
      error = function(err) NULL
    )
    if (!is.null(tukey)) {
      pairs <- utils::combn(group_names, 2L)
      if (ncol(pairs) == nrow(tukey)) {
        for (j in seq_len(ncol(pairs))) {
          # TukeyHSD names each row "<later level>-<earlier level>" and its
          # diff is the first-named mean minus the second-named mean.
          pairwise_rows[[j]] <- list(
            group1 = sc(pairs[2L, j]),
            group2 = sc(pairs[1L, j]),
            diff = sc(unname(tukey[j, "diff"])),
            ciLow = sc(unname(tukey[j, "lwr"])),
            ciHigh = sc(unname(tukey[j, "upr"])),
            pAdj = sc(unname(tukey[j, "p adj"]))
          )
        }
      }
    }
  } else {
    # Pairwise comparisons from the pooled within-group variance (the same
    # MS the ANOVA F test uses), adjusted across the family of comparisons.
    crit <- stats::qt((1 + level) / 2, df = df_within)
    pairs <- utils::combn(seq_along(group_names), 2L)
    raw_p <- numeric(ncol(pairs))
    for (j in seq_len(ncol(pairs))) {
      i1 <- pairs[1L, j]
      i2 <- pairs[2L, j]
      diff <- mean(group_values[[i1]]) - mean(group_values[[i2]])
      se <- sqrt(ms_within * (1 / length(group_values[[i1]]) +
                                1 / length(group_values[[i2]])))
      tval <- if (se > 0) diff / se else NA_real_
      raw_p[j] <- if (is.finite(tval)) {
        2 * stats::pt(-abs(tval), df = df_within)
      } else {
        NA_real_
      }
      pairwise_rows[[j]] <- list(
        group1 = sc(group_names[i2]),
        group2 = sc(group_names[i1]),
        diff = sc(diff),
        ciLow = sc(diff - crit * se),
        ciHigh = sc(diff + crit * se),
        pAdj = sc(raw_p[j])
      )
    }
    adjusted <- stats::p.adjust(raw_p, method = p_adjust_method(p_adj))
    for (j in seq_along(pairwise_rows)) pairwise_rows[[j]]$pAdj <- sc(adjusted[j])
  }

  group_stats <- lapply(seq_along(groups), function(i) {
    vals <- group_values[[i]]
    list(
      name = sc(group_names[i]),
      n = sc(as.integer(length(vals))),
      mean = sc(mean(vals)),
      sd = sc(if (length(vals) >= 2L) stats::sd(vals) else NA_real_)
    )
  })

  fitted_values <- num_vec(fitted(fit))
  residual_values <- num_vec(residuals(fit))
  diagnostics <- list(
    fitted = fitted_values,
    residuals = residual_values,
    stdResids = num_vec(stats::rstandard(fit)),
    cooksD = num_vec(stats::cooks.distance(fit))
  )

  result <- list(
    f = sc(f_value),
    df1 = sc(df_between),
    df2 = sc(df_within),
    p = sc(p_value),
    pAdj = sc(p_adj),
    table = table_rows,
    tukey = pairwise_rows,
    groupStats = group_stats,
    diagnostics = diagnostics
  )
  if (!is.null(posthoc)) {
    result$posthoc <- sc(posthoc)
  }
  if (!is.null(posthoc_note)) {
    result$posthocNote <- sc(posthoc_note)
  }
  result
})

# Welch's heteroscedastic one-way ANOVA. Unlike anovaOne this does not assume
# equal group variances; stats::oneway.test supplies the Welch F statistic and
# its Satterthwaite denominator degrees of freedom.
register_method("anovaWelch", function(params) {
  ctx <- "anovaWelch"
  groups <- params$groups
  if (is.null(groups) || !is.list(groups) || length(groups) < 2L) {
    method_error(ctx, "'groups' must contain at least 2 groups")
  }
  group_names <- character(length(groups))
  group_values <- vector("list", length(groups))
  for (i in seq_along(groups)) {
    g <- groups[[i]]
    if (is.null(g) || is.null(g$name) || is.null(g$values)) {
      method_error(ctx, sprintf("group %d must have 'name' and 'values'", i))
    }
    group_names[i] <- string_param(g$name, sprintf("groups[[%d]]$name", i), ctx)
    group_values[[i]] <- clean_numeric(
      as_numeric_input(g$values, sprintf("groups[[%d]]$values", i), ctx),
      sprintf("groups[[%d]]$values", i),
      ctx,
      min_length = 2L
    )
  }
  if (anyDuplicated(group_names)) {
    method_error(ctx, "group names must be unique")
  }

  y <- unlist(group_values, use.names = FALSE)
  grp <- factor(rep(group_names, vapply(group_values, length, integer(1))),
                levels = group_names)
  test <- tryCatch(
    stats::oneway.test(y ~ grp, var.equal = FALSE),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  list(
    f = sc(unname(test$statistic)),
    df1 = sc(unname(test$parameter)[1L]),
    df2 = sc(unname(test$parameter)[2L]),
    p = sc(unname(test$p.value)),
    note = sc("Welch's ANOVA (unequal variances)")
  )
})

# Levene's test (mean center) / Brown-Forsythe (median center): replace each
# observation by its absolute deviation from the group center, then run a
# classic one-way ANOVA on those deviations. Computed directly so the result
# is exactly the F ratio of the transformed values.
register_method("levene", function(params) {
  ctx <- "levene"
  values_raw <- as_numeric_input(params$values, "values", ctx)
  groups_raw <- as_character_input(params$groups, "groups", ctx)
  if (length(values_raw) != length(groups_raw)) {
    method_error(ctx, "'values' and 'groups' must have the same length")
  }
  if (any(is.infinite(values_raw))) {
    method_error(ctx, "'values' must contain only finite numbers or missing values")
  }
  center <- string_param(params$center, "center", ctx, default = "median")
  if (!(center %in% c("median", "mean"))) {
    method_error(ctx, "'center' must be 'median' or 'mean'")
  }
  keep <- !(is.na(values_raw) | is.na(groups_raw)) & nzchar(groups_raw)
  x <- values_raw[keep]
  g <- groups_raw[keep]
  if (length(x) < 3L) {
    method_error(ctx, "at least 3 complete observations are required")
  }
  group_names <- unique(g)
  if (length(group_names) < 2L) {
    method_error(ctx, "'groups' must contain at least 2 levels")
  }
  sizes <- vapply(group_names, function(nm) sum(g == nm), integer(1))
  if (sum(sizes) <= length(group_names)) {
    method_error(ctx, "not enough residual degrees of freedom for Levene's test")
  }

  center_value <- function(vals) {
    if (identical(center, "median")) stats::median(vals) else mean(vals)
  }
  centers <- vapply(group_names, function(nm) center_value(x[g == nm]), numeric(1))
  z <- abs(x - centers[match(g, group_names)])
  z_means <- vapply(group_names, function(nm) mean(z[g == nm]), numeric(1))
  grand_mean <- mean(z)
  ss_between <- sum(sizes * (z_means - grand_mean)^2)
  ss_within <- sum((z - z_means[match(g, group_names)])^2)
  df1 <- length(group_names) - 1
  df2 <- length(z) - length(group_names)
  if (ss_within > 0) {
    w_value <- (ss_between / df1) / (ss_within / df2)
    p_value <- stats::pf(w_value, df1, df2, lower.tail = FALSE)
  } else {
    w_value <- NA_real_
    p_value <- NA_real_
  }

  group_spread <- lapply(seq_along(group_names), function(j) {
    list(
      name = sc(group_names[j]),
      meanAbsDev = sc(z_means[j])
    )
  })

  list(
    w = sc(w_value),
    df1 = sc(df1),
    df2 = sc(df2),
    p = sc(p_value),
    groupSpread = group_spread
  )
})

register_method("anovaTwo", function(params) {
  ctx <- "anovaTwo"
  y_raw <- as_numeric_input(params$values, "values", ctx)
  a_raw <- as_character_input(params$factorA, "factorA", ctx)
  b_raw <- as_character_input(params$factorB, "factorB", ctx)
  if (length(y_raw) != length(a_raw) || length(y_raw) != length(b_raw)) {
    method_error(ctx, "'values', 'factorA', and 'factorB' must have the same length")
  }
  if (any(is.infinite(y_raw))) {
    method_error(ctx, "'values' must contain only finite numbers or missing values")
  }
  keep <- !(is.na(y_raw) | is.na(a_raw) | is.na(b_raw)) & nzchar(a_raw) & nzchar(b_raw)
  y <- y_raw[keep]
  a <- a_raw[keep]
  b <- b_raw[keep]
  if (length(y) < 4L) {
    method_error(ctx, "at least 4 complete observations are required")
  }
  if (length(unique(a)) < 2L || length(unique(b)) < 2L) {
    method_error(ctx, "both factors must have at least 2 levels")
  }

  dat <- data.frame(
    y = y,
    A = factor(a, levels = sort(unique(a))),
    B = factor(b, levels = sort(unique(b)))
  )
  cell_counts <- table(dat$A, dat$B)
  observed_cells <- cell_counts[cell_counts > 0]
  unreplicated <- length(observed_cells) > 0L && all(observed_cells == 1L)
  replication <- string_param(params$replication, "replication", ctx, default = "auto")
  use_interaction <- TRUE
  if (identical(replication, "auto")) {
    use_interaction <- !unreplicated
  } else if (replication %in% c("none", "no", "unreplicated")) {
    use_interaction <- FALSE
  } else if (replication %in% c("yes", "required", "replicated")) {
    use_interaction <- TRUE
  } else {
    method_error(ctx, "'replication' must be 'auto', 'none', or 'required'")
  }

  formula <- if (use_interaction) y ~ A * B else y ~ A + B
  fit <- tryCatch(
    stats::aov(formula, data = dat),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  if (df.residual(fit) <= 0) {
    method_error(ctx, "no residual degrees of freedom; replicate each A x B cell")
  }
  tab <- anova(fit)
  rn <- rownames(tab)

  row_for <- function(name, source) {
    idx <- match(name, rn)
    if (is.na(idx)) {
      return(NULL)
    }
    fval <- if ("F value" %in% colnames(tab)) unname(tab[idx, "F value"]) else NA_real_
    pval <- if ("Pr(>F)" %in% colnames(tab)) unname(tab[idx, "Pr(>F)"]) else NA_real_
    list(
      source = sc(source),
      df = sc(unname(tab[idx, "Df"])),
      ss = sc(unname(tab[idx, "Sum Sq"])),
      ms = sc(unname(tab[idx, "Mean Sq"])),
      f = sc(fval),
      p = sc(pval)
    )
  }

  rows <- list(
    row_for("A", "A"),
    row_for("B", "B")
  )
  if (use_interaction) {
    rows[[length(rows) + 1L]] <- row_for("A:B", "A:B interaction")
  }
  rows[[length(rows) + 1L]] <- row_for("Residuals", "Residuals")
  rows <- rows[!vapply(rows, is.null, logical(1))]

  r2 <- tryCatch(unname(summary.lm(fit)$r.squared), error = function(err) NA_real_)

  # Optional pairwise comparisons on the two main factors. Tukey uses
  # TukeyHSD; the stats::p.adjust family uses pooled-residual t comparisons
  # on the observed marginal means, adjusted across the combined family.
  posthoc_rows <- list()
  p_adj_raw <- params$pAdj
  if (!is.null(p_adj_raw)) {
    p_adj <- p_adjust_method_param(
      p_adj_raw, "pAdj", ctx,
      allowed = c("tukey", "bh", "fdr", "holm", "hochberg",
                  "bonferroni", "by", "none"),
      default = "tukey"
    )
    resid_row <- match("Residuals", rn)
    ms_resid <- if (!is.na(resid_row) && "Mean Sq" %in% colnames(tab)) {
      unname(tab[resid_row, "Mean Sq"])
    } else {
      NA_real_
    }
    df_resid <- if (!is.na(resid_row)) unname(tab[resid_row, "Df"]) else 0

    if (identical(p_adj, "tukey")) {
      hsd <- tryCatch(
        stats::TukeyHSD(fit, c("A", "B"), conf.level = 0.95),
        error = function(err) NULL
      )
      if (!is.null(hsd)) {
        for (factor_name in c("A", "B")) {
          table_hsd <- hsd[[factor_name]]
          if (is.null(table_hsd)) next
          level_values <- if (identical(factor_name, "A")) a else b
          level_names <- sort(unique(level_values))
          pairs_f <- utils::combn(level_names, 2L)
          if (ncol(pairs_f) != nrow(table_hsd)) next
          for (j in seq_len(ncol(pairs_f))) {
            posthoc_rows[[length(posthoc_rows) + 1L]] <- list(
              factor = sc(factor_name),
              group1 = sc(pairs_f[2L, j]),
              group2 = sc(pairs_f[1L, j]),
              diff = sc(unname(table_hsd[j, "diff"])),
              ciLow = sc(unname(table_hsd[j, "lwr"])),
              ciHigh = sc(unname(table_hsd[j, "upr"])),
              pAdj = sc(unname(table_hsd[j, "p adj"]))
            )
          }
        }
      }
    } else if (df_resid > 0 && is.finite(ms_resid)) {
      crit <- stats::qt(0.975, df = df_resid)
      raw_p <- numeric(0)
      for (factor_name in c("A", "B")) {
        level_values <- if (identical(factor_name, "A")) a else b
        level_names <- sort(unique(level_values))
        means <- vapply(level_names, function(lv) mean(y[level_values == lv]),
                        numeric(1))
        counts <- vapply(level_names, function(lv) sum(level_values == lv),
                         integer(1))
        pairs_f <- utils::combn(seq_along(level_names), 2L)
        for (j in seq_len(ncol(pairs_f))) {
          i1 <- pairs_f[1L, j]
          i2 <- pairs_f[2L, j]
          diff <- means[i2] - means[i1]
          se <- sqrt(ms_resid * (1 / counts[i1] + 1 / counts[i2]))
          tval <- if (se > 0) diff / se else NA_real_
          pval <- if (is.finite(tval)) 2 * stats::pt(-abs(tval), df = df_resid) else NA_real_
          raw_p <- c(raw_p, pval)
          posthoc_rows[[length(posthoc_rows) + 1L]] <- list(
            factor = sc(factor_name),
            group1 = sc(level_names[i2]),
            group2 = sc(level_names[i1]),
            diff = sc(diff),
            ciLow = sc(diff - crit * se),
            ciHigh = sc(diff + crit * se),
            pAdj = sc(pval)
          )
        }
      }
      if (length(raw_p) > 0) {
        adjusted <- stats::p.adjust(raw_p, method = p_adjust_method(p_adj))
        for (j in seq_along(posthoc_rows)) {
          posthoc_rows[[j]]$pAdj <- sc(adjusted[j])
        }
      }
    }
  }

  fitted_values <- num_vec(fitted(fit))
  residual_values <- num_vec(residuals(fit))
  diagnostics <- list(
    fitted = fitted_values,
    residuals = residual_values,
    stdResids = tryCatch(
      num_vec(stats::rstandard(fit)),
      error = function(err) rep(NA_real_, length(y))
    ),
    cooksD = tryCatch(
      num_vec(stats::cooks.distance(fit)),
      error = function(err) rep(NA_real_, length(y))
    )
  )

  result <- list(rows = rows, r2 = sc(r2), diagnostics = diagnostics)
  if (use_interaction && length(observed_cells) <
        nrow(cell_counts) * ncol(cell_counts)) {
    result$note <- sc(sprintf(
      paste(
        "%d of %d A x B cells are empty; the interaction has fewer",
        "estimable degrees of freedom than the full design and the",
        "ANOVA table reports only the estimable contrasts."
      ),
      length(observed_cells), nrow(cell_counts) * ncol(cell_counts)
    ))
  }
  if (length(posthoc_rows) > 0) {
    result$posthoc <- posthoc_rows
    result$pAdj <- sc(p_adj)
  }
  result
})

# ---------------------------------------------------------------------------
# Regression
# ---------------------------------------------------------------------------

register_method("linreg", function(params) {
  ctx <- "linreg"
  x_raw <- as_numeric_input(params$x, "x", ctx)
  y_raw <- as_numeric_input(params$y, "y", ctx)
  pair <- complete_pair(x_raw, y_raw, ctx, "x", "y")
  if (pair$n < 3L) {
    method_error(ctx, "at least 3 complete observations are required")
  }
  x <- pair$x
  y <- pair$y
  if (length(unique(x)) < 2L) {
    method_error(ctx, "'x' must contain at least 2 distinct values")
  }
  level <- ci_param(params, ctx)

  degree <- scalar_numeric_param(params$degree, "degree", ctx, default = 1)
  if (!(degree %in% c(1, 2, 3, 4))) {
    method_error(ctx, "'degree' must be 1, 2, 3, or 4")
  }
  degree <- as.integer(degree)
  if (length(unique(x)) <= degree) {
    method_error(ctx, sprintf(
      "'x' must contain at least %d distinct values for a degree-%d fit",
      degree + 1L, degree
    ))
  }

  # Weights are validated against the original x/y vectors, then filtered
  # with the same complete-case mask so the weighted fit sees one weight per
  # observation.
  has_weights <- !is.null(params$weights)
  w <- NULL
  if (has_weights) {
    w_raw <- as_numeric_input(params$weights, "weights", ctx)
    if (length(w_raw) != length(x_raw)) {
      method_error(ctx, "'weights' must have the same length as 'x' and 'y'")
    }
    if (any(is.na(w_raw)) || any(!is.finite(w_raw)) || any(w_raw <= 0)) {
      method_error(ctx, "'weights' must contain only finite positive numbers")
    }
    keep <- !(is.na(x_raw) | is.na(y_raw))
    w <- w_raw[keep]
  }

  fit <- tryCatch(
    if (degree == 1L) {
      if (has_weights) stats::lm(y ~ x, weights = w) else stats::lm(y ~ x)
    } else {
      if (has_weights) {
        stats::lm(y ~ poly(x, degree, raw = TRUE), weights = w)
      } else {
        stats::lm(y ~ poly(x, degree, raw = TRUE))
      }
    },
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  sm <- summary(fit)
  coefs <- sm$coefficients
  if (nrow(coefs) != degree + 1L || any(is.na(coefs[, 1L]))) {
    method_error(ctx, "could not estimate all polynomial coefficients")
  }
  ci <- NULL
  if (df.residual(fit) > 0) {
    ci <- tryCatch(
      stats::confint(fit, level = level),
      error = function(err) NULL
    )
  }
  if (is.null(ci)) {
    # With zero residual degrees of freedom (e.g. a degree-k fit on exactly
    # k+1 points) no finite critical value exists; report NA intervals.
    crit <- if (df.residual(fit) > 0) {
      stats::qt((1 + level) / 2, df = df.residual(fit))
    } else {
      NA_real_
    }
    ci <- cbind(
      coefs[, 1L] - crit * coefs[, 2L],
      coefs[, 1L] + crit * coefs[, 2L]
    )
    rownames(ci) <- rownames(coefs)
  }

  fstat <- sm$fstatistic
  if (is.null(fstat) || any(!is.finite(fstat))) {
    f_value <- NA_real_
    p_value <- NA_real_
    residual_df <- df.residual(fit)
  } else {
    f_value <- unname(fstat[[1L]])
    residual_df <- unname(fstat[[3L]])
    p_value <- stats::pf(fstat[[1L]], fstat[[2L]], fstat[[3L]], lower.tail = FALSE)
  }

  x_terms <- c("x", "x²", "x³", "x⁴")[seq_len(degree)]
  term_names <- c("Intercept", x_terms)
  coef_rows <- lapply(seq_along(term_names), function(i) {
    list(
      name = sc(term_names[i]),
      estimate = sc(unname(coefs[i, 1L])),
      se = sc(unname(coefs[i, 2L])),
      t = sc(unname(coefs[i, 3L])),
      p = sc(unname(coefs[i, 4L])),
      ciLow = sc(unname(ci[i, 1L])),
      ciHigh = sc(unname(ci[i, 2L]))
    )
  })
  # Keep the original pValues contract for a straight-line fit; polynomial
  # fits expose one entry per estimated term.
  if (degree == 1L) {
    p_values <- list(
      list(name = sc("Intercept"), p = sc(unname(coefs[1L, 4L]))),
      list(name = sc("Slope"), p = sc(unname(coefs[2L, 4L])))
    )
  } else {
    p_values <- lapply(seq_along(term_names), function(i) {
      list(name = sc(term_names[i]), p = sc(unname(coefs[i, 4L])))
    })
  }

  # Regression diagnostics are additive: older clients can ignore the
  # `diagnostics` object and keep using the top-level fitted/residuals.
  # stats::rstandard/cooks.distance/hatvalues all account for the supplied
  # weights when the fit is weighted.
  fitted_values <- num_vec(fitted(fit))
  residual_values <- num_vec(residuals(fit))
  diagnostics <- list(
    fitted = fitted_values,
    residuals = residual_values,
    stdResids = num_vec(stats::rstandard(fit)),
    cooksD = num_vec(stats::cooks.distance(fit)),
    leverage = num_vec(stats::hatvalues(fit)),
    # 1-based indices that order the observations by fitted value.
    fittedOrder = as.integer(order(fitted_values))
  )

  result <- list(
    intercept = sc(unname(coefs[1L, 1L])),
    slope = sc(unname(coefs[2L, 1L])),
    seIntercept = sc(unname(coefs[1L, 2L])),
    seSlope = sc(unname(coefs[2L, 2L])),
    ciInterceptLow = sc(unname(ci[1L, 1L])),
    ciInterceptHigh = sc(unname(ci[1L, 2L])),
    ciSlopeLow = sc(unname(ci[2L, 1L])),
    ciSlopeHigh = sc(unname(ci[2L, 2L])),
    r2 = sc(unname(sm$r.squared)),
    r2Adj = sc(unname(sm$adj.r.squared)),
    p = sc(p_value),
    f = sc(f_value),
    df = sc(as.integer(round(residual_df))),
    n = sc(as.integer(pair$n)),
    degree = sc(degree),
    fitted = fitted_values,
    residuals = residual_values,
    pValues = p_values,
    coefTable = coef_rows,
    diagnostics = diagnostics
  )
  if (has_weights) {
    result$weighted <- sc(TRUE)
    result$weightSummary <- list(
      n = sc(as.integer(length(w))),
      min = sc(min(w)),
      max = sc(max(w))
    )
  }
  if (degree > 1L) {
    # The graph layer can draw a straight line from slope/intercept only.
    # Supply the fitted polynomial on a 100-point grid over the observed x
    # range so a curve can be plotted without re-evaluating the model.
    x_grid <- seq(min(x), max(x), length.out = 100L)
    y_grid <- tryCatch(
      as.numeric(stats::predict(fit, newdata = data.frame(x = x_grid))),
      error = function(err) method_error(ctx, conditionMessage(err))
    )
    result$curve <- list(x = num_vec(x_grid), y = num_vec(y_grid))
    result$curveNote <- sc(paste(
      "Fitted polynomial curve sampled at 100 points over the observed",
      "x range; the slope/intercept fields describe only the linear term."
    ))
  }
  result
})

# LOWESS or cubic-spline smoothing on an evenly spaced grid spanning the
# observed x range. Input rows are sorted by x first; duplicate x values are
# averaged for the spline (and collapsed by `ties` for lowess interpolation).
register_method("smoothing", function(params) {
  ctx <- "smoothing"
  x_raw <- as_numeric_input(params$x, "x", ctx)
  y_raw <- as_numeric_input(params$y, "y", ctx)
  if (length(x_raw) != length(y_raw)) {
    method_error(ctx, "'x' and 'y' must have the same length")
  }
  if (any(is.infinite(x_raw) | is.infinite(y_raw))) {
    method_error(ctx, "inputs must contain only finite numbers or missing values")
  }
  keep <- !(is.na(x_raw) | is.na(y_raw))
  x <- x_raw[keep]
  y <- y_raw[keep]
  if (length(x) < 2L) {
    method_error(ctx, "at least 2 complete observations are required")
  }
  method <- string_param(params$method, "method", ctx)
  if (!(method %in% c("lowess", "spline"))) {
    method_error(ctx, "'method' must be 'lowess' or 'spline'")
  }
  frac <- scalar_numeric_param(params$frac, "frac", ctx, default = 0.5)
  if (frac <= 0 || frac > 1) {
    method_error(ctx, "'frac' must be greater than 0 and at most 1")
  }
  points_value <- scalar_numeric_param(params$points, "points", ctx, default = 100)
  if (points_value < 2 || points_value != floor(points_value)) {
    method_error(ctx, "'points' must be an integer of at least 2")
  }
  points <- as.integer(points_value)

  ord <- order(x)
  x <- x[ord]
  y <- y[ord]
  if (length(unique(x)) < 2L) {
    method_error(ctx, "'x' must contain at least 2 distinct values")
  }
  x_fit <- seq(x[1L], x[length(x)], length.out = points)

  if (identical(method, "lowess")) {
    fit <- tryCatch(
      stats::lowess(x, y, f = frac),
      error = function(err) method_error(ctx, conditionMessage(err))
    )
    y_fit <- tryCatch(
      suppressWarnings(stats::approx(
        fit$x, fit$y, xout = x_fit, ties = mean, rule = 2
      )$y),
      error = function(err) method_error(ctx, conditionMessage(err))
    )
  } else {
    ux <- unique(x)
    uy <- vapply(ux, function(value) mean(y[x == value]), numeric(1))
    fit <- tryCatch(
      stats::spline(ux, uy, xout = x_fit),
      error = function(err) method_error(ctx, conditionMessage(err))
    )
    y_fit <- as.numeric(fit$y)
  }

  list(
    method = sc(method),
    xFit = num_vec(x_fit),
    yFit = num_vec(y_fit)
  )
})

# Wald-Wolfowitz runs test for randomness above/below a threshold (the sample
# median by default, or the mean when `median` is false). Small samples use the
# exact conditional distribution of runs given the two group sizes; otherwise
# the normal approximation applies.
register_method("runsTest", function(params) {
  ctx <- "runsTest"
  x_raw <- as_numeric_input(params$values, "values", ctx)
  if (any(is.infinite(x_raw))) {
    method_error(ctx, "'values' must contain only finite numbers or missing values")
  }
  x <- x_raw[!is.na(x_raw)]
  if (length(x) < 3L) {
    method_error(ctx, "at least 3 non-missing values are required")
  }
  use_median <- logical_param(params$median, "median", ctx, default = TRUE)
  threshold <- if (use_median) stats::median(x) else mean(x)
  above <- x > threshold
  n1 <- as.integer(sum(above))
  n2 <- as.integer(sum(!above))
  if (n1 < 1L || n2 < 1L) {
    method_error(ctx, "the threshold must leave observations on both sides")
  }
  n <- n1 + n2
  observed_runs <- as.integer(1L + sum(above[-1L] != above[-length(above)]))
  expected <- 1 + (2 * n1 * n2) / n
  variance <- (2 * n1 * n2 * (2 * n1 * n2 - n)) / (n^2 * (n - 1))
  if (!is.finite(variance) || variance <= 0) {
    method_error(ctx, "the runs-test variance is zero for this sequence")
  }
  z_value <- (observed_runs - expected) / sqrt(variance)

  use_exact <- n1 <= 20L && n2 <= 20L
  if (use_exact) {
    max_runs <- if (n1 == n2) 2L * n1 else 2L * min(n1, n2) + 1L
    run_values <- seq_len(max_runs)
    run_counts <- numeric(length(run_values))
    for (i in seq_along(run_values)) {
      r <- run_values[i]
      if (r %% 2L == 0L) {
        k <- r %/% 2L
        run_counts[i] <- 2 * choose(n1 - 1L, k - 1L) *
          choose(n2 - 1L, k - 1L)
      } else {
        k <- (r - 1L) %/% 2L
        run_counts[i] <- choose(n1 - 1L, k) * choose(n2 - 1L, k - 1L) +
          choose(n1 - 1L, k - 1L) * choose(n2 - 1L, k)
      }
    }
    run_probs <- run_counts / choose(n, n1)
    lower <- sum(run_probs[run_values <= observed_runs])
    upper <- sum(run_probs[run_values >= observed_runs])
    p_value <- min(1, 2 * min(lower, upper))
    method_note <- "exact conditional runs distribution"
  } else {
    p_value <- 2 * stats::pnorm(-abs(z_value))
    method_note <- "normal approximation"
  }

  split_note <- if (use_median) {
    sprintf("median split (%.6g)", threshold)
  } else {
    sprintf("mean split (%.6g)", threshold)
  }
  list(
    R = sc(observed_runs),
    n1 = sc(n1),
    n2 = sc(n2),
    mean = sc(expected),
    variance = sc(variance),
    z = sc(z_value),
    p = sc(p_value),
    exact = sc(use_exact),
    notes = sc(sprintf("%s; %s", split_note, method_note))
  )
})

# Nonlinear model definitions. SSbio is not part of base R's stats package, so
# one-site specific binding is implemented directly as Bmax*x/(Kd+x).
nlreg_spec <- function(model, x, y) {
  xr <- diff(range(x))
  if (!is.finite(xr) || xr <= 0) xr <- 1
  pos_x <- x[x > 0]
  kd0 <- if (length(pos_x)) stats::median(pos_x) else xr / 2
  if (!is.finite(kd0) || kd0 <= 0) kd0 <- xr / 2
  y_max <- max(y)
  y_min <- min(y)
  y_at_xmin <- y[which.min(x)]
  y_at_xmax <- y[which.max(x)]

  if (identical(model, "fourPL")) {
    list(
      param_names = c("A", "B", "xmid", "scal"),
      formula = y ~ SSfpl(x, A, B, xmid, scal),
      self_start = TRUE,
      defaults = list(
        c(A = y_min, B = y_max, xmid = stats::median(x), scal = xr / 4),
        c(A = y_min, B = y_max, xmid = mean(range(x)), scal = xr / 8),
        c(A = min(y) - 0.05 * diff(range(y)), B = max(y) + 0.05 * diff(range(y)),
          xmid = stats::median(x), scal = xr / 2),
        c(A = y_max, B = y_min, xmid = stats::median(x), scal = xr / 4)
      )
    )
  } else if (identical(model, "exponentialDecay")) {
    rate0 <- 3 / xr
    list(
      param_names = c("Asym", "R0", "lrc"),
      formula = y ~ SSasymp(x, Asym, R0, lrc),
      self_start = TRUE,
      defaults = list(
        c(Asym = y_min, R0 = y_max, lrc = log(rate0)),
        c(Asym = y_at_xmax, R0 = y_at_xmin, lrc = log(1 / xr)),
        c(Asym = y_min, R0 = y_max, lrc = log(10 / xr)),
        c(Asym = y_max, R0 = y_min, lrc = log(3 / xr))
      )
    )
  } else if (identical(model, "oneSiteBinding")) {
    bmax0 <- if (abs(y_max) >= abs(y_min)) y_max else y_min
    if (bmax0 == 0) bmax0 <- 1
    list(
      param_names = c("Bmax", "Kd"),
      formula = y ~ Bmax * x / (Kd + x),
      self_start = FALSE,
      defaults = list(
        c(Bmax = bmax0, Kd = kd0),
        c(Bmax = y[which.max(x)], Kd = xr / 2),
        c(Bmax = bmax0 * 1.2, Kd = kd0 * 0.3),
        c(Bmax = bmax0 * 0.8, Kd = kd0 * 3)
      )
    )
  } else if (identical(model, "quadratic")) {
    # y = a + b*x + c*x^2 is linear in its parameters, so the ordinary
    # quadratic least-squares fit supplies an essentially exact start; nls
    # then reproduces it (and honours startOverrides) through the same
    # three-stage machinery as the genuinely nonlinear models.
    qfit <- tryCatch(stats::lm(y ~ x + I(x^2)), error = function(err) NULL)
    if (is.null(qfit)) {
      method_error("nlreg", "could not compute a quadratic starting fit")
    }
    qc <- suppressWarnings(stats::coef(qfit))
    if (any(!is.finite(qc))) {
      method_error("nlreg", "could not compute a quadratic starting fit")
    }
    a0 <- unname(qc[1L])
    b0 <- unname(qc[2L])
    c0 <- unname(qc[3L])
    list(
      param_names = c("a", "b", "c"),
      formula = y ~ a + b * x + c * x^2,
      self_start = FALSE,
      defaults = list(
        c(a = a0, b = b0, c = c0),
        c(a = mean(y), b = 0, c = 0.001)
      )
    )
  } else if (identical(model, "gaussian")) {
    # Amplitude-scaled Gaussian: y = A * exp(-(x - mu)^2 / (2 * sigma^2)).
    # Starts come from the observed peak and the x range; an inverted peak is
    # handled by the mirrored candidate.
    peak_hi <- which.max(y)
    peak_lo <- which.min(y)
    amp_hi <- y[peak_hi]
    amp_lo <- y[peak_lo]
    list(
      param_names = c("A", "mu", "sigma"),
      formula = y ~ A * exp(-((x - mu)^2) / (2 * sigma^2)),
      self_start = FALSE,
      defaults = list(
        c(A = amp_hi, mu = x[peak_hi], sigma = xr / 4),
        c(A = amp_lo, mu = x[peak_lo], sigma = xr / 4),
        c(A = amp_hi, mu = stats::median(x), sigma = xr / 2),
        c(A = amp_lo, mu = stats::median(x), sigma = xr / 8)
      )
    )
  } else if (identical(model, "twoPhaseDecay")) {
    # y = span1*exp(-k1*x) + span2*exp(-k2*x) + plateau. Heuristic starts
    # split the total span between a fast and a slow phase; the span is
    # measured at the smallest x, corrected for decay already elapsed.
    span_total <- y[which.min(x)] - y_min
    if (!is.finite(span_total) || span_total == 0) span_total <- y_max - y_min
    span_total <- span_total * exp(3 / xr * min(x)) # correct for elapsed decay
    list(
      param_names = c("span1", "k1", "span2", "k2", "plateau"),
      formula = y ~ span1 * exp(-k1 * x) + span2 * exp(-k2 * x) + plateau,
      self_start = FALSE,
      defaults = list(
        c(span1 = 0.6 * span_total, k1 = 5 / xr, span2 = 0.4 * span_total,
          k2 = 0.5 / xr, plateau = y_min),
        c(span1 = 0.5 * span_total, k1 = 2 / xr, span2 = 0.5 * span_total,
          k2 = 0.2 / xr, plateau = y_at_xmax),
        c(span1 = 0.8 * span_total, k1 = 10 / xr, span2 = 0.2 * span_total,
          k2 = 1 / xr, plateau = y_min),
        c(span1 = span_total, k1 = 3 / xr, span2 = 0.01 * span_total,
          k2 = 10 / xr, plateau = y_min)
      )
    )
  } else if (identical(model, "twoSiteBinding")) {
    # Sum of two independent hyperbolas:
    # y = Bmax1*x/(Kd1+x) + Bmax2*x/(Kd2+x).
    bmax0 <- if (abs(y_max) >= abs(y_min)) y_max else y_min
    if (bmax0 == 0) bmax0 <- 1
    list(
      param_names = c("Bmax1", "Kd1", "Bmax2", "Kd2"),
      formula = y ~ Bmax1 * x / (Kd1 + x) + Bmax2 * x / (Kd2 + x),
      self_start = FALSE,
      defaults = list(
        c(Bmax1 = 0.6 * bmax0, Kd1 = kd0 * 0.3,
          Bmax2 = 0.4 * bmax0, Kd2 = kd0 * 3),
        c(Bmax1 = 0.5 * bmax0, Kd1 = kd0 * 0.1,
          Bmax2 = 0.5 * bmax0, Kd2 = kd0 * 10),
        c(Bmax1 = bmax0, Kd1 = kd0,
          Bmax2 = 0.1 * bmax0, Kd2 = kd0 * 10),
        c(Bmax1 = 0.5 * bmax0, Kd1 = kd0 * 3,
          Bmax2 = 0.5 * bmax0, Kd2 = kd0 * 0.3)
      )
    )
  } else if (identical(model, "allostericSigmoid")) {
    # Hill/allosteric sigmoid: y = Vmax*x^h/(Khalf^h + x^h).
    # Khalf is the substrate concentration at half-maximal velocity and h is
    # the Hill coefficient (h = 1 reduces to one-site saturation).
    vmax0 <- if (abs(y_max) >= abs(y_min)) y_max else y_min
    if (vmax0 == 0) vmax0 <- 1
    khalf0 <- nlreg_half_effect_x(x, y)
    if (!is.finite(khalf0) || khalf0 <= 0) khalf0 <- kd0
    list(
      param_names = c("Vmax", "Khalf", "h"),
      formula = y ~ Vmax * x^h / (Khalf^h + x^h),
      self_start = FALSE,
      defaults = list(
        c(Vmax = vmax0, Khalf = khalf0, h = 1),
        c(Vmax = vmax0, Khalf = kd0, h = 1.5),
        c(Vmax = vmax0 * 1.2, Khalf = khalf0 * 0.5, h = 0.7),
        c(Vmax = vmax0, Khalf = khalf0 * 2, h = 2)
      )
    )
  } else {
    method_error("nlreg", sprintf("unknown model '%s'", model))
  }
}

parse_start_overrides <- function(raw, model, param_names, ctx) {
  if (is.null(raw)) {
    return(list())
  }
  if (!is.list(raw)) {
    method_error(ctx, "'startOverrides' must be an object of named numbers")
  }
  if (length(raw) == 0L) {
    return(list())
  }
  nms <- names(raw)
  if (is.null(nms) || any(!nzchar(nms))) {
    method_error(ctx, "'startOverrides' must be an object of named numbers")
  }
  out <- list()
  aliases <- c(
    bmax = "Bmax", kd = "Kd",
    bmax1 = "Bmax1", kd1 = "Kd1",
    bmax2 = "Bmax2", kd2 = "Kd2",
    vmax = "Vmax", khalf = "Khalf", h = "h",
    asym = "Asym", r0 = "R0",
    lrc = "lrc", xmid = "xmid", scal = "scal",
    a = "A", b = "B",
    mu = "mu", sigma = "sigma", amplitude = "A",
    span1 = "span1", span2 = "span2",
    k1 = "k1", k2 = "k2", plateau = "plateau"
  )
  for (i in seq_along(raw)) {
    key <- nms[i]
    canonical <- if (key %in% param_names) {
      key
    } else {
      hit <- unname(aliases[tolower(key)])
      if (length(hit) != 1L || is.na(hit)) NULL else hit
    }
    if (is.null(canonical) || !(canonical %in% param_names)) {
      method_error(ctx, sprintf(
        "unknown start parameter '%s' for %s (expected: %s)",
        key, model, paste(param_names, collapse = ", ")
      ))
    }
    val <- raw[[i]]
    if (is.list(val) && length(val) == 1L) val <- val[[1L]]
    if (length(val) != 1L || !is.numeric(val) || !is.finite(val)) {
      method_error(ctx, sprintf("startOverrides$%s must be one finite number", key))
    }
    out[[canonical]] <- as.numeric(val)
  }
  out
}

merge_start <- function(defaults, overrides) {
  out <- as.list(defaults)
  for (nm in names(overrides)) out[[nm]] <- overrides[[nm]]
  out
}

# log10 is only defined for positive doses. For dose-response data with a
# zero/vehicle point, place zero doses one decade below the smallest positive
# dose so the log-logistic 4PL stays defined and x = 0 sits at the bottom
# asymptote. Data with genuinely negative x values stay on the raw-x SSfpl
# path; flooring negatives would collapse their distinct values.
nlreg_log10_x <- function(x) {
  if (any(x < 0)) {
    return(NULL)
  }
  pos <- x > 0
  if (!any(pos)) {
    return(NULL)
  }
  lx <- numeric(length(x))
  lx[pos] <- log10(x[pos])
  lx[!pos] <- min(lx[pos]) - 1
  lx
}

# Dose nearest the half-maximal effect, restricted to positive doses so the
# result can be log10-transformed for the 4PL heuristic start.
nlreg_half_effect_x <- function(x, y) {
  pos <- which(x > 0)
  if (length(pos) == 0L) {
    return(NA_real_)
  }
  half <- (min(y) + max(y)) / 2
  x[pos[which.min(abs(y[pos] - half))]]
}

# Bounds for the PORT fallback. They keep the 4PL ordered (A < B for an
# increasing curve, A > B for a decreasing one) and the scale/hill positive.
nlreg_port_bounds <- function(model, x, y, start) {
  xr <- diff(range(x))
  if (!is.finite(xr) || xr <= 0) xr <- 1
  yr <- diff(range(y))
  if (!is.finite(yr) || yr <= 0) yr <- max(1, abs(max(y)))
  big <- 1e6 * max(1, yr)

  if (identical(model, "fourPL")) {
    if (start$A <= start$B) {
      lower <- c(A = min(y) - 0.5 * yr - 0.5, B = max(y) - 0.05 * yr,
                 xmid = min(x) - 2 * xr - 1, scal = 1e-6)
      upper <- c(A = min(y) + 0.05 * yr, B = max(y) + 0.5 * yr + 0.5,
                 xmid = max(x) + 2 * xr + 1, scal = max(10, 10 * xr))
    } else {
      lower <- c(A = max(y) - 0.05 * yr, B = min(y) - 0.5 * yr - 0.5,
                 xmid = min(x) - 2 * xr - 1, scal = 1e-6)
      upper <- c(A = max(y) + 0.5 * yr + 0.5, B = min(y) + 0.05 * yr,
                 xmid = max(x) + 2 * xr + 1, scal = max(10, 10 * xr))
    }
  } else if (identical(model, "exponentialDecay")) {
    lower <- c(Asym = min(y) - yr - 1, R0 = min(y) - yr - 1,
               lrc = log(1e-8 / xr))
    upper <- c(Asym = max(y) + yr + 1, R0 = max(y) + yr + 1,
               lrc = log(1e8 / xr))
  } else if (identical(model, "quadratic")) {
    lower <- c(a = min(y) - big, b = -big, c = -big / max(1, xr^2))
    upper <- c(a = max(y) + big, b = big, c = big / max(1, xr^2))
  } else if (identical(model, "gaussian")) {
    lower <- c(A = -big, mu = min(x) - 2 * xr - 1,
               sigma = 1e-8 * max(1, xr))
    upper <- c(A = big, mu = max(x) + 2 * xr + 1, sigma = 100 * max(1, xr))
  } else if (identical(model, "twoPhaseDecay")) {
    lower <- c(span1 = -big, k1 = 1e-12 / xr, span2 = -big,
               k2 = 1e-12 / xr, plateau = min(y) - big)
    upper <- c(span1 = big, k1 = 1e4 / max(1, xr), span2 = big,
               k2 = 1e4 / max(1, xr), plateau = max(y) + big)
  } else if (identical(model, "twoSiteBinding")) {
    lower <- c(Bmax1 = -big, Kd1 = max(1e-12, xr * 1e-12),
               Bmax2 = -big, Kd2 = max(1e-12, xr * 1e-12))
    upper <- c(Bmax1 = big, Kd1 = max(xr, 1) * 1e6,
               Bmax2 = big, Kd2 = max(xr, 1) * 1e6)
  } else if (identical(model, "allostericSigmoid")) {
    lower <- c(Vmax = min(y) - yr - 1,
               Khalf = max(1e-12, xr * 1e-12), h = 0.05)
    upper <- c(Vmax = max(y) + yr + 1,
               Khalf = max(xr, 1) * 1e6, h = 10)
  } else {
    lower <- c(Bmax = min(y) - yr - 1, Kd = max(1e-12, xr * 1e-12))
    upper <- c(Bmax = max(y) + yr + 1, Kd = max(xr, 1) * 1e6)
  }
  list(lower = lower, upper = upper)
}

# Data-derived starts used by stages 2 and 3 of the nlreg strategy. The
# fourPL candidate is a log-logistic curve (SSfpl on log10 dose) with
# bottom=min(y), top=max(y), logEC50 from the half-effect dose, and hill=1.
nlreg_heuristic_candidates <- function(model, spec, x, y, dat) {
  candidates <- list()
  if (identical(model, "fourPL")) {
    lx <- nlreg_log10_x(x)
    if (!is.null(lx)) {
      x_half <- nlreg_half_effect_x(x, y)
      log_ec50 <- if (is.finite(x_half) && x_half > 0) {
        log10(x_half)
      } else {
        stats::median(lx)
      }
      yr <- diff(range(y))
      if (!is.finite(yr) || yr <= 0) yr <- max(1, abs(max(y)))
      lxr <- diff(range(lx))
      if (!is.finite(lxr) || lxr <= 0) lxr <- 1
      candidates[[length(candidates) + 1L]] <- list(
        formula = y ~ SSfpl(x, A, B, xmid, scal),
        dat = data.frame(x = lx, y = y),
        log_dose = TRUE,
        start = list(A = min(y), B = max(y), xmid = log_ec50,
                     scal = 1 / log(10)),
        lower = c(A = min(y) - 0.5 * yr - 0.5, B = max(y) - 0.05 * yr,
                  xmid = min(lx) - 2 * lxr - 1, scal = 1e-6),
        upper = c(A = min(y) + 0.05 * yr, B = max(y) + 0.5 * yr + 0.5,
                  xmid = max(lx) + 2 * lxr + 1, scal = max(10, 10 * lxr))
      )
    }
  }

  for (start in spec$defaults) {
    start <- as.list(start)
    bounds <- nlreg_port_bounds(model, x, y, start)
    candidates[[length(candidates) + 1L]] <- list(
      formula = spec$formula,
      dat = dat,
      start = start,
      lower = bounds$lower,
      upper = bounds$upper
    )
  }
  candidates
}

fit_nlreg_once <- function(formula, dat, start = NULL, self_start = FALSE,
                           algorithm = "default", lower = NULL, upper = NULL) {
  ctrl <- stats::nls.control(
    maxiter = 200L,
    tol = 1e-6,
    minFactor = 1 / 2^20,
    printEval = FALSE,
    warnOnly = FALSE
  )
  if (identical(algorithm, "port")) {
    suppressWarnings(stats::nls(
      formula, data = dat, start = start, algorithm = "port",
      lower = lower, upper = upper, control = ctrl
    ))
  } else if (self_start && is.null(start)) {
    suppressWarnings(stats::nls(formula, data = dat, control = ctrl))
  } else {
    suppressWarnings(stats::nls(formula, data = dat, start = start, control = ctrl))
  }
}

register_method("nlreg", function(params) {
  ctx <- "nlreg"
  x_raw <- as_numeric_input(params$x, "x", ctx)
  y_raw <- as_numeric_input(params$y, "y", ctx)
  pair <- complete_pair(x_raw, y_raw, ctx, "x", "y")
  if (pair$n < 3L) {
    method_error(ctx, "at least 3 complete observations are required")
  }
  x <- pair$x
  y <- pair$y
  if (length(unique(x)) < 2L) {
    method_error(ctx, "'x' must contain at least 2 distinct values")
  }
  model <- string_param(params$model, "model", ctx)
  if (!(model %in% c(
    "fourPL", "exponentialDecay", "oneSiteBinding",
    "quadratic", "gaussian", "twoPhaseDecay",
    "twoSiteBinding", "allostericSigmoid"
  ))) {
    method_error(ctx, sprintf(paste(
      "unknown model '%s' (expected fourPL, exponentialDecay, oneSiteBinding,",
      "quadratic, gaussian, twoPhaseDecay, twoSiteBinding, or",
      "allostericSigmoid)"
    ), model))
  }
  if (identical(model, "allostericSigmoid") && any(x < 0)) {
    method_error(ctx, "'x' must be non-negative for allostericSigmoid")
  }
  level <- ci_param(params, ctx)
  spec <- nlreg_spec(model, x, y)
  overrides <- parse_start_overrides(params$startOverrides, model, spec$param_names, ctx)
  dat <- data.frame(x = x, y = y)

  errors <- character()
  fit <- NULL
  record_failure <- function(err) {
    errors <<- c(errors, conditionMessage(err))
    NULL
  }

  # Stage 1: the model's current self-start attempt. oneSiteBinding has no
  # self-start, so its existing heuristic defaults are the first attempt.
  if (length(overrides) == 0L) {
    if (isTRUE(spec$self_start)) {
      fit <- tryCatch(
        fit_nlreg_once(spec$formula, dat, self_start = TRUE),
        error = record_failure
      )
    } else {
      for (start in spec$defaults) {
        fit <- tryCatch(
          fit_nlreg_once(spec$formula, dat, start = as.list(start)),
          error = record_failure
        )
        if (!is.null(fit)) break
      }
    }
  } else {
    # For self-start models, use a successful self-start fit to fill any
    # parameters not supplied by the caller. If that fails, use heuristics.
    bases <- list()
    if (isTRUE(spec$self_start)) {
      base_fit <- tryCatch(
        fit_nlreg_once(spec$formula, dat, self_start = TRUE),
        error = function(err) NULL
      )
      if (!is.null(base_fit)) {
        bases[[length(bases) + 1L]] <- as.list(stats::coef(base_fit))
      }
    }
    for (start in spec$defaults) bases[[length(bases) + 1L]] <- as.list(start)
    for (base in bases) {
      start <- merge_start(base, overrides)
      fit <- tryCatch(
        fit_nlreg_once(spec$formula, dat, start = start),
        error = record_failure
      )
      if (!is.null(fit)) break
    }
  }

  # Stage 2: retry with data-derived heuristic starts (for fourPL this is a
  # log-logistic curve with bottom/top/logEC50/hill starts).
  candidates <- nlreg_heuristic_candidates(model, spec, x, y, dat)
  log_dose_fit <- FALSE
  if (is.null(fit)) {
    for (candidate in candidates) {
      start <- if (length(overrides)) {
        merge_start(candidate$start, overrides)
      } else {
        candidate$start
      }
      fit <- tryCatch(
        fit_nlreg_once(candidate$formula, candidate$dat, start = start),
        error = record_failure
      )
      if (!is.null(fit)) {
        if (isTRUE(candidate$log_dose)) log_dose_fit <- TRUE
        break
      }
    }
  }

  # Stage 3: bounded PORT fits from the same heuristic starts.
  if (is.null(fit)) {
    for (candidate in candidates) {
      start <- if (length(overrides)) {
        merge_start(candidate$start, overrides)
      } else {
        candidate$start
      }
      fit <- tryCatch(
        fit_nlreg_once(
          candidate$formula, candidate$dat, start = start,
          algorithm = "port", lower = candidate$lower, upper = candidate$upper
        ),
        error = record_failure
      )
      if (!is.null(fit)) {
        if (isTRUE(candidate$log_dose)) log_dose_fit <- TRUE
        break
      }
    }
  }

  if (is.null(fit)) {
    detail <- if (length(errors)) errors[[length(errors)]] else "unknown fitting error"
    method_error(ctx, sprintf(
      "%s did not converge (%s). Try supplying startOverrides with plausible values.",
      model, detail
    ))
  }

  conv <- fit$convInfo
  converged <- if (is.null(conv) || is.null(conv$isConv)) TRUE else isTRUE(conv$isConv)
  iterations <- if (is.null(conv) || is.null(conv$finIter)) NA_integer_ else as.integer(conv$finIter)
  if (!converged) {
    msg <- if (!is.null(conv$stopMessage)) conv$stopMessage else "convergence failure"
    method_error(ctx, sprintf("%s did not converge: %s", model, msg))
  }

  sm <- summary(fit)
  coefs <- sm$coefficients
  ci <- NULL
  invisible(utils::capture.output(
    ci <- tryCatch(
      suppressMessages(stats::confint(fit, level = level)),
      error = function(err) NULL
    )
  ))
  crit <- if (df.residual(fit) > 0) stats::qt((1 + level) / 2, df = df.residual(fit)) else NA_real_

  param_rows <- lapply(rownames(coefs), function(nm) {
    estimate <- unname(coefs[nm, 1L])
    se <- unname(coefs[nm, 2L])
    if (!is.null(ci) && nm %in% rownames(ci)) {
      low <- unname(ci[nm, 1L])
      high <- unname(ci[nm, 2L])
    } else if (is.finite(crit) && is.finite(se)) {
      low <- estimate - crit * se
      high <- estimate + crit * se
    } else {
      low <- NA_real_
      high <- NA_real_
    }
    list(
      name = sc(nm),
      estimate = sc(estimate),
      se = sc(se),
      ciLow = sc(low),
      ciHigh = sc(high)
    )
  })

  fitted_values <- num_vec(fitted(fit))
  residual_values <- num_vec(residuals(fit))
  sse <- sum(residual_values^2)
  sst <- sum((y - mean(y))^2)
  r2 <- if (is.finite(sst) && sst > 0) 1 - sse / sst else NA_real_

  # nls has no universally available studentized-residual method, so use the
  # usual approximation residual / residual-standard-error. The field is
  # additive and mirrors linreg's diagnostics object.
  residual_df <- df.residual(fit)
  residual_se <- if (is.finite(residual_df) && residual_df > 0) {
    sqrt(sse / residual_df)
  } else {
    NA_real_
  }
  std_resids <- if (is.finite(residual_se) && residual_se > 0) {
    residual_values / residual_se
  } else {
    rep(NA_real_, length(residual_values))
  }
  diagnostics <- list(
    fitted = fitted_values,
    residuals = residual_values,
    stdResids = num_vec(std_resids)
  )

  result <- list(
    model = sc(model),
    params = param_rows,
    r2 = sc(r2),
    fitted = fitted_values,
    residuals = residual_values,
    converged = sc(converged),
    iterations = sc(iterations),
    diagnostics = diagnostics
  )
  if (log_dose_fit) {
    result$note <- sc(paste(
      "The four-parameter logistic was fitted on the log10(dose) scale",
      "(the raw-dose start failed or the doses include zero);",
      "'xmid' and 'scal' are on the log10(dose) scale and EC50 = 10^xmid."
    ))
  }
  result
})

# ---------------------------------------------------------------------------
# Custom nonlinear equations
# ---------------------------------------------------------------------------
#
# SECURITY: customFit never eval()s the caller's raw equation string. The
# string is parsed once and a strict AST walker admits only numeric literals,
# x, pi, parameter symbols, + - * / ^, parentheses, and the function whitelist
# below. The validated AST is then used both to build the nls formula and to
# evaluate trial starts, so no unvalidated syntax reaches R's evaluator.

CUSTOM_FIT_OPERATORS <- c("+", "-", "*", "/", "^")
CUSTOM_FIT_FUNCTIONS <- c(
  "exp", "log", "log10", "log2", "sqrt", "abs",
  "sin", "cos", "tan", "atan"
)
CUSTOM_FIT_FUNCTION_ARITY <- list(
  exp = c(1L, 1L), log = c(1L, 2L), log10 = c(1L, 1L),
  log2 = c(1L, 1L), sqrt = c(1L, 1L), abs = c(1L, 1L),
  sin = c(1L, 1L), cos = c(1L, 1L), tan = c(1L, 1L),
  atan = c(1L, 1L)
)
# Symbols that R treats specially. They are never valid parameter names.
CUSTOM_FIT_RESERVED <- c(
  "if", "else", "repeat", "while", "function", "for", "in", "next",
  "break", "TRUE", "FALSE", "NULL", "Inf", "NaN", "NA",
  "NA_integer_", "NA_real_", "NA_character_", "NA_complex_",
  "T", "F"
)

custom_fit_fail <- function(ctx, token) {
  method_error(ctx, sprintf("invalid equation: disallowed token '%s'", token))
}

# Validate one parsed expression and return the parameter identifiers found
# (in first-appearance order). Function names are only legal as call heads;
# pi and x are constants/predictor rather than parameters.
custom_fit_validate_ast <- function(expr, ctx) {
  if ((is.double(expr) || is.integer(expr)) && length(expr) == 1L) {
    if (!is.finite(expr)) {
      custom_fit_fail(ctx, as.character(expr))
    }
    return(character())
  }
  if (is.symbol(expr)) {
    name <- as.character(expr)
    if (identical(name, "x") || identical(name, "pi")) {
      return(character())
    }
    if (name %in% CUSTOM_FIT_RESERVED) {
      custom_fit_fail(ctx, name)
    }
    if (name %in% CUSTOM_FIT_FUNCTIONS) {
      custom_fit_fail(ctx, name)
    }
    # `...`, `..1`, and other dot-dot names are reserved R symbols.
    if (grepl("^\\.\\.", name)) {
      custom_fit_fail(ctx, name)
    }
    if (!grepl("^[A-Za-z.][A-Za-z0-9._]*$", name)) {
      custom_fit_fail(ctx, name)
    }
    return(name)
  }
  if (is.call(expr)) {
    head <- expr[[1L]]
    if (!is.symbol(head)) {
      custom_fit_fail(ctx, "expression")
    }
    op <- as.character(head)
    if (identical(op, "(")) {
      if (length(expr) != 2L) {
        custom_fit_fail(ctx, op)
      }
      return(custom_fit_validate_ast(expr[[2L]], ctx))
    }
    known_op <- op %in% CUSTOM_FIT_OPERATORS
    known_fn <- op %in% CUSTOM_FIT_FUNCTIONS
    if (!known_op && !known_fn) {
      # Assignment, formula, control flow, ::, $, [, unknown calls, etc.
      # Report the call head before inspecting any argument names.
      custom_fit_fail(ctx, op)
    }
    arg_names <- names(expr)
    if (!is.null(arg_names)) {
      named <- arg_names[nzchar(arg_names)]
      if (length(named) > 0L) {
        custom_fit_fail(ctx, named[1L])
      }
    }
    if (known_op) {
      if (length(expr) < 2L || length(expr) > 3L) {
        custom_fit_fail(ctx, op)
      }
    } else {
      arity <- CUSTOM_FIT_FUNCTION_ARITY[[op]]
      argc <- length(expr) - 1L
      if (is.null(arity) || argc < arity[1L] || argc > arity[2L]) {
        custom_fit_fail(ctx, op)
      }
    }
    found <- character()
    for (i in 2:length(expr)) {
      found <- c(found, custom_fit_validate_ast(expr[[i]], ctx))
    }
    return(unique(found))
  }
  if (is.character(expr) && length(expr) == 1L) {
    custom_fit_fail(ctx, sprintf('"%s"', expr))
  }
  if (is.logical(expr) && length(expr) == 1L) {
    custom_fit_fail(ctx, as.character(expr))
  }
  if (is.null(expr)) {
    custom_fit_fail(ctx, "NULL")
  }
  if (is.atomic(expr)) {
    custom_fit_fail(ctx, paste(class(expr), collapse = ":"))
  }
  custom_fit_fail(ctx, "expression")
}

custom_fit_parse_equation <- function(equation, ctx) {
  if (!nzchar(trimws(equation))) {
    method_error(ctx, "invalid equation: the expression is empty")
  }
  # Backticks and comments are not part of the allowed grammar. The AST keeps
  # no record of backtick quoting, so reject them before parsing.
  if (grepl("`", equation, fixed = TRUE)) {
    custom_fit_fail(ctx, "`")
  }
  if (grepl("#", equation, fixed = TRUE)) {
    custom_fit_fail(ctx, "#")
  }
  # R parses `**` as `^`, losing the spelling distinction. The custom grammar
  # only permits the explicit `^` operator.
  if (grepl("**", equation, fixed = TRUE)) {
    custom_fit_fail(ctx, "**")
  }
  parsed <- tryCatch(
    parse(text = equation, keep.source = FALSE),
    error = function(err) {
      method_error(ctx, sprintf("invalid equation: %s", conditionMessage(err)))
    }
  )
  if (length(parsed) != 1L) {
    method_error(ctx, "invalid equation: exactly one expression is required")
  }
  ast <- parsed[[1L]]
  param_names <- unique(custom_fit_validate_ast(ast, ctx))
  if (length(param_names) == 0L) {
    method_error(
      ctx,
      "invalid equation: at least one parameter besides 'x' is required"
    )
  }
  list(ast = ast, param_names = param_names)
}

custom_fit_start_values <- function(raw, param_names, ctx) {
  if (is.null(raw)) {
    return(list())
  }
  if (!is.list(raw)) {
    method_error(ctx, "'starts' must be an object of named numbers")
  }
  if (length(raw) == 0L) {
    return(list())
  }
  nms <- names(raw)
  if (is.null(nms) || any(!nzchar(nms))) {
    method_error(ctx, "'starts' must be an object of named numbers")
  }
  if (anyDuplicated(nms)) {
    method_error(ctx, "'starts' must not contain duplicate parameter names")
  }
  out <- list()
  for (i in seq_along(raw)) {
    key <- nms[i]
    if (!(key %in% param_names)) {
      method_error(ctx, sprintf(
        "unknown start parameter '%s' (expected: %s)",
        key, paste(param_names, collapse = ", ")
      ))
    }
    val <- raw[[i]]
    if (is.list(val) && length(val) == 1L) {
      val <- val[[1L]]
    }
    if (
      length(val) != 1L ||
        !(is.numeric(val) || is.integer(val)) ||
        !is.finite(val)
    ) {
      method_error(ctx, sprintf("starts$%s must be one finite number", key))
    }
    out[[key]] <- as.numeric(val)
  }
  out
}

# Evaluate a validated AST without eval(). Only the whitelisted operators and
# base functions can be reached; x and parameter values are supplied explicitly.
custom_fit_eval_ast <- function(expr, x, params) {
  if ((is.double(expr) || is.integer(expr)) && length(expr) == 1L) {
    return(as.numeric(expr))
  }
  if (is.symbol(expr)) {
    name <- as.character(expr)
    if (identical(name, "x")) {
      return(x)
    }
    if (identical(name, "pi")) {
      return(pi)
    }
    value <- params[[name]]
    if (is.null(value)) {
      stop(sprintf("missing parameter '%s'", name), call. = FALSE)
    }
    return(value)
  }
  if (is.call(expr)) {
    op <- as.character(expr[[1L]])
    args <- lapply(
      as.list(expr)[-1L],
      function(arg) custom_fit_eval_ast(arg, x, params)
    )
    if (identical(op, "(")) {
      return(args[[1L]])
    }
    fn <- get(op, envir = baseenv(), inherits = FALSE)
    return(do.call(fn, args))
  }
  stop("unsupported expression", call. = FALSE)
}

custom_fit_values <- function(ast, x, param_values) {
  params <- as.list(param_values)
  out <- tryCatch(
    custom_fit_eval_ast(ast, x, params),
    error = function(err) NULL
  )
  if (is.null(out)) {
    return(NULL)
  }
  out <- suppressWarnings(as.numeric(out))
  if (length(out) != length(x) || any(!is.finite(out))) {
    return(NULL)
  }
  out
}

# Candidate starts: the requested/all-1 start first, followed by generic
# data-scaled starts. The latter only matter for difficult equations; the
# caller-supplied start is always tried first.
custom_fit_candidate_starts <- function(primary, param_names, x, y, supplied) {
  p <- length(param_names)
  candidates <- list()
  seen <- character()
  add <- function(values) {
    values <- as.numeric(values)
    if (length(values) != p || any(!is.finite(values))) {
      return(invisible(NULL))
    }
    key <- paste(format(values, digits = 17), collapse = "|")
    if (key %in% seen) {
      return(invisible(NULL))
    }
    seen <<- c(seen, key)
    names(values) <- param_names
    candidates[[length(candidates) + 1L]] <<- values
    invisible(NULL)
  }

  add(primary)
  if (isTRUE(supplied)) {
    add(rep(1, p))
  }
  y_scale <- max(abs(y))
  if (!is.finite(y_scale) || y_scale == 0) y_scale <- 1
  x_scale <- max(abs(x))
  if (!is.finite(x_scale) || x_scale == 0) x_scale <- 1
  positive_x <- x[x > 0 & is.finite(x)]
  x_mid <- if (length(positive_x)) stats::median(positive_x) else x_scale
  if (!is.finite(x_mid) || x_mid == 0) x_mid <- x_scale

  add(rep(1, p))
  add(rep(y_scale, p))
  add(rep(1 / x_scale, p))
  add(rep(y_scale / x_scale, p))
  add(rep(x_scale, p))
  if (p >= 2L) {
    add(rep(c(y_scale, 1 / x_scale), length.out = p))
    add(rep(c(y_scale, x_mid), length.out = p))
    add(rep(c(y_scale, x_scale), length.out = p))
  }
  candidates
}

custom_fit_nls_from_start <- function(formula, dat, start, param_names) {
  lower <- rep(-Inf, length(param_names))
  upper <- rep(Inf, length(param_names))
  names(lower) <- param_names
  names(upper) <- param_names

  fits <- list()
  port <- tryCatch(
    fit_nlreg_once(
      formula, dat, start = as.list(start),
      algorithm = "port", lower = lower, upper = upper
    ),
    error = function(err) NULL
  )
  if (!is.null(port)) {
    conv <- port$convInfo
    if (is.null(conv) || is.null(conv$isConv) || isTRUE(conv$isConv)) {
      fits[[length(fits) + 1L]] <- port
    }
  }
  if (length(fits) == 0L) {
    plain <- tryCatch(
      fit_nlreg_once(formula, dat, start = as.list(start)),
      error = function(err) NULL
    )
    if (!is.null(plain)) {
      conv <- plain$convInfo
      if (is.null(conv) || is.null(conv$isConv) || isTRUE(conv$isConv)) {
        fits[[length(fits) + 1L]] <- plain
      }
    }
  }
  fits
}

custom_fit_sse <- function(fit) {
  residuals <- tryCatch(stats::residuals(fit), error = function(err) NULL)
  if (is.null(residuals) || any(!is.finite(residuals))) {
    return(Inf)
  }
  sum(residuals^2)
}

register_method("customFit", function(params) {
  ctx <- "customFit"
  x_raw <- as_numeric_input(params$x, "x", ctx)
  y_raw <- as_numeric_input(params$y, "y", ctx)
  pair <- complete_pair(x_raw, y_raw, ctx, "x", "y")
  if (pair$n < 3L) {
    method_error(ctx, "at least 3 complete observations are required")
  }
  x <- pair$x
  y <- pair$y
  if (length(unique(x)) < 2L) {
    method_error(ctx, "'x' must contain at least 2 distinct values")
  }
  equation <- string_param(params$equation, "equation", ctx)
  parsed <- custom_fit_parse_equation(equation, ctx)
  param_names <- parsed$param_names
  level <- ci_param(params, ctx)
  supplied_starts <- custom_fit_start_values(
    params$starts, param_names, ctx
  )

  primary <- rep(1, length(param_names))
  names(primary) <- param_names
  for (nm in names(supplied_starts)) {
    primary[[nm]] <- supplied_starts[[nm]]
  }
  supplied <- length(supplied_starts) > 0L

  # Use an internal response name that cannot collide with a fitted
  # parameter. A parameter named `y` is legal in the user-facing grammar, but
  # would otherwise be shadowed by the response column in `y ~ ...`.
  response_name <- ".darkn_response"
  while (response_name %in% param_names) {
    response_name <- paste0(response_name, "_")
  }
  dat <- data.frame(x = x)
  dat[[response_name]] <- y
  # Build the formula directly from the validated AST; the raw string is not
  # evaluated. The formula environment is an empty child of baseenv() so only
  # data/start values can resolve the symbols in the expression.
  formula <- stats::as.formula(
    call("~", as.name(response_name), parsed$ast),
    env = new.env(parent = baseenv())
  )

  candidates <- custom_fit_candidate_starts(
    primary, param_names, x, y, supplied
  )

  best_fit <- NULL
  best_sse <- Inf
  for (start in candidates) {
    fits <- custom_fit_nls_from_start(formula, dat, start, param_names)
    for (fit in fits) {
      sse <- custom_fit_sse(fit)
      if (is.finite(sse) && sse < best_sse) {
        best_sse <- sse
        best_fit <- fit
      }
    }
  }

  # Stage 2: derivative-free polish from the best starts, then a bounded nls
  # refinement. This helps custom equations with poor generic starts while the
  # caller-supplied start remains the first candidate.
  objective <- function(values) {
    names(values) <- param_names
    fitted <- custom_fit_values(parsed$ast, x, values)
    if (is.null(fitted)) {
      return(1e100)
    }
    sum((y - fitted)^2)
  }
  raw_sse <- vapply(candidates, objective, numeric(1))
  order <- order(raw_sse)
  optim_starts <- candidates[order[seq_len(min(3L, length(order)))]]
  if (!is.null(best_fit)) {
    optim_starts[[length(optim_starts) + 1L]] <- stats::coef(best_fit)
  }
  for (start in optim_starts) {
    opt <- tryCatch(
      suppressWarnings(stats::optim(
        par = as.numeric(start),
        fn = objective,
        method = "Nelder-Mead",
        control = list(maxit = 1000L, reltol = 1e-12)
      )),
      error = function(err) NULL
    )
    if (is.null(opt) || length(opt$par) != length(param_names) ||
        any(!is.finite(opt$par))) {
      next
    }
    names(opt$par) <- param_names
    fits <- custom_fit_nls_from_start(formula, dat, opt$par, param_names)
    for (fit in fits) {
      sse <- custom_fit_sse(fit)
      if (is.finite(sse) && sse < best_sse) {
        best_sse <- sse
        best_fit <- fit
      }
    }
  }

  if (is.null(best_fit)) {
    method_error(ctx, paste(
      "the custom equation did not converge.",
      "Try supplying starts with plausible values."
    ))
  }

  conv <- best_fit$convInfo
  converged <- if (is.null(conv) || is.null(conv$isConv)) {
    TRUE
  } else {
    isTRUE(conv$isConv)
  }
  iterations <- if (is.null(conv) || is.null(conv$finIter)) {
    NA_integer_
  } else {
    as.integer(conv$finIter)
  }
  if (!converged) {
    method_error(ctx, "the custom equation did not converge")
  }

  sm <- summary(best_fit)
  coefs <- sm$coefficients
  ci <- NULL
  invisible(utils::capture.output(
    ci <- tryCatch(
      suppressWarnings(suppressMessages(
        stats::confint(best_fit, level = level)
      )),
      error = function(err) NULL
    )
  ))
  crit <- if (df.residual(best_fit) > 0) {
    stats::qt((1 + level) / 2, df = df.residual(best_fit))
  } else {
    NA_real_
  }

  param_rows <- lapply(rownames(coefs), function(nm) {
    estimate <- unname(coefs[nm, 1L])
    se <- unname(coefs[nm, 2L])
    if (!is.null(ci) && nm %in% rownames(ci)) {
      low <- unname(ci[nm, 1L])
      high <- unname(ci[nm, 2L])
    } else if (is.finite(crit) && is.finite(se)) {
      low <- estimate - crit * se
      high <- estimate + crit * se
    } else {
      low <- NA_real_
      high <- NA_real_
    }
    list(
      name = sc(nm),
      estimate = sc(estimate),
      se = sc(se),
      ciLow = sc(low),
      ciHigh = sc(high)
    )
  })

  fitted_values <- num_vec(fitted(best_fit))
  residual_values <- num_vec(residuals(best_fit))
  sse <- sum(residual_values^2)
  sst <- sum((y - mean(y))^2)
  r2 <- if (is.finite(sst) && sst > 0) 1 - sse / sst else NA_real_

  residual_df <- df.residual(best_fit)
  residual_se <- if (is.finite(residual_df) && residual_df > 0) {
    sqrt(sse / residual_df)
  } else {
    NA_real_
  }
  std_resids <- if (is.finite(residual_se) && residual_se > 0) {
    residual_values / residual_se
  } else {
    rep(NA_real_, length(residual_values))
  }
  diagnostics <- list(
    fitted = fitted_values,
    residuals = residual_values,
    stdResids = num_vec(std_resids)
  )

  list(
    model = sc("custom"),
    equation = sc(equation),
    params = param_rows,
    r2 = sc(r2),
    fitted = fitted_values,
    residuals = residual_values,
    converged = sc(converged),
    iterations = sc(iterations),
    diagnostics = diagnostics
  )
})

# ---------------------------------------------------------------------------
# Correlation and contingency tables
# ---------------------------------------------------------------------------

register_method("correlate", function(params) {
  ctx <- "correlate"
  # Results-sheet chaining uses the shared two-array role names a/b; the
  # original x/y contract remains accepted for existing callers.
  x_input <- if (!is.null(params$a)) params$a else params$x
  y_input <- if (!is.null(params$b)) params$b else params$y
  x_raw <- as_numeric_input(x_input, "x", ctx)
  y_raw <- as_numeric_input(y_input, "y", ctx)
  pair <- complete_pair(x_raw, y_raw, ctx, "x", "y")
  if (pair$n < 3L) {
    method_error(ctx, "at least 3 complete observations are required")
  }
  method <- string_param(params$method, "method", ctx, default = "pearson")
  if (!(method %in% c("pearson", "spearman"))) {
    method_error(ctx, "'method' must be 'pearson' or 'spearman'")
  }
  level <- ci_param(params, ctx)

  test <- tryCatch(
    suppressWarnings(stats::cor.test(pair$x, pair$y, method = method,
                                    alternative = "two.sided", conf.level = level)),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  result <- list(
    r = sc(unname(test$estimate)),
    p = sc(unname(test$p.value)),
    n = sc(as.integer(pair$n))
  )
  if (identical(method, "pearson")) {
    ci <- test$conf.int
    if (is.null(ci) || length(ci) < 2L) {
      ci_low <- NA_real_
      ci_high <- NA_real_
    } else {
      ci_low <- unname(ci[1L])
      ci_high <- unname(ci[2L])
    }
    # Keep the contract's field order: r, ciLow, ciHigh, p, n.
    result <- list(
      r = result$r,
      ciLow = sc(ci_low),
      ciHigh = sc(ci_high),
      p = result$p,
      n = result$n
    )
  }
  result
})

# Deming regression accounts for measurement error in both methods. The
# error ratio lambda is var(error in b) / var(error in a); lambda = 1 is
# orthogonal (Deming) regression. Standard errors follow Linnet's large-sample
# expressions, also used by mcr::mc.deming().
register_method("deming", function(params) {
  ctx <- "deming"
  a_raw <- as_numeric_input(params$a, "a", ctx)
  b_raw <- as_numeric_input(params$b, "b", ctx)
  pair <- complete_pair(a_raw, b_raw, ctx, "a", "b")
  if (pair$n < 3L) {
    method_error(ctx, "at least 3 complete pairs are required")
  }
  x <- pair$x
  y <- pair$y
  if (length(unique(x)) < 2L) {
    method_error(ctx, "'a' must contain at least 2 distinct values")
  }
  if (stats::sd(y) == 0) {
    method_error(ctx, "'b' must contain at least 2 distinct values")
  }
  lambda <- scalar_numeric_param(
    if (!is.null(params$errorRatio)) params$errorRatio else params$lambda,
    "errorRatio", ctx, default = 1
  )
  if (lambda <= 0) {
    method_error(ctx, "'errorRatio' must be greater than 0")
  }
  level <- ci_param(params, ctx)

  n <- length(x)
  mean_x <- mean(x)
  mean_y <- mean(y)
  u <- sum((x - mean_x)^2)
  q <- sum((y - mean_y)^2)
  p <- sum((x - mean_x) * (y - mean_y))
  if (u <= 0 || q <= 0 || p == 0) {
    method_error(ctx, "Deming regression is undefined for zero-variance or uncorrelated inputs")
  }
  r <- p / sqrt(u * q)
  discriminant <- (u - lambda * q)^2 + 4 * lambda * p^2
  slope <- (lambda * q - u + sqrt(discriminant)) / (2 * lambda * p)
  intercept <- mean_y - slope * mean_x
  if (!is.finite(slope) || !is.finite(intercept)) {
    method_error(ctx, "could not estimate a finite Deming line")
  }

  # mcr's analytical standard errors (Strike / Linnet): the correlation
  # coefficient enters through (1 - r^2) / r^2.
  se_slope <- sqrt(slope^2 * ((1 - r^2) / r^2) / (n - 2))
  se_intercept <- sqrt(se_slope^2 * (sum(x^2) / n))
  crit <- stats::qt((1 + level) / 2, df = n - 2)
  ci_slope <- c(slope - crit * se_slope, slope + crit * se_slope)
  ci_intercept <- c(
    intercept - crit * se_intercept,
    intercept + crit * se_intercept
  )

  fitted_values <- num_vec(intercept + slope * x)
  residual_values <- num_vec(y - fitted_values)
  residual_df <- n - 2L
  residual_se <- sqrt(sum(residual_values^2) / residual_df)
  std_resids <- if (is.finite(residual_se) && residual_se > 0) {
    residual_values / residual_se
  } else {
    rep(NA_real_, n)
  }

  list(
    method = sc("Deming"),
    intercept = sc(intercept),
    slope = sc(slope),
    seIntercept = sc(se_intercept),
    seSlope = sc(se_slope),
    ciInterceptLow = sc(ci_intercept[1L]),
    ciInterceptHigh = sc(ci_intercept[2L]),
    ciSlopeLow = sc(ci_slope[1L]),
    ciSlopeHigh = sc(ci_slope[2L]),
    r = sc(r),
    r2 = sc(r^2),
    errorRatio = sc(lambda),
    lambda = sc(lambda),
    xMean = sc(mean_x),
    yMean = sc(mean_y),
    n = sc(as.integer(n)),
    fitted = fitted_values,
    residuals = residual_values,
    diagnostics = list(
      fitted = fitted_values,
      residuals = residual_values,
      stdResids = num_vec(std_resids),
      fittedOrder = as.integer(order(fitted_values))
    )
  )
})

# Passing-Bablok regression: the median of all pairwise slopes after the
# Passing-Bablok rank shift, with the rank-based confidence interval from
# Passing & Bablok (1983). Vertical pairs (equal x) contribute +/-Inf slopes
# according to the direction of association, matching mcr's reference
# implementation. n is capped because the pairwise slope set grows O(n^2).
register_method("passingBablok", function(params) {
  ctx <- "passingBablok"
  a_raw <- as_numeric_input(params$a, "a", ctx)
  b_raw <- as_numeric_input(params$b, "b", ctx)
  pair <- complete_pair(a_raw, b_raw, ctx, "a", "b")
  if (pair$n > 2000L) {
    method_error(ctx, paste(
      "Passing-Bablok is limited to 2000 complete observations",
      "because its pairwise slope set grows quadratically"
    ))
  }
  if (pair$n < 3L) {
    method_error(ctx, "at least 3 complete pairs are required")
  }
  x <- pair$x
  y <- pair$y
  if (length(unique(x)) < 2L) {
    method_error(ctx, "'a' must contain at least 2 distinct values")
  }
  level <- ci_param(params, ctx)
  alpha <- 1 - level
  n <- length(x)
  pos_cor <- suppressWarnings(stats::cor(x, y, method = "kendall")) >= 0
  if (length(pos_cor) != 1L || is.na(pos_cor)) {
    method_error(ctx, "could not determine the direction of association")
  }

  # All unordered pairs i < j, vectorized to avoid an R-level double loop.
  lens <- (n - 1L):1L
  left <- rep.int(seq_len(n - 1L), lens)
  right <- sequence(lens) + left
  dx <- x[right] - x[left]
  dy <- y[right] - y[left]
  eps <- 1e-12
  zero_dx <- abs(dx) < eps * (abs(x[right]) + abs(x[left])) / 2
  zero_dy <- abs(dy) < eps * (abs(y[right]) + abs(y[left])) / 2

  finite_idx <- which(!zero_dx)
  vertical_idx <- which(zero_dx & !zero_dy)
  n_angles <- length(finite_idx) + length(vertical_idx)
  if (n_angles < 1L) {
    method_error(ctx, "no pairwise slopes can be computed")
  }
  angles <- numeric(n_angles)
  if (length(finite_idx) > 0L) {
    angles[seq_along(finite_idx)] <- atan(dy[finite_idx] / dx[finite_idx])
  }
  if (length(vertical_idx) > 0L) {
    angles[length(finite_idx) + seq_along(vertical_idx)] <-
      if (pos_cor) pi / 2 else -pi / 2
  }

  n_all <- length(angles)
  n_neg <- sum(angles <= -pi / 4)
  n_neg2 <- sum(angles < -pi / 4)
  n_pos <- sum(angles >= pi / 4)
  n_pos2 <- sum(angles > pi / 4)
  offset <- if (pos_cor) n_neg + n_neg2 else -(n_pos + n_pos2)
  n_shifted <- n_all + offset
  if (n_shifted < 1L) {
    method_error(ctx, "could not determine the Passing-Bablok slope rank")
  }
  sorted_angles <- sort.int(angles, method = "quick")

  pick_angle <- function(index) {
    if (index < 1L || index > n_all) NA_real_ else sorted_angles[index]
  }
  shifted_median <- function(count) {
    half <- (count + 1L) %/% 2L
    if (count %% 2L == 0L) {
      left_angle <- pick_angle(half)
      right_angle <- pick_angle(half + 1L)
      if (is.na(left_angle) || is.na(right_angle)) {
        return(NA_real_)
      }
      tan((left_angle + right_angle) / 2)
    } else {
      angle <- pick_angle(half)
      if (is.na(angle)) NA_real_ else tan(angle)
    }
  }

  slope <- shifted_median(n_shifted)
  if (!is.finite(slope)) {
    method_error(ctx, "could not estimate a finite Passing-Bablok slope")
  }

  # Passing-Bablok confidence limits use the normal quantile and the
  # variance of the Kendall-type rank statistic.
  d_conf <- floor(
    stats::qnorm(1 - alpha / 2) *
      sqrt(n * (n - 1) * (2 * n + 5) / 18) + 0.5
  )
  ci_from_rank <- function(count) {
    n_items <- (count + 1L) %/% 2L
    if (n_items < 1L || n_items > n_all) {
      return(NA_real_)
    }
    if (count %% 2L == 0L) {
      if (n_items + 1L > n_all) {
        return(NA_real_)
      }
      left_angle <- pick_angle(n_items)
      right_angle <- pick_angle(n_items + 1L)
      if (is.na(left_angle) || is.na(right_angle)) {
        return(NA_real_)
      }
      tan((left_angle + right_angle) / 2)
    } else {
      angle <- pick_angle(n_items)
      if (is.na(angle)) NA_real_ else tan(angle)
    }
  }
  lower_rank <- n_all - d_conf + offset
  upper_rank <- n_all + d_conf + offset
  lowest_index <- if (pos_cor) {
    2 * (n_neg - n_neg2) + 1
  } else {
    2 * (n_pos - n_pos2) + 1
  }
  lower_items <- (lower_rank + 1L) %/% 2L
  slope_low <- if (lower_items >= lowest_index) {
    ci_from_rank(lower_rank)
  } else {
    NA_real_
  }
  slope_high <- if (((upper_rank + 1L) %/% 2L) <= n_all) {
    ci_from_rank(upper_rank)
  } else {
    NA_real_
  }
  # mcr reports an unbounded interval if either side is undefined.
  if (is.na(slope_low) || is.na(slope_high)) {
    slope_low <- NA_real_
    slope_high <- NA_real_
  }

  intercept_values <- y - slope * x
  intercept <- stats::median(intercept_values)
  intercept_low <- if (is.na(slope_high)) {
    NA_real_
  } else {
    stats::median(y - slope_high * x)
  }
  intercept_high <- if (is.na(slope_low)) {
    NA_real_
  } else {
    stats::median(y - slope_low * x)
  }

  fitted_values <- num_vec(intercept + slope * x)
  residual_values <- num_vec(y - fitted_values)
  residual_se <- sqrt(sum(residual_values^2) / (n - 2L))
  std_resids <- if (is.finite(residual_se) && residual_se > 0) {
    residual_values / residual_se
  } else {
    rep(NA_real_, n)
  }

  list(
    method = sc("Passing-Bablok"),
    intercept = sc(intercept),
    slope = sc(slope),
    seIntercept = na_sc(),
    seSlope = na_sc(),
    ciInterceptLow = sc(intercept_low),
    ciInterceptHigh = sc(intercept_high),
    ciSlopeLow = sc(slope_low),
    ciSlopeHigh = sc(slope_high),
    ciIntercept = list(low = sc(intercept_low), high = sc(intercept_high)),
    ciSlope = list(low = sc(slope_low), high = sc(slope_high)),
    n = sc(as.integer(n)),
    nSlopes = sc(as.integer(n_all)),
    positiveCorrelation = sc(pos_cor),
    fitted = fitted_values,
    residuals = residual_values,
    diagnostics = list(
      fitted = fitted_values,
      residuals = residual_values,
      stdResids = num_vec(std_resids),
      fittedOrder = as.integer(order(fitted_values))
    )
  )
})

# Chi-square goodness-of-fit for one-way frequency tables. `expected` may be
# counts (normalized to the observed total) or probabilities (used directly
# after normalization); an omitted expected vector means a uniform model.
register_method("gofChisq", function(params) {
  ctx <- "gofChisq"
  observed_input <- if (!is.null(params$observed)) {
    params$observed
  } else if (!is.null(params$counts)) {
    params$counts
  } else {
    params$values
  }
  observed <- as_numeric_input(observed_input, "observed", ctx)
  if (length(observed) < 2L) {
    method_error(ctx, "at least 2 observed categories are required")
  }
  if (any(is.na(observed)) || any(!is.finite(observed)) || any(observed < 0)) {
    method_error(ctx, "'observed' must contain only finite, non-negative counts")
  }
  if (any(abs(observed - round(observed)) > 1e-8)) {
    method_error(ctx, "'observed' must contain integer counts")
  }
  total <- sum(observed)
  if (total <= 0) {
    method_error(ctx, "'observed' must have a positive total")
  }

  expected_type <- string_param(
    params$expectedType, "expectedType", ctx, default = "auto"
  )
  expected_type <- tolower(expected_type)
  if (expected_type %in% c("probability", "probabilities", "p")) {
    expected_type <- "probabilities"
  } else if (expected_type %in% c("count", "counts")) {
    expected_type <- "counts"
  } else if (!identical(expected_type, "auto")) {
    method_error(ctx, "'expectedType' must be 'auto', 'counts', or 'probabilities'")
  }
  if (!is.null(params$p) && is.null(params$expected)) {
    expected_type <- "probabilities"
    params$expected <- params$p
  }

  if (is.null(params$expected)) {
    probabilities <- rep(1 / length(observed), length(observed))
    expected <- probabilities * total
    resolved_type <- "uniform"
  } else {
    expected_raw <- as_numeric_input(params$expected, "expected", ctx)
    if (length(expected_raw) != length(observed)) {
      method_error(ctx, "'expected' must have the same length as 'observed'")
    }
    if (any(is.na(expected_raw)) || any(!is.finite(expected_raw)) ||
        any(expected_raw < 0)) {
      method_error(ctx, "'expected' must contain only finite, non-negative numbers")
    }
    if (sum(expected_raw) <= 0) {
      method_error(ctx, "'expected' must have a positive sum")
    }
    as_probabilities <- identical(expected_type, "probabilities") ||
      (identical(expected_type, "auto") && abs(sum(expected_raw) - 1) <= 1e-8)
    probabilities <- expected_raw / sum(expected_raw)
    expected <- probabilities * total
    resolved_type <- if (as_probabilities) "probabilities" else "counts"
  }
  if (any(!is.finite(expected)) || any(expected <= 0)) {
    method_error(ctx, "expected counts must be positive for every category")
  }

  residuals <- (observed - expected) / sqrt(expected)
  chi_sq <- sum(residuals^2)
  df <- length(observed) - 1L
  p_value <- stats::pchisq(chi_sq, df = df, lower.tail = FALSE)
  proportions <- expected / sum(expected)
  std_denom <- sqrt(expected * pmax(0, 1 - proportions))
  std_residuals <- ifelse(
    std_denom > 0,
    (observed - expected) / std_denom,
    NA_real_
  )

  list(
    method = sc("Chi-square goodness-of-fit"),
    chiSq = sc(chi_sq),
    chi2 = sc(chi_sq),
    statistic = sc(chi_sq),
    df = sc(as.integer(df)),
    p = sc(p_value),
    pValue = sc(p_value),
    n = sc(as.integer(length(observed))),
    total = sc(total),
    observed = num_vec(observed),
    expected = num_vec(expected),
    expectedType = sc(resolved_type),
    probabilities = num_vec(probabilities),
    residuals = num_vec(residuals),
    stdResiduals = num_vec(std_residuals),
    contributions = num_vec(residuals^2),
    diagnostics = list(
      fitted = num_vec(expected),
      residuals = num_vec(residuals),
      stdResids = num_vec(std_residuals),
      fittedOrder = as.integer(order(expected))
    )
  )
})

as_numeric_matrix <- function(x, arg, ctx) {
  if (is.matrix(x)) {
    if (!is.numeric(x)) {
      method_error(ctx, sprintf("'%s' must be a numeric matrix", arg))
    }
    return(unname(x))
  }
  if (is.null(x) || !is.list(x) || length(x) == 0L) {
    method_error(ctx, sprintf("'%s' must be a non-empty numeric matrix", arg))
  }
  rows <- lapply(seq_along(x), function(i) {
    as_numeric_input(x[[i]], sprintf("%s[%d,]", arg, i), ctx)
  })
  widths <- vapply(rows, length, integer(1))
  if (length(unique(widths)) != 1L || widths[1L] == 0L) {
    method_error(ctx, sprintf("'%s' must be a rectangular matrix", arg))
  }
  do.call(rbind, rows)
}

register_method("contingency", function(params) {
  ctx <- "contingency"
  observed <- as_numeric_matrix(params$matrix, "matrix", ctx)
  if (nrow(observed) < 2L || ncol(observed) < 2L) {
    method_error(ctx, "'matrix' must have at least 2 rows and 2 columns")
  }
  if (any(is.na(observed)) || any(!is.finite(observed)) || any(observed < 0)) {
    method_error(ctx, "'matrix' must contain only finite, non-negative counts")
  }
  # A zero row/column margin makes every expected count in that line 0, so the
  # chi-square statistic degenerates to NaN; refuse rather than return nulls.
  if (any(rowSums(observed) == 0) || any(colSums(observed) == 0)) {
    method_error(
      ctx,
      "a row or column margin is zero; the chi-square test is undefined for a degenerate table"
    )
  }
  # The result always includes expected counts; the flag is accepted for
  # forward compatibility with callers that only request observed counts.
  invisible(logical_param(params$expected, "expected", ctx, default = FALSE))

  test <- tryCatch(
    suppressWarnings(stats::chisq.test(observed)),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  expected <- unname(test$expected)
  residuals <- unname(test$residuals)
  std_residuals <- unname(test$stdres)
  obs_vec <- as.numeric(t(observed))
  exp_vec <- as.numeric(t(expected))
  res_vec <- as.numeric(t(residuals))
  std_vec <- as.numeric(t(std_residuals))
  cells <- lapply(seq_along(obs_vec), function(i) {
    list(
      observed = sc(obs_vec[i]),
      expected = sc(exp_vec[i]),
      residual = sc(res_vec[i]),
      stdResidual = sc(std_vec[i])
    )
  })

  result <- list(
    chi2 = sc(unname(test$statistic)),
    df = sc(unname(test$parameter)),
    p = sc(unname(test$p.value)),
    expectedCounts = expected,
    cells = cells
  )
  # The chi-square approximation needs expected counts of at least 5; report
  # the violation instead of silently suppressing chisq.test's warning.
  if (length(expected) && all(is.finite(expected)) && min(expected) < 5) {
    result$note <- sc(sprintf(
      paste(
        "%d of %d expected count(s) are below 5 (minimum %.4g);",
        "the chi-square approximation may be inaccurate.",
        "Consider an exact test such as fisherRxC."
      ),
      sum(expected < 5), length(expected), min(expected)
    ))
  }

  if (nrow(observed) == 2L && ncol(observed) == 2L) {
    fisher <- tryCatch(
      stats::fisher.test(observed),
      error = function(err) method_error(ctx, conditionMessage(err))
    )
    fci <- fisher$conf.int
    result$fisher <- list(
      p = sc(unname(fisher$p.value)),
      oddsRatio = sc(if (length(fisher$estimate)) unname(fisher$estimate) else NA_real_),
      ciLow = sc(if (!is.null(fci) && length(fci) >= 1L) unname(fci[1L]) else NA_real_),
      ciHigh = sc(if (!is.null(fci) && length(fci) >= 2L) unname(fci[2L]) else NA_real_)
    )
  }
  result
})

# ---------------------------------------------------------------------------
# Survival analysis
# ---------------------------------------------------------------------------

register_method("survival", function(params) {
  ctx <- "survival"
  if (!requireNamespace("survival", quietly = TRUE)) {
    method_error(ctx, "the 'survival' package is required but not installed")
  }
  time_raw <- as_numeric_input(params$time, "time", ctx)
  status_raw <- as_numeric_input(params$status, "status", ctx)
  if (length(time_raw) != length(status_raw)) {
    method_error(ctx, "'time' and 'status' must have the same length")
  }
  has_groups <- !is.null(params$groups)
  if (has_groups) {
    group_raw <- as_character_input(params$groups, "groups", ctx)
    if (length(group_raw) != length(time_raw)) {
      method_error(ctx, "'time', 'status', and 'groups' must have the same length")
    }
  } else {
    group_raw <- rep("All", length(time_raw))
  }
  if (any(is.infinite(time_raw) | is.infinite(status_raw))) {
    method_error(ctx, "inputs must contain only finite numbers or missing values")
  }
  keep <- !(is.na(time_raw) | is.na(status_raw) | is.na(group_raw)) & nzchar(group_raw)
  time <- time_raw[keep]
  status <- status_raw[keep]
  group <- group_raw[keep]
  if (length(time) < 1L) {
    method_error(ctx, "at least 1 complete observation is required")
  }
  if (any(time < 0)) {
    method_error(ctx, "'time' must be non-negative")
  }
  if (!all(status %in% c(0, 1))) {
    method_error(ctx, "'status' must contain only 1 (event) or 0 (censored)")
  }

  group_levels <- unique(group)
  grp <- factor(group, levels = group_levels)
  dat <- data.frame(time = time, status = status, group = grp)
  fit <- tryCatch(
    if (has_groups) {
      survival::survfit(survival::Surv(time, status) ~ group, data = dat)
    } else {
      survival::survfit(survival::Surv(time, status) ~ 1, data = dat)
    },
    error = function(err) method_error(ctx, conditionMessage(err))
  )

  if (has_groups && !is.null(fit$strata)) {
    strata_names <- names(fit$strata)
    curve_names <- sub("^[^=]*=", "", strata_names)
    ends <- cumsum(as.integer(fit$strata))
    starts <- c(1L, head(ends, -1L) + 1L)
  } else {
    curve_names <- "All"
    starts <- 1L
    ends <- length(fit$time)
  }

  curves <- lapply(seq_along(curve_names), function(i) {
    idx <- starts[i]:ends[i]
    list(
      name = sc(curve_names[i]),
      times = num_vec(fit$time[idx]),
      surv = num_vec(fit$surv[idx]),
      nCensor = as.integer(fit$n.censor[idx])
    )
  })

  medians <- lapply(seq_along(curve_names), function(i) {
    subdat <- dat[dat$group == curve_names[i], , drop = FALSE]
    subfit <- tryCatch(
      survival::survfit(survival::Surv(time, status) ~ 1, data = subdat),
      error = function(err) NULL
    )
    med <- NA_real_
    if (!is.null(subfit)) {
      tab <- summary(subfit)$table
      if (!is.null(tab) && "median" %in% names(tab)) {
        med <- unname(tab["median"])
      }
    }
    list(name = sc(curve_names[i]), median = sc(med))
  })

  at_risk <- lapply(seq_along(curve_names), function(i) {
    idx <- starts[i]:ends[i]
    list(
      name = sc(curve_names[i]),
      timePoints = num_vec(fit$time[idx]),
      atRisk = as.integer(fit$n.risk[idx])
    )
  })

  result <- list(curves = curves, medians = medians, atRisk = at_risk)
  if (has_groups && length(group_levels) >= 2L) {
    logrank <- tryCatch(
      survival::survdiff(survival::Surv(time, status) ~ group, data = dat),
      error = function(err) method_error(ctx, conditionMessage(err))
    )
    lr_chisq <- unname(logrank$chisq)
    lr_df <- length(logrank$n) - 1L
    result$logrank <- list(
      chisq = sc(lr_chisq),
      df = sc(as.integer(lr_df)),
      p = sc(stats::pchisq(lr_chisq, df = lr_df, lower.tail = FALSE))
    )
    # Contract order: curves, logrank, medians, atRisk.
    result <- list(
      curves = result$curves,
      logrank = result$logrank,
      medians = result$medians,
      atRisk = result$atRisk
    )
  }
  result
})

# ---------------------------------------------------------------------------
# Repeated measures, Friedman, Kruskal-Wallis + Dunn
# ---------------------------------------------------------------------------

# Group payloads shared by several methods: a list of {name, values} objects.
# Unlike anovaOne, the raw NA positions are preserved because paired-with-
# subject methods rely on row alignment across groups.
parse_group_columns_raw <- function(params, ctx, min_groups = 2L) {
  groups <- params$groups
  if (is.null(groups) || !is.list(groups) || length(groups) < min_groups) {
    method_error(ctx, sprintf("'groups' must contain at least %d group(s)", min_groups))
  }
  group_names <- character(length(groups))
  group_values <- vector("list", length(groups))
  for (i in seq_along(groups)) {
    g <- groups[[i]]
    if (is.null(g) || is.null(g$name) || is.null(g$values)) {
      method_error(ctx, sprintf("group %d must have 'name' and 'values'", i))
    }
    group_names[i] <- string_param(g$name, sprintf("groups[[%d]]$name", i), ctx)
    vals <- as_numeric_input(g$values, sprintf("groups[[%d]]$values", i), ctx)
    if (any(is.infinite(vals))) {
      method_error(ctx, sprintf(
        "groups[[%d]]$values must contain only finite numbers or missing values", i
      ))
    }
    group_values[[i]] <- vals
  }
  if (anyDuplicated(group_names)) {
    method_error(ctx, "group names must be unique")
  }
  list(names = group_names, values = group_values)
}

# Build the complete subject x condition matrix used by the repeated-measures
# methods. Each condition contributes one measurement per subject; subjects
# with a missing or duplicated measurement in any condition are dropped.
repeated_complete_wide <- function(group_names, group_values, subjects, ctx) {
  lengths <- vapply(group_values, length, integer(1))
  if (any(lengths != length(subjects))) {
    method_error(ctx, "'groups' values and 'subjectIds' must have the same length")
  }
  valid_id <- !is.na(subjects) & nzchar(subjects)
  subj_levels <- sort(unique(subjects[valid_id]))
  wide <- matrix(
    NA_real_, nrow = length(subj_levels), ncol = length(group_names),
    dimnames = list(subj_levels, group_names)
  )
  for (j in seq_along(group_names)) {
    vals <- group_values[[j]]
    valid_j <- valid_id & !is.na(vals)
    dup <- unique(subjects[valid_j][duplicated(subjects[valid_j])])
    if (length(dup) > 0L) {
      method_error(ctx, sprintf(
        "subject '%s' has more than one measurement in condition '%s'",
        dup[1L], group_names[j]
      ))
    }
    idx <- which(valid_j)
    wide[match(subjects[idx], subj_levels), j] <- vals[idx]
  }
  wide <- wide[stats::complete.cases(wide), , drop = FALSE]
  if (nrow(wide) == 0L) {
    method_error(ctx, "no subject has a complete set of measurements")
  }
  wide
}

# Subject identifiers arrive as strings or numbers; both are normalized to
# character so the alignment comparisons stay uniform.
as_id_input <- function(x, arg, ctx) {
  bad <- function() {
    method_error(ctx, sprintf("'%s' must be a character or numeric vector", arg))
  }
  if (is.null(x)) {
    bad()
  }
  if (is.list(x)) {
    if (length(x) == 0L) {
      return(character())
    }
    out <- character(length(x))
    for (i in seq_along(x)) {
      el <- x[[i]]
      if (length(el) == 1L && is.character(el)) {
        out[i] <- el
      } else if (length(el) == 1L && is.numeric(el) && !is.na(el)) {
        out[i] <- as.character(el)
      } else if (length(el) == 1L && is.logical(el) && is.na(el)) {
        out[i] <- NA_character_
      } else {
        bad()
      }
    }
    return(out)
  }
  if (is.factor(x)) {
    return(as.character(x))
  }
  if (is.character(x)) {
    return(x)
  }
  if (is.numeric(x)) {
    out <- as.character(x)
    out[is.na(x)] <- NA_character_
    return(out)
  }
  bad()
}

register_method("anovaRepeated", function(params) {
  ctx <- "anovaRepeated"
  parsed <- parse_group_columns_raw(params, ctx, min_groups = 2L)
  group_names <- parsed$names
  group_values <- parsed$values
  subjects <- as_id_input(params$subjectIds, "subjectIds", ctx)

  k <- length(group_names)
  wide <- repeated_complete_wide(group_names, group_values, subjects, ctx)
  subj_levels <- rownames(wide)
  n_subj <- nrow(wide)
  dropped_subjects <- setdiff(
    unique(subjects[!is.na(subjects) & nzchar(subjects)]), subj_levels
  )
  if (n_subj < 2L) {
    method_error(ctx, "at least 2 subjects with complete measurements are required")
  }
  if ((n_subj - 1) * (k - 1) < 1) {
    method_error(ctx, "not enough residual degrees of freedom for repeated-measures ANOVA")
  }

  # Long format: one row per (subject, condition).
  y_long <- as.numeric(t(wide))
  g_long <- rep(group_names, times = n_subj)
  s_long <- rep(subj_levels, each = k)

  dat <- data.frame(
    value = y_long,
    measure = factor(g_long, levels = group_names),
    subject = factor(s_long, levels = subj_levels)
  )
  fit <- tryCatch(
    stats::aov(value ~ measure + Error(subject/measure), data = dat),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  strata <- summary(fit)
  factor_tab <- NULL
  subject_tab <- NULL
  for (stratum in strata) {
    for (tab in stratum) {
      rn <- trimws(rownames(tab))
      if ("measure" %in% rn) {
        factor_tab <- tab
      } else if (!is.null(subject_tab) || length(rn) != 1L ||
                 !identical(rn[[1L]], "Residuals")) {
        next
      } else {
        subject_tab <- tab
      }
    }
  }
  if (is.null(factor_tab) || is.null(subject_tab)) {
    method_error(ctx, "could not extract the repeated-measures ANOVA strata")
  }
  factor_rn <- trimws(rownames(factor_tab))
  f_row <- match("measure", factor_rn)
  r_row <- match("Residuals", factor_rn)
  f_value <- unname(factor_tab[f_row, "F value"])
  p_value <- unname(factor_tab[f_row, "Pr(>F)"])
  if (is.na(f_value) || is.na(p_value)) {
    method_error(ctx, "the repeated-measures effect could not be tested")
  }

  table_rows <- list(
    list(source = sc("Subject (between)"),
         df = sc(unname(subject_tab[1L, "Df"])),
         ss = sc(unname(subject_tab[1L, "Sum Sq"])),
         ms = sc(unname(subject_tab[1L, "Mean Sq"])),
         f = na_sc(), p = na_sc()),
    list(source = sc("Measure (within)"),
         df = sc(unname(factor_tab[f_row, "Df"])),
         ss = sc(unname(factor_tab[f_row, "Sum Sq"])),
         ms = sc(unname(factor_tab[f_row, "Mean Sq"])),
         f = sc(f_value), p = sc(p_value)),
    list(source = sc("Residual (within)"),
         df = sc(unname(factor_tab[r_row, "Df"])),
         ss = sc(unname(factor_tab[r_row, "Sum Sq"])),
         ms = sc(unname(factor_tab[r_row, "Mean Sq"])),
         f = na_sc(), p = na_sc())
  )

  group_stats <- lapply(seq_len(k), function(j) {
    vals <- group_values[[j]][!is.na(group_values[[j]])]
    list(
      name = sc(group_names[j]),
      n = sc(as.integer(length(vals))),
      mean = sc(if (length(vals)) mean(vals) else NA_real_),
      sd = sc(if (length(vals) >= 2L) stats::sd(vals) else NA_real_)
    )
  })

  result <- list(
    f = sc(f_value),
    df1 = sc(unname(factor_tab[f_row, "Df"])),
    df2 = sc(unname(factor_tab[r_row, "Df"])),
    p = sc(p_value),
    table = table_rows,
    sphericityNote = sc(paste(
      "Sphericity assumed (all subjects have one measurement per condition);",
      "no Greenhouse-Geisser or Huynh-Feldt correction is applied."
    )),
    groupStats = group_stats
  )
  if (length(dropped_subjects) > 0L) {
    result$note <- sc(sprintf(
      "%d subject(s) with incomplete measurements were excluded: %s",
      length(dropped_subjects), paste(dropped_subjects, collapse = ", ")
    ))
  }
  result
})

register_method("friedman", function(params) {
  ctx <- "friedman"
  parsed <- parse_group_columns_raw(params, ctx, min_groups = 2L)
  group_names <- parsed$names
  group_values <- parsed$values
  subjects <- as_id_input(params$subjectIds, "subjectIds", ctx)
  k <- length(group_names)

  # Pivot to the complete-blocks matrix friedman.test expects (rows = blocks).
  wide <- repeated_complete_wide(group_names, group_values, subjects, ctx)
  dropped_subjects <- setdiff(
    unique(subjects[!is.na(subjects) & nzchar(subjects)]), rownames(wide)
  )
  if (nrow(wide) < 2L) {
    method_error(ctx, "at least 2 subjects with a complete set of measurements are required")
  }
  test <- tryCatch(
    suppressWarnings(stats::friedman.test(wide)),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  result <- list(
    chi2 = sc(unname(test$statistic)),
    df = sc(unname(test$parameter)),
    p = sc(unname(test$p.value)),
    nSubjects = sc(as.integer(nrow(wide))),
    nGroups = sc(as.integer(k))
  )
  if (length(dropped_subjects) > 0L) {
    result$note <- sc(sprintf(
      "%d subject(s) with incomplete measurements were excluded: %s",
      length(dropped_subjects), paste(dropped_subjects, collapse = ", ")
    ))
  }
  result
})

register_method("kruskalWallis", function(params) {
  ctx <- "kruskalWallis"
  groups <- params$groups
  if (is.null(groups) || !is.list(groups) || length(groups) < 2L) {
    method_error(ctx, "'groups' must contain at least 2 groups")
  }
  group_names <- character(length(groups))
  group_values <- vector("list", length(groups))
  for (i in seq_along(groups)) {
    g <- groups[[i]]
    if (is.null(g) || is.null(g$name) || is.null(g$values)) {
      method_error(ctx, sprintf("group %d must have 'name' and 'values'", i))
    }
    group_names[i] <- string_param(g$name, sprintf("groups[[%d]]$name", i), ctx)
    group_values[[i]] <- clean_numeric(
      as_numeric_input(g$values, sprintf("groups[[%d]]$values", i), ctx),
      sprintf("groups[[%d]]$values", i),
      ctx
    )
  }
  if (anyDuplicated(group_names)) {
    method_error(ctx, "group names must be unique")
  }

  y <- unlist(group_values, use.names = FALSE)
  grp <- factor(rep(group_names, vapply(group_values, length, integer(1))),
                levels = group_names)
  test <- tryCatch(
    suppressWarnings(stats::kruskal.test(y ~ grp)),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  h_value <- unname(test$statistic)
  df_value <- unname(test$parameter)
  p_value <- unname(test$p.value)

  # Dunn's multiple-comparison test (Dunn 1964) with the tie correction;
  # normal-approximation z statistics adjusted across the pair family.
  p_adj <- p_adjust_method_param(
    params$pAdj, "pAdj", ctx,
    allowed = c("bh", "fdr", "holm", "hochberg", "bonferroni", "by", "none"),
    default = "bh"
  )
  n_total <- length(y)
  ranks <- base::rank(y)
  tie_counts <- as.numeric(table(y))
  tie_term <- sum(tie_counts^3 - tie_counts) / (12 * (n_total - 1))
  sigma2 <- n_total * (n_total + 1) / 12 - tie_term
  mean_ranks <- vapply(group_names, function(gn) mean(ranks[grp == gn]), numeric(1))
  sizes <- vapply(group_values, length, integer(1))

  pairs <- utils::combn(seq_along(group_names), 2L)
  dunn_rows <- list()
  raw_p <- numeric(ncol(pairs))
  for (j in seq_len(ncol(pairs))) {
    i1 <- pairs[1L, j]
    i2 <- pairs[2L, j]
    se <- sqrt(sigma2 * (1 / sizes[i1] + 1 / sizes[i2]))
    zval <- if (se > 0) (mean_ranks[i2] - mean_ranks[i1]) / se else NA_real_
    raw_p[j] <- if (is.finite(zval)) 2 * stats::pnorm(-abs(zval)) else NA_real_
    dunn_rows[[j]] <- list(
      group1 = sc(group_names[i2]),
      group2 = sc(group_names[i1]),
      meanRank1 = sc(mean_ranks[i2]),
      meanRank2 = sc(mean_ranks[i1]),
      z = sc(zval),
      p = sc(raw_p[j]),
      pAdj = sc(raw_p[j])
    )
  }
  adjusted <- stats::p.adjust(raw_p, method = p_adjust_method(p_adj))
  for (j in seq_along(dunn_rows)) dunn_rows[[j]]$pAdj <- sc(adjusted[j])

  list(
    h = sc(h_value),
    df = sc(df_value),
    p = sc(p_value),
    pAdj = sc(p_adj),
    dunn = dunn_rows
  )
})

# ---------------------------------------------------------------------------
# Regression extensions: ANCOVA, mixed model, logistic, Cox
# ---------------------------------------------------------------------------

register_method("ancova", function(params) {
  ctx <- "ancova"
  x_raw <- as_numeric_input(params$x, "x", ctx)
  y_raw <- as_numeric_input(params$y, "y", ctx)
  if (length(x_raw) != length(y_raw)) {
    method_error(ctx, "'x' and 'y' must have the same length")
  }
  has_groups <- !is.null(params$groups)
  if (has_groups) {
    group_raw <- as_character_input(params$groups, "groups", ctx)
    if (length(group_raw) != length(y_raw)) {
      method_error(ctx, "'x', 'y', and 'groups' must have the same length")
    }
    keep <- !(is.na(x_raw) | is.na(y_raw) | is.na(group_raw)) & nzchar(group_raw)
  } else {
    group_raw <- rep(NA_character_, length(y_raw))
    keep <- !(is.na(x_raw) | is.na(y_raw))
  }
  if (any(is.infinite(x_raw) | is.infinite(y_raw))) {
    method_error(ctx, "inputs must contain only finite numbers or missing values")
  }
  x <- x_raw[keep]
  y <- y_raw[keep]
  g <- group_raw[keep]
  if (length(y) < 3L) {
    method_error(ctx, "at least 3 complete observations are required")
  }
  interaction <- logical_param(params$interaction, "interaction", ctx, default = FALSE)
  level <- ci_param(params, ctx)

  if (has_groups) {
    if (length(unique(g)) < 2L) {
      method_error(ctx, "'groups' must contain at least 2 levels")
    }
    grp <- factor(g, levels = sort(unique(g)))
    formula <- if (interaction) y ~ x * grp else y ~ x + grp
  } else {
    if (length(unique(x)) < 2L) {
      method_error(ctx, "'x' must contain at least 2 distinct values")
    }
    grp <- NULL
    formula <- y ~ x
  }
  dat <- if (has_groups) data.frame(y = y, x = x, grp = grp) else data.frame(y = y, x = x)
  fit <- tryCatch(
    stats::lm(formula, data = dat),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  sm <- stats::summary.lm(fit)
  coefs <- sm$coefficients
  # Wald-type coefficient intervals from the fitted linear model. confint()
  # can fail for rank-deficient fits, so fall back to missing bounds rather
  # than discarding an otherwise valid ANCOVA.
  ci_mat <- tryCatch(
    stats::confint(fit, level = level),
    error = function(err) NULL
  )
  coef_rows <- lapply(rownames(coefs), function(nm) {
    ci_row <- if (!is.null(ci_mat) && nm %in% rownames(ci_mat)) {
      ci_mat[nm, ]
    } else {
      c(NA_real_, NA_real_)
    }
    list(
      name = sc(nm),
      estimate = sc(unname(coefs[nm, 1L])),
      se = sc(unname(coefs[nm, 2L])),
      t = sc(unname(coefs[nm, 3L])),
      p = sc(unname(coefs[nm, 4L])),
      ciLow = sc(unname(ci_row[1L])),
      ciHigh = sc(unname(ci_row[2L]))
    )
  })
  fstat <- sm$fstatistic
  if (is.null(fstat) || any(!is.finite(fstat))) {
    f_value <- NA_real_
    p_value <- NA_real_
  } else {
    f_value <- unname(fstat[[1L]])
    p_value <- stats::pf(fstat[[1L]], fstat[[2L]], fstat[[3L]], lower.tail = FALSE)
  }

  result <- list(
    coefTable = coef_rows,
    f = sc(f_value),
    p = sc(p_value),
    r2 = sc(unname(sm$r.squared)),
    r2Adj = sc(unname(sm$adj.r.squared)),
    n = sc(as.integer(length(y))),
    model = sc(if (has_groups && interaction) "y ~ x * group" else
                 if (has_groups) "y ~ x + group" else "y ~ x")
  )

  if (has_groups) {
    adj_rows <- NULL
    used_emmeans <- FALSE
    if (requireNamespace("emmeans", quietly = TRUE)) {
      em <- tryCatch(
        emmeans::emmeans(fit, specs = "grp"),
        error = function(err) NULL
      )
      if (!is.null(em)) {
        emdf <- as.data.frame(em)
        adj_rows <- lapply(seq_len(nrow(emdf)), function(i) {
          list(
            name = sc(as.character(emdf[[1L]][i])),
            mean = sc(unname(emdf$emmean[i])),
            se = sc(unname(emdf$SE[i])),
            ciLow = sc(unname(emdf$lower.CL[i])),
            ciHigh = sc(unname(emdf$upper.CL[i]))
          )
        })
        used_emmeans <- TRUE
      }
    }
    if (!used_emmeans) {
      # lsmeans-free fallback: adjusted mean per group predicted at the
      # overall covariate mean, with t-based confidence intervals.
      crit <- if (df.residual(fit) > 0) {
        stats::qt((1 + level) / 2, df = df.residual(fit))
      } else {
        NA_real_
      }
      x_ref <- mean(x)
      levels_gr <- levels(grp)
      adj_rows <- lapply(levels_gr, function(lv) {
        nd <- data.frame(x = x_ref, grp = factor(lv, levels = levels_gr))
        pred <- tryCatch(
          stats::predict.lm(fit, newdata = nd, se.fit = TRUE),
          error = function(err) NULL
        )
        if (is.null(pred)) {
          list(name = sc(lv), mean = na_sc(), se = na_sc(),
               ciLow = na_sc(), ciHigh = na_sc())
        } else {
          est <- unname(pred$fit)
          se <- unname(pred$se.fit)
          list(
            name = sc(lv),
            mean = sc(est),
            se = sc(se),
            ciLow = sc(est - crit * se),
            ciHigh = sc(est + crit * se)
          )
        }
      })
    }
    result$groupAdjMeans <- adj_rows
  }
  result
})

register_method("mixedModel", function(params) {
  ctx <- "mixedModel"
  if (!requireNamespace("lme4", quietly = TRUE)) {
    method_error(ctx, "the 'lme4' package is required but not installed")
  }
  y_raw <- as_numeric_input(params$y, "y", ctx)
  group_raw <- as_character_input(params$group, "group", ctx)
  subj_raw <- as_id_input(params$subject, "subject", ctx)
  if (length(y_raw) != length(group_raw) || length(y_raw) != length(subj_raw)) {
    method_error(ctx, "'y', 'group', and 'subject' must have the same length")
  }
  if (any(is.infinite(y_raw))) {
    method_error(ctx, "'y' must contain only finite numbers or missing values")
  }
  keep <- !(is.na(y_raw) | is.na(group_raw) | is.na(subj_raw)) &
    nzchar(group_raw) & nzchar(subj_raw)
  y <- y_raw[keep]
  g <- group_raw[keep]
  s <- subj_raw[keep]
  if (length(y) < 4L) {
    method_error(ctx, "at least 4 complete observations are required")
  }
  g_levels <- sort(unique(g))
  s_levels <- sort(unique(s))
  if (length(g_levels) < 2L) {
    method_error(ctx, "'group' must contain at least 2 levels")
  }
  if (length(s_levels) < 2L) {
    method_error(ctx, "'subject' must contain at least 2 levels")
  }
  if (length(s_levels) >= length(y)) {
    method_error(ctx, paste(
      "each subject must contribute more than one observation;",
      "the number of subjects must be smaller than the number of observations"
    ))
  }

  dat <- data.frame(
    y = y,
    group = factor(g, levels = g_levels),
    subject = factor(s, levels = s_levels)
  )
  fit <- tryCatch(
    lme4::lmer(y ~ group + (1 | subject), data = dat, REML = TRUE),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  sm <- base::summary(fit)
  coefs <- sm$coefficients
  fixed_rows <- lapply(rownames(coefs), function(nm) {
    list(
      name = sc(nm),
      estimate = sc(unname(coefs[nm, 1L])),
      se = sc(unname(coefs[nm, 2L])),
      t = sc(unname(coefs[nm, 3L]))
    )
  })

  # Overall fixed-effect test. emmeans::joint_tests supplies an F test with
  # estimated denominator df; without it, fall back to the asymptotic
  # Wald chi-square (no p value is invented).
  group_effect <- NULL
  if (requireNamespace("emmeans", quietly = TRUE)) {
    jt <- tryCatch(
      as.data.frame(emmeans::joint_tests(fit)),
      error = function(err) NULL
    )
    if (!is.null(jt) && nrow(jt) >= 1L) {
      jrow <- which(jt[["model term"]] == "group")
      if (length(jrow) == 1L) {
        jrow <- jrow[1L]
        f_ratio <- unname(jt[["F.ratio"]][jrow])
        df1 <- unname(jt$df1[jrow])
        df2 <- unname(jt$df2[jrow])
        pval <- unname(jt$p.value[jrow])
        if (is.finite(f_ratio) && is.finite(df1)) {
          if (!is.finite(pval) && is.finite(df2)) {
            pval <- stats::pf(f_ratio, df1, df2, lower.tail = FALSE)
          } else if (!is.finite(pval)) {
            pval <- stats::pchisq(f_ratio * df1, df = df1, lower.tail = FALSE)
          }
          group_effect <- list(
            f = sc(f_ratio),
            df1 = sc(df1),
            df2 = sc(if (is.finite(df2)) df2 else NA_real_),
            p = sc(pval)
          )
        }
      }
    }
  }

  vc <- as.data.frame(lme4::VarCorr(fit))
  var_subject <- NA_real_
  sd_subject <- NA_real_
  subj_row <- which(vc$grp == "subject" & vc$var1 == "(Intercept)")
  if (length(subj_row) == 1L) var_subject <- unname(vc$vcov[subj_row])
  if (length(subj_row) == 1L) sd_subject <- unname(vc$sdcor[subj_row])
  resid_row <- which(vc$grp == "Residual")
  var_residual <- if (length(resid_row) == 1L) unname(vc$vcov[resid_row]) else NA_real_
  # Intraclass correlation for the random intercept. Undefined when either
  # variance component is unavailable or the residual variance is zero.
  icc <- if (
    is.finite(var_subject) && is.finite(var_residual) &&
      var_residual > 0 && (var_subject + var_residual) > 0
  ) {
    var_subject / (var_subject + var_residual)
  } else {
    NA_real_
  }

  singular <- tryCatch(isTRUE(lme4::isSingular(fit)), error = function(err) NA)

  list(
    fixedEffects = fixed_rows,
    groupEffect = group_effect,
    aic = sc(unname(stats::AIC(fit))),
    bic = sc(unname(stats::BIC(fit))),
    logLik = sc(unname(as.numeric(stats::logLik(fit)))),
    varSubject = sc(var_subject),
    sdSubject = sc(sd_subject),
    varResidual = sc(var_residual),
    icc = sc(icc),
    singular = sc(singular),
    n = sc(as.integer(length(y))),
    nSubjects = sc(as.integer(length(s_levels))),
    nGroups = sc(as.integer(length(g_levels))),
    notes = sc(paste(
      "Random-intercept model y ~ group + (1 | subject) fitted by lme4::lmer",
      "with REML. Individual fixed-effect p values are not reported (they",
      "require lmerTest); the group effect uses emmeans::joint_tests when the",
      "emmeans package is available. Only a single fixed factor and a random",
      "intercept are supported; random slopes, crossed factors and nested",
      "random effects are not."
    ))
  )
})

# Concordance (C statistic, the Mann-Whitney U between the predicted
# probabilities of the two outcome classes, scaled to [0, 1]).
concordance_statistic <- function(response, probs) {
  pos <- probs[response == 1L]
  neg <- probs[response == 0L]
  if (length(pos) == 0L || length(neg) == 0L) {
    return(NA_real_)
  }
  # Mann-Whitney U via ranks: concordant pairs count once, ties half.
  ranks <- base::rank(probs)
  u <- sum(ranks[response == 1L]) - length(pos) * (length(pos) + 1) / 2
  u / (length(pos) * length(neg))
}

register_method("logistic", function(params) {
  ctx <- "logistic"
  y_raw <- as_numeric_input(params$y, "y", ctx)
  x_raw <- as_numeric_input(params$x, "x", ctx)
  if (length(y_raw) != length(x_raw)) {
    method_error(ctx, "'y' and 'x' must have the same length")
  }
  if (any(is.infinite(y_raw) | is.infinite(x_raw))) {
    method_error(ctx, "inputs must contain only finite numbers or missing values")
  }
  keep <- !(is.na(y_raw) | is.na(x_raw))
  y <- y_raw[keep]
  x <- x_raw[keep]
  if (length(y) < 3L) {
    method_error(ctx, "at least 3 complete observations are required")
  }
  if (!all(y %in% c(0, 1))) {
    method_error(ctx, "'y' must contain only 0 and 1 values")
  }
  if (length(unique(y)) < 2L) {
    method_error(ctx, "'y' must contain both outcomes (0 and 1)")
  }

  # A binary predictor may be relabelled: xLabels, when it supplies one label
  # per distinct sorted value of a two-level x, turns x into a factor.
  use_factor <- FALSE
  x_levels <- sort(unique(x))
  if (!is.null(params$xLabels)) {
    x_labels <- as_character_input(params$xLabels, "xLabels", ctx)
    if (length(x_levels) == 2L && length(x_labels) == 2L &&
        all(nzchar(x_labels)) && !any(is.na(x_labels))) {
      xf <- factor(x, levels = x_levels, labels = x_labels)
      use_factor <- TRUE
    }
  }

  dat <- if (use_factor) data.frame(y = y, x = xf) else data.frame(y = y, x = x)
  fit <- tryCatch(
    suppressWarnings(stats::glm(y ~ x, family = stats::binomial(), data = dat)),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  sm <- base::summary(fit)
  coefs <- sm$coefficients
  ci_mat <- tryCatch(
    stats::confint(fit, level = 0.95),
    error = function(err) NULL
  )
  if (is.null(ci_mat)) {
    ci_mat <- tryCatch(stats::confint.default(fit, level = 0.95), error = function(e) NULL)
  }
  coef_rows <- lapply(rownames(coefs), function(nm) {
    est <- unname(coefs[nm, 1L])
    se <- unname(coefs[nm, 2L])
    if (!is.null(ci_mat) && nm %in% rownames(ci_mat)) {
      low <- unname(ci_mat[nm, 1L])
      high <- unname(ci_mat[nm, 2L])
    } else {
      zcrit <- stats::qnorm(0.975)
      low <- est - zcrit * se
      high <- est + zcrit * se
    }
    list(
      name = sc(nm),
      estimate = sc(est),
      se = sc(se),
      z = sc(unname(coefs[nm, 3L])),
      p = sc(unname(coefs[nm, 4L])),
      oddsRatio = sc(exp(est)),
      orLow = sc(exp(low)),
      orHigh = sc(exp(high))
    )
  })

  probs <- as.numeric(stats::predict(fit, type = "response"))
  c_stat <- concordance_statistic(y, probs)
  predicted <- as.integer(probs >= 0.5)
  tp <- sum(predicted == 1L & y == 1L)
  tn <- sum(predicted == 0L & y == 0L)
  fp <- sum(predicted == 1L & y == 0L)
  fn <- sum(predicted == 0L & y == 1L)
  lr_chi2 <- unname(fit$null.deviance - fit$deviance)
  lr_df <- unname(fit$df.null - fit$df.residual)
  lr_p <- if (is.finite(lr_chi2) && lr_df > 0) {
    stats::pchisq(lr_chi2, df = lr_df, lower.tail = FALSE)
  } else {
    NA_real_
  }

  separation <- any(probs <= 1e-8 | probs >= 1 - 1e-8)
  result <- list(
    coefTable = coef_rows,
    deviance = sc(unname(fit$deviance)),
    nullDeviance = sc(unname(fit$null.deviance)),
    aic = sc(unname(stats::AIC(fit))),
    concordance = sc(c_stat),
    confusion = list(
      truePositive = sc(as.integer(tp)),
      falsePositive = sc(as.integer(fp)),
      trueNegative = sc(as.integer(tn)),
      falseNegative = sc(as.integer(fn)),
      accuracy = sc((tp + tn) / length(y))
    ),
    lrChi2 = sc(lr_chi2),
    lrDf = sc(as.integer(round(lr_df))),
    lrP = sc(lr_p),
    n = sc(as.integer(length(y))),
    predictor = sc(if (use_factor) "factor" else "numeric")
  )
  if (separation) {
    result$notes <- sc(paste(
      "Fitted probabilities are numerically 0 or 1 for some observations",
      "(perfect or near-perfect separation); coefficient estimates and",
      "odds ratios may be unreliable."
    ))
  }
  result
})

register_method("cox", function(params) {
  ctx <- "cox"
  if (!requireNamespace("survival", quietly = TRUE)) {
    method_error(ctx, "the 'survival' package is required but not installed")
  }
  time_raw <- as_numeric_input(params$time, "time", ctx)
  status_raw <- as_numeric_input(params$status, "status", ctx)
  if (length(time_raw) != length(status_raw)) {
    method_error(ctx, "'time' and 'status' must have the same length")
  }
  if (any(is.infinite(time_raw) | is.infinite(status_raw))) {
    method_error(ctx, "inputs must contain only finite numbers or missing values")
  }
  if (any(time_raw[!is.na(time_raw)] < 0)) {
    method_error(ctx, "'time' must be non-negative")
  }
  if (!all(status_raw[!is.na(status_raw)] %in% c(0, 1))) {
    method_error(ctx, "'status' must contain only 1 (event) or 0 (censored)")
  }

  # Terms: a single factor from `groups` and/or numeric covariate columns
  # from `covariates` (row-major: one inner array per observation).
  covariates <- params$covariates
  covariate_names <- character(0)
  covariate_mat <- NULL
  factor_values <- NULL
  if (!is.null(covariates)) {
    if (is.list(covariates) && length(covariates) > 0L &&
        is.list(covariates[[1L]])) {
      covariate_mat <- as_numeric_matrix(covariates, "covariates", ctx)
      if (nrow(covariate_mat) != length(time_raw)) {
        method_error(ctx, "'covariates' must have one row per observation")
      }
      covariate_names <- sprintf("x%d", seq_len(ncol(covariate_mat)))
      colnames(covariate_mat) <- covariate_names
    } else {
      factor_values <- as_character_input(covariates, "covariates", ctx)
    }
  }
  if (!is.null(params$groups)) {
    if (!is.null(factor_values)) {
      method_error(ctx, "pass either 'groups' or a character 'covariates' vector, not both")
    }
    factor_values <- as_character_input(params$groups, "groups", ctx)
  }
  if (is.null(factor_values) && is.null(covariate_mat)) {
    method_error(ctx, "either 'groups' or 'covariates' is required")
  }

  keep <- !(is.na(time_raw) | is.na(status_raw))
  if (!is.null(factor_values)) {
    keep <- keep & !is.na(factor_values) & nzchar(factor_values)
  }
  if (!is.null(covariate_mat)) {
    keep <- keep & stats::complete.cases(covariate_mat)
  }
  time <- time_raw[keep]
  status <- status_raw[keep]
  if (length(time) < 5L) {
    method_error(ctx, "at least 5 complete observations are required")
  }
  if (sum(status == 1) == 0L) {
    method_error(
      ctx,
      "no events: every observation is censored, so the Cox model is not estimable"
    )
  }
  dat <- data.frame(time = time, status = status)
  factor_single_binary <- FALSE
  if (!is.null(factor_values)) {
    g <- factor_values[keep]
    g_levels <- sort(unique(g))
    if (length(g_levels) < 2L) {
      method_error(ctx, "the group variable must contain at least 2 levels")
    }
    dat$group <- factor(g, levels = g_levels)
    factor_single_binary <- length(g_levels) == 2L &&
      is.null(covariate_mat)
  }
  if (!is.null(covariate_mat)) {
    covariate_mat <- covariate_mat[keep, , drop = FALSE]
    for (nm in colnames(covariate_mat)) dat[[nm]] <- covariate_mat[, nm]
  }

  rhs <- paste(c(
    if (!is.null(factor_values)) "group" else NULL,
    covariate_names
  ), collapse = " + ")
  fit <- tryCatch(
    suppressWarnings(survival::coxph(
      stats::as.formula(paste("survival::Surv(time, status) ~", rhs)),
      data = dat,
      control = survival::coxph.control(iter.max = 200, outer.max = 1000)
    )),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  sm <- base::summary(fit)
  coefs <- sm$coefficients
  coef_rows <- lapply(rownames(coefs), function(nm) {
    list(
      name = sc(nm),
      coef = sc(unname(coefs[nm, 1L])),
      expCoef = sc(unname(coefs[nm, 2L])),
      se = sc(unname(coefs[nm, 3L])),
      z = sc(unname(coefs[nm, 4L])),
      p = sc(unname(coefs[nm, 5L]))
    )
  })
  concordance <- if (!is.null(sm$concordance) && "C" %in% names(sm$concordance)) {
    unname(sm$concordance[["C"]])
  } else {
    NA_real_
  }

  result <- list(
    coefTable = coef_rows,
    concordance = sc(concordance),
    n = sc(as.integer(fit$n)),
    nEvent = sc(as.integer(fit$nevent)),
    logLik = sc(unname(as.numeric(stats::logLik(fit))))
  )
  if (factor_single_binary) {
    lr <- tryCatch(
      survival::survdiff(survival::Surv(time, status) ~ group, data = dat),
      error = function(err) NULL
    )
    if (!is.null(lr)) {
      lr_chisq <- unname(lr$chisq)
      lr_df <- length(lr$n) - 1L
      if (is.finite(lr_chisq) && lr_df > 0) {
        result$logrankP <- sc(stats::pchisq(lr_chisq, df = lr_df, lower.tail = FALSE))
      }
    }
  }
  result
})

# ---------------------------------------------------------------------------
# Matrix methods: pairwise t tests, correlation matrix, partial correlation
# ---------------------------------------------------------------------------

# Resolve one member of a ttestMatrix `pairs` entry: a column name or a
# 1-based column index.
resolve_column_ref <- function(el, names, ctx) {
  if (is.list(el) && length(el) == 1L) el <- el[[1L]]
  if (length(el) != 1L) {
    method_error(ctx, "each pair must reference exactly one column")
  }
  if (is.character(el)) {
    idx <- match(el, names)
    if (is.na(idx)) {
      method_error(ctx, sprintf("unknown column '%s' in pairs", el))
    }
    return(as.integer(idx))
  }
  if (is.numeric(el) && !is.na(el)) {
    idx <- as.integer(el)
    if (idx < 1L || idx > length(names)) {
      method_error(ctx, sprintf("column index %d is out of range", as.numeric(el)))
    }
    return(idx)
  }
  method_error(ctx, "each pair entry must be a column name or 1-based index")
}

register_method("ttestMatrix", function(params) {
  ctx <- "ttestMatrix"
  columns <- params$columns
  if (is.null(columns) || !is.list(columns) || length(columns) < 2L) {
    method_error(ctx, "'columns' must contain at least 2 columns")
  }
  col_names <- character(length(columns))
  col_values <- vector("list", length(columns))
  for (i in seq_along(columns)) {
    col <- columns[[i]]
    if (is.null(col) || is.null(col$name) || is.null(col$values)) {
      method_error(ctx, sprintf("column %d must have 'name' and 'values'", i))
    }
    col_names[i] <- string_param(col$name, sprintf("columns[[%d]]$name", i), ctx)
    # A high-throughput screen (e.g. 24 genes x two conditions) routinely has
    # a failed assay or a constant column after Ct rounding. Keep such columns
    # in the design and report their comparisons as NA instead of aborting the
    # whole matrix; valid comparisons still get the requested adjustment.
    col_values[[i]] <- clean_numeric(
      as_numeric_input(col$values, sprintf("columns[[%d]]$values", i), ctx),
      sprintf("columns[[%d]]$values", i),
      ctx,
      min_length = 0L
    )
  }
  if (anyDuplicated(col_names)) {
    method_error(ctx, "column names must be unique")
  }
  welch <- logical_param(params$welch, "welch", ctx, default = TRUE)
  p_adj <- p_adjust_method_param(
    params$pAdj, "pAdj", ctx,
    allowed = c("none", "bh", "fdr", "holm", "hochberg",
                "bonferroni", "by"),
    default = "none"
  )
  level <- ci_param(params, ctx)

  requested_pairs <- params$pairs
  if (is.null(requested_pairs)) {
    combos <- utils::combn(seq_along(col_names), 2L)
    pair_list <- lapply(seq_len(ncol(combos)), function(j) combos[, j])
  } else {
    if (!is.list(requested_pairs) || length(requested_pairs) == 0L) {
      method_error(ctx, "'pairs' must be an array of [columnA, columnB] pairs")
    }
    pair_list <- lapply(requested_pairs, function(pair) {
      if (!is.list(pair) || length(pair) != 2L) {
        method_error(ctx, "each pair must be a two-element array")
      }
      c(
        resolve_column_ref(pair[[1L]], col_names, ctx),
        resolve_column_ref(pair[[2L]], col_names, ctx)
      )
    })
  }

  rows <- lapply(pair_list, function(pair) {
    a <- col_values[[pair[1L]]]
    b <- col_values[[pair[2L]]]
    labels <- list(
      group1 = sc(col_names[pair[2L]]),
      group2 = sc(col_names[pair[1L]])
    )
    failed <- function(detail) {
      c(labels, list(
        meanDiff = na_sc(),
        ciLow = na_sc(),
        ciHigh = na_sc(),
        t = na_sc(),
        df = na_sc(),
        p = na_sc(),
        pAdj = na_sc(),
        error = sc(detail)
      ))
    }
    if (length(a) < 2L || length(b) < 2L) {
      return(failed(sprintf(
        "requires at least 2 non-missing values per column (got %d and %d)",
        length(a), length(b)
      )))
    }
    test <- tryCatch(
      stats::t.test(a, b, var.equal = !welch, alternative = "two.sided",
                    conf.level = level),
      error = function(err) err
    )
    if (inherits(test, "error")) {
      return(failed(sprintf(
        "columns '%s' and '%s': %s", col_names[pair[1L]], col_names[pair[2L]],
        conditionMessage(test)
      )))
    }
    ci <- as.numeric(test$conf.int)
    c(labels, list(
      meanDiff = sc(mean(a) - mean(b)),
      ciLow = sc(ci[1L]),
      ciHigh = sc(ci[2L]),
      t = sc(unname(test$statistic)),
      df = sc(unname(test$parameter)),
      p = sc(unname(test$p.value)),
      pAdj = sc(unname(test$p.value))
    ))
  })
  n_failed <- 0L
  if (length(rows) > 0L) {
    raw_p <- vapply(rows, function(row) as.numeric(row$p), numeric(1))
    n_failed <- sum(vapply(rows, function(row) !is.null(row$error), logical(1)))
    adjusted <- stats::p.adjust(raw_p, method = p_adjust_method(p_adj))
    for (j in seq_along(rows)) rows[[j]]$pAdj <- sc(adjusted[j])
  }

  note <- paste(
    "pAdj is a stats::p.adjust family; Tukey's HSD has no",
    "t-test-matrix equivalent."
  )
  if (n_failed > 0L) {
    note <- paste(
      note,
      sprintf(
        "%d comparison(s) could not be computed and are reported as NA.",
        n_failed
      )
    )
  }
  list(
    comparisons = rows,
    pAdj = sc(p_adj),
    welch = sc(welch),
    nComparisons = sc(as.integer(length(rows))),
    nFailed = sc(as.integer(n_failed)),
    note = sc(note)
  )
})

register_method("corrmatrix", function(params) {
  ctx <- "corrmatrix"
  columns <- params$columns
  if (is.null(columns) || !is.list(columns) || length(columns) < 2L) {
    method_error(ctx, "'columns' must contain at least 2 columns")
  }
  col_names <- character(length(columns))
  col_values <- vector("list", length(columns))
  for (i in seq_along(columns)) {
    col <- columns[[i]]
    if (is.null(col) || is.null(col$name) || is.null(col$values)) {
      method_error(ctx, sprintf("column %d must have 'name' and 'values'", i))
    }
    col_names[i] <- string_param(col$name, sprintf("columns[[%d]]$name", i), ctx)
    col_values[[i]] <- as_numeric_input(col$values, sprintf("columns[[%d]]$values", i), ctx)
  }
  if (anyDuplicated(col_names)) {
    method_error(ctx, "column names must be unique")
  }
  method <- string_param(params$method, "method", ctx, default = "pearson")
  if (!(method %in% c("pearson", "spearman"))) {
    method_error(ctx, "'method' must be 'pearson' or 'spearman'")
  }

  k <- length(col_names)
  r_mat <- matrix(NA_real_, nrow = k, ncol = k,
                  dimnames = list(col_names, col_names))
  diag(r_mat) <- 1
  pair_rows <- list()
  for (i in seq_len(k - 1L)) {
    for (j in seq(i + 1L, k)) {
      pair <- complete_pair(col_values[[i]], col_values[[j]], ctx,
                            col_names[i], col_names[j])
      r_value <- NA_real_
      p_value <- NA_real_
      if (pair$n >= 3L &&
          stats::sd(pair$x) > 0 && stats::sd(pair$y) > 0) {
        test <- tryCatch(
          suppressWarnings(stats::cor.test(pair$x, pair$y, method = method,
                                           alternative = "two.sided")),
          error = function(err) NULL
        )
        if (!is.null(test)) {
          r_value <- unname(test$estimate)
          p_value <- unname(test$p.value)
        }
      }
      r_mat[i, j] <- r_value
      r_mat[j, i] <- r_value
      pair_rows[[length(pair_rows) + 1L]] <- list(
        var1 = sc(col_names[i]),
        var2 = sc(col_names[j]),
        r = sc(r_value),
        p = sc(p_value),
        n = sc(as.integer(pair$n))
      )
    }
  }

  list(
    pairs = pair_rows,
    matrix = unname(r_mat),
    names = as.list(col_names),
    method = sc(method)
  )
})

register_method("partialCorr", function(params) {
  ctx <- "partialCorr"
  x_raw <- as_numeric_input(params$x, "x", ctx)
  y_raw <- as_numeric_input(params$y, "y", ctx)
  z_raw <- as_numeric_input(params$z, "z", ctx)
  if (length(x_raw) != length(y_raw) || length(x_raw) != length(z_raw)) {
    method_error(ctx, "'x', 'y', and 'z' must have the same length")
  }
  if (any(is.infinite(x_raw) | is.infinite(y_raw) | is.infinite(z_raw))) {
    method_error(ctx, "inputs must contain only finite numbers or missing values")
  }
  keep <- !(is.na(x_raw) | is.na(y_raw) | is.na(z_raw))
  x <- x_raw[keep]
  y <- y_raw[keep]
  z <- z_raw[keep]
  if (length(x) < 4L) {
    method_error(ctx, "at least 4 complete observations are required")
  }
  if (length(unique(z)) < 2L) {
    method_error(ctx, "'z' must contain at least 2 distinct values")
  }
  rx <- tryCatch(
    stats::residuals(stats::lm(x ~ z)),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  ry <- tryCatch(
    stats::residuals(stats::lm(y ~ z)),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  if (stats::sd(rx) == 0 || stats::sd(ry) == 0) {
    method_error(ctx, "residual variance is zero; partial correlation is undefined")
  }
  r_value <- unname(stats::cor(rx, ry))
  df_value <- length(x) - 3L
  t_value <- r_value * sqrt(df_value / (1 - r_value^2))
  p_value <- 2 * stats::pt(-abs(t_value), df = df_value)
  list(
    r = sc(r_value),
    t = sc(t_value),
    df = sc(as.integer(df_value)),
    p = sc(p_value),
    n = sc(as.integer(length(x)))
  )
})

# ---------------------------------------------------------------------------
# Outlier tests: Grubbs and ROUT
# ---------------------------------------------------------------------------

register_method("grubbs", function(params) {
  ctx <- "grubbs"
  x <- clean_numeric(as_numeric_input(params$values, "values", ctx), "values", ctx)
  n <- length(x)
  if (n < 3L) {
    method_error(ctx, "the Grubbs test requires at least 3 non-missing values")
  }
  alpha <- scalar_numeric_param(params$alpha, "alpha", ctx, default = 0.05)
  if (alpha <= 0 || alpha >= 1) {
    method_error(ctx, "'alpha' must be greater than 0 and less than 1")
  }
  two_sided <- logical_param(params$twoSided, "twoSided", ctx, default = TRUE)
  s <- stats::sd(x)
  if (!is.finite(s) || s == 0) {
    method_error(ctx, "the values have zero variance")
  }
  m <- mean(x)
  deviations <- abs(x - m)
  idx <- which.max(deviations)
  g_value <- deviations[idx] / s

  # Grubbs (1969) critical value from the t distribution; the two-sided
  # table uses t(1 - alpha/(2n), n - 2), the one-sided table t(1 - alpha/n).
  tail_alpha <- if (two_sided) alpha / (2 * n) else alpha / n
  t_crit <- stats::qt(1 - tail_alpha, df = n - 2)
  critical <- ((n - 1) / sqrt(n)) * sqrt(t_crit^2 / (n - 2 + t_crit^2))

  # The G statistic maps to an externally studentized t value; the reported
  # p value is the Bonferroni-adjusted tail (n x single-point p), which is
  # coherent with the critical value: p < alpha <=> G > critical. A two-sided
  # test splits alpha across both tails (2n); a one-sided test uses one tail
  # (n). Using 2n for the one-sided case made p disagree with the critical
  # value (p = 2*alpha at the one-sided critical point).
  denom <- (n - 1)^2 - n * g_value^2
  t_stat <- if (denom > 0) {
    g_value * sqrt(n * (n - 2) / denom)
  } else {
    Inf
  }
  tail_multiplier <- if (two_sided) 2 * n else n
  p_value <- min(1, tail_multiplier * stats::pt(-t_stat, df = n - 2))

  list(
    g = sc(g_value),
    critical = sc(critical),
    p = sc(p_value),
    outlierIndex = sc(if (g_value > critical) as.integer(idx) else NA_integer_),
    outlierValue = sc(if (g_value > critical) x[idx] else NA_real_),
    isOutlier = sc(g_value > critical),
    n = sc(as.integer(n)),
    alpha = sc(alpha),
    twoSided = sc(two_sided)
  )
})

# 68.27th percentile of the absolute residuals (R's type-7 quantile matches
# the paper's proportional interpolation), with the small-N correction of
# Motulsky & Brown (2006) equation 1: RSDR = P68 * sqrt(N / (N - K)).
rout_p68 <- function(abs_resid) {
  stats::quantile(abs_resid, probs = 0.6827, names = FALSE, type = 7)
}

# Lorentzian (Cauchy) maximum-likelihood fit from the paper: minimize
# sum ln(1 + 0.5 * (r / RSDR)^2). The score equations are solved by
# iterative reweighting with w_i = 1 / (1 + 0.5 * RR_i^2), RSDR recomputed
# each iteration so the fit becomes adaptive (equation 8).
rout_robust_fit <- function(x_mat, y, k_params) {
  n <- nrow(x_mat)
  fit <- tryCatch(stats::lm.fit(x_mat, y), error = function(err) NULL)
  if (is.null(fit)) {
    return(NULL)
  }
  beta <- as.numeric(fit$coefficients)
  if (any(!is.finite(beta))) {
    return(NULL)
  }
  rsdr <- NA_real_
  for (iter in 1:200) {
    r <- y - as.numeric(x_mat %*% beta)
    p68 <- rout_p68(abs(r))
    rsdr <- p68 * sqrt(n / max(1, n - k_params))
    if (!is.finite(rsdr) || rsdr <= 0) {
      break
    }
    rr <- r / rsdr
    w <- sqrt(1 / (1 + 0.5 * rr^2))
    fit_w <- tryCatch(
      stats::lm.fit(x_mat * w, y * w),
      error = function(err) NULL
    )
    if (is.null(fit_w)) {
      break
    }
    beta_new <- as.numeric(fit_w$coefficients)
    if (any(!is.finite(beta_new))) {
      break
    }
    step <- max(abs(beta_new - beta))
    scale <- max(1, max(abs(beta_new)))
    beta <- beta_new
    if (step <= 1e-10 * scale) {
      break
    }
  }
  if (any(!is.finite(beta))) {
    return(NULL)
  }
  list(beta = beta, rsdr = rsdr)
}

# One FDR round: two-tailed t p values for the largest 30% of residuals
# (the paper caps the number of tested points at 30% of N), then the
# Benjamini-Hochberg step-up cut at q.
rout_detect_round <- function(r_active, rsdr, df, q) {
  n <- length(r_active)
  m <- floor(0.3 * n)
  if (m < 1L || df < 1L || !is.finite(rsdr) || rsdr <= 0) {
    return(integer(0))
  }
  ord <- order(abs(r_active), decreasing = TRUE)[seq_len(m)]
  tvals <- abs(r_active[ord]) / rsdr
  pvals <- 2 * stats::pt(-tvals, df = df)
  padj <- stats::p.adjust(pvals, method = "BH")
  ord[padj <= q]
}

register_method("routOutlier", function(params) {
  ctx <- "routOutlier"
  y_raw <- as_numeric_input(params$y, "y", ctx)
  if (any(is.infinite(y_raw))) {
    method_error(ctx, "'y' must contain only finite numbers or missing values")
  }
  has_x <- !is.null(params$x)
  if (has_x) {
    x_raw <- as_numeric_input(params$x, "x", ctx)
    if (length(x_raw) != length(y_raw)) {
      method_error(ctx, "'x' and 'y' must have the same length")
    }
    if (any(is.infinite(x_raw))) {
      method_error(ctx, "'x' must contain only finite numbers or missing values")
    }
    keep <- !(is.na(x_raw) | is.na(y_raw))
    x <- x_raw[keep]
    y <- y_raw[keep]
    if (length(unique(x)) < 2L) {
      method_error(ctx, "'x' must contain at least 2 distinct values")
    }
    k_params <- 2L
    x_mat <- cbind(1, x)
  } else {
    keep <- !is.na(y_raw)
    y <- y_raw[keep]
    k_params <- 1L
  }
  n <- length(y)
  if (n - k_params < 1L) {
    method_error(ctx, "not enough observations for the ROUT method")
  }
  q <- scalar_numeric_param(params$q, "q", ctx, default = 0.01)
  if (q <= 0 || q >= 0.5) {
    method_error(ctx, "'q' must be greater than 0 and less than 0.5")
  }

  x_mat <- if (has_x) cbind(1, x) else matrix(1, nrow = n, ncol = 1)
  excluded <- integer(0)
  rounds <- 0L
  for (round_i in 1:10) {
    rounds <- round_i
    active <- which(!(seq_len(n) %in% excluded))
    n_active <- length(active)
    if (n_active - k_params < 1L) {
      break
    }
    fit <- rout_robust_fit(x_mat[active, , drop = FALSE], y[active], k_params)
    if (is.null(fit)) {
      if (round_i == 1L) {
        method_error(ctx, "could not fit a robust baseline to the data")
      }
      break
    }
    r_all <- y - as.numeric(x_mat %*% fit$beta)
    df <- n_active - k_params
    p68 <- rout_p68(abs(r_all[active]))
    rsdr <- p68 * sqrt(n_active / max(1, df))
    flagged <- rout_detect_round(r_all[active], rsdr, df, q)
    if (length(flagged) == 0L) {
      break
    }
    excluded <- sort(unique(c(excluded, active[flagged])))
  }

  list(
    outlierIndices = as.integer(excluded),
    outlierValues = num_vec(y[excluded]),
    q = sc(q),
    method = sc("ROUT (Motulsky & Brown 2006)"),
    n = sc(as.integer(n)),
    rounds = sc(as.integer(rounds))
  )
})

# ---------------------------------------------------------------------------
# Fisher r x c and McNemar
# ---------------------------------------------------------------------------

register_method("fisherRxC", function(params) {
  ctx <- "fisherRxC"
  observed <- as_numeric_matrix(params$matrix, "matrix", ctx)
  if (nrow(observed) < 2L || ncol(observed) < 2L) {
    method_error(ctx, "'matrix' must have at least 2 rows and 2 columns")
  }
  if (any(is.na(observed)) || any(!is.finite(observed)) || any(observed < 0)) {
    method_error(ctx, "'matrix' must contain only finite, non-negative counts")
  }
  if (any(observed != round(observed))) {
    method_error(ctx, "'matrix' must contain whole-number counts")
  }
  # A zero row/column margin leaves no informative conditional distribution;
  # refuse rather than return a vacuous p-value for a degenerate table.
  if (any(rowSums(observed) == 0) || any(colSums(observed) == 0)) {
    method_error(
      ctx,
      "a row or column margin is zero; Fisher's exact test is undefined for a degenerate table"
    )
  }
  test <- tryCatch(
    stats::fisher.test(observed),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  is_2x2 <- nrow(observed) == 2L && ncol(observed) == 2L
  result <- list(
    p = sc(unname(test$p.value)),
    note = sc(sprintf(
      "Fisher's exact test on a %dx%d table%s",
      nrow(observed), ncol(observed),
      if (is_2x2) "" else " (odds ratio is defined only for 2x2 tables)"
    ))
  )
  if (is_2x2) {
    fci <- test$conf.int
    result$oddsRatio <- sc(if (length(test$estimate)) unname(test$estimate) else NA_real_)
    result$ciLow <- sc(if (!is.null(fci) && length(fci) >= 1L) unname(fci[1L]) else NA_real_)
    result$ciHigh <- sc(if (!is.null(fci) && length(fci) >= 2L) unname(fci[2L]) else NA_real_)
  }
  result
})

register_method("mcnemar", function(params) {
  ctx <- "mcnemar"
  observed <- as_numeric_matrix(params$matrix, "matrix", ctx)
  if (nrow(observed) != 2L || ncol(observed) != 2L) {
    method_error(ctx, "'matrix' must be a 2x2 table of paired counts")
  }
  if (any(is.na(observed)) || any(!is.finite(observed)) || any(observed < 0)) {
    method_error(ctx, "'matrix' must contain only finite, non-negative counts")
  }
  if (any(observed != round(observed))) {
    method_error(ctx, "'matrix' must contain whole-number counts")
  }
  b <- observed[1L, 2L]
  c_counts <- observed[2L, 1L]
  n_discordant <- b + c_counts
  exact <- logical_param(params$exact, "exact", ctx, default = FALSE)
  correct <- logical_param(params$correct, "correct", ctx, default = TRUE)

  if (exact) {
    # Exact McNemar: the discordant count follows Binomial(n, 0.5) under H0.
    stat <- if (n_discordant > 0) (b - c_counts)^2 / n_discordant else 0
    p_value <- if (n_discordant > 0) {
      unname(stats::binom.test(min(b, c_counts), n_discordant, p = 0.5)$p.value)
    } else {
      1
    }
  } else if (n_discordant == 0) {
    stat <- 0
    p_value <- 1
  } else {
    test <- tryCatch(
      suppressWarnings(stats::mcnemar.test(observed, correct = correct)),
      error = function(err) method_error(ctx, conditionMessage(err))
    )
    stat <- unname(test$statistic)
    p_value <- unname(test$p.value)
  }

  list(
    stat = sc(stat),
    p = sc(p_value),
    exact = sc(exact),
    correct = sc(correct),
    nDiscordant = sc(as.integer(n_discordant))
  )
})

# ---------------------------------------------------------------------------
# Agreement (Bland-Altman), ROC analysis, and principal components
# ---------------------------------------------------------------------------

register_method("blandAltman", function(params) {
  ctx <- "blandAltman"
  a_raw <- as_numeric_input(params$a, "a", ctx)
  b_raw <- as_numeric_input(params$b, "b", ctx)
  pair <- complete_pair(a_raw, b_raw, ctx, "a", "b")
  if (pair$n < 2L) {
    method_error(ctx, "at least 2 complete pairs are required")
  }
  level <- ci_param(params, ctx)
  a <- pair$x
  b <- pair$y
  d <- a - b
  m <- (a + b) / 2
  n <- length(d)

  mean_d <- mean(d)
  sd_d <- stats::sd(d)
  mean_se <- sd_d / sqrt(n)
  t_crit <- stats::qt((1 + level) / 2, df = n - 1L)
  ci_low <- mean_d - t_crit * mean_se
  ci_high <- mean_d + t_crit * mean_se

  # Textbook Bland-Altman limits of agreement: bias +/- 1.96 SD of the
  # differences. The confidence intervals on the limits use the large-sample
  # standard error sqrt(var(mean) + 1.96^2 * var(sd)).
  z_loa <- 1.96
  loa_low <- mean_d - z_loa * sd_d
  loa_high <- mean_d + z_loa * sd_d
  loa_se <- sqrt(sd_d^2 * (1 / n + z_loa^2 / (2 * (n - 1L))))
  loa_low_ci <- loa_low + c(-1, 1) * t_crit * loa_se
  loa_high_ci <- loa_high + c(-1, 1) * t_crit * loa_se

  mean_m <- mean(m)
  bias_percent <- if (is.finite(mean_m) && mean_m != 0) {
    100 * mean_d / mean_m
  } else {
    NA_real_
  }

  pairs <- lapply(seq_len(n), function(i) {
    list(mean = sc(m[i]), diff = sc(d[i]))
  })

  list(
    meanDiff = sc(mean_d),
    sdDiff = sc(sd_d),
    ciLow = sc(ci_low),
    ciHigh = sc(ci_high),
    loaMean = sc(mean_d),
    loaLow = sc(loa_low),
    loaHigh = sc(loa_high),
    loaCi = list(
      loaLow = list(ciLow = sc(loa_low_ci[1L]), ciHigh = sc(loa_low_ci[2L])),
      loaHigh = list(ciLow = sc(loa_high_ci[1L]), ciHigh = sc(loa_high_ci[2L]))
    ),
    pairs = pairs,
    n = sc(as.integer(n)),
    biasPercent = sc(bias_percent)
  )
})

# Hanley-McNeil (1982) standard error for a binormal-free empirical AUC.
# Q1 = P(two randomly chosen cases both exceed a random control),
# Q2 = P(one case exceeds two randomly chosen controls).
roc_auc_se_hanley <- function(auc, n_pos, n_neg) {
  if (auc <= 0 || auc >= 1) {
    q1 <- if (auc >= 1) 1 else 0
    q2 <- if (auc >= 1) 1 else 0
  } else {
    q1 <- auc / (2 - auc)
    q2 <- 2 * auc^2 / (1 + auc)
  }
  variance <- (
    auc * (1 - auc) +
      (n_pos - 1) * (q1 - auc^2) +
      (n_neg - 1) * (q2 - auc^2)
  ) / (n_pos * n_neg)
  sqrt(max(0, variance))
}

register_method("roc", function(params) {
  ctx <- "roc"
  values_raw <- as_numeric_input(params$values, "values", ctx)
  status_raw <- as_numeric_input(params$status, "status", ctx)
  if (length(values_raw) != length(status_raw)) {
    method_error(ctx, "'values' and 'status' must have the same length")
  }
  if (any(is.infinite(values_raw) | is.infinite(status_raw))) {
    method_error(ctx, "inputs must contain only finite numbers or missing values")
  }
  keep <- !(is.na(values_raw) | is.na(status_raw))
  values <- values_raw[keep]
  status <- status_raw[keep]
  if (length(values) < 2L) {
    method_error(ctx, "at least 2 complete observations are required")
  }
  if (!all(status %in% c(0, 1))) {
    method_error(ctx, "'status' must contain only 1 (case) or 0 (control)")
  }
  n_pos <- sum(status == 1)
  n_neg <- sum(status == 0)
  if (n_pos < 1L || n_neg < 1L) {
    method_error(ctx, "both outcome classes (0 and 1) must be present")
  }
  level <- ci_param(params, ctx)

  # One operating point per distinct threshold, classifying value >= threshold
  # as positive. Grouping equal values handles ties exactly.
  thresholds <- sort(unique(values), decreasing = TRUE)
  curve <- lapply(thresholds, function(threshold) {
    predicted_positive <- values >= threshold
    tp <- sum(predicted_positive & status == 1)
    fp <- sum(predicted_positive & status == 0)
    list(
      fpr = sc(fp / n_neg),
      tpr = sc(tp / n_pos),
      threshold = sc(threshold)
    )
  })

  # The curve starts at the origin (no observation called positive); the
  # trapezoid rule over the empirical points gives the AUC.
  fpr <- c(0, vapply(curve, function(point) as.numeric(point$fpr), numeric(1)))
  tpr <- c(0, vapply(curve, function(point) as.numeric(point$tpr), numeric(1)))
  auc <- sum(diff(fpr) * (head(tpr, -1L) + tail(tpr, -1L)) / 2)
  auc_se <- roc_auc_se_hanley(auc, n_pos, n_neg)
  z_crit <- stats::qnorm((1 + level) / 2)
  auc_ci <- auc + c(-1, 1) * z_crit * auc_se

  youden <- tpr[-1L] - fpr[-1L]
  best <- which.max(youden)

  list(
    auc = sc(auc),
    aucSe = sc(auc_se),
    aucCiLow = sc(auc_ci[1L]),
    aucCiHigh = sc(auc_ci[2L]),
    threshold = sc(thresholds[best]),
    sensitivity = sc(tpr[best + 1L]),
    specificity = sc(1 - fpr[best + 1L]),
    curve = curve,
    nPos = sc(as.integer(n_pos)),
    nNeg = sc(as.integer(n_neg))
  )
})

register_method("pca", function(params) {
  ctx <- "pca"
  columns <- params$columns
  if (is.null(columns) || !is.list(columns) || length(columns) < 2L) {
    method_error(ctx, "'columns' must contain at least 2 columns")
  }
  col_names <- character(length(columns))
  col_values <- vector("list", length(columns))
  for (i in seq_along(columns)) {
    col <- columns[[i]]
    if (is.null(col) || is.null(col$name) || is.null(col$values)) {
      method_error(ctx, sprintf("column %d must have 'name' and 'values'", i))
    }
    col_names[i] <- string_param(col$name, sprintf("columns[[%d]]$name", i), ctx)
    vals <- as_numeric_input(col$values, sprintf("columns[[%d]]$values", i), ctx)
    if (any(is.infinite(vals))) {
      method_error(ctx, sprintf(
        "columns[[%d]]$values must contain only finite numbers or missing values", i
      ))
    }
    col_values[[i]] <- vals
  }
  if (anyDuplicated(col_names)) {
    method_error(ctx, "column names must be unique")
  }
  lengths <- vapply(col_values, length, integer(1))
  if (length(unique(lengths)) != 1L) {
    method_error(ctx, "all columns must have the same length")
  }

  mat <- do.call(cbind, col_values)
  colnames(mat) <- col_names
  # Listwise deletion: an observation with a missing value in any selected
  # column is excluded from every part of the decomposition.
  keep <- stats::complete.cases(mat)
  n_used <- sum(keep)
  if (n_used < 2L) {
    method_error(ctx, "at least 2 complete observations are required")
  }
  mat <- mat[keep, , drop = FALSE]

  center <- logical_param(params$center, "center", ctx, default = TRUE)
  scale_opt <- string_param(params$scale, "scale", ctx, default = "none")
  if (!(scale_opt %in% c("none", "unit"))) {
    method_error(ctx, "'scale' must be 'none' or 'unit'")
  }
  if (identical(scale_opt, "unit")) {
    col_sds <- apply(mat, 2L, stats::sd)
    if (any(!is.finite(col_sds)) || any(col_sds == 0)) {
      method_error(ctx, "'scale' = \"unit\" requires every column to have non-zero variance")
    }
  }

  fit <- tryCatch(
    stats::prcomp(mat, center = center, scale. = identical(scale_opt, "unit")),
    error = function(err) method_error(ctx, conditionMessage(err))
  )
  sdev <- as.numeric(fit$sdev)
  variance <- sdev^2
  total_variance <- sum(variance)
  if (!is.finite(total_variance) || total_variance <= 0) {
    method_error(ctx, "the selected columns have zero total variance")
  }
  prop_var <- variance / total_variance
  cum_var <- cumsum(prop_var)

  rotation <- fit$rotation
  n_loadings_pc <- ncol(rotation)
  loadings <- lapply(seq_len(nrow(rotation)), function(i) {
    row <- list(varName = sc(rownames(rotation)[i]))
    for (j in seq_len(n_loadings_pc)) {
      row[[paste0("pc", j)]] <- sc(unname(rotation[i, j]))
    }
    row
  })

  # Scores are limited to the first five components to keep the payload small.
  n_score_pc <- min(5L, ncol(fit$x))
  scores <- lapply(seq_len(nrow(fit$x)), function(i) {
    row <- list(obsIndex = sc(as.integer(i)))
    for (j in seq_len(n_score_pc)) {
      row[[paste0("pc", j)]] <- sc(unname(fit$x[i, j]))
    }
    row
  })

  list(
    sdev = num_vec(sdev),
    propVar = num_vec(prop_var),
    cumVar = num_vec(cum_var),
    loadings = loadings,
    scores = scores,
    nObs = sc(as.integer(n_used)),
    nUsed = sc(as.integer(n_used))
  )
})

# ---------------------------------------------------------------------------
# JSON-RPC plumbing
# ---------------------------------------------------------------------------

dispatch <- function(method, params) {
  if (!exists(method, envir = registry, inherits = FALSE)) {
    stop(sprintf("unknown method: %s", method), call. = FALSE)
  }
  handler <- get(method, envir = registry, inherits = FALSE)
  handler(params)
}

respond <- function(id, ok, result = NULL, error = NULL) {
  if (is.null(id) || length(id) != 1L) {
    id <- 0
  }
  payload <- list(id = jsonlite::unbox(id), ok = jsonlite::unbox(isTRUE(ok)))
  if (ok) {
    payload["result"] <- list(result)
  } else {
    payload$error <- jsonlite::unbox(paste(as.character(error), collapse = " "))
  }
  cat(
    jsonlite::toJSON(
      payload,
      auto_unbox = FALSE,
      null = "null",
      na = "null",
      digits = NA
    ),
    "\n",
    sep = ""
  )
  flush(stdout())
}

run_stdio <- function() {
  stdin_con <- file("stdin", open = "r")
  on.exit(close(stdin_con), add = TRUE)
  repeat {
    line <- readLines(stdin_con, n = 1L, warn = FALSE)
    if (length(line) == 0L) {
      break
    }
    if (!nzchar(trimws(line))) {
      next
    }

    request <- tryCatch(
      jsonlite::fromJSON(line, simplifyVector = FALSE),
      error = function(err) err
    )
    if (inherits(request, "error")) {
      respond(0, FALSE, error = paste("invalid request:", conditionMessage(request)))
      next
    }

    id <- if (is.null(request$id)) 0 else request$id
    method <- request$method
    params <- if (is.null(request$params)) list() else request$params

    if (!is.character(method) || length(method) != 1L) {
      respond(id, FALSE, error = "missing or invalid 'method'")
      next
    }
    if (!is.list(params)) {
      respond(id, FALSE, error = "'params' must be an object")
      next
    }

    result <- tryCatch(
      dispatch(method, params),
      error = function(err) err
    )
    if (inherits(result, "error")) {
      respond(id, FALSE, error = conditionMessage(result))
    } else {
      respond(id, TRUE, result = result)
    }
  }
}

# Allow test_methods.R to source the registry without consuming stdin.
# Test-only slow method used by qa/simple-D (S070).
register_method("qaSlow", function(params) {
  writeLines("started", params$marker)
  Sys.sleep(as.numeric(params$seconds))
  list(ok = TRUE)
})
if (sys.nframe() == 0L) {
  run_stdio()
}