import { createHash } from "node:crypto";
import type { AgentTurnContext } from "@earendil-works/pi-agent-core";
import type { TelemetrySpan } from "@earendil-works/pi-telemetry";

export type RunLimits = {
  maxTurns: number;
  maxDurationMs: number;
  maxRepeatedToolTurns: number;
  maxModelRetries: number;
};

export type RunErrorCode =
  | "run_timeout" | "max_turns" | "repeated_tool_call" | "output_truncated"
  | "model_rate_limit" | "model_auth" | "model_timeout" | "model_unavailable"
  | "model_error" | "context_overflow" | "aborted";

type HookContext = Readonly<{
  sessionId: string;
  turn: number;
  signal: AbortSignal;
}>;
type Hook = (context: HookContext) => void | Promise<void>;
export interface RuntimeHooks {
  beforeRun?: Hook;
  beforeRequest?: Hook;
  afterRun?: (context: HookContext & {
    status: "completed" | "failed" | "aborted";
    error?: RunErrorCode;
  }) => void | Promise<void>;
}

export function modelErrorCode(message = "", status?: number): RunErrorCode {
  if (/context_overflow|context[_ ]length[_ ]exceeded|context window|maximum context length|too many input tokens/i.test(message)) return "context_overflow";
  if (status === 429 || /\b429\b|rate.?limit|too many requests/i.test(message)) return "model_rate_limit";
  if (status === 401 || status === 403 || /\b(401|403)\b|unauthorized|invalid api key/i.test(message)) return "model_auth";
  if (status === 408 || status === 504 || /timed? ?out|timeout/i.test(message)) return "model_timeout";
  if ((status && status >= 500) || /\b5\d\d\b|ECONN|fetch failed|network error|overloaded/i.test(message)) return "model_unavailable";
  return "model_error";
}

function fingerprint({ message, toolResults }: AgentTurnContext) {
  const calls = message.content.filter((part) => part.type === "toolCall");
  const records = toolResults.map((result, i) => JSON.stringify([
    result.toolName, calls[i]?.arguments, result.isError, result.content,
  ], (_, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  }));
  return createHash("sha256").update(JSON.stringify(records.sort())).digest("hex");
}

export class RunControl {
  readonly limits: RunLimits;
  readonly validated = new Set<string>();
  private turn = 0;
  private previousBatch?: string;
  private repetitions = 0;
  private controller = new AbortController();
  private timer?: NodeJS.Timeout;
  private span?: TelemetrySpan;
  error?: RunErrorCode;
  httpStatus?: number;

  constructor(
    private readonly sessionId: string,
    limits: Partial<RunLimits> = {},
    private readonly hooks: readonly RuntimeHooks[] = [],
  ) {
    this.limits = {
      maxTurns: 32, maxDurationMs: 1_800_000, maxRepeatedToolTurns: 3, maxModelRetries: 1, ...limits,
    };
    for (const [key, value] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(value) || value < (key === "maxModelRetries" ? 0 : 1) ||
          value > (key === "maxModelRetries" ? 3 : 2_147_483_647)) {
        throw new RangeError("Invalid run limit " + key);
      }
    }
  }

  begin(abort: () => void) {
    this.controller = new AbortController();
    this.error = undefined;
    this.httpStatus = undefined;
    this.turn = 0;
    this.resetProgress();
    this.timer = setTimeout(() => {
      if (!this.controller.signal.aborted) {
        this.error = "run_timeout";
        abort();
      }
    }, this.limits.maxDurationMs);
    this.timer.unref();
  }

  abort() {
    this.error ??= "aborted";
    this.controller.abort();
  }

  resetProgress() {
    this.previousBatch = undefined;
    this.repetitions = 0;
  }

  async beforeRun(span: TelemetrySpan) {
    this.span = span;
    await this.notify("beforeRun");
  }

  async beforeRequest() {
    if (this.turn >= this.limits.maxTurns) this.error ??= "max_turns";
    if (this.error) throw new Error(this.error);
    this.turn++;
    this.httpStatus = undefined;
    await this.notify("beforeRequest");
    this.controller.signal.throwIfAborted();
  }

  finishTurn(turn: AgentTurnContext) {
    if (turn.message.stopReason === "length") this.error ??= "output_truncated";
    if (turn.toolResults.length && !this.error) {
      // Compare whole completed batches, excluding transient call IDs.
      const key = fingerprint(turn);
      this.repetitions = key === this.previousBatch ? this.repetitions + 1 : 1;
      this.previousBatch = key;
      if (this.repetitions >= this.limits.maxRepeatedToolTurns) this.error = "repeated_tool_call";
      if (this.turn >= this.limits.maxTurns) this.error ??= "max_turns";
    } else {
      this.resetProgress();
    }
    if (this.error) return { action: "end" as const };
  }

  stopDeadline() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  async finish(status: "completed" | "failed" | "aborted") {
    this.stopDeadline();
    this.validated.clear();
    this.resetProgress();
    this.span?.setAttributes({ turns: this.turn, ...(this.error ? { errorCategory: this.error } : {}) });
    await this.notify("afterRun", status);
    this.controller.abort();
    this.span = undefined;
  }

  private async notify(phase: keyof RuntimeHooks, status?: "completed" | "failed" | "aborted") {
    const { signal } = this.controller;
    for (const hooks of this.hooks) {
      if (!hooks[phase] || (phase !== "afterRun" && signal.aborted)) continue;
      const deadline = AbortSignal.timeout(1000);
      const cancel = phase === "afterRun" ? deadline : AbortSignal.any([deadline, signal]);
      let stop: () => void;
      const timeout = new Promise<never>((_, reject) => {
        stop = () => reject(new Error("Hook interrupted"));
        cancel.addEventListener("abort", stop, { once: true });
      });
      try {
        const context = { sessionId: this.sessionId, turn: this.turn, signal: AbortSignal.any([deadline, signal]) };
        const invoked = phase === "afterRun"
          ? hooks.afterRun?.({ ...context, status: status!, error: this.error })
          : hooks[phase]?.(context);
        await Promise.race([timeout, invoked]);
      } catch {
        this.span?.addEvent("hook_failed", { phase });
      } finally {
        cancel.removeEventListener("abort", stop!);
      }
    }
  }
}
