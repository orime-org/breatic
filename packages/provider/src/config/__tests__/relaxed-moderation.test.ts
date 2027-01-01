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
  "magi-2-text-to-video", "magi-2-image-to-video", "magi-2-reference-to-video",
  "magi-2.5-text-to-video", "magi-2.5-image-to-video", "magi-2.5-reference-to-video",
];

it("is a switch, off by default, on the models the gateway can run with looser moderation", () => {
  expect(models.filter((m) => m.params.relaxed_moderation !== undefined).map((m) => m.name).sort()).toEqual([...RELAXED].sort());
  for (const name of RELAXED) {
    expect(models.find((m) => m.name === name)!.params.relaxed_moderation, name).toMatchObject({
      label: "Relaxed Moderation", switches_model: true, default: false, values: [true, false], fill: "panel",
    });
  }
});

interface Setup { params: Record<string, unknown>; prompt?: string; durations?: Record<string, number[]> }
const PNG = "https://a.example/a.png";
const MP4 = "https://a.example/a.mp4";
const MP3 = "https://a.example/a.mp3";
const nine = Array<string>(9).fill(PNG);
const three = Array<string>(3).fill(MP4);
const FAST = ["1080p", "4k"];
const SHAPES = ["1:2", "2:1", "1:3", "3:1", "4:5", "5:4", "9:21"];
const FIXED = ["16:9", "9:16", "1:1", "21:9"];
/** Every catalog value the switch refuses, by model and setting; it takes every other value (inner#2496). */
const REFUSED_VALUES: Record<string, Record<string, unknown[]>> = {
  "seedream-v5.5-text-to-image": { aspect_ratio: SHAPES },
  "seedream-v5.5-edit": { aspect_ratio: SHAPES },
  "kling-v4.0-text-to-video": { resolution: ["4k"], dynamic_range: ["hdr"] },
  "kling-v4.0-image-to-video": { resolution: ["4k"], dynamic_range: ["hdr"], aspect_ratio: FIXED },
  "kling-v4.0-reference-to-video": { resolution: ["4k"], dynamic_range: ["hdr"] },
  "kling-v4.0-flash-image-to-video": { aspect_ratio: FIXED },
  "seedance-2.5-flash-text-to-video": { resolution: FAST },
  "seedance-2.5-flash-image-to-video": { resolution: FAST },
  "seedance-2.0-fast-text-to-video": { resolution: FAST },
  "seedance-2.0-fast-image-to-video": { resolution: FAST },
};
/** The rest of what the switch refuses, each beside the nearest run it takes, and the setting it is told by. */
const LIMITED: [model: string, setting: string, refused: Setup, taken: Setup][] = [
  ["seedream-v5.5-edit", "aspect_ratio", { params: { resolution: "3k", aspect_ratio: "auto" } }, { params: { resolution: "3k", aspect_ratio: "16:9" } }],
  ["kling-v4.0-image-to-video", "end_image", { params: { image: PNG, end_image: PNG } }, { params: { image: PNG } }],
  ...["kling-v4.0-reference-to-video", "kling-v4.0-flash-reference-to-video"].map((name): [string, string, Setup, Setup] =>
    [name, "keep_original_sound", { params: { images: [PNG], videos: [MP4], keep_original_sound: true } }, { params: { images: [PNG] } }]),
  ["kling-v4.0-reference-to-video", "videos", { params: { images: [PNG], videos: [MP4] } }, { params: { images: [PNG] } }],
  ["kling-v4.0-reference-to-video", "audios", { params: { images: [PNG], audios: [MP3] } }, { params: { images: [PNG] } }],
  ["kling-v4.0-flash-reference-to-video", "videos", { params: { images: [PNG], videos: [MP4] } }, { params: { images: [PNG] } }],
  ...([["videos", { videos: [MP4] }, { videos: [MP4, MP4] }], ["audios", { images: [PNG], audios: [MP3] }, { images: [PNG], audios: [MP3, MP3] }]] as const).flatMap(
    ([setting, one, two]): [string, string, Setup, Setup][] => [2, 30, [15, 15]].map((taken) =>
      ["seedance-2.5-flash-text-to-video", setting, { params: one, durations: { [setting]: [1.9] } }, { params: Array.isArray(taken) ? two : one, durations: { [setting]: [taken].flat() } }]),
  ),
  ["minimax-h3-reference-to-video", "references", { params: { audios: [MP3] }, durations: { audios: [5] } }, { params: { audios: [MP3], images: [PNG] }, durations: { audios: [5] } }],
  ["minimax-h3-reference-to-video", "references", { params: { audios: [MP3] }, durations: { audios: [5] } }, { params: { audios: [MP3], videos: [MP4] }, durations: { audios: [5] } }],
  ["minimax-h3-reference-to-video", "references", { params: { images: nine, videos: three, audios: [MP3] } }, { params: { images: nine, videos: three } }],
  ...["text", "image", "reference"].map((from): [string, string, Setup, Setup] =>
    [`magi-2-${from}-to-video`, "prompt", { params: {}, prompt: "x".repeat(8001) }, { params: {}, prompt: "x".repeat(8000) }]),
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
  return vendorRefusal(provider.pricingRules(name).rejects ?? [], { params, prompt: setup.prompt ?? "a fox", durations: setup.durations ?? {}, placeholders: [], durationsMissing: [] });
}

