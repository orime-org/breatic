-- inner#1111: the bell before an automatic membership charge.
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
  'membership.renewing',
  'membership.subscription_settled',
  'membership.upgrade_incomplete',
  'storage.quota_exceeded',
  'credit.refund_completed',
  'credit.refund_rejected',
  'credit.refund_restored',
  'annotation.mention',
  'annotation.reply'
));
