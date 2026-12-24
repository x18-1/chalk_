import { Type, type Static } from 'typebox';
import {
  ToolExecutionError,
  type RuntimeTool,
  type ToolSummary,
} from '@chalk/agent-harness';

import {
  CREATE_CLASSROOM_PROMPT,
  GENERATE_CLASSROOM_SCENE_PROMPT,
  OPEN_CLASSROOM_PROMPT,
  SLIDE_DESIGN_DESCRIPTION,
  START_CLASSROOM_GENERATION_PROMPT,
} from './prompts';

export type ClassroomRosterInput = {
  name: string;
  role: 'teacher' | 'assistant' | 'student';
  persona: string;
};

export type StartedClassroomGeneration = {
  runId: string;
  classroomId: string | null;
  title: string;
  status: string;
};

export type PlannedClassroomSceneSummary = {
  order: number;
  title: string;
  type: 'slide' | 'interactive' | 'quiz';
};

export type CreatedClassroomResult = {
  classroomId: string;
  artifactId: string;
  version: number;
  title: string;
  plannedScenes: PlannedClassroomSceneSummary[];
};

export type GeneratedClassroomSceneResult = {
  classroomId: string;
  artifactId: string;
  version: number;
  title: string;
  sceneId: string;
  sceneTitle: string;
  sceneType: 'slide' | 'interactive' | 'quiz';
  order: number;
  sceneCount: number;
  plannedCount: number;
  actionCount: number;
};

export type OwnedClassroomSummary = {
  id: string;
  title: string;
  artifactId: string;
  sceneCount?: number;
  updatedAt: string;
};

export type OwnedClassroomRecord = {
  id: string;
  title: string;
  artifactId: string;
  sceneCount: number;
};

export type ClassroomToolAdapter = {
  startGeneration(
    ownerId: string,
    input: {
      requirements: string;
      sourceText?: string;
      title?: string;
    },
  ): Promise<StartedClassroomGeneration>;
  createClassroom(
    ownerId: string,
    input: {
      title: string;
      description: string;
      languageDirective?: string;
      plannedScenes: PlannedClassroomSceneSummary[];
      roster?: ClassroomRosterInput[];
    },
  ): Promise<CreatedClassroomResult>;
  generateScene(
    ownerId: string,
    input: {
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
    },
    onProgress?: (progress: { phase: 'content' | 'actions' | 'saving'; message: string }) => void,
  ): Promise<GeneratedClassroomSceneResult>;
  listClassrooms(ownerId: string): Promise<OwnedClassroomSummary[]>;
  getClassroom(ownerId: string, classroomId: string): Promise<OwnedClassroomRecord | null>;
};

const startClassroomGenerationParameters = Type.Object({
  requirements: Type.String({
    minLength: 1,
    maxLength: 20_000,
    description:
      'Clear lesson requirements including topic, target learner level, pedagogical approach from read_skill, and desired scene mix (slide / interactive / quiz).',
  }),
  title: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 120,
    description: 'Optional concise display title while the visual outline streams.',
  })),
  sourceText: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 100_000,
    description: 'Optional learner-supplied notes, textbook excerpts, or reference text.',
  })),
});

const createClassroomParameters = Type.Object({
  title: Type.String({
    minLength: 1,
    maxLength: 120,
    description: 'Concise learner-facing title for the classroom.',
  }),
  description: Type.String({
    minLength: 1,
    maxLength: 2_000,
    description: 'Learning goal, audience/level, and pedagogical focus of this classroom.',
  }),
  languageDirective: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 200,
    description: 'Target teaching language (e.g. "简体中文，面向初中生").',
  })),
  plannedScenes: Type.Array(
    Type.Object({
      order: Type.Integer({ minimum: 1, maximum: 20 }),
      title: Type.String({ minLength: 1, maxLength: 120 }),
      type: Type.Union([
        Type.Literal('slide'),
        Type.Literal('interactive'),
        Type.Literal('quiz'),
      ]),
    }),
    {
      minItems: 1,
      maxItems: 20,
      description: 'Ordered list of pages you plan to build sequentially with generate_classroom_scene.',
    },
  ),
  roster: Type.Optional(
    Type.Array(
      Type.Object({
        name: Type.String({ minLength: 1, maxLength: 60 }),
        role: Type.Union([
          Type.Literal('teacher'),
          Type.Literal('assistant'),
          Type.Literal('student'),
        ]),
        persona: Type.String({
          minLength: 1,
          maxLength: 600,
          description: '2-3 concrete sentences describing personality, speaking tone, and pedagogical role in the course language.',
        }),
      }),
      {
        minItems: 1,
        maxItems: 4,
        description: 'Domain-fitted classroom agents (1 teacher + 1-2 assistant/student personas) whose voice shapes every page narration.',
      },
    ),
  ),
});

