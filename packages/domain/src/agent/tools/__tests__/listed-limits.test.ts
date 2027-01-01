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

  it("leaves the prompt's length to the model's own cap, which a limit only some settings lower does not replace (inner#2512)", () => {
    const model = {
      maxInputChars: 15000,
      params: {},
      inputLimits: [
        { field: "prompt", measure: "characters", max: 8000 },
        { field: "prompt", measure: "characters", min: 2 },
        { field: "prompt", measure: "bytes", max: 4000 },
      ],
    } as unknown as Parameters<typeof listedLimits>[0];
    expect(listedLimits(model)).toEqual([
      { field: "prompt", measure: "characters", min: 2 },
      { field: "prompt", measure: "bytes", max: 4000 },
    ]);
  });
});
