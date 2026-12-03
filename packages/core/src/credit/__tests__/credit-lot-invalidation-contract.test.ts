// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as core from "@core/index.js";

interface RuntimeSchema { parse(value: unknown): unknown; safeParse(value: unknown): { success: boolean } }
type ContractName = "creditLotInvalidationWriteSchema" | "creditLotInvalidationSnapshotSchema" | "creditLotInvalidationProfileSchema" | "creditLotInvalidationResultSchema";
const USER = "00000000-0000-4000-8000-000000000001";
const SOURCE = "00000000-0000-4000-8000-000000000002";
const LOT = "00000000-0000-4000-8000-000000000003";
const STUDIO = "00000000-0000-4000-8000-000000000004";
const ADMIN = "00000000-0000-4000-8000-000000000005";
const SNAPSHOT = { userId: USER, sourceId: SOURCE, sourceKind: "payment", lifecycle: "active", remainingCredits: "80.000000", designatedStudioId: STUDIO };
const BODY = { reason: "Invalidate issued pack", expected: SNAPSHOT };
const OPERATION = { key: "bo-00000000-0000-4000-8000-000000000006", lotId: LOT, adminId: ADMIN, requestHash: "a".repeat(64), recordedAt: "2026-12-01T00:00:00.000Z" };
const APPLIED = { status: "applied", operation: OPERATION, before: SNAPSHOT, after: { ...SNAPSHOT, lifecycle: "invalidated", remainingCredits: "0.000000", designatedStudioId: null }, invalidatedCredits: "80.000000" };
const PROFILE = { lotId: LOT, account: { id: USER, email: "owner@example.test" }, source: { id: SOURCE, kind: "payment", detail: null }, purchasedCredits: "100.000000", snapshot: SNAPSHOT, canInvalidate: true, reason: null };

/** Resolve a future schema at assertion time so absent capabilities fail individual tests. */
function schema(name: ContractName): RuntimeSchema {
  const candidate = (core as unknown as Record<string, RuntimeSchema | undefined>)[name];
  expect(typeof candidate?.parse, `${name} must be exported by core`).toBe("function");
  return candidate!;
}

