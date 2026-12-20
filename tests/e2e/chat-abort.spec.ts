import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { expect, test, type Page } from '@playwright/test';

const apiBaseUrl = (process.env.E2E_API_URL ?? 'http://localhost:3001').replace(/\/$/, '');
const fixturePrefix = 'E2E Abort Fixture';

type DefaultModel = {
  providerId: string;
  modelId: string;
  thinkingLevel: string;
} | null;

type AbortSession = {
  conversationId: string;
  providerId?: string;
  originalDefaultModel: DefaultModel;
};

async function signIn(page: Page) {
  const email = process.env.DEV_USER_EMAIL ?? 'user@qq.com';
  const password = process.env.DEV_USER_PASSWORD ?? 'user123';
  await page.goto('/login');
  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '进入 Chalk' }).click();
  await page.waitForURL(/\/chat(?:\?.*)?$/, { timeout: 15_000 });
  await expect(page.getByLabel('消息内容')).toBeVisible();
}

async function deleteConversation(page: Page, id: string) {
  const status = await page.evaluate(async ({ apiUrl, conversationId }) => {
    await fetch(`${apiUrl}/chat/${conversationId}/abort`, {
      method: 'POST',
      credentials: 'include',
    });
    const response = await fetch(`${apiUrl}/chat/${conversationId}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    return response.status;
  }, { apiUrl: apiBaseUrl, conversationId: id });
  expect(status).toBe(200);
}

async function createConversation(page: Page, title: string) {
  return page.evaluate(async ({ apiUrl, conversationTitle }) => {
    const response = await fetch(`${apiUrl}/chat`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: conversationTitle }),
    });
    const body = await response.json();
    return body.conversation.id as string;
  }, { apiUrl: apiBaseUrl, conversationTitle: title });
}

function sseChunk(data: unknown) {
  return `data: ${JSON.stringify(data)}\n\n`;
}

async function readJsonRequest(request: import('node:http').IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

function createHangingFixtureProviderServer() {
  return createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    await readJsonRequest(request);
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
    });
    response.write(sseChunk({
      id: 'fixture-abort',
      model: 'fixture-model',
      choices: [{
        index: 0,
        delta: {
          role: 'assistant',
          content: '先把已知条件写下来，',
        },
        finish_reason: null,
      }],
    }));
    request.on('close', () => {
      if (!response.writableEnded) response.end();
    });
  });
}

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

async function closeServer(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function deleteCustomProvidersByPrefix(page: Page, prefix: string) {
  await page.evaluate(async ({ apiUrl, namePrefix }) => {
    const response = await fetch(`${apiUrl}/providers`, { credentials: 'include' });
    const body = await response.json() as { providers?: Array<{ id: string; name: string; custom?: boolean }> };
    for (const provider of body.providers ?? []) {
      if (provider.custom && provider.name.startsWith(namePrefix)) {
        await fetch(`${apiUrl}/providers/custom/${provider.id}`, {
          method: 'DELETE',
          credentials: 'include',
        });
      }
    }
  }, { apiUrl: apiBaseUrl, namePrefix: prefix });
}

async function deleteConversationsByTitlePrefix(page: Page, prefix: string) {
  await page.evaluate(async ({ apiUrl, titlePrefix }) => {
    const response = await fetch(`${apiUrl}/chat`, { credentials: 'include' });
    const body = await response.json() as { conversations?: Array<{ id: string; title?: string | null }> };
    for (const conversation of body.conversations ?? []) {
      if ((conversation.title ?? '').startsWith(titlePrefix)) {
        await fetch(`${apiUrl}/chat/${conversation.id}/abort`, {
          method: 'POST',
          credentials: 'include',
        });
        await fetch(`${apiUrl}/chat/${conversation.id}`, {
          method: 'DELETE',
          credentials: 'include',
        });
      }
    }
  }, { apiUrl: apiBaseUrl, titlePrefix: prefix });
}

async function restoreAbortWorkspace(page: Page, session: Partial<AbortSession>) {
  if (page.isClosed()) return;
  if (session.conversationId) await deleteConversation(page, session.conversationId);
  await page.evaluate(async ({ apiUrl, provider, defaultModel }) => {
    if (defaultModel) {
      await fetch(`${apiUrl}/settings/model`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(defaultModel),
      });
    }
    if (provider) {
      await fetch(`${apiUrl}/providers/custom/${provider}`, {
        method: 'DELETE',
        credentials: 'include',
      });
    }
  }, {
    apiUrl: apiBaseUrl,
    provider: session.providerId,
    defaultModel: session.originalDefaultModel,
  });
}

async function openStreamingAbort(page: Page, title: string, session: Partial<AbortSession>) {
  const providerName = `${fixturePrefix} ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await signIn(page);
  await deleteConversationsByTitlePrefix(page, title);
  await deleteCustomProvidersByPrefix(page, fixturePrefix);
  const providerServer = (page as Page & { _providerServer?: Server })._providerServer;
  if (!providerServer) throw new Error('Fixture provider server is missing');
  const address = providerServer.address() as AddressInfo;
  const providerBaseUrl = `http://127.0.0.1:${address.port}/v1`;

  const setup = await page.evaluate(async ({ apiUrl, name, baseUrl }) => {
    const providersResponse = await fetch(`${apiUrl}/providers`, { credentials: 'include' });
    const providersBody = await providersResponse.json() as { defaultModel: DefaultModel };
    const created = await fetch(`${apiUrl}/providers/custom`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        baseUrl,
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
      }),
    });
    const createdBody = await created.json() as { provider?: { id: string }; code?: string; error?: string };
    return {
      createStatus: created.status,
      createdBody,
      defaultModel: providersBody.defaultModel ?? null,
    };
  }, { apiUrl: apiBaseUrl, name: providerName, baseUrl: providerBaseUrl });

  expect(setup.createStatus, JSON.stringify(setup.createdBody)).toBe(201);
  expect(setup.createdBody.provider?.id).toBeTruthy();
  session.providerId = setup.createdBody.provider?.id;
  session.originalDefaultModel = setup.defaultModel;

  const selected = await page.evaluate(async ({ apiUrl, providerId }) => {
    const response = await fetch(`${apiUrl}/settings/model`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerId,
        modelId: 'fixture-model',
        thinkingLevel: 'off',
      }),
    });
    return { status: response.status, body: await response.json() };
  }, { apiUrl: apiBaseUrl, providerId: setup.createdBody.provider?.id });
  expect(selected.status, JSON.stringify(selected.body)).toBe(200);

  const conversationId = await createConversation(page, title);
  session.conversationId = conversationId;
  await page.goto(`/chat?conversation=${conversationId}`);
  await expect(page.getByLabel('消息内容')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fixture Model', exact: true })).toBeVisible();

  await page.getByLabel('消息内容').fill('验证中止链路');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible();
  await expect(page.getByText('先把已知条件写下来，')).toBeVisible();
}

