// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderConfigInput } from "../../../config/schema.js";
import { createProvider, type Provider } from "../../../provider.js";
import { accountKeys } from "../../../__tests__/keys-harness.js";
import type { EstimateInput } from "../../../pricing/estimate.js";
import { fakeUpstream, type FakeUpstream, type Reply } from "../../__tests__/fake-upstream.js";
import { createMediaRunner } from "../../runner.js";

/** How often the gateway's prices are read again here: short, so a case can wait it out. */
const REFRESH_MS = 40;

let gw: FakeUpstream;

beforeEach(async () => {
  gw = await fakeUpstream();
});

afterEach(async () => {
  await gw.close();
});

/**
 * A flat pricing rule in our format.
 * @param microUsd - What one run costs, in millionths of a USD.
 * @returns The rule.
 */
const flat = (microUsd: number): Record<string, unknown> => ({ kind: "formula", base_price: microUsd, formula: '{"total_price": base_price}', discount_rate: 100 });

/**
 * The gateway's price list.
 * @param version - Its version, also its ETag.
 * @param rules - Each model's rule.
 * @returns The reply.
 */
const published = (version: string, rules: Record<string, unknown>): Reply => ({
  status: 200,
  body: { version, data: Object.entries(rules).map(([model, pricing]) => ({ model, pricing })) },
  headers: { etag: `"${version}"` },
});

/**
 * The configuration: the gateway, exclusive, read again every REFRESH_MS; WaveSpeed bindings it generates its own from.
 * @returns The raw configuration.
 */
function config(): ProviderConfigInput {
  const ws = (base: number): Record<string, unknown> => flat(base);
  return {
    upstreams: {
      orime: { kind: "orime", base_url: `${gw.url}/v1`, key_env: "ORIME_API_KEY", exclusive: true, price_refresh_ms: REFRESH_MS },
      wavespeed: { kind: "wavespeed", base_url: "https://ws.example", key_env: "WS_KEY" },
    },
    media: {
      models: {
        image: { upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "vendor/image", prompt_field: "prompt", pricing: ws(100_000) }] },
        unpriced: { upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "vendor/unpriced", prompt_field: "prompt", pricing: ws(100_000) }] },
        broken: { upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "vendor/broken", prompt_field: "prompt", pricing: ws(100_000) }] },
        limited: {
          rejects: [{ when: "$length(prompt) > 10", reason: "vendor prompt maxLength 10", source: "https://vendor.example" }],
          upstreams: [{ upstream: "wavespeed", weight: 1, model_id: "vendor/limited", prompt_field: "prompt", pricing: ws(100_000) }],
        },
        clone: {
          upstreams: [{
            upstream: "wavespeed",
            weight: 1,
            model_id: "minimax/voice-clone",
            params: { audio: { field: "audio" } },
            extra_steps: [{ kind: "speak", endpoint: "minimax/speech-2.8-hd", at: "after", pricing: ws(5_000) }],
            reused_by: "audio",
            pricing: ws(1_600_000),
          }],
        },
        song: {
          upstreams: [{
            upstream: "wavespeed",
            weight: 1,
            model_id: "mureka-ai/generate-song",
            prompt_field: "prompt",
            params: { song: { field: "reference_id" } },
            extra_steps: [{ kind: "upload_reference", endpoint: "mureka-ai/create-upload-id", at: "before", for_param: "song", pricing: ws(5_000) }],
            pricing: ws(300_000),
          }],
        },
      },
    },
  };
}

/**
 * A provider over the fake gateway.
 * @param keys - The deployment's keys.
 * @returns The provider.
 */
function provider(keys: Record<string, string> = { ORIME_API_KEY: "og-key", WS_KEY: "ws-key" }): Provider {
  return createProvider({ config: config(), keyOf: (name) => keys[name], llmMaxRetries: 0, cleanText: (t) => t });
}

const run = (params: Record<string, unknown> = {}): EstimateInput => ({ params, prompt: "a fox", durations: {}, placeholders: [], durationsMissing: [] });
const DEFAULT = { mode: "default" } as const;
const PLAN = { idempotencyKey: "task-1", sourceKeys: {}, clones: [], durations: {} };
const pricingReads = (): { authorization: string | undefined; ifNoneMatch: string | undefined }[] =>
  gw.seen.filter((s) => s.method === "GET" && s.path === "/v1/pricing").map((s) => ({ authorization: s.authorization, ifNoneMatch: s.headers["if-none-match"] }));

