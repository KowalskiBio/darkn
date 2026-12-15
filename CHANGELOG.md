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