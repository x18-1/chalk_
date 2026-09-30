import { buildPrompt, PROMPT_IDS } from '../../../apps/api/src/prompts/index.js';

export type ClassroomDiscussionParticipant = {
  id: string;
  name: string;
  role: 'teacher' | 'assistant' | 'student';
  persona: string;
};

export type ClassroomDiscussionMessage = {
  sender: 'student' | 'agent' | 'system';
  content: string;
  agentId?: string;
  agentName?: string;
  agentRole?: string;
};

export type ClassroomDiscussionResponse = {
  agentId: string;
  agentName: string;
  contentPreview: string;
  actionCount: number;
};

export function buildDirectorPrompt(input: {
  participants: readonly ClassroomDiscussionParticipant[];
  messages: readonly ClassroomDiscussionMessage[];
  responses: readonly ClassroomDiscussionResponse[];
  topic: string;
  prompt: string | null;
  chalkboardDescription: string;
  studentProfileSection: string;
  turnCount: number;
  whiteboardOpen: boolean;
}) {
  return buildPrompt(PROMPT_IDS.CLASSROOM_DISCUSSION_DIRECTOR, {
    agentList: participantList(input.participants),
    respondedList: respondedList(input.responses),
    conversationSummary: conversationSummary(input.messages),
    discussionSection: `\n# Discussion Mode\nTopic: "${input.topic}"${input.prompt ? `\nPrompt: "${input.prompt}"` : ''}\nThis is a student-initiated discussion, not a Q&A session.\n`,
    whiteboardSection: `\n# Live Chalkboard\n${input.chalkboardDescription}\n`,
    studentProfileSection: input.studentProfileSection,
    rule1: input.turnCount === 0
      ? '1. First classify the latest human turn. If it is only an acknowledgment with no question, confusion, frustration, or new idea (for example "I understand"), output END. Otherwise route the unresolved turn to the teacher. After the teacher answers, other participants may add one distinct, useful perspective.'
      : '1. The teacher should address each unresolved human student turn before other participants add a distinct, useful perspective.',
    turnCountPlusOne: input.turnCount + 1,
    whiteboardOpenText: input.whiteboardOpen ? 'OPEN' : 'CLOSED',
  });
}

export function parseDirectorDecision(text: string, allowedIds: ReadonlySet<string>) {
  try {
    const match = text.match(/\{[\s\S]*?"next_agent"[\s\S]*?\}/);
    if (!match) return { kind: 'end' as const };
    const value = (JSON.parse(match[0]) as { next_agent?: unknown }).next_agent;
    if (value === 'USER') return { kind: 'user' as const };
    if (value === 'END' || value === null || value === undefined) return { kind: 'end' as const };
    return typeof value === 'string' && allowedIds.has(value)
      ? { kind: 'agent' as const, agentId: value }
      : { kind: 'end' as const };
  } catch {
    return { kind: 'end' as const };
  }
}

export function buildParticipantPrompt(input: {
  participant: ClassroomDiscussionParticipant;
  responses: readonly ClassroomDiscussionResponse[];
  stateContext: string;
  chalkboardDescription: string;
  topic: string;
  discussionPrompt: string | null;
}) {
  const peerContext = input.responses.length === 0
    ? ''
    : `Other participants already said:\n${input.responses.map((response) => `- ${response.agentName}: ${response.contentPreview}`).join('\n')}\nAdd a distinct perspective; do not repeat them.`;
  return buildPrompt(PROMPT_IDS.CLASSROOM_DISCUSSION_PARTICIPANT, {
    agentName: input.participant.name,
    persona: input.participant.persona,
    roleGuideline: roleGuideline(input.participant.role),
    peerContext,
    languageConstraint: 'Respond in the same language as the human student.',
    stateContext: input.stateContext,
    chalkboardState: input.chalkboardDescription,
    discussionContextSection: `Topic: ${input.topic}${input.discussionPrompt ? `\nGuiding prompt: ${input.discussionPrompt}` : ''}`,
    lengthGuidelines: lengthGuideline(input.participant.role),
    chalkboardGuidelines: input.participant.role === 'student'
      ? 'Default to speech only. Use the Live Chalkboard only when the human or teacher explicitly invited you to show work on it.'
      : 'Use the Live Chalkboard for one concise visual when it materially helps the explanation. Do not redraw content already visible on the slide or Chalkboard.',
  });
}

function conversationSummary(messages: readonly ClassroomDiscussionMessage[]) {
  return messages
    .slice(-12)
    .map((message) => message.sender === 'student'
      ? `[Student (Human)]: ${message.content}`
      : message.sender === 'agent'
        ? `[Agent] ${message.agentName ?? message.agentId ?? 'Classroom Agent'}: ${message.content}`
        : `[System]: ${message.content}`)
    .join('\n');
}

function participantList(participants: readonly ClassroomDiscussionParticipant[]) {
  return participants
    .map((participant) => `- id: "${participant.id}", name: "${participant.name}", role: ${participant.role}, priority: ${participant.role === 'teacher' ? 10 : participant.role === 'assistant' ? 7 : 5}`)
    .join('\n');
}

function respondedList(responses: readonly ClassroomDiscussionResponse[]) {
  return responses.length === 0
    ? 'None yet.'
    : responses
        .map((response) => `- ${response.agentName} (${response.agentId}): "${response.contentPreview}" [${response.actionCount} actions]`)
        .join('\n');
}

function roleGuideline(role: ClassroomDiscussionParticipant['role']) {
  if (role === 'teacher') return 'teacher — lead with a direct, accurate explanation and invite the student to think';
  if (role === 'assistant') return 'teaching assistant — add one simpler analogy or missing detail without repeating the teacher';
  return 'student peer — contribute one concise question, observation, or alternative perspective';
}

function lengthGuideline(role: ClassroomDiscussionParticipant['role']) {
  return role === 'teacher'
    ? 'Keep the response conversational and focused, usually 2–3 short sentences.'
    : 'Keep the response to 1–2 short sentences so the supporting role does not take over.';
}
