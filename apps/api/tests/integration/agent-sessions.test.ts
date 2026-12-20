import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createJsonlSessionRepository, SessionNotFoundError } from '@chalk/agent-harness';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { closeDb, getDb } from '../../src/db/client';
import { createConversationsDal } from '../../src/db/dal';
import { createPostgresSessionRepository } from '../../src/db/dal/agent-sessions';
import { AuthRequiredError, OwnershipError } from '../../src/db/errors';
import { agentEntries, agentSessions, authUsers } from '../../src/db/schema';

function message(text: string, timestamp: number) {
  return { role: 'user' as const, content: [{ type: 'text' as const, text }], timestamp };
}

describe('PostgreSQL Agent sessions', () => {
  const ownerId = randomUUID();
  const otherId = randomUUID();
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'chalk-agent-sessions-'));
    await getDb().insert(authUsers).values([ownerId, otherId].map((id) => ({
      id, email: `sessions-${id}@chalk.local`,
    })));
  });

  afterAll(async () => {
    await getDb().delete(authUsers).where(inArray(authUsers.id, [ownerId, otherId]));
    await closeDb();
    await rm(directory, { recursive: true, force: true });
  });

  function repositories() {
    const legacy = createJsonlSessionRepository({ sessionsRoot: join(directory, 'sessions'), cwd: directory });
    return {
      legacy,
      sessions: createPostgresSessionRepository(getDb(), legacy),
      conversations: createConversationsDal(getDb()),
    };
  }

  async function legacyConversation() {
    const { legacy, conversations, sessions } = repositories();
    const source = await legacy.create({ ownerId });
    const { id, path } = source.descriptor;
    const conversation = await conversations.create(ownerId, { sessionId: id, sessionFilePath: path });
    return { legacy, conversations, sessions, source, id, path, conversation };
  }

  it('imports a real JSONL checkpoint exactly once on concurrent first open and never falls back', async () => {
    const { legacy, conversations, sessions, source, id, path, conversation } = await legacyConversation();
    const first = message('已知 AB = AC', 1);
    const second = message('连接 AD', 2);
    await source.appendMessage(first);
    await source.appendMessage(second);
    await source.appendCompaction({ summary: '已知等腰三角形', retainedTail: [second], tokensBefore: 9000 });
    const file = await readFile(path, 'utf8');
    const read = vi.spyOn(legacy, 'open');
    const peer = createPostgresSessionRepository(getDb(), legacy);
    const [a, b] = await Promise.all([sessions.open(ownerId, id, path), peer.open(ownerId, id, path)]);
    expect(read).toHaveBeenCalledExactlyOnceWith(ownerId, id, path);
    expect(await conversations.getById(ownerId, conversation.id)).toMatchObject({
      sessionBackend: 'postgres', sessionFilePath: null,
    });
    expect(await a.getTranscript()).toEqual([first, second]);
    expect(await b.getMessages()).toEqual([
      expect.objectContaining({ role: 'compactionSummary', summary: '已知等腰三角形', tokensBefore: 9000 }),
      second,
    ]);
    const third = message('证明全等', 3);
    await b.appendMessage(third);
    expect(await a.getTranscript()).toEqual([first, second, third]);
    expect(await readFile(path, 'utf8')).toBe(file);
    // A stale request may still carry the old path. Never resurrect the source
    // after PostgreSQL lost or deleted a session that already switched backend.
    await sessions.delete(ownerId, id);
    await expect(peer.open(ownerId, id, path)).rejects.toBeInstanceOf(SessionNotFoundError);
    expect(read).toHaveBeenCalledOnce();
  });

  it('keeps the registered source after a rejected import and allows a corrected retry', async () => {
    const { conversations, sessions, source, id, path, conversation } = await legacyConversation();
    const original = message('按原顺序读回', 1);
    await source.appendMessage(original);
    const file = await readFile(path, 'utf8');
    await writeFile(path, file.replace(ownerId, otherId));
    await expect(sessions.open(ownerId, id, path)).rejects.toBeInstanceOf(SessionNotFoundError);
    expect(await conversations.getById(ownerId, conversation.id)).toMatchObject({
      sessionBackend: 'jsonl', sessionFilePath: path,
    });
    await expect(sessions.open(ownerId, id)).rejects.toBeInstanceOf(SessionNotFoundError);
    await writeFile(path, file);
    expect(await (await sessions.open(ownerId, id, path)).getTranscript()).toEqual([original]);
  });

  it('never repairs a damaged source, and accepts a valid final entry without newline', async () => {
    const { conversations, sessions, source, id, path, conversation } = await legacyConversation();
    const first = message('核对源文件', 1);
    await source.appendMessage(first);
    const original = (await readFile(path, 'utf8')).trimEnd();
    const damaged = original + '\n{"kind":';
    await writeFile(path, damaged);
    await expect(sessions.open(ownerId, id, path)).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe(damaged);
    expect((await conversations.getById(ownerId, conversation.id)).sessionBackend).toBe('jsonl');
    await writeFile(path, original);
    expect(await (await sessions.open(ownerId, id, path)).getTranscript()).toEqual([first]);
    expect(await readFile(path, 'utf8')).toBe(original);
  });

  it('uses just the latest checkpoint and suffix for context while preserving the entire transcript', async () => {
    const { sessions } = repositories();
    const { sessionId } = await sessions.createConversation(ownerId);
    const session = await sessions.open(ownerId, sessionId);
    const first = message('条件一', 1);
    const second = message('条件二', 2);
    const third = message('推论', 3);
    await session.appendMessage(first);
    await session.appendCompaction({ summary: '旧摘要', retainedTail: [], tokensBefore: 10 });
    await session.appendMessage(second);
    await session.appendCompaction({ summary: '新摘要', retainedTail: [second], tokensBefore: 20 });
    await session.appendEvent('diagnostic', { count: 2 });
    await session.appendMessage(third);
    const reopened = await sessions.open(ownerId, sessionId);
    expect(await reopened.getMessages()).toEqual([
      expect.objectContaining({ role: 'compactionSummary', summary: '新摘要', tokensBefore: 20 }),
      second, third,
    ]);
    expect(await reopened.getTranscript()).toEqual([first, second, third]);
    expect(await sessions.transcript(ownerId, sessionId, 3)).toEqual([first, second]);
  });

  it('denies cross-owner import, reads, parent links and deletion', async () => {
    const { legacy, sessions, source, id, path, conversation } = await legacyConversation();
    const privateMessage = message('私有会话', 1);
    await source.appendMessage(privateMessage);
    const read = vi.spyOn(legacy, 'open');
    await expect(sessions.open(otherId, id, path)).rejects.toBeInstanceOf(SessionNotFoundError);
    await expect(sessions.open(ownerId, id, `${path}.other`)).rejects.toBeInstanceOf(SessionNotFoundError);
    expect(read).not.toHaveBeenCalled();
    await sessions.open(ownerId, id, path);
    await expect(sessions.open('', id)).rejects.toBeInstanceOf(AuthRequiredError);
    await expect(sessions.open(otherId, id)).rejects.toBeInstanceOf(SessionNotFoundError);
    expect(await sessions.transcript(otherId, id)).toEqual([]);
    await expect(sessions.create({
      ownerId: otherId, conversationId: conversation.id, parentSessionId: id,
    })).rejects.toBeInstanceOf(OwnershipError);
    await sessions.delete(otherId, id);
    expect(await sessions.transcript(ownerId, id)).toEqual([privateMessage]);
  });

  it('isolates the child transcript and cascades conversation deletion to both sessions and their entries', async () => {
    const { conversations, sessions } = repositories();
    const { id, sessionId } = await sessions.createConversation(ownerId);
    const parent = await sessions.open(ownerId, sessionId);
    const child = await sessions.create({ ownerId, conversationId: id, parentSessionId: sessionId });
    const childId = child.descriptor.id;
    expect(childId).not.toBe(sessionId);
    const task = message('独立子任务', 1);
    await child.appendMessage(task);
    expect(await parent.getTranscript()).toEqual([]);
    expect(await child.getTranscript()).toEqual([task]);
    await parent.appendMessage(message('父任务', 2));
    await conversations.delete(ownerId, id);
    await expect(sessions.open(ownerId, sessionId)).rejects.toBeInstanceOf(SessionNotFoundError);
    await expect(sessions.open(ownerId, childId)).rejects.toBeInstanceOf(SessionNotFoundError);
    const ids = [sessionId, childId];
    expect(await getDb().select().from(agentEntries).where(inArray(agentEntries.sessionId, ids))).toEqual([]);
    expect(await getDb().select().from(agentSessions).where(eq(agentSessions.conversationId, id))).toEqual([]);
  });
});
