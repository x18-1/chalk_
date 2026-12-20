import { currentRun, type RunKey, type RunRecord } from '@chalk/agent-harness';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import type { Database } from '../client';
import { AuthRequiredError, OwnershipError, ToolApprovalNotActiveError } from '../errors';
import { agentRuns as runs, agentSessions, agentRunEvents as events, agentToolCalls as calls, conversations, toolApprovals, type RunStatus } from '../schema';

export type Run = typeof runs.$inferSelect;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
const lease = sql`now() + interval '60 seconds'`;

function owned(userId: string, conversationId: string) {
  if (!userId) throw new AuthRequiredError();
  return and(eq(runs.userId, userId), eq(runs.conversationId, conversationId));
}

function match(run: RunKey) {
  return and(owned(run.userId, run.conversationId), eq(runs.id, run.id));
}

export async function lockRunning(tx: Tx, run: RunKey) {
  const [row] = await tx.select().from(runs).where(and(
    match(run), isNull(runs.finishedAt), gt(runs.leaseUntil, sql`clock_timestamp()`),
  )).for('update');
  if (!row) throw new Error('Run is no longer active');
  return row;
}

type Terminal = Extract<RunStatus, 'completed' | 'aborted' | 'failed'>;
export type StreamRecord = RunRecord;

async function append(tx: Tx, run: Run, record: StreamRecord, terminal?: Terminal) {
  const seq = run.eventSeq + 1;
  const additionalPending = (record.type === 'approval_decided' || record.type === 'tool_finished')
    && (await tx.select({ id: toolApprovals.id }).from(toolApprovals)
      .where(and(eq(toolApprovals.runId, run.id), eq(toolApprovals.status, 'pending'))).limit(1)).length > 0;
  const status = terminal ?? (run.status === 'cancelling' ? run.status
    : record.type === 'tool_pending' || additionalPending ? 'waiting_approval'
    : record.type === 'approval_decided' || record.type === 'tool_finished' ? 'running' : run.status);
  await tx.update(runs).set({
    status, eventSeq: seq, finishedAt: terminal ? new Date() : undefined,
  }).where(match(run));
  await tx.insert(events).values({ ...record, runId: run.id, seq });
  if (terminal) {
    await tx.update(calls).set({ status: 'unknown', finishedAt: new Date() })
      .where(and(eq(calls.runId, run.id), isNull(calls.finishedAt)));
    await tx.update(toolApprovals).set({ status: 'rejected', decidedAt: new Date() })
      .where(and(eq(toolApprovals.runId, run.id), eq(toolApprovals.status, 'pending')));
    await tx.update(conversations).set({ updatedAt: new Date() })
      .where(and(eq(conversations.id, run.conversationId), eq(conversations.userId, run.userId)));
  }
}

