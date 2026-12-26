// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Muse Video 2 reference videos and PixVerse V7 (inner#2425): which upstream takes which references, and the vendors'
 * limits on them.
 */

import { describe, expect, it } from "vitest";
import { assess, rejectedInput, type EstimateInput } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, resolvedParams, shipped, type CatalogModel } from "./shipped.js";

const direct = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const models = catalog().models;

/**
 * A catalog model by name, failing the case when the catalog does not hold it.
 * @param name - The model.
 * @returns Its entry.
 */
function model(name: string): CatalogModel {
  const entry = models.find((m) => m.name === name);
  expect(entry, `${name} is in the catalog`).toBeDefined();
  return entry!;
}

/**
 * A run of a model with these params, resolved as the application resolves them, and clip lengths.
 * @param name - The model.
 * @param params - The params.
 * @param durations - The measured seconds of each media param's clips.
 * @param prompt - The prompt.
 * @returns The input.
 */
const run = (name: string, params: Record<string, unknown>, durations: Record<string, number[]> = {}, prompt = "a fox"): EstimateInput => {
  // As the application prepares a run: a source with no measured length is one whose length is missing (pictures always).
  const sources = Object.keys(params).filter((p) => Array.isArray(params[p]) || typeof params[p] === "string" && String(params[p]).startsWith("https://"));
  return { params: resolvedParams(model(name), params), prompt, durations, placeholders: [], durationsMissing: sources.filter((p) => durations[p] === undefined) };
};

const MUSE_REF = "muse-video-2-reference-to-video";
const IMAGE = "https://cdn.example/a.png";
const CLIP = "https://cdn.example/clip.mp4";
const VOICE = "https://cdn.example/voice.mp3";

describe("Muse Video 2 reference videos", () => {
  it("takes up to five reference videos, named in the prompt as Meta names them, and any one kind of reference", () => {
    const entry = model(MUSE_REF);
    expect(entry.params.videos).toMatchObject({ type: "list", max_items: 5, accepts: "video", optional: true, fill: "pool", mention: "@Video{n}" });
    expect(entry.source_groups).toEqual([{ mode: "ref", any_of: ["images", "videos", "audios"] }]);
  });

  it("is not sent to WaveSpeed with a video, nor with a voice and no picture, and goes to OpenRouter instead", async () => {
    const rules = direct.pricingRules(MUSE_REF);
    expect(await rejectedInput(rules, "wavespeed", run(MUSE_REF, { images: [IMAGE], videos: [CLIP] }, { videos: [6] }))).toBeDefined();
    expect(await rejectedInput(rules, "wavespeed", run(MUSE_REF, { audios: [VOICE] }, { audios: [6] }))).toBeDefined();
    expect(await rejectedInput(rules, "wavespeed", run(MUSE_REF, { images: [IMAGE], audios: [VOICE] }, { audios: [6] }))).toBeUndefined();
    expect(await rejectedInput(rules, "wavespeed", run(MUSE_REF, {}))).toBeUndefined();
    expect(await rejectedInput(rules, "openrouter", run(MUSE_REF, { videos: [CLIP] }, { videos: [6] }))).toBeUndefined();
    expect(await rejectedInput(rules, "openrouter", run(MUSE_REF, { audios: [VOICE] }, { audios: [6] }))).toBeUndefined();
  });

  it("prices OpenRouter on its output and reference video seconds alone, exactly, so pictures and voices neither blur nor raise it", async () => {
    const rules = direct.pricingRules(MUSE_REF);
    const openRouter = async (input: EstimateInput): Promise<unknown> => {
      const read = await assess(rules, "openrouter", input);
      return read !== undefined && "estimate" in read ? read.estimate : read;
    };
    expect(await openRouter(run(MUSE_REF, { images: [IMAGE], duration: 5 }))).toMatchObject({ bound: "exact", usd: 0.4 });
    expect(await openRouter(run(MUSE_REF, { images: [IMAGE], videos: [CLIP], duration: 5 }, { videos: [6] }))).toMatchObject({ bound: "exact", usd: 0.88 });
    expect(await openRouter(run(MUSE_REF, { audios: [VOICE], duration: 5 }, { audios: [30] }))).toMatchObject({ bound: "exact", usd: 0.4 });
    // At the same price a second, OpenRouter's top-up fee leaves the run to WaveSpeed.
    expect(await direct.estimate(MUSE_REF, run(MUSE_REF, { images: [IMAGE], duration: 5 }), { mode: "default" })).toMatchObject({ upstream: "wavespeed", bound: "exact" });
  });

  it("refuses a reference video under 4 seconds, or more than 30 seconds of them, wherever it runs (Meta's input rules)", async () => {
    expect(await direct.refusal(MUSE_REF, run(MUSE_REF, { videos: [CLIP] }, { videos: [3] }), { mode: "default" })).not.toBeNull();
    expect(await direct.refusal(MUSE_REF, run(MUSE_REF, { videos: [CLIP, CLIP] }, { videos: [10, 25] }), { mode: "default" })).not.toBeNull();
    expect(await direct.refusal(MUSE_REF, run(MUSE_REF, { videos: [CLIP, CLIP] }, { videos: [10, 20] }), { mode: "default" })).toBeNull();
  });
});

