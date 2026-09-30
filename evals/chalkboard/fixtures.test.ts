import { describe, expect, it } from 'vitest';

import {
  loadAnswerContentScenarios,
  loadAnsweringScenarios,
  loadOutlineLanguageScenarios,
  loadPrematureEndScenarios,
  loadWhiteboardScenarios,
  selectDefaultWhiteboardScenarios,
} from './fixtures.js';

describe('migrated Chalk classroom fixtures', () => {
  it('preserves every non-PBL scenario from the pinned source snapshot', async () => {
    await expect(loadPrematureEndScenarios()).resolves.toHaveLength(5);
    await expect(loadAnsweringScenarios()).resolves.toHaveLength(7);
    await expect(loadAnswerContentScenarios()).resolves.toHaveLength(12);
    await expect(loadOutlineLanguageScenarios()).resolves.toHaveLength(50);
    await expect(loadWhiteboardScenarios()).resolves.toHaveLength(6);
  });

  it('uses only math whiteboard scenarios for the default Chalk gate', async () => {
    const selected = selectDefaultWhiteboardScenarios(await loadWhiteboardScenarios());
    expect(selected.map((scenario) => scenario.id).sort()).toEqual([
      'math-quadratic-inequality',
      'primary-math-rotation',
    ]);
    expect(selected.every((scenario) => scenario.tags.includes('math'))).toBe(true);
  });
});
