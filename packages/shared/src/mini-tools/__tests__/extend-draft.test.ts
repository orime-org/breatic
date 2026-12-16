// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Extend tool's draft switch (inner#2410, design 5.2): `video.extend` lists the model's `draft` param beside its
 * resolution, duration and audio, so its panel shows the switch and its run carries it.
 */

import { describe, expect, it } from "vitest";

import { miniToolById } from "@shared/mini-tools/index.js";

describe("video.extend", () => {
  it("lists the draft param after its resolution, duration and audio", () => {
    expect(miniToolById("video.extend")?.params.map((p) => p.key)).toEqual(["resolution", "duration", "generate_audio", "draft"]);
  });
});
