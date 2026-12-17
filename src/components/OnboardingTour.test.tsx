// @vitest-environment jsdom
import { createRef } from "react";
import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  OnboardingTour,
  TOUR_STEPS,
  TOUR_STORAGE_KEY,
  type OnboardingTourHandle,
} from "./OnboardingTour";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  if (root !== null) {
    act(() => root?.unmount());
  }
  root = null;
  host?.remove();
  host = null;
});

function mount(element: React.ReactElement): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(element);
  });
}

function dialog(): HTMLElement | null {
  return host?.querySelector<HTMLElement>("[role='dialog']") ?? null;
}

function press(key: string): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key }));
  });
}

function clickButton(label: string): void {
  const button = Array.from(
    host?.querySelectorAll<HTMLButtonElement>("button") ?? [],
  ).find((candidate) => candidate.textContent === label);
  if (button === undefined) {
    throw new Error(`Missing button: ${label}`);
  }
  act(() => {
    button.click();
  });
}

describe("OnboardingTour", () => {
  it("has a data-driven workflow with unique step ids", () => {
    expect(TOUR_STEPS).toHaveLength(7);
    expect(new Set(TOUR_STEPS.map((step) => step.id)).size).toBe(7);
  });

  it("auto-shows on first run and supports arrow/Escape navigation", () => {
    mount(<OnboardingTour />);

    expect(dialog()).not.toBeNull();
    expect(dialog()?.textContent).toContain("Welcome to darkn");

    press("ArrowRight");
    expect(dialog()?.textContent).toContain("Navigator & sheets");

    press("ArrowLeft");
    expect(dialog()?.textContent).toContain("Welcome to darkn");

    press("Escape");
    expect(dialog()).toBeNull();
  });

  it("stays dismissed after 'Don't show again' and reopens through its ref", () => {
    window.localStorage.setItem(TOUR_STORAGE_KEY, "done");
    const ref = createRef<OnboardingTourHandle>();
    mount(<OnboardingTour ref={ref} />);

    expect(dialog()).toBeNull();

    act(() => ref.current?.open());
    expect(dialog()).not.toBeNull();

    clickButton("Don't show again");
    expect(dialog()).toBeNull();
    expect(window.localStorage.getItem(TOUR_STORAGE_KEY)).toBe("done");

    // Simulate a later session: a fresh mount must not auto-open.
    act(() => root?.unmount());
    root = null;
    host?.remove();
    host = null;
    mount(<OnboardingTour />);
    expect(dialog()).toBeNull();
  });
});