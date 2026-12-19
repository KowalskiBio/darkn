import { describe, expect, it } from "vitest";
import { parseAncova, parseMixedModel } from "./rresults";

describe("parseAncova", () => {
  it("reads coefficient confidence limits", () => {
    const result = parseAncova({
      coefTable: [
        {
          name: "(Intercept)",
          estimate: 1.5,
          se: 0.2,
          t: 7.5,
          p: 0.0001,
          ciLow: 1.1,
          ciHigh: 1.9,
        },
        {
          name: "x",
          estimate: 0.7,
          se: 0.1,
          t: 7,
          p: 0.0002,
          ciLow: 0.5,
          ciHigh: 0.9,
        },
      ],
      f: 50,
      p: 0.00001,
      r2: 0.9,
      r2Adj: 0.88,
      n: 24,
      model: "y ~ x + group",
    });
    expect(result.coefTable).toHaveLength(2);
    expect(result.coefTable?.[1]).toEqual({
      name: "x",
      estimate: 0.7,
      se: 0.1,
      t: 7,
      p: 0.0002,
      ciLow: 0.5,
      ciHigh: 0.9,
    });
    expect(result.model).toBe("y ~ x + group");
  });

  it("keeps missing CI fields null and tolerates malformed payloads", () => {
    const result = parseAncova({
      coefTable: [{ name: "x", estimate: 1, se: 0.2, t: 5, p: 0.01 }],
    });
    expect(result.coefTable?.[0]?.ciLow).toBeNull();
    expect(result.coefTable?.[0]?.ciHigh).toBeNull();
    expect(parseAncova(null).coefTable).toBeNull();
    expect(parseAncova({ coefTable: "bad" }).coefTable).toBeNull();
  });
});

describe("parseMixedModel", () => {
  it("reads the ICC and variance components", () => {
    const result = parseMixedModel({
      icc: 0.89889,
      varSubject: 125.18,
      sdSubject: 11.188,
      varResidual: 14.0814,
      n: 40,
      nSubjects: 10,
      nGroups: 2,
      singular: false,
    });
    expect(result.icc).toBeCloseTo(0.89889, 10);
    expect(result.varSubject).toBeCloseTo(125.18, 10);
    expect(result.varResidual).toBeCloseTo(14.0814, 10);
    expect(result.singular).toBe(false);
  });

  it("returns null for an absent ICC rather than NaN", () => {
    expect(parseMixedModel({}).icc).toBeNull();
    expect(parseMixedModel({ icc: null }).icc).toBeNull();
    expect(parseMixedModel(undefined).icc).toBeNull();
  });
});