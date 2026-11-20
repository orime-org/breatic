-- #1532 design 4.6a: an upload's grant records where its result lands (a focus
-- crop's node pool, a project's cover, a studio's avatar), and a project or a
-- studio records the upload its picture waits for, so the backend points it at
-- that upload's row once it registers and only while it is still the latest.
ALTER TABLE upload_grants ADD COLUMN landing jsonb;
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN cover_pending_key text;
--> statement-breakpoint
ALTER TABLE studios ADD COLUMN avatar_pending_key text;
