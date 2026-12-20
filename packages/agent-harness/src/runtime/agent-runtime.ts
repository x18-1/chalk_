import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
} from "@earendil-works/pi-agent-core";
import {
  createInitialSystemMessage,
  toToolDeclaration,
  type Usage,
  type AssistantMessageEventStream,
  type Api,
  type ImageContent,
  type Model,
  type ModelThinkingLevel,
  type Models,
} from "@earendil-works/pi-ai";

import { RunControl, modelErrorCode, type RunLimits, type RuntimeHooks } from "./run-control";
import type { CompactionSettings } from "../context/compaction";
import { ContextManager, type ContextOptions } from "../context/context-manager";
import { toModelMessages } from "../context/model-messages";
import type { RuntimeSession } from "../session/session-repository";
import {
  defaultRuntimeTelemetry,
  type AgentRunObservation,
  type RuntimeTelemetryOptions,
} from "../telemetry/telemetry";
import type { TelemetrySpan } from "@earendil-works/pi-telemetry";
import type { ToolErrorChannel } from "../tools/tool-registry";

function errorCategory(error: unknown) {
  if (error instanceof Error && error.name === "AbortError") return "aborted";
  if (error instanceof Error && /timeout/i.test(error.message)) return "timeout";
  if (error instanceof Error && /approval|reject/i.test(error.message)) return "rejected";
  return error instanceof Error ? error.name : "unknown";
}

function modelStreamWithTelemetry(
  control: RunControl,
  stream: Models["streamSimple"],
  context: RuntimeTelemetryOptions["context"],
  model: Parameters<Models["streamSimple"]>[0],
  requestContext: Parameters<Models["streamSimple"]>[1],
  options: Parameters<Models["streamSimple"]>[2],
): AssistantMessageEventStream | Promise<AssistantMessageEventStream> {
  if (!context) return stream(model, requestContext, options);
  // Pi's result() can be observed without consuming the event iterator.
  return new Promise((resolve, reject) => {
    void context.startSpan(
      { name: "chalk.agent.model_call", attributes: { providerId: model.provider, modelId: model.id } },
      async (span) => {
        const startedAt = Date.now();
        const source = stream(model, requestContext, { ...options, telemetry: span });
        resolve(source);
        const { usage, stopReason, errorMessage } = await source.result();
        const status = stopReason === "error" || stopReason === "length" ? "failed"
          : stopReason === "aborted" ? "aborted" : "completed";
        const category = stopReason === "length" ? "output_truncated" : modelErrorCode(errorMessage, control.httpStatus);
        span.setAttributes({
          ...(status === "failed" ? { errorCategory: category } : {}),
          status,
          durationMs: Date.now() - startedAt,
          inputTokens: usage.input,
          outputTokens: usage.output,
          totalCost: usage.cost.total,
          finishReason: stopReason,
        });
        if (status !== "completed") span.setStatus({ status: "error" });
      },
    ).catch(reject);
  });
}

class RunUsage {
  totals = { inputTokens: 0, outputTokens: 0, totalCost: 0 };

  add(usage: Usage) {
    this.totals.inputTokens += usage.input;
    this.totals.outputTokens += usage.output;
    this.totals.totalCost += usage.cost.total;
  }
}

export type AgentRuntimeEvent =
  | { type: "run_started" }
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "message_completed"; message: AgentMessage }
  | {
      type: "tool_started";
      toolCallId: string;
      toolName: string;
      args: unknown;
    }
  | {
      type: "tool_updated";
      toolCallId: string;
      toolName: string;
      update: unknown;
    }
  | {
      type: "tool_pending";
      toolCallId: string;
      toolName: string;
      label: string;
      args: unknown;
    }
  | {
      type: "tool_finished";
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError: boolean;
      errorCode?: string;
    }
  | { type: "run_finished"; status: RuntimeRunResult["status"] };

export type RuntimeRunResult = {
  status: "completed" | "aborted" | "failed";
  message?: AgentMessage;
  error?: string;
};

export type AgentLlm = {
  models: Models;
  model: Model<Api>;
  thinkingLevel: ModelThinkingLevel;
};

export type CreateAgentRuntimeOptions = {
  session: RuntimeSession;
  llm: AgentLlm;
  systemPrompt: string;
  tools?: AgentTool[];
  telemetry?: RuntimeTelemetryOptions;
  limits?: Partial<RunLimits>;
  hooks?: readonly RuntimeHooks[];
  context?: ContextOptions;
  compaction?: CompactionSettings;
  toolErrorChannel?: ToolErrorChannel;
};

