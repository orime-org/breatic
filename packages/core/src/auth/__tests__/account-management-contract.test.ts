// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { accountManagementWriteSchema, accountManagementResultSchema } from "../account-management-contract.js";

const userId = "00000000-0000-4000-8000-000000000189";
const at = "2026-11-30T00:00:00.000Z";
const common = { reason: "Support requested", expectedRevision: 0 };
const grant = { command: "set_ordinary_grant", reason: "Support requested", expectedRevision: null, expectedStoredTier: "base", tier: "pro", expiresAt: "2027-01-01T00:00:00.000Z", entryTimezone: "UTC" };
const before = { userId, storedTier: "base", restriction: { frozenAt: null, reason: null, accessVersion: 0, revision: 0 }, ordinaryGrant: null };
const after = { ...before, restriction: { frozenAt: at, reason: common.reason, accessVersion: 1, revision: 1 } };
const decision = { status: "applied", command: "freeze", operation: { key: `bo-${userId}`, accountId: userId, adminId: "operator", requestHash: "a".repeat(64), recordedAt: at }, before, after };
const result = { decision, effects: { status: "pending", cutoffVersion: 1 } };

describe("account management strict contract", () => {
  it.each(["freeze", "restore"])("accepts an account revision for %s", (command) => {
    const input = { ...common, command };
    expect(accountManagementWriteSchema.parse(input)).toEqual(input);
  });
  it("accepts and normalizes a complete explicit ordinary grant", () => {
    expect(accountManagementWriteSchema.parse({ ...grant, reason: "  Support requested  " })).toEqual(grant);
  });
  it("accepts revocation with the observed grant revision", () => {
    const input = { command: "revoke_ordinary_grant", reason: "Support requested", expectedRevision: 1 };
    expect(accountManagementWriteSchema.parse(input)).toEqual(input);
  });
  it.each(["", " ", "nul\u0000reason", "x".repeat(501)])("rejects invalid reason %j", (reason) => {
    expect(accountManagementWriteSchema.safeParse({ ...common, command: "freeze", reason }).success).toBe(false);
  });
  it.each([-1, 0.5, 2147483647, null])("rejects invalid account revision %s", (expectedRevision) => {
    expect(accountManagementWriteSchema.safeParse({ ...common, command: "freeze", expectedRevision }).success).toBe(false);
  });
  it.each(["enterprise", "self_hosted", "base"])("does not accept a manual %s grant", (tier) => {
    expect(accountManagementWriteSchema.safeParse({ ...grant, tier }).success).toBe(false);
  });
  it.each(["CST", "", "No/Such_Zone", "+08:00"])("rejects invalid timezone %s", (entryTimezone) => {
    expect(accountManagementWriteSchema.safeParse({ ...grant, entryTimezone }).success).toBe(false);
  });
  it("rejects extra fields and command-specific payloads", () => {
    expect(accountManagementWriteSchema.safeParse({ ...common, command: "freeze", tier: "pro" }).success).toBe(false);
    expect(accountManagementWriteSchema.safeParse({ ...grant, unknown: true }).success).toBe(false);
    expect(accountManagementWriteSchema.safeParse({ ...grant, expiresAt: "2027-02-31T00:00:00Z" }).success).toBe(false);
  });
  it("keeps decision immutable while effects may advance", () => {
    expect(accountManagementResultSchema.parse(result)).toEqual(result);
    const completed = { ...result, effects: { ...result.effects, status: "completed" } };
    expect(accountManagementResultSchema.parse(completed)).toEqual(completed);
  });
  it("accepts confirmed partial cleanup separately from its original decision", () => {
    const partial = { ...result, effects: { ...result.effects, progress: { sessions: true, tasks: false, agent: false, connections: false } } };
    expect(accountManagementResultSchema.parse(partial)).toEqual(partial);
    expect(accountManagementResultSchema.safeParse({ ...partial, effects: { ...partial.effects, status: "completed" } }).success).toBe(false);
  });
  it("checks target, access version, revision and cutoff relationships", () => {
    for (const invalid of [
      { ...result, decision: { ...decision, after: { ...after, userId: "00000000-0000-4000-8000-000000000190" } } },
      { ...result, decision: { ...decision, after: { ...after, restriction: { ...after.restriction, accessVersion: 0 } } } },
      { ...result, decision: { ...decision, after: { ...after, restriction: { ...after.restriction, revision: 0 } } } },
      { ...result, effects: { status: "pending", cutoffVersion: 2 } },
      { ...result, effects: { status: "not_required", cutoffVersion: null } },
    ]) expect(accountManagementResultSchema.safeParse(invalid).success).toBe(false);
  });
  it("keeps refusal unchanged and requires no effects", () => {
    const refused = { decision: { ...decision, status: "refused", code: "revision_conflict", after: before }, effects: { status: "not_required", cutoffVersion: null } };
    expect(accountManagementResultSchema.parse(refused)).toEqual(refused);
    expect(accountManagementResultSchema.safeParse({ ...refused, decision: { ...refused.decision, after } }).success).toBe(false);
    const missing = { decision: { ...refused.decision, code: "account_not_found", before: null, after: null }, effects: refused.effects };
    expect(accountManagementResultSchema.parse(missing)).toEqual(missing);
  });
  it("restores without decreasing or incrementing the access version", () => {
    const restored = { decision: { ...decision, command: "restore", before: after, after: { ...before, restriction: { ...before.restriction, accessVersion: 1, revision: 2 } } }, effects: { status: "completed", cutoffVersion: null } };
    expect(accountManagementResultSchema.parse(restored)).toEqual(restored);
    expect(accountManagementResultSchema.safeParse({ ...restored, effects: result.effects }).success).toBe(false);
  });
});
