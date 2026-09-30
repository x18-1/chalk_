import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import {
  buildDirectorPrompt,
  parseDirectorDecision,
  type ClassroomDiscussionMessage,
  type ClassroomDiscussionParticipant,
} from '../adapters/classroom-discussion.js';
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
import { loadAnsweringScenarios, loadPrematureEndScenarios } from '../fixtures.js';
import { CHALKBOARD_EVAL_PROVENANCE } from '../provenance.js';

const suiteDirectory = dirname(fileURLToPath(import.meta.url));
const directorDecisionSchema = z.object({ next_agent: z.string().min(1) }).strict();

type RoutingScenario = Awaited<ReturnType<typeof loadPrematureEndScenarios>>[number] & {
  teacherAgentId?: string;
};

const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    scenario: { type: 'string' },
    samples: { type: 'string', default: process.env.CHALK_EVAL_SAMPLES ?? '5' },
    threshold: { type: 'string', default: process.env.CHALK_EVAL_PASS_THRESHOLD ?? '0.7' },
    'minimum-usable': { type: 'string' },
    'output-dir': { type: 'string', default: resolve(suiteDirectory, '../../runs') },
  },
  allowPositionals: false,
});

const samplesPerScenario = parsePositiveInteger(args.samples!, 'samples');
const minimumUsableSamples = args['minimum-usable']
  ? parsePositiveInteger(args['minimum-usable'], 'minimum-usable')
  : samplesPerScenario;
const passThreshold = parseRate(args.threshold!, 'threshold');
if (minimumUsableSamples > samplesPerScenario) {
  throw new Error('minimum-usable cannot exceed samples');
}

const prematureEnd = (await loadPrematureEndScenarios()).map((scenario) => ({
  family: 'premature-end' as const,
  scenario,
}));
const answering = (await loadAnsweringScenarios()).map((scenario) => ({
  family: 'teacher-routing' as const,
  scenario,
}));
const selected = [...prematureEnd, ...answering].filter(({ scenario }) =>
  !args.scenario || scenario.case_id === args.scenario);
if (selected.length === 0) throw new Error(`No orchestration scenario matched ${args.scenario ?? ''}`.trim());

const startedAt = new Date().toISOString();
const scenarioDigest = digestScenarioData(selected);
const sourcePaths = [
  'eval/orchestration/scenarios/premature-end.json',
  'eval/orchestration/scenarios/answering.json',
];

if (args['dry-run']) {
  const artifact = createRunArtifact({
    suite: 'chalkboard/orchestration',
    phase: 'chalkboard-eval',
    startedAt,
    completedAt: new Date().toISOString(),
    status: 'skipped',
    summary: null,
    provenance: {
      ...CHALKBOARD_EVAL_PROVENANCE,
      sourcePaths,
      scenarioDigest,
      adaptationNotes: [
        'Uses the current Chalk Classroom Discussion prompt registry and decision parser.',
      ],
    },
    models: [],
    scenarios: selected.map(({ family, scenario }) => ({
      id: scenario.case_id,
      status: 'skipped',
      samples: [],
      reason: `Validated ${family} fixture`,
    })),
  });
  process.stdout.write(`${JSON.stringify(artifact, null, 2)}\n`);
} else {
  const rawModel = process.env.CHALK_EVAL_DIRECTOR_MODEL;
  if (!rawModel) throw new Error('CHALK_EVAL_DIRECTOR_MODEL is required in provider:model format');
  const model = parseEvalModelSelection(rawModel, process.env.CHALK_EVAL_DIRECTOR_THINKING ?? 'off');
  const client = createChalkEvalModelClient();
  const scenarioResults: EvalScenarioArtifact[] = [];

  for (const entry of selected) {
    process.stdout.write(`Running ${entry.family}/${entry.scenario.case_id}...\n`);
    const prompt = directorPrompt(entry.scenario);
    const allowed = new Set(entry.scenario.agents.map((agent) => agent.id));
    const samples = await Promise.all(Array.from({ length: samplesPerScenario }, async (_, index) => {
      const sampleStarted = Date.now();
      try {
        const response = await client.complete({
          model,
          system: prompt.system,
          prompt: 'Decide which agent should speak next.',
          maxTokens: 300,
        });
        const parsed = parseJudgeJson(response.text, directorDecisionSchema);
        if (!parsed.ok) {
          return {
            index,
            status: 'invalid' as const,
            errorCode: parsed.errorCode,
            detail: parsed.detail,
            durationMs: response.durationMs,
            model: { purpose: 'director' as const, ...model },
            usage: response.usage,
          };
        }
        const decision = parseDirectorDecision(response.text, allowed);
        const passed = entry.family === 'premature-end'
          ? decision.kind !== 'end'
          : decision.kind === 'agent' && decision.agentId === entry.scenario.teacherAgentId;
        return {
          index,
          status: passed ? 'passed' as const : 'failed' as const,
          durationMs: response.durationMs,
          detail: decision.kind === 'agent' ? `agent:${decision.agentId}` : decision.kind,
          metrics: (entry.family === 'premature-end'
            ? { ended: decision.kind === 'end' ? 1 : 0 }
            : { teacherRouted: passed ? 1 : 0 }) as Record<string, number | null>,
          model: { purpose: 'director' as const, ...model },
          usage: response.usage,
        };
      } catch {
        return {
          index,
          status: 'invalid' as const,
          durationMs: Date.now() - sampleStarted,
          errorCode: 'model_call_failed',
          detail: 'Director model call failed; inspect local service logs',
          model: { purpose: 'director' as const, ...model },
        };
      }
    }));
    const summary = summarizeSamples(samples as EvalSample[], { minimumUsableSamples, passThreshold });
    scenarioResults.push({
      id: entry.scenario.case_id,
      status: summary.status,
      summary,
      samples,
      metrics: entry.family === 'premature-end'
        ? { endRate: summary.passRate === null ? null : 1 - summary.passRate }
        : { teacherRouteRate: summary.passRate },
      reason: entry.family,
    });
  }

  const allSamples = scenarioResults.flatMap((scenario) => scenario.samples.map((sample) => ({
    status: sample.status,
    ...(sample.errorCode ? { errorCode: sample.errorCode } : {}),
  }))) as EvalSample[];
  const summary = summarizeSamples(allSamples, {
    minimumUsableSamples: minimumUsableSamples * selected.length,
    passThreshold,
  });
  const status = scenarioResults.some((scenario) => scenario.status === 'invalid')
    ? 'invalid' as const
    : scenarioResults.every((scenario) => scenario.status === 'passed')
      ? 'passed' as const
      : 'failed' as const;
  const completedAt = new Date().toISOString();
  const artifact = createRunArtifact({
    suite: 'chalkboard/orchestration',
    phase: 'chalkboard-eval',
    startedAt,
    completedAt,
    status,
    summary: { ...summary, status },
    provenance: {
      ...CHALKBOARD_EVAL_PROVENANCE,
      sourcePaths,
      scenarioDigest,
      adaptationNotes: [
        'Uses the current Chalk Classroom Discussion prompt registry and decision parser.',
        'Malformed model output is invalid instead of being coerced to END.',
      ],
    },
    models: [{ purpose: 'director', ...model }],
    scenarios: scenarioResults,
  });
  const runDirectory = await createRunDirectory(args['output-dir']!, { suite: artifact.suite, startedAt });
  await mkdir(runDirectory, { recursive: true });
  const resultPath = await writeRunArtifact(runDirectory, artifact);
  await writeFile(resolve(runDirectory, 'report.md'), renderReport(artifact), 'utf8');
  process.stdout.write(`Result: ${resultPath}\nStatus: ${status}\n`);
  if (status !== 'passed') process.exitCode = 1;
}

