// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { membershipSubscriptionSettledSchema, membershipSubscriptionSettledProjection } from "../subscription-settled-notice.js";

const notice = {
  version: 1, fromStoredTier: "pro", toStoredTier: "base", asOf: "2026-11-30T04:00:00.000Z",
  subscriptionSituation: "none", effectiveTier: "team",
  survivingSources: [{ kind: "manual", tier: "team", expiresAt: "2099-01-01T00:00:00.000Z" }],
};

/** A deterministic translator makes both consumers' message choices observable. */
function translated(key: string, params?: Record<string, string | number | Date>): string {
  return `${key}:${JSON.stringify(params ?? {})}`;
}

describe("subscription settlement event facts", () => {
  it("accepts the versioned raw-tier transition and retained manual entitlement", () => {
    expect(membershipSubscriptionSettledSchema.parse(notice)).toEqual(notice);
  });
  it.each(["none", "firstPaymentUnsettled", "active", "cancelling", "upgradePending", "retrying", "unexpected"])("preserves the existing %s situation", (subscriptionSituation) => {
    expect(membershipSubscriptionSettledSchema.parse({ ...notice, subscriptionSituation })).toMatchObject({ subscriptionSituation });
  });
  it.each([
    { version: 2 }, { fromStoredTier: "base" }, { toStoredTier: "pro" }, { subscriptionSituation: "ended" },
    { asOf: "not-a-date" }, { effectiveTier: "unknown" }, { secret: "operator-reason" },
  ])("rejects a malformed or private event field %j", (changes) => {
    expect(membershipSubscriptionSettledSchema.safeParse({ ...notice, ...changes }).success).toBe(false);
  });
  it.each([
    { kind: "manual", tier: "pro", expiresAt: "2099-01-01T00:00:00.000Z" },
    { kind: "subscription", tier: "team", expiresAt: null },
    { kind: "enterprise", tier: "enterprise", expiresAt: "2099-01-01T00:00:00.000Z" },
    { kind: "self_hosted", tier: "self_hosted", expiresAt: null },
  ])("allows the public fields of $kind only", (source) => {
    expect(membershipSubscriptionSettledSchema.parse({ ...notice, survivingSources: [source] })).toMatchObject({ survivingSources: [source] });
    expect(membershipSubscriptionSettledSchema.safeParse({ ...notice, survivingSources: [{ ...source, contractNumber: "private" }] }).success).toBe(false);
  });
  it("rejects expired manual or enterprise sources and duplicate source kinds", () => {
    for (const source of [
      { kind: "manual", tier: "team", expiresAt: notice.asOf },
      { kind: "enterprise", tier: "enterprise", expiresAt: notice.asOf },
    ]) expect(membershipSubscriptionSettledSchema.safeParse({ ...notice, survivingSources: [source] }).success).toBe(false);
    expect(membershipSubscriptionSettledSchema.safeParse({ ...notice, survivingSources: [...notice.survivingSources, ...notice.survivingSources] }).success).toBe(false);
  });
  it("keeps valid ordinary source facts unchanged for arbitrary future deadlines", () => {
    fc.assert(fc.property(fc.constantFrom("pro", "team"), fc.integer({ min: 1, max: 86400000 }), (tier, elapsed) => {
      const source = { kind: "manual", tier, expiresAt: new Date(Date.parse(notice.asOf) + elapsed).toISOString() };
      expect(membershipSubscriptionSettledSchema.parse({ ...notice, survivingSources: [source] })).toMatchObject({ survivingSources: [source] });
    }), { seed: 2264, numRuns: 100 });
  });
});

describe("one factual projection for bell and mail", () => {
  it("shows a state update, actual membership and manual expiry from the event", () => {
    const projected = membershipSubscriptionSettledProjection(membershipSubscriptionSettledSchema.parse(notice), translated, (instant) => `instant(${instant})`);
    expect(projected.title).toBe("notifications.subscriptionSettled.title:{}");
    expect(projected.body).toEqual([
      "notifications.subscriptionSettled.situation.none:{}",
      'notifications.subscriptionSettled.effective:{"asOf":"instant(2026-11-30T04:00:00.000Z)","tier":"membership.tier.team:{}"}',
      'notifications.subscriptionSettled.source.manual:{"tier":"membership.tier.team:{}","expiresAt":"instant(2099-01-01T00:00:00.000Z)"}',
    ]);
  });
  it.each(["firstPaymentUnsettled", "unexpected"])("keeps the %s label separate from historical stored tier", (subscriptionSituation) => {
    const projected = membershipSubscriptionSettledProjection(membershipSubscriptionSettledSchema.parse({ ...notice, subscriptionSituation, effectiveTier: "base", survivingSources: [] }), translated, (instant) => instant);
    expect(projected.body[0]).toBe(`notifications.subscriptionSettled.situation.${subscriptionSituation}:{}`);
    expect(projected.body[1]).toContain("membership.tier.base");
    expect(projected.body).toHaveLength(2);
  });
});
