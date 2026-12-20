import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import { NOOP_TELEMETRY_CONTEXT } from "@earendil-works/pi-telemetry";

import { ContextWindowError, contextBudget, contextTokens } from "./budget";
import { compactContext, type HistoryOptions } from "./compaction";
import { assembleReferences, type ContextContribution } from "./model-messages";

export type ContextProvider = {
  id: string;
  /** Stable for a run by default. Opt in only when a tool can change this source. */
  refresh?: "run" | "request";
  provide(request: { query: string; signal?: AbortSignal }): Promise<readonly ContextContribution[]>;
};

export type ContextPolicy = {
  maxSupplementTokens: number;
  /** Independent ceilings prevent one source crowding out higher value material. */
  sources?: Readonly<Record<string, { priority: number; maxTokens: number }>>;
};

export type ContextOptions = {
  providers: readonly ContextProvider[];
  policy: ContextPolicy;
};

type SourceResult = { entries: readonly ContextContribution[]; failed: boolean };

/** One instance per Agent. Only the current run can access the provider cache. */
export class ContextManager {
  private query = "";
  private readonly cache = new Map<string, SourceResult>();

  constructor(
    private readonly options: HistoryOptions & { context?: ContextOptions },
    private readonly recordUsage: (usage: Usage) => void,
  ) {
    const context = options.context;
    if (!context) return;
    const { maxSupplementTokens } = context.policy;
    if (!Number.isSafeInteger(maxSupplementTokens) || maxSupplementTokens < 0) {
      throw new Error("Invalid context token budget");
    }
    for (const { maxTokens, priority } of Object.values(context.policy.sources ?? {})) {
      if (!Number.isSafeInteger(maxTokens) || maxTokens < 0 || !Number.isFinite(priority)) {
        throw new Error("Invalid source budget or priority");
      }
    }
    const ids = context.providers.map((provider) => provider.id);
    if (new Set(ids).size !== ids.length || ids.some((id) => !id.trim())) {
      throw new Error("Context provider IDs must be non-empty and unique");
    }
  }

  get maxOutputTokens() {
    const { llm, compaction } = this.options;
    const { reserveTokens } = contextBudget(llm.model.contextWindow, compaction?.reserveTokens);
    return Math.min(llm.model.maxTokens, reserveTokens);
  }

  beginRun(query: string) {
    this.cache.clear();
    this.query = query;
  }

  endRun() {
    this.cache.clear();
    this.query = "";
  }

  // Pi prepareRequest can change the canonical history for later tool turns.
  prepareHistory(messages: AgentMessage[], signal?: AbortSignal) {
    // Pi drains steering and follow-up queues into history before this hook.
    // Capture the actual question before a checkpoint can absorb it.
    for (let i = messages.length - 1; i >= 0; i--) {
      const turn = messages[i]!;
      if (turn.role !== "user") continue;
      const query = typeof turn.content === "string" ? turn.content
        : turn.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
      if (query !== this.query) this.beginRun(query);
      break;
    }
    return compactContext(messages, this.options, this.recordUsage, signal);
  }

  private async read(provider: ContextProvider, signal?: AbortSignal): Promise<SourceResult> {
    const cached = this.cache.get(provider.id);
    if (cached) return cached;
    let result: SourceResult;
    try {
      const entries = await provider.provide({ query: this.query, signal });
      result = { entries, failed: false };
    } catch {
      // Only supplemental data is optional. Never swallow run cancellation.
      result = { entries: [], failed: true };
    }
    signal?.throwIfAborted();
    if (provider.refresh !== "request") this.cache.set(provider.id, result);
    return result;
  }

  // Pi transformContext sees the final history for *each* inference. Its
  // return value is only used for conversion to model messages.
  async project(messages: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[]> {
    signal?.throwIfAborted();
    const { context, llm, compaction } = this.options;
    const telemetry = this.options.telemetry?.context ?? NOOP_TELEMETRY_CONTEXT;
    const { inputTokens } = contextBudget(llm.model.contextWindow, compaction?.reserveTokens);
    const baseTokens = contextTokens(messages);
    if (baseTokens > inputTokens) throw new ContextWindowError("Required history exceeds the input budget");
    const hasUser = messages.some((message) => message.role === "user");
    const budget = Math.max(0, Math.min(context?.policy.maxSupplementTokens ?? 0, inputTokens - baseTokens - (hasUser ? 0 : 4)));
    return telemetry.startSpan({
      name: "chalk.agent.context",
      attributes: { baseTokens, supplementBudget: budget },
    }, async (span) => {
      const providers = budget > 0 ? context?.providers ?? [] : [];
      const sources = await Promise.all(providers.map(async (provider) => {
        const { entries, failed } = await this.read(provider, signal);
        return { failed, entries: entries.map((entry) => ({ ...entry, provider: provider.id })) };
      }));
      signal?.throwIfAborted();
      const candidates = sources.flatMap((source) => source.entries);
      // Only restore a task that was absorbed by a checkpoint during this run.
      // The copy is reference data, never persisted or promoted into instructions.
      if (!hasUser && this.query && budget > 0) {
        candidates.push({ provider: "current-task", id: "query", text: this.query, priority: 0 });
      }
      const result = assembleReferences(messages, candidates, budget, context?.policy.sources);
      if (contextTokens(result.messages) > inputTokens) throw new ContextWindowError("Projected input exceeds the model window");
      span.setAttributes({
        providerCount: sources.length,
        failedProviders: sources.filter((source) => source.failed).length,
        selectedCount: result.selectedCount,
        droppedCount: candidates.length - result.selectedCount,
        supplementTokens: result.supplementTokens,
      });
      return result.messages;
    });
  }
}
