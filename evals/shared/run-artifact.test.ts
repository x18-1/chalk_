import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { createRunArtifact, createRunDirectory, writeRunArtifact } from './run-artifact.js';

describe('eval run artifacts', () => {
  it('writes a schema-versioned result with provenance and explicit quantification', async () => {
    const artifact = createRunArtifact({
      suite: 'chalkboard/outline-language',
      phase: 'chalkboard-eval',
      startedAt: '2026-09-01T06:00:00.000Z',
      completedAt: '2026-09-01T06:01:00.000Z',
      status: 'passed',
      summary: {
        status: 'passed',
        totalSamples: 2,
        usableSamples: 2,
        passedSamples: 2,
        failedSamples: 0,
        invalidSamples: 0,
        passRate: 1,
        reason: '2/2 passed',
      },
      provenance: {
        sourceRepository: 'OpenMAIC',
        sourceCommit: '1466a55eef9e31e229a0e2e60a0811020d7b06e2',
        sourceLicense: 'MIT',
        sourcePaths: ['eval/outline-language'],
        scenarioDigest: 'a'.repeat(64),
        adaptationNotes: ['Uses Chalk Provider adapter.'],
      },
      models: [{ purpose: 'judge', providerId: 'test', modelId: 'judge', thinkingLevel: 'off' }],
      scenarios: [{
        id: 'case-1',
        status: 'passed',
        samples: [{
          index: 0,
          status: 'passed',
          durationMs: 100,
          usage: {
            input: 20,
            output: 10,
            cacheRead: 0,
            cacheWrite: 0,
            reasoning: 7,
            totalTokens: 30,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        }],
      }],
    });

    const directory = await createRunDirectory(resolve(tmpdir(), 'chalk-eval-artifact-test'), {
      suite: artifact.suite,
      startedAt: artifact.startedAt,
    });
    const resultPath = await writeRunArtifact(directory, artifact);
    const written = JSON.parse(await readFile(resultPath, 'utf8')) as Record<string, unknown>;

    expect(written).toMatchObject({
      schemaVersion: 1,
      suite: 'chalkboard/outline-language',
      status: 'passed',
      summary: { passRate: 1, invalidSamples: 0 },
      provenance: { sourceRepository: 'OpenMAIC', sourceLicense: 'MIT' },
      scenarios: [{ samples: [{ usage: { reasoning: 7 } }] }],
    });
  });
});
