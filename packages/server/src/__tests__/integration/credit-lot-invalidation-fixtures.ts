// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { createHash, randomUUID } from "node:crypto";
import type postgres from "postgres";
import { expect } from "vitest";
import { db } from "@breatic/core";
import { creditLotRepo, creditLotService } from "@breatic/domain";
import { call } from "./internal-api-harness.js";
import type { InternalSuite, CallOptions, CallResult } from "./internal-api-harness.js";
import { seedDesignatedLot } from "./studio-credit-fixtures.js";
import { seedPersonal, postGrant, grantKey, GRANT_ADMIN } from "./operator-credit-grant-fixtures.js";
import type { PersonalFixture } from "./operator-credit-grant-fixtures.js";
import { enterpriseFixture, postPurchase, ENTERPRISE_BODY, purchaseKey } from "./enterprise-credit-purchase.fixture.js";

export type Sql = ReturnType<typeof postgres>;
export type Source = "payment" | "compensation" | "gift" | "discount" | "enterprise";
export interface Snapshot { userId: string; sourceId: string; sourceKind: Source; lifecycle: string; remainingCredits: string; designatedStudioId: string | null }
export interface InvalidationBody { reason: string; expected: Snapshot }
export interface InvalidationFixture extends PersonalFixture { lotId: string }
export interface InvalidationResult {
  status: "applied"; operation: { key: string; lotId: string; adminId: string; requestHash: string; recordedAt: string };
  before: Snapshot; after: Snapshot; invalidatedCredits: string;
}

/** The single agreed mutation route. */
export function invalidationPath(lotId: string): string { return `/internal/v1/credit-lots/${lotId}/invalidation`; }
/** The authoritative current lot profile route. */
export function invalidationProfilePath(lotId: string): string { return `/internal/v1/credit-lots/${lotId}/invalidation-profile`; }
/** The stored immutable decision route. */
export function invalidationOperationPath(key: string): string { return `/internal/v1/credit-lot-invalidations/operations/${key}`; }

/** Independently canonicalize only JSON request values. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
  return JSON.stringify(value);
}

/** Fingerprint the original endpoint, target, signer and exact normalized body. */
export function invalidationHash(lotId: string, adminId: string, body: InvalidationBody): string {
  return createHash("sha256").update(["POST", "/internal/v1/credit-lots/:lotId/invalidation", lotId, canonical({ adminId, body })].join("\n")).digest("hex");
}

/** Read actual fixed-precision snapshot facts from the database, independent of the new route. */
export async function lotSnapshot(sql: Sql, lotId: string): Promise<Snapshot> {
  const [row] = await sql<Snapshot[]>`select user_id as "userId",source_id as "sourceId",source_kind as "sourceKind",lifecycle,remaining_credits::text as "remainingCredits",designated_studio_id as "designatedStudioId" from credit_lots where id=${lotId}`;
  if (!row) throw new Error("Invalidation fixture lot is missing");
  return row;
}

/** Create each actual source through its established grant path; discount has no issuer service. */
export async function seedInvalidationLot(suite: InternalSuite, kind: Source = "payment", origin: "registration" | "operator" = "operator"): Promise<InvalidationFixture> {
  const fx = kind === "enterprise" ? await enterpriseFixture(suite) : await seedPersonal(suite.sql, "lot-invalidation");
  let lotId: string;
  if (kind === "payment") lotId = await seedDesignatedLot(suite.sql, fx, 100);
  else if (kind === "gift" && origin === "registration") {
    const lot = await db.transaction(tx => creditLotService.grantTrialCredits({ userId: fx.userId, studioId: fx.studioId, credits: 100 }, tx));
    if (!lot) throw new Error("Registration grant fixture did not issue its lot");
    lotId = lot.id;
  } else if (kind === "compensation" || kind === "gift") {
    const response = await postGrant(suite, fx, grantKey(), { kind, credits: "100.00", reason: "Issued compensation fixture", expectedPersonalStudioId: fx.studioId });
    expect(response.status).toBe(200); expect(response.json.status).toBe("applied"); lotId = response.json.lotId as string;
  } else if (kind === "enterprise") {
    const response = await postPurchase(suite, fx.userId, purchaseKey(), { ...ENTERPRISE_BODY, credits: "100.00" });
    expect(response.status).toBe(200); expect(response.json.status).toBe("applied"); lotId = response.json.lotId as string;
  } else {
    const sourceId = randomUUID();
    await suite.sql`insert into credit_sources(id,kind) values(${sourceId},'discount')`;
    lotId = (await db.transaction(tx => creditLotRepo.createLot({ sourceId, sourceKind: "discount", userId: fx.userId, purchasedCredits: "100.000000", designatedStudioId: fx.studioId }, tx))).id;
  }
  return { ...fx, lotId };
}

/** Capture the exact intent shown at confirmation time. */
export async function invalidationBody(sql: Sql, lotId: string): Promise<InvalidationBody> {
  return { reason: "Invalidate issued pack", expected: await lotSnapshot(sql, lotId) };
}

/** Submit a fresh signed transport request while retaining its business key and intent. */
export async function postInvalidation(suite: InternalSuite, lotId: string, key: string, body: InvalidationBody, options: CallOptions = {}): Promise<CallResult> {
  return call(suite.baseUrl, invalidationPath(lotId), { body, idempotencyKey: key, admin: GRANT_ADMIN, ...options });
}

/** Require a real applied response before any assertion uses its generated facts. */
export function appliedInvalidation(response: CallResult): InvalidationResult {
  expect(response.status).toBe(200);
  expect(response.json.status).toBe("applied");
  return response.json as InvalidationResult;
}

/** Verify all balance, ledger and operation writes in the real committed transaction. */
export async function expectInvalidation(sql: Sql, fx: InvalidationFixture, key: string, body: InvalidationBody, result: InvalidationResult): Promise<void> {
  expect(result).toEqual({ status: "applied", operation: { key, lotId: fx.lotId, adminId: GRANT_ADMIN, requestHash: invalidationHash(fx.lotId, GRANT_ADMIN, body), recordedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/) },
    before: body.expected, after: { ...body.expected, lifecycle: "invalidated", remainingCredits: "0.000000", designatedStudioId: null }, invalidatedCredits: body.expected.remainingCredits });
  expect(await lotSnapshot(sql, fx.lotId)).toEqual(result.after);
  expect(await sql`select entry_type,amount::text,payer_user_id,actor_user_id,studio_id,project_id,reference_id from credit_ledger where lot_id=${fx.lotId} and entry_type='invalidation'`)
    .toEqual([{ entry_type: "invalidation", amount: body.expected.remainingCredits === "0.000000" ? "0.000000" : `-${body.expected.remainingCredits}`, payer_user_id: fx.userId, actor_user_id: null, studio_id: null, project_id: null, reference_id: key }]);
  expect(await sql`select remaining_credits::text as balance,(select sum(amount)::numeric(20,6)::text from credit_ledger where lot_id=l.id) as ledger from credit_lots l where id=${fx.lotId}`)
    .toEqual([{ balance: "0.000000", ledger: "0.000000" }]);
  expect(await sql`select request_hash,requested_by,request_body,result from credit_lot_invalidation_operations where key=${key}`)
    .toEqual([{ request_hash: invalidationHash(fx.lotId, GRANT_ADMIN, body), requested_by: GRANT_ADMIN, request_body: body, result }]);
}
