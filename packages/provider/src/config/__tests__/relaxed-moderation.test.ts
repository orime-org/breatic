// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Relaxed Moderation (inner#2376): the generation models our gateway can run with looser content moderation carry the
 * switch. Only the gateway serves a run with it on; WaveSpeed and OpenRouter take the run with it off alone.
 */

import { describe, expect, it } from "vitest";
import { buildBody } from "../../media/body.js";
import { rejectedInput, vendorRefusal } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, resolvedParams, shipped } from "./shipped.js";

const provider = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const models = catalog().models;

const RELAXED = [
  "seedream-v5.5-text-to-image", "seedream-v5.5-edit",
  "wan-3.0-text-to-video", "wan-3.0-image-to-video", "wan-3.0-reference-to-video",
  "minimax-h3-text-to-video", "minimax-h3-image-to-video", "minimax-h3-reference-to-video",
  "kling-v4.0-text-to-video", "kling-v4.0-image-to-video", "kling-v4.0-reference-to-video",
  "kling-v4.0-flash-text-to-video", "kling-v4.0-flash-image-to-video", "kling-v4.0-flash-reference-to-video",
  "seedance-2.5-text-to-video", "seedance-2.5-image-to-video",
  "seedance-2.5-flash-text-to-video", "seedance-2.5-flash-image-to-video",
  "seedance-2.6-text-to-video", "seedance-2.6-image-to-video",
  "seedance-2.0-fast-text-to-video", "seedance-2.0-fast-image-to-video",
];

it("is a switch, off by default, on the models the gateway can run with looser moderation", () => {
  expect(models.filter((m) => m.params.relaxed_moderation !== undefined).map((m) => m.name).sort()).toEqual([...RELAXED].sort());
  for (const name of RELAXED) {
    expect(models.find((m) => m.name === name)!.params.relaxed_moderation, name).toMatchObject({
      label: "Relaxed Moderation", switches_model: true, default: false, values: [true, false], fill: "panel",
    });
  }
});

interface Setup { params: Record<string, unknown>; durations?: Record<string, number[]> }
const PNG = "https://a.example/a.png";
const MP4 = "https://a.example/a.mp4";
const MP3 = "https://a.example/a.mp3";
const nine = Array<string>(9).fill(PNG);
const three = Array<string>(3).fill(MP4);
/** Runs a limit of the switch refuses, each beside the nearest one it takes (inner#2496). */
const LIMITED: [model: string, refused: Setup, taken: Setup][] = [
  ["seedream-v5.5-text-to-image", { params: { aspect_ratio: "4:5" } }, { params: { aspect_ratio: "4:3" } }],
  ["seedream-v5.5-edit", { params: { aspect_ratio: "4:5" } }, { params: { aspect_ratio: "4:3" } }],
  ["seedream-v5.5-edit", { params: { resolution: "3k", aspect_ratio: "auto" } }, { params: { resolution: "3k", aspect_ratio: "16:9" } }],
  ["kling-v4.0-text-to-video", { params: { resolution: "4k" } }, { params: { resolution: "1080p" } }],
  ["kling-v4.0-reference-to-video", { params: { resolution: "4k" } }, { params: { resolution: "1080p" } }],
  ["kling-v4.0-image-to-video", { params: { resolution: "4k" } }, { params: { resolution: "1080p" } }],
  ["kling-v4.0-image-to-video", { params: { aspect_ratio: "16:9" } }, { params: { aspect_ratio: "auto" } }],
  ["kling-v4.0-flash-image-to-video", { params: { aspect_ratio: "16:9" } }, { params: { aspect_ratio: "auto" } }],
  ["seedance-2.5-flash-text-to-video", { params: { resolution: "1080p" } }, { params: { resolution: "720p" } }],
  ["seedance-2.5-flash-image-to-video", { params: { resolution: "1080p" } }, { params: { resolution: "720p" } }],
  ["seedance-2.0-fast-text-to-video", { params: { resolution: "1080p" } }, { params: { resolution: "720p" } }],
  ["seedance-2.0-fast-image-to-video", { params: { resolution: "1080p" } }, { params: { resolution: "720p" } }],
  ["seedance-2.5-flash-text-to-video", { params: { videos: [MP4] }, durations: { videos: [1.9] } }, { params: { videos: [MP4] }, durations: { videos: [2] } }],
  ["seedance-2.5-flash-text-to-video", { params: { videos: [MP4] }, durations: { videos: [1.9] } }, { params: { videos: [MP4] }, durations: { videos: [30] } }],
  ["seedance-2.5-flash-text-to-video", { params: { images: [PNG], audios: [MP3] }, durations: { audios: [1.9] } }, { params: { images: [PNG], audios: [MP3] }, durations: { audios: [2] } }],
  ["seedance-2.5-flash-text-to-video", { params: { images: [PNG], audios: [MP3] }, durations: { audios: [1.9] } }, { params: { images: [PNG], audios: [MP3] }, durations: { audios: [30] } }],
  ["minimax-h3-reference-to-video", { params: { audios: [MP3] }, durations: { audios: [5] } }, { params: { audios: [MP3], images: [PNG] }, durations: { audios: [5] } }],
  ["minimax-h3-reference-to-video", { params: { images: nine, videos: three, audios: [MP3] } }, { params: { images: nine, videos: three } }],
];

