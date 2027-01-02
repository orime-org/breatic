// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** `GET /api/v1/tier-limits` — whether a plan's ceiling is already reached, asked before a write is made (inner#1040). */

import { Hono } from "hono";
import { validate } from "@breatic/core";
import { tierLimitQuestionSchema } from "@breatic/shared";
import { requireAuth, type AuthVariables } from "@server/middleware/auth.js";
import { rateLimitFor } from "@server/middleware/rate-limit.js";
import { reachedTierLimits } from "@server/modules/account/tier-limits-read.service.js";

const tierLimits = new Hono<{ Variables: AuthVariables }>();

/**
 * `GET /tier-limits?limit=…&studioId|projectId=…` — the reached ceilings the question is about.
 * @returns `200` with `{ data: { full } }`, empty while there is room; `403` / `404` as the matching write answers.
 */
tierLimits.get("/", requireAuth, rateLimitFor("tier-limits", "user"), validate("query", tierLimitQuestionSchema), async (c) =>
  c.json({ data: await reachedTierLimits(c.req.valid("query"), c.get("user").id) }),
);

export { tierLimits as tierLimitsRoute };
