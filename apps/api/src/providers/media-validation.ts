import { ProviderError } from './provider-error';
import type { ImageInput, ImageProviderId } from './image/types';
import type { VideoInput, VideoProviderId } from './video/types';

type VideoRule = {
  aspectRatios: readonly string[];
  resolutions: readonly string[];
  durations?: readonly number[];
  durationRange?: readonly [number, number];
  allowAutoDuration?: boolean;
  rejectCombinations?: (input: { resolution?: string; durationSeconds?: number }) => string | null;
};

const IMAGE_ASPECT_RATIO_ONLY_PROVIDERS = new Set<ImageProviderId>([
  'nano-banana',
  'minimax',
  'grok',
]);

const IMAGE_ALLOWED_ASPECT_RATIOS: Record<ImageProviderId, readonly string[]> = {
  openai: ['16:9', '4:3', '1:1', '9:16'],
  qwen: ['16:9', '4:3', '1:1', '9:16'],
  seedream: ['16:9', '4:3', '1:1', '9:16'],
  minimax: ['16:9', '4:3', '1:1', '9:16'],
  grok: ['16:9', '4:3', '1:1', '9:16'],
  'nano-banana': ['16:9', '4:3', '1:1'],
  comfyui: ['16:9', '4:3', '1:1', '9:16'],
  lemonade: ['16:9', '4:3', '1:1', '9:16'],
};

function invalid(message: string): never {
  throw new ProviderError('INVALID_REQUEST', message, false);
}

function isPositiveFiniteInt(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value > 0;
}

/**
 * Local pre-flight validation of image generation parameters against each
 * provider/model's documented constraints. Rejects unsupported options before
 * issuing upstream requests instead of silently replacing them.
 */
export function validateImageRequest(providerId: ImageProviderId, input: ImageInput): void {
  const hasWidth = input.width !== undefined;
  const hasHeight = input.height !== undefined;
  if (hasWidth !== hasHeight) {
    invalid(`Image request for ${providerId} must specify both width and height, or neither`);
  }
  if (hasWidth && hasHeight) {
    if (!isPositiveFiniteInt(input.width) || !isPositiveFiniteInt(input.height)) {
      invalid(`Image width and height for ${providerId} must be positive integers`);
    }
    if (IMAGE_ASPECT_RATIO_ONLY_PROVIDERS.has(providerId)) {
      invalid(`${providerId} accepts aspectRatio rather than explicit pixel width/height`);
    }
    if (providerId === 'comfyui' && (input.width! > 1920 || input.height! > 1920)) {
      invalid('ComfyUI image width and height must not exceed 1920px');
    }
    if ((providerId === 'openai' || providerId === 'qwen' || providerId === 'seedream')
      && (input.width! < 256 || input.height! < 256 || input.width! > 4096 || input.height! > 4096)) {
      invalid(`${providerId} explicit width and height must be between 256 and 4096px`);
    }
  }
  if (input.aspectRatio !== undefined) {
    const allowed = IMAGE_ALLOWED_ASPECT_RATIOS[providerId];
    if (!allowed.includes(input.aspectRatio)) {
      invalid(
        `Unsupported aspect ratio "${input.aspectRatio}" for ${providerId}; supported: ${allowed.join(', ')}`,
      );
    }
  }
}

