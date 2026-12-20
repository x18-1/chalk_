import { resolve } from 'node:path';

import { createJsonlSessionRepository, currentRun, type AgentRuntime } from '@chalk/agent-harness';

import { getDb } from '../db/client';
import { createToolApprovalsDal } from '../db/dal';
import { createPostgresSessionRepository } from '../db/dal/agent-sessions';
import type { ModelSelection } from '../providers/llm/model-catalog';
import { createHarness, type RuntimeEntry } from './create-harness';
import { savedModel } from './user-models';
import type { ToolMount } from './user-tools';

export { createUserModelCatalog, selectModel } from './user-models';
export { listRuntimeTools, loadBuiltinSkillCatalog, loadUserSkills } from './user-tools';

export function getSessionRepository() {
  return createPostgresSessionRepository(getDb(), createJsonlSessionRepository({
    cwd: process.cwd(),
    sessionsRoot: resolve(process.cwd(), process.env.SESSIONS_ROOT ?? '../../data/sessions'),
  }));
}

type AgentRuntimeConfig = {
  toolApprovalTimeoutMs: number;
};

let runtimeConfig: AgentRuntimeConfig = {
  toolApprovalTimeoutMs: 120_000,
};

export function configureAgentRuntime(config: AgentRuntimeConfig) {
  runtimeConfig = config;
}

const activeRuntimes = new Map<string, RuntimeEntry>();

export async function getOrCreateRuntime(
  userId: string,
  conversation: { id: string; sessionId: string; sessionFilePath?: string | null },
  requestedModel?: ModelSelection,
  options: ToolMount = {},
): Promise<RuntimeEntry> {
  const existing = activeRuntimes.get(conversation.id);
  if (existing) {
    if (existing.ownerId !== userId) throw new Error('Runtime owner mismatch');
    // A newly admitted run always opens a fresh session snapshot.
    if (!currentRun() && !existing.runId && existing.knowledgeBaseId === options.knowledgeBaseId) {
      const model = requestedModel ?? await savedModel(userId);
      if (!model || (existing.model.providerId === model.providerId &&
        existing.model.modelId === model.modelId &&
        existing.model.thinkingLevel === model.thinkingLevel)) return existing;
    }
    await closeRuntime(conversation.id, existing.runtime);
  }

  const entry = await createHarness({
    userId, conversation, requestedModel, options,
    sessions: getSessionRepository(),
    toolApprovalTimeoutMs: runtimeConfig.toolApprovalTimeoutMs,
  });
  activeRuntimes.set(conversation.id, entry);
  return entry;
}

export function getActiveRuntime(conversationId: string) {
  return activeRuntimes.get(conversationId);
}

export async function closeRuntime(conversationId: string, expected?: AgentRuntime) {
  const entry = activeRuntimes.get(conversationId);
  if (!entry || (expected && expected !== entry.runtime)) return;
  activeRuntimes.delete(conversationId);
  entry.runtime.abort();
  try {
    // Durable runs settle their own approvals in the terminal transaction.
    // A stale worker must never reject a newer run's pending approvals.
    if (!entry.runId) await createToolApprovalsDal(getDb()).rejectPendingByConversation(
      entry.ownerId,
      conversationId,
    );
  } finally {
    entry.approvals.rejectAll();
    await entry.mcp.close();
  }
}

export async function closeUserRuntimes(userId: string) {
  const entries = Array.from(activeRuntimes.entries())
    .filter(([, entry]) => entry.ownerId === userId);
  await Promise.all(entries.map(([conversationId]) => closeRuntime(conversationId)));
}

export async function createSession(userId: string) {
  return getSessionRepository().create({ ownerId: userId });
}

export async function openSession(userId: string, sessionId: string, sessionFilePath?: string | null) {
  return getSessionRepository().open(userId, sessionId, sessionFilePath ?? undefined);
}

export async function deleteSession(userId: string, sessionId: string, sessionFilePath?: string | null) {
  await getSessionRepository().delete(userId, sessionId, sessionFilePath ?? undefined);
}
