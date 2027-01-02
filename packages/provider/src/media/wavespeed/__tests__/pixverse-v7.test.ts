// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * PixVerse V7 on WaveSpeed (inner#2425): the three endpoints' bodies. Their prices are in
 * `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";
const CLIP = "https://cdn.example/video/run.mp4";
const VOICE = "https://cdn.example/audio/voice.mp3";

describe("PixVerse V7 bodies", () => {
  it("sends text to video its framing, length, resolution and sound switch", () => {
    expect(bodyOf("pixverse-v7-text-to-video", { aspect_ratio: "3:2", duration: 60, resolution: "2k", generate_audio: false })).toEqual({
      prompt: "a cat", aspect_ratio: "3:2", duration: 60, resolution: "2k", generate_audio: false,
    });
  });

  it("sends image to video its picture and no framing", () => {
    expect(bodyOf("pixverse-v7-image-to-video", { image: IMAGE })).toEqual({ prompt: "a cat", image: IMAGE, duration: 5, resolution: "720p", generate_audio: true });
  });

  it("names each reference picture and cites every reference with the space PixVerse reads a name by", () => {
    const body = bodyOf(
      "pixverse-v7-reference-to-video",
      { images: [IMAGE, IMAGE], videos: [CLIP], audios: [VOICE] },
      "{{ref:images:2}} runs like {{ref:videos:1}}的运镜, to {{ref:audios:1}}",
    );
    expect(body).toEqual({
      prompt: "@image2  runs like @video1 的运镜, to @audio1 ",
      reference_images: [{ image: IMAGE, ref_name: "image1" }, { image: IMAGE, ref_name: "image2" }],
      reference_videos: [CLIP],
      reference_audios: [VOICE],
      aspect_ratio: "auto",
      duration: 5,
      resolution: "720p",
      generate_audio: true,
    });
  });
});
