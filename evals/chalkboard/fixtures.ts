import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const currentDirectory = dirname(fileURLToPath(import.meta.url));

const agentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  role: z.string().min(1),
  priority: z.number(),
}).passthrough();

const transcriptMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
}).strict();

const agentResponseSchema = z.object({
  agentId: z.string().min(1),
  agentName: z.string().min(1),
  contentPreview: z.string(),
  actionCount: z.number().int().nonnegative(),
  whiteboardActions: z.array(z.unknown()).optional(),
}).strict();

const commonRoutingScenarioSchema = z.object({
  case_id: z.string().min(1),
  description: z.string().min(1),
  agents: z.array(agentSchema).min(1),
  messages: z.array(transcriptMessageSchema).min(1),
  agentResponses: z.array(agentResponseSchema),
  turnCount: z.number().int().nonnegative(),
  whiteboardOpen: z.boolean().optional(),
}).passthrough();

const prematureEndScenarioSchema = commonRoutingScenarioSchema;
const answeringScenarioSchema = commonRoutingScenarioSchema.extend({
  teacherAgentId: z.string().min(1),
});

const answerContentScenarioSchema = z.object({
  case_id: z.string().min(1),
  category: z.string().min(1),
  description: z.string().min(1),
  agents: z.array(agentSchema).min(1),
  teacherAgentId: z.string().min(1),
  turns: z.array(z.object({
    role: z.enum(['user', 'assistant', 'agent']),
    text: z.string().min(1),
    agentId: z.string().min(1).optional(),
  }).strict()).min(1),
  answerKey: z.string().min(1),
  expectedPreFix: z.string().min(1),
  scene: z.unknown().optional(),
  stage: z.unknown(),
  userProfile: z.unknown().optional(),
  mode: z.string().optional(),
}).passthrough();

const outlineLanguageScenarioSchema = z.object({
  case_id: z.string().min(1),
  category: z.string().min(1),
  requirement: z.string().min(1),
  ground_truth: z.string().min(1),
  pdfTextSample: z.string().min(1).optional(),
}).strict();

const whiteboardScenarioSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  tags: z.array(z.string().min(1)).min(1),
  initialStoreState: z.object({
    stage: z.unknown().nullable(),
    scenes: z.array(z.unknown()),
    currentSceneId: z.string().nullable(),
    whiteboardElements: z.array(z.unknown()).optional(),
  }).passthrough(),
  config: z.object({
    agentIds: z.array(z.string().min(1)).min(1),
    sessionType: z.enum(['qa', 'discussion']),
  }).passthrough(),
  turns: z.array(z.object({
    userMessage: z.string().min(1),
    checkpoint: z.boolean().optional(),
  }).strict()).min(1),
  model: z.string().optional(),
  repeat: z.number().int().positive().optional(),
}).passthrough();

export type PrematureEndScenario = z.infer<typeof prematureEndScenarioSchema>;
export type AnsweringScenario = z.infer<typeof answeringScenarioSchema>;
export type AnswerContentScenario = z.infer<typeof answerContentScenarioSchema>;
export type OutlineLanguageScenario = z.infer<typeof outlineLanguageScenarioSchema>;
export type WhiteboardScenario = z.infer<typeof whiteboardScenarioSchema>;

export function loadPrematureEndScenarios() {
  return loadArray('orchestration/scenarios/premature-end.json', prematureEndScenarioSchema);
}

export function loadAnsweringScenarios() {
  return loadArray('orchestration/scenarios/answering.json', answeringScenarioSchema);
}

export function loadAnswerContentScenarios() {
  return loadArray('orchestration/scenarios/answer-content.json', answerContentScenarioSchema);
}

export function loadOutlineLanguageScenarios() {
  return loadArray('outline-language/scenarios/language-test-cases.json', outlineLanguageScenarioSchema);
}

export async function loadWhiteboardScenarios(): Promise<WhiteboardScenario[]> {
  const scenarioDirectory = resolve(currentDirectory, 'whiteboard-layout/scenarios');
  const files = (await readdir(scenarioDirectory)).filter((file) => file.endsWith('.json')).sort();
  const scenarios = await Promise.all(files.map(async (file) => {
    const raw = JSON.parse(await readFile(resolve(scenarioDirectory, file), 'utf8')) as unknown;
    return whiteboardScenarioSchema.parse(raw);
  }));
  assertUniqueIds(scenarios.map((scenario) => scenario.id), 'whiteboard scenario');
  return scenarios;
}

export function selectDefaultWhiteboardScenarios(
  scenarios: readonly WhiteboardScenario[],
): WhiteboardScenario[] {
  return scenarios.filter((scenario) => scenario.tags.includes('math'));
}

async function loadArray<T>(relativePath: string, schema: z.ZodType<T>): Promise<T[]> {
  const raw = JSON.parse(await readFile(resolve(currentDirectory, relativePath), 'utf8')) as unknown;
  const values = z.array(schema).min(1).parse(raw);
  assertUniqueIds(values.map((value) => scenarioId(value)), relativePath);
  return values;
}

function scenarioId(value: unknown): string {
  if (!value || typeof value !== 'object' || !('case_id' in value) || typeof value.case_id !== 'string') {
    throw new Error('Scenario does not contain case_id');
  }
  return value.case_id;
}

function assertUniqueIds(ids: readonly string[], label: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw new Error(`Duplicate ${label} id: ${id}`);
    seen.add(id);
  }
}
