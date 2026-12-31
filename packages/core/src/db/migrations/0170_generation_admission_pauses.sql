-- inner#2522: a deployment pauses new generation before a switch and resumes it once the new version is healthy.
-- One row per pause; at most one is open. New admissions read it under a shared advisory lock, a pause writes it
-- under the exclusive one (packages/core/src/admission/generation-admission.repo.ts).
CREATE TABLE "generation_admission_pauses" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "paused_at" timestamp with time zone NOT NULL,
  "paused_by" text NOT NULL,
  "resumed_at" timestamp with time zone,
  "resumed_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  CONSTRAINT "generation_admission_pauses_resume_check" CHECK (("resumed_at" IS NULL) = ("resumed_by" IS NULL)),
  CONSTRAINT "generation_admission_pauses_interval_check" CHECK ("resumed_at" IS NULL OR "resumed_at" >= "paused_at")
);--> statement-breakpoint

CREATE UNIQUE INDEX "generation_admission_pauses_open_idx" ON "generation_admission_pauses" ((true)) WHERE "resumed_at" IS NULL AND "deleted_at" IS NULL;
