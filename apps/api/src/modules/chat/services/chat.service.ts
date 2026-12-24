import { createHash } from 'node:crypto';
import { createAgentRunsDal } from '../../../db/dal/agent-runs';
import { traceRun } from '../../../agent/telemetry';
import {
  submitRun,
  type RunExecution,
  type RunKey,
} from '@chalk/agent-harness';
import type { ImageContent } from '@earendil-works/pi-ai';

import {
  closeRuntime,
  createUserModelCatalog,
  getSessionRepository,
  getActiveRuntime,
  getOrCreateRuntime,
  openSession,
} from '../../../agent/runtime-manager';
import type { Database } from '../../../db/client';
import { createAttachmentsDal, createConversationsDal } from '../../../db/dal';
import { ApiError } from '../../../http/errors';
import {
  UnsupportedThinkingLevelError,
  type ModelSelection,
} from '../../../providers/llm/model-catalog';
import { readUploadedObject } from '../../../storage/s3';
import { PROMPT_IDS, buildPrompt } from '../../../prompts';
import type { MemoryService } from '../../memory/services/memory.service';
import type { KnowledgeBaseQueryer } from '../../../agent/tools/knowledge-base-search';
import type { ClassroomToolAdapter } from '../../../agent/tools/classroom';

export type ChatStreamInput = {
  requestId?: string;
  message: string;
  model?: ModelSelection;
  attachmentIds: string[];
  knowledgeBaseId?: string;
};

const titleModel = { providerId: 'deepseek', modelId: 'deepseek-flash' } as const;

function fallbackTitle(message: string) {
  const trimmed = message.trim();
  const firstSentence = trimmed.split(/[。！？!?\r\n]/, 1)[0]?.trim();
  return (firstSentence || trimmed).slice(0, 80);
}

function generatedTitle(content: Array<{ type: string; text?: string }>) {
  const raw = content
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/^(?:标题|会话标题)\s*[:：]\s*/, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim();
  return raw.length >= 2 ? raw.slice(0, 40) : null;
}

function boundedMessagePayload(message: unknown) {
  if (!message || typeof message !== 'object') return null;
  const candidate = message as { role?: unknown; content?: unknown };
  const content = Array.isArray(candidate.content)
    ? candidate.content.filter((part): part is { type?: unknown; text?: unknown } => !!part && typeof part === 'object')
      .filter((part) => part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text as string).join('')
    : typeof candidate.content === 'string' ? candidate.content : '';
  return { role: typeof candidate.role === 'string' ? candidate.role : 'assistant', content: content.slice(0, 8_000) };
}

type ChatServiceOptions = {
  memory?: MemoryService;
  knowledgeBaseQueryer?: KnowledgeBaseQueryer;
  classroomToolAdapter?: ClassroomToolAdapter;
};

export class ChatService {
  private readonly conversations;
  private readonly runs;
  private readonly attachments;
  private readonly memory?: MemoryService;

  constructor(
    db: Database,
    private readonly options: ChatServiceOptions = {},
  ) {
    this.runs = createAgentRunsDal(db);
    this.conversations = createConversationsDal(db);
    this.attachments = createAttachmentsDal(db);
    this.memory = options.memory;
  }

  listConversations(userId: string, limit: number, offset: number) {
    return this.conversations.list(userId, limit, offset);
  }

  async createConversation(userId: string, input: { title?: string }) {
    return getSessionRepository().createConversation(userId, input.title);
  }

  getConversation(userId: string, conversationId: string) {
    return this.conversations.getById(userId, conversationId);
  }

  renameConversation(userId: string, conversationId: string, title: string) {
    return this.conversations.update(userId, conversationId, {
      title,
      titleSource: 'manual',
    });
  }

