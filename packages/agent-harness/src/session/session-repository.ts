import { readFile, stat } from "node:fs/promises";

import type {
  AgentMessage as LegacyMessage,
  JsonlSessionMetadata,
  Session,
} from "pi-agent-legacy";
import type { AgentMessage } from "@earendil-works/pi-agent-core";

// Chalk owns the checkpoint type. The old JSONL reader is used solely by
// import and compatibility tests, never for the live model or tool loop.
declare module "@earendil-works/pi-agent-core" {
  interface CustomAgentMessages {
    compactionSummary: {
      role: "compactionSummary";
      summary: string;
      tokensBefore: number;
      timestamp: number;
    };
  }
}

export type SessionDescriptor = {
  id: string;
  path: string;
  createdAt: number;
  modifiedAt: number;
  ownerId: string;
};

export class SessionNotFoundError extends Error {
  constructor(readonly sessionId: string) {
    super(`Session ${sessionId} was not found`);
    this.name = "SessionNotFoundError";
  }
}

export type CreateSessionOptions = {
  parentSessionId?: string;
  conversationId?: string;
  ownerId: string;
};

export interface RuntimeSession {
  readonly descriptor: SessionDescriptor;
  getEntries?(): Promise<Array<{ kind: string; payload: unknown }>>;
  getMessages(): Promise<AgentMessage[]>;
  getTranscript(): Promise<AgentMessage[]>;
  appendMessage(message: AgentMessage): Promise<void>;
  appendCompaction(input: {
    summary: string;
    retainedTail: AgentMessage[];
    tokensBefore: number;
  }): Promise<void>;
  appendEvent(type: string, data?: unknown): Promise<void>;
  setName(name: string): Promise<void>;
}

export interface SessionRepository {
  create(options: CreateSessionOptions): Promise<RuntimeSession>;
  open(ownerId: string, sessionId: string, sessionFilePath?: string): Promise<RuntimeSession>;
  delete(ownerId: string, sessionId: string, sessionFilePath?: string): Promise<void>;
}

export type JsonlSessionRepositoryOptions = {
  sessionsRoot: string;
  cwd: string;
};

function toDescriptor(metadata: JsonlSessionMetadata): SessionDescriptor {
  const ownerId = metadata.metadata?.ownerId;
  if (typeof ownerId !== "string") {
    throw new SessionNotFoundError(metadata.id);
  }

  return {
    id: metadata.id,
    path: metadata.path,
    createdAt: metadata.createdAt,
    modifiedAt: metadata.modifiedAt,
    ownerId,
  };
}

