import type { AgentRuntimeEvent } from "../runtime/agent-runtime";

export type RunRecord = { type: string; data: unknown };

// Progress callbacks may be fire-and-forget. One queue preserves ordering
// across those callbacks, timer flushes and awaited runtime events.
export class RunEventWriter {
  private tail = Promise.resolve();
  private pending?: Extract<AgentRuntimeEvent, { delta: string }>;
  private timer?: NodeJS.Timeout;
  private sealed = false;

  constructor(
    private readonly runId: string,
    private readonly publish: (record: RunRecord) => Promise<void>,
  ) {}

  write(event: AgentRuntimeEvent) {
    if (this.sealed) return this.tail;
    if (event.type === "text_delta" || event.type === "thinking_delta") {
      if (this.pending?.type !== event.type) {
        this.flush();
        this.pending = { ...event };
        this.timer = setTimeout(() => this.flush(), 40);
      } else {
        this.pending.delta += event.delta;
      }
      if (this.pending.delta.length > 4096) this.flush();
    } else {
      this.flush();
      this.enqueue(event.type, event.type === "run_started" ? { ...event, runId: this.runId } : event);
    }
    return this.tail;
  }

  finish() {
    this.sealed = true;
    this.flush();
    return this.tail;
  }

  private flush() {
    clearTimeout(this.timer);
    if (this.pending) {
      this.enqueue(this.pending.type, this.pending);
      this.pending = undefined;
    }
  }

  private enqueue(type: string, data: unknown) {
    this.tail = this.tail.then(() => this.publish({ type, data }));
    // A timer can enqueue a failed write before the next awaited boundary.
    void this.tail.catch(() => undefined);
  }
}
