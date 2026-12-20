ALTER TABLE "tool_approvals" DROP CONSTRAINT "tool_approvals_conversation_id_tool_call_id_unique";--> statement-breakpoint
ALTER TABLE "conversations" ALTER COLUMN "session_backend" SET DEFAULT 'postgres';--> statement-breakpoint
ALTER TABLE "tool_approvals" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "tool_approvals" ADD CONSTRAINT "tool_approvals_conversation_id_run_id_tool_call_id_unique" UNIQUE NULLS NOT DISTINCT("conversation_id","run_id","tool_call_id");