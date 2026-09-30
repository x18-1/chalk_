export type OutlineRun = {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'aborted';
  outline: { languageDirective: string; outlines: unknown[] } | null;
  model: { providerId: string; modelId: string } | null;
  error: { code: string } | null;
};

type OutlineApi = {
  json(path: string, init?: RequestInit): Promise<unknown>;
};

export async function waitForOutline(
  api: OutlineApi,
  runId: string,
  timeoutMs: number,
): Promise<OutlineRun> {
  const deadline = Date.now() + timeoutMs;
  let latest: OutlineRun | null = null;
  while (Date.now() < deadline) {
    const response = await api.json(`/classroom-generation-runs/${runId}`) as { generationRun: OutlineRun };
    latest = response.generationRun;
    if (latest.outline || ['completed', 'failed', 'aborted'].includes(latest.status)) return latest;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
  await api.json(`/classroom-generation-runs/${runId}/abort`, { method: 'POST' });
  throw new Error(`Timed out waiting for outline ${runId}; last status=${latest?.status ?? 'unknown'}`);
}
