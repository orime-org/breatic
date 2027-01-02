// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** How a charge that came up short is logged (inner#1444). */

import { describe, expect, it } from "vitest";
import fc from "fast-check";

import { shortfallLine } from "@domain/credit/shortfall-line.js";
import type { ChargeOutcome } from "@domain/credit/creditLot.service.js";

/**
 * Credits as the ledger writes them.
 * @param text - The amount.
 * @returns It.
 */
const credits = (text: string): ChargeOutcome["charged"] => text as ChargeOutcome["charged"];

const PAID: ChargeOutcome = { billed: true, charged: credits("3.000000"), shortfall: credits("0.000000"), studioId: "studio-1", lotIds: ["lot-1"] };

describe("shortfallLine", () => {
  it("says nothing when the charge was settled before or was covered in full", () => {
    expect(shortfallLine(null)).toBeNull();
    expect(shortfallLine(PAID)).toBeNull();
  });

  it("is a warning when the studio now owes what was not covered", () => {
    expect(shortfallLine({ ...PAID, charged: credits("1.000000"), shortfall: credits("2.000000") })).toEqual({
      level: "warn",
      fields: { studioId: "studio-1", charged: credits("1.000000"), shortfall: credits("2.000000") },
      message: "CREDIT_SHORTFALL_AFTER_COMPLETION — recorded as the studio's debt",
    });
  });

  it("is an error when no studio could be found to owe it", () => {
    expect(shortfallLine({ billed: false, charged: credits("0.000000"), shortfall: credits("2.000000"), studioId: null, lotIds: [] })).toEqual({
      level: "error",
      fields: { studioId: null, charged: credits("0.000000"), shortfall: credits("2.000000") },
      message: "CREDIT_SHORTFALL_AFTER_COMPLETION — manual reconciliation required",
    });
  });

  it("speaks for every shortfall above zero, down to one micro-credit, and is an error only without a studio", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 12n }), fc.boolean(), (micro, owned) => {
        const shortfall = `${micro / 1_000_000n}.${String(micro % 1_000_000n).padStart(6, "0")}` as ChargeOutcome["shortfall"];
        const line = shortfallLine({ ...PAID, shortfall, studioId: owned ? "studio-1" : null });
        expect(line?.level).toBe(micro === 0n ? undefined : owned ? "warn" : "error");
      }),
    );
  });
});
