import type { SceneView } from "@chalk/chalkboard";

export const DEFAULT_SPLIT_RATIO = 0.28;
export const MIN_SPLIT_RATIO = 0.24;
export const MAX_SPLIT_RATIO = 0.52;

export type WorkspaceStageState =
  | { kind: "closed" }
  | { kind: "scene"; toolCallId: string; scene: SceneView }
  | {
      kind: "classroom";
      classroomId: string | null;
      draftRunId: string | null;
      artifactId?: string | null;
      focusSceneId?: string | null;
      title?: string;
    };

export type ChatStageCardItem =
  | { kind: "scene"; toolCallId: string; scene: SceneView }
  | {
      kind: "classroom_created";
      toolCallId: string;
      classroomId: string;
      artifactId: string;
      title: string;
      plannedCount: number;
    }
  | {
      kind: "classroom_scene_added";
      toolCallId: string;
      classroomId: string;
      artifactId: string;
      title: string;
      sceneId: string;
      sceneTitle: string;
      sceneType: "slide" | "interactive" | "quiz";
      order: number;
      sceneCount: number;
      plannedCount: number;
      actionCount: number;
    }
  | {
      kind: "classroom_generation";
      toolCallId: string;
      runId: string;
      classroomId: string | null;
      title: string;
      status: string;
    }
  | {
      kind: "classroom_open";
      toolCallId: string;
      classroomId: string;
      title: string;
      artifactId?: string;
      sceneCount?: number;
    };

