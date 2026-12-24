import { randomUUID } from 'node:crypto';

import { ActionSchema, type Action } from '@chalk/chalkboard';
import { parseActionsFromStructuredOutput } from '@chalk/chalkboard-generation';

import { ApiError } from '../../../http/errors';
import { classroomOutlineSchema, type ClassroomOutline } from '../schemas';
import {
  generateWithAbort,
  type ClassroomGenerationDal,
  type ClassroomGenerationModel,
  type GenerationClaimContext,
} from './classroom-generation.types';
import { LeaseLostError } from './classroom-generation.worker-errors';
import {
  GENERATION_PROMPT_IDS,
  buildCourseContext as buildSdkCourseContext,
  buildSdkPrompt,
} from './generation-sdk-prompts';
import { hasInteractiveTarget, interactiveElementInventory } from './interactive-document';
import { normalizeInteractiveOutlines } from './interactive-outline';

const SLIDE_ACTIONS = ['spotlight', 'laser', 'play_video', 'discussion'];
const INTERACTIVE_ACTIONS = [
  'widget_highlight',
  'widget_setState',
  'widget_annotation',
  'widget_reveal',
];

export class SceneActionsGenerationService {
  private readonly maxSceneAttempts: number;

  constructor(
    private readonly generation: ClassroomGenerationDal,
    private readonly model: ClassroomGenerationModel,
    options: { maxSceneAttempts?: number } = {},
  ) {
    this.maxSceneAttempts = Math.max(1, options.maxSceneAttempts ?? 2);
  }

  async createRun(userId: string, contentRunId: string) {
    const source = await this.generation.get(userId, contentRunId);
    if (source.run.stage !== 'scene_content' || source.run.status !== 'completed') {
      throw new ApiError(409, 'Scene actions require completed scene content', 'CLASSROOM_SCENE_ACTIONS_NOT_READY');
    }
    const runId = randomUUID();
    const created = await this.generation.createSceneActionsRun(userId, {
      runId,
      contentRunId,
      draftId: source.draft.id,
    });
    if (!created) {
      throw new ApiError(409, 'Scene actions generation already exists for this draft', 'CLASSROOM_SCENE_ACTIONS_EXISTS');
    }
    return runId;
  }

  async processClaim(context: GenerationClaimContext) {
    const course = normalizeInteractiveOutlines(classroomOutlineSchema.parse(context.draft.outline));
    const scenes = await this.generation.listScenes(context.userId, context.draft.id);
    const previousSpeeches: string[] = [];

    for (const scene of scenes) {
      if (scene.actionStatus === 'completed') {
        previousSpeeches.push(...speechTexts(scene.actions));
        continue;
      }
      const actions = await this.processScene(context, course, scene, previousSpeeches);
      previousSpeeches.push(...speechTexts(actions));
    }

    return this.generation.completeSceneActionsRun(context.userId, {
      runId: context.runId,
      draftId: context.draft.id,
      workerId: context.workerId,
    });
  }

