import { describe, expect, it, vi } from 'vitest';

import { createTeachingContext } from '../../src/agent/context/teaching-context';
import { AuthRequiredError } from '../../src/db/errors';
import type { MemoryService } from '../../src/modules/memory/services/memory.service';

type Entry = Awaited<ReturnType<MemoryService['read']>>['entries'][number];
const owner = 'learner';

function entry(id: string, slot: string, text: string, extra: Partial<Entry> = {}): Entry {
  return {
    id, userId: owner, layer: 'L3', slot, section: slot, text, refs: [], surface: null,
    version: 1, status: 'active', createdAt: new Date(0), updatedAt: new Date(0), ...extra,
  };
}

function memoryWith(...entries: Entry[]) {
  return {
    getMemoryInjectionEnabled: vi.fn(async (_userId: string) => true),
    read: vi.fn(async (_userId: string) => ({ text: 'Full memory rendering', entries })),
  };
}

describe('teaching context', () => {
  it('checks the owner setting once per turn and leaves explicit memory reads available', async () => {
    const memory = memoryWith(entry('a', 'preferences', '先画图。'));
    const { providers, policy } = createTeachingContext(memory, owner);
    expect(policy.maxSupplementTokens).toBe(2_000);
    const provider = providers[0]!;
    expect(provider.refresh).toBe('run');
    memory.getMemoryInjectionEnabled.mockResolvedValueOnce(false);
    await expect(provider.provide({ query: '如何计算面积？' })).resolves.toEqual([]);
    expect(memory.read).not.toHaveBeenCalled();
    expect(await provider.provide({ query: '如何计算面积？' })).toMatchObject([{ text: '先画图。' }]);
    expect(memory.getMemoryInjectionEnabled).toHaveBeenCalledWith(owner);
    expect(memory.read).toHaveBeenCalledWith(owner);
  });

  it.each([
    ['怎么练习三角形的面积？', '等腰三角形的高还需要练习。', '练习过长除法。'],
    ['Can I practice FRACTIONS?', 'Use a fraction bar for unlike denominators.', 'Practice prime factorization.'],
  ])('selects related recent and scope entries for %s while retaining preferences', async (query, match, unrelated) => {
    const memory = memoryWith(
      entry('a', 'recent', unrelated),
      entry('b', 'scope', match),
      entry('c', 'preferences', 'Show one hint at a time.'),
      entry('d', 'profile', 'Grade 4'),
    );
    const provider = createTeachingContext(memory, owner).providers[0]!;
    const selected = await provider.provide({ query });
    expect(selected.map((item) => item.text).sort()).toEqual([match, 'Grade 4', 'Show one hint at a time.'].sort());
    expect(selected.find((item) => item.text === match)?.source).toBe('learning-context');
    expect(selected.find((item) => item.text === 'Grade 4')?.source).toBe('profile');
    expect(selected.find((item) => item.text === match)!.priority)
      .toBeGreaterThan(selected.find((item) => item.text === 'Grade 4')!.priority);
  });

  it('only contributes the authenticated owner’s active L3 data and ignores unsupported slots', async () => {
    const memory = memoryWith(
      entry('a', 'preferences', 'One hint at a time.'),
      entry('b', 'preferences', 'A different learner.', { userId: 'other' }),
      entry('c', 'preferences', 'Previous version.', { status: 'archived' }),
      entry('d', 'profile', 'Unconsolidated.', { layer: 'L2' }),
      entry('e', 'other', 'Private fraction notes.'),
    );
    expect(() => createTeachingContext(memory, '')).toThrow(AuthRequiredError);
    const provider = createTeachingContext(memory, owner).providers[0]!;
    await expect(provider.provide({ query: 'fraction' })).resolves.toMatchObject([{ text: 'One hint at a time.' }]);
  });

  it('keeps complete entries even beyond the shared budget and presents new preferences first', async () => {
    const notes = Array.from({ length: 60 }, (_, i) =>
      entry(String(i), 'preferences', '举例'.repeat(80) + i, { updatedAt: new Date(i) }));
    const provider = createTeachingContext(memoryWith(...notes), owner).providers[0]!;
    const selected = await provider.provide({ query: '2 + 2' });
    expect(selected.map((item) => item.text)).toEqual(notes.map((item) => item.text).reverse());
    expect(new Set(selected.map((item) => item.id)).size).toBe(notes.length);
  });

  it('does not retrieve entries if cancelled while checking settings', async () => {
    const memory = memoryWith();
    const controller = new AbortController();
    const provider = createTeachingContext(memory, owner).providers[0]!;
    const result = provider.provide({ query: '三角形', signal: controller.signal });
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(memory.read).not.toHaveBeenCalled();
  });
});
