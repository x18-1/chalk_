import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { Type, type Static } from "typebox";

import type {
  AgentRuntime,
  AgentRuntimeEvent,
} from "../runtime/agent-runtime";
import type {
  RuntimeSession,
  SessionRepository,
} from "../session/session-repository";
import {
  ToolExecutionError,
  type RuntimeTool,
  type ToolSummary,
} from "../tools/tool-registry";

export const SUBAGENT_TOOL_NAME = "run_subagent";
export const SUBAGENT_TIMEOUT_MS = 60_000;
export const SUBAGENT_MAX_RESULT_CHARACTERS = 12_000;

export type SubagentRunContext = {
  ownerId: string;
  conversationId?: string;
  parentSessionId: string;
};

export type SubagentRunInput = {
  task: string;
  skills?: readonly string[];
};

export type SubagentRunResult = {
  childSessionId: string;
  status: "completed" | "aborted" | "timed_out" | "failed";
  output: string;
  error?: "cancelled" | "timed_out" | "runtime_failed";
  durationMs: number;
};

export interface SubagentAuditPort {
  started(input: {
    context: SubagentRunContext;
    childSessionId: string;
    timeoutMs: number;
  }): Promise<{ id: string } | void>;
  finished(input: {
    id?: string;
    context: SubagentRunContext;
    result: SubagentRunResult;
  }): Promise<void>;
}

export type CreateSubagentRuntime = (input: {
  session: RuntimeSession;
  skills?: readonly string[];
  context: SubagentRunContext;
  signal?: AbortSignal;
}) => Promise<AgentRuntime> | AgentRuntime;

export type ForegroundSubagentExecutorOptions = {
  telemetry?: TelemetryContext;
  sessions: SessionRepository;
  createRuntime: CreateSubagentRuntime;
  audit?: SubagentAuditPort;
};

function messageText(message: AgentMessage | undefined) {
  if (
    !message ||
    !("content" in message) ||
    !Array.isArray(message.content)
  ) return "";
  return message.content
    .flatMap((block) =>
      block.type === "text" && typeof block.text === "string"
        ? [block.text]
        : [],
    )
    .join("");
}

function abortError(signal: AbortSignal) {
  return signal.reason instanceof ToolExecutionError
    ? signal.reason
    : new ToolExecutionError("cancelled", "Subagent execution was cancelled");
}

async function waitForSignal<T>(value: PromiseLike<T> | T, signal?: AbortSignal): Promise<T> {
  if (!signal) return await value;
  if (signal.aborted) throw abortError(signal);
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(abortError(signal));
    signal.addEventListener("abort", aborted, { once: true });
    Promise.resolve(value).then(
      (result) => {
        signal.removeEventListener("abort", aborted);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", aborted);
        reject(error);
      },
    );
  });
}

async function finishAudit(
  audit: SubagentAuditPort | undefined,
  input: Parameters<SubagentAuditPort["finished"]>[0],
) {
  try {
    await audit?.finished(input);
  } catch {
    // The child has already reached a terminal state. Audit persistence is
    // best effort here and must not rewrite or replay the completed work.
  }
}

function failedResult(
  childSessionId: string,
  startedAt: number,
  error: unknown,
  signal?: AbortSignal,
): SubagentRunResult {
  const normalized = error instanceof ToolExecutionError ? error : undefined;
  const status = normalized?.code === "timed_out"
    ? "timed_out"
    : signal?.aborted || normalized?.code === "cancelled"
      ? "aborted"
      : "failed";
  return {
    childSessionId,
    status,
    output: "",
    error: status === "timed_out"
      ? "timed_out"
      : status === "aborted"
        ? "cancelled"
        : "runtime_failed",
    durationMs: Date.now() - startedAt,
  };
}

export class ForegroundSubagentExecutor {
  constructor(private readonly options: ForegroundSubagentExecutorOptions) {}

  async run(
    input: SubagentRunInput,
    context: SubagentRunContext,
    signal?: AbortSignal,
    listener?: (event: AgentRuntimeEvent) => void,
  ): Promise<SubagentRunResult> {
    if (!input.task.trim() || input.task.length > 8_000) {
      throw new ToolExecutionError(
        "invalid_arguments",
        "Subagent task must contain between 1 and 8000 characters",
      );
    }
    if (signal?.aborted) throw abortError(signal);

    const startedAt = Date.now();
    let session: RuntimeSession;
    try {
      session = await waitForSignal(
        this.options.sessions.create({
          ownerId: context.ownerId,
          parentSessionId: context.parentSessionId,
          conversationId: context.conversationId,
        }),
        signal,
      );
    } catch (error) {
      if (error instanceof ToolExecutionError) throw error;
      throw new ToolExecutionError("execution_failed", "Unable to create an isolated Subagent session", error);
    }
    const execute = () => this.execute(session, startedAt, input, context, signal, listener);
    if (!this.options.telemetry) return execute();
    return this.options.telemetry.startSpan({
      name: "chalk.agent.subagent",
      attributes: { parentSessionId: context.parentSessionId, childSessionId: session.descriptor.id },
    }, async (span) => {
      const result = await execute();
      span.setAttributes({
        status: result.status,
        durationMs: result.durationMs,
        ...(result.error ? { errorCategory: result.error } : {}),
      });
      if (result.status !== "completed") span.setStatus({ status: "error" });
      return result;
    });
  }

