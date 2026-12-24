import { randomUUID } from 'node:crypto';

import type { Action, Scene, StageDocument } from '@chalk/chalkboard';
import type { AgentInfo, GeneratedSlideContent } from '@chalk/chalkboard-generation';

import { ApiError } from '../../../http/errors';
import type { ClassroomService } from '../../classrooms/services/classroom.service';
import type { ClassroomOutline } from '../schemas';
import type { ClassroomGenerationModel } from './classroom-generation.types';
import { generateSceneContentForOutline } from './scene-content-generation.service';
import { generateSceneActionsForOutline } from './scene-actions-generation.service';

export type PlannedClassroomScene = {
  order: number;
  title: string;
  type: 'slide' | 'interactive' | 'quiz';
};

export type ClassroomAgentProfile = {
  id: string;
  name: string;
  role: 'teacher' | 'assistant' | 'student';
  persona: string;
};

export type CreateAgentClassroomInput = {
  title: string;
  description: string;
  languageDirective?: string;
  plannedScenes: PlannedClassroomScene[];
  roster?: Array<{
    name: string;
    role: 'teacher' | 'assistant' | 'student';
    persona: string;
  }>;
  agents?: ClassroomAgentProfile[];
};

export type GenerateAgentClassroomSceneInput = {
  classroomId: string;
  order: number;
  title: string;
  type: 'slide' | 'interactive' | 'quiz';
  description: string;
  keyPoints: string[];
  design?: string;
  instruction?: string;
  widgetType?: 'simulation' | 'diagram' | 'code' | 'game' | 'visualization3d';
  widgetOutline?: Record<string, unknown>;
  quizConfig?: {
    questionCount?: number;
    difficulty?: 'easy' | 'medium' | 'hard';
    questionTypes?: Array<'single' | 'multiple' | 'text' | 'short_answer'>;
  };
  languageDirective?: string;
  signal: AbortSignal;
};

export type SceneAuthoringProgress = {
  phase: 'content' | 'actions' | 'saving';
  message: string;
};

const COVER_SCENE_ID = 'scene_authoring_cover';

const DEFAULT_AGENT_PROFILES: ClassroomAgentProfile[] = [
  {
    id: 'agent-teacher',
    name: '林老师',
    role: 'teacher',
    persona: '耐心严谨的主讲老师，擅长用直观类比和反问引导学生独立推导结论。',
  },
  {
    id: 'agent-assistant',
    name: '陈助教',
    role: 'assistant',
    persona: '细心拆解易错点的助教，擅长在学生卡壳时给出最小提示。',
  },
  {
    id: 'agent-student',
    name: '小满',
    role: 'student',
    persona: '充满好奇心的同桌，经常提出学生最容易困惑的直观疑问。',
  },
];

export class AgentClassroomAuthoringService {
  constructor(
    private readonly classrooms: ClassroomService,
    private readonly model: ClassroomGenerationModel,
  ) {}