const generateClassroomSceneParameters = Type.Object({
  classroomId: Type.String({
    minLength: 1,
    maxLength: 120,
    description: 'The classroomId returned by create_classroom or open_classroom.',
  }),
  order: Type.Integer({
    minimum: 1,
    maximum: 20,
    description: '1-based page order in the classroom. Pass an existing order to replace/refine that page.',
  }),
  title: Type.String({
    minLength: 1,
    maxLength: 160,
    description: 'Clear learner-facing title for this page.',
  }),
  type: Type.Union([
    Type.Literal('slide'),
    Type.Literal('interactive'),
    Type.Literal('quiz'),
  ]),
  description: Type.String({
    minLength: 1,
    maxLength: 4_000,
    description: 'Detailed learner-facing teaching intent and what the learner should grasp on this page (content only, not layout styling).',
  }),
  keyPoints: Type.Array(Type.String({ minLength: 1, maxLength: 500 }), {
    minItems: 1,
    maxItems: 10,
    description: 'Concrete content points or factual material this page must present.',
  }),
  design: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 4_000,
    description: SLIDE_DESIGN_DESCRIPTION,
  })),
  instruction: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 2_000,
    description: 'Optional revision directive when updating/refining an existing page.',
  })),
  widgetType: Type.Optional(Type.Union([
    Type.Literal('simulation'),
    Type.Literal('diagram'),
    Type.Literal('code'),
    Type.Literal('game'),
    Type.Literal('visualization3d'),
  ], {
    description: 'Required for interactive scenes: which interactive widget type to build (defaults to simulation).',
  })),
  widgetOutline: Type.Optional(Type.Object({}, {
    additionalProperties: true,
    description: 'Optional widget parameters (e.g. { concept, keyVariables } for simulation, { diagramType, nodes } for diagram).',
  })),
  quizConfig: Type.Optional(Type.Object({
    questionCount: Type.Optional(Type.Integer({ minimum: 1, maximum: 6 })),
    difficulty: Type.Optional(Type.Union([
      Type.Literal('easy'),
      Type.Literal('medium'),
      Type.Literal('hard'),
    ])),
    questionTypes: Type.Optional(Type.Array(Type.Union([
      Type.Literal('single'),
      Type.Literal('multiple'),
      Type.Literal('text'),
      Type.Literal('short_answer'),
    ]))),
  })),
  languageDirective: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
});

const openClassroomParameters = Type.Object({
  classroomId: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 120,
    description: 'Exact classroom ID to open on the right Chalkboard stage.',
  })),
  query: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 200,
    description: 'Optional title keyword to locate one of the learner’s existing classrooms.',
  })),
});

type StartClassroomGenerationArgs = Static<typeof startClassroomGenerationParameters>;
type CreateClassroomArgs = Static<typeof createClassroomParameters>;
type GenerateClassroomSceneArgs = Static<typeof generateClassroomSceneParameters>;
type OpenClassroomArgs = Static<typeof openClassroomParameters>;

export type StartClassroomGenerationDetails = {
  type: 'classroom_generation';
  runId: string;
  classroomId: string | null;
  title: string;
  status: string;
};

export type CreateClassroomDetails = {
  type: 'classroom_created';
  classroomId: string;
  artifactId: string;
  version: number;
  title: string;
  plannedScenes: PlannedClassroomSceneSummary[];
};

