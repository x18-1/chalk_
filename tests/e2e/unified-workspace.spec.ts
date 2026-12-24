import { expect, test, type Page } from '@playwright/test';

import { classroomRecords, signIn } from './support/chalkboard';

const apiBaseUrl = (process.env.E2E_API_URL ?? 'http://localhost:3001').replace(/\/$/, '');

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

test('serves unified LLM-first workspace directly at / with Chalkboard stage closed by default', async ({ page }) => {
  await signIn(page);
  await page.goto('/?new=1');

  await expect(page).toHaveURL(/\/\?new=1$/);
  await expect(page.getByRole('heading', { name: '把问题写下来' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Chalkboard 舞台' })).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: '学习上下文' })).toHaveCount(0);

  await page.getByRole('button', { name: '展开学习上下文' }).click();
  await expect(page.getByRole('complementary', { name: '学习上下文' })).toBeVisible();
  await page.getByRole('button', { name: '收起学习上下文' }).last().click();
  await expect(page.getByRole('complementary', { name: '学习上下文' })).toHaveCount(0);
});

test('opens single-page Chalkboard stage on demand, switches historical scene cards, and supports fullscreen & close', async ({ page }) => {
  await signIn(page);
  const conversationId = await createConversation(page, '统一工作区即兴黑板测试');

  try {
    await page.route(`**/chat/${conversationId}/messages`, async (route) => {
      await route.fulfill({
        json: {
          messages: [
            { role: 'user', timestamp: Date.now() - 3_000, content: '画一下等腰三角形和勾股定理' },
            {
              role: 'assistant',
              timestamp: Date.now() - 2_000,
              content: [
                { type: 'toolCall', id: 'scene-call-1', name: 'render_chalkboard', arguments: {} },
                { type: 'toolCall', id: 'scene-call-2', name: 'render_chalkboard', arguments: {} },
              ],
              stopReason: 'toolUse',
            },
            {
              role: 'toolResult',
              toolCallId: 'scene-call-1',
              toolName: 'render_chalkboard',
              isError: false,
              timestamp: Date.now() - 1_500,
              content: [{ type: 'text', text: '已在右侧舞台展示等腰三角形。' }],
              details: {
                type: 'scene',
                scene: {
                  id: 'scene-iso',
                  title: '等腰三角形性质',
                  order: 0,
                  type: 'slide',
                  actionCount: 0,
                  content: {
                    type: 'slide',
                    canvas: {
                      elements: [{ type: 'text', content: 'AB = AC, ∠B = ∠C', left: 100, top: 80, width: 320, height: 60 }],
                    },
                  },
                },
              },
            },
            {
              role: 'toolResult',
              toolCallId: 'scene-call-2',
              toolName: 'render_chalkboard',
              isError: false,
              timestamp: Date.now() - 1_000,
              content: [{ type: 'text', text: '已在右侧舞台展示勾股定理。' }],
              details: {
                type: 'scene',
                scene: {
                  id: 'scene-pythag',
                  title: '勾股定理关系',
                  order: 1,
                  type: 'slide',
                  actionCount: 0,
                  content: {
                    type: 'slide',
                    canvas: {
                      elements: [{ type: 'text', content: 'a² + b² = c²', left: 100, top: 80, width: 280, height: 60 }],
                    },
                  },
                },
              },
            },
            {
              role: 'assistant',
              timestamp: Date.now(),
              content: [{ type: 'text', text: '可以点击上方卡片在右侧黑板之间切换。' }],
              stopReason: 'stop',
            },
          ],
        },
      });
    });

    await page.goto(`/?conversation=${conversationId}`);
    const stage = page.getByRole('region', { name: 'Chalkboard 舞台' });
    await expect(stage).toBeVisible();
    await expect(page.getByRole('figure', { name: 'Chalkboard Scene：勾股定理关系' })).toContainText('a² + b² = c²');

    // Clicking the earlier compact stage card switches the right stage back to Scene 1.
    await page.getByRole('button', { name: /等腰三角形性质/ }).last().click();
    await expect(page.getByRole('figure', { name: 'Chalkboard Scene：等腰三角形性质' })).toContainText('AB = AC');

    // Fullscreen toggle and Escape exit.
    await page.getByRole('button', { name: '全屏展开舞台' }).click();
    await expect(page.getByRole('button', { name: '退出舞台全屏' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '全屏展开舞台' })).toBeVisible();

    // Closing stage returns to centered chat; clicking header pill restores it.
    await page.getByRole('button', { name: '收起黑板舞台' }).click();
    await expect(stage).toHaveCount(0);
    await page.getByRole('button', { name: '黑板舞台' }).click();
    await expect(stage).toBeVisible();
  } finally {
    await deleteConversation(page, conversationId);
  }
});

test('opens a full classroom from Chat tool and shares a single left conversation column between AI tutor and classroom discussion', async ({ page }) => {
  await signIn(page);
  const records = await classroomRecords(page);
  const target = records.find((record) => record.title === '等式的性质与移项变号') ?? records[0];
  expect(target, 'Expected at least one seeded classroom').toBeDefined();

  const conversationId = await createConversation(page, '打开完整课堂测试');
  try {
    await page.goto(`/?conversation=${conversationId}`);
    await page.route(`**/chat/${conversationId}/stream`, async (route) => {
      const events = [
        ['tool_started', { toolCallId: 'open-cls-1', toolName: 'open_classroom' }],
        ['tool_finished', {
          toolCallId: 'open-cls-1',
          toolName: 'open_classroom',
          isError: false,
          result: {
            content: [{ type: 'text', text: `已在右侧 Chalkboard 舞台打开课堂「${target!.title}」。` }],
            details: {
              type: 'classroom_open',
              classroomId: target!.id,
              title: target!.title,
              artifactId: 'seeded',
            },
          },
        }],
        ['message_completed', { message: { role: 'assistant', content: [{ type: 'text', text: '我已在右侧打开这堂课，随时可以开始播放或切换到本课讨论。' }], stopReason: 'stop' } }],
        ['result', { status: 'completed' }],
      ];
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `${events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join('')}`,
      });
    });

    await page.getByLabel('消息内容').fill(`帮我打开${target!.title}这堂课`);
    await page.getByRole('button', { name: '发送消息' }).click();

    const stage = page.getByRole('region', { name: 'Chalkboard 舞台' });
    await expect(stage).toBeVisible({ timeout: 15_000 });
    await expect(stage.getByRole('heading', { name: target!.title })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('separator', { name: '调整对话与黑板舞台宽度' })).toBeVisible();

    // Vertical left SceneRail is shown by default inside the embedded right classroom and can collapse/reopen.
    const sceneRail = stage.getByRole('complementary', { name: '课程场景' });
    await expect(sceneRail).toBeVisible();
    await stage.getByRole('button', { name: '收起课程场景栏' }).click();
    await expect(sceneRail).toHaveCount(0);
    await stage.getByRole('button', { name: '展开课程场景栏' }).click();
    await expect(sceneRail).toBeVisible();

    // Notes panel docks side-by-side below the stage header (never overlaps header or canvas).
    await stage.getByRole('button', { name: '讲义' }).click();
    const notes = stage.getByRole('complementary', { name: '本课讲义' });
    await expect(notes).toBeVisible();
    const [headerBox, notesBox, railBox] = await Promise.all([
      stage.locator('header').first().boundingBox(),
      notes.boundingBox(),
      sceneRail.boundingBox(),
    ]);
    expect(headerBox && notesBox && railBox).toBeTruthy();
    expect(notesBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 2);
    expect(notesBox!.x).toBeGreaterThan(railBox!.x + railBox!.width);
    await stage.getByRole('button', { name: '关闭讲义' }).click();

    // Single left column switches cleanly between AI 导师 and 本课讨论.
    const tabs = page.getByRole('tablist', { name: '对话模式切换' });
    await expect(tabs).toBeVisible();
    await tabs.getByRole('tab', { name: '本课讨论' }).click();
    await expect(page.getByRole('region', { name: '课堂讨论' })).toBeVisible();

    await tabs.getByRole('tab', { name: 'AI 导师' }).click();
    await expect(page.getByText('我已在右侧打开这堂课，随时可以开始播放或切换到本课讨论。')).toBeVisible();
  } finally {
    await deleteConversation(page, conversationId);
  }
});

test('streams teaching skills and step-by-step live classroom authoring tools with live right-stage updates', async ({ page }) => {
  await signIn(page);
  const conversationId = await createConversation(page, '实时建课与技能流展示测试');
  const mockClassroomId = 'e2e-live-cls-1';
  const now = new Date().toISOString();
  let latestArtifactId = 'art-1';
  let latestVersion = 1;

  const plannedScenes = [
    { order: 1, title: '正方形面积与直角三角形', type: 'slide' },
    { order: 2, title: '随堂检测', type: 'quiz' },
  ];

  const coverDocument = {
    version: '1.0',
    stage: {
      id: 'stage-pythag',
      name: '勾股定理探索',
      description: '用面积直觉理解勾股定理',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      languageDirective: '简体中文',
      plannedScenes,
      agentProfiles: [
        { id: 'teacher-1', name: '林老师', role: 'teacher', persona: '温和清晰', priority: 1 },
      ],
    },
    scenes: [
      {
        id: 'scene_authoring_cover',
        stageId: 'stage-pythag',
        type: 'slide',
        title: '正在构建：勾股定理探索',
        order: 0,
        content: {
          type: 'slide',
          canvas: {
            id: 'canvas-cover',
            viewportSize: 1000,
            viewportRatio: 0.5625,
            background: { type: 'solid', color: '#FAF8F4' },
            elements: [
              { id: 'cover-title', type: 'text', content: '勾股定理探索 · 正在生成第 1 页', left: 100, top: 180, width: 800, height: 80 },
            ],
          },
        },
        actions: [],
      },
    ],
  };

  const sceneOneDocument = {
    ...coverDocument,
    scenes: [
      {
        id: 'scene_p1',
        stageId: 'stage-pythag',
        type: 'slide',
        title: '正方形面积与直角三角形',
        order: 1,
        content: {
          type: 'slide',
          canvas: {
            id: 'canvas-p1',
            viewportSize: 1000,
            viewportRatio: 0.5625,
            background: { type: 'solid', color: '#FAF8F4' },
            elements: [
              { id: 'el-title', type: 'text', content: 'a² + b² = c² 面积拼接证明', left: 100, top: 100, width: 760, height: 70 },
            ],
          },
        },
        actions: [
          { id: 'act-1', type: 'speech', text: '我们先观察直角三角形三条边上的正方形面积。' },
          { id: 'act-2', type: 'spotlight', elementId: 'el-title' },
          { id: 'act-3', type: 'speech', text: '两条直角边上的正方形面积之和恰好等于斜边上的正方形面积。' },
        ],
      },
    ],
  };

  const summaryPayload = () => ({
    id: mockClassroomId,
    title: '勾股定理探索',
    description: '用面积直觉理解勾股定理',
    createdAt: now,
    updatedAt: now,
    latestArtifact: {
      id: latestArtifactId,
      version: latestVersion,
      contentHash: `hash-${latestArtifactId}`,
      createdAt: now,
    },
    generation: null,
  });

  try {
    await page.route('**/classrooms', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const body = (await response.json()) as { classrooms: unknown[] };
      await route.fulfill({
        status: 200,
        json: { classrooms: [summaryPayload(), ...body.classrooms] },
      });
    });

    await page.route(`**/classrooms/${mockClassroomId}/artifacts/**`, async (route) => {
      const url = route.request().url();
      if (url.endsWith('/learning-session')) {
        const isArt2 = url.includes('/art-2/');
        const artifactId = isArt2 ? 'art-2' : 'art-1';
        await route.fulfill({
          status: 200,
          json: {
            created: true,
            learningSession: {
              id: 'ls-live-1',
              classroomId: mockClassroomId,
              artifactId,
              cursor: {
                version: 1,
                stageId: 'stage-pythag',
                sceneId: isArt2 ? 'scene_p1' : 'scene_authoring_cover',
                sceneIndex: 0,
                actionIndex: 0,
                mode: 'idle',
                completed: false,
              },
              revision: 1,
              createdAt: now,
              updatedAt: now,
            },
          },
        });
        return;
      }
      const isArt2 = url.endsWith('/art-2');
      await route.fulfill({
        status: 200,
        json: {
          ...summaryPayload(),
          latestArtifact: {
            id: isArt2 ? 'art-2' : 'art-1',
            version: isArt2 ? 2 : 1,
            contentHash: isArt2 ? 'hash-art-2' : 'hash-art-1',
            createdAt: now,
          },
          document: isArt2 ? sceneOneDocument : coverDocument,
        },
      });
    });

    await page.route('**/learning-sessions/ls-live-1/quiz-attempts', async (route) => {
      await route.fulfill({ status: 200, json: { quizAttempts: [] } });
    });

    await page.route('**/learning-sessions/ls-live-1/cursor', async (route) => {
      const payload = route.request().postDataJSON() as { expectedRevision?: number; cursor?: unknown };
      await route.fulfill({
        status: 200,
        json: {
          learningSession: {
            id: 'ls-live-1',
            classroomId: mockClassroomId,
            artifactId: latestArtifactId,
            cursor: payload.cursor ?? { sceneIndex: 0, actionIndex: 0, mode: 'idle', completed: false },
            revision: (payload.expectedRevision ?? 1) + 1,
            createdAt: now,
            updatedAt: now,
          },
        },
      });
    });

    await page.goto(`/?conversation=${conversationId}`);
    await page.route(`**/chat/${conversationId}/stream`, async (route) => {
      latestArtifactId = 'art-2';
      latestVersion = 2;
      const events = [
        ['tool_started', { toolCallId: 'sk-1', toolName: 'read_skill', args: { name: 'predict-observe-explain' } }],
        ['tool_finished', {
          toolCallId: 'sk-1',
          toolName: 'read_skill',
          isError: false,
          result: {
            content: [{ type: 'text', text: 'Loaded POE teaching skill.' }],
            details: { skillName: 'predict-observe-explain' },
          },
        }],
        ['tool_started', { toolCallId: 'create-1', toolName: 'create_classroom', args: { title: '勾股定理探索', plannedScenes } }],
        ['tool_finished', {
          toolCallId: 'create-1',
          toolName: 'create_classroom',
          isError: false,
          result: {
            content: [{ type: 'text', text: '已创建课堂「勾股定理探索」。' }],
            details: {
              type: 'classroom_created',
              classroomId: mockClassroomId,
              artifactId: 'art-1',
              title: '勾股定理探索',
              plannedScenes,
            },
          },
        }],
        ['tool_started', {
          toolCallId: 'scene-1',
          toolName: 'generate_classroom_scene',
          args: { classroomId: mockClassroomId, order: 1, title: '正方形面积与直角三角形', type: 'slide' },
        }],
        ['tool_updated', {
          toolCallId: 'scene-1',
          toolName: 'generate_classroom_scene',
          update: {
            details: {
              type: 'classroom_scene_progress',
              classroomId: mockClassroomId,
              order: 1,
              sceneTitle: '正方形面积与直角三角形',
              phase: 'actions',
              message: '正在生成第 1 页教师讲解与课堂互动动作…',
            },
          },
        }],
        ['tool_finished', {
          toolCallId: 'scene-1',
          toolName: 'generate_classroom_scene',
          isError: false,
          result: {
            content: [{ type: 'text', text: '已生成第 1 页「正方形面积与直角三角形」。' }],
            details: {
              type: 'classroom_scene_added',
              classroomId: mockClassroomId,
              artifactId: 'art-2',
              title: '勾股定理探索',
              sceneId: 'scene_p1',
              sceneTitle: '正方形面积与直角三角形',
              sceneType: 'slide',
              order: 1,
              actionCount: 3,
              sceneCount: 1,
              plannedCount: 2,
            },
          },
        }],
        ['message_completed', { message: { role: 'assistant', content: [{ type: 'text', text: '我已经按 POE 教学法在右侧建好了第 1 页，可以边看边继续生成后续页面。' }], stopReason: 'stop' } }],
        ['result', { status: 'completed' }],
      ];
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `${events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join('')}`,
      });
    });

    await page.getByLabel('消息内容').fill('帮我生成一堂勾股定理入门课');
    await page.getByRole('button', { name: '发送消息' }).click();

    // Left Chat collapses consecutive Skill & tool steps into one OpenMAIC-style group by default.
    const toolGroupButton = page.getByRole('button', { name: /已完成 3 个步骤/ });
    await expect(toolGroupButton).toBeVisible({ timeout: 15_000 });
    await expect(toolGroupButton).toHaveAttribute('aria-expanded', 'false');
    await toolGroupButton.click();
    await expect(toolGroupButton).toHaveAttribute('aria-expanded', 'true');

    await expect(page.getByText('读取教学技能', { exact: true })).toBeVisible();
    await expect(page.getByText('predict-observe-explain', { exact: true })).toBeVisible();
    await expect(page.getByText('创建课堂', { exact: true })).toBeVisible();
    await expect(page.getByText('生成第 1 页', { exact: true })).toBeVisible();
    await expect(page.getByText('3 条讲解动作', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /查看第 1 页/ })).toBeVisible();

    // Expanding a single row reveals its detailed status line.
    await page.getByRole('button', { name: /^读取教学技能/ }).click();
    await expect(page.getByText('已加载教学策略「预测-观察-解释 (POE)」。')).toBeVisible();

    // Right Chalkboard stage opens live with vertical SceneRail and updated Scene 1 content.
    const stage = page.getByRole('region', { name: 'Chalkboard 舞台' });
    await expect(stage).toBeVisible({ timeout: 15_000 });
    await expect(stage.getByRole('heading', { name: '勾股定理探索' }).first()).toBeVisible();
    await expect(stage.getByRole('complementary', { name: '课程场景' })).toBeVisible();
    await expect(stage.getByText('a² + b² = c² 面积拼接证明').last()).toBeVisible({ timeout: 15_000 });
  } finally {
    await deleteConversation(page, conversationId);
  }
});

