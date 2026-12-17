// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A prepaid membership order is mailed about the way a credit pack's is, and a payment sent back is mailed with its
 * time in the buyer's zone (inner#2158 §9, §13, §21). The membership checkout and change requests therefore carry the
 * browser's IANA zone as `time_zone`, within the credit purchase's bounds (1 to 64 characters); a request without one
 * stays valid, as an auto-renewing subscription and a page from before the release send none (CP-T1, CP-T2).
 */

import { describe, expect, it } from "vitest";
import { subscriptionChangeSchema, subscriptionPlanSchema } from "@shared/schemas/api.js";

const CHECKOUT = { tier: "pro", period: "year", return_url: "https://app.example.test/s/mine", consented: true } as const;
const CHANGE = { tier: "team", period: "month", return_url: "https://app.example.test/s/mine", consented: true } as const;

describe("subscriptionPlanSchema time_zone (CP-T1)", () => {
  it("takes the zone the browser reports", () => {
    expect(subscriptionPlanSchema.parse({ ...CHECKOUT, time_zone: "Asia/Shanghai" })).toEqual({ ...CHECKOUT, time_zone: "Asia/Shanghai" });
  });

  it("takes a checkout without one", () => {
    expect(subscriptionPlanSchema.parse(CHECKOUT).time_zone).toBeUndefined();
  });

  it("refuses an empty zone and one longer than 64 characters", () => {
    expect(subscriptionPlanSchema.safeParse({ ...CHECKOUT, time_zone: "" }).success).toBe(false);
    expect(subscriptionPlanSchema.safeParse({ ...CHECKOUT, time_zone: "x".repeat(65) }).success).toBe(false);
  });

  it("takes a zone of exactly 64 characters", () => {
    expect(subscriptionPlanSchema.parse({ ...CHECKOUT, time_zone: "x".repeat(64) }).time_zone).toBe("x".repeat(64));
  });
});

describe("subscriptionChangeSchema time_zone (CP-T2)", () => {
  it("takes the zone the browser reports", () => {
    expect(subscriptionChangeSchema.parse({ ...CHANGE, time_zone: "Asia/Shanghai" })).toEqual({ ...CHANGE, time_zone: "Asia/Shanghai" });
  });

  it("takes a change without one", () => {
    expect(subscriptionChangeSchema.parse({ tier: "team", period: "month" }).time_zone).toBeUndefined();
  });

  it("refuses an empty zone and one longer than 64 characters", () => {
    expect(subscriptionChangeSchema.safeParse({ ...CHANGE, time_zone: "" }).success).toBe(false);
    expect(subscriptionChangeSchema.safeParse({ ...CHANGE, time_zone: "x".repeat(65) }).success).toBe(false);
  });

  it("takes a zone of exactly 64 characters", () => {
    expect(subscriptionChangeSchema.parse({ ...CHANGE, time_zone: "x".repeat(64) }).time_zone).toBe("x".repeat(64));
  });
});
