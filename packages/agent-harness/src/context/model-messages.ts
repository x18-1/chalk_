import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";

import type { ContextPolicy } from "./context-manager";
import { estimateTextTokens } from "./budget";

export function toModelMessages(messages: AgentMessage[]): Message[] {
  return messages.map((message) => message.role === "compactionSummary"
    ? {
        role: "user",
        content: `<summary>\n${message.summary}\n</summary>`,
        timestamp: message.timestamp,
      }
    : message);
}

export type ContextContribution = {
  /** Unique within this provider. Never forwarded to the model or trace. */
  id: string;
  text: string;
  priority: number;
  /** A provider may expose several policy groups from one owner-scoped read. */
  source?: string;
};

type Candidate = ContextContribution & { provider: string };

const open = "<reference_data>[";
const close = "]</reference_data>\n";

function toolEvidence(messages: AgentMessage[]) {
  const lines = new Set<string>();
  for (const message of messages) {
    if (message.role !== "toolResult" || message.isError) continue;
    for (const part of message.content) {
      if (part.type !== "text") continue;
      for (const line of part.text.split("\n")) lines.add(line.trim().replace(/^-\s+/, ""));
    }
  }
  return lines;
}

/** Build a disposable Pi request. Never mutate transcript or checkpoint objects. */
export function assembleReferences(
  messages: AgentMessage[],
  candidates: Candidate[],
  budget: number,
  sources?: ContextPolicy["sources"],
) {
  const empty = { messages, selectedCount: 0, supplementTokens: 0 };
  if (!budget || !candidates.length) return empty;
  const selected: string[] = [];
  const ids = new Set<string>();
  const texts = toolEvidence(messages);
  let used = estimateTextTokens(open + close);
  const policies = new Map(Object.entries(sources ?? {}));
  const consumed = new Map<string, number>();
  const priority = (item: Candidate) => policies.get(item.source ?? item.provider)?.priority ?? 0;
  for (const item of candidates.sort((a, b) => priority(b) - priority(a) || b.priority - a.priority)) {
    const text = item.text.trim();
    const key = JSON.stringify([item.provider, item.id]);
    if (!text || ids.has(key) || texts.has(text)) continue;
    const encoded = JSON.stringify(text).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
    const tokens = estimateTextTokens(encoded) + (selected.length ? 1 : 0);
    const source = item.source ?? item.provider;
    const cost = (consumed.get(source) ?? 0) + tokens;
    if (used + tokens > budget || cost > (policies.get(source)?.maxTokens ?? budget)) continue;
    consumed.set(source, cost);
    selected.push(encoded);
    ids.add(key);
    texts.add(text);
    used += tokens;
  }
  if (!selected.length) return empty;

  const block = open + selected.join(",") + close;
  const projected = messages.slice();
  // A user-level reference block carries data, never system instructions.
  // Compaction can leave a tool batch and a summary without a user turn.
  let index = messages.length - 1;
  while (index >= 0 && messages[index]?.role !== "user") index--;
  const user = messages[index];
  if (user?.role === "user") {
    projected[index] = {
      ...user,
      content: typeof user.content === "string" ? block + user.content
        : [{ type: "text", text: block }, ...user.content],
    };
  } else {
    projected.splice(messages[0]?.role === "system" ? 1 : 0, 0,
      { role: "user", content: block, timestamp: Date.now() });
  }
  return { messages: projected, selectedCount: selected.length, supplementTokens: used };
}
