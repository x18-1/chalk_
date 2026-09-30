import { describe, expect, it } from 'vitest';

import { parseEvalModelSelection, parsePositiveInteger, parseRate } from './config.js';

describe('eval configuration', () => {
  it('parses explicit provider:model selections', () => {
    expect(parseEvalModelSelection('openai:gpt-5-mini', 'low')).toEqual({
      providerId: 'openai',
      modelId: 'gpt-5-mini',
      thinkingLevel: 'low',
    });
    expect(() => parseEvalModelSelection('gpt-5-mini', 'off')).toThrow(/provider:model/);
  });

  it('validates sample counts and rates', () => {
    expect(parsePositiveInteger('3', 'samples')).toBe(3);
    expect(parseRate('0.7', 'threshold')).toBe(0.7);
    expect(() => parsePositiveInteger('0', 'samples')).toThrow();
    expect(() => parseRate('1.1', 'threshold')).toThrow();
  });
});