  async createClassroom(ownerId: string, input: CreateAgentClassroomInput) {
    const title = input.title.trim();
    const description = input.description.trim() || title;
    const languageDirective = input.languageDirective?.trim() || '简体中文';
    const plannedScenes = normalizePlannedScenes(input.plannedScenes);
    const agentProfiles = normalizeRoster(input.roster, input.agents);
    const stageId = `stage_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const now = Date.now();

    const document: StageDocument = {
      stage: {
        id: stageId,
        name: title,
        description,
        createdAt: now,
        updatedAt: now,
        languageDirective,
        agentProfiles,
        plannedScenes,
      },
      scenes: [buildCoverScene(stageId, title, description, plannedScenes)],
    };

    const created = await this.classrooms.createClassroom(ownerId, {
      title,
      description,
      document,
    });

    return {
      classroomId: created.id,
      artifactId: created.latestArtifact.id,
      version: created.latestArtifact.version,
      title: created.title,
      plannedScenes,
    };
  }

  async generateScene(
    ownerId: string,
    input: GenerateAgentClassroomSceneInput,
    onProgress?: (progress: SceneAuthoringProgress) => void,
  ) {
    const listed = await this.classrooms.listClassrooms(ownerId);
    const summary = listed.find((candidate) => candidate.id === input.classroomId);
    if (!summary?.latestArtifact) {
      throw new ApiError(404, `Classroom ${input.classroomId} was not found`, 'CLASSROOM_NOT_FOUND');
    }

    const artifact = await this.classrooms.getArtifact(
      ownerId,
      input.classroomId,
      summary.latestArtifact.id,
    );
    const currentDoc = artifact.document as StageDocument;
    const stageMeta = currentDoc.stage as Record<string, unknown>;
    const stageId = currentDoc.stage.id;
    const languageDirective =
      input.languageDirective?.trim() ||
      (typeof stageMeta.languageDirective === 'string' && stageMeta.languageDirective.trim()
        ? stageMeta.languageDirective.trim()
        : '简体中文');
    const existingScenes = currentDoc.scenes
      .filter((scene) => scene.id !== COVER_SCENE_ID)
      .slice()
      .sort((a, b) => a.order - b.order);
    const existingPlanned = readPlannedScenes(stageMeta.plannedScenes);
    const mergedPlanned = upsertPlannedScene(existingPlanned, {
      order: input.order,
      title: input.title.trim(),
      type: input.type,
    });

    const outlineId = `scene_p${input.order}`;
    const sceneOutline = buildSceneOutline(outlineId, input);
    const courseOutline: ClassroomOutline = {
      courseTitle: currentDoc.stage.name,
      languageDirective,
      outlines: mergedPlanned.map((planned) =>
        planned.order === input.order
          ? sceneOutline
          : {
              id: `scene_p${planned.order}`,
              type: planned.type,
              title: planned.title,
              description: planned.title,
              keyPoints: [planned.title],
              order: planned.order,
              ...(planned.type === 'interactive'
                ? { widgetType: 'simulation' as const, widgetOutline: { concept: planned.title } }
                : {}),
              ...(planned.type === 'quiz'
                ? { quizConfig: { questionCount: 2, difficulty: 'medium' as const, questionTypes: ['single' as const] } }
                : {}),
            },
      ),
    };

    onProgress?.({
      phase: 'content',
      message: `正在生成第 ${input.order} 页${sceneTypeLabel(input.type)}内容…`,
    });
    const parsedAgents = parseAgentInfos(stageMeta.agentProfiles);
    const existingSameOrder = existingScenes.find((scene) => scene.order === input.order);
    const baselineContent =
      input.type === 'slide' &&
      input.instruction &&
      existingSameOrder?.type === 'slide' &&
      existingSameOrder.content?.canvas &&
      typeof existingSameOrder.content.canvas === 'object'
        ? ({
            elements: Array.isArray((existingSameOrder.content.canvas as { elements?: unknown[] }).elements)
              ? (existingSameOrder.content.canvas as { elements: GeneratedSlideContent['elements'] }).elements
              : [],
            ...(typeof (existingSameOrder.content.canvas as { background?: unknown }).background === 'object'
              ? { background: (existingSameOrder.content.canvas as { background: GeneratedSlideContent['background'] }).background }
              : {}),
          } satisfies GeneratedSlideContent)
        : undefined;
    const contentResult = await generateSceneContentForOutline(this.model, ownerId, {
      outline: sceneOutline,
      languageDirective,
      ...(input.design?.trim() ? { design: input.design.trim() } : {}),
      ...(parsedAgents.length > 0 ? { agents: parsedAgents } : {}),
      ...(input.instruction?.trim() ? { editDirective: input.instruction.trim() } : {}),
      ...(baselineContent ? { baselineContent } : {}),
      signal: input.signal,
      maxAttempts: 2,
      timeoutMs: 180_000,
    });

    onProgress?.({
      phase: 'actions',
      message: `正在生成第 ${input.order} 页教师讲解与互动动作…`,
    });
    const previousSpeeches = existingScenes
      .filter((scene) => scene.order < input.order)
      .flatMap((scene) => extractSpeeches(scene.actions));
    const agentsPrompt = formatAgentProfilesForActions(stageMeta.agentProfiles);
    const actionsResult = await generateSceneActionsForOutline(this.model, ownerId, {
      course: courseOutline,
      outline: sceneOutline,
      content: contentResult.content,
      previousSpeeches,
      agents: agentsPrompt,
      signal: input.signal,
      maxAttempts: 2,
      fallbackToDefault: true,
      timeoutMs: 90_000,
    });

    onProgress?.({
      phase: 'saving',
      message: `正在保存第 ${input.order} 页到右侧课堂…`,
    });

    const newScene: Scene = {
      id: outlineId,
      stageId,
      type: input.type,
      title: input.title.trim(),
      order: input.order,
      content: contentResult.content,
      actions: actionsResult.actions,
    };

    const nextScenes = [
      ...existingScenes.filter((scene) => scene.order !== input.order && scene.id !== outlineId),
      newScene,
    ].sort((a, b) => a.order - b.order);

    const nextDoc: StageDocument = {
      stage: {
        ...currentDoc.stage,
        updatedAt: Date.now(),
        languageDirective,
        plannedScenes: mergedPlanned,
      },
      scenes: nextScenes,
    };

    const updated = await this.classrooms.createArtifact(ownerId, input.classroomId, nextDoc);

    return {
      classroomId: updated.id,
      artifactId: updated.latestArtifact.id,
      version: updated.latestArtifact.version,
      title: updated.title,
      sceneId: newScene.id,
      sceneTitle: newScene.title,
      sceneType: input.type,
      order: newScene.order,
      sceneCount: nextScenes.length,
      plannedCount: mergedPlanned.length,
      actionCount: actionsResult.actions.length,
    };
  }
}

function buildSceneOutline(
  outlineId: string,
  input: GenerateAgentClassroomSceneInput,
): ClassroomOutline['outlines'][number] {
  const title = input.title.trim();
  const description = input.description.trim() || title;
  const keyPoints = input.keyPoints.map((point) => point.trim()).filter(Boolean);
  const safeKeyPoints = keyPoints.length > 0 ? keyPoints : [title];

  if (input.type === 'interactive') {
    const widgetType = input.widgetType ?? 'simulation';
    const widgetOutline =
      input.widgetOutline && Object.keys(input.widgetOutline).length > 0
        ? input.widgetOutline
        : { concept: title };
    return {
      id: outlineId,
      type: 'interactive',
      title,
      description,
      keyPoints: safeKeyPoints,
      order: input.order,
      widgetType,
      widgetOutline,
    };
  }

  if (input.type === 'quiz') {
    const rawTypes = input.quizConfig?.questionTypes ?? ['single'];
    const questionTypes = rawTypes.map((item) => (item === 'short_answer' ? 'text' : item)) as Array<
      'single' | 'multiple' | 'text'
    >;
    return {
      id: outlineId,
      type: 'quiz',
      title,
      description,
      keyPoints: safeKeyPoints,
      order: input.order,
      quizConfig: {
        questionCount: input.quizConfig?.questionCount ?? 2,
        difficulty: input.quizConfig?.difficulty ?? 'medium',
        questionTypes: questionTypes.length > 0 ? questionTypes : ['single'],
      },
    };
  }

  return {
    id: outlineId,
    type: 'slide',
    title,
    description,
    keyPoints: safeKeyPoints,
    order: input.order,
  };
}

function buildCoverScene(
  stageId: string,
  title: string,
  _description: string,
  plannedScenes: PlannedClassroomScene[],
): Scene {
  const shortTitle = title.length > 26 ? `${title.slice(0, 26)}…` : title;
  const count = plannedScenes.length;

  return {
    id: COVER_SCENE_ID,
    stageId,
    type: 'slide',
    title: `${shortTitle} · 准备中`,
    order: 0,
    content: {
      type: 'slide',
      canvas: {
        viewportSize: 1000,
        viewportRatio: 0.5625,
        background: { type: 'solid', color: '#faf8f4' },
        elements: [
          {
            id: 'cover-kicker',
            type: 'text',
            left: 80,
            top: 196,
            width: 840,
            height: 40,
            content:
              '<p style="margin:0;text-align:center;font-size:15px;font-weight:700;letter-spacing:0.08em;color:#c15f3c;">CHALK CLASSROOM · 正在生成第 1 页</p>',
          },
          {
            id: 'cover-title',
            type: 'text',
            left: 80,
            top: 248,
            width: 840,
            height: 76,
            content: `<p style="margin:0;text-align:center;font-size:32px;font-weight:700;color:#2b2926;">${escapeHtml(shortTitle)}</p>`,
          },
          {
            id: 'cover-meta',
            type: 'text',
            left: 140,
            top: 338,
            width: 720,
            height: 46,
            content: `<p style="margin:0;text-align:center;font-size:17px;color:#6d655f;">共规划 ${count} 页 · 第 1 页生成完成后将自动替换并展示真实课件</p>`,
          },
        ],
      },
    },
    actions: [
      {
        id: 'cover-speech-1',
        type: 'speech',
        text: `正在为你搭建「${title}」，第 1 页马上就绪。`,
      },
    ],
  };
}

function normalizeRoster(
  roster: CreateAgentClassroomInput['roster'],
  agents: CreateAgentClassroomInput['agents'],
): ClassroomAgentProfile[] {
  if (roster && roster.length > 0) {
    return roster.map((member, index) => ({
      id: member.role === 'teacher' && index === 0 ? 'agent-teacher' : `agent-${member.role}-${index + 1}`,
      name: member.name.trim() || (member.role === 'teacher' ? '主讲老师' : '助教'),
      role: member.role,
      persona: member.persona.trim(),
    }));
  }
  return agents?.length ? agents : DEFAULT_AGENT_PROFILES;
}

function parseAgentInfos(value: unknown): AgentInfo[] {
  if (!Array.isArray(value)) return [];
  const list: AgentInfo[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== 'string' || typeof record.name !== 'string') continue;
    list.push({
      id: record.id,
      name: record.name,
      role: typeof record.role === 'string' ? record.role : 'teacher',
      persona: typeof record.persona === 'string' ? record.persona : '',
    });
  }
  return list;
}

function normalizePlannedScenes(scenes: PlannedClassroomScene[]): PlannedClassroomScene[] {
  const seen = new Set<number>();
  const normalized: PlannedClassroomScene[] = [];
  for (const scene of scenes) {
    const order = Math.max(1, Math.min(20, Math.round(scene.order)));
    if (seen.has(order)) continue;
    seen.add(order);
    normalized.push({
      order,
      title: scene.title.trim() || `第 ${order} 页`,
      type: scene.type,
    });
  }
  return normalized.sort((a, b) => a.order - b.order);
}

function readPlannedScenes(value: unknown): PlannedClassroomScene[] {
  if (!Array.isArray(value)) return [];
  const items: PlannedClassroomScene[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    if (
      typeof record.order === 'number' &&
      typeof record.title === 'string' &&
      (record.type === 'slide' || record.type === 'interactive' || record.type === 'quiz')
    ) {
      items.push({ order: record.order, title: record.title, type: record.type });
    }
  }
  return normalizePlannedScenes(items);
}

function upsertPlannedScene(
  existing: PlannedClassroomScene[],
  next: PlannedClassroomScene,
): PlannedClassroomScene[] {
  return normalizePlannedScenes([
    ...existing.filter((item) => item.order !== next.order),
    next,
  ]);
}

function extractSpeeches(actions: Action[] | undefined): string[] {
  if (!Array.isArray(actions)) return [];
  return actions.flatMap((action) =>
    action.type === 'speech' && typeof action.text === 'string' ? [action.text] : [],
  );
}

function formatAgentProfilesForActions(value: unknown): string {
  if (!Array.isArray(value)) return '';
  const lines = value.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    if (typeof record.id !== 'string' || typeof record.name !== 'string') return [];
    const role =
      record.role === 'teacher' || record.role === 'assistant' || record.role === 'student'
        ? record.role
        : 'student';
    const persona = typeof record.persona === 'string' ? record.persona : '';
    return [`- id: "${record.id}", name: "${record.name}", role: ${role}, persona: "${persona}"`];
  });
  return lines.length > 0 ? `Classroom Agents:\n${lines.join('\n')}` : '';
}

function sceneTypeLabel(type: 'slide' | 'interactive' | 'quiz') {
  if (type === 'interactive') return '互动实验';
  if (type === 'quiz') return '随堂小测';
  return '讲解页';
}

function escapeHtml(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
