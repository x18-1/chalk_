import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parse } from "yaml";
import type { SkillSource } from "./skill-registry";

export type Skill = {
  name: string;
  description: string;
  filePath: string;
  content: string;
  disableModelInvocation?: boolean;
};

export type SkillDiagnostic = {
  type: "warning";
  code: "read_failed" | "parse_failed" | "invalid_metadata" | "list_failed";
  message: string;
  path: string;
  sourceId: string;
};

const metadataKeys = new Set([
  "name", "description", "title", "version", "source", "requires", "paths",
  "always", "userInvocable", "disableModelInvocation", "disable-model-invocation",
]);

// Chalk ships one SKILL.md per direct child. A reference or an asset cannot
// independently become a Skill, even if it contains a nested SKILL.md.
export async function loadSkills(cwd: string, sources: readonly SkillSource[]) {
  const skills: { skill: Skill; source: SkillSource }[] = [];
  const diagnostics: SkillDiagnostic[] = [];
  for (const source of sources) {
    const root = resolve(cwd, source.path);
    const warn = (path: string, code: SkillDiagnostic["code"], message: string) =>
      diagnostics.push({ type: "warning", code, message, path: relative(root, path) || ".", sourceId: source.id });
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      warn(root, "list_failed", "Cannot list Skill directory");
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const directory = join(root, entry.name);
      const filePath = join(directory, "SKILL.md");
      let text;
      try {
        const files = await readdir(directory, { withFileTypes: true });
        if (!files.some((f) => f.isFile() && f.name === "SKILL.md")) continue;
        text = (await readFile(filePath, "utf8")).replace(/\r\n?/g, "\n");
      } catch {
        warn(filePath, "read_failed", "Cannot read Skill file");
        continue;
      }
      const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
      if (!header) {
        warn(filePath, "invalid_metadata", "Expected Skill frontmatter");
        continue;
      }
      let meta: unknown;
      try {
        meta = parse(header[1]!, { maxAliasCount: 0 });
      } catch {
        warn(filePath, "parse_failed", "Invalid Skill frontmatter");
        continue;
      }
      if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
        warn(filePath, "invalid_metadata", "Expected Skill frontmatter");
        continue;
      }
      const fields = meta as Record<string, unknown>;
      const { name, description } = fields;
      const flags = [fields["disable-model-invocation"], fields.disableModelInvocation];
      if (typeof name !== "string" || name !== entry.name || name.length > 64 ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
        typeof description !== "string" || !description.trim() || description.length > 1024 ||
        flags.some((value) => value !== undefined && typeof value !== "boolean")) {
        warn(filePath, "invalid_metadata", "Invalid Skill name, description or invocation flag");
        continue;
      }
      for (const key of Object.keys(fields)) {
        if (!metadataKeys.has(key)) warn(filePath, "invalid_metadata", `Ignored Skill field: ${key}`);
      }
      skills.push({
        source,
        skill: {
          name, description: description.trim(), filePath,
          content: text.slice(header[0].length).trim(),
          disableModelInvocation: flags.includes(true),
        },
      });
    }
  }
  return { skills, diagnostics };
}
