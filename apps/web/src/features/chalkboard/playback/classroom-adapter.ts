import {
  normalizeClassroomDocument,
  parseStageDocument,
  participantsFromClassroom,
  toSceneView,
  type ClassroomParticipant,
  type SceneView,
  type StageDocument,
} from '@chalk/chalkboard';
import { createChalkboardRuntime, type ChalkboardRuntime } from './runtime';

export interface AdaptedClassroom {
  document: StageDocument;
  runtime: ChalkboardRuntime;
  scenes: readonly SceneView[];
  participants: readonly ClassroomParticipant[];
}

/**
 * Convert an HTTP classroom envelope into a validated StageDocument plus the
 * Web playback runtime and view projections.
 */
export function adaptOpenMaicClassroomResponse(input: unknown): AdaptedClassroom {
  if (typeof input !== 'object' || input === null || (input as Record<string, unknown>).success !== true) {
    throw new Error('Invalid classroom response envelope');
  }
  const classroom = (input as Record<string, unknown>).classroom;
  const normalizedClassroom = normalizeClassroomDocument(classroom);
  const document = parseStageDocument(normalizedClassroom);
  return {
    document,
    runtime: createChalkboardRuntime(document),
    scenes: document.scenes
      .slice()
      .sort((left, right) => left.order - right.order)
      .map(toSceneView),
    participants: participantsFromClassroom(normalizedClassroom),
  };
}