export function createAgentRunsDal(db: Database) {
  async function active(userId: string, conversationId: string) {
    return (await db.select().from(runs).where(and(owned(userId, conversationId), isNull(runs.finishedAt))))[0];
  }

  return {
    active,
    // Read the history cut and latest run in one snapshot. A new turn may be
    // admitted between this query and reading the transcript.
    async historyBoundary(userId: string, conversationId: string, sessionId: string) {
      const [row] = await db.select({
        through: agentSessions.lastSeq, runId: runs.id, startSeq: runs.startSeq,
        finished: runs.finishedAt, code: sql<string | null>`${events.data} ->> 'code'`,
      }).from(agentSessions)
        .leftJoin(runs, and(owned(userId, conversationId), eq(runs.sessionId, agentSessions.id)))
        .leftJoin(events, and(eq(events.runId, runs.id), eq(events.seq, runs.eventSeq)))
        .where(and(eq(agentSessions.userId, userId), eq(agentSessions.id, sessionId)))
        .orderBy(desc(runs.startedAt)).limit(1);
      if (!row) throw new OwnershipError('conversation', conversationId);
      if (row.runId && !row.finished) return { through: row.startSeq!, activeRun: { id: row.runId } };
      return row.runId && row.code === 'RUN_INTERRUPTED'
        ? { through: row.through, interruptedRun: { id: row.runId } }
        : { through: row.through };
    },
    async admit(userId: string, conversationId: string, requestId: string = randomUUID(), inputDigest: string) {
      const condition = owned(userId, conversationId);
      return db.transaction(async (tx) => {
        // Serialize admission only. No row lock spans a provider call.
        const [session] = await tx.select({ id: agentSessions.id, lastSeq: agentSessions.lastSeq })
          .from(conversations).innerJoin(agentSessions, and(
            eq(conversations.sessionId, agentSessions.id), eq(conversations.id, agentSessions.conversationId),
          ))
          .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId),
            eq(agentSessions.userId, userId))).for('update', { of: conversations });
        if (!session) throw new OwnershipError('conversation', conversationId);
        const [existing] = await tx.select().from(runs).where(and(condition, eq(runs.requestId, requestId)));
        if (existing) return { kind: existing.inputDigest === inputDigest ? 'duplicate' : 'conflict', run: existing } as const;
        const [busy] = await tx.select().from(runs).where(and(condition, isNull(runs.finishedAt)));
        if (busy) return { kind: 'busy', run: busy } as const;
        const [run] = await tx.insert(runs).values({
          userId, conversationId, requestId, inputDigest, sessionId: session.id,
          startSeq: session.lastSeq, status: 'running', leaseUntil: lease,
        }).returning();
        return { kind: 'created', run: run! } as const;
      });
    },
    async page(key: RunKey, after: number) {
      const page = await db.select({
        run: { eventSeq: runs.eventSeq, finishedAt: runs.finishedAt },
        event: events,
      }).from(runs)
        .leftJoin(events, and(eq(events.runId, runs.id), gt(events.seq, after)))
        .where(match(key)).orderBy(asc(events.seq)).limit(128);
      if (!page[0]) throw new OwnershipError('run', key.id);
      return { run: page[0].run, rows: page.flatMap(({ event }) => event ? [event] : []) };
    },
    async publish(key: RunKey, record: StreamRecord, status?: Terminal) {
      await db.transaction(async (tx) => {
        const run = await lockRunning(tx, key);
        await append(tx, run, record, status);
      });
    },
    async decide(key: RunKey, toolCallId: string, approved: boolean) {
      await db.transaction(async (tx) => {
        const run = await lockRunning(tx, key);
        if (run.status !== 'waiting_approval') throw new ToolApprovalNotActiveError(toolCallId);
        const [row] = await tx.update(toolApprovals).set({
          status: approved ? 'approved' : 'rejected', decidedAt: new Date(),
        }).where(and(eq(toolApprovals.conversationId, key.conversationId), eq(toolApprovals.toolCallId, toolCallId),
          eq(toolApprovals.status, 'pending'), eq(toolApprovals.runId, run.id))).returning();
        if (!row) throw new ToolApprovalNotActiveError(toolCallId);
        await append(tx, run, { type: 'approval_decided', data: { toolCallId, approved } });
      });
    },
    async heartbeat(key: RunKey) {
      const [row] = await db.update(runs).set({ leaseUntil: lease })
        .where(and(match(key), isNull(runs.finishedAt), gt(runs.leaseUntil, sql`clock_timestamp()`)))
        .returning({ status: runs.status });
      return row?.status;
    },
    async cancel(userId: string, conversationId: string, runId?: string) {
      const [cancelled] = await db.update(runs).set({ status: 'cancelling' })
        .where(and(owned(userId, conversationId), runId ? eq(runs.id, runId) : undefined, isNull(runs.finishedAt)))
        .returning({ id: runs.id });
      return cancelled?.id;
    },
    // A stale process must never be allowed to dispatch a second paid/write
    // operation. Expire interrupted attempts instead of replaying unknown effects.
    async reap() {
      return db.transaction(async (tx) => {
        const expired = await tx.select().from(runs)
          .where(and(isNull(runs.finishedAt), lte(runs.leaseUntil, sql`now()`)))
          .limit(50).for('update', { skipLocked: true });
        for (const row of expired) {
          await append(tx, row, { type: 'error', data: {
            code: 'RUN_INTERRUPTED', error: 'Agent execution interrupted', category: 'network', retryable: false,
          } }, row.status === 'cancelling' ? 'aborted' : 'failed');
        }
        return expired.length;
      });
    },
    async begin(input: {toolCallId: string; toolName: string}) {
      const key = currentRun();
      if (!key) return;
      await db.transaction(async (tx) => {
        const run = await lockRunning(tx, key);
        if (run.status === 'cancelling') throw new Error('Run cancelled');
        await tx.insert(calls).values({ ...input, runId: key.id, status: 'running' });
      });
    },
    async finish(input: {toolCallId: string; status: string}) {
      const key = currentRun();
      if (!key) return;
      await db.transaction(async (tx) => {
        await lockRunning(tx, key);
        await tx.update(calls).set({ status: input.status, finishedAt: new Date() })
          .where(and(eq(calls.runId, key.id), eq(calls.toolCallId, input.toolCallId), isNull(calls.finishedAt)));
      });
    },
  };
}
