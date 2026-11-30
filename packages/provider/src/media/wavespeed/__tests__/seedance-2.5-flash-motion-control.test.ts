// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seedance 2.5 Flash motion control on WaveSpeed (inner#2037), the motion mini tool's model: the character picture goes in
 * as the first reference image, and keeping the driving video's sound is WaveSpeed's generate_audio off
 * (https://wavespeed.ai/models/bytedance/seedance-2.5-flash/motion-control: "When set to false, the reference video's audio
 * track is preserved on the output instead"). The charge is checked against `/model/price` (`discounted_price`, read
 * 2026-11-30 with clips of 5 and 10 seconds uploaded to WaveSpeed).
 */

import { describe, expect, it } from "vitest";
import { bodyOf, chargeOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/knight.png";
const CLIP = "https://cdn.example/video/dance.mp4";

describe("Seedance 2.5 Flash motion control body", () => {
  it("sends the character as the first reference image and keeps the video's sound by default", () => {
    expect(bodyOf("seedance-2.5-flash-motion-control", { image: IMAGE, video: CLIP })).toEqual({
      prompt: "a cat", reference_images: [IMAGE], video: CLIP, resolution: "720p", generate_audio: false,
    });
  });

  it("asks for new sound when the user lets go of the original", () => {
    expect(bodyOf("seedance-2.5-flash-motion-control", { image: IMAGE, video: CLIP, keep_original_sound: false }).generate_audio).toBe(true);
  });
});

describe("Seedance 2.5 Flash motion control charge", () => {
  it.each([
    ["720p", [5], 1.35],
    ["480p", [10], 1.35],
    ["1080p", [5], 3.375],
    ["720p", [2], 1.08],
  ])("%s with a driving video of %j seconds costs %f", async (resolution, clip, usd) => {
    expect(await chargeOf("seedance-2.5-flash-motion-control", { image: IMAGE, video: CLIP, resolution }, { video: clip })).toBeCloseTo(usd, 6);
  });

  it("bills a driving video under 4 seconds as 4 and over 30 as 30", async () => {
    expect(await chargeOf("seedance-2.5-flash-motion-control", { image: IMAGE, video: CLIP }, { video: [2] })).toBeCloseTo(0.3 * 4 * 0.9, 6);
    expect(await chargeOf("seedance-2.5-flash-motion-control", { image: IMAGE, video: CLIP }, { video: [45] })).toBeCloseTo(0.3 * 30 * 0.9, 6);
  });
});
