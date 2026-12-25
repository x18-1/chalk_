import { CursorSnapshotSchema } from '@chalk/chalkboard';
import { z } from 'zod';

const discussionTargetKindSchema = z.enum(['learning_session', 'generation_run']);

export const createClassroomDiscussionSchema = z.object({
  kind: discussionTargetKindSchema,
  id: z.string().uuid(),
  sceneId: z.string().min(1).max(200),
  topic: z.string().trim().min(1).max(500),
  prompt: z.string().trim().min(1).max(2_000).optional(),
  triggerAgentId: z.string().trim().min(1).max(200).optional(),
  entryCursor: CursorSnapshotSchema.optional(),
}).superRefine((value, context) => {
  if (value.kind === 'generation_run' && !value.entryCursor) {
    context.addIssue({
      code: 'custom',
      path: ['entryCursor'],
      message: 'Draft classroom discussions require an entry cursor',
    });
  }
});

export const currentClassroomDiscussionSchema = z.object({
  kind: discussionTargetKindSchema,
  id: z.string().uuid(),
  sceneId: z.string().min(1).max(200),
});

export const listClassroomDiscussionsSchema = z.object({
  kind: discussionTargetKindSchema,
  id: z.string().uuid(),
});

export const classroomDiscussionParamsSchema = z.object({
  id: z.string().uuid(),
});

const discussionElementReferenceSchema = z.object({
  kind: z.enum(['slide_element', 'whiteboard_element', 'interactive_component']),
  sceneId: z.string().trim().min(1).max(200),
  elementId: z.string().trim().min(1).max(200),
  elementType: z.string().trim().min(1).max(60).optional(),
  label: z.string().trim().max(240).optional(),
  selector: z.string().trim().max(160).optional(),
  tagName: z.string().trim().max(40).optional(),
  preview: z.string().trim().max(400).optional(),
});

const discussionInteractiveControlSchema = z.object({
  id: z.string().trim().max(120).optional(),
  label: z.string().trim().min(1).max(160),
  type: z.string().trim().min(1).max(40),
  value: z.string().max(240),
});

const discussionInteractiveStateSchema = z.object({
  sceneId: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(1_200).optional(),
  controls: z.array(discussionInteractiveControlSchema).max(24).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
}).superRefine((value, context) => {
  if (value.data) {
    try {
      const size = JSON.stringify(value.data).length;
      if (size > 32_768) {
        context.addIssue({
          code: 'custom',
          path: ['data'],
          message: 'Interactive state payload exceeds 32 KB limit',
        });
      }
    } catch {
      context.addIssue({
        code: 'custom',
        path: ['data'],
        message: 'Interactive state payload must be JSON-serializable',
      });
    }
  }
});

export const classroomDiscussionRoundSchema = z.object({
  message: z.string().trim().min(1).max(2_000).optional(),
  elementReference: discussionElementReferenceSchema.optional(),
  interactiveState: discussionInteractiveStateSchema.optional(),
});
