// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { decideAccountManagement } from "../account-management-decision.js";
import type { AccountDecisionFacts } from "../account-management-decision.js";
import { accountManagementDecisionSchema } from "@breatic/core";
import type { AccountManagementDecision, AccountManagementWrite } from "@breatic/core";

const userId = "00000000-0000-4000-8000-000000000189";
const now = "2026-11-30T00:00:00.000Z";
const later = "2026-12-01T00:00:00.000Z";
const operation = { key: `bo-${userId}`, accountId: userId, adminId: "admin-one", requestHash: "a".repeat(64), recordedAt: now };
const ordinaryGrant = { tier: "pro" as const, expiresAt: later, entryTimezone: "UTC", revision: 1, grantedAt: now, revokedAt: null, createdAt: now, updatedAt: now, lastOperationKey: `bo-${userId}` };
const facts: AccountDecisionFacts = { snapshot: { userId, storedTier: "base", restriction: { frozenAt: null, reason: null, accessVersion: 0, revision: 0 }, ordinaryGrant: null }, deletedAt: null, reading: { effectiveTier: "base", enterpriseState: "ordinary" } };
const freeze: AccountManagementWrite = { command: "freeze", reason: "Support requested", expectedRevision: 0 };
const grant: AccountManagementWrite = { command: "set_ordinary_grant", reason: "Support requested", expectedRevision: null, expectedStoredTier: "base", tier: "pro", expiresAt: later, entryTimezone: "UTC" };

/** Validate every decision against the shared wire schema. */
function decide(body: AccountManagementWrite, current: AccountDecisionFacts | null): AccountManagementDecision {
  return accountManagementDecisionSchema.parse(decideAccountManagement(body, current, operation));
}

