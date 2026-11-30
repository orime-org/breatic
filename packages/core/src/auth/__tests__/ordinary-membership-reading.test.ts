// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { MembershipTier } from "@breatic/shared";
import { resolveMembershipReading } from "../membership-reading.js";
import { getMembershipLimits } from "../../config/membership.js";
import type { EnterpriseRecord } from "../enterprise-membership-contract.js";
import type { SituationClock, SubscriptionRecord } from "../subscription-state.js";

interface OrdinaryGrantFact {
  tier: "pro" | "team";
  expiresAt: string;
  revokedAt: string | null;
}

// This signature lets the existing four-argument implementation execute the
// approved fifth-argument contract before its implementation exists (inner#2264).
type GrantReading = (
  storedTier: MembershipTier,
  enterprise: EnterpriseRecord | null,
  subscriptions: readonly SubscriptionRecord[],
  clock: SituationClock,
  ordinaryGrant?: OrdinaryGrantFact | null,
) => ReturnType<typeof resolveMembershipReading>;
const readWithGrant: GrantReading = resolveMembershipReading;

const now = "2026-11-30T00:00:00.000Z";
const future = "2026-12-01T00:00:00.000Z";
const past = "2026-11-29T00:00:00.000Z";
const clock = { now: new Date(now), staleAfterMs: 0 };
const activePro = { tier: "pro" as const, expiresAt: future, revokedAt: null };
const activeTeam = { ...activePro, tier: "team" as const };
const ordinaryTiers = ["base", "pro", "team"] as const;
const negotiatedLimits = {
  team_studios: 4,
  projects_per_studio: 25,
  concurrent_editors: 30,
  studio_members: 80,
  project_members: 50,
  storage_bytes: 1099511627776,
  running_tasks_per_user: 12,
};
const enterpriseRecord: EnterpriseRecord = {
  expiresAt: future,
  entryTimezone: "UTC",
  contractNumber: "ENT-2264",
  limits: negotiatedLimits,
  fallbackTier: "base",
  revision: 2,
  createdAt: past,
  updatedAt: past,
};

/**
 * Build a paid subscription fact using the existing resolver input contract.
 * @param tier - The membership tier already paid for.
 * @param changes - Facts that distinguish the existing subscription situations.
 * @returns One subscription row whose period is in the future unless overridden.
 */
function subscription(tier: MembershipTier, changes: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    stripeSubscriptionId: `sub-${tier}`,
    tier,
    period: "month",
    status: "active",
    cancelAtPeriodEnd: false,
    hasPendingUpdate: false,
    currentPeriodEnd: new Date(future),
    ...changes,
  };
}

