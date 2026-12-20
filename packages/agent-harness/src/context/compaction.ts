import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Model, Models, Usage } from "@earendil-works/pi-ai";
import { NOOP_TELEMETRY_CONTEXT } from "@earendil-works/pi-telemetry";
import type { RuntimeSession } from "../session/session-repository";
import type { RuntimeTelemetryOptions } from "../telemetry/telemetry";
import { ContextWindowError, contextBudget, contextTokens, estimateTextTokens, estimateTokens } from "./budget";

export type CompactionSettings = {
  enabled?: boolean;
  systemPrompt: string;
  reserveTokens?: number;
  keepRecentTokens?: number;
};

export type HistoryOptions = {
  llm: { models: Models; model: Model<Api> };
  session: RuntimeSession;
  telemetry?: RuntimeTelemetryOptions;
  compaction?: CompactionSettings;
};

// Never send reasoning, executable declarations, image bytes, or private UI details.
function summaryRecord(message: AgentMessage) {
  if (message.role === "compactionSummary") return { role: "previousSummary", content: message.summary };
  const content = typeof message.content === "string" ? message.content
    : message.content.filter((block) => block.type !== "thinking").map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "toolCall") return JSON.stringify({ tool: block.name, id: block.id });
      return "[image]";
    }).join("\n");
  return {
    role: message.role,
    ...(message.role === "toolResult" ? { tool: message.toolName, id: message.toolCallId, isError: message.isError } : {}),
    content,
  };
}

// Pack whole records when possible. Split an oversized record only in the
// summarizer's private input, on a Unicode code point boundary. Measure the
// encoded JSON (including a rolling summary), not the unescaped source text.
function nextChunk(records: ReturnType<typeof summaryRecord>[], previousSummary: string, limit: number) {
  const items: string[] = [];
  if (previousSummary) items.push(JSON.stringify({ previousSummary }));
  let remaining = limit - estimateTextTokens("[]") - (items.length ? estimateTextTokens(items[0]!) : 0);
  let consumed = 0;
  while (records.length) {
    const record = records[records.length - 1]!;
    const available = remaining - (items.length ? 1 : 0);
    const whole = record.content.length <= available * 4 ? JSON.stringify(record) : "";
    if (whole && estimateTextTokens(whole) <= available) {
      remaining = available - estimateTextTokens(whole);
      items.push(whole);
      records.pop();
      consumed++;
      continue;
    }
    if (consumed) break;
    const chars = Array.from(record.content.slice(0, Math.max(0, available * 4)));
    // Keep a trailing high surrogate for the next chunk.
    if (/[\uD800-\uDBFF]$/.test(chars.at(-1) ?? "")) chars.pop();
    const encode = (count: number) => JSON.stringify({ ...record, content: chars.slice(0, count).join("") });
    let lo = 0;
    let hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (estimateTextTokens(encode(mid)) <= available) lo = mid;
      else hi = mid - 1;
    }
    if (!lo) throw new ContextWindowError("No room for the next summary segment");
    items.push(encode(lo));
    record.content = record.content.slice(chars.slice(0, lo).join("").length);
    break;
  }
  return "[" + items.join(",") + "]";
}

function batchStart(messages: AgentMessage[], end: number) {
  let start = end - 1;
  while (start > 0 && messages[start]!.role === "toolResult") start--;
  return start;
}

