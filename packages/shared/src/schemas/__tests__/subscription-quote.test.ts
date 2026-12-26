// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An auto-renewing purchase is confirmed on a quote (inner#1058): the page asks for one with the offer and its time
 * zone, and the confirmed request names the quote it was confirmed on by `quoted_at` and, for a plan change, the
 * amount it showed by `due_cents`.
 */

import { describe, expect, it } from "vitest";
import { subscriptionChangeSchema, subscriptionPlanSchema, subscriptionQuoteSchema } from "@shared/schemas/api.js";

const QUOTE = { tier: "pro", period: "year", time_zone: "Asia/Singapore" } as const;
const CHECKOUT = { tier: "pro", period: "year", return_url: "https://app.example.test/s/mine", consented: true } as const;
const CHANGE = { tier: "team", period: "month", consented: true } as const;

describe("subscriptionQuoteSchema", () => {
  it("takes an offer and a time zone", () => {
    expect(subscriptionQuoteSchema.parse(QUOTE)).toEqual(QUOTE);
  });

  it.each([
    ["the free tier", { ...QUOTE, tier: "base" }],
    ["an unknown period", { ...QUOTE, period: "week" }],
    ["no time zone", { tier: "pro", period: "year" }],
    ["an empty time zone", { ...QUOTE, time_zone: "" }],
    ["a time zone past 64 characters", { ...QUOTE, time_zone: "x".repeat(65) }],
  ])("refuses %s", (_case, body) => {
    expect(subscriptionQuoteSchema.safeParse(body).success).toBe(false);
  });
});

describe("the quote a purchase was confirmed on", () => {
  it("travels with a checkout and with a change", () => {
    expect(subscriptionPlanSchema.parse({ ...CHECKOUT, quoted_at: 1_800_000_000 })).toEqual({ ...CHECKOUT, quoted_at: 1_800_000_000 });
    expect(subscriptionChangeSchema.parse({ ...CHANGE, quoted_at: 1_800_000_000, due_cents: 0 })).toEqual({ ...CHANGE, quoted_at: 1_800_000_000, due_cents: 0 });
  });

  it("is absent from a prepaid purchase, which has no quote", () => {
    expect(subscriptionPlanSchema.parse(CHECKOUT)).toEqual(CHECKOUT);
    expect(subscriptionChangeSchema.parse(CHANGE)).toEqual(CHANGE);
  });

  it.each([0, -1, 1.5, "1800000000", null])("refuses quoted_at %j", (value) => {
    expect(subscriptionPlanSchema.safeParse({ ...CHECKOUT, quoted_at: value }).success).toBe(false);
    expect(subscriptionChangeSchema.safeParse({ ...CHANGE, quoted_at: value }).success).toBe(false);
  });

  it.each([-1, 0.5, "4181", null])("refuses due_cents %j", (value) => {
    expect(subscriptionChangeSchema.safeParse({ ...CHANGE, due_cents: value }).success).toBe(false);
  });
});
