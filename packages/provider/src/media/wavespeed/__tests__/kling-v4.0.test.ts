// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Kling 4.0 on WaveSpeed (inner#2037): the three endpoints' bodies. Their prices are in
 * `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";
const CLIP = "https://cdn.example/video/clip.mp4";

describe("Kling 4.0 bodies", () => {
  it("sends text to video its framing, length, resolution and dynamic range", () => {
    expect(bodyOf("kling-v4.0-text-to-video", { duration: 3, resolution: "1080p", dynamic_range: "hdr" })).toEqual({
      prompt: "a cat", aspect_ratio: "16:9", duration: 3, resolution: "1080p", dynamic_range: "hdr",
    });
  });

  it("sends image to video its first and last frame, and no aspect ratio, which its video takes from the frame (inner#2360)", () => {
    const body = bodyOf("kling-v4.0-image-to-video", { image: IMAGE, end_image: IMAGE });
    expect(body).toMatchObject({ image: IMAGE, last_image: IMAGE, duration: 5, resolution: "720p", dynamic_range: "sdr" });
    expect(body).not.toHaveProperty("aspect_ratio");
  });

  it("sends reference to video its references and names them as Kling's prompt does", () => {
    const body = bodyOf("kling-v4.0-reference-to-video", { images: [IMAGE], videos: [CLIP], keep_original_sound: true }, "{{ref:images:1}} dances like {{ref:videos:1}}");
    expect(body).toMatchObject({ reference_images: [IMAGE], reference_videos: [CLIP], keep_original_sound: true, prompt: "@Image1 dances like @Video1" });
    expect(body).not.toHaveProperty("style_images");
  });
});
