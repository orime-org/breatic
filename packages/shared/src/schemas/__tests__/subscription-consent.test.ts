// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A prepaid renewal or upgrade is confirmed behind a consent the buyer must tick, and that tick is recorded the way a
 * credit pack's is (inner#2158 §13, §21 Q-consent-control). The membership checkout and change requests therefore
 * carry `consented: true` when the buyer ticked it, accept no other value for it, and stay valid without it: an
 * auto-renewing subscription and a page from before the release send none (CP-C1, CP-C2).
 */

import { describe, expect, it } from "vitest";
import { subscriptionChangeSchema, subscriptionPlanSchema } from "@shared/schemas/api.js";

const CHECKOUT = { tier: "pro", period: "year", return_url: "https://app.example.test/s/mine" } as const;
const CHANGE = { tier: "team", period: "month", return_url: "https://app.example.test/s/mine" } as const;

describe("subscriptionPlanSchema consent (CP-C1)", () => {
  it("keeps consented: true", () => {
    expect(subscriptionPlanSchema.parse({ ...CHECKOUT, consented: true })).toEqual({ ...CHECKOUT, consented: true });
  });

  it("takes a checkout without consent and adds none", () => {
    const parsed = subscriptionPlanSchema.parse(CHECKOUT);
    expect(parsed).toEqual(CHECKOUT);
    expect("consented" in parsed).toBe(false);
  });

  it.each([false, "true", 1, null])("refuses consented: %j", (value) => {
    expect(subscriptionPlanSchema.safeParse({ ...CHECKOUT, consented: value }).success).toBe(false);
  });
});

describe("subscriptionChangeSchema consent (CP-C2)", () => {
  it("keeps consented: true", () => {
    expect(subscriptionChangeSchema.parse({ ...CHANGE, consented: true })).toEqual({ ...CHANGE, consented: true });
  });

  it("takes a change without consent and adds none", () => {
    const parsed = subscriptionChangeSchema.parse({ tier: "team", period: "month" });
    expect(parsed).toEqual({ tier: "team", period: "month" });
    expect("consented" in parsed).toBe(false);
  });

  it.each([false, "true", 1, null])("refuses consented: %j", (value) => {
    expect(subscriptionChangeSchema.safeParse({ ...CHANGE, consented: value }).success).toBe(false);
  });
});
