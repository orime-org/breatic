// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";

import { MINI_TOOLS } from "@shared/mini-tools/tools.js";

describe("a tool's choice of outputs", () => {
  // inner#2082: the option, the note under it and the nodes it makes name each output with the same word.
  it("names each option by the nodes it makes", () => {
    const options = MINI_TOOLS.flatMap((tool) => ("variant" in tool && tool.variant ? tool.variant.options : []));
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      expect(option.label.split(" / ").map((word) => word.toUpperCase()), option.value).toEqual(option.outputs.map((output) => output.namePrefix));
    }
  });
});
