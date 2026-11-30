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

  it("says how much the prompt is against a count of the whole prompt, as the model cannot measure bytes itself", () => {
    const bytes = { reason: "r", limit: { field: "prompt", measure: "bytes", max: 4000 } } as const;
    expect(upstreamRefusal("Narration", "gemini", bytes, `${"狐".repeat(1333)}xx`)).toContain("This prompt is 4001 bytes (UTF-8).");
    const characters = { reason: "r", limit: { field: "prompt", measure: "characters", max: 2000 } } as const;
    expect(upstreamRefusal("Narration", "tts", characters, "😀".repeat(2001))).toContain("This prompt is 2001 characters.");
    // A count per line or of another field is not the prompt's length.
    expect(upstreamRefusal("Scene", "tts", { reason: "r", limit: { field: "prompt", measure: "characters", max: 10, per: "line" } }, "x".repeat(20))).not.toContain("This prompt is");
    expect(upstreamRefusal("Scene", "tts", bytes)).not.toContain("This prompt is");
  });
});