  async processScene(
    context: GenerationClaimContext,
    course: ClassroomOutline,
    scene: Awaited<ReturnType<ClassroomGenerationDal['listScenes']>>[number],
    previousSpeeches: string[],
  ) {
    context.signal.throwIfAborted();
    const outline = course.outlines.find((candidate) => candidate.id === scene.outlineId);
    if (!outline) throw new SceneActionsError('CLASSROOM_SCENE_OUTLINE_MISSING');
    const prompt = sceneActionsPrompt({
      course,
      outline,
      content: scene.content,
      previousSpeeches,
      agents: formatAgentProfiles(context.draft.context),
    });
    if (!prompt) throw new SceneActionsError('CLASSROOM_SCENE_ACTIONS_UNSUPPORTED');
    const started = await this.generation.startSceneActions(context.userId, {
      runId: context.runId,
      draftId: context.draft.id,
      sceneId: scene.id,
      workerId: context.workerId,
      promptId: prompt.id,
      promptRevision: prompt.revision,
    });
    if (!started) throw new LeaseLostError();

    try {
      const generated = await generateSceneActionsForOutline(this.model, context.userId, {
        course,
        outline,
        content: scene.content,
        previousSpeeches,
        agents: formatAgentProfiles(context.draft.context),
        signal: context.signal,
        maxAttempts: this.maxSceneAttempts,
      });
      context.signal.throwIfAborted();
      const saved = await this.generation.completeSceneActions(context.userId, {
        runId: context.runId,
        draftId: context.draft.id,
        sceneId: scene.id,
        workerId: context.workerId,
        actions: generated.actions,
        modelProviderId: generated.providerId,
        modelId: generated.modelId,
      });
      if (!saved) throw new LeaseLostError();
      return generated.actions;
    } catch (error) {
      if (context.signal.aborted || error instanceof LeaseLostError) throw error;
      const code = error instanceof SceneActionsError
        ? error.code
        : 'CLASSROOM_SCENE_ACTIONS_GENERATION_FAILED';
      await this.generation.failSceneActions(context.userId, {
        runId: context.runId,
        draftId: context.draft.id,
        sceneId: scene.id,
        workerId: context.workerId,
        errorCode: code,
      });
      throw new SceneActionsError(code);
    }
  }
}

export class SceneActionsError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export async function generateSceneActionsForOutline(
  model: ClassroomGenerationModel,
  userId: string,
  input: {
    course: ClassroomOutline;
    outline: ClassroomOutline['outlines'][number];
    content: unknown;
    previousSpeeches: string[];
    agents: string;
    signal: AbortSignal;
    maxAttempts?: number;
    fallbackToDefault?: boolean;
    timeoutMs?: number;
  },
) {
  const prompt = sceneActionsPrompt({
    course: input.course,
    outline: input.outline,
    content: input.content,
    previousSpeeches: input.previousSpeeches,
    agents: input.agents,
  });
  if (!prompt) throw new SceneActionsError('CLASSROOM_SCENE_ACTIONS_UNSUPPORTED');
  const maxAttempts = Math.max(1, input.maxAttempts ?? 2);
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    input.signal.throwIfAborted();
    try {
      const generated = await generateWithAbort(model, userId, {
        system: prompt.system,
        user: prompt.user,
        signal: input.signal,
        maxRetries: maxAttempts > 1 ? 1 : 0,
        timeoutMs: input.timeoutMs ?? 90_000,
      });
      input.signal.throwIfAborted();
      const actions = parseSceneActions(input.outline, input.content, generated.text);
      return {
        actions,
        providerId: generated.providerId,
        modelId: generated.modelId,
        prompt,
        attempts: attempt,
      };
    } catch (error) {
      if (input.signal.aborted) throw error;
      lastError = error;
      if (attempt >= maxAttempts) {
        if (input.fallbackToDefault) {
          return {
            actions: defaultFallbackActions(input.outline),
            providerId: 'fallback',
            modelId: 'default-narration',
            prompt,
            attempts: attempt,
          };
        }
        throw error;
      }
    }
  }
  throw lastError;
}

