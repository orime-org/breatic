// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * HappyWan (inner#2350): one catalog model per HappyWan endpoint (image to video serving both the i2v and first-last
 * frame modes), its Prime switch choosing the HappyWan Prime model on every upstream, the gateway's model ids being the gateway's own HappyWan catalog.
 */

import { describe, expect, it } from "vitest";
import { buildBody } from "../../media/body.js";
import type { EstimateInput } from "../../pricing/estimate.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, resolvedParams, shipped } from "./shipped.js";

const config = shipped();
const provider = createProvider({ config, keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });

/** Each HappyWan endpoint the panel offers: its catalog model, its modes, and the params it takes besides the prompt (shots travel in the prompt itself). */
const ENDPOINTS = [
  { task: "text-to-video", mode: "t2v", params: ["shots", "aspect_ratio", "duration", "generate_audio", "resolution", "dynamic_range"], openrouter: true },
  { task: "image-to-video", mode: ["i2v", "first_last"], params: ["shots", "image", "end_image", "aspect_ratio", "duration", "generate_audio", "resolution", "dynamic_range"], openrouter: true },
  { task: "reference-to-video", mode: "ref", params: ["shots", "images", "videos", "audios", "aspect_ratio", "duration", "generate_audio", "resolution", "dynamic_range"], openrouter: true },
  { task: "motion-control", mode: "animate", params: ["video", "images", "generate_audio", "resolution"], openrouter: false },
  { task: "talking-avatar", mode: "talking_head", params: ["image", "audio", "resolution"], openrouter: false },
] as const;

const models = catalog().models;

describe.each(ENDPOINTS)("HappyWan $task", ({ task, mode, params, openrouter }) => {
  const name = `happywan-${task}`;
  const entry = models.find((m) => m.name === name);

  it("is in the catalog as HappyWan, in its panel modes, with its params and a Prime switch that starts off", () => {
    expect(entry?.display_name).toBe("HappyWan");
    expect(entry?.mode).toEqual(mode);
    expect(Object.keys(entry?.params ?? {}).sort()).toEqual([...params, "prime"].sort());
    expect(entry?.params.prime).toMatchObject({ values: [true, false], default: false });
  });

  it("switches to the gateway's HappyWan Prime model, and every binding to the upstream's Prime model", () => {
    const parsed = provider.config;
    expect(parsed.exclusive?.bindings[name]).toMatchObject({ model_id: name, switch_param: "prime", model_id_by: { true: `happywan-prime-${task}` } });
    const bound = parsed.models[name]!.map((b) => [b.upstream, b.model_id, b.switch_param, b.model_id_by]);
    expect(bound).toEqual([
      ["wavespeed", `alibaba/happywan/${task}`, "prime", { true: `alibaba/happywan-prime/${task}` }],
      ...(openrouter ? [["openrouter", "alibaba/happywan", "prime", { true: "alibaba/happywan-prime" }]] : []),
    ]);
  });

  it("never sends the switch, to the gateway or to an upstream", () => {
    const input = { prompt: "a fox", params: { prime: true, resolution: "720p" } };
    for (const binding of [provider.config.exclusive!.bindings[name]!, ...provider.config.models[name]!]) {
      expect(JSON.stringify(buildBody(binding, input))).not.toContain("prime");
    }
  });

  // Alibaba makes 4K on HappyWan Prime alone (inner#2496).
  it("offers 480p to 4K, a 4K run holding Prime on", () => {
    expect(entry?.params.resolution).toMatchObject({ values: ["480p", "720p", "1080p", "4k"], default: "720p" });
    expect(resolvedParams(entry!, { resolution: "4k", prime: false })).toMatchObject({ resolution: "4k", prime: true });
    expect(resolvedParams(entry!, { resolution: "1080p", prime: false })).toMatchObject({ resolution: "1080p", prime: false });
  });

  it("refuses 4K without Prime on every upstream", async () => {
    const run = (prime: boolean): EstimateInput => ({ prompt: "a fox", params: { resolution: "4k", prime, duration: 5 }, durations: {}, placeholders: [], durationsMissing: [] });
    for (const upstream of ["wavespeed", ...(openrouter ? ["openrouter"] : [])]) {
      expect(await provider.refusal(name, run(false), { mode: "upstream", upstream })).toMatchObject({ reason: expect.stringContaining("4K") });
      expect(await provider.refusal(name, run(true), { mode: "upstream", upstream })).toBeNull();
    }
  });
});

it("puts end_image only in the first-last-frame mode", () => {
  const i2v = models.find((m) => m.name === "happywan-image-to-video") as { params: Record<string, { modes?: string[] }> } | undefined;
  expect(i2v?.params.end_image?.modes).toEqual(["first_last"]);
});

// Alibaba makes HDR on HappyWan Prime at 4K alone (inner#2496).
describe.each(["text-to-video", "image-to-video", "reference-to-video"])("HappyWan %s in HDR", (task) => {
  const name = `happywan-${task}`;
  const entry = models.find((m) => m.name === name)!;

  it("holds the run at 4K on Prime, and leaves SDR runs as asked", () => {
    expect(entry.params.dynamic_range).toMatchObject({ values: ["sdr", "hdr"], default: "sdr" });
    expect(resolvedParams(entry, { dynamic_range: "hdr", resolution: "480p" })).toMatchObject({ dynamic_range: "hdr", resolution: "4k", prime: true });
    expect(resolvedParams(entry, { resolution: "480p" })).toMatchObject({ dynamic_range: "sdr", resolution: "480p", prime: false });
  });

  it("sends HDR in each upstream's own spelling, and nothing for SDR", () => {
    const [wavespeed, openrouter] = provider.config.models[name]!;
    const body = (binding: typeof wavespeed, dynamic_range: string): Record<string, unknown> =>
      buildBody(binding!, { prompt: "a fox", params: { prime: true, resolution: "4k", dynamic_range } });
    expect(body(wavespeed, "hdr")).toMatchObject({ resolution: "4k", dynamic_range: "hdr" });
    expect(body(openrouter, "hdr")).toMatchObject({ resolution: "4K", provider: { only: ["alibaba"], options: { alibaba: { dynamic_range: "hdr" } } } });
    expect(JSON.stringify([body(wavespeed, "sdr"), body(openrouter, "sdr")])).not.toContain("dynamic_range");
  });
});