export async function compactContext(
  messages: AgentMessage[],
  options: HistoryOptions,
  recordUsage: (usage: Usage) => void,
  signal?: AbortSignal,
): Promise<AgentMessage[]> {
  const settings = options.compaction;
  const { models, model } = options.llm;
  const budget = contextBudget(model.contextWindow, settings?.reserveTokens);
  const tokensBefore = contextTokens(messages);
  if (tokensBefore <= budget.inputTokens) return messages;
  if (!settings?.systemPrompt || settings.enabled === false) {
    throw new ContextWindowError("The input exceeds this model's context window");
  }

  // The host assembles a stable system prefix. Preserve every declaration
  // verbatim. Refuse to summarize an interleaved tool-set change as user text.
  const start = messages.findIndex((message) => message.role !== "system");
  if (start < 0 || messages.slice(start).some((message) => message.role === "system")) {
    throw new ContextWindowError("System and tool declarations cannot be compacted");
  }
  const system = messages.slice(0, start);
  const summaryHeader = estimateTokens({ role: "compactionSummary", summary: "", tokensBefore, timestamp: 0 });
  const available = budget.inputTokens - contextTokens(system) - summaryHeader;
  let cut = batchStart(messages, messages.length);
  let kept = messages.slice(cut).reduce((total, m) => total + estimateTokens(m), 0);
  if (cut <= start || kept >= available) {
    throw new ContextWindowError("The latest message or tool batch does not fit alongside system instructions");
  }

  const maxTokens = Math.min(4_096, model.maxTokens, budget.reserveTokens, available - kept);
  const target = settings.keepRecentTokens ?? budget.keepRecentTokens;
  const firstRecord = messages[start]?.role === "compactionSummary" ? start + 1 : start;
  while (cut > firstRecord && kept < target) {
    const candidate = batchStart(messages, cut);
    if (candidate <= firstRecord) break;
    const cost = messages.slice(candidate, cut).reduce((total, m) => total + estimateTokens(m), 0);
    if (kept + cost + maxTokens > available) break;
    cut = candidate;
    kept += cost;
  }

  const prefix = messages.slice(start, cut);
  const retainedTail = messages.slice(cut);
  const telemetry = options.telemetry?.context ?? NOOP_TELEMETRY_CONTEXT;
  return telemetry.startSpan({
    name: "chalk.agent.compaction",
    attributes: { sessionId: options.session.descriptor.id, modelId: model.id },
  }, async (span) => {
    const started = Date.now();
    span.setAttributes({ tokensBefore, tokensRetained: kept, messagesSummarized: prefix.length });
    try {
      const records = prefix.map(summaryRecord).reverse();
      const limit = model.contextWindow - maxTokens - estimateTextTokens(settings.systemPrompt) - 64;
      let summary = "";
      let segments = 0;
      while (records.length) {
        signal?.throwIfAborted();
        if (++segments > 32) throw new ContextWindowError("Too many summary segments for this model");
        const content = nextChunk(records, summary, limit);
        if (estimateTextTokens(content) > limit) throw new ContextWindowError("Summary input exceeds the model window");
        const answer = await models.completeSimple(model, {
          systemPrompt: settings.systemPrompt,
          messages: [{ role: "user", content, timestamp: Date.now() }],
        }, { telemetry: span, signal, maxTokens, maxRetries: 1, timeoutMs: 30_000, cacheRetention: "none" });
        recordUsage(answer.usage);
        signal?.throwIfAborted();
        summary = answer.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("").trim();
        if (answer.stopReason !== "stop" || !summary || answer.content.some((block) => block.type === "toolCall")) {
          throw new Error("Context compaction did not produce a complete summary");
        }
        if (estimateTextTokens(summary) > maxTokens) throw new ContextWindowError("Summary exceeds its output budget");
      }

      const projected: AgentMessage[] = [
        ...system, { role: "compactionSummary", timestamp: Date.now(), tokensBefore, summary }, ...retainedTail,
      ];
      if (contextTokens(projected) > budget.inputTokens) throw new ContextWindowError("Compacted history exceeds the model window");
      signal?.throwIfAborted();
      await options.session.appendCompaction({ summary, retainedTail, tokensBefore });
      span.setAttributes({ status: "completed" });
      return projected;
    } catch (error) {
      span.setAttributes({ status: "failed", errorCategory: signal?.aborted ? "aborted" : "summary_failed" });
      span.setStatus({ status: "error" });
      throw error;
    } finally {
      span.setAttributes({ durationMs: Date.now() - started });
    }
  });
}
