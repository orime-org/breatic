// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every WaveSpeed binding of the shipped configuration carries its pricing contract,
 * and that contract prices the examples WaveSpeed's own readme gives for the
 * endpoint. `usd` is the readme's figure before `discount_rate`; the test
 * applies the discount from the binding. Whether that discount is WaveSpeed's
 * is held by CHARGED below, from what `/model/price` charged.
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
    { input: { resolution: "1080p", duration: 5 }, usd: 0.9 },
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
    // inner#2496: Prime's 4K, $0.51 a second of output and $0.59 in HDR.
    { input: { resolution: "4k", duration: 5, prime: true }, usd: 2.55 },
    { input: { resolution: "4k", duration: 5, prime: true, dynamic_range: "hdr" }, usd: 2.95 },
  ],
  "alibaba/happywan/image-to-video": [
    { input: { resolution: "720p", duration: 5 }, usd: 0.5 },
    { input: { resolution: "720p", duration: 5, prime: true }, usd: 0.7 },
    { input: { resolution: "4k", duration: 5, prime: true }, usd: 2.55 },
    { input: { resolution: "4k", duration: 5, prime: true, dynamic_range: "hdr" }, usd: 2.95 },
  ],
  // Prime reference is $0.14 a second of output and 60% of that a second of reference clip.
  "alibaba/happywan/reference-to-video": [
    { input: { resolution: "720p", duration: 5, reference_videos: [] }, usd: 0.5 },
    { input: { resolution: "720p", duration: 5, reference_videos: urls(1) }, durations: { reference_videos: [5] }, usd: 1.0 },
    { input: { resolution: "720p", duration: 5, reference_videos: urls(1), prime: true }, durations: { reference_videos: [5] }, usd: 1.12 },
    // At 4K a second of reference clip is $0.31, in HDR too; a 5.76 s clip bills 6.
    { input: { resolution: "4k", duration: 3, reference_videos: urls(1), prime: true }, durations: { reference_videos: [5.76] }, usd: 3.39 },
    { input: { resolution: "4k", duration: 3, reference_videos: urls(1), prime: true, dynamic_range: "hdr" }, durations: { reference_videos: [5.76] }, usd: 3.63 },
  ],
  // Motion control bills the driving clip's seconds, at least 2: twice the rate, Prime 1.6 times its own, and $0.82 a second at 4K.
  "alibaba/happywan/motion-control": [
    { input: { resolution: "720p", video: "v" }, durations: { video: [5] }, usd: 1.0 },
    { input: { resolution: "720p", video: "v", prime: true }, durations: { video: [5] }, usd: 1.12 },
    { input: { resolution: "480p", video: "v" }, durations: { video: [1] }, usd: 0.2 },
    { input: { resolution: "4k", video: "v", prime: true }, durations: { video: [5.76] }, usd: 4.92 },
  ],
  "alibaba/happywan/talking-avatar": [
    { input: { resolution: "720p", audio: "a" }, durations: { audio: [10] }, usd: 1.0 },
    { input: { resolution: "720p", audio: "a", prime: true }, durations: { audio: [10] }, usd: 1.4 },
    { input: { resolution: "480p", audio: "a" }, durations: { audio: [10] }, usd: 0.5 },
    { input: { resolution: "1080p", audio: "a" }, durations: { audio: [10] }, usd: 2.0 },
    { input: { resolution: "1080p", audio: "a", prime: true }, durations: { audio: [10] }, usd: 2.8 },
    { input: { resolution: "4k", audio: "a", prime: true }, durations: { audio: [10] }, usd: 5.1 },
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
  "bria/extract-object": [{ input: {}, usd: 0.02 }],
  "bria/increase-resolution": [{ input: { desired_increase: 4 }, usd: 0.04 }],
  "bria/remove-background": [{ input: {}, usd: 0.018 }],
  "bytedance/avatar-omni-human-1.5": [{ input: { audio: "a" }, durations: { audio: [10] }, usd: 1.6 }],
  "bytedance/dreamactor-v2": [{ input: { video: "v" }, durations: { video: [10] }, usd: 0.5 }],
  "bytedance/seedance-2.5/text-to-video": [
    { input: { resolution: "480p", duration: 5, reference_videos: [] }, usd: 0.9 },
    { input: { resolution: "480p", reference_videos: urls(1) }, durations: { reference_videos: [5] }, usd: 1.1 },
    { input: { resolution: "4k", duration: 5, reference_videos: [] }, usd: 7.2 },
    // The reference seconds billed are never less than two thirds of the output, rounded up.
    { input: { resolution: "480p", duration: 10, reference_videos: urls(1) }, durations: { reference_videos: [5.76] }, usd: 1.87 },
    { input: { resolution: "480p", duration: 30, reference_videos: urls(2) }, durations: { reference_videos: [10.22, 5.76] }, usd: 5.5 },
    { input: { resolution: "4k", duration: 4, reference_videos: urls(1) }, durations: { reference_videos: [5.76] }, usd: 8.8 },
  ],
  "bytedance/seedance-2.5/image-to-video": [
    { input: { resolution: "480p", duration: 5 }, usd: 0.9 },
    { input: { resolution: "720p", duration: 5 }, usd: 1.8 },
    { input: { resolution: "1080p", duration: 5 }, usd: 4.5 },
    { input: { resolution: "4k", duration: 5 }, usd: 7.2 },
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
  // at 480p, $0.075 a second of reference input plus output with reference videos, 720p, 1080p and 4k at 2, 5 and 8
  // times. A reference clip counts at least 2 seconds, the clips' total rounds up to a whole second and stops at 30, and
  // the billed input is never less than two thirds of the output, rounded up.
  "bytedance/seedance-2.5-flash/text-to-video": [
    ...([
      ["480p", 5, 0.6],
      ["720p", 5, 1.2],
      ["1080p", 5, 3],
      ["4k", 5, 4.8],
      ["480p", 10, 1.2],
      ["720p", 10, 2.4],
      ["480p", 30, 3.6],
      ["4k", 30, 28.8],
    ] as const).map(([resolution, duration, usd]) => ({ input: { resolution, duration, reference_videos: [] }, usd })),
    ...([
      ["480p", 5, [5], 0.75],
      ["480p", 5, [10], 1.125],
      ["720p", 5, [5], 1.5],
      ["720p", 5, [10], 2.25],
      ["1080p", 5, [5], 3.75],
      ["1080p", 5, [10], 5.625],
      ["4k", 5, [5], 6],
      ["4k", 5, [10], 9],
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
  // inner#2428: Seedance 2.6 and 2.6 Flash list prices from WaveSpeed's pages (2026-12-19): 2.6 at $0.38, $0.95 and
  // $1.52 a second for 720p, 1080p and 4k, $0.23, $0.575 and $0.92 a second of reference input plus output with
  // reference videos; Flash at $0.16 and $0.32, $0.095 and $0.19 with reference videos. Reference clips are counted as
  // for 2.5 Flash; reference images and audio cost nothing.
  "bytedance/seedance-2.6/text-to-video": [
    ...([
      ["720p", 5, 1.9],
      ["1080p", 5, 4.75],
      ["4k", 5, 7.6],
      ["720p", 30, 11.4],
    ] as const).map(([resolution, duration, usd]) => ({ input: { resolution, duration, reference_videos: [] }, usd })),
    ...([
      ["720p", 5, [2], 2.07],
      ["720p", 5, [5], 2.3],
      ["720p", 5, [10], 3.45],
      ["720p", 30, [30], 13.8],
      ["1080p", 5, [5], 5.75],
      ["4k", 5, [5], 9.2],
    ] as const).map(([resolution, duration, clips, usd]) => ({
      input: { resolution, duration, reference_videos: urls(clips.length) },
      durations: { reference_videos: clips },
      usd,
    })),
    { input: { resolution: "720p", duration: 5, reference_images: urls(1), reference_audios: urls(1) }, durations: { reference_audios: [5] }, usd: 1.9 },
  ],
  "bytedance/seedance-2.6/image-to-video": ([
    ["720p", 5, 1.9],
    ["1080p", 5, 4.75],
    ["4k", 5, 7.6],
    ["720p", 30, 11.4],
  ] as const).map(([resolution, duration, usd]) => ({ input: { resolution, duration }, usd })),
  "bytedance/seedance-2.6-flash/text-to-video": [
    ...([
      ["720p", 5, 0.8],
      ["1080p", 5, 1.6],
      ["720p", 30, 4.8],
      ["1080p", 30, 9.6],
    ] as const).map(([resolution, duration, usd]) => ({ input: { resolution, duration, reference_videos: [] }, usd })),
    ...([
      ["720p", 5, [2], 0.855],
      ["720p", 5, [5], 0.95],
      ["720p", 5, [10], 1.425],
      ["720p", 30, [30], 5.7],
      ["1080p", 5, [5], 1.9],
    ] as const).map(([resolution, duration, clips, usd]) => ({
      input: { resolution, duration, reference_videos: urls(clips.length) },
      durations: { reference_videos: clips },
      usd,
    })),
  ],
  "bytedance/seedance-2.6-flash/image-to-video": ([
    ["720p", 5, 0.8],
    ["1080p", 5, 1.6],
    ["720p", 30, 4.8],
  ] as const).map(([resolution, duration, usd]) => ({ input: { resolution, duration }, usd })),
  "bytedance/seedance-2.5-flash/image-to-video": ([
    ["480p", 5, 0.6],
    ["720p", 5, 1.2],
    ["1080p", 5, 3],
    ["4k", 5, 4.8],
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
    { input: { resolution: "480p", audio: "a" }, durations: { audio: [10] }, usd: 1.8 },
    { input: { resolution: "720p", audio: "a" }, durations: { audio: [10] }, usd: 3.6 },
    { input: { resolution: "720p", audio: "a" }, durations: { audio: [2] }, usd: 1.44 },
    { input: { resolution: "720p", audio: "a" }, durations: { audio: [200] }, usd: 43.2 },
  ],
  "bytedance/seedream-v4.5/edit": [{ input: { images: ["i"] }, usd: 0.04 }],
  "bytedance/seedream-v5.5": [
    { input: { resolution: "1k" }, usd: 0.02 },
    { input: { resolution: "1.5k" }, usd: 0.02 },
    { input: { resolution: "2k" }, usd: 0.035 },
    { input: { resolution: "3k" }, usd: 0.079 },
  ],
  "bytedance/seedream-v5.5/edit": [
    { input: { resolution: "1k", images: urls(1) }, usd: 0.028 },
    { input: { resolution: "1k", images: urls(2) }, usd: 0.036 },
    { input: { resolution: "1k", images: urls(10) }, usd: 0.1 },
    { input: { resolution: "2k", images: urls(1) }, usd: 0.043 },
    { input: { resolution: "2k", images: urls(10) }, usd: 0.115 },
    { input: { resolution: "3k", images: urls(1) }, usd: 0.087 },
  ],
  "bytedance/seedream-v5.5/layer-decomposition": [
    { input: { resolution: "1k", max_images: 2 }, usd: 0.048 },
    { input: { resolution: "1.5k", max_images: 30 }, usd: 0.608 },
    { input: { resolution: "2k", max_images: 100 }, usd: 3.508 },
  ],
  "bytedance/seedream-v5.0-lite/edit-sequential": [
    { input: { max_images: 1, images: urls(1) }, usd: 0.035 },
    { input: { max_images: 14, images: urls(1) }, usd: 0.49 },
  ],
  // The input seconds billed are never less than two thirds of the output, rounded up; 4k is 8 times 480p.
  "bytedance/seedance-2.5/video-extend": [
    { input: { resolution: "480p", video: "v" }, durations: { video: [5] }, usd: 1.1 },
    ...([
      ["720p", 5, 5.76, 2.42],
      ["720p", 12, 5.76, 4.4],
      ["720p", 30, 5.76, 11],
      ["720p", 20, 15.63, 7.92],
      ["720p", 30, 30.44, 13.2],
      ["1080p", 30, 5.76, 27.5],
      ["4k", 30, 5.76, 44],
    ] as const).map(([resolution, duration, clip, usd]) => ({ input: { resolution, duration, video: "v" }, durations: { video: [clip] }, usd })),
  ],
  "black-forest-labs/flux-3/video-upscale": [
    { input: { creativity: 1, video: "v" }, durations: { video: [10] }, usd: 8.3 },
    { input: { creativity: 0, video: "v" }, durations: { video: [10] }, usd: 5.9 },
    { input: { creativity: 1, video: "v" }, durations: { video: [25] }, usd: 20.75 },
    { input: { creativity: 1, video: "v" }, durations: { video: [60] }, usd: 49.8 },
  ],
  "clarity-ai/flux-upscaler": [
    { input: { target_megapixels: 4 }, usd: 0.2 },
    { input: { target_megapixels: 16 }, usd: 0.6 },
    { input: { target_megapixels: 64 }, usd: 3.2 },
  ],
  "clarity-ai/pro-upscaler": [
    { input: { target_megapixels: 4 }, usd: 0.12 },
    { input: { target_megapixels: 16 }, usd: 0.48 },
    { input: { target_megapixels: 64 }, usd: 1.92 },
  ],
  "elevenlabs/eleven-v3": [{ input: { text: text(1000) }, usd: 0.2 }],
  // $0.02 per run, whatever the length (wavespeed.ai/models/chatterbox/speech-to-speech).
  "chatterbox/speech-to-speech": [
    { input: { audio: "a" }, durations: { audio: [5] }, usd: 0.02 },
    { input: { audio: "a", reference_audio: "b" }, durations: { audio: [40], reference_audio: [10] }, usd: 0.02 },
  ],
  // $0.05 per 1,000 characters, $0.05 at least (wavespeed.ai/models/google/gemini-3.8-flash/text-to-speech).
  "google/gemini-3.8-flash/text-to-speech": [
    { input: { text: text(50) }, usd: 0.05 },
    { input: { text: text(1000) }, usd: 0.05 },
    { input: { text: text(3000) }, usd: 0.15 },
  ],
  "google/lyria-3-pro/music": [{ input: {}, usd: 0.1 }],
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
    { input: { resolution: "1k", enable_web_search: false, enable_image_search: false }, usd: 0.04 },
    { input: { resolution: "2k", enable_web_search: false, enable_image_search: false }, usd: 0.06 },
    { input: { resolution: "1k", enable_web_search: true, enable_image_search: false }, usd: 0.055 },
    { input: { resolution: "4k", enable_web_search: false, enable_image_search: false }, usd: 0.12 },
    { input: { resolution: "8k", enable_web_search: true, enable_image_search: true }, usd: 0.38 },
  ],
  "google/nano-banana-3/edit": [
    { input: { resolution: "1k", images: urls(1) }, usd: 0.042 },
    { input: { resolution: "1k", images: urls(4) }, usd: 0.048 },
    { input: { resolution: "2k", images: urls(2) }, usd: 0.064 },
    { input: { resolution: "4k", images: urls(1), enable_web_search: true }, usd: 0.137 },
    { input: { resolution: "8k", images: urls(1) }, usd: 0.352 },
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
    { input: { duration: 5, reference_videos: [] }, usd: 0.47 },
    { input: { duration: 20, reference_images: urls(2) }, usd: 1.88 },
    { input: { duration: 3, reference_videos: urls(1) }, usd: 0.378 },
    { input: { duration: 5, reference_videos: urls(1) }, usd: 0.63 },
    { input: { duration: 20, reference_videos: urls(5) }, usd: 2.52 },
  ],
  // inner#2425: Kling 4.5 Preview at its pages' table, $0.066 a second at 480p, $0.246 at 1080p.
  "kwaivgi/kling-v4.5-preview/text-to-video": [
    { input: { resolution: "480p", duration: 5 }, usd: 0.33 },
    { input: { resolution: "1080p", duration: 5 }, usd: 1.23 },
    { input: { resolution: "1080p", duration: 45 }, usd: 11.07 },
  ],
  "kwaivgi/kling-v4.5-preview/image-to-video": [{ input: { resolution: "480p", duration: 3 }, usd: 0.198 }],
  // Muse Video 2 at $0.08 a second; reference images and audio add nothing.
  "meta/muse-video-2/text-to-video": [{ input: { duration: 5 }, usd: 0.4 }, { input: { duration: 30 }, usd: 2.4 }],
  "meta/muse-video-2/image-to-video": [{ input: { duration: 10 }, usd: 0.8 }],
  "meta/muse-video-2/reference-to-video": [{ input: { duration: 20, reference_images: urls(3) }, usd: 1.6 }],
  // inner#2425: PixVerse V7 at its pages' table, $0.04, $0.08, $0.16 and $0.30 a second at 480p, 720p, 1080p and 2k;
  // reference video seconds are billed with the output's.
  "pixverse/pixverse-v7/text-to-video": [
    { input: { resolution: "480p", duration: 5 }, usd: 0.2 },
    { input: { resolution: "2k", duration: 10 }, usd: 3 },
    { input: { resolution: "1080p", duration: 60 }, usd: 9.6 },
  ],
  "pixverse/pixverse-v7/image-to-video": [{ input: { resolution: "720p", duration: 5 }, usd: 0.4 }],
  "pixverse/pixverse-v7/reference-to-video": [
    { input: { resolution: "720p", duration: 5, reference_images: urls(1) }, usd: 0.4 },
    { input: { resolution: "480p", duration: 5, reference_videos: urls(1) }, durations: { reference_videos: [7] }, usd: 0.48 },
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
    { input: { resolution: "720p", duration: 5, reference_videos: [] }, usd: 0.785 },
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
      input: { resolution, dynamic_range, duration, reference_videos: urls(clips.length) },
      durations: { reference_videos: clips },
      usd,
    })),
  ],
  "meta/muse-image-2/text-to-image": [{ input: { resolution: "1k" }, usd: 0.01 }, { input: { resolution: "2k" }, usd: 0.01 }],
  "meta/muse-image-2/edit": [{ input: { resolution: "1k" }, usd: 0.01 }, { input: { resolution: "2k" }, usd: 0.01 }],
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
  "sync/lipsync-3": [
    // Billed on the audio's seconds, whatever the video's length.
    { input: { video: "v", audio: "a" }, durations: { video: [5.76], audio: [12.78] }, usd: 1.755 },
    { input: { video: "v", audio: "a" }, durations: { video: [30.44], audio: [6.39] }, usd: 0.945 },
  ],
  "sync/react-1": [{ input: { audio: "a" }, durations: { audio: [5] }, usd: 0.835 }],
  // $0.001 a second, rounded up.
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
  "pruna-ai/p-video/replace": [
    { input: { resolution: "720p", video: "v" }, durations: { video: [10] }, usd: 0.3 },
    { input: { resolution: "1080p", video: "v" }, durations: { video: [20] }, usd: 1.2 },
  ],
  "wavespeed-ai/flashvsr": [
    { input: { target_resolution: "1080p", video: "v" }, durations: { video: [5] }, usd: 0.09 },
    { input: { target_resolution: "4k", video: "v" }, durations: { video: [10] }, usd: 0.32 },
    { input: { target_resolution: "720p", video: "v" }, durations: { video: [1] }, usd: 0.036 },
  ],
  "wavespeed-ai/video-restorer": [
    { input: { target_resolution: "720p", video: "v" }, durations: { video: [1] }, usd: 0.12 },
    { input: { target_resolution: "480p", video: "v" }, durations: { video: [10] }, usd: 0.2 },
    { input: { target_resolution: "1080p", video: "v" }, durations: { video: [300] }, usd: 12 },
  ],
  "wavespeed-ai/seedvr2/video": [
    { input: { target_resolution: "720p", video: "v" }, durations: { video: [5] }, usd: 0.1 },
    { input: { target_resolution: "1080p", video: "v" }, durations: { video: [5] }, usd: 0.2 },
    { input: { target_resolution: "2k", video: "v" }, durations: { video: [5.76] }, usd: 0.36 },
    { input: { target_resolution: "4k", video: "v" }, durations: { video: [5.76] }, usd: 0.48 },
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
  // MAGI-2.5 bills the selected seconds. Reference videos add $0.06 a second, each read as at least 2, summed, rounded up
  // and billed for at most 30 (inner#2540); images and audio add nothing.
  "sand-ai/magi-2.5/text-to-video": [{ input: { duration: 5 }, usd: 0.5 }, { input: { duration: 30 }, usd: 3 }],
  "sand-ai/magi-2.5/image-to-video": [{ input: { duration: 5 }, usd: 0.5 }, { input: { duration: 30 }, usd: 3 }],
  "sand-ai/magi-2.5/reference-to-video": [
    { input: { duration: 5 }, usd: 0.5 },
    { input: { duration: 30, reference_images: urls(2), reference_audios: urls(1) }, durations: { reference_audios: [5] }, usd: 3 },
    { input: { duration: 5, reference_videos: urls(1) }, durations: { reference_videos: [10] }, usd: 1.1 },
    // What WaveSpeed's price endpoint answered on 2027-01-02 for clips of these lengths.
    { input: { duration: 5, reference_videos: urls(1) }, durations: { reference_videos: [5.758549] }, usd: 0.86 },
    { input: { duration: 5, reference_videos: urls(2) }, durations: { reference_videos: [5.758549, 10.216009] }, usd: 1.46 },
    { input: { duration: 5, reference_videos: urls(1) }, durations: { reference_videos: [30.440998] }, usd: 2.3 },
    { input: { duration: 5, reference_videos: urls(2) }, durations: { reference_videos: [1, 1] }, usd: 0.74 },
  ],
  "x-ai/grok-imagine-image-v2.0/text-to-image": [{ input: {}, usd: 0.08 }, { input: { resolution: "1k" }, usd: 0.06 }],
  // inner#1691: Tripo H3.1's price table, a geometry-only base plus texture by quality and add-ons.
  "tripo3d/h3.1/text-to-3d": [
    { input: tripo({ texture: false, pbr: false }), usd: 0.1 },
    { input: tripo({}), usd: 0.2 },
    { input: tripo({ texture_quality: "extreme", geometry_quality: "detailed" }), usd: 0.6 },
  ],
  "tripo3d/h3.1/image-to-3d": [
    { input: tripo({ texture: false, pbr: false }), usd: 0.2 },
    { input: tripo({ texture_quality: "detailed", smart_low_poly: true }), usd: 0.5 },
  ],
  "tripo3d/h3.1/multiview-to-3d": [
    { input: tripo({}), usd: 0.3 },
    { input: tripo({ texture: false, pbr: false, generate_parts: true }), usd: 0.4 },
  ],
};

/**
 * Every WaveSpeed binding of the shipped configuration, keyed by its endpoint, which two models can share.
 * @returns The bindings' pricing by `model_id`.
 */
function wavespeedEndpoints(): Map<string, { base_price: number; formula: string; discount_rate: number }[]> {
  const byEndpoint = new Map<string, { base_price: number; formula: string; discount_rate: number }[]>();
  for (const bindings of Object.values(parseProviderConfig(shipped()).models)) {
    for (const binding of bindings) {
      if (binding.upstream === "wavespeed") byEndpoint.set(binding.model_id, [...(byEndpoint.get(binding.model_id) ?? []), binding.pricing as { base_price: number; formula: string; discount_rate: number }]);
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
      for (const { base_price, formula, discount_rate } of pricing!) {
        for (const c of cases) {
          const usd = await priceUsd({ basePrice: base_price, formula, discountRate: discount_rate }, c.input, c.durations ?? {});
          expect(usd).toBeCloseTo((c.usd * discount_rate) / 100, 6);
        }
      }
    });
  }
});

