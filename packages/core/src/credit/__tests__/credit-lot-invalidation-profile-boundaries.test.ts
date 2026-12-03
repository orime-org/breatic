// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { creditLotInvalidationProfileSchema } from "@core/credit/credit-lot-invalidation-contract.js";

const USER = "00000000-0000-4000-8000-000000000001";
const SOURCE = "00000000-0000-4000-8000-000000000002";
const LOT = "00000000-0000-4000-8000-000000000003";
const PROFILE = { lotId: LOT, account: { id: USER, email: "owner@example.test" }, source: { id: SOURCE, kind: "payment", detail: null }, purchasedCredits: "100.000000", snapshot: { userId: USER, sourceId: SOURCE, sourceKind: "payment", lifecycle: "active", remainingCredits: "80.000000", designatedStudioId: null }, canInvalidate: true, reason: null };

describe("credit lot invalidation profile numeric boundaries", () => {
  it.each(["purchasedCredits", "remainingCredits"] as const)("rejects a negative %s before accepting an authoritative profile", field => {
    const input = structuredClone(PROFILE);
    if (field === "purchasedCredits") input.purchasedCredits = "-0.000001";
    else input.snapshot.remainingCredits = "-0.000001";
    const parsed = creditLotInvalidationProfileSchema.safeParse(input);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues.map(issue => ({ code: issue.code, path: issue.path }))).toContainEqual({ code: "custom", path: field === "purchasedCredits" ? [field] : ["snapshot", field] });
  });
});
