import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApi } from '../../src/app';
import { loadConfig } from '../../src/config';
import { closeDb, getDb } from '../../src/db/client';
import {
  createAgentRunObservationsDal,
  createAttachmentsDal,
  createSubagentRunsDal,
} from '../../src/db/dal';
import { OwnershipError } from '../../src/db/errors';
import { createReadSkillTool, withRun } from '@chalk/agent-harness';
import { runtimeSkills } from '../../src/agent/user-tools';
import { createUserSkillsDal } from '../../src/db/dal/user-skills';
import { createAgentSettingsDal } from '../../src/db/dal/agent-settings';
import { createAgentRunsDal } from '../../src/db/dal/agent-runs';
import { agentRuns, agentToolCalls, authUsers, conversations, memoryEntries } from '../../src/db/schema';
import {
  closeRuntime,
  createSession,
  deleteSession,
  getOrCreateRuntime,
  openSession,
} from '../../src/agent/runtime-manager';

const developmentAdmin = { email: 'admin@qq.com', password: 'admin123' };
const developmentUser = { email: 'user@qq.com', password: 'user123' };
let sessionRoot: string;
let app: Awaited<ReturnType<typeof buildApi>>;
let userId: string;
let cookie: string;
let apiBaseUrl: string;
let providerBaseUrl: string;
let providerServer: Server;
let fixtureProviderId: string;
const delegatedSkill = 'reading-' + randomUUID().slice(0, 8);
const privateSkill = 'writing-' + randomUUID().slice(0, 8);
const providerRequests: Array<Record<string, unknown>> = [];
const mediaEnvironment: NodeJS.ProcessEnv = {};
let notifyHangingRuntimeStarted: (() => void) | undefined;
let hangNextProviderResponse = false;

function responseCookie(value: string | string[] | undefined) {
  const first = Array.isArray(value) ? value[0] : value;
  return first?.split(';', 1)[0] ?? '';
}

function sseChunk(data: unknown) {
  return `data: ${JSON.stringify(data)}\n\n`;
}

function streamFixtureResponse(
  response: import('node:http').ServerResponse,
  chunks: Array<Record<string, unknown>>,
) {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
  });
  for (const chunk of chunks) response.write(sseChunk(chunk));
  response.end('data: [DONE]\n\n');
}

async function readJsonRequest(request: import('node:http').IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

function createFixtureProviderServer() {
  return createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    const body = await readJsonRequest(request);
    providerRequests.push(body);
    const messages = Array.isArray(body.messages) ? body.messages as Array<Record<string, unknown>> : [];
    const latestUserIndex = messages.reduce(
      (latest, message, index) => message.role === 'user' ? index : latest,
      -1,
    );
    const hasToolResult = latestUserIndex >= 0
      && messages.slice(latestUserIndex + 1).some((message) => message.role === 'tool');
    const latestUser = latestUserIndex >= 0 ? messages[latestUserIndex] : undefined;
    const userText = typeof latestUser?.content === 'string'
      ? latestUser.content
      : JSON.stringify(latestUser?.content ?? '');
    const id = `fixture-${providerRequests.length}`;

    if (hangNextProviderResponse) {
      hangNextProviderResponse = false;
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
      });
      response.write(sseChunk({
        id,
        model: 'fixture-model',
        choices: [{
          index: 0,
          delta: { role: 'assistant', reasoning_content: '等待宿主关闭当前运行。' },
          finish_reason: null,
        }],
      }));
      notifyHangingRuntimeStarted?.();
      notifyHangingRuntimeStarted = undefined;
      return;
    }

    if (userText.includes('Provider 错误分类')) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'fixture provider rejected the request' } }));
      return;
    }

    if (!hasToolResult && (userText.includes('委派阅读练习') || userText.includes('独立阅读练习'))) {
      const child = userText.includes('独立阅读练习');
      const delegate = userText.includes('允许使用阅读指南');
      if (!child || userText.includes(delegatedSkill)) {
        const action = child
          ? { name: 'read_skill', arguments: JSON.stringify({ name: delegatedSkill }) }
          : { name: 'run_subagent', arguments: JSON.stringify(delegate
            ? { task: '独立阅读练习 ' + delegatedSkill, skills: [delegatedSkill] }
            : { task: '独立阅读练习' }) };
        streamFixtureResponse(response, [
          { id, model: 'fixture-model', choices: [{ index: 0, finish_reason: null, delta: {
            role: 'assistant',
            tool_calls: [{ index: 0, id: 'skill-call-' + id, type: 'function', function: action }],
          } }] },
          { id, model: 'fixture-model', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
        ]);
        return;
      }
    }

    if (userText.includes('审批链路') && !hasToolResult) {
      streamFixtureResponse(response, [
        {
          id,
          model: 'fixture-model',
          choices: [{
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [{
                index: 0,
                id: 'http-approval-call',
                type: 'function',
                function: {
                  name: 'rename_current_conversation',
                  arguments: '{"title":"审批后的学习会话"}',
                },
              }],
            },
            finish_reason: null,
          }],
        },
        {
          id,
          model: 'fixture-model',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        },
      ]);
      return;
    }

    streamFixtureResponse(response, [
      {
        id,
        model: 'fixture-model',
        choices: [{
          index: 0,
          delta: {
            role: 'assistant',
            reasoning_content: hasToolResult ? '先确认工具结果，再给下一步。' : '先检查学生给出的条件。',
          },
          finish_reason: null,
        }],
      },
      {
        id,
        model: 'fixture-model',
        choices: [{
          index: 0,
          delta: { content: hasToolResult ? '工具已确认，先圈出题目中的重复对象。' : '先写出一个已知关系。' },
          finish_reason: null,
        }],
      },
      {
        id,
        model: 'fixture-model',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      },
    ]);
  });
}

async function consumeSse(
  response: Response,
  onEvent?: (type: string, data: Record<string, unknown>) => void,
) {
  if (!response.body) throw new Error('Missing SSE response body');
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const consume = (chunk: string) => {
    const match = chunk.match(/^(?:id: \d+\n)?event: ([^\n]+)\ndata: ([\s\S]+)$/);
    if (!match) return;
    const event = { type: match[1]!, data: JSON.parse(match[2]!) as Record<string, unknown> };
    events.push(event);
    onEvent?.(event.type, event.data);
  };
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    buffer += decoder.decode(result.value, { stream: true });
    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() ?? '';
    for (const chunk of chunks) consume(chunk);
  }
  if (buffer.trim()) consume(buffer);
  return events;
}

