export interface DebouncedScheduler<T> {
  /** Replace the pending value and restart the debounce window. */
  schedule: (value: T) => void;
  /** Run the pending value immediately, if any. */
  flush: () => void;
  cancel: () => void;
  pending: () => boolean;
}

/**
 * Small debounce primitive used for autosave. Kept independent of React so
 * the "one write per burst" behaviour can be tested with fake timers.
 */
export function createDebouncedScheduler<T>(
  callback: (value: T) => void | Promise<void>,
  delayMs: number,
): DebouncedScheduler<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latest: T;
  let hasValue = false;

  const run = () => {
    timer = null;
    if (!hasValue) {
      return;
    }
    hasValue = false;
    const value = latest;
    void callback(value);
  };

  return {
    schedule(value: T) {
      latest = value;
      hasValue = true;
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(run, delayMs);
    },
    flush() {
      if (timer !== null) {
        clearTimeout(timer);
      }
      run();
    },
    cancel() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      hasValue = false;
    },
    pending() {
      return timer !== null;
    },
  };
}