export type ConversationStageScene = {
  toolCallId: string;
  scene: SceneView;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function extractSceneFromDetails(value: unknown): SceneView | null {
  const details = asRecord(value);
  if (details?.type !== "scene") return null;
  const scene = asRecord(details.scene);
  if (
    !scene ||
    typeof scene.id !== "string" ||
    typeof scene.title !== "string" ||
    typeof scene.type !== "string"
  ) {
    return null;
  }
  const content = asRecord(scene.content);
  if (!content || content.type !== scene.type) return null;
  return {
    id: scene.id,
    title: scene.title,
    order: typeof scene.order === "number" ? scene.order : 0,
    type: scene.type as SceneView["type"],
    actionCount: typeof scene.actionCount === "number" ? scene.actionCount : 0,
    content,
  };
}

export function extractStageCardFromToolDetails(
  toolCallId: string,
  value: unknown,
): ChatStageCardItem | null {
  const details = asRecord(value);
  if (!details || typeof details.type !== "string") return null;

  if (details.type === "scene") {
    const scene = extractSceneFromDetails(details);
    return scene ? { kind: "scene", toolCallId, scene } : null;
  }

  if (details.type === "classroom_created") {
    if (typeof details.classroomId !== "string" || !details.classroomId.trim()) return null;
    if (typeof details.artifactId !== "string" || !details.artifactId.trim()) return null;
    const title =
      typeof details.title === "string" && details.title.trim()
        ? details.title.trim()
        : "新建课堂";
    const plannedCount = Array.isArray(details.plannedScenes) ? details.plannedScenes.length : 0;
    return {
      kind: "classroom_created",
      toolCallId,
      classroomId: details.classroomId.trim(),
      artifactId: details.artifactId.trim(),
      title,
      plannedCount,
    };
  }

  if (details.type === "classroom_scene_added") {
    if (typeof details.classroomId !== "string" || !details.classroomId.trim()) return null;
    if (typeof details.artifactId !== "string" || !details.artifactId.trim()) return null;
    if (typeof details.sceneId !== "string" || !details.sceneId.trim()) return null;
    const sceneType =
      details.sceneType === "interactive" || details.sceneType === "quiz"
        ? details.sceneType
        : "slide";
    return {
      kind: "classroom_scene_added",
      toolCallId,
      classroomId: details.classroomId.trim(),
      artifactId: details.artifactId.trim(),
      title:
        typeof details.title === "string" && details.title.trim()
          ? details.title.trim()
          : "Chalkboard 课堂",
      sceneId: details.sceneId.trim(),
      sceneTitle:
        typeof details.sceneTitle === "string" && details.sceneTitle.trim()
          ? details.sceneTitle.trim()
          : "新页面",
      sceneType,
      order: typeof details.order === "number" ? details.order : 1,
      sceneCount: typeof details.sceneCount === "number" ? details.sceneCount : 1,
      plannedCount: typeof details.plannedCount === "number" ? details.plannedCount : 1,
      actionCount: typeof details.actionCount === "number" ? details.actionCount : 0,
    };
  }

  if (details.type === "classroom_generation") {
    if (typeof details.runId !== "string" || !details.runId.trim()) return null;
    const classroomId =
      typeof details.classroomId === "string" && details.classroomId.trim()
        ? details.classroomId.trim()
        : null;
    const title =
      typeof details.title === "string" && details.title.trim()
        ? details.title.trim()
        : "新建课堂";
    const status =
      typeof details.status === "string" && details.status.trim()
        ? details.status.trim()
        : "queued";
    return {
      kind: "classroom_generation",
      toolCallId,
      runId: details.runId.trim(),
      classroomId,
      title,
      status,
    };
  }

  if (details.type === "classroom_open") {
    if (typeof details.classroomId !== "string" || !details.classroomId.trim()) return null;
    const title =
      typeof details.title === "string" && details.title.trim()
        ? details.title.trim()
        : "Chalkboard 课堂";
    return {
      kind: "classroom_open",
      toolCallId,
      classroomId: details.classroomId.trim(),
      title,
      ...(typeof details.artifactId === "string" && details.artifactId.trim()
        ? { artifactId: details.artifactId.trim() }
        : {}),
      ...(typeof details.sceneCount === "number" ? { sceneCount: details.sceneCount } : {}),
    };
  }

  return null;
}

export function stageStateFromCard(
  card: ChatStageCardItem,
): Exclude<WorkspaceStageState, { kind: "closed" }> {
  if (card.kind === "scene") {
    return {
      kind: "scene",
      toolCallId: card.toolCallId,
      scene: card.scene,
    };
  }
  if (card.kind === "classroom_created") {
    return {
      kind: "classroom",
      classroomId: card.classroomId,
      draftRunId: null,
      artifactId: card.artifactId,
      title: card.title,
    };
  }
  if (card.kind === "classroom_scene_added") {
    return {
      kind: "classroom",
      classroomId: card.classroomId,
      draftRunId: null,
      artifactId: card.artifactId,
      focusSceneId: card.sceneId,
      title: card.title,
    };
  }
  if (card.kind === "classroom_generation") {
    return {
      kind: "classroom",
      classroomId: card.classroomId,
      draftRunId: card.runId,
      title: card.title,
    };
  }
  return {
    kind: "classroom",
    classroomId: card.classroomId,
    draftRunId: null,
    ...(card.artifactId ? { artifactId: card.artifactId } : {}),
    title: card.title,
  };
}

export function isCardActiveOnStage(
  card: ChatStageCardItem,
  stage: WorkspaceStageState,
): boolean {
  if (stage.kind === "closed") return false;
  if (card.kind === "scene") {
    return stage.kind === "scene" && stage.toolCallId === card.toolCallId;
  }
  if (stage.kind !== "classroom") return false;
  if (card.kind === "classroom_generation") {
    if (stage.draftRunId && stage.draftRunId === card.runId) return true;
    return Boolean(card.classroomId && stage.classroomId === card.classroomId);
  }
  return stage.classroomId === card.classroomId;
}

export function collectConversationScenes(
  cards: readonly ChatStageCardItem[],
): ConversationStageScene[] {
  const seen = new Set<string>();
  const scenes: ConversationStageScene[] = [];
  for (const card of cards) {
    if (card.kind !== "scene" || seen.has(card.toolCallId)) continue;
    seen.add(card.toolCallId);
    scenes.push({ toolCallId: card.toolCallId, scene: card.scene });
  }
  return scenes;
}

export function latestStageStateFromCards(
  cards: readonly ChatStageCardItem[],
): WorkspaceStageState {
  const last = cards.at(-1);
  return last ? stageStateFromCard(last) : { kind: "closed" };
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio));
}
