import {
  createAgentRuntime,
  createRuntimeTelemetryContext,
  createSubagentTool,
  createReadSkillTool,
  ToolRegistry,
  currentRun,
  ForegroundSubagentExecutor,
  McpManager,
  ToolErrorChannel,
  type AgentRuntime,
  type RuntimeSession,
  type RuntimeTelemetryOptions,
  type SessionRepository,
  type ToolApprovalMode,
} from '@chalk/agent-harness';

import { getDb } from '../db/client';
import {
  createAgentRunObservationsDal,
  createSubagentRunsDal,
  createToolApprovalsDal,
  createToolSettingsDal,
} from '../db/dal';
import { createAgentRunsDal } from '../db/dal/agent-runs';
import { PROMPT_IDS, buildPrompt } from '../prompts';
import type { ModelSelection } from '../providers/llm/model-catalog';
import { ApprovalBroker } from './approval-broker';
import { createTeachingContext } from './context/teaching-context';
import { runtimeTelemetry } from './telemetry';
import { selectModel } from './user-models';
import { loadUserTools, type ToolMount } from './user-tools';

export type RuntimeEntry = {
  runId?: string;
  ownerId: string;
  runtime: AgentRuntime;
  session: RuntimeSession;
  approvals: ApprovalBroker;
  mcp: McpManager;
  model: ModelSelection;
  systemPrompt: string;
  knowledgeBaseId?: string;
};

type HarnessInput = {
  userId: string;
  conversation: { id: string; sessionId: string; sessionFilePath?: string | null };
  requestedModel?: ModelSelection;
  sessions: SessionRepository;
  options: ToolMount;
  toolApprovalTimeoutMs: number;
};

export async function createHarness(input: HarnessInput): Promise<RuntimeEntry> {
  const { userId, conversation, requestedModel, sessions, options } = input;
  const db = getDb();
  const session = await sessions.open(userId, conversation.sessionId, conversation.sessionFilePath ?? undefined);
  const { catalog, model } = await selectModel(userId, requestedModel);
  const llm = await catalog.resolveSelection(model);
  const approvals = new ApprovalBroker(userId, createToolApprovalsDal(db), input.toolApprovalTimeoutMs);
  const telemetry = createRuntimeTelemetryContext(runtimeTelemetry);
  const observations = createAgentRunObservationsDal(db);
  const subagents = createSubagentRunsDal(db);
  const compaction = { systemPrompt: buildPrompt(PROMPT_IDS.CHAT_COMPACTION, {}).system };

  function observe(sessionId: string, promptId: string, promptRevision: string): RuntimeTelemetryOptions {
    const modelInfo = { modelProviderId: model.providerId, modelId: model.modelId };
    return {
      context: telemetry,
      attributes: {
        ownerId: userId,
        sessionId,
        conversationId: conversation.id,
        ...modelInfo,
        thinkingLevel: model.thinkingLevel,
        promptId,
        promptRevision,
      },
      async onRunFinished(observation) {
        await observations.record(userId, {
          conversationId: conversation.id, sessionId, ...modelInfo, observation,
        });
      },
    };
  }

  const mcp = new McpManager([], { telemetry });
  try {
    const { registry, memory, skills } = await loadUserTools(userId, mcp, options);
    const toolSettings = await createToolSettingsDal(db).list(userId);
    const toolOverrides = new Map(toolSettings.map((setting) => [setting.toolName, setting]));
    const readSetting = toolOverrides.get('read_skill');
    const canRead = readSetting?.enabled ?? true;
    // A second approval cannot be delegated to a child that has no student UI.
    const delegable = canRead && readSetting?.approval !== 'always' ? skills.enabled : new Set<string>();
    const skillsPrompt = canRead ? skills.manifest : '';

    const childExecutor = new ForegroundSubagentExecutor({
      sessions,
      telemetry,
      audit: {
        async started(input) {
          if (!input.context.conversationId) return undefined;
          const row = await subagents.start(userId, {
            conversationId: input.context.conversationId,
            parentSessionId: input.context.parentSessionId,
            childSessionId: input.childSessionId,
            timeoutMs: input.timeoutMs,
            modelProviderId: model.providerId,
            modelId: model.modelId,
          });
          return { id: row.id };
        },
        async finished(input) {
          if (!input.id) return;
          await subagents.finish(userId, input.id, {
            status: input.result.status,
            error: input.result.error ?? null,
          });
        },
      },
      createRuntime: ({ session: child, skills: granted = [] }) => {
        const promptId = granted.length ? PROMPT_IDS.CHAT_SKILLED_SUBAGENT : PROMPT_IDS.CHAT_SUBAGENT;
        const prompt = buildPrompt(promptId, {});
        const childTools = new ToolRegistry();
        const errors = new ToolErrorChannel();
        if (granted.length) {
          const allowed = new Set(granted.filter((name) => delegable.has(name)));
          const read = createReadSkillTool(skills.resolveSkill, allowed);
          childTools.register({ ...read, description: read.description + ' Allowed names: ' + JSON.stringify([...allowed]) });
        }
        return createAgentRuntime({
          session: child,
          llm,
          compaction,
          systemPrompt: prompt.system,
          tools: childTools.createAgentTools({
            context: { ownerId: userId, sessionId: child.descriptor.id, conversationId: conversation.id },
            telemetry, errorChannel: errors,
          }),
          toolErrorChannel: errors,
          telemetry: observe(child.descriptor.id, promptId, prompt.revision),
        });
      },
    });
    registry.register(createSubagentTool(childExecutor, delegable));
    const toolErrorChannel = new ToolErrorChannel();
    const tools = registry.createAgentTools({
      context: { ownerId: userId, sessionId: conversation.sessionId, conversationId: conversation.id },
      telemetry,
      approval: approvals,
      executionStore: createAgentRunsDal(db),
      enabledToolNames: new Set(
        registry.list()
          .filter((tool) => toolOverrides.get(tool.name)?.enabled ?? tool.defaultEnabled)
          .map((tool) => tool.name),
      ),
      approvalModes: new Map(
        toolSettings.map((setting) => [setting.toolName, setting.approval as ToolApprovalMode]),
      ),
      errorChannel: toolErrorChannel,
    });
    const prompt = buildPrompt(PROMPT_IDS.CHAT_MAIN, { skillsPrompt });
    const runtime = await createAgentRuntime({
      session,
      llm,
      compaction,
      context: createTeachingContext(memory, userId),
      systemPrompt: prompt.system,
      tools,
      limits: { maxDurationMs: 1_800_000, maxTurns: 48 },
      telemetry: observe(session.descriptor.id, PROMPT_IDS.CHAT_MAIN, prompt.revision),
      toolErrorChannel,
    });
    return {
      runId: currentRun()?.id, ownerId: userId, runtime, session, approvals, mcp, model,
      systemPrompt: prompt.system, knowledgeBaseId: options.knowledgeBaseId,
    };
  } catch (error) {
    await mcp.close();
    throw error;
  }
}
