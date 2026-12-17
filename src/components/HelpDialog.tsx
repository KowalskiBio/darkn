import { METHODS, type MethodId } from "../lib/analysis";
import { Modal } from "./Modal";

/**
 * Static documentation for the R routines behind each analysis. Keeping this
 * separate from the request builder makes the Help dialog useful even when no
 * R process is running.
 */
export const R_METHOD_REFERENCES: Record<MethodId, string> = {
  describe:
    "stats::mean, stats::sd, stats::median, stats::quantile, stats::qt",
  normality: "stats::shapiro.test",
  ttestUnpaired: "stats::t.test (+ stats::var.test)",
  ttestPaired:
    "stats::t.test (paired = TRUE; optional stats::wilcox.test companion)",
  ttestOne:
    "stats::t.test (+ optional stats::wilcox.test companion)",
  wilcoxonRankSum: "stats::wilcox.test (paired = FALSE)",
  wilcoxonSigned: "stats::wilcox.test (paired = TRUE)",
  wilcoxonOne: "stats::wilcox.test (mu = hypothesized location)",
  signTest:
    "stats::binom.test on non-tied signs (one-sample or paired)",
  anovaOne:
    "stats::aov + stats::TukeyHSD or emmeans::emmeans Dunnett contrasts (+ stats::p.adjust; rstandard/cooks.distance diagnostics)",
  anovaWelch: "stats::oneway.test (var.equal = FALSE)",
  levene:
    "Manual Brown–Forsythe Levene test (absolute group-center deviations + stats::pf)",
  runsTest:
    "Wald–Wolfowitz runs test (exact conditional distribution or stats::pnorm normal approximation)",
  anovaTwo:
    "stats::aov + stats::TukeyHSD (+ stats::p.adjust; rstandard/cooks.distance diagnostics)",
  linreg:
    "stats::lm (optional weights; raw polynomial terms via stats::poly) + stats::confint (+ stats::rstandard, stats::cooks.distance, stats::hatvalues)",
  smoothing:
    "stats::lowess or stats::spline evaluated on an evenly spaced grid",
  nlreg: "stats::nls (+ stats::lm starting fits and self-start models); custom equations run the same nls path after AST whitelisting",
  correlate: "stats::cor.test",
  contingency: "stats::chisq.test (+ stats::fisher.test for 2×2 tables)",
  survival: "survival::survfit + survival::survdiff",
  ttestMatrix:
    "stats::t.test for each pair + stats::p.adjust (Tukey HSD has no t-test-matrix equivalent)",
  anovaRepeated: "stats::aov with Error(subject/measure)",
  friedman: "stats::friedman.test",
  kruskalWallis:
    "stats::kruskal.test + Dunn pairwise z-tests with the stats::p.adjust family (BH default)",
  ancova: "stats::lm + emmeans::emmeans",
  mixedModel: "lme4::lmer (+ emmeans::joint_tests, lme4::VarCorr)",
  logistic:
    "stats::glm (family = stats::binomial) + stats::confint + stats::predict",
  corrmatrix: "stats::cor.test for each pair + stats::p.adjust",
  partialCorr:
    "stats::lm residualization + stats::cor (+ stats::pt significance test)",
  grubbs:
    "Grubbs statistic with stats::qt and stats::pt (base R implementation)",
  routOutlier:
    "Motulsky & Brown (2006) ROUT implementation using robust stats::lm.fit and BH adjustment",
  fisherRxC: "stats::fisher.test",
  mcnemar: "stats::mcnemar.test (+ exact stats::binom.test)",
  cox: "survival::coxph (+ survival::survdiff log-rank test)",
  blandAltman:
    "Bland & Altman (1986) bias and limits of agreement using stats::sd and stats::qt",
  deming:
    "Deming/orthogonal errors-in-variables regression (base R formulas; Linnet/Strike standard errors)",
  passingBablok:
    "Passing & Bablok (1983) median pairwise-slope regression with rank-based confidence limits (base R; n ≤ 2000)",
  gofChisq:
    "One-way chi-square goodness-of-fit (expected counts/probabilities normalized to the observed total; stats::pchisq)",
  roc:
    "Empirical ROC/trapezoidal AUC + Hanley–McNeil (1982) standard error",
  pca: "stats::prcomp (+ stats::complete.cases)",
};

// The registry can grow independently of this documentation table. Warn at
// runtime when a new method is missing so Help never silently renders a blank
// R reference; the compile-time Record above still catches ordinary drift.
const missingReferenceIds = METHODS.filter(
  (method) => (R_METHOD_REFERENCES[method.id] ?? "").trim() === "",
).map((method) => method.id);
if (missingReferenceIds.length > 0) {
  console.warn(
    `[HelpDialog] Missing R implementation reference for: ${missingReferenceIds.join(", ")}`,
  );
}

interface HelpDialogProps {
  onClose: () => void;
}

export function HelpDialog({ onClose }: HelpDialogProps) {
  return (
    <Modal title="Help" onClose={onClose} width={760}>
      <div className="help-dialog">
        <section className="help-section">
          <h3>About darkn</h3>
          <p>
            darkn is an open-source, R-powered application for laboratory data
            analysis, publication-style graphs, and statistical reporting. It
            combines editable data tables, an R analysis backend, and Plotly
            graphics in one document-based workspace.
          </p>
          <p>
            Released under the <strong>MIT License</strong> · Copyright © 2026
            darkn contributors.
          </p>
        </section>

        <section className="help-section">
          <h3>Keyboard &amp; editing shortcuts</h3>
          <ul className="help-shortcuts">
            <li>
              <span>
                <kbd>Cmd/Ctrl</kbd> + <kbd>Z</kbd>
              </span>
              <span>Undo the last document change</span>
            </li>
            <li>
              <span>
                <kbd>Cmd/Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd>
              </span>
              <span>Redo</span>
            </li>
            <li>
              <span>
                <kbd>Cmd/Ctrl</kbd> + <kbd>Y</kbd>
              </span>
              <span>Redo</span>
            </li>
            <li>
              <span>
                <kbd>Enter</kbd>
              </span>
              <span>Commit a cell or sheet-name edit</span>
            </li>
            <li>
              <span>
                <kbd>Escape</kbd>
              </span>
              <span>Cancel an edit or close an open dialog</span>
            </li>
          </ul>
          <p className="help-note">
            Dialogs can also be closed with their × button or by clicking the
            dimmed background.
          </p>
        </section>

        <section className="help-section">
          <h3>Analysis &amp; R function reference</h3>
          <p className="help-note">
            Expected inputs are the roles shown in the analysis dialog.
            Optional roles are marked where applicable. The R column names the
            principal routines used by the backend; companion and fallback
            calculations are included where they affect the reported result.
          </p>
          <div className="help-methods">
            {METHODS.map((method) => (
              <article
                className="help-method"
                key={method.id}
                data-method-id={method.id}
              >
                <h4>{method.label}</h4>
                <p className="help-method-description">
                  {method.description}
                </p>
                <p>
                  <strong>Expected inputs:</strong>{" "}
                  {method.roleLabels.join(", ")}
                </p>
                <p>
                  <strong>R implementation:</strong>{" "}
                  <code>{R_METHOD_REFERENCES[method.id]}</code>
                </p>
              </article>
            ))}
          </div>
        </section>
      </div>
    </Modal>
  );
}