type RuntimeEventListener = (event: AgentRuntimeEvent) => void | Promise<void>;

function runStatus(message: AgentMessage | undefined, control: RunControl): RuntimeRunResult {
  if (control.error) return {
    status: control.error === "aborted" ? "aborted" : "failed",
    error: control.error, message,
  };
  if (message?.role !== "assistant") return { status: "failed", error: "model_error" };
  return { status: "completed", message };
}

function lastAssistant(messages: AgentMessage[]) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "assistant") return message;
  }
  return undefined;
}

export class AgentRuntime {
  private readonly listeners = new Set<RuntimeEventListener>();
  private running = false;
  private readonly telemetryContext;
  private readonly telemetryAttributes;
  private readonly telemetryObserver;
  private activeSpan?: TelemetrySpan;

  constructor(
    private readonly agent: Agent,
    private readonly session: RuntimeSession,
    telemetry: RuntimeTelemetryOptions = defaultRuntimeTelemetry,
    private readonly toolErrorChannel?: ToolErrorChannel,
    private readonly usage = new RunUsage(),
    private readonly context?: ContextManager,
    private readonly control = new RunControl(session.descriptor.id),
  ) {
    this.telemetryContext = telemetry.context ?? defaultRuntimeTelemetry.context;
    this.telemetryAttributes = telemetry.attributes ?? {};
    this.telemetryObserver = telemetry.onRunFinished;
    this.agent.subscribe(async (event) => {
      const normalizedEvent = event.type === "message_end"
        ? { ...event, message: this.normalizeAssistantOutcome(event.message) }
        : event;
      if (event.type === "message_end") {
        if (normalizedEvent.type !== "message_end" || normalizedEvent.message.role === "system") return;
        if (normalizedEvent.message.role === "assistant") this.usage.add(normalizedEvent.message.usage);
        if (normalizedEvent.message !== event.message) {
          const messages = this.agent.state.messages;
          this.agent.state.messages = [
            ...messages.slice(0, -1),
            normalizedEvent.message,
          ];
        }
        await this.session.appendMessage(normalizedEvent.message);
      }

      if (event.type === "message_end" && event.message.role === "user") this.control.resetProgress();
      const runtimeEvent = this.toRuntimeEvent(normalizedEvent);
      if (event.type === "tool_execution_end" && runtimeEvent?.type === "tool_finished") {
        const validated = this.control.validated.delete(event.toolCallId);
        // Pi rejects malformed arguments before the registry adapter runs.
        if (!validated && event.isError && !runtimeEvent.errorCode) {
          const known = this.agent.state.tools.some((tool) => tool.name === event.toolName);
          const code = this.control.error === "output_truncated" ? "output_truncated"
            : this.control.error === "aborted" || this.control.error === "run_timeout" ? "cancelled"
            : known ? "invalid_arguments" : "tool_not_found";
          runtimeEvent.errorCode = code;
          await this.telemetryContext.startSpan({
            name: "chalk.agent.tool_call",
            attributes: { toolName: event.toolName, toolCallId: event.toolCallId, source: "preflight" },
          }, (span) => {
            span.setAttributes({ status: "failed", errorCategory: code, isError: true, durationMs: 0 });
            span.setStatus({ status: "error" });
          });
        }
      }
      if (!runtimeEvent) return;

      for (const listener of this.listeners) {
        await listener(runtimeEvent);
      }
    });
  }

  /** Update the system prompt used by the next turn without recreating the runtime. */
  setSystemPrompt(systemPrompt: string) {
    if (this.running) throw new Error("Cannot update system prompt during an active run");
    const system = createInitialSystemMessage(systemPrompt, this.agent.state.tools.map(toToolDeclaration));
    this.agent.state.messages = [...(system ? [system] : []), ...this.getMessages()];
  }

