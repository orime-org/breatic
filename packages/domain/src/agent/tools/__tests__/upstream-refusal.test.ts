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

  it("says how much the prompt is, as provider counted it against the limit", () => {
    const bytes = { reason: "r", limit: { field: "prompt", measure: "bytes", max: 4000 }, size: 4001 } as const;
    expect(upstreamRefusal("Narration", "gemini", bytes)).toContain("This prompt is 4001 bytes (UTF-8).");
    const characters = { reason: "r", limit: { field: "prompt", measure: "characters", max: 2000 }, size: 2001 } as const;
    expect(upstreamRefusal("Narration", "tts", characters)).toContain("This prompt is 2001 characters.");
    const han = { reason: "r", limit: { field: "prompt", measure: "chinese_characters", max: 2500 }, size: 2501 } as const;
    expect(upstreamRefusal("Clip", "happyhorse", han)).toContain("This prompt is 2501 Chinese characters.");
    expect(upstreamRefusal("Scene", "tts", { reason: "r", limit: { field: "prompt", measure: "lines", max: 100 } })).not.toContain("This prompt is");
  });
});
