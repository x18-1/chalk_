import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';

const statusSchema = z.enum(['passed', 'failed', 'invalid', 'skipped']);
const measuredStatusSchema = z.enum(['passed', 'failed', 'invalid']);

const sampleSummarySchema = z.object({
  status: measuredStatusSchema,
  totalSamples: z.number().int().nonnegative(),
  usableSamples: z.number().int().nonnegative(),
  passedSamples: z.number().int().nonnegative(),
  failedSamples: z.number().int().nonnegative(),
  invalidSamples: z.number().int().nonnegative(),
  passRate: z.number().min(0).max(1).nullable(),
  reason: z.string().min(1),
}).strict();

const modelSchema = z.object({
  purpose: z.enum(['generation', 'director', 'participant', 'judge', 'vlm']),
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  thinkingLevel: z.enum(['unknown', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
}).strict();

const provenanceSchema = z.object({
  sourceRepository: z.literal('OpenMAIC'),
  sourceCommit: z.string().regex(/^[0-9a-f]{40}$/),
  sourceLicense: z.literal('MIT'),
  sourcePaths: z.array(z.string().min(1)).min(1),
  scenarioDigest: z.string().regex(/^[0-9a-f]{64}$/),
  adaptationNotes: z.array(z.string().min(1)).min(1),
}).strict();

const sampleSchema = z.object({
  index: z.number().int().nonnegative(),
  status: measuredStatusSchema,
  durationMs: z.number().int().nonnegative(),
  errorCode: z.string().min(1).optional(),
  metrics: z.record(z.string(), z.number().finite().nullable()).optional(),
  detail: z.string().optional(),
  model: modelSchema.optional(),
  usage: z.object({
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
    cacheRead: z.number().nonnegative(),
    cacheWrite: z.number().nonnegative(),
    reasoning: z.number().nonnegative().optional(),
    totalTokens: z.number().nonnegative(),
    cost: z.object({
      input: z.number().nonnegative(),
      output: z.number().nonnegative(),
      cacheRead: z.number().nonnegative(),
      cacheWrite: z.number().nonnegative(),
      total: z.number().nonnegative(),
      totalFromProvider: z.boolean().optional(),
    }).strict(),
  }).strict().optional(),
}).strict();

const scenarioSchema = z.object({
  id: z.string().min(1),
  status: statusSchema,
  summary: sampleSummarySchema.optional(),
  samples: z.array(sampleSchema),
  metrics: z.record(z.string(), z.number().finite().nullable()).optional(),
  reason: z.string().optional(),
  artifacts: z.array(z.string().min(1)).optional(),
}).strict();

const runArtifactSchema = z.object({
  schemaVersion: z.literal(1),
  suite: z.string().min(1),
  phase: z.literal('chalkboard-eval'),
  startedAt: z.iso.datetime(),
  completedAt: z.iso.datetime(),
  status: statusSchema,
  summary: sampleSummarySchema.nullable(),
  provenance: provenanceSchema,
  models: z.array(modelSchema),
  scenarios: z.array(scenarioSchema),
}).strict();

export type EvalRunArtifact = z.infer<typeof runArtifactSchema>;
export type EvalScenarioArtifact = z.infer<typeof scenarioSchema>;

export function createRunArtifact(input: Omit<EvalRunArtifact, 'schemaVersion'>): EvalRunArtifact {
  return runArtifactSchema.parse({ schemaVersion: 1, ...input });
}

export function digestScenarioData(data: unknown): string {
  return createHash('sha256').update(stableJson(data)).digest('hex');
}

export async function createRunDirectory(
  rootDirectory: string,
  input: { suite: string; startedAt: string },
): Promise<string> {
  const suitePart = input.suite.replaceAll(/[^a-zA-Z0-9._-]+/g, '-');
  const timestampPart = input.startedAt.replaceAll(':', '-').replaceAll('.', '-');
  const directory = resolve(rootDirectory, suitePart, timestampPart);
  await mkdir(directory, { recursive: true });
  return directory;
}

export async function writeRunArtifact(directory: string, artifact: EvalRunArtifact): Promise<string> {
  const validated = runArtifactSchema.parse(artifact);
  const resultPath = resolve(directory, 'result.json');
  await writeFile(resultPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  return resultPath;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