async function streamConversation(
  conversationId: string,
  message: string,
  onEvent?: (type: string, data: Record<string, unknown>) => void,
) {
  const response = await fetch(`${apiBaseUrl}/chat/${conversationId}/stream`, {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify({
      message,
      model: {
        providerId: fixtureProviderId,
        modelId: 'fixture-model',
        thinkingLevel: 'off',
      },
    }),
  });
  expect(response.status).toBe(200);
  return consumeSse(response, onEvent);
}

describe('API auth and chat interface', () => {
  beforeAll(async () => {
    providerServer = createFixtureProviderServer();
    await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
    providerBaseUrl = `http://127.0.0.1:${(providerServer.address() as AddressInfo).port}/v1`;
    sessionRoot = await mkdtemp(join(tmpdir(), 'chalk-api-test-'));
    process.env.DEV_ADMIN_EMAIL = developmentAdmin.email;
    process.env.DEV_ADMIN_PASSWORD = developmentAdmin.password;
    process.env.DEV_USER_EMAIL = developmentUser.email;
    process.env.DEV_USER_PASSWORD = developmentUser.password;
    process.env.SESSIONS_ROOT = join(sessionRoot, 'sessions');
    process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    app = await buildApi({
      mediaEnvironment,
      config: loadConfig({
        NODE_ENV: 'test',
        API_HOST: '127.0.0.1',
        API_PORT: '3011',
        WEB_ORIGIN: 'http://localhost:3000',
        SESSION_COOKIE_NAME: 'chalk_test_session',
        SESSION_COOKIE_SECURE: 'false',
        SESSION_TTL_DAYS: '1',
      }),
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    apiBaseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    const db = getDb();
    if (userId) {
      const rows = await db.select({ id: conversations.id, sessionId: conversations.sessionId })
        .from(conversations)
        .where(eq(conversations.userId, userId));
      await Promise.all(rows.map((row) => deleteSession(userId, row.sessionId).catch(() => undefined)));
      await db.delete(authUsers).where(eq(authUsers.id, userId));
    }
    await app.close();
    await new Promise<void>((resolve, reject) => providerServer.close((error) => error ? reject(error) : resolve()));
    await closeDb();
    await rm(sessionRoot, { recursive: true, force: true });
  });

  it('fails closed without a session cookie', async () => {
    const response = await app.inject({ method: 'GET', url: '/chat' });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ code: 'AUTH_REQUIRED' });
  });

  it('returns development roles and protects admin telemetry routes', async () => {
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: developmentAdmin.email, password: developmentAdmin.password },
    });
    expect(adminLogin.statusCode).toBe(200);
    expect(adminLogin.json().user).toMatchObject({
      email: developmentAdmin.email,
      role: 'admin',
    });
    const adminCookie = responseCookie(adminLogin.headers['set-cookie']);

    const adminSession = await app.inject({
      method: 'GET',
      url: '/auth/session',
      headers: { cookie: adminCookie },
    });
    expect(adminSession.json().user).toMatchObject({ role: 'admin' });
    const adminTelemetry = await app.inject({
      method: 'GET',
      url: '/telemetry/spans',
      headers: { cookie: adminCookie },
    });
    expect(adminTelemetry.statusCode).toBe(200);

    const userLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: developmentUser.email, password: developmentUser.password },
    });
    expect(userLogin.statusCode).toBe(200);
    expect(userLogin.json().user).toMatchObject({
      email: developmentUser.email,
      role: 'user',
    });
    const userTelemetry = await app.inject({
      method: 'GET',
      url: '/telemetry/spans',
      headers: { cookie: responseCookie(userLogin.headers['set-cookie']) },
    });
    expect(userTelemetry.statusCode).toBe(403);
    expect(userTelemetry.json()).toMatchObject({ code: 'FORBIDDEN' });
    const userConversationTelemetry = await app.inject({
      method: 'GET',
      url: '/telemetry/conversations',
      headers: { cookie: responseCookie(userLogin.headers['set-cookie']) },
    });
    expect(userConversationTelemetry.statusCode).toBe(403);
    expect(userConversationTelemetry.json()).toMatchObject({ code: 'FORBIDDEN' });

    for (const credentials of [
      { email: 'admin@chalk.local', password: 'admin123' },
      { email: 'user@chalk.local', password: 'user123' },
      { email: 'dev@chalk.local', password: 'chalk-dev-2026' },
    ]) {
      const legacyLogin = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: credentials,
      });
      expect(legacyLogin.statusCode).toBe(401);
    }

    for (const credentials of [
      { email: 'admin', password: 'admin123' },
      { email: 'user', password: 'user123' },
    ]) {
      const invalidIdentifierLogin = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: credentials,
      });
      expect(invalidIdentifierLogin.statusCode).toBe(400);
    }
  });

  it('logs in, exposes the session, and scopes conversations to the owner', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: developmentUser.email, password: developmentUser.password },
    });
    expect(login.statusCode).toBe(200);
    cookie = responseCookie(login.headers['set-cookie']);
    expect(cookie).toContain('chalk_test_session=');
    userId = login.json().user.id;

    const session = await app.inject({ method: 'GET', url: '/auth/session', headers: { cookie } });
    expect(session.statusCode).toBe(200);
    expect(session.json().user.id).toBe(userId);

    const created = await app.inject({ method: 'POST', url: '/chat', headers: { cookie }, payload: {} });
    expect(created.statusCode).toBe(201);
    const conversationId = created.json().conversation.id as string;

    const messages = await app.inject({ method: 'GET', url: `/chat/${conversationId}/messages`, headers: { cookie } });
    expect(messages.statusCode).toBe(200);
    expect(messages.json().messages).toEqual([]);

    const emptyJsonBody = await app.inject({
      method: 'DELETE',
      url: `/chat/${conversationId}`,
      headers: { cookie, 'content-type': 'application/json' },
    });
    expect(emptyJsonBody.statusCode).toBe(400);
    expect(emptyJsonBody.json()).toMatchObject({ code: 'INVALID_REQUEST' });

    const missingSession = await app.inject({ method: 'POST', url: '/chat', headers: { cookie }, payload: {} });
    expect(missingSession.statusCode).toBe(201);
    await deleteSession(userId, missingSession.json().conversation.sessionId);
    const missingSessionMessages = await app.inject({
      method: 'GET',
      url: `/chat/${missingSession.json().conversation.id}/messages`,
      headers: { cookie },
    });
    expect(missingSessionMessages.statusCode).toBe(404);
    expect(missingSessionMessages.json()).toMatchObject({ code: 'SESSION_NOT_FOUND' });

    const foreign = await app.inject({ method: 'GET', url: `/chat/${randomBytes(16).toString('hex')}`, headers: { cookie } });
    expect(foreign.statusCode).toBe(400);

    const missing = await app.inject({ method: 'GET', url: `/chat/00000000-0000-4000-8000-000000000000`, headers: { cookie } });
    expect(missing.statusCode).toBe(404);

    const foreignUser = (await getDb().insert(authUsers).values({ email: `foreign-${randomBytes(6).toString('hex')}@chalk.local` }).returning())[0]!;
    const foreignSession = await createSession(foreignUser.id);
    const foreignConversation = (await getDb().insert(conversations).values({
      userId: foreignUser.id,
      sessionId: foreignSession.descriptor.id,
      sessionFilePath: foreignSession.descriptor.path,
    }).returning())[0]!;
    const forbidden = await app.inject({ method: 'GET', url: `/chat/${foreignConversation.id}`, headers: { cookie } });
    expect(forbidden.statusCode).toBe(404);
    await expect(createAttachmentsDal(getDb()).create(userId, {
      conversationId: foreignConversation.id,
      fileKey: `${userId}/foreign-attachment`,
      filename: 'foreign.png',
      contentType: 'image/png',
      size: 1,
    })).rejects.toBeInstanceOf(OwnershipError);
    await expect(createSubagentRunsDal(getDb()).start(userId, {
      conversationId: foreignConversation.id,
      parentSessionId: 'parent',
      childSessionId: 'child',
      timeoutMs: 1_000,
    })).rejects.toBeInstanceOf(OwnershipError);
    const mismatchedSessionConversation = (await getDb().insert(conversations).values({
      userId,
      sessionId: foreignSession.descriptor.id,
      sessionFilePath: foreignSession.descriptor.path,
    }).returning())[0]!;
    const mismatchedSessionMessages = await app.inject({
      method: 'GET',
      url: `/chat/${mismatchedSessionConversation.id}/messages`,
      headers: { cookie },
    });
    expect(mismatchedSessionMessages.statusCode).toBe(404);
    expect(mismatchedSessionMessages.json()).toMatchObject({ code: 'SESSION_NOT_FOUND' });
    await getDb().delete(authUsers).where(eq(authUsers.id, foreignUser.id));
    await deleteSession(foreignUser.id, foreignSession.descriptor.id);
  });

  it('rejects a disallowed browser origin before mutating routes', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/chat',
      headers: { cookie, origin: 'https://attacker.example' },
      payload: {},
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'ORIGIN_NOT_ALLOWED' });
  });

  it('allows configured browser origins to preflight every mutating method', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await app.inject({
        method: 'OPTIONS',
        url: '/settings/model',
        headers: {
          origin: 'http://localhost:3000',
          'access-control-request-method': method,
          'access-control-request-headers': 'content-type',
        },
      });
      expect(response.statusCode).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe('http://localhost:3000');
      expect(response.headers['access-control-allow-methods']).toContain(method);
    }
  });

  it('only advertises credential removal for a user-stored credential', async () => {
    const saved = await app.inject({
      method: 'PUT',
      url: '/providers/anthropic/credential',
      headers: { cookie },
      payload: { apiKey: 'test-stored-anthropic-key' },
    });
    expect(saved.statusCode).toBe(200);

    const configured = await app.inject({ method: 'GET', url: '/providers', headers: { cookie } });
    expect(configured.statusCode).toBe(200);
    expect(configured.json().providers).toContainEqual(expect.objectContaining({
      id: 'anthropic',
      configured: true,
      canRemoveCredential: true,
    }));

    const removed = await app.inject({
      method: 'DELETE',
      url: '/providers/anthropic/credential',
      headers: { cookie },
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toMatchObject({ providerId: 'anthropic', canRemoveCredential: false });

    const afterRemoval = await app.inject({ method: 'GET', url: '/providers', headers: { cookie } });
    expect(afterRemoval.statusCode).toBe(200);
    expect(afterRemoval.json().providers).toContainEqual(expect.objectContaining({
      id: 'anthropic',
      canRemoveCredential: false,
    }));
  });

  it('persists a supported thinking level and rejects an unsupported one', async () => {
    const customModel = {
      id: 'test-chat-model',
      name: 'Test Chat Model',
      reasoning: false,
      input: ['text', 'image'],
      contextWindow: 128_000,
      maxTokens: 8_192,
      cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 },
    };
    const created = await app.inject({
      method: 'POST',
      url: '/providers/custom',
      headers: { cookie },
      payload: {
        name: 'Test OpenAI-compatible provider',
        baseUrl: 'https://models.example.test/v1',
        apiKey: 'test-api-key',
        models: [customModel],
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().provider).toMatchObject({
      name: 'Test OpenAI-compatible provider',
      configured: true,
      canRemoveCredential: true,
      models: [customModel],
    });
    expect(JSON.stringify(created.json())).not.toContain('test-api-key');
    const providerId = created.json().provider.id as string;

    const customProviders = await app.inject({ method: 'GET', url: '/providers/custom', headers: { cookie } });
    expect(customProviders.statusCode).toBe(200);
    expect(customProviders.json().providers).toContainEqual(expect.objectContaining({
      id: providerId,
      canRemoveCredential: true,
      models: [customModel],
    }));

    const models = await app.inject({ method: 'GET', url: `/models?provider=${providerId}`, headers: { cookie } });
    expect(models.statusCode).toBe(200);
    expect(models.json().models).toContainEqual(expect.objectContaining({
      ...customModel,
      providerId,
      thinkingLevels: ['off'],
    }));

    const saved = await app.inject({
      method: 'PUT',
      url: '/settings/model',
      headers: { cookie },
      payload: { providerId, modelId: 'test-chat-model', thinkingLevel: 'off' },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().defaultModel).toEqual({
      providerId,
      modelId: 'test-chat-model',
      thinkingLevel: 'off',
    });

    const settings = await app.inject({ method: 'GET', url: '/settings', headers: { cookie } });
    expect(settings.statusCode).toBe(200);
    expect(settings.json().defaultModel).toEqual(saved.json().defaultModel);

    const conversationResponse = await app.inject({
      method: 'POST',
      url: '/chat',
      headers: { cookie },
      payload: {},
    });
    const conversation = conversationResponse.json().conversation;
    const runtime = await getOrCreateRuntime(userId, conversation);
    expect(runtime.model).toEqual(saved.json().defaultModel);
    await closeRuntime(conversation.id);

    const unsupported = await app.inject({
      method: 'PUT',
      url: '/settings/model',
      headers: { cookie },
      payload: { providerId, modelId: 'test-chat-model', thinkingLevel: 'high' },
    });
    expect(unsupported.statusCode).toBe(400);
    expect(unsupported.json()).toMatchObject({ code: 'UNSUPPORTED_THINKING_LEVEL' });
  });

  it('persists owner-scoped generation and browser speech capability settings', async () => {
    const anonymous = await app.inject({ method: 'GET', url: '/settings/capabilities' });
    expect(anonymous.statusCode).toBe(401);

    const initial = await app.inject({ method: 'GET', url: '/settings/capabilities', headers: { cookie } });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({
      image: null,
      video: null,
      speech: {
        adapter: 'browser',
        language: 'zh-CN',
        voiceUri: null,
        rate: 0.95,
        volume: 1,
      },
    });

    const unconfigured = await app.inject({
      method: 'PUT',
      url: '/settings/capabilities',
      headers: { cookie },
      payload: {
        image: { providerId: 'seedream', modelId: 'doubao-seedream-4-5-251128' },
      },
    });
    expect(unconfigured.statusCode).toBe(409);
    expect(unconfigured.json()).toMatchObject({ code: 'MEDIA_PROVIDER_NOT_CONFIGURED' });

    for (const credential of [
      { capability: 'image', providerId: 'seedream', modelId: 'doubao-seedream-4-5-251128' },
      { capability: 'video', providerId: 'seedance', modelId: 'doubao-seedance-1-5-pro-251215' },
    ]) {
      const configured = await app.inject({
        method: 'PUT',
        url: `/media/providers/${credential.capability}/${credential.providerId}/credential`,
        headers: { cookie },
        payload: { apiKey: `test-${credential.capability}-key`, settings: { modelId: credential.modelId } },
      });
      expect(configured.statusCode).toBe(200);
    }

    const saved = await app.inject({
      method: 'PUT',
      url: '/settings/capabilities',
      headers: { cookie },
      payload: {
        image: { providerId: 'seedream', modelId: 'doubao-seedream-4-5-251128' },
        video: {
          providerId: 'seedance',
          modelId: 'doubao-seedance-1-5-pro-251215',
          durationSeconds: 5,
          resolution: '720p',
        },
        speech: {
          adapter: 'browser',
          language: 'zh-CN',
          voiceUri: 'test-zh-voice',
          rate: 1.1,
          volume: 0.8,
        },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      image: { providerId: 'seedream', modelId: 'doubao-seedream-4-5-251128' },
      video: {
        providerId: 'seedance',
        modelId: 'doubao-seedance-1-5-pro-251215',
        durationSeconds: 5,
        resolution: '720p',
      },
      speech: {
        adapter: 'browser',
        language: 'zh-CN',
        voiceUri: 'test-zh-voice',
        rate: 1.1,
        volume: 0.8,
      },
    });

    const removedVideo = await app.inject({
      method: 'DELETE',
      url: '/media/providers/video/seedance/credential',
      headers: { cookie },
    });
    expect(removedVideo.statusCode).toBe(200);
    const afterRemoval = await app.inject({ method: 'GET', url: '/settings/capabilities', headers: { cookie } });
    expect(afterRemoval.statusCode).toBe(200);
    expect(afterRemoval.json()).toMatchObject({
      image: { providerId: 'seedream', modelId: 'doubao-seedream-4-5-251128' },
      video: null,
    });

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: developmentAdmin.email, password: developmentAdmin.password },
    });
    const adminSettings = await app.inject({
      method: 'GET',
      url: '/settings/capabilities',
      headers: { cookie: responseCookie(adminLogin.headers['set-cookie']) },
    });
    expect(adminSettings.statusCode).toBe(200);
    expect(adminSettings.json()).toMatchObject({ image: null, video: null });
  });

  it('aborts an active Agent Run when its runtime is closed', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: developmentUser,
    });
    const runtimeCookie = responseCookie(login.headers['set-cookie']);
    const runtimeUserId = login.json().user.id as string;
    const provider = await app.inject({
      method: 'POST',
      url: '/providers/custom',
      headers: { cookie: runtimeCookie },
      payload: {
        name: `Runtime close fixture ${Date.now()}`,
        baseUrl: providerBaseUrl,
        apiKey: 'fixture-key',
        models: [{
          id: 'runtime-close-model',
          name: 'Runtime Close Model',
          reasoning: false,
          input: ['text'],
          contextWindow: 128_000,
          maxTokens: 8_192,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }],
      },
    });
    const runtimeProviderId = provider.json().provider.id as string;
    const conversationResponse = await app.inject({
      method: 'POST',
      url: '/chat',
      headers: { cookie: runtimeCookie },
      payload: {},
    });
    const conversation = conversationResponse.json().conversation;
    const entry = await getOrCreateRuntime(runtimeUserId, conversation, {
      providerId: runtimeProviderId,
      modelId: 'runtime-close-model',
      thinkingLevel: 'off',
    });
    const runtimeStarted = new Promise<void>((resolve) => {
      notifyHangingRuntimeStarted = resolve;
    });
    hangNextProviderResponse = true;
    const run = entry.runtime.run('关闭 runtime 中止执行');

    try {
      await Promise.race([
        runtimeStarted,
        run.then((result) => { throw new Error(`Agent Run finished before fixture started: ${result.status}`); }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('fixture runtime did not start')), 2_000)),
      ]);
      await Promise.race([
        closeRuntime(conversation.id),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('runtime close did not finish')), 2_000)),
      ]);

      const result = await Promise.race([
        run,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Agent Run did not abort')), 2_000)),
      ]);
      expect(result).toMatchObject({ status: 'aborted' });
    } finally {
      hangNextProviderResponse = false;
      notifyHangingRuntimeStarted = undefined;
      await closeRuntime(conversation.id);
    }
    const deleted = await app.inject({
      method: 'DELETE',
      url: `/chat/${conversation.id}`,
      headers: { cookie: runtimeCookie },
    });
    expect(deleted.statusCode).toBe(200);
  }, 10_000);

  it('uses deployment Ark credentials without exposing them or requiring a user copy', async () => {
    mediaEnvironment.ARK_API_KEY = 'environment-ark-key';
    try {
      const adminLogin = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: developmentAdmin.email, password: developmentAdmin.password },
      });
      const adminCookie = responseCookie(adminLogin.headers['set-cookie']);

      const providers = await app.inject({ method: 'GET', url: '/media/providers', headers: { cookie: adminCookie } });
      expect(providers.statusCode).toBe(200);
      const body = providers.json();
      expect(body.image).toContainEqual(expect.objectContaining({
        id: 'seedream',
        configured: true,
        credentialSource: 'environment',
        canRemoveCredential: false,
      }));
      expect(body.video).toContainEqual(expect.objectContaining({
        id: 'seedance',
        configured: true,
        credentialSource: 'environment',
        canRemoveCredential: false,
      }));
      expect(providers.body).not.toContain('environment-ark-key');

      const saved = await app.inject({
        method: 'PUT',
        url: '/settings/capabilities',
        headers: { cookie: adminCookie },
        payload: {
          image: { providerId: 'seedream', modelId: 'doubao-seedream-4-5-251128' },
          video: {
            providerId: 'seedance',
            modelId: 'doubao-seedance-1-5-pro-251215',
            durationSeconds: 5,
            resolution: '720p',
          },
        },
      });
      expect(saved.statusCode).toBe(200);

      const cleared = await app.inject({
        method: 'PUT',
        url: '/settings/capabilities',
        headers: { cookie: adminCookie },
        payload: { image: null, video: null },
      });
      expect(cleared.statusCode).toBe(200);
    } finally {
      delete mediaEnvironment.ARK_API_KEY;
    }
  });

  it('advertises only real tools and runs approved title changes', async () => {
    const provider = await app.inject({
      method: 'POST',
      url: '/providers/custom',
      headers: { cookie },
      payload: {
        name: 'Local tool fixture',
        baseUrl: providerBaseUrl,
        apiKey: 'fixture-key',
        models: [{
          id: 'fixture-model',
          name: 'Fixture Model',
          reasoning: false,
          input: ['text'],
          contextWindow: 128_000,
          maxTokens: 8_192,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }],
      },
    });
    expect(provider.statusCode).toBe(201);
    fixtureProviderId = provider.json().provider.id;

    const tools = await app.inject({ method: 'GET', url: '/tools', headers: { cookie } });
    expect(tools.statusCode).toBe(200);
    expect(tools.json().tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'rename_current_conversation', requiresApproval: true }),
      expect.objectContaining({
        name: 'search_knowledge_base',
        source: 'chalk',
        defaultEnabled: true,
        requiresApproval: false,
      }),
      expect.objectContaining({
        name: 'run_subagent',
        source: 'subagent',
        defaultEnabled: false,
        approvalPolicy: 'required',
        limits: expect.objectContaining({ timeoutMs: 60_000 }),
      }),
    ]));
    const toolNames = tools.json().tools.map((tool: { name: string }) => tool.name);
    expect(toolNames).not.toContain('search_learning_resources');
    expect(toolNames).not.toContain('read_uploaded_file');
    if (process.env.CREDENTIAL_ENCRYPTION_KEY) {
      expect(tools.json().tools).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'read_resource', effects: ['read', 'network'], defaultEnabled: true }),
      ]));
    }

    const enabledSubagent = await app.inject({
      method: 'PATCH',
      url: '/tools',
      headers: { cookie },
      payload: { toolName: 'run_subagent', enabled: true, approval: 'default' },
    });
    expect(enabledSubagent.statusCode).toBe(200);
    expect(enabledSubagent.json().setting).toMatchObject({
      toolName: 'run_subagent',
      enabled: true,
    });
    const unsafeSubagentApproval = await app.inject({
      method: 'PATCH',
      url: '/tools',
      headers: { cookie },
      payload: { toolName: 'run_subagent', enabled: true, approval: 'never' },
    });
    expect(unsafeSubagentApproval.statusCode).toBe(400);
    expect(unsafeSubagentApproval.json()).toMatchObject({ code: 'TOOL_APPROVAL_REQUIRED' });
    const disabledSubagent = await app.inject({
      method: 'PATCH',
      url: '/tools',
      headers: { cookie },
      payload: { toolName: 'run_subagent', enabled: false, approval: 'default' },
    });
    expect(disabledSubagent.statusCode).toBe(200);

    const conversationResponse = await app.inject({
      method: 'POST',
      url: '/chat',
      headers: { cookie },
      payload: { title: '工具验证会话' },
    });
    const conversationId = conversationResponse.json().conversation.id as string;

    const approvalMode = await app.inject({
      method: 'PATCH',
      url: '/tools',
      headers: { cookie },
      payload: {
        toolName: 'rename_current_conversation',
        enabled: true,
        approval: 'always',
      },
    });
    expect(approvalMode.statusCode).toBe(200);

    let approvalResponse: Promise<Response> | undefined;
    const approvalEvents = await streamConversation(conversationId, '审批链路', (type, data) => {
      if (type !== 'tool_pending') return;
      approvalResponse = fetch(`${apiBaseUrl}/chat/${conversationId}/approve`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ toolCallId: data.toolCallId, approved: true }),
      });
    });
    expect(approvalResponse).toBeDefined();
    expect((await approvalResponse!).status).toBe(200);
    expect(approvalEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool_pending' }),
      expect.objectContaining({ type: 'tool_finished', data: expect.objectContaining({ toolName: 'rename_current_conversation', isError: false }) }),
    ]));

    const renamed = await app.inject({
      method: 'GET',
      url: `/chat/${conversationId}`,
      headers: { cookie },
    });
    expect(renamed.json().conversation.title).toBe('审批后的学习会话');
  });

  it('reads only the owner’s current skill revision on demand and refuses stale grants', async () => {
    const dal = createUserSkillsDal(getDb());
    const admin = await app.inject({ method: 'POST', url: '/auth/login', payload: developmentAdmin });
    const peerId = admin.json().user.id as string;
    const input = {
      name: 'revision-' + randomUUID().slice(0, 8), description: 'Close reading', content: 'OWNER_BODY',
      references: { 'references/sample.md': 'OWNER_REFERENCE' }, version: '1', contentHash: 'first',
    };
    const owned = await dal.create(userId, input);
    const peer = await dal.create(peerId, { ...input, content: 'PEER_BODY', references: {} });
    try {
      const metadata = (await dal.catalog(userId)).find((item) => item.id === owned.id);
      expect(metadata).toMatchObject({ name: owned.name, description: owned.description });
      expect(metadata).not.toHaveProperty('content');
      expect(metadata).not.toHaveProperty('references');
      await expect(dal.get(peerId, owned.id)).rejects.toBeInstanceOf(OwnershipError);
      const snapshot = await runtimeSkills(userId);
      expect(snapshot.manifest).toContain(input.name);
      expect(snapshot.manifest).not.toMatch(/OWNER_BODY|OWNER_REFERENCE|PEER_BODY/);
      const tool = createReadSkillTool(snapshot.resolveSkill, snapshot.enabled);
      const context = { ownerId: userId, sessionId: randomUUID() };
      const read = (reference?: string) => tool.execute({ name: input.name, reference }, context);
      const body = JSON.stringify(await read());
      expect(body).toContain('OWNER_BODY');
      expect(body).not.toMatch(/PEER_BODY|OWNER_REFERENCE/);
      expect(JSON.stringify(await read('references/sample.md'))).toContain('OWNER_REFERENCE');

      await dal.update(userId, owned.id, { content: 'UPDATED_BODY', contentHash: 'second' });
      await expect(read()).rejects.toMatchObject({ code: 'skill_disabled' });
      await expect(read('references/sample.md')).rejects.toMatchObject({ code: 'skill_disabled' });
      const fresh = await runtimeSkills(userId);
      const refreshed = createReadSkillTool(fresh.resolveSkill, fresh.enabled);
      expect(JSON.stringify(await refreshed.execute({ name: input.name }, context))).toContain('UPDATED_BODY');
      await dal.update(userId, owned.id, { enabled: false });
      await expect(refreshed.execute({ name: input.name }, context)).rejects.toMatchObject({ code: 'skill_disabled' });
      expect((await runtimeSkills(userId)).manifest).not.toContain(input.name);
    } finally {
      await dal.delete(userId, owned.id);
      await dal.delete(peerId, peer.id);
    }
  });

  it('gives an approved child only its explicitly delegated skill and no parent tools', async () => {
    const dal = createUserSkillsDal(getDb());
    const makeSkill = (name: string, content: string) => dal.create(userId, {
      name, content, description: 'Language exercise', version: '1', contentHash: name,
    });
    const reading = await makeSkill(delegatedSkill, 'DELEGATED_BODY');
    const writing = await makeSkill(privateSkill, 'PARENT_ONLY_BODY');
    const toggle = (enabled: boolean) => app.inject({
      method: 'PATCH', url: '/tools', headers: { cookie },
      payload: { toolName: 'run_subagent', enabled, approval: 'default' },
    });
    try {
      expect((await toggle(true)).statusCode).toBe(200);
      for (const delegate of [false, true]) {
        const created = await app.inject({ method: 'POST', url: '/chat', headers: { cookie }, payload: { title: '阅读练习' } });
        const id = created.json().conversation.id as string;
        const start = providerRequests.length;
        const approvals: Array<Promise<Response>> = [];
        let runId: unknown;
        const events = await streamConversation(id, delegate ? '委派阅读练习，允许使用阅读指南' : '委派阅读练习', (type, data) => {
          if (type === 'run_started') runId = data.runId;
          if (type === 'tool_pending') approvals.push(fetch(apiBaseUrl + '/chat/' + id + '/approve', {
            method: 'POST', headers: { cookie, 'content-type': 'application/json' },
            body: JSON.stringify({ runId, toolCallId: data.toolCallId, approved: true }),
          }));
        });
        expect(approvals).toHaveLength(1);
        expect((await approvals[0]!).status).toBe(200);
        expect(events).toContainEqual(expect.objectContaining({
          type: 'tool_finished', data: expect.objectContaining({ toolName: 'run_subagent', isError: false }),
        }));
        const calls = providerRequests.slice(start);
        expect(calls).toHaveLength(delegate ? 4 : 3);
        const toolNames = (request: Record<string, unknown>) =>
          ((request.tools ?? []) as Array<{ function: { name: string } }>).map((tool) => tool.function.name);
        expect(toolNames(calls[0]!)).toEqual(expect.arrayContaining(['run_subagent', 'read_skill']));
        expect(JSON.stringify(calls[0])).toContain(privateSkill);
        expect(JSON.stringify(calls[0])).not.toMatch(/DELEGATED_BODY|PARENT_ONLY_BODY/);
        expect(toolNames(calls[1]!)).toEqual(delegate ? ['read_skill'] : []);
        expect(JSON.stringify(calls[1])).not.toContain(privateSkill);
        expect(JSON.stringify(calls[1])).not.toMatch(/DELEGATED_BODY|PARENT_ONLY_BODY/);
        if (delegate) {
          expect(JSON.stringify(calls[2])).toContain('DELEGATED_BODY');
          expect(JSON.stringify(calls[2])).not.toContain('PARENT_ONLY_BODY');
        }
        expect(JSON.stringify(calls.at(-1))).not.toMatch(/DELEGATED_BODY|PARENT_ONLY_BODY/);
      }
    } finally {
      await toggle(false);
      await dal.delete(userId, reading.id);
      await dal.delete(userId, writing.id);
    }
  });

  it('detaches the browser, approves on another device and resumes with one tool execution', async () => {
    const created = await app.inject({ method: 'POST', url: '/chat', headers: { cookie }, payload: { title: '复习' } });
    const { id, sessionBackend, sessionFilePath } = created.json().conversation;
    expect(sessionBackend).toBe('postgres');
    expect(sessionFilePath).toBeNull();
    const path = `/chat/${id}`;
    const payload = {
      message: '断线审批链路', requestId: randomUUID(),
      model: { providerId: fixtureProviderId, modelId: 'fixture-model', thinkingLevel: 'off' },
    };
    const start = providerRequests.length;
    const response = await fetch(apiBaseUrl + path + '/stream', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    expect(response.status).toBe(200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let received = '';
    while (!received.includes('event: tool_pending\n')) {
      const part = await reader.read();
      if (part.done) throw new Error('Stream ended before approval');
      received += part.value;
    }
    await reader.cancel();
    const cursor = Number(received.match(/id: (\d+)\nevent: tool_pending/)![1]);
    const login = await app.inject({ method: 'POST', url: '/auth/login', payload: developmentUser });
    const second = { cookie: responseCookie(login.headers['set-cookie']) };
    const messages = await app.inject({ method: 'GET', url: path + '/messages', headers: second });
    expect(messages.json().messages).toEqual([]);
    const runId = messages.json().activeRun.id;
    const replayUrl = path + '/runs/' + runId + '/events';
    async function listedConversation(headers: { cookie: string }) {
      const list = await app.inject({ method: 'GET', url: '/chat', headers });
      expect(list.statusCode).toBe(200);
      return list.json().conversations.find((item: { id: string }) => item.id === id);
    }
    expect(await listedConversation(second)).toMatchObject({ activeRunId: runId });
    const admin = await app.inject({ method: 'POST', url: '/auth/login', payload: developmentAdmin });
    const other = { cookie: responseCookie(admin.headers['set-cookie']) };
    expect(await listedConversation(other)).toBeUndefined();
    expect((await app.inject({ method: 'GET', url: replayUrl, headers: other })).statusCode).toBe(404);
    for (const [change, code] of [
      [{ message: 'changed input' }, 'REQUEST_CONFLICT'],
      [{ requestId: randomUUID() }, 'RUN_ACTIVE'],
    ] as const) {
      const rejected = await app.inject({ method: 'POST', url: path + '/stream', headers: second, payload: { ...payload, ...change } });
      expect(rejected.statusCode).toBe(409);
      expect(rejected.json().code).toBe(code);
    }
    const stale = randomUUID();
    for (const endpoint of ['abort', 'approve', 'steer']) {
      const rejected = await app.inject({ method: 'POST', url: path + '/' + endpoint, headers: second,
        payload: { runId: stale, toolCallId: 'http-approval-call', approved: true, message: '上一轮的引导' } });
      expect(rejected.statusCode).toBe(409);
      expect(rejected.json().code).toBe('STALE_RUN');
    }
    const approved = await app.inject({ method: 'POST', url: path + '/approve', headers: second,
      payload: { runId, toolCallId: 'http-approval-call', approved: true } });
    expect(approved.statusCode).toBe(200);
    const resumed = await app.inject({ method: 'GET', url: replayUrl, headers: { ...second, 'last-event-id': String(cursor) } });
    expect(resumed.body.startsWith(`id: ${cursor + 1}\n`)).toBe(true);
    expect(resumed.body).toContain('event: approval_decided');
    expect(resumed.body).toContain('event: result');
    expect(await listedConversation(second)).toMatchObject({ activeRunId: null });
    const replay = await app.inject({ method: 'POST', url: path + '/stream', headers: second, payload });
    expect(replay.body.endsWith(resumed.body)).toBe(true);
    expect(replay.body.match(/event: tool_finished/g)).toHaveLength(1);
    expect(providerRequests.length - start).toBe(2);
    const traceUrl = '/telemetry/traces/' + runId;
    expect((await app.inject({ method: 'GET', url: traceUrl, headers: second })).statusCode).toBe(403);
    const trace = await app.inject({ method: 'GET', url: traceUrl, headers: other });
    expect(trace.json().spans.map((s: { name: string }) => s.name)).toEqual(expect.arrayContaining([
      'chalk.chat.request', 'chalk.agent.run', 'pi.ai.request', 'chalk.agent.approval',
    ]));
    expect(trace.body).not.toMatch(/断线审批链路|审批后的学习会话|fixture-key|http-approval-call/);
  });

  it('fences interrupted workers, records uncertain effects and releases the conversation', async () => {
    const created = await app.inject({ method: 'POST', url: '/chat', headers: { cookie }, payload: { title: '恢复' } });
    const { id, sessionId } = created.json().conversation;
    const db = getDb();
    const runs = createAgentRunsDal(db);
    const session = await openSession(userId, sessionId);
    const requestId = randomUUID();
    const attempts = await Promise.all([1, 2].map(() => runs.admit(userId, id, requestId, 'same-input')));
    expect(attempts.map((a) => a.kind).sort()).toEqual(['created', 'duplicate']);
    const { run } = attempts[0]!;
    const call = { toolCallId: 'write', toolName: 'rename_current_conversation' };
    await withRun(run, () => runs.begin(call));
    await expect(withRun(run, () => runs.begin(call))).rejects.toThrow();
    await db.update(agentRuns).set({ leaseUntil: new Date(0) }).where(eq(agentRuns.id, run.id));
    await runs.reap();
    expect(await runs.heartbeat(run)).toBeUndefined();
    expect(await runs.historyBoundary(userId, id, sessionId)).toMatchObject({ interruptedRun: { id: run.id } });
    await expect(withRun(run, () => session.appendEvent('late', {}))).rejects.toThrow('no longer active');
    expect((await runs.page(run, 0)).rows).toMatchObject([{ type: 'error', data: { code: 'RUN_INTERRUPTED' } }]);
    const calls = await db.select().from(agentToolCalls).where(eq(agentToolCalls.runId, run.id));
    expect(calls).toMatchObject([{ status: 'unknown' }]);
    const next = await runs.admit(userId, id, randomUUID(), 'new-input');
    expect(next.kind).toBe('created');
    await runs.cancel(userId, id);
    await expect(withRun(next.run, () => runs.begin(call))).rejects.toThrow('cancelled');
    await runs.publish(next.run, { type: 'result', data: { status: 'aborted' } }, 'aborted');
  });

  it('persists a redacted run summary for each conversation turn', async () => {
    const provider = await app.inject({
      method: 'POST',
      url: '/providers/custom',
      headers: { cookie },
      payload: {
        name: 'Local observation fixture',
        baseUrl: providerBaseUrl,
        apiKey: 'fixture-key',
        models: [{
          id: 'fixture-model',
          name: 'Fixture Model',
          reasoning: false,
          input: ['text'],
          contextWindow: 128_000,
          maxTokens: 8_192,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }],
      },
    });
    expect(provider.statusCode).toBe(201);
    fixtureProviderId = provider.json().provider.id;

    const created = await app.inject({
      method: 'POST',
      url: '/chat',
      headers: { cookie },
      payload: { title: 'observed conversation' },
    });
    expect(created.statusCode).toBe(201);
    const conversationId = created.json().conversation.id as string;

    const events = await streamConversation(conversationId, 'PRIVATE_STUDENT_OBSERVATION_INPUT');
    expect(events).toContainEqual(expect.objectContaining({ type: 'result' }));

    const observations = await createAgentRunObservationsDal(getDb())
      .listForConversation(userId, conversationId);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      conversationId,
      userId,
      modelProviderId: fixtureProviderId,
      modelId: 'fixture-model',
      status: 'completed',
    });
    expect(observations[0]?.durationMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(observations)).not.toContain('PRIVATE_STUDENT_OBSERVATION_INPUT');

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: developmentAdmin.email, password: developmentAdmin.password },
    });
    const adminCookie = responseCookie(adminLogin.headers['set-cookie']);
    const summaries = await app.inject({
      method: 'GET',
      url: '/telemetry/conversations',
      headers: { cookie: adminCookie },
    });
    expect(summaries.statusCode).toBe(200);
    expect(summaries.json().conversations).toContainEqual(expect.objectContaining({
      conversationId,
      title: 'observed conversation',
      runCount: 1,
      statusCounts: { completed: 1, aborted: 0, failed: 0 },
      inputTokens: 0,
      outputTokens: 0,
      totalCost: 0,
    }));
    expect(JSON.stringify(summaries.json())).not.toContain('PRIVATE_STUDENT_OBSERVATION_INPUT');

    const details = await app.inject({
      method: 'GET',
      url: `/telemetry/conversations/${conversationId}`,
      headers: { cookie: adminCookie },
    });
    expect(details.statusCode).toBe(200);
    expect(details.json()).toMatchObject({
      summary: expect.objectContaining({ conversationId, runCount: 1 }),
      runs: [expect.objectContaining({ conversationId, status: 'completed' })],
    });
    expect(JSON.stringify(details.json())).not.toContain('PRIVATE_STUDENT_OBSERVATION_INPUT');

    // Subagents have independent session IDs but belong to the same billed conversation.
    await createAgentRunObservationsDal(getDb()).record(userId, {
      conversationId, sessionId: randomUUID(), modelProviderId: fixtureProviderId, modelId: 'fixture-model',
      observation: { status: 'completed', startedAt: Date.now(), durationMs: 1, inputTokens: 8, totalCost: 0.1 },
    });
    const combined = await app.inject({
      method: 'GET', url: `/telemetry/conversations/${conversationId}`, headers: { cookie: adminCookie },
    });
    expect(combined.json().summary).toMatchObject({ runCount: 2, inputTokens: 8, totalCost: 0.1 });
  });

  it('selects owner memory per run without putting it in history, event replay or traces', async () => {
    const db = getDb();
    const settings = createAgentSettingsDal(db);
    const initial = (await settings.get(userId))?.memoryInjectionEnabled ?? true;
    const entry = { userId, layer: 'L3', section: '学习任务', slot: 'recent' };
    const selected = '人物描写练习 MEMORY_RELEVANT';
    const unrelated = '几何证明 MEMORY_UNRELATED';
    const rows = await db.insert(memoryEntries).values([{ ...entry, text: selected }, { ...entry, text: unrelated }]).returning();
    try {
      await settings.setMemoryInjectionEnabled(userId, true);
      const created = await app.inject({ method: 'POST', url: '/chat', headers: { cookie }, payload: { title: '阅读' } });
      const id = created.json().conversation.id;
      const events = await streamConversation(id, '如何分析人物描写？');
      const runId = events.find((e) => e.type === 'run_started')!.data.runId;
      const input = JSON.stringify(providerRequests.at(-1));
      expect(input).toContain('MEMORY_RELEVANT');
      expect(input).not.toContain('MEMORY_UNRELATED');
      const history = await app.inject({ method: 'GET', url: `/chat/${id}/messages`, headers: { cookie } });
      expect(history.body + JSON.stringify(events)).not.toContain('MEMORY_');
      const login = await app.inject({ method: 'POST', url: '/auth/login', payload: developmentAdmin });
      const trace = await app.inject({ method: 'GET', url: `/telemetry/traces/${runId}`,
        headers: { cookie: responseCookie(login.headers['set-cookie']) } });
      expect(trace.json().spans).toContainEqual(expect.objectContaining({
        name: 'chalk.agent.context', attributes: expect.objectContaining({ selectedCount: 1, providerCount: 1 }),
      }));
      expect(trace.body).not.toContain('MEMORY_');

      await settings.setMemoryInjectionEnabled(userId, false);
      await streamConversation(id, '再讲一个人物描写的例子');
      expect(JSON.stringify(providerRequests.at(-1))).not.toContain('MEMORY_');
    } finally {
      await settings.setMemoryInjectionEnabled(userId, initial);
      for (const row of rows) await db.delete(memoryEntries).where(eq(memoryEntries.id, row.id));
    }
  });

  it('keeps upstream error bodies out of replay and history', async () => {
    const created = await app.inject({ method: 'POST', url: '/chat', headers: { cookie }, payload: { title: '错误处理' } });
    const id = created.json().conversation.id;
    const events = await streamConversation(id, 'Provider 错误分类');
    expect(events.at(-1)).toMatchObject({ type: 'error', data: { category: 'provider' } });
    const history = await app.inject({ method: 'GET', url: `/chat/${id}/messages`, headers: { cookie } });
    expect(JSON.stringify(events) + history.body).not.toContain('fixture provider rejected the request');
  });

  it('returns the original transcript after a compaction entry is written', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/chat',
      headers: { cookie },
      payload: { title: 'transcript after compaction' },
    });
    expect(created.statusCode).toBe(201);
    const conversation = created.json().conversation as { id: string; sessionId: string };
    const session = await openSession(userId, conversation.sessionId);
    const earlyMessage = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: '早期条件：三角形 ABC 中 AB = AC' }],
      timestamp: 1,
    };
    const recentMessage = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: '最近必须保留：连接 AC' }],
      timestamp: 2,
    };
    await session.appendMessage(earlyMessage);
    await session.appendMessage(recentMessage);
    await session.appendCompaction({
      summary: '已总结早期条件。',
      retainedTail: [recentMessage],
      tokensBefore: 9_000,
    });

    const history = await app.inject({
      method: 'GET',
      url: `/chat/${conversation.id}/messages`,
      headers: { cookie },
    });
    expect(history.statusCode).toBe(200);
    expect(history.json().messages).toEqual([earlyMessage, recentMessage]);
    expect(history.json().messages).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'compactionSummary' }),
    ]));
  });

  it('rejects credential-bearing MCP URLs at the API seam', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { cookie },
      payload: {
        name: 'unsafe',
        transport: 'http',
        url: 'https://user:password@example.com/mcp',
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('rejects private-network MCP URLs at the API seam', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { cookie },
      payload: {
        name: 'local-network',
        transport: 'http',
        url: 'http://127.0.0.1:8080/mcp',
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('rejects stdio MCP configuration for non-admin users', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { cookie },
      payload: {
        name: 'local-process',
        transport: 'stdio',
        command: process.execPath,
      },
    });
    expect(response.statusCode).toBe(403);
  });
});
