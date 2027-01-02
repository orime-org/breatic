// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The renewal-stop contract between the product and the billing service
 * (inner#2537 design §5.3, §5.4): the outbox event `enterprise_renewal_stop`
 * `{ conversionKey, userId, convertedAt, attempt }`, and the version-1 receipt
 * the billing service sends back for one round.
 */

import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { COMMERCE_OUTBOX_TYPES, enterpriseRenewalStopEventSchema, inboxDeliverySchema, renewalStopReceiptSchema } from "@core/commerce/contract.js";

const EVENT = { conversionKey: `bo-${randomUUID()}`, userId: randomUUID(), convertedAt: "2027-01-01T13:00:00.000Z", attempt: 1 };

const RECEIPT = {
  version: 1,
  outcome: "stopped",
  decidedAt: "2027-01-01T13:20:05.123Z",
  subscriptions: [
    { subscriptionId: "sub_123", tier: "pro", result: "stopped" },
    { subscriptionId: "prepaid_ab12", tier: "team", result: "prepaid" },
  ],
};

describe("the enterprise_renewal_stop outbox event", () => {
  it("is a type the product's outbox sends and the inbox accepts", () => {
    expect(COMMERCE_OUTBOX_TYPES).toContain("enterprise_renewal_stop");
    const delivery = { type: "enterprise_renewal_stop", aggregateKey: `renewal-stop:${EVENT.conversionKey}`, seq: 1, payload: EVENT };
    expect(inboxDeliverySchema.parse(delivery)).toEqual(delivery);
  });

  it("carries the conversion key, account, conversion time and round", () => {
    expect(enterpriseRenewalStopEventSchema.parse(EVENT)).toEqual(EVENT);
  });

  it.each([
    ["a conversion key that is no back-office key", { conversionKey: "op-1" }],
    ["an account that is no uuid", { userId: "user-1" }],
    ["a conversion time that is no instant", { convertedAt: "2027-01-01" }],
    ["round zero", { attempt: 0 }],
    ["a fractional round", { attempt: 1.5 }],
    ["a field it does not know", { email: "someone@example.test" }],
  ])("refuses %s", (_case, over) => {
    expect(enterpriseRenewalStopEventSchema.safeParse({ ...EVENT, ...over }).success).toBe(false);
  });
});

describe("the renewal-stop receipt", () => {
  it("accepts the version-1 receipt of design 5.4", () => {
    expect(renewalStopReceiptSchema.parse(RECEIPT)).toEqual(RECEIPT);
  });

  it("accepts a receipt with nothing to stop", () => {
    const none = { ...RECEIPT, outcome: "no_action", subscriptions: [] };
    expect(renewalStopReceiptSchema.parse(none)).toEqual(none);
  });

  it.each(["stripe_rejected:resource_missing", "stripe_unavailable"])("accepts a failed subscription with reason %s", (reason) => {
    const failed = { ...RECEIPT, outcome: "failed", subscriptions: [{ subscriptionId: "sub_9", tier: "team", result: "failed", reason }] };
    expect(renewalStopReceiptSchema.parse(failed)).toEqual(failed);
  });

  it.each(["stopped", "already_stopping", "prepaid", "already_ended"])("accepts the subscription result %s", (result) => {
    const one = { ...RECEIPT, subscriptions: [{ subscriptionId: "sub_1", tier: "pro", result }] };
    expect(renewalStopReceiptSchema.safeParse(one).success).toBe(true);
  });

  it.each(["stripe_unavailable", "stripe_rejected:resource_missing"])("accepts a failed round whose subscriptions could not be listed, with its own reason %s", (reason) => {
    const unlisted = { ...RECEIPT, outcome: "failed", reason, subscriptions: [] };
    expect(renewalStopReceiptSchema.parse(unlisted)).toEqual(unlisted);
  });

  it("accepts a subscription whose price places no tier", () => {
    const unplaced = { ...RECEIPT, subscriptions: [{ subscriptionId: "sub_legacy", tier: null, result: "stopped" }] };
    expect(renewalStopReceiptSchema.parse(unplaced)).toEqual(unplaced);
  });

  it.each([
    ["another version", { version: 2 }],
    ["a tier that is no membership tier", { subscriptions: [{ subscriptionId: "sub_1", tier: "enterprise", result: "stopped" }] }],
    ["an unknown outcome", { outcome: "partial" }],
    ["a decision time that is no instant", { decidedAt: "yesterday" }],
    ["upstream text beside the receipt", { upstream: "raw Stripe answer" }],
    ["an unknown subscription result", { subscriptions: [{ subscriptionId: "sub_1", tier: "pro", result: "paused" }] }],
    ["a reason on a subscription that did not fail", { subscriptions: [{ subscriptionId: "sub_1", tier: "pro", result: "stopped", reason: "stripe_unavailable" }] }],
    ["a failed subscription without its reason", { outcome: "failed", subscriptions: [{ subscriptionId: "sub_1", tier: "pro", result: "failed" }] }],
    ["a reason of another form", { outcome: "failed", subscriptions: [{ subscriptionId: "sub_1", tier: "pro", result: "failed", reason: "card_declined" }] }],
    ["a failed round with no reason anywhere", { outcome: "failed", subscriptions: [] }],
    ["a receipt's own reason on a round that did not fail", { reason: "stripe_unavailable" }],
    ["a receipt's own reason beside a failed subscription", { outcome: "failed", reason: "stripe_unavailable", subscriptions: [{ subscriptionId: "sub_1", tier: "pro", result: "failed", reason: "stripe_unavailable" }] }],
    ["a receipt's own reason of another form", { outcome: "failed", reason: "timeout", subscriptions: [] }],
  ])("refuses %s", (_case, over) => {
    expect(renewalStopReceiptSchema.safeParse({ ...RECEIPT, ...over }).success).toBe(false);
  });
});
