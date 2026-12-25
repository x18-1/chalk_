import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';

import { AuthModule } from './auth/auth-module';
import { AuthService } from './auth/auth.service';
import { registerAuthRoutes } from './auth/routes';
import { loadConfig, type ApiConfig } from './config';
import { getDb } from './db/client';
import { registerErrorHandler } from './http/errors';
import { registerChatRoutes } from './modules/chat/routes';
import { ChatService } from './modules/chat/services/chat.service';
import { registerConfigurationRoutes } from './modules/configuration/routes';
import { ProviderConfigurationService } from './modules/configuration/services/provider-configuration.service';
import { RuntimeConfigurationService } from './modules/configuration/services/runtime-configuration.service';
import { CapabilityConfigurationService } from './modules/configuration/services/capability-configuration.service';
import { SkillStoreService } from './modules/configuration/services/skill-store.service';
import { registerMcpRoutes } from './modules/mcp/routes';
import { McpServerService } from './modules/mcp/services/mcp-server.service';
import { registerTelemetryRoutes } from './modules/telemetry/routes';
import { TelemetryQueryService } from './modules/telemetry/services/telemetry-query.service';
import { registerUploadRoutes } from './modules/uploads/routes';
import {
  UploadService,
  type UploadObjectStorage,
} from './modules/uploads/services/upload.service';
import { registerAdminRoutes } from './modules/admin/routes';
import { UserAdministrationService } from './modules/admin/services/user-administration.service';
import { startToolApprovalRecovery } from './agent/approval-recovery';
import { configureAgentRuntime } from './agent/runtime-manager';
import { registerMediaRoutes } from './modules/media/routes';
import { MediaProviderService } from './modules/media/services/media-provider.service';
import { registerClassroomRoutes } from './modules/classrooms/routes';
import {
  ClassroomService,
  type ClassroomObjectStorage,
} from './modules/classrooms/services/classroom.service';
import { s3ClassroomObjectStorage } from './storage/s3';
import { validatePromptRegistry } from './prompts';
import { registerClassroomGenerationRoutes } from './modules/classroom-generation/routes';
import {
  ClassroomGenerationService,
  type ClassroomGenerationModel,
  type ClassroomGenerationWorkerOptions,
} from './modules/classroom-generation/services/classroom-generation.service';
import { AgentClassroomAuthoringService } from './modules/classroom-generation/services/agent-classroom-authoring.service';
import { piClassroomOutlineModel } from './providers/llm/classroom-outline-model';
import { registerLearningSessionRoutes } from './modules/learning-sessions/routes';
import { LearningSessionService } from './modules/learning-sessions/services/learning-session.service';
import { registerQuizAttemptRoutes } from './modules/quiz-attempts/routes';
import { QuizAttemptService } from './modules/quiz-attempts/services/quiz-attempt.service';
import { registerClassroomDiscussionRoutes } from './modules/classroom-discussions/routes';
import {
  ClassroomDiscussionService,
} from './modules/classroom-discussions/services/classroom-discussion.service';
import type { ClassroomDiscussionModel } from './modules/classroom-discussions/services/classroom-discussion-engine';
import { piClassroomDiscussionModel } from './providers/llm/classroom-discussion-model';
import { registerMemoryRoutes } from './modules/memory/routes';
import { MemoryService } from './modules/memory/services/memory.service';
import { MemoryConsolidationService } from './modules/memory/services/memory-consolidation.service';
import type { MemoryConsolidationModel } from './modules/memory/services/memory-consolidation.service';
import { piMemoryConsolidationModel } from './providers/llm/memory-consolidation-model';
import { MemoryConsolidationWorker } from './modules/memory/services/memory-consolidation.worker';
import { registerKnowledgeBaseRoutes } from './modules/knowledge-bases/routes';
import { KnowledgeBaseService, type KnowledgeObjectStorage } from './modules/knowledge-bases/services/knowledge-base.service';
import { createRagSidecarClient, type RagSidecarClient } from './modules/knowledge-bases/rag-sidecar-client';
import { s3UploadObjectStorage } from './storage/s3';

