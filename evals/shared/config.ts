import type { EvalModelSelection } from './model-client.js';

const thinkingLevels = new Set<EvalModelSelection['thinkingLevel']>([
  'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
]);

export function parseEvalModelSelection(
  value: string,
  thinkingLevel: string = 'off',
): EvalModelSelection {
  const separator = value.indexOf(':');
  if (separator <= 0 || separator === value.length - 1) {
    throw new Error('Eval model must use provider:model format');
  }
  if (!thinkingLevels.has(thinkingLevel as EvalModelSelection['thinkingLevel'])) {
    throw new Error(`Unsupported thinking level: ${thinkingLevel}`);
  }
  return {
    providerId: value.slice(0, separator),
    modelId: value.slice(separator + 1),
    thinkingLevel: thinkingLevel as EvalModelSelection['thinkingLevel'],
  };
}

export function parsePositiveInteger(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

export function parseRate(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`${name} must be between 0 and 1`);
  }
  return parsed;
}
