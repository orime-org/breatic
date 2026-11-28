// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { z } from "zod";
import * as contract from "../enterprise-membership-contract.js";

/** Supply an existing complete profile with no negotiated agreement. */
function profile(n: number): contract.EnterpriseMembershipProfile {
  const id = `22270000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  return {
    account: { id, email: `enterprise-${n}@example.test` },
    snapshot: { userId: id, storedTier: "enterprise", enterprise: null },
    reading: {
      asOf: "2026-11-28T00:00:00.000Z", enterpriseState: "missing", effectiveTier: "enterprise",
      limits: null, storageBytes: null, revision: null, expiresAt: null, fallbackTier: null, settlementProtected: true,
    },
  };
}

/** Validate a page through the public pure contract export. */
function accepts(value: unknown): boolean | undefined {
  const schema = Reflect.get(contract, "enterpriseMembershipListSchema") as z.ZodType | undefined;
  return schema?.safeParse(value).success;
}

describe("enterprise membership list contract", () => {
  it("preserves complete valid pages and successful empty pages", () => {
    expect(accepts({ page: 1, pageSize: 2, accounts: [profile(2), profile(1)], hasMore: true })).toBe(true);
    expect(accepts({ page: 10001, pageSize: 25, accounts: [], hasMore: false })).toBe(true);
  });

  it("requires unique account identities", () => {
    expect(accepts({ page: 1, pageSize: 2, accounts: [profile(1), profile(1)], hasMore: false })).toBe(false);
  });

  it("requires an enterprise effective tier for each listed profile", () => {
    const ordinary = profile(1); ordinary.reading.effectiveTier = "base";
    expect(accepts({ page: 1, pageSize: 1, accounts: [ordinary], hasMore: false })).toBe(false);
  });

  it("requires one membership interpretation instant across the page", () => {
    const other = profile(2); other.reading.asOf = "2026-11-28T00:00:01.000Z";
    expect(accepts({ page: 1, pageSize: 2, accounts: [profile(1), other], hasMore: false })).toBe(false);
  });

  it("requires a full page when more matching accounts exist", () => {
    expect(accepts({ page: 1, pageSize: 2, accounts: [profile(1)], hasMore: true })).toBe(false);
  });

  it("bounds accounts by the echoed page size", () => {
    expect(accepts({ page: 1, pageSize: 1, accounts: [profile(1), profile(2)], hasMore: false })).toBe(false);
  });

  it("rejects unsafe page arithmetic and unknown envelope fields", () => {
    expect(accepts({ page: 360287970189640, pageSize: 25, accounts: [], hasMore: false })).toBe(false);
    expect(accepts({ page: 1, pageSize: 25, accounts: [], hasMore: false, total: 0 })).toBe(false);
  });

  it("preserves unique valid profile sequences at supported page sizes", () => {
    fc.assert(fc.property(fc.uniqueArray(fc.integer({ min: 1, max: 100 }), { minLength: 1, maxLength: 25 }), (ids) => {
      expect(accepts({ page: 1, pageSize: ids.length, accounts: ids.map(profile), hasMore: false })).toBe(true);
    }));
  });
});