describe("account management decisions from locked facts", () => {
  it("freezes once and increments both versions without changing membership", () => {
    const result = decide(freeze, facts);
    expect(result).toEqual({ status: "applied", command: "freeze", operation, before: facts.snapshot, after: { ...facts.snapshot, restriction: { frozenAt: now, reason: freeze.reason, accessVersion: 1, revision: 1 } } });
  });
  it("restores while preserving the raised access version", () => {
    const frozen = { ...facts, snapshot: { ...facts.snapshot, restriction: { frozenAt: now, reason: freeze.reason, accessVersion: 7, revision: 9 } } };
    expect(decide({ command: "restore", reason: "Verified", expectedRevision: 9 }, frozen)).toMatchObject({ status: "applied", after: { restriction: { frozenAt: null, reason: null, accessVersion: 7, revision: 10 } } });
  });
  it("refuses an absent target as a durable decision", () => {
    expect(decide(freeze, null)).toEqual({ status: "refused", command: "freeze", operation, code: "account_not_found", before: null, after: null });
  });
  it.each<AccountManagementWrite>([freeze, grant, { command: "restore", reason: "Verified", expectedRevision: 0 }, { command: "revoke_ordinary_grant", reason: "Verified", expectedRevision: 1 }])("refuses writes for a deleted account: $command", (body) => {
    expect(decide(body, { ...facts, deletedAt: now })).toMatchObject({ status: "refused", code: "account_deleted", before: facts.snapshot, after: facts.snapshot });
  });
  it("refuses a stale restriction revision before a status no-op", () => {
    expect(decide({ ...freeze, expectedRevision: 1 }, facts)).toMatchObject({ status: "refused", code: "revision_conflict" });
    expect(decide({ command: "restore", reason: "Verified", expectedRevision: 0 }, facts)).toMatchObject({ status: "refused", code: "already_active" });
    const frozen = { ...facts, snapshot: { ...facts.snapshot, restriction: { ...facts.snapshot.restriction, frozenAt: now, reason: "Original" } } };
    expect(decide(freeze, frozen)).toMatchObject({ status: "refused", code: "already_frozen" });
  });
  it("does not overflow either account counter", () => {
    for (const counter of ["accessVersion", "revision"] as const) {
      const current = { ...facts, snapshot: { ...facts.snapshot, restriction: { ...facts.snapshot.restriction, [counter]: 2147483647 } } };
      expect(decide({ ...freeze, expectedRevision: current.snapshot.restriction.revision }, current)).toMatchObject({ status: "refused", code: "version_exhausted" });
    }
  });
  it("sets the first ordinary grant without mutating the stored tier", () => {
    expect(decide(grant, facts)).toEqual({ status: "applied", command: "set_ordinary_grant", operation, before: facts.snapshot, after: { ...facts.snapshot, ordinaryGrant } });
  });
  it("replaces a revoked tombstone and retains its creation time", () => {
    const previous = { ...ordinaryGrant, revokedAt: now, createdAt: "2026-01-01T00:00:00.000Z" };
    const current = { ...facts, snapshot: { ...facts.snapshot, ordinaryGrant: previous } };
    expect(decide({ ...grant, expectedRevision: 1, tier: "team" }, current)).toMatchObject({ status: "applied", after: { ordinaryGrant: { tier: "team", revision: 2, revokedAt: null, createdAt: previous.createdAt } } });
    expect(decide(grant, current)).toMatchObject({ status: "refused", code: "revision_conflict" });
  });
  it.each(["enterprise", "self_hosted"] as const)("refuses a new grant for effective %s", (effectiveTier) => {
    expect(decide(grant, { ...facts, reading: { ...facts.reading, effectiveTier } })).toMatchObject({ status: "refused", code: "ordinary_grant_unavailable" });
  });
  it("allows an ordinary account after enterprise expiry", () => {
    const current = { ...facts, snapshot: { ...facts.snapshot, storedTier: "enterprise" as const }, reading: { effectiveTier: "base" as const, enterpriseState: "expired" as const } };
    expect(decide({ ...grant, expectedStoredTier: "enterprise" }, current)).toMatchObject({ status: "applied", after: { ordinaryGrant } });
  });
  it("refuses elapsed or exactly reached deadlines and stale raw tiers", () => {
    expect(decide({ ...grant, expiresAt: now }, facts)).toMatchObject({ status: "refused", code: "grant_expired" });
    expect(decide({ ...grant, expectedStoredTier: "pro" }, facts)).toMatchObject({ status: "refused", code: "revision_conflict" });
  });
  it("revokes without deleting the grant or changing its term", () => {
    const current = { ...facts, snapshot: { ...facts.snapshot, ordinaryGrant } };
    expect(decide({ command: "revoke_ordinary_grant", expectedRevision: 1, reason: "Verified" }, current)).toMatchObject({ status: "applied", after: { ordinaryGrant: { ...ordinaryGrant, revision: 2, revokedAt: now } } });
  });
  it("can revoke a prior ordinary grant while enterprise is in effect", () => {
    const current = { ...facts, snapshot: { ...facts.snapshot, ordinaryGrant }, reading: { effectiveTier: "enterprise" as const, enterpriseState: "active" as const } };
    expect(decide({ command: "revoke_ordinary_grant", expectedRevision: 1, reason: "Verified" }, current)).toMatchObject({ status: "applied" });
  });
  it("refuses nonexistent, already revoked and stale grant mutations", () => {
    const revoke: AccountManagementWrite = { command: "revoke_ordinary_grant", expectedRevision: 1, reason: "Verified" };
    expect(decide(revoke, facts)).toMatchObject({ status: "refused", code: "no_active_grant" });
    expect(decide(revoke, { ...facts, snapshot: { ...facts.snapshot, ordinaryGrant: { ...ordinaryGrant, revokedAt: now } } })).toMatchObject({ status: "refused", code: "no_active_grant" });
    expect(decide({ ...revoke, expectedRevision: 2 }, { ...facts, snapshot: { ...facts.snapshot, ordinaryGrant } })).toMatchObject({ status: "refused", code: "revision_conflict" });
  });
});
