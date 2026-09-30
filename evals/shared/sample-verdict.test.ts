import { describe, expect, it } from 'vitest';

import { summarizeSamples } from './sample-verdict.js';

describe('summarizeSamples', () => {
  it('marks a scenario invalid when provider errors leave too few usable samples', () => {
    const summary = summarizeSamples(
      [
        { status: 'invalid' as const, errorCode: 'provider_failed' },
        { status: 'invalid' as const, errorCode: 'judge_parse_failed' },
      ],
      { minimumUsableSamples: 1, passThreshold: 0.8 },
    );

    expect(summary).toEqual({
      status: 'invalid',
      totalSamples: 2,
      usableSamples: 0,
      passedSamples: 0,
      failedSamples: 0,
      invalidSamples: 2,
      passRate: null,
      reason: '0 usable samples; at least 1 required',
    });
  });

  it('keeps a run invalid when usable samples pass but a provider call failed', () => {
    const summary = summarizeSamples(
      [
        { status: 'passed' },
        { status: 'passed' },
        { status: 'invalid', errorCode: 'provider_failed' },
      ],
      { minimumUsableSamples: 2, passThreshold: 0.8 },
    );

    expect(summary).toMatchObject({
      status: 'invalid',
      totalSamples: 3,
      usableSamples: 2,
      passedSamples: 2,
      failedSamples: 0,
      invalidSamples: 1,
      passRate: 1,
    });
  });

  it('rejects thresholds that cannot represent a rate', () => {
    expect(() => summarizeSamples(
      [{ status: 'passed' }],
      { minimumUsableSamples: 1, passThreshold: 1.1 },
    )).toThrow('passThreshold must be between 0 and 1');
  });
});
