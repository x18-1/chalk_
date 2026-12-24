import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";

import { createAgentRuntime, type CreateAgentRuntimeOptions } from "../../src/runtime/agent-runtime";
import { createRuntimeTelemetryContext } from "../../src/telemetry/telemetry";

async function fixture(options: Partial<CreateAgentRuntimeOptions> = {}, api?: string) {
  const faux = fauxProvider({ api });
  const models = createModels();
  models.setProvider(faux.provider);
  const traces = new InMemoryTelemetryContext();
  const execute = vi.fn(async () => ({ content: [{ type: "text" as const, text: "same" }], details: {} }));
  const appendMessage = vi.fn();
  const runtime = await createAgentRuntime({
    session: {
      descriptor: { id: "session", ownerId: "user", path: "", createdAt: 0, modifiedAt: 0 },
      getMessages: async () => [], getTranscript: async () => [], appendMessage,
      appendEvent: vi.fn(), appendCompaction: vi.fn(), setName: vi.fn(),
    },
    systemPrompt: "test",
    llm: { models, model: faux.getModel(), thinkingLevel: "off" },
    tools: [{ name: "read", description: "read", label: "read", parameters: Type.Object({ id: Type.Number() }), execute }],
    telemetry: { context: createRuntimeTelemetryContext(traces) },
    ...options,
  });
  return { runtime, faux, execute, traces, appendMessage };
}

function batch(index: number) {
  return fauxAssistantMessage([
    fauxToolCall("read", { id: 1 }, { id: "a" + index }),
    fauxToolCall("read", { id: 1 }, { id: "b" + index }),
  ], { stopReason: "toolUse" });
}

describe("run controls", () => {
  it("counts identical parallel batches once per turn and resets between runs", async () => {
    const { runtime, faux, execute } = await fixture({ limits: { maxRepeatedToolTurns: 2 } });
    faux.setResponses([batch(1), batch(2), batch(3), fauxAssistantMessage("done")]);
    expect(await runtime.run("question")).toMatchObject({ status: "failed", error: "repeated_tool_call" });
    expect(execute).toHaveBeenCalledTimes(4);
    expect((await runtime.run("another")).status).toBe("completed");
  });

  it("treats changed results as progress", async () => {
    const { runtime, faux, execute } = await fixture({ limits: { maxRepeatedToolTurns: 2 } });
    execute.mockResolvedValueOnce({ content: [{ type: "text", text: "different" }], details: {} });
    faux.setResponses([batch(1), batch(2), fauxAssistantMessage("done")]);
    expect((await runtime.run("question")).status).toBe("completed");
  });

  it("ends at the configured turn limit before another request", async () => {
    const { runtime, faux } = await fixture({ limits: { maxTurns: 1 } });
    faux.setResponses([batch(1), fauxAssistantMessage("not reached")]);
    expect(await runtime.run("question")).toMatchObject({ status: "failed", error: "max_turns" });
    expect(faux.state.callCount).toBe(1);
  });

  it("fails incomplete model output even for truncated tool calls", async () => {
    const { runtime, faux, execute } = await fixture();
    faux.setResponses([{ ...batch(1), stopReason: "length" }, fauxAssistantMessage("partial", { stopReason: "length" })]);
    for (const message of ["first", "second"]) {
      expect(await runtime.run(message)).toMatchObject({ status: "failed", error: "output_truncated" });
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it("traces Pi validation failures without dispatching or recording arguments", async () => {
    const { runtime, faux, execute, traces } = await fixture();
    const events = vi.fn();
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read", { id: "PRIVATE" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    expect((await runtime.run("question", events)).status).toBe("completed");
    expect(execute).not.toHaveBeenCalled();
    expect(events).toHaveBeenCalledWith(expect.objectContaining({ type: "tool_finished", errorCode: "invalid_arguments" }));
    const spans = traces.getSpans().filter((s) => s.name === "chalk.agent.tool_call");
    expect(spans).toHaveLength(1);
    expect(spans[0]?.attributes).toMatchObject({ status: "failed", errorCategory: "invalid_arguments" });
    expect(JSON.stringify(spans)).not.toContain("PRIVATE");
  });

  it("delegates bounded retries to Pi and never replays partial output", async () => {
    const { runtime, faux, appendMessage } = await fixture({ limits: { maxModelRetries: 2 } });
    const observed = vi.fn();
    faux.setResponses([(_, options) => {
      observed(options?.maxRetries);
      return fauxAssistantMessage("partial", { stopReason: "error", errorMessage: "429 PRIVATE" });
    }, fauxAssistantMessage("not reached")]);
    expect(await runtime.run("question")).toMatchObject({ status: "failed", error: "model_rate_limit" });
    expect(observed).toHaveBeenCalledWith(2);
    expect(faux.state.callCount).toBe(1);
    expect(JSON.stringify(appendMessage.mock.calls)).not.toContain("PRIVATE");
  });

  it("uses HTTP for Codex requests and respects a zero retry budget", async () => {
    const { runtime, faux } = await fixture({ limits: { maxModelRetries: 0 } }, "openai-codex-responses");
    const inspect = vi.fn();
    faux.setResponses([(_, options) => {
      inspect(options?.transport, options?.maxRetries);
      return fauxAssistantMessage("done");
    }]);
    expect((await runtime.run("question")).status).toBe("completed");
    expect(inspect).toHaveBeenCalledWith("sse", 0);
  });

  it.each([
    ["401 Unauthorized", "model_auth"],
    ["504 gateway timeout", "model_timeout"],
    ["503 overloaded", "model_unavailable"],
    ["context_overflow: request exceeds budget", "context_overflow"],
    ["unclassified", "model_error"],
  ])("normalizes %s and records only its category in the run", async (errorMessage, error) => {
    const { runtime, faux, traces } = await fixture();
    faux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage })]);
    expect(await runtime.run("question")).toMatchObject({ status: "failed", error });
    expect(traces.getSpans().find((span) => span.name === "chalk.agent.run")?.attributes.errorCategory).toBe(error);
  });

  it("interrupts a slow hook on timeout and runs cleanup", async () => {
    const afterRun = vi.fn();
    const { runtime, faux } = await fixture({
      limits: { maxDurationMs: 20 },
      hooks: [{ beforeRequest: () => new Promise<void>(() => {}), afterRun }],
    });
    expect(await runtime.run("question")).toMatchObject({ status: "failed", error: "run_timeout" });
    expect(faux.state.callCount).toBe(0);
    expect(afterRun).toHaveBeenCalledWith(expect.objectContaining({ turn: 1, error: "run_timeout" }));
  });

  it("isolates extension failures and emits lifecycle events in order", async () => {
    const order: string[] = [];
    const { runtime, faux, traces } = await fixture({ hooks: [{
      beforeRun() { order.push("begin"); throw new Error("private"); },
      beforeRequest({ turn }) { order.push(String(turn)); },
      afterRun({ status }) { order.push(status); },
    }] });
    faux.setResponses([batch(1), fauxAssistantMessage("done")]);
    await runtime.run("question");
    expect(order).toEqual(["begin", "1", "2", "completed"]);
    expect(traces.getSpans().find((s) => s.name === "chalk.agent.run")?.attributes.turns).toBe(2);
  });

  it("allows long multi-page authoring runs with a 30-minute default budget", async () => {
    const { RunControl } = await import("../../src/runtime/run-control.js");
    const control = new RunControl("session-budget-test");
    expect(control.limits.maxDurationMs).toBe(1_800_000);
  });
});
