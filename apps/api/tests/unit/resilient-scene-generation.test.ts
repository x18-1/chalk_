import { describe, expect, it, vi } from 'vitest';

import { parseGeneratedJson } from '../../src/modules/classroom-generation/services/generated-json';
import { generateSceneContentForOutline } from '../../src/modules/classroom-generation/services/scene-content-generation.service';
import { generateSceneActionsForOutline } from '../../src/modules/classroom-generation/services/scene-actions-generation.service';
import type { ClassroomGenerationModel } from '../../src/modules/classroom-generation/services/classroom-generation.types';
import type { ClassroomOutline } from '../../src/modules/classroom-generation/schemas';

describe('resilient classroom scene generation', () => {
  it('repairs LaTeX escapes and <think> prefixes in generated JSON via chalkboard-generation', () => {
    const raw = `<think>thinking about quadratic vertex</think>\n\`\`\`json\n{"elements": [{"id": "f1", "type": "latex", "latex": "\\sqrt{x^2 + \\alpha}"}]}\n\`\`\``;
    const parsed = parseGeneratedJson(raw, 'object') as { elements: Array<{ id: string; latex: string }> };
    expect(parsed.elements[0]?.id).toBe('f1');
    expect(parsed.elements[0]?.latex).toContain('sqrt');
    expect(parsed.elements[0]?.latex).toContain('alpha');
  });

  it('automatically retries scene content after a truncated stopReason=length response', async () => {
    const generate = vi.fn<ClassroomGenerationModel['generate']>()
      .mockResolvedValueOnce({
        providerId: 'deepseek',
        modelId: 'deepseek-chat',
        text: '{"elements": [{"id": "cut',
        stopReason: 'length',
      })
      .mockResolvedValueOnce({
        providerId: 'deepseek',
        modelId: 'deepseek-chat',
        text: JSON.stringify({
          background: '#fffdf9',
          elements: [{ id: 'heading', type: 'text', left: 60, top: 40, width: 800, height: 80, content: '勾股定理' }],
        }),
        stopReason: 'stop',
      });

    const outline: ClassroomOutline['outlines'][number] = {
      id: 'scene_1',
      type: 'slide',
      title: '勾股定理直观理解',
      description: '用面积理解直角三角形三边关系',
      keyPoints: ['直角边正方形面积之和等于斜边正方形面积'],
      order: 1,
    };

    const result = await generateSceneContentForOutline(
      { generate },
      'user-1',
      {
        outline,
        languageDirective: '简体中文',
        signal: new AbortController().signal,
        maxAttempts: 2,
      },
    );

    expect(generate).toHaveBeenCalledTimes(2);
    expect(result.attempts).toBe(2);
    expect(result.content.type).toBe('slide');
  });

  it('gracefully drops invalid interactive widget targets and falls back to default narration when requested', async () => {
    const course: ClassroomOutline = {
      courseTitle: '二次函数',
      languageDirective: '简体中文',
      outlines: [{
        id: 'scene_2',
        type: 'interactive',
        title: '顶点式调参实验',
        description: '拖动 h 和 k 观察抛物线平移',
        keyPoints: ['顶点坐标 (h, k)'],
        order: 1,
        widgetType: 'simulation',
        widgetOutline: { concept: 'vertex_form', keyVariables: ['h', 'k'] },
      }],
    };
    const html = `<!DOCTYPE html><html><body><input id="slider-h" type="range" /><script>window.addEventListener('message',()=>{});</script></body></html>`;

    const generate = vi.fn<ClassroomGenerationModel['generate']>().mockResolvedValue({
      providerId: 'deepseek',
      modelId: 'deepseek-chat',
      text: JSON.stringify([
        { type: 'action', name: 'widget_highlight', params: { target: '#nonexistent-btn' } },
        { type: 'action', name: 'widget_highlight', params: { target: '#slider-h' } },
        { type: 'text', content: '试着拖动滑块 h，观察抛物线如何左右平移。' },
      ]),
      stopReason: 'stop',
    });

    const result = await generateSceneActionsForOutline(
      { generate },
      'user-1',
      {
        course,
        outline: course.outlines[0]!,
        content: { type: 'interactive', html, widgetType: 'simulation', widgetConfig: {} },
        previousSpeeches: [],
        agents: '',
        signal: new AbortController().signal,
      },
    );

    expect(result.actions).toHaveLength(2);
    expect(result.actions[0]).toMatchObject({ type: 'widget_highlight', target: '#slider-h' });
    expect(result.actions[1]).toMatchObject({ type: 'speech', text: '试着拖动滑块 h，观察抛物线如何左右平移。' });

    const brokenGenerate = vi.fn<ClassroomGenerationModel['generate']>().mockResolvedValue({
      providerId: 'deepseek',
      modelId: 'deepseek-chat',
      text: '完全无法解析的纯文本输出',
      stopReason: 'stop',
    });

    const fallback = await generateSceneActionsForOutline(
      { generate: brokenGenerate },
      'user-1',
      {
        course,
        outline: course.outlines[0]!,
        content: { type: 'interactive', html, widgetType: 'simulation', widgetConfig: {} },
        previousSpeeches: [],
        agents: '',
        signal: new AbortController().signal,
        maxAttempts: 1,
        fallbackToDefault: true,
      },
    );

    expect(fallback.actions).toHaveLength(1);
    expect(fallback.actions[0]?.type).toBe('speech');
  });
});