describe("ordinary manual membership facts", () => {
  describe("accounts without an explicit manual fact", () => {
    it.each(ordinaryTiers)("preserves the existing stored %s entitlement with no subscriptions", (storedTier) => {
      const original = resolveMembershipReading(storedTier, null, [], clock);
      expect(readWithGrant(storedTier, null, [], clock, null)).toEqual(original);
      expect(readWithGrant(storedTier, null, [], clock, undefined)).toEqual(original);
      expect(original.effectiveTier).toBe(storedTier);
    });

    it("keeps the pre-existing lapsed subscription fallback", () => {
      const facts = [subscription("team", { currentPeriodEnd: new Date(past) }), subscription("pro")];
      expect(readWithGrant("team", null, facts, clock, null)).toEqual(resolveMembershipReading("team", null, facts, clock));
      expect(readWithGrant("team", null, facts, clock, null).effectiveTier).toBe("pro");
    });

    it("does not reinterpret a legacy stored Pro merely because the first invoice is unpaid", () => {
      const facts = [subscription("team", { status: "incomplete", currentPeriodEnd: null })];
      expect(readWithGrant("pro", null, facts, clock, null).effectiveTier).toBe("pro");
    });
  });

  describe("an explicit manual fact takes over the ordinary baseline", () => {
    it.each(ordinaryTiers)("grants Pro to stored %s with no effective subscription", (storedTier) => {
      const result = readWithGrant(storedTier, null, [], clock, activePro);
      expect(result).toMatchObject({ effectiveTier: "pro", enterpriseState: "ordinary", settlementProtected: false, asOf: now });
      expect(result.limits).toEqual(getMembershipLimits("pro"));
      expect(result.storageBytes).toBe(getMembershipLimits("pro").storage_bytes);
    });

    it.each(ordinaryTiers)("grants Team to stored %s with no effective subscription", (storedTier) => {
      const result = readWithGrant(storedTier, null, [], clock, activeTeam);
      expect(result.effectiveTier).toBe("team");
      expect(result.limits).toEqual(getMembershipLimits("team"));
      expect(result.storageBytes).toBe(getMembershipLimits("team").storage_bytes);
    });

    it.each([
      { paid: "pro" as const, manual: activePro, expected: "pro" },
      { paid: "pro" as const, manual: activeTeam, expected: "team" },
      { paid: "team" as const, manual: activePro, expected: "team" },
      { paid: "team" as const, manual: activeTeam, expected: "team" },
    ])("uses $expected for paid $paid and the explicit manual fact", ({ paid, manual, expected }) => {
      const result = readWithGrant("base", null, [subscription(paid)], clock, manual);
      expect(result.effectiveTier).toBe(expected);
      expect(result.limits).toEqual(getMembershipLimits(expected as "pro" | "team"));
    });

    it.each([
      { situation: "active", changes: {} },
      { situation: "cancelling", changes: { cancelAtPeriodEnd: true } },
      { situation: "upgradePending", changes: { hasPendingUpdate: true } },
      { situation: "retrying", changes: { status: "past_due" } },
    ])("retains paid Team in the existing $situation situation", ({ changes }) => {
      expect(readWithGrant("pro", null, [subscription("team", changes)], clock, activePro).effectiveTier).toBe("team");
    });

    it.each([
      { situation: "none", facts: [] },
      { situation: "firstPaymentUnsettled", facts: [subscription("team", { status: "incomplete", currentPeriodEnd: null })] },
      { situation: "unexpected", facts: [subscription("team", { status: "paused" })] },
      { situation: "ended", facts: [subscription("team", { status: "canceled" })] },
      { situation: "lapsed", facts: [subscription("team", { currentPeriodEnd: new Date(past) })] },
    ])("does not let $situation subscription facts outrank the active Pro grant", ({ facts }) => {
      expect(readWithGrant("team", null, facts, clock, activePro).effectiveTier).toBe("pro");
    });

    it("retains the existing subscription renewal grace period", () => {
      const graceClock = { now: new Date(now), staleAfterMs: 2 * 24 * 60 * 60 * 1000 };
      const facts = [subscription("team", { status: "past_due", currentPeriodEnd: new Date(past) })];
      expect(readWithGrant("base", null, facts, graceClock, activePro).effectiveTier).toBe("team");
      expect(readWithGrant("base", null, facts, clock, activePro).effectiveTier).toBe("pro");
    });
  });

  describe("exclusive expiry and retained revoked or expired facts", () => {
    it.each([
      { name: "one millisecond before expiry", instant: Date.parse(future) - 1, expected: "team" },
      { name: "at expiry", instant: Date.parse(future), expected: "base" },
      { name: "after expiry", instant: Date.parse(future) + 1, expected: "base" },
    ])("resolves $expected $name", ({ instant, expected }) => {
      expect(readWithGrant("pro", null, [], { ...clock, now: new Date(instant) }, activeTeam).effectiveTier).toBe(expected);
    });

    it.each([
      { name: "expired", grant: { ...activeTeam, expiresAt: past } },
      { name: "revoked", grant: { ...activeTeam, revokedAt: past } },
    ])("keeps an $name fact from restoring an unproven raw Team tier", ({ grant }) => {
      const result = readWithGrant("team", null, [], clock, grant);
      expect(result.effectiveTier).toBe("base");
      expect(result.limits).toEqual(getMembershipLimits("base"));
      expect(result.storageBytes).toBe(getMembershipLimits("base").storage_bytes);
    });

    it.each([
      { name: "expired", grant: { ...activeTeam, expiresAt: past } },
      { name: "revoked", grant: { ...activeTeam, revokedAt: past } },
    ])("retains paid Pro after the manual fact is $name", ({ grant }) => {
      expect(readWithGrant("team", null, [subscription("pro")], clock, grant).effectiveTier).toBe("pro");
    });

    it("does not erase or rewrite the input tombstone while reading", () => {
      const grant = Object.freeze({ ...activeTeam, revokedAt: past });
      const before = { ...grant };
      expect(readWithGrant("team", null, [], clock, grant).effectiveTier).toBe("base");
      expect(grant).toEqual(before);
    });
  });

  describe("enterprise and self-hosted precedence", () => {
    it.each([activePro, activeTeam, { ...activeTeam, expiresAt: past }, { ...activeTeam, revokedAt: past }])("keeps an active enterprise agreement above a manual $tier fact", (grant) => {
      expect(readWithGrant("enterprise", enterpriseRecord, [], clock, grant)).toEqual(resolveMembershipReading("enterprise", enterpriseRecord, [], clock));
      expect(readWithGrant("enterprise", enterpriseRecord, [], clock, grant)).toMatchObject({ effectiveTier: "enterprise", enterpriseState: "active", limits: negotiatedLimits, storageBytes: negotiatedLimits.storage_bytes, settlementProtected: true });
    });

    it("preserves the unresolved legacy enterprise reading", () => {
      expect(readWithGrant("enterprise", null, [], clock, activeTeam)).toMatchObject({ effectiveTier: "enterprise", enterpriseState: "missing", limits: null, storageBytes: null, settlementProtected: true });
    });

    it("preserves the stored self-hosted reading", () => {
      expect(readWithGrant("self_hosted", null, [subscription("team")], clock, activeTeam)).toEqual(resolveMembershipReading("self_hosted", null, [subscription("team")], clock));
      expect(readWithGrant("self_hosted", null, [], clock, activeTeam)).toMatchObject({ effectiveTier: "self_hosted", settlementProtected: true });
    });

    it("applies a still-active manual grant after ordinary enterprise expiry", () => {
      const expiredEnterprise = { ...enterpriseRecord, expiresAt: now };
      const result = readWithGrant("enterprise", expiredEnterprise, [subscription("pro")], clock, activeTeam);
      expect(result).toMatchObject({ effectiveTier: "team", enterpriseState: "expired", settlementProtected: false });
      expect(result.limits).toEqual(getMembershipLimits("team"));
      expect(result.storageBytes).toBe(getMembershipLimits("team").storage_bytes);
    });

    it("does not let a manual grant replace the self-hosted enterprise fallback", () => {
      const expiredEnterprise = { ...enterpriseRecord, expiresAt: now, fallbackTier: "self_hosted" as const };
      expect(readWithGrant("enterprise", expiredEnterprise, [subscription("team")], clock, activeTeam)).toMatchObject({ effectiveTier: "self_hosted", enterpriseState: "expired", settlementProtected: true });
    });

    it.each(["enterprise", "self_hosted"] as const)("preserves the special %s tier returned by subscription interpretation", (tier) => {
      expect(readWithGrant("pro", null, [subscription(tier)], clock, activeTeam).effectiveTier).toBe(tier);
      expect(readWithGrant("enterprise", { ...enterpriseRecord, expiresAt: now }, [subscription(tier)], clock, activeTeam).effectiveTier).toBe(tier);
    });
  });

  describe("membership invariants", () => {
    it("always uses the greater ordinary entitlement independently of the stored tier", () => {
      fc.assert(fc.property(
        fc.constantFrom(...ordinaryTiers),
        fc.constantFrom(...ordinaryTiers),
        fc.constantFrom("pro" as const, "team" as const),
        (storedTier, paidTier, manualTier) => {
          const expected = paidTier === "team" || manualTier === "team" ? "team" : "pro";
          const facts = paidTier === "base" ? [] : [subscription(paidTier)];
          const result = readWithGrant(storedTier, null, facts, clock, { ...activePro, tier: manualTier });
          expect(result.effectiveTier).toBe(expected);
          expect(result.limits).toEqual(getMembershipLimits(expected));
          expect(result.storageBytes).toBe(getMembershipLimits(expected).storage_bytes);
        },
      ), { seed: 2264, numRuns: 100 });
    });

    it("never revives a stored entitlement when a retained manual fact has ended", () => {
      fc.assert(fc.property(
        fc.constantFrom(...ordinaryTiers),
        fc.constantFrom("pro" as const, "team" as const),
        fc.boolean(),
        fc.integer({ min: 0, max: 86400000 }),
        (storedTier, manualTier, revoked, elapsedMs) => {
          const fact = { tier: manualTier, expiresAt: revoked ? future : new Date(Date.parse(now) - elapsedMs).toISOString(), revokedAt: revoked ? past : null };
          expect(readWithGrant(storedTier, null, [], clock, fact).effectiveTier).toBe("base");
        },
      ), { seed: 189, numRuns: 100 });
    });

    it("does not depend on subscription row order", () => {
      fc.assert(fc.property(fc.boolean(), fc.constantFrom("pro" as const, "team" as const), (reverse, manualTier) => {
        const facts = [subscription("pro"), subscription("team", { status: "incomplete", currentPeriodEnd: null }), subscription("team", { status: "canceled", stripeSubscriptionId: "sub-ended" })];
        const ordered = reverse ? [...facts].reverse() : facts;
        const expected = manualTier;
        const result = readWithGrant("base", null, ordered, clock, { ...activePro, tier: manualTier });
        expect(result.effectiveTier).toBe(expected);
        expect(result).toEqual(readWithGrant("base", null, [...ordered].reverse(), clock, { ...activePro, tier: manualTier }));
      }), { seed: 2264189, numRuns: 100 });
    });
  });
});
