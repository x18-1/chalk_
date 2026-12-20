import { Type } from "typebox";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { describe, expect, it, vi } from "vitest";

import {
  ToolRegistry,
  ToolExecutionError,
  ToolErrorChannel,
  type RuntimeTool,
} from "../../src/tools/tool-registry";
import { createRuntimeTelemetryContext } from "../../src/telemetry/telemetry";

const parameters = Type.Object({ value: Type.String() });

function createTool(requiresApproval: RuntimeTool<typeof parameters>["requiresApproval"] = true) {
  return {
    name: "test_tool",
    label: "Test tool",
    description: "A test tool",
    parameters,
    source: "chalk",
    effects: ["write" as const],
    approvalPolicy: "required" as const,
    defaultEnabled: true,
    requiresApproval,
    async execute(args) {
      return {
        content: [{ type: "text" as const, text: args.value }],
        details: { value: args.value },
      };
    },
  } satisfies RuntimeTool<typeof parameters>;
}

describe("ToolRegistry", () => {
  it("defaults unspecified tool execution to sequential", () => {
    const [tool] = new ToolRegistry([createTool(false)]).createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
    });

    expect(tool?.executionMode).toBe("sequential");
  });

  it("uses one manifest for settings summaries and Pi tool injection", () => {
    const registry = new ToolRegistry([
      createTool(false),
      {
        ...createTool(false),
        name: "disabled_tool",
        defaultEnabled: false,
      },
    ]);

    const allInjected = registry.createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
    });
    const enabledInjected = registry.createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      enabledToolNames: new Set(["test_tool"]),
    });

    expect(new Set(allInjected.map((tool) => tool.name))).toEqual(new Set(["test_tool"]));
    expect(enabledInjected.map((tool) => tool.name)).toEqual(["test_tool"]);
  });

  it("fails closed and emits a pending update before approval", async () => {
    const request = vi.fn(async (_request, _signal, onPending) => {
      onPending?.();
      return { approved: true };
    });
    const update = vi.fn();
    const telemetry = new InMemoryTelemetryContext();
    const [tool] = new ToolRegistry([createTool()]).createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      approval: { request },
      telemetry: createRuntimeTelemetryContext(telemetry),
    });

    const result = await tool!.execute(
      "call-1",
      { value: "ok" },
      undefined,
      update,
    );

    expect(request).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ type: "approval_pending" }),
      }),
    );
    expect(result.content[0]).toMatchObject({ type: "text", text: "ok" });
    const spans = telemetry.getSpans();
    const toolSpan = spans.find((span) => span.name === "chalk.agent.tool_call");
    expect(spans.find((span) => span.name === "chalk.agent.approval")).toEqual(
      expect.objectContaining({ parentId: toolSpan?.id }),
    );
    expect(toolSpan?.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "approval_pending" }),
      expect.objectContaining({ name: "approval_decided", attributes: expect.objectContaining({ approved: true }) }),
    ]));
  });

  it("applies explicit approval modes and enabled tool names", async () => {
    const request = vi.fn(async () => ({ approved: true }));
    const registry = new ToolRegistry([createTool(false)]);
    expect(
      registry.createAgentTools({
        context: { ownerId: "student-1", sessionId: "session-1" },
        enabledToolNames: new Set(),
      }),
    ).toHaveLength(0);

    const [tool] = registry.createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      approval: { request },
      approvalModes: new Map([["test_tool", "always"]]),
    });
    await tool!.execute("call-1", { value: "ok" });
    expect(request).toHaveBeenCalledOnce();
  });

  it("does not let a never override bypass the tool approval floor", async () => {
    const request = vi.fn(async () => ({ approved: true }));
    const execute = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "changed" }],
      details: {},
    }));
    const registry = new ToolRegistry([{
      ...createTool(),
      execute,
    }]);
    const [tool] = registry.createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      approval: { request },
      approvalModes: new Map([["test_tool", "never"]]),
    });

    await tool!.execute("call-floor", { value: "ok" });

    expect(request).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
  });

  it("records a single approved intent across adapter recreation and concurrent retries", async () => {
    const manifest = createTool();
    const execute = vi.spyOn(manifest, "execute");
    const registry = new ToolRegistry([manifest]);
    const request = vi.fn(async () => ({ approved: true }));
    const begin = vi.fn(async () => undefined);
    const finish = vi.fn(async () => undefined);
    const invoke = () => registry.createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      approval: { request },
      executionStore: { begin, finish },
    })[0]!.execute("call-1", { value: "private input" });
    await Promise.all([invoke(), invoke()]);
    expect(request).toHaveBeenCalledBefore(begin);
    expect(begin).toHaveBeenCalledExactlyOnceWith({ toolCallId: "call-1", toolName: "test_tool" });
    expect(begin).toHaveBeenCalledBefore(execute);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledBefore(finish);
    expect(finish).toHaveBeenCalledExactlyOnceWith({ toolCallId: "call-1", status: "completed" });
  });

  it("does not dispatch or overwrite a previous worker's intent if begin fails", async () => {
    const manifest = createTool();
    const execute = vi.spyOn(manifest, "execute");
    const finish = vi.fn();
    const [tool] = new ToolRegistry([manifest]).createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      approval: { request: async () => ({ approved: true }) },
      executionStore: {
        begin: async () => { throw new Error("duplicate intent"); },
        finish,
      },
    });
    await expect(tool!.execute("call-1", { value: "ok" })).rejects.toMatchObject({ code: "execution_failed" });
    expect(execute).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
  });

  it("never records an unapproved call", async () => {
    const begin = vi.fn();
    const [tool] = new ToolRegistry([createTool()]).createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      approval: { request: async () => ({ approved: false }) },
      executionStore: { begin, finish: vi.fn() },
    });
    await expect(tool!.execute("call-1", { value: "ok" })).rejects.toMatchObject({ code: "approval_rejected" });
    expect(begin).not.toHaveBeenCalled();
  });

  it("honors cancellation during durable intent creation", async () => {
    const controller = new AbortController();
    const manifest = createTool();
    const execute = vi.spyOn(manifest, "execute");
    const finish = vi.fn();
    const [tool] = new ToolRegistry([manifest]).createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      approval: { request: async () => ({ approved: true }) },
      executionStore: { begin: async () => controller.abort(), finish },
    });
    await expect(tool!.execute("call-1", { value: "ok" }, controller.signal))
      .rejects.toMatchObject({ code: "cancelled" });
    expect(execute).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledExactlyOnceWith({ toolCallId: "call-1", status: "unknown" });
  });

  it.each([
    ["network", "unknown"],
    ["read", "failed"],
  ] as const)("marks a thrown %s operation as %s", async (effect, status) => {
    const finish = vi.fn();
    const [tool] = new ToolRegistry([{
      ...createTool(),
      effects: [effect],
      async execute() { throw new Error("operation failed"); },
    }]).createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      approval: { request: async () => ({ approved: true }) },
      executionStore: { begin: vi.fn(), finish },
    });
    await expect(tool!.execute("call-1", { value: "ok" })).rejects.toMatchObject({ code: "execution_failed" });
    expect(finish).toHaveBeenCalledExactlyOnceWith({ toolCallId: "call-1", status });
  });

  it("times out a tool and aborts its implementation", async () => {
    const finish = vi.fn();
    const aborted = vi.fn();
    const registry = new ToolRegistry([{
      ...createTool(false),
      effects: ["read" as const],
      approvalPolicy: "none" as const,
      limits: { timeoutMs: 10 },
      async execute(_args, _context, signal) {
        await new Promise<void>((resolve) => {
          signal?.addEventListener("abort", () => {
            aborted();
            resolve();
          }, { once: true });
        });
        throw new Error("implementation observed abort");
      },
    }]);
    const [tool] = registry.createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      executionStore: { begin: vi.fn(), finish },
    });

    await expect(tool!.execute("call-timeout", { value: "ok" }))
      .rejects.toMatchObject({ code: "timed_out" });
    expect(aborted).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledExactlyOnceWith({ toolCallId: "call-timeout", status: "unknown" });
  });

  it("caps text content and marks the result as truncated", async () => {
    const registry = new ToolRegistry([{
      ...createTool(false),
      effects: ["read" as const],
      approvalPolicy: "none" as const,
      limits: { maxResultCharacters: 12 },
      async execute() {
        return {
          content: [{ type: "text" as const, text: "0123456789ABCDEFGHIJ" }],
          details: {},
        };
      },
    }]);
    const [tool] = registry.createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
    });

    const result = await tool!.execute("call-result", { value: "ok" });

    expect(result.content[0]).toMatchObject({ type: "text" });
    expect((result.content[0] as { text: string }).text.length).toBeLessThanOrEqual(12);
    expect(result.details).toMatchObject({
      resultTruncated: { originalCharacters: 20, maxCharacters: 12 },
    });
  });

  it("pages a truncated text result without rerunning its tool or sharing the cursor", async () => {
    const text = "材料".repeat(8_000) + "完";
    const execute = vi.fn(async () => ({ content: [{ type: "text" as const, text }], details: {} }));
    const registry = new ToolRegistry([{
      ...createTool(false), effects: ["read"], approvalPolicy: "none", limits: { maxResultCharacters: 256 }, execute,
    }]);
    registry.enableResultPaging();
    const context = { ownerId: "a", sessionId: "s" };
    const [tool, reader] = registry.createAgentTools({ context });
    const result = await tool!.execute("fetch", { value: "ok" });
    const cursor = (result.details as { nextCursor: string }).nextCursor;
    expect(cursor).toBeTruthy();
    const first = (result.content[0] as { text: string }).text;
    expect(first).toContain(cursor);
    expect(first.length).toBeLessThanOrEqual(256);
    const other = registry.createAgentTools({ context: { ...context, ownerId: "b" } });
    await expect(other[1]!.execute("other", { cursor })).rejects.toMatchObject({ code: "read_cursor_expired" });
    const second = await reader!.execute("second", { cursor });
    const next = (second.details as { nextCursor: string }).nextCursor;
    const last = await reader!.execute("last", { cursor: next });
    const body = (part: unknown) => (part as { text: string }).text.split("\n[read_tool_result")[0]!;
    expect(body(result.content[0]) + body(second.content[0]) + body(last.content[0])).toBe(text);
    expect(execute).toHaveBeenCalledOnce();
    await expect(other[1]!.execute("second", { cursor })).rejects.toMatchObject({ code: "read_cursor_expired" });
    const repeated = await tool!.execute("repeat", { value: "ok" });
    expect(repeated.content).toEqual(result.content);
    const [disabled] = registry.createAgentTools({ context, enabledToolNames: new Set(["test_tool"]) });
    const plain = await disabled!.execute("plain", { value: "ok" });
    expect(plain.details).not.toHaveProperty("nextCursor");
  });

  it("rejects malformed tool definitions at registration", () => {
    expect(() => new ToolRegistry([{
      ...createTool(false),
      name: "bad name",
    }])).toThrow(/name/i);
  });

  it("classifies approval rejection without relying on message matching", async () => {
    const registry = new ToolRegistry([createTool()]);
    const [tool] = registry.createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      approval: { request: async () => ({ approved: false, reason: "no" }) },
    });

    await expect(tool!.execute("call-reject", { value: "ok" }))
      .rejects.toBeInstanceOf(ToolExecutionError);
    await expect(tool!.execute("call-reject-2", { value: "ok" }))
      .rejects.toMatchObject({ code: "approval_rejected" });
  });

  it("publishes a structured error observation for Pi's plain error result", async () => {
    const channel = new ToolErrorChannel();
    const registry = new ToolRegistry([{
      ...createTool(false),
      effects: ["read" as const],
      approvalPolicy: "none" as const,
      async execute() {
        throw new Error("provider wording may change");
      },
    }]);
    const [tool] = registry.createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
      errorChannel: channel,
    });

    await expect(tool!.execute("call-error", { value: "ok" })).rejects.toMatchObject({ code: "execution_failed" });
    expect(channel.consume("call-error")).toEqual({
      toolCallId: "call-error",
      toolName: "test_tool",
      code: "execution_failed",
    });
  });

  it("validates arguments at the runtime wrapper boundary", async () => {
    const execute = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "should not run" }],
      details: undefined,
    }));
    const registry = new ToolRegistry([{
      ...createTool(false),
      effects: ["read" as const],
      approvalPolicy: "none" as const,
      execute,
    }]);
    const [tool] = registry.createAgentTools({
      context: { ownerId: "student-1", sessionId: "session-1" },
    });

    await expect(tool!.execute("call-invalid", { value: 42 } as never))
      .rejects.toMatchObject({ code: "invalid_arguments" });
    expect(execute).not.toHaveBeenCalled();
  });
});
