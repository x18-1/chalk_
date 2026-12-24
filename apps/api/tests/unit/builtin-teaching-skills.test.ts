import { describe, expect, it } from 'vitest';

import { loadBuiltinSkillCatalog } from '../../src/agent/user-tools';

const TEACHING_SKILLS = [
  'stage-design',
  'slide-craft',
  'classroom-explanation',
  'deep-interactive',
  'feynman-learning',
  'k12-core-literacy-planning',
  'learning-to-learn',
  'lecture-style',
  'predict-observe-explain',
  'spiral-curriculum',
  'understanding-by-design',
  'workshop-style',
  'zone-of-proximal-development',
] as const;

const REMOVED_LEGACY_SKILLS = [
  'chalkboard-classroom',
  'chalkboard-scene-design',
  'find-skills',
  'firecrawl',
  'teach',
  'education-learning',
] as const;

const FORBIDDEN_OPENMAIC_WORKBENCH_TOOLS = [
  'create_stage',
  'patch_stage',
  'edit_deck',
  'set_roster',
  'generate_tts',
  '/pro-editing',
];

describe('Builtin Chalk teaching skills catalog', () => {
  it('loads all 13 curated official OpenMAIC teaching skills with zero diagnostics and no legacy junk skills', async () => {
    const { registry, snapshot } = await loadBuiltinSkillCatalog();
    expect(snapshot.diagnostics).toEqual([]);

    const names = new Set(snapshot.skills.map((skill) => skill.name));
    for (const removed of REMOVED_LEGACY_SKILLS) {
      expect(names.has(removed), `Legacy/unwanted skill ${removed} must be removed`).toBe(false);
    }
    for (const name of TEACHING_SKILLS) {
      expect(names.has(name), `Expected builtin skill ${name}`).toBe(true);
      const details = registry.inspect(name);
      expect(details.content.length).toBeGreaterThan(80);
      for (const forbidden of FORBIDDEN_OPENMAIC_WORKBENCH_TOOLS) {
        expect(details.content, `${name} must not reference ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  it('resolves bundled references for K-12, POE, and ZPD skills cleanly', async () => {
    const { registry } = await loadBuiltinSkillCatalog();
    const enabled = new Set<string>(TEACHING_SKILLS);

    const k12Math = await registry.readReference(
      'k12-core-literacy-planning',
      'references/subjects/mathematics.md',
      enabled,
    );
    expect(k12Math.length).toBeGreaterThan(200);

    const k12Core = await registry.readReference(
      'k12-core-literacy-planning',
      'references/core-literacy.md',
      enabled,
    );
    expect(k12Core.length).toBeGreaterThan(200);

    const poeLesson = await registry.readReference(
      'predict-observe-explain',
      'references/inquiry-lesson.md',
      enabled,
    );
    expect(poeLesson.length).toBeGreaterThan(200);

    const zpdExercise = await registry.readReference(
      'zone-of-proximal-development',
      'references/exercise-lesson.md',
      enabled,
    );
    expect(zpdExercise.length).toBeGreaterThan(200);
  });
});
