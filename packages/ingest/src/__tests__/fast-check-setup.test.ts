// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The shared `scripts/vitest-fast-check.mjs` setup inside workerd (inner#2321). workerd fills `process.env` from the
 * bindings in vitest.config.ts, so the setup can tell CI apart only when the `CI` binding reaches the runtime.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

describe("fast-check global setup in the Worker runtime", () => {
  it("receives CI from the test bindings", () => {
    expect(typeof process.env.CI).toBe("string");
  });

  it("ends a failing property at once on CI and shrinks it elsewhere", () => {
    expect(fc.readConfigureGlobal().endOnFailure).toBe(process.env.CI === "true");
  });
});
