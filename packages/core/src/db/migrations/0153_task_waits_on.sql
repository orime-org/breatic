-- A step of a proposal card's run waits on the steps whose results it takes (inner#2193): the ids of their tasks.
-- Empty for every other task, and emptied when the step is admitted. The GIN index finds the steps that wait on a
-- given task and the ones the run-step sweep looks at.
ALTER TABLE tasks ADD COLUMN waits_on uuid[] DEFAULT '{}' NOT NULL;
--> statement-breakpoint
CREATE INDEX tasks_waits_on_idx ON tasks USING gin (waits_on);