  async run(
    message: string,
    listener?: RuntimeEventListener,
    images?: readonly ImageContent[],
  ): Promise<RuntimeRunResult> {
    if (this.running) throw new Error("Agent runtime already has an active run");
    this.running = true;
    this.context?.beginRun(message);
    this.usage.totals = { inputTokens: 0, outputTokens: 0, totalCost: 0 };
    if (listener) this.listeners.add(listener);

    let outcome: RuntimeRunResult["status"] = "failed";
    return this.telemetryContext.startSpan(
      { name: "chalk.agent.run", attributes: this.telemetryAttributes },
      async (span) => {
        this.activeSpan = span;
        this.control.begin(() => this.abort());
        const startedAt = Date.now();
        const telemetryListener = (event: AgentRuntimeEvent) => {
          this.recordTelemetryEvent(span, event);
        };
        this.listeners.add(telemetryListener);
        let observed = false;
        try {
          await this.control.beforeRun(span);
          const dispatched = !this.control.error;
          if (dispatched) await this.agent.prompt(message, images ? [...images] : undefined);
          this.control.stopDeadline();
          const result = runStatus(dispatched ? lastAssistant(this.agent.state.messages) : undefined, this.control);
          outcome = result.status;
          span.setAttributes({
            status: result.status,
            durationMs: Date.now() - startedAt,
            ...this.usage.totals,
          });
          if (result.status === "failed") {
            span.setStatus({ status: "error" });
          }
          await this.persistRunObservation(span, {
            status: result.status,
            startedAt,
            durationMs: Date.now() - startedAt,
            ...this.usage.totals,
            ...(result.error ? { errorCategory: result.error } : {}),
          });
          observed = true;
          await this.emit({ type: "run_finished", status: result.status });
          return result;
        } catch (error) {
          this.control.stopDeadline();
          span.setAttributes({ status: "failed", durationMs: Date.now() - startedAt, ...this.usage.totals });
          span.setStatus({ status: "error", error: { name: error instanceof Error ? error.name : "Error", message: "Agent run failed" } });
          // A failing terminal listener must not bill an observed turn twice.
          if (!observed) await this.persistRunObservation(span, {
            status: "failed",
            startedAt,
            durationMs: Date.now() - startedAt,
            ...this.usage.totals,
            errorCategory: errorCategory(error),
          });
          throw error;
        } finally {
          this.listeners.delete(telemetryListener);
          await this.control.finish(outcome);
        }
      },
    ).finally(() => {
      this.agent.clearAllQueues();
      this.context?.endRun();
      this.running = false;
      this.activeSpan = undefined;
      if (listener) this.listeners.delete(listener);
    });
  }

  abort() {
    if (this.running) this.control.abort();
    this.activeSpan?.addEvent("abort_requested", { source: "runtime" });
    this.agent.abort();
  }

  steer(message: string) {
    this.activeSpan?.addEvent("steer", { source: "runtime" });
    this.agent.steer({
      role: "user",
      content: [{ type: "text", text: message }],
      timestamp: Date.now(),
    });
  }

  followUp(message: string) {
    this.activeSpan?.addEvent("follow_up", { source: "runtime" });
    this.agent.followUp({
      role: "user",
      content: [{ type: "text", text: message }],
      timestamp: Date.now(),
    });
  }

  getMessages() {
    return this.agent.state.messages.filter((message) => message.role !== "system");
  }

  private async emit(event: AgentRuntimeEvent) {
    for (const listener of this.listeners) await listener(event);
  }

  private normalizeAssistantOutcome(message: AgentMessage): AgentMessage {
    if (message.role !== "assistant") return message;
    const stopReason = this.control.error === "aborted" && message.stopReason === "error" ? "aborted" : message.stopReason;
    if (stopReason === "length") this.control.error ??= "output_truncated";
    if (stopReason === "aborted") this.control.error ??= "aborted";
    if (stopReason === "error") this.control.error ??= modelErrorCode(message.errorMessage, this.control.httpStatus);
    if (stopReason !== "error" && stopReason !== "aborted") return message;
    // Provider error bodies may echo private input. Never append them to a
    // transcript or send them to an SSE subscriber.
    return { ...message, stopReason, errorMessage: stopReason === "aborted" ? "Aborted" : "Model request failed" };
  }

  private recordTelemetryEvent(span: TelemetrySpan, event: AgentRuntimeEvent) {
    if (event.type === "tool_started") {
      span.addEvent("tool_started", { toolName: event.toolName });
    }
    if (event.type === "tool_pending") {
      span.addEvent("approval_pending", { toolName: event.toolName });
    }
    if (event.type === "tool_finished") {
      span.addEvent("tool_finished", {
        toolName: event.toolName,
        isError: event.isError,
      });
    }
  }

