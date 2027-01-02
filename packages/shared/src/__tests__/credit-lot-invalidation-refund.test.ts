// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { REFUND_LIFECYCLES, refundRefusal } from "@shared/refund-eligibility.js";
import type { RefundCandidate } from "@shared/refund-eligibility.js";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const UNUSED: RefundCandidate = { sourceKind: "payment", lifecycle: "active", designated: false, everSpent: false, everRestored: false, refundAttempts: 0, createdAt: "2026-12-01T00:00:00.000Z" };

describe("credit lot invalidation shared refund eligibility", () => {
  it("refuses a manually invalidated unused payment before offering any refund action", () => {
    expect(refundRefusal(UNUSED, NOW)).toBeNull();
    expect(refundRefusal({ ...UNUSED, lifecycle: "invalidated" }, NOW)).toBe("invalidated");
  });

  it.each(["gift", "enterprise"] as const)("names the invalidation on a %s lot too", (sourceKind) => {
    expect(refundRefusal({ ...UNUSED, sourceKind, lifecycle: "invalidated" }, NOW)).toBe("invalidated");
  });

  it("keeps the existing three refund lifecycles separate from irreversible invalidation", () => {
    expect([...REFUND_LIFECYCLES]).toEqual(["refund_pending", "refunding", "refunded"]);
    expect(REFUND_LIFECYCLES.has("invalidated")).toBe(false);
  });

  it("never grants refund eligibility to generated unused invalidated payment histories", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 100 }), fc.boolean(), fc.boolean(), fc.boolean(), (refundAttempts, designated, everSpent, everRestored) => {
      expect(refundRefusal({ ...UNUSED, lifecycle: "invalidated", refundAttempts, designated, everSpent, everRestored }, NOW)).toBe("invalidated");
    }), { seed: 190, numRuns: 50 });
  });
});