it.each(LIMITED)("%s with the switch on is refused by its %s at %j and taken at %j", async (name, setting, refused, taken) => {
  expect(await refusal(name, refused, true)).toMatchObject({ reason: expect.stringContaining("relaxed moderation"), relaxed: setting });
  expect(await refusal(name, refused, false)).toBeUndefined();
  expect(await refusal(name, taken, true)).toBeUndefined();
});

it("takes no longer clips with the switch on than the vendor does, whose own limit says so", async () => {
  for (const [setting, durations] of [["videos", [30.1]], ["videos", [16, 16]], ["audios", [30.1]], ["audios", [16, 16]]] as const) {
    const params = { images: [PNG], [setting]: durations.map(() => (setting === "videos" ? MP4 : MP3)) };
    expect(await refusal("seedance-2.5-flash-text-to-video", { params, durations: { [setting]: [...durations] } }, true)).toMatchObject({ limit: { field: setting, max: 30 } });
  }
});

it.each(RELAXED)("%s with the switch on refuses exactly the catalog values it does not run, naming the setting", async (name) => {
  for (const [param, { values }] of Object.entries(models.find((m) => m.name === name)!.params as Record<string, { values?: unknown[] }>)) {
    if (param === "relaxed_moderation") continue;
    const refused: unknown[] = [];
    for (const value of values ?? []) {
      // Beside each value, settings it runs with: HDR needs 1080p, and 3K a ratio of its own.
      const setup = { params: { ...(value === "hdr" && { resolution: "1080p" }), ...(value === "3k" && { aspect_ratio: "16:9" }), [param]: value } };
      if ((await refusal(name, setup, false)) !== undefined) continue;
      const said = await refusal(name, setup, true);
      if (said === undefined) continue;
      expect(said, `${param}=${String(value)}`).toMatchObject({ relaxed: param });
      refused.push(value);
    }
    expect(refused.sort(), param).toEqual([...(REFUSED_VALUES[name]?.[param] ?? [])].sort());
  }
});

it("states every limit of the switch with the setting it is on, and refuses a run above by each", async () => {
  const stated = Object.entries(provider.config.rejects).flatMap(([name, rejects]) => rejects.filter((r) => r.when.startsWith("relaxed_moderation = true and ")).map((r) => {
    expect(r.relaxed, r.reason).toBeDefined();
    return `${name}: ${r.reason}`;
  }));
  const rows: [string, Setup][] = [
    ...LIMITED.map(([name, , refused]): [string, Setup] => [name, refused]),
    ...Object.entries(REFUSED_VALUES).flatMap(([name, by]) => Object.entries(by).map(([param, values]): [string, Setup] => [name, { params: { ...(param === "dynamic_range" && { resolution: "1080p" }), [param]: values[0] } }])),
  ];
  const met = await Promise.all(rows.map(async ([name, refused]) => `${name}: ${(await refusal(name, refused, true) as { reason: string }).reason}`));
  expect([...new Set(met)].sort()).toEqual([...stated].sort());
});

describe.each(RELAXED)("%s", (name) => {
  const run = (relaxed: boolean) => ({ params: { relaxed_moderation: relaxed }, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });

  it("runs on WaveSpeed and OpenRouter with the switch off alone", async () => {
    const rules = provider.pricingRules(name);
    const bindings = provider.config.models[name]!;
    expect(bindings.length, name).toBeGreaterThan(0);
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
