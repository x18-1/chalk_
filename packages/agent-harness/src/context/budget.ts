import type { AgentMessage } from "@earendil-works/pi-agent-core";

export class ContextWindowError extends Error {
  readonly code = "context_overflow";
  constructor(reason: string) {
    super(`context_overflow: ${reason}`);
    this.name = "ContextWindowError";
  }
}

// Use the same approximation for conversation history and supplemental data.
// Pi's four characters per token works best for English. Allow one token per
// non-ASCII code point so Chinese lessons do not crowd out the output reserve.
export function estimateTextTokens(text: string) {
  let units = 0;
  for (const character of text) units += character.charCodeAt(0) > 127 ? 4 : 1;
  return Math.ceil(units / 4);
}

// Adapted from pi-coding-agent v1.10.0, src/core/compaction/compaction.ts.
// Account for tool declarations and images, never count base64 as text.
export function estimateTokens(message: AgentMessage) {
  if (message.role === "compactionSummary") return 4 + estimateTextTokens(`<summary>\n${message.summary}\n</summary>`);
  let tokens = typeof message.content === "string" ? estimateTextTokens(message.content) : 0;
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      switch (block.type) {
        case "text": tokens += estimateTextTokens(block.text); break;
        case "image": tokens += 1_200; break;
        case "thinking": tokens += estimateTextTokens(block.thinking); break;
        case "toolCall": tokens += estimateTextTokens(block.id + block.name + JSON.stringify(block.arguments)); break;
      }
    }
  }
  if (message.role === "system" && message.sections) tokens += estimateTextTokens(JSON.stringify(message.sections));
  if (message.role === "system" && message.toolsAdded) tokens += estimateTextTokens(JSON.stringify(message.toolsAdded));
  if (message.role === "toolResult") tokens += estimateTextTokens(message.toolName + message.toolCallId);
  return tokens + 4; // Role and message boundaries.
}

export function contextTokens(messages: AgentMessage[]) {
  let estimate = 0;
  let reported = 0;
  // Historical usage on retained messages still includes the summarized prefix.
  const checkpoint = messages.find((m) => m.role === "compactionSummary");
  for (const message of messages) {
    const tokens = estimateTokens(message);
    estimate += tokens;
    if (reported) reported += tokens;
    if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted" ||
      (checkpoint && message.timestamp <= checkpoint.timestamp)) continue;
    const { totalTokens, input, output, cacheRead, cacheWrite } = message.usage;
    const total = totalTokens || input + output + cacheRead + cacheWrite;
    if (total > 0) reported = total;
  }
  return Math.max(estimate, reported);
}

// Fixed instructions, tool declarations, images and messages have precedence.
// Never discard conversation history just to fit optional reference data.
export function contextBudget(window: number, reserve?: number) {
  const quarter = Math.max(64, Math.floor(window / 4));
  const reserveTokens = reserve ?? quarter;
  if (!Number.isSafeInteger(window) || !Number.isSafeInteger(reserveTokens) || reserveTokens < 1 || reserveTokens >= window) {
    throw new ContextWindowError("Invalid model window or output reserve");
  }
  return { reserveTokens, inputTokens: window - reserveTokens, keepRecentTokens: quarter };
}
