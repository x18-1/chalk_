import { randomUUID } from 'node:crypto';
import { Type } from 'typebox';
import {
  applyLiveChalkboardCommand,
  describeChalkboardState,
  emptyChalkboardState,
  type Action,
  type LiveChalkboardPresentationState,
} from '@chalk/chalkboard';
import { ToolExecutionError, type RuntimeTool } from '@chalk/agent-harness';

const DEFAULT_TOOL_LIMITS = {
  timeoutMs: 15_000,
  maxResultCharacters: 6_000,
  maxUpdateCharacters: 1_000,
} as const;

const MAX_WHITEBOARD_ACTIONS_PER_TURN = 8;
const CANVAS_WIDTH = 1000;
const CANVAS_HEIGHT = 562.5;
const MIN_TABLE_ROW_HEIGHT = 24;
const MIN_TABLE_COL_WIDTH = 44;

export type WhiteboardMutationResult =
  | { ok: true; action: Action; version: number; state: LiveChalkboardPresentationState }
  | {
      ok: false;
      code:
        | 'STALE_STATE'
        | 'ACTION_LIMIT_EXCEEDED'
        | 'ZERO_LENGTH_LINE'
        | 'INVALID_CHART_SERIES'
        | 'INVALID_TABLE_BOUNDS'
        | 'INVALID_COMMAND';
      message: string;
      version: number;
    };

/**
 * Stateful, version-locked Live Chalkboard controller shared across a discussion round.
 * Enforces optimistic concurrency (`expectedVersion`), per-turn action caps,
 * geometry/chart/table validation, and canonical DSL projection.
 */
export class DiscussionWhiteboardController {
  private _state: LiveChalkboardPresentationState;
  private _version = 0;
  private _turnActionCount = 0;

  constructor(initialState?: LiveChalkboardPresentationState) {
    this._state = initialState ?? emptyChalkboardState();
  }

  get state(): LiveChalkboardPresentationState {
    return this._state;
  }

  get version(): number {
    return this._version;
  }

  beginParticipantTurn() {
    this._turnActionCount = 0;
  }

  describe(): string {
    return `[Board version: ${this._version}]\n${describeChalkboardState(this._state)}`;
  }

  apply(
    actionName: string,
    rawParams: Record<string, unknown>,
    options: { actionId?: string; expectedVersion?: number } = {},
  ): WhiteboardMutationResult {
    if (
      typeof options.expectedVersion === 'number' &&
      Number.isInteger(options.expectedVersion) &&
      options.expectedVersion !== this._version
    ) {
      return {
        ok: false,
        code: 'STALE_STATE',
        version: this._version,
        message:
          `STALE_STATE: expected board version ${options.expectedVersion}, but current version is ${this._version}. ` +
          `Inspect the latest board state below before retrying:\n${this.describe()}`,
      };
    }

    if (this._turnActionCount >= MAX_WHITEBOARD_ACTIONS_PER_TURN) {
      return {
        ok: false,
        code: 'ACTION_LIMIT_EXCEEDED',
        version: this._version,
        message: `At most ${MAX_WHITEBOARD_ACTIONS_PER_TURN} Live Chalkboard actions are allowed in a single speaking turn.`,
      };
    }

    const preCheck = validateWhiteboardGeometry(actionName, rawParams);
    if (preCheck) {
      return {
        ok: false,
        code: preCheck.code,
        version: this._version,
        message: preCheck.message,
      };
    }

    const { expectedVersion: _ignored, ...cleanParams } = rawParams;
    void _ignored;
    const actionId = options.actionId?.trim() || `wb-${randomUUID()}`;
    const applied = applyLiveChalkboardCommand(this._state, {
      ...cleanParams,
      id: actionId,
      type: actionName,
    });
    if (!applied.ok) {
      const hint =
        applied.reason === 'element_id_conflict'
          ? 'An element with that elementId already exists on the board. Choose a unique elementId or delete the old one first.'
          : applied.reason === 'element_not_found'
            ? 'No element with that elementId exists on the board. Call wb_read to inspect active IDs.'
            : applied.reason === 'code_element_not_found'
              ? 'No code element with that elementId exists on the board.'
              : applied.reason === 'code_line_not_found'
                ? 'One or more target lineIds were not found on that code element. Call wb_read to see valid lineIds.'
                : `Invalid parameters for ${actionName}: keep x+width <= ${CANVAS_WIDTH}, y+height <= ${CANVAS_HEIGHT}, and check required fields.`;
      return {
        ok: false,
        code: 'INVALID_COMMAND',
        version: this._version,
        message: `${applied.reason}: ${hint}`,
      };
    }

    this._state = applied.state;
    this._version += 1;
    this._turnActionCount += 1;
    return {
      ok: true,
      action: applied.action,
      version: this._version,
      state: this._state,
    };
  }
}

