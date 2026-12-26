// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The notice the billing service sends before an automatic charge (inner#1111): which tier renews over which period,
 * when, and how much the next invoice comes to, tax included.
 */

import { describe, expect, it } from "vitest";
import { subscriptionNoticeSchema } from "@core/commerce/contract.js";

const NOTICE = {
  type: "membership_renewal_upcoming",
  tier: "pro",
  period: "year",
  chargeAt: "2027-01-24T12:30:00.000Z",
  amountCents: 21599,
  currency: "usd",
};

describe("membership_renewal_upcoming", () => {
  it("is a notice a subscription fact may carry", () => {
    expect(subscriptionNoticeSchema.parse(NOTICE)).toEqual(NOTICE);
  });

  it.each([
    ["an unknown tier", { tier: "gold" }],
    ["an unknown period", { period: "week" }],
    ["a time that is no instant", { chargeAt: "2027-01-24" }],
    ["a negative amount", { amountCents: -1 }],
    ["an empty currency", { currency: "" }],
    ["a currency that is not three letters", { currency: "us1" }],
    ["a field it does not know", { extra: 1 }],
  ])("refuses %s", (_case, over) => {
    expect(subscriptionNoticeSchema.safeParse({ ...NOTICE, ...over }).success).toBe(false);
  });
});
