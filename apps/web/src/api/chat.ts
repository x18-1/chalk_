import { ApiRequestError, apiJson, apiUrl } from './client';

export type Conversation = {
  id: string;
  title: string | null;
  titleSource: 'fallback' | 'auto' | 'manual';
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  activeRunId?: string | null;
};

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ModelRef = { providerId: string; modelId: string };
export type ModelSelection = ModelRef & { thinkingLevel: ThinkingLevel };
export type ChatModel = { providerId: string; id: string; name: string };
export type ChatMessage = Record<string, unknown>;
export type CompletedChatMessage = { role?: unknown; content?: unknown; stopReason?: unknown; timestamp?: unknown };
export type ChatStreamInput = {
  message: string;
  model?: ModelSelection;
  attachmentIds?: string[];
  knowledgeBaseId?: string;
};
export type ChatStreamEvent = { type: string; data: Record<string, unknown> & { message?: CompletedChatMessage } };

function conversationPath(id?: string) {
  return id ? `/chat/${encodeURIComponent(id)}` : '/chat';
}

export type ChatSnapshot = {
  messages: ChatMessage[];
  activeRun?: { id: string };
  interruptedRun?: { id: string };
};
export type ChatRunSource = { input: ChatStreamInput } | { runId: string };

type RunObserver = {
  onEvent: (event: ChatStreamEvent) => void;
  onSnapshot: (snapshot: ChatSnapshot, unsent?: ChatStreamInput) => void;
  onConnectionChange: (reconnecting: boolean) => void;
};

async function messages(id: string, signal: AbortSignal = new AbortController().signal) {
  const read = () => apiJson<ChatSnapshot>(`${conversationPath(id)}/messages`, { signal, cache: 'no-store' });
  try {
    return await read();
  } catch (error) {
    if (signal.aborted || !(error instanceof TypeError)) throw error;
    await waitToReconnect(500, signal);
    signal.throwIfAborted();
    return read();
  }
}

function waitToReconnect(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, delay);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      globalThis.removeEventListener?.('online', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
    globalThis.addEventListener?.('online', finish, { once: true });
  });
}

async function* readEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const type = frame.match(/^event: *(.+)$/m)?.[1];
        const data = [...frame.matchAll(/^data: *(.*)$/gm)].map((match) => match[1]).join('\n');
        if (!type || !data) continue; // Heartbeats and comments carry no events.
        const id = frame.match(/^id: *(\d+)$/m)?.[1];
        yield { type, data: JSON.parse(data) as ChatStreamEvent['data'], id: id ? Number(id) : undefined };
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function openStream(id: string, runId: string | undefined, cursor: number | undefined, input: string | undefined, signal: AbortSignal) {
  const path = runId ? `/runs/${encodeURIComponent(runId)}/events` : '/stream';
  const headers = new Headers({ Accept: 'text/event-stream' });
  if (!runId) headers.set('Content-Type', 'application/json');
  if (cursor !== undefined) headers.set('Last-Event-ID', String(cursor));
  const response = await fetch(apiUrl(conversationPath(id) + path), {
    method: runId ? 'GET' : 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers,
    body: runId ? undefined : input,
    signal,
  });
  if (!response.ok || !response.body) {
    const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
    throw new ApiRequestError(response.status, body.error ?? '对话请求失败', body.code);
  }
  return response.body;
}

async function stream(id: string, source: ChatRunSource, observer: RunObserver, signal: AbortSignal) {
  // A lost response before run_started is ambiguous. All POST attempts must
  // share the same idempotency key, even if the first run has already ended.
  const input = 'input' in source ? JSON.stringify({ ...source.input, requestId: crypto.randomUUID() }) : undefined;
  let runId = 'runId' in source ? source.runId : undefined;
  let cursor: number | undefined;
  let retries = 0;
  let refresh = false;
  let unsent: ChatStreamInput | undefined;
  while (!signal.aborted) {
    try {
      if (refresh) {
        const snapshot = await messages(id, signal);
        if (signal.aborted) return;
        if (!snapshot.activeRun && runId && !snapshot.interruptedRun) {
          // History contains committed messages but no terminal error payload.
          // Read the tail of this exact run, including failures during the gap.
          const tail = await openStream(id, runId, cursor, undefined, signal);
          for await (const event of readEvents(tail)) {
            if (signal.aborted) return;
            if (event.type !== 'result' && event.type !== 'error') continue;
            observer.onSnapshot(snapshot);
            if (event.type === 'error') observer.onEvent(event);
            return;
          }
          throw new TypeError('运行结果尚未送达');
        }
        if (!snapshot.activeRun || snapshot.activeRun.id !== runId || cursor === undefined) {
          observer.onSnapshot(snapshot, unsent);
          unsent = undefined;
          runId = snapshot.activeRun?.id;
          cursor = undefined;
          if (!runId) return;
        }
      }
      const replay = Boolean(runId);
      const body = await openStream(id, runId, cursor, input, signal);
      observer.onConnectionChange(false);
      for await (const event of readEvents(body)) {
        if (signal.aborted) return;
        if (event.id !== undefined && cursor !== undefined && event.id <= cursor) continue;
        if (event.type === 'run_started' && typeof event.data.runId === 'string') runId = event.data.runId;
        observer.onEvent(event);
        cursor = event.id;
        retries = 0;
        if (event.type === 'result' || event.type === 'error') return;
        // Make quick tools visible on the original live stream only.
        if (!replay && (event.type === 'tool_started' || event.type === 'tool_pending')) {
          await new Promise((resolve) => setTimeout(resolve, 450));
        }
      }
      // EOF without result/error means the observer disconnected.
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiRequestError) {
        if (error.status === 409 && error.code === 'RUN_ACTIVE' && !runId && 'input' in source) {
          // A different device won admission. Attach to its run without
          // silently submitting the student's new draft as a second turn.
          unsent = source.input;
          refresh = true;
        } else if (error.status < 500 && error.status !== 408) throw error;
      } else if (!(error instanceof TypeError || error instanceof DOMException)) {
        throw error;
      }
    }
    if (signal.aborted) return;
    refresh ||= Boolean(runId);
    observer.onConnectionChange(true);
    await waitToReconnect(Math.min(500 * 2 ** retries++, 10_000), signal);
  }
}

// The server keeps a legacy fallback to the latest run. A Web control must
// always target the exact run the student saw, even if admission is delayed.
function control(id: string, runId: string, action: 'abort' | 'approve' | 'steer', fields = {}) {
  if (!runId?.trim()) throw new Error('Missing runId for chat control');
  return apiJson<{ ok: true }>(`${conversationPath(id)}/${action}`, {
    method: 'POST',
    body: JSON.stringify({ ...fields, runId }),
  });
}

export const chatApi = {
  list(signal?: AbortSignal) {
    return apiJson<{ conversations: Conversation[] }>('/chat', { cache: 'no-store', signal });
  },

  create() {
    return apiJson<{ conversation: Conversation }>('/chat', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  get(id: string) {
    return apiJson<{ conversation: Conversation }>(conversationPath(id));
  },

  messages,

  rename(id: string, title: string) {
    return apiJson<{ conversation: Conversation }>(conversationPath(id), {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  },

  delete(id: string) {
    return apiJson<{ ok: true }>(conversationPath(id), { method: 'DELETE' });
  },

  abort(id: string, runId: string) {
    return control(id, runId, 'abort');
  },

  approve(id: string, toolCallId: string, approved: boolean, runId: string) {
    return control(id, runId, 'approve', { toolCallId, approved });
  },

  steer(id: string, message: string, runId: string) {
    return control(id, runId, 'steer', { message });
  },

  stream,
};
