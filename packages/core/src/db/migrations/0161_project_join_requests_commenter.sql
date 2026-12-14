-- A join request may be approved as a Commenter (inner#2291).
ALTER TABLE "project_join_requests" DROP CONSTRAINT "project_join_requests_granted_role_check";
--> statement-breakpoint
ALTER TABLE "project_join_requests" ADD CONSTRAINT "project_join_requests_granted_role_check" CHECK ("granted_role" IN ('viewer', 'commenter', 'editor'));
