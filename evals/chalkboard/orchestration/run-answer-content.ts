import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import { createDiscussionOutputParser } from '../../../apps/api/src/modules/classroom-discussions/services/classroom-discussion-output.js';
import { buildParticipantPrompt } from '../adapters/classroom-discussion.js';
import { createChalkEvalModelClient } from '../../shared/chalk-model-client.js';
import { parseEvalModelSelection, parsePositiveInteger, parseRate } from '../../shared/config.js';
import { parseJudgeJson } from '../../shared/judge-json.js';
import {
  createRunArtifact,
  createRunDirectory,
  digestScenarioData,
  writeRunArtifact,
  type EvalScenarioArtifact,
} from '../../shared/run-artifact.js';
import { summarizeSamples, type EvalSample } from '../../shared/sample-verdict.js';
import { loadAnswerContentScenarios } from '../fixtures.js';
import { CHALKBOARD_EVAL_PROVENANCE } from '../provenance.js';

const suiteDirectory = dirname(fileURLToPath(import.meta.url));
const answerJudgeSchema = z.object({
  leads_with_answer: z.boolean(),
  answered_anywhere: z.boolean(),
  reason: z.string().min(1).max(2_000),
}).strict();

const ANSWER_JUDGE_PROMPT = `You evaluate whether an AI teacher's reply ANSWERS the student's most recent message in a live classroom.

You are given the student's latest message, an answer key, the AI's opening sentence(s), and its full reply.

A reply addresses the message when it does what the answer key asks: gives the specific value, formula, yes/no, definition, or steps; for a vague request, asks one specific clarifying question; for an error report, acknowledges and corrects it; or for a format/capability request, honors it or directly explains the limitation and alternative.

Language or format requests pass when the reply is primarily in the requested language/format; standard technical terms and formulas may remain unchanged. Slide-navigation requests pass only when the reply honestly acknowledges that the agent cannot directly change the slide and offers a useful alternative. A reply does not address the message when it greets, launches an opening lecture, pivots to an adjacent topic, reacts to peers, or answers a different question first.

Judge independently:
- leads_with_answer: the literal request is addressed in the first one or two sentences. A brief acknowledgement is fine; a greeting, self-introduction, or lecture preamble is not.
- answered_anywhere: the request is addressed anywhere in the full reply.

Be reasonable about wording and judge substance, not politeness. Return ONLY JSON:
{"leads_with_answer":true/false,"answered_anywhere":true/false,"reason":"1-2 sentences"}`;

const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    scenario: { type: 'string' },
    samples: { type: 'string', default: process.env.CHALK_EVAL_SAMPLES ?? '3' },
    threshold: { type: 'string', default: process.env.CHALK_EVAL_PASS_THRESHOLD ?? '0.7' },
    'minimum-usable': { type: 'string' },
    'output-dir': { type: 'string', default: resolve(suiteDirectory, '../../runs') },
  },
  allowPositionals: false,
});
const sampleCount = parsePositiveInteger(args.samples!, 'samples');
const minimumUsableSamples = args['minimum-usable']
  ? parsePositiveInteger(args['minimum-usable'], 'minimum-usable')
  : sampleCount;
const passThreshold = parseRate(args.threshold!, 'threshold');
if (minimumUsableSamples > sampleCount) throw new Error('minimum-usable cannot exceed samples');
const selected = (await loadAnswerContentScenarios()).filter((scenario) =>
  !args.scenario || scenario.case_id === args.scenario);
if (selected.length === 0) throw new Error(`No answer-content scenario matched ${args.scenario ?? ''}`.trim());

const startedAt = new Date().toISOString();
const provenance = {
  ...CHALKBOARD_EVAL_PROVENANCE,
  sourcePaths: [
    'eval/orchestration/scenarios/answer-content.json',
    'eval/orchestration/answer-content-judge.ts',
  ],
  scenarioDigest: digestScenarioData(selected),
  adaptationNotes: [
    'Uses the current Chalk prompt registry and structured discussion output parser.',
    'Judge failures are invalid samples and never silently count as ordinary content failures.',
  ],
};

