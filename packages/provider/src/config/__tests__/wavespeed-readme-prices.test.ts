// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every WaveSpeed binding of the shipped configuration carries its pricing contract,
 * and that contract prices the examples WaveSpeed's own readme gives for the
 * endpoint. `usd` is the readme's figure before `discount_rate`; the test
 * applies the discount from the binding, so a wrong rate fails here too.
 *
 * Two endpoints are priced from the formula, not the readme, because the two
 * disagree and the formula is what the contract API publishes:
 * `bytedance/avatar-omni-human-1.5` (readme $0.25/s, formula base_price
 * 160000/s) and `sonilo/video-to-music` (readme bills 5s as 5s, formula bills
 * at least 10s). A smoke run's actual charge settles which one is right.
 * Bria FIBO video removal's whole-second rounding likewise follows its
 * official model formula; the descriptive readme states only a per-second rate.
 */
import { describe, expect, it } from "vitest";
import { priceUsd } from "../../pricing/evaluate.js";
import { parseProviderConfig } from "../schema.js";
import { shipped } from "./shipped.js";

/** Clip lengths in seconds by upstream field. */
type ClipDurations = Readonly<Record<string, readonly number[]>>;

interface PriceCase {
  readonly input: Readonly<Record<string, unknown>>;
  readonly durations?: ClipDurations;
  readonly usd: number;
}

const text = (chars: number): string => "x".repeat(chars);
const urls = (n: number): string[] => Array.from({ length: n }, (_, i) => `u${i}`);
/**
 * A Tripo H3.1 request: Standard texture with PBR on Standard geometry, with overrides.
 * @param over - The fields that differ.
 * @returns The request fields the formula reads.
 */
const tripo = (over: Record<string, unknown>): Record<string, unknown> => ({
  texture: true,
  pbr: true,
  texture_quality: "standard",
  geometry_quality: "standard",
  smart_low_poly: false,
  generate_parts: false,
  ...over,
});

