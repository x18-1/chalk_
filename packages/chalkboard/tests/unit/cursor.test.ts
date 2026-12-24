import { describe, expect, it } from 'vitest';
import { openMaicStageFixture } from '../fixtures/openmaic-stage.js';
import {
  CursorSnapshotSchema,
  createInitialCursor,
  validateCursorForDocument,
} from '../../src/cursor.js';

describe('cursor contract and validation', () => {
  it('creates the canonical initial cursor for a stage document', () => {
    const cursor = createInitialCursor(openMaicStageFixture);

    expect(CursorSnapshotSchema.parse(cursor)).toEqual({
      version: 1,
      stageId: 'stage-equation-properties-v1',
      sceneId: 'scene-balance',
      sceneIndex: 0,
      actionIndex: 0,
      mode: 'idle',
      completed: false,
    });
  });

  it('accepts valid cursors and rejects out-of-bounds, mismatched, or unsupported cursors', () => {
    expect(validateCursorForDocument({
      version: 1,
      stageId: 'stage-equation-properties-v1',
      sceneId: 'scene-operation',
      sceneIndex: 1,
      actionIndex: 1,
      mode: 'paused',
      completed: false,
    }, openMaicStageFixture)).toMatchObject({ ok: true });

    expect(validateCursorForDocument({
      version: 1,
      stageId: 'other-stage',
      sceneId: 'scene-operation',
      sceneIndex: 1,
      actionIndex: 0,
      mode: 'paused',
      completed: false,
    }, openMaicStageFixture)).toMatchObject({ ok: false });

    expect(validateCursorForDocument({
      version: 1,
      stageId: 'stage-equation-properties-v1',
      sceneId: 'scene-operation',
      sceneIndex: 0,
      actionIndex: 0,
      mode: 'paused',
      completed: false,
    }, openMaicStageFixture)).toMatchObject({ ok: false });

    expect(validateCursorForDocument({
      version: 1,
      stageId: 'stage-equation-properties-v1',
      sceneId: 'scene-operation',
      sceneIndex: 1,
      actionIndex: 5,
      mode: 'paused',
      completed: false,
    }, openMaicStageFixture)).toMatchObject({ ok: false });

    expect(validateCursorForDocument({
      version: 1,
      stageId: 'stage-equation-properties-v1',
      sceneId: 'scene-pbl',
      sceneIndex: 3,
      actionIndex: 0,
      mode: 'paused',
      completed: false,
    }, openMaicStageFixture)).toMatchObject({ ok: false });

    expect(validateCursorForDocument({
      version: 1,
      stageId: 'stage-equation-properties-v1',
      sceneId: 'scene-balance',
      sceneIndex: 0,
      actionIndex: 0,
      mode: 'paused',
      completed: true,
    }, openMaicStageFixture)).toMatchObject({ ok: false });

    expect(validateCursorForDocument({
      version: 1,
      stageId: 'stage-equation-properties-v1',
      sceneId: null,
      sceneIndex: 0,
      actionIndex: 0,
      mode: 'idle',
      completed: false,
    }, openMaicStageFixture)).toMatchObject({ ok: false });
  });
});
