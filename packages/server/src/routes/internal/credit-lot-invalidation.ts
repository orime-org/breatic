// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { Context, Hono } from "hono";
import { z } from "zod";
import { creditLotInvalidationKeySchema, creditLotInvalidationWriteSchema, fingerprint, validate } from "@breatic/core";
import { creditLotInvalidationService } from "@server/modules/index.js";

const LOT = "/internal/v1/credit-lots/:lotId/invalidation";
const PROFILE = "/internal/v1/credit-lots/:lotId/invalidation-profile";
const OPERATION = "/internal/v1/credit-lot-invalidations/operations/:key";
const lotParam = z.object({ lotId: z.string().uuid() });

/**
 * Translate the finite service answer to the internal HTTP protocol.
 * @param c - The authenticated internal request.
 * @param answer - The service's finite response.
 * @returns Its JSON body and status code.
 */
function send(c: Context, answer: creditLotInvalidationService.InvalidationAnswer<unknown>): Response {
  return c.json(answer.body as object, answer.status);
}

/**
 * Register the three signed endpoints exclusively on the internal listener.
 * @param app - The authenticated internal listener.
 */
export function registerCreditLotInvalidationRoutes(app: Hono): void {
  app.get(PROFILE, validate("param", lotParam), async c => send(c, await creditLotInvalidationService.profile(c.req.valid("param").lotId)));
  app.get(OPERATION, validate("param", z.object({ key: creditLotInvalidationKeySchema })), async c => send(c, await creditLotInvalidationService.operation(c.req.valid("param").key)));
  app.post(LOT, validate("param", lotParam), validate("json", creditLotInvalidationWriteSchema), async c => {
    const key = c.req.header("idempotency-key");
    if (!creditLotInvalidationKeySchema.safeParse(key).success) return c.json({ code: "invalid_body" }, 422);
    const lotId = c.req.valid("param").lotId;
    const body = c.req.valid("json");
    const adminId = c.get("internalAdmin");
    if (!z.string().uuid().safeParse(adminId).success) return c.json({ code: "invalid_body" }, 422);
    c.set("internalReason", body.reason);
    return send(c, await creditLotInvalidationService.invalidate({ lotId, key: key!, adminId, body,
      hash: fingerprint("POST", LOT, lotId, { adminId, body }) }));
  });
}