export type BuildApiOptions = {
  config?: ApiConfig;
  mediaEnvironment?: NodeJS.ProcessEnv;
  objectStorage?: UploadObjectStorage;
  knowledgeObjectStorage?: KnowledgeObjectStorage;
  ragSidecarClient?: RagSidecarClient;
  classroomObjectStorage?: ClassroomObjectStorage;
  classroomOutlineModel?: ClassroomGenerationModel;
  classroomMediaGenerator?: import('./modules/classroom-generation/services/classroom-generation.service').ClassroomMediaGenerator;
  classroomGenerationWorker?: ClassroomGenerationWorkerOptions;
  classroomDiscussionModel?: ClassroomDiscussionModel;
  memoryConsolidationModel?: MemoryConsolidationModel;
};

export async function buildApi(options: BuildApiOptions = {}): Promise<FastifyInstance> {
  validatePromptRegistry();
  const config = options.config ?? loadConfig();
  const app = Fastify({
    logger: {
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    },
    bodyLimit: 32 * 1_024 * 1_024,
  });

  await app.register(cookie);
  await app.register(multipart, {
    limits: {
      files: 1,
      fields: 0,
      parts: 1,
      fileSize: 32 * 1_024 * 1_024,
    },
  });
  await app.register(cors, {
    origin: [...config.webOrigins],
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  app.addHook('onRequest', async (request, reply) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    const origin = request.headers.origin;
    if (origin && !config.webOrigins.includes(origin.replace(/\/$/, ''))) {
      return reply.code(403).send({ error: 'Origin is not allowed', code: 'ORIGIN_NOT_ALLOWED' });
    }
  });

  registerErrorHandler(app);
  const db = getDb();
  configureAgentRuntime({ toolApprovalTimeoutMs: config.toolApprovalTimeoutMs });
  const approvalRecovery = await startToolApprovalRecovery(db, {
    timeoutMs: config.toolApprovalTimeoutMs,
    onError(error) {
      app.log.error({ err: error }, 'Unable to recover expired tool approvals');
    },
  });
  if (approvalRecovery.recovered > 0) {
    app.log.warn(
      { count: approvalRecovery.recovered },
      'Rejected expired tool approvals during startup recovery',
    );
  }
  app.addHook('onClose', async () => approvalRecovery.stop());

  const authService = new AuthService(db, config);
  const auth = new AuthModule(authService, config.sessionCookie);
  const memory = new MemoryService(db);
  const memoryConsolidation = new MemoryConsolidationService(memory, options.memoryConsolidationModel ?? piMemoryConsolidationModel);
  const memoryWorker = new MemoryConsolidationWorker(memory, memoryConsolidation);
  registerMemoryRoutes(app, auth, memory, memoryConsolidation);
  memoryWorker.start();
  app.addHook('onClose', async () => memoryWorker.stop());
  registerAuthRoutes(app, auth, authService);
  const knowledgeBases = new KnowledgeBaseService(
    db,
    options.knowledgeObjectStorage ?? s3UploadObjectStorage,
    options.ragSidecarClient ?? createRagSidecarClient({
      baseUrl: config.ragSidecarUrl,
      token: config.ragSidecarToken,
      timeoutMs: config.ragTimeoutMs,
    }),
  );
  const mediaProviders = new MediaProviderService(db, options.mediaEnvironment);
  const classroomStorage = options.classroomObjectStorage ?? s3ClassroomObjectStorage;
  const classrooms = new ClassroomService(db, classroomStorage);
  const classroomModel = options.classroomOutlineModel ?? piClassroomOutlineModel;
  const classroomGeneration = new ClassroomGenerationService(
    db,
    classroomModel,
    options.classroomMediaGenerator ?? {
      synthesize: (userId, input) => mediaProviders.synthesizeBinary(userId, input),
      generateImage: (userId, input) => mediaProviders.generateImageBinary(userId, input),
      async submitVideo(userId, input) {
        const submitted = await mediaProviders.submitVideo(userId, input);
        return {
          providerTaskId: submitted.providerTaskId,
          providerId: input.providerId,
          modelId: submitted.model ?? 'provider-default',
        };
      },
      pollVideo: (userId, input) => mediaProviders.pollVideoBinary(userId, input),
      cancelVideo: (userId, input) => mediaProviders.cancelVideo(userId, input),
    },
    classroomStorage,
    {
      ...options.classroomGenerationWorker,
      onError(error) {
        app.log.error({ err: error }, 'Classroom generation worker failed');
        options.classroomGenerationWorker?.onError?.(error);
      },
    },
  );
  const agentClassroomAuthoring = new AgentClassroomAuthoringService(classrooms, classroomModel);
  const classroomToolAdapter = {
    async startGeneration(
      ownerId: string,
      input: { requirements: string; sourceText?: string; title?: string },
    ) {
      const run = await classroomGeneration.createOutlineRun(ownerId, {
        requirements: input.requirements,
        context: input.sourceText ? { sourceText: input.sourceText } : {},
      });
      const outlineRecord = run.outline && typeof run.outline === 'object' ? run.outline as { courseTitle?: unknown } : null;
      const outlineTitle = typeof outlineRecord?.courseTitle === 'string' && outlineRecord.courseTitle.trim()
        ? outlineRecord.courseTitle.trim()
        : undefined;
      return {
        runId: run.id,
        classroomId: run.classroomId,
        title: input.title ?? outlineTitle ?? '新课堂大纲',
        status: run.status,
      };
    },
    createClassroom: (
      ownerId: string,
      input: Parameters<AgentClassroomAuthoringService['createClassroom']>[1],
    ) => agentClassroomAuthoring.createClassroom(ownerId, input),
    generateScene: (
      ownerId: string,
      input: Parameters<AgentClassroomAuthoringService['generateScene']>[1],
      onProgress?: Parameters<AgentClassroomAuthoringService['generateScene']>[2],
    ) => agentClassroomAuthoring.generateScene(ownerId, input, onProgress),
    async listClassrooms(ownerId: string) {
      const list = await classrooms.listClassrooms(ownerId);
      return list
        .filter((item) => item.latestArtifact)
        .map((item) => ({
          id: item.id,
          title: item.title,
          artifactId: item.latestArtifact!.id,
          updatedAt: item.updatedAt,
        }));
    },
    async getClassroom(ownerId: string, classroomId: string) {
      const list = await classrooms.listClassrooms(ownerId);
      const match = list.find((item) => item.id === classroomId && item.latestArtifact);
      if (!match || !match.latestArtifact) return null;
      const artifact = await classrooms.getArtifact(ownerId, match.id, match.latestArtifact.id);
      const scenes = Array.isArray((artifact.document as { scenes?: unknown[] })?.scenes)
        ? (artifact.document as { scenes: unknown[] }).scenes
        : [];
      return {
        id: match.id,
        title: match.title,
        artifactId: match.latestArtifact.id,
        sceneCount: scenes.length,
      };
    },
  };
  registerChatRoutes(app, auth, new ChatService(db, {
    memory,
    knowledgeBaseQueryer: knowledgeBases,
    classroomToolAdapter,
  }));
  registerConfigurationRoutes(
    app,
    auth,
    new ProviderConfigurationService(db),
    new RuntimeConfigurationService(db),
    new CapabilityConfigurationService(db, options.mediaEnvironment),
    new SkillStoreService(db),
  );
  registerMcpRoutes(app, auth, new McpServerService(db));
  registerTelemetryRoutes(app, auth, new TelemetryQueryService(db));
  registerUploadRoutes(
    app,
    auth,
    new UploadService(db, options.objectStorage ?? s3UploadObjectStorage),
  );
  registerKnowledgeBaseRoutes(app, auth, knowledgeBases);
  app.addHook('onClose', async () => knowledgeBases.stopWorker());
  registerMediaRoutes(app, auth, mediaProviders);
  registerClassroomRoutes(app, auth, classrooms);
  registerLearningSessionRoutes(app, auth, new LearningSessionService(db));
  registerQuizAttemptRoutes(app, auth, new QuizAttemptService(db, memory));
  const classroomDiscussions = new ClassroomDiscussionService(
    db,
    options.classroomDiscussionModel ?? piClassroomDiscussionModel,
  );
  await classroomDiscussions.recoverInterrupted();
  registerClassroomDiscussionRoutes(app, auth, classroomDiscussions);
  if (config.nodeEnv !== 'test' || options.classroomGenerationWorker) {
    classroomGeneration.startWorker();
    app.addHook('onClose', async () => classroomGeneration.stopWorker());
  }
  registerClassroomGenerationRoutes(
    app,
    auth,
    classroomGeneration,
  );
  registerAdminRoutes(app, auth, new UserAdministrationService(db));

  app.get('/health', async () => ({ status: 'ok' }));
  return app;
}
