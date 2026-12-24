import { z } from 'zod';
import { parseStageDocument } from './schema';

export type RuntimeMode = 'idle' | 'playing' | 'paused' | 'completed';

export interface RuntimeSnapshot {
  version: 1;
  stageId: string;
  sceneId: string | null;
  sceneIndex: number;
  actionIndex: number;
  mode: RuntimeMode;
  completed: boolean;
}

export const CursorSnapshotSchema = z.object({
  version: z.literal(1),
  stageId: z.string().min(1),
  sceneId: z.string().min(1).nullable(),
  sceneIndex: z.number().int().nonnegative(),
  actionIndex: z.number().int().nonnegative(),
  mode: z.enum(['idle', 'playing', 'paused', 'completed']),
  completed: z.boolean(),
});

export type CursorValidationResult =
  | { ok: true; cursor: RuntimeSnapshot }
  | { ok: false; reason: string };

/** Create the canonical initial playback cursor for a validated StageDocument. */
export function createInitialCursor(documentInput: unknown): RuntimeSnapshot {
  const document = parseStageDocument(documentInput);
  const scenes = [...document.scenes].sort((left, right) => left.order - right.order);
  const firstScene = scenes[0];
  return {
    version: 1,
    stageId: document.stage.id,
    sceneId: firstScene?.id ?? null,
    sceneIndex: 0,
    actionIndex: 0,
    mode: 'idle',
    completed: false,
  };
}

/** Validate that a cursor snapshot strictly matches a Classroom Artifact document. */
export function validateCursorForDocument(
  cursorInput: unknown,
  documentInput: unknown,
): CursorValidationResult {
  const parsed = CursorSnapshotSchema.safeParse(cursorInput);
  if (!parsed.success) {
    return { ok: false, reason: 'Invalid cursor snapshot schema' };
  }
  const cursor = parsed.data;
  if (cursor.completed !== (cursor.mode === 'completed')) {
    return { ok: false, reason: 'Cursor completed flag does not match mode' };
  }

  let document;
  try {
    document = parseStageDocument(documentInput);
  } catch {
    return { ok: false, reason: 'Invalid stage document' };
  }

  if (cursor.stageId !== document.stage.id) {
    return { ok: false, reason: 'Cursor stageId does not match document' };
  }

  const scenes = [...document.scenes].sort((left, right) => left.order - right.order);
  if (cursor.sceneId === null) {
    if (scenes.length === 0 && cursor.sceneIndex === 0 && cursor.actionIndex === 0) {
      return { ok: true, cursor };
    }
    return { ok: false, reason: 'Cursor sceneId is null for a non-empty stage' };
  }

  const sceneIndex = scenes.findIndex((scene) => scene.id === cursor.sceneId);
  if (sceneIndex === -1) {
    return { ok: false, reason: 'Cursor sceneId does not exist in document' };
  }
  const scene = scenes[sceneIndex]!;
  if (scene.type === 'pbl') {
    return { ok: false, reason: 'Unsupported scene type: pbl' };
  }
  if (cursor.sceneIndex !== sceneIndex) {
    return { ok: false, reason: 'Cursor sceneIndex does not match scene order' };
  }
  const actionCount = scene.actions?.length ?? 0;
  if (cursor.actionIndex > actionCount) {
    return { ok: false, reason: 'Cursor actionIndex exceeds scene action count' };
  }

  return { ok: true, cursor };
}
