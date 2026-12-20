import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { currentRun, type RunKey } from "../../src/execution/run-scope";
import { submitRun, type RunExecution, type RunStore, type RunSubmission } from "../../src/execution/submit-run";

function fixture(id = "run") {
  const run = { id, userId: "student", conversationId: "conversation" };
  const execution = {
    abort: vi.fn(),
    close: vi.fn(async () => {}),
    start: vi.fn<RunExecution["start"]>().mockResolvedValue({ status: "completed" }),
  };
  const prepare = vi.fn(async () => execution);
  const publish = vi.fn<RunStore["publish"]>().mockResolvedValue(undefined);
  const heartbeat = vi.fn<RunStore["heartbeat"]>().mockResolvedValue("running");
  const onBackgroundError = vi.fn();
  const options: RunSubmission<RunKey> = {
    admit: async () => ({ kind: "created", run }),
    store: { publish, heartbeat },
    prepare,
    trace: async (key, start) => {
      expect(currentRun()).toEqual(key);
      return start();
    },
    errorRecord: (_, phase) => ({ type: "error", data: phase }),
    onBackgroundError,
  };
  return { options, run, prepare, execution, publish, heartbeat, onBackgroundError };
}

describe("run execution", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("keeps admission metadata out of the asynchronous run scope", async () => {
    const { options, run, prepare, execution } = fixture();
    const fullRow = { ...run, requestHash: "internal" };
    prepare.mockImplementationOnce(async () => {
      expect(currentRun()).toEqual(run);
      return execution;
    });
    await submitRun({
      ...options,
      admit: async () => ({ kind: "created", run: fullRow }),
      trace: async (_, start) => start(),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(execution.start).toHaveBeenCalledOnce();
    expect(currentRun()).toBeUndefined();
  });

  it.each(["duplicate", "busy", "conflict"] as const)("does not dispatch a %s admission", async (kind) => {
    const { options, run, prepare, heartbeat, publish } = fixture();
    expect(await submitRun({ ...options, admit: async () => ({ kind, run }) })).toEqual({ kind, run });
    expect(prepare).not.toHaveBeenCalled();
    expect(heartbeat).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("publishes a setup failure before returning the original error", async () => {
    const { options, run, prepare, publish } = fixture();
    prepare.mockRejectedValueOnce(new Error("attachment"));
    await expect(submitRun(options)).rejects.toThrow("attachment");
    expect(publish).toHaveBeenCalledWith(run, { type: "error", data: "setup" }, "failed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("isolates concurrent detached runs and orders deltas before boundaries and terminal events", async () => {
    const contexts: string[] = [];
    const jobs = [fixture("first"), fixture("second")];
    for (const { execution } of jobs) {
      execution.start.mockImplementation(async (write) => {
        void write({ type: "run_started" });
        void write({ type: "text_delta", delta: "a" });
        void write({ type: "text_delta", delta: "b" });
        void write({ type: "thinking_delta", delta: "c" });
        await new Promise((resolve) => setTimeout(resolve, 50));
        contexts.push(currentRun()!.id);
        void write({ type: "text_delta", delta: "d" });
        return { status: "completed" };
      });
    }
    await Promise.all(jobs.map(({ options }) => submitRun(options)));
    expect(currentRun()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(41);
    for (const { publish } of jobs) expect(publish).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10);
    expect(contexts).toEqual(["first", "second"]);
    for (const { publish, run, execution } of jobs) {
      expect(publish.mock.calls).toEqual([
        [run, { type: "run_started", data: { type: "run_started", runId: run.id } }],
        [run, { type: "text_delta", data: { type: "text_delta", delta: "ab" } }],
        [run, { type: "thinking_delta", data: { type: "thinking_delta", delta: "c" } }],
        [run, { type: "text_delta", data: { type: "text_delta", delta: "d" } }],
        [run, { type: "result", data: { status: "completed" } }, "completed"],
      ]);
      expect(execution.close).toHaveBeenCalledOnce();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("checks for cancellation after setup and closes without invoking the model", async () => {
    const { options, run, heartbeat, execution, publish } = fixture();
    heartbeat.mockResolvedValue("cancelling");
    await submitRun(options);
    await vi.advanceTimersByTimeAsync(0);
    expect(execution.start).not.toHaveBeenCalled();
    expect(execution.close).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(run, { type: "result", data: { status: "aborted" } }, "aborted");
  });

  it("aborts a running model on lease loss and never retries an ambiguous terminal write", async () => {
    const { options, heartbeat, execution, publish, onBackgroundError } = fixture();
    heartbeat.mockResolvedValueOnce("waiting_approval").mockResolvedValue(undefined);
    execution.start.mockImplementation(() => new Promise((resolve) => {
      execution.abort.mockImplementation(() => resolve({ status: "aborted" }));
    }));
    publish.mockRejectedValue(new Error("expired"));
    await submitRun(options);
    await vi.advanceTimersByTimeAsync(6000);
    expect(execution.abort).toHaveBeenCalledOnce();
    expect(execution.start).toHaveBeenCalledOnce();
    expect(execution.close).toHaveBeenCalledOnce();
    expect(onBackgroundError).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes a prepared runtime if tracing fails before model execution", async () => {
    const { options, execution, publish, run } = fixture();
    await submitRun({ ...options, trace: async () => { throw new Error("trace setup failed"); } });
    await vi.advanceTimersByTimeAsync(0);
    expect(execution.start).not.toHaveBeenCalled();
    expect(execution.close).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(run, { type: "error", data: "execution" }, "failed");
  });

  it("renews a slow preparation and respects a cancellation received before it returns", async () => {
    const { options, prepare, execution, heartbeat } = fixture();
    heartbeat.mockResolvedValue("cancelling");
    prepare.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      return execution;
    });
    const pending = submitRun(options);
    await vi.advanceTimersByTimeAsync(4100);
    await pending;
    expect(heartbeat).toHaveBeenCalledOnce();
    expect(execution.start).not.toHaveBeenCalled();
    expect(execution.close).toHaveBeenCalledOnce();
  });

  it("flushes pending data and closes on a thrown execution error", async () => {
    const { options, execution, publish, run } = fixture();
    execution.start.mockImplementation(async (write) => {
      void write({ type: "text_delta", delta: "partial" });
      throw new Error("failed");
    });
    await submitRun(options);
    await vi.advanceTimersByTimeAsync(0);
    expect(execution.close).toHaveBeenCalledOnce();
    expect(publish.mock.calls).toEqual([
      [run, { type: "text_delta", data: { type: "text_delta", delta: "partial" } }],
      [run, { type: "error", data: "execution" }, "failed"],
    ]);
  });
});
