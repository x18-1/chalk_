import { realpath } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { McpManager, SkillRegistry, SkillRegistryError, skillManifest, SUBAGENT_TOOL_SUMMARY, type SkillSummary, type VirtualSkill } from '@chalk/agent-harness';

import { getDb } from '../db/client';
import {
  createAuthUsersDal,
  createConversationsDal,
  createMcpServersDal,
  createSkillSettingsDal,
  createUserSkillsDal,
} from '../db/dal';
import { MemoryService } from '../modules/memory/services/memory.service';
import { decrypt } from '../security/credential-encryption';
import {
  createBuiltinToolRegistry,
  type ClassroomToolAdapter,
  type KnowledgeBaseQueryer,
} from './builtin-tools';
import { askUserToolSummary } from './tools/ask-user';
import {
  createClassroomToolSummary,
  generateClassroomSceneToolSummary,
  startClassroomGenerationToolSummary,
  openClassroomToolSummary,
} from './tools/classroom';
import { knowledgeBaseSearchToolSummary } from './tools/knowledge-base-search';
import { createUploadedFileResourceAdapterFromDatabase } from './tools/read/uploaded-file-reader';
import { createResourceReader } from './tools/read/read-resource';
import { createMcpTools } from './tools/mcp-tool/mcp-tools';
import { createSkillTools } from './tools/skill-tool/skill-tools';
import { resolveEnabledSkillNames } from './skill-enablement';

function registerContext7Mcp(mcp: McpManager, configuredNames: ReadonlySet<string>) {
  // Context7 is a test-only integration. Production/user MCP connections must
  // be configured explicitly through the owner-scoped MCP settings.
  if (process.env.CONTEXT7_MCP_ENABLED !== 'true') return;
  if ([...configuredNames].some((name) => name.toLowerCase() === 'context7')) return;
  const apiKey = process.env.CONTEXT7_API_KEY?.trim();
  mcp.register({
    id: 'context7',
    name: 'context7',
    transport: 'http',
    url: process.env.CONTEXT7_MCP_URL?.trim() || 'https://mcp.context7.com/mcp',
    ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
    enabled: true,
  });
}

async function registerUserMcpServers(mcp: McpManager, userId: string) {
  const rows = await createMcpServersDal(getDb()).list(userId);
  const canUsePrivilegedTransport = rows.some((row) => row.enabled && row.transport === 'stdio')
    && await createAuthUsersDal(getDb()).isAdmin(userId);
  for (const row of rows) {
    if (!row.enabled) continue;
    if (row.transport !== 'http' && !(canUsePrivilegedTransport && row.transport === 'stdio')) continue;
    mcp.register({
      id: row.id,
      name: row.name,
      transport: row.transport,
      ...(row.command ? { command: row.command } : {}),
      ...(Array.isArray(row.args) ? { args: row.args.filter((arg): arg is string => typeof arg === 'string') } : {}),
      ...(row.url ? { url: row.url } : {}),
      ...(row.envEnc ? { env: JSON.parse(decrypt(row.envEnc)) as Record<string, string> } : {}),
      ...(row.headersEnc ? { headers: JSON.parse(decrypt(row.headersEnc)) as Record<string, string> } : {}),
      enabled: row.enabled,
    });
  }
  registerContext7Mcp(mcp, new Set(rows.map((row) => row.name)));
}

async function skillSources() {
  const configuredPaths = (process.env.SKILLS_DIRS ?? '')
    .split(':')
    .map((path) => path.trim())
    .filter(Boolean);
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const builtinRoots = (await Promise.all([
    realpath(resolve(process.cwd(), 'skills')).catch(() => undefined),
    realpath(resolve(process.cwd(), 'apps/api/skills')).catch(() => undefined),
    // Resolve relative to both src/agent/user-tools.ts and bundled dist/server.js
    // so builtin skills load even when the API starts outside the repo directory.
    realpath(resolve(moduleDir, '../../skills')).catch(() => undefined),
    realpath(resolve(moduleDir, '../skills')).catch(() => undefined),
  ])).filter((root): root is string => Boolean(root));
  const sourcePaths: Array<{ path: string; id: string; label: string; trusted: boolean; scope?: 'builtin' | 'user' }> = [
    ...builtinRoots.map((path) => ({ path, id: `builtin-${path}`, label: 'Chalk builtin skills', trusted: true, scope: 'builtin' as const })),
    ...configuredPaths.map((path, index) => ({ path, id: `configured-${index}`, label: `配置来源 ${index + 1}`, trusted: false })),
  ];
  const seen = new Set<string>();
  return Promise.all(sourcePaths.map(async (source) => {
    const path = source.path;
    const canonicalPath = await realpath(resolve(process.cwd(), path)).catch(() => resolve(process.cwd(), path));
    if (seen.has(canonicalPath)) return undefined;
    seen.add(canonicalPath);
    const trusted = source.trusted || builtinRoots.some((root) => canonicalPath === root || canonicalPath.startsWith(`${root}${sep}`));
    // A shared untrusted filesystem directory is not an owner-scoped Skill
    // store. Ignore it until the DB/object-storage Skill source is available,
    // rather than exposing one user's files to every runtime.
    if (!trusted) return undefined;
    return {
      id: source.id,
      label: source.label,
      path: canonicalPath,
      trusted,
      scope: source.scope,
    };
  })).then((sources) => sources.filter((source): source is NonNullable<typeof source> => Boolean(source)));
}

