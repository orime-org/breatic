-- #1532: a model run goes to Cloudflare as an ai_ Workflows instance whose id
-- comes from the task id, so the task row no longer holds provider's ticket,
-- its version, its sending mark, or the vendor task id from before provider.
ALTER TABLE tasks DROP COLUMN IF EXISTS provider_ticket;
--> statement-breakpoint
ALTER TABLE tasks DROP COLUMN IF EXISTS provider_ticket_version;
--> statement-breakpoint
ALTER TABLE tasks DROP COLUMN IF EXISTS provider_sending_at;
--> statement-breakpoint
ALTER TABLE tasks DROP COLUMN IF EXISTS provider_task_id;
