import { type RuntimeTool } from '@chalk/agent-harness';
import { createReadSkillTool } from './tool';

export function createSkillTools(
  registry: Parameters<typeof createReadSkillTool>[0],
  enabledSkillNames: ReadonlySet<string>,
): RuntimeTool[] {
  return [createReadSkillTool(registry, enabledSkillNames)];
}
