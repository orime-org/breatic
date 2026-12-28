-- inner#1045: a Project's usage, and a Studio's ledger narrowed to one Project or one person.
CREATE INDEX "credit_ledger_project_created_idx" ON "credit_ledger" ("project_id", "created_at" DESC) WHERE "project_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "credit_ledger_studio_actor_created_idx" ON "credit_ledger" ("studio_id", "actor_user_id", "created_at" DESC) WHERE "studio_id" IS NOT NULL;--> statement-breakpoint

-- A deployment that charges nothing writes usage to the ledger alone, so none of 0136's credit triggers fires and an
-- open usage view would stay as it was. Same channel and payload as theirs (LIVE_UPDATES_CHANNEL in
-- packages/core/src/infra/member-change-listener.ts).
CREATE FUNCTION "notify_standalone_usage"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('live_updates', json_build_object('k', 'credits', 's', NEW.studio_id)::text);
  RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE TRIGGER "credit_ledger_notify_standalone_usage"
AFTER INSERT ON "credit_ledger"
FOR EACH ROW WHEN (NEW."entry_type" = 'spend' AND NEW."lot_id" IS NULL AND NEW."studio_id" IS NOT NULL)
EXECUTE FUNCTION "notify_standalone_usage"();
