// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 test plan §64.4 SC08 (frames-split design §5.5 配置 row, §10.8 计费 row): who pays is written in code as one
 * shared platform-funded set: the extract-frames tool and, since inner#2047 (execution design §13.4 人物识别谁付钱 row), the
 * people analysis. Admission quotes 0, holds nothing and freezes `chargeTo: "platform"` for them; every other tool and
 * analysis kind is charged to the user.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MINI_TOOLS } from "../tools.js";
import { PLATFORM_FUNDED, miniToolChargeTo } from "../platform-funded.js";

const FUNDED = ["people", "video.extract-frames"];

describe("SC08: the platform-funded set decides chargeTo", () => {
  it("SC08: the set is exactly video.extract-frames and the people analysis", () => {
    expect([...PLATFORM_FUNDED].sort()).toEqual(FUNDED);
  });

  it("SC08: the members are charged to the platform", () => {
    for (const subject of FUNDED) expect(miniToolChargeTo(subject)).toBe("platform");
  });

  it("SC08: every other tool and analysis kind is charged to the user", () => {
    const others = [...MINI_TOOLS.map((tool) => tool.id).filter((id) => !FUNDED.includes(id)), "scene_cuts", "tracked_mask"];
    expect(others).toContain("video.split");
    expect(others).toContain("video.lip-sync");
    for (const subject of others) expect(miniToolChargeTo(subject)).toBe("user");
  });

  // Credit invariant: the platform pays only for a member of the set; a lip-sync run, which calls two paid models, never is.
  it("SC08: chargeTo is platform exactly for a member of the set (property)", () => {
    fc.assert(fc.property(fc.oneof(fc.string(), fc.constantFrom(...FUNDED, "video.lip-sync", "People", "people ", "tracked_mask")), (subject) => {
      expect(miniToolChargeTo(subject)).toBe(FUNDED.includes(subject) ? "platform" : "user");
    }));
  });
});
