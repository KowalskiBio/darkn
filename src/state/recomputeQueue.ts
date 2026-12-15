export interface RecomputeTask {
  /** Identity of the result being recomputed. */
  key: string;
  /** Source revision this run is meant to refresh. */
  version: number;
}

export interface RecomputeQueueHooks<TTask extends RecomputeTask, TResult> {
  /** Return false when a queued task was superseded or its sheet removed. */
  shouldRun: (task: TTask) => boolean;
  run: (task: TTask) => Promise<TResult>;
  onStart?: (task: TTask) => void;
  onSuccess?: (task: TTask, result: TResult) => void;
  onError?: (task: TTask, error: unknown) => void;
  onSettled?: (task: TTask) => void;
}

export interface RecomputeQueue<TTask extends RecomputeTask> {
  enqueue: (task: TTask) => void;
  /**
   * Remove a not-yet-started run for this key. If that key is currently
   * executing, its result (and error) are discarded when it settles.
   */
  cancel: (key: string) => void;
  /**
   * Empty the queue. A run that is already executing cannot be stopped, but
   * its result is discarded: the document it was computed for no longer
   * exists after a project replacement.
   */
  clear: () => void;
  has: (key: string, version?: number) => boolean;
  isRunning: () => boolean;
  pendingCount: () => number;
}

/**
 * A single FIFO queue for the long-lived R process.
 *
 * Only one task executes at a time. Enqueueing a newer revision for a key
 * removes any older queued run for that key; a run that is already executing
 * cannot be cancelled, but its result is discarded if shouldRun() is false —
 * or the queue was cleared/cancelled — by the time it finishes.
 */
export function createRecomputeQueue<
  TTask extends RecomputeTask,
  TResult,
>(hooks: RecomputeQueueHooks<TTask, TResult>): RecomputeQueue<TTask> {
  let queue: TTask[] = [];
  let running: TTask | null = null;
  // Bumped by clear(). A run that started before a clear() belongs to a
  // replaced document and must never deliver its output into the new one.
  let generation = 0;
  // Set when cancel() removes the key of the task that is executing.
  let runningCancelled = false;

  const isCurrent = (taskGeneration: number): boolean =>
    taskGeneration === generation && !runningCancelled;

  const pump = async (): Promise<void> => {
    if (running !== null) {
      return;
    }

    while (queue.length > 0) {
      const task = queue.shift() as TTask;
      if (!hooks.shouldRun(task)) {
        continue;
      }

      const taskGeneration = generation;
      running = task;
      runningCancelled = false;
      hooks.onStart?.(task);
      try {
        const result = await hooks.run(task);
        // The source may have changed while R was working. Never apply an
        // out-of-date result over a newer document state.
        if (isCurrent(taskGeneration) && hooks.shouldRun(task)) {
          hooks.onSuccess?.(task, result);
        }
      } catch (error: unknown) {
        if (isCurrent(taskGeneration) && hooks.shouldRun(task)) {
          hooks.onError?.(task, error);
        }
      } finally {
        hooks.onSettled?.(task);
        running = null;
        runningCancelled = false;
      }
    }
  };

  return {
    enqueue(task: TTask) {
      queue = queue.filter((entry) => entry.key !== task.key);
      queue.push(task);
      void pump();
    },
    cancel(key: string) {
      queue = queue.filter((entry) => entry.key !== key);
      if (running?.key === key) {
        runningCancelled = true;
      }
    },
    clear() {
      generation += 1;
      queue = [];
    },
    has(key: string, version?: number) {
      return queue.some(
        (entry) =>
          entry.key === key &&
          (version === undefined || entry.version === version),
      );
    },
    isRunning() {
      return running !== null;
    },
    pendingCount() {
      return queue.length;
    },
  };
}
