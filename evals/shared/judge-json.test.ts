import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { parseJudgeJson } from './judge-json.js';

const scoreSchema = z
  .object({
    score: z.number().min(1).max(10),
    reason: z.string().min(1),
  })
  .strict();

describe('parseJudgeJson', () => {
  it('accepts an exact object or a single JSON code fence', () => {
    expect(parseJudgeJson('{"score":8,"reason":"clear"}', scoreSchema)).toEqual({
      ok: true,
      value: { score: 8, reason: 'clear' },
    });
    expect(parseJudgeJson('```json\n{"score":9,"reason":"good"}\n```', scoreSchema)).toEqual({
      ok: true,
      value: { score: 9, reason: 'good' },
    });
  });

  it('rejects prose-wrapped, malformed, out-of-range, and extra-field responses', () => {
    expect(parseJudgeJson('Here is the result: {"score":8,"reason":"clear"}', scoreSchema)).toMatchObject({
      ok: false,
      errorCode: 'judge_not_json_only',
    });
    expect(parseJudgeJson('{"score":', scoreSchema)).toMatchObject({
      ok: false,
      errorCode: 'judge_invalid_json',
    });
    expect(parseJudgeJson('{"score":11,"reason":"clear"}', scoreSchema)).toMatchObject({
      ok: false,
      errorCode: 'judge_schema_mismatch',
    });
    expect(
      parseJudgeJson('{"score":8,"reason":"clear","hidden":"value"}', scoreSchema),
    ).toMatchObject({ ok: false, errorCode: 'judge_schema_mismatch' });
  });
});
