import { Type, type Static } from 'typebox';
import {
  ToolExecutionError,
  type RuntimeTool,
  type ToolSummary,
} from '@chalk/agent-harness';

export type AskUserOption = {
  id: string;
  label: string;
  recommended?: true;
};

export type AskUserDetails = {
  type: 'ask_user';
  question: string;
  details?: string;
  options?: AskUserOption[];
  multiSelect?: boolean;
};

const askUserParameters = Type.Object({
  question: Type.String({
    minLength: 1,
    maxLength: 1_000,
    description:
      'One concise line the learner can answer at a glance (e.g., "我给你排了一份 10 页的《明朝三百年》系统讲授课堂，按这个方案开始建吗？"). Put the full lesson plan in details, not here.',
  }),
  details: Type.Optional(
    Type.String({
      maxLength: 16_000,
      description:
        'Optional supporting Markdown (such as classroom style, core storyline, and numbered page plan) shown in a collapsible preview panel inside the card.',
    }),
  ),
  options: Type.Optional(
    Type.Array(
      Type.Object({
        id: Type.String({
          minLength: 1,
          maxLength: 64,
          description: 'Short unique option identifier (e.g., "proceed", "compact", "interactive").',
        }),
        label: Type.String({
          minLength: 1,
          maxLength: 120,
          description: 'Concise learner-facing button label (a few words).',
        }),
        recommended: Type.Optional(
          Type.Boolean({
            description:
              'Set true on at most one recommended default choice (never on "other"). The UI may auto-confirm it when auto-confirm is enabled.',
          }),
        ),
      }),
      {
        maxItems: 8,
        description:
          'Optional quick-reply options rendered as clickable choices. The UI always offers a free-text "其他…" row automatically.',
      },
    ),
  ),
  multiSelect: Type.Optional(
    Type.Boolean({
      description: 'Allow selecting multiple options before submitting.',
    }),
  ),
});

type AskUserArgs = Static<typeof askUserParameters>;

function hasEscapedLineBreaks(text: string): boolean {
  if (text.includes('\n')) return false;
  const prose = text.replace(/`[^`]*`/g, '').replace(/\$[^$]*\$/g, '');
  return /\\n(?![a-z])/.test(prose);
}

export const ASK_USER_PROMPT =
  'Present a structured interactive confirmation card to the learner (for example, a proposed classroom plan with details and quick choices) and end the turn. ' +
  'Use this BEFORE calling create_classroom when planning a new multi-page classroom (unless the learner already gave an exact page structure or explicitly asked to skip confirmation). ' +
  'Put the concise one-line question in `question`, put the full structured lesson plan (style, storyline, numbered pages) in `details` as Markdown, and provide 3–4 short `options` with at most one marked `recommended: true`. ' +
  'After `ask_user` succeeds, STOP the turn immediately without calling any other tools or repeating the plan in prose; wait for the learner’s reply as the next message.';

export const askUserToolSummary: ToolSummary = {
  name: 'ask_user',
  label: '向学生确认方案',
  description: ASK_USER_PROMPT,
  source: 'chalk',
  effects: ['read'],
  approvalPolicy: 'none',
  limits: { timeoutMs: 15_000, maxResultCharacters: 2_000, maxUpdateCharacters: 500 },
  executionMode: 'sequential',
  requiresApproval: false,
  defaultEnabled: true,
};

export function createAskUserTool(): RuntimeTool<typeof askUserParameters, AskUserDetails> {
  let escapedLineBreaksRejected = false;
  return {
    name: askUserToolSummary.name,
    label: askUserToolSummary.label,
    description: askUserToolSummary.description,
    parameters: askUserParameters,
    source: 'chalk',
    effects: ['read'],
    approvalPolicy: 'none',
    defaultEnabled: true,
    executionMode: 'sequential',
    limits: askUserToolSummary.limits,
    async execute(args: AskUserArgs) {
      const question = args.question.trim();
      if (!question) {
        throw new ToolExecutionError('invalid_arguments', 'ask_user requires a non-empty question.');
      }
      if (!escapedLineBreaksRejected && hasEscapedLineBreaks(question)) {
        escapedLineBreaksRejected = true;
        throw new ToolExecutionError(
          'invalid_arguments',
          'ask_user question contains literal "\\n" sequences; use real newline characters instead.',
        );
      }

      const rawOptions = args.options ?? [];
      const options: AskUserOption[] | undefined =
        rawOptions.length > 0
          ? rawOptions
              .map((option) => ({
                id: option.id.trim(),
                label: option.label.trim(),
                ...(option.recommended === true ? { recommended: true as const } : {}),
              }))
              .filter((option) => option.id.length > 0 && option.label.length > 0)
          : undefined;

      if (rawOptions.length > 0 && (!options || options.length === 0)) {
        throw new ToolExecutionError(
          'invalid_arguments',
          'ask_user options must each have a non-empty id and label.',
        );
      }

      if (options) {
        const seen = new Set<string>();
        const duplicates = new Set<string>();
        for (const option of options) {
          if (seen.has(option.id)) duplicates.add(option.id);
          seen.add(option.id);
        }
        if (duplicates.size > 0) {
          throw new ToolExecutionError(
            'invalid_arguments',
            `ask_user option ids must be unique (duplicates: ${[...duplicates].join(', ')}).`,
          );
        }
        const recommended = options.filter((option) => option.recommended);
        if (recommended.length > 1 || recommended.some((option) => option.id === 'other')) {
          throw new ToolExecutionError(
            'invalid_arguments',
            'ask_user accepts at most one recommended option, and "other" cannot be marked recommended.',
          );
        }
      }

      const detailsText = args.details?.trim();
      const envelope: AskUserDetails = {
        type: 'ask_user',
        question,
        ...(detailsText ? { details: detailsText } : {}),
        ...(options ? { options } : {}),
        ...(args.multiSelect ? { multiSelect: true } : {}),
      };

      return {
        content: [
          {
            type: 'text',
            text: `Question card sent to the learner: "${question}". STOP this turn immediately without repeating the plan in prose or calling any further tools; the learner's response will arrive as the next message.`,
          },
        ],
        details: envelope,
      };
    },
  };
}