  private async generateAutoTitle(userId: string, conversationId: string, message: string) {
    const catalog = await createUserModelCatalog(userId);
    const titlePrompt = buildPrompt(PROMPT_IDS.CONVERSATION_TITLE, {});
    const response = await catalog.completeSimple(
      titleModel,
      {
        systemPrompt: titlePrompt.system,
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: message }],
          timestamp: Date.now(),
        }],
      },
      {
        maxTokens: 48,
        maxRetries: 0,
        timeoutMs: 8_000,
      },
    );
    const title = generatedTitle(response.content);
    if (title) await this.conversations.updateAutoTitle(userId, conversationId, title);
  }

  async deleteConversation(userId: string, conversationId: string) {
    await this.conversations.getById(userId, conversationId);
    await closeRuntime(conversationId);
    // The owner-scoped delete cascades to sessions, runs, events and spans.
    await this.conversations.delete(userId, conversationId);
  }

  async getMessages(userId: string, conversationId: string) {
    const conversation = await this.conversations.getById(userId, conversationId);
    const session = await openSession(userId, conversation.sessionId, conversation.sessionFilePath);
    // Cap history at admission so replay cannot duplicate an in-progress message.
    const { through, ...state } = await this.runs.historyBoundary(userId, conversationId, session.descriptor.id);
    const messages = await getSessionRepository().transcript(userId, session.descriptor.id, through);
    return { messages, ...state };
  }

  events(run: RunKey, after: number) {
    return this.runs.page(run, after);
  }

  recoverInterrupted() {
    return this.runs.reap();
  }

  async abortRun(userId: string, conversationId: string, runId?: string) {
    await this.conversations.getById(userId, conversationId);
    const cancelled = await this.runs.cancel(userId, conversationId, runId);
    if (runId && !cancelled) throw new ApiError(409, 'Run has ended', 'STALE_RUN');
    const local = getActiveRuntime(conversationId);
    if (local && local.runId === cancelled) local.runtime.abort();
  }

  async steerRun(userId: string, conversationId: string, message: string, runId?: string) {
    await this.conversations.getById(userId, conversationId);
    const runtime = getActiveRuntime(conversationId);
    if (!runtime) throw new ApiError(409, 'No active run', 'NO_ACTIVE_RUN');
    if (runId && runtime.runId !== runId) throw new ApiError(409, 'Run has ended', 'STALE_RUN');
    runtime.runtime.steer(message);
  }

  async decideTool(
    userId: string,
    conversationId: string,
    toolCallId: string,
    approved: boolean,
    runId?: string,
  ) {
    await this.conversations.getById(userId, conversationId);
    const active = await this.runs.active(userId, conversationId);
    if (runId && active?.id !== runId) throw new ApiError(409, 'Run has ended', 'STALE_RUN');
    if (active) return this.runs.decide(active, toolCallId, approved);
    const runtime = getActiveRuntime(conversationId);
    if (!runtime) throw new ApiError(409, 'No active run', 'NO_ACTIVE_RUN');
    await runtime.approvals.decide(
      conversationId,
      toolCallId,
      approved,
      approved ? undefined : '学生拒绝了这次工具调用',
    );
  }

  async submit(userId: string, conversationId: string, input: ChatStreamInput) {
    const conversation = await this.conversations.getById(userId, conversationId);
    await openSession(userId, conversation.sessionId, conversation.sessionFilePath);
    const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const { run, kind } = await submitRun({
      admit: () => this.runs.admit(userId, conversationId, input.requestId, digest),
      store: this.runs,
      prepare: (key) => this.createMessageRun(key, input),
      trace: traceRun,
      errorRecord: (error, phase) => ({
        type: 'error',
        data: phase === 'setup'
          ? { code: 'RUN_SETUP_FAILED', error: 'Unable to prepare the request', category: 'provider' }
          : streamError(error, phase === 'provider' ? 'provider' : 'network'),
      }),
      onBackgroundError: () => console.warn('Chat execution lost its storage lease'),
    });
    if (kind === 'busy') throw new ApiError(409, 'Conversation is busy', 'RUN_ACTIVE');
    if (kind === 'conflict') throw new ApiError(409, 'Request id was reused', 'REQUEST_CONFLICT');
    return run;
  }

  private async createMessageRun(run: RunKey, input: ChatStreamInput): Promise<RunExecution> {
    const { userId, conversationId } = run;
    const conversation = await this.conversations.getById(userId, conversationId);
    const attachments = await this.attachments.listForConversation(
      userId,
      conversationId,
      input.attachmentIds,
    );
    if (attachments.some((attachment) => attachment.status !== 'ready')) {
      throw new ApiError(
        409,
        'One or more attachments have not finished uploading',
        'ATTACHMENT_NOT_READY',
      );
    }
    if (input.knowledgeBaseId && !this.options.knowledgeBaseQueryer) {
      throw new ApiError(503, 'Knowledge base search is temporarily unavailable', 'RAG_SIDECAR_UNAVAILABLE');
    }

    const images: ImageContent[] = [];
    for (const attachment of attachments) {
      if (!attachment.contentType.startsWith('image/')) continue;
      const data = await readUploadedObject(attachment.fileKey);
      images.push({
        type: 'image',
        data: data.toString('base64'),
        mimeType: attachment.contentType,
      });
    }

    const documents = attachments.filter(
      (attachment) => attachment.contentType === 'application/pdf',
    );
    const prompt = documents.length
      ? `${input.message}\n\n已附加文件：${documents.map((attachment) => attachment.filename).join('、')}。当前版本不会自动读取 PDF 正文，请根据学生提供的文字继续，并在需要正文时明确询问。`
      : input.message;
    let entry;
    try {
      entry = await getOrCreateRuntime(userId, conversation, input.model, {
        ...(input.knowledgeBaseId ? { knowledgeBaseId: input.knowledgeBaseId } : {}),
        ...(this.options.knowledgeBaseQueryer ? { knowledgeBaseQueryer: this.options.knowledgeBaseQueryer } : {}),
        ...(this.options.classroomToolAdapter ? { classroomToolAdapter: this.options.classroomToolAdapter } : {}),
      });
    } catch (error) {
      if (error instanceof UnsupportedThinkingLevelError) {
        throw new ApiError(400, error.message, 'UNSUPPORTED_THINKING_LEVEL');
      }
      throw error;
    }

    return {
      abort: () => entry.runtime.abort(),
      close: () => closeRuntime(conversationId, entry.runtime),
      beforeStart: async () => {
        await this.memory?.appendEvent(userId, {
          surface: 'chat',
          kind: 'message',
          payload: { role: 'user', content: input.message, conversationId },
          sourceType: 'conversation',
          sourceId: conversationId,
        }).catch(() => undefined);
      },
      start: async (listener) => {
        if (!conversation.title) {
          const initialized = await this.conversations.initializeFallbackTitle(
            userId, conversationId, fallbackTitle(input.message),
          );
          if (initialized) void this.generateAutoTitle(userId, conversationId, input.message).catch(() => undefined);
        }
        const result = await entry.runtime.run(prompt, listener, images);
        if (result.status === 'completed') {
          await this.memory?.appendEvent(userId, {
            surface: 'chat',
            kind: 'response',
            payload: { message: boundedMessagePayload(result.message), conversationId },
            sourceType: 'conversation',
            sourceId: conversationId,
          }).catch(() => undefined);
        }
        return result;
      },
    };
  }
}

