import { describe, expect, it } from "vitest";
import { METHODS } from "../lib/analysis";
import { R_METHOD_REFERENCES } from "./HelpDialog";

describe("Help method reference", () => {
  it("has an R implementation note for every registered method", () => {
    expect(METHODS.length).toBeGreaterThan(0);
    for (const method of METHODS) {
      expect(R_METHOD_REFERENCES[method.id], method.id).toBeTruthy();
      expect(method.description.length, method.id).toBeGreaterThan(0);
      expect(method.roleLabels.length, method.id).toBeGreaterThan(0);
    }
  });

  it("documents the key backend routines explicitly", () => {
    expect(R_METHOD_REFERENCES.ttestUnpaired).toBe(
      "stats::t.test (+ stats::var.test)",
    );
    expect(R_METHOD_REFERENCES.survival).toBe(
      "survival::survfit + survival::survdiff",
    );
    expect(R_METHOD_REFERENCES.mixedModel).toContain("lme4::lmer");
    expect(R_METHOD_REFERENCES.ancova).toBe(
      "stats::lm + emmeans::emmeans",
    );
    expect(R_METHOD_REFERENCES.routOutlier).toContain(
      "Motulsky & Brown (2006)",
    );
  });
});