/**
 * The model's limit a run breaks, which is what the gateway route reads.
 * @param name - The model.
 * @param setup - The run's settings.
 * @param relaxed - Whether the switch is on.
 * @returns The refusal, or undefined.
 */
function refusal(name: string, setup: Setup, relaxed: boolean): ReturnType<typeof vendorRefusal> {
  const params = resolvedParams(models.find((m) => m.name === name)!, { ...setup.params, relaxed_moderation: relaxed });
  return vendorRefusal(provider.pricingRules(name).rejects ?? [], { params, prompt: "a fox", durations: setup.durations ?? {}, placeholders: [], durationsMissing: [] });
}

it.each(LIMITED)("%s with the switch on is refused at %j and taken at %j", async (name, refused, taken) => {
  expect(await refusal(name, refused, true)).toMatchObject({ reason: expect.stringContaining("relaxed moderation") });
  expect(await refusal(name, refused, false)).toBeUndefined();
  expect(await refusal(name, taken, true)).toBeUndefined();
});

it("refuses a run by every limit of the switch the catalog states", async () => {
  const stated = Object.entries(provider.config.rejects).flatMap(([name, rejects]) => rejects.filter((r) => r.when.startsWith("relaxed_moderation = true and ")).map((r) => `${name}: ${r.reason}`));
  const met = await Promise.all(LIMITED.map(async ([name, refused]) => `${name}: ${(await refusal(name, refused, true) as { reason: string }).reason}`));
  expect([...new Set(met)].sort()).toEqual([...stated].sort());
});

describe.each(RELAXED)("%s", (name) => {
  const run = (relaxed: boolean) => ({ params: { relaxed_moderation: relaxed }, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });

  it("runs on WaveSpeed and OpenRouter with the switch off alone", async () => {
    const rules = provider.pricingRules(name);
    const bindings = provider.config.models[name]!;
    expect(bindings.length).toBeGreaterThan(0);
    for (const { upstream } of bindings) {
      expect(await rejectedInput(rules, upstream, run(true)), upstream).toEqual({ param: "relaxed_moderation", value: true });
      expect(await rejectedInput(rules, upstream, run(false)), upstream).not.toMatchObject({ param: "relaxed_moderation" });
    }
  });

  it("goes to the gateway as it is, and to no reseller", () => {
    const entry = models.find((m) => m.name === name)!;
    const params = resolvedParams(entry, { relaxed_moderation: true });
    expect(buildBody(provider.config.exclusive!.bindings[name]!, { prompt: "a fox", params })).toMatchObject({ relaxed_moderation: true });
    for (const binding of provider.config.models[name]!) {
      expect(JSON.stringify(buildBody(binding, { prompt: "a fox", params: resolvedParams(entry, {}) })), binding.upstream).not.toContain("relaxed_moderation");
    }
  });
});
