// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { listedLimits } from "@domain/agent/tools/generation-models.js";

describe("listedLimits", () => {
  it("keeps the tightest of each field, measure, per and bound: the smallest maximum and the largest minimum", () => {
    const model = {
      params: { lyrics: {} },
      inputLimits: [
        { field: "prompt", measure: "characters", max: 2000 },
        { field: "prompt", measure: "characters", max: 1024 },
        { field: "prompt", measure: "characters", min: 3 },
        { field: "prompt", measure: "characters", min: 10 },
        { field: "lyrics", measure: "characters", max: 5000 },
      ],
    } as unknown as Parameters<typeof listedLimits>[0];
    expect(listedLimits(model)).toEqual([
      { field: "prompt", measure: "characters", max: 1024 },
      { field: "prompt", measure: "characters", min: 10 },
      { field: "lyrics", measure: "characters", max: 5000 },
    ]);
  });
});
