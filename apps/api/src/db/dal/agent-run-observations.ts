import { randomUUID } from 'node:crypto';
import type { StoredSpan, SpanAttributes } from '@earendil-works/pi-telemetry';
import { currentRun, type RunKey } from '@chalk/agent-harness';
import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';

import type { AgentRunObservation } from '@chalk/agent-harness';

import type { Database } from '../client';
import { AuthRequiredError, OwnershipError, PermissionDeniedError } from '../errors';
import { agentRunObservations, agentSpans, authUsers, conversations } from '../schema';

// Only low-risk metadata. In particular, upstream error messages, system
// prompts, user text, and raw tool arguments never enter the diagnostic store.
const allowed = new Set([
  'modelId', 'modelProviderId', 'providerId', 'provider', 'model', 'api', 'thinkingLevel',
  'promptId', 'promptRevision', 'toolName', 'tool', 'operation', 'source', 'status', 'durationMs',
  'inputTokens', 'outputTokens', 'totalCost', 'finishReason', 'resultTruncated', 'turns', 'tokensBefore', 'tokensRetained',
  'baseTokens', 'supplementBudget', 'providerCount', 'failedProviders', 'selectedCount', 'droppedCount', 'supplementTokens',
  'messagesSummarized', 'usage.input', 'usage.output', 'usage.cache_read', 'usage.cache_write',
  'stop', 'cost.total', 'waitDurationMs', 'approved', 'isError', 'errorCategory', 'toolCount',
]);
function sanitize(attributes: SpanAttributes) {
  return Object.fromEntries(Object.entries(attributes).filter(([key, value]) =>
    allowed.has(key) && (typeof value === 'boolean' || typeof value === 'number'
      || (typeof value === 'string' && value.length <= 200))));
}

function requireUserId(userId: string) {
  if (!userId) throw new AuthRequiredError();
}

const runCount = sql<number>`count(*)::int`;
const completedRunCount = sql<number>`count(*) filter (where ${agentRunObservations.status} = 'completed')::int`;
const abortedRunCount = sql<number>`count(*) filter (where ${agentRunObservations.status} = 'aborted')::int`;
const failedRunCount = sql<number>`count(*) filter (where ${agentRunObservations.status} = 'failed')::int`;
const inputTokenTotal = sql<number>`coalesce(sum(${agentRunObservations.inputTokens}), 0)::int`;
const outputTokenTotal = sql<number>`coalesce(sum(${agentRunObservations.outputTokens}), 0)::int`;
const totalCost = sql<number>`coalesce(sum(${agentRunObservations.totalCost}), 0)::float8`;

type AdminConversationSummary = {
  conversationId: string;
  title: string | null;
  sessionId: string;
  runCount: number;
  statusCounts: { completed: number; aborted: number; failed: number };
  inputTokens: number;
  outputTokens: number;
  totalCost: number;
  firstStartedAt: Date;
  lastStartedAt: Date;
  latestErrorCategory: string | null;
};

type AdminSummaryRow = {
  conversationId: string;
  title: string | null;
  sessionId: string;
  runCount: number;
  completedRunCount: number;
  abortedRunCount: number;
  failedRunCount: number;
  inputTokens: number;
  outputTokens: number;
  totalCost: number;
  firstStartedAt: Date;
  lastStartedAt: Date;
};