describe("credit lot invalidation wire contract", () => {
  it.each(["payment", "compensation", "gift", "discount", "enterprise"])("accepts the same original intent for %s", (sourceKind) => {
    const body = { ...BODY, expected: { ...SNAPSHOT, sourceKind } };
    expect(schema("creditLotInvalidationWriteSchema").parse({ ...body, reason: ` ${body.reason} ` })).toEqual(body);
  });

  it.each(["active", "depleted", "refund_pending", "refunding", "refunded", "invalidated"])("retains an expected %s snapshot for a recorded refusal", (lifecycle) => {
    const value = { ...SNAPSHOT, lifecycle, remainingCredits: lifecycle === "active" ? "80.000000" : "0.000000" };
    expect(schema("creditLotInvalidationSnapshotSchema").parse(value)).toEqual(value);
  });

  it.each(["", " ", "x".repeat(501), "in\u0000valid"])("rejects an invalid reason %#", (reason) => {
    expect(schema("creditLotInvalidationWriteSchema").safeParse({ ...BODY, reason }).success).toBe(false);
  });

  it.each([1, 500])("accepts a reason at the %i-character boundary", (size) => {
    const body = { ...BODY, reason: "x".repeat(size) };
    expect(schema("creditLotInvalidationWriteSchema").parse(body)).toEqual(body);
  });

  it.each([
    { expected: undefined }, { expected: { ...SNAPSHOT, sourceKind: "unknown" } },
    { expected: { ...SNAPSHOT, lifecycle: "unknown" } }, { expected: { ...SNAPSHOT, remainingCredits: -1 } },
    { expected: { ...SNAPSHOT, remainingCredits: "-0.000001" } }, { expected: { ...SNAPSHOT, remainingCredits: "0.0000001" } },
    { expected: { ...SNAPSHOT, designatedStudioId: "bad" } }, { expected: { ...SNAPSHOT, userId: "bad" } },
    { expected: { ...SNAPSHOT, sourceId: "bad" } }, { extra: true },
    { expected: { ...SNAPSHOT, extra: true } },
  ])("rejects malformed or additional confirmed fields %#", (change) => {
    expect(schema("creditLotInvalidationWriteSchema").safeParse({ ...BODY, ...change }).success).toBe(false);
  });

  it("accepts the exact immutable applied result", () => {
    expect(schema("creditLotInvalidationResultSchema").parse(APPLIED)).toEqual(APPLIED);
  });

  it("retains a zero amount ledger decision for a depleted lot", () => {
    const result = { ...APPLIED, before: { ...SNAPSHOT, lifecycle: "depleted", remainingCredits: "0.000000" }, invalidatedCredits: "0.000000" };
    expect(schema("creditLotInvalidationResultSchema").parse(result)).toEqual(result);
  });

  it.each([
    { invalidatedCredits: "79.000000" }, { invalidatedCredits: "-80.000000" },
    { after: { ...APPLIED.after, lifecycle: "active" } }, { after: { ...APPLIED.after, remainingCredits: "0.000001" } },
    { after: { ...APPLIED.after, designatedStudioId: STUDIO } }, { after: { ...APPLIED.after, userId: ADMIN } },
    { after: { ...APPLIED.after, sourceId: LOT } }, { after: { ...APPLIED.after, sourceKind: "gift" } },
    { before: { ...SNAPSHOT, lifecycle: "refunding" } }, { before: { ...SNAPSHOT, lifecycle: "invalidated" } },
    { extra: true },
  ])("rejects a broken applied relationship %#", (change) => {
    expect(schema("creditLotInvalidationResultSchema").safeParse({ ...APPLIED, ...change }).success).toBe(false);
  });

  it.each(["lot_not_found", "lot_deleted", "snapshot_changed", "already_invalidated", "refund_in_progress", "already_refunded"])("preserves the finite %s refusal", (code) => {
    const result = { status: "refused", operation: OPERATION, code };
    expect(schema("creditLotInvalidationResultSchema").parse(result)).toEqual(result);
  });

  it.each([
    { operation: { ...OPERATION, key: "wrong" } }, { operation: { ...OPERATION, lotId: "wrong" } },
    { operation: { ...OPERATION, adminId: "wrong" } }, { operation: { ...OPERATION, requestHash: "wrong" } },
    { operation: { ...OPERATION, recordedAt: "yesterday" } }, { operation: { ...OPERATION, extra: true } },
    { code: "unknown" }, { extra: true },
  ])("rejects an invalid original-result identity or refusal %#", (change) => {
    expect(schema("creditLotInvalidationResultSchema").safeParse({ status: "refused", operation: OPERATION, code: "snapshot_changed", ...change }).success).toBe(false);
  });

  it("parses one authoritative profile without rounding its snapshot", () => {
    expect(schema("creditLotInvalidationProfileSchema").parse(PROFILE)).toEqual(PROFILE);
  });

  it.each([
    { account: { ...PROFILE.account, id: ADMIN } }, { source: { ...PROFILE.source, id: LOT } },
    { source: { ...PROFILE.source, kind: "gift" } }, { purchasedCredits: "79.000000" },
    { canInvalidate: true, reason: "already_refunded" }, { canInvalidate: false, reason: null },
    { snapshot: { ...SNAPSHOT, lifecycle: "invalidated", remainingCredits: "0.000000" }, canInvalidate: true },
    { extra: true },
  ])("rejects an inconsistent authoritative profile %#", (change) => {
    expect(schema("creditLotInvalidationProfileSchema").safeParse({ ...PROFILE, ...change }).success).toBe(false);
  });

  it("preserves exact remaining-credit conservation over generated micro amounts", () => {
    fc.assert(fc.property(fc.bigInt({ min: 0n, max: 99999999999999999999n }), (micro) => {
      const credits = `${micro / 1000000n}.${String(micro % 1000000n).padStart(6, "0")}`;
      const before = { ...SNAPSHOT, lifecycle: micro === 0n ? "depleted" : "active", remainingCredits: credits };
      const result = { ...APPLIED, before, invalidatedCredits: credits };
      expect(schema("creditLotInvalidationResultSchema").parse(result)).toEqual(result);
      const wrong = `${(micro + 1n) / 1000000n}.${String((micro + 1n) % 1000000n).padStart(6, "0")}`;
      expect(schema("creditLotInvalidationResultSchema").safeParse({ ...result, invalidatedCredits: wrong }).success).toBe(false);
    }), { seed: 190, numRuns: 50 });
  });
});
