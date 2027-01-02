// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * MAGI-2 (inner#2082) and MAGI-2.5 (inner#2512) on WaveSpeed: the three endpoints' bodies. Their prices are in
 * `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";
const CLIP = "https://cdn.example/video/clip.mp4";
const SOUND = "https://cdn.example/audio/line.mp3";

describe.each([["magi-2", "Image 1 sings Audio 1 like Video 1"], ["magi-2.5", "@image_1 sings @audio_1 like @video_1"]])("%s bodies", (name, referred) => {
  it("sends text to video its framing, length and audio switch", () => {
    expect(bodyOf(`${name}-text-to-video`, { duration: 12, aspect_ratio: "4:3", generate_audio: false })).toEqual({
      prompt: "a cat", aspect_ratio: "4:3", duration: 12, generate_audio: false,
    });
  });

  it("sends image to video its first and last frame, and no aspect ratio when it follows the frame", () => {
    const body = bodyOf(`${name}-image-to-video`, { image: IMAGE, end_image: IMAGE });
    expect(body).toEqual({ prompt: "a cat", image: IMAGE, last_image: IMAGE, duration: 5, generate_audio: true });
  });

  it("sends reference to video its three reference lists and names each reference by kind and number", () => {
    const body = bodyOf(`${name}-reference-to-video`, { images: [IMAGE], videos: [CLIP], audios: [SOUND] }, "{{ref:images:1}} sings {{ref:audios:1}} like {{ref:videos:1}}");
    expect(body).toMatchObject({ reference_images: [IMAGE], reference_videos: [CLIP], reference_audios: [SOUND], aspect_ratio: "16:9", duration: 5, generate_audio: true, prompt: referred });
    expect(body).not.toHaveProperty("style_images");
  });
});
