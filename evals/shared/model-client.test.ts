import { describe, expect, it, vi } from 'vitest';

import { createEvalModelClient } from './model-client.js';

describe('createEvalModelClient', () => {
  it('uses explicit reasoning token and timeout limits for gateway evals', async () => {
    const completeSimple = vi.fn(async () => ({
      content: [{ type: 'text', text: 'ok' }],
      stopReason: 'stop',
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    }));
    const client = createEvalModelClient({
      async resolveModel() { return { input: ['text'], maxTokens: 32768 }; },
      completeSimple,
    }, { maxTokens: 16384, timeoutMs: 180000 });
    await client.complete({
      model: { providerId: 'custom-eval', modelId: 'model', thinkingLevel: 'medium' },
      system: 'system', prompt: 'prompt', maxTokens: 300,
    });
    expect(completeSimple).toHaveBeenCalledWith(expect.anything(), expect.anything(),
      expect.objectContaining({ reasoning: 'medium', maxTokens: 16384, timeoutMs: 180000 }));
  });

  it('rejects visual scoring before a text-only model is called', async () => {
    const completeSimple = vi.fn();
    const client = createEvalModelClient({
      async resolveModel() {
        return { input: ['text'], maxTokens: 4_096 };
      },
      completeSimple,
    });

    await expect(client.complete({
      model: { providerId: 'test', modelId: 'text-only', thinkingLevel: 'off' },
      system: 'Score the screenshot.',
      prompt: 'Return JSON.',
      images: [{ data: 'aGVsbG8=', mimeType: 'image/png' }],
    })).rejects.toThrow('test/text-only does not accept image input');
    expect(completeSimple).not.toHaveBeenCalled();
  });

  it('preserves multiple user messages for production-conversation evals', async () => {
    const completeSimple = vi.fn(async (_ref: unknown, _context: unknown) => ({
      content: [{ type: 'text', text: 'ok' }],
      stopReason: 'stop',
      usage: {
        input: 3,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 4,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    }));
    const client = createEvalModelClient({
      async resolveModel() {
        return { input: ['text'], maxTokens: 4_096 };
      },
      completeSimple,
    });

    await client.complete({
      model: { providerId: 'test', modelId: 'chat', thinkingLevel: 'off' },
      system: 'system',
      prompts: ['[Student]: first', '[Agent]: reply', '[Student]: follow-up'],
    });

    expect(completeSimple.mock.calls[0]?.[1]).toMatchObject({
      messages: [
        { content: [{ type: 'text', text: '[Student]: first' }] },
        { content: [{ type: 'text', text: '[Agent]: reply' }] },
        { content: [{ type: 'text', text: '[Student]: follow-up' }] },
      ],
    });
  });
});
