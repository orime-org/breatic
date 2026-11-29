-- inner#2072: a long-media job's completion messages wake its task, so the
-- operation row no longer carries its own wake schedule, and the delivery
-- columns nothing reads go with it. Dropping a column drops every
-- constraint that names it, so the input-revision check is rebuilt on the
-- columns that remain.
ALTER TABLE media_understanding_operations DROP CONSTRAINT media_understanding_operations_input_revision_check;
--> statement-breakpoint
ALTER TABLE media_understanding_operations DROP CONSTRAINT media_understanding_operations_dispatch_state_check;
--> statement-breakpoint
DROP INDEX IF EXISTS media_understanding_operations_dispatch_idx;
--> statement-breakpoint
ALTER TABLE media_understanding_operations
  DROP COLUMN dispatch_sequence,
  DROP COLUMN dispatch_state,
  DROP COLUMN dispatch_due_at,
  DROP COLUMN local_abort_sequence,
  DROP COLUMN delivery_revision_cursor,
  DROP COLUMN delivery_publications;
--> statement-breakpoint
ALTER TABLE media_understanding_operations
  ADD CONSTRAINT media_understanding_operations_input_revision_check
  CHECK (request_input_revision > 0 AND revision > 0);
