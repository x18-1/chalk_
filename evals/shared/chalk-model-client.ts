import {
  createModelCatalog,
  type CustomOpenAiProvider,
} from '../../apps/api/src/providers/llm/model-catalog.js';

import { createEvalModelClient } from './model-client.js';

export const DEEPSEEK_VISION_EVAL_PROVIDER_ID = 'deepseek-eval';
export const DEEPSEEK_VISION_EVAL_MODEL_ID = 'deepseek-v4-flash-vision-exp';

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
  return createEvalModelClient(
    createModelCatalog({
      customProviders: [createDeepSeekVisionEvalProvider()],
    }),
  );
}