/**
 * Have the gateway answer its price reads in turn, and leave every read after them unanswered.
 * @param replies - The answer to each read, in order.
 */
function answersInTurn(...replies: Reply[]): void {
  gw.answer(({ method, path }) => (method === "GET" && path === "/v1/pricing" ? replies[pricingReads().length - 1] ?? "hang" : undefined));
}

/**
 * Use the provider as runs do until the gateway has been asked for its prices a number of times. A read starts only
 * once the one before it has ended and its rules are due, so every read before the last has been taken in.
 * @param p - The provider.
 * @param count - How many reads.
 */
async function readsStarted(p: Provider, count: number): Promise<void> {
  for (let i = 0; i < 200 && pricingReads().length < count; i++) {
    p.pricingRules("image");
    await new Promise((done) => setTimeout(done, 10));
  }
  expect(pricingReads()).toHaveLength(count);
}

describe("the gateway's own prices (inner#2339)", () => {
  it("prices a run at the rule the gateway publishes, read with the gateway's key as the rules are first used", async () => {
    answersInTurn(published("v1", { image: flat(40_000) }));
    const p = provider();
    await readsStarted(p, 2);
    expect(await p.estimate("image", run(), DEFAULT)).toEqual({ usd: 0.04, bound: "exact", upstream: "orime" });
    expect(pricingReads()[0]).toEqual({ authorization: "Bearer og-key", ifNoneMatch: undefined });
  });

  it("prices a run pinned to a reseller at the gateway's price", async () => {
    answersInTurn(published("v1", { image: flat(40_000) }));
    const p = provider();
    await readsStarted(p, 2);
    expect(await p.estimate("image", run(), { mode: "upstream", upstream: "wavespeed" })).toEqual({ usd: 0.04, bound: "exact", upstream: "orime" });
  });

  it("adds each step at its step model's price", async () => {
    answersInTurn(published("v1", { song: flat(200_000), "mureka-upload-reference": flat(10_000) }));
    const p = provider();
    await readsStarted(p, 2);
    const estimate = await p.estimate("song", run({ song: "https://x.example/ref.mp3" }), DEFAULT);
    expect(estimate).toMatchObject({ bound: "exact", upstream: "orime" });
    expect(estimate?.usd).toBeCloseTo(0.21, 12);
  });

  it("adds nothing for a step whose model the gateway has not priced", async () => {
    answersInTurn(published("v1", { song: flat(200_000) }));
    const p = provider();
    await readsStarted(p, 2);
    expect(await p.estimate("song", run({ song: "https://x.example/ref.mp3" }), DEFAULT)).toMatchObject({ usd: 0.2, upstream: "orime" });
  });

  it("prices a voice clone at its own rule and the speech after it at the speech model's", async () => {
    answersInTurn(published("v1", { clone: flat(1_000_000), "minimax-speech-2.8-hd": flat(50_000) }));
    const p = provider();
    await readsStarted(p, 2);
    const estimate = await p.estimate("clone", run({ audio: "https://x.example/voice.mp3" }), DEFAULT);
    expect(estimate?.usd).toBeCloseTo(1.05, 12);
    expect(p.pricingRules("clone").upstreams.at(-1)).toMatchObject({ upstream: "orime", reused_by: "audio" });
  });

  it("keeps no rule from a list it cannot read", async () => {
    answersInTurn({ status: 200, body: { items: [] } });
    const p = provider();
    await readsStarted(p, 2);
    expect(await p.estimate("image", run(), DEFAULT)).toBeNull();
  });

  it("asks again without a version when the gateway named none", async () => {
    answersInTurn({ status: 200, body: { version: "v1", data: [{ model: "image", pricing: flat(40_000) }] } });
    const p = provider();
    await readsStarted(p, 2);
    expect(pricingReads().map((r) => r.ifNoneMatch)).toEqual([undefined, undefined]);
  });

  it("estimates nothing for a model the gateway has no price for, or whose rule it cannot read", async () => {
    answersInTurn(published("v1", { image: flat(40_000), unpriced: null, broken: { kind: "flat", price: 1 } }));
    const p = provider();
    await readsStarted(p, 2);
    expect(await p.estimate("unpriced", run(), DEFAULT)).toBeNull();
    expect(await p.estimate("broken", run(), DEFAULT)).toBeNull();
    expect(await p.estimate("image", run(), DEFAULT)).toMatchObject({ usd: 0.04 });
  });

  it("asks again with the version it holds, and keeps its rules while the gateway answers they have not changed", async () => {
    answersInTurn(published("v1", { image: flat(40_000) }), { status: 304, raw: "", contentType: "application/json", headers: { etag: '"v1"' } });
    const p = provider();
    await readsStarted(p, 3);
    expect(pricingReads().map((r) => r.ifNoneMatch).slice(0, 2)).toEqual([undefined, '"v1"']);
    expect(await p.estimate("image", run(), DEFAULT)).toMatchObject({ usd: 0.04 });
  });

  it("keeps the last rules it read when a later read fails", async () => {
    answersInTurn(published("v1", { image: flat(40_000) }), { status: 401, body: { error: { code: 401, message: "no key" } } });
    const p = provider();
    await readsStarted(p, 3);
    expect(await p.estimate("image", run(), DEFAULT)).toMatchObject({ usd: 0.04 });
  });

  it("reads the rules again once they are due, as they are used, and prices by the new ones", async () => {
    answersInTurn(published("v1", { image: flat(40_000) }), published("v2", { image: flat(60_000) }));
    const p = provider();
    await readsStarted(p, 3);
    expect(await p.estimate("image", run(), DEFAULT)).toMatchObject({ usd: 0.06 });
  });

  it("reads no price from the gateway on a deployment without its key", async () => {
    answersInTurn(published("v1", { image: flat(40_000) }));
    const p = provider({ WS_KEY: "ws-key" });
    p.pricingRules("image");
    expect(await p.estimate("image", run(), DEFAULT)).toMatchObject({ usd: 0.1, upstream: "wavespeed" });
    expect(gw.seen).toEqual([]);
  });

  it("prices a user's own key at its reseller's price, whatever the gateway publishes", async () => {
    answersInTurn(published("v1", { image: flat(40_000) }));
    const p = provider();
    await readsStarted(p, 2);
    expect(await p.estimate("image", run(), DEFAULT, accountKeys({ wavespeed: "user" }))).toMatchObject({ usd: 0.1, upstream: "wavespeed" });
  });

  it("lets a run out unpriced when the gateway's rule for it cannot be computed: a price is an estimate, never a refusal", async () => {
    answersInTurn(published("v1", { image: { kind: "formula", base_price: 1, formula: '{"total_price": (', discount_rate: 100 } }));
    const p = provider();
    await readsStarted(p, 2);
    expect(await p.estimate("image", run(), DEFAULT)).toBeNull();
    expect(await p.refusal("image", run(), DEFAULT)).toBeNull();
    const planned = await createMediaRunner(p, { mediaLimits: { maxMediaBytes: 1_000 }, pollIntervalMs: 0 }).plan("image", { params: {}, prompt: "a fox" }, DEFAULT, PLAN);
    expect(planned).toMatchObject({ state: "send", ticket: { upstream: "orime" } });
  });

  it("refuses a run past the vendor's own limit, whatever the gateway publishes", async () => {
    answersInTurn(published("v1", { limited: flat(40_000) }));
    const p = provider();
    await readsStarted(p, 2);
    const long = { ...run(), prompt: "a fox in the snow" };
    expect(await p.refusal("limited", long, DEFAULT)).toMatchObject({ reason: "vendor prompt maxLength 10" });
    const planned = await createMediaRunner(p, { mediaLimits: { maxMediaBytes: 1_000 }, pollIntervalMs: 0 }).plan("limited", { params: {}, prompt: long.prompt }, DEFAULT, PLAN);
    expect(planned.state).toBe("failed");
    expect(await p.refusal("limited", run(), DEFAULT)).toBeNull();
  });
});
