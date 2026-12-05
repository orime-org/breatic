// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The shared `scripts/vitest-fast-check.mjs` setup (inner#2321): a property stops at its first failure on CI, so the run
 * reports the error and the seed instead of timing out while it shrinks; locally it still shrinks.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

describe("fast-check global setup", () => {
  it("ends a failing property at once on CI and shrinks it elsewhere", () => {
    expect(fc.readConfigureGlobal().endOnFailure).toBe(process.env.CI === "true");
  });
});
