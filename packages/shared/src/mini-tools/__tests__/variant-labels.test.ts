// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";

import { MINI_TOOLS } from "@shared/mini-tools/tools.js";

describe("a tool's choice of outputs", () => {
  // inner#2082: an option that names its outputs one by one, the note under it and the nodes it makes name each output
  // with the same word; the vendor after it in brackets is no output. An option naming a group of tracks (Suno's
  // instruments, inner#2370) leaves them to the note, which lists the nodes.
  it("names each option by the nodes it makes", () => {
    const options = MINI_TOOLS.flatMap((tool) => ("variant" in tool && tool.variant ? tool.variant.options : []));
    const named = options.filter((option) => option.label.includes(" / "));
    expect(named.length).toBeGreaterThan(0);
    for (const option of named) {
      const words = option.label.replace(/ \([^)]*\)$/, "").split(" / ");
      expect(words.map((word) => word.toUpperCase()), option.value).toEqual(option.outputs.map((output) => output.namePrefix));
    }
  });
});