type StreamErrorCategory = 'provider' | 'tool' | 'mcp' | 'approval' | 'network';

const runFailures = {
  run_timeout: '本轮执行已超时，请检查已经完成的步骤',
  max_turns: '本轮执行已达到步骤上限，请缩小任务范围',
  repeated_tool_call: '工具多次重复调用，本轮已停止',
  output_truncated: '回答达到输出长度上限，可以接着提问让老师继续',
  model_rate_limit: '模型服务繁忙，请稍后再试',
  model_auth: '模型凭据不可用，请检查模型设置',
  model_timeout: '模型请求超时，请稍后再试',
  model_unavailable: '模型服务暂时不可用',
  model_error: '模型请求未完成',
  context_overflow: '当前模型容纳不下这些内容，请减少材料或选择更大上下文的模型',
};

function streamError(error: unknown, fallback: StreamErrorCategory = 'network') {
  if (typeof error === 'string' && Object.hasOwn(runFailures, error)) {
    return {
      code: error, error: runFailures[error as keyof typeof runFailures], category: 'provider',
      retryable: ['model_rate_limit', 'model_timeout', 'model_unavailable', 'model_error'].includes(error),
    };
  }
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
  const category: StreamErrorCategory = code === 'mcp_error'
    ? 'mcp'
    : code === 'approval_required' || code === 'approval_rejected' || code === 'approval_timed_out'
      ? 'approval'
      : code === 'timed_out' || code === 'cancelled' || code === 'execution_failed' || code?.startsWith('read_')
        ? 'tool'
        : code === 'provider_error'
          ? 'provider'
          : fallback;
  return {
    error: category === 'provider' ? '模型请求未完成' : '当前请求未能完成',
    code: code ?? `STREAM_${category.toUpperCase()}_ERROR`,
    category,
    retryable: category !== 'approval',
  };
}
