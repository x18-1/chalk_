import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, lte, sql } from 'drizzle-orm';
import { currentRun, SessionNotFoundError, type RuntimeSession, type SessionRepository } from '@chalk/agent-harness';

import type { Database } from '../client';
import { AuthRequiredError, OwnershipError } from '../errors';
import { agentEntries as entries, agentSessions as sessions, conversations } from '../schema';
import { lockRunning } from './agent-runs';

type Message = Parameters<RuntimeSession['appendMessage']>[0];
type Checkpoint = Parameters<RuntimeSession['appendCompaction']>[0];

export function createPostgresSessionRepository(db: Database, legacy: SessionRepository) {
  function owned(userId: string, id: string) {
    if (!userId) throw new AuthRequiredError();
    return and(eq(sessions.id, id), eq(sessions.userId, userId));
  }

  async function createConversation(userId: string, title?: string) {
    if (!userId) throw new AuthRequiredError();
    return db.transaction(async (tx) => {
      const sessionId = randomUUID();
      const [row] = await tx.insert(conversations).values({
        userId, sessionId, title, titleSource: title ? 'manual' : 'fallback', sessionBackend: 'postgres',
      }).returning();
      await tx.insert(sessions).values({ id: sessionId, userId, conversationId: row!.id });
      return row!;
    });
  }

  // Migrate one immutable source while holding the conversation lock. A second
  // reader observes the committed backend switch. Never fall back after cutover.
  async function importLegacy(userId: string, id: string, path: string) {
    await db.transaction(async (tx) => {
      const condition = and(eq(conversations.userId, userId), eq(conversations.sessionId, id));
      const [conversation] = await tx.select().from(conversations).where(condition).for('update');
      if (!conversation || conversation.sessionBackend !== 'jsonl' || conversation.sessionFilePath !== path) return;
      const source = await legacy.open(userId, id, path);
      const rows = await source.getEntries?.();
      if (!rows) throw new Error('Legacy reader cannot enumerate session entries');
      await tx.insert(sessions).values({
        id, userId, conversationId: conversation.id, lastSeq: rows.length,
        createdAt: new Date(source.descriptor.createdAt),
      });
      for (let i = 0; i < rows.length; i += 100) {
        await tx.insert(entries).values(rows.slice(i, i + 100).map((row, offset) => ({
          sessionId: id, seq: i + offset + 1, kind: row.kind, payload: row.payload,
        })));
      }
      await tx.update(conversations).set({ sessionBackend: 'postgres', sessionFilePath: null })
        .where(and(condition, eq(conversations.id, conversation.id)));
    });
  }

  function bind(row: typeof sessions.$inferSelect): RuntimeSession {
    const { id, userId } = row;
    const condition = owned(userId, id);
    async function append(kind: string, payload: unknown) {
      await db.transaction(async (tx) => {
        const run = currentRun();
        if (run) await lockRunning(tx, run);
        const [updated] = await tx.update(sessions).set({
          lastSeq: sql`${sessions.lastSeq}+1`, modifiedAt: new Date(),
        }).where(condition).returning({ seq: sessions.lastSeq });
        if (!updated) throw new SessionNotFoundError(id);
        await tx.insert(entries).values({ sessionId: id, seq: updated.seq, kind, payload });
      });
    }
    return {
      descriptor: {
        id, ownerId: userId, path: '', createdAt: row.createdAt.getTime(), modifiedAt: row.modifiedAt.getTime(),
      },
      getTranscript: () => transcript(userId, id),
      async getMessages() {
        // Select only the latest checkpoint and its suffix in one snapshot.
        const checkpoint = db.select({ seq: entries.seq }).from(entries)
          .where(and(eq(entries.sessionId, id), eq(entries.kind, 'compaction')))
          .orderBy(desc(entries.seq)).limit(1);
        const rows = await db.select({ entry: entries }).from(entries)
          .innerJoin(sessions, eq(sessions.id, entries.sessionId))
          .where(and(condition, gt(entries.seq, sql`coalesce((${checkpoint}), 1) - 1`)))
          .orderBy(asc(entries.seq));
        const messages: Message[] = [];
        for (const { entry } of rows) {
          if (entry.kind === 'message') messages.push(entry.payload as Message);
          if (entry.kind === 'compaction') {
            const value = entry.payload as Checkpoint;
            messages.push({ role: 'compactionSummary', summary: value.summary,
              tokensBefore: value.tokensBefore, timestamp: entry.createdAt.getTime() }, ...value.retainedTail);
          }
        }
        return messages;
      },
      appendMessage: (message) => append('message', message),
      appendCompaction: (checkpoint) => append('compaction', checkpoint),
      appendEvent: (type, data) => append('event', { type, data }),
      async setName(name) {
        const updated = await db.update(sessions).set({ name, modifiedAt: new Date() }).where(condition).returning();
        if (!updated.length) throw new SessionNotFoundError(id);
      },
    };
  }

  async function transcript(userId: string, id: string, through?: number) {
    const rows = await db.select({ message: entries.payload }).from(entries)
      .innerJoin(sessions, eq(sessions.id, entries.sessionId))
      .where(and(owned(userId, id), eq(entries.kind, 'message'), through === undefined ? undefined : lte(entries.seq, through)))
      .orderBy(asc(entries.seq));
    return rows.map((row) => row.message as Message);
  }

  const repository: SessionRepository = {
    async create({ ownerId: userId, parentSessionId: parentId, conversationId }) {
      if (!userId) throw new AuthRequiredError();
      if (conversationId) {
        const [root] = await db.select().from(conversations).where(and(
          eq(conversations.userId, userId), eq(conversations.id, conversationId),
        ));
        if (!root || root.sessionId !== parentId) throw new OwnershipError('conversation', conversationId);
      }
      const [row] = await db.insert(sessions).values({ id: randomUUID(), userId, conversationId, parentId }).returning();
      return bind(row!);
    },
    async open(userId, id, path) {
      const find = async () => (await db.select().from(sessions).where(owned(userId, id)).limit(1))[0];
      let row = await find();
      if (!row && path) {
        await importLegacy(userId, id, path);
        row = await find();
      }
      if (!row) throw new SessionNotFoundError(id);
      return bind(row);
    },
    async delete(userId, id) {
      await db.delete(sessions).where(owned(userId, id));
    },
  };
  return { ...repository, createConversation, transcript };
}
