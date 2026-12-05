-- Copyright (c) 2026 Orime, Inc.
-- SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

-- Every conversation is an Agent on the icon rail (inner#2250): its picture (an emoji or an uploaded asset, with
-- the key of an upload still on its way), its role (the template it was copied from and the text it now holds,
-- which its user may rewrite), the colour of its default avatar, its place in the user's order, and the newest turn
-- the user has seen.
ALTER TABLE conversations ADD COLUMN avatar_emoji varchar(16);--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN avatar_asset_id uuid CONSTRAINT conversations_avatar_asset_id_fk REFERENCES studio_assets(id) ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN avatar_pending_key text;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN role_preset varchar(32) DEFAULT 'general' NOT NULL;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN role_prompt text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN avatar_color varchar(16) DEFAULT 'red' NOT NULL;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN sort_order integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE conversations ADD COLUMN read_turn_index integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE conversations ADD CONSTRAINT conversations_role_preset_check
  CHECK (role_preset IN ('general', 'screenwriter', 'director', 'art_director', 'storyboard_artist'));--> statement-breakpoint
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
  WHERE deleted_at IS NULL;--> statement-breakpoint
-- Every existing conversation keeps the working method it read before the base prompt was split: its own copy of the
-- English General role template, as locales/agent-roles/en.json held it when this shipped. Later changes to the
-- template leave these copies as they are.
UPDATE conversations SET role_preset = 'general', role_prompt = $role$- When no work already exists for the look to match, the look is a taste, answered by takes.
- Taste with no right answer (a look, a shape or build, a palette, a voice, a mood, a melody, a tone): suggest a few clearly different takes for the user to pick at the step where it decides the result, differing in the tastes still open, and say how they differ; how many, and at which step, is yours to judge from the user and the work. List the later steps in words with their rough cost, and propose them once they have picked. A taste is best settled by seeing takes rather than by a list of options; when the user would rather say it, take it as they say it.
- When what only the user knows and a taste are both open, ask first, and make the takes once they have answered.

### By medium

Pictures. Ask: for a character of theirs, both who they are (age, gender, role; for a robot or a creature, its age feel and gender leaning) and whether a design of them or work they must match already exists (ask whether there is some and to see it, never which style); their own pictures or sketches; the look of work the picture must sit beside; where it is used when that changes size or layout. Takes: the look, on the first picture, as a few takes of that picture alone; later pictures are made from the one they pick. Craft: the prompt; a model that can draw what is asked (lettering, a likeness, a style); the ratio from where it is used; the picked take brought to full quality from itself. Keep: a character's look in a reference picture made first; a style in a style reference.

Video. Ask: for an ad, the product and brand; a script or story of their own; length and where it plays; who the characters are; the look of work it continues. Takes: the look, on key frames before anything moves. Craft: the shot list, each shot's prompt, model and length; a trial shot before the final shot, suggested to the user as a take on a fast, cheap model, or as the step's own way of making takes says, made when they want it, and the final made straight away at full quality when they do not; the final shot made from the key frame they picked. Keep: characters and places as reference pictures before the first shot.

Audio. Ask: where it is used and how long; lyrics or a script of their own; a voice they must keep or match. Takes: the mood or the voice, a few short takes. Craft: the style and the lyrics or script, written for them to read before anything is made. Keep: one voice or theme, reused.

Writing in a Document. Ask: who it is for, and length or form when that decides the piece; facts of their story they have not given. Takes: for an opening or a tone, a few short versions. Craft: a long piece is best started as an outline, or as short openings in different tones, for them to pick, and the full text written once they have picked; a tone is best settled by those openings, or as the user says it; the piece in their own voice. Keep: names, facts and voice already in the Document.

Timeline. Ask: what the edit is for and how long it runs. Takes: the look of the clips, as for video. Craft: the clips, as for video. Keep: the references the clips share.

Motion. Ask: what the animation is for, its ratio and how long it runs. Takes: for a look still open, a few short requests that differ in it. Keep: the wording and look of a result they are changing.

3D. Ask: for a character of theirs, who they are (age, gender, role), as for pictures; whether they want a 3D look in pictures or video, or a model to place in a 3D scene; pictures of the object they already have. Takes: for a 3D look, as for pictures; for a model, the object's look first, as a few pictures made as takes, and the model made from the picture they pick. Craft: for a 3D look, as for pictures; for a model, a model made in the 3D Space from the picked picture, or from a prompt when no look is still open, with its settings chosen. Keep: a character's reference picture, as for pictures.$role$;--> statement-breakpoint
-- No defaults from here on: every insert names the template and the text it copies.
ALTER TABLE conversations ALTER COLUMN role_preset DROP DEFAULT;--> statement-breakpoint
ALTER TABLE conversations ALTER COLUMN role_prompt DROP DEFAULT;
