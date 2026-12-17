// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a Seedance 2.5 draft's final is estimated with (inner#2410): `draftEstimateOf` reads the draft's params. The final
 * runs the draft's own length; text-to-video `videos` are references whose seconds it is billed on too, and
 * image-to-video reads no clip.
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

const CLIP = "https://cdn.test/reference.mp4";

describe("draftEstimateOf", () => {
  it("keeps a text-to-video draft's own length: its reference videos' seconds are counted beside it", async () => {
    const estimate = await draftEstimateOf(
      "seedance-2.5-text-to-video",
      { prompt: "a fox", draft: true, duration: 5, aspect_ratio: "16:9", videos: [CLIP] },
      clips({ [CLIP]: 10 }),
    );
    expect(estimate).toEqual({ duration: 5, aspectRatio: "16:9", videoSeconds: 10, finalModel: "seedance-2.5-draft-final" });
  });

  it("rounds a reference video's 10.2 s up to 11 s, and counts one of unknown length as the most the final takes", async () => {
    const params = { prompt: "a fox", draft: true, duration: 5, aspect_ratio: "16:9", videos: [CLIP] };
    expect((await draftEstimateOf("seedance-2.5-text-to-video", params, clips({ [CLIP]: 10.2 }))).videoSeconds).toBe(11);
    expect((await draftEstimateOf("seedance-2.5-text-to-video", params, clips({}))).videoSeconds).toBe(30);
  });

  it("keeps an image-to-video draft's own length and reads no video", async () => {
    const estimate = await draftEstimateOf(
      "seedance-2.5-image-to-video",
      { prompt: "a fox", draft: true, duration: 8, image: "https://cdn.test/first.png" },
      clips({}),
    );
    expect(estimate).toEqual({ duration: 8, aspectRatio: null, videoSeconds: 0, finalModel: "seedance-2.5-draft-final" });
  });
  it("names the Kling 4.5 final for a Kling 4.5 draft, which reads no video and keeps its ratio (inner#2425)", async () => {
    const estimate = await draftEstimateOf("kling-v4.5-preview-text-to-video", { prompt: "a fox", draft: true, duration: 20, aspect_ratio: "21:9" }, clips({}));
    expect(estimate).toEqual({ duration: 20, aspectRatio: "21:9", videoSeconds: 0, finalModel: "kling-v4.5-preview-draft-final" });
  });
});
