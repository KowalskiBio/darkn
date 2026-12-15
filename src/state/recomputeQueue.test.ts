import { describe, expect, it } from "vitest";
import { createRecomputeQueue, type RecomputeTask } from "./recomputeQueue";

interface Task extends RecomputeTask {
  label: string;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

describe("recompute queue", () => {
  it("runs one task at a time in FIFO order", async () => {
    const gate = deferred<string>();
    const started: string[] = [];
    const succeeded: string[] = [];
    const queue = createRecomputeQueue<Task, string>({
      shouldRun: () => true,
      run: async (task) => {
        started.push(task.label);
        if (task.label === "first") {
          return gate.promise;
        }
        return task.label;
      },
      onSuccess: (_task, result) => succeeded.push(result),
    });

    queue.enqueue({ key: "a", version: 1, label: "first" });
    queue.enqueue({ key: "b", version: 1, label: "second" });
    await flushMicrotasks();
    expect(started).toEqual(["first"]);
    expect(queue.isRunning()).toBe(true);
    expect(queue.pendingCount()).toBe(1);

    gate.resolve("first");
    await flushMicrotasks();
    expect(started).toEqual(["first", "second"]);
    expect(succeeded).toEqual(["first", "second"]);
    expect(queue.pendingCount()).toBe(0);
    expect(queue.isRunning()).toBe(false);
  });

  it("runs only the latest queued revision for a sheet", async () => {
    const gate = deferred<string>();
    const started: string[] = [];
    const queue = createRecomputeQueue<Task, string>({
      shouldRun: () => true,
      run: async (task) => {
        started.push(`${task.key}:${task.version}`);
        if (task.key === "blocker") {
          return gate.promise;
        }
        return task.label;
      },
    });

    queue.enqueue({ key: "blocker", version: 1, label: "block" });
    queue.enqueue({ key: "result", version: 1, label: "old" });
    queue.enqueue({ key: "result", version: 2, label: "new" });
    await flushMicrotasks();
    expect(queue.pendingCount()).toBe(1);

    gate.resolve("done");
    await flushMicrotasks();
    expect(started).toEqual(["blocker:1", "result:2"]);
  });

  it("discards the output of a run superseded while R was working", async () => {
    const gate = deferred<string>();
    let latestVersion = 1;
    const succeeded: string[] = [];
    const settled: string[] = [];
    const queue = createRecomputeQueue<Task, string>({
      shouldRun: (task) => task.version === latestVersion,
      run: async () => gate.promise,
      onSuccess: (_task, result) => succeeded.push(result),
      onSettled: (task) => settled.push(`${task.key}:${task.version}`),
    });

    queue.enqueue({ key: "result", version: 1, label: "old" });
    await flushMicrotasks();
    latestVersion = 2;
    gate.resolve("stale output");
    await flushMicrotasks();

    expect(succeeded).toEqual([]);
    expect(settled).toEqual(["result:1"]);
    expect(queue.isRunning()).toBe(false);
  });

  it("discards the output and error of a run started before clear()", async () => {
    const gate = deferred<string>();
    const callbacks: string[] = [];
    let runs = 0;
    const queue = createRecomputeQueue<Task, string>({
      shouldRun: () => true,
      run: async () => {
        runs += 1;
        callbacks.push(`run:${runs}`);
        // Only the first run is gated; later runs resolve immediately.
        return runs === 1 ? gate.promise : "fresh output";
      },
      onStart: () => callbacks.push("start"),
      onSuccess: (_task, result) => callbacks.push(`success:${result}`),
      onError: (error) => callbacks.push(`error:${String(error)}`),
      onSettled: (task) => callbacks.push(`settled:${task.key}:${task.version}`),
    });

    queue.enqueue({ key: "a", version: 1, label: "first" });
    await flushMicrotasks();
    expect(callbacks).toEqual(["start", "run:1"]);

    // Project replacement: queued work is dropped and the in-flight run must
    // not deliver its result into the replaced document.
    queue.clear();
    queue.enqueue({ key: "a", version: 2, label: "second" });
    await flushMicrotasks();
    expect(callbacks).toEqual(["start", "run:1"]);

    gate.resolve("obsolete output");
    await flushMicrotasks();
    expect(callbacks).toEqual([
      "start",
      "run:1",
      "settled:a:1",
      "start",
      "run:2",
      "success:fresh output",
      "settled:a:2",
    ]);
  });

  it("discards the output of a running task cancelled by key", async () => {
    const gate = deferred<string>();
    const succeeded: string[] = [];
    const settled: string[] = [];
    const queue = createRecomputeQueue<Task, string>({
      shouldRun: () => true,
      run: () => gate.promise,
      onSuccess: (_task, result) => succeeded.push(result),
      onSettled: (task) => settled.push(task.key),
    });

    queue.enqueue({ key: "a", version: 1, label: "first" });
    await flushMicrotasks();
    queue.cancel("a");
    gate.resolve("obsolete output");
    await flushMicrotasks();

    expect(succeeded).toEqual([]);
    expect(settled).toEqual(["a"]);
    expect(queue.pendingCount()).toBe(0);
  });

  it("does not report errors for tasks that were superseded", async () => {
    const gate = deferred<string>();
    const errors: unknown[] = [];
    const successes: string[] = [];
    let latestVersion = 1;
    const queue = createRecomputeQueue<Task, string>({
      shouldRun: (task) => task.version === latestVersion,
      run: () => gate.promise,
      onSuccess: (_task, result) => successes.push(result),
      onError: (error) => errors.push(error),
    });

    queue.enqueue({ key: "a", version: 1, label: "old" });
    await flushMicrotasks();
    latestVersion = 2;
    gate.reject(new Error("R died"));
    await flushMicrotasks();

    expect(errors).toEqual([]);
    expect(successes).toEqual([]);
  });
});