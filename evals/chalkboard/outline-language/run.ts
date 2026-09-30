import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import { AuthenticatedEvalApiClient } from '../../shared/authenticated-api-client.js';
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
import { loadOutlineLanguageScenarios } from '../fixtures.js';
import { CHALKBOARD_EVAL_PROVENANCE } from '../provenance.js';

const suiteDirectory = dirname(fileURLToPath(import.meta.url));
const judgeSchema = z.object({ pass: z.boolean(), reason: z.string().min(1).max(2_000) }).strict();
const JUDGE_SYSTEM_PROMPT = `You are evaluating whether a language directive for an AI course generation system is reasonable given the expected behavior.

You will be given:
1. The original user requirement
2. The generated language directive
3. The ground truth description of expected behavior

Evaluation criteria — the directive should:
- Use the correct primary teaching language
- Handle terminology in a reasonable way for the subject and audience
- For cross-language scenarios (foreign language learning, cross-language PDF), acknowledge both languages

Be LENIENT in your evaluation:
- The directive does NOT need to match the ground truth word-for-word
- Different but equally valid approaches should PASS
- If the teaching language is correct and the overall approach is reasonable, it should PASS
- Only FAIL if the directive is clearly WRONG (e.g., wrong teaching language, completely ignoring a cross-language situation)

Respond with ONLY a JSON object:
{"pass": true/false, "reason": "brief explanation (1-2 sentences)"}`;

type OutlineRun = {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'aborted';
  outline: { languageDirective: string; outlines: unknown[] } | null;
  model: { providerId: string; modelId: string } | null;
  error: { code: string } | null;
};

const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    scenario: { type: 'string' },
    repeat: { type: 'string', default: '1' },
    threshold: { type: 'string', default: process.env.CHALK_EVAL_PASS_THRESHOLD ?? '0.8' },
    'output-dir': { type: 'string', default: resolve(suiteDirectory, '../../runs') },
  },
  allowPositionals: false,
});
const repeat = parsePositiveInteger(args.repeat!, 'repeat');
const passThreshold = parseRate(args.threshold!, 'threshold');
const selected = (await loadOutlineLanguageScenarios()).filter((scenario) =>
  !args.scenario || scenario.case_id === args.scenario);
if (selected.length === 0) throw new Error(`No outline-language scenario matched ${args.scenario ?? ''}`.trim());

const startedAt = new Date().toISOString();
const scenarioDigest = digestScenarioData(selected);
const provenance = {
  ...CHALKBOARD_EVAL_PROVENANCE,
  sourcePaths: [
    'eval/outline-language/scenarios/language-test-cases.json',
    'eval/outline-language/judge.ts',
  ],
  scenarioDigest,
  adaptationNotes: [
    'Outline generation runs through the authenticated owner-scoped Chalk Generation Run API.',
    'The language judge rubric is preserved; output parsing is strict Zod validation.',
  ],
};

