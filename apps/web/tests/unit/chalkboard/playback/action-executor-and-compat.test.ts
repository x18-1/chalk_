import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseStageDocument } from '@chalk/chalkboard';
import {
  adaptOpenMaicClassroomResponse,
  ChalkboardPlaybackController,
  createChalkboardRuntime,
  executeAction,
  loadCursorSnapshot,
  saveCursorSnapshot,
  type ActionExecutor,
  type CursorSnapshotStore,
} from '../../../../src/features/chalkboard/playback';

const liveClassroom = JSON.parse(
  readFileSync(
    new URL('../../../../../../packages/chalkboard/tests/fixtures/openmaic-live-classroom.json', import.meta.url),
    'utf8',
  ),
) as unknown;

const liveResponse = { success: true, classroom: liveClassroom };

class MemoryCursorStore implements CursorSnapshotStore {
  private readonly values = new Map<string, unknown>();

  async load(stageId: string): Promise<unknown> {
    return this.values.get(stageId) ?? null;
  }

  async save(stageId: string, snapshot: unknown): Promise<void> {
    this.values.set(stageId, structuredClone(snapshot));
  }

  async clear(stageId: string): Promise<void> {
    this.values.delete(stageId);
  }
}

describe('Chalkboard web adapter, action executor, and live classroom playback', () => {
  it('unwraps and validates the classroom response into playable scene views', () => {
    const adapted = adaptOpenMaicClassroomResponse(liveResponse);

    expect(adapted.document.stage.id).toBe('4DuyVUkWv3');
    expect(adapted.scenes).toHaveLength(5);
    expect(adapted.scenes.map((scene) => scene.type)).toEqual([
      'slide',
      'slide',
      'slide',
      'interactive',
      'quiz',
    ]);
    expect(adapted.scenes[0]).toMatchObject({
      id: 'scene_1shvI_Q8Jr',
      title: '天平与等式',
      type: 'slide',
      actionCount: 9,
    });
    expect(adapted.scenes[3]).toMatchObject({
      type: 'interactive',
      content: { html: expect.any(String), widgetType: 'simulation' },
    });
    expect(adapted.runtime.getState()).toMatchObject({
      stageId: '4DuyVUkWv3',
      sceneId: 'scene_1shvI_Q8Jr',
      actionIndex: 0,
    });
    expect(adapted.participants).toEqual([
      { id: 'default-1', name: 'default-1', role: 'student' },
      { id: 'default-2', name: 'default-2', role: 'student' },
      { id: 'default-3', name: 'default-3', role: 'student' },
      { id: 'default-4', name: 'default-4', role: 'student' },
      { id: 'default-5', name: 'default-5', role: 'student' },
      { id: 'default-6', name: 'default-6', role: 'student' },
    ]);
  });

  it('rejects an unsuccessful or malformed API envelope', () => {
    expect(() => adaptOpenMaicClassroomResponse({ success: false })).toThrow();
    expect(() => adaptOpenMaicClassroomResponse({ success: true, classroom: {} })).toThrow();
  });

  it('maps authored actions to injected browser capabilities', async () => {
    const calls: string[] = [];
    const executor: ActionExecutor = {
      speak: async (text) => { calls.push(`speak:${text}`); },
      spotlight: async (elementId) => { calls.push(`spotlight:${elementId}`); },
      discussion: async ({ topic }) => { calls.push(`discussion:${topic}`); },
      widgetHighlight: async ({ target }) => { calls.push(`widget:${target}`); },
    };
    const scene = adaptOpenMaicClassroomResponse(liveResponse).document.scenes[0]!;

    await expect(executeAction(scene.actions![0]!, executor)).resolves.toMatchObject({
      ok: true,
      effect: { kind: 'spotlight', elementId: 'text_Xi7jGXJr' },
    });
    await expect(executeAction(scene.actions![1]!, executor)).resolves.toMatchObject({
      ok: true,
      effect: { kind: 'speech' },
    });
    await expect(executeAction(scene.actions![8]!, executor)).resolves.toMatchObject({
      ok: true,
      effect: { kind: 'discussion' },
    });
    expect(calls).toEqual([
      'spotlight:text_Xi7jGXJr',
      'speak:同学们好，欢迎来到今天的数学课堂！今天我们要借助天平来理解等式。先看标题——天平与等式。',
      'discussion:如果天平两边同时增加相同重量的物体，天平还会平衡吗？为什么？',
    ]);
  });

  it('returns an explicit result when a valid action has no browser capability', async () => {
    const adapted = adaptOpenMaicClassroomResponse(liveResponse);
    const action = adapted.document.scenes[0]!.actions![0]!;
    const executor: ActionExecutor = {
      speak: () => undefined,
      spotlight: () => undefined,
      discussion: () => undefined,
      widgetHighlight: () => undefined,
    };

    await expect(executeAction({ ...action, type: 'laser' }, executor)).resolves.toEqual({
      ok: false,
      error: { code: 'UNSUPPORTED_ACTION', actionType: 'laser' },
    });
  });

  it('maps all OpenMAIC widget and live chalkboard actions without collapsing their payloads', async () => {
    const calls: string[] = [];
    const executor: ActionExecutor = {
      speak: () => undefined,
      spotlight: () => undefined,
      discussion: () => undefined,
      widgetHighlight: ({ target }) => { calls.push(`highlight:${target}`); },
      widgetSetState: ({ state }) => { calls.push(`state:${String(state.harmonicCount)}`); },
      widgetAnnotation: ({ target, content }) => { calls.push(`annotation:${target}:${content}`); },
      widgetReveal: ({ target }) => { calls.push(`reveal:${target}`); },
      liveChalkboard: (action) => { calls.push(`${action.type}:${String(action.elementId ?? action.id)}`); },
    };

    await executeAction({ id: 'highlight', type: 'widget_highlight', target: '#slider' }, executor);
    await executeAction({ id: 'state', type: 'widget_setState', state: { harmonicCount: 10 } }, executor);
    await executeAction({ id: 'annotation', type: 'widget_annotation', target: '#canvas', content: '看这里' }, executor);
    await executeAction({ id: 'reveal', type: 'widget_reveal', target: '#answer' }, executor);
    await executeAction({ id: 'open', type: 'wb_open' }, executor);
    await executeAction({
      id: 'draw', type: 'wb_draw_text', elementId: 'note-1', content: '等式两边同时减 3', x: 40, y: 80,
    }, executor);

    expect(calls).toEqual([
      'highlight:#slider',
      'state:10',
      'annotation:#canvas:看这里',
      'reveal:#answer',
      'wb_open:open',
      'wb_draw_text:note-1',
    ]);
  });

  it('loads and navigates every action in the real classroom and auto-plays slides', async () => {
    const document = parseStageDocument(liveClassroom);
    const runtime = createChalkboardRuntime(document);

    expect(runtime.start()).toEqual({ ok: true });
    let transitions = 0;
    while (!runtime.getState().completed) {
      expect(runtime.next()).toEqual({ ok: true });
      transitions += 1;
      expect(transitions).toBeLessThan(50);
    }
    expect(transitions).toBe(43);

    const autoRuntime = createChalkboardRuntime(document);
    const controller = new ChalkboardPlaybackController({
      runtime: autoRuntime,
      executor: {
        speak: async () => undefined,
        spotlight: () => undefined,
        discussion: () => undefined,
        widgetHighlight: () => undefined,
      },
      isAutoPlayEnabled: () => true,
    });
    await controller.start();
    await vi.waitFor(() => expect(autoRuntime.getState().mode).toBe('idle'));
    expect(autoRuntime.getState()).toMatchObject({
      sceneId: 'scene_o1z3O35bg1',
      sceneIndex: 3,
      actionIndex: 8,
      completed: false,
    });
    await controller.dispose();
  });

  it('persists and restores the same live scene/action cursor after refresh', async () => {
    const document = parseStageDocument(liveClassroom);
    const store = new MemoryCursorStore();
    const beforeRefresh = createChalkboardRuntime(document);
    beforeRefresh.start();
    expect(beforeRefresh.jump('scene_o1z3O35bg1', 4)).toEqual({ ok: true });
    expect(beforeRefresh.pause()).toEqual({ ok: true });
    await saveCursorSnapshot(beforeRefresh.getSnapshot(), store);

    const afterRefresh = createChalkboardRuntime(document);
    const snapshot = await loadCursorSnapshot(document.stage.id, store);
    expect(snapshot).not.toBeNull();
    expect(afterRefresh.restore(snapshot!)).toEqual({ ok: true });
    expect(afterRefresh.getState()).toMatchObject({
      mode: 'paused',
      sceneId: 'scene_o1z3O35bg1',
      sceneIndex: 3,
      actionIndex: 4,
      completed: false,
    });
  });
});