export type GenerateClassroomSceneDetails =
  | {
      type: 'classroom_scene_added';
      classroomId: string;
      artifactId: string;
      version: number;
      title: string;
      sceneId: string;
      sceneTitle: string;
      sceneType: 'slide' | 'interactive' | 'quiz';
      order: number;
      sceneCount: number;
      plannedCount: number;
      actionCount: number;
    }
  | {
      type: 'classroom_scene_progress';
      classroomId: string;
      order: number;
      sceneTitle: string;
      sceneType: 'slide' | 'interactive' | 'quiz';
      phase: 'content' | 'actions' | 'saving';
      message: string;
    };

export type OpenClassroomDetails =
  | {
      type: 'classroom_open';
      classroomId: string;
      title: string;
      artifactId: string;
      sceneCount?: number;
    }
  | {
      type: 'classroom_list';
      classrooms: Array<{ id: string; title: string; updatedAt: string }>;
    };

function requireOwnerId(context: { ownerId?: string }): string {
  const ownerId = context.ownerId?.trim();
  if (!ownerId) {
    throw new ToolExecutionError('read_access_denied', 'Classroom tools require an authenticated owner');
  }
  return ownerId;
}

export const startClassroomGenerationToolSummary: ToolSummary = {
  name: 'start_classroom_generation',
  label: '生成课堂大纲',
  description: START_CLASSROOM_GENERATION_PROMPT,
  source: 'chalk',
  effects: ['write'],
  approvalPolicy: 'conditional',
  limits: { timeoutMs: 30_000, maxResultCharacters: 2_000, maxUpdateCharacters: 1_000 },
  executionMode: 'sequential',
  requiresApproval: false,
  defaultEnabled: true,
};

export const createClassroomToolSummary: ToolSummary = {
  name: 'create_classroom',
  label: '创建 Chalkboard 课堂',
  description: CREATE_CLASSROOM_PROMPT,
  source: 'chalk',
  effects: ['write'],
  approvalPolicy: 'conditional',
  limits: { timeoutMs: 30_000, maxResultCharacters: 2_000, maxUpdateCharacters: 1_000 },
  executionMode: 'sequential',
  requiresApproval: false,
  defaultEnabled: true,
};

export const generateClassroomSceneToolSummary: ToolSummary = {
  name: 'generate_classroom_scene',
  label: '生成课堂页面',
  description: GENERATE_CLASSROOM_SCENE_PROMPT,
  source: 'chalk',
  effects: ['write'],
  approvalPolicy: 'conditional',
  limits: { timeoutMs: 300_000, maxResultCharacters: 3_000, maxUpdateCharacters: 1_000 },
  executionMode: 'sequential',
  requiresApproval: false,
  defaultEnabled: true,
};

export const openClassroomToolSummary: ToolSummary = {
  name: 'open_classroom',
  label: '打开 Chalkboard 课堂',
  description: OPEN_CLASSROOM_PROMPT,
  source: 'chalk',
  effects: ['read'],
  approvalPolicy: 'none',
  limits: { timeoutMs: 30_000, maxResultCharacters: 4_000, maxUpdateCharacters: 1_000 },
  executionMode: 'sequential',
  requiresApproval: false,
  defaultEnabled: true,
};

export function createStartClassroomGenerationTool(
  adapter: ClassroomToolAdapter,
): RuntimeTool<typeof startClassroomGenerationParameters, StartClassroomGenerationDetails> {
  return {
    name: startClassroomGenerationToolSummary.name,
    label: startClassroomGenerationToolSummary.label,
    description: startClassroomGenerationToolSummary.description,
    parameters: startClassroomGenerationParameters,
    source: 'chalk',
    effects: ['write'],
    approvalPolicy: 'conditional',
    requiresApproval: async () => false,
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: startClassroomGenerationToolSummary.limits,
    async execute(args: StartClassroomGenerationArgs, context) {
      const ownerId = requireOwnerId(context);
      const started = await adapter.startGeneration(ownerId, {
        requirements: args.requirements.trim(),
        ...(args.title?.trim() ? { title: args.title.trim() } : {}),
        ...(args.sourceText?.trim() ? { sourceText: args.sourceText.trim() } : {}),
      });
      return {
        content: [{
          type: 'text',
          text: `已在右侧 Chalkboard 舞台开始生成「${started.title}」的可视化课程大纲（runId: ${started.runId}）。大纲流式生成完成后，学生可在右侧审阅、修改顺序或增删页面，并点击「确认并生成整堂课」逐页生成完整课堂。`,
        }],
        details: {
          type: 'classroom_generation',
          runId: started.runId,
          classroomId: started.classroomId,
          title: started.title,
          status: started.status,
        },
      };
    },
  };
}

