// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two contract fields prepaid membership adds (inner#2158 §8.5, §8.6, §15.4). The product ships first, so it
 * must take a billing service that sends neither field yet and read its messages as it reads them now: a fact
 * without a plan kind is an auto-renewing subscription, and a panel answer without the tax flag or upgrade quotes
 * quotes untaxed prices and offers no upgrade quote. `.strict()` stays: an unknown field or value is still refused.
 */

import { describe, expect, it } from "vitest";
import { membershipPanelAnswerSchema, subscriptionFactRequestSchema } from "@core/commerce/contract.js";

const USER = "11111111-1111-4111-8111-111111111111";

const FACT = {
  stripeSubscriptionId: "sub_1",
  tier: "pro",
  period: "month",
  status: "active",
  currentPeriodEnd: "2027-02-10T00:00:00.000Z",
  cancelAtPeriodEnd: false,
  hasPendingUpdate: false,
  pendingTier: null,
  pendingPeriod: null,
  observedAt: "2027-01-10T00:00:00.000Z",
  firstActiveAt: "2027-01-10T00:00:00.000Z",
};

/**
 * A fact request around one fact.
 * @param fact - The fact.
 * @returns The request.
 */
function request(fact: Record<string, unknown>): Record<string, unknown> {
  return { userId: USER, fact, notices: [], started: null, referenceId: "payment:22222222-2222-4222-8222-222222222222" };
}

describe("subscriptionFactRequestSchema planKind (CP-1, CP-2)", () => {
  it("reads a fact from the previous billing service, without a plan kind, as auto_renewing", () => {
    const parsed = subscriptionFactRequestSchema.parse(request(FACT));
    expect(parsed.fact).toMatchObject({ planKind: "auto_renewing" });
  });

  it.each(["prepaid", "auto_renewing"])("takes planKind %s", (planKind) => {
    const parsed = subscriptionFactRequestSchema.parse(request({ ...FACT, stripeSubscriptionId: `prepaid_${USER.replaceAll("-", "")}`, planKind }));
    expect(parsed.fact).toMatchObject({ planKind });
  });

  it("refuses an unknown plan kind", () => {
    expect(subscriptionFactRequestSchema.safeParse(request({ ...FACT, planKind: "other" })).success).toBe(false);
  });

  it("still refuses any other extra field", () => {
    expect(subscriptionFactRequestSchema.safeParse(request({ ...FACT, planKind: "prepaid", extra: true })).success).toBe(false);
  });
});

const PRICES = {
  pro: { month: { priceCents: 4900, currency: "cny" }, year: { priceCents: 49000, currency: "cny" } },
  team: { month: { priceCents: 9900, currency: "cny" }, year: { priceCents: 99000, currency: "cny" } },
};

describe("membershipPanelAnswerSchema planKind (inner#2158 §13)", () => {
  it("reads an answer from the previous billing service as auto_renewing", () => {
    expect(membershipPanelAnswerSchema.parse({ data: { prices: PRICES, payableInvoiceUrl: null } }).data.planKind).toBe("auto_renewing");
  });

  it("takes the deployment's prepaid plan kind", () => {
    const data = { prices: PRICES, payableInvoiceUrl: null, taxIncluded: true, upgradeQuotes: null, planKind: "prepaid" };
    expect(membershipPanelAnswerSchema.parse({ data }).data.planKind).toBe("prepaid");
  });

  it("refuses an unknown plan kind", () => {
    const data = { prices: PRICES, payableInvoiceUrl: null, planKind: "lifetime" };
    expect(membershipPanelAnswerSchema.safeParse({ data }).success).toBe(false);
  });
});

describe("membershipPanelAnswerSchema taxIncluded and upgradeQuotes (CP-5)", () => {
  it("reads an answer from the previous billing service as untaxed with no upgrade quotes", () => {
    const parsed = membershipPanelAnswerSchema.parse({ data: { prices: PRICES, payableInvoiceUrl: null } });
    expect(parsed.data).toMatchObject({ taxIncluded: false, upgradeQuotes: null });
  });

  it("takes the tax flag and an upgrade quote", () => {
    const data = { prices: PRICES, payableInvoiceUrl: null, taxIncluded: true, upgradeQuotes: { team: { amountCents: 3333, currency: "cny" } } };
    expect(membershipPanelAnswerSchema.parse({ data }).data).toMatchObject({ taxIncluded: true, upgradeQuotes: { team: { amountCents: 3333, currency: "cny" } } });
  });

  it("takes null upgrade quotes", () => {
    const data = { prices: PRICES, payableInvoiceUrl: null, taxIncluded: true, upgradeQuotes: null };
    expect(membershipPanelAnswerSchema.parse({ data }).data).toMatchObject({ taxIncluded: true, upgradeQuotes: null });
  });

  it.each([
    { name: "a negative amount", quote: { amountCents: -1, currency: "cny" } },
    { name: "a fractional amount", quote: { amountCents: 33.5, currency: "cny" } },
    { name: "an empty currency", quote: { amountCents: 3333, currency: "" } },
  ])("refuses $name in an upgrade quote", ({ quote }) => {
    const data = { prices: PRICES, payableInvoiceUrl: null, taxIncluded: true, upgradeQuotes: { team: quote } };
    expect(membershipPanelAnswerSchema.safeParse({ data }).success).toBe(false);
  });
});
