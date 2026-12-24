export type EvalModelSelection = {
  providerId: string;
  modelId: string;
  thinkingLevel: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
};

type EvalReasoningLevel = Exclude<EvalModelSelection['thinkingLevel'], 'off'>;

export type EvalImage = { data: string; mimeType: string };

type EvalModelRequestBase = {
  model: EvalModelSelection;
  system: string;
  images?: readonly EvalImage[];
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type EvalModelRequest = EvalModelRequestBase & (
  | { prompt: string; prompts?: never }
  | { prompts: readonly string[]; prompt?: never }
);

type EvalUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning?: number;
  totalTokens: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
    totalFromProvider?: boolean;
  };
};

type CatalogLike = {
  resolveModel(ref: { providerId: string; modelId: string }): Promise<{
    input: readonly string[];
    maxTokens: number;
  }>;
  completeSimple(
    ref: { providerId: string; modelId: string },
    context: {
      systemPrompt: string;
      messages: Array<{
        role: 'user';
        content: Array<
          | { type: 'text'; text: string }
          | { type: 'image'; data: string; mimeType: string }
        >;
        timestamp: number;
      }>;
    },
    options: {
      maxTokens: number;
      maxRetries: number;
      timeoutMs: number;
      signal?: AbortSignal;
      reasoning?: EvalReasoningLevel;
      temperature: number;
    },
  ): Promise<{
    content: Array<{ type: string; text?: string }>;
    stopReason: string;
    usage: EvalUsage;
  }>;
};

export function createEvalModelClient(
  catalog: CatalogLike,
  limits: { maxTokens?: number; timeoutMs?: number } = {},
) {
  return {
    async complete(request: EvalModelRequest) {
      const ref = {
        providerId: request.model.providerId,
        modelId: request.model.modelId,
      };
      const model = await catalog.resolveModel(ref);
      if (request.images?.length && !model.input.includes('image')) {
        throw new Error(`${ref.providerId}/${ref.modelId} does not accept image input`);
      }
      const prompts = 'prompts' in request ? request.prompts : [request.prompt];
      if (!prompts?.length || prompts.some((prompt) => !prompt.trim())) {
        throw new Error('Eval model requires one or more non-empty prompts');
      }
      const startedAt = Date.now();
      const response = await catalog.completeSimple(
        ref,
        {
          systemPrompt: request.system,
          messages: prompts.map((prompt, index) => ({
            role: 'user' as const,
            content: [
              { type: 'text' as const, text: prompt },
              ...(index === prompts.length - 1
                ? (request.images ?? []).map((image) => ({ type: 'image' as const, ...image }))
                : []),
            ],
            timestamp: Date.now(),
          })),
        },
        {
          maxTokens: Math.min(limits.maxTokens ?? request.maxTokens ?? 3_000, model.maxTokens),
          maxRetries: 1,
          timeoutMs: limits.timeoutMs ?? request.timeoutMs ?? 60_000,
          temperature: 0,
          ...(request.signal ? { signal: request.signal } : {}),
          ...(request.model.thinkingLevel === 'off'
            ? {}
            : { reasoning: request.model.thinkingLevel }),
        },
      );
      if (response.stopReason === 'error' || response.stopReason === 'aborted') {
        throw new Error(`Eval model stopped with ${response.stopReason}`);
      }
      const text = response.content
        .filter((part) => part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('')
        .trim();
      if (!text) throw new Error('Eval model returned no text');
      return {
        text,
        providerId: ref.providerId,
        modelId: ref.modelId,
        durationMs: Date.now() - startedAt,
        usage: response.usage,
      };
    },
  };
}
