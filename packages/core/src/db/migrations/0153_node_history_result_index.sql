-- A generation that asks for several results (inner#2037) records one success
-- row per result on the same node and task, so the generation key gains the
-- result's place in the run. Every row before this one comes from a run of one
-- result, which is place 0.
ALTER TABLE "node_history" ADD COLUMN IF NOT EXISTS "result_index" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint

DROP INDEX IF EXISTS "node_history_generation_task_node_unique";--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "node_history_generation_task_node_result_unique"
  ON "node_history" ("task_id", "node_id", "result_index")
  WHERE "task_id" IS NOT NULL AND "entry_type" = 'generation'
    AND "status" = 'success' AND "deleted_at" IS NULL;
