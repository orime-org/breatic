// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `POST /api/v1/projects/:pid/annotation-notices` — the page that wrote an annotation asks for its notices
 * (inner#2342). Anyone who may write annotations may ask; viewers and outsiders get 403.
 */
import { Hono } from "hono";
import { validate } from "@breatic/core";
import { annotationNoticeRequestSchema } from "@breatic/shared";
import { requireAuth } from "@server/middleware/auth.js";
import { requireRole, getProjectId } from "@server/middleware/role.js";
import type { AuthRoleVariables } from "@server/middleware/role.js";
import { rateLimitFor } from "@server/middleware/rate-limit.js";
import { getAnnotationNoticeMaxRecipients } from "@server/config/limits.js";
import { annotationNoticeService } from "@server/modules";

const route = new Hono<{ Variables: AuthRoleVariables }>();

route.use(requireAuth);

/** The request, with each group held to the configured cap. */
const bodySchema = annotationNoticeRequestSchema.superRefine((value, ctx) => {
  const cap = getAnnotationNoticeMaxRecipients();
  for (const key of ["mentions", "replies"] as const) {
    if (value[key].length > cap) ctx.addIssue({ code: "custom", path: [key] });
  }
});

route.post("/", requireRole("commenter"), rateLimitFor("annotation-notice", "user"), validate("json", bodySchema), async (c) => {
  const told = await annotationNoticeService.createAnnotationNotices({
    projectId: getProjectId(c),
    writerId: c.get("user").id,
    request: c.req.valid("json"),
  });
  return c.json({ data: { told } }, 202);
});

export { route as annotationNoticesRoute };
