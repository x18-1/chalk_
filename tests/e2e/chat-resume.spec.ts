import { expect, test, type Page } from '@playwright/test';

const apiUrl = (process.env.E2E_API_URL ?? 'http://localhost:3001').replace(/\/$/, '');

async function stub(page: Page, responses: Record<string, unknown>) {
  for (const [path, json] of Object.entries(responses)) {
    await page.route(apiUrl + path, (route) => route.fulfill({ json }));
  }
}

function event(id: number, name: string, data: unknown) {
  return `id: ${id}\nevent: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function stubWorkspace(page: Page) {
  const conversation = { id: 'c', title: '跨设备审批', titleSource: 'manual', updatedAt: '2026-12-12' };
  await stub(page, {
    '/auth/session': { user: { id: 'student', role: 'user' } },
    '/providers': { providers: [], defaultModel: null },
    '/models': { models: [] },
    '/media/providers': {},
    '/knowledge-bases': { knowledgeBases: [] },
    '/settings/capabilities': { speech: {} },
    '/chat': { conversations: [conversation] },
    '/chat/c': { conversation },
  });
}

test('replays a pending approval and applies a peer decision once after a network interruption', async ({ page }) => {
  await stubWorkspace(page);
  await stub(page, {
    '/chat/c/messages': {
      messages: [{ role: 'user', content: '历史问题' }, { role: 'assistant', content: '历史回答' }],
      activeRun: { id: 'r' },
    },
  });
  const tool = { toolCallId: 'tool-1', toolName: 'search_learning_resources' };
  const cursors: Array<string | undefined> = [];
  let resume!: () => void;
  const ready = new Promise<void>((resolve) => { resume = resolve; });
  await page.route(`${apiUrl}/chat/c/runs/r/events`, async (route) => {
    cursors.push(route.request().headers()['last-event-id']);
    if (cursors.length === 1) {
      await route.fulfill({
        contentType: 'text/event-stream',
        body: event(1, 'run_started', { runId: 'r' })
          + event(2, 'message_completed', { message: { role: 'user', content: '查下相关资料' } })
          + event(3, 'text_delta', { delta: '我来查查。' })
          + event(4, 'tool_pending', tool),
      });
      return;
    }
    await ready;
    await route.fulfill({
      contentType: 'text/event-stream',
      body: event(4, 'tool_pending', tool)
        + event(5, 'approval_decided', { ...tool, approved: false })
        + event(6, 'tool_finished', { ...tool, isError: true })
        + event(7, 'text_delta', { delta: '先自己试一试。' })
        + event(8, 'result', { status: 'completed' }),
    });
  });
  await page.goto('/chat?conversation=c');
  try {
    await expect(page.getByRole('button', { name: '允许', exact: true })).toBeVisible();
    await expect(page.getByText(/正在恢复回答/)).toBeVisible();
  } finally {
    resume();
  }
  await expect(page.getByText('先自己试一试。')).toBeVisible();
  await expect(page.getByRole('button', { name: '允许', exact: true })).toHaveCount(0);
  await expect(page.getByText('这一步已跳过。')).toBeVisible();
  await expect(page.getByText('历史问题')).toHaveCount(1);
  await expect(page.getByText('查下相关资料')).toHaveCount(1);
  await expect(page.getByText('我来查查。')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible();
  expect(cursors).toEqual([undefined, '4']);
});

test('admins can inspect the timing and safe fields of one trace without loading every run', async ({ page }) => {
  const summary = {
    conversationId: 'c', title: '函数练习', sessionId: 's', runCount: 2, statusCounts: { completed: 2, failed: 0, aborted: 0 },
    inputTokens: 34, outputTokens: 23, totalCost: 0.01, lastStartedAt: '2026-12-12',
  };
  const run = { modelId: 'model', status: 'completed', durationMs: 220, inputTokens: 17, outputTokens: 11 };
  await stub(page, {
    '/auth/session': { user: { id: 'admin', role: 'admin' } },
    '/telemetry/conversations': { conversations: [summary] },
    '/telemetry/conversations/c': {
      summary,
      runs: [{ ...run, id: 'run-1', traceId: 'trace-1' }, { ...run, id: 'run-2', traceId: null }],
    },
  });
  let fetched = 0;
  await page.route(`${apiUrl}/telemetry/traces/trace-1`, async (route) => {
    fetched++;
    const base = { traceId: 'trace-1', startedMs: 1000, endedMs: 1220, status: 'ok', attributes: {}, events: [] };
    await route.fulfill({ json: { spans: [
      { ...base, id: 'span-1', parentId: null, name: 'chalk.agent.run' },
      { ...base, id: 'context', parentId: 'span-1', name: 'chalk.agent.context', endedMs: 1010,
        attributes: { selectedCount: 2, supplementTokens: 317, text: 'private memory' } },
      {
        ...base, id: 'span-2', parentId: 'span-1', name: 'chalk.agent.tool_call', startedMs: 1050, status: 'error',
        attributes: { toolName: 'read_resource', prompt: 'private payload' },
        events: [{ name: 'approval_decided', timeMs: 1190 }],
      },
    ] } });
  });
  await page.goto('/observability');
  const trigger = page.getByRole('button', { name: '调用链 run-1' });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(fetched).toBe(0);
  await trigger.click();
  const timeline = page.getByRole('region', { name: '调用链时间线' });
  await expect(timeline).toContainText('170 ms');
  await expect(timeline).toContainText('异常');
  await timeline.getByText('chalk.agent.context').click();
  await expect(timeline.getByText('已选条目数')).toBeVisible();
  await expect(timeline.getByText('317', { exact: true })).toBeVisible();
  await expect(timeline).not.toContainText('private memory');
  await timeline.getByText('chalk.agent.tool_call').click();
  await expect(timeline.getByText('read_resource')).toBeVisible();
  await expect(timeline.getByText('approval_decided')).toBeVisible();
  await expect(timeline).not.toContainText('private payload');
  expect(fetched).toBe(1);
  await trigger.click();
  await expect(timeline).toHaveCount(0);
});

test('a late approval response cannot decide the next run when the provider reuses a tool id', async ({ page }) => {
  await stubWorkspace(page);
  const first = '39f714ce-fd83-4758-9296-21bf7c37215c';
  const next = '9293be34-c17f-42d2-a052-842dcbf57829';
  const tool = { toolCallId: 'same', toolName: 'read_resource' };
  let switched = false;
  let reply!: () => void;
  const pending = new Promise<void>((resolve) => { reply = resolve; });
  const requests: unknown[] = [];
  await page.route(`${apiUrl}/chat/c/messages`, (route) => route.fulfill({
    json: { messages: [], activeRun: { id: switched ? next : first } },
  }));
  await page.route(`${apiUrl}/chat/c/runs/*/events`, (route) => route.fulfill({
    contentType: 'text/event-stream',
    body: event(1, 'message_completed', { message: { role: 'user', content: switched ? '第二轮' : '第一轮' } })
      + event(2, 'tool_pending', tool),
  }));
  await page.route(`${apiUrl}/chat/c/approve`, async (route) => {
    requests.push(route.request().postDataJSON());
    switched = true;
    await pending;
    await route.fulfill({ json: { ok: true } });
  });
  await page.route(`${apiUrl}/chat/c/abort`, (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/chat?conversation=c');
  try {
    await page.getByRole('button', { name: '允许', exact: true }).click();
    await expect(page.getByText('第二轮')).toBeVisible();
  } finally {
    reply();
  }
  await expect(page.getByRole('button', { name: '允许', exact: true })).toBeEnabled();
  await expect(page.getByText('已允许这次工具调用')).toHaveCount(0);
  await page.getByRole('button', { name: '停止', exact: true }).click();
  await expect(page.getByText('已停止')).toBeVisible();
  expect(requests).toEqual([{ toolCallId: 'same', approved: true, runId: first }, { runId: next }]);
});

test('an interrupted operation has no replay button after an error or page refresh', async ({ page }) => {
  await stubWorkspace(page);
  let submitted = false;
  await page.route(`${apiUrl}/chat/c/messages`, (route) => route.fulfill({
    json: submitted ? { messages: [{ role: 'user', content: '请求操作' }], interruptedRun: { id: 'r' } } : { messages: [] },
  }));
  await page.route(`${apiUrl}/chat/c/stream`, (route) => {
    submitted = true;
    return route.fulfill({
      contentType: 'text/event-stream',
      body: event(1, 'run_started', { runId: 'r' })
        + event(2, 'error', { code: 'RUN_INTERRUPTED', retryable: false }),
    });
  });
  await page.goto('/chat?conversation=c');
  await page.getByLabel('消息内容').fill('请求操作');
  await page.getByRole('button', { name: '发送消息' }).click();
  const warning = page.getByRole('region', { name: '学习对话' }).getByRole('alert');
  await expect(warning).toContainText('操作结果未知，请先核对');
  await expect(warning.getByRole('button', { name: '重试' })).toHaveCount(0);
  await page.reload();
  await expect(warning).toContainText('操作结果未知，请先核对');
  await expect(warning.getByRole('button', { name: '重试' })).toHaveCount(0);
});

test('failed deletion preserves the subscription and a stale steering request refreshes without reissuing', async ({ page }) => {
  await stubWorkspace(page);
  const runId = '1b21a23b-bd81-4418-bdc2-1dc44d90d5ca';
  let started = false;
  let stale = false;
  let release!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  const attempts: unknown[] = [];
  await page.route(`${apiUrl}/chat/c`, (route) => route.request().method() === 'DELETE'
    ? route.fulfill({ status: 409, json: { error: '回答进行中' } }) : route.fallback());
  await page.route(`${apiUrl}/chat/c/messages`, (route) => route.fulfill({
    json: stale
      ? { messages: [{ role: 'assistant', content: '服务端的最新回答' }] }
      : { messages: [], activeRun: started ? { id: runId } : undefined },
  }));
  await page.route(`${apiUrl}/chat/c/stream`, (route) => {
    started = true;
    return route.fulfill({
      contentType: 'text/event-stream',
      body: event(1, 'run_started', { runId }) + event(2, 'text_delta', { delta: '本轮回答中' }),
    });
  });
  await page.route(`${apiUrl}/chat/c/runs/*/events`, async (route) => {
    await paused;
    await route.fulfill({ contentType: 'text/event-stream', body: event(3, 'result', {}) });
  });
  await page.route(`${apiUrl}/chat/c/steer`, (route) => {
    attempts.push(route.request().postDataJSON());
    stale = true;
    return route.fulfill({ status: 409, json: { code: 'STALE_RUN' } });
  });
  await page.goto('/chat?conversation=c');
  try {
    await page.getByLabel('消息内容').fill('开始');
    await page.getByRole('button', { name: '发送消息' }).click();
    await expect(page.getByText('本轮回答中')).toBeVisible();
    await page.getByRole('button', { name: /的更多操作$/ }).click();
    await page.getByRole('menuitem', { name: '删除' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '删除' }).click();
    await expect(page.getByText('回答进行中', { exact: true })).toBeVisible();
    await page.getByLabel('消息内容').fill('换个思路');
    await page.getByRole('button', { name: '引导', exact: true }).click();
    await expect(page.getByText('服务端的最新回答')).toBeVisible();
    await expect(page.getByLabel('消息内容')).toHaveValue('换个思路');
    expect(attempts).toEqual([{ runId, message: '换个思路' }]);
  } finally {
    release();
  }
});

test('restores background labels without opening extra event streams and clears them after completion', async ({ page }) => {
  await stubWorkspace(page);
  const selected = { id: 'c', title: '当前会话', updatedAt: '2026-12-12' };
  const remote = { id: 'd', title: '另一段对话', updatedAt: '2026-12-12' };
  let completed = false;
  let subscriptions = 0;
  await page.route(apiUrl + '/chat', (route) => route.fulfill({
    json: { conversations: [selected, { ...remote, activeRunId: completed ? null : 'other' }] },
  }));
  await page.route(apiUrl + '/chat/d/runs/*/events', (route) => { subscriptions++; return route.abort(); });
  await stub(page, {
    '/chat/c/messages': { messages: [] },
    '/chat/d/messages': { messages: [{ role: 'assistant', content: '后台回答已完成' }] },
  });
  await page.goto('/chat?conversation=c');
  const list = page.getByRole('navigation', { name: '最近对话' });
  const remoteButton = list.getByRole('button', { name: /^另一段对话(?: 正在回答)?$/ });
  await expect(remoteButton).toContainText('正在回答');
  await page.reload();
  await expect(remoteButton).toContainText('正在回答');
  await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible();
  completed = true;
  await expect(remoteButton).not.toContainText('正在回答', { timeout: 10_000 });
  expect(subscriptions).toBe(0);
  await remoteButton.click();
  await expect(page.getByText('后台回答已完成')).toBeVisible();
});

test('shows the output length limit in the live response and after refresh', async ({ page }) => {
  await stubWorkspace(page);
  const message = { role: 'assistant', content: [{ type: 'text', text: '未完的例子' }], stopReason: 'length' };
  let sent = false;
  await page.route(apiUrl + '/chat/c/messages', (route) => route.fulfill({
    json: { messages: sent ? [{ role: 'user', content: '举例' }, message] : [] },
  }));
  await page.route(apiUrl + '/chat/c/stream', (route) => {
    sent = true;
    return route.fulfill({
      contentType: 'text/event-stream',
      body: event(1, 'run_started', { runId: 'r' })
        + event(2, 'message_completed', { message })
        + event(3, 'error', { code: 'output_truncated', category: 'provider', error: '请接着提问让老师继续', retryable: false }),
    });
  });
  await page.goto('/chat?conversation=c');
  await page.getByLabel('消息内容').fill('举例');
  await page.getByRole('button', { name: '发送消息' }).click();
  const alert = page.getByRole('region', { name: '学习对话' }).getByRole('alert');
  await expect(alert).toContainText('请接着提问让老师继续');
  await expect(alert.getByRole('button', { name: /重试|打开设置/ })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('未完的例子')).toBeVisible();
  await expect(page.getByText('回答已截断', { exact: true })).toBeVisible();
});