  private async persistRunObservation(
    span: TelemetrySpan,
    observation: AgentRunObservation,
  ) {
    try {
      await this.telemetryObserver?.(observation);
    } catch {
      span.addEvent("observation_persistence_failed");
    }
  }

  private toRuntimeEvent(event: AgentEvent): AgentRuntimeEvent | undefined {
    switch (event.type) {
      case "agent_start":
        return { type: "run_started" };
      case "message_update":
        if (event.assistantMessageEvent.type === "text_delta") {
          return {
            type: "text_delta",
            delta: event.assistantMessageEvent.delta,
          };
        }
        if (event.assistantMessageEvent.type === "thinking_delta") {
          return {
            type: "thinking_delta",
            delta: event.assistantMessageEvent.delta,
          };
        }
        return undefined;
      case "message_end":
        return { type: "message_completed", message: event.message };
      case "tool_execution_start":
        return {
          type: "tool_started",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: event.args,
        };
      case "tool_execution_update":
        if (
          event.partialResult.details &&
          typeof event.partialResult.details === "object" &&
          "type" in event.partialResult.details &&
          event.partialResult.details.type === "approval_pending"
        ) {
          const details = event.partialResult.details as {
            toolCallId: string;
            toolName: string;
            label: string;
            args: unknown;
          };
          return {
            type: "tool_pending",
            toolCallId: details.toolCallId,
            toolName: details.toolName,
            label: details.label,
            args: details.args,
          };
        }
        return {
          type: "tool_updated",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          update: event.partialResult,
        };
      case "tool_execution_end":
        return {
          type: "tool_finished",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          result: event.result,
          isError: event.isError,
          ...(event.isError ? { errorCode: this.toolErrorChannel?.consume(event.toolCallId)?.code } : {}),
        };
      default:
        return undefined;
    }
  }
}

export async function createAgentRuntime(
  options: CreateAgentRuntimeOptions,
): Promise<AgentRuntime> {
  const { models, model, thinkingLevel } = options.llm;
  const history = (await options.session.getMessages()).filter((message) => message.role !== "system");
  const usage = new RunUsage();
  const control = new RunControl(options.session.descriptor.id, options.limits, options.hooks);
  const manager = new ContextManager(options, (info) => usage.add(info));
  const agent: Agent = new Agent({
    finishTurn: (turn) => control.finishTurn(turn),
    beforeToolCall: async ({ toolCall }) => {
      control.validated.add(toolCall.id);
      return undefined;
    },
    prepareRequest: async ({ context }, signal) => {
      await control.beforeRequest();
      const messages = await manager.prepareHistory(context.messages, signal);
      if (messages === context.messages) return;
      agent.state.messages = messages;
      return { context: { ...context, messages } };
    },
    streamFn: (requestModel, requestContext, streamOptions) =>
      modelStreamWithTelemetry(
        control,
        (streamModel, context, streamOptions) =>
          models.streamSimple(streamModel, context, streamOptions),
        options.telemetry?.context,
        requestModel,
        requestContext,
        {
          ...streamOptions,
          maxTokens: manager.maxOutputTokens,
          // Pi 1.10's Codex WebSocket continuation recovery can reconnect
          // after stream start. The HTTP path completes retries before start.
          ...(requestModel.api === "openai-codex-responses" ? { transport: "sse" as const } : {}),
          // Pi retries at provider request setup, before stream delivery.
          // Never re-run the Agent, a tool, or a partially delivered stream.
          maxRetries: control.limits.maxModelRetries,
          maxRetryDelayMs: Math.min(10_000, control.limits.maxDurationMs),
          onResponse: async (response, responseModel) => {
            control.httpStatus = response.status;
            await streamOptions?.onResponse?.(response, responseModel);
          },
        },
      ),
    transformContext: (messages, signal) => manager.project(messages, signal),
    convertToLlm: toModelMessages,
    sessionId: options.session.descriptor.id,
    // Pi runs independent tool calls concurrently and automatically falls back
    // to a sequential batch when any declared tool is a sequential barrier.
    toolExecution: "parallel",
    initialState: {
      systemPrompt: options.systemPrompt,
      model,
      thinkingLevel,
      tools: options.tools ?? [],
      messages: history,
    },
  });

  return new AgentRuntime(agent, options.session, options.telemetry, options.toolErrorChannel, usage, manager, control);
}
