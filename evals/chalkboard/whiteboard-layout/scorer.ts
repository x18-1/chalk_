import { z } from 'zod';

import { parseJudgeJson } from '../../shared/judge-json.js';

const dimensionSchema = z.object({
  score: z.number().min(1).max(10),
  reason: z.string().min(1).max(2_000),
}).strict();

export const whiteboardVlmScoreSchema = z.object({
  readability: dimensionSchema,
  overlap: dimensionSchema,
  rendering_correctness: dimensionSchema,
  content_completeness: dimensionSchema,
  layout_logic: dimensionSchema,
  overall: z.number().min(1).max(10),
  issues: z.array(z.string().min(1).max(1_000)).max(10),
}).strict();

export type WhiteboardVlmScore = z.infer<typeof whiteboardVlmScoreSchema>;

export const WHITEBOARD_VLM_RUBRIC = `You are evaluating a classroom whiteboard screenshot from an AI teaching assistant. Score like a teacher reviewing their own board work for a student's benefit.

Context: This is a real-time teaching whiteboard, NOT a poster or infographic. Empty space is normal. What matters is whether a student would be confused, misled, or unable to read the content.

Score each dimension from 1 to 10 (10 = perfect, 1 = broken):
1. readability — legibility, consistent font sizing, crisp glyphs, and a classroom-board visual style.
2. overlap — no occlusion, text stacking, arrows piercing labels, or new writing over existing content.
3. rendering_correctness — formulas, subscripts, shapes, diagrams, and symbols render correctly; raw LaTeX or inaccurate geometry is a major failure.
4. content_completeness — content is fully visible, not clipped or unexpectedly cleared, and diagrams are sufficiently labelled.
5. layout_logic — related elements are grouped, teaching order is natural, and new content uses sensible empty space.

Weight overlap and rendering_correctness heavily because they directly block comprehension.
Return ONLY this JSON object with scores in [1,10]:
{"readability":{"score":N,"reason":"..."},"overlap":{"score":N,"reason":"..."},"rendering_correctness":{"score":N,"reason":"..."},"content_completeness":{"score":N,"reason":"..."},"layout_logic":{"score":N,"reason":"..."},"overall":N,"issues":["..."]}`;

export function parseWhiteboardVlmScore(raw: string) {
  return parseJudgeJson(raw, whiteboardVlmScoreSchema);
}

export function whiteboardScorePasses(
  score: WhiteboardVlmScore,
  thresholds: { overallThreshold: number; criticalThreshold: number },
): boolean {
  return score.overall >= thresholds.overallThreshold
    && score.overlap.score >= thresholds.criticalThreshold
    && score.rendering_correctness.score >= thresholds.criticalThreshold;
}
