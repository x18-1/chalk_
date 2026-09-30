import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

import { createChalkEvalModelClient } from '../../shared/chalk-model-client.js';
import { parseEvalModelSelection, parseRate } from '../../shared/config.js';
import {
  createRunArtifact,
  createRunDirectory,
  digestScenarioData,
  writeRunArtifact,
  type EvalScenarioArtifact,
} from '../../shared/run-artifact.js';
import { summarizeSamples, type EvalSample } from '../../shared/sample-verdict.js';
import { loadWhiteboardScenarios, selectDefaultWhiteboardScenarios } from '../fixtures.js';
import { CHALKBOARD_EVAL_PROVENANCE } from '../provenance.js';
import {
  parseWhiteboardVlmScore,
  WHITEBOARD_VLM_RUBRIC,
  whiteboardScorePasses,
} from './scorer.js';

const suiteDirectory = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    scenario: { type: 'string' },
    screenshot: { type: 'string' },
    'screenshots-dir': { type: 'string' },
    'overall-threshold': { type: 'string', default: '0.7' },
    'critical-threshold': { type: 'string', default: '0.6' },
    'output-dir': { type: 'string', default: resolve(suiteDirectory, '../../runs') },
  },
  allowPositionals: false,
});
const overallThreshold = parseRate(args['overall-threshold']!, 'overall-threshold') * 10;
const criticalThreshold = parseRate(args['critical-threshold']!, 'critical-threshold') * 10;
const allScenarios = await loadWhiteboardScenarios();
const selected = args.scenario
  ? allScenarios.filter((scenario) => scenario.id === args.scenario)
  : selectDefaultWhiteboardScenarios(allScenarios);
if (selected.length === 0) throw new Error(`No whiteboard scenario matched ${args.scenario ?? 'default math gate'}`);
if (args.screenshot && selected.length !== 1) throw new Error('--screenshot requires exactly one --scenario');

const startedAt = new Date().toISOString();
const provenance = {
  ...CHALKBOARD_EVAL_PROVENANCE,
  sourcePaths: [
    'eval/whiteboard-layout/scenarios/*.json',
    'eval/whiteboard-layout/scorer.ts',
  ],
  scenarioDigest: digestScenarioData(selected),
  adaptationNotes: [
    'All migrated fixtures are preserved; the default Chalk gate selects only math-tagged scenarios.',
    'VLM calls use Chalk pi-ai image input and strict score ranges; malformed scoring is invalid.',
    'This runner scores screenshots captured from the real Chalk classroom UI; it does not add an eval-only production route.',
  ],
};

