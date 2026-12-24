import { describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '@chalk/agent-harness';

import {
  createCreateClassroomTool,
  createStartClassroomGenerationTool,
  createGenerateClassroomSceneTool,
  createOpenClassroomTool,
  type ClassroomToolAdapter,
} from '../../../src/agent/tools/classroom';

function makeAdapter(overrides: Partial<ClassroomToolAdapter> = {}): ClassroomToolAdapter {
  return {
    startGeneration: vi.fn(async (_ownerId, input) => ({
      runId: 'run-outline-1',
      classroomId: 'cls-draft-1',
      title: input.title ?? '勾股定理入门',
      status: 'running',
    })),
    createClassroom: vi.fn(async (_ownerId, input) => ({
      classroomId: 'cls-1',
      artifactId: 'art-1',
      version: 1,
      title: input.title,
      plannedScenes: input.plannedScenes,
    })),
    generateScene: vi.fn(async (_ownerId, input, onProgress) => {
      onProgress?.({ phase: 'content', message: `正在生成第 ${input.order} 页内容…` });
      onProgress?.({ phase: 'actions', message: `正在生成第 ${input.order} 页讲解…` });
      return {
        classroomId: input.classroomId,
        artifactId: `art-${input.order + 1}`,
        version: input.order + 1,
        title: '勾股定理入门',
        sceneId: `scene_p${input.order}`,
        sceneTitle: input.title,
        sceneType: input.type,
        order: input.order,
        sceneCount: input.order,
        plannedCount: 3,
        actionCount: 4,
      };
    }),
    listClassrooms: vi.fn(async () => [
      { id: 'cls-1', title: '勾股定理入门', artifactId: 'art-1', sceneCount: 3, updatedAt: '2026-12-24T00:00:00.000Z' },
      { id: 'cls-2', title: '二次函数顶点式', artifactId: 'art-2', sceneCount: 4, updatedAt: '2026-12-23T00:00:00.000Z' },
    ]),
    getClassroom: vi.fn(async (_ownerId, id) =>
      id === 'cls-1'
        ? { id: 'cls-1', title: '勾股定理入门', artifactId: 'art-1', sceneCount: 3 }
        : null,
    ),
    ...overrides,
  };
}

describe('classroom agent tools', () => {
  it('registers create_classroom, generate_classroom_scene, start_classroom_generation, and open_classroom cleanly in ToolRegistry', () => {
    const adapter = makeAdapter();
    const registry = new ToolRegistry([
      createCreateClassroomTool(adapter),
      createGenerateClassroomSceneTool(adapter),
      createStartClassroomGenerationTool(adapter),
      createOpenClassroomTool(adapter),
    ]);
    expect(registry.list().map((tool) => tool.name)).toEqual([
      'create_classroom',
      'generate_classroom_scene',
      'start_classroom_generation',
      'open_classroom',
    ]);
    const sceneToolSummary = registry.list().find((tool) => tool.name === 'generate_classroom_scene');
    expect(sceneToolSummary?.limits?.timeoutMs).toBe(300_000);
  });

  it('starts visual outline generation for a new classroom and updates scenes on an existing classroom', async () => {
    const adapter = makeAdapter();
    const startTool = createStartClassroomGenerationTool(adapter);
    const sceneTool = createGenerateClassroomSceneTool(adapter);

    const started = await startTool.execute(
      {
        title: '勾股定理入门',
        requirements: '面向初二学生，通过面积拼接直观理解勾股定理，包含讲解、互动和小测。',
      },
      { ownerId: 'user-1', sessionId: 'sess-1' },
      new AbortController().signal,
    );

    expect(started.details).toMatchObject({
      type: 'classroom_generation',
      runId: 'run-outline-1',
      classroomId: 'cls-draft-1',
      title: '勾股定理入门',
      status: 'running',
    });

    const updates: unknown[] = [];
    const generated = await sceneTool.execute(
      {
        classroomId: 'cls-1',
        order: 1,
        title: '生活情境引入',
        type: 'slide',
        description: '通过梯子靠墙问题引入直角三角形三边关系。',
        keyPoints: ['直角边与斜边', '三边长度关系'],
      },
      { ownerId: 'user-1', sessionId: 'sess-1' },
      new AbortController().signal,
      (update) => updates.push(update),
    );

    expect(updates).toHaveLength(2);
    expect(generated.details).toMatchObject({
      type: 'classroom_scene_added',
      classroomId: 'cls-1',
      artifactId: 'art-2',
      sceneId: 'scene_p1',
      sceneTitle: '生活情境引入',
      sceneType: 'slide',
      order: 1,
      sceneCount: 1,
      plannedCount: 3,
      actionCount: 4,
    });
  });

  it('fails closed when ownerId is missing on classroom tools', async () => {
    const adapter = makeAdapter();
    const startTool = createStartClassroomGenerationTool(adapter);
    const sceneTool = createGenerateClassroomSceneTool(adapter);
    const openTool = createOpenClassroomTool(adapter);

    await expect(
      startTool.execute(
        { requirements: '无主课堂测试' },
        { ownerId: '', sessionId: 'sess-1' },
        new AbortController().signal,
      ),
    ).rejects.toThrow('authenticated owner');

    await expect(
      sceneTool.execute(
        { classroomId: 'cls-1', order: 1, title: 'p1', type: 'slide', description: 'd', keyPoints: ['k'] },
        { ownerId: '', sessionId: 'sess-1' },
        new AbortController().signal,
      ),
    ).rejects.toThrow('authenticated owner');

    await expect(
      openTool.execute({}, { ownerId: '', sessionId: 'sess-1' }, new AbortController().signal),
    ).rejects.toThrow('authenticated owner');
  });

  it('opens an owned classroom by exact id or unique title query, and lists when omitted', async () => {
    const adapter = makeAdapter();
    const openTool = createOpenClassroomTool(adapter);

    const byId = await openTool.execute(
      { classroomId: 'cls-1' },
      { ownerId: 'user-1', sessionId: 'sess-1' },
      new AbortController().signal,
    );
    expect(byId.details).toMatchObject({
      type: 'classroom_open',
      classroomId: 'cls-1',
      title: '勾股定理入门',
      sceneCount: 3,
    });

    const byQuery = await openTool.execute(
      { query: '二次函数' },
      { ownerId: 'user-1', sessionId: 'sess-1' },
      new AbortController().signal,
    );
    expect(byQuery.details).toMatchObject({
      type: 'classroom_open',
      classroomId: 'cls-2',
      title: '二次函数顶点式',
    });

    const listed = await openTool.execute(
      {},
      { ownerId: 'user-1', sessionId: 'sess-1' },
      new AbortController().signal,
    );
    expect(listed.details).toMatchObject({
      type: 'classroom_list',
      classrooms: expect.arrayContaining([expect.objectContaining({ id: 'cls-1' })]),
    });
  });

  it('forwards custom roster on create_classroom and slide-only design/instruction on generate_classroom_scene', async () => {
    const adapter = makeAdapter();
    const createTool = createCreateClassroomTool(adapter);
    const sceneTool = createGenerateClassroomSceneTool(adapter);

    const created = await createTool.execute(
      {
        title: '明朝三百年',
        description: '以制度演化为主线讲清明朝兴衰。',
        plannedScenes: [
          { order: 1, title: '明朝三百年核心问题', type: 'slide' },
          { order: 2, title: '奏章流转模拟', type: 'interactive' },
        ],
        roster: [
          { name: '史讲席', role: 'teacher', persona: '以制度推演串联明史。' },
          { name: '问者', role: 'student', persona: '总追问制度漏洞。' },
        ],
      },
      { ownerId: 'user-1', sessionId: 'sess-1' },
      new AbortController().signal,
    );
    expect(created.details).toMatchObject({
      type: 'classroom_created',
      classroomId: 'cls-1',
    });
    expect(adapter.createClassroom).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        roster: [
          { name: '史讲席', role: 'teacher', persona: '以制度推演串联明史。' },
          { name: '问者', role: 'student', persona: '总追问制度漏洞。' },
        ],
      }),
    );

    await sceneTool.execute(
      {
        classroomId: 'cls-1',
        order: 1,
        title: '明朝三百年核心问题',
        type: 'slide',
        description: '用一条核心问题引入整堂明史课。',
        keyPoints: ['废相集权', '制度演进'],
        design: '两栏对照布局，左侧核心问题大字，右侧四阶段时间带，宣纸米白底。',
        instruction: '把右侧卡片改成四段对照。',
      },
      { ownerId: 'user-1', sessionId: 'sess-1' },
      new AbortController().signal,
    );
    expect(adapter.generateScene).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        design: '两栏对照布局，左侧核心问题大字，右侧四阶段时间带，宣纸米白底。',
        instruction: '把右侧卡片改成四段对照。',
        signal: expect.any(AbortSignal),
      }),
      expect.any(Function),
    );

    await expect(
      sceneTool.execute(
        {
          classroomId: 'cls-1',
          order: 2,
          title: '随堂小测',
          type: 'quiz',
          description: '三道概念应用题。',
          keyPoints: ['制度因果'],
          design: '不应该在 quiz 上出现',
        },
        { ownerId: 'user-1', sessionId: 'sess-1' },
        new AbortController().signal,
      ),
    ).rejects.toThrow('only accepts design for slide pages');
  });
});
