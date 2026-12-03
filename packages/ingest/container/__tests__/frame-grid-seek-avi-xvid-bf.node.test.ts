// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Seeking to a grid slot of `avi_xvid_bf.avi` (helpers/frame-grid-seek.ts). */
import { describe, it } from "vitest";
import { R03, useSeekSample } from "./helpers/frame-grid-seek.js";

describe(R03, () => {
  const sample = useSeekSample("avi_xvid_bf.avi");

  it("R03 avi_xvid_bf.avi: frames 0 to 12 one by one, and a chunk from frame 2, are the whole-file decode's", async () => {
    await sample.readFrames(Array.from({ length: 13 }, (_, at) => at));
    await sample.readChunks([2]);
  }, 600_000);
});
