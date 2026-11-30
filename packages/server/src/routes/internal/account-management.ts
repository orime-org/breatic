// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { Context, Hono } from "hono";
import { z } from "zod";
import { accountManagementWriteSchema, enterpriseMembershipPageSchema, fingerprint, validate, ACCOUNT_MANAGEMENT_SORT_COLUMNS } from "@breatic/core";
import { accountManagementService } from "@server/modules/index.js";
import { getAccountManagementPageLimits } from "@server/config/limits.js";

const ACCOUNT = "/internal/v1/accounts/:userId/account-management";
const uuid = z.string().uuid().transform((value) => value.toLowerCase());
const key = z.string().regex(/^bo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/**
 * Send a finite account-management response on the signed listener.
 * @param c - Its authenticated request context.
 * @param answer - The service answer.
 * @returns Its JSON response.
 */
function send(c: Context, answer: accountManagementService.AccountAnswer<unknown>): Response {
  return c.json(answer.body as object, answer.status);
}

/**
 * Register account operations only on the signed internal listener.
 * @param app - The authenticated internal application.
 */
export function registerAccountManagementRoutes(app: Hono): void {
  const limits = getAccountManagementPageLimits();
  const positive = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive());
  const paging = z.object({ page: positive.default(1), pageSize: positive.refine((value) => value === limits.pageSize).default(limits.pageSize) }).strict().pipe(enterpriseMembershipPageSchema);
  const listQuery = z.object({
    page: positive.default(1), pageSize: positive.refine((value) => value === limits.pageSize).default(limits.pageSize),
    email: z.string().max(255).optional(), sort: z.enum(ACCOUNT_MANAGEMENT_SORT_COLUMNS).optional(), dir: z.enum(["asc", "desc"]).optional(),
  }).strict().refine((value) => Number.isSafeInteger(value.page * value.pageSize + 1), { message: "Unsafe account page offset" });
  app.get("/internal/v1/account-management/accounts", validate("query", listQuery), async (c) => send(c, await accountManagementService.list(c.req.valid("query"))));
  app.get(ACCOUNT, validate("param", z.object({ userId: uuid })), async (c) => send(c, await accountManagementService.profile(c.req.valid("param").userId)));
  app.get(`${ACCOUNT}-history`, validate("param", z.object({ userId: uuid })), validate("query", paging), async (c) => {
    const { page, pageSize } = c.req.valid("query");
    return send(c, await accountManagementService.history(c.req.valid("param").userId, page, pageSize));
  });
  app.get("/internal/v1/account-management-operations/:key", validate("param", z.object({ key })), async (c) => send(c, await accountManagementService.operation(c.req.valid("param").key)));
  app.post(ACCOUNT, validate("param", z.object({ userId: uuid })), validate("json", accountManagementWriteSchema), async (c) => {
    const parsedKey = key.safeParse(c.req.header("idempotency-key"));
    if (!parsedKey.success) return c.json({ code: "invalid_body" }, 422);
    const userId = c.req.valid("param").userId;
    const body = c.req.valid("json");
    return send(c, await accountManagementService.save({
      userId, key: parsedKey.data, adminId: c.get("internalAdmin"), body,
      hash: fingerprint("POST", ACCOUNT, userId, body),
    }));
  });
}
