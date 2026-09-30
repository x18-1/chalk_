import type { z } from 'zod';

export type JudgeParseErrorCode =
  | 'judge_empty_response'
  | 'judge_not_json_only'
  | 'judge_invalid_json'
  | 'judge_schema_mismatch';

export type JudgeParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; errorCode: JudgeParseErrorCode; detail: string };

const JSON_FENCE = /^```json\s*\n([\s\S]*?)\n```$/i;

/**
 * Parses an LLM judge response without attempting to repair or guess it.
 * Invalid judge output is an invalid sample, never an implicit failure or pass.
 */
export function parseJudgeJson<T>(rawResponse: string, schema: z.ZodType<T>): JudgeParseResult<T> {
  const trimmed = rawResponse.trim();
  if (!trimmed) {
    return { ok: false, errorCode: 'judge_empty_response', detail: 'Judge returned no text' };
  }

  const fenced = trimmed.match(JSON_FENCE);
  const jsonText = fenced?.[1]?.trim() ?? trimmed;
  if (!fenced && !jsonText.startsWith('{')) {
    return {
      ok: false,
      errorCode: 'judge_not_json_only',
      detail: 'Judge response must contain only one JSON object',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, errorCode: 'judge_invalid_json', detail: 'Judge returned invalid JSON' };
  }

  const validated = schema.safeParse(parsed);
  if (!validated.success) {
    return {
      ok: false,
      errorCode: 'judge_schema_mismatch',
      detail: zodIssueSummary(validated.error.issues),
    };
  }
  return { ok: true, value: validated.data };
}

function zodIssueSummary(issues: z.core.$ZodIssue[]): string {
  return issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
    .join('; ');
}
