import { getDb } from '../db/client';
import { createAgentSettingsDal, createCustomProvidersDal } from '../db/dal';
import { decrypt } from '../security/credential-encryption';
import {
  createModelCatalog,
  parseModelThinkingLevel,
  type CustomOpenAiModel,
  type ModelSelection,
} from '../providers/llm/model-catalog';
import { DrizzleCredentialStore } from '../providers/llm/credential-store';

export async function createUserModelCatalog(userId: string) {
  const db = getDb();
  const credentials = new DrizzleCredentialStore(db, userId);
  const customProviders = await createCustomProvidersDal(db).list(userId);
  return createModelCatalog({
    credentials,
    customProviders: customProviders
      .filter((provider) => provider.enabled)
      .map((provider) => ({
        id: provider.id,
        name: provider.name,
        baseUrl: provider.baseUrl,
        models: parseCustomModels(provider.modelIds),
        ...(provider.apiKeyEnc ? { apiKey: decrypt(provider.apiKeyEnc) } : {}),
      })),
  });
}

function parseCustomModels(value: unknown): CustomOpenAiModel[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((model) => {
    if (typeof model === 'string') {
      return [{ id: model, name: model, reasoning: false, input: ['text', 'image'], contextWindow: 128_000, maxTokens: 8_192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }];
    }
    if (!model || typeof model !== 'object') return [];
    const candidate = model as Record<string, unknown>;
    if (typeof candidate.id !== 'string' || typeof candidate.name !== 'string') return [];
    const cost = candidate.cost && typeof candidate.cost === 'object' ? candidate.cost as Record<string, unknown> : {};
    return [{
      id: candidate.id,
      name: candidate.name,
      reasoning: candidate.reasoning === true,
      input: (Array.isArray(candidate.input) && candidate.input.includes('image') ? ['text', 'image'] : ['text']) as ('text' | 'image')[],
      contextWindow: typeof candidate.contextWindow === 'number' ? candidate.contextWindow : 128_000,
      maxTokens: typeof candidate.maxTokens === 'number' ? candidate.maxTokens : 8_192,
      cost: {
        input: typeof cost.input === 'number' ? cost.input : 0,
        output: typeof cost.output === 'number' ? cost.output : 0,
        cacheRead: typeof cost.cacheRead === 'number' ? cost.cacheRead : 0,
        cacheWrite: typeof cost.cacheWrite === 'number' ? cost.cacheWrite : 0,
      },
    }];
  });
}

export async function savedModel(userId: string): Promise<ModelSelection | undefined> {
  const settings = await createAgentSettingsDal(getDb()).get(userId);
  if (!settings?.defaultProviderId || !settings.defaultModelId) return;
  return {
    providerId: settings.defaultProviderId,
    modelId: settings.defaultModelId,
    thinkingLevel: parseModelThinkingLevel(settings.defaultThinkingLevel),
  };
}

export async function selectModel(
  userId: string,
  requested?: ModelSelection,
): Promise<{ catalog: Awaited<ReturnType<typeof createUserModelCatalog>>; model: ModelSelection }> {
  const catalog = await createUserModelCatalog(userId);
  const model = requested ?? await savedModel(userId);
  if (model) return { catalog, model };

  const available = await catalog.getAvailableModels();
  const preferred = available.find(
    (model) => model.providerId === 'deepseek' && model.id === 'deepseek-flash',
  ) ?? available[0];
  if (!preferred) throw new Error('No configured model is available');
  return {
    catalog,
    model: { providerId: preferred.providerId, modelId: preferred.id, thinkingLevel: 'off' },
  };
}
