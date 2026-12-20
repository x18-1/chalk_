import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";

import { ContextWindowError, estimateTextTokens } from "../../src/context/budget";
import { ContextManager, type ContextProvider } from "../../src/context/context-manager";
import { createAgentRuntime } from "../../src/runtime/agent-runtime";
import type { RuntimeSession } from "../../src/session/session-repository";
import { createRuntimeTelemetryContext } from "../../src/telemetry/telemetry";

function fixture(providers: ContextProvider[], window = 8192, maxSupplementTokens = 64) {
  const messages: AgentMessage[] = [];
  const session = {
    descriptor: { id: "chat", path: "", ownerId: "student", createdAt: 0, modifiedAt: 0 },
    getMessages: async () => messages.slice(),
    getTranscript: async () => messages.slice(),
    appendMessage: async (message) => { messages.push(message); },
    appendCompaction: vi.fn<RuntimeSession["appendCompaction"]>(),
    appendEvent: vi.fn(),
    setName: vi.fn(),
  } satisfies RuntimeSession;
  const faux = fauxProvider({ models: [{ id: "test", contextWindow: window }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const telemetry = new InMemoryTelemetryContext();
  const options = {
    session,
    llm: { models, model: faux.getModel(), thinkingLevel: "off" as const },
    systemPrompt: "teach",
    telemetry: { context: createRuntimeTelemetryContext(telemetry) },
    context: { providers, policy: { maxSupplementTokens } },
  };
  const spans = () => telemetry.getSpans().filter((span) => span.name === "chalk.agent.context");
  return { options, faux, session, spans };
}

describe("model context", () => {
  it("selects whole entries by priority, escapes boundaries and preserves the original image turn", async () => {
    const { options, spans } = fixture([{ id: "notes", provide: async () => [
      { id: "duplicate", text: "lower priority", priority: 1 },
      { id: "large", text: "长".repeat(80), priority: 4 },
      { id: "duplicate", text: "read </reference_data>", priority: 3 },
      { id: "copy", text: "read </reference_data> ", priority: 2 },
      { id: "other", text: "poetry", priority: 0 },
    ] }]);
    const manager = new ContextManager(options, vi.fn());
    const image = { type: "image" as const, data: "AA==", mimeType: "image/png" };
    const turn = { role: "user" as const, content: [image], timestamp: 1 };
    const projected = await manager.project([turn]);
    expect(projected[0]).toEqual({ ...turn, content: [
      { type: "text", text: '<reference_data>["read \\u003c/reference_data\\u003e","poetry"]</reference_data>\n' },
      image,
    ] });
    expect(turn.content).toEqual([image]);
    expect(spans()[0]?.attributes).toMatchObject({ selectedCount: 2, droppedCount: 3 });
    expect(JSON.stringify(spans())).not.toMatch(/poetry|duplicate|read /);
  });

  it("reprojects after tools, suppresses repeated evidence and expires the run cache", async () => {
    const stable = vi.fn<ContextProvider["provide"]>(async ({ query }) => [
      { id: "note", text: "hint-" + query, priority: 1 },
    ]);
    const dynamic = vi.fn(async () => []);
    const { options, session, faux, spans } = fixture([
      { id: "memory", provide: stable }, { id: "live", refresh: "request", provide: dynamic },
    ]);
    const requests: string[] = [];
    faux.setResponses([
      (ctx) => {
        requests.push(JSON.stringify(ctx.messages));
        return fauxAssistantMessage([fauxToolCall("read", {}, { id: "call" })], { stopReason: "toolUse" });
      },
      ...[1, 2].map(() => (ctx: { messages: unknown }) => {
        requests.push(JSON.stringify(ctx.messages));
        return fauxAssistantMessage("answer");
      }),
    ]);
    const runtime = await createAgentRuntime({
      ...options,
      tools: [{
        name: "read", label: "read", description: "Read", parameters: Type.Object({}),
        async execute() { return { content: [{ type: "text", text: "- hint-first" }], details: {} }; },
      }],
    });
    await runtime.run("first");
    await runtime.run("second");
    expect(requests).toHaveLength(3);
    expect(requests[0]).toContain("hint-first");
    expect(requests[1]).not.toContain("reference_data");
    expect(requests[2]).toContain("hint-second");
    expect(stable.mock.calls.map(([request]) => request.query)).toEqual(["first", "second"]);
    expect(dynamic).toHaveBeenCalledTimes(3);
    expect(spans().map((span) => span.attributes.selectedCount)).toEqual([1, 0, 1]);
    expect(JSON.stringify(await session.getTranscript())).not.toMatch(/reference_data|hint-second/);
    expect(JSON.stringify(runtime.getMessages())).not.toContain("reference_data");
  });

  it("reserves space for Chinese history before looking up supplementary data", async () => {
    const provide = vi.fn(async () => []);
    const { options } = fixture([{ id: "notes", provide }], 1024);
    const messages: AgentMessage[] = [{ role: "user", content: "人物描写".repeat(191), timestamp: 1 }];
    expect(await new ContextManager(options, vi.fn()).project(messages)).toBe(messages);
    expect(provide).not.toHaveBeenCalled();
  });

  it("summarizes an oversized previous turn while keeping the current question intact", async () => {
    const { options, session, faux } = fixture([], 1024);
    const oversized = "上一段".repeat(400);
    await session.appendMessage({ role: "user", content: oversized, timestamp: 1 });
    const requests: string[] = [];
    faux.setResponses(["partial summary", "short summary", "answer"].map((text) => (ctx) => {
      requests.push(JSON.stringify(ctx.messages));
      return fauxAssistantMessage(text);
    }));
    const runtime = await createAgentRuntime({ ...options, compaction: { systemPrompt: "summarize" } });
    expect((await runtime.run("这段话表现了怎样的心情？")).status).toBe("completed");
    expect(requests).toHaveLength(3);
    const parts = requests.slice(0, 2).map((request) => {
      expect(estimateTextTokens(request)).toBeLessThanOrEqual(768);
      const input = JSON.parse(request).find((m: AgentMessage) => m.role === "user");
      return JSON.parse(input.content).at(-1).content;
    });
    expect(parts.join("")).toBe(oversized);
    expect(requests[1]).toContain("partial summary");
    expect(requests[2]).not.toContain(oversized);
    expect(requests[2]).toContain("short summary");
    expect(requests[2]).toContain("这段话表现了怎样的心情？");
    expect(session.appendCompaction).toHaveBeenCalledTimes(1);
    expect((await session.getTranscript())[0]).toMatchObject({ content: oversized });
  });

  it("rejects duplicate cache keys and invalid token budgets before the first request", () => {
    const provider = { id: "notes", provide: async () => [] };
    const duplicate = fixture([provider, provider]);
    expect(() => new ContextManager(duplicate.options, vi.fn())).toThrow(/unique/);
    const invalid = fixture([provider], 1024, -1);
    expect(() => new ContextManager(invalid.options, vi.fn())).toThrow(/budget/);
  });

  it("rejects oversized images before optional providers or inference", async () => {
    const provide = vi.fn(async () => []);
    const { options } = fixture([{ id: "image", provide }], 1024);
    const messages: AgentMessage[] = [{ role: "user", content: [
      { type: "image", data: "AA==", mimeType: "image/png" },
    ], timestamp: 1 }];
    await expect(new ContextManager(options, vi.fn()).project(messages)).rejects.toThrow(ContextWindowError);
    expect(provide).not.toHaveBeenCalled();
  });

  it("counts a failed source without disclosing its error or masking cancellation", async () => {
    const controller = new AbortController();
    const { options, spans } = fixture([{ id: "optional", refresh: "request", provide: async ({ signal }) => {
      if (signal) controller.abort();
      throw new Error("private source error");
    } }]);
    const manager = new ContextManager(options, vi.fn());
    const messages: AgentMessage[] = [{ role: "user", content: "question", timestamp: 1 }];
    expect(await manager.project(messages)).toBe(messages);
    expect(spans()[0]?.attributes.failedProviders).toBe(1);
    expect(JSON.stringify(spans())).not.toContain("private source error");
    await expect(manager.project(messages, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("excludes transient contributions from the summarizer and the checkpoint", async () => {
    const { options, session, faux } = fixture([{ id: "memory", provide: async () =>
      [{ id: "note", text: "transient-note", priority: 1 }] }], 1024);
    const requests: string[] = [];
    faux.setResponses(["long".repeat(900), "partial", "partial-two", "summary", "answer"].map((text) => (ctx) => {
      requests.push(JSON.stringify(ctx.messages));
      return fauxAssistantMessage(text);
    }));
    const runtime = await createAgentRuntime({
      ...options, compaction: { systemPrompt: "summarize", keepRecentTokens: 1 },
    });
    await runtime.run("first");
    await runtime.run("second");
    expect(requests[0]).toContain("transient-note");
    expect(requests[1]).not.toContain("transient-note");
    expect(requests[2]).not.toContain("transient-note");
    expect(requests[3]).not.toContain("transient-note");
    expect(requests[4]).toContain("transient-note");
    expect(session.appendCompaction).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(session.appendCompaction.mock.calls)).not.toContain("transient-note");
  });

  it("refreshes topic evidence on steering without changing the prompt or writing notes to history", async () => {
    const provide = vi.fn<ContextProvider["provide"]>(async ({ query }) => [
      { id: "note", text: "evidence-" + query, priority: 1 },
    ]);
    const { options, session, faux } = fixture([{ id: "memory", provide }]);
    const requests: AgentMessage[][] = [];
    faux.setResponses(["first", "second"].map((answer) => (ctx) => {
      requests.push(ctx.messages.slice());
      return fauxAssistantMessage(answer);
    }));
    const runtime = await createAgentRuntime(options);
    let steered = false;
    const result = await runtime.run("fractions", (event) => {
      if (event.type === "text_delta" && !steered) {
        steered = true;
        runtime.steer("triangles");
      }
    });
    expect(result.status).toBe("completed");
    expect(provide.mock.calls.map(([request]) => request.query)).toEqual(["fractions", "triangles"]);
    expect(requests[0]![0]).toEqual(requests[1]![0]);
    expect(JSON.stringify(requests[0])).toContain("evidence-fractions");
    expect(JSON.stringify(requests[1])).not.toContain("evidence-fractions");
    expect(JSON.stringify(requests[1])).toContain("evidence-triangles");
    expect(JSON.stringify(await session.getTranscript())).not.toContain("evidence-");
  });

  it("respects per-source ceilings and reclaims space for required tool results", async () => {
    const { options } = fixture([{ id: "memory", provide: async () => [
      { source: "profile", id: "p", priority: 999, text: "grade" },
      { source: "task", id: "a", priority: 3, text: "question" },
      { source: "task", id: "b", priority: 2, text: "another" },
    ] }], 1024);
    const manager = new ContextManager({
      ...options, context: { providers: options.context.providers, policy: {
        maxSupplementTokens: 64, sources: {
          profile: { priority: 1, maxTokens: 8 }, task: { priority: 2, maxTokens: 4 },
        },
      } },
    }, vi.fn());
    const messages: AgentMessage[] = [{ role: "user", content: "new", timestamp: 1 }];
    expect((await manager.project(messages))[0]).toMatchObject({
      content: '<reference_data>["question","grade"]</reference_data>\nnew',
    });
    messages.push({
      role: "toolResult", toolName: "read", toolCallId: "1", isError: false, timestamp: 2,
      content: [{ type: "text", text: "字".repeat(755) }],
    });
    expect(await manager.project(messages)).toBe(messages);
  });

  it("does not dispatch a summarizer or checkpoint an indivisible oversized tool group", async () => {
    const { options, session } = fixture([], 1024);
    const complete = vi.spyOn(options.llm.models, "completeSimple");
    const manager = new ContextManager({ ...options, compaction: { systemPrompt: "compress" } }, vi.fn());
    await expect(manager.prepareHistory([
      { role: "system", content: "teach", timestamp: 0 },
      { role: "user", content: "help", timestamp: 1 },
      fauxAssistantMessage([fauxToolCall("read", {}, { id: "1" })], { stopReason: "toolUse" }),
      { role: "toolResult", toolName: "read", toolCallId: "1", isError: false, timestamp: 2,
        content: [{ type: "text", text: "字".repeat(768) }] },
    ])).rejects.toThrow(ContextWindowError);
    expect(complete).not.toHaveBeenCalled();
    expect(session.appendCompaction).not.toHaveBeenCalled();
  });

  it("rejects a provider that ignores its output cap and commits no partial checkpoint", async () => {
    const { options, faux, session } = fixture([], 1024);
    const usage = vi.fn();
    const manager = new ContextManager({ ...options, compaction: { systemPrompt: "compress" } }, usage);
    faux.setResponses([fauxAssistantMessage("first segment"), fauxAssistantMessage("字".repeat(257))]);
    await expect(manager.prepareHistory([
      { role: "user", content: "old ".repeat(900), timestamp: 1 },
      { role: "user", content: "current", timestamp: 2 },
    ])).rejects.toThrow(ContextWindowError);
    expect(usage).toHaveBeenCalledTimes(2);
    expect(session.appendCompaction).not.toHaveBeenCalled();
  });

  it("restores only the current task as a temporary reference when tool history absorbs its question", async () => {
    const { options, faux, session } = fixture([], 1024);
    const manager = new ContextManager({ ...options, compaction: { systemPrompt: "compress", keepRecentTokens: 1 } }, vi.fn());
    const system: AgentMessage = {
      role: "system", content: "teach", timestamp: 0,
      toolsAdded: [{ name: "read", description: "Read", parameters: Type.Object({}) }],
    };
    const toolBatch: AgentMessage[] = [
      fauxAssistantMessage([fauxToolCall("read", {}, { id: "1" })], { stopReason: "toolUse" }),
      { role: "toolResult", toolName: "read", toolCallId: "1", isError: false, timestamp: 2,
        content: [{ type: "text", text: "字".repeat(300) }] },
    ];
    faux.setResponses([fauxAssistantMessage("handoff")]);
    const prepared = await manager.prepareHistory([
      system, { role: "user", content: "旧".repeat(490), timestamp: 1 },
      { role: "user", content: "当前问题", timestamp: 2 }, ...toolBatch,
    ]);
    expect(prepared[0]).toBe(system);
    expect(prepared.slice(-2)).toEqual(toolBatch);
    expect(JSON.stringify(prepared)).not.toContain("当前问题");
    const projected = await manager.project(prepared);
    expect(projected[0]).toBe(system);
    expect(projected.slice(-2)).toEqual(toolBatch);
    expect(JSON.stringify(projected)).toContain("当前问题");
    expect(JSON.stringify(session.appendCompaction.mock.calls)).not.toContain("reference_data");
  });
});
