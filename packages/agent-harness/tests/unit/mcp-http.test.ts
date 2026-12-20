import { STATELESS_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { afterEach, describe, expect, it, vi } from "vitest";

import { McpManager } from "../../src/mcp/mcp-manager";
import { ToolRegistry } from "../../src/tools/tool-registry";

const context = { ownerId: "student", sessionId: "session" };
const definition = { name: "sum", inputSchema: { type: "object", properties: { value: { type: "number" } } } };

function httpFixture(options: {
  version?: string;
  page?: (index: number, cursor?: string) => unknown;
  call?: (init: RequestInit) => Response | Promise<Response>;
} = {}) {
  const telemetry = new InMemoryTelemetryContext();
  const methods: string[] = [];
  let pages = 0;
  // Only replace the final network boundary, leaving Pi's Streamable HTTP and
  // Chalk's outbound URL and redirect policy in the path.
  vi.stubGlobal("fetch", vi.fn(async (_url: URL, init: RequestInit) => {
    expect(init.redirect).toBe("manual");
    expect(new Headers(init.headers).get("X-Fixture")).toBe("private-header");
    const { id, method, params } = JSON.parse(String(init.body));
    methods.push(method);
    const respond = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "initialize":
        return respond({
          protocolVersion: options.version ?? "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1" },
        });
      case "server/discover":
        return respond({ supportedVersions: [options.version], capabilities: { tools: {} } });
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        return respond(options.page?.(++pages, params?.cursor) ?? { tools: [definition] });
      case "tools/call":
        return options.call?.(init) ?? respond({
          content: [
            { type: "image", mimeType: "image/png", data: "YWJj" },
            { type: "text", text: "private-result" },
          ],
          structuredContent: { bytes: "x".repeat(32_001) },
        });
      default:
        throw new Error(`Unexpected method ${method}`);
    }
  }));
  const manager = new McpManager([{
    id: "fixture",
    name: "fixture",
    transport: "http",
    url: "https://8.8.8.8/mcp",
    headers: { "X-Fixture": "private-header" },
    enabled: true,
  }], { telemetry });
  const approval = vi.fn(async () => ({ approved: true }));
  const [proxy] = new ToolRegistry(manager.proxyTools()).createAgentTools({
    context,
    approval: { request: approval },
  });
  return { manager, telemetry, methods, approval, proxy: proxy! };
}

afterEach(() => vi.unstubAllGlobals());

describe("MCP Streamable HTTP", () => {
  it("discovers each page once, preserves schema and sends one approved call", async () => {
    const { manager, telemetry, methods, proxy, approval } = httpFixture({
      page: (_, cursor) => cursor === "next"
        ? { tools: [definition] }
        : { tools: [], nextCursor: "next" },
    });
    try {
      await proxy.execute("search", { action: "search" });
      const description = await proxy.execute("describe", { action: "describe", tool: "sum" });
      expect(JSON.stringify(description.content)).toContain("properties");
      expect(approval).not.toHaveBeenCalled();
      const result = await proxy.execute("call", {
        action: "call", tool: "sum", arguments: { value: 1, note: "private-input" },
      });
      expect(result.content).toEqual([
        { type: "text", text: "[MCP image omitted from the v1 result surface]" },
        { type: "text", text: "private-result" },
      ]);
      expect(result.details).toMatchObject({ structuredContent: { omitted: true, reason: "result_too_large" } });
      expect(approval).toHaveBeenCalledOnce();
      expect(methods).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/list", "tools/call"]);
    } finally {
      await manager.close();
    }
    const spans = telemetry.getSpans();
    expect(spans.map((span) => span.attributes.operation)).toEqual(["connect", "discover", "call", "disconnect"]);
    expect(spans[1]?.attributes).toMatchObject({ toolCount: 1, status: "completed" });
    expect(JSON.stringify(spans)).not.toContain("private-");
  });

  it.each([307, 401, 404, 503])("does not replay tools/call after HTTP %i", async (status) => {
    const { manager, methods, proxy } = httpFixture({
      call: () => new Response(null, { status, headers: { location: "/same-origin" } }),
    });
    try {
      await expect(proxy.execute("call", { action: "call", tool: "sum" })).rejects.toMatchObject({ code: "execution_failed" });
      expect(methods.filter((method) => method === "tools/call")).toHaveLength(1);
    } finally {
      await manager.close();
    }
  });

  it("stops a pending HTTP fetch after cancellation without replaying the request", async () => {
    const controller = new AbortController();
    const aborted = vi.fn();
    const { manager, methods, proxy } = httpFixture({
      call: ({ signal }) => new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          aborted();
          reject(new Error("aborted"));
        });
        controller.abort();
      }),
    });
    try {
      await expect(proxy.execute("call", { action: "call", tool: "sum" }, controller.signal))
        .rejects.toMatchObject({ code: "cancelled" });
      await vi.waitFor(() => expect(aborted).toHaveBeenCalledOnce());
      expect(methods.filter((method) => method === "tools/call")).toHaveLength(1);
    } finally {
      await manager.close();
    }
  });

  it("declines stateless revisions that may replay a call", async () => {
    const { manager, methods } = httpFixture({ version: STATELESS_PROTOCOL_VERSION });
    try {
      await expect(manager.connect("fixture")).rejects.toThrow(/Stateless MCP/);
      expect(methods).toEqual(["initialize", "server/discover"]);
    } finally {
      await manager.close();
    }
  });

  it.each([
    { name: "cursor loop", page: () => ({ tools: [], nextCursor: "repeat" }), limit: 2 },
    { name: "page count", page: (index: number) => ({ tools: [], nextCursor: String(index) }), limit: 10 },
    { name: "tool count", page: () => ({ tools: Array.from({ length: 201 }, () => definition) }), limit: 1 },
    { name: "schema size", page: () => ({
      tools: [{ name: "huge", inputSchema: { type: "object", description: "x".repeat(32_001) } }],
    }), limit: 1 },
  ])("stops discovery at its $name limit", async ({ page, limit }) => {
    const { manager, methods } = httpFixture({ page });
    try {
      await expect(manager.connect("fixture")).rejects.toThrow();
      expect(methods.filter((method) => method === "tools/list")).toHaveLength(limit);
      expect(manager.statuses()[0]).toMatchObject({ state: "error", toolCount: 0 });
    } finally {
      await manager.close();
    }
  });
});
