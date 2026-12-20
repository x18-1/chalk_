import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { RunKey } from '@chalk/agent-harness';

import type { FastifyInstance, FastifyReply } from 'fastify';

import type { AuthModule } from '../../auth/auth-module';
import type { ChatService } from './services/chat.service';
import {
  chatStreamSchema,
  conversationListQuerySchema,
  conversationParamsSchema,
  createConversationSchema,
  renameConversationSchema,
  runControlSchema,
  steerRunSchema,
  toolDecisionSchema,
} from './schemas';

export function registerChatRoutes(
  app: FastifyInstance,
  auth: AuthModule,
  chat: ChatService,
) {
  app.get('/chat', async (request) => {
    const user = await auth.requireUser(request);
    const query = conversationListQuerySchema.parse(request.query);
    return {
      conversations: await chat.listConversations(user.id, query.limit, query.offset),
    };
  });

  app.post('/chat', async (request, reply) => {
    const user = await auth.requireUser(request);
    const conversation = await chat.createConversation(
      user.id,
      createConversationSchema.parse(request.body ?? {}),
    );
    return reply.code(201).send({ conversation });
  });

  app.get('/chat/:id', async (request) => {
    const user = await auth.requireUser(request);
    const { id } = conversationParamsSchema.parse(request.params);
    return { conversation: await chat.getConversation(user.id, id) };
  });

  app.patch('/chat/:id', async (request) => {
    const user = await auth.requireUser(request);
    const { id } = conversationParamsSchema.parse(request.params);
    const { title } = renameConversationSchema.parse(request.body);
    return { conversation: await chat.renameConversation(user.id, id, title) };
  });

  app.delete('/chat/:id', async (request) => {
    const user = await auth.requireUser(request);
    const { id } = conversationParamsSchema.parse(request.params);
    await chat.deleteConversation(user.id, id);
    return { ok: true };
  });

  app.get('/chat/:id/messages', async (request) => {
    const user = await auth.requireUser(request);
    const { id } = conversationParamsSchema.parse(request.params);
    return chat.getMessages(user.id, id);
  });

  app.post('/chat/:id/abort', async (request) => {
    const user = await auth.requireUser(request);
    const { id } = conversationParamsSchema.parse(request.params);
    await chat.abortRun(user.id, id, runControlSchema.parse(request.body ?? {}).runId);
    return { ok: true };
  });

  app.post('/chat/:id/steer', async (request) => {
    const user = await auth.requireUser(request);
    const { id } = conversationParamsSchema.parse(request.params);
    const input = steerRunSchema.parse(request.body);
    await chat.steerRun(user.id, id, input.message, input.runId);
    return { ok: true };
  });

  app.post('/chat/:id/approve', async (request) => {
    const user = await auth.requireUser(request);
    const { id } = conversationParamsSchema.parse(request.params);
    const input = toolDecisionSchema.parse(request.body);
    await chat.decideTool(user.id, id, input.toolCallId, input.approved, input.runId);
    return { ok: true };
  });

  app.post('/chat/:id/stream', async (request, reply) => {
    const user = await auth.requireUser(request);
    const { id } = conversationParamsSchema.parse(request.params);
    const run = await chat.submit(user.id, id, chatStreamSchema.parse(request.body));
    return subscribe(reply, run, 0);
  });

  app.get('/chat/:id/runs/:runId/events', async (request, reply) => {
    const user = await auth.requireUser(request);
    const { id, runId } = conversationParamsSchema.extend({ runId: z.string().uuid() }).parse(request.params);
    const after = z.coerce.number().int().min(0).max(2147483647).default(0).parse(request.headers['last-event-id']);
    return subscribe(reply, { id: runId, conversationId: id, userId: user.id }, after);
  });

  async function subscribe(reply: FastifyReply, key: RunKey, after: number) {
    const initial = await chat.events(key, after);
    async function* stream() {
      let page = initial;
      let cursor = after;
      let lastWrite = Date.now();
      while (!reply.raw.destroyed) {
        for (const event of page.rows) {
          yield Buffer.from(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
          cursor = event.seq;
          lastWrite = Date.now();
          if (event.type === 'error' || event.type === 'result') return;
        }
        if (page.run.finishedAt && cursor >= page.run.eventSeq) return;
        if (Date.now() - lastWrite > 15000) {
          yield Buffer.from(': heartbeat\n\n');
          lastWrite = Date.now();
        }
        if (page.rows.length < 128) await delay(100);
        if (reply.raw.destroyed) return;
        page = await chat.events(key, cursor);
      }
    }
    // Cancelling this readable only detaches this viewer.
    return reply.headers({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    }).send(Readable.from(stream()));
  }

  const recover = () => chat.recoverInterrupted().catch(() => app.log.warn('Chat recovery failed'));
  app.addHook('onReady', async () => { await recover(); });
  const timer = setInterval(recover, 15000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
