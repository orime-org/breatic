// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seedance 2.6 and 2.6 Flash on WaveSpeed (inner#2428): the bodies, the same fields as Seedance 2.5 on its 2.6
 * endpoints. Their prices are in `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";
const CLIP = "https://cdn.example/video/clip.mp4";

describe.each(["seedance-2.6", "seedance-2.6-flash"])("%s bodies", (family) => {
  it("sends text to video at 720p by default, with sound", () => {
    expect(bodyOf(`${family}-text-to-video`, {})).toEqual({
      prompt: "a cat", aspect_ratio: "16:9", duration: 5, generate_audio: true, resolution: "720p",
    });
  });

  it("sends references under WaveSpeed's reference fields and names them in the prompt", () => {
    const body = bodyOf(`${family}-text-to-video`, { images: [IMAGE], videos: [CLIP], audios: [CLIP] }, "{{ref:images:1}} in {{ref:videos:1}} to {{ref:audios:1}}");
    expect(body).toMatchObject({ reference_images: [IMAGE], reference_videos: [CLIP], reference_audios: [CLIP], prompt: "@image1 in @video1 to @audio1" });
  });

  it("sends image to video its first and last frame, and no aspect ratio, which WaveSpeed takes from the frame", () => {
    const body = bodyOf(`${family}-image-to-video`, { image: IMAGE, end_image: IMAGE, resolution: "1080p" });
    expect(body).toMatchObject({ image: IMAGE, last_image: IMAGE, duration: 5, generate_audio: true, resolution: "1080p" });
    expect(body).not.toHaveProperty("aspect_ratio");
  });
});

describe("Seedance 2.6 4K", () => {
  it("sends 4k to WaveSpeed as it is spelled", () => {
    expect(bodyOf("seedance-2.6-text-to-video", { resolution: "4k" })).toMatchObject({ resolution: "4k" });
  });
});
