// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 design §13.3: the nine lip-sync models added beside sync-lipsync-3 are served on WaveSpeed only, and each
 * run reaches WaveSpeed as the speaker's audio and video links and nothing else (each page's optional fields, such as
 * Sync's sync_mode, are left to the vendor's default).
 */

import { describe, expect, it } from "vitest";
import { catalog, resolvedParams, shipped } from "../../../config/__tests__/shipped.js";
import { buildBody } from "../../body.js";

const VIDEO = "https://cdn.example/video/person.mp4";
const AUDIO = "https://cdn.example/audio/line.wav";

/** Each model with its WaveSpeed endpoint. */
const MODELS: readonly (readonly [string, string])[] = [
  ["sync-lipsync-2-pro", "sync/lipsync-2-pro"],
  ["sync-lipsync-2", "sync/lipsync-2"],
  ["bytedance-latentsync", "bytedance/latentsync"],
  ["latentsync", "wavespeed-ai/latentsync"],
  ["veed-lipsync", "veed/lipsync"],
  ["veed-lipsync-v2", "veed/lipsync-v2"],
  ["pixverse-lipsync", "pixverse/lipsync"],
  ["kling-lipsync", "kwaivgi/kling-lipsync/audio-to-video"],
  ["bytedance-lipsync", "bytedance/lipsync/audio-to-video"],
];

describe("the lip-sync models beside sync-lipsync-3", () => {
  it.each(MODELS)("binds %s on WaveSpeed only, at %s, reading its video from the answer's outputs", (model, endpoint) => {
    const upstreams = shipped().media.models[model]?.upstreams ?? [];
    expect(upstreams.map((b) => [b.upstream, b.model_id, b.output_field])).toEqual([["wavespeed", endpoint, undefined]]);
  });

  it.each(MODELS)("sends %s the audio and video links and nothing else", (model) => {
    const entry = catalog().models.find((m) => m.name === model);
    const binding = shipped().media.models[model]?.upstreams.find((b) => b.upstream === "wavespeed");
    expect(entry, `${model} has no catalog entry`).toBeDefined();
    expect(binding, `${model} has no WaveSpeed binding`).toBeDefined();
    expect(buildBody(binding!, { params: resolvedParams(entry!, { audio: AUDIO, video: VIDEO }), prompt: "" })).toEqual({ audio: AUDIO, video: VIDEO });
  });
});