function validateWhiteboardGeometry(
  actionName: string,
  params: Record<string, unknown>,
): { code: 'ZERO_LENGTH_LINE' | 'INVALID_CHART_SERIES' | 'INVALID_TABLE_BOUNDS'; message: string } | null {
  if (actionName === 'wb_draw_line') {
    const sx = Number(params.startX);
    const sy = Number(params.startY);
    const ex = Number(params.endX);
    const ey = Number(params.endY);
    if (Number.isFinite(sx) && Number.isFinite(sy) && Number.isFinite(ex) && Number.isFinite(ey)) {
      if (Math.hypot(ex - sx, ey - sy) < 1) {
        return {
          code: 'ZERO_LENGTH_LINE',
          message:
            'wb_draw_line rejected: start and end points collapse to a zero-length line. Choose distinct (startX, startY) and (endX, endY) at least 1 unit apart.',
        };
      }
    }
  }

  if (actionName === 'wb_draw_chart') {
    const chartType = params.chartType;
    const data = params.data as { labels?: unknown; series?: unknown } | undefined;
    const series = Array.isArray(data?.series) ? data.series : [];
    const labels = Array.isArray(data?.labels) ? data.labels : [];
    if (series.length === 0 || series.some((row) => !Array.isArray(row) || row.length === 0)) {
      return {
        code: 'INVALID_CHART_SERIES',
        message: 'wb_draw_chart rejected: data.series must contain at least one non-empty numeric array.',
      };
    }
    if (chartType === 'scatter') {
      if (
        series.length !== 2 ||
        !Array.isArray(series[0]) ||
        !Array.isArray(series[1]) ||
        series[0].length !== series[1].length
      ) {
        return {
          code: 'INVALID_CHART_SERIES',
          message:
            'wb_draw_chart(scatter) rejected: provide exactly two equal-length numeric arrays in data.series (series[0] for X coordinates, series[1] for Y coordinates).',
        };
      }
    } else if (labels.length > 0 && series.some((row) => Array.isArray(row) && row.length !== labels.length)) {
      return {
        code: 'INVALID_CHART_SERIES',
        message:
          `wb_draw_chart(${String(chartType)}) rejected: each series length must match data.labels length (${labels.length}).`,
      };
    }
  }

  if (actionName === 'wb_draw_table') {
    const x = Number(params.x);
    const y = Number(params.y);
    const width = Number(params.width);
    const height = Number(params.height);
    const data = Array.isArray(params.data) ? params.data : [];
    const rowCount = data.length;
    const colCount = Array.isArray(data[0]) ? data[0].length : 0;
    if (rowCount === 0 || colCount === 0 || data.some((row) => !Array.isArray(row) || row.length !== colCount)) {
      return {
        code: 'INVALID_TABLE_BOUNDS',
        message: 'wb_draw_table rejected: data must be a non-empty rectangular string[][] matrix.',
      };
    }
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      x < 0 ||
      y < 0 ||
      x + width > CANVAS_WIDTH ||
      y + height > CANVAS_HEIGHT
    ) {
      return {
        code: 'INVALID_TABLE_BOUNDS',
        message: `wb_draw_table rejected: table rectangle must fit within 0..${CANVAS_WIDTH} × 0..${CANVAS_HEIGHT}.`,
      };
    }
    const minHeight = rowCount * MIN_TABLE_ROW_HEIGHT;
    const minWidth = colCount * MIN_TABLE_COL_WIDTH;
    if (height < minHeight || width < minWidth) {
      return {
        code: 'INVALID_TABLE_BOUNDS',
        message:
          `wb_draw_table rejected: ${rowCount}×${colCount} table needs at least width >= ${minWidth} and height >= ${minHeight} (got ${width}×${height}).`,
      };
    }
  }

  return null;
}

