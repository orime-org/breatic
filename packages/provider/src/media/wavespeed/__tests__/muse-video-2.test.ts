// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Meta Muse Video 2 on WaveSpeed (inner#2438): the three endpoints' bodies. Their prices are in
 * `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";
const VOICE = "https://cdn.example/audio/voice.mp3";

describe("Muse Video 2 bodies", () => {
  it("sends text to video its framing and length", () => {
    expect(bodyOf("muse-video-2-text-to-video", { aspect_ratio: "21:9", duration: 30 })).toEqual({ prompt: "a cat", aspect_ratio: "21:9", duration: 30 });
  });

  it("sends image to video its first frame, and no aspect ratio while it follows the frame", () => {
    expect(bodyOf("muse-video-2-image-to-video", { image: IMAGE })).toEqual({ prompt: "a cat", image: IMAGE, duration: 5 });
  });

  it("sends image to video a ratio the user picked", () => {
    expect(bodyOf("muse-video-2-image-to-video", { image: IMAGE, aspect_ratio: "9:16" })).toMatchObject({ aspect_ratio: "9:16" });
  });

  it("sends reference to video its pictures and voices and names them as Meta's prompt does", () => {
    const body = bodyOf("muse-video-2-reference-to-video", { images: [IMAGE, IMAGE], audios: [VOICE] }, "{{ref:images:2}} sings like {{ref:audios:1}}");
    expect(body).toEqual({ prompt: "@Image2 sings like @Audio1", reference_images: [IMAGE, IMAGE], reference_audios: [VOICE], aspect_ratio: "16:9", duration: 5 });
  });
});
