// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import { db, initCore } from "@breatic/core";
import { creditLotService } from "@breatic/domain";
import { call, COMMERCE_SECRET, initInternalCore, SECRET, useInternalApp } from "./internal-api-harness.js";
import { chargeNow, seedDesignatedLot } from "./studio-credit-fixtures.js";
import { grantKey, GRANT_ADMIN, OTHER_ADMIN, seedDebt } from "./operator-credit-grant-fixtures.js";
import { appliedInvalidation, expectInvalidation, invalidationBody, invalidationOperationPath, invalidationProfilePath, lotSnapshot, postInvalidation, seedInvalidationLot } from "./credit-lot-invalidation-fixtures.js";
import type { InvalidationBody, Source } from "./credit-lot-invalidation-fixtures.js";

const suite = useInternalApp("internal-api-credit-lot-invalidations");
beforeEach(() => { initInternalCore(); });

describe("issued credit lot invalidation over signed HTTP", () => {
  it.each([
    ["payment", "operator"], ["compensation", "operator"], ["gift", "registration"],
    ["gift", "operator"], ["discount", "operator"], ["enterprise", "operator"],
  ] as const)("reads and invalidates an issued %s/%s lot by the same rule", async (kind, origin) => {
    const fx = await seedInvalidationLot(suite, kind, origin);
    const body = await invalidationBody(suite.sql, fx.lotId);
    const profile = await call(suite.baseUrl, invalidationProfilePath(fx.lotId), { admin: GRANT_ADMIN });
    expect(profile.status).toBe(200);
    expect(profile.json).toEqual({ lotId: fx.lotId, account: { id: fx.userId, email: fx.email }, source: { id: body.expected.sourceId, kind, detail: kind === "gift" ? origin : kind === "enterprise" ? "ENTERPRISE-174" : null }, purchasedCredits: "100.000000", snapshot: body.expected, canInvalidate: true, reason: null });
    const oldRows = await suite.sql`select id,entry_type,amount::text from credit_ledger where lot_id=${fx.lotId} order by id`;
    const key = grantKey();
    const result = appliedInvalidation(await postInvalidation(suite, fx.lotId, key, body));
    await expectInvalidation(suite.sql, fx, key, body, result);
    expect(await suite.sql`select id,entry_type,amount::text from credit_ledger where lot_id=${fx.lotId} and entry_type<>'invalidation' order by id`).toEqual(oldRows);
    expect(await suite.sql`select purchased_credits::text from credit_lots where id=${fx.lotId}`).toEqual([{ purchased_credits: "100.000000" }]);
    expect((await call(suite.baseUrl, invalidationOperationPath(key), { admin: GRANT_ADMIN })).json).toEqual(result);
  });

  it("keeps existing consumption and repayment facts while invalidating only the remainder", async () => {
    const fx = await seedInvalidationLot(suite, "payment");
    await chargeNow({ projectId: fx.projectId, actorUserId: fx.userId, amount: 20, referenceId: randomUUID() });
    await seedDebt(suite.sql, fx, "10.000000");
    await creditLotService.designateLot({ lotId: fx.lotId, requestingUserId: fx.userId, studioId: null });
    await creditLotService.designateLot({ lotId: fx.lotId, requestingUserId: fx.userId, studioId: fx.studioId });
    const before = await suite.sql`select id,entry_type,amount::text,studio_id from credit_ledger where lot_id=${fx.lotId} order by id`;
    const body = await invalidationBody(suite.sql, fx.lotId); expect(body.expected.remainingCredits).toBe("70.000000");
    const key = grantKey(); const result = appliedInvalidation(await postInvalidation(suite, fx.lotId, key, body));
    await expectInvalidation(suite.sql, fx, key, body, result);
    expect(await suite.sql`select id,entry_type,amount::text,studio_id from credit_ledger where lot_id=${fx.lotId} and entry_type<>'invalidation' order by id`).toEqual(before);
    expect(await suite.sql`select amount::text from studio_credit_debts where studio_id=${fx.studioId}`).toEqual([{ amount: "0.000000" }]);
  });

  it("records one zero invalidation ledger entry for a depleted pack", async () => {
    const fx = await seedInvalidationLot(suite);
    await chargeNow({ projectId: fx.projectId, actorUserId: fx.userId, amount: 100, referenceId: randomUUID() });
    const body = await invalidationBody(suite.sql, fx.lotId); expect(body.expected.lifecycle).toBe("depleted");
    const key = grantKey(); await expectInvalidation(suite.sql, fx, key, body, appliedInvalidation(await postInvalidation(suite, fx.lotId, key, body)));
  });

  it("replays twenty identical original keys once and preserves the original result after state changes", async () => {
    const fx = await seedInvalidationLot(suite); const body = await invalidationBody(suite.sql, fx.lotId); const key = grantKey();
    const responses = await Promise.all(Array.from({ length: 20 }, () => postInvalidation(suite, fx.lotId, key, body)));
    const result = appliedInvalidation(responses[0]!);
    for (const response of responses) expect(appliedInvalidation(response)).toEqual(result);
    await expectInvalidation(suite.sql, fx, key, body, result);
    const other = await seedInvalidationLot(suite);
    expect((await postInvalidation(suite, fx.lotId, key, { ...body, reason: "Changed reason" })).status).toBe(409);
    expect((await postInvalidation(suite, fx.lotId, key, body, { admin: OTHER_ADMIN })).status).toBe(409);
    expect((await postInvalidation(suite, other.lotId, key, body)).status).toBe(409);
    expect((await call(suite.baseUrl, invalidationOperationPath(key), { admin: OTHER_ADMIN })).json).toEqual(result);
    expect(await suite.sql`select key from credit_lot_invalidation_operations where key=${key}`).toEqual([{ key }]);
  });

  it.each(["userId", "sourceId", "sourceKind", "lifecycle", "remainingCredits", "designatedStudioId"] as const)("refuses and stores a stale %s confirmation without changing the lot", async (field) => {
    const fx = await seedInvalidationLot(suite); const original = await lotSnapshot(suite.sql, fx.lotId); const body = await invalidationBody(suite.sql, fx.lotId);
    if (field === "sourceKind") body.expected.sourceKind = "gift";
    else if (field === "lifecycle") body.expected.lifecycle = "depleted";
    else if (field === "remainingCredits") body.expected.remainingCredits = "99.000000";
    else if (field === "designatedStudioId") body.expected.designatedStudioId = null;
    else body.expected[field] = randomUUID();
    const key = grantKey(); const response = await postInvalidation(suite, fx.lotId, key, body);
    expect(response.status).toBe(200); expect(response.json).toMatchObject({ status: "refused", code: "snapshot_changed", operation: { key, lotId: fx.lotId } });
    expect(await lotSnapshot(suite.sql, fx.lotId)).toEqual(original);
    expect(await suite.sql`select id from credit_ledger where lot_id=${fx.lotId} and entry_type='invalidation'`).toEqual([]);
    expect((await call(suite.baseUrl, invalidationOperationPath(key), { admin: GRANT_ADMIN })).json).toEqual(response.json);
    expect((await postInvalidation(suite, fx.lotId, key, body)).json).toEqual(response.json);
    expect((await postInvalidation(suite, fx.lotId, key, { ...body, expected: original })).status).toBe(409);
    const freshKey = grantKey(); const freshBody = { ...body, expected: original };
    await expectInvalidation(suite.sql, fx, freshKey, freshBody, appliedInvalidation(await postInvalidation(suite, fx.lotId, freshKey, freshBody)));
  });

  it.each([
    ["refund_pending", "refund_in_progress"], ["refunding", "refund_in_progress"], ["refunded", "already_refunded"],
  ] as const)("keeps a %s pack under its original refund process", async (lifecycle, code) => {
    const fx = await seedInvalidationLot(suite);
    await suite.sql`update credit_lots set lifecycle=${lifecycle},designated_studio_id=null where id=${fx.lotId}`;
    const body = await invalidationBody(suite.sql, fx.lotId); const key = grantKey();
    const response = await postInvalidation(suite, fx.lotId, key, body);
    expect(response.status).toBe(200); expect(response.json).toMatchObject({ status: "refused", code });
    expect(await lotSnapshot(suite.sql, fx.lotId)).toEqual(body.expected);
    expect(await suite.sql`select id from credit_ledger where lot_id=${fx.lotId} and entry_type='invalidation'`).toEqual([]);
    const profile = await call(suite.baseUrl, invalidationProfilePath(fx.lotId), { admin: GRANT_ADMIN });
    expect(profile.status).toBe(200); expect(profile.json).toMatchObject({ canInvalidate: false, reason: code });
  });

  it("preserves the invalidated terminal state against new invalidation, designation and refund restoration", async () => {
    const fx = await seedInvalidationLot(suite); const original = await invalidationBody(suite.sql, fx.lotId);
    appliedInvalidation(await postInvalidation(suite, fx.lotId, grantKey(), original));
    const body = await invalidationBody(suite.sql, fx.lotId);
    const refused = await postInvalidation(suite, fx.lotId, grantKey(), body);
    expect(refused.status).toBe(200); expect(refused.json).toMatchObject({ status: "refused", code: "already_invalidated" });
    await expect(creditLotService.designateLot({ lotId: fx.lotId, requestingUserId: fx.userId, studioId: fx.studioId })).rejects.toMatchObject({ statusCode: 409, message: "This credit pack is no longer valid." });
    await expect(creditLotService.designateLot({ lotId: fx.lotId, requestingUserId: fx.userId, studioId: null })).rejects.toMatchObject({ statusCode: 409, message: "This credit pack is no longer valid." });
    await expect(creditLotService.requestRefund({ lotId: fx.lotId, requestingUserId: fx.userId })).rejects.toMatchObject({ statusCode: 409, message: "This credit pack is no longer valid." });
    await expect(db.transaction(tx => creditLotService.restoreRefundedCredits({ lotId: fx.lotId, operationId: randomUUID() }, tx))).rejects.toMatchObject({ statusCode: 409 });
    expect(await lotSnapshot(suite.sql, fx.lotId)).toEqual(body.expected);
    expect(await suite.sql`select id from credit_ledger where lot_id=${fx.lotId} and entry_type='refund_reversed'`).toEqual([]);
  });

  it("separates missing, soft-deleted and not-yet-recorded operations", async () => {
    expect((await call(suite.baseUrl, invalidationProfilePath(randomUUID()), { admin: GRANT_ADMIN })).status).toBe(404);
    expect((await call(suite.baseUrl, invalidationOperationPath(grantKey()), { admin: GRANT_ADMIN })).status).toBe(404);
    const fx = await seedInvalidationLot(suite); const body = await invalidationBody(suite.sql, fx.lotId);
    const missing = await postInvalidation(suite, randomUUID(), grantKey(), body);
    expect(missing.status).toBe(200); expect(missing.json).toMatchObject({ status: "refused", code: "lot_not_found" });
    await suite.sql`update credit_lots set deleted_at=now() where id=${fx.lotId}`;
    const removed = await postInvalidation(suite, fx.lotId, grantKey(), body);
    expect(removed.status).toBe(200); expect(removed.json).toMatchObject({ status: "refused", code: "lot_deleted" });
    expect(await suite.sql`select id from credit_ledger where lot_id=${fx.lotId} and entry_type='invalidation'`).toEqual([]);
  });

  it("settles in-flight work against other active funds and records the exact Studio shortfall", async () => {
    const fx = await seedInvalidationLot(suite); const body = await invalidationBody(suite.sql, fx.lotId);
    const chargeId = await db.transaction(tx => creditLotService.requestCharge({ kind: "operation", projectId: fx.projectId, actorUserId: fx.userId, amount: 30, referenceId: randomUUID() }, tx));
    expect(typeof chargeId).toBe("string");
    const otherLot = await seedDesignatedLot(suite.sql, fx, 20);
    appliedInvalidation(await postInvalidation(suite, fx.lotId, grantKey(), body));
    expect(await creditLotService.settleCharge(chargeId!)).toMatchObject({ charged: "20.000000", shortfall: "10.000000" });
    expect((await lotSnapshot(suite.sql, otherLot)).remainingCredits).toBe("0.000000");
    expect(await suite.sql`select amount::text from studio_credit_debts where studio_id=${fx.studioId}`).toEqual([{ amount: "10.000000" }]);
    expect(await suite.sql`select id from credit_ledger where lot_id=${fx.lotId} and entry_type='spend'`).toEqual([]);
  });

  it.each(["payment", "compensation", "gift", "discount", "enterprise"] as const)("mirrors only paid lifecycle changes for %s", async (kind: Source) => {
    initCore({ ...process.env, CHARGING_ENABLED: "true", COMMERCE_API_URL: "http://127.0.0.1:1", COMMERCE_API_SECRET: COMMERCE_SECRET, INTERNAL_API_ENABLED: "true", INTERNAL_API_SECRET: SECRET });
    const fx = await seedInvalidationLot(suite, kind); const body = await invalidationBody(suite.sql, fx.lotId);
    const old = await suite.sql`select seq from commerce_outbox where aggregate_key=${`lot:${fx.lotId}`} order by seq`;
    appliedInvalidation(await postInvalidation(suite, fx.lotId, grantKey(), body));
    const rows = await suite.sql`select type,payload from commerce_outbox where aggregate_key=${`lot:${fx.lotId}`} and payload->>'lifecycle'='invalidated'`;
    expect(rows).toEqual(kind === "payment" ? [{ type: "lot_refund_lifecycle", payload: { lotId: fx.lotId, paymentId: body.expected.sourceId, userId: fx.userId, lifecycle: "invalidated" } }] : []);
    const all = await suite.sql`select seq from commerce_outbox where aggregate_key=${`lot:${fx.lotId}`} order by seq`;
    expect(all.length).toBe(old.length + (kind === "payment" ? 1 : 0));
  });

  it.each(["unsigned", "wrong-signature", "missing-key", "wrong-admin", "invalid-body"])("rejects %s before an invalidation can be committed", async (failure) => {
    const fx = await seedInvalidationLot(suite); const body = await invalidationBody(suite.sql, fx.lotId); const key = grantKey();
    const response = await postInvalidation(suite, fx.lotId, key, failure === "invalid-body" ? { ...body, reason: "\u0000" } : body,
      failure === "unsigned" ? { unsigned: true } : failure === "wrong-signature" ? { secret: "incorrect-current-secret-0123456789abcdef" } : failure === "missing-key" ? { idempotencyKey: null } : failure === "wrong-admin" ? { admin: "not-a-uuid" } : {});
    expect(response.status).toBe(failure === "unsigned" || failure === "wrong-signature" ? 401 : 422);
    expect(await lotSnapshot(suite.sql, fx.lotId)).toEqual(body.expected);
    expect((await call(suite.baseUrl, invalidationOperationPath(key), { admin: GRANT_ADMIN })).status).toBe(404);
  });

  it("conserves micro-credit balances over generated independent remainders and repeated requests", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 99999999 }), async (micro) => {
      const fx = await seedInvalidationLot(suite); const rest = `${Math.trunc(micro / 1000000)}.${String(micro % 1000000).padStart(6, "0")}`;
      const spent = `${Math.trunc((100000000 - micro) / 1000000)}.${String((100000000 - micro) % 1000000).padStart(6, "0")}`;
      await suite.sql`update credit_lots set remaining_credits=${rest} where id=${fx.lotId}`;
      await suite.sql`insert into credit_ledger(lot_id,payer_user_id,actor_user_id,studio_id,project_id,entry_type,amount,reference_id) values(${fx.lotId},${fx.userId},${fx.userId},${fx.studioId},${fx.projectId},'spend',-${spent}::numeric,${randomUUID()})`;
      const body: InvalidationBody = await invalidationBody(suite.sql, fx.lotId); const key = grantKey();
      const result = appliedInvalidation(await postInvalidation(suite, fx.lotId, key, body));
      await expectInvalidation(suite.sql, fx, key, body, result);
      expect((await postInvalidation(suite, fx.lotId, key, body)).json).toEqual(result);
    }), { seed: 190, numRuns: 5 });
  });
});
