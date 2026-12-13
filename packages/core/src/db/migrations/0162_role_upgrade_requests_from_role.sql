-- The role a requester held when asking for editor access (inner#2291): a
-- Commenter may ask as well as a Viewer, and approval changes the role only
-- while the requester still holds the one the request was filed from. Every
-- request filed before this was a Viewer's.
ALTER TABLE "role_upgrade_requests" ADD COLUMN "from_role" varchar(16) DEFAULT 'viewer' NOT NULL;
--> statement-breakpoint
ALTER TABLE "role_upgrade_requests" ALTER COLUMN "from_role" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "role_upgrade_requests" ADD CONSTRAINT "role_upgrade_requests_from_role_check" CHECK ("from_role" IN ('viewer', 'commenter'));
