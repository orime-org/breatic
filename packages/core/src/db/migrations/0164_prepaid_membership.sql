-- inner#2158: a membership can be a prepaid term, bought once and ending on its
-- period end, beside the auto-renewing subscription every existing row is.
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "plan_kind" varchar(16) DEFAULT 'auto_renewing' NOT NULL;
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_kind_check" CHECK ("plan_kind" IN ('auto_renewing', 'prepaid'));
--> statement-breakpoint
-- One row per prepaid end date already reminded: the insert is the claim, so a
-- round that runs again, or at the same time, reminds no end date twice.
CREATE TABLE IF NOT EXISTS "membership_expiry_reminders" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "period_end" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT membership_expiry_reminders_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "membership_expiry_reminders_user_period_end_idx" ON "membership_expiry_reminders" ("user_id", "period_end");
--> statement-breakpoint
ALTER TABLE notifications DROP CONSTRAINT notifications_type_check;
--> statement-breakpoint
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
  'access.role_upgrade_request',
  'access.role_upgrade_approved',
  'access.role_upgrade_rejected',
  'studio.transfer_request',
  'studio.transfer_approved',
  'studio.invite_request',
  'studio.invite_accepted',
  'project.invite_request',
  'project.invite_accepted',
  'project.transfer_request',
  'project.transfer_approved',
  'project.join_request',
  'project.join_approved',
  'project.join_rejected',
  'membership.ended',
  'membership.expiring',
  'membership.subscription_settled',
  'membership.upgrade_incomplete',
  'storage.quota_exceeded',
  'credit.refund_completed',
  'credit.refund_rejected',
  'credit.refund_restored',
  'annotation.mention',
  'annotation.reply'
));
