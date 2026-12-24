import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { StageSchema } from '../../src/schema.js';

const liveClassroom = JSON.parse(
  readFileSync(new URL('../fixtures/openmaic-live-classroom.json', import.meta.url), 'utf8'),
) as unknown;

describe('live OpenMAIC classroom contract compatibility', () => {
  it('validates the complete real Stage -> Scene -> Action response', () => {
    const result = StageSchema.safeParse(liveClassroom);
    expect(result.success).toBe(true);
    if (!result.success) return;

    expect(result.data.stage.id).toBe('4DuyVUkWv3');
    expect(result.data.scenes).toHaveLength(5);
    expect(result.data.scenes.map((scene) => scene.type)).toEqual([
      'slide',
      'slide',
      'slide',
      'interactive',
      'quiz',
    ]);
    expect(result.data.scenes.flatMap((scene) => scene.actions ?? [])).toHaveLength(43);
    expect(result.data.scenes[3]?.content).toMatchObject({
      type: 'interactive',
      html: expect.any(String),
      widgetType: 'simulation',
    });
    expect(result.data.scenes[4]?.content).toMatchObject({
      type: 'quiz',
      questions: expect.arrayContaining([expect.objectContaining({ id: 'q1' })]),
    });
  });
});