const optionalExpectedVersion = Type.Optional(
  Type.Integer({
    minimum: 0,
    description: 'Optional optimistic concurrency lock; supply the latest board version from wb_read.',
  }),
);

const optionalElementId = Type.Optional(
  Type.String({ minLength: 1, maxLength: 120, description: 'Unique stable element identifier.' }),
);

export function createDiscussionWhiteboardTools(
  controller: DiscussionWhiteboardController,
  onAction: (action: Action) => Promise<void>,
): RuntimeTool[] {
  const makeMutator = <TSchema extends ReturnType<typeof Type.Object>>(
    name: string,
    label: string,
    description: string,
    parameters: TSchema,
  ): RuntimeTool => ({
    name,
    label,
    description,
    parameters,
    source: 'chalk',
    effects: ['write'],
    approvalPolicy: 'conditional',
    requiresApproval: () => false,
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: DEFAULT_TOOL_LIMITS,
    async execute(args: unknown) {
      const record = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
      const expectedVersion =
        typeof record.expectedVersion === 'number' ? record.expectedVersion : undefined;
      const result = controller.apply(name, record, { expectedVersion });
      if (!result.ok) {
        throw new ToolExecutionError('invalid_arguments', result.message);
      }
      await onAction(result.action);
      return {
        content: [
          {
            type: 'text',
            text: `Applied ${name} (board version ${result.version}).`,
          },
        ],
        details: { type: 'whiteboard_action', action: result.action, version: result.version },
      };
    },
  });

  const wbRead: RuntimeTool = {
    name: 'wb_read',
    label: '查看实时黑板',
    description: 'Read the current Live Chalkboard visibility, optimistic version number, and all active elements with their bounding boxes.',
    parameters: Type.Object({}),
    source: 'chalk',
    effects: ['read'],
    approvalPolicy: 'none',
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: DEFAULT_TOOL_LIMITS,
    async execute() {
      return {
        content: [{ type: 'text', text: controller.describe() }],
        details: { type: 'whiteboard_read', version: controller.version, open: controller.state.open },
      };
    },
  };

  return [
    wbRead,
    makeMutator(
      'wb_open',
      '打开实时黑板',
      'Open the Live Chalkboard overlay for drawing.',
      Type.Object({ expectedVersion: optionalExpectedVersion }),
    ),
    makeMutator(
      'wb_close',
      '关闭实时黑板',
      'Close the Live Chalkboard overlay to return focus to the slide.',
      Type.Object({ expectedVersion: optionalExpectedVersion }),
    ),
    makeMutator(
      'wb_clear',
      '清空实时黑板',
      'Clear all elements on the Live Chalkboard.',
      Type.Object({ expectedVersion: optionalExpectedVersion }),
    ),
    makeMutator(
      'wb_delete',
      '删除黑板元素',
      'Delete an existing element by its elementId.',
      Type.Object({
        elementId: Type.String({ minLength: 1, maxLength: 120 }),
        expectedVersion: optionalExpectedVersion,
      }),
    ),
    makeMutator(
      'wb_draw_text',
      '黑板写字',
      'Draw a plain-text label on the 1000×562.5 Live Chalkboard canvas.',
      Type.Object({
        content: Type.String({ minLength: 1, maxLength: 4000 }),
        x: Type.Number({ minimum: 0, maximum: 1000 }),
        y: Type.Number({ minimum: 0, maximum: 562.5 }),
        width: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 1000 })),
        height: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 562.5 })),
        fontSize: Type.Optional(Type.Number({ minimum: 10, maximum: 96 })),
        color: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
        elementId: optionalElementId,
        expectedVersion: optionalExpectedVersion,
      }),
    ),
    makeMutator(
      'wb_draw_latex',
      '黑板写公式',
      'Render a KaTeX mathematical expression on the Live Chalkboard.',
      Type.Object({
        latex: Type.String({ minLength: 1, maxLength: 4000 }),
        x: Type.Number({ minimum: 0, maximum: 1000 }),
        y: Type.Number({ minimum: 0, maximum: 562.5 }),
        width: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 1000 })),
        height: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 562.5 })),
        color: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
        elementId: optionalElementId,
        expectedVersion: optionalExpectedVersion,
      }),
    ),
    makeMutator(
      'wb_draw_shape',
      '黑板画图形',
      'Draw a rectangle, circle, or triangle on the Live Chalkboard.',
      Type.Object({
        shape: Type.Union([
          Type.Literal('rectangle'),
          Type.Literal('circle'),
          Type.Literal('triangle'),
        ]),
        x: Type.Number({ minimum: 0, maximum: 1000 }),
        y: Type.Number({ minimum: 0, maximum: 562.5 }),
        width: Type.Number({ exclusiveMinimum: 0, maximum: 1000 }),
        height: Type.Number({ exclusiveMinimum: 0, maximum: 562.5 }),
        fillColor: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
        elementId: optionalElementId,
        expectedVersion: optionalExpectedVersion,
      }),
    ),
    makeMutator(
      'wb_draw_line',
      '黑板画线',
      'Draw a non-zero-length solid or dashed line/arrow on the Live Chalkboard.',
      Type.Object({
        startX: Type.Number({ minimum: 0, maximum: 1000 }),
        startY: Type.Number({ minimum: 0, maximum: 562.5 }),
        endX: Type.Number({ minimum: 0, maximum: 1000 }),
        endY: Type.Number({ minimum: 0, maximum: 562.5 }),
        color: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
        width: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 20 })),
        style: Type.Optional(Type.Union([Type.Literal('solid'), Type.Literal('dashed')])),
        points: Type.Optional(
          Type.Array(Type.Union([Type.Literal(''), Type.Literal('arrow')]), {
            minItems: 2,
            maxItems: 2,
          }),
        ),
        elementId: optionalElementId,
        expectedVersion: optionalExpectedVersion,
      }),
    ),
    makeMutator(
      'wb_draw_chart',
      '黑板画图表',
      'Draw a chart on the Live Chalkboard. For scatter charts, series must have exactly 2 equal-length arrays (X and Y).',
      Type.Object({
        chartType: Type.Union([
          Type.Literal('bar'),
          Type.Literal('column'),
          Type.Literal('line'),
          Type.Literal('pie'),
          Type.Literal('ring'),
          Type.Literal('area'),
          Type.Literal('radar'),
          Type.Literal('scatter'),
        ]),
        x: Type.Number({ minimum: 0, maximum: 1000 }),
        y: Type.Number({ minimum: 0, maximum: 562.5 }),
        width: Type.Number({ exclusiveMinimum: 0, maximum: 1000 }),
        height: Type.Number({ exclusiveMinimum: 0, maximum: 562.5 }),
        data: Type.Object({
          labels: Type.Array(Type.String({ maxLength: 120 }), { maxItems: 30 }),
          legends: Type.Array(Type.String({ maxLength: 120 }), { maxItems: 12 }),
          series: Type.Array(Type.Array(Type.Number(), { maxItems: 30 }), { maxItems: 12 }),
        }),
        themeColors: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 40 }), { maxItems: 12 })),
        elementId: optionalElementId,
        expectedVersion: optionalExpectedVersion,
      }),
    ),
    makeMutator(
      'wb_draw_table',
      '黑板画表格',
      'Draw a rectangular string[][] table that fits cleanly within the Live Chalkboard canvas.',
      Type.Object({
        x: Type.Number({ minimum: 0, maximum: 1000 }),
        y: Type.Number({ minimum: 0, maximum: 562.5 }),
        width: Type.Number({ exclusiveMinimum: 0, maximum: 1000 }),
        height: Type.Number({ exclusiveMinimum: 0, maximum: 562.5 }),
        data: Type.Array(Type.Array(Type.String({ maxLength: 500 }), { maxItems: 20 }), {
          minItems: 1,
          maxItems: 30,
        }),
        elementId: optionalElementId,
        expectedVersion: optionalExpectedVersion,
      }),
    ),
    makeMutator(
      'wb_draw_code',
      '黑板写代码',
      'Draw a syntax-highlighted code block on the Live Chalkboard.',
      Type.Object({
        language: Type.String({ minLength: 1, maxLength: 40 }),
        code: Type.String({ maxLength: 12_000 }),
        x: Type.Number({ minimum: 0, maximum: 1000 }),
        y: Type.Number({ minimum: 0, maximum: 562.5 }),
        width: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 1000 })),
        height: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 562.5 })),
        fileName: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
        lineIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { maxItems: 500 })),
        elementId: optionalElementId,
        expectedVersion: optionalExpectedVersion,
      }),
    ),
    makeMutator(
      'wb_edit_code',
      '编辑黑板代码',
      'Edit lines on an existing wb_draw_code element using its verified elementId and lineIds.',
      Type.Object({
        elementId: Type.String({ minLength: 1, maxLength: 120 }),
        operation: Type.Union([
          Type.Literal('insert_after'),
          Type.Literal('insert_before'),
          Type.Literal('delete_lines'),
          Type.Literal('replace_lines'),
        ]),
        lineId: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
        lineIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { minItems: 1, maxItems: 100 })),
        newLineIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { maxItems: 100 })),
        content: Type.Optional(Type.String({ maxLength: 12_000 })),
        expectedVersion: optionalExpectedVersion,
      }),
    ),
  ];
}