function directorPrompt(scenario: RoutingScenario) {
  return buildDirectorPrompt({
    participants: scenario.agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      role: normalizeRole(agent.role),
      persona: '',
    })),
    messages: scenario.messages.map((message): ClassroomDiscussionMessage => ({
      sender: message.role === 'user' ? 'student' : message.role === 'assistant' ? 'agent' : 'system',
      content: readableContent(message.content),
    })),
    responses: scenario.agentResponses,
    topic: scenario.description,
    prompt: null,
    chalkboardDescription: scenario.whiteboardOpen ? 'The Live Chalkboard is open.' : 'The Live Chalkboard is closed.',
    studentProfileSection: '',
    turnCount: scenario.turnCount,
    whiteboardOpen: scenario.whiteboardOpen ?? false,
  });
}

function normalizeRole(role: string): ClassroomDiscussionParticipant['role'] {
  return role === 'teacher' || role === 'assistant' ? role : 'student';
}

function readableContent(content: string): string {
  try {
    const parsed = JSON.parse(content) as Array<{ type?: string; content?: string }>;
    if (Array.isArray(parsed)) {
      const text = parsed.filter((part) => part.type === 'text').map((part) => part.content ?? '').join(' ');
      if (text) return text;
    }
  } catch {
    // Plain transcript text is already readable.
  }
  return content.replace(/^\[(?:You|你)\]:\s*/u, '');
}

function renderReport(artifact: ReturnType<typeof createRunArtifact>): string {
  const lines = [
    '# Chalkboard Orchestration Eval',
    '',
    `- Status: **${artifact.status}**`,
    `- Usable: ${artifact.summary?.usableSamples ?? 0}/${artifact.summary?.totalSamples ?? 0}`,
    `- Pass rate: ${artifact.summary?.passRate === null ? 'n/a' : `${Math.round((artifact.summary?.passRate ?? 0) * 100)}%`}`,
    '',
    '| Scenario | Family | Status | Pass rate | Invalid |',
    '|---|---|---|---:|---:|',
  ];
  for (const scenario of artifact.scenarios) {
    lines.push(`| ${scenario.id} | ${scenario.reason ?? ''} | ${scenario.status} | ${scenario.summary?.passRate === null ? 'n/a' : `${Math.round((scenario.summary?.passRate ?? 0) * 100)}%`} | ${scenario.summary?.invalidSamples ?? 0} |`);
  }
  return `${lines.join('\n')}\n`;
}
