-- Copyright (c) 2026 Orime, Inc.
-- SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
--
-- Where an Agent runs (inner#2487): on our servers, or on one of its user's
-- computers with the program they chose there. A local Agent always names its
-- computer: the id its client made up on first start, and the name shown on
-- the user's other devices.
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "runs_on" varchar(16) DEFAULT 'online' NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "computer_id" uuid;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "computer_name" varchar(255);--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_runs_on_check" CHECK ("runs_on" IN ('online', 'local'));--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_computer_check"
  CHECK (("runs_on" = 'local') = ("computer_id" IS NOT NULL) AND ("computer_id" IS NULL) = ("computer_name" IS NULL));--> statement-breakpoint
-- A computer that connects reads its own Agents.
CREATE INDEX IF NOT EXISTS "conversations_user_computer_idx" ON "conversations" ("user_id", "computer_id")
  WHERE "computer_id" IS NOT NULL AND "deleted_at" IS NULL;
