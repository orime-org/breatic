-- The figures of a pose image (inner#1827).
--
-- The browser draws the picture from its figures and uploads it like any
-- other. Once it is stored, the server hands the figures to the node with the
-- picture and keeps them on the node's history row, so the panel opens on the
-- same figures again and the prompts that name the picture can say what it
-- shows. Null on every other upload.
ALTER TABLE "upload_grants" ADD COLUMN "pose" jsonb;
