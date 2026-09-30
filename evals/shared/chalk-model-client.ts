import {
  createModelCatalog,
  type CustomOpenAiProvider,
} from '../../apps/api/src/providers/llm/model-catalog.js';

import { createEvalModelClient } from './model-client.js';
import { parsePositiveInteger } from './config.js';

export const DEEPSEEK_VISION_EVAL_PROVIDER_ID = 'deepseek-eval';
export const DEEPSEEK_VISION_EVAL_MODEL_ID = 'deepseek-v4-flash-vision-exp';

export function createCustomEvalProvider(
  environment: NodeJS.ProcessEnv = process.env,
): CustomOpenAiProvider | undefined {
  const keys = ['CHALK_EVAL_CUSTOM_BASE_URL', 'CHALK_EVAL_CUSTOM_MODEL', 'CHALK_EVAL_CUSTOM_API_KEY'];
  if (!keys.some((key) => environment[key])) return undefined;
  const required = (key: string) => {
    const value = environment[key]?.trim();
    if (!value) throw new Error(`${key} is required for a custom eval provider`);
    return value;
  };
  const baseUrl = new URL(required('CHALK_EVAL_CUSTOM_BASE_URL'));
  if (!['http:', 'https:'].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) {
    throw new Error('Custom eval provider requires an HTTP URL without embedded credentials');
  }
  return {
    id: environment.CHALK_EVAL_CUSTOM_PROVIDER_ID?.trim() || 'custom-eval',
    name: 'Custom Eval Gateway',
    baseUrl: baseUrl.toString().replace(/\/$/, ''),
    apiKey: required('CHALK_EVAL_CUSTOM_API_KEY'),
    models: [{
      id: required('CHALK_EVAL_CUSTOM_MODEL'),
      name: required('CHALK_EVAL_CUSTOM_MODEL'),
      reasoning: true,
      input: ['text'],
      // Explicit harness limits, not a claim about the gateway's model specifications.
      contextWindow: parsePositiveInteger(required('CHALK_EVAL_CUSTOM_CONTEXT_WINDOW'), 'context window'),
      maxTokens: parsePositiveInteger(required('CHALK_EVAL_CUSTOM_MAX_TOKENS'), 'model max tokens'),
      // Gateway pricing is unknown; zero-valued catalog estimates do not mean free calls.
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
  };
}

/**
 * pi-ai 0.84.1 predates DeepSeek's experimental V4 vision model. Keep this
 * compatibility registration eval-only so production Provider behavior and
 * the locked dependency version do not change. Prices use DeepSeek's peak
 * rates as a conservative upper bound because its actual rates vary by UTC
 * time window.
 */
export function createDeepSeekVisionEvalProvider(
  apiKey = process.env.DEEPSEEK_API_KEY,
): CustomOpenAiProvider {
  return {
    id: DEEPSEEK_VISION_EVAL_PROVIDER_ID,
    name: 'DeepSeek Eval',
    baseUrl: 'https://api.deepseek.com',
    ...(apiKey ? { apiKey } : {}),
    models: [
      {
        id: DEEPSEEK_VISION_EVAL_MODEL_ID,
        name: 'DeepSeek V4 Flash Vision Exp',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 1_000_000,
        maxTokens: 384_000,
        cost: {
          input: 0.44,
          output: 1.32,
          cacheRead: 0.014,
          cacheWrite: 0,
        },
      },
    ],
  };
}

/**
 * Build the eval judge/VLM adapter on Chalk's pi-ai Provider layer.
 * Product generation continues through the authenticated API; offline judges
 * use explicit eval environment credentials and never read another owner.
 */
export function createChalkEvalModelClient() {
  const custom = createCustomEvalProvider();
  return createEvalModelClient(
    createModelCatalog({
      customProviders: [createDeepSeekVisionEvalProvider(), ...(custom ? [custom] : [])],
    }),
    {
      ...(process.env.CHALK_EVAL_MAX_TOKENS ? {
        maxTokens: parsePositiveInteger(process.env.CHALK_EVAL_MAX_TOKENS, 'eval max tokens'),
      } : {}),
      ...(process.env.CHALK_EVAL_TIMEOUT_MS ? {
        timeoutMs: parsePositiveInteger(process.env.CHALK_EVAL_TIMEOUT_MS, 'eval timeout'),
      } : {}),
    },
  );
}