if (args['dry-run']) {
  const artifact = createRunArtifact({
    suite: 'chalkboard/whiteboard-layout',
    phase: 'chalkboard-eval',
    startedAt,
    completedAt: new Date().toISOString(),
    status: 'skipped',
    summary: null,
    provenance,
    models: [],
    scenarios: selected.map((scenario) => ({
      id: scenario.id,
      status: 'skipped',
      samples: [],
      reason: `Validated fixture with ${scenario.turns.length} turns`,
    })),
  });
  process.stdout.write(`${JSON.stringify(artifact, null, 2)}\n`);
} else {
  if (!args.screenshot && !args['screenshots-dir']) {
    throw new Error('Provide --screenshot with --scenario, or --screenshots-dir containing <scenario-id>.png files');
  }
  const vlmModel = parseEvalModelSelection(
    requiredEnv('CHALK_EVAL_VLM_MODEL'),
    process.env.CHALK_EVAL_VLM_THINKING ?? 'off',
  );
  const vlm = createChalkEvalModelClient();
  const scenarioResults: EvalScenarioArtifact[] = [];
  let expectedSamples = 0;
  for (const scenario of selected) {
    try {
      const screenshotPaths = await resolveScreenshots(scenario.id);
      expectedSamples += screenshotPaths.length;
      const samples = [];
      for (const [index, screenshotPath] of screenshotPaths.entries()) {
        const started = Date.now();
        try {
          const image = await readFile(screenshotPath);
          const response = await vlm.complete({
            model: vlmModel,
            system: 'You are a strict classroom whiteboard visual evaluator.',
            prompt: `${WHITEBOARD_VLM_RUBRIC}\n\nScenario: ${scenario.name}\nTeaching interaction: ${scenario.description}`,
            images: [{ data: image.toString('base64'), mimeType: mimeType(screenshotPath) }],
            maxTokens: 3_000,
            timeoutMs: 120_000,
          });
          const parsed = parseWhiteboardVlmScore(response.text);
          if (!parsed.ok) {
            samples.push({
              index,
              status: 'invalid' as const,
              durationMs: response.durationMs,
              errorCode: parsed.errorCode,
              detail: parsed.detail,
              model: { purpose: 'vlm' as const, ...vlmModel },
              usage: response.usage,
            });
            continue;
          }
          const passed = whiteboardScorePasses(parsed.value, { overallThreshold, criticalThreshold });
          samples.push({
            index,
            status: passed ? 'passed' as const : 'failed' as const,
            durationMs: response.durationMs,
            detail: parsed.value.issues.join('; '),
            metrics: {
              readability: parsed.value.readability.score,
              overlap: parsed.value.overlap.score,
              renderingCorrectness: parsed.value.rendering_correctness.score,
              contentCompleteness: parsed.value.content_completeness.score,
              layoutLogic: parsed.value.layout_logic.score,
              overall: parsed.value.overall,
            },
            model: { purpose: 'vlm' as const, ...vlmModel },
            usage: response.usage,
          });
        } catch {
          samples.push({
            index,
            status: 'invalid' as const,
            durationMs: Date.now() - started,
            errorCode: 'screenshot_or_vlm_failed',
            detail: 'Screenshot read or VLM call failed; inspect local service logs',
          });
        }
      }
      const summary = summarizeSamples(samples as EvalSample[], {
        minimumUsableSamples: screenshotPaths.length,
        passThreshold: 1,
      });
      scenarioResults.push({
        id: scenario.id,
        status: summary.status,
        summary,
        samples,
        metrics: meanMetrics(samples),
        artifacts: screenshotPaths,
      });
    } catch {
      expectedSamples += 1;
      const sample = {
        index: 0,
        status: 'invalid' as const,
        durationMs: 0,
        errorCode: 'screenshot_discovery_failed',
        detail: 'Screenshot directory could not be read',
      };
      scenarioResults.push({
        id: scenario.id,
        status: 'invalid',
        summary: summarizeSamples([sample], {
          minimumUsableSamples: 1,
          passThreshold: 1,
        }),
        samples: [sample],
      });
    }
  }
  const allSamples = scenarioResults.flatMap((scenario) => scenario.samples.map((sample) => ({
    status: sample.status,
    ...(sample.errorCode ? { errorCode: sample.errorCode } : {}),
  }))) as EvalSample[];
  const aggregate = summarizeSamples(allSamples, {
    minimumUsableSamples: expectedSamples,
    passThreshold: 1,
  });
  const status = scenarioResults.some((scenario) => scenario.status === 'invalid')
    ? 'invalid' as const
    : scenarioResults.every((scenario) => scenario.status === 'passed')
      ? 'passed' as const
      : 'failed' as const;
  const artifact = createRunArtifact({
    suite: 'chalkboard/whiteboard-layout',
    phase: 'chalkboard-eval',
    startedAt,
    completedAt: new Date().toISOString(),
    status,
    summary: { ...aggregate, status },
    provenance,
    models: [{ purpose: 'vlm', ...vlmModel }],
    scenarios: scenarioResults,
  });
  const runDirectory = await createRunDirectory(args['output-dir']!, { suite: artifact.suite, startedAt });
  const resultPath = await writeRunArtifact(runDirectory, artifact);
  await writeFile(resolve(runDirectory, 'report.md'), renderReport(artifact), 'utf8');
  process.stdout.write(`Result: ${resultPath}\nStatus: ${status}\n`);
  if (status !== 'passed') process.exitCode = 1;
}

async function resolveScreenshots(scenarioId: string): Promise<string[]> {
  if (args.screenshot) return [resolve(args.screenshot)];
  const directory = resolve(args['screenshots-dir']!);
  const checkpointPrefix = `${scenarioId}-turn-`;
  const checkpoints = (await readdir(directory))
    .filter((file) => file.startsWith(checkpointPrefix) && /\.(?:png|jpe?g|webp)$/iu.test(file))
    .sort((left, right) => turnNumber(left) - turnNumber(right));
  return checkpoints.length > 0
    ? checkpoints.map((file) => resolve(directory, file))
    : [resolve(directory, `${scenarioId}.png`)];
}

function turnNumber(file: string): number {
  return Number(file.match(/-turn-(\d+)/u)?.[1] ?? Number.MAX_SAFE_INTEGER);
}

function meanMetrics(samples: Array<{ status: string; metrics?: Record<string, number> }>) {
  const usable = samples.filter((sample) => sample.status !== 'invalid' && sample.metrics);
  if (usable.length === 0) return undefined;
  const keys = Object.keys(usable[0]!.metrics!);
  return Object.fromEntries(keys.map((key) => [
    key,
    usable.reduce((total, sample) => total + (sample.metrics?.[key] ?? 0), 0) / usable.length,
  ]));
}

function mimeType(path: string): string {
  const extension = extname(path).toLowerCase();
  if (extension === '.png') return 'image/png';
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg';
  if (extension === '.webp') return 'image/webp';
  throw new Error(`Unsupported screenshot type: ${extension || '<none>'}`);
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function renderReport(artifact: ReturnType<typeof createRunArtifact>): string {
  const lines = [
    '# Chalkboard Whiteboard Layout Eval', '',
    `- Status: **${artifact.status}**`,
    `- Invalid samples: ${artifact.summary?.invalidSamples ?? 0}`, '',
    '| Scenario | Status | Overall | Overlap | Rendering | Screenshot |',
    '|---|---|---:|---:|---:|---|',
  ];
  for (const scenario of artifact.scenarios) {
    lines.push(`| ${scenario.id} | ${scenario.status} | ${scenario.metrics?.overall ?? 'n/a'} | ${scenario.metrics?.overlap ?? 'n/a'} | ${scenario.metrics?.renderingCorrectness ?? 'n/a'} | ${scenario.artifacts?.[0] ?? ''} |`);
  }
  return `${lines.join('\n')}\n`;
}
