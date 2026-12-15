import { useEffect, useRef, useState, type CSSProperties } from "react";
import type * as Plotly from "plotly.js";

/** Minimal slice of plotly.js used by the app (kept local to avoid CJS/ESM type drift). */
export interface PlotlyModule {
  react: (
    graphDiv: HTMLElement,
    data: Plotly.Data[],
    layout?: Partial<Plotly.Layout>,
    config?: Partial<Plotly.Config>,
  ) => Promise<unknown>;
  newPlot: (
    graphDiv: HTMLElement,
    data: Plotly.Data[],
    layout?: Partial<Plotly.Layout>,
    config?: Partial<Plotly.Config>,
  ) => Promise<unknown>;
  purge: (graphDiv: HTMLElement) => void;
  toImage: (
    graphDiv: HTMLElement,
    options?: Plotly.ToImgopts,
  ) => Promise<string>;
  Plots: { resize: (graphDiv: HTMLElement) => void };
}

let plotlyPromise: Promise<PlotlyModule> | null = null;

function isPlotlyModule(candidate: unknown): candidate is PlotlyModule {
  if (candidate === null || typeof candidate !== "object") return false;
  const plotly = candidate as Partial<PlotlyModule>;
  return (
    typeof plotly.react === "function" && typeof plotly.newPlot === "function"
  );
}

/**
 * Vite/rolldown can hand a dynamically imported CJS module back in several
 * shapes: the namespace itself, `default`, a nested `default.default`, or a
 * named `Plotly` export. Pick the first shape that actually looks like Plotly.
 */
function normalizePlotly(module: unknown): PlotlyModule {
  const namespace = module as
    | { default?: unknown; Plotly?: unknown }
    | null
    | undefined;
  const defaultExport = namespace?.default;
  const candidates: unknown[] = [
    defaultExport,
    (defaultExport as { default?: unknown } | null | undefined)?.default,
    namespace?.Plotly,
    module,
  ];
  for (const candidate of candidates) {
    if (isPlotlyModule(candidate)) return candidate;
  }
  const keys =
    module !== null && typeof module === "object" ? Object.keys(module) : [];
  throw new Error(
    `plotly.js loaded but module shape unrecognized (got keys: ${keys.join(", ")})`,
  );
}

/** Load Plotly once on demand; a failed load may be retried. */
export function loadPlotly(): Promise<PlotlyModule> {
  if (plotlyPromise === null) {
    plotlyPromise = import("plotly.js")
      .then(normalizePlotly)
      .catch((error: unknown) => {
        plotlyPromise = null;
        throw error;
      });
  }
  return plotlyPromise;
}

export interface PlotFigureProps {
  data: Plotly.Data[];
  layout?: Partial<Plotly.Layout>;
  config?: Partial<Plotly.Config>;
  style?: CSSProperties;
  className?: string;
  useResizeHandler?: boolean;
  revision?: number;
  onInitialized?: (figure: unknown, graphDiv: HTMLElement) => void;
  onUpdate?: (figure: unknown, graphDiv: HTMLElement) => void;
  onPurge?: () => void;
}

/**
 * Minimal replacement for react-plotly.js: mount Plotly into a div and keep it
 * in sync with React props. Isolated so the large Plotly bundle stays lazy.
 */
export default function PlotFigure({
  data,
  layout,
  config,
  style,
  className,
  useResizeHandler = false,
  revision,
  onInitialized,
  onUpdate,
  onPurge,
}: PlotFigureProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const plotlyRef = useRef<PlotlyModule | null>(null);
  const initializedRef = useRef(false);
  const callbacksRef = useRef({ onInitialized, onUpdate, onPurge });
  callbacksRef.current = { onInitialized, onUpdate, onPurge };
  const [loadError, setLoadError] = useState<Error | null>(null);

  useEffect(() => {
    const graphDiv = containerRef.current;
    if (graphDiv === null) return;
    let cancelled = false;

    loadPlotly().then(
      (plotly) => {
        if (cancelled) return;
        plotlyRef.current = plotly;
        plotly.react(graphDiv, data, layout, config).then(
          (figure) => {
            if (cancelled) return;
            const callbacks = callbacksRef.current;
            if (initializedRef.current) {
              callbacks.onUpdate?.(figure, graphDiv);
            } else {
              initializedRef.current = true;
              callbacks.onInitialized?.(figure, graphDiv);
            }
          },
          (error: unknown) => {
            if (!cancelled) {
              setLoadError(
                error instanceof Error ? error : new Error(String(error)),
              );
            }
          },
        );
      },
      (error: unknown) => {
        if (!cancelled) {
          setLoadError(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [data, layout, config, revision]);

  useEffect(() => {
    if (!useResizeHandler) return;
    const handleResize = () => {
      const graphDiv = containerRef.current;
      if (graphDiv !== null && plotlyRef.current !== null) {
        plotlyRef.current.Plots.resize(graphDiv);
      }
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [useResizeHandler]);

  useEffect(() => {
    const graphDiv = containerRef.current;
    return () => {
      if (graphDiv !== null && plotlyRef.current !== null) {
        plotlyRef.current.purge(graphDiv);
      }
      callbacksRef.current.onPurge?.();
    };
  }, []);

  if (loadError !== null) throw loadError;

  return <div ref={containerRef} className={className} style={style} />;
}