import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

import { openClassroom, signIn } from './support/chalkboard';

test.describe('Phase 5 & 6A: classroom deep interaction, export & offline playback', () => {
  test('supports slide click-to-ask (elementReference) and cue_user quick-reply suggestions', async ({ page }) => {
    const discussionId = '00000000-0000-4000-8000-000000000951';
    const now = new Date().toISOString();
    const capturedPayloads: Array<Record<string, unknown>> = [];
    const messages: Array<Record<string, unknown>> = [];
    let discussion: Record<string, unknown> | null = null;
    let sequence = 0;

    await page.route('**/classroom-discussions**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      if (request.method() === 'GET' && path === '/classroom-discussions/current') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ discussion: discussion ? { ...discussion, messages } : null }),
        });
      }
      if (request.method() === 'POST' && path === '/classroom-discussions') {
        const input = request.postDataJSON() as { kind: string; id: string; sceneId: string; topic: string };
        discussion = {
          id: discussionId,
          status: 'active',
          sceneId: input.sceneId,
          topic: input.topic,
          prompt: null,
          triggerAgentId: null,
          target: { kind: input.kind, id: input.id },
          participants: [
            { id: 'teacher', name: '林老师', role: 'teacher', persona: '耐心引导。' },
            { id: 'assistant', name: '小助教', role: 'assistant', persona: '用生活类比补充。' },
          ],
          entryCursor: {
            version: 1,
            stageId: '4DuyVUkWv3',
            sceneId: input.sceneId,
            sceneIndex: 0,
            actionIndex: 0,
            mode: 'paused',
            completed: false,
          },
          createdAt: now,
          updatedAt: now,
          finishedAt: null,
        };
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ discussion: { ...discussion, messages }, created: true }),
        });
      }
      if (request.method() === 'POST' && path === `/classroom-discussions/${discussionId}/rounds/stream`) {
        const payload = request.postDataJSON() as { message?: string; elementReference?: Record<string, unknown> };
        capturedPayloads.push(payload);
        const roundId = `00000000-0000-4000-8000-00000000095${capturedPayloads.length}`;
        sequence += 1;
        messages.push({
          id: `stu-${sequence}`,
          roundId,
          sequence,
          sender: 'student',
          agentId: null,
          agentName: null,
          agentRole: null,
          content: payload.message ?? '',
          actions: [],
          status: 'completed',
          createdAt: now,
          updatedAt: now,
        });
        sequence += 1;
        const reply = {
          id: `agt-${sequence}`,
          roundId,
          sequence,
          sender: 'agent',
          agentId: 'teacher',
          agentName: '林老师',
          agentRole: 'teacher',
          content:
            capturedPayloads.length === 1
              ? '你指的这个核心步骤很关键，你想先看一个类比还是直接试下一题？'
              : '太棒了，我们马上用一个生活中的天平例子来拆解这一步！',
          actions: [],
          status: 'completed',
          createdAt: now,
          updatedAt: now,
        };
        messages.push(reply);
        const frames: Array<[string, Record<string, unknown>]> = [
          ['round_started', { type: 'round_started', roundId }],
          ['agent_started', { type: 'agent_started', roundId, messageId: reply.id, sequence, agentId: 'teacher', agentName: '林老师', agentRole: 'teacher' }],
          ['text_delta', { type: 'text_delta', roundId, messageId: reply.id, sequence, delta: reply.content }],
          ['message_completed', { type: 'message_completed', roundId, message: reply }],
        ];
        if (capturedPayloads.length === 1) {
          frames.push([
            'awaiting_student',
            {
              type: 'awaiting_student',
              roundId,
              fromAgentId: 'teacher',
              suggestions: ['换个生活例子讲讲', '我直接试试下一题'],
            },
          ]);
        }
        frames.push(['round_completed', { type: 'round_completed', roundId, status: 'completed' }]);
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream; charset=utf-8',
          body: frames.map(([t, d]) => `event: ${t}\ndata: ${JSON.stringify(d)}\n\n`).join(''),
        });
      }
      if (request.method() === 'GET' && path === `/classroom-discussions/${discussionId}`) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ discussion: { ...discussion, messages } }),
        });
      }
      return route.continue();
    });

    await signIn(page);
    await openClassroom(page);

    // Click a visible rendered slide text element inside the main canvas to trigger "指哪问哪"
    const slideElement = page
      .locator('[class*="lessonViewport"] [id^="slide-element-"]')
      .getByText('天平与等式')
      .first();
    await expect(slideElement).toBeVisible();
    await slideElement.click();

    const refChip = page.locator('[aria-label^="已选中元素："]');
    await expect(refChip).toBeVisible();
    await page.screenshot({
      path: '/home/xcodd/.gemini/antigravity/brain/d4f9e4c4-c81e-447d-853b-a00c9831cc99/scratch/phase5-element-ref.png',
    });

    const input = page.getByLabel('写下你想追问的地方');
    await input.fill('这里为什么这样写？');
    await page.getByRole('button', { name: '发送' }).click();

    await expect.poll(() => capturedPayloads.length).toBe(1);
    expect(capturedPayloads[0]).toMatchObject({
      message: '这里为什么这样写？',
      elementReference: {
        kind: 'slide_element',
        elementId: expect.any(String),
      },
    });
    await expect(page.getByText(/引用：文字 · 天平与等式/)).toBeVisible();

    const suggestionButton = page.getByRole('button', { name: '换个生活例子讲讲' });
    await expect(suggestionButton).toBeVisible();
    await expect(page.getByRole('button', { name: '我直接试试下一题' })).toBeVisible();
    await page.screenshot({
      path: '/home/xcodd/.gemini/antigravity/brain/d4f9e4c4-c81e-447d-853b-a00c9831cc99/scratch/phase5-suggestions.png',
    });

    await suggestionButton.click();
    await expect.poll(() => capturedPayloads.length).toBe(2);
    expect(capturedPayloads[1]).toMatchObject({ message: '换个生活例子讲讲' });
    await expect(page.getByText('太棒了，我们马上用一个生活中的天平例子来拆解这一步！')).toBeVisible();
  });

  test('exports offline self-contained HTML and editable PPTX and plays exported HTML completely offline', async ({ page, context }) => {
    await signIn(page);
    await openClassroom(page);

    const exportButton = page.getByRole('button', { name: '导出课堂' });
    await expect(exportButton).toBeVisible();
    await exportButton.click();

    await expect(page.getByRole('menuitem', { name: /离线网页/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /可编辑演示文稿/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /旁白讲稿/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Word 讲稿/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /课堂归档/ })).toBeVisible();
    await page.screenshot({
      path: '/home/xcodd/.gemini/antigravity/brain/d4f9e4c4-c81e-447d-853b-a00c9831cc99/scratch/phase6a-export-menu.png',
    });

    const [htmlDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: /离线网页/ }).click(),
    ]);
    expect(htmlDownload.suggestedFilename()).toMatch(/\.html$/);
    const htmlPath = await htmlDownload.path();
    expect(htmlPath).toBeTruthy();
    const htmlContent = await readFile(htmlPath!, 'utf8');
    expect(htmlContent).toContain("connect-src 'none'");
    expect(htmlContent).not.toMatch(/https?:\/\/(?:cdn\.|unpkg\.com|cdn\.jsdelivr\.net)/i);

    const offlinePage = await context.newPage();
    const offlineErrors: string[] = [];
    offlinePage.on('pageerror', (err) => offlineErrors.push(err.message));
    await offlinePage.route('**/*', (route) => route.abort());
    await offlinePage.setContent(htmlContent, { waitUntil: 'domcontentloaded' });

    await expect(offlinePage.locator('#openmaic-player')).toBeVisible();
    await expect(offlinePage.getByText('Chalk 离线课堂')).toBeVisible();
    const nextBtn = offlinePage.getByRole('button', { name: '下一页' });
    if (await nextBtn.isEnabled()) {
      await nextBtn.click();
      await expect(offlinePage.locator('.cp-meta')).toContainText('2 /');
    }
    await offlinePage.screenshot({
      path: '/home/xcodd/.gemini/antigravity/brain/d4f9e4c4-c81e-447d-853b-a00c9831cc99/scratch/phase6a-offline-player.png',
    });
    expect(offlineErrors).toEqual([]);
    await offlinePage.close();

    await exportButton.click();
    const [pptxDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: /可编辑演示文稿/ }).click(),
    ]);
    expect(pptxDownload.suggestedFilename()).toMatch(/\.pptx$/);
    const pptxPath = await pptxDownload.path();
    expect(pptxPath).toBeTruthy();
    const pptxBytes = await readFile(pptxPath!);
    expect(pptxBytes.subarray(0, 2).toString('utf8')).toBe('PK');
  });

  test('samples live interactiveState from sandboxed interactive iframe on send without cancelling bridge', async ({ page }) => {
    const discussionId = '00000000-0000-4000-8000-000000000959';
    const now = new Date().toISOString();
    const capturedPayloads: Array<Record<string, unknown>> = [];

    await page.route('**/classroom-discussions**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      if (request.method() === 'GET' && path === '/classroom-discussions/current') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ discussion: null }),
        });
      }
      if (request.method() === 'POST' && path === '/classroom-discussions') {
        const input = request.postDataJSON() as { kind: string; id: string; sceneId: string; topic: string };
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            discussion: {
              id: discussionId,
              status: 'active',
              sceneId: input.sceneId,
              topic: input.topic,
              prompt: null,
              triggerAgentId: null,
              target: { kind: input.kind, id: input.id },
              participants: [{ id: 'teacher', name: '林老师', role: 'teacher', persona: '耐心引导。' }],
              entryCursor: {
                version: 1,
                stageId: '4DuyVUkWv3',
                sceneId: input.sceneId,
                sceneIndex: 3,
                actionIndex: 0,
                mode: 'paused',
                completed: false,
              },
              messages: [],
              createdAt: now,
              updatedAt: now,
              finishedAt: null,
            },
            created: true,
          }),
        });
      }
      if (request.method() === 'POST' && path === `/classroom-discussions/${discussionId}/rounds/stream`) {
        const payload = request.postDataJSON() as Record<string, unknown>;
        capturedPayloads.push(payload);
        const reply = {
          id: 'agt-obs-1',
          roundId: '00000000-0000-4000-8000-000000000958',
          sequence: 2,
          sender: 'agent',
          agentId: 'teacher',
          agentName: '林老师',
          agentRole: 'teacher',
          content: '我看到你刚才操作了天平实验。',
          actions: [],
          status: 'completed',
          createdAt: now,
          updatedAt: now,
        };
        const frames: Array<[string, Record<string, unknown>]> = [
          ['round_started', { type: 'round_started', roundId: reply.roundId }],
          ['agent_started', { type: 'agent_started', roundId: reply.roundId, messageId: reply.id, sequence: 2, agentId: 'teacher', agentName: '林老师', agentRole: 'teacher' }],
          ['text_delta', { type: 'text_delta', roundId: reply.roundId, messageId: reply.id, sequence: 2, delta: reply.content }],
          ['message_completed', { type: 'message_completed', roundId: reply.roundId, message: reply }],
          ['round_completed', { type: 'round_completed', roundId: reply.roundId, status: 'completed' }],
        ];
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream; charset=utf-8',
          body: frames.map(([t, d]) => `event: ${t}\ndata: ${JSON.stringify(d)}\n\n`).join(''),
        });
      }
      if (request.method() === 'GET' && path === `/classroom-discussions/${discussionId}`) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            discussion: {
              id: discussionId,
              status: 'active',
              sceneId: 'scene_interactive',
              topic: '互动观察',
              prompt: null,
              triggerAgentId: null,
              target: { kind: 'learning_session', id: '00000000-0000-4000-8000-000000000001' },
              participants: [{ id: 'teacher', name: '林老师', role: 'teacher', persona: '耐心引导。' }],
              entryCursor: {
                version: 1,
                stageId: '4DuyVUkWv3',
                sceneId: 'scene_interactive',
                sceneIndex: 3,
                actionIndex: 0,
                mode: 'paused',
                completed: false,
              },
              messages: [],
              createdAt: now,
              updatedAt: now,
              finishedAt: null,
            },
          }),
        });
      }
      return route.continue();
    });

    await signIn(page);
    await openClassroom(page);

    // Switch to the interactive balance scene (scene 4)
    await page.getByRole('button', { name: /互动探索/ }).click();
    const iframe = page.locator('iframe[title*="互动探索"]');
    await expect(iframe).toBeVisible();
    // Wait for sandboxed iframe content to load and install the bridge
    await expect(iframe.contentFrame().locator('body')).toBeVisible();

    const input = page.getByLabel('写下你想追问的地方');
    await input.fill('我现在的天平是什么状态？');
    await page.getByRole('button', { name: '发送' }).click();

    await expect.poll(() => capturedPayloads.length).toBe(1);
    expect(capturedPayloads[0]).toMatchObject({
      message: '我现在的天平是什么状态？',
      interactiveState: {
        sceneId: expect.any(String),
      },
    });
  });

  test('displays collapsible classroom-wide discussion history across scenes and completed sessions', async ({ page }) => {
    const now = new Date().toISOString();
    const pastSession = {
      id: '00000000-0000-4000-8000-000000000977',
      status: 'completed',
      sceneId: 'scene_2',
      topic: '关于“两边同时减去同一个数”的课堂追问',
      prompt: null,
      triggerAgentId: null,
      target: { kind: 'learning_session', id: '00000000-0000-4000-8000-000000000001' },
      participants: [{ id: 'teacher', name: '林老师', role: 'teacher', persona: '耐心引导。' }],
      entryCursor: {
        version: 1,
        stageId: '4DuyVUkWv3',
        sceneId: 'scene_2',
        sceneIndex: 1,
        actionIndex: 0,
        mode: 'paused',
        completed: false,
      },
      messages: [
        {
          id: 'hist-stu-1',
          roundId: 'hist-r1',
          sequence: 1,
          sender: 'student',
          agentId: null,
          agentName: null,
          agentRole: null,
          content: '为什么两边要同时减 3？',
          actions: [],
          status: 'completed',
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'hist-agt-2',
          roundId: 'hist-r1',
          sequence: 2,
          sender: 'agent',
          agentId: 'teacher',
          agentName: '林老师',
          agentRole: 'teacher',
          content: '因为等式像天平，左边拿走 3 个砝码，右边也必须拿走 3 个才能保持平衡。',
          actions: [],
          status: 'completed',
          createdAt: now,
          updatedAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
      finishedAt: now,
    };

    await page.route('**/classroom-discussions**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === 'GET' && url.pathname === '/classroom-discussions') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ discussions: [pastSession] }),
        });
      }
      if (request.method() === 'GET' && url.pathname === '/classroom-discussions/current') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ discussion: null }),
        });
      }
      return route.continue();
    });

    await signIn(page);
    await openClassroom(page);

    const historyGroup = page.getByRole('region', { name: '课堂讨论' }).locator('section[aria-label="本课历史讨论"]');
    await expect(historyGroup).toBeVisible();
    await expect(historyGroup).toContainText('本课讨论记录（1）');

    const toggleButton = historyGroup.getByRole('button', { name: /为什么两边要同时减 3？/ });
    await expect(toggleButton).toBeVisible();
    await toggleButton.click();

    await expect(historyGroup).toContainText('因为等式像天平，左边拿走 3 个砝码');
    await page.screenshot({
      path: '/home/xcodd/.gemini/antigravity/brain/d4f9e4c4-c81e-447d-853b-a00c9831cc99/scratch/phase5-discussion-history.png',
    });
  });
});
