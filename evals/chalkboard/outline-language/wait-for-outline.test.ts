import { afterEach, describe, expect, it, vi } from 'vitest';

import { waitForOutline, type OutlineRun } from './wait-for-outline.js';

afterEach(() => vi.useRealTimers());

describe('waitForOutline', () => {
  it('cancels its synthetic run when generation exceeds the eval deadline', async () => {
    vi.useFakeTimers();
    const json = vi.fn(async () => ({ generationRun: {
      id: 'synthetic-run', status: 'running', outline: null, model: null, error: null,
    } as OutlineRun }));
    const waiting = waitForOutline({ json }, 'synthetic-run', 1000);
    const rejected = expect(waiting).rejects.toThrow('Timed out waiting for outline');
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(json).toHaveBeenLastCalledWith('/classroom-generation-runs/synthetic-run/abort', { method: 'POST' });
  });

  it('returns a completed outline without cancelling it', async () => {
    const run: OutlineRun = {
      id: 'synthetic-run', status: 'completed',
      outline: { languageDirective: 'Chinese', outlines: [] }, model: null, error: null,
    };
    const json = vi.fn(async () => ({ generationRun: run }));
    await expect(waitForOutline({ json }, run.id, 1000)).resolves.toEqual(run);
    expect(json).toHaveBeenCalledTimes(1);
  });
});
