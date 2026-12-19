# Changelog

All notable changes to darkn are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Project summary report: a self-contained, print-friendly HTML export with
  data previews, analysis parameters and result tables, graph notes, and
  `@media print` styling. Available from the Report dialog with a live
  preview, "Download HTML", and "Copy HTML"; print to PDF from any browser.
- A re-runnable QA campaign covering 200 workflows: 100 simple protocol and
  logic stress tests plus 100 complex scientific workflows across ten domains.
  The campaign includes deterministic fixture generators, per-batch Vitest and
  independent R suites, a master ledger, per-batch findings, and a consolidated
  limitation register. See [qa/README.md](qa/README.md) and
  [docs/KNOWN-LIMITATIONS.md](docs/KNOWN-LIMITATIONS.md).

### Fixed

- QA campaign: **33 fixes** across the application, each with regression
  coverage:
  - **Import and table creation (5):** decimal-comma values no longer degrade
    to text, missing-value markers (`NA`, `NaN`, `-`) no longer change a
    column's type, XLSX dates use exact serial conversion (including 1904 date
    systems and timezone-safe handling), and duplicate column titles are made
    unique for role pickers.
  - **Editing and table operations (1):** typing into a live-linked derived
    cell now keeps the typed value and removes the live link instead of
    silently reverting the edit.
  - **Statistical methods and edge cases (12):** empty-cell two-way ANOVA and
    excluded-subject repeated-measures/Friedman notes, saturated polynomial
    fits without zero-df warnings, log-dose 4PL scale disclosure, all-censored
    Cox rejection and log-rank guards, zero-margin contingency rejection and
    small-expected-count Fisher guidance, the one-sided Grubbs p-value tail,
    per-column failure isolation in t-test matrices, and `wilcoxonSigned`
    honoring its CI-width and location options.
  - **Results, chaining, and recompute (4):** persistent chain lineage,
    dependency-ordered recompute for multi-level chains, cycle detection, and
    explicit dangling-parent handling.
  - **Graphs and layouts (6):** row-specific error brackets instead of an
    averaged SD, a per-series error-column picker with an unmatched state,
    authoritative bracket/survival axis ranges, and an error for log axes with
    no positive drawable values.
  - **t-test matrix design (1):** pairing modes (`all`, `consecutive`,
    `suffix`) with a family-size preview, so the multiplicity family matches
    the experimental design.
  - **Persistence and cross-surface round-trips (4):** `GraphSpec.yError` and
    `source` wire fidelity, lenient defaults for older documents, duplicate
    sheet-id handling, and lossless desktop/server save-load round-trips.
- Notable QA regressions include decimal-comma import, XLSX dates, Cox and
  contingency garbage-data rejection, chain lineage persistence, row-specific
  error brackets, t-test matrix pairing, `wilcoxonSigned` CI/location handling,
  and the Grubbs tail correction.

## [1.1.0] - 2026-12-15

### Added

- CSV/TSV import with derived columns and a samples gallery.
- Analysis chaining from Results sheets (Shapiro–Wilk, one-sample t-test,
  correlation).
- Regression diagnostics: residual and Q–Q plots with flagged observations.
- Bland–Altman agreement analysis, ROC curve + AUC, and principal component
  analysis (PCA).
- XY replicate error bars.
- Results export: copy TSV and download CSV.
- In-app help with R references.
- Welch one-way ANOVA, Levene/Brown–Forsythe, one-sample Wilcoxon
  signed-rank, sign test, LOWESS/spline smoothing, and runs test.
- Row labels for categorical axes.
- Sheet reorder and duplicate.
- Legend titles and points-over-bars rendering.
- GitHub Actions CI (TypeScript, Vitest, Vite build, cargo tests, R method
  tests) and a rootless server deployment kit (systemd user unit, nginx
  vhost, deploy + HTTPS activation scripts).

### Changed

- Analysis registry expanded from 28 to 37 methods.

## [1.0.0] - 2026-12-15

### Added

- Initial 1.0 release: live document model, 28 analyses, publication
  graphics, and web server mode.