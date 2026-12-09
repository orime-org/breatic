// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * HappyWan (inner#2350): one catalog model per panel mode, its Prime switch choosing the HappyWan Prime model on every
 * upstream, the gateway's model ids being the gateway's own HappyWan catalog.
 */

import { describe, expect, it } from "vitest";
import { buildBody } from "../../media/body.js";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, shipped } from "./shipped.js";

const config = shipped();
const provider = createProvider({ config, keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });

/** Each HappyWan endpoint the panel offers: its catalog model, its modes, and the params it takes besides the prompt. */
const ENDPOINTS = [
  { task: "text-to-video", mode: "t2v", params: ["aspect_ratio", "duration", "generate_audio", "resolution"], openrouter: true },
  { task: "image-to-video", mode: ["i2v", "first_last"], params: ["image", "end_image", "aspect_ratio", "duration", "generate_audio", "resolution"], openrouter: true },
  { task: "reference-to-video", mode: "ref", params: ["images", "videos", "audios", "aspect_ratio", "duration", "generate_audio", "resolution"], openrouter: true },
  { task: "motion-control", mode: "animate", params: ["video", "images", "generate_audio", "resolution"], openrouter: false },
  { task: "talking-avatar", mode: "talking_head", params: ["image", "audio", "resolution"], openrouter: false },
] as const;

const models = catalog().models;

describe.each(ENDPOINTS)("HappyWan $task", ({ task, mode, params, openrouter }) => {
  const name = `happywan-${task}`;
  const entry = models.find((m) => m.name === name) as (typeof models)[number] & { display_name?: string; mode?: unknown; params: Record<string, { values?: unknown[]; default?: unknown; modes?: string[] }> } | undefined;

  it("is in the catalog as HappyWan, in its panel modes, with the gateway's params and a Prime switch that starts off", () => {
    expect(entry?.display_name).toBe("HappyWan");
    expect(entry?.mode).toEqual(mode);
    expect(Object.keys(entry?.params ?? {}).sort()).toEqual([...params, "prime"].sort());
    expect(entry?.params.prime).toMatchObject({ values: [true, false], default: false });
  });

  it("switches to the gateway's HappyWan Prime model, and every binding to the upstream's Prime model", () => {
    const parsed = provider.config;
    expect(parsed.exclusive?.bindings[name]).toMatchObject({ model_id: name, model_id_by: { param: "prime", values: { true: `happywan-prime-${task}` } } });
    const bound = parsed.models[name]!.map((b) => [b.upstream, b.model_id, b.model_id_by]);
    expect(bound).toEqual([
      ["wavespeed", `alibaba/happywan/${task}`, { param: "prime", values: { true: `alibaba/happywan-prime/${task}` } }],
      ...(openrouter ? [["openrouter", "alibaba/happywan", { param: "prime", values: { true: "alibaba/happywan-prime" } }]] : []),
    ]);
  });

  it("never sends the switch, to the gateway or to an upstream", () => {
    const input = { prompt: "a fox", params: { prime: true, resolution: "720p" } };
    for (const binding of [provider.config.exclusive!.bindings[name]!, ...provider.config.models[name]!]) {
      expect(JSON.stringify(buildBody(binding, input))).not.toContain("prime");
    }
  });
});

it("puts end_image only in the first-last-frame mode", () => {
  const i2v = models.find((m) => m.name === "happywan-image-to-video") as { params: Record<string, { modes?: string[] }> } | undefined;
  expect(i2v?.params.end_image?.modes).toEqual(["first_last"]);
});
