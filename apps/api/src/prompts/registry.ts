export const PROMPT_IDS = {
  CHAT_MAIN: 'chat-main',
  CHAT_COMPACTION: 'chat-compaction',
  CHAT_SUBAGENT: 'chat-subagent',
  CHAT_SKILLED_SUBAGENT: 'chat-skilled-subagent',
  CONVERSATION_TITLE: 'conversation-title',
  MEMORY_CONSOLIDATION: 'memory-consolidation',
  CLASSROOM_AGENT_PROFILES: 'classroom-agent-profiles',
  CLASSROOM_DISCUSSION_DIRECTOR: 'classroom-discussion-director',
  CLASSROOM_DISCUSSION_PARTICIPANT: 'classroom-discussion-participant',
} as const;

export type PromptId = typeof PROMPT_IDS[keyof typeof PROMPT_IDS];

export type PromptVariables = {
  [PROMPT_IDS.CHAT_MAIN]: {
    skillsPrompt: string;
  };
  [PROMPT_IDS.CHAT_COMPACTION]: Record<string, never>;
  [PROMPT_IDS.CHAT_SUBAGENT]: Record<string, never>;
  [PROMPT_IDS.CHAT_SKILLED_SUBAGENT]: Record<string, never>;
  [PROMPT_IDS.CONVERSATION_TITLE]: Record<string, never>;
  [PROMPT_IDS.MEMORY_CONSOLIDATION]: Record<string, never>;
  [PROMPT_IDS.CLASSROOM_AGENT_PROFILES]: {
    courseTitle: string;
    courseDescription: string;
    sceneOutlines: string;
    languageDirective: string;
  };
  [PROMPT_IDS.CLASSROOM_DISCUSSION_DIRECTOR]: {
    agentList: string;
    respondedList: string;
    conversationSummary: string;
    discussionSection: string;
    whiteboardSection: string;
    studentProfileSection: string;
    rule1: string;
    turnCountPlusOne: number;
    whiteboardOpenText: string;
  };
  [PROMPT_IDS.CLASSROOM_DISCUSSION_PARTICIPANT]: {
    agentName: string;
    persona: string;
    roleGuideline: string;
    peerContext: string;
    languageConstraint: string;
    stateContext: string;
    chalkboardState: string;
    chalkboardGuidelines: string;
    discussionContextSection: string;
    lengthGuidelines: string;
  };
};

type PromptDefinition<Id extends PromptId = PromptId> = {
  id: Id;
  variables: readonly (keyof PromptVariables[Extract<Id, keyof PromptVariables>] & string)[];
  user: boolean;
  provenance?: {
    sourceRepository: string;
    sourceCommit: string;
    files: Readonly<Record<string, string>>;
  };
  adaptedFrom?: {
    sourceRepository: string;
    sourceCommit: string;
    sourceFile: string;
    sourceHash: string;
    reason: string;
  };
};

export const promptRegistry = {
  [PROMPT_IDS.CHAT_MAIN]: {
    id: PROMPT_IDS.CHAT_MAIN,
    variables: ['skillsPrompt'],
    user: false,
  },
  [PROMPT_IDS.CHAT_COMPACTION]: {
    id: PROMPT_IDS.CHAT_COMPACTION,
    variables: [],
    user: false,
  },
  [PROMPT_IDS.CHAT_SKILLED_SUBAGENT]: {
    id: PROMPT_IDS.CHAT_SKILLED_SUBAGENT,
    variables: [],
    user: false,
  },
  [PROMPT_IDS.CHAT_SUBAGENT]: {
    id: PROMPT_IDS.CHAT_SUBAGENT,
    variables: [],
    user: false,
  },
  [PROMPT_IDS.CONVERSATION_TITLE]: {
    id: PROMPT_IDS.CONVERSATION_TITLE,
    variables: [],
    user: false,
  },
  [PROMPT_IDS.MEMORY_CONSOLIDATION]: {
    id: PROMPT_IDS.MEMORY_CONSOLIDATION,
    variables: [],
    user: false,
  },
  [PROMPT_IDS.CLASSROOM_AGENT_PROFILES]: {
    id: PROMPT_IDS.CLASSROOM_AGENT_PROFILES,
    variables: [
      'courseTitle',
      'courseDescription',
      'sceneOutlines',
      'languageDirective',
    ],
    user: true,
  },
  [PROMPT_IDS.CLASSROOM_DISCUSSION_DIRECTOR]: {
    id: PROMPT_IDS.CLASSROOM_DISCUSSION_DIRECTOR,
    variables: [
      'agentList',
      'respondedList',
      'conversationSummary',
      'discussionSection',
      'whiteboardSection',
      'studentProfileSection',
      'rule1',
      'turnCountPlusOne',
      'whiteboardOpenText',
    ],
    user: false,
    provenance: {
      sourceRepository: 'OpenMAIC',
      sourceCommit: '1466a55eef9e31e229a0e2e60a0811020d7b06e2',
      files: {
        'system.en.md': '3f4b581ef8f136ce1b2413a5548adb7cf852c5a9494c1b620a2e28d1e15328a0',
      },
    },
  },
  [PROMPT_IDS.CLASSROOM_DISCUSSION_PARTICIPANT]: {
    id: PROMPT_IDS.CLASSROOM_DISCUSSION_PARTICIPANT,
    variables: [
      'agentName',
      'persona',
      'roleGuideline',
      'peerContext',
      'languageConstraint',
      'stateContext',
      'chalkboardState',
      'chalkboardGuidelines',
      'discussionContextSection',
      'lengthGuidelines',
    ],
    user: false,
    adaptedFrom: {
      sourceRepository: 'OpenMAIC',
      sourceCommit: '1466a55eef9e31e229a0e2e60a0811020d7b06e2',
      sourceFile: 'lib/prompts/templates/agent-system/system.md',
      sourceHash: '7da837b795d1d6bb6d3cbc029c3323ef2700384ddacf93ad8b1af4ab8e8ae63e',
      reason: 'Chalk now exposes the same interleaved text/action envelope and wb_* capabilities, but keeps its shorter discussion role and response guidance plus strict server-side action validation.',
    },
  },
} as const satisfies { [Id in PromptId]: PromptDefinition<Id> };

export const snippetRegistry = {} as const satisfies Record<string, string>;

export type SnippetId = keyof typeof snippetRegistry;