const CASES: Readonly<Record<string, readonly PriceCase[]>> = {
  // inner#1306 execution design §10.1: the charges measured on WaveSpeed.
  "wavespeed-ai/sam3-video-rle": [
    { input: { video: "v", prompt: "flower", apply_mask: false }, durations: { video: [5.055] }, usd: 0.06 },
    { input: { video: "v" }, durations: { video: [1] }, usd: 0.03 },
    { input: { video: "v" }, durations: { video: [1.001] }, usd: 0.03 },
    { input: { video: "v" }, durations: { video: [5] }, usd: 0.05 },
    { input: { video: "v" }, durations: { video: [5.000001] }, usd: 0.06 },
  ],
  // Seed Audio 1.5 (inner#2082): text to audio on the length chosen, rounded up, at least 10 s; video to audio and
  // dubbing on the input video's seconds, rounded up, at most 360 billed.
  "bytedance/seed-audio-1.5/text-to-audio": [
    { input: { duration: 1 }, usd: 0.06 },
    { input: { duration: 10 }, usd: 0.06 },
    { input: { duration: 30 }, usd: 0.18 },
    { input: { duration: 59.5 }, usd: 0.36 },
    { input: { duration: 360 }, usd: 2.16 },
  ],
  "bytedance/seed-audio-1.5/video-to-audio": [
    { input: { video: "v" }, durations: { video: [10] }, usd: 0.36 },
    { input: { video: "v" }, durations: { video: [29.4] }, usd: 1.08 },
    { input: { video: "v" }, durations: { video: [60] }, usd: 2.16 },
    { input: { video: "v" }, durations: { video: [400] }, usd: 12.96 },
  ],
  "bytedance/seed-audio-1.5/video-dubbing": [
    { input: { video: "v", language: "ja" }, durations: { video: [10] }, usd: 0.24 },
    { input: { video: "v", language: "ja" }, durations: { video: [29.4] }, usd: 0.72 },
    { input: { video: "v", language: "ja" }, durations: { video: [60] }, usd: 1.44 },
    { input: { video: "v", language: "ja" }, durations: { video: [400] }, usd: 8.64 },
  ],
  "alibaba/happyhorse-1.1/reference-to-video": [
    { input: { resolution: "720p", duration: 5 }, usd: 0.7 },
    { input: { resolution: "1080p", duration: 5 }, usd: 0.945 },
  ],
  "alibaba/wan-3.0/image-to-video": [
    { input: { resolution: "480p", duration: 2 }, usd: 0.1 },
    { input: { resolution: "720p", duration: 5 }, usd: 0.5 },
  ],
  "alibaba/wan-3.0/reference-to-video": [
    { input: { resolution: "720p", duration: 5, reference_videos: [] }, usd: 0.5 },
    { input: { resolution: "720p", duration: 5, reference_videos: urls(1) }, durations: { reference_videos: [5] }, usd: 1.0 },
  ],
  "alibaba/wan-3.0/text-to-video": [{ input: { resolution: "1080p", duration: 10 }, usd: 2.0 }],
  // inner#2350: HappyWan at its page's table, $0.10 a second at 720p, Prime $0.14; the Prime switch prices both.
  "alibaba/happywan/text-to-video": [
    { input: { resolution: "720p", duration: 5 }, usd: 0.5 },
    { input: { resolution: "1080p", duration: 10, prime: true }, usd: 2.8 },
    { input: { resolution: "480p", duration: 5, prime: false }, usd: 0.25 },
  ],
  "alibaba/happywan/image-to-video": [
    { input: { resolution: "720p", duration: 5 }, usd: 0.5 },
    { input: { resolution: "720p", duration: 5, prime: true }, usd: 0.7 },
  ],
  // Prime reference is $0.15 a second of output and 60% of that a second of reference clip.
  "alibaba/happywan/reference-to-video": [
    { input: { resolution: "720p", duration: 5, reference_videos: [] }, usd: 0.5 },
    { input: { resolution: "720p", duration: 5, reference_videos: urls(1) }, durations: { reference_videos: [5] }, usd: 1.0 },
    { input: { resolution: "720p", duration: 5, reference_videos: urls(1), prime: true }, durations: { reference_videos: [5] }, usd: 1.2 },
  ],
  // Motion control bills the driving clip's seconds, at least 2: twice the rate, Prime 1.6 times its own.
  "alibaba/happywan/motion-control": [
    { input: { resolution: "720p", video: "v" }, durations: { video: [5] }, usd: 1.0 },
    { input: { resolution: "720p", video: "v", prime: true }, durations: { video: [5] }, usd: 1.12 },
    { input: { resolution: "480p", video: "v" }, durations: { video: [1] }, usd: 0.2 },
  ],
  "alibaba/happywan/talking-avatar": [
    { input: { resolution: "720p", audio: "a" }, durations: { audio: [10] }, usd: 1.0 },
    { input: { resolution: "720p", audio: "a", prime: true }, durations: { audio: [10] }, usd: 1.4 },
    { input: { resolution: "480p", audio: "a" }, durations: { audio: [10] }, usd: 0.5 },
  ],
  "alibaba/wan-3.0/video-edit": [
    { input: { resolution: "480p", video: "v" }, durations: { video: [1] }, usd: 0.15 },
    { input: { resolution: "720p", video: "v" }, durations: { video: [5] }, usd: 1.0 },
  ],
  "black-forest-labs/flux-3/start-end-to-video": [
    { input: { resolution: "720p", duration: 5 }, usd: 0.85 },
    { input: { resolution: "1080p", duration: 5 }, usd: 1.45 },
  ],
  "bria/eraser": [{ input: {}, usd: 0.04 }],
  "bria/fibo-edit/genfill": [{ input: {}, usd: 0.04 }],
  "bria/fibo/video-background-remover": [
    { input: { video: "v", background_color: "Transparent", output_container_and_codec: "webm_vp9", preserve_audio: true }, durations: { video: [5.055] }, usd: 0.3 },
    // Billing caps at 60 s: 120 s and 600 s cost what 60 s does.
    { input: { video: "v" }, durations: { video: [60] }, usd: 3 },
    { input: { video: "v" }, durations: { video: [120] }, usd: 3 },
  ],
  // inner#1306 execution design §10.1, §10.4, §10.5: the measured charges of the masked eraser and VACE.
  "bria/video-eraser/mask": [
    { input: { video: "v", mask_video: "m", copy_audio: false }, durations: { video: [1.001] }, usd: 0.1 },
    { input: { video: "v", mask_video: "m", copy_audio: false }, durations: { video: [2.5025] }, usd: 0.15 },
    { input: { video: "v", mask_video: "m", copy_audio: false }, durations: { video: [3.003] }, usd: 0.2 },
    { input: { video: "v", mask_video: "m", copy_audio: false }, durations: { video: [4.972] }, usd: 0.25 },
    { input: { video: "v", mask_video: "m", copy_audio: false }, durations: { video: [5.005] }, usd: 0.25 },
    { input: { video: "v", mask_video: "m", copy_audio: false }, durations: { video: [7] }, usd: 0.25 },
  ],
  "wavespeed-ai/wan-2.1-14b-vace": [
    { input: { prompt: "p", duration: 5, size: "832*480" }, usd: 0.3 },
    { input: { prompt: "p", duration: 10, size: "832*480" }, usd: 0.45 },
    { input: { prompt: "p", duration: 5, size: "480*832" }, usd: 0.3 },
    { input: { prompt: "p", duration: 10, size: "480*832" }, usd: 0.45 },
  ],
  "bria/remove-background": [{ input: {}, usd: 0.018 }],
  "bytedance/avatar-omni-human-1.5": [{ input: { audio: "a" }, durations: { audio: [10] }, usd: 1.6 }],
  "bytedance/dreamactor-v2": [{ input: { video: "v" }, durations: { video: [10] }, usd: 0.5 }],
  "bytedance/seedance-2.5/text-to-video": [
    { input: { resolution: "480p", duration: 5, reference_videos: [] }, usd: 0.9 },
    { input: { resolution: "480p", reference_videos: urls(1) }, durations: { reference_videos: [5] }, usd: 1.1 },
  ],
  "bytedance/seedance-2.5/image-to-video": [
    { input: { resolution: "480p", duration: 5 }, usd: 0.9 },
    { input: { resolution: "720p", duration: 5 }, usd: 1.8 },
    { input: { resolution: "1080p", duration: 5 }, usd: 4.5 },
    { input: { resolution: "4k", duration: 5 }, usd: 9 },
    { input: { resolution: "720p", duration: 30 }, usd: 10.8 },
  ],
  // inner#2037: Seedance 2.0 Fast's and Seedance 2.5 Flash motion control's list prices, from WaveSpeed's /model/price
  // for the same runs, with clips uploaded to WaveSpeed (2026-11-30 and 2026-12-01). A reference clip counts at least
  // 2 seconds and the clips' total rounds up to a whole second: a 7.29 s clip bills 8, three 1 s clips bill 6.
  "bytedance/seedance-2.0-fast/text-to-video": [
    ...([
      ["480p", 5, 0.5],
      ["720p", 5, 1],
      ["720p", 10, 2],
      ["1080p", 5, 2.5],
      ["4k", 5, 5],
    ] as const).map(([resolution, duration, usd]) => ({ input: { resolution, duration, reference_videos: [] }, usd })),
    ...([
      ["480p", 5, [5], 0.65],
      ["480p", 4, [5], 0.585],
      ["480p", 6, [5], 0.715],
      ["480p", 7, [5], 0.78],
      ["480p", 8, [5], 0.91],
      ["480p", 9, [5], 0.975],
      ["480p", 10, [5], 1.105],
      ["480p", 15, [5], 1.625],
      ["480p", 4, [10], 0.91],
      ["480p", 5, [10], 0.975],
      ["480p", 10, [10], 1.3],
      ["480p", 13, [10], 1.495],
      ["480p", 15, [10], 1.625],
      ["480p", 5, [5, 5], 0.975],
      ["480p", 5, [5, 10], 1.3],
      ["720p", 5, [5], 1.3],
      ["720p", 7, [5], 1.56],
      ["1080p", 5, [5], 3.25],
      ["4k", 5, [5], 6.5],
      ["480p", 10, [7.291667], 1.17],
      ["480p", 4, [1, 1, 1], 0.65],
      ["480p", 4, [1], 0.455],
    ] as const).map(([resolution, duration, clips, usd]) => ({
      input: { resolution, duration, reference_videos: urls(clips.length) },
      durations: { reference_videos: clips },
      usd,
    })),
    // Reference images and audio cost nothing.
    { input: { resolution: "480p", duration: 5, reference_images: urls(1), reference_audios: urls(1) }, durations: { reference_audios: [5] }, usd: 0.5 },
  ],
  "bytedance/seedance-2.0-fast/image-to-video": [{ input: { resolution: "480p", duration: 4 }, usd: 0.4 }],
  // inner#2037: Seedance 2.5 Flash's list prices, from WaveSpeed's pages for both endpoints: output only $0.12 a second
  // at 480p, $0.075 a second of reference input plus output with reference videos, 720p, 1080p and 4k at 2, 5 and 10
  // times. A reference clip counts at least 2 seconds, the clips' total rounds up to a whole second and stops at 30, and
  // the billed input is never less than two thirds of the output, rounded up.
  "bytedance/seedance-2.5-flash/text-to-video": [
    ...([
      ["480p", 5, 0.6],
      ["720p", 5, 1.2],
      ["1080p", 5, 3],
      ["4k", 5, 6],
      ["480p", 10, 1.2],
      ["720p", 10, 2.4],
      ["480p", 30, 3.6],
      ["4k", 30, 36],
    ] as const).map(([resolution, duration, usd]) => ({ input: { resolution, duration, reference_videos: [] }, usd })),
    ...([
      ["480p", 5, [5], 0.75],
      ["480p", 5, [10], 1.125],
      ["720p", 5, [5], 1.5],
      ["720p", 5, [10], 2.25],
      ["1080p", 5, [5], 3.75],
      ["1080p", 5, [10], 5.625],
      ["4k", 5, [5], 7.5],
      ["4k", 5, [10], 11.25],
      ["480p", 5, [1], 0.675],
      ["480p", 5, [7.2], 0.975],
      ["480p", 5, [20, 20], 2.625],
    ] as const).map(([resolution, duration, clips, usd]) => ({
      input: { resolution, duration, reference_videos: urls(clips.length) },
      durations: { reference_videos: clips },
      usd,
    })),
    // Reference images and audio cost nothing.
    { input: { resolution: "480p", duration: 5, reference_images: urls(1), reference_audios: urls(1) }, durations: { reference_audios: [5] }, usd: 0.6 },
  ],
  "bytedance/seedance-2.5-flash/image-to-video": ([
    ["480p", 5, 0.6],
    ["720p", 5, 1.2],
    ["1080p", 5, 3],
    ["4k", 5, 6],
    ["480p", 10, 1.2],
    ["720p", 30, 7.2],
  ] as const).map(([resolution, duration, usd]) => ({ input: { resolution, duration }, usd })),
  // A driving video under 4 seconds bills 4 and one over 30 bills 30.
  "bytedance/seedance-2.5-flash/motion-control": [
    { input: { resolution: "720p", video: "v" }, durations: { video: [5] }, usd: 1.5 },
    { input: { resolution: "480p", video: "v" }, durations: { video: [10] }, usd: 1.5 },
    { input: { resolution: "1080p", video: "v" }, durations: { video: [5] }, usd: 3.75 },
    { input: { resolution: "720p", video: "v" }, durations: { video: [2] }, usd: 1.2 },
    { input: { resolution: "720p", video: "v" }, durations: { video: [45] }, usd: 9 },
  ],
  "bytedance/seedance-2.5/talking-avatar": [
    { input: { resolution: "480p", audio: "a" }, durations: { audio: [10] }, usd: 2.2 },
    { input: { resolution: "720p", audio: "a" }, durations: { audio: [10] }, usd: 4.4 },
    { input: { resolution: "720p", audio: "a" }, durations: { audio: [2] }, usd: 1.76 },
    { input: { resolution: "720p", audio: "a" }, durations: { audio: [200] }, usd: 52.8 },
  ],
  "bytedance/seedream-v4.5/edit": [{ input: { images: ["i"] }, usd: 0.04 }],
  "bytedance/seedream-v5.5": [
    { input: { resolution: "1k" }, usd: 0.02 },
    { input: { resolution: "1.5k" }, usd: 0.02 },
    { input: { resolution: "2k" }, usd: 0.035 },
  ],
  "bytedance/seedream-v5.5/edit": [
    { input: { resolution: "1k", images: urls(1) }, usd: 0.028 },
    { input: { resolution: "1k", images: urls(2) }, usd: 0.036 },
    { input: { resolution: "1k", images: urls(10) }, usd: 0.1 },
    { input: { resolution: "2k", images: urls(1) }, usd: 0.043 },
    { input: { resolution: "2k", images: urls(10) }, usd: 0.115 },
  ],
  "bytedance/seedance-2.5/video-extend": [{ input: { resolution: "480p", video: "v" }, durations: { video: [5] }, usd: 1.1 }],
  "clarity-ai/pro-upscaler": [
    { input: { target_megapixels: 4 }, usd: 0.12 },
    { input: { target_megapixels: 16 }, usd: 0.48 },
    { input: { target_megapixels: 64 }, usd: 1.92 },
  ],
  "elevenlabs/eleven-v3": [{ input: { text: text(1000) }, usd: 0.2 }],
  "elevenlabs/voice-changer": [{ input: { audio: "a" }, durations: { audio: [30] }, usd: 0.12 }],
  // $0.05 per 1,000 characters, $0.05 at least (wavespeed.ai/models/google/gemini-3.8-flash/text-to-speech).
  "google/gemini-3.8-flash/text-to-speech": [
    { input: { text: text(50) }, usd: 0.05 },
    { input: { text: text(1000) }, usd: 0.05 },
    { input: { text: text(3000) }, usd: 0.15 },
  ],
  "google/gemini-omni-1.1-flash/image-to-video": [{ input: { resolution: "720p", duration: 5 }, usd: 0.5 }],
  "google/gemini-omni-1.1-flash/reference-to-video": [{ input: { resolution: "720p", duration: 8 }, usd: 0.8 }],
  "google/gemini-omni-1.1-flash/text-to-video": [{ input: { resolution: "4k", duration: 10 }, usd: 3.0 }],
  "google/lyria-3-pro/music": [{ input: {}, usd: 0.08 }],
  "google/nano-banana-2/text-to-image": [
    { input: { resolution: "0.5k", enable_web_search: false, enable_image_search: false }, usd: 0.045 },
    { input: { resolution: "2k", enable_web_search: true, enable_image_search: false }, usd: 0.119 },
  ],
  // inner#1304: the relight and quick edit tools' catalog entries share this endpoint.
  "google/nano-banana-2/edit": [
    { input: { resolution: "0.5k" }, usd: 0.045 },
    { input: { resolution: "1k" }, usd: 0.07 },
    { input: { resolution: "2k" }, usd: 0.105 },
    { input: { resolution: "4k" }, usd: 0.14 },
  ],
  "google/nano-banana-3/text-to-image": [
    { input: { resolution: "1k", enable_web_search: false, enable_image_search: false }, usd: 0.05 },
    { input: { resolution: "2k", enable_web_search: true, enable_image_search: false }, usd: 0.084 },
    { input: { resolution: "4k", enable_web_search: false, enable_image_search: true }, usd: 0.154 },
    { input: { resolution: "8k", enable_web_search: true, enable_image_search: true }, usd: 0.428 },
  ],
  "google/nano-banana-3/edit": [
    { input: { resolution: "1k", images: urls(1) }, usd: 0.055 },
    { input: { resolution: "1k", images: urls(4) }, usd: 0.07 },
    { input: { resolution: "2k", images: urls(1) }, usd: 0.075 },
    { input: { resolution: "4k", images: urls(1), enable_web_search: true }, usd: 0.159 },
    { input: { resolution: "8k", images: urls(1) }, usd: 0.405 },
  ],
  "google/nano-banana-pro/edit-ultra": [
    { input: { resolution: "4k" }, usd: 0.15 },
    { input: { resolution: "8k" }, usd: 0.18 },
  ],
  "inworld/realtime-tts-2": [{ input: { text: text(1000) }, usd: 0.05 }],
  // inner#2037: Kling 4.0's list prices, from WaveSpeed's /model/price for the same runs, with clips uploaded to
  // WaveSpeed (2026-11-30 and 2026-12-01). Reference video seconds round up to a whole second: 7.42 s and 7.29 s bill 8.
  // inner#2082: Kling 4.0 Flash, 720p only, per output second; any reference video moves it to the higher rate.
  "kwaivgi/kling-v4.0-flash/text-to-video": [
    { input: { duration: 5 }, usd: 0.47 },
    { input: { duration: 3 }, usd: 0.282 },
  ],
  "kwaivgi/kling-v4.0-flash/image-to-video": [{ input: { duration: 5 }, usd: 0.47 }],
  "kwaivgi/kling-v4.0-flash/reference-to-video": [
    { input: { duration: 3 }, usd: 0.282 },
    { input: { duration: 5, videos: [] }, usd: 0.47 },
    { input: { duration: 20, images: urls(2) }, usd: 1.88 },
    { input: { duration: 3, videos: urls(1) }, usd: 0.378 },
    { input: { duration: 5, videos: urls(1) }, usd: 0.63 },
    { input: { duration: 20, videos: urls(5) }, usd: 2.52 },
  ],
  "kwaivgi/kling-v4.0/text-to-video": [
    { input: { resolution: "720p", duration: 5 }, usd: 0.785 },
    { input: { resolution: "720p", duration: 10 }, usd: 1.57 },
    { input: { resolution: "720p", duration: 3 }, usd: 0.471 },
    { input: { resolution: "1080p", duration: 5 }, usd: 1.175 },
    { input: { resolution: "4k", duration: 5 }, usd: 2.745 },
    { input: { resolution: "1080p", duration: 5, dynamic_range: "hdr" }, usd: 1.41 },
    { input: { resolution: "4k", duration: 5, dynamic_range: "hdr" }, usd: 3.135 },
  ],
  "kwaivgi/kling-v4.0/image-to-video": [{ input: { resolution: "1080p", duration: 5, dynamic_range: "hdr" }, usd: 1.41 }],
  "kwaivgi/kling-v4.0/reference-to-video": [
    { input: { resolution: "720p", duration: 5, videos: [] }, usd: 0.785 },
    ...([
      ["720p", "sdr", 5, [5], 0.94],
      ["720p", "sdr", 5, [10], 1.41],
      ["720p", "sdr", 10, [5], 1.88],
      ["720p", "sdr", 5, [5, 5], 1.41],
      ["720p", "sdr", 5, [5, 5, 5], 1.88],
      ["720p", "sdr", 5, [5, 10], 1.88],
      ["720p", "sdr", 3, [10], 1.222],
      ["720p", "sdr", 3, [5], 0.752],
      ["720p", "sdr", 4, [5], 0.846],
      ["720p", "sdr", 12, [10], 2.256],
      ["1080p", "sdr", 5, [5], 1.41],
      ["4k", "sdr", 5, [5], 3.29],
      ["1080p", "hdr", 5, [5], 1.645],
      ["1080p", "hdr", 7, [10], 2.726],
      ["720p", "sdr", 5, [7.416667], 1.222],
      ["720p", "sdr", 5, [7.291667], 1.222],
      ["720p", "sdr", 5, [1], 0.94],
    ] as const).map(([resolution, dynamic_range, duration, clips, usd]) => ({
      input: { resolution, dynamic_range, duration, videos: urls(clips.length) },
      durations: { videos: clips },
      usd,
    })),
  ],
  "meta/muse-image/edit": [{ input: {}, usd: 0.011 }],
  "minimax/h3/image-to-video": [
    { input: { resolution: "768p", duration: 5 }, usd: 0.5 },
    { input: { resolution: "2k", duration: 10 }, usd: 1.4 },
  ],
  "minimax/h3/reference-to-video": [
    {
      input: { resolution: "768p", duration: 5, reference_videos: urls(1), reference_images: [] },
      durations: { reference_videos: [5] },
      usd: 1.0,
    },
    {
      input: { resolution: "2k", duration: 5, reference_videos: urls(1), reference_images: [] },
      durations: { reference_videos: [5] },
      usd: 1.4,
    },
  ],
  "minimax/h3/text-to-video": [{ input: { resolution: "2k", duration: 15 }, usd: 2.1 }],
  "minimax/music-cover": [{ input: {}, usd: 0.15 }],
  "minimax/speech-2.8-hd": [{ input: { text: text(1000) }, usd: 0.1 }],
  "minimax/voice-clone": [{ input: {}, usd: 1.6 }],
  "mirelo-ai/sfx-1.6/text-to-audio": [{ input: { duration: 30, num_samples: 1 }, usd: 0.6 }],
  "mureka-ai/mureka-v9.5/generate-bgm": [{ input: {}, usd: 0.225 }],
  "mureka-ai/mureka-v9.5/generate-song": [{ input: {}, usd: 0.225 }],
  "openai/gpt-image-2.6-sunburst/edit": [
    { input: { quality: "medium", resolution: "1k", images: urls(1) }, usd: 0.065 },
    { input: { quality: "high", resolution: "2k", images: urls(3) }, usd: 0.165 },
    { input: { quality: "max", resolution: "4k", images: urls(1) }, usd: 0.865 },
  ],
  "openai/gpt-image-2.6-sunburst/text-to-image": [
    { input: { quality: "medium", resolution: "1k" }, usd: 0.05 },
    { input: { quality: "max", resolution: "4k" }, usd: 0.85 },
    { input: { quality: "low", resolution: "2k" }, usd: 0.06 },
  ],
  "openai/gpt-image-2.6-flare/edit": [
    { input: { quality: "medium", resolution: "1k", images: urls(1) }, usd: 0.065 },
    { input: { quality: "high", resolution: "2k", images: urls(3) }, usd: 0.165 },
    { input: { quality: "max", resolution: "4k", images: urls(1) }, usd: 0.865 },
  ],
  "openai/gpt-image-2.6-flare/text-to-image": [
    { input: { quality: "medium", resolution: "1k" }, usd: 0.05 },
    { input: { quality: "max", resolution: "4k" }, usd: 0.85 },
    { input: { quality: "low", resolution: "2k" }, usd: 0.06 },
  ],
  "wavespeed-ai/krea-v2-large/text-to-image": [
    { input: {}, usd: 0.06 },
    { input: { reference: urls(3) }, usd: 0.065 },
  ],
  "ideogram-ai/ideogram-v3-quality": [{ input: {}, usd: 0.09 }],
  "sonilo/v1/text-to-sfx": [{ input: { duration: 60 }, usd: 0.12 }],
  "sonilo/video-to-music": [
    { input: { video: "v" }, durations: { video: [60] }, usd: 0.54 },
    { input: { video: "v" }, durations: { video: [5] }, usd: 0.09 },
  ],
  "sourceful/riverflow-2.0-pro/text-to-image": [
    { input: { resolution: "1k" }, usd: 0.15 },
    { input: { resolution: "4k" }, usd: 0.33 },
  ],
  "sync/lipsync-3": [{ input: { video: "v" }, durations: { video: [10] }, usd: 1.35 }],
  // inner#2047 design §13.3: the nine more lip-sync models, each priced as its WaveSpeed page states (read 2026-12-02).
  // Each run carries both clips; where the page bills the audio alone, the video is given another length so the price
  // shows which clip it reads. "(derived)" marks a figure the page gives no row for, worked from its stated rule.
  // wavespeed.ai/models/sync/lipsync-2-pro: "One billable second costs $0.105", "rounded up to the next whole second",
  // "`cut_off` (default): billable duration is the shorter of the video and processed audio", "Input audio is trimmed
  // to a maximum of 300 seconds"; cut_off rows "5 s | $0.525", "10 s | $1.05", "60 s | $6.30", "300 s | $31.50",
  // "600 s (audio and video) | $31.50".
  "sync/lipsync-2-pro": [
    { input: { audio: "a", video: "v" }, durations: { audio: [5], video: [5] }, usd: 0.525 },
    { input: { audio: "a", video: "v" }, durations: { audio: [10], video: [10] }, usd: 1.05 },
    { input: { audio: "a", video: "v" }, durations: { audio: [60], video: [60] }, usd: 6.3 },
    { input: { audio: "a", video: "v" }, durations: { audio: [300], video: [300] }, usd: 31.5 },
    { input: { audio: "a", video: "v" }, durations: { audio: [600], video: [600] }, usd: 31.5 },
    // (derived) the shorter clip is billed, whichever it is, rounded up.
    { input: { audio: "a", video: "v" }, durations: { audio: [10], video: [60] }, usd: 1.05 },
    { input: { audio: "a", video: "v" }, durations: { audio: [60], video: [9.2] }, usd: 1.05 },
  ],
  // wavespeed.ai/models/sync/lipsync-2: "billed per second, at a base rate of $0.05/s", "rounded up to the next whole
  // second", "`cut_off` (default): billable duration is the shorter of the video and the audio"; rows for 5, 10, 60 and
  // 120 billable seconds "$0.25", "$0.50", "$3.00", "$6.00".
  "sync/lipsync-2": [
    { input: { audio: "a", video: "v" }, durations: { audio: [5], video: [5] }, usd: 0.25 },
    { input: { audio: "a", video: "v" }, durations: { audio: [10], video: [10] }, usd: 0.5 },
    { input: { audio: "a", video: "v" }, durations: { audio: [60], video: [60] }, usd: 3 },
    { input: { audio: "a", video: "v" }, durations: { audio: [120], video: [120] }, usd: 6 },
    // (derived) the shorter clip is billed, whichever it is, rounded up.
    { input: { audio: "a", video: "v" }, durations: { audio: [30], video: [10] }, usd: 0.5 },
    { input: { audio: "a", video: "v" }, durations: { audio: [9.2], video: [30] }, usd: 0.5 },
  ],
  // wavespeed.ai/models/bytedance/latentsync: "Billed per 5 seconds of audio at $0.15", "Input media duration is rounded
  // up to whole seconds", "The minimum billed duration is 3 seconds", "Maximum billable duration: 600 seconds";
  // "5 seconds" = "$0.15", "30 seconds" = "$0.90", "60 seconds" = "$1.80".
  "bytedance/latentsync": [
    { input: { audio: "a", video: "v" }, durations: { audio: [5], video: [8] }, usd: 0.15 },
    { input: { audio: "a", video: "v" }, durations: { audio: [30], video: [8] }, usd: 0.9 },
    { input: { audio: "a", video: "v" }, durations: { audio: [60], video: [8] }, usd: 1.8 },
    // (derived) $0.03 a second: under 3 s billed as 3 s, 4.2 s rounded up to 5 s, past 600 s billed as 600 s.
    { input: { audio: "a", video: "v" }, durations: { audio: [2], video: [8] }, usd: 0.09 },
    { input: { audio: "a", video: "v" }, durations: { audio: [4.2], video: [8] }, usd: 0.15 },
    { input: { audio: "a", video: "v" }, durations: { audio: [700], video: [8] }, usd: 18 },
  ],
  // wavespeed.ai/models/veed/lipsync: "charged per second", "Audio duration is rounded up to whole seconds", "The minimum
  // billed duration is 3 seconds", "The maximum billed duration is 600 seconds"; "3 seconds or less (minimum charge) |
  // $0.09", "5 seconds | $0.15", "60 seconds | $1.80", "5 minutes (300 seconds) | $9.00", "10 minutes (600 seconds,
  // maximum) | $18.00".
  "veed/lipsync": [
    { input: { audio: "a", video: "v" }, durations: { audio: [2], video: [8] }, usd: 0.09 },
    { input: { audio: "a", video: "v" }, durations: { audio: [5], video: [8] }, usd: 0.15 },
    { input: { audio: "a", video: "v" }, durations: { audio: [60], video: [8] }, usd: 1.8 },
    { input: { audio: "a", video: "v" }, durations: { audio: [300], video: [8] }, usd: 9 },
    { input: { audio: "a", video: "v" }, durations: { audio: [600], video: [8] }, usd: 18 },
    // (derived) 4.2 s rounded up to 5 s; past 600 s billed as 600 s.
    { input: { audio: "a", video: "v" }, durations: { audio: [4.2], video: [8] }, usd: 0.15 },
    { input: { audio: "a", video: "v" }, durations: { audio: [700], video: [8] }, usd: 18 },
  ],
  // wavespeed.ai/models/veed/lipsync-v2: "Pricing depends on the duration of the uploaded audio, rounded up to the next
  // full second", "Audio longer than 600 seconds is billed as 600 seconds"; "1 second | $0.075", "5 seconds | $0.375",
  // "60 seconds | $4.50", "600 seconds (maximum billed) | $45.00". The page states no minimum.
  "veed/lipsync-v2": [
    { input: { audio: "a", video: "v" }, durations: { audio: [1], video: [8] }, usd: 0.075 },
    { input: { audio: "a", video: "v" }, durations: { audio: [5], video: [8] }, usd: 0.375 },
    { input: { audio: "a", video: "v" }, durations: { audio: [60], video: [8] }, usd: 4.5 },
    { input: { audio: "a", video: "v" }, durations: { audio: [600], video: [8] }, usd: 45 },
    // (derived) 0.4 s rounded up to 1 s; 700 s billed as 600 s.
    { input: { audio: "a", video: "v" }, durations: { audio: [0.4], video: [8] }, usd: 0.075 },
    { input: { audio: "a", video: "v" }, durations: { audio: [700], video: [8] }, usd: 45 },
  ],
  // wavespeed.ai/models/pixverse/lipsync: "The audio duration is rounded up to whole seconds", "The minimum billed
  // duration is 3 seconds", "The maximum billed duration is 600 seconds"; "Minimum charge (audio of 3 seconds or less) |
  // $0.12", "5 seconds | $0.20", "60 seconds | $2.40", "Maximum charge (audio of 600 seconds / 10 minutes or more) |
  // $24.00".
  "pixverse/lipsync": [
    { input: { audio: "a", video: "v" }, durations: { audio: [2], video: [8] }, usd: 0.12 },
    { input: { audio: "a", video: "v" }, durations: { audio: [5], video: [8] }, usd: 0.2 },
    { input: { audio: "a", video: "v" }, durations: { audio: [60], video: [8] }, usd: 2.4 },
    { input: { audio: "a", video: "v" }, durations: { audio: [600], video: [8] }, usd: 24 },
    { input: { audio: "a", video: "v" }, durations: { audio: [700], video: [8] }, usd: 24 },
    // (derived) 4.2 s rounded up to 5 s.
    { input: { audio: "a", video: "v" }, durations: { audio: [4.2], video: [8] }, usd: 0.2 },
  ],
  // wavespeed.ai/models/kwaivgi/kling-lipsync/audio-to-video: "Billing is based on the audio duration", "rounded up to
  // whole seconds", "with a 3-second minimum and a cap at 600 seconds"; rows "1 s | 3 s (minimum) | $0.09", "4 s | 4 s |
  // $0.12", "10 s | 10 s | $0.30", "600 s | 600 s | $18.00", "900 s | 600 s (capped) | $18.00".
  "kwaivgi/kling-lipsync/audio-to-video": [
    { input: { audio: "a", video: "v" }, durations: { audio: [1], video: [8] }, usd: 0.09 },
    { input: { audio: "a", video: "v" }, durations: { audio: [4], video: [8] }, usd: 0.12 },
    { input: { audio: "a", video: "v" }, durations: { audio: [10], video: [8] }, usd: 0.3 },
    { input: { audio: "a", video: "v" }, durations: { audio: [600], video: [8] }, usd: 18 },
    { input: { audio: "a", video: "v" }, durations: { audio: [900], video: [8] }, usd: 18 },
    // (derived) 3.2 s rounded up to 4 s.
    { input: { audio: "a", video: "v" }, durations: { audio: [3.2], video: [8] }, usd: 0.12 },
  ],
  // wavespeed.ai/models/bytedance/lipsync/audio-to-video: "Billing is per second of audio", "rounded up to whole seconds",
  // "The minimum billed duration is 3 seconds", "The maximum billable duration is 600 seconds"; "3 s audio (minimum
  // charge; shorter audio is billed the same) | $0.09", "5 s audio | $0.15", "60 s audio | $1.80", "600 s audio (10 min,
  // maximum billable duration) | $18.00".
  "bytedance/lipsync/audio-to-video": [
    { input: { audio: "a", video: "v" }, durations: { audio: [2], video: [8] }, usd: 0.09 },
    { input: { audio: "a", video: "v" }, durations: { audio: [5], video: [8] }, usd: 0.15 },
    { input: { audio: "a", video: "v" }, durations: { audio: [60], video: [8] }, usd: 1.8 },
    { input: { audio: "a", video: "v" }, durations: { audio: [600], video: [8] }, usd: 18 },
    // (derived) 4.2 s rounded up to 5 s; past 600 s billed as 600 s.
    { input: { audio: "a", video: "v" }, durations: { audio: [4.2], video: [8] }, usd: 0.15 },
    { input: { audio: "a", video: "v" }, durations: { audio: [700], video: [8] }, usd: 18 },
  ],
  "sync/react-1": [{ input: { audio: "a" }, durations: { audio: [5] }, usd: 0.835 }],
  // inner#1305: $0.014 for every started minute, at least one, billed up to 1800 s.
  "wavespeed-ai/audio-vocal-isolator": [{ input: { audio: "a" }, durations: { audio: [60] }, usd: 0.06 }],
  "wavespeed-ai/hunyuan-video-foley": [{ input: {}, usd: 0.05 }],
  "wavespeed-ai/infinitetalk/multi": [
    {
      input: { resolution: "480p", order: "left_right", left_audio: "l", right_audio: "r" },
      durations: { left_audio: [5], right_audio: [5] },
      usd: 0.3,
    },
    {
      input: { resolution: "480p", order: "meanwhile", left_audio: "l", right_audio: "r" },
      durations: { left_audio: [5], right_audio: [5] },
      usd: 0.15,
    },
  ],
  "wavespeed-ai/infinitetalk/video-to-video": [
    { input: { resolution: "720p", audio: "a" }, durations: { audio: [10] }, usd: 0.6 },
  ],
  "wavespeed-ai/ltx-2.3/lipsync": [{ input: { resolution: "720p", audio: "a" }, durations: { audio: [5] }, usd: 0.15 }],
  "wavespeed-ai/qwen-image/edit-multiple-angles": [{ input: {}, usd: 0.025 }],
  // inner#1825: $0.005 up to 100 characters, then by the character.
  "wavespeed-ai/qwen3-tts/voice-design": [
    { input: { text: text(50) }, usd: 0.005 },
    { input: { text: text(300) }, usd: 0.015 },
  ],
  "wavespeed-ai/rife": [{ input: { video: "v" }, durations: { video: [10] }, usd: 0.1 }],
  "wavespeed-ai/seedvr2/video": [
    { input: { target_resolution: "720p", video: "v" }, durations: { video: [5] }, usd: 0.1 },
    { input: { target_resolution: "4k", video: "v" }, durations: { video: [5] }, usd: 0.3 },
  ],
  "wavespeed-ai/wan-2.2/animate-2": [{ input: { resolution: "720p", video: "v" }, durations: { video: [10] }, usd: 0.8 }],
  // inner#2082: MAGI-2 bills the selected seconds; audio and references add nothing.
  "sand-ai/magi-2/text-to-video": [
    { input: { duration: 5 }, usd: 0.4 },
    { input: { duration: 10 }, usd: 0.8 },
    { input: { duration: 30, generate_audio: false }, usd: 2.4 },
  ],
  "sand-ai/magi-2/image-to-video": [{ input: { duration: 5 }, usd: 0.4 }, { input: { duration: 30 }, usd: 2.4 }],
  "sand-ai/magi-2/reference-to-video": [
    { input: { duration: 5, images: urls(3) }, usd: 0.4 },
    { input: { duration: 10, videos: urls(2), audios: urls(1) }, durations: { videos: [10, 10], audios: [5] }, usd: 0.8 },
  ],
  "x-ai/grok-imagine-image-v2.0/text-to-image": [{ input: {}, usd: 0.08 }, { input: { resolution: "1k" }, usd: 0.06 }],
  // inner#1691: Tripo H3.1's price table, a geometry-only base plus texture by quality and add-ons.
  "tripo3d/h3.1/text-to-3d": [
    { input: tripo({ texture: false, pbr: false }), usd: 0.12 },
    { input: tripo({}), usd: 0.24 },
    { input: tripo({ texture_quality: "extreme", geometry_quality: "detailed" }), usd: 0.72 },
  ],
  "tripo3d/h3.1/image-to-3d": [
    { input: tripo({ texture: false, pbr: false }), usd: 0.24 },
    { input: tripo({ texture_quality: "detailed", smart_low_poly: true }), usd: 0.6 },
  ],
  "tripo3d/h3.1/multiview-to-3d": [
    { input: tripo({}), usd: 0.36 },
    { input: tripo({ texture: false, pbr: false, generate_parts: true }), usd: 0.48 },
  ],
};

