import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useState,
  type CSSProperties,
} from "react";

/** Set once the user finishes the tour or chooses "Don't show again". */
export const TOUR_STORAGE_KEY = "darkn.tour.done.v1";
/** Lets other surfaces (e.g. HelpDialog) open the tour without prop drilling. */
export const TOUR_OPEN_EVENT = "darkn:open-tour";

export type TourPlacement = "bottom" | "top" | "left" | "right" | "center";

export interface TourStep {
  id: string;
  title: string;
  body: string;
  /** CSS selectors tried in order; the first visible match is highlighted. */
  targets?: string[];
  placement?: TourPlacement;
}

/**
 * The tour is data-driven so Help/tests can inspect the same sequence the
 * overlay renders. Steps that depend on a particular sheet fall back to the
 * workspace anchor when that sheet is not open.
 */
export const TOUR_STEPS: TourStep[] = [
  {
    id: "welcome",
    title: "Welcome to darkn",
    body: "darkn turns lab tables into statistics and publication-ready graphs. This quick tour covers the main workflow; you can replay it anytime from the Tour button.",
    placement: "center",
  },
  {
    id: "navigator",
    title: "Navigator & sheets",
    body: "The sidebar groups Data, Results, Graph, and Layout sheets. Click a sheet to open it, double-click its name to rename, and use the row actions to duplicate, move, or delete it.",
    targets: ["[data-tour='navigator']", ".sidebar"],
    placement: "right",
  },
  {
    id: "import",
    title: "Import data",
    body: "Use Import to load a CSV/TSV file or paste a table, or open Samples for bundled datasets. A new table appears in the navigator, ready for editing and analysis.",
    targets: ["[data-tour='import']"],
    placement: "bottom",
  },
  {
    id: "analysis",
    title: "Run an analysis",
    body: "Open a data table and choose + Analysis. Pick a method, map its columns, and run it. darkn creates a Results sheet with the statistics and any available plots.",
    targets: ["[data-tour='workspace']", "[data-tour='main']"],
    placement: "center",
  },
  {
    id: "results",
    title: "Results & recompute",
    body: "Results remember the data they came from. Edit the source table and the result is marked stale — click the stale chip to recompute from the current data.",
    targets: ["[data-tour='workspace']", "[data-tour='main']"],
    placement: "center",
  },
  {
    id: "graphs",
    title: "Graphs: style & annotate",
    body: "Open a Graph sheet to tune axes, fonts, palettes, error bars, and significance brackets in the style panel. Use Annotate to place text, lines, arrows, and rectangles directly on the plot.",
    targets: [
      "[data-tour='style-panel']",
      "[data-tour='graph-actions']",
      "[data-tour='workspace']",
    ],
    placement: "left",
  },
  {
    id: "export",
    title: "Export & report",
    body: "Export graphs as SVG, PNG, or PDF from the graph's Export menu, save reusable looks with Templates, and use Report to assemble a full project report. That's the workflow — happy graphing!",
    targets: ["[data-tour='report']", "[data-tour='templates']"],
    placement: "bottom",
  },
];

export interface OnboardingTourHandle {
  /** Open the tour from the beginning (used by App's Tour button). */
  open: () => void;
}

interface OnboardingTourProps {
  onClose?: () => void;
}

let autoShownThisSession = false;

function tourAlreadyDone(): boolean {
  try {
    return window.localStorage.getItem(TOUR_STORAGE_KEY) !== null;
  } catch {
    // If storage is unavailable, do not nag on every mount.
    return true;
  }
}

