import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatApi, type ChatSnapshot, type ChatStreamEvent } from '../src/api/chat';
import { ApiRequestError } from '../src/api/client';

function events(...frames: string[]) {
  return new Response(new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(frames.join(''));
      // Split inside both UTF-8 code points and frame delimiters.
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

function observer() {
  const log: string[] = [];
  return {
    log,
    onConnectionChange(reconnecting: boolean) { if (reconnecting) log.push('offline'); },
    onSnapshot(snapshot: ChatSnapshot) { log.push(`snapshot:${snapshot.messages.length}`); },
    onEvent(event: ChatStreamEvent) { log.push(String(event.data.delta ?? event.type)); },
  };
}

test('resumes after the last complete frame and ignores a repeated event', async (t) => {
  const calls: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(new Request(url, init));
    if (calls.length === 1) return events(
      ': keep-alive\r\n\r\nid: 1\r\nevent: run_started\r\ndata: {"runId":"r1"}\r\n\r\n',
      'event: text_delta\nid: 2\ndata: {"delta":"先"}\n\nid: 3\nevent: text_delta\ndata: {"delta":"后',
    );
    if (calls.length === 2) return Response.json({ messages: [], activeRun: { id: 'r1' } });
    return events(
      'id: 2\nevent: text_delta\ndata: {"delta":"先"}\n\n',
      'id: 3\nevent: text_delta\ndata: {"delta":"后"}\n\n',
      'id: 4\nevent: result\ndata: {}\n\n',
    );
  });
  const output = observer();
  await chatApi.stream('c', { input: { message: '问题' } }, output, new AbortController().signal);
  assert.deepEqual(output.log, ['run_started', '先', 'offline', '后', 'result']);
  assert.deepEqual(calls.map((request) => [request.method, new URL(request.url).pathname]), [
    ['POST', '/chat/c/stream'], ['GET', '/chat/c/messages'], ['GET', '/chat/c/runs/r1/events'],
  ]);
  assert.equal(calls[2]!.headers.get('Last-Event-ID'), '2');
});

test('a lost POST acknowledgement retries with the same request ID', async (t) => {
  const ids: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    ids.push(JSON.parse(String(init.body)).requestId);
    if (ids.length === 1) throw new TypeError('offline');
    return events('event: result\ndata: {}\n\n');
  });
  await chatApi.stream('c', { input: { message: '问题' } }, observer(), new AbortController().signal);
  assert.equal(ids.length, 2);
  assert.match(ids[0]!, /^[a-f\d-]{36}$/);
  assert.equal(ids[0], ids[1]);
});

test('a run completed while disconnected replaces the partial reply with committed history', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/messages')) return Response.json({ messages: [{ role: 'assistant' }] });
    if (new Headers(init.headers).has('Last-Event-ID')) return events('id: 2\nevent: result\ndata: {}\n\n');
    return events('id: 1\nevent: text_delta\ndata: {"delta":"半句"}\n\n');
  });
  const output = observer();
  await chatApi.stream('c', { runId: 'r' }, output, new AbortController().signal);
  assert.deepEqual(output.log, ['半句', 'offline', 'snapshot:1']);
});

test('authorization errors stop the observer without retrying', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status: 403 }));
  await assert.rejects(chatApi.stream('c', { runId: 'r' }, observer(), new AbortController().signal), ApiRequestError);
  assert.equal(fetch.mock.callCount(), 1);
});

test('detaching during backoff never sends an abort or another stream request', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => events());
  const controller = new AbortController();
  const output = observer();
  output.onConnectionChange = (offline) => { if (offline) queueMicrotask(() => controller.abort()); };
  await chatApi.stream('c', { runId: 'r' }, output, controller.signal);
  assert.equal(fetch.mock.callCount(), 1);
});

test('a competing device retains the unsent question and attaches to the active reply', async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(new URL(url).pathname);
    if (url.endsWith('/stream')) return Response.json({ code: 'RUN_ACTIVE' }, { status: 409 });
    if (url.endsWith('/messages')) return Response.json({ messages: [], activeRun: { id: 'other' } });
    return events('id: 1\nevent: result\ndata: {}\n\n');
  });
  let draft: string | undefined;
  await chatApi.stream('c', { input: { message: '另一个问题' } }, {
    ...observer(),
    onSnapshot(_snapshot, unsent) { draft = unsent?.message; },
  }, new AbortController().signal);
  assert.equal(draft, '另一个问题');
  assert.deepEqual(calls, ['/chat/c/stream', '/chat/c/messages', '/chat/c/runs/other/events']);
});

test('a rejected attachment is surfaced instead of attaching to an unrelated run', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 'ATTACHMENT_NOT_READY' }, { status: 409 }));
  await assert.rejects(chatApi.stream('c', { input: { message: '文件' } }, observer(), new AbortController().signal), ApiRequestError);
  assert.equal(fetch.mock.callCount(), 1);
});

test('a lost terminal error survives the transition to committed history', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/messages')) return Response.json({ messages: [{ role: 'user' }] });
    if (new Headers(init.headers).has('Last-Event-ID')) {
      return events('id: 2\nevent: error\ndata: {"code":"RUN_INTERRUPTED","retryable":false}\n\n');
    }
    return events('id: 1\nevent: run_started\ndata: {"runId":"r"}\n\n');
  });
  const output = observer();
  await chatApi.stream('c', { input: { message: '问题' } }, output, new AbortController().signal);
  assert.deepEqual(output.log, ['run_started', 'offline', 'snapshot:1', 'error']);
});

test('all Web controls require a confirmed run before sending requests', async (t) => {
  const bodies: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    bodies.push(init.body && JSON.parse(String(init.body)));
    return Response.json({ ok: true });
  });
  await chatApi.approve('c', 'tool', false, 'first');
  await chatApi.steer('c', '继续', 'first');
  await chatApi.abort('c', 'first');
  assert.throws(() => chatApi.abort('c', ''), /runId/);
  assert.throws(() => chatApi.approve('c', 'tool', true, ''), /runId/);
  assert.throws(() => chatApi.steer('c', '继续', '  '), /runId/);
  assert.deepEqual(bodies, [
    { toolCallId: 'tool', approved: false, runId: 'first' },
    { message: '继续', runId: 'first' },
    { runId: 'first' },
  ]);
});

test('a transient snapshot read failure can recover without posting another message', async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(url.endsWith('/messages'));
    assert.equal(init.method, undefined);
    if (++attempts === 1) throw new TypeError('offline');
    return Response.json({ messages: [], activeRun: { id: 'r' } });
  });
  assert.equal((await chatApi.messages('c')).activeRun?.id, 'r');
  assert.equal(attempts, 2);
});
