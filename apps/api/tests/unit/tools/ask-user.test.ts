import { describe, expect, it } from 'vitest';
import { ToolRegistry } from '@chalk/agent-harness';

import { createAskUserTool } from '../../../src/agent/tools/ask-user';

describe('ask_user tool', () => {
  it('registers cleanly and returns a structured ask_user envelope', async () => {
    const tool = createAskUserTool();
    const registry = new ToolRegistry([tool]);
    expect(registry.list().map((item) => item.name)).toEqual(['ask_user']);

    const result = await tool.execute(
      {
        question: '我给你排了一份 10 页的《明朝三百年》系统讲授课堂，按这个方案开始建吗？',
        details: '### 页面计划\n1. 开篇\n2. 洪武废相',
        options: [
          { id: 'proceed', label: '就按这个建', recommended: true },
          { id: 'compact', label: '做成 6 页精简版' },
        ],
      },
      { ownerId: 'user-1', sessionId: 'sess-1' },
      new AbortController().signal,
    );

    expect(result.details).toEqual({
      type: 'ask_user',
      question: '我给你排了一份 10 页的《明朝三百年》系统讲授课堂，按这个方案开始建吗？',
      details: '### 页面计划\n1. 开篇\n2. 洪武废相',
      options: [
        { id: 'proceed', label: '就按这个建', recommended: true },
        { id: 'compact', label: '做成 6 页精简版' },
      ],
    });
  });

  it('rejects duplicate option ids or multiple recommended options', async () => {
    const tool = createAskUserTool();
    await expect(
      tool.execute(
        {
          question: '选哪个？',
          options: [
            { id: 'a', label: 'A', recommended: true },
            { id: 'b', label: 'B', recommended: true },
          ],
        },
        { ownerId: 'user-1', sessionId: 'sess-1' },
        new AbortController().signal,
      ),
    ).rejects.toThrow('at most one recommended');

    await expect(
      tool.execute(
        {
          question: '选哪个？',
          options: [
            { id: 'dup', label: 'A' },
            { id: 'dup', label: 'B' },
          ],
        },
        { ownerId: 'user-1', sessionId: 'sess-1' },
        new AbortController().signal,
      ),
    ).rejects.toThrow('unique');
  });
});

