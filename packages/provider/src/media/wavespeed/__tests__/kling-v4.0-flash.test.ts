// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Kling 4.0 Flash on WaveSpeed (inner#2082): the three endpoints' bodies. Their prices are in
 * `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";
const CLIP = "https://cdn.example/video/clip.mp4";

describe("Kling 4.0 Flash bodies", () => {
  it("sends text to video its framing and length, and no resolution", () => {
    expect(bodyOf("kling-v4.0-flash-text-to-video", { duration: 3, aspect_ratio: "21:9" })).toEqual({
      prompt: "a cat", aspect_ratio: "21:9", duration: 3,
    });
  });

  it("sends image to video its first frame, and no aspect ratio when it follows the frame", () => {
    const body = bodyOf("kling-v4.0-flash-image-to-video", { image: IMAGE });
    expect(body).toEqual({ prompt: "a cat", image: IMAGE, duration: 5 });
    expect(bodyOf("kling-v4.0-flash-image-to-video", { image: IMAGE, aspect_ratio: "9:16" })).toMatchObject({ aspect_ratio: "9:16" });
  });

  it("sends reference to video its references and names them as Kling's prompt does", () => {
    const body = bodyOf("kling-v4.0-flash-reference-to-video", { images: [IMAGE], videos: [CLIP], keep_original_sound: true }, "{{ref:images:1}} dances like {{ref:videos:1}}");
    expect(body).toMatchObject({ reference_images: [IMAGE], reference_videos: [CLIP], keep_original_sound: true, aspect_ratio: "auto", duration: 5, prompt: "@Image1 dances like @Video1" });
    expect(body).not.toHaveProperty("style_images");
    expect(body).not.toHaveProperty("audios");
  });
});
