import type { Api, Model } from '@earendil-works/pi-ai';

import { ApiError } from '../../http/errors';
import type { ClassroomDiscussionModel } from '../../modules/classroom-discussions/services/classroom-discussion-engine';
import { createDiscussionOutputParser } from '../../modules/classroom-discussions/services/classroom-discussion-output';
import { selectModel } from '../../agent/runtime-manager';

type SelectDiscussionModel = typeof selectModel;

const NON_TOOL_CALLING_MODEL_ID_PATTERN =
  /^(?:o1-mini|o1-preview|o1-2024-09-12|whisper|tts-|dall-e|gpt-image|text-embedding|embedding|rerank|babbage|davinci)/i;

const UNSUPPORTED_TOOLS_ERROR_PATTERN =
  /(?:does not support|not supported|unsupported)[^.\n]*(?:tool|function[_ ]call)|(?:tool|function[_ ]call)[^.\n]*(?:not supported|unsupported)/i;

export function assertDiscussionModelSupportsToolCalling(model: Model<Api>) {
  const metadata = model as Model<Api> & { type?: string; supportsTools?: boolean };
  const unsupportedType = typeof metadata.type === 'string' && metadata.type !== 'chat';
  const explicitlyDisabled = metadata.supportsTools === false;
  const knownNonToolModel = NON_TOOL_CALLING_MODEL_ID_PATTERN.test(model.id);

  if (unsupportedType || explicitlyDisabled || knownNonToolModel) {
    throw new ApiError(
      400,
      `当前模型 ${model.provider}/${model.id} 不支持原生工具调用（Tool Calling），无法运行多 Agent 课堂讨论。请切换支持工具调用的对话模型后重试。`,
      'CLASSROOM_DISCUSSION_MODEL_TOOLS_UNSUPPORTED',
    );
  }
}

export function isUnsupportedToolsProviderError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return UNSUPPORTED_TOOLS_ERROR_PATTERN.test(message);
}

export function createPiClassroomDiscussionModel(
  selectDiscussionModel: SelectDiscussionModel = selectModel,
): ClassroomDiscussionModel {
  return {
    async resolvePiLlm(userId) {
      const { catalog, model } = await selectDiscussionModel(userId);
      const llm = await catalog.resolveSelection(model);
      assertDiscussionModelSupportsToolCalling(llm.model);
      return {
        llm,
        providerId: model.providerId,
        modelId: model.modelId,
      };
    },

    async complete(userId, input) {
      const { catalog, model } = await selectDiscussionModel(userId);
      const selected = await catalog.resolveModel(model);
      const response = await catalog.completeSimple(
        model,
        {
          systemPrompt: input.system,
          messages: [{
            role: 'user',
            content: [{ type: 'text', text: input.user }],
            timestamp: Date.now(),
          }],
        },
        {
          maxTokens: Math.min(selected.maxTokens, 128),
          maxRetries: 1,
          timeoutMs: 30_000,
          signal: input.signal,
          ...(model.thinkingLevel === 'off' ? {} : { reasoning: model.thinkingLevel }),
        },
      );
      if (response.stopReason === 'error' || response.stopReason === 'aborted') {
        throw new ApiError(502, 'The classroom discussion Director failed', 'CLASSROOM_DISCUSSION_DIRECTOR_FAILED');
      }
      const text = response.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('')
        .trim();
      if (!text) {
        throw new ApiError(502, 'The classroom discussion Director returned no decision', 'CLASSROOM_DISCUSSION_DIRECTOR_INVALID');
      }
      return { text, providerId: model.providerId, modelId: model.modelId };
    },

    async *stream(userId, input) {
      const { catalog, model } = await selectDiscussionModel(userId);
      const selected = await catalog.resolveModel(model);
      const stream = await catalog.streamSimple(
        model,
        {
          systemPrompt: input.system,
          messages: input.messages.map((message) => ({
            role: 'user' as const,
            content: [{ type: 'text' as const, text: message.sender === 'agent'
              ? `[Agent ${message.agentName ?? message.agentId ?? 'Classroom Agent'}]: ${message.content}`
              : `[Student (Human)]: ${message.content}` }],
            timestamp: Date.now(),
          })),
        },
        {
          maxTokens: Math.min(selected.maxTokens, 1_600),
          maxRetries: 1,
          timeoutMs: 60_000,
          signal: input.signal,
          ...(model.thinkingLevel === 'off' ? {} : { reasoning: model.thinkingLevel }),
        },
      );
      const parser = createDiscussionOutputParser();
      for await (const event of stream) {
        if (event.type === 'text_delta') {
          for (const output of parser.push(event.delta)) yield output;
        } else if (event.type === 'error') {
          throw new ApiError(502, 'The classroom discussion participant failed', 'CLASSROOM_DISCUSSION_PARTICIPANT_FAILED');
        }
      }
      for (const output of parser.finish()) yield output;
      yield {
        type: 'done' as const,
        providerId: model.providerId,
        modelId: model.modelId,
      };
    },
  };
}

export const piClassroomDiscussionModel = createPiClassroomDiscussionModel();