function sceneActionsPrompt(input: {
  course: ClassroomOutline;
  outline: ClassroomOutline['outlines'][number];
  content: unknown;
  previousSpeeches: string[];
  agents: string;
}) {
  const keyPoints = input.outline.keyPoints.map((point, index) => `${index + 1}. ${point}`).join('\n');
  const courseContext = buildSdkCourseContext({
    allTitles: input.course.outlines.map((outline) => outline.title),
    pageIndex: input.outline.order,
    totalPages: input.course.outlines.length,
    previousSpeeches: input.previousSpeeches,
  });
  if (input.outline.type === 'slide') {
    const elements = slideElements(input.content);
    if (!elements) return null;
    return buildSdkPrompt(
      'classroom-slide-actions',
      GENERATION_PROMPT_IDS.SLIDE_ACTIONS,
      {
        title: input.outline.title,
        keyPoints,
        description: input.outline.description,
        elements: formatElements(elements),
        courseContext,
        agents: input.agents,
        userProfile: '',
        languageDirective: input.course.languageDirective,
      },
    );
  }
  if (input.outline.type === 'quiz') {
    const questions = quizQuestions(input.content);
    if (!questions) return null;
    return buildSdkPrompt(
      'classroom-quiz-actions',
      GENERATION_PROMPT_IDS.QUIZ_ACTIONS,
      {
        questions: formatQuestions(questions),
        title: input.outline.title,
        keyPoints,
        description: input.outline.description,
        courseContext,
        agents: input.agents,
        languageDirective: input.course.languageDirective,
      },
    );
  }
  if (input.outline.type === 'interactive') {
    const interactive = interactiveContent(input.content);
    if (!interactive) return null;
    const legacy = input.outline.interactiveConfig ?? {};
    const widget = input.outline.widgetOutline ?? {};
    return buildSdkPrompt(
      'classroom-interactive-actions',
      GENERATION_PROMPT_IDS.INTERACTIVE_ACTIONS,
      {
        title: input.outline.title,
        conceptName: textValue(legacy.conceptName) ?? textValue(widget.concept) ?? input.outline.title,
        description: input.outline.description,
        designIdea: textValue(legacy.designIdea) ?? '',
        keyPoints,
        widgetType: interactive.widgetType,
        widgetConfig: JSON.stringify(interactive.widgetConfig),
        elementInventory: interactiveElementInventory(interactive.html).prompt || '(no interactive elements detected)',
        courseContext,
        agents: input.agents,
        languageDirective: input.course.languageDirective,
      },
    );
  }
  return null;
}

function formatAgentProfiles(context: unknown) {
  if (!isRecord(context) || !Array.isArray(context.agentProfiles)) return '';
  const profiles = context.agentProfiles.flatMap((value) => {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return [];
    const role = value.role === 'teacher' || value.role === 'assistant' || value.role === 'student'
      ? value.role
      : 'student';
    const persona = typeof value.persona === 'string' ? value.persona : '';
    return [`- id: "${value.id}", name: "${value.name}", role: ${role}, persona: "${persona}"`];
  });
  return profiles.length > 0 ? `Classroom Agents:\n${profiles.join('\n')}` : '';
}

function slideElements(content: unknown): Array<Record<string, unknown>> | null {
  if (!content || typeof content !== 'object') return null;
  const canvas = (content as Record<string, unknown>).canvas;
  if (!canvas || typeof canvas !== 'object') return null;
  const elements = (canvas as Record<string, unknown>).elements;
  return Array.isArray(elements) ? elements.filter(isRecord) : null;
}