if (args['dry-run']) {
  const artifact = createRunArtifact({
    suite: 'chalkboard/outline-language',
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
      reason: `Validated fixture; repeat=${repeat}`,
    })),
  });
  process.stdout.write(`${JSON.stringify(artifact, null, 2)}\n`);
} else {
  const baseUrl = requiredEnv('CHALK_EVAL_API_URL').replace(/\/$/, '');
  const email = requiredEnv('CHALK_EVAL_EMAIL');
  const password = requiredEnv('CHALK_EVAL_PASSWORD');
  const judgeModel = parseEvalModelSelection(
    requiredEnv('CHALK_EVAL_JUDGE_MODEL'),
    process.env.CHALK_EVAL_JUDGE_THINKING ?? 'off',
  );
  const api = new AuthenticatedEvalApiClient(baseUrl);
  await api.login(email, password);
  const judge = createChalkEvalModelClient();
  const generationModels = new Map<string, { purpose: 'generation'; providerId: string; modelId: string; thinkingLevel: 'unknown' }>();
  const scenarioResults: EvalScenarioArtifact[] = [];

  for (const scenario of selected) {
    process.stdout.write(`Running ${scenario.case_id}...\n`);
    const samples = [];
    for (let index = 0; index < repeat; index += 1) {
      const sampleStarted = Date.now();
      try {
        const created = await api.json<{ generationRun: OutlineRun }>('/classroom-generation-runs', {
          method: 'POST',
          body: JSON.stringify({
            requirements: scenario.requirement,
            context: scenario.pdfTextSample ? { sourceText: scenario.pdfTextSample } : {},
          }),
        });
        const run = await waitForOutline(api, created.generationRun.id, 5 * 60_000);
        if (!run.outline || run.status !== 'completed') {
          samples.push({
            index,
            status: 'invalid' as const,
            durationMs: Date.now() - sampleStarted,
            errorCode: run.error?.code ?? 'outline_generation_failed',
            detail: `Generation Run ended with ${run.status}`,
          });
          continue;
        }
        if (run.model) {
          generationModels.set(`${run.model.providerId}:${run.model.modelId}`, {
            purpose: 'generation',
            ...run.model,
            thinkingLevel: 'unknown',
          });
        }
        const judged = await judge.complete({
          model: judgeModel,
          system: JUDGE_SYSTEM_PROMPT,
          prompt: `Requirement: ${JSON.stringify(scenario.requirement)}\n\nGenerated directive: ${JSON.stringify(run.outline.languageDirective)}\n\nGround truth: ${JSON.stringify(scenario.ground_truth)}`,
          maxTokens: 800,
        });
        const verdict = parseJudgeJson(judged.text, judgeSchema);
        if (!verdict.ok) {
          samples.push({
            index,
            status: 'invalid' as const,
            durationMs: Date.now() - sampleStarted,
            errorCode: verdict.errorCode,
            detail: verdict.detail,
            model: { purpose: 'judge' as const, ...judgeModel },
            usage: judged.usage,
          });
          continue;
        }
        samples.push({
          index,
          status: verdict.value.pass ? 'passed' as const : 'failed' as const,
          durationMs: Date.now() - sampleStarted,
          detail: verdict.value.reason,
          metrics: { outlinesCount: run.outline.outlines.length },
          model: { purpose: 'judge' as const, ...judgeModel },
          usage: judged.usage,
        });
      } catch {
        samples.push({
          index,
          status: 'invalid' as const,
          durationMs: Date.now() - sampleStarted,
          errorCode: 'eval_execution_failed',
          detail: 'Generation API or judge call failed; inspect local service logs',
        });
      }
    }
    const summary = summarizeSamples(samples as EvalSample[], {
      minimumUsableSamples: repeat,
      passThreshold,
    });
    scenarioResults.push({ id: scenario.case_id, status: summary.status, summary, samples });
  }

  const allSamples = scenarioResults.flatMap((scenario) => scenario.samples.map((sample) => ({
    status: sample.status,
    ...(sample.errorCode ? { errorCode: sample.errorCode } : {}),
  }))) as EvalSample[];
  const aggregate = summarizeSamples(allSamples, {
    minimumUsableSamples: repeat * selected.length,
    passThreshold,
  });
  const status = scenarioResults.some((scenario) => scenario.status === 'invalid')
    ? 'invalid' as const
    : scenarioResults.every((scenario) => scenario.status === 'passed')
      ? 'passed' as const
      : 'failed' as const;
  const artifact = createRunArtifact({
    suite: 'chalkboard/outline-language',
    phase: 'chalkboard-eval',
    startedAt,
    completedAt: new Date().toISOString(),
    status,
    summary: { ...aggregate, status },
    provenance,
    models: [...generationModels.values(), { purpose: 'judge', ...judgeModel }],
    scenarios: scenarioResults,
  });
  const runDirectory = await createRunDirectory(args['output-dir']!, { suite: artifact.suite, startedAt });
  const resultPath = await writeRunArtifact(runDirectory, artifact);
  await writeFile(resolve(runDirectory, 'report.md'), renderReport(artifact), 'utf8');
  process.stdout.write(`Result: ${resultPath}\nStatus: ${status}\n`);
  if (status !== 'passed') process.exitCode = 1;
}

async function waitForOutline(
  api: AuthenticatedEvalApiClient,
  runId: string,
  timeoutMs: number,
): Promise<OutlineRun> {
  const deadline = Date.now() + timeoutMs;
  let latest: OutlineRun | null = null;
  while (Date.now() < deadline) {
    latest = (await api.json<{ generationRun: OutlineRun }>(`/classroom-generation-runs/${runId}`)).generationRun;
    if (latest.outline || ['completed', 'failed', 'aborted'].includes(latest.status)) return latest;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
  throw new Error(`Timed out waiting for outline ${runId}; last status=${latest?.status ?? 'unknown'}`);
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function renderReport(artifact: ReturnType<typeof createRunArtifact>): string {
  const lines = [
    '# Chalkboard Outline Language Eval',
    '',
    `- Status: **${artifact.status}**`,
    `- Pass rate: ${artifact.summary?.passRate === null ? 'n/a' : `${Math.round((artifact.summary?.passRate ?? 0) * 100)}%`}`,
    `- Invalid samples: ${artifact.summary?.invalidSamples ?? 0}`,
    '',
    '| Scenario | Status | Pass rate | Judge detail |',
    '|---|---|---:|---|',
  ];
  for (const scenario of artifact.scenarios) {
    const detail = scenario.samples[0]?.detail?.replaceAll('|', '\\|') ?? '';
    lines.push(`| ${scenario.id} | ${scenario.status} | ${scenario.summary?.passRate === null ? 'n/a' : `${Math.round((scenario.summary?.passRate ?? 0) * 100)}%`} | ${detail} |`);
  }
  return `${lines.join('\n')}\n`;
}
