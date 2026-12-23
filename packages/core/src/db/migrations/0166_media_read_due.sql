-- A late read fills every history row holding the object's address. The
-- content may be a long text, which a btree entry cannot hold.
-- First, because the statements after it lock studio_assets until the end.
CREATE INDEX IF NOT EXISTS "node_history_content_idx" ON "node_history" USING hash ("content");--> statement-breakpoint

-- When a stored object's media is to be read again (inner#2379). A read the
-- container missed used to leave a row without its size, length or cover for
-- good. A row that owes one has a due time; the count is how many reads were
-- asked for, so a row with a count and no due time has used them all.
ALTER TABLE "studio_assets" ADD COLUMN IF NOT EXISTS "media_read_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "studio_assets" ADD COLUMN IF NOT EXISTS "media_read_attempts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "studio_assets_media_read_due_idx"
  ON "studio_assets" ("media_read_due_at")
  WHERE "media_read_due_at" IS NOT NULL AND "deleted_at" IS NULL;--> statement-breakpoint

-- The rows already without their media are read again, a batch a minute: any
-- picture, film or sound with no number at all, and any film with no cover.
-- A segment cut for long-media understanding is shown nowhere and has none;
-- unlike a browser's upload, its grant names no file.
UPDATE "studio_assets" AS a SET "media_read_due_at" = now()
WHERE a."deleted_at" IS NULL
  AND (
    (a."kind" IN ('image', 'video', 'audio') AND a."width" IS NULL AND a."height" IS NULL AND a."duration_seconds" IS NULL)
    OR (a."kind" = 'video' AND a."cover_asset_id" IS NULL)
  )
  AND NOT EXISTS (
    SELECT 1 FROM "upload_grants" g
    WHERE g."storage_key" = a."storage_key" AND g."derived" IS TRUE
      AND g."asset_source" IS NULL AND g."generation_task_id" IS NULL AND g."filename" IS NULL
  );
