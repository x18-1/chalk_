import { describe, expect, it } from 'vitest';

import {
  createDeepSeekVisionEvalProvider,
  createCustomEvalProvider,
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

describe('createCustomEvalProvider', () => {
  it('registers a private gateway from explicit eval configuration', () => {
    expect(createCustomEvalProvider({
      CHALK_EVAL_CUSTOM_BASE_URL: 'https://gateway.example/v1/',
      CHALK_EVAL_CUSTOM_MODEL: 'reasoning-model',
      CHALK_EVAL_CUSTOM_API_KEY: 'test-key',
      CHALK_EVAL_CUSTOM_CONTEXT_WINDOW: '131072',
      CHALK_EVAL_CUSTOM_MAX_TOKENS: '32768',
    })).toMatchObject({
      id: 'custom-eval',
      baseUrl: 'https://gateway.example/v1',
      apiKey: 'test-key',
      models: [{ id: 'reasoning-model', reasoning: true, input: ['text'] }],
    });
  });

  it('fails closed on incomplete gateway configuration', () => {
    expect(createCustomEvalProvider({})).toBeUndefined();
    expect(() => createCustomEvalProvider({ CHALK_EVAL_CUSTOM_MODEL: 'model' }))
      .toThrow('CHALK_EVAL_CUSTOM_BASE_URL');
  });
});