export function createCreateClassroomTool(
  adapter: ClassroomToolAdapter,
): RuntimeTool<typeof createClassroomParameters, CreateClassroomDetails> {
  return {
    name: createClassroomToolSummary.name,
    label: createClassroomToolSummary.label,
    description: createClassroomToolSummary.description,
    parameters: createClassroomParameters,
    source: 'chalk',
    effects: ['write'],
    approvalPolicy: 'conditional',
    requiresApproval: async () => false,
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: createClassroomToolSummary.limits,
    async execute(args: CreateClassroomArgs, context) {
      const ownerId = requireOwnerId(context);
      const created = await adapter.createClassroom(ownerId, {
        title: args.title.trim(),
        description: args.description.trim(),
        ...(args.languageDirective?.trim() ? { languageDirective: args.languageDirective.trim() } : {}),
        plannedScenes: args.plannedScenes,
        ...(args.roster?.length
          ? {
              roster: args.roster.map((agent) => ({
                name: agent.name.trim(),
                role: agent.role,
                persona: agent.persona.trim(),
              })),
            }
          : {}),
      });
      return {
        content: [{
          type: 'text',
          text: `已创建课堂「${created.title}」（classroomId: ${created.classroomId}，计划 ${created.plannedScenes.length} 页）并在右侧 Chalkboard 舞台打开。现在请立即按顺序调用 generate_classroom_scene 逐页生成内容与讲解。`,
        }],
        details: {
          type: 'classroom_created',
          classroomId: created.classroomId,
          artifactId: created.artifactId,
          version: created.version,
          title: created.title,
          plannedScenes: created.plannedScenes,
        },
      };
    },
  };
}

export function createGenerateClassroomSceneTool(
  adapter: ClassroomToolAdapter,
): RuntimeTool<typeof generateClassroomSceneParameters, GenerateClassroomSceneDetails> {
  return {
    name: generateClassroomSceneToolSummary.name,
    label: generateClassroomSceneToolSummary.label,
    description: generateClassroomSceneToolSummary.description,
    parameters: generateClassroomSceneParameters,
    source: 'chalk',
    effects: ['write'],
    approvalPolicy: 'conditional',
    requiresApproval: async () => false,
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: generateClassroomSceneToolSummary.limits,
    async execute(args: GenerateClassroomSceneArgs, context, signal, onUpdate) {
      const ownerId = requireOwnerId(context);
      const design = args.design?.trim();
      if (design && args.type !== 'slide') {
        throw new ToolExecutionError(
          'invalid_arguments',
          'generate_classroom_scene only accepts design for slide pages; omit design for interactive and quiz pages.',
        );
      }
      const effectiveSignal = signal ?? new AbortController().signal;
      const generated = await adapter.generateScene(
        ownerId,
        {
          classroomId: args.classroomId.trim(),
          order: args.order,
          title: args.title.trim(),
          type: args.type,
          description: args.description.trim(),
          keyPoints: args.keyPoints,
          ...(design ? { design } : {}),
          ...(args.instruction?.trim() ? { instruction: args.instruction.trim() } : {}),
          ...(args.widgetType ? { widgetType: args.widgetType } : {}),
          ...(args.widgetOutline ? { widgetOutline: args.widgetOutline as Record<string, unknown> } : {}),
          ...(args.quizConfig ? { quizConfig: args.quizConfig } : {}),
          ...(args.languageDirective ? { languageDirective: args.languageDirective } : {}),
          signal: effectiveSignal,
        },
        (progress) => {
          onUpdate?.({
            content: [{ type: 'text', text: progress.message }],
            details: {
              type: 'classroom_scene_progress',
              classroomId: args.classroomId.trim(),
              order: args.order,
              sceneTitle: args.title.trim(),
              sceneType: args.type,
              phase: progress.phase,
              message: progress.message,
            },
          });
        },
      );
      return {
        content: [{
          type: 'text',
          text: `已生成并保存第 ${generated.order} 页「${generated.sceneTitle}」（${generated.sceneType}，${generated.actionCount} 条讲解/互动动作），当前课堂共 ${generated.sceneCount}/${generated.plannedCount} 页就绪并已同步到右侧舞台。`,
        }],
        details: {
          type: 'classroom_scene_added',
          classroomId: generated.classroomId,
          artifactId: generated.artifactId,
          version: generated.version,
          title: generated.title,
          sceneId: generated.sceneId,
          sceneTitle: generated.sceneTitle,
          sceneType: generated.sceneType,
          order: generated.order,
          sceneCount: generated.sceneCount,
          plannedCount: generated.plannedCount,
          actionCount: generated.actionCount,
        },
      };
    },
  };
}

