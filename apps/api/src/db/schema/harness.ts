import { sql } from 'drizzle-orm';
import {
  check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import { authUsers } from './auth';
import { conversations } from './business';

const time = (name: string) => timestamp(name, { withTimezone: true });
const owner = () => uuid('user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' });
const conversation = () => uuid('conversation_id').references(() => conversations.id, { onDelete: 'cascade' });

export const agentSessions = pgTable('agent_sessions', {
  id: text('id').primaryKey(),
  userId: owner(),
  conversationId: conversation(),
  parentId: text('parent_id'),
  name: text('name'),
  lastSeq: integer('last_seq').default(0).notNull(),
  createdAt: time('created_at').defaultNow().notNull(),
  modifiedAt: time('modified_at').defaultNow().notNull(),
}, (t) => [
  unique().on(t.userId, t.id),
  foreignKey({ columns: [t.userId, t.parentId], foreignColumns: [t.userId, t.id] }).onDelete('cascade'),
  uniqueIndex('agent_sessions_root').on(t.conversationId).where(sql`${t.parentId} is null`),
]);

export const agentEntries = pgTable('agent_entries', {
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  kind: text('kind').notNull(),
  payload: jsonb('payload').notNull(),
  createdAt: time('created_at').defaultNow().notNull(),
}, (t) => [
  primaryKey({ columns: [t.sessionId, t.seq] }),
  index('agent_entries_checkpoint').on(t.sessionId, t.seq).where(sql`${t.kind} = 'compaction'`),
]);

export type RunStatus = 'running' | 'waiting_approval' | 'cancelling' | 'completed' | 'failed' | 'aborted';
export const agentRuns = pgTable('agent_runs', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: owner(),
  conversationId: conversation().notNull(),
  sessionId: text('session_id').notNull(),
  requestId: uuid('request_id').notNull(),
  inputDigest: text('input_digest').notNull(),
  status: text('status').$type<RunStatus>().notNull(),
  startedAt: time('started_at').defaultNow().notNull(),
  finishedAt: time('finished_at'),
  leaseUntil: time('lease_until').notNull(),
  startSeq: integer('start_seq').notNull(),
  eventSeq: integer('event_seq').default(0).notNull(),
}, (t) => [
  foreignKey({ columns: [t.userId, t.sessionId], foreignColumns: [agentSessions.userId, agentSessions.id] }).onDelete('cascade'),
  unique().on(t.conversationId, t.requestId),
  uniqueIndex('agent_runs_one_active').on(t.conversationId).where(sql`${t.finishedAt} is null`),
  index('agent_runs_expiry').on(t.leaseUntil).where(sql`${t.finishedAt} is null`),
  check('agent_runs_lifecycle', sql`(${t.finishedAt} IS NULL AND ${t.status} IN ('running','waiting_approval','cancelling')) OR
    (${t.finishedAt} IS NOT NULL AND ${t.status} IN ('completed','failed','aborted'))`),
]);

const run = () => uuid('run_id').notNull().references(() => agentRuns.id, { onDelete: 'cascade' });
export const agentRunEvents = pgTable('agent_run_events', {
  runId: run(),
  seq: integer('seq').notNull(),
  type: text('type').notNull(),
  data: jsonb('data').notNull(),
}, (t) => [primaryKey({ columns: [t.runId, t.seq] })]);

export const agentToolCalls = pgTable('agent_tool_calls', {
  runId: run(),
  toolCallId: text('tool_call_id').notNull(),
  toolName: text('tool_name').notNull(),
  status: text('status').notNull(),
  startedAt: time('started_at').defaultNow().notNull(),
  finishedAt: time('finished_at'),
}, (t) => [primaryKey({ columns: [t.runId, t.toolCallId] })]);

export const agentSpans = pgTable('agent_spans', {
  id: uuid('id').primaryKey(),
  traceId: uuid('trace_id').notNull(),
  userId: owner(),
  conversationId: conversation().notNull(),
  parentId: uuid('parent_id'),
  name: text('name').notNull(),
  startedAt: time('started_at').notNull(),
  endedAt: time('ended_at').notNull(),
  status: text('status').notNull(),
  attributes: jsonb('attributes').notNull(),
  events: jsonb('events').notNull(),
}, (t) => [index('agent_spans_by_trace').on(t.traceId, t.startedAt), index('agent_spans_recent').on(t.startedAt)]);
