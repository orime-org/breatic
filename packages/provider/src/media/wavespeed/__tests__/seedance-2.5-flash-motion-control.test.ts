// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seedance 2.5 Flash motion control on WaveSpeed (inner#2037), the motion mini tool's model: the character picture goes in
 * as the first reference image, and keeping the driving video's sound is WaveSpeed's generate_audio off
 * (https://wavespeed.ai/models/bytedance/seedance-2.5-flash/motion-control: "When set to false, the reference video's audio
 * track is preserved on the output instead"). Its prices are in `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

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
