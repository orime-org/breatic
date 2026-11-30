// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { upstreamRefusal } from "@domain/agent/tools/upstream-refusal.js";

describe("upstreamRefusal", () => {
  it("names a limit in what it counts: seconds of a media param", () => {
    expect(upstreamRefusal("Clip", "bria-video", { reason: "r", limit: { field: "video", measure: "seconds", max: 60 } }))
      .toContain("takes at most 60 seconds of \"video\" here.");
  });
});