function quizQuestions(content: unknown): Array<Record<string, unknown>> | null {
  if (!content || typeof content !== 'object') return null;
  const questions = (content as Record<string, unknown>).questions;
  return Array.isArray(questions) ? questions.filter(isRecord) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function formatElements(elements: Array<Record<string, unknown>>) {
  return elements.map((element) => {
    const id = String(element.id ?? '');
    const type = String(element.type ?? 'unknown');
    let summary = `${type} element`;
    if (type === 'text' && typeof element.content === 'string') {
      const text = element.content.replace(/<[^>]*>/g, '').slice(0, 50);
      summary = `Content summary: "${text}${text.length >= 50 ? '...' : ''}"`;
    } else if (type === 'chart') {
      summary = `Chart type: ${String(element.chartType ?? 'unknown')}`;
    } else if (type === 'image') {
      summary = 'Image element';
    } else if (type === 'shape') {
      summary = `Shape: ${String(element.shapeName ?? 'unknown')}`;
    } else if (type === 'latex') {
      summary = `Formula: ${String(element.latex ?? '').slice(0, 30)}`;
    }
    return `- id: "${id}", type: "${type}", ${summary}`;
  }).join('\n');
}

function formatQuestions(questions: Array<Record<string, unknown>>) {
  return questions.map((question, index) => {
    const options = Array.isArray(question.options)
      ? `Options: ${question.options.map((option) => {
        if (!isRecord(option)) return String(option);
        return `${String(option.value ?? option.id ?? '')}. ${String(option.label ?? option.text ?? '')}`;
      }).join(', ')}`
      : '';
    return `Q${index + 1} (${String(question.type ?? '')}): ${String(question.question ?? '')}\n${options}`;
  }).join('\n\n');
}

function parseSceneActions(
  outline: ClassroomOutline['outlines'][number],
  content: unknown,
  text: string,
): Action[] {
  const allowedActions = outline.type === 'slide'
    ? SLIDE_ACTIONS
    : outline.type === 'interactive'
      ? INTERACTIVE_ACTIONS
      : [];
  const rawActions = parseActionsFromStructuredOutput(text, outline.type, allowedActions);
  if (rawActions.length === 0) throw new SceneActionsError('CLASSROOM_SCENE_ACTIONS_INVALID');

  const validated: Action[] = [];
  for (const item of rawActions) {
    const candidate = {
      ...item,
      id: typeof item.id === 'string' && item.id.trim() ? item.id : actionId(),
    };
    const parsed = ActionSchema.safeParse(candidate);
    if (parsed.success) validated.push(parsed.data);
  }
  const discussionIndex = validated.findIndex((action) => action.type === 'discussion');
  const ordered = discussionIndex >= 0 ? validated.slice(0, discussionIndex + 1) : validated;
  const actions = outline.type === 'slide'
    ? sanitizeSlideTargets(ordered, slideElements(content) ?? [])
    : outline.type === 'interactive'
      ? sanitizeInteractiveTargets(ordered, content)
      : ordered.filter((action) => action.type === 'speech');
  if (actions.length === 0) throw new SceneActionsError('CLASSROOM_SCENE_ACTIONS_INVALID');
  return actions;
}

function sanitizeInteractiveTargets(actions: Action[], content: unknown) {
  return actions.filter((action) => {
    if (
      action.type === 'widget_highlight'
      || action.type === 'widget_annotation'
      || action.type === 'widget_reveal'
    ) {
      return typeof action.target === 'string' && hasInteractiveTarget(content, action.target);
    }
    return true;
  });
}

function defaultFallbackActions(outline: ClassroomOutline['outlines'][number]): Action[] {
  const keyPointText = outline.keyPoints.length > 0
    ? `这一页重点关注：${outline.keyPoints.slice(0, 3).join('、')}。`
    : '';
  return [{
    id: actionId(),
    type: 'speech',
    text: `我们来看「${outline.title}」。${outline.description}${keyPointText}`.trim(),
  }];
}

function interactiveContent(value: unknown) {
  if (!isRecord(value) || typeof value.html !== 'string' || typeof value.widgetType !== 'string' || !isRecord(value.widgetConfig)) {
    return null;
  }
  return {
    html: value.html,
    widgetType: value.widgetType,
    widgetConfig: value.widgetConfig,
  };
}

function textValue(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function sanitizeSlideTargets(actions: Action[], elements: Array<Record<string, unknown>>) {
  const elementIds = elements
    .map((element) => element.id)
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
  const ids = new Set(elementIds);
  const firstElementId = elementIds[0];
  const videoIds = new Set(elements
    .filter((element) => element.type === 'video' && typeof element.id === 'string')
    .map((element) => element.id as string));

  const sanitized: Action[] = [];
  for (const action of actions) {
    if (action.type === 'spotlight') {
      if (typeof action.elementId === 'string' && ids.has(action.elementId)) {
        sanitized.push(action);
      } else if (firstElementId) {
        sanitized.push({ ...action, elementId: firstElementId });
      }
      continue;
    }
    if (action.type === 'laser') {
      if (typeof action.elementId === 'string' && ids.has(action.elementId)) {
        sanitized.push(action);
      }
      continue;
    }
    if (action.type === 'play_video') {
      if (typeof action.elementId === 'string' && videoIds.has(action.elementId)) {
        sanitized.push(action);
      }
      continue;
    }
    sanitized.push(action);
  }
  return sanitized;
}

function speechTexts(actions: unknown) {
  return Array.isArray(actions)
    ? actions.flatMap((action) => isRecord(action) && action.type === 'speech' && typeof action.text === 'string'
      ? [action.text]
      : [])
    : [];
}

function actionId() {
  return `action_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
}
