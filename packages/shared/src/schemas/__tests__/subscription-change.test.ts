// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A prepaid upgrade is paid on the billing service's cashier page, so the change request carries where to come
 * back to (inner#2158 §13). A page from before the release sends no address and must still be taken (CP-9).
 */

import { describe, expect, it } from "vitest";
import { subscriptionChangeSchema } from "@shared/schemas/api.js";

describe("subscriptionChangeSchema (CP-9)", () => {
  it("takes a change without a return address, as an older page sends it", () => {
    expect(subscriptionChangeSchema.parse({ tier: "team", period: "month" })).toEqual({ tier: "team", period: "month" });
  });

  it("keeps a valid return address", () => {
    const parsed = subscriptionChangeSchema.parse({ tier: "team", period: "month", return_url: "https://app.example.test/s/mine?tab=1" });
    expect(parsed).toEqual({ tier: "team", period: "month", return_url: "https://app.example.test/s/mine?tab=1" });
  });

  it("refuses a return address that is not a URL", () => {
    expect(subscriptionChangeSchema.safeParse({ tier: "team", period: "month", return_url: "not a url" }).success).toBe(false);
  });
});