  private async execute(
    session: RuntimeSession,
    startedAt: number,
    input: SubagentRunInput,
    context: SubagentRunContext,
    signal?: AbortSignal,
    listener?: (event: AgentRuntimeEvent) => void,
  ): Promise<SubagentRunResult> {
    let auditStart: ReturnType<SubagentAuditPort["started"]> | undefined;
    let auditId: string | undefined;
    let auditReady = false;
    let runtime: AgentRuntime | undefined;
    let result: SubagentRunResult | undefined;
    const abortRuntime = () => runtime?.abort();
    signal?.addEventListener("abort", abortRuntime, { once: true });

    try {
      if (signal?.aborted) throw abortError(signal);
      auditStart = this.options.audit?.started({
        context,
        childSessionId: session.descriptor.id,
        timeoutMs: SUBAGENT_TIMEOUT_MS,
      });
      const audit = await waitForSignal(auditStart, signal);
      auditReady = true;
      auditId = audit?.id;
      if (signal?.aborted) throw abortError(signal);
      runtime = await waitForSignal(this.options.createRuntime({
        session,
        ...(input.skills?.length ? { skills: [...input.skills] } : {}),
        context,
        ...(signal ? { signal } : {}),
      }), signal);
      if (signal?.aborted) throw abortError(signal);

      const run = await waitForSignal(runtime.run(input.task, listener), signal);
      result = {
        childSessionId: session.descriptor.id,
        status: run.status,
        output: messageText(run.message).slice(0, SUBAGENT_MAX_RESULT_CHARACTERS),
        ...(run.status === "aborted"
          ? { error: "cancelled" as const }
          : run.status === "failed"
            ? { error: "runtime_failed" as const }
            : {}),
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      result = failedResult(session.descriptor.id, startedAt, error, signal);
    } finally {
      signal?.removeEventListener("abort", abortRuntime);
    }

    // The database insert can commit after the deadline. Complete that same
    // row once its ID becomes available without delaying the cancelled parent.
    const terminal = result;
    const finish = (id?: string) => finishAudit(this.options.audit, {
      ...(id ? { id } : {}), context, result: terminal,
    });
    if (auditReady) await finish(auditId);
    else if (auditStart) void auditStart.then((row) => finish(row?.id), () => undefined);
    return result;
  }
}

const task = Type.String({ minLength: 1, maxLength: 8_000 });
const subagentParameters = Type.Object({ task }, { additionalProperties: false });
const delegatedParameters = Type.Object({
  task,
  skills: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
    minItems: 1, maxItems: 3, uniqueItems: true,
    description: "Only these enabled skills may be read by the child. Include their names in the task.",
  })),
}, { additionalProperties: false });

export const SUBAGENT_TOOL_SUMMARY = Object.freeze({
  name: SUBAGENT_TOOL_NAME,
  label: "专项子任务",
  description: "让一个隔离的前台子 Agent 在独立会话中处理单个范围明确的任务，并返回有界摘要。",
  source: "subagent",
  effects: ["process", "paid", "write"],
  approvalPolicy: "required",
  limits: {
    timeoutMs: SUBAGENT_TIMEOUT_MS,
    maxResultCharacters: SUBAGENT_MAX_RESULT_CHARACTERS,
    maxUpdateCharacters: 4_000,
  },
  defaultEnabled: false,
  executionMode: "sequential",
  requiresApproval: true,
} satisfies ToolSummary);

export function createSubagentTool(
  executor: ForegroundSubagentExecutor,
  allowedSkills: ReadonlySet<string> = new Set(),
): RuntimeTool<typeof delegatedParameters | typeof subagentParameters> {
  return {
    ...SUBAGENT_TOOL_SUMMARY,
    parameters: allowedSkills.size ? delegatedParameters : subagentParameters,
    async execute(
      args: Static<typeof delegatedParameters>,
      context,
      signal,
      onUpdate,
    ) {
      if (args.skills?.some((name) => !allowedSkills.has(name))) {
        throw new ToolExecutionError("skill_disabled", "Cannot delegate a disabled skill");
      }
      onUpdate?.({
        content: [{ type: "text", text: "子 Agent 正在处理专项任务" }],
        details: { type: "subagent_running" },
      });
      const result = await executor.run(
        { task: args.task, ...(args.skills ? { skills: args.skills } : {}) },
        {
          ownerId: context.ownerId,
          parentSessionId: context.sessionId,
          ...(context.conversationId
            ? { conversationId: context.conversationId }
            : {}),
        },
        signal,
      );
      if (result.status !== "completed") {
        const code = result.status === "timed_out"
          ? "timed_out"
          : result.status === "aborted"
            ? "cancelled"
            : "execution_failed";
        throw new ToolExecutionError(code, `Subagent ${result.status}`);
      }
      return {
        content: [{ type: "text", text: result.output }],
        details: result,
      };
    },
  };
}
