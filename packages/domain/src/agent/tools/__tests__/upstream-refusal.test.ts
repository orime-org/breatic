// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { upstreamRefusal } from "@domain/agent/tools/upstream-refusal.js";

describe("upstreamRefusal", () => {
  it("names a limit in what it counts: bytes of text, seconds of a media param", () => {
    expect(upstreamRefusal("Narration", "gemini-3.8-flash-text-to-speech", { reason: "Google text at most 4,000 bytes", limit: { field: "prompt", measure: "bytes", max: 4000 } }))
      .toContain("takes at most 4000 bytes (UTF-8) in the prompt here.");
    expect(upstreamRefusal("Clip", "bria-video", { reason: "r", limit: { field: "video", measure: "seconds", max: 60 } }))
      .toContain("takes at most 60 seconds of \"video\" here.");
  });
});