function resolveVideoRule(providerId: VideoProviderId, model?: string): VideoRule {
  const normalized = (model ?? '').trim().toLowerCase();

  if (providerId === 'grok') {
    return {
      aspectRatios: ['16:9', '1:1', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', '5:2'],
      resolutions: ['480p', '720p'],
      durationRange: [1, 15],
    };
  }
  if (providerId === 'happyhorse') {
    return {
      aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '4:5', '5:4', '9:21', '21:9'],
      resolutions: ['480p', '720p', '1080p'],
      durationRange: [3, 15],
    };
  }
  if (providerId === 'minimax') {
    if (normalized === 'minimax-h3') {
      return {
        aspectRatios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
        resolutions: ['768p', '2k'],
        durationRange: [4, 15],
      };
    }
    if (normalized === 'minimax-h3-max') {
      return {
        aspectRatios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
        resolutions: ['480p', '768p'],
        durationRange: [5, 15],
      };
    }
    if (normalized === 't2v-01' || normalized === 't2v-01-director') {
      return {
        aspectRatios: ['16:9'],
        resolutions: ['720p'],
        durations: [6],
      };
    }
    return {
      aspectRatios: ['16:9'],
      resolutions: ['768p', '1080p'],
      durations: [6, 10],
      rejectCombinations: ({ resolution, durationSeconds }) =>
        resolution?.toLowerCase() === '1080p' && durationSeconds === 10
          ? 'MiniMax Hailuo supports 1080p only at 6s duration'
          : null,
    };
  }
  if (providerId === 'seedance') {
    const isV2 = normalized.includes('seedance-2-0') || normalized.includes('seedance-2.0');
    return {
      aspectRatios: isV2
        ? ['16:9', '4:3', '1:1', '9:16', '3:4', '21:9', 'adaptive']
        : ['16:9', '4:3', '1:1', '9:16', '3:4', '21:9'],
      resolutions: isV2 ? ['480p', '720p', '1080p', '4k'] : ['480p', '720p', '1080p'],
      durations: [5, 10],
      allowAutoDuration: isV2,
    };
  }
  if (providerId === 'kling') {
    return {
      aspectRatios: ['16:9', '1:1', '9:16'],
      resolutions: ['720p', '1080p'],
      durations: [5, 10],
    };
  }
  if (providerId === 'sora') {
    return {
      aspectRatios: ['16:9', '1:1', '9:16'],
      resolutions: ['720p', '1080p'],
      durations: [4, 8, 12, 16, 20],
    };
  }
  return {
    aspectRatios: ['16:9', '9:16'],
    resolutions: ['720p', '1080p'],
    durations: [4, 6, 8],
  };
}

export function getSupportedVideoAspectRatios(
  providerId: VideoProviderId,
  model?: string,
): readonly string[] {
  return resolveVideoRule(providerId, model).aspectRatios;
}

/**
 * Local pre-flight validation of video generation parameters against each
 * provider/model's documented constraints.
 */
export function validateVideoRequest(providerId: VideoProviderId, input: VideoInput): void {
  const rule = resolveVideoRule(providerId, input.model);
  if (input.aspectRatio !== undefined && !rule.aspectRatios.includes(input.aspectRatio)) {
    invalid(
      `Unsupported aspect ratio "${input.aspectRatio}" for ${providerId}${input.model ? ` (${input.model})` : ''}; supported: ${rule.aspectRatios.join(', ')}`,
    );
  }
  if (input.resolution !== undefined) {
    const normalizedRes = input.resolution.trim().toLowerCase();
    if (!rule.resolutions.includes(normalizedRes)) {
      invalid(
        `Unsupported resolution "${input.resolution}" for ${providerId}${input.model ? ` (${input.model})` : ''}; supported: ${rule.resolutions.join(', ')}`,
      );
    }
  }
  if (input.durationSeconds !== undefined) {
    const d = input.durationSeconds;
    const autoAllowed = rule.allowAutoDuration && d === -1;
    if (!autoAllowed) {
      if (!Number.isFinite(d) || !Number.isInteger(d)) {
        invalid(`Video duration for ${providerId} must be an integer number of seconds`);
      }
      if (rule.durations && !rule.durations.includes(d)) {
        invalid(
          `Unsupported duration ${d}s for ${providerId}${input.model ? ` (${input.model})` : ''}; supported: ${rule.durations.join(', ')}s`,
        );
      }
      if (rule.durationRange && (d < rule.durationRange[0] || d > rule.durationRange[1])) {
        invalid(
          `Unsupported duration ${d}s for ${providerId}${input.model ? ` (${input.model})` : ''}; supported range: ${rule.durationRange[0]}–${rule.durationRange[1]}s`,
        );
      }
    }
  }
  const comboError = rule.rejectCombinations?.({
    resolution: input.resolution,
    durationSeconds: input.durationSeconds,
  });
  if (comboError) invalid(comboError);
}
