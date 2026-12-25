import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Api,
  type Model,
} from '@earendil-works/pi-ai';
import { InMemoryTelemetryContext } from '@earendil-works/pi-telemetry';
import { describe, expect, it } from 'vitest';

import {
  runClassroomDiscussion,
  sanitizeVisibleSpeech,
  type ClassroomDiscussionModel,
  type DiscussionEngineEvent,
  type DiscussionParticipant,
} from '../../src/modules/classroom-discussions/services/classroom-discussion-engine';
import {
  DiscussionWhiteboardController,
} from '../../src/modules/classroom-discussions/services/classroom-discussion-tools';
import {
  assertDiscussionModelSupportsToolCalling,
  createPiClassroomDiscussionModel,
  isUnsupportedToolsProviderError,
} from '../../src/providers/llm/classroom-discussion-model';
import { PROMPT_IDS } from '../../src/prompts';

const participants: DiscussionParticipant[] = [
  { id: 'teacher', name: '林老师', role: 'teacher', persona: '耐心引导学生。' },
  { id: 'assistant', name: '小助教', role: 'assistant', persona: '用生活类比补充。' },
  { id: 'curious', name: '好奇同学', role: 'student', persona: '提出简短追问。' },
];

const sampleDocument = {
  stage: { id: 'stage-1', name: '一元一次方程' },
  scenes: [
    {
      id: 'scene-1',
      order: 1,
      type: 'slide',
      title: '等式像天平',
      content: {
        type: 'slide',
        canvas: {
          elements: [
            { id: 'el-title', type: 'text', content: '等式像天平' },
            { id: 'el-formula', type: 'latex', latex: 'x + 3 = 7' },
          ],
        },
      },
    },
  ],
};

function createFauxPiModel(responses: ReturnType<typeof fauxAssistantMessage>[]): ClassroomDiscussionModel {
  const faux = fauxProvider({ tokenSize: { min: 4, max: 8 } });
  faux.setResponses(responses);
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();

  return {
    async resolvePiLlm() {
      return {
        llm: { models, model, thinkingLevel: 'off' },
        providerId: model.provider,
        modelId: model.id,
      };
    },
  };
}

