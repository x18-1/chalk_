import { parseJsonResponse } from '@chalk/chalkboard-generation';

export function parseGeneratedJson(text: string, kind: 'object' | 'array') {
  const parsed = parseJsonResponse<unknown>(text);
  if (kind === 'array' && Array.isArray(parsed)) return parsed;
  if (kind === 'object' && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed;
  }
  throw new SyntaxError('The model did not return valid JSON');
}
