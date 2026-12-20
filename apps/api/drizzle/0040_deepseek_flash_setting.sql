-- Update active preferences only. Historical runs keep the model actually used.
UPDATE "agent_settings"
SET "default_model_id" = 'deepseek-flash', "updated_at" = now()
WHERE "default_provider_id" = 'deepseek' AND "default_model_id" = 'deepseek-v4-flash';
