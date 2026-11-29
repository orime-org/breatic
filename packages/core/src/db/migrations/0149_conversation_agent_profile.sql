-- Copyright (c) 2026 Orime, Inc.
-- SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

-- Every conversation is an Agent on the icon rail (inner#2250): its picture (an emoji or an uploaded asset, with
-- the key of an upload still on its way), its role (a default role's key or the user's own words), the colour of
-- its default avatar, its place in the user's order, and the newest turn the user has seen.
ALTER TABLE conversations ADD COLUMN avatar_emoji varchar(16);--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN avatar_asset_id uuid CONSTRAINT conversations_avatar_asset_id_fk REFERENCES studio_assets(id) ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN avatar_pending_key text;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN role_preset varchar(32);--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN role_prompt text;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN avatar_color varchar(16) DEFAULT 'red' NOT NULL;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN sort_order integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN read_turn_index integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE conversations ADD CONSTRAINT conversations_role_preset_check
  CHECK (role_preset IS NULL OR role_preset IN ('screenwriter', 'director', 'art_director', 'storyboard_artist'));--> statement-breakpoint
ALTER TABLE conversations ADD CONSTRAINT conversations_role_one_kind
  CHECK (role_preset IS NULL OR role_prompt IS NULL);--> statement-breakpoint
ALTER TABLE conversations ADD CONSTRAINT conversations_avatar_color_check
  CHECK (avatar_color IN ('red', 'orange', 'green', 'blue', 'violet', 'pink', 'teal'));--> statement-breakpoint
-- Keep the order each user saw before the upgrade (last used first, ties by id), live rows first; the colours run
-- through the palette in that order so neighbours differ; every conversation counts as read up to its newest turn.
WITH ordered AS (
  SELECT id,
    (row_number() OVER (
      PARTITION BY user_id, project_id
      ORDER BY (deleted_at IS NOT NULL), updated_at DESC, id DESC
    ) - 1)::integer AS position
  FROM conversations
)
UPDATE conversations c
SET sort_order = o.position,
  avatar_color = (ARRAY['red', 'orange', 'green', 'blue', 'violet', 'pink', 'teal'])[(o.position % 7) + 1],
  read_turn_index = COALESCE(
    (SELECT max(m.turn_index) FROM conversation_messages m WHERE m.conversation_id = c.id),
    0
  )
FROM ordered o
WHERE o.id = c.id;--> statement-breakpoint
CREATE INDEX conversations_user_project_sort_idx ON conversations (user_id, project_id, sort_order)
  WHERE deleted_at IS NULL;