function wrapSession(
  session: Session<JsonlSessionMetadata>,
  metadata: JsonlSessionMetadata,
): RuntimeSession {
  return {
    descriptor: toDescriptor(metadata),

    async getEntries() {
      const entries = await session.findEntries({ order: "oldestFirst" });
      return entries.map((entry) => ({
        kind: entry.type,
        payload: entry.type === "message" ? entry.message : entry,
      }));
    },

    async getMessages() {
      const entries = await session.findEntries({ order: "oldestFirst" });
      const { buildSessionContext } = await import("pi-agent-legacy");
      return buildSessionContext(entries).messages as AgentMessage[];
    },

    async getTranscript() {
      const entries = await session.findEntries({ order: "oldestFirst" });
      return entries.flatMap((entry) => entry.type === "message" ? [entry.message] : []) as AgentMessage[];
    },

    async appendMessage(message) {
      const durableMessage = JSON.parse(JSON.stringify(message)) as LegacyMessage;
      await session.appendMessage(durableMessage);
    },

    async appendCompaction(input) {
      await session.appendEntry({
        type: "compaction",
        id: session.idGenerator.next(),
        summary: input.summary,
        retainedTail: JSON.parse(JSON.stringify(input.retainedTail)) as LegacyMessage[],
        tokensBefore: input.tokensBefore,
      }, "main");
    },

    async appendEvent(type, data) {
      await session.appendCustomEntry(type, data);
    },

    async setName(name) {
      await session.setName(name);
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function metadataAtPath(
  ownerId: string,
  sessionId: string,
  sessionFilePath: string,
): Promise<{ metadata: JsonlSessionMetadata; contents: string }> {
  try {
    const [contents, fileStats] = await Promise.all([
      readFile(sessionFilePath, "utf8"),
      stat(sessionFilePath),
    ]);
    const firstLine = contents.split(/\r?\n/, 1)[0] ?? "";
    const header = JSON.parse(firstLine) as Record<string, unknown>;
    const metadata = isRecord(header.metadata)
      ? header.metadata as JsonlSessionMetadata["metadata"]
      : undefined;
    if (
      header.kind !== "header" ||
      (header.version !== 3 && header.version !== 4) ||
      header.id !== sessionId ||
      typeof header.createdAt !== "number" ||
      typeof header.cwd !== "string" ||
      metadata?.ownerId !== ownerId
    ) {
      throw new SessionNotFoundError(sessionId);
    }

    const descriptor: JsonlSessionMetadata = {
      id: sessionId,
      createdAt: header.createdAt,
      cwd: header.cwd,
      path: sessionFilePath,
      modifiedAt: fileStats.mtimeMs,
      sourceFormat: header.version,
      ...(metadata ? { metadata } : {}),
    };
    return { metadata: descriptor, contents };
  } catch (error) {
    if (error instanceof SessionNotFoundError) throw error;
    throw new SessionNotFoundError(sessionId);
  }
}

export function createJsonlSessionRepository(
  options: JsonlSessionRepositoryOptions,
): SessionRepository {
  async function loadRepository(snapshot?: { contents: string; metadata: JsonlSessionMetadata }) {
    const [{ JsonlSessionRepo }, { NodeExecutionEnv }] = await Promise.all([
      import("pi-agent-legacy"),
      import("pi-agent-legacy/node"),
    ]);
    const fs = new NodeExecutionEnv({ cwd: options.cwd });
    if (snapshot) {
      // Legacy Pi repairs torn tails by rewriting files. Import the exact bytes
      // whose owner we checked, accepting an absent newline only in memory.
      const { contents, metadata } = snapshot;
      fs.readTextFile = async () => ({ ok: true, value: contents.endsWith("\n") ? contents : contents + "\n" });
      const denyWrite = async (): Promise<never> => { throw new SessionNotFoundError(metadata.id); };
      fs.writeFile = fs.appendFile = fs.renameFile = fs.remove = denyWrite;
    }
    return new JsonlSessionRepo({
      fs,
      sessionsRoot: options.sessionsRoot,
    });
  }

  let loading: ReturnType<typeof loadRepository> | undefined;
  const repository = () => loading ??= loadRepository();

  async function findMetadata(ownerId: string, sessionId: string) {
    const sessions = await (await repository()).list({ cwd: options.cwd });
    const metadata = sessions.find(
      (session) =>
        session.id === sessionId && session.metadata?.ownerId === ownerId,
    );

    if (!metadata) {
      throw new SessionNotFoundError(sessionId);
    }

    return metadata;
  }

  return {
    async create(createOptions) {
      const session = await (await repository()).create({
        cwd: options.cwd,
        metadata: { ownerId: createOptions.ownerId },
      });
      const metadata = await session.getMetadata();

      return wrapSession(session, metadata);
    },

    async open(ownerId, sessionId, sessionFilePath) {
      const snapshot = sessionFilePath ? await metadataAtPath(ownerId, sessionId, sessionFilePath) : undefined;
      const metadata = snapshot?.metadata ?? await findMetadata(ownerId, sessionId);
      const reader = await (snapshot ? loadRepository(snapshot) : repository());
      const session = await reader.open(metadata);
      return wrapSession(session, metadata);
    },

    async delete(ownerId, sessionId, sessionFilePath) {
      const metadata = sessionFilePath
        ? (await metadataAtPath(ownerId, sessionId, sessionFilePath)).metadata
        : await findMetadata(ownerId, sessionId);
      await (await repository()).delete(metadata);
    },
  };
}
