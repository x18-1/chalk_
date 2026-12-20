import type { AgentRuntimeEvent, RuntimeRunResult } from "../runtime/agent-runtime";
import { RunEventWriter, type RunRecord } from "./run-events";
import { withRun, type RunKey } from "./run-scope";

type Terminal = RuntimeRunResult["status"];

export interface RunExecution {
  abort(): void;
  close(): Promise<void>;
  beforeStart?(): Promise<void>;
  start(listener: (event: AgentRuntimeEvent) => Promise<void>): Promise<RuntimeRunResult>;
}

export interface RunStore {
  heartbeat(key: RunKey): Promise<"running" | "waiting_approval" | "cancelling" | Terminal | undefined>;
  publish(key: RunKey, record: RunRecord, terminal?: Terminal): Promise<void>;
}

export interface RunSubmission<R extends RunKey> {
  admit(): Promise<{ kind: "created" | "duplicate" | "busy" | "conflict"; run: R }>;
  store: RunStore;
  prepare(key: RunKey): Promise<RunExecution>;
  trace(key: RunKey, execute: () => Promise<RuntimeRunResult>): Promise<RuntimeRunResult>;
  errorRecord(error: unknown, phase: "setup" | "provider" | "execution"): RunRecord;
  onBackgroundError(error: unknown): void;
}

// Admission and preparation are awaited by the caller. Once started, execution
// is independent of subscribers. An expired lease never triggers a replay.
export async function submitRun<R extends RunKey>(submission: RunSubmission<R>) {
  const admission = await submission.admit();
  if (admission.kind !== "created") return admission;
  const { run } = admission;
  await withRun(run, async () => {
    const { store } = submission;
    let execution: RunExecution | undefined;
    let stopped = false;
    const renew = async () => {
      if (stopped) return;
      const status = await store.heartbeat(run);
      if (status !== "running" && status !== "waiting_approval") stop();
    };
    function stop() {
      if (stopped) return;
      stopped = true;
      execution?.abort();
    }
    let renewing = false;
    const timer = setInterval(() => {
      if (renewing || stopped) return;
      renewing = true;
      void renew().catch(stop).finally(() => { renewing = false; });
    }, 3000);
    timer.unref();
    try {
      execution = await submission.prepare(run);
    } catch (error) {
      clearInterval(timer);
      await store.publish(run, submission.errorRecord(error, "setup"), "failed");
      throw error;
    }
    const prepared = execution;
    const writer = new RunEventWriter(run.id, (event) => store.publish(run, event));
    let closed = false;
    const start = async (): Promise<RuntimeRunResult> => {
      try {
        if (!stopped) await prepared.beforeStart?.();
        // Setup can outlive cancellation or an expired lease.
        await renew();
        if (stopped) return { status: "aborted" };
        return await prepared.start((event) => writer.write(event));
      } finally {
        closed = true;
        await prepared.close();
      }
    };

    async function execute() {
      let record: RunRecord;
      let status: Terminal;
      try {
        const result = await submission.trace(run, start);
        await writer.finish();
        status = result.status;
        record = status === "failed"
          ? submission.errorRecord(result.error, "provider")
          : { type: "result", data: result };
      } catch (error) {
        // A tracing adapter can fail before invoking the callback.
        if (!closed) await prepared.close().catch(() => undefined);
        await writer.finish().catch(() => undefined);
        record = submission.errorRecord(error, "execution");
        status = "failed";
      }
      // A failed terminal write may already have committed. Let storage
      // recovery resolve ambiguity instead of publishing another terminal.
      await store.publish(run, record, status);
    }
    void execute().finally(() => clearInterval(timer)).catch(submission.onBackgroundError);
  });
  return admission;
}