export type DiscussionSceneSummary = {
  id: string;
  order: number;
  type: string;
  title: string;
  content: unknown;
  elementIds: string[];
};

export function extractScenesFromDocument(document: unknown): DiscussionSceneSummary[] {
  if (!document || typeof document !== 'object' || !('scenes' in document) || !Array.isArray(document.scenes)) {
    return [];
  }
  return document.scenes.flatMap((raw, idx): DiscussionSceneSummary[] => {
    if (!raw || typeof raw !== 'object') return [];
    const scene = raw as Record<string, unknown>;
    const id = typeof scene.id === 'string' && scene.id ? scene.id : `scene_${idx + 1}`;
    const order = typeof scene.order === 'number' && Number.isFinite(scene.order) ? scene.order : idx + 1;
    const type = typeof scene.type === 'string' ? scene.type : 'slide';
    const title = typeof scene.title === 'string' ? scene.title : id;
    const content = scene.content ?? null;
    const elements =
      content &&
      typeof content === 'object' &&
      'canvas' in content &&
      content.canvas &&
      typeof content.canvas === 'object' &&
      'elements' in content.canvas &&
      Array.isArray((content.canvas as { elements?: unknown[] }).elements)
        ? ((content.canvas as { elements: Array<{ id?: unknown }> }).elements)
        : [];
    const elementIds = elements
      .map((el) => (typeof el?.id === 'string' ? el.id : ''))
      .filter(Boolean);
    return [{ id, order, type, title, content, elementIds }];
  });
}

