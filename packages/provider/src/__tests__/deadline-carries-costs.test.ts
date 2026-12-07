// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A passed deadline that cut a call carries what that call cost through its cause, so the caller's `costsOf` still
 * hands the cut answer over once (the worker's provider-sync job rebuilds its child's cut send this way).
 */

import { describe, expect, it } from "vitest";

import type { Cost } from "../cost.js";
import { costsOf, DeadlinePassed } from "../errors.js";

const CUT: Cost = { state: "missing", reason: "cut mid-body" };

describe("a passed deadline", () => {
  it("hands over what the call it cut cost, through its cause", () => {
    const passed = new DeadlinePassed(Date.UTC(2026, 11, 1), Object.assign(new Error("cut"), { costs: [CUT] }));

    expect(passed.message).toBe("Deadline 2026-12-01T00:00:00.000Z has passed");
    expect(costsOf(passed)).toEqual([CUT]);
  });

  it("carries no cause and no cost when it cut nothing", () => {
    const passed = new DeadlinePassed(Date.UTC(2026, 11, 1));

    expect(passed.cause).toBeUndefined();
    expect(costsOf(passed)).toEqual([]);
  });
});
