// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * When a prepaid term stops earning its tier (inner#2158 §13, §14.3 row 4). Nothing renews a prepaid term, so it
 * ends exactly at its period end, like a cancelling subscription, with no renewal window: at the end instant it
 * still holds, one millisecond later it reads as ended and the account reads as base. An auto-renewing row keeps
 * Stripe's retry window, and a cancelling one none, as before (PD-1, PD-2, CP-24).
 */

import { describe, expect, it } from "vitest";
import { resolveMembershipReading } from "@core/auth/membership-reading.js";
import { subscriptionSituation, tierForSituation, type SubscriptionRecord } from "@core/auth/subscription-state.js";

const DAY = 86_400_000;
const STALE_AFTER_MS = 14 * DAY;
const END = new Date("2027-01-30T00:00:00.000Z");

/**
 * A live PRO row ending at {@link END}.
 * @param over - The fields a case changes.
 * @returns The row.
 */
function row(over: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    stripeSubscriptionId: "prepaid_11111111111141118111111111111111",
    status: "active",
    tier: "pro",
    period: "month",
    cancelAtPeriodEnd: false,
    hasPendingUpdate: false,
    currentPeriodEnd: END,
    ...over,
  };
}

/**
 * The reading at one instant.
 * @param record - The row.
 * @param at - Milliseconds after {@link END}.
 * @returns The situation and the tier it earns.
 */
function readAt(record: SubscriptionRecord, at: number): { situation: string; tier: string; lapsed: number } {
  const reading = subscriptionSituation([record], { now: new Date(END.getTime() + at), staleAfterMs: STALE_AFTER_MS });
  return { situation: reading.situation, tier: tierForSituation(reading.situation, reading.record), lapsed: reading.lapsed.length };
}

describe("a prepaid term (PD-1)", () => {
  it("still holds at its end instant", () => {
    expect(readAt(row({ planKind: "prepaid" }), 0)).toEqual({ situation: "active", tier: "pro", lapsed: 0 });
  });

  it("has ended one millisecond later, with no renewal window", () => {
    expect(readAt(row({ planKind: "prepaid" }), 1)).toEqual({ situation: "none", tier: "base", lapsed: 1 });
  });

  it("leaves a stored pro account on base one millisecond after the end", () => {
    const clock = { now: new Date(END.getTime() + 1), staleAfterMs: STALE_AFTER_MS };
    expect(resolveMembershipReading("pro", null, [row({ planKind: "prepaid" })], clock).effectiveTier).toBe("base");
  });
});

describe("an auto-renewing row keeps its window (PD-2, CP-24)", () => {
  it.each([undefined, "auto_renewing"] as const)("with plan kind %s, still holds one millisecond after the end", (planKind) => {
    expect(readAt(row({ planKind }), 1)).toEqual({ situation: "active", tier: "pro", lapsed: 0 });
  });

  it.each([undefined, "auto_renewing"] as const)("with plan kind %s, still holds at the end of the window and has ended after it", (planKind) => {
    expect(readAt(row({ planKind }), STALE_AFTER_MS)).toEqual({ situation: "active", tier: "pro", lapsed: 0 });
    expect(readAt(row({ planKind }), STALE_AFTER_MS + 1)).toEqual({ situation: "none", tier: "base", lapsed: 1 });
  });

  it("gives a cancelling row no window", () => {
    const cancelling = row({ planKind: "auto_renewing", cancelAtPeriodEnd: true });
    expect(readAt(cancelling, 0)).toEqual({ situation: "cancelling", tier: "pro", lapsed: 0 });
    expect(readAt(cancelling, 1)).toEqual({ situation: "none", tier: "base", lapsed: 1 });
  });
});