function stripHtmlCompact(value: unknown, limit = 260): string {
  if (typeof value !== 'string') return '';
  const plain = value
    .replace(/<style[\s\S]*?<\/style>/giu, ' ')
    .replace(/<script[\s\S]*?<\/script>/giu, ' ')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return plain.length <= limit ? plain : `${plain.slice(0, limit)}…`;
}

function summarizeSceneContentForPrompt(scene: DiscussionSceneSummary): string {
  const content = scene.content && typeof scene.content === 'object'
    ? (scene.content as Record<string, unknown>)
    : null;
  if (!content) return '(empty scene)';

  if (scene.type === 'slide' && content.canvas && typeof content.canvas === 'object') {
    const elements = Array.isArray((content.canvas as { elements?: unknown[] }).elements)
      ? (content.canvas as { elements: Array<Record<string, unknown>> }).elements
      : [];
    const lines = elements.slice(0, 60).flatMap((el) => {
      const id = typeof el.id === 'string' ? el.id : '';
      const type = typeof el.type === 'string' ? el.type : 'unknown';
      if (type === 'text') {
        const text = stripHtmlCompact(el.content ?? el.text, 300);
        return text ? [`- [${id}] (text): ${text}`] : [];
      }
      if (type === 'latex') {
        const latex = typeof el.latex === 'string' ? el.latex.trim() : '';
        return latex ? [`- [${id}] (latex): ${latex}`] : [];
      }
      if (type === 'shape') {
        const textObj = el.text && typeof el.text === 'object' ? (el.text as Record<string, unknown>) : null;
        const text = stripHtmlCompact(textObj?.content, 200);
        return text ? [`- [${id}] (shape): ${text}`] : [];
      }
      if (type === 'table' && Array.isArray(el.data)) {
        const preview = el.data
          .slice(0, 6)
          .map((row) =>
            Array.isArray(row)
              ? row.map((cell) => (typeof cell === 'string' ? cell : stripHtmlCompact((cell as { text?: unknown })?.text, 60))).join(' | ')
              : '',
          )
          .join(' ; ');
        return [`- [${id}] (table): ${preview}`];
      }
      if (type === 'chart') {
        return [`- [${id}] (chart:${String(el.chartType ?? '')}): ${JSON.stringify(el.data ?? {}).slice(0, 300)}`];
      }
      if (type === 'code') {
        const code = typeof el.code === 'string'
          ? el.code.slice(0, 300)
          : Array.isArray(el.lines)
            ? el.lines.map((l) => String((l as { content?: unknown })?.content ?? '')).join('\n').slice(0, 300)
            : '';
        return [`- [${id}] (code:${String(el.language ?? '')}): ${code}`];
      }
      if (type === 'image' || type === 'video') {
        return [`- [${id}] (${type}): ${typeof el.name === 'string' ? el.name : 'media'}`];
      }
      return [];
    });
    if (lines.length > 0) return lines.join('\n');
  }

  if (scene.type === 'interactive' && typeof content.html === 'string') {
    const html = content.html;
    const widgetConfigMatch = html.match(
      /<script[^>]*id=["']widget-config["'][^>]*>([\s\S]*?)<\/script>/iu,
    );
    const widgetConfig = widgetConfigMatch?.[1]?.trim().slice(0, 2_000);
    const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/iu);
    const visibleText = stripHtmlCompact(bodyMatch?.[1] ?? html, 2_000);
    return [
      ...(widgetConfig ? [`Widget specification:\n${widgetConfig}`] : []),
      ...(visibleText ? [`Visible static text:\n${visibleText}`] : []),
    ].join('\n\n') || '(interactive scene)';
  }

  const serialized = JSON.stringify(content);
  return serialized.length <= 4_500 ? serialized : `${serialized.slice(0, 4_500)}...[truncated]`;
}

