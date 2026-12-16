// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a Seedance 2.5 draft's final is estimated with (inner#2410): `draftEstimateOf` reads the draft's params. A draft
 * that continues a source clip (`video`, the source of `seedance-2.5-video-extend`) outputs the clip joined to the new
 * part, so its final's length is the draft's length plus the clip's seconds, capped at the final model's duration max
 * (30). Text-to-video `videos` are references, which are read but not continued; image-to-video reads no clip.
 */

import { describe, expect, it } from "vitest";
import { draftEstimateOf } from "@domain/task/seedance-draft.js";

/**
 * A clip-length reader that knows the given clips.
 * @param seconds - Each clip's seconds; a clip not listed is unknown.
 * @returns The reader.
 */
function clips(seconds: Record<string, number>): (url: string) => Promise<number | null> {
  return async (url) => seconds[url] ?? null;
}

const SOURCE = "https://cdn.test/source.mp4";

describe("draftEstimateOf", () => {
  it("adds a 10 s source clip to an extend draft's 5 s: the final runs 15 s and reads 10 s of video", async () => {
    const estimate = await draftEstimateOf("seedance-2.5-video-extend", { prompt: "continue", draft: true, duration: 5, video: SOURCE }, clips({ [SOURCE]: 10 }));
    expect(estimate).toEqual({ duration: 15, aspectRatio: null, videoSeconds: 10 });
  });

  it("rounds a 10.2 s source clip up to 11 s and adds it to an extend draft's 4 s", async () => {
    const estimate = await draftEstimateOf("seedance-2.5-video-extend", { prompt: "continue", draft: true, duration: 4, video: SOURCE }, clips({ [SOURCE]: 10.2 }));
    expect(estimate).toEqual({ duration: 15, aspectRatio: null, videoSeconds: 11 });
  });

  it("counts a source clip of unknown length as the most the final takes, and caps the final's length at 30 s", async () => {
    const estimate = await draftEstimateOf("seedance-2.5-video-extend", { prompt: "continue", draft: true, duration: 5, video: SOURCE }, clips({}));
    expect(estimate).toEqual({ duration: 30, aspectRatio: null, videoSeconds: 30 });
  });

  it("keeps a text-to-video draft's own length: its reference videos are read, not continued", async () => {
    const estimate = await draftEstimateOf(
      "seedance-2.5-text-to-video",
      { prompt: "a fox", draft: true, duration: 5, aspect_ratio: "16:9", videos: [SOURCE] },
      clips({ [SOURCE]: 10 }),
    );
    expect(estimate).toEqual({ duration: 5, aspectRatio: "16:9", videoSeconds: 10 });
  });

  it("keeps an image-to-video draft's own length and reads no video", async () => {
    const estimate = await draftEstimateOf(
      "seedance-2.5-image-to-video",
      { prompt: "a fox", draft: true, duration: 8, image: "https://cdn.test/first.png" },
      clips({}),
    );
    expect(estimate).toEqual({ duration: 8, aspectRatio: null, videoSeconds: 0 });
  });
});