function toVirtualSkills(userRows: Awaited<ReturnType<ReturnType<typeof createUserSkillsDal>['list']>>) {
  return userRows.map((row): VirtualSkill => ({
    name: row.name,
    description: row.description,
    content: row.content,
    source: { id: `user-skill-${row.id}`, label: 'User skills', path: `/virtual-skills/${row.id}`, trusted: false, scope: 'user' },
    references: (row.references && typeof row.references === 'object' ? row.references as Record<string, string> : {}),
  }));
}

export async function loadBuiltinSkillCatalog() {
  const registry = new SkillRegistry(process.cwd(), await skillSources());
  const snapshot = await registry.reload();
  return { registry, snapshot };
}

export async function loadUserSkills(userId: string) {
  if (!userId) throw new Error('Skills require an authenticated user');
  const userRows = await createUserSkillsDal(getDb()).list(userId);
  const skills = new SkillRegistry(process.cwd(), await skillSources(), toVirtualSkills(userRows));
  const snapshot = await skills.reload();
  const settings = await createSkillSettingsDal(getDb()).list(userId);
  const enabledSkillNames = resolveEnabledSkillNames(snapshot.skills, settings, userRows);
  return { registry: skills, snapshot, enabledSkillNames };
}

// Only metadata enters the stable prefix. A body or reference is loaded from
// the same owner and revision when the model actually requests it.
export async function runtimeSkills(userId: string) {
  const dal = createUserSkillsDal(getDb());
  const settings = createSkillSettingsDal(getDb());
  const [{ registry, snapshot }, rows, configured] = await Promise.all([
    loadBuiltinSkillCatalog(), dal.catalog(userId), settings.list(userId),
  ]);
  const catalog: SkillSummary[] = [...snapshot.skills];
  const users = new Map(rows.map((row) => [row.name, row]));
  if (catalog.some((skill) => users.has(skill.name))) {
    throw new SkillRegistryError('skill_name_conflict', 'Duplicate skill name');
  }
  for (const row of rows) catalog.push({
    name: row.name, description: row.description, disableModelInvocation: false,
    source: { id: row.id, label: 'User skills', scope: 'user', trusted: false },
  });
  const enabled = resolveEnabledSkillNames(catalog.filter((item) => !item.disableModelInvocation), configured, rows);
  const resolveSkill = async (name: string) => {
    const entry = users.get(name);
    if (!entry) {
      const current = await settings.list(userId);
      if (current.some((item) => item.skillName === name && !item.enabled)) {
        throw new SkillRegistryError('skill_disabled', 'Skill was disabled');
      }
      return registry;
    }
    const row = await dal.get(userId, entry.id);
    if (!row.enabled || row.name !== name || row.contentHash !== entry.contentHash ||
      row.updatedAt.getTime() !== entry.updatedAt.getTime()) {
      throw new SkillRegistryError('skill_disabled', 'Skill changed since this turn began');
    }
    const selected = new SkillRegistry(process.cwd(), [], toVirtualSkills([row]));
    await selected.reload();
    return selected;
  };
  return { enabled, resolveSkill, manifest: skillManifest(catalog, enabled) };
}

export type ToolMount = {
  knowledgeBaseId?: string;
  knowledgeBaseQueryer?: KnowledgeBaseQueryer;
  classroomToolAdapter?: ClassroomToolAdapter;
};

// Share the owner's visible tool set between settings and actual Agent runs.
export async function loadUserTools(userId: string, mcp: McpManager, options: ToolMount = {}) {
  const skills = await runtimeSkills(userId);
  await registerUserMcpServers(mcp, userId);
  const { knowledgeBaseId, knowledgeBaseQueryer, classroomToolAdapter } = options;
  const conversations = createConversationsDal(getDb());
  const readCursorSecret = process.env.CREDENTIAL_ENCRYPTION_KEY;
  const memory = new MemoryService(getDb());
  const registry = createBuiltinToolRegistry({
    ...(knowledgeBaseId && knowledgeBaseQueryer ? { knowledgeBaseQueryer, knowledgeBaseId, ownerId: userId } : {}),
    ...(classroomToolAdapter ? { classroomToolAdapter } : {}),
    memory,
    conversationTitleUpdater: {
      async update(input) {
        const row = await conversations.update(input.ownerId, input.conversationId, {
          title: input.title,
          titleSource: 'manual',
        });
        return { title: row.title ?? input.title };
      },
    },
    ...(readCursorSecret
      ? {
        readResourceReader: createResourceReader([
          createUploadedFileResourceAdapterFromDatabase(getDb()),
        ]),
        readCursorSecret,
      }
      : {}),
  });
  registry.enableResultPaging();
  for (const tool of createSkillTools(skills.resolveSkill, skills.enabled)) registry.register(tool);
  for (const tool of createMcpTools({ manager: mcp })) registry.register(tool);
  return { registry, memory, skills };
}

export async function listRuntimeTools(userId: string) {
  if (!userId) throw new Error('Tools require an authenticated user');
  const mcp = new McpManager();
  try {
    const { registry } = await loadUserTools(userId, mcp);
    // The executable RAG tool is bound to a mounted knowledge base at chat
    // runtime creation time. Still advertise its stable summary here so the
    // settings catalog can display and persist the user's enabled/disabled
    // preference before a knowledge base is mounted.
    return [
      ...registry.list(),
      askUserToolSummary,
      createClassroomToolSummary,
      generateClassroomSceneToolSummary,
      startClassroomGenerationToolSummary,
      openClassroomToolSummary,
      knowledgeBaseSearchToolSummary,
      SUBAGENT_TOOL_SUMMARY,
    ];
  } finally {
    await mcp.close();
  }
}