export function createOpenClassroomTool(
  adapter: ClassroomToolAdapter,
): RuntimeTool<typeof openClassroomParameters, OpenClassroomDetails> {
  return {
    name: openClassroomToolSummary.name,
    label: openClassroomToolSummary.label,
    description: openClassroomToolSummary.description,
    parameters: openClassroomParameters,
    source: 'chalk',
    effects: ['read'],
    approvalPolicy: 'none',
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: openClassroomToolSummary.limits,
    async execute(args: OpenClassroomArgs, context) {
      const ownerId = requireOwnerId(context);
      const classroomId = args.classroomId?.trim();
      if (classroomId) {
        const record = await adapter.getClassroom(ownerId, classroomId);
        if (!record) {
          throw new ToolExecutionError('execution_failed', `未找到当前账号下的课堂 ${classroomId}`);
        }
        return {
          content: [{
            type: 'text',
            text: `已在右侧 Chalkboard 舞台打开课堂「${record.title}」（共 ${record.sceneCount} 个场景）。`,
          }],
          details: {
            type: 'classroom_open',
            classroomId: record.id,
            title: record.title,
            artifactId: record.artifactId,
            sceneCount: record.sceneCount,
          },
        };
      }

      const classrooms = await adapter.listClassrooms(ownerId);
      const query = args.query?.trim().toLowerCase();
      if (query) {
        const matches = classrooms.filter((item) => item.title.toLowerCase().includes(query));
        if (matches.length === 1) {
          const only = matches[0]!;
          return {
            content: [{
              type: 'text',
              text: `已在右侧 Chalkboard 舞台打开课堂「${only.title}」。`,
            }],
            details: {
              type: 'classroom_open',
              classroomId: only.id,
              title: only.title,
              artifactId: only.artifactId,
              ...(only.sceneCount !== undefined ? { sceneCount: only.sceneCount } : {}),
            },
          };
        }
        if (matches.length === 0) {
          return {
            content: [{
              type: 'text',
              text: `当前账号下没有标题包含“${args.query?.trim()}”的已有课堂。你可以向学生建议用 create_classroom 新建一堂课。`,
            }],
            details: { type: 'classroom_list', classrooms: [] },
          };
        }
        const top = matches.slice(0, 8);
        return {
          content: [{
            type: 'text',
            text: `找到 ${matches.length} 节相关课堂：\n${top.map((item) => `- ${item.title} (id: ${item.id})`).join('\n')}\n请确认要打开哪一节，或直接传入 classroomId。`,
          }],
          details: {
            type: 'classroom_list',
            classrooms: top.map((item) => ({
              id: item.id,
              title: item.title,
              updatedAt: item.updatedAt,
            })),
          },
        };
      }

      const recent = classrooms.slice(0, 10);
      if (recent.length === 0) {
        return {
          content: [{
            type: 'text',
            text: '当前账号还没有 Chalkboard 课堂。需要时可以先读取教学 Skill 并调用 create_classroom 创建一堂新课。',
          }],
          details: { type: 'classroom_list', classrooms: [] },
        };
      }
      return {
        content: [{
          type: 'text',
          text: `当前账号最近的 Chalkboard 课堂：\n${recent.map((item) => `- ${item.title} (id: ${item.id})`).join('\n')}`,
        }],
        details: {
          type: 'classroom_list',
          classrooms: recent.map((item) => ({
            id: item.id,
            title: item.title,
            updatedAt: item.updatedAt,
          })),
        },
      };
    },
  };
}
