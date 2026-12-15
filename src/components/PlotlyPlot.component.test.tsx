// @vitest-environment jsdom
import { act } from "react-dom/test-utils";
import { Component, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Plotly from "plotly.js";

const plotlyMocks = vi.hoisted(() => ({
  react: vi.fn((..._args: unknown[]) => Promise.resolve({})),
  newPlot: vi.fn((..._args: unknown[]) => Promise.resolve({})),
  purge: vi.fn((..._args: unknown[]) => undefined),
  toImage: vi.fn((..._args: unknown[]) =>
    Promise.resolve("data:image/png;base64,"),
  ),
  resize: vi.fn((..._args: unknown[]) => undefined),
}));

vi.mock("plotly.js", () => ({
  Plotly: undefined,
  default: {
    react: plotlyMocks.react,
    newPlot: plotlyMocks.newPlot,
    purge: plotlyMocks.purge,
    toImage: plotlyMocks.toImage,
    Plots: { resize: plotlyMocks.resize },
  },
}));

import PlotFigure from "./PlotlyPlot";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

class TestErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  render(): ReactNode {
    return this.state.error === null ? (
      this.props.children
    ) : (
      <p>caught: {this.state.error.message}</p>
    );
  }
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (root !== null) {
    await act(async () => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
  vi.clearAllMocks();
});

function mount(element: React.ReactElement): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(element);
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("PlotFigure", () => {
  it("renders a div and calls plotly.react with the passed data", async () => {
    const onInitialized = vi.fn();
    const data = [
      { type: "scatter", x: [1, 2, 3], y: [2, 1, 3], mode: "lines" },
    ] as unknown as Plotly.Data[];
    const layout: Partial<Plotly.Layout> = { width: 320, height: 240 };
    const config: Partial<Plotly.Config> = { displaylogo: false };

    mount(
      <PlotFigure
        data={data}
        layout={layout}
        config={config}
        onInitialized={onInitialized}
      />,
    );
    await flush();

    expect(host?.querySelector("div")).not.toBeNull();
    expect(plotlyMocks.react).toHaveBeenCalledTimes(1);
    expect(plotlyMocks.react.mock.calls[0][1]).toBe(data);
    expect(plotlyMocks.react.mock.calls[0][2]).toBe(layout);
    expect(plotlyMocks.react.mock.calls[0][3]).toBe(config);
    expect(onInitialized).toHaveBeenCalledTimes(1);
    expect(onInitialized.mock.calls[0][1]).toBeInstanceOf(HTMLElement);
  });

  it("re-runs react and reports updates when props change", async () => {
    const onUpdate = vi.fn();
    const first = [{ type: "bar", x: ["a"], y: [1] }] as unknown as Plotly.Data[];
    const second = [
      { type: "bar", x: ["a"], y: [2] },
    ] as unknown as Plotly.Data[];

    mount(<PlotFigure data={first} onUpdate={onUpdate} />);
    await flush();
    expect(plotlyMocks.react).toHaveBeenCalledTimes(1);

    act(() => {
      root?.render(<PlotFigure data={second} onUpdate={onUpdate} />);
    });
    await flush();

    expect(plotlyMocks.react).toHaveBeenCalledTimes(2);
    expect(plotlyMocks.react.mock.calls[1][1]).toBe(second);
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("resizes on window resize and purges on unmount", async () => {
    const onPurge = vi.fn();
    mount(<PlotFigure data={[]} useResizeHandler onPurge={onPurge} />);
    await flush();

    window.dispatchEvent(new Event("resize"));
    expect(plotlyMocks.resize).toHaveBeenCalledTimes(1);
    expect(plotlyMocks.resize.mock.calls[0][0]).toBeInstanceOf(HTMLElement);

    const graphDiv = plotlyMocks.react.mock.calls[0][0] as HTMLElement;
    await act(async () => root?.unmount());
    root = null;
    expect(plotlyMocks.purge).toHaveBeenCalledWith(graphDiv);
    expect(onPurge).toHaveBeenCalledTimes(1);
  });

  it("surfaces a Plotly failure through an error boundary", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    plotlyMocks.react.mockImplementationOnce(() =>
      Promise.reject(new Error("render exploded")),
    );

    mount(
      <TestErrorBoundary>
        <PlotFigure data={[]} />
      </TestErrorBoundary>,
    );
    await flush();

    expect(host?.textContent).toContain("caught: render exploded");
    consoleError.mockRestore();
  });
});