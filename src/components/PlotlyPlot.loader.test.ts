// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { loadPlotly } from "./PlotlyPlot";

// mapbox-gl (pulled in by plotly.js) creates a worker blob URL at import time;
// jsdom/Vitest cannot serialize jsdom Blobs, so stub the URL factory.
Object.defineProperty(URL, "createObjectURL", {
  configurable: true,
  writable: true,
  value: () => "blob:vitest-mock",
});
Object.defineProperty(URL, "revokeObjectURL", {
  configurable: true,
  writable: true,
  value: () => undefined,
});

describe("loadPlotly", () => {
  it("resolves the real plotly.js module through the bundler interop path", async () => {
    const plotly = await loadPlotly();
    expect(typeof plotly.react).toBe("function");
    expect(typeof plotly.newPlot).toBe("function");
    expect(typeof plotly.purge).toBe("function");
    expect(typeof plotly.toImage).toBe("function");
    expect(typeof plotly.Plots.resize).toBe("function");
  }, 30_000);
});