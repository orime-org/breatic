-- inner#2384: the first Space of a new Project is named as its creator's
-- screen names its type, in the creator's interface language. collab seeds
-- that Space on first open and has no user language, so the server stores the
-- name with the Project when it is created. NULL on a Project created before
-- this column, which collab names by its type in English as before.

ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "initial_space_name" varchar(80);
