// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seed Audio 1.5 on WaveSpeed (inner#2082): text to audio, video to audio and video dubbing bodies. Their prices are in
 * `config/__tests__/wavespeed-readme-prices.test.ts`; the OpenRouter side is in `config/__tests__/seed-audio.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { bodyOf } from "./wavespeed-run.js";

const CLIP = "https://cdn.example/video/clip.mp4";
const VOICE = "https://cdn.example/audio/voice.mp3";

describe("Seed Audio 1.5 bodies", () => {
  it("sends text to audio its length and speed, and no voice while the prompt describes it", () => {
    expect(bodyOf("seed-audio-1.5", {})).toEqual({ prompt: "a cat", duration: 30, speed: 1 });
    expect(bodyOf("seed-audio-1.5", { duration: 12, speed: 1.5 })).toEqual({ prompt: "a cat", duration: 12, speed: 1.5 });
  });

  it("sends video to audio its video and voice samples, each sample named the way the prompt points at it", () => {
    expect(bodyOf("seed-audio-1.5-video-to-audio", { video: CLIP, audios: [VOICE] }, "{{ref:audios:1}} says \"hello\"")).toEqual({
      prompt: "@Audio 1 says \"hello\"", video: CLIP, audios: [VOICE],
    });
    expect(bodyOf("seed-audio-1.5-video-to-audio", { video: CLIP })).toEqual({ prompt: "a cat", video: CLIP });
  });

  it("asks dubbing for the dubbed video and no subtitles, in the language and glossary chosen", () => {
    const glossaries = [{ source: "Breatic", target: "Breatic Studio" }];
    expect(bodyOf("seed-audio-1.5-video-dubbing", { video: CLIP, language: "ja", glossaries }, "")).toEqual({
      video: CLIP, language: "ja", glossaries, enable_video_output: true, enable_subtitles: false,
    });
    expect(bodyOf("seed-audio-1.5-video-dubbing", { video: CLIP }, "")).toEqual({
      video: CLIP, language: "en", enable_video_output: true, enable_subtitles: false,
    });
  });
});
