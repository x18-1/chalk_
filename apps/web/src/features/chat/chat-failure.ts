import { ApiRequestError } from "../../api/client";

type FailureKind = "provider" | "tool" | "mcp" | "approval" | "network";
export type ChatFailure = {
  kind: FailureKind;
  title: string;
  detail: string;
  action: "retry" | "settings" | "reload" | "none";
};

export const interruptedFailure: ChatFailure = {
  kind: "tool",
  title: "操作结果未知，请先核对",
  detail: "回答意外中断。请先确认之前的操作是否已完成，避免重复执行。",
  action: "none",
};

export function classifyFailure(error: unknown, fallback: FailureKind = "network"): ChatFailure {
  const structured = error && typeof error === "object" ? error as Record<string, unknown> : null;
  const message = error instanceof Error
    ? error.message
    : typeof structured?.error === "string" ? structured.error : String(error || "未知错误");
  const code = error instanceof ApiRequestError
    ? error.code ?? ""
    : typeof structured?.code === "string" ? structured.code : "";
  if (code === "RUN_INTERRUPTED") return interruptedFailure;
  // The API returns stable, student-facing descriptions for these outcomes.
  // Only transient model errors may offer a new attempt.
  switch (code) {
    case "run_timeout":
    case "max_turns":
    case "repeated_tool_call":
      return { kind: "tool", title: "本轮已停止", detail: message, action: "none" };
    case "context_overflow":
      return { kind: "provider", title: "材料超出模型容量", detail: message, action: "none" };
    case "output_truncated":
      return { kind: "provider", title: "回答已截断", detail: message, action: "none" };
    case "model_auth":
      return { kind: "provider", title: "请检查模型设置", detail: message, action: "settings" };
    case "model_rate_limit":
    case "model_timeout":
    case "model_unavailable":
    case "model_error":
      return { kind: "provider", title: "模型服务未完成回答", detail: message, action: structured?.retryable === true ? "retry" : "none" };
  }
  const haystack = `${code} ${message}`.toLowerCase();
  const structuredCategory = typeof structured?.category === "string"
    && ["provider", "tool", "mcp", "approval", "network"].includes(structured.category)
    ? structured.category as FailureKind
    : undefined;
  const kind: FailureKind = structuredCategory ?? (haystack.includes("mcp")
    ? "mcp"
    : haystack.includes("approval") || haystack.includes("approve")
      ? "approval"
      : haystack.includes("tool")
        ? "tool"
        : haystack.includes("provider") || haystack.includes("model") || haystack.includes("credential") || haystack.includes("api key")
          ? "provider"
          : fallback);
  const copy: Record<FailureKind, Omit<ChatFailure, "kind">> = {
    provider: { title: "模型服务未完成回答", detail: `${message}。检查模型凭据或切换模型后再试。`, action: "settings" },
    tool: { title: "这一步暂时没有完成", detail: "可以稍后重试，或换一种方式描述你的问题。", action: "retry" },
    mcp: { title: "这一步暂时没有完成", detail: "相关服务没有及时响应，可以稍后重试。", action: "retry" },
    approval: { title: "工具审批没有生效", detail: `${message}。审批可能已超时或被处理，请重新发起这一步。`, action: "retry" },
    network: { title: "连接已中断", detail: `${message}。确认网络恢复后重新发送。`, action: "retry" },
  };
  if (structured?.retryable === false && copy[kind].action === "retry") {
    return { kind, title: copy[kind].title, detail: message, action: "none" };
  }
  return { kind, ...copy[kind] };
}