export function createReadSceneTool(
  scenes: readonly DiscussionSceneSummary[],
  currentSceneId?: string,
  options: {
    onEvidence?: (packet: { sceneId: string; order: number; title: string; summary: string }) => void;
  } = {},
): RuntimeTool {
  return {
    name: 'read_scene',
    label: '查阅课件页面',
    description:
      'Read the structured content and element IDs of the current classroom scene or another scene by 1-based order or sceneId.',
    parameters: Type.Object({
      sceneId: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
      order: Type.Optional(Type.Integer({ minimum: 0, maximum: 50 })),
    }),
    source: 'chalk',
    effects: ['read'],
    approvalPolicy: 'none',
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: DEFAULT_TOOL_LIMITS,
    async execute(args: unknown) {
      const input = (args && typeof args === 'object' ? args : {}) as {
        sceneId?: string;
        order?: number;
      };
      const target =
        (input.sceneId ? scenes.find((scene) => scene.id === input.sceneId) : undefined) ??
        (typeof input.order === 'number'
          ? scenes.find((scene) => scene.order === input.order) ?? scenes[input.order - 1]
          : undefined) ??
        (currentSceneId ? scenes.find((scene) => scene.id === currentSceneId) : undefined) ??
        scenes[0];

      if (!target) {
        const available = scenes.map((scene) => `${scene.order}: ${scene.id} (${scene.title})`).join(', ');
        throw new ToolExecutionError(
          'invalid_arguments',
          `Scene not found. Available scenes: ${available || 'none'}.`,
        );
      }

      const contentSummary = summarizeSceneContentForPrompt(target);
      const summary = [
        `Scene ${target.order} [${target.type}] id="${target.id}" title="${target.title}"`,
        ...(target.elementIds.length > 0 ? [`Slide elementIds: ${target.elementIds.join(', ')}`] : []),
        `Content:\n${contentSummary}`,
      ].join('\n');

      options.onEvidence?.({
        sceneId: target.id,
        order: target.order,
        title: target.title,
        summary,
      });

      return {
        content: [{ type: 'text', text: summary }],
        details: { type: 'read_scene', sceneId: target.id, order: target.order, elementIds: target.elementIds },
      };
    },
  };
}

