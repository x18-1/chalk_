import { describe, expect, it } from 'vitest';

import {
  createDeepSeekVisionEvalProvider,
  DEEPSEEK_VISION_EVAL_MODEL_ID,
  DEEPSEEK_VISION_EVAL_PROVIDER_ID,
} from './chalk-model-client.js';

describe('createDeepSeekVisionEvalProvider', () => {
  it('registers the experimental vision model without changing the production provider', () => {
    const provider = createDeepSeekVisionEvalProvider('test-key');

    expect(provider).toMatchObject({
      id: DEEPSEEK_VISION_EVAL_PROVIDER_ID,
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'test-key',
      models: [
        {
          id: DEEPSEEK_VISION_EVAL_MODEL_ID,
          reasoning: true,
          input: ['text', 'image'],
          contextWindow: 1_000_000,
          maxTokens: 384_000,
        },
      ],
    });
  });

  it('leaves the provider unconfigured when no eval credential is supplied', () => {
    expect(createDeepSeekVisionEvalProvider('').apiKey).toBeUndefined();
  });
});
