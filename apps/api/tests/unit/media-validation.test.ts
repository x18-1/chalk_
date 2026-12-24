import { describe, expect, it } from 'vitest';

import {
  getSupportedVideoAspectRatios,
  validateImageRequest,
  validateVideoRequest,
} from '../../src/providers/media-validation';
import { ProviderError } from '../../src/providers/provider-error';

describe('per-model media pre-flight validation', () => {
  it('rejects partial dimensions, unsupported aspect ratios, and provider-specific size violations', () => {
    expect(() => validateImageRequest('openai', { prompt: 'x', width: 1024 })).toThrow(ProviderError);
    expect(() => validateImageRequest('nano-banana', { prompt: 'x', aspectRatio: '9:16' })).toThrow(/Unsupported aspect ratio/);
    expect(() => validateImageRequest('nano-banana', { prompt: 'x', width: 1024, height: 1024 })).toThrow(/aspectRatio/);
    expect(() => validateImageRequest('comfyui', { prompt: 'x', width: 2048, height: 1024 })).toThrow(/1920/);
    expect(() => validateImageRequest('seedream', { prompt: 'x', width: 100, height: 100 })).toThrow(/256/);

    expect(() => validateImageRequest('seedream', { prompt: 'x', aspectRatio: '16:9' })).not.toThrow();
    expect(() => validateImageRequest('qwen', { prompt: 'x', width: 1024, height: 576 })).not.toThrow();
    expect(() => validateImageRequest('lemonade', { prompt: 'x', width: 576, height: 1024 })).not.toThrow();
  });

  it('enforces per-model video resolutions, aspect ratios, durations, and combinations', () => {
    expect(() => validateVideoRequest('minimax', {
      prompt: 'x',
      model: 'MiniMax-Hailuo-2.3',
      aspectRatio: '9:16',
    })).toThrow(/Unsupported aspect ratio/);

    expect(() => validateVideoRequest('minimax', {
      prompt: 'x',
      model: 'MiniMax-Hailuo-2.3',
      resolution: '1080p',
      durationSeconds: 10,
    })).toThrow(/1080p only at 6s/);

    expect(() => validateVideoRequest('minimax', {
      prompt: 'x',
      model: 'MiniMax-Hailuo-2.3',
      resolution: '1080p',
      durationSeconds: 6,
      aspectRatio: '16:9',
    })).not.toThrow();

    expect(() => validateVideoRequest('grok', {
      prompt: 'x',
      model: 'grok-imagine-video',
      resolution: '1080p',
    })).toThrow(/Unsupported resolution/);

    expect(() => validateVideoRequest('seedance', {
      prompt: 'x',
      model: 'doubao-seedance-2-0-260128',
      aspectRatio: 'adaptive',
      resolution: '4k',
      durationSeconds: -1,
    })).not.toThrow();

    expect(() => validateVideoRequest('seedance', {
      prompt: 'x',
      model: 'doubao-seedance-1-5-pro-251215',
      resolution: '4k',
    })).toThrow(/Unsupported resolution/);

    expect(() => validateVideoRequest('kling', {
      prompt: 'x',
      model: 'kling-v2-6',
      durationSeconds: 8,
    })).toThrow(/Unsupported duration/);
  });

  it('reports model-specific video aspect ratios for outline planning', () => {
    expect(getSupportedVideoAspectRatios('minimax', 'MiniMax-Hailuo-2.3')).toEqual(['16:9']);
    expect(getSupportedVideoAspectRatios('seedance', 'doubao-seedance-2-0-260128')).toContain('adaptive');
  });
});
