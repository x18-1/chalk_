import type { Scene, SceneType } from './schema';

export interface SceneView {
  id: string;
  title: string;
  order: number;
  type: SceneType;
  actionCount: number;
  content: Record<string, unknown>;
}

export interface ClassroomParticipant {
  id: string;
  name: string;
  role: 'teacher' | 'assistant' | 'student';
  avatar?: string;
  color?: string;
  persona?: string;
}

export function participantsFromClassroom(input: unknown): ClassroomParticipant[] {
  if (typeof input !== 'object' || input === null) return [];
  const value = input as Record<string, unknown>;
  const rawStage = typeof value.stage === 'object' && value.stage !== null ? value.stage as Record<string, unknown> : {};
  const agents = Array.isArray(value.agents)
    ? value.agents
    : Array.isArray(rawStage.agentProfiles)
      ? rawStage.agentProfiles
      : Array.isArray(rawStage.agentIds)
        ? rawStage.agentIds.map((id) => ({ id }))
        : [];
  return agents.flatMap((rawAgent, index) => {
    if (typeof rawAgent === 'string') {
      return [{ id: rawAgent, name: rawAgent, role: 'student' as const }];
    }
    if (typeof rawAgent !== 'object' || rawAgent === null) return [];
    const agent = rawAgent as Record<string, unknown>;
    const role = agent.role === 'teacher' ? 'teacher' : agent.role === 'assistant' ? 'assistant' : 'student';
    return [{
      id: typeof agent.id === 'string' ? agent.id : `agent-${index + 1}`,
      name: typeof agent.name === 'string' && agent.name.trim()
        ? agent.name
        : typeof agent.id === 'string' && agent.id.trim()
          ? agent.id
          : `课堂成员 ${index + 1}`,
      role,
      ...(typeof agent.avatar === 'string' ? { avatar: agent.avatar } : {}),
      ...(typeof agent.color === 'string' ? { color: agent.color } : {}),
      ...(typeof agent.persona === 'string' ? { persona: agent.persona } : {}),
    }];
  });
}

/**
 * OpenMAIC's `.maic.zip` manifest deliberately omits runtime IDs and stage
 * ownership fields. Keeping this normalization at the contract boundary lets
 * imported classroom packages and HTTP classrooms share the same document shape.
 */
export function normalizeClassroomDocument(input: unknown, fallbackStageId = 'imported-classroom'): unknown {
  const value = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
  const rawStage = typeof value.stage === 'object' && value.stage !== null ? value.stage as Record<string, unknown> : {};
  const stageId = typeof rawStage.id === 'string' && rawStage.id.trim()
    ? rawStage.id
    : typeof value.id === 'string' && value.id.trim()
      ? value.id
      : fallbackStageId;
  const now = Date.now();
  const stage = {
    ...rawStage,
    id: stageId,
    name: typeof rawStage.name === 'string' && rawStage.name.trim() ? rawStage.name : 'Imported Classroom',
    createdAt: typeof rawStage.createdAt === 'number' ? rawStage.createdAt : now,
    updatedAt: typeof rawStage.updatedAt === 'number' ? rawStage.updatedAt : now,
    ...(Array.isArray(value.agents) ? { agentProfiles: value.agents } : {}),
  };
  const scenes = Array.isArray(value.scenes) ? value.scenes.map((rawScene, index) => {
    const scene = typeof rawScene === 'object' && rawScene !== null ? rawScene as Record<string, unknown> : {};
    const order = typeof scene.order === 'number' ? scene.order : index;
    const sceneId = typeof scene.id === 'string' && scene.id.trim() ? scene.id : `${stageId}-scene-${order + 1}`;
    const actions = Array.isArray(scene.actions) ? scene.actions.map((rawAction, actionIndex) => {
      const action = typeof rawAction === 'object' && rawAction !== null ? rawAction as Record<string, unknown> : {};
      return {
        ...action,
        id: typeof action.id === 'string' && action.id.trim() ? action.id : `${sceneId}-action-${actionIndex + 1}`,
      };
    }) : undefined;
    return {
      ...scene,
      id: sceneId,
      stageId,
      order,
      title: typeof scene.title === 'string' ? scene.title : `Scene ${order + 1}`,
      createdAt: typeof scene.createdAt === 'number' ? scene.createdAt : now,
      updatedAt: typeof scene.updatedAt === 'number' ? scene.updatedAt : now,
      actions,
    };
  }) : [];
  return { ...value, stage, scenes };
}

export function toSceneView(scene: Scene): SceneView {
  return {
    id: scene.id,
    title: scene.title,
    order: scene.order,
    type: scene.type,
    actionCount: scene.actions?.length ?? 0,
    content: scene.content as Record<string, unknown>,
  };
}