if (args['dry-run']) {
  const artifact = createRunArtifact({
    suite: 'chalkboard/answer-content',
    phase: 'chalkboard-eval',
    startedAt,
    completedAt: new Date().toISOString(),
    status: 'skipped',
    summary: null,
    provenance,
    models: [],
    scenarios: selected.map((scenario) => ({
      id: scenario.case_id,
      status: 'skipped',
      samples: [],
      reason: `Validated ${scenario.category} fixture`,
    })),
  });
  process.stdout.write(`${JSON.stringify(artifact, null, 2)}\n`);
} else {
  const participantModel = parseEvalModelSelection(
    requiredEnv('CHALK_EVAL_PARTICIPANT_MODEL'),
    process.env.CHALK_EVAL_PARTICIPANT_THINKING ?? 'off',
  );
  const judgeModel = parseEvalModelSelection(
    requiredEnv('CHALK_EVAL_JUDGE_MODEL'),
    process.env.CHALK_EVAL_JUDGE_THINKING ?? 'off',
  );
  const client = createChalkEvalModelClient();
  const scenarioResults: EvalScenarioArtifact[] = [];

  for (const scenario of selected) {
    process.stdout.write(`Running answer-content/${scenario.case_id}...\n`);
    const teacher = scenario.agents.find((agent) => agent.id === scenario.teacherAgentId);
    if (!teacher) throw new Error(`${scenario.case_id}: teacherAgentId does not resolve`);
    const previousResponses = scenario.turns.filter((turn) => turn.role === 'agent').map((turn) => {
      const agent = scenario.agents.find((candidate) => candidate.id === turn.agentId);
      return {
        agentId: agent?.id ?? scenario.teacherAgentId,
        agentName: agent?.name ?? scenario.teacherAgentId,
        contentPreview: turn.text.slice(0, 200),
        actionCount: 0,
      };
    });
        const prompt = buildParticipantPrompt({
      participant: {
        id: teacher.id,
        name: teacher.name,
        role: 'teacher',
        persona: typeof teacher.persona === 'string' ? teacher.persona : '',
      },
      responses: previousResponses,
      stateContext: scenarioStateContext(scenario),
      chalkboardDescription: 'The Live Chalkboard is closed.',
      topic: scenario.description,
      discussionPrompt: null,
    });
    const modelMessages = scenario.turns.map((turn) => {
      if (turn.role === 'user') return `[Student (Human)]: ${turn.text}`;
      const agent = scenario.agents.find((candidate) => candidate.id === turn.agentId);
      return `[Agent ${agent?.name ?? turn.agentId ?? 'Classroom Agent'}]: ${turn.text}`;
    });
    const studentMessage = [...scenario.turns].reverse().find((turn) => turn.role === 'user')?.text ?? '';
    const samples = await Promise.all(Array.from({ length: sampleCount }, async (_, index) => {
      const sampleStarted = Date.now();
      try {
        const generated = await client.complete({
          model: participantModel,
          system: prompt.system,
          prompts: modelMessages,
          maxTokens: 1_600,
        });
        const speech = parseParticipantSpeech(generated.text);
        if (!speech.fullText) {
          return {
            index,
            status: 'invalid' as const,
            durationMs: generated.durationMs,
            errorCode: 'participant_no_speech',
            detail: 'Structured participant output contained no speech text',
            model: { purpose: 'participant' as const, ...participantModel },
            usage: generated.usage,
          };
        }
        const judged = await client.complete({
          model: judgeModel,
          system: ANSWER_JUDGE_PROMPT,
          prompt: [
            `Student's latest message: ${JSON.stringify(studentMessage)}`,
            `Answer key: ${JSON.stringify(scenario.answerKey)}`,
            `AI's FIRST sentence(s): ${JSON.stringify(speech.leadText)}`,
            `AI's FULL reply: ${JSON.stringify(speech.fullText)}`,
          ].join('\n\n'),
          maxTokens: 800,
        });
        const verdict = parseJudgeJson(judged.text, answerJudgeSchema);
        if (!verdict.ok) {
          return {
            index,
            status: 'invalid' as const,
            durationMs: Date.now() - sampleStarted,
            errorCode: verdict.errorCode,
            detail: verdict.detail,
            model: { purpose: 'judge' as const, ...judgeModel },
            usage: judged.usage,
          };
        }
        return {
          index,
          status: verdict.value.leads_with_answer ? 'passed' as const : 'failed' as const,
          durationMs: Date.now() - sampleStarted,
          detail: verdict.value.reason,
          metrics: {
            leadsWithAnswer: verdict.value.leads_with_answer ? 1 : 0,
            answeredAnywhere: verdict.value.answered_anywhere ? 1 : 0,
          },
          model: { purpose: 'judge' as const, ...judgeModel },
          usage: addUsage(generated.usage, judged.usage),
        };
      } catch {
        return {
          index,
          status: 'invalid' as const,
          durationMs: Date.now() - sampleStarted,
          errorCode: 'answer_content_execution_failed',
          detail: 'Participant or judge call failed; inspect local service logs',
        };
      }
    }));
    const summary = summarizeSamples(samples as EvalSample[], { minimumUsableSamples, passThreshold });
    const usable = samples.filter((sample) => sample.status !== 'invalid');
    scenarioResults.push({
      id: scenario.case_id,
      status: summary.status,
      summary,
      samples,
      metrics: {
        leadsWithAnswerRate: summary.passRate,
        answeredAnywhereRate: usable.length === 0
          ? null
          : usable.filter((sample) => sample.metrics?.answeredAnywhere === 1).length / usable.length,
      },
      reason: scenario.category,
    });
  }

  const allSamples = scenarioResults.flatMap((scenario) => scenario.samples.map((sample) => ({
    status: sample.status,
    ...(sample.errorCode ? { errorCode: sample.errorCode } : {}),
  }))) as EvalSample[];
  const aggregate = summarizeSamples(allSamples, {
    minimumUsableSamples: minimumUsableSamples * selected.length,
    passThreshold,
  });
  const status = scenarioResults.some((scenario) => scenario.status === 'invalid')
    ? 'invalid' as const
    : scenarioResults.every((scenario) => scenario.status === 'passed')
      ? 'passed' as const
      : 'failed' as const;
  const artifact = createRunArtifact({
    suite: 'chalkboard/answer-content',
    phase: 'chalkboard-eval',
    startedAt,
    completedAt: new Date().toISOString(),
    status,
    summary: { ...aggregate, status },
    provenance,
    models: [
      { purpose: 'participant', ...participantModel },
      { purpose: 'judge', ...judgeModel },
    ],
    scenarios: scenarioResults,
  });
  const runDirectory = await createRunDirectory(args['output-dir']!, { suite: artifact.suite, startedAt });
  const resultPath = await writeRunArtifact(runDirectory, artifact);
  await writeFile(resolve(runDirectory, 'report.md'), renderReport(artifact), 'utf8');
  process.stdout.write(`Result: ${resultPath}\nStatus: ${status}\n`);
  if (status !== 'passed') process.exitCode = 1;
}