async function withAbortFixture(page: Page, run: () => Promise<void>) {
  const providerServer = createHangingFixtureProviderServer();
  await listen(providerServer);
  (page as Page & { _providerServer?: Server })._providerServer = providerServer;
  try {
    await run();
  } finally {
    await closeServer(providerServer);
  }
}

test('student can abort an in-flight reply from the browser', async ({ page }) => {
  const session: Partial<AbortSession> = {};
  await withAbortFixture(page, async () => {
    try {
      await openStreamingAbort(page, '浏览器中止回答', session);
      await page.getByRole('button', { name: '停止', exact: true }).click();
      await expect(page.getByText('已停止', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible();
      await expect(page.getByText('完整答案不应该出现。')).toHaveCount(0);

      await expect.poll(async () => {
        const history = await page.evaluate(async ({ apiUrl, id }) => {
          const response = await fetch(`${apiUrl}/chat/${id}/messages`, { credentials: 'include' });
          return { status: response.status, body: await response.json() };
        }, { apiUrl: apiBaseUrl, id: session.conversationId });
        expect(history.status).toBe(200);
        // The abort endpoint acknowledges cancellation before the runtime
        // commits its final history and clears activeRun.
        return history.body.messages;
      }).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'assistant', stopReason: 'aborted' }),
      ]));

      await page.reload();
      await expect(page.getByText('先把已知条件写下来，')).toBeVisible();
      await expect(page.getByText('已停止', { exact: true })).toBeVisible();
    } finally {
      await restoreAbortWorkspace(page, session);
    }
  });
});

test('refresh and a second browser page can observe and stop the same running reply', async ({ page }) => {
  const session: Partial<AbortSession> = {};
  await withAbortFixture(page, async () => {
    const other = await page.context().newPage();
    const posts: string[] = [];
    page.context().on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/stream')) posts.push(request.url());
    });
    try {
      await openStreamingAbort(page, '跨设备恢复回答', session);
      await page.reload();
      await other.goto(`/chat?conversation=${session.conversationId}`);
      for (const client of [page, other]) {
        const chat = client.getByRole('region', { name: '学习对话' });
        await expect(chat.getByText('先把已知条件写下来，', { exact: true })).toBeVisible();
        await expect(chat.locator('[class*="messageColumn"]').getByText('验证中止链路', { exact: true })).toHaveCount(1);
        await expect(chat.getByRole('button', { name: '停止', exact: true })).toBeVisible();
      }
      expect(posts).toHaveLength(1);
      await other.getByRole('button', { name: '停止', exact: true }).click();
      for (const client of [page, other]) {
        await expect(client.getByText('已停止', { exact: true })).toBeVisible();
        await expect(client.getByRole('button', { name: '发送消息' })).toBeVisible();
      }
    } finally {
      await other.close();
      await restoreAbortWorkspace(page, session);
    }
  });
});