/**
 * Every WaveSpeed binding of the shipped configuration, keyed by its endpoint.
 * @returns The bindings' pricing by `model_id`.
 */
function wavespeedEndpoints(): Map<string, { base_price: number; formula: string; discount_rate: number }> {
  const byEndpoint = new Map<string, { base_price: number; formula: string; discount_rate: number }>();
  for (const bindings of Object.values(parseProviderConfig(shipped()).models)) {
    for (const binding of bindings) {
      if (binding.upstream === "wavespeed") byEndpoint.set(binding.model_id, binding.pricing as { base_price: number; formula: string; discount_rate: number });
    }
  }
  return byEndpoint;
}

// recraft-v4-style-text-to-image is served off WaveSpeed (OFF_WAVESPEED), so its readme examples are not WaveSpeed's
// to price.
describe("WaveSpeed pricing contracts in the shipped configuration", () => {
  const endpoints = wavespeedEndpoints();

  it("covers exactly the endpoints of the finalized catalog", () => {
    expect([...endpoints.keys()].sort()).toEqual(Object.keys(CASES).sort());
  });

  for (const [endpoint, cases] of Object.entries(CASES)) {
    it(`prices ${endpoint} as its readme does`, async () => {
      const pricing = endpoints.get(endpoint);
      expect(pricing, `${endpoint} declares no pricing`).toBeDefined();
      const { base_price, formula, discount_rate } = pricing!;
      for (const c of cases) {
        const usd = await priceUsd({ basePrice: base_price, formula, discountRate: discount_rate }, c.input, c.durations ?? {});
        expect(usd).toBeCloseTo((c.usd * discount_rate) / 100, 6);
      }
    });
  }
});
