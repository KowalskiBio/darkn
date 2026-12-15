import { afterEach, describe, expect, it, vi } from "vitest";
import { createDebouncedScheduler } from "./autosave";

describe("autosave debounce", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes once for a burst of state changes, using the latest state", () => {
    vi.useFakeTimers();
    const save = vi.fn();
    const scheduler = createDebouncedScheduler<number>(save, 800);

    scheduler.schedule(1);
    scheduler.schedule(2);
    scheduler.schedule(3);

    vi.advanceTimersByTime(799);
    expect(save).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(3);
  });

  it("does not write after it is cancelled", () => {
    vi.useFakeTimers();
    const save = vi.fn();
    const scheduler = createDebouncedScheduler<string>(save, 800);
    scheduler.schedule("unsaved");
    scheduler.cancel();
    vi.advanceTimersByTime(5000);
    expect(save).not.toHaveBeenCalled();
  });
});