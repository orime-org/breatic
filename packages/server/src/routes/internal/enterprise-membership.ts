// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { Context, Hono } from "hono";
import { z } from "zod";
import { backOfficeOperationKeySchema, enterpriseMembershipWriteSchema, enterpriseMembershipPageSchema, enterpriseRenewalStopRetrySchema, validate, fingerprint } from "@breatic/core";
import type { EnterpriseMembershipWrite } from "@breatic/core";
import { enterpriseMembershipService } from "@server/modules/index.js";
import { getEnterpriseAccountPageLimits } from "@server/config/limits.js";

const ACCOUNT = "/internal/v1/accounts/:userId/enterprise-membership";
const OPERATION = "/internal/v1/enterprise-membership-operations/:key";
const RETRY = `${OPERATION}/renewal-stop/retry`;
const uuid = z.string().uuid();
const requestKey = backOfficeOperationKeySchema;

/**
 * Translate the service's finite status into the internal HTTP response.
 * @param c - The authenticated request context.
 * @param answer - Its typed service answer.
 * @returns The HTTP response.
 */
function send(c: Context, answer: enterpriseMembershipService.MembershipAnswer<unknown>): Response {
  return c.json(answer.body as object, answer.status);
}

/**
 * Register membership management only on the signed internal listener.
 * @param app - The internal app after authentication and rate limiting.
 */
export function registerEnterpriseMembershipRoutes(app: Hono): void {
  const limits = getEnterpriseAccountPageLimits();
  const positiveDecimal = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive());
  const pageQuery = z.object({
    page: positiveDecimal.default(1),
    pageSize: positiveDecimal.refine((value) => value <= limits.max).default(limits.default),
  }).strict().pipe(enterpriseMembershipPageSchema);
  app.get("/internal/v1/enterprise-memberships", validate("query", pageQuery), async (c) => send(c, await enterpriseMembershipService.list(c.req.valid("query"))));
  app.get(ACCOUNT, validate("param", z.object({ userId: uuid })), async (c) => send(c, await enterpriseMembershipService.profile(c.req.valid("param").userId)));
  app.get(OPERATION, validate("param", z.object({ key: requestKey })), async (c) => send(c, await enterpriseMembershipService.operation(c.req.valid("param").key)));
  app.post(ACCOUNT, validate("param", z.object({ userId: uuid })), validate("json", enterpriseMembershipWriteSchema), async (c) => {
    const key = c.req.header("idempotency-key");
    if (!requestKey.safeParse(key).success) return c.json({ code: "invalid_body" }, 422);
    const userId = c.req.valid("param").userId;
    const body: EnterpriseMembershipWrite = c.req.valid("json");
    return send(c, await enterpriseMembershipService.save({
      userId,
      key: key!,
      hash: fingerprint("POST", ACCOUNT, userId, body),
      adminId: c.get("internalAdmin"),
      body,
    }));
  });
  app.post(RETRY, validate("param", z.object({ key: requestKey })), validate("json", enterpriseRenewalStopRetrySchema), async (c) => {
    const key = c.req.header("idempotency-key");
    if (!requestKey.safeParse(key).success) return c.json({ code: "invalid_body" }, 422);
    const conversionKey = c.req.valid("param").key;
    const answer = await enterpriseMembershipService.retryRenewalStop({
      key: key!,
      hash: fingerprint("POST", RETRY, conversionKey, c.req.valid("json")),
      conversionKey,
      adminId: c.get("internalAdmin"),
    });
    return c.json(answer.body, answer.status);
  });
}