export function createAgentRunObservationsDal(db: Database) {
  async function requireAdmin(adminUserId: string) {
    requireUserId(adminUserId);
    const rows = await db
      .select({ id: authUsers.id })
      .from(authUsers)
      .where(and(eq(authUsers.id, adminUserId), eq(authUsers.role, 'admin')))
      .limit(1);
    if (!rows[0]) throw new PermissionDeniedError();
  }

  async function requireOwnedConversation(userId: string, conversationId: string) {
    const rows = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
      .limit(1);
    if (!rows[0]) throw new OwnershipError('conversation', conversationId);
  }

  async function hydrateAdminSummaries(summaries: AdminSummaryRow[]): Promise<AdminConversationSummary[]> {
    if (summaries.length === 0) return [];

    const conversationIds = summaries.map((summary) => summary.conversationId);
    const errors = await db
      .select({
        conversationId: agentRunObservations.conversationId,
        errorCategory: agentRunObservations.errorCategory,
      })
      .from(agentRunObservations)
      .where(and(
        inArray(agentRunObservations.conversationId, conversationIds),
        isNotNull(agentRunObservations.errorCategory),
      ))
      .orderBy(desc(agentRunObservations.startedAt));
    const latestErrorByConversation = new Map<string, string>();
    for (const error of errors) {
      if (error.errorCategory !== null && !latestErrorByConversation.has(error.conversationId)) {
        latestErrorByConversation.set(error.conversationId, error.errorCategory);
      }
    }

    return summaries.map((summary) => ({
      conversationId: summary.conversationId,
      title: summary.title,
      sessionId: summary.sessionId,
      runCount: summary.runCount,
      statusCounts: {
        completed: summary.completedRunCount,
        aborted: summary.abortedRunCount,
        failed: summary.failedRunCount,
      },
      inputTokens: summary.inputTokens,
      outputTokens: summary.outputTokens,
      totalCost: summary.totalCost,
      firstStartedAt: summary.firstStartedAt,
      lastStartedAt: summary.lastStartedAt,
      latestErrorCategory: latestErrorByConversation.get(summary.conversationId) ?? null,
    }));
  }

  function adminSummarySelection() {
    return {
      conversationId: agentRunObservations.conversationId,
      title: conversations.title,
      sessionId: conversations.sessionId,
      runCount,
      completedRunCount,
      abortedRunCount,
      failedRunCount,
      inputTokens: inputTokenTotal,
      outputTokens: outputTokenTotal,
      totalCost,
      firstStartedAt: sql<Date>`min(${agentRunObservations.startedAt})`,
      lastStartedAt: sql<Date>`max(${agentRunObservations.startedAt})`,
    };
  }

  return {
    async saveTrace(run: RunKey, spans: readonly StoredSpan[]) {
      if (!spans.length) return;
      await requireOwnedConversation(run.userId, run.conversationId);
      const ids = new Map(spans.map((span) => [span.id, randomUUID()]));
      await db.transaction(async (tx) => {
        for (let offset = 0; offset < spans.length; offset += 200) {
          await tx.insert(agentSpans).values(spans.slice(offset, offset + 200).map((span) => ({
            id: ids.get(span.id)!, parentId: span.parentId ? ids.get(span.parentId) : null,
            traceId: run.id, userId: run.userId, conversationId: run.conversationId,
            name: span.name, startedAt: new Date(span.startedMs), endedAt: new Date(span.endedMs),
            status: span.status.status, attributes: sanitize(span.attributes),
            events: span.events.map(({ name, timeMs }) => ({ name, timeMs })),
          })));
        }
      });
    },

    async spansForAdmin(adminUserId: string, traceId?: string) {
      await requireAdmin(adminUserId);
      const query = db.select().from(agentSpans);
      const rows = traceId
        ? await query.where(eq(agentSpans.traceId, traceId)).orderBy(asc(agentSpans.startedAt))
        : await query.orderBy(desc(agentSpans.startedAt)).limit(100);
      return rows.map(({ id, traceId, parentId, name, startedAt, endedAt, status, attributes, events }) => ({
        id, traceId, parentId, name, startedMs: startedAt.getTime(), endedMs: endedAt.getTime(), status, attributes, events,
      }));
    },

    async record(userId: string, input: {
      conversationId: string;
      sessionId: string;
      modelProviderId?: string;
      modelId?: string;
      observation: AgentRunObservation;
    }) {
      requireUserId(userId);
      await requireOwnedConversation(userId, input.conversationId);
      const rows = await db
        .insert(agentRunObservations)
        .values({
          userId,
          traceId: currentRun()?.id,
          conversationId: input.conversationId,
          sessionId: input.sessionId,
          modelProviderId: input.modelProviderId,
          modelId: input.modelId,
          status: input.observation.status,
          durationMs: input.observation.durationMs,
          inputTokens: input.observation.inputTokens,
          outputTokens: input.observation.outputTokens,
          totalCost: input.observation.totalCost,
          errorCategory: input.observation.errorCategory,
          startedAt: new Date(input.observation.startedAt),
          finishedAt: new Date(input.observation.startedAt + input.observation.durationMs),
        })
        .returning();
      return rows[0]!;
    },

    async listForConversation(userId: string, conversationId: string, limit = 100) {
      requireUserId(userId);
      await requireOwnedConversation(userId, conversationId);
      return db
        .select()
        .from(agentRunObservations)
        .where(and(
          eq(agentRunObservations.userId, userId),
          eq(agentRunObservations.conversationId, conversationId),
        ))
        .orderBy(desc(agentRunObservations.startedAt))
        .limit(limit);
    },

    async listConversationSummariesForAdmin(
      adminUserId: string,
      limit = 50,
      offset = 0,
    ): Promise<AdminConversationSummary[]> {
      await requireAdmin(adminUserId);
      const summaries = await db
        .select(adminSummarySelection())
        .from(agentRunObservations)
        .innerJoin(conversations, eq(agentRunObservations.conversationId, conversations.id))
        .groupBy(agentRunObservations.conversationId, conversations.title, conversations.sessionId)
        .orderBy(desc(sql`max(${agentRunObservations.startedAt})`))
        .limit(limit)
        .offset(offset);
      return hydrateAdminSummaries(summaries);
    },

    async getConversationSummaryForAdmin(adminUserId: string, conversationId: string) {
      await requireAdmin(adminUserId);
      const summaries = await db
        .select(adminSummarySelection())
        .from(agentRunObservations)
        .innerJoin(conversations, eq(agentRunObservations.conversationId, conversations.id))
        .where(eq(agentRunObservations.conversationId, conversationId))
        .groupBy(agentRunObservations.conversationId, conversations.title, conversations.sessionId)
        .limit(1);
      return (await hydrateAdminSummaries(summaries))[0] ?? null;
    },

    async listForConversationForAdmin(
      adminUserId: string,
      conversationId: string,
      limit = 100,
    ) {
      await requireAdmin(adminUserId);
      return db
        .select({
          id: agentRunObservations.id,
          traceId: agentRunObservations.traceId,
          conversationId: agentRunObservations.conversationId,
          sessionId: agentRunObservations.sessionId,
          modelProviderId: agentRunObservations.modelProviderId,
          modelId: agentRunObservations.modelId,
          status: agentRunObservations.status,
          durationMs: agentRunObservations.durationMs,
          inputTokens: agentRunObservations.inputTokens,
          outputTokens: agentRunObservations.outputTokens,
          totalCost: agentRunObservations.totalCost,
          errorCategory: agentRunObservations.errorCategory,
          startedAt: agentRunObservations.startedAt,
          finishedAt: agentRunObservations.finishedAt,
        })
        .from(agentRunObservations)
        .where(eq(agentRunObservations.conversationId, conversationId))
        .orderBy(desc(agentRunObservations.startedAt))
        .limit(limit);
    },
  };
}
