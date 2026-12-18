// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2425: params an upstream takes in one shared field (OpenRouter's `input_references`) are also read by our own
 * name, so a formula can bill one kind of clip in the shared list and a run's pictures, which are never measured, leave
 * its price exact.
 */

import { describe, expect, it } from "vitest";
import { createProvider } from "../../provider.js";
import { assess, type EstimateInput } from "../estimate.js";

/**
 * A provider whose one model is on a reseller that sends pictures and videos in one list, and, with `clip`, a clip in
 * another field named as our videos param is.
 * @param formula - The reseller's pricing formula.
 * @param clip - Whether the binding also writes a `clip` param to a field called `videos`.
 * @returns The provider.
 */
function bound(formula: string, clip = false): ReturnType<typeof createProvider> {
  return createProvider({
    config: {
      upstreams: { reseller: { kind: "openrouter", base_url: "https://r.example", key_env: "RESELLER_API_KEY" } },
      media: {
        models: {
          m: {
            upstreams: [{
              upstream: "reseller", weight: 1, model_id: "m", api: "video", prompt_field: "prompt",
              params: {
                duration: { field: "duration" },
                images: { field: "input_references", item_key: "image_url.url", item_fixed: { type: "image_url" }, append: true },
                videos: { field: "input_references", item_key: "video_url.url", item_fixed: { type: "video_url" }, append: true },
                ...(clip ? { clip: { field: "videos" } } : {}),
              },
              pricing: { kind: "formula", base_price: 1000000, formula, discount_rate: 100 },
            }],
          },
        },
      },
    },
    keyOf: () => "k",
    llmMaxRetries: 0,
    cleanText: (t) => t,
  });
}

/**
 * The reseller's estimate of a run.
 * @param p - The provider.
 * @param input - The run.
 * @returns The estimate, or the refusal.
 */
async function priced(p: ReturnType<typeof createProvider>, input: Partial<EstimateInput>): Promise<unknown> {
  const read = await assess(p.pricingRules("m"), "reseller", { params: {}, prompt: "p", durations: {}, placeholders: [], durationsMissing: [], ...input });
  return read !== undefined && "estimate" in read ? read.estimate : read;
}

describe("clip lengths of params that share a field", () => {
  it("bills one kind of clip by our param name and keeps the price exact while the pictures have no length", async () => {
    const p = bound('{"total_price": base_price * (duration + get_duration(videos))}');
    expect(await priced(p, { params: { duration: 5, images: ["i"], videos: ["v"] }, durations: { videos: [6] }, durationsMissing: ["images"] }))
      .toMatchObject({ usd: 11, bound: "exact" });
    expect(await priced(p, { params: { duration: 5, images: ["i"] }, durationsMissing: ["images"] })).toMatchObject({ usd: 5, bound: "exact" });
    expect(await priced(p, { params: { duration: 5, videos: ["v"] }, durationsMissing: ["videos"] })).toMatchObject({ usd: 5, bound: "at_least" });
  });

  it("still reads the whole shared list by its field name, a missing length there leaving a lower bound", async () => {
    const p = bound('{"total_price": base_price * (duration + get_duration(input_references))}');
    expect(await priced(p, { params: { duration: 5, images: ["i"], videos: ["v"] }, durations: { videos: [6] }, durationsMissing: ["images"] }))
      .toMatchObject({ usd: 11, bound: "at_least" });
  });

  it("leaves a name the binding gives another param's field to that field's clips, whether or not the run sends that param", async () => {
    const p = bound('{"total_price": base_price * (duration + get_duration(videos))}', true);
    expect(await priced(p, { params: { duration: 5, videos: ["v"], clip: "c" }, durations: { videos: [6], clip: [2] } })).toMatchObject({ usd: 7, bound: "exact" });
    expect(await priced(p, { params: { duration: 5, videos: ["v"] }, durations: { videos: [6] } })).toMatchObject({ usd: 5, bound: "exact" });
    expect(await priced(p, { params: { duration: 5, videos: ["v"], clip: "c" }, durations: { clip: [2] }, durationsMissing: ["videos"] })).toMatchObject({ usd: 7, bound: "exact" });
  });
});
