import { createHash } from 'node:crypto';
import {
  OUTLINE_ASPECT_RATIOS,
  PROMPT_IDS as GENERATION_PROMPT_IDS,
  buildCourseContext,
  buildOutlinePrompt,
  buildPrompt as buildGenerationPrompt,
  interactiveLibraryPrompt,
  interactiveLibraryUrl,
  loadPrompt as loadGenerationPrompt,
  type PromptId as GenerationPromptId,
} from '@chalk/chalkboard-generation';

export const GENERATION_SDK_VERSION = '0.3.39';

export type ClassroomGenerationPromptId =
  | 'classroom-outline'
  | 'classroom-slide-content'
  | 'classroom-quiz-content'
  | 'classroom-simulation-content'
  | 'classroom-diagram-content'
  | 'classroom-code-content'
  | 'classroom-game-content'
  | 'classroom-visualization3d-content'
  | 'classroom-slide-actions'
  | 'classroom-quiz-actions'
  | 'classroom-interactive-actions';

export type BuiltGenerationPrompt = {
  id: ClassroomGenerationPromptId;
  system: string;
  user: string;
  revision: string;
};

const revisionCache = new Map<GenerationPromptId, string>();

function sdkPromptRevision(sdkPromptId: GenerationPromptId): string {
  const cached = revisionCache.get(sdkPromptId);
  if (cached) return cached;
  const loaded = loadGenerationPrompt(sdkPromptId);
  if (!loaded) {
    throw new Error(`@chalk/chalkboard-generation prompt unavailable: ${sdkPromptId}`);
  }
  const revision = createHash('sha256')
    .update(
      `@chalk/chalkboard-generation@${GENERATION_SDK_VERSION}\0${sdkPromptId}\0${loaded.systemPrompt}\0${loaded.userPromptTemplate}`,
    )
    .digest('hex');
  revisionCache.set(sdkPromptId, revision);
  return revision;
}

export function intersectOutlineVideoAspectRatios(
  supported: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!supported || supported.length === 0) return undefined;
  const allowed = new Set(supported);
  const filtered = OUTLINE_ASPECT_RATIOS.filter((ratio) => allowed.has(ratio));
  return filtered.length > 0 ? filtered : undefined;
}

export function buildClassroomOutlinePrompt(input: {
  requirement: string;
  sourceText?: string;
  imageGenerationEnabled: boolean;
  videoGenerationEnabled: boolean;
  videoAspectRatios?: readonly string[];
}): BuiltGenerationPrompt {
  const prompt = buildOutlinePrompt(
    { requirement: input.requirement },
    {
      pdfText: input.sourceText || undefined,
      imageGenerationEnabled: input.imageGenerationEnabled,
      videoGenerationEnabled: input.videoGenerationEnabled,
      videoAspectRatios: intersectOutlineVideoAspectRatios(input.videoAspectRatios),
    },
  );
  return {
    id: 'classroom-outline',
    system: prompt.system,
    user: prompt.user,
    revision: sdkPromptRevision(GENERATION_PROMPT_IDS.REQUIREMENTS_TO_OUTLINES),
  };
}

export function buildSdkPrompt(
  id: Exclude<ClassroomGenerationPromptId, 'classroom-outline'>,
  sdkPromptId: GenerationPromptId,
  variables: Record<string, unknown>,
): BuiltGenerationPrompt {
  const prompt = buildGenerationPrompt(sdkPromptId, {
    interactiveLibraryAllowlist: interactiveLibraryPrompt(),
    ...variables,
  });
  if (!prompt || !prompt.system || !prompt.user) {
    throw new Error(`@chalk/chalkboard-generation prompt unavailable: ${sdkPromptId}`);
  }
  return {
    id,
    system: prompt.system,
    user: prompt.user,
    revision: sdkPromptRevision(sdkPromptId),
  };
}

export function interactiveThreeUrls() {
  return {
    threeModuleUrl: interactiveLibraryUrl('three'),
    threeAddonsUrl: interactiveLibraryUrl('three', 'examples/jsm/'),
  };
}

export { GENERATION_PROMPT_IDS, buildCourseContext };