function markTourDone(): void {
  try {
    window.localStorage.setItem(TOUR_STORAGE_KEY, "done");
  } catch {
    // A locked-down webview must not break the app.
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function cardPosition(
  rect: DOMRect | null,
  placement: TourPlacement,
): CSSProperties {
  const margin = 12;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(380, viewportWidth - 24);
  const estimatedHeight = 240;
  const maxLeft = Math.max(margin, viewportWidth - width - margin);
  const maxTop = Math.max(margin, viewportHeight - estimatedHeight - margin);

  if (rect === null) {
    return {
      left: viewportWidth / 2,
      top: viewportHeight / 2,
      transform: "translate(-50%, -50%)",
    };
  }
  if (placement === "center") {
    return {
      left: rect.left + rect.width / 2,
      top: rect.top + rect.height / 2,
      transform: "translate(-50%, -50%)",
    };
  }

  const centeredLeft = clamp(
    rect.left + rect.width / 2 - width / 2,
    margin,
    maxLeft,
  );
  const centeredTop = clamp(
    rect.top + rect.height / 2 - estimatedHeight / 2,
    margin,
    maxTop,
  );
  const below = Math.min(rect.bottom + margin, maxTop);
  const above = rect.top - margin;
  const canFitAbove = above - estimatedHeight >= margin;
  const canFitBelow = rect.bottom + margin + estimatedHeight <= viewportHeight;

  switch (placement) {
    case "top":
      return canFitAbove
        ? { left: centeredLeft, top: above, transform: "translateY(-100%)" }
        : { left: centeredLeft, top: below };
    case "left":
      return rect.left - margin - width >= 0
        ? {
            left: rect.left - margin,
            top: centeredTop,
            transform: "translate(-100%, 0)",
          }
        : { left: Math.min(rect.right + margin, maxLeft), top: centeredTop };
    case "right":
      return rect.right + margin + width <= viewportWidth
        ? { left: rect.right + margin, top: centeredTop }
        : {
            left: Math.max(margin, rect.left - margin),
            top: centeredTop,
            transform: "translate(-100%, 0)",
          };
    case "bottom":
    default:
      if (canFitBelow || !canFitAbove) {
        return { left: centeredLeft, top: below };
      }
      return {
        left: centeredLeft,
        top: above,
        transform: "translateY(-100%)",
      };
  }
}

export const OnboardingTour = forwardRef<
  OnboardingTourHandle,
  OnboardingTourProps
>(function OnboardingTour({ onClose }, ref) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);

  const step = TOUR_STEPS[index] ?? TOUR_STEPS[0];

  const openTour = useCallback(() => {
    setIndex(0);
    setOpen(true);
  }, []);

  useImperativeHandle(ref, () => ({ open: openTour }), [openTour]);

  useEffect(() => {
    const handler = () => openTour();
    window.addEventListener(TOUR_OPEN_EVENT, handler);
    return () => window.removeEventListener(TOUR_OPEN_EVENT, handler);
  }, [openTour]);

  useEffect(() => {
    if (autoShownThisSession || tourAlreadyDone()) {
      return;
    }
    autoShownThisSession = true;
    setOpen(true);
  }, []);

  const close = useCallback(
    (options: { remember?: boolean } = {}) => {
      if (options.remember === true) {
        markTourDone();
      }
      setOpen(false);
      onClose?.();
    },
    [onClose],
  );

  const updateAnchor = useCallback(() => {
    for (const selector of step.targets ?? []) {
      const element = document.querySelector(selector);
      if (element === null) {
        continue;
      }
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        setAnchorRect(rect);
        return;
      }
    }
    setAnchorRect(null);
  }, [step]);

  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    updateAnchor();
    const handler = () => updateAnchor();
    window.addEventListener("resize", handler);
    window.addEventListener("scroll", handler, true);
    return () => {
      window.removeEventListener("resize", handler);
      window.removeEventListener("scroll", handler, true);
    };
  }, [open, updateAnchor]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        setIndex((current) => Math.min(TOUR_STEPS.length - 1, current + 1));
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        setIndex((current) => Math.max(0, current - 1));
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [close, open]);

  if (!open) {
    return null;
  }

  const isLast = index === TOUR_STEPS.length - 1;
  const position = cardPosition(anchorRect, step.placement ?? "bottom");
  const showHighlight = anchorRect !== null && step.placement !== "center";

  return (
    <div className="tour-layer" role="presentation">
      <div className="tour-overlay" aria-hidden="true" />
      {showHighlight && anchorRect !== null && (
        <div
          className="tour-highlight"
          aria-hidden="true"
          style={{
            left: anchorRect.left - 4,
            top: anchorRect.top - 4,
            width: anchorRect.width + 8,
            height: anchorRect.height + 8,
          }}
        />
      )}
      <div
        className="tour-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-card-title"
        style={position}
      >
        <div className="tour-card-header">
          <span className="tour-step-count">
            Step {index + 1} of {TOUR_STEPS.length}
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label="Close tour"
            onClick={() => close()}
          >
            ×
          </button>
        </div>
        <h2 id="tour-card-title">{step.title}</h2>
        <p>{step.body}</p>
        <div className="tour-card-footer">
          <button
            type="button"
            className="link-button"
            onClick={() => close()}
          >
            Skip
          </button>
          <button
            type="button"
            className="link-button"
            onClick={() => close({ remember: true })}
          >
            Don't show again
          </button>
          <span className="tour-footer-spacer" />
          <button
            type="button"
            disabled={index === 0}
            onClick={() =>
              setIndex((current) => Math.max(0, current - 1))
            }
          >
            Back
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              if (isLast) {
                close({ remember: true });
              } else {
                setIndex((current) =>
                  Math.min(TOUR_STEPS.length - 1, current + 1),
                );
              }
            }}
          >
            {isLast ? "Finish" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
});