test('transitions cleanly when confirming a draft outline without bouncing back to the completed outline form', async ({ page }) => {
  await signIn(page);
  const conversationId = await createConversation(page, '确认大纲防409回跳测试');
  const outlineRunId = 'e2e-outline-run-1';
  const progressiveRunId = 'e2e-progressive-run-2';
  const mockClassroomId = 'e2e-draft-cls-1';
  const now = new Date().toISOString();
  let confirmed = false;

  const outlinePayload = {
    courseTitle: '一元一次方程入门',
    languageDirective: '简体中文，面向七年级学生',
    outlines: [
      {
        id: 's-1',
        type: 'slide',
        title: '天平与等式直觉',
        description: '用天平模型建立等式两边同时加减的直观认识。',
        keyPoints: ['天平平衡类比', '移项变号原理'],
        order: 1,
      },
      {
        id: 's-2',
        type: 'quiz',
        title: '快速检验',
        description: '完成两道移项变号基础题。',
        keyPoints: ['移项检验'],
        order: 2,
      },
    ],
  };

  const outlineRun = {
    id: outlineRunId,
    draftId: 'e2e-draft-1',
    classroomId: mockClassroomId,
    outlineRevisionId: null,
    stage: 'outline',
    status: 'completed',
    draftStatus: 'outline_ready',
    attempt: 1,
    requirements: '一元一次方程入门',
    context: {},
    cancelRequested: false,
    previewReady: false,
    publishReady: false,
    candidateVersion: 'cand-1',
    prompt: null,
    model: null,
    outline: outlinePayload,
    scenes: [],
    mediaTasks: [],
    progress: null,
    error: null,
    startedAt: now,
    finishedAt: now,
  };

  const progressiveRun = {
    ...outlineRun,
    id: progressiveRunId,
    outlineRevisionId: 'rev-1',
    stage: 'progressive',
    status: 'running',
    draftStatus: 'generating',
    previewReady: true,
    publishReady: false,
    progress: { total: 2, completed: 1, failed: 0, currentSceneId: 's-2', media: null },
    scenes: [
      {
        id: 'gen-s-1',
        outlineId: 's-1',
        type: 'slide',
        order: 1,
        outline: outlinePayload.outlines[0],
        content: {
          type: 'slide',
          canvas: {
            id: 'canvas-eq-1',
            viewportSize: 1000,
            viewportRatio: 0.5625,
            background: { type: 'solid', color: '#FAF8F4' },
            elements: [
              { id: 'eq-title', type: 'text', content: '等式就像一架平衡的天平', left: 100, top: 100, width: 760, height: 70 },
            ],
          },
        },
        actions: [{ id: 'eq-act-1', type: 'speech', text: '左右两边同时加上同一个数，天平仍然平衡。' }],
        status: 'completed',
        phase: 'completed',
        attempt: 1,
        prompt: null,
        model: null,
        error: null,
        startedAt: now,
        finishedAt: now,
      },
      {
        id: 'gen-s-2',
        outlineId: 's-2',
        type: 'quiz',
        order: 2,
        outline: outlinePayload.outlines[1],
        content: null,
        actions: null,
        status: 'running',
        phase: 'content',
        attempt: 1,
        prompt: null,
        model: null,
        error: null,
        startedAt: now,
        finishedAt: null,
      },
    ],
  };

  try {
    await page.route('**/classrooms', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const body = (await response.json()) as { classrooms: unknown[] };
      await route.fulfill({
        status: 200,
        json: {
          classrooms: [
            {
              id: mockClassroomId,
              title: '一元一次方程入门',
              description: null,
              createdAt: now,
              updatedAt: now,
              latestArtifact: null,
              generation: {
                runId: confirmed ? progressiveRunId : outlineRunId,
                draftId: 'e2e-draft-1',
                stage: confirmed ? 'progressive' : 'outline',
                status: confirmed ? 'running' : 'completed',
                draftStatus: confirmed ? 'generating' : 'outline_ready',
              },
            },
            ...body.classrooms,
          ],
        },
      });
    });

    await page.route(`**/classroom-generation-runs/${outlineRunId}`, async (route) => {
      await route.fulfill({ json: { generationRun: outlineRun } });
    });

    await page.route(`**/classroom-generation-runs/${outlineRunId}/outline-revisions`, async (route) => {
      confirmed = true;
      await route.fulfill({
        status: 202,
        json: {
          created: true,
          outlineRevision: { id: 'rev-1', number: 1, contentHash: 'hash-rev-1', createdAt: now },
          generationRun: progressiveRun,
        },
      });
    });

    await page.route(`**/classroom-generation-runs/${progressiveRunId}`, async (route) => {
      await route.fulfill({ json: { generationRun: progressiveRun } });
    });

    await page.goto(`/?conversation=${conversationId}&draft=${outlineRunId}`);

    const stage = page.getByRole('region', { name: 'Chalkboard 舞台' });
    await expect(stage).toBeVisible({ timeout: 15_000 });
    await expect(stage.getByText('天平与等式直觉')).toBeVisible();

    // Both "审阅大纲" (for inline edits) and primary "确认并生成整堂课" are immediately visible.
    await expect(stage.getByRole('button', { name: '审阅大纲' })).toBeVisible();
    await stage.getByRole('button', { name: '确认并生成整堂课' }).click();

    // Must transition straight into the live playable draft preview with SceneRail — never bounce back to the outline form.
    await expect(stage.getByRole('complementary', { name: '课程场景' })).toBeVisible({ timeout: 15_000 });
    await expect(stage.getByText('等式就像一架平衡的天平').last()).toBeVisible({ timeout: 15_000 });
    await expect(stage.getByText('1 / 2 个场景已就绪')).toBeVisible();
    await expect(stage.getByRole('button', { name: '确认并生成整堂课' })).toHaveCount(0);
  } finally {
    await deleteConversation(page, conversationId);
  }
});