// What WaveSpeed's /model/price charges, the discount included (inner#2425, inner#2440).
const CHARGED: Readonly<Record<string, readonly PriceCase[]>> = {
  "kwaivgi/kling-v4.5-preview/text-to-video": [{ input: { aspect_ratio: "16:9", duration: 5, resolution: "1080p" }, usd: 1.1685 }],
  "kwaivgi/kling-v4.5-preview/image-to-video": [{ input: { duration: 5, resolution: "1080p" }, usd: 1.1685 }],
  "meta/muse-video-2/text-to-video": [{ input: { aspect_ratio: "16:9", duration: 5 }, usd: 0.4 }],
  "meta/muse-video-2/image-to-video": [{ input: { duration: 5 }, usd: 0.4 }],
  "meta/muse-video-2/reference-to-video": [{ input: { aspect_ratio: "16:9", duration: 5 }, usd: 0.4 }],
  "pixverse/pixverse-v7/text-to-video": [{ input: { aspect_ratio: "16:9", duration: 5, resolution: "720p", generate_audio: true }, usd: 0.4 }],
  "pixverse/pixverse-v7/image-to-video": [{ input: { duration: 5, resolution: "720p", generate_audio: true }, usd: 0.4 }],
  "pixverse/pixverse-v7/reference-to-video": [{ input: { aspect_ratio: "auto", duration: 5, resolution: "720p", generate_audio: true }, usd: 0.4 }],
  "google/nano-banana-3/text-to-image": [{ input: { resolution: "1k" }, usd: 0.036 }],
  "google/nano-banana-3/edit": [{ input: { resolution: "1k", images: urls(1) }, usd: 0.0378 }],
  "alibaba/wan-3.0/text-to-video": [{ input: { resolution: "720p", duration: 5 }, usd: 0.45 }],
  "alibaba/wan-3.0/image-to-video": [{ input: { resolution: "720p", duration: 5 }, usd: 0.45 }],
  "alibaba/wan-3.0/reference-to-video": [{ input: { resolution: "720p", duration: 5, reference_videos: urls(1) }, durations: { reference_videos: [9] }, usd: 1.26 }],
  "alibaba/wan-3.0/video-edit": [{ input: { resolution: "720p", duration: 5, video: "v" }, durations: { video: [9] }, usd: 1.26 }],
  "alibaba/happywan/reference-to-video": [
    { input: { resolution: "720p", duration: 5, prime: true }, usd: 0.665 },
    { input: { resolution: "720p", duration: 5, prime: true, reference_videos: urls(1) }, durations: { reference_videos: [10.22] }, usd: 1.5428 },
  ],
  "alibaba/happywan/motion-control": [
    { input: { resolution: "720p", video: "v" }, durations: { video: [9] }, usd: 1.71 },
    { input: { resolution: "720p", video: "v", prime: true }, durations: { video: [9] }, usd: 1.9152 },
  ],
  "alibaba/happywan/talking-avatar": [
    { input: { resolution: "720p", audio: "a" }, durations: { audio: [12.78] }, usd: 1.235 },
    { input: { resolution: "720p", audio: "a", prime: true }, durations: { audio: [12.78] }, usd: 1.729 },
  ],
  "bytedance/seedance-2.5/text-to-video": [{ input: { resolution: "4k", duration: 5 }, usd: 6.48 }],
  "bytedance/seedance-2.5/video-extend": [{ input: { resolution: "720p", duration: 30, video: "v" }, durations: { video: [9] }, usd: 9.9 }],
};

describe("WaveSpeed bindings charge what WaveSpeed charges", () => {
  const endpoints = wavespeedEndpoints();
  for (const [endpoint, cases] of Object.entries(CHARGED)) {
    it(`charges ${endpoint} at WaveSpeed's quoted price`, async () => {
      const pricing = endpoints.get(endpoint);
      expect(pricing, `no WaveSpeed binding for ${endpoint}`).toBeDefined();
      for (const { base_price, formula, discount_rate } of pricing!) for (const c of cases) expect(await priceUsd({ basePrice: base_price, formula, discountRate: discount_rate }, c.input, c.durations ?? {})).toBeCloseTo(c.usd, 6);
    });
  }
});
