-- The actor template (inner#2322): a conversation's role may come from a sixth template, character.
ALTER TABLE conversations DROP CONSTRAINT conversations_role_preset_check;--> statement-breakpoint
ALTER TABLE conversations ADD CONSTRAINT conversations_role_preset_check
  CHECK (role_preset IN ('general', 'screenwriter', 'director', 'art_director', 'storyboard_artist', 'character'));