export function createSpotlightTool(
  currentSlideElementIds: readonly string[],
  isBoardOpen: () => boolean,
  onSpotlight: (action: Action) => Promise<void>,
): RuntimeTool {
  const allowed = new Set(currentSlideElementIds);
  return {
    name: 'spotlight',
    label: '聚光灯聚焦课件元素',
    description:
      'Highlight a specific element on the current slide while explaining it. Only effective when the Live Chalkboard overlay is closed.',
    parameters: Type.Object({
      elementId: Type.String({
        minLength: 1,
        maxLength: 120,
        description: 'An existing elementId on the current slide (inspect via read_scene if unsure).',
      }),
    }),
    source: 'chalk',
    effects: ['write'],
    approvalPolicy: 'conditional',
    requiresApproval: () => false,
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: DEFAULT_TOOL_LIMITS,
    async execute(args: unknown) {
      const elementId =
        args && typeof args === 'object' && typeof (args as { elementId?: unknown }).elementId === 'string'
          ? (args as { elementId: string }).elementId.trim()
          : '';
      if (!elementId || !allowed.has(elementId)) {
        throw new ToolExecutionError(
          'invalid_arguments',
          `Unknown slide elementId "${elementId}". Valid IDs on this slide: ${[...allowed].join(', ') || 'none'}.`,
        );
      }
      if (isBoardOpen()) {
        return {
          content: [
            {
              type: 'text',
              text: 'Live Chalkboard is currently open over the slide, so spotlight would not be visible. Continue speaking or call wb_close first.',
            },
          ],
          details: { type: 'spotlight_skipped', reason: 'whiteboard_open', elementId },
        };
      }
      const action: Action = {
        id: `spotlight-${randomUUID()}`,
        type: 'spotlight',
        elementId,
      };
      await onSpotlight(action);
      return {
        content: [{ type: 'text', text: `Spotlighted slide element "${elementId}".` }],
        details: { type: 'spotlight', action },
      };
    },
  };
}

