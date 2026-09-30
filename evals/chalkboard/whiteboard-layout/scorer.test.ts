import { describe, expect, it } from 'vitest';

import { parseWhiteboardVlmScore, whiteboardScorePasses } from './scorer.js';

const valid = JSON.stringify({
  readability: { score: 8, reason: 'Readable' },
  overlap: { score: 7, reason: 'No blocking overlap' },
  rendering_correctness: { score: 9, reason: 'Correct formulas' },
  content_completeness: { score: 8, reason: 'Complete' },
  layout_logic: { score: 7, reason: 'Logical' },
  overall: 8,
  issues: ['Minor spacing'],
});

describe('whiteboard VLM scorer', () => {
  it('strictly parses bounded dimension scores', () => {
    expect(parseWhiteboardVlmScore(valid)).toMatchObject({ ok: true, value: { overall: 8 } });
    expect(parseWhiteboardVlmScore(valid.replace('"overall":8', '"overall":11'))).toMatchObject({
      ok: false,
      errorCode: 'judge_schema_mismatch',
    });
  });

  it('requires the overall and comprehension-blocking dimensions to pass', () => {
    const parsed = parseWhiteboardVlmScore(valid);
    if (!parsed.ok) throw new Error('fixture must parse');
    expect(whiteboardScorePasses(parsed.value, { overallThreshold: 7, criticalThreshold: 6 })).toBe(true);
    expect(whiteboardScorePasses({ ...parsed.value, overlap: { score: 5, reason: 'Blocked' } }, {
      overallThreshold: 7,
      criticalThreshold: 6,
    })).toBe(false);
  });
});