describe('classroom discussion Pi AgentRuntime engine', () => {
  it('orchestrates Director -> call_agent -> Child native whiteboard tools -> cue_user with suggestions and telemetry spans', async () => {
    const telemetry = new InMemoryTelemetryContext();
    const events: DiscussionEngineEvent[] = [];

    const model = createFauxPiModel([
      fauxAssistantMessage([
        fauxToolCall('call_agent', { agentId: 'teacher', instruction: '用天平解释并写公式' }),
      ], { stopReason: 'toolUse' }),
      fauxAssistantMessage([
        fauxToolCall('read_scene', { order: 1 }),
        fauxToolCall('wb_open', {}),
        fauxToolCall('wb_draw_latex', {
          elementId: 'eq-step-1',
          latex: 'x + 3 - 3 = 7 - 3',
          x: 120,
          y: 120,
        }),
      ], { stopReason: 'toolUse' }),
      fauxAssistantMessage('两边同时减去 3，天平依然平衡，所以 x = 4。你来试试 x + 5 = 9 吗？'),
      fauxAssistantMessage([
        fauxToolCall('cue_user', {
          prompt: '试试解 x + 5 = 9',
          suggestions: ['两边同时减 5，得 x = 4', '我还是不太懂移项为什么变号'],
        }),
      ], { stopReason: 'toolUse' }),
      fauxAssistantMessage(''),
    ]);

    const result = await runClassroomDiscussion({
      userId: 'student-1',
      participants,
      messages: [{ sender: 'student', content: '为什么移项要变号？' }],
      topic: '等式性质与移项',
      stateContext: 'Scene: 等式像天平',
      document: sampleDocument,
      sceneId: 'scene-1',
      model,
      telemetry,
      emit: async (event) => {
        events.push(event);
      },
    });

    expect(result.engine).toBe('pi');
    expect(result.directorPromptId).toBe(PROMPT_IDS.CLASSROOM_DISCUSSION_PI_DIRECTOR);
    expect(result.participantPromptId).toBe(PROMPT_IDS.CLASSROOM_DISCUSSION_PI_PARTICIPANT);
    expect(result.outcome).toBe('awaiting_student');
    expect(result.turnCount).toBe(1);
    expect(result.suggestions).toEqual(['两边同时减 5，得 x = 4', '我还是不太懂移项为什么变号']);
    expect(result.liveChalkboard.open).toBe(true);
    expect(result.liveChalkboard.elements).toEqual([
      expect.objectContaining({ type: 'wb_draw_latex', elementId: 'eq-step-1', latex: 'x + 3 - 3 = 7 - 3' }),
    ]);

    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['agent_started', 'action', 'text_delta', 'agent_finished', 'awaiting_student']),
    );
    const awaiting = events.find((e) => e.type === 'awaiting_student');
    expect(awaiting).toMatchObject({
      type: 'awaiting_student',
      fromAgentId: 'teacher',
      suggestions: ['两边同时减 5，得 x = 4', '我还是不太懂移项为什么变号'],
    });

    const { traces } = await telemetry.findTraces();
    const spanNames = traces.flatMap((trace) => trace.spans.map((span) => span.name));
    expect(spanNames).toEqual(
      expect.arrayContaining([
        'chalk.agent.run',
        'chalk.agent.subagent',
        'chalk.agent.tool_call',
        'chalk.agent.model_call',
      ]),
    );
  });

  it('supports spotlight when Live Chalkboard is closed and skips gracefully when board is open', async () => {
    const events: DiscussionEngineEvent[] = [];
    const model = createFauxPiModel([
      fauxAssistantMessage([fauxToolCall('call_agent', { agentId: 'teacher' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([
        fauxToolCall('spotlight', { elementId: 'el-formula' }),
        fauxToolCall('wb_open', {}),
        fauxToolCall('spotlight', { elementId: 'el-title' }),
      ], { stopReason: 'toolUse' }),
      fauxAssistantMessage('看幻灯片上的等式，我们再到黑板上推一步。'),
      fauxAssistantMessage([fauxToolCall('close_discussion', { reason: 'done' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage(''),
    ]);

    const result = await runClassroomDiscussion({
      userId: 'student-1',
      participants,
      messages: [{ sender: 'student', content: '公式在哪里？' }],
      topic: '等式性质',
      stateContext: 'Scene: 等式像天平',
      document: sampleDocument,
      sceneId: 'scene-1',
      model,
      emit: async (event) => {
        events.push(event);
      },
    });

    const actions = events
      .filter((e): e is Extract<DiscussionEngineEvent, { type: 'action' }> => e.type === 'action')
      .map((e) => e.action);
    expect(actions).toEqual([
      expect.objectContaining({ type: 'spotlight', elementId: 'el-formula' }),
      expect.objectContaining({ type: 'wb_open' }),
    ]);
    expect(result.outcome).toBe('completed');
  });

  it('enforces MAX_AGENT_TURNS = 3 cap even when Director keeps calling agents', async () => {
    const spokenBy: string[] = [];
    const model = createFauxPiModel([
      fauxAssistantMessage([fauxToolCall('call_agent', { agentId: 'teacher' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('老师先讲一步。'),
      fauxAssistantMessage([fauxToolCall('call_agent', { agentId: 'assistant' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('助教补一个例子。'),
      fauxAssistantMessage([fauxToolCall('call_agent', { agentId: 'curious' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('好奇同学追问一句。'),
      fauxAssistantMessage([fauxToolCall('call_agent', { agentId: 'teacher' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('cue_user', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage(''),
    ]);

    const result = await runClassroomDiscussion({
      userId: 'student-1',
      participants,
      messages: [{ sender: 'student', content: '大家展开说说' }],
      topic: '多轮预算上限',
      stateContext: 'Scene: 等式像天平',
      model,
      emit: async (event) => {
        if (event.type === 'agent_started') spokenBy.push(event.agent.id);
      },
    });

    expect(spokenBy).toEqual(['teacher', 'assistant', 'curious']);
    expect(result.turnCount).toBe(3);
    expect(result.outcome).toBe('awaiting_student');
  });

  it('short-circuits pure student acknowledgments with zero model calls', async () => {
    let resolvedCalls = 0;
    const model: ClassroomDiscussionModel = {
      async resolvePiLlm() {
        resolvedCalls += 1;
        throw new Error('Should not resolve or invoke LLM on pure acknowledgment');
      },
    };

    const result = await runClassroomDiscussion({
      userId: 'student-1',
      participants,
      messages: [
        { sender: 'agent', agentId: 'teacher', agentName: '林老师', content: '等式两边同时减 3。' },
        { sender: 'student', content: '明白了，谢谢老师！' },
      ],
      topic: '等式性质',
      stateContext: 'Scene: 等式像天平',
      model,
      emit: async () => undefined,
    });

    expect(resolvedCalls).toBe(0);
    expect(result.turnCount).toBe(0);
    expect(result.outcome).toBe('completed');
  });

  it('uses authored triggerAgentId on first non-student round and fails closed to teacher for unknown IDs', async () => {
    const validSpoken: string[] = [];
    const validModel = createFauxPiModel([
      fauxAssistantMessage('小助教先来举个生活中的例子！'),
      fauxAssistantMessage([fauxToolCall('close_discussion', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage(''),
    ]);

    await runClassroomDiscussion({
      userId: 'student-1',
      participants,
      messages: [],
      topic: '开场讨论',
      triggerAgentId: 'assistant',
      stateContext: 'Scene: 等式像天平',
      model: validModel,
      emit: async (event) => {
        if (event.type === 'agent_started') validSpoken.push(event.agent.id);
      },
    });
    expect(validSpoken).toEqual(['assistant']);

    const fallbackSpoken: string[] = [];
    const fallbackModel = createFauxPiModel([
      fauxAssistantMessage('林老师来兜底开场。'),
      fauxAssistantMessage([fauxToolCall('close_discussion', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage(''),
    ]);
    await runClassroomDiscussion({
      userId: 'student-1',
      participants,
      messages: [],
      topic: '非法角色兜底',
      triggerAgentId: 'untrusted-role',
      stateContext: 'Scene: 等式像天平',
      model: fallbackModel,
      emit: async (event) => {
        if (event.type === 'agent_started') fallbackSpoken.push(event.agent.id);
      },
    });
    expect(fallbackSpoken).toEqual(['teacher']);
  });

  it('recovers spoken explanation when a participant draws on the board without emitting visible text and strips markdown from live speech', async () => {
    const events: DiscussionEngineEvent[] = [];
    const model = createFauxPiModel([
      fauxAssistantMessage([fauxToolCall('call_agent', { agentId: 'teacher', instruction: '画图说明' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage([
        fauxToolCall('wb_open', {}),
        fauxToolCall('wb_draw_text', { elementId: 'lbl-1', content: '核心步骤', x: 80, y: 80 }),
      ], { stopReason: 'toolUse' }),
      // Model stops after tool execution without emitting speech text
      fauxAssistantMessage(''),
      // Speech-only recovery turn returns markdown-formatted text that must be sanitized
      fauxAssistantMessage('**关键步骤**已经标在黑板上了，先看`第一行`。'),
      fauxAssistantMessage([fauxToolCall('cue_user', { prompt: '看明白这一步了吗？' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(''),
    ]);

    const result = await runClassroomDiscussion({
      userId: 'student-1',
      participants,
      messages: [{ sender: 'student', content: '给我画个示意图' }],
      topic: '示意图讲解',
      stateContext: 'Scene: 等式像天平',
      document: sampleDocument,
      sceneId: 'scene-1',
      model,
      emit: async (event) => {
        events.push(event);
      },
    });

    expect(result.turnCount).toBe(1);
    expect(result.responses[0]?.contentPreview).toBe('关键步骤已经标在黑板上了，先看第一行。');
    expect(result.responses[0]?.actionCount).toBe(2);
    expect(sanitizeVisibleSpeech('### 标题\n**重点**与`代码`')).toBe('标题\n重点与代码');
    expect(events.some((e) => e.type === 'agent_finished' && e.content === '关键步骤已经标在黑板上了，先看第一行。')).toBe(true);
  });

  it('attaches transient interactive state and element reference evidence directly into Director and Child turns', async () => {
    const seenContexts: string[] = [];
    const faux = fauxProvider({ tokenSize: { min: 4, max: 8 } });
    faux.setResponses([
      (ctx) => {
        seenContexts.push(JSON.stringify(ctx.messages));
        return fauxAssistantMessage(
          [fauxToolCall('call_agent', { agentId: 'teacher', instruction: '回应学生当前选择' })],
          { stopReason: 'toolUse' },
        );
      },
      (ctx) => {
        seenContexts.push(JSON.stringify(ctx.messages));
        return fauxAssistantMessage('你刚才选择了第一折的「维持海禁」，国库保留了下来。');
      },
      fauxAssistantMessage([fauxToolCall('close_discussion', { reason: 'user_done' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(''),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const model = faux.getModel();

    const result = await runClassroomDiscussion({
      userId: 'student-1',
      participants,
      messages: [{ sender: 'student', content: '我刚才选择的什么？' }],
      topic: '三次抉择',
      stateContext: 'Scene: 三次抉择',
      transientEvidence:
        '<interactive_state_observation source="untrusted_browser_reported_snapshot">\n{"summary":"第1折已选维持海禁"}\n</interactive_state_observation>',
      document: sampleDocument,
      sceneId: 'scene-1',
      model: {
        async resolvePiLlm() {
          return {
            llm: { models, model, thinkingLevel: 'off' },
            providerId: model.provider,
            modelId: model.id,
          };
        },
      },
      emit: async () => undefined,
    });

    expect(result.turnCount).toBe(1);
    expect(seenContexts[0]).toContain('第1折已选维持海禁');
    expect(seenContexts[1]).toContain('第1折已选维持海禁');
  });
});

describe('DiscussionWhiteboardController strict validation and optimistic locking', () => {
  it('enforces expectedVersion optimistic concurrency (STALE_STATE)', () => {
    const controller = new DiscussionWhiteboardController();
    const first = controller.apply('wb_open', {}, { expectedVersion: 0 });
    expect(first.ok).toBe(true);
    expect(controller.version).toBe(1);

    const stale = controller.apply(
      'wb_draw_text',
      { content: '标题', x: 80, y: 80 },
      { expectedVersion: 0 },
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.code).toBe('STALE_STATE');
      expect(stale.message).toContain('STALE_STATE');
      expect(stale.message).toContain('[Board version: 1]');
    }
    expect(controller.version).toBe(1);
  });

  it('rejects zero-length lines, invalid scatter series, and undersized/out-of-bounds tables', () => {
    const controller = new DiscussionWhiteboardController();

    const zeroLine = controller.apply('wb_draw_line', {
      startX: 100,
      startY: 100,
      endX: 100.2,
      endY: 100.2,
    });
    expect(zeroLine).toMatchObject({ ok: false, code: 'ZERO_LENGTH_LINE' });

    const badScatter = controller.apply('wb_draw_chart', {
      chartType: 'scatter',
      x: 50,
      y: 50,
      width: 400,
      height: 250,
      data: { labels: [], legends: ['点'], series: [[1, 2, 3], [4, 5]] },
    });
    expect(badScatter).toMatchObject({ ok: false, code: 'INVALID_CHART_SERIES' });

    const goodScatter = controller.apply('wb_draw_chart', {
      chartType: 'scatter',
      x: 50,
      y: 50,
      width: 400,
      height: 250,
      data: { labels: [], legends: ['X', 'Y'], series: [[1, 2, 3], [4, 5, 6]] },
    });
    expect(goodScatter.ok).toBe(true);

    const tinyTable = controller.apply('wb_draw_table', {
      x: 50,
      y: 50,
      width: 80,
      height: 40,
      data: [
        ['A', 'B', 'C'],
        ['1', '2', '3'],
        ['4', '5', '6'],
      ],
    });
    expect(tinyTable).toMatchObject({ ok: false, code: 'INVALID_TABLE_BOUNDS' });

    const overflowTable = controller.apply('wb_draw_table', {
      x: 800,
      y: 50,
      width: 300,
      height: 120,
      data: [
        ['A', 'B'],
        ['1', '2'],
      ],
    });
    expect(overflowTable).toMatchObject({ ok: false, code: 'INVALID_TABLE_BOUNDS' });
  });
});

describe('classroom discussion model tool-calling capability pre-check', () => {
  const baseModel = {
    id: 'deepseek-chat',
    name: 'DeepSeek Chat',
    api: 'openai-completions',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 8_192,
  } as unknown as Model<Api>;

  it('accepts standard chat models supporting native tool calling', () => {
    expect(() => assertDiscussionModelSupportsToolCalling(baseModel)).not.toThrow();
  });

  it('rejects known non-tool models and non-chat model types with HTTP 400 CLASSROOM_DISCUSSION_MODEL_TOOLS_UNSUPPORTED', () => {
    const o1Mini = { ...baseModel, id: 'o1-mini', provider: 'openai' } as unknown as Model<Api>;
    expect(() => assertDiscussionModelSupportsToolCalling(o1Mini)).toThrowError(
      expect.objectContaining({
        statusCode: 400,
        code: 'CLASSROOM_DISCUSSION_MODEL_TOOLS_UNSUPPORTED',
      }),
    );

    const explicitNoTools = { ...baseModel, supportsTools: false } as unknown as Model<Api>;
    expect(() => assertDiscussionModelSupportsToolCalling(explicitNoTools)).toThrowError(
      expect.objectContaining({
        statusCode: 400,
        code: 'CLASSROOM_DISCUSSION_MODEL_TOOLS_UNSUPPORTED',
      }),
    );

    const nonChatType = { ...baseModel, type: 'image' } as unknown as Model<Api>;
    expect(() => assertDiscussionModelSupportsToolCalling(nonChatType)).toThrowError(
      expect.objectContaining({
        statusCode: 400,
        code: 'CLASSROOM_DISCUSSION_MODEL_TOOLS_UNSUPPORTED',
      }),
    );
  });

  it('pre-checks inside createPiClassroomDiscussionModel.resolvePiLlm before opening a round', async () => {
    const discussionModel = createPiClassroomDiscussionModel(async () => ({
      catalog: {
        resolveSelection: async () => ({
          models: createModels(),
          model: { ...baseModel, id: 'o1-preview', provider: 'openai' } as unknown as Model<Api>,
          thinkingLevel: 'off' as const,
        }),
      } as never,
      model: { providerId: 'openai', modelId: 'o1-preview', thinkingLevel: 'off' },
    }));

    await expect(discussionModel.resolvePiLlm!('student-1')).rejects.toMatchObject({
      statusCode: 400,
      code: 'CLASSROOM_DISCUSSION_MODEL_TOOLS_UNSUPPORTED',
    });
  });

  it('recognizes upstream provider unsupported-tool errors', () => {
    expect(isUnsupportedToolsProviderError(new Error('This model does not support function calling'))).toBe(true);
    expect(isUnsupportedToolsProviderError(new Error('tools is not supported by this model'))).toBe(true);
    expect(isUnsupportedToolsProviderError(new Error('Temporary network timeout'))).toBe(false);
  });
});
