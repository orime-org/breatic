// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * MAGI-2.5 (inner#2511): text, image and reference to video, run on our gateway alone. Each model takes what the MAGI-2
 * model of its mode takes, with more references (47 images and 3 style images, ten videos, ten audios) and relaxed
 * moderation besides.
 */

import { describe, expect, it } from "vitest";
import { buildBody } from "../../media/body.js";
import { vendorRefusal } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, resolvedParams, shipped, type CatalogModel } from "./shipped.js";

const provider = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const models = catalog().models;
const MODES = ["text-to-video", "image-to-video", "reference-to-video"] as const;
const PNG = "https://a.example/a.png";
const MP4 = "https://a.example/a.mp4";
const MP3 = "https://a.example/a.mp3";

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
 * The model's limit a run breaks.
 * @param name - The model.
 * @param params - The run's settings.
 * @param durations - Its clips' lengths.
 * @param prompt - Its prompt.
 * @returns The refusal, or undefined.
 */
function refusal(name: string, params: Record<string, unknown>, durations: Record<string, number[]> = {}, prompt = "a fox"): ReturnType<typeof vendorRefusal> {
  return vendorRefusal(provider.pricingRules(name).rejects ?? [], { params: resolvedParams(model(name), params), prompt, durations, placeholders: [], durationsMissing: [] });
}

describe.each(MODES)("magi-2.5-%s", (mode) => {
  const name = `magi-2.5-${mode}`;
  const media = { "text-to-video": {}, "image-to-video": { image: PNG }, "reference-to-video": { images: [PNG] } }[mode];

  it("runs on the gateway alone", () => {
    expect(provider.config.models[name]).toEqual([]);
    expect(provider.config.exclusive?.bindings[name]).toMatchObject({ upstream: "orime", model_id: name });
  });

  it("takes MAGI-2's modes and params, more references and the relaxed moderation switch", () => {
    const from = model(`magi-2-${mode}`);
    expect(model(name).display_name).toBe("MAGI-2.5");
    expect(model(name).mode).toEqual(from.mode);
    const more = mode === "reference-to-video" ? { images: 47, videos: 10, audios: 10 } : {};
    const { relaxed_moderation: relaxed, ...own } = model(name).params as Record<string, Record<string, unknown>>;
    expect(relaxed).toMatchObject({ switches_model: true, default: false });
    expect(own).toEqual(Object.fromEntries(Object.entries(from.params as Record<string, Record<string, unknown>>).map(([param, spec]) =>
      [param, { ...spec, ...(param in more && { max_items: more[param as keyof typeof more] }) }])));
  });

  it("refuses a length outside 4 to 30 whole seconds and a prompt past 15000 characters", async () => {
    for (const duration of [4, 30]) expect(await refusal(name, { ...media, duration }), `${duration}`).toBeUndefined();
    for (const duration of [3, 31, 5.5]) expect(await refusal(name, { ...media, duration }), `${duration}`).toMatchObject({ reason: expect.stringContaining("4 to 30") });
    expect(await refusal(name, media, {}, "x".repeat(15000))).toBeUndefined();
    expect(await refusal(name, media, {}, "x".repeat(15001))).toMatchObject({ limit: { field: "prompt", max: 15000 } });
  });
});

describe("MAGI-2.5 references", () => {
  const name = "magi-2.5-reference-to-video";

  it.each([["videos", MP4], ["audios", MP3]] as const)("refuse %s past 30 seconds together or under 2 seconds each", async (param, link) => {
    const clips = (...seconds: number[]): ReturnType<typeof refusal> => refusal(name, { images: [PNG], [param]: seconds.map(() => link) }, { [param]: seconds });
    expect(await clips(15, 15)).toBeUndefined();
    expect(await clips(2)).toBeUndefined();
    expect(await clips(15, 15.1)).toMatchObject({ limit: { field: param, measure: "seconds", max: 30 } });
    expect(await clips(1.9)).toMatchObject({ reason: expect.stringContaining("2-30 seconds each") });
  });

  it("go to the gateway under our names, the prompt's references with them", () => {
    const params = resolvedParams(model(name), { images: [PNG], videos: [MP4], audios: [MP3] });
    expect(buildBody(provider.config.exclusive!.bindings[name]!, { prompt: "{{ref:images:1}} runs", params })).toMatchObject({
      prompt: "{{ref:images:1}} runs", images: [PNG], videos: [MP4], audios: [MP3], aspect_ratio: "16:9", duration: 5, generate_audio: true,
    });
  });
});
