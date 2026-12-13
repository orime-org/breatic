// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one HTTP surface behind `/decision?token=`.
 *
 * Two endpoints serve all six waiting-for-an-answer flows: read what the token
 * points at, and answer it, each with the token in the body. Both require a signed-in caller — the token names a
 * request, it does not stand in for an identity, and who may answer is decided
 * by who you are, not by what you are holding.
 *
 * These handlers translate and nothing else. Which table the token belongs to,
 * whether the request is still open, and what a yes actually does all live in
 * the decision service.
 */

import { Hono } from "hono";
import { z } from "zod";
import { validate, NotFoundError } from "@breatic/core";
import { t } from "@breatic/shared";
import { requireAuth } from "@server/middleware/auth.js";
import type { AuthVariables } from "@server/middleware/auth.js";
import * as decisionService from "@server/modules/decision/decision.service.js";

const viewSchema = z.object({
  token: z.string().min(1),
});

const respondSchema = z.object({
  token: z.string().min(1),
  action: z.enum(["confirm", "decline"]),
  /** The role a join request's confirmation grants; refused on any other answer. */
  role: z.enum(["viewer", "commenter", "editor"]).optional(),
});

const route = new Hono<{ Variables: AuthVariables }>();

route.use(requireAuth);

/**
 * `POST /api/v1/decisions/view` — what this link points at.
 *
 * Reads only. A request that has been answered, has timed out, was withdrawn,
 * or went away with its project all resolve to a view that says so; only a
 * token no request answers to is a 404. The token travels in the body, as it
 * does for `respond`, so it stays out of request logs (inner#2244).
 */
route.post("/view", validate("json", viewSchema), async (c) => {
  const user = c.get("user");
  const view = await decisionService.viewByToken(c.req.valid("json").token, user.id);
  if (!view) throw new NotFoundError(t("server.error.not_found"));
  return c.json({ data: view });
});

/**
 * `POST /api/v1/decisions/respond` — answer it.
 *
 * The token travels in the body rather than the path: it is the one part of
 * this exchange worth keeping out of request logs and referrers, and a body is
 * where the two existing invite endpoints already put it.
 */
route.post("/respond", validate("json", respondSchema), async (c) => {
  const user = c.get("user");
  const { token, action, role } = c.req.valid("json");
  const result = await decisionService.respond(token, user.id, action, role);
  return c.json({ data: result });
});

export { route as decisionsRoute };