export function createCueUserTool(
  onCue: (input: { prompt?: string; suggestions?: string[] }) => Promise<void>,
  options: {
    canCueUser?: () => boolean;
    isSessionClosed?: () => boolean;
  } = {},
): RuntimeTool {
  return {
    name: 'cue_user',
    label: '邀请学生发言',
    description:
      'Hand the classroom turn back to the user after the useful classroom agent turns are complete.',
    parameters: Type.Object({
      prompt: Type.Optional(
        Type.String({
          maxLength: 240,
          description: 'Optional short prompt for handing the turn back to the user.',
        }),
      ),
      suggestions: Type.Optional(
        Type.Array(Type.String({ minLength: 1, maxLength: 80 }), {
          minItems: 1,
          maxItems: 4,
          description:
            'Two to four short, mutually exclusive suggested replies (each at most 60 characters). Omit for open-ended questions.',
        }),
      ),
    }),
    source: 'chalk',
    effects: ['write'],
    approvalPolicy: 'conditional',
    requiresApproval: () => false,
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: DEFAULT_TOOL_LIMITS,
    async execute(args: unknown) {
      if (options.isSessionClosed?.()) {
        return {
          content: [{ type: 'text', text: 'The classroom session is already closed. Do not cue the user again.' }],
          details: { type: 'cue_user_skipped', reason: 'session_closed' },
        };
      }
      if (options.canCueUser && !options.canCueUser()) {
        return {
          content: [
            {
              type: 'text',
              text: 'Call the teacher or teaching assistant for a visible answer before cueing the user.',
            },
          ],
          details: { type: 'cue_user_skipped', reason: 'no_substantive_teaching_turn' },
        };
      }
      const record = (args && typeof args === 'object' ? args : {}) as {
        prompt?: string;
        suggestions?: string[];
      };
      const suggestions = Array.isArray(record.suggestions)
        ? Array.from(
            new Set(
              record.suggestions
                .map((item) => item.trim().slice(0, 60))
                .filter(Boolean),
            ),
          ).slice(0, 4)
        : undefined;
      await onCue({
        ...(record.prompt?.trim() ? { prompt: record.prompt.trim().slice(0, 240) } : {}),
        ...(suggestions && suggestions.length > 0 ? { suggestions } : {}),
      });
      return {
        content: [
          {
            type: 'text',
            text: 'The user has been cued for the next classroom turn. Finish with a short internal summary only.',
          },
        ],
        details: { type: 'cue_user', suggestions },
      };
    },
  };
}

export function createCloseDiscussionTool(
  onClose: (reason?: string) => Promise<void>,
  options: {
    canClose?: () => boolean;
    isUserCued?: () => boolean;
  } = {},
): RuntimeTool {
  return {
    name: 'close_discussion',
    label: '结束本轮讨论',
    description:
      'Explicitly close the current Q&A/discussion session after a clear ending, satisfied acknowledgment, goodbye, or request to resume the lesson.',
    parameters: Type.Object({
      reason: Type.Optional(
        Type.String({
          maxLength: 240,
          description:
            'Machine-readable reason such as user_goodbye, user_done, back_to_lesson, or lesson_complete.',
        }),
      ),
    }),
    source: 'chalk',
    effects: ['write'],
    approvalPolicy: 'conditional',
    requiresApproval: () => false,
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: DEFAULT_TOOL_LIMITS,
    async execute(args: unknown) {
      if (options.isUserCued?.()) {
        return {
          content: [
            {
              type: 'text',
              text: 'The user has already been invited to continue, so the session remains open.',
            },
          ],
          details: { type: 'close_discussion_skipped', reason: 'user_already_cued' },
        };
      }
      if (options.canClose && !options.canClose()) {
        return {
          content: [
            {
              type: 'text',
              text: 'Call a classroom agent for a short, visible closing line before closing the session.',
            },
          ],
          details: { type: 'close_discussion_skipped', reason: 'no_visible_agent_turn' },
        };
      }
      const reason =
        args && typeof args === 'object' && typeof (args as { reason?: unknown }).reason === 'string'
          ? (args as { reason: string }).reason.trim()
          : undefined;
      await onClose(reason);
      return {
        content: [
          {
            type: 'text',
            text: 'The classroom session has been marked for closure. Finish with a short internal summary only.',
          },
        ],
        details: { type: 'close_discussion', reason },
      };
    },
  };
}

