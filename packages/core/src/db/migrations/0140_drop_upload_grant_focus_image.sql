-- inner#2072: the canvas focus crop is removed, so nothing writes or reads an
-- upload's target in a node's focus pool any more. Canvas documents keep the
-- data they already hold; only this column goes.
ALTER TABLE upload_grants DROP COLUMN IF EXISTS focus_image;