test('renders ask_user plan card with skill badges and submits learner choice as next message', async ({ page }) => {
  await signIn(page);
  const conversationId = await createConversation(page, '课程方案确认卡片测试');
  const submittedMessages: string[] = [];

  try {
    let turnCount = 0;
    await page.goto(`/?conversation=${conversationId}`);
    await page.route(`**/chat/${conversationId}/stream`, async (route) => {
      turnCount += 1;
      const payload = route.request().postDataJSON() as { message?: string; content?: string };
      submittedMessages.push(payload.message ?? payload.content ?? '');
      const events: Array<[string, Record<string, unknown>]> =
        turnCount === 1
          ? [
              ['tool_started', { toolCallId: 'tc-skill-1', toolName: 'read_skill', args: { name: 'stage-design' } }],
              ['tool_finished', {
                toolCallId: 'tc-skill-1',
                toolName: 'read_skill',
                isError: false,
                result: { content: [{ type: 'text', text: 'Loaded stage-design' }], details: { skillName: 'stage-design' } },
              }],
              ['tool_started', { toolCallId: 'tc-skill-2', toolName: 'read_skill', args: { name: 'lecture-style' } }],
              ['tool_finished', {
                toolCallId: 'tc-skill-2',
                toolName: 'read_skill',
                isError: false,
                result: { content: [{ type: 'text', text: 'Loaded lecture-style' }], details: { skillName: 'lecture-style' } },
              }],
              ['tool_started', {
                toolCallId: 'tc-ask-1',
                toolName: 'ask_user',
                args: { question: '我给你排了一份 8 页的《明朝三百年》系统讲授课堂，按这个方案开始建吗？' },
              }],
              ['tool_finished', {
                toolCallId: 'tc-ask-1',
                toolName: 'ask_user',
                isError: false,
                result: {
                  content: [{ type: 'text', text: 'Question card sent to learner.' }],
                  details: {
                    type: 'ask_user',
                    question: '我给你排了一份 8 页的《明朝三百年》系统讲授课堂，按这个方案开始建吗？',
                    details: '**课堂风格**：大师讲授式\n\n1. 明朝三百年核心问题\n2. 洪武废相与集权',
                    options: [
                      { id: 'proceed', label: '就按这个建', recommended: true },
                      { id: 'compact', label: '做成 5 页精简版' },
                    ],
                  },
                },
              }],
              ['result', { status: 'completed' }],
            ]
          : [
              ['message_completed', { message: { role: 'assistant', content: [{ type: 'text', text: '好的，马上为你按精简版开始搭建课堂。' }], stopReason: 'stop' } }],
              ['result', { status: 'completed' }],
            ];
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `${events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join('')}`,
      });
    });

    await page.getByLabel('消息内容').fill('我想学明朝的历史');
    await page.getByRole('button', { name: '发送消息' }).click();

    const askCard = page.getByRole('region', { name: '课程方案确认' });
    await expect(askCard).toBeVisible({ timeout: 15_000 });
    await expect(askCard.getByText('课堂设计', { exact: true })).toBeVisible();
    await expect(askCard.getByText('大师讲授', { exact: true })).toBeVisible();
    await expect(askCard.getByText('等你回答')).toBeVisible();
    await expect(askCard.getByText('明朝三百年核心问题')).toBeVisible();

    await askCard.getByRole('button', { name: /做成 5 页精简版/ }).click();
    await askCard.getByRole('button', { name: '提交' }).click();

    await expect(askCard.getByText('已回答')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('好的，马上为你按精简版开始搭建课堂。')).toBeVisible({ timeout: 10_000 });
    expect(submittedMessages).toEqual(['我想学明朝的历史', '做成 5 页精简版']);
  } finally {
    await deleteConversation(page, conversationId);
  }
});
