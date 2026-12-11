// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * HappyWan on WaveSpeed (inner#2350): the five endpoints' bodies, which carry no Prime switch; the switch only chooses
 * the endpoint (`media/__tests__/model-switch.integration.test.ts`). Their prices are in
 * `config/__tests__/wavespeed-readme-prices.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const IMAGE = "https://cdn.example/image/cat.png";
const CLIP = "https://cdn.example/video/clip.mp4";
const SOUND = "https://cdn.example/audio/line.mp3";

describe("HappyWan bodies", () => {
  it("sends text to video its framing, length, audio switch and resolution, with Prime on or off", () => {
    for (const prime of [true, false]) {
      expect(bodyOf("happywan-text-to-video", { duration: 12, aspect_ratio: "21:9", generate_audio: false, prime })).toEqual({
        prompt: "a cat", aspect_ratio: "21:9", duration: 12, generate_audio: false, resolution: "720p",
      });
    }
  });

  it("sends image to video its first and last frame, and no aspect ratio when it follows the frame", () => {
    expect(bodyOf("happywan-image-to-video", { image: IMAGE, end_image: IMAGE })).toEqual({
      prompt: "a cat", image: IMAGE, last_image: IMAGE, duration: 5, generate_audio: true, resolution: "720p",
    });
  });

  it("sends reference to video its three reference lists and names each reference by kind and number", () => {
    const body = bodyOf("happywan-reference-to-video", { images: [IMAGE], videos: [CLIP], audios: [SOUND] }, "{{ref:images:1}} sings {{ref:audios:1}} like {{ref:videos:1}}");
    expect(body).toEqual({
      prompt: "<Image 1> sings <Audio 1> like <Video 1>",
      reference_images: [IMAGE], reference_videos: [CLIP], reference_audios: [SOUND],
      aspect_ratio: "16:9", duration: 5, generate_audio: true, resolution: "720p",
    });
  });

  it("sends motion control its driving clip and character pictures, naming each picture by number", () => {
    expect(bodyOf("happywan-motion-control", { video: CLIP, images: [IMAGE, IMAGE] }, "{{ref:images:2}} dances")).toEqual({
      prompt: "<Image 2> dances", video: CLIP, reference_images: [IMAGE, IMAGE], generate_audio: true, resolution: "720p",
    });
  });

  it("sends the talking avatar its portrait, voice and resolution", () => {
    expect(bodyOf("happywan-talking-avatar", { image: IMAGE, audio: SOUND, resolution: "480p" })).toEqual({
      prompt: "a cat", image: IMAGE, audio: SOUND, resolution: "480p",
    });
  });
});