const PIXVERSE = ["pixverse-v7-text-to-video", "pixverse-v7-image-to-video", "pixverse-v7-reference-to-video"] as const;

describe.each(PIXVERSE)("%s", (name) => {
  it("is PixVerse V7 with 3-60 seconds, four resolutions and sound on by default, bound to WaveSpeed", () => {
    const entry = model(name);
    expect(entry).toMatchObject({ display_name: "PixVerse V7", icon: "pixverse", takes_prompt: true });
    expect(entry.params.duration).toMatchObject({ default: 5, min: 3, max: 60 });
    expect(entry.params.resolution).toMatchObject({ default: "720p", values: ["480p", "720p", "1080p", "2k"] });
    expect(entry.params.generate_audio).toMatchObject({ default: true, values: [true, false] });
    expect(shipped().media.models[name]!.upstreams.map((b) => b.upstream)).toContain("wavespeed");
  });

  it("refuses 61 seconds and a prompt over 20,000 characters on WaveSpeed", async () => {
    expect(await direct.refusal(name, run(name, { duration: 61 }), { mode: "default" })).not.toBeNull();
    expect(await rejectedInput(direct.pricingRules(name), "wavespeed", run(name, {}, {}, "x".repeat(20_001)))).toBeDefined();
  });
});

describe("PixVerse V7 framing", () => {
  it("offers eight ratios to text, the same and auto to references, and none to an image it follows", () => {
    const eight = ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9"];
    expect(model("pixverse-v7-text-to-video").params.aspect_ratio).toMatchObject({ default: "16:9", values: eight });
    expect(model("pixverse-v7-reference-to-video").params.aspect_ratio).toMatchObject({ default: "auto", values: ["auto", ...eight] });
    expect(model("pixverse-v7-image-to-video").params.aspect_ratio).toBeUndefined();
    expect(model("pixverse-v7-image-to-video").params.image).toBeDefined();
  });
});

describe("PixVerse V7 references", () => {
  const name = "pixverse-v7-reference-to-video";

  it("is not sent to WaveSpeed with voices and no picture or video", async () => {
    const rules = direct.pricingRules(name);
    expect(await rejectedInput(rules, "wavespeed", run(name, { audios: [VOICE] }, { audios: [5] }))).toBeDefined();
    expect(await rejectedInput(rules, "wavespeed", run(name, { videos: [CLIP], audios: [VOICE] }, { videos: [5], audios: [5] }))).toBeUndefined();
    expect(await rejectedInput(rules, "wavespeed", run(name, {}))).toBeUndefined();
  });

  it("takes up to 30 pictures, 5 videos and 5 voices, and needs a picture or a video", () => {
    const entry = model(name);
    expect(entry.params.images).toMatchObject({ max_items: 30, accepts: "image", mention: "@image{n}" });
    expect(entry.params.videos).toMatchObject({ max_items: 5, accepts: "video", mention: "@video{n}" });
    expect(entry.params.audios).toMatchObject({ max_items: 5, accepts: "audio", mention: "@audio{n}" });
    expect(entry.source_groups).toEqual([{ mode: "ref", any_of: ["images", "videos"] }]);
  });

  it("refuses a video under 3 seconds, more than 30 seconds of video, and more than 30 seconds of voices", async () => {
    const refused = async (params: Record<string, unknown>, durations: Record<string, number[]>): Promise<boolean> =>
      (await direct.refusal(name, run(name, params, durations), { mode: "default" })) !== null;
    expect(await refused({ videos: [CLIP] }, { videos: [2] })).toBe(true);
    expect(await refused({ videos: [CLIP, CLIP] }, { videos: [20, 15] })).toBe(true);
    expect(await refused({ images: [IMAGE], audios: [VOICE, VOICE] }, { audios: [20, 15] })).toBe(true);
    expect(await refused({ images: [IMAGE], audios: [VOICE] }, { audios: [2] })).toBe(true);
    expect(await refused({ images: [IMAGE], videos: [CLIP], audios: [VOICE] }, { videos: [10], audios: [10] })).toBe(false);
  });
});
