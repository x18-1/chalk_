import { randomUUID } from 'node:crypto';
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

import { AuthenticatedEvalApiClient } from '../../shared/authenticated-api-client.js';
import { loadWhiteboardScenarios, selectDefaultWhiteboardScenarios } from '../fixtures.js';

type GenerationRun = {
  id: string;
  draftId: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'aborted';
  candidateVersion: string | null;
  outline: {
    languageDirective: string;
    courseTitle: string;
    outlines: Array<{ id: string; type: string; title: string; order: number }>;
  } | null;
  scenes: Array<{ outlineId: string; status: string; phase: string; order: number }>;
  previewReady: boolean;
  error: { code: string } | null;
};

const suiteDirectory = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({
  options: {
    scenario: { type: 'string' },
    'generation-run': { type: 'string' },
    'output-dir': { type: 'string', default: resolve(suiteDirectory, '../../runs/whiteboard-screenshots') },
    headed: { type: 'boolean', default: false },
  },
  allowPositionals: false,
});
const apiUrl = requiredEnv('CHALK_EVAL_API_URL').replace(/\/$/, '');
const webUrl = requiredEnv('CHALK_EVAL_WEB_URL').replace(/\/$/, '');
const email = requiredEnv('CHALK_EVAL_EMAIL');
const password = requiredEnv('CHALK_EVAL_PASSWORD');
const allScenarios = await loadWhiteboardScenarios();
const selected = args.scenario
  ? allScenarios.filter((scenario) => scenario.id === args.scenario)
  : selectDefaultWhiteboardScenarios(allScenarios);
if (selected.length === 0) throw new Error(`No whiteboard scenario matched ${args.scenario ?? 'default math gate'}`);
if (args['generation-run'] && selected.length !== 1) {
  throw new Error('--generation-run requires exactly one --scenario');
}

await mkdir(args['output-dir']!, { recursive: true });
const api = new AuthenticatedEvalApiClient(apiUrl);
await api.login(email, password);
const browser = await chromium.launch({ headless: !args.headed });

try {
  for (const scenario of selected) {
    let preview: GenerationRun;
    if (args['generation-run']) {
      process.stdout.write(`Reusing generated classroom ${args['generation-run']} for ${scenario.id}...\n`);
      preview = (await api.json<{ generationRun: GenerationRun }>(
        `/classroom-generation-runs/${args['generation-run']}`,
      )).generationRun;
    } else {
      process.stdout.write(`Generating classroom for ${scenario.id}...\n`);
      const created = await api.json<{ generationRun: GenerationRun }>('/classroom-generation-runs', {
        method: 'POST',
        body: JSON.stringify({ requirements: scenarioRequirements(scenario) }),
      });
      const outlined = await waitForRun(api, created.generationRun.id, (run) =>
        Boolean(run.outline && run.candidateVersion) || terminal(run), 5 * 60_000);
      if (!outlined.outline || !outlined.candidateVersion) {
        throw new Error(`${scenario.id}: outline failed (${outlined.error?.code ?? outlined.status})`);
      }
      const confirmed = await api.json<{ generationRun: GenerationRun }>(
        `/classroom-generation-runs/${outlined.id}/outline-revisions`, {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: randomUUID(),
          candidateVersion: outlined.candidateVersion,
          outline: outlined.outline,
        }),
      });
      preview = await waitForRun(
        api,
        confirmed.generationRun.id,
        (run) => run.previewReady || terminal(run),
        15 * 60_000,
      );
    }
    if (!preview.previewReady) {
      throw new Error(`${scenario.id}: preview failed (${preview.error?.code ?? preview.status})`);
    }
    if (!preview.outline) throw new Error(`${scenario.id}: preview is missing its outline`);
    const courseTitle = preview.outline.courseTitle;

    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const page = await context.newPage();
    await page.goto(`${webUrl}/login`);
    await page.getByLabel('邮箱').fill(email);
    await page.getByLabel('密码').fill(password);
    await page.getByRole('button', { name: '进入 Chalk' }).click();
    await page.waitForURL(/\/chat(?:\?.*)?$/, { timeout: 20_000 });
    await page.goto(`${webUrl}/chalkboard?draft=${encodeURIComponent(preview.id)}`);
    await page.getByRole('heading', { name: courseTitle }).waitFor({ timeout: 30_000 });
    const input = page.getByLabel('写下你想追问的地方');
    await input.waitFor({ state: 'visible', timeout: 30_000 });
    await input.waitFor({ state: 'attached' });

    for (const [turnIndex, turn] of scenario.turns.entries()) {
      await input.waitFor({ state: 'visible', timeout: 30_000 });
      await input.fill(turn.userMessage);
      await input.press('Enter');
      await expect(input).toBeDisabled({ timeout: 15_000 });
      await expect(input).toBeEnabled({ timeout: 3 * 60_000 });

      if (turn.checkpoint || turnIndex === scenario.turns.length - 1) {
        const surface = page.getByRole('region', { name: '实时黑板' });
        if (!(await surface.isVisible())) {
          const openButton = page.getByRole('button', { name: /打开实时黑板/ });
          if (await openButton.isVisible()) await openButton.click();
        }
        await surface.waitFor({ state: 'visible', timeout: 30_000 });
        await expect(surface.locator('[data-chalkboard-type]')).not.toHaveCount(0, { timeout: 30_000 });
        const checkpointPath = resolve(args['output-dir']!, `${scenario.id}-turn-${turnIndex + 1}.png`);
        await surface.screenshot({ path: checkpointPath, animations: 'disabled' });
        if (turnIndex === scenario.turns.length - 1) {
          await copyFile(checkpointPath, resolve(args['output-dir']!, `${scenario.id}.png`));
        }
      }
    }
    await context.close();
    process.stdout.write(`Captured ${scenario.id}\n`);
  }
} finally {
  await browser.close();
}

async function waitForRun(
  api: AuthenticatedEvalApiClient,
  runId: string,
  predicate: (run: GenerationRun) => boolean,
  timeoutMs: number,
): Promise<GenerationRun> {
  const deadline = Date.now() + timeoutMs;
  let latest: GenerationRun | null = null;
  while (Date.now() < deadline) {
    latest = (await api.json<{ generationRun: GenerationRun }>(`/classroom-generation-runs/${runId}`)).generationRun;
    if (predicate(latest)) return latest;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_000));
  }
  throw new Error(`Timed out waiting for Generation Run ${runId}; last status=${latest?.status ?? 'unknown'}`);
}

function terminal(run: GenerationRun): boolean {
  return run.status === 'failed' || run.status === 'aborted';
}

function scenarioRequirements(scenario: typeof allScenarios[number]): string {
  return [
    `为学生生成一堂数学课堂，主题：${scenario.name}。`,
    scenario.description,
    '第一幕必须是包含核心概念的 slide，课堂成员应能在后续追问中使用实时黑板逐步板书。',
    `学生会依次追问：${scenario.turns.map((turn, index) => `${index + 1}. ${turn.userMessage}`).join('；')}`,
    '不要生成 PBL。',
  ].join('\n');
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}