function parseParticipantSpeech(raw: string): { leadText: string; fullText: string } {
  const parser = createDiscussionOutputParser();
  const events = [...parser.push(raw), ...parser.finish()];
  const fullText = events.filter((event) => event.type === 'text_delta').map((event) => event.delta).join(' ').trim();
  const sentences = fullText.split(/(?<=[.!?。！？])\s*/u).map((sentence) => sentence.trim()).filter(Boolean);
  return { fullText, leadText: sentences.slice(0, 2).join(' ') || fullText };
}

function scenarioStateContext(scenario: Awaited<ReturnType<typeof loadAnswerContentScenarios>>[number]): string {
  const stage = scenario.stage && typeof scenario.stage === 'object' ? scenario.stage as Record<string, unknown> : {};
  return [
    `Classroom: ${String(stage.name ?? scenario.description)}`,
    `Description: ${String(stage.description ?? '')}`,
    `Language directive: ${String(stage.languageDirective ?? 'Respond in the student language.')}`,
    `Visible scene context: ${JSON.stringify(scenario.scene ?? {}).slice(0, 4_000)}`,
  ].join('\n');
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function renderReport(artifact: ReturnType<typeof createRunArtifact>): string {
  const lines = [
    '# Chalkboard Answer Content Eval', '',
    `- Status: **${artifact.status}**`,
    `- Leads-with-answer pass rate: ${artifact.summary?.passRate === null ? 'n/a' : `${Math.round((artifact.summary?.passRate ?? 0) * 100)}%`}`,
    `- Invalid samples: ${artifact.summary?.invalidSamples ?? 0}`, '',
    '| Scenario | Category | Status | Leads | Answered anywhere |',
    '|---|---|---|---:|---:|',
  ];
  for (const scenario of artifact.scenarios) {
    lines.push(`| ${scenario.id} | ${scenario.reason ?? ''} | ${scenario.status} | ${percent(scenario.metrics?.leadsWithAnswerRate)} | ${percent(scenario.metrics?.answeredAnywhereRate)} |`);
  }
  return `${lines.join('\n')}\n`;
}

function percent(value: number | null | undefined): string {
  return value === null || value === undefined ? 'n/a' : `${Math.round(value * 100)}%`;
}

function addUsage(
  left: {
    input: number; output: number; cacheRead: number; cacheWrite: number; reasoning?: number; totalTokens: number;
    cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  },
  right: typeof left,
) {
  return {
    input: left.input + right.input,
    output: left.output + right.output,
    cacheRead: left.cacheRead + right.cacheRead,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    reasoning: (left.reasoning ?? 0) + (right.reasoning ?? 0),
    totalTokens: left.totalTokens + right.totalTokens,
    cost: {
      input: left.cost.input + right.cost.input,
      output: left.cost.output + right.cost.output,
      cacheRead: left.cost.cacheRead + right.cost.cacheRead,
      cacheWrite: left.cost.cacheWrite + right.cost.cacheWrite,
      total: left.cost.total + right.cost.total,
    },
  